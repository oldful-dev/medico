import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { subscribeNetworkStatus } from '@/services/api/networkStatus';

/** Shown while the last API request could not reach the server. */
export function OfflineBanner() {
    const insets = useSafeAreaInsets();
    const [offline, setOffline] = useState(false);

    useEffect(() => subscribeNetworkStatus(setOffline), []);

    if (!offline) return null;
    return (
        <View pointerEvents="none" style={[styles.banner, { paddingTop: insets.top + 4 }]}>
            <Text style={styles.text}>No internet connection. Showing saved data.</Text>
        </View>
    );
}

const styles = StyleSheet.create({
    banner: { position: 'absolute', top: 0, left: 0, right: 0, paddingBottom: 6, backgroundColor: '#B91C1C', alignItems: 'center', zIndex: 999, elevation: 999 },
    text: { color: '#FFFFFF', fontSize: 12, fontWeight: '600' },
});
