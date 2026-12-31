// Money math, written once for the browser and the server, so that a total on the screen is always the total that is charged.
// Amounts are whole numbers in the smallest unit of the currency: 12.50 USD is 1250, 500 JPY is 500.
const M0=new Set(['BIF','CLP','DJF','GNF','ISK','JPY','KMF','KRW','MGA','PYG','RWF','UGX','VND','VUV','XAF','XOF','XPF']),M3=new Set(['BHD','JOD','KWD','OMR','TND']);
const mdec=c=>M0.has(c)?0:M3.has(c)?3:2,mout=(n,c)=>(Number(n)||0)/10**mdec(c);
/** What somebody typed, as a whole number. null when it is not an amount. */
const mread=(v,c)=>{const s=String(v??'').trim().replace(/\s/g,'').replace(/,(?=\d{3}(\D|$))/g,'').replace(',','.');if(!/^\d{1,12}(\.\d*)?$/.test(s))return null;const n=Math.round(Number(s)*10**mdec(c)+1e-7);return Number.isSafeInteger(n)?n:null};
const mfmt=(n,c,l='en')=>{const v=mout(n,c),d=Number.isInteger(v)?0:mdec(c);return new Intl.NumberFormat(l,{style:'currency',currency:c||'USD',currencyDisplay:'narrowSymbol',minimumFractionDigits:d,maximumFractionDigits:d}).format(v)};
/** doc: { items: [{ qty, price, taxed }], discount: { k: 'percent' | 'amount', v }, taxes: [{ name, rate, included }] }. A percent is kept in hundredths: 12.5% is 1250. */
const msums=doc=>{
const lines=(doc.items||[]).map(i=>Math.round((Number(i.qty)||0)*(Number(i.price)||0))),sub=lines.reduce((a,b)=>a+b,0),d=doc.discount,v=Math.max(0,Number(d?.v)||0),off=!d||!v?0:Math.min(sub,d.k==='percent'?Math.round(sub*Math.min(v,10000)/10000):Math.round(v));
const taxed=lines.reduce((a,x,i)=>a+(doc.items[i].taxed===false?0:x),0),base=sub?taxed-off*taxed/sub:0,inr=(doc.taxes||[]).filter(t=>t.included).reduce((a,t)=>a+Number(t.rate),0),net=base/(1+inr/100);
const taxes=(doc.taxes||[]).map(t=>({name:t.name,rate:Number(t.rate),included:!!t.included,amount:Math.round(net*Number(t.rate)/100)})),add=taxes.filter(t=>!t.included).reduce((a,t)=>a+t.amount,0);
return{lines,subtotal:sub,discount:off,taxes,tax:taxes.reduce((a,t)=>a+t.amount,0),total:sub-off+add}};
