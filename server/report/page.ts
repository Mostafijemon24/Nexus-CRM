// What the marketing audit reads in the public website of a business. It runs in a thread of its own, see server/apart.ts.
const strip = (s: string) => s.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim(), attr = (h: string, tag: RegExp, a: string) => { for (const m of h.match(tag) || []) { const x = new RegExp(`\\b${a}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(m); if (x) return (x[2] ?? x[3] ?? x[4] ?? '').trim() } return '' };
const SOCIAL: [string, RegExp][] = [['Facebook', /facebook\.com\//i], ['Instagram', /instagram\.com\//i], ['LinkedIn', /linkedin\.com\//i], ['YouTube', /youtube\.com\//i], ['TikTok', /tiktok\.com\//i]];
export function facts(i: { html: string; phone?: string; name: string; city?: string }) {
  // A < without an end is no tag. Without these, looking for tags stays quick.
  const H = i.html.replace(/<(?![^<>]*>)/g, ' '), txt = strip(H), low = txt.toLowerCase(), imgs = H.match(/<img\b[^>]*>/gi) || [], ld = [...H.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]!).join(' ');
  return {
    title: strip(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(H)?.[1] || ''), desc: attr(H, /<meta\b[^>]*name\s*=\s*["']?description[^>]*>/gi, 'content'), h1: (H.match(/<h1\b/gi) || []).length, imgs: imgs.length, alt: imgs.filter(x => /\balt\s*=\s*("[^"]+"|'[^']+')/i.test(x)).length, words: txt.split(' ').length, asks: (txt.match(/\?/g) || []).length,
    phones: /<meta\b[^>]*name\s*=\s*["']?viewport/i.test(H), book: /<form\b|embed\.js|\/book\/|\/f\/|calendly|booking/i.test(H), tel: /href\s*=\s*["']?tel:/i.test(H), hidden: /<meta\b[^>]*name\s*=\s*["']?(robots|googlebot)[^>]*noindex/i.test(H), faq: /FAQPage/.test(ld), reviews: /review|testimonial|rating|trustpilot/i.test(txt), social: SOCIAL.filter(([, r]) => r.test(H)).map(x => x[0]),
    data: /"@type"\s*:\s*(\[[^\]]*)?"[^"]*(Business|Organization|Clinic|Dentist|Physician|Store|Restaurant|Service|Attorney|Contractor|Salon)/i.test(ld),
    samePhone: !!i.phone && H.replace(/[^\d]/g, '').includes(i.phone.replace(/\D/g, '').slice(-8)), sameName: low.includes(i.name.toLowerCase()), sameCity: !!i.city && low.includes(i.city.toLowerCase()),
  };
}
