-- Cards in person with the Square Terminal, beside the readers of Stripe.
alter table pay_logins drop constraint pay_logins_kind_check;
alter table pay_logins add constraint pay_logins_kind_check check (kind in ('Stripe', 'PayPal', 'Square'));
alter table payments drop constraint payments_provider_check;
alter table payments add constraint payments_provider_check check (provider in ('Stripe', 'PayPal', 'Manual', 'Gift card', 'QuickBooks', 'Xero', 'Square'));
/* code: what somebody types on the Square Terminal to connect it. device: its name at Square, known when that was done. */
alter table nt_readers add column code text, add column code_until timestamptz, add column device text;
