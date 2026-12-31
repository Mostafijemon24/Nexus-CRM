// What the quick check of a website looks for in the page. It runs in a thread of its own, see server/apart.ts.

/** area, weight, what is good, what is missing, why it matters */
export const CHECKS: Record<string, [string, number, string, string, string]> = {
  https: ['Speed and safety', 3, 'The website is encrypted', 'The website is not encrypted', 'Browsers warn visitors when a website has no certificate.'],
  redirect: ['Speed and safety', 1, 'The old http address leads to the safe one', 'The old http address does not lead to the safe one', 'Visitors who type the address by hand can land on the unsafe version.'],
  fast: ['Speed and safety', 3, 'The first answer comes quickly', 'The first answer takes long', 'Many visitors leave when nothing appears within a few seconds.'],
  small: ['Speed and safety', 1, 'The page itself is light', 'The page itself is heavy', 'A heavy page costs time and data on a phone.'],
  title: ['Found in search', 3, 'The page has a good title', 'The title is missing, too short or too long', 'The title is the blue line in search results.'],
  about: ['Found in search', 2, 'The page has a description for search results', 'The description for search results is missing, too short or too long', 'It is the text under the title that makes people click.'],
  h1: ['Found in search', 2, 'The page has one clear main heading', 'The page has no clear main heading', 'It tells people and search engines what the page is about.'],
  index: ['Found in search', 3, 'Search engines may show the page', 'The page tells search engines not to show it', 'Nobody can find a page that hides itself.'],
  schema: ['Found in search', 2, 'The page gives search engines facts about the business', 'The page gives search engines no facts about the business', 'Structured data helps to show opening hours, address and reviews in search.'],
  sitemap: ['Found in search', 1, 'There is a sitemap', 'There is no sitemap', 'It helps search engines to find every page.'],
  alt: ['Found in search', 1, 'Pictures are described', 'Many pictures are not described', 'Descriptions help blind people and picture search.'],
  viewport: ['Works on phones', 3, 'The page fits phones', 'The page is not made for phones', 'More than half of all visits come from phones.'],
  share: ['Works on phones', 1, 'The page looks good when it is shared', 'The page has no picture and title for sharing', 'Links in chats and on social media look empty without them.'],
  icon: ['Works on phones', 1, 'The website has its own icon', 'The website has no icon', 'The icon helps people to find the tab and the bookmark again.'],
  phone: ['Easy to contact', 3, 'People can call with one tap', 'The phone number cannot be tapped', 'On a phone one tap must be enough to call.'],
  form: ['Easy to contact', 3, 'People can write from the page', 'There is no form or email link on the page', 'Many people do not want to call.'],
  book: ['Easy to contact', 2, 'People can book online', 'There is no way to book online', 'People book in the evening too, when nobody answers the phone.'],
  place: ['Easy to contact', 1, 'The page shows where the business is', 'The page does not show where the business is', 'Local customers look for the address first.'],
};
const attr = (h: string, re: RegExp) => re.exec(h)?.[1]?.replace(/\s+/g, ' ').trim() || '';
const meta = (h: string, name: string) => { const t = h.match(/<meta\b[^>]*>/gi)?.find(x => new RegExp(`(name|property)\\s*=\\s*["']?${name}["'\\s>]`, 'i').test(x)); return t ? attr(t, /content\s*=\s*"([^"]*)"/i) || attr(t, /content\s*=\s*'([^']*)'/i) : '' };
export function judge(h: string, x: { https: boolean; redirect: boolean; ms: number; sitemap: boolean }): { key: string; ok: boolean; note?: string }[] {
  const title = attr(h, /<title[^>]*>([\s\S]*?)<\/title>/i), about = meta(h, 'description'), h1 = (h.match(/<h1\b/gi) || []).length, imgs = h.match(/<img\b[^>]*>/gi) || [], alt = imgs.filter(i => /\balt\s*=/i.test(i)).length, size = Buffer.byteLength(h), words = h.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ');
  const ok: Record<string, [boolean, string?]> = {
    https: [x.https], redirect: [x.redirect], fast: [x.ms < 1500, `${(x.ms / 1000).toFixed(1)} s`], small: [size < 500_000, `${Math.round(size / 1000)} KB`], title: [title.length >= 10 && title.length <= 70, title.slice(0, 120)], about: [about.length >= 50 && about.length <= 170, about.slice(0, 200)], h1: [h1 === 1, String(h1)],
    index: [!/noindex/i.test(meta(h, 'robots'))], schema: [/application\/ld\+json|itemtype\s*=\s*["']https?:\/\/schema\.org/i.test(h)], sitemap: [x.sitemap], alt: [!imgs.length || alt / imgs.length >= .8, `${alt}/${imgs.length}`], viewport: [/width\s*=\s*device-width/i.test(meta(h, 'viewport'))], share: [!!meta(h, 'og:title') && !!meta(h, 'og:image')], icon: [/<link\b[^>]*rel\s*=\s*["'][^"']*icon/i.test(h)],
    phone: [/href\s*=\s*["']tel:/i.test(h)], form: [/<form\b(?![^>]*(search|role=["']search))/i.test(h) || /href\s*=\s*["']mailto:/i.test(h) || /<iframe\b[^>]*form/i.test(h)], book: [/(calendly|\/book(ing)?\b|book (now|online|a|an)|appointment|schedule (a|an|your|now)|reserve|termin buchen|reservar|cita)/i.test(words)], place: [/(maps\.google|google\.[a-z.]+\/maps|goo\.gl\/maps|PostalAddress|<address\b)/i.test(h)] };
  return Object.keys(CHECKS).map(key => ({ key, ok: ok[key]![0], ...(ok[key]![1] ? { note: ok[key]![1] } : {}) }));
}
