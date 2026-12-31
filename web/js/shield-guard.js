// Shows the server that a browser is here and not a robot. It solves a small puzzle in the background, only when the server asks for one. Nothing is stored and nobody else is asked. The same file is also the background worker.
(()=>{'use strict';
const K=new Uint32Array(64),I=new Uint32Array(8);for(let p=2,n=0;n<64;p++){let q=1;for(let i=2;i*i<=p;i++)if(p%i===0){q=0;break}if(q){if(n<8)I[n]=(Math.pow(p,1/2)%1)*4294967296;K[n++]=(Math.pow(p,1/3)%1)*4294967296}}
const W=new Uint32Array(64),mix=(H,b,o)=>{for(let i=0;i<16;i++,o+=4)W[i]=b[o]<<24|b[o+1]<<16|b[o+2]<<8|b[o+3];for(let i=16;i<64;i++){const x=W[i-15],y=W[i-2];W[i]=W[i-16]+W[i-7]+((x>>>7|x<<25)^(x>>>18|x<<14)^x>>>3)+((y>>>17|y<<15)^(y>>>19|y<<13)^y>>>10)}
let a=H[0],B=H[1],c=H[2],d=H[3],e=H[4],f=H[5],g=H[6],h=H[7];for(let i=0;i<64;i++){const t=h+((e>>>6|e<<26)^(e>>>11|e<<21)^(e>>>25|e<<7))+(e&f^~e&g)+K[i]+W[i]|0,u=((a>>>2|a<<30)^(a>>>13|a<<19)^(a>>>22|a<<10))+(a&B^a&c^B&c)|0;h=g;g=f;f=e;e=d+t|0;d=c;c=B;B=a;a=t+u|0}
H[0]+=a;H[1]+=B;H[2]+=c;H[3]+=d;H[4]+=e;H[5]+=f;H[6]+=g;H[7]+=h};
// The beginning of the text is always the same, so it is worked out once.
const solver=(token,bits)=>{const s=token+':',M=new Uint32Array(I),all=new Uint8Array(s.length);for(let i=0;i<s.length;i++)all[i]=s.charCodeAt(i);const full=s.length>>6;for(let i=0;i<full;i++)mix(M,all,i*64);const left=s.length-full*64,b=new Uint8Array(128),H=new Uint32Array(8);let n=0;
return count=>{for(let end=n+count;n<end;n++){const t=String(n),l=left+t.length;b.fill(0);b.set(all.subarray(full*64));for(let i=0;i<t.length;i++)b[left+i]=t.charCodeAt(i);b[l]=128;const two=l>55,z=(two?128:64)-4,len=(s.length+t.length)*8;b[z]=len>>>24;b[z+1]=len>>>16;b[z+2]=len>>>8;b[z+3]=len;H.set(M);mix(H,b,0);if(two)mix(H,b,64);if(bits===0||H[0]>>>32-bits===0)return n}return-1}};
if(typeof document==='undefined'){onmessage=e=>{const f=solver(e.data.token,e.data.bits);let n;while((n=f(20000))<0);postMessage(n)};return}

const wait=ms=>new Promise(r=>setTimeout(r,ms)),here=()=>new Promise(r=>requestAnimationFrame(()=>r()));
const slowly=async(t,b)=>{const f=solver(t,b);let n;while((n=f(1500))<0)await wait(0);return n};
const work=(t,b)=>new Promise(ok=>{let w;const own=()=>{try{w&&w.terminate()}catch{}slowly(t,b).then(ok)};try{w=new Worker('/js/shield-guard.js');w.onmessage=e=>{w.terminate();ok(e.data)};w.onerror=e=>{e.preventDefault&&e.preventDefault();own()};w.postMessage({token:t,bits:b})}catch{own()}});
const box=(text,more)=>{const d=document.createElement('div');d.setAttribute('role',more?'dialog':'status');if(more)d.setAttribute('aria-label',text);d.style.cssText='position:fixed;z-index:2147483000;inset-inline:12px;bottom:12px;margin:auto;max-width:360px;padding:14px 18px;border-radius:12px;background:#161a2b;color:#fff;font:15px/1.5 inherit;font-family:inherit;box-shadow:0 8px 30px #0005;text-align:center';const p=document.createElement('p');p.style.margin='0';p.textContent=text;d.append(p);document.body.append(d);return d};
const outside=async s=>{const c=s.captcha,ns={turnstile:'turnstile',hcaptcha:'hcaptcha',recaptcha:'grecaptcha'}[c.name],d=box(s.say[1],1),hold=document.createElement('div');hold.style.cssText='margin-top:12px;display:grid;place-items:center;min-height:70px';d.append(hold);
try{if(!window[ns]?.render){if(!document.querySelector(`script[src="${c.src}"]`)){const x=document.createElement('script');x.src=c.src;x.async=true;document.head.append(x)}for(let i=0;!window[ns]?.render;i++){if(i>150)throw 0;await wait(100)}}
return await new Promise((ok,no)=>{const go=()=>{try{window[ns].render(hold,{sitekey:c.key,callback:ok,'error-callback':()=>no(0)})}catch{no(0)}};go();hold.querySelector('iframe')?.focus?.()})}catch{d.firstChild.textContent=s.say[2];await wait(5000);return''}finally{d.remove()}};
const solve=async s=>{const at=Date.now();let d;const t=setTimeout(()=>{d=box(s.say[0])},1500);try{const cap=s.captcha?(clearTimeout(t),await outside(s)):'',n=await work(s.token,s.bits),left=s.wait-(Date.now()-at);if(left>0)await wait(left);return{answer:s.token+'.'+n,cap}}finally{clearTimeout(t);d&&d.remove()}};

/* The page in front of all others while the server is under attack. */
const G=document.getElementById('sd-gate');if(G){(async()=>{const s=JSON.parse(G.textContent),a=await solve(s),r=await fetch('/api/public/shield/pass',{method:'POST',headers:{'content-type':'application/json','x-nexus':'1'},body:JSON.stringify({answer:a.answer})}),j=await r.json().catch(()=>({}));if(!r.ok){await wait(5000);return location.reload()}
// Some browsers keep no cookies inside other websites. Then the pass travels in the address.
const u=new URL(location.href);if(self!==top||!navigator.cookieEnabled||u.searchParams.has('nx_ok')){u.searchParams.set('nx_ok',j.pass);location.replace(u)}else location.reload()})().catch(()=>setTimeout(()=>location.reload(),5000));return}
if(/[?&]nx_ok=/.test(location.search))try{const u=new URL(location.href);u.searchParams.delete('nx_ok');history.replaceState(null,'',u)}catch{}

const first=navigator.webdriver?'1w':'1',plain=window.fetch.bind(window),traps=[],same=u=>{try{return new URL(u,location.href).origin===location.origin}catch{return false}};
window.fetch=async(input,o)=>{if(typeof input!=='string'&&!(input instanceof URL)||!o||String(o.method||'').toUpperCase()!=='POST'||o.mode==='no-cors'||o.keepalive||!same(input))return plain(input,o);
const send=(mark,cap)=>{const h=new Headers(o.headers||{});h.set('x-shield',mark);h.set('x-shield-lang',document.documentElement.lang||'');if(cap)h.set('x-shield-captcha',cap);if(traps.some(t=>t.value))h.set('x-shield-trap','1');return plain(input,{...o,headers:h})};
let r=await send(first);for(let i=0;r.status===428&&i<3;i++){let j=null;try{j=await r.clone().json()}catch{}if(!j||!j.shield)break;const a=await solve(j.shield);r=await send(a.answer,a.cap)}return r};

/* Forms that the browser sends by itself. */
const NATIVE=/^\/(r\/[^/]+|unlock\/(form\/)?[^/]+|about|privacy\/[^/]+|partner\/([^/]+\/)?(login|join))$/,put=(f,k,v)=>{const i=document.createElement('input');i.type='hidden';i.name=k;i.value=v;f.append(i)};
addEventListener('submit',e=>{const f=e.target,u=new URL(f.getAttribute('action')||location.href,location.href);if(e.defaultPrevented||(f.getAttribute('method')||'').toLowerCase()!=='post'||u.origin!==location.origin||!NATIVE.test(u.pathname)||f._sd)return;e.preventDefault();f._sd=1;const b=e.submitter;if(b?.name)put(f,b.name,b.value);
(async()=>{try{const r=await plain('/api/public/shield/new?for='+encodeURIComponent(u.pathname),{headers:{'x-shield-lang':document.documentElement.lang||''}}),j=await r.json();if(j.shield){const a=await solve(j.shield);put(f,'_shield',a.answer);if(a.cap)put(f,'_captcha',a.cap)}else put(f,'_shield',first)}catch{put(f,'_shield',first)}HTMLFormElement.prototype.submit.call(f)})()});
addEventListener('pageshow',e=>{if(e.persisted)for(const f of document.forms)f._sd=0});
/* A field that nobody sees. Only programs fill it in. */
const trap=()=>{for(const f of document.forms){if(f._tr||f.closest('.auth,.modal,.drawer'))continue;f._tr=1;const i=document.createElement('input');i.type='text';i.name='contact_url';i.tabIndex=-1;i.autocomplete='off';i.setAttribute('aria-hidden','true');i.style.cssText='position:absolute!important;inset-inline-start:-9999px!important;width:1px;height:1px;opacity:0';f.append(i);traps.push(i)}};
if(!document.documentElement.hasAttribute('data-crm'))addEventListener('DOMContentLoaded',()=>{trap();setTimeout(trap,1500)});
})();
