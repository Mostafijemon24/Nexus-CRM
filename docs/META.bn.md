# WhatsApp, Messenger আর Instagram: শূন্য থেকে অনুমোদন পর্যন্ত

এই তিনটার মালিক Meta। কে তাদের সিস্টেম ব্যবহার করতে পারবে, সেটা Meta ঠিক করে। প্রোগ্রাম তৈরি আছে। কিন্তু অ্যাকাউন্ট খোলা, ব্যবসা যাচাই আর অনুমোদনের আবেদন আপনাকেই করতে হবে। নিচে কাজগুলো ক্রমানুসারে দেওয়া হলো। ইমেইল, কল আর পেমেন্ট চালু হওয়ার পর WhatsApp ধরুন।

আপনার জন্য কোন পথ?

| আপনি কে | কী লাগবে | Meta-র যাচাই |
| --- | --- | --- |
| একটা ব্যবসা, নিজের কাস্টমারদের উত্তর দেন | নিজের Meta অ্যাপ। CRM-এ Settings, WhatsApp, "Use my own Meta app" | লাগে না। নিজের অ্যাকাউন্টের জন্য App Review ছাড়াই চলে |
| এজেন্সি বা প্ল্যাটফর্ম, ক্লায়েন্টরা নিজেদের অ্যাকাউন্ট যুক্ত করবে | সবার জন্য একটা Meta অ্যাপ, "Connect with Meta" | লাগে: Business Verification আর App Review। ৭ দিনে ১০টার বেশি নতুন WhatsApp অ্যাকাউন্ট যুক্ত করতে হলে Access Verification-ও |

## ভাগ ১: নিজের একটা ব্যবসা

1. **Business portfolio।** business.facebook.com-এ ব্যবসার আসল নাম, ঠিকানা আর ওয়েবসাইট দিয়ে খুলুন।
2. **অ্যাপ।** developers.facebook.com-এ My Apps, তারপর Create app। কাজ হিসেবে WhatsApp বাছুন আর portfolio-টা যুক্ত করুন।
3. **নম্বর।** WhatsApp Manager-এ একটা ফোন নম্বর যোগ করুন। কোড আসার জন্য নম্বরটায় SMS বা কল আসতে হবে। সাধারণ WhatsApp-এ চলা নম্বর হলে আগে সেখান থেকে সরাতে হবে। WhatsApp Business অ্যাপে চলা নম্বর "Connect with Meta" দিয়ে যুক্ত করলে দুই জায়গাতেই চলতে পারে।
4. **মেয়াদ ছাড়া টোকেন।** Business settings, System users, Add, ভূমিকা Admin। আপনার অ্যাপটা "Manage app" অধিকারসহ দিন। WhatsApp account আর messaging account দুটোই দিন, একটা দিলে অন্যটা পাওয়া যায় না। তারপর Generate token, অ্যাপ বাছুন, মেয়াদ Never, আর টিক দিন `business_management`, `whatsapp_business_management`, `whatsapp_business_messaging`। টোকেনটা তখনই কপি করুন, পরে আর দেখাবে না।
5. **CRM-এ বসান।** Settings, WhatsApp, "Use my own Meta app"। লাগবে WhatsApp Business অ্যাকাউন্টের ID, টোকেন, অ্যাপের ID আর app secret (অ্যাপের App settings, Basic)। প্রোগ্রাম প্রতিটা মিলিয়ে দেখে, আর মেসেজ আসার ঠিকানা নিজেই বসিয়ে দেয়।
6. **টাকা দেওয়ার উপায়।** WhatsApp Manager-এর Payment settings-এ কার্ড যোগ করুন। পৌঁছানো মেসেজের জন্য Meta টাকা নেয়। ১ অক্টোবর ২০২৬ থেকে ২৪ ঘণ্টার ভেতরের উত্তরেও টাকা লাগে। কার্ড না থাকলে সেই উত্তরগুলো পৌঁছায় না।
7. **পরীক্ষা।** নিজের ফোন থেকে নম্বরটায় একটা মেসেজ লিখুন। ইনবক্সে দেখা যাবে।

## ভাগ ২: এজেন্সি বা প্ল্যাটফর্ম, অনেক ক্লায়েন্ট

1. ভাগ ১-এর ধাপ ১ আর ২ নিজের কোম্পানি দিয়ে করুন।
2. **অ্যাপের সাধারণ তথ্য।** আইকন, ধরন, প্রাইভেসি পলিসির ঠিকানা, শর্তাবলি, আর তথ্য মোছার অনুরোধের ঠিকানা। শেষেরটা CRM-এ অ্যাপের কি-র পাশেই দেখানো থাকে।
3. **কি বসানো।** এজেন্সি হলে Provider keys, প্ল্যাটফর্মের মালিক হলে Providers। অ্যাপের ID আর secret দিন, তারপর খবর আসার ঠিকানা বসানোর বাটনে চাপুন। হাতে করতে চাইলে ঠিকানা আর verify word সেখানেই আছে।
4. **Business Verification।** App dashboard, Use cases, WhatsApp, Customize, Tech Provider onboarding, Start verification। হাতে রাখুন: নিবন্ধিত নাম, ঠিকানা, ফোন, ইমেইল, ওয়েবসাইট আর এগুলো লেখা আছে এমন কাগজ।
5. **Configuration বানান।** অ্যাপের Facebook Login for Business, Configurations-এ দুইটা:
   - একটা "WhatsApp Embedded Signup" ধরনের। Meta-র তৈরি নমুনাটা নিলে টোকেনের মেয়াদ ৬০ দিন, তখন ক্লায়েন্টকে আবার যুক্ত হতে হবে। মেয়াদ ছাড়া টোকেনের সুযোগ থাকলে সেটা নিন।
   - একটা পেজ আর Instagram-এর জন্য, নিচের তালিকার অনুমতিগুলোসহ।
   দুইটা configuration ID-ই কি-র জায়গায় বসান। আর Facebook Login for Business-এর Settings-এ allowed domains-এ নিজের ডোমেইন দিন।
6. **App Review।** যা সত্যিই ব্যবহার করেন শুধু সেগুলোর জন্য Advanced Access চান। বেশি চাওয়া আবেদন বাতিলের একটা সাধারণ কারণ। প্রতিটা অনুমতির জন্য লেখা ব্যাখ্যা আর আলাদা স্ক্রিন-রেকর্ডিং লাগে। স্ক্রিনশট দিলে হয় না।

| অনুমতি | রেকর্ডিংয়ে কী দেখাবেন |
| --- | --- |
| `whatsapp_business_messaging` | CRM-এর ইনবক্স থেকে মেসেজ পাঠান, আর ফোনের WhatsApp-এ সেটা আসতে দেখান। কলের জন্য: কাস্টমার কল দিচ্ছে, CRM-এ রিং হচ্ছে |
| `whatsapp_business_management` | Settings, WhatsApp, Templates-এ একটা টেমপ্লেট বানিয়ে অনুমোদনে পাঠান। কলের জন্য: কল বন্ধ আর চালু করুন, চ্যাটে কল বাটন দেখান |
| `pages_show_list`, `business_management` | পেজের মালিক Facebook দিয়ে লগইন করে পেজ বাছছেন |
| `pages_messaging` | পেজে কেউ লিখছে, CRM-এ আসছে, কেউ উত্তর দিচ্ছেন |
| `pages_manage_metadata` | একটা পেজের মেসেজ চালু করা |
| `pages_read_engagement`, `pages_read_user_content`, `pages_manage_engagement` | কমেন্ট পড়া, উত্তর দেওয়া, লুকানো |
| `instagram_basic`, `instagram_manage_messages` | pages_messaging-এর মতোই, Instagram ব্যবসায়িক অ্যাকাউন্ট দিয়ে। কেউ মেসেজ ফিরিয়ে নিলে কী হয়, সেটাও |
| `instagram_manage_comments` | Instagram পোস্টের কমেন্ট পড়া, উত্তর দেওয়া, লুকানো |
| `leads_retrieval`, `ads_management` | লিড ফর্মের একটা পরীক্ষামূলক লিড কন্টাক্ট হয়ে আসছে |
| Human Agent (feature) | উত্তর দিতে একজন মানুষের কেন ৭ দিন পর্যন্ত লাগতে পারে |

   যাঁরা যাচাই করবেন তাঁদের একটা লগইন দিন: নমুনা ডেটাসহ একটা পরীক্ষার অ্যাকাউন্ট। নিজের লগইন দেবেন না।
7. **Access Verification।** Meta জানতে চাইবে অন্যদের তথ্য দিয়ে আপনার কোম্পানি কী করে। লিখুন যে আপনি ব্যবসাগুলোকে সফটওয়্যার দেন (Tech Provider)।
8. অ্যাপটা **Live** করুন, তারপর প্রথম ক্লায়েন্টকে সাথে নিয়ে যুক্ত করুন।

Meta বলে, App Review-তে গড়ে প্রায় ২৪ ঘণ্টা লাগে। Business Verification কাগজপত্রের ওপর নির্ভর করে। কোনোটারই নিশ্চয়তা কেউ দিতে পারে না।

## ব্যাখ্যার নমুনা লেখা (ইংরেজিতেই জমা দিন, নিজের মতো ঠিক করে)

> Our customers are small businesses. They use our CRM to talk to their own customers in one inbox. A business connects its own WhatsApp Business account, Facebook page or Instagram account. Messages that people send to the business are shown to its team, and the team answers from the CRM. We do not sell the data, we do not use it for advertising of our own, and a business can delete it at any time or by disconnecting the account.

## যে নিয়মগুলো প্রোগ্রাম নিজেই মানে

- কাস্টমারের শেষ মেসেজের পর ২৪ ঘণ্টার মধ্যেই শুধু সাধারণ লেখা যায়। এরপর WhatsApp-এ শুধু অনুমোদিত টেমপ্লেট।
- Meta Human Agent অনুমোদন দিলে Messenger আর Instagram-এ আপনার টিমের মানুষ ৭ দিন পর্যন্ত উত্তর দিতে পারেন। স্বয়ংক্রিয় মেসেজ কখনো এটা ব্যবহার করে না।
- কেউ STOP লিখলে তার জন্য ওই চ্যানেল বন্ধ হয়, আর সময় ও লেখা প্রমাণ হিসেবে থাকে।
- আগে থেকে সম্মতি না নিয়ে কাউকে প্রথমে মেসেজ দেবেন না। কেনা নম্বরের তালিকায় পাঠালে নম্বর বন্ধ হয়ে যেতে পারে।

## কাজ না করলে

| কী দেখছেন | কী করবেন |
| --- | --- |
| "The sign-in at Meta has ended" | আবার যুক্ত করুন। নিজের অ্যাপ হলে মেয়াদ ছাড়া নতুন টোকেন বানান |
| মেসেজ যায়, কিন্তু আসে না | Settings, WhatsApp-এ Refresh চাপুন আর উপরের নোট দেখুন। এজেন্সি হলে "Set the addresses at Meta" বাটনে আবার চাপুন, আর অ্যাপ Live আছে কি না দেখুন |
| Error 200 বা অনুমতি নেই | অ্যাপের Advanced Access এখনো নেই, অথবা system user-কে messaging account দেওয়া হয়নি |
| টেমপ্লেট বাতিল | কারণটা পাশেই লেখা থাকে। লেখা বদলে আবার পাঠান |
| মান (quality) কম | প্রচারের মেসেজ কমান, শুধু যাঁরা চেয়েছেন তাঁদের পাঠান। কথাবার্তার উত্তর তবু যাবে |
