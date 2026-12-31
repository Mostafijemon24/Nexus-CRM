# হিসাবের সফটওয়্যার আর অনলাইন দোকান: বাইরে আপনাকে যা করতে হবে

প্রোগ্রাম তৈরি আছে। নিচের কাজগুলো Intuit, Xero, Shopify আর WordPress-এ করতে হয়, আর শুধু অ্যাকাউন্টের মালিকই এগুলো পারেন। আসল অ্যাকাউন্ট দিয়ে এখনো পরীক্ষা করা হয়নি। তাই আগে একটা পরীক্ষার কোম্পানি বা পরীক্ষার দোকান দিয়ে শুরু করুন।

## QuickBooks Online

1. developer.intuit.com-এ ঢুকে QuickBooks Online-এর জন্য একটা অ্যাপ বানান। scope হিসেবে `com.intuit.quickbooks.accounting` বাছুন।
2. প্রোগ্রামে Provider keys, QuickBooks খুলুন। সেখানে যে return address দেখায়, সেটা অ্যাপের Redirect URIs-এ বসান।
3. development-এর client ID আর secret প্রোগ্রামে বসান। পরীক্ষার কোম্পানি বেছে সেভ করুন।
4. ফর্মটা আবার খুলুন। Address for news কপি করে Intuit-এর Webhooks-এ বসান। Customer, Invoice, Item আর Payment বাছুন। verifier token কপি করে প্রোগ্রামে বসান।
5. অ্যাকাউন্টে Payments, Accounting and shops খুলে Connect চাপুন। হিসাবের খাত, ট্যাক্স আর শুরুর তারিখ বাছুন।
6. আসল কোম্পানির জন্য আগে Intuit-এর app assessment questionnaire পূরণ করতে হয়। তারপর production-এর কি পাবেন। সেগুলো বসিয়ে আসল কোম্পানি বাছুন, সেভ করুন, আর আবার Connect করুন। Intuit প্রতি বছর প্রশ্নগুলো আবার করে। তাদের অ্যাপ স্টোরে দেওয়া লাগে না।

## Xero

1. developer.xero.com-এ My Apps খুলে একটা Web app বানান। Provider keys-এর return address Redirect URI-তে বসান।
2. client ID আর secret প্রোগ্রামে বসিয়ে সেভ করুন।
3. ফর্মটা আবার খুলুন। Address for news Xero-র Webhooks-এ বসান, আর Contacts, Invoices, Credit notes, Payments বাছুন। webhooks key প্রোগ্রামে বসিয়ে সেভ করুন। তারপরই Xero-তে Send intent to receive চাপুন।
4. অ্যাকাউন্ট যুক্ত করে খাতগুলো বাছুন।

কয়টা কোম্পানি যুক্ত করা যাবে, সেটা Xero-তে অ্যাপের প্ল্যান ঠিক করে। এই লেখার সময় ফ্রি প্ল্যানে সীমা ছিল ৫টা। Xero-র পাতায় মিলিয়ে নিন।

## Shopify

দুইটা পথ আছে।

**অনেক দোকানের জন্য একটা অ্যাপ।** Dev Dashboard-এ অ্যাপ বানান। scope দিন `read_customers`, `read_orders`, `read_products` আর `read_fulfillments`, আর Provider keys-এর return address বসান। protected customer data (নাম, ইমেইল, ফোন, ঠিকানা) দেখার অনুমতি চান। আলাদা আলাদা মালিকের দোকান হলে Shopify অ্যাপটা যাচাই করে। Provider keys-এর Address for news তিনটা privacy topic-এই বসান।

**এক দোকানের জন্য এক অ্যাপ।** দোকানের মালিক একই organization-এ অ্যাপ বানিয়ে release আর install করবেন। Accounting and shops-এ Connect Shopify চেপে "Client ID and secret of an own app" বাছুন। এখানেও protected customer data-র অনুমতি চাইতে হয়, তবে যাচাই লাগে না।

২০২৬-এর আগে দোকানের সেটিংসে বানানো অ্যাপের access token এখনো চলে। নতুন করে সেখানে আর বানানো যায় না।

`read_all_orders` অনুমতি না থাকলে শুধু শেষ ৬০ দিনের অর্ডার পড়া যায়। অনুমতিটা Shopify-এর কাছে চাইতে হয়।

## WooCommerce

1. ওয়েবসাইটে https আর WooCommerce থাকতে হবে। Settings, Permalinks-এ Plain ছাড়া অন্য কিছু বাছা থাকতে হবে।
2. Accounting and shops-এ Connect WooCommerce চেপে ঠিকানা দিন। তারপর administrator হিসেবে ওয়েবসাইটে অনুমতি দিন।
3. কোনো security plugin আটকালে হাতে কি বানান: WooCommerce, Settings, Advanced, REST API, Add key, Read/Write। তারপর "Enter the keys by hand" বাছুন।

## জেনে রাখুন

- এই দোকানগুলোর অর্ডার এখান থেকে QuickBooks বা Xero-তে যায় না। সেজন্য দোকানের নিজের সংযোগ ব্যবহার করুন, নইলে একই বিক্রি দুইবার উঠবে।
- খরচও (Money, Expenses) পাঠানো যায়। সেটিংসে চালু করে খাত বেছে নিন। রসিদের ছবিও সাথে যায়।
- Xero আগে যুক্ত করা থাকলে রসিদের ছবি পাঠাতে একবার আবার যুক্ত করুন।
- QuickBooks-এ কর আলাদা হিসাব হলে খরচটি "To compare"-এ দেখা যায়। মিলিয়ে নিন।
- রিপোর্টে এই দোকানগুলোর বিক্রি আলাদা কলামে থাকে। এখানে পাওয়া টাকার সাথে কখনো যোগ হয় না।
