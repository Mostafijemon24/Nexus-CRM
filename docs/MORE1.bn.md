# মুদ্রার দর, Google Sheets আর ওয়ালেট কার্ড: বাইরে আপনাকে যা করতে হবে

সব তৈরি আছে, কিন্তু শুধু এই সেবাগুলোর নকল দিয়ে পরীক্ষা হয়েছে। তাই প্রতিটা আগে ছোট একটা উদাহরণ দিয়ে দেখুন। বারকোড, লিংক পেজ, ক্লিক ম্যাপ আর অ্যানিমেশনের জন্য বাইরে কিছু করতে হয় না।

## মুদ্রার দর

1. Agency settings-এ Exchange rates খুলে "Fetch them every day" চাপুন।
2. আপনার প্রধান মুদ্রা আর একটা উৎস বাছুন। তৈরি দুইটা উৎসই ফ্রি, কোনো key লাগে না: Currency API (২০০-র বেশি মুদ্রা) আর Frankfurter (কেন্দ্রীয় ব্যাংকের দর)।
3. টাকা দিয়ে কোনো সেবা নিলে নিজের ঠিকানা বাছুন। মুদ্রার জায়গায় `{base}` আর key-র জায়গায় `{key}` লিখুন। উত্তরটা JSON হতে হবে, তাতে মুদ্রা ধরে দর থাকবে।

চাইলে সব দর নিজে লিখতে পারেন। দর শুধু রিপোর্টের জন্য। ইনভয়েস আর পেমেন্ট কখনো বদলায় না।

## Google Sheets

1. অন্য Google সংযোগের জন্য যে অ্যাপ আছে, সেটাই ব্যবহার করুন। তার client ID আর secret আছে Agency settings, Provider keys-এ। ফেরার ঠিকানা (return address): `https://<আপনার ঠিকানা>/oauth/back`
2. Google Cloud Console-এ ওই প্রজেক্ট খুলে **Google Sheets API** চালু করুন।
3. consent screen-এ `https://www.googleapis.com/auth/spreadsheets` scope যোগ করুন। আপনার কোম্পানির বাইরের মানুষ ব্যবহার করার আগে Google অ্যাপটা যাচাই করতে চাইতে পারে।
4. ক্লায়েন্টের অ্যাকাউন্টে Google Sheets খুলে Connect চাপুন।
5. শিটের প্রথম সারিতে প্রতিটা কলামের ওপর একটা নাম থাকতে হবে। নতুন সারি থেকে automation শুরু করতে চাইলে Email বা Phone নামে একটা কলাম লাগবে।

## Apple Wallet

টাকা দিয়ে নেওয়া Apple developer অ্যাকাউন্ট লাগবে, আর প্রোগ্রামটা `https` ঠিকানায় চলতে হবে।

1. Agency settings-এ Wallet cards (বা একটা অ্যাকাউন্টের Wallet cards) খুলে Apple Wallet-এ Set up চাপুন। request ফাইলটা ডাউনলোড করুন।
2. Apple developer অ্যাকাউন্টে Certificates, Identifiers and Profiles খুলুন। Identifiers-এ একটা **Pass Type ID** যোগ করুন, যেমন `pass.com.yourname.cards`।
3. সেটা বেছে Create Certificate চাপুন, request ফাইলটা দিন, আর `pass.cer` ডাউনলোড করুন।
4. Apple-এর নিজের সার্টিফিকেটের পাতা থেকে **Worldwide Developer Relations G4** (`AppleWWDRCAG4.cer`) ডাউনলোড করুন।
5. দুইটা ফাইলই আপলোড করুন। প্রোগ্রাম মিলিয়ে দেখে, আর সার্টিফিকেট কত দিন চলবে তা দেখায়।

পুরোনো সার্টিফিকেট শেষ হওয়ার আগে নতুন বানান। প্রোগ্রাম আপনাকে মনে করিয়ে দেবে।

## Google Wallet

1. Google Pay and Wallet Console খুলে একটা issuer account বানান। **issuer ID** কপি করুন।
2. Google Cloud Console-এ **Google Wallet API** চালু করুন, একটা service account বানান, আর তার key JSON হিসেবে ডাউনলোড করুন।
3. Wallet Console-এর Users-এ service account-এর ইমেইল ঠিকানা developer হিসেবে যোগ করুন।
4. প্রোগ্রামে Wallet cards, Google Wallet খুলে issuer ID লিখুন আর JSON ফাইলটা আপলোড করুন।
5. Google নতুন issuer account যাচাই করে। তার আগে শুধু আপনার যোগ করা পরীক্ষার অ্যাকাউন্টগুলো কার্ড রাখতে পারবে।

## জেনে রাখুন

- কাস্টমারকে দেওয়ার আগে একটা আসল iPhone আর একটা আসল Android ফোনে কার্ড খুলে দেখুন। এখানে সেটা পরীক্ষা করা যায়নি।
- বোতামগুলো সাধারণ বোতাম। Apple আর Google-এর নিজস্ব বোতামের ছবি আছে, তার আলাদা নিয়ম আছে। সেগুলো প্রোগ্রামে নেই।
- অ্যানিমেশন Lottie JSON হিসেবে export করুন। `.lottie` ফাইল কাজ করে না।
