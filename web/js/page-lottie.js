// Plays Lottie animations on a page. The player (lottie-web, MIT) comes from this server and is loaded only when an animation is near.
(()=>{const me=document.currentScript?.src||location.href,calm=matchMedia('(prefers-reduced-motion:reduce)').matches,had=new WeakSet();let lib=null;
const player=()=>lib||=new Promise((ok,no)=>{if(globalThis.lottie)return ok(globalThis.lottie);const s=document.createElement('script');s.src=new URL('../vendor/lottie-light.min.js',me).href;s.onload=()=>ok(globalThis.lottie);s.onerror=()=>{lib=null;no()};document.head.append(s)});
const files=new Map(),file=u=>{if(!files.has(u))files.set(u,fetch(u).then(r=>{if(!r.ok)throw 0;return r.json()}).catch(e=>{files.delete(u);throw e}));return files.get(u)};
const start=async e=>{const d=e.dataset;try{const[L,data]=await Promise.all([player(),file(d.mzLottie)]);if(!e.isConnected)return;const still=calm||d.on==='still',on=d.on||'',a=L.loadAnimation({container:e,renderer:'svg',loop:d.loop!=='0'&&on!=='scroll',autoplay:false,animationData:structuredClone(data),rendererSettings:{preserveAspectRatio:'xMidYMid meet',progressiveLoad:true}});e.firstChild?.tagName==='IMG'&&e.firstChild.remove();const s=e.querySelector('svg');s?.setAttribute('aria-hidden','true');s?.setAttribute('focusable','false');
a.setSpeed(Math.min(4,Math.max(.1,+d.speed||1)));if(still)return a.goToAndStop(a.totalFrames*.6,true);
if(on==='hover'){a.goToAndStop(0,true);e.addEventListener('pointerenter',()=>{a.play()});e.addEventListener('pointerleave',()=>a.pause());if(matchMedia('(hover:none)').matches)e.addEventListener('click',()=>a.isPaused?a.play():a.pause());return}
if(on==='scroll'){let w=0;const f=()=>{w=0;const r=e.getBoundingClientRect();a.goToAndStop(Math.min(1,Math.max(0,(innerHeight-r.top)/(innerHeight+r.height)))*(a.totalFrames-1),true)};addEventListener('scroll',()=>w||=requestAnimationFrame(f),{passive:true});return f()}
new IntersectionObserver(l=>l.at(-1).isIntersecting?a.play():a.pause(),{threshold:.1}).observe(e)}catch{e.classList.add('mz-lofail')}};
let io;const near=()=>io||=new IntersectionObserver(l=>l.forEach(x=>{if(x.isIntersecting){io.unobserve(x.target);start(x.target)}}),{rootMargin:'300px'});
const scan=()=>document.querySelectorAll('[data-mz-lottie]').forEach(e=>{if(!had.has(e)){had.add(e);near().observe(e)}});scan();
// In the page builder the page is drawn again and again.
if(document.getElementById('layer')){let w=0;new MutationObserver(()=>w||=requestAnimationFrame(()=>{w=0;scan()})).observe(document.body,{childList:true,subtree:true})}})();
