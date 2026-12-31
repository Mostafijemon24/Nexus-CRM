# বিজ্ঞাপন নেটওয়ার্ক, ডিরেক্টরি ও TikTok মেসেজ

এগুলো তৈরি আছে, কিন্তু আসল অ্যাকাউন্ট দিয়ে এখনো পরীক্ষা হয়নি। প্রথমে ছোট একটা ক্যাম্পেইন বা একজন কন্টাক্ট দিয়ে দেখুন।

সব জায়গায় সাইন-ইনের ঠিকানা (redirect address) একটাই: `https://<আপনার ঠিকানা>/oauth/back`

## ১. নতুন ক্যাম্পেইন (Ad manager → New campaign)

- **Google Performance Max:** আগের Google Ads সংযোগ আর developer token থাকলেই হবে।
- **LinkedIn:** LinkedIn অ্যাপে "Advertising API" অনুমোদন লাগবে। বিজ্ঞাপন অ্যাকাউন্টটি একটি LinkedIn পেজের হতে হবে।
- **TikTok:** business-api.tiktok.com/portal এ একটি অ্যাপ বানান। তার app ID ও secret এখানে দিন: Agency settings → Provider keys।

সব ক্যাম্পেইন বন্ধ (paused) অবস্থায় তৈরি হয়। Start চেপে টাকার অঙ্ক নিশ্চিত না করা পর্যন্ত কোনো খরচ হয় না।

## ২. ফলাফল ফেরত পাঠানো (Ad manager → Results)

1. প্রথমে ঠিক করুন কাদের তথ্য পাঠানো যাবে: শুধু যারা রাজি হয়েছে, নাকি যারা না বলেনি সবাই। এটা না বাছা পর্যন্ত কিছুই পাঠানো হয় না। আপনার দেশের নিয়ম একজন আইনজীবীর কাছে জেনে নিন।
2. Ad networks থেকে সংযোগ দিন:
   - Google: Google Cloud এ "Data Manager API" চালু করুন, তারপর "Google results and audiences" সংযোগ দিন।
   - Meta: Meta ads সংযোগই যথেষ্ট। Events Manager এ আগে একটি dataset বানান।
   - LinkedIn: অ্যাপে "Conversions API" অনুমোদন লাগবে।
   - TikTok: TikTok ads সংযোগই যথেষ্ট। Events Manager এ আগে একটি pixel বানান।
3. "Add a result" চাপুন। যেমন: ডিল জেতা, বুকিং, বা পেমেন্ট।

ইমেইল আর ফোন নম্বর কোড (hash) করে পাঠানো হয়। একই ঘটনা একবারই পাঠানো হয়।

## ৩. অডিয়েন্স (Ad manager → Audiences)

Meta তে একবার custom audience এর শর্ত মেনে নিতে হবে। LinkedIn এর জন্য আলাদা অনুমোদন লাগে।

## ৪. LinkedIn লিড ফর্ম

অ্যাপে "Lead Sync API" অনুমোদন নিয়ে "LinkedIn lead forms" সংযোগ দিন। প্রায় প্রতি দশ মিনিটে উত্তরগুলো কন্টাক্ট হিসেবে আসে।

## ৫. ডিরেক্টরি (Listings → Update directories)

1. ঠিকানা ভাগ করে লিখুন (রাস্তা, শহর, দেশ)।
2. একসাথে অনেক ডিরেক্টরি আপডেট করতে Uberall বা Yext এর সাথে চুক্তি লাগবে (টাকা লাগে)। তাদের key এখানে দিন।
3. Facebook পেজ সরাসরি আপডেট হয়। Foursquare ও Yelp শুধু মিলিয়ে দেখা যায়, নিজের key লাগবে।
4. Bing ও Apple শুধু অনুমোদিত পার্টনারদের সরাসরি ঢুকতে দেয়। Bing এর জন্য ফাইল নামিয়ে আপলোড করুন, Apple এ হাতে লিখুন।

## ৬. TikTok মেসেজ (Settings → Facebook and Instagram → TikTok)

1. একই TikTok অ্যাপে "Business Messaging API" এর জন্য আবেদন করুন। TikTok অনুমোদন দেবে।
2. স্ক্রিনে দেখানো দুটি ঠিকানা TikTok অ্যাপে বসান।
3. যাচাই করা (verified) বিজনেস অ্যাকাউন্ট দিয়ে সাইন-ইন করুন।

ইউরোপ (EEA), সুইজারল্যান্ড ও যুক্তরাজ্যের অ্যাকাউন্টে এটি চলে না। আগে গ্রাহককে লিখতে হবে, তারপর ৪৮ ঘণ্টা পর্যন্ত, প্রতি মেসেজের পরে সর্বোচ্চ ১০টি উত্তর দেওয়া যায়।
