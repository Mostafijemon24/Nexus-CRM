// Finding people by what they bought in a shop outside. This file imports nothing, so the contact list and the campaigns can both use it.
const O = `from bk_orders o where o.contact_id = c.id and not o.test and o.money <> 'Cancelled'`;
/** Each one is a condition on a contact that is called c. */
export const SHOP_IS: Record<string, string> = {
  bought: `exists (select 1 ${O})`, never: `not exists (select 1 ${O})`, repeat: `(select count(*) ${O}) > 1`,
  recent: `exists (select 1 ${O} and o.placed_at > now() - interval '30 days')`, lapsed: `exists (select 1 ${O}) and not exists (select 1 ${O} and o.placed_at > now() - interval '90 days')`,
  cart: `exists (select 1 from bk_carts k where k.contact_id = c.id and k.state = 'Left' and k.changed_at > now() - interval '30 days')`, agreed: `exists (select 1 from bk_people p where p.contact_id = c.id and p.agreed)`,
};
/** They bought something with this word in its name. */
export const BOUGHT = `exists (select 1 from bk_orders o cross join lateral jsonb_array_elements(o.items) i where o.contact_id = c.id and not o.test and o.money <> 'Cancelled' and position(lower(?) in lower(i->>'name')) > 0)`;
