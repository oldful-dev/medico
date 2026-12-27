'use client';

import React from 'react';
import { Star } from 'lucide-react';

export interface Review {
  text: string;
  author: string;
  role: string;
  rating?: number;
}

const DEFAULT_REVIEWS: Review[] = [
  {
    text: "The physiotherapist was incredibly professional. Booking through the app took less than a minute.",
    author: "Arun K.",
    role: "Son of patient",
    rating: 5,
  },
  {
    text: "Ayuxa's 24/7 care is a lifesaver. It feels like having an extended family looking out for my parents.",
    author: "Priya S.",
    role: "Verified User",
    rating: 5,
  },
  {
    text: "Quick, reliable, and transparent pricing. The doctor arrived exactly on time for the routine checkup.",
    author: "Rahul M.",
    role: "Working Professional",
    rating: 5,
  }
];

export function Testimonials({ reviews }: { reviews?: Review[] }) {
  const activeReviews = reviews && reviews.length > 0 ? reviews : DEFAULT_REVIEWS;

  return (
    <section className="w-full bg-white py-16 flex flex-col items-center overflow-hidden">
       <div className="w-full">
         
         <div className="text-center mb-12 px-4">
           <h2 className="text-3xl md:text-4xl font-extrabold text-gray-900 mb-4">Loved by Families</h2>
           <p className="text-lg text-gray-500 max-w-2xl mx-auto">Don&apos;t just take our word for it. Here&apos;s what our community says about their experience with Ayuxa.</p>
         </div>

         {/* Each review once, wrapping text — no looping marquee (it repeated reviews and clipped them on small screens). */}
         <div className="max-w-6xl mx-auto w-full px-4 py-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6 items-stretch">
            {activeReviews.map((review, i) => (
              <div key={i} className="bg-[#f8f9fc] rounded-3xl p-6 sm:p-8 border border-transparent min-w-0 flex flex-col">
                 <div className="flex gap-1 mb-4">
                    {Array.from({ length: review.rating || 5 }).map((_, s) => (
                      <Star key={s} className="w-5 h-5 text-amber-400 fill-amber-400" />
                    ))}
                 </div>
                 <p className="text-gray-700 text-base font-medium leading-relaxed italic mb-6 break-words flex-1">
                   &quot;{review.text}&quot;
                 </p>
                 <div className="flex items-center gap-4">
                    <div className="w-10 h-10 shrink-0 bg-gray-200 rounded-full flex items-center justify-center font-bold text-gray-500 uppercase text-sm">
                      {review.author ? review.author.charAt(0) : 'C'}
                    </div>
                    <div>
                      <h4 className="font-bold text-gray-900 text-sm">{review.author}</h4>
                      <p className="text-xs text-gray-400">{review.role}</p>
                    </div>
                 </div>
              </div>
            ))}
         </div>

       </div>
    </section>
  );
}
