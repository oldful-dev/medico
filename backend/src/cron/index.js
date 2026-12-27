// ──────────────────────────────────────────────
//  Background Cron Jobs (node-cron)
// ──────────────────────────────────────────────

const cron = require('node-cron');
const prisma = require('../config/database');
const { logger } = require('../config/logger');
const { sendExpiryReminder } = require('../utils/notifications');
const { sendPlanExpiryFamily, sendHealthCheckFamily, sendPaymentReceived, sendSOSAlertOps } = require('../services/whatsapp');
const { calculateExpiryDate } = require('../utils/helpers');
const { sendSMS } = require('../services/sms');
const { recordStatusTransition } = require('../utils/statusTransitions');
const { sendBirthdayWish } = require('../services/email');

const initCronJobs = () => {
    // ─── 1. Plan Expiry Reminder (Daily at 9 AM) ─────────
    // Sends reminders 7 days and 3 days before expiry
    cron.schedule('0 9 * * *', async () => {
        logger.info('⏰ CRON: Running plan expiry reminder...');
        try {
            const now = new Date();
            const sevenDaysFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
            const threeDaysFromNow = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);

            // 7-day reminders
            const expiringSoon7 = await prisma.subscription.findMany({
                where: {
                    status: 'ACTIVE',
                    expiryDate: {
                        gte: new Date(sevenDaysFromNow.toDateString()),
                        lt: new Date(new Date(sevenDaysFromNow.getTime() + 24 * 60 * 60 * 1000).toDateString()),
                    },
                    user: { status: 'ACTIVE' },
                },
                include: { user: { select: { id: true, name: true, phone: true, email: true, uniqueUserId: true, whatsappEnabled: true, smsEnabled: true, emailMarketingEnabled: true } }, plan: true },
            });

            for (const sub of expiringSoon7) {
                await sendExpiryReminder({
                    user: sub.user,
                    plan: sub.plan,
                    daysLeft: 7,
                    expiryDate: sub.expiryDate,
                });
                // Notify emergency contacts (AYUXA_FAMILY WABA) — non-fatal
                try {
                    const contacts = await prisma.emergencyContact.findMany({ where: { userId: sub.userId, user: { status: 'ACTIVE' } } });
                    for (const contact of contacts) {
                        await sendPlanExpiryFamily({
                            phone: contact.phone,
                            familyName: contact.name,
                            ayuxaId: sub.user.uniqueUserId || sub.userId,
                        }).catch(() => {});
                    }
                } catch { /* non-fatal */ }
            }

            // 3-day reminders
            const expiringSoon3 = await prisma.subscription.findMany({
                where: {
                    status: 'ACTIVE',
                    expiryDate: {
                        gte: new Date(threeDaysFromNow.toDateString()),
                        lt: new Date(new Date(threeDaysFromNow.getTime() + 24 * 60 * 60 * 1000).toDateString()),
                    },
                    user: { status: 'ACTIVE' },
                },
                include: { user: { select: { id: true, name: true, phone: true, uniqueUserId: true } }, plan: true },
            });

            for (const sub of expiringSoon3) {
                await sendExpiryReminder({
                    user: sub.user,
                    plan: sub.plan,
                    daysLeft: 3,
                    expiryDate: sub.expiryDate,
                });
                // 3-day alert also goes to family contacts — non-fatal
                try {
                    const contacts = await prisma.emergencyContact.findMany({ where: { userId: sub.userId, user: { status: 'ACTIVE' } } });
                    for (const contact of contacts) {
                        await sendPlanExpiryFamily({
                            phone: contact.phone,
                            familyName: contact.name,
                            ayuxaId: sub.user.uniqueUserId || sub.userId,
                        }).catch(() => {});
                    }
                } catch { /* non-fatal */ }
            }

            // Update status of expiring subscriptions
            await prisma.subscription.updateMany({
                where: {
                    status: 'ACTIVE',
                    expiryDate: {
                        gte: new Date(now.toDateString()),
                        lt: new Date(sevenDaysFromNow.toDateString()),
                    },
                },
                data: { status: 'EXPIRING' },
            });

            logger.info(`⏰ CRON: Sent ${expiringSoon7.length + expiringSoon3.length} expiry reminders`);
        } catch (error) {
            logger.error('CRON expiry reminder error:', error);
        }
    });

    // ─── 2. Subscription Auto-Renew (Daily at 1 AM) ──────
    cron.schedule('0 1 * * *', async () => {
        logger.info('⏰ CRON: Running subscription auto-renew...');
        try {
            const expired = await prisma.subscription.findMany({
                where: {
                    status: { in: ['ACTIVE', 'EXPIRING'] },
                    autoRenew: true,
                    expiryDate: { lt: new Date() },
                    user: { status: 'ACTIVE' },
                },
                include: { plan: true, user: { select: { id: true, name: true, phone: true, smsEnabled: true } } },
            });

            for (const sub of expired) {
                const newStart = new Date(sub.expiryDate);
                const newExpiry = calculateExpiryDate(newStart, sub.billingCycle);

                // Get the price based on billing cycle
                let amount = 0;
                switch (sub.billingCycle) {
                    case 'QUARTERLY': amount = sub.plan.quarterlyPrice; break;
                    case 'BIANNUAL': amount = sub.plan.biannualPrice; break;
                    case 'YEARLY': amount = sub.plan.yearlyPrice; break;
                }

                // Create new subscription
                const newSub = await prisma.subscription.create({
                    data: {
                        userId: sub.userId,
                        planId: sub.planId,
                        billingCycle: sub.billingCycle,
                        startDate: newStart,
                        expiryDate: newExpiry,
                        amount,
                        autoRenew: true,
                    },
                });

                // Mark old as expired
                await prisma.subscription.update({
                    where: { id: sub.id },
                    data: { status: 'EXPIRED' },
                });

                // Notify user — WhatsApp PAYMENT_RECEIVED + DLT SMS PAYMENT_RECEIVED fallback
                if (sub.user?.phone) {
                    sendPaymentReceived({
                        phone: sub.user.phone,
                        name: sub.user.name,
                        amount: parseFloat(amount).toFixed(2),
                        userId: sub.userId,
                    }).then(waSuccess => {
                        if (!waSuccess && sub.user.smsEnabled !== false) {
                            sendSMS({
                                template: 'PAYMENT_RECEIVED',
                                mobile: sub.user.phone,
                                variables: [sub.user.name, parseFloat(amount).toFixed(2)],
                                userId: sub.userId,
                            }).catch(() => {});
                        }
                    }).catch(() => {});
                }
            }

            logger.info(`⏰ CRON: Auto-renewed ${expired.length} subscriptions`);
        } catch (error) {
            logger.error('CRON auto-renew error:', error);
        }
    });

    // ─── 3. SLA Breach Checker (Every 30 minutes) ────────
    cron.schedule('*/30 * * * *', async () => {
        logger.info('⏰ CRON: Running SLA breach checker...');
        try {
            const breached = await prisma.booking.updateMany({
                where: {
                    status: { in: ['PENDING', 'ASSIGNED'] },
                    isSLABreached: false,
                    slaDeadline: { lt: new Date() },
                },
                data: {
                    isSLABreached: true,
                    status: 'SLA_BREACH',
                },
            });

            if (breached.count > 0) {
                logger.warn(`⏰ CRON: ${breached.count} bookings marked as SLA BREACH`);
                // Alert ops team via WhatsApp SOS_ALERT_OPS + DLT SMS SOS_ADMIN fallback
                const adminPhone = process.env.ADMIN_OPS_PHONE || '9480198108';
                sendSOSAlertOps({
                    phone: adminPhone,
                    userName: `${breached.count} booking(s)`,
                    ayuxaId: 'SLA-BREACH',
                }).then(waSuccess => {
                    if (!waSuccess) {
                        sendSMS({
                            template: 'SOS_ADMIN',
                            mobile: adminPhone,
                            variables: ['Ops', `${breached.count} SLA breach(es) detected`],
                        }).catch(() => {});
                    }
                }).catch(() => {});
            }
        } catch (error) {
            logger.error('CRON SLA breach error:', error);
        }
    });

    // ─── 4. Expired Subscriptions Cleanup (Daily at 2 AM)──
    cron.schedule('0 2 * * *', async () => {
        logger.info('⏰ CRON: Running expired subscriptions cleanup...');
        try {
            const result = await prisma.subscription.updateMany({
                where: {
                    status: { in: ['ACTIVE', 'EXPIRING'] },
                    autoRenew: false,
                    expiryDate: { lt: new Date() },
                },
                data: { status: 'EXPIRED' },
            });

            logger.info(`⏰ CRON: ${result.count} subscriptions marked as expired`);
        } catch (error) {
            logger.error('CRON subscription cleanup error:', error);
        }
    });

    // ─── 5. Daily Wellness Check-in SMS (Every day at 8 AM) ──
    // Sends WELLNESS_CHECKIN (215397) to all active subscribers
    cron.schedule('0 8 * * *', async () => {
        logger.info('⏰ CRON: Running wellness check-in SMS...');
        try {
            const activeUsers = await prisma.subscription.findMany({
                where: { status: 'ACTIVE', user: { status: 'ACTIVE' } },
                include: { user: { select: { id: true, name: true, phone: true, smsEnabled: true } } },
                distinct: ['userId'],
            });

            let sent = 0;
            for (const sub of activeUsers) {
                const user = sub.user;
                if (!user?.phone || user.smsEnabled === false) continue;
                try {
                    await sendSMS({
                        template: 'WELLNESS_CHECKIN',
                        mobile: user.phone,
                        variables: [user.name],
                        userId: user.id,
                    });
                    sent++;
                } catch (err) {
                    logger.warn(`[CRON] WELLNESS_CHECKIN failed for ${user.phone}: ${err.message}`);
                }
            }
            logger.info(`⏰ CRON: Sent ${sent} wellness check-in SMS`);
        } catch (error) {
            logger.error('CRON wellness check-in error:', error);
        }
    });

    // ─── 6. Weekly Health Check Reminder to Family (Every Sunday at 9 AM) ──
    // Sends HEALTH_CHECK_FAMILY WA to emergency contacts of all active subscribers
    cron.schedule('0 9 * * 0', async () => {
        logger.info('⏰ CRON: Running weekly family health check reminder...');
        try {
            const activeSubs = await prisma.subscription.findMany({
                where: { status: 'ACTIVE', user: { status: 'ACTIVE' } },
                include: { user: { select: { id: true, name: true } } },
                distinct: ['userId'],
            });

            let sent = 0;
            for (const sub of activeSubs) {
                try {
                    const contacts = await prisma.emergencyContact.findMany({ where: { userId: sub.userId, user: { status: 'ACTIVE' } } });
                    for (const contact of contacts) {
                        await sendHealthCheckFamily({
                            phone: contact.phone,
                            clientName: sub.user.name,
                        }).catch(() => {});
                        sent++;
                    }
                } catch { /* non-fatal */ }
            }
            logger.info(`⏰ CRON: Sent ${sent} family health check reminders`);
        } catch (error) {
            logger.error('CRON family health check error:', error);
        }
    });

    // ─── 7. Delhivery Tracking Sync (Every 30 minutes) ─────
    // Syncs live tracking status for all in-transit product orders
    cron.schedule('*/30 * * * *', async () => {
        logger.info('⏰ CRON: Running Delhivery tracking sync...');
        try {
            const delhivery = require('../services/delhivery.service');
            if (!(await delhivery.isAvailable())) {
                logger.info('[CRON] Delhivery unavailable — skipping tracking sync');
                return;
            }

            // Find all in-transit orders that have an AWB code
            const inTransitOrders = await prisma.productOrder.findMany({
                where: {
                    status: { in: ['CONFIRMED', 'DISPATCHED', 'IN_TRANSIT'] },
                    awbCode: { not: null },
                },
                select: { id: true, awbCode: true, orderCode: true, status: true, userId: true },
                take: 50, // Rate-limit: max 50 per run
            });

            let updated = 0;
            for (const order of inTransitOrders) {
                try {
                    const tracking = await delhivery.trackShipment(order.awbCode);
                    const newStatus = tracking.currentStatus || 'Unknown';

                    // Map Delhivery status to our status. RTO (Return to
                    // Origin — the carrier failed/couldn't deliver and is
                    // sending it back) is distinct from a real customer
                    // CANCELLED and must not be collapsed into it.
                    let dbStatus = order.status;
                    const upper = newStatus.toUpperCase();
                    if (upper.includes('DELIVERED') || upper.includes('DLV')) dbStatus = 'DELIVERED';
                    else if (upper.includes('OUT FOR DELIVERY') || upper.includes('OFD')) dbStatus = 'IN_TRANSIT';
                    else if (upper.includes('RTO')) dbStatus = 'RETURNED';
                    else if (upper.includes('CANCELLED')) dbStatus = 'CANCELLED';

                    await prisma.productOrder.update({
                        where: { id: order.id },
                        data: {
                            trackingStatus: newStatus,
                            trackingData: tracking,
                            shippingStatus: newStatus,
                            status: dbStatus,
                        },
                    });
                    if (dbStatus !== order.status) {
                        await recordStatusTransition({
                            entityType: 'ProductOrder', entityId: order.id,
                            fromStatus: order.status, toStatus: dbStatus,
                            changedBy: 'cron', reason: `Delhivery: ${newStatus}`,
                        });

                        // No approved DLT WhatsApp/SMS template exists for
                        // "order delivered"/"returned to origin" — push is the
                        // only channel available for these carrier-driven
                        // transitions until one is registered.
                        if (dbStatus === 'DELIVERED' || dbStatus === 'RETURNED') {
                            try {
                                const { sendPushToUser } = require('../utils/pushNotification.service');
                                await sendPushToUser(order.userId, dbStatus === 'DELIVERED' ? {
                                    title: 'Order Delivered',
                                    body: `Your order (${order.orderCode}) has been delivered.`,
                                    data: { type: 'product_order_delivered', orderId: order.id },
                                } : {
                                    title: 'Order Returned',
                                    body: `Your order (${order.orderCode}) is being returned. Any paid amount will be refunded within 3-5 business days.`,
                                    data: { type: 'product_order_returned', orderId: order.id },
                                });
                            } catch (pushErr) {
                                logger.warn(`[CRON] Push notification failed for order ${order.orderCode}: ${pushErr.message}`);
                            }
                        }
                    }
                    updated++;
                } catch (trackErr) {
                    logger.warn(`[CRON] Tracking sync failed for order ${order.orderCode}: ${trackErr.message}`);
                }
            }

            logger.info(`⏰ CRON: Synced tracking for ${updated}/${inTransitOrders.length} orders`);
        } catch (error) {
            logger.error('CRON Delhivery tracking sync error:', error);
        }
    });

    // ─── 8. Subscription Benefit Reset (Daily at 12 AM) ───
    cron.schedule('0 0 * * *', async () => {
        logger.info('⏰ CRON: Running subscription benefit reset...');
        try {
            const { resetExpiredUsage } = require('../services/subscriptionBenefit.service');
            const resetCount = await resetExpiredUsage();
            logger.info(`⏰ CRON: Subscription benefit reset completed. ${resetCount} benefits reset.`);
        } catch (error) {
            logger.error('CRON subscription benefit reset error:', error);
        }
    });

    // ─── 9. Birthday Wishes Email (Daily at 7 AM) ─────────
    // Spec 6.1 "Wish & Information > Birthday Wishes": send an automated
    // birthday email from Ayuxa on the customer's actual birthday (month+day
    // match against dateOfBirth). The in-app popup is handled client-side
    // (mobile compares dateOfBirth to today on app open, once per year).
    cron.schedule('0 7 * * *', async () => {
        logger.info('⏰ CRON: Running birthday wishes email...');
        try {
            const today = new Date();
            const todayMonth = today.getMonth();
            const todayDate = today.getDate();

            const users = await prisma.user.findMany({
                where: { status: 'ACTIVE', dateOfBirth: { not: null }, email: { not: null } },
                select: { id: true, name: true, email: true, dateOfBirth: true },
            });

            // dateOfBirth is stored as UTC midnight for the entered calendar
            // date (new Date("1995-06-27") parses as 1995-06-27T00:00Z) — use
            // getUTC* here, not local getters, or the day shifts by one on
            // any server whose local timezone isn't UTC.
            const birthdayUsers = users.filter(u => {
                const dob = new Date(u.dateOfBirth);
                return dob.getUTCMonth() === todayMonth && dob.getUTCDate() === todayDate;
            });

            let sent = 0;
            for (const user of birthdayUsers) {
                try {
                    await sendBirthdayWish({ to: user.email, name: user.name, userId: user.id });
                    sent++;
                } catch (err) {
                    logger.warn(`[CRON] Birthday wish failed for ${user.email}: ${err.message}`);
                }
            }
            logger.info(`⏰ CRON: Sent ${sent} birthday wish emails`);
        } catch (error) {
            logger.error('CRON birthday wishes error:', error);
        }
    });

    // ─── 10. Stale Session Reaper (Daily at 3 AM) ─────────
    // Logout doesn't always fire (app killed, uninstalled, token expired), so
    // sessions idle > 30 days are treated as dead and marked inactive.
    cron.schedule('0 3 * * *', async () => {
        logger.info('⏰ CRON: Running stale session reaper...');
        try {
            const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
            const [u, a] = await Promise.all([
                prisma.userSession.updateMany({ where: { isActive: true, lastActiveAt: { lt: cutoff } }, data: { isActive: false } }),
                prisma.adminSession.updateMany({ where: { isActive: true, lastActiveAt: { lt: cutoff } }, data: { isActive: false } }),
            ]);
            logger.info(`⏰ CRON: Reaped ${u.count} user + ${a.count} admin stale sessions`);
        } catch (error) {
            logger.error('CRON stale session reaper error:', error);
        }
    });

    // ─── 11. Expired Lab Hold Sweeper (every 15 min) ─────────
    // Holds expire 30 min after creation but nothing ever transitioned them, so
    // abandoned holds sat in HOLD_CREATED/PENDING forever (and the matching
    // Redcliffe slot stayed reserved). 10-min grace avoids racing a payment that
    // is finishing right at the window edge; orders with a SUCCESS payment are
    // never touched.
    cron.schedule('*/15 * * * *', async () => {
        try {
            const rc = require('../services/redcliffe.service');
            const cutoff = new Date(Date.now() - 10 * 60 * 1000);
            const stale = await prisma.labOrder.findMany({
                where: {
                    status: { in: ['HOLD_CREATED', 'PENDING'] },
                    holdExpiresAt: { lt: cutoff },
                    payments: { none: { status: 'SUCCESS' } },
                },
                select: { id: true, redcliffeBookingId: true },
                take: 100,
            });
            for (const o of stale) {
                if (o.redcliffeBookingId) {
                    try {
                        await rc.updateBooking({
                            booking_id: parseInt(o.redcliffeBookingId, 10),
                            booking_status: 'cancelled',
                            remark: 'Hold expired without payment',
                        });
                    } catch (rcErr) {
                        logger.warn(`CRON hold sweeper: Redcliffe release failed for ${o.id}: ${rcErr.message}`);
                    }
                }
                await prisma.labOrder.updateMany({
                    where: { id: o.id, status: { in: ['HOLD_CREATED', 'PENDING'] } },
                    data: { status: 'FAILED' },
                });
            }
            if (stale.length) logger.info(`⏰ CRON: Expired ${stale.length} stale lab holds`);
        } catch (error) {
            logger.error('CRON expired lab hold sweeper error:', error);
        }
    });

    // ─── Booking reminder push (every 5 minutes) ─────────
    // One push per booking, sent when it is within the next hour. The notification
    // log row (templateId + bookingId) is what stops a second send.
    cron.schedule('*/5 * * * *', async () => {
        try {
            const now = new Date();
            const upcoming = await prisma.booking.findMany({
                where: {
                    status: { in: ['PENDING', 'CONFIRMED', 'ASSIGNED'] },
                    scheduledDate: { gt: now, lte: new Date(now.getTime() + 60 * 60 * 1000) },
                    // Booked for "now-ish" at creation time needs no reminder.
                    createdAt: { lt: new Date(now.getTime() - 5 * 60 * 1000) },
                },
                select: { id: true, userId: true, bookingCode: true, scheduledDate: true, service: { select: { name: true } } },
                take: 200,
            });
            const { sendPushToUser } = require('../utils/pushNotification.service');
            for (const booking of upcoming) {
                const already = await prisma.notificationLog.findFirst({
                    where: { templateId: 'BOOKING_REMINDER', metadata: { path: ['bookingId'], equals: booking.id } },
                    select: { id: true },
                });
                if (already) continue;
                const time = booking.scheduledDate.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
                await sendPushToUser(booking.userId, {
                    title: 'Upcoming booking reminder',
                    body: `Your ${booking.service?.name || 'service'} booking ${booking.bookingCode} is at ${time}.`,
                    data: { bookingId: booking.id, type: 'BOOKING_REMINDER' },
                    templateId: 'BOOKING_REMINDER',
                    metadata: { bookingId: booking.id },
                });
            }
        } catch (error) {
            logger.error('CRON booking reminder error:', error);
        }
    });

    logger.info('✅ All cron jobs registered');
};

module.exports = { initCronJobs };
