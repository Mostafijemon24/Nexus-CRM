# Accounting and shops: what you do outside the program

The program is ready. These steps happen at Intuit, Xero, Shopify and WordPress, because only the owner of the account can do them. Nothing here was tried with real accounts yet, so begin with a test company or a test shop.

## QuickBooks Online

1. Sign in at developer.intuit.com and create an app for QuickBooks Online. Choose the scope `com.intuit.quickbooks.accounting`.
2. In the program, open Provider keys, QuickBooks. Copy the return address shown there into Redirect URIs of the app.
3. Copy the development client ID and secret into the program. Choose the test company and save.
4. Open the form again. Copy the address for news into Webhooks at Intuit. Choose Customer, Invoice, Item and Payment. Copy the verifier token back into the program.
5. In an account, open Payments, Accounting and shops, and press Connect. Choose the accounts, the taxes and a start date.
6. For real companies, Intuit asks for the app assessment questionnaire first. After that you get production keys. Enter them, choose the real company, save, and connect again. Intuit asks the questions again every year. A listing in its app store is not needed.

## Xero

1. Sign in at developer.xero.com, open My Apps and create a Web app. Copy the return address from Provider keys into Redirect URI.
2. Copy the client ID and secret into the program and save.
3. Open the form again. Copy the address for news into Webhooks at Xero and choose Contacts, Invoices, Credit notes and Payments. Copy the webhooks key into the program and save. Only then press Send intent to receive at Xero.
4. Connect the account and choose the accounts.

The plan of the app at Xero decides how many companies can connect. The free one was limited to 5 when this was written. Check it on the page of Xero.

## Shopify

There are two ways.

**One app for many shops.** Create an app in the Dev Dashboard. Enter the scopes `read_customers`, `read_orders`, `read_products` and `read_fulfillments`, and the return address from Provider keys. Request access to protected customer data (name, email, phone, address). For shops of several owners Shopify reviews the app. Enter the address for news from Provider keys for all three privacy topics.

**One app for one shop.** The owner of the shop creates the app in the same organization, releases it and installs it. In Accounting and shops, Connect Shopify, choose "Client ID and secret of an own app". Access to protected customer data must be requested here too, but there is no review.

An access token of an app that was made in the settings of the shop before 2026 still works. New ones cannot be made there.

Without the scope `read_all_orders`, which Shopify grants on request, only orders of the last 60 days can be read.

## WooCommerce

1. The website needs https, WooCommerce, and permalinks other than Plain (Settings, Permalinks).
2. In Accounting and shops press Connect WooCommerce, enter the address, and approve it on the website as administrator.
3. If a security plugin blocks this, make a key by hand: WooCommerce, Settings, Advanced, REST API, Add key, Read/Write. Choose "Enter the keys by hand".

## Good to know

- Orders of these shops are not sent to QuickBooks or Xero from here. Use the accounting connection of the shop for that, otherwise sales are booked twice.
- Expenses (Money, Expenses) are sent too, when you switch it on and choose the accounts for them. The receipt picture goes along.
- Xero: the picture needs the scope `accounting.attachments`. Whoever connected Xero before this version has to connect once more.
- QuickBooks in the United States keeps no tax on purchases, so the whole amount is the cost. In other countries QuickBooks counts the tax itself. When its sum is different, the expense stands under "To compare".
- In reports, sales of connected shops have columns of their own and are never added to the money received here.
