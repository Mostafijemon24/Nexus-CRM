// The builders on phones and tablets, and dragging with a finger everywhere.
// On a small screen a builder gets a bar with large buttons at the bottom. Its panels open from there: as a sheet from below on a phone, beside the page on a tablet.
// A builder says in FLB[route] what stands in the bar. Nothing of the builder itself is different on a small screen.
const FL={p:null,h:.5,cfg:null,kb:0,z:{},pin:null},FLM=matchMedia('(max-width:1100px)'),FLS=matchMedia('(max-width:700px) and (orientation:portrait)');
const flOn=()=>FLM.matches,flSheet=()=>FLS.matches,flTouch=matchMedia('(pointer:coarse)');
const flSel=(edit,up,down,dup,del,done)=>[['sliders-horizontal','Edit','flp:r'],...(up?[['arrow-up','Up',up],['arrow-down','Down',down]]:[]),...(dup?[['copy','Duplicate',dup]]:[]),['trash-2','Delete',del],['check','Done',done]];
/** What stands in the bar: a list of [icon, words, action, on]. sel: something is selected. key: what is selected, so that the panel can follow. */
const FLB={
build:()=>DS.prev?{bar:[...[['desk','monitor','Desktop'],['tab','tablet','Tablet'],['mob','smartphone','Mobile']].map(([k,i,l])=>[i,l,'ddev:'+k,DS.dev===k]),['pencil','Edit','dprev']]}:DS.sel?{key:DS.sel,sel:1,bar:flSel(1,'dmv:-1','dmv:1','ddup','ddelb','dsel:')}:{bar:[['plus','Add','fladd:Blocks',FL.p==='l'&&/Blocks|Sections/.test(DS.left)],['layers','Layers','fladd:Layers',FL.p==='l'&&DS.left==='Layers'],['palette','Style','fladd:Style',FL.p==='l'&&DS.left==='Style'],DS.k==='email'?['file-text','Details','flp:r',FL.p==='r']:['files','Pages','flpages',FL.p==='r'],['sparkles','Chat','pgchat'],['ellipsis','More','dmore']]},
form:()=>{const t=ftabNow();return t==='Build'?FB.sel?{key:FB.sel,sel:1,bar:flSel(1,'fmv:-1','fmv:1','fdup','fdel','fsel:')}:{bar:[['plus','Add','flp:l',FL.p==='l'],['files','Pages','flfp'],['settings-2','This form','flp:r',FL.p==='r'],['palette','Look','flft:Design'],['sparkles','Chat','fxchat'],['ellipsis','More','fmore']]}:t==='Design'?{bar:[['palette','Look','flp:l',FL.p==='l'],['pencil','Edit','flft:Build'],['ellipsis','More','fmore']]}:null},
'wf-edit':()=>cur('wft','Builder')!=='Builder'?null:WFL.sel?{key:WFL.sel,sel:1,bar:[['sliders-horizontal','Edit','flp:r'],['plus','Add','flp:l',FL.p==='l'],...(WFL.trig.some(t=>t.id===WFL.sel)?[]:[['copy','Duplicate','wdup']]),['trash-2','Delete','wdel'],['check','Done','wsel:']]}:{bar:[['plus','Add a step','flp:l',FL.p==='l'],['zap','Add a start','wtrig'],['play','Test','wtest'],['ellipsis','More','wmore']]},
'studio-edit':()=>TKW.sel?{key:TKW.sel,sel:1,bar:[['sliders-horizontal','Edit','flp:r'],['plus','Add','flp:l',FL.p==='l'],['check','Done','tknsel:']]}:{bar:[['plus','Add a step','flp:l',FL.p==='l'],['settings-2','Settings','flp:r',FL.p==='r']]},
'ivr-edit':()=>TKM.sel&&!TKM.try?{key:TKM.sel,sel:1,bar:[['sliders-horizontal','Edit','flp:r'],['trash-2','Delete','tkmdel'],['check','Done','tkmsel:']]}:{key:TKM.try?'try':null,bar:[['settings-2','Settings','flset'],['play','Try it','tkmtry:1']]},
document:()=>!$('.pbtop')?null:PBD?.sel?{key:PBD.sel,sel:1,bar:flSel(1,'pbmv:-1','pbmv:1','pbdup','pbdel','pbsel:')}:{bar:[['plus','Add','flp:l',FL.p==='l'],['users','Who signs','flp:r',FL.p==='r'],['ellipsis','More','docmenu:'+D.id]]}};
/* ---- The bar, the sheet and its handle ---- */
const flFmt=()=>[['bold','Bold','bold'],['italic','Italic','italic'],['underline','Underline','underline'],['link','Link','link']];
const flBar=c=>FL.type?flFmt().map(([i,l,f])=>`<button type="button" data-fmt="${f}">${ic(i)}<span>${l}</span></button>`).join('')+`<button type="button" data-act="fltyped">${ic('check')}<span>Done</span></button>`:c.bar.map(([i,l,a,on])=>`<button type="button" data-act="${esc(a)}" ${on===undefined?'':`aria-pressed="${!!on}"`}>${ic(i)}<span>${l}</span></button>`).join('');
/** Brings the bar and the panels up to date. Runs after every drawing of a screen. */
/** On a phone every row of a table becomes a card: the name on top, the rest below it with its heading. CSS does the rest. */
const flTables = () => { for (const t of $$('#view .tbl>table,#layer .tbl>table')) {
  const H = [...t.querySelectorAll('thead th')]; if (H.length < 3) continue;
  const L = H.map(h => tr((h.textContent || '').trim()));
  for (const r of t.tBodies[0]?.rows || []) {
    const C = [...r.cells]; let lead = 0;
    if (C[0]?.dataset.l !== undefined) continue;
    if (C.some(c => c.colSpan > 1)) { for (const c of C) { c.dataset.l = ''; c.classList.add('flw'); } continue; }
    C.forEach((c, i) => {
      const x = c.textContent.trim(), ctl = c.querySelector('input,button,select,a,img,svg,progress,.bar');
      c.dataset.l = L[i] || '';
      if (!x && !ctl) c.classList.add('fle');
      else if (!lead && !x) c.classList.add('flc');
      else if (!lead) { lead = 1; c.classList.add('flt1'); }
      else if (i === C.length - 1 && !L[i]) c.classList.add('fla');
    });
  }
  t.classList.add('flt');
  for (const h of H) { const x = h.querySelector('input,button'); h.classList.toggle('flk', !!x); if (x?.ariaLabel) h.dataset.l = tr(x.ariaLabel); }
} };
const flSync=()=>{flTables();drAfter();if(flTouch.matches)for(const t of $$('#dcv .db:not(.sel) [data-dedit][contenteditable=true]'))if(!t.closest('.db').matches('.sel'))t.contentEditable='false';const b=document.body,c=flOn()&&!ST.err&&$('.bld,.fb')?FLB[ST.route]?.():null,grid=!!(flOn()&&FLB[ST.route]&&$('.bld,.fb,.fbhead')),k=c?.key||null;let e=$('#fl');
b.classList.toggle('flon',grid);b.classList.toggle('flsheet',grid&&flSheet());b.classList.toggle('flnr',grid&&flSheet()&&!({build:DS,form:FB,'wf-edit':WFL}[ST.route]?.fut.length));b.classList.toggle('fldock',grid&&!flSheet());
if(!c){e?.remove();FL.p=null;FL.key=null;FL.cfg=null;flPut();return}
if(FL.route!==ST.route+'/'+ST.arg){FL.route=ST.route+'/'+ST.arg;FL.p=null;FL.key=k}
// Somebody chose another part: an open panel shows it. Beside the page there is room, so it opens by itself.
// On a phone the list of parts goes away when one was put in, so that the page can be seen.
if(k!==FL.key){FL.key=k;if(k&&FL.p==='l'&&flSheet()){FL.p=null;setTimeout(flShow)}else if(k&&(FL.p||!flSheet()))FL.p='r';else if(!k&&FL.p==='r')FL.p=null}
if(!e){e=document.createElement('div');e.id='fl';e.innerHTML=`<div class="flh" hidden><button type="button" class="flg" aria-label="Height of the panel. Arrow keys work too."><i></i></button><button type="button" class="iconbtn" data-act="flp:" aria-label="Close the panel">${ic('x')}</button></div><nav class="flb" aria-label="Tools"></nav>`;b.append(e)}
const h=flBar(c),n=$('.flb',e);if(n._h!==h){n._h=h;n.innerHTML=h}flPut()};
const flPut=()=>{const b=document.body,e=$('#fl'),s=b.style,open=!!(e&&FL.p),vh=innerHeight-FL.kb;b.classList.toggle('fll',open&&FL.p==='l');b.classList.toggle('flr',open&&FL.p==='r');if(e)$('.flh',e).hidden=!open||!flSheet();
s.setProperty('--flh',open&&flSheet()?Math.round(Math.max(170,vh*(FL.kb?Math.max(FL.h,.55):FL.h)))+'px':'0px');s.setProperty('--flkb',FL.kb+'px');
for(const a of $$('.bld>aside,.fb>aside')){const on=!b.classList.contains('flon')||open&&a.matches(FL.p==='l'?':first-child':'.canvas~aside,.fstage~aside');a.inert=!on}flFit()};
const flShow=()=>{const s=$('#dcv .sel,.ff.sel,.node.sel,.pbb.sel');s?.scrollIntoView({block:'nearest',inline:'nearest'})};
Object.assign(ACT,{flp:p=>{FL.p=FL.p===p?null:p||null;flSync();if(FL.p==='r')flShow()},fladd:t=>{const same=FL.p==='l'&&(DS.left===t||t==='Blocks'&&DS.left==='Sections');FL.p=same?null:'l';DS.left=t;ddraw('l');flSync()},
flpages:()=>pop(EL,[...DS.steps.map((x,i)=>[{html:`<span data-no-tr>${i+1}. ${esc(x.n)}</span>`},'dstep:'+i,i===DS.step?'check':'file']),['Add page','daddstep','plus'],['Rename this page','dnamestep','pencil'],...(DS.steps.length>1?[['Delete this page','ddelstep','trash-2']]:[]),['Numbers and settings','flp:r','gauge']]),
flfp:()=>pop(EL,[...FB.pages.map((p,i)=>[{html:`<span data-no-tr>${i+1}. ${esc(p.t)}</span>`},'fpage:'+i,i===FB.page?'check':'file']),['Add page','fpadd','plus'],['Page settings','fpset','settings-2']]),
flft:t=>{ST.tab.fbt=t;FL.p=null;draw()},flset:()=>{if(TKM.try){TKM.try=null;FL.p=null;draw(true)}ACT.flp('r')},
fltyped:()=>{document.activeElement?.blur();FL.type=0;flSync()},flz:()=>pop(EL,[['Fit to the screen','flzs:','maximize'],...[50,75,100,125].map(n=>[{html:`<span data-no-tr>${n}%</span>`},'flzs:'+n/100,'search'])]),flzs:v=>{FL.z[flKey()]=+v||0;flFit()}});
FLM.addEventListener('change',()=>ST.boot&&(FL.p=null,$('.bld,.fb')&&!ST.pub?draw(true):flSync()));FLS.addEventListener('change',()=>$('#fl')&&flSync());
/* The handle */
{let g=null;document.addEventListener('pointerdown',e=>{const h=e.target.closest?.('.flh');if(!h||e.target.closest('[data-act]'))return;e.preventDefault();g={y:e.clientY,h:FL.h,t:Date.now()};h.setPointerCapture(e.pointerId);document.body.classList.add('fldrag')});
document.addEventListener('pointermove',e=>{if(!g)return;FL.h=Math.min(.9,Math.max(.1,g.h+(g.y-e.clientY)/innerHeight));g.v=e.clientY-g.y;flPut()});
const end=()=>{if(!g)return;const fast=Date.now()-g.t<260&&Math.abs(g.v||0)>40;if(!g.v||Math.abs(g.v)<5)FL.h=g.h>.6?.5:.86;else if(fast?g.v>0&&g.h<.6:FL.h<.26){FL.p=null;FL.h=.5}else if(fast)FL.h=g.v<0?.86:.5;g=null;document.body.classList.remove('fldrag');flSync()};document.addEventListener('pointerup',end);document.addEventListener('pointercancel',end);
document.addEventListener('keydown',e=>{if(!e.target.closest?.('.flg'))return;const u=e.key==='ArrowUp',d=e.key==='ArrowDown';if(u||d){e.preventDefault();FL.h=Math.min(.86,Math.max(.3,FL.h+(u?.12:-.12)));flPut()}else if(e.key==='Enter'||e.key===' '){e.preventDefault();FL.h=FL.h>.6?.5:.86;flPut()}})}
/* The keyboard of the phone: the sheet stands on top of it, the bar goes away or shows the buttons for bold and links. */
const flKb=()=>{const v=window.visualViewport;if(!v)return;const k=v.scale>1.05?0:Math.max(0,Math.round(innerHeight-v.height-v.offsetTop)),kb=k>120?k:0;if(kb!==FL.kb){FL.kb=kb;document.body.classList.toggle('flkb',!!kb);if($('#fl'))flPut()}};window.visualViewport?.addEventListener('resize',flKb);window.visualViewport?.addEventListener('scroll',flKb);
document.addEventListener('focusin',e=>{const t=!!e.target.closest?.('#dcv [data-dedit]')&&flTouch.matches;if(t!==!!FL.type&&$('#fl')){FL.type=t;flSync()}});document.addEventListener('focusout',e=>{if(FL.type)setTimeout(()=>{if(!document.activeElement?.closest?.('[data-dedit]')&&$('#fl')){FL.type=0;flSync()}},60)});

/* ---- Seeing the whole page: a computer page on a phone gets smaller until it fits ---- */
const flKey=()=>ST.route==='build'?'build-'+DS.dev:ST.route,flWide=()=>ST.route!=='build'?0:DS.dev==='desk'?DS.k==='email'?640:1080:DS.dev==='tab'?768:0;
const flFit=()=>{const r=document.documentElement.style,b=ST.route==='build',cv=b?$('#dcv'):$('.wfb>.canvas'),el=cv&&$(b?'.dpage':'.flow',cv);let chip=$('#flz');if(!el||!flOn()){r.removeProperty('--flz');r.removeProperty('--flw');chip?.remove();return}
const pad=getComputedStyle(cv),av=cv.clientWidth-parseFloat(pad.paddingLeft)-parseFloat(pad.paddingRight);let w=flWide(),fit=1;if(b)fit=w>av?av/w:1;else{r.setProperty('--flz',1);w=cv.scrollWidth;fit=Math.min(1,Math.max(.4,cv.clientWidth/w))}
const own=FL.z[flKey()],z=own||(b?fit:1);FL.fit=fit;FL.now=z;r.setProperty('--flz',z);if(b)r.setProperty('--flw',w&&(w>av||own)?w+'px':'auto');
if(!chip&&$('#fl')){chip=document.createElement('button');chip.type='button';chip.id='flz';chip.dataset.act='flz';chip.setAttribute('aria-label','Size of the view');chip.title='Size of the view';$('#fl').append(chip)}if(chip){chip.hidden=b?!w&&!own:fit===1&&!own;chip.textContent=Math.round(z*100)+'%'}};
/* Two fingers make the page larger or smaller. */
document.addEventListener('touchstart',e=>{if(e.touches.length!==2||!flOn()||!e.target.closest?.('#dcv,.wfb>.canvas'))return;const[a,b]=e.touches,cv=e.target.closest('#dcv,.canvas');FL.pin={d:Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY),z:FL.now||1,cv,x:(a.clientX+b.clientX)/2-cv.getBoundingClientRect().left,y:(a.clientY+b.clientY)/2-cv.getBoundingClientRect().top,sx:cv.scrollLeft,sy:cv.scrollTop};if(typeof DG!=='undefined'&&DG&&!DG.on)dgEnd(false)},{passive:true});
document.addEventListener('touchmove',e=>{const p=FL.pin;if(!p||e.touches.length!==2)return;e.preventDefault();const[a,b]=e.touches,z=Math.min(2,Math.max(FL.fit<.4?FL.fit:.3,p.z*Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)/p.d));FL.z[flKey()]=Math.abs(z-FL.fit)<.03?0:z;flFit();p.cv.scrollLeft=(p.sx+p.x)*FL.now/p.z-p.x;p.cv.scrollTop=(p.sy+p.y)*FL.now/p.z-p.y},{passive:false});
document.addEventListener('touchend',e=>{if(e.touches.length<2)FL.pin=null});

/* ---- Dragging with a finger ----
   Browsers on phones do not drag with a finger, or each does it in its own way. Here a long press on anything that can be dragged with the mouse does the same: the screens get the same events. */
let FLT=null;const ftSend=(el,type,x,y)=>{const e=new DragEvent(type,{bubbles:true,cancelable:true,composed:true,clientX:x,clientY:y,dataTransfer:FLT.dt});return!el.dispatchEvent(e)};
/** The element that can be scrolled and lies under the finger, for a direction. */
const ftRoll=(el,ax)=>{for(let e=el;e&&e!==document.documentElement;e=e.parentElement){const s=getComputedStyle(e);if(ax==='x'?e.scrollWidth>e.clientWidth+4&&/auto|scroll/.test(s.overflowX):e.scrollHeight>e.clientHeight+4&&/auto|scroll/.test(s.overflowY))return e}return null};
const ftMove=(x,y)=>{const f=FLT;f.x=x;f.y=y;f.g.style.transform=`translate(${x-f.ox}px,${y-f.oy}px) rotate(1.5deg)`;const t=document.elementFromPoint(x,y);if(t!==f.over){if(f.over?.isConnected)ftSend(f.over,'dragleave',x,y);f.over=t;if(t)ftSend(t,'dragenter',x,y)}f.ok=!!t&&ftSend(t,'dragover',x,y);
// A finger is not exact: the gap between two columns and the edge of the screen belong to the column beside them.
if(!f.ok)for(const d of[-28,28]){const o=document.elementFromPoint(x+d,y);if(o&&ftSend(o,'dragover',x+d,y)){f.ok=true;f.over=o;f.dx=d;return}}f.dx=0};
const ftStart=()=>{const f=FLT;f.dt=new DataTransfer();const r=f.el.getBoundingClientRect();f.ox=f.x-r.left;f.oy=f.y-r.top;f.on=1;if(ftSend(f.el,'dragstart',f.x,f.y)){f.on=0;FLT=null;return}
const g=f.g=f.el.cloneNode(true);for(const a of[...g.attributes])if(/^(id|draggable)$|^data-/.test(a.name))g.removeAttribute(a.name);g.inert=true;g.classList.add('ftg');g.style.cssText+=`;width:${Math.min(r.width,320)}px;height:auto;max-height:${Math.min(r.height,180)}px;inset:0 auto auto 0;margin:0`;if(r.width>320)f.ox=Math.min(f.ox,300);if(r.height>180)f.oy=Math.min(f.oy,160);document.body.append(g);document.body.classList.add('dragging');getSelection()?.removeAllRanges();navigator.vibrate?.(12);ftMove(f.x,f.y)};
const ftEnd=drop=>{const f=FLT;if(!f)return;clearTimeout(f.t);if(f.on){if(drop&&f.ok&&f.over)ftSend(f.over,'drop',f.x+(f.dx||0),f.y);ftSend(f.el.isConnected?f.el:document.body,'dragend',f.x,f.y);f.g?.remove();document.body.classList.remove('dragging');for(const e of $$('.drop,.over'))if(e.matches('.ff,.pbb,.wtel,.lane,.cslot'))e.classList.remove('drop','over');FL.end=Date.now()}FLT=null};
document.addEventListener('pointerdown',e=>{if(e.pointerType==='mouse'||!e.isPrimary)return;const el=e.target.closest?.('[draggable=true]');if(!el||e.target.closest('input,textarea,select,[contenteditable=true],.fh')||e.target.closest('.dz,[data-srt]'))return;FLT={el,x:e.clientX,y:e.clientY,sx:e.clientX,sy:e.clientY};FLT.t=setTimeout(()=>FLT&&!FLT.on&&ftStart(),340)});
document.addEventListener('pointermove',e=>{if(!FLT||e.pointerType==='mouse')return;if(!FLT.on){if(Math.hypot(e.clientX-FLT.sx,e.clientY-FLT.sy)>9)ftEnd();return}ftMove(e.clientX,e.clientY)});
document.addEventListener('touchmove',e=>{if(FLT?.on)e.preventDefault()},{passive:false});
document.addEventListener('pointerup',()=>ftEnd(true));document.addEventListener('pointercancel',()=>ftEnd());document.addEventListener('keydown',e=>{if(e.key==='Escape')ftEnd()});
document.addEventListener('dragstart',e=>{if(e.isTrusted&&(FLT||flTouch.matches&&Date.now()-(FL.down||0)<1500)){e.preventDefault();e.stopImmediatePropagation()}},true);document.addEventListener('pointerdown',e=>{FL.down=e.pointerType==='mouse'?0:Date.now()},true);
document.addEventListener('contextmenu',e=>{if(FLT||FL.down&&e.target.closest?.('[draggable=true],[data-wdrag],[data-dnew],#dcv [data-bid]'))e.preventDefault()},true);
document.addEventListener('click',e=>{if(Date.now()-(FL.end||0)<80){e.preventDefault();e.stopImmediatePropagation()}},true);
// Near an edge the list below the finger moves on, sideways for boards and up or down for long lists.
setInterval(()=>{const f=FLT;if(!f?.on)return;const w=innerWidth,h=innerHeight,go=(ax,v)=>{const s=ftRoll(f.over,ax);if(!s)return 0;const b=ax==='x'?s.scrollLeft:s.scrollTop;if(ax==='x')s.scrollLeft+=v;else s.scrollTop+=v;return b!==(ax==='x'?s.scrollLeft:s.scrollTop)};const sy=ftRoll(f.over,'y')?.getBoundingClientRect(),t=sy?Math.max(0,sy.top):0,b=sy?Math.min(h-parseFloat(getComputedStyle(document.body).getPropertyValue('--flbar')||0),sy.bottom):h;let m=0;if(f.x<34)m=go('x',-11);else if(f.x>w-34)m=go('x',11);if(f.y<t+46)m=go('y',-11)||m;else if(f.y>b-46)m=go('y',11)||m;if(m)ftMove(f.x,f.y)},16);
