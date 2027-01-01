// Motion: what CSS alone cannot do. One kind of element has one movement; the rules are in docs/MOTION.md.
// Nothing here changes what a click does, only how it looks. With "reduce motion" on, everything appears at once.
const moCalmQ=matchMedia('(prefers-reduced-motion:reduce)'),moCalm=()=>moCalmQ.matches;
/** A class for a moment. */
const moFor=(el,c,ms)=>{if(!el)return;el.classList.remove(c);void el.offsetWidth;el.classList.add(c);setTimeout(()=>el.classList.remove(c),ms)};
let moXY=null,moN=0;

/* Ripple: every button, from the place that was pressed */
document.addEventListener('pointerdown',e=>{moXY=[e.clientX,e.clientY,Date.now()];const b=e.target.closest?.('.btn,.iconbtn');if(!b||b.disabled||e.button||moCalm())return;
const r=b.getBoundingClientRect(),z=r.width/(b.offsetWidth||1)||1,x=(e.clientX-r.left)/z,y=(e.clientY-r.top)/z,s=document.createElement('span');s.className='mo-rip';s.setAttribute('aria-hidden','true');
s.style.cssText=`--x:${x}px;--y:${y}px;--d:${2*Math.hypot(Math.max(x,r.width/z-x),Math.max(y,r.height/z-y))}px`;b.append(s);setTimeout(()=>s.remove(),620)},true);

/* A button that sends: ring while it works, tick when the server said yes */
const moText=b=>b.textContent.trim();let moTick=null,moWas=null;
const moShow=(b,c,ms)=>{b.classList.add(c);if(ms)setTimeout(()=>b.classList.remove(c),ms)};
const moSend=b=>{if(!b?.classList?.contains('btn'))return;b._mo=moN;clearTimeout(b._mot);b._mot=setTimeout(()=>b.classList.add('mo-busy'),130)};
const moFree=b=>{clearTimeout(b._mot);b.classList.remove('mo-busy')};
const moSent=(f,b)=>{if(!b?.classList?.contains('btn'))return;const bad=f._moBad;f._moBad=null;if(bad){$$('.errmsg,.ferr',f).forEach(x=>x.remove());$$('.err',f).forEach(x=>x.classList.remove('err'))}if(moN===b._mo)return;moTick={f:f.dataset.form||'',t:moText(b),bad:bad||[],end:Date.now()+1100};moFree(b);moTicks()};
/** Shows the tick on the button as it is now, also when the screen was drawn again. */
const moTicks=()=>{const k=moTick,left=k?k.end-Date.now():0;if(left<200){moTick=null;return}if(!k.f)return;const f=$(`[data-form="${CSS.escape(k.f)}"]`),b=f&&$$('.btn[type=submit]',f).find(b=>moText(b)===k.t);if(b&&!b.classList.contains('mo-done'))moShow(b,'mo-done',left);
if(f)for(const n of k.bad){const i=f.querySelector(`[name="${CSS.escape(n)}"]`);if(i&&!i.classList.contains('err'))moShow(i,'mo-ok',left+900)}};
/** A field that is not right shakes once. */
const moErr=(f,i)=>{(f._moBad||=[]).includes(i.name)||f._moBad.push(i.name);moFor(i.closest('.pwbox,.otp')||i,'mo-shake',420)};

/* What cannot be taken back is held down. Keyboards and screen readers press it once; a second tap also works. */
const moHolds=()=>$$('#layer .btn.danger[type=submit]').forEach(b=>b.classList.add('mo-hold'));
let moHeld=null;const moLet=()=>{if(!moHeld)return;clearTimeout(moHeld.t);moHeld.b.classList.remove('on');moHeld=null};
document.addEventListener('pointerdown',e=>{const b=e.target.closest?.('.mo-hold');moLet();if(!b||b.disabled||e.button||moCalm())return;b._held=false;b.classList.add('on');moHeld={b,t:setTimeout(()=>{moLet();if(!b.isConnected||b.disabled)return;b._held=true;b.form?.requestSubmit(b)},900)}});
for(const t of['pointerup','pointercancel','blur'])addEventListener(t,moLet);document.addEventListener('pointermove',e=>{if(moHeld&&!e.target.closest?.('.mo-hold'))moLet()});
document.addEventListener('contextmenu',e=>{if(e.target.closest?.('.mo-hold'))e.preventDefault()});
document.addEventListener('click',e=>{const b=e.target.closest?.('.mo-hold');if(!b||!e.detail||moCalm())return;if(b._held){b._held=false;e.preventDefault();return}const n=Date.now(),d=n-(b._tap||0);if(d>600&&d<6000)return;e.preventDefault();if(d<=600)return;b._tap=n;const f=b.parentElement;$('.mo-hint',f)?.remove();f.insertAdjacentHTML('afterbegin',`<span class="mo-hint" role="status">Hold the button, or press it once more.</span>`)},true);

/* The mark of tabs, steps and menus slides from the old place to the new one */
const MOBAR='.tabs,.seg,.subnav,.nav,.mbobar',moOn=b=>b?.querySelector('[aria-selected=true],[aria-pressed=true],[aria-current=page],[aria-current=true]');let moWatch=null;
const moSlide=w=>{const b=w.b.isConnected?w.b:$$(w.sel).find(x=>{const o=moOn(x);return o&&moText(o)===w.t});const o=moOn(b);if(!o||moText(o)!==w.t||o===w.o)return;const r=o.getBoundingClientRect();if(!r.width||!r.height)return;const past=w.at?Date.now()-w.at:0;if(past>340)return;w.at||=Date.now();w.o=o;
const z=r.width/(o.offsetWidth||1)||1;for(const[k,v]of[['--fx',(w.r.left-r.left)/z+'px'],['--fy',(w.r.top-r.top)/z+'px'],['--fw',w.r.width/r.width],['--fh',w.r.height/r.height]])o.style.setProperty(k,v);o.style.setProperty('--mo-past',-past+'ms');o.classList.add('mo-slide');setTimeout(()=>o.classList.remove('mo-slide'),380-past)};
document.addEventListener('click',e=>{const c=e.target.closest?.('button,a'),b=c?.closest(MOBAR);if(!b||moCalm())return;const o=moOn(b);if(!o||o===c||b.matches('.seg.wrap'))return;moWatch?.off();const w={b,sel:MOBAR.split(',').find(s=>b.matches(s)),t:moText(c),r:o.getBoundingClientRect()};if(!w.t)return;
const m=new MutationObserver(()=>moSlide(w)),end=setTimeout(()=>m.disconnect(),2500);w.off=()=>{m.disconnect();clearTimeout(end)};moWatch=w;m.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['aria-selected','aria-pressed','aria-current']})},true);

/* One screen hands over to the next */
const moBefore=keep=>{if(keep||moCalm())return null;const s=$('#view>.sk');if(!s)return null;const r=s.getBoundingClientRect(),g=s.cloneNode(true);g.classList.add('mo-ghost');g.style.cssText=`left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;margin:0`;return g};
const moAfter=(keep,g)=>{const v=$('#view');if(!v)return;moTicks();moMarks();if(moCalm())return;if(!keep){v.classList.add('mo-in');setTimeout(()=>v.classList.remove('mo-in'),1500);$$('.rpnews',v).forEach(x=>x.classList.add('mo-list'))}if(g){g.setAttribute('aria-hidden','true');document.body.append(g);setTimeout(()=>g.remove(),270)}
for(const i of $$('img[loading=lazy]',v)){if(i.complete||i.closest('.stage'))continue;i.classList.add('mo-img');const ok=()=>{i.classList.add('mo-clear');i.classList.remove('mo-img');setTimeout(()=>i.classList.remove('mo-clear'),500)};i.addEventListener('load',ok,{once:true});i.addEventListener('error',ok,{once:true})}};

/* Windows come from what was pressed, and leave a short trace when they close */
const moLayer=()=>{const l=$('#layer'),was=!!l.innerHTML;document.querySelectorAll('.mo-bye').forEach(x=>x.remove());queueMicrotask(()=>{moHolds();if(was||moCalm())return;const p=moXY&&Date.now()-moXY[2]<1500?moXY:null;l.style.setProperty('--mx',p?(p[0]-innerWidth/2)*.3+'px':'0px');l.style.setProperty('--my',p?(p[1]-innerHeight/2)*.3+'px':'12px');l.classList.add('mo-open');clearTimeout(moLayer.t);moLayer.t=setTimeout(()=>l.classList.remove('mo-open'),700)})};
const moBye=()=>{const s=$('#layer>.scrim');if(!s||moCalm())return;const top=$('.mb',s)?.scrollTop||0,a=$$('input,textarea,select',s),g=s.cloneNode(true),b=$$('input,textarea,select',g);a.forEach((x,i)=>{if(x.type==='file')return;if(x.type==='password')b[i].value='•'.repeat(x.value.length);else{b[i].value=x.value;b[i].checked=x.checked}});
for(const x of[g,...$$('[id],[name],[data-form],[data-act],[data-go],[role]',g)])for(const k of['id','name','data-form','data-act','data-go','data-scrim','role','aria-modal'])x.removeAttribute(k);g.classList.add('mo-bye');g.inert=true;g.setAttribute('aria-hidden','true');document.body.append(g);const m=$('.mb',g);if(m)m.scrollTop=top;setTimeout(()=>g.remove(),190)};
const moPop=(p,r)=>{const q=p.getBoundingClientRect(),up=q.bottom<=r.top+1;p.style.setProperty('--ox',Math.max(0,Math.min(q.width,r.left+r.width/2-q.left))+'px');p.style.setProperty('--oy',up?'100%':'0%');p.style.setProperty('--od',up?'6px':'-6px')};

/* Short messages: a tick that is drawn when something worked, a few sparks when a deal is won, and the copy button itself says so */
const MOYES=/^(?!.*\b(not|no|could|cannot|failed|error|wrong|again)\b).*\b(saved|sent|copied|added|created|removed|deleted|moved|done|updated|connected|published|approved|restored|imported|booked|paid|changed|marked|liked|invited|started|renewed|accepted|finished|on its way)\b/i;
const moToast=(d,t)=>{t=String(t);if(!MOYES.test(t))return;const c=document.createElement('span');c.className='mo-ok1';c.setAttribute('aria-hidden','true');d.classList.add('mo-yes');d.prepend(c);if(moCalm())return;if(t==='Marked as won')for(let i=0;i<14;i++){const s=document.createElement('i'),a=i/14*6.283,n=26+i%3*12;s.className='mo-bit';s.style.cssText=`--bx:${Math.cos(a)*n}px;--by:${Math.sin(a)*n}px;--b:var(--c${i%4+1})`;c.append(s)}
if(t==='Copied'&&EL?.isConnected){const b=EL,i=$('.i',b);if(i&&!b.classList.contains('mo-copied')){const o=i.cloneNode(true);i.outerHTML=ic('check');b.classList.add('mo-copied');setTimeout(()=>{b.classList.remove('mo-copied');const n=$('.i',b);if(n)n.replaceWith(o)},1500)}}};
const moOff=d=>{if(moCalm())return d.remove();d.classList.add('mo-off');setTimeout(()=>d.remove(),190)};

/* Stars, hearts, sun and moon, things that load again */
let moMark=null;const moMarks=()=>{const m=moMark;if(!m||Date.now()>m.end){moMark=null;return}const b=$(m.sel);if(b?.getAttribute('aria-pressed')==='true'&&!b.classList.contains(m.c)){moFor(b,m.c,520);moMark=null}};
document.addEventListener('click',e=>{const b=e.target.closest?.('button');if(!b||moCalm())return;const a=b.dataset.act||'';
if(b.matches('.pin,.star')&&b.getAttribute('aria-pressed')==='false'){moMark={sel:`[data-act="${CSS.escape(a)}"]`,c:'mo-mark',end:Date.now()+3000};for(const t of[60,300,800])setTimeout(moMarks,t)}
else if(/^msdo:[^:]+:like$/.test(a))moMark={sel:`[data-act="${CSS.escape(a.replace(/like$/,'unlike'))}"]`,c:'mo-beat',end:Date.now()+5000};
else if(a==='theme'||$(':scope>.i-refresh-cw',b))moFor(b,'mo-spin',560)});
/** A number on a badge: when it grows the badge pops, and the bell rings. */
const MOC={};const moCount=(k,n,get)=>{const was=MOC[k];MOC[k]=n=+n||0;if(was===undefined||n<=was||moCalm())return;setTimeout(()=>{get().forEach(x=>moFor(x,'mo-pop',520));if(k==='news')$$('.rpbell').forEach(x=>moFor(x,'mo-ring',820))})};

/* Passwords and codes */
const MOEYE='<svg class="pweye" viewBox="0 0 24 24" aria-hidden="true"><path d="M2.500 12s3.500-6.500 9.500-6.500 9.500 6.500 9.500 6.500-3.500 6.500-9.500 6.500S2.500 12 2.500 12z"/><circle cx="12" cy="12" r="3.200"/><path class="l" pathLength="1" d="M4 4l16 16"/></svg>',MOPW=['Too short','Weak','Fair','Good','Strong'];
/** The two fields that field() leaves to this file. */
const moField=(f,id,n,help)=>{const[k,l,t,v='',h='']=f,lab=`<label for="${id}"><span class="lbl">${l?.html??esc(l)}</span></label>`;
if(t==='otp')return`<div class="f">${lab}<div class="otp"><input class="in" type="text" ${n} value="${esc(v)}" autocomplete="one-time-code" autocapitalize="off" spellcheck="false" data-mootp><span aria-hidden="true" data-no-tr>${'<i></i>'.repeat(6)}</span></div>${help}</div>`;
const fresh=/^At least 10/.test(String(h?.html??h));return`<div class="f">${lab}<div class="pwbox"><input class="in" type="password" ${n} value="${esc(v)}" autocomplete="${k==='password'?'new-password':'current-password'}" ${fresh?'data-mopw':''}><button type="button" class="iconbtn" data-moeye aria-pressed="false" aria-controls="${id}" aria-label="Show the password" title="Show the password">${MOEYE}</button></div>${fresh?'<div class="pwbar" data-n="" aria-live="polite"><i></i><i></i><i></i><i></i><b></b></div>':''}${help}</div>`};
/** 0 is too short, 4 is strong. It only helps to choose; the server has the last word. */
const moPower=s=>{if(!s)return'';if(s.length<10)return 0;const k=[/\p{Ll}/u,/\p{Lu}/u,/\d/,/[^\p{L}\d]/u].filter(r=>r.test(s)).length,u=new Set(s).size;let n=1+(s.length>=13)+(s.length>=17)+(k>=3);if(u<6||/^(.{1,4})\1+$/.test(s)||/password|qwerty|12345/i.test(s))n=1;return Math.min(4,n)};
document.addEventListener('click',e=>{const b=e.target.closest?.('[data-moeye]');if(!b)return;const i=b.previousElementSibling,on=i.type==='password',p=i.selectionStart;i.type=on?'text':'password';b.setAttribute('aria-pressed',on);b.setAttribute('aria-label',on?'Hide the password':'Show the password');b.title=on?'Hide the password':'Show the password';i.focus();try{i.setSelectionRange(p,p)}catch{}});
document.addEventListener('submit',e=>$$('[data-moeye][aria-pressed=true]',e.target).forEach(b=>{b.previousElementSibling.type='password';b.setAttribute('aria-pressed','false');b.setAttribute('aria-label','Show the password');b.title='Show the password'}),true);
const moOtp=i=>{const w=i.parentElement,s=i.value.replace(/\s/g,''),free=/\D/.test(s)||s.length>6;w.classList.toggle('free',free);if(free){w._s='';return}const was=w._s||'';w._s=s;const on=document.activeElement===i;let n=0;$$('i',w).forEach((c,k)=>{const d=s[k]||'';if(c.textContent!==d)c.textContent=d;c.classList.toggle('on',!!d);c.classList.toggle('now',on&&k===Math.min(s.length,5));if(d&&was[k]!==d){c.style.setProperty('--i',n++);if(!moCalm())moFor(c,'dg',900)}})};
document.addEventListener('input',e=>{const i=e.target;if(i.dataset?.mopw!=null){const b=i.closest('.f').querySelector('.pwbar'),n=moPower(i.value);b.dataset.n=n;$$('i',b).forEach((x,k)=>x.classList.toggle('on',k<n));const t=n===''?'':tr(MOPW[n]);if($('b',b).textContent!==t)$('b',b).textContent=t}else if(i.dataset?.mootp!=null)moOtp(i);moCnt(i)});
/** How many characters are left, while somebody writes in a field that has an end. */
const moCnt=i=>{const m=+i.maxLength,f=i.closest?.('.f');if(!(m>0)||m>5000||!f||i.type==='hidden'||document.activeElement!==i)return;let c=$('.mo-cnt',f);if(!c){c=document.createElement('span');c.className='mo-cnt';c.setAttribute('aria-hidden','true');c.dataset.noTr='';f.append(c)}const n=i.value.length;c.innerHTML=`<span class="mo-tick">${n}</span> / ${m}`;c.classList.toggle('near',n>=m*.85&&n<m);c.classList.toggle('full',n>=m)};
document.addEventListener('focusin',e=>{const i=e.target;if(i.dataset?.mootp!=null)moOtp(i);if(i.matches?.('.in'))moCnt(i)});document.addEventListener('focusout',e=>{const i=e.target;if(i.dataset?.mootp!=null)setTimeout(()=>moOtp(i));i.closest?.('.f')?.querySelector('.mo-cnt')?.remove()});

/* Cards on a board: the one you carry tilts, the others make room */
const MOCARD='[data-deal],[data-cat],[data-gpk]',moKey=c=>c.dataset.deal||c.dataset.cat||c.dataset.gpk;
document.addEventListener('dragstart',e=>{const c=e.target.closest?.(MOCARD);if(!c||moCalm())return;const r=c.getBoundingClientRect(),g=c.cloneNode(true);for(const k of['data-deal','data-cat','data-gpk','data-act'])g.removeAttribute(k);g.classList.add('mo-carry');g.style.width=r.width+'px';document.body.append(g);e.dataTransfer.setDragImage(g,e.clientX-r.left,e.clientY-r.top);setTimeout(()=>g.remove())});
document.addEventListener('drop',e=>{if(moCalm()||!$(MOCARD))return;const was=new Map($$(MOCARD).map(c=>[moKey(c),c.getBoundingClientRect()])),car=$(MOCARD.split(',').map(s=>s+'.drag').join());if(car){const r=was.get(moKey(car));was.set(moKey(car),{left:e.clientX-r.width/2,top:e.clientY-20})}
requestAnimationFrame(()=>{for(const c of $$(MOCARD)){const a=was.get(moKey(c));if(!a)continue;const b=c.getBoundingClientRect(),x=a.left-b.left,y=a.top-b.top;if(Math.abs(x)+Math.abs(y)>2&&b.bottom>0&&b.top<innerHeight)c.animate([{transform:`translate(${x}px,${y}px)`},{transform:'none'}],{duration:340,easing:'cubic-bezier(.16,1,.3,1)'})}})},true);

/* On a phone: push a conversation aside to star it or put it away */
let moSw=null;const moShut=x=>{const w=$('.mo-sw.open');if(w&&w!==x){w.classList.remove('open');w.firstElementChild.style.transform=''}};
const moRow=c=>{if(c.parentElement.matches('.mo-sw'))return c.parentElement;const w=document.createElement('div'),x=D.rows?.find(r=>r.id===c.dataset.act.slice(3)),away=IB.tab!=='closed';w.className='mo-sw';c.before(w);w.append(c);w.insertAdjacentHTML('beforeend',`<div class="mo-swb"><button type="button" data-moset="starred" data-v="${!x?.starred}">${ic('star')}<span>${x?.starred?'Take the star away':'Star'}</span></button><button type="button" data-moset="closed" data-v="${away}">${ic(away?'archive':'inbox')}<span>${away?'Archive':'Back in the inbox'}</span></button></div>`);return w};
document.addEventListener('touchstart',e=>{const c=e.target.closest?.('.cv'),t=e.touches[0];moShut(e.target.closest?.('.mo-sw'));moSw=c&&e.touches.length===1&&c.dataset.act?.startsWith('cv:')?{c,x:t.clientX,y:t.clientY,at:c.parentElement.matches('.mo-sw.open')?144:0}:null},{passive:true});
document.addEventListener('touchmove',e=>{const s=moSw;if(!s)return;const t=e.touches[0],rtl=document.dir==='rtl'||document.documentElement.dir==='rtl',dx=(t.clientX-s.x)*(rtl?-1:1),dy=t.clientY-s.y;if(!s.on){if(Math.abs(dy)>10&&Math.abs(dy)>Math.abs(dx)){moSw=null;return}if(Math.abs(dx)<12||(dx>0&&!s.at))return;s.on=true;s.w=moRow(s.c);s.c.classList.add('go')}s.d=Math.max(0,Math.min(170,s.at-dx));s.c.style.transform=`translateX(${rtl?s.d:-s.d}px)`},{passive:true});
/* After a quick push the browser swallows the next tap, so the two buttons listen to the finger itself. */
document.addEventListener('touchend',e=>{const b=e.target.closest?.('.mo-sw.open [data-moset]'),t=e.changedTouches[0];if(b&&e.cancelable&&b.contains(document.elementFromPoint(t.clientX,t.clientY))){e.preventDefault();b.click()}},{passive:false});
for(const t of['touchend','touchcancel'])document.addEventListener(t,()=>{const s=moSw;moSw=null;if(!s?.on)return;const open=s.d>(s.at?110:56),rtl=document.documentElement.dir==='rtl';s.c.classList.remove('go');s.w.classList.toggle('open',open);s.c.style.transform=open?`translateX(${rtl?144:-144}px)`:'';s.c._moved=Date.now()});
document.addEventListener('click',async e=>{const c=e.target.closest?.('.cv');if(c&&(Date.now()-(c._moved||0)<350||c.parentElement.matches('.mo-sw.open'))){e.stopPropagation();e.preventDefault();if(Date.now()-(c._moved||0)>=350)moShut();return}const b=e.target.closest?.('[data-moset]');if(!b||b.disabled)return;b.disabled=true;const i=b.closest('.mo-sw').querySelector('.cv').dataset.act.slice(3),k=b.dataset.moset,v=b.dataset.v==='true';try{await api('POST',A('/conversations/'+i),{[k]:v});if(k==='closed')toast(v?'Moved to the archive':'Back in the inbox');await reList();pulse()}catch(x){b.disabled=false;toast(x.message)}},true);
