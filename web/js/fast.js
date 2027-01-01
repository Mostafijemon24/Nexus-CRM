// A screen of the menu opens the moment it is clicked. What the server answered before is shown at once, and is asked for again behind it.
// Answers are only kept in the memory of this tab. They are gone with a reload, a login or a logout.
const FA={m:new Map(),fly:new Map(),gen:0,wrote:0,peek:0,old:0,rec:null,learn:new Map(),typed:0,down:0,q:[],busy:0,warm:''},FAOLD=30*60e3,FANEW=4000;
/** Addresses that are the same for every account have "@" for the account. */
const faAt=(u,acc=ST.acc?.id)=>u.replace('@',`/api/accounts/${acc}`),faUrls=(r,acc=ST.acc?.id)=>FA.learn.get((acc||'')+r)||(FAMAP[r]?.u||[]).map(u=>faAt(u,acc));
/** Keeps an answer. The oldest ones go when there are many. */
const faPut=(u,t)=>{if(ST.pub||ST.boot?.visit||t.length>15e5||FANO.test(u))return;FA.m.delete(u);FA.m.set(u,{t,at:Date.now()});if(FA.m.size>180)FA.m.delete(FA.m.keys().next().value)};
/** While a screen of the menu opens: the kept answer, or the one that is already on its way. Nothing when it has to be asked for. */
const FANO=/\/pulse\b|\/report\/me$|^\/api\/boot/;
const faTake=async u=>{if(FANO.test(u))return;if(FA.rec&&!FA.rec.includes(u))FA.rec.push(u);if(!FA.peek)return;const e=FA.m.get(u);if(e&&Date.now()-e.at<FAOLD){FA.old=Math.min(FA.old,e.at);return JSON.parse(e.t)}const f=FA.fly.get(u);if(f)try{return JSON.parse(await f)}catch{return}FA.peek=0};
/** Something was changed: kept answers about the same thing are not shown any more. */
const faWrote=u=>{if(/^\/api\/auth\//.test(u))return faClear();if(/^\/api\/me\b|\/seen$/.test(u))return;FA.gen++;FA.wrote++;const k=(/^\/api\/accounts\/[^/]+\/[^/?]+/.exec(u)||/^\/api\/[^/]+\/[^/?]+/.exec(u)||[u])[0];for(const x of FA.m.keys())if(x.startsWith(k))FA.m.delete(x);setTimeout(faWarm,2500)};
const faClear=()=>{FA.gen++;FA.m.clear();FA.warm=''};
/** Asks for an answer before, or behind, a screen. It does not count as work of the person, unless they have just clicked. */
const faAsk=(u,own)=>{const o=FA.fly.get(u);if(o)return o;const g=FA.gen,f=fetch(u,{priority:own?'auto':'low',headers:{'x-nexus':'1',...(own&&Date.now()-RP.last<6e4?{}:{'x-idle':'1'})}}).then(async r=>{const t=await r.text();if(!r.ok)throw Object.assign(Error(t),{status:r.status});JSON.parse(t);if(g===FA.gen)faPut(u,t);return t}).finally(()=>FA.fly.delete(u));f.catch(()=>{});FA.fly.set(u,f);return f};
/** Screens that may be shown from what is kept: those of the menu, and a contact. Editors always load. */
const faMay=()=>!ST.pub&&!ST.boot?.visit&&!SCREENS[ST.route].full&&(!ST.arg&&!!navGroup(ST.route)||ST.route==='contact');
const faSoon=p=>Promise.race([p.then(()=>1,()=>1),new Promise(r=>setTimeout(r,0,0))]);
/** Somebody is writing, dragging or has something open. Then nothing is exchanged under their hands. */
const faBusy=()=>FA.typed||FA.down||popEl||$('#layer').innerHTML||typeof RPT==='object'&&RPT.p!=null||document.activeElement?.closest?.('#view')&&document.activeElement.matches('input:not([type=search]),textarea,select,[contenteditable]');
/** Behind a screen that was shown from what is kept: asks again, and draws only when something is different. */
const faBehind=async(n,urls)=>{const w=FA.wrote,was=urls.map(u=>FA.m.get(u)?.t);let l;try{l=await Promise.all(urls.map(u=>faAsk(u,1)))}catch(e){if(n===seq&&e.status&&w===FA.wrote)render(true);return}
if(n!==seq||w!==FA.wrote||l.every((t,i)=>t===was[i]))return;while(faBusy()){await new Promise(r=>setTimeout(r,400));if(n!==seq||w!==FA.wrote||FA.typed)return}
FA.peek=1;FA.old=Infinity;let d;try{d=await SCREENS[ST.route].load()}catch{return}finally{FA.peek=0}if(n===seq&&w===FA.wrote&&!FA.typed){D=d||{};draw(true)}};
for(const e of['input','change'])document.addEventListener(e,x=>{if(x.target.closest?.('#view')&&x.target.type!=='search')FA.typed=1},true);
addEventListener('pointerdown',()=>FA.down=1,true);for(const e of['pointerup','pointercancel','dragend'])addEventListener(e,()=>FA.down=0,true);

/* ---- Before the click ---- */
/** In an account with health data nothing is asked for that nobody wanted to see, because every look is written down there. */
const faQuiet=()=>ST.pub||ST.boot?.visit||!ST.boot?.me||ST.boot.must||ST.level==='sub'&&(RP.acc!==ST.acc?.id||RP.hipaa)||navigator.connection?.saveData||/2g/.test(navigator.connection?.effectiveType||'');
const faPre=(r,age=8000,acc)=>{const[a,b]=r.split('/');if(!Object.hasOwn(ROUTES,a)||!can(a)||b&&a!=='contact')return[];return b?[]:faUrls(a,acc).filter(u=>!FA.fly.has(u)&&!(Date.now()-FA.m.get(u)?.at<age))};
const faHit=e=>{const b=e.target.closest?.('[data-go]');return b&&b.dataset.go};
let faT;document.addEventListener('pointerover',e=>{const r=faHit(e);clearTimeout(faT);if(r&&e.pointerType!=='touch'&&!faQuiet())faT=setTimeout(()=>faPre(r).forEach(u=>faAsk(u)),35)});
document.addEventListener('pointerdown',e=>{const r=faHit(e);if(r&&ST.boot?.me&&!ST.boot.visit&&!ST.pub)faPre(r,FANEW).forEach(u=>faAsk(u,1))},true);
document.addEventListener('focusin',e=>{const r=faHit(e);if(r&&!faQuiet())faPre(r).forEach(u=>faAsk(u))});
const faStep=async()=>{if(FA.busy>1)return;const u=FA.q.shift();if(!u)return;FA.busy++;if(!document.hidden&&!faQuiet()&&!FA.m.has(u))await faAsk(u).catch(()=>{});FA.busy--;setTimeout(faStep,30)};
/** When nothing is going on: what stands in the menu, first the pages beside this one. */
const faWarm=()=>{if(faQuiet()||document.hidden)return;const near=(navGroup(ST.route)?.[2]||[]),l=[...(Array.isArray(near)?near.map(x=>x[0]):[]),...menu(ST.level).filter(Array.isArray).map(first)].filter(Boolean);FA.q=[...new Set(l.flatMap(r=>faPre(r,10*60e3)))];for(let i=0;i<2;i++)faStep()};
let faW;const faShown=()=>{const k=ST.level+(ST.acc?.id||'')+navGroup(ST.route)?.[0];if(k===FA.warm)return;clearTimeout(faW);faW=setTimeout(()=>(window.requestIdleCallback||setTimeout)(()=>{if(faQuiet())return;FA.warm=k;faWarm()}),700)};
