/* Small ends of many screens. First: the question before something is booked on a closed day or for somebody who is away. */
const enAsk=l=>new Promise(yes=>{const d=document.createElement('dialog');d.className='enask';d.setAttribute('aria-labelledby','enaskh');let ok=false;
d.innerHTML=`<h2 id="enaskh">Book anyway?</h2>${l.map(n=>`<p>${ic('triangle-alert')}<span><span>${esc(n.text)}</span>${n.more?` <b data-no-tr>${esc(String(n.more).replace(/\d{4}-\d\d-\d\d(?!T)/g,d=>new Date(d+"T12:00:00Z").toLocaleDateString(loc(),{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"})))}</b>`:''}</span></p>`).join('')}<div class="mf">${btn('Choose another time')}${btn('Book anyway',{v:'pri'})}</div>`;
d.addEventListener('keydown',e=>e.stopPropagation());d.addEventListener('close',()=>{d.remove();yes(ok)});const[a,b]=d.querySelectorAll('button');a.onclick=()=>d.close();b.onclick=()=>{ok=true;d.close()};document.body.append(d);d.showModal();b.focus()});

/* What was typed into a long form and not saved is kept in this window until it is saved or thrown away. The profile screens have their own way (profile.js). */
const ENDR=new Map,ENOWN=/^(x|mbles|mePw|tkask|.*try|ppigo|cmd)$/,ENOFF=new Set(['ca-article','sh-post','login','signup','forgot','invite','reset','setup']);let enOn=false;
const enCtl=f=>$$('input[name],select[name],textarea[name]',f).filter(e=>!/^(password|file|hidden|submit|button)$/.test(e.type)&&!e.dataset.ch&&!e.disabled&&!e.readOnly),
enOld=e=>/^(checkbox|radio)$/.test(e.type)?e.defaultChecked:e.tagName==='SELECT'?([...e.options].find(o=>o.defaultSelected)||e.options[0])?.value??'':e.defaultValue,enNow=e=>/^(checkbox|radio)$/.test(e.type)?e.checked:e.value,enPut=(e,v)=>{if(/^(checkbox|radio)$/.test(e.type))e.checked=v;else e.value=v};
const enList=f=>{const n={};return enCtl(f).map(e=>{const k=e.type==='radio'?e.name+'='+e.value:e.name;n[k]=(n[k]||0)+1;return{e,k:k+'#'+n[k],was:enOld(e),now:enNow(e)}})};
const enLong=f=>{if(ST.pub||!ST.boot?.me||f.dataset.pfp||ENOWN.test(f.dataset.form)||ENOFF.has(ST.route)||f.closest('[inert]'))return false;const l=enCtl(f);return l.length>3||l.some(e=>e.tagName==='TEXTAREA')};
/** Where a form stands: the page, the open tab, what is chosen above it, and the names in it. Two numbers with the same settings must not get each other's text. */
const enKey=f=>{const v=$('#view'),out=e=>!f.contains(e);return JSON.stringify([ST.boot.me.id,ST.level==='sub'?ST.acc?.id:'',ST.route,ST.arg||'',$$('[aria-selected=true],[aria-current],[aria-pressed=true]',v).filter(out).map(e=>e.dataset.act||e.dataset.go||e.textContent),$$('select[data-ch]',v).filter(out).map(e=>e.value),$$('input[type=hidden][name]',f).map(e=>e.name+e.defaultValue),$$('p [data-no-tr],h2 [data-no-tr],h2[data-no-tr]',f).filter(e=>!e.closest('.enkept')).map(e=>e.textContent),f.dataset.form,$$(`form[data-form="${CSS.escape(f.dataset.form)}"]`,v).indexOf(f)])};
const enNote=f=>{if(enOn||!f.isConnected||!f.closest('#view')||!enLong(f))return;const k=f._enk||=enKey(f),l=enList(f),c=l.filter(x=>x.now!==x.was).map(({k,was,now})=>({k,was,now}));if(c.length)ENDR.set(k,{c,n:l.length});else ENDR.delete(k)};
for(const e of['input','change'])document.addEventListener(e,x=>{const f=x.target.closest?.('form[data-form]');if(f)enNote(f)});
document.addEventListener('click',x=>{const f=x.target.closest?.('form[data-form]');if(f&&ENDR.has(f._enk))setTimeout(()=>{if(!ENDR.get(f._enk)?.send)enNote(f)},0)});
/** After every drawing: fills what was typed, and says once that something was left. */
const enBack=()=>{if(!ENDR.size||ST.pub)return;const seen=new Set;for(const f of $$('#view form[data-form]')){if(!enLong(f))continue;const k=f._enk||=enKey(f),d=ENDR.get(k);seen.add(k);if(!d||d.send)continue;const l=new Map(enList(f).map(x=>[x.k,x])),hit=[];let lost=l.size!==d.n;
for(const c of d.c){const x=l.get(c.k);if(!x||x.was!==c.was){lost=true;continue}enPut(x.e,c.now);if(x.e.tagName==='SELECT'&&x.e.value!==c.now){enPut(x.e,x.was);lost=true;continue}hit.push(x.e)}
enOn=true;try{for(const e of hit)for(const t of['input','change'])e.dispatchEvent(new Event(t,{bubbles:true}))}finally{enOn=false}
if(!hit.length){ENDR.delete(k);if(d.left)toast('This page has changed. What you typed before could not be kept.');continue}
if(d.left&&!$('.enkept',f))f.insertAdjacentHTML('afterbegin',`<div class="pfkept enkept">${note(`<div class="row between wrap"><span>This is not saved yet. It is what you typed before.</span>${btn('Throw it away',{v:'s',act:'enthrow'})}</div>${lost?'<p class="sm">Lines that you added or removed could not be kept.</p>':''}`)}</div>`)}
let gone=false;for(const[k,d]of ENDR)if(!seen.has(k)&&!d.send&&!d.left){d.left=1;gone=true}if(gone)toast('You did not save. What you typed is still there when you come back.')};
/** on: 1 it is being sent, 2 it was saved, 0 it did not work. */
const enSend=(f,on)=>{const d=ENDR.get(f._enk);if(!d)return;if(on===2){ENDR.delete(f._enk);$('.enkept',f)?.remove()}else d.send=on};
ACT.enthrow=()=>{ENDR.delete(EL.closest('form')._enk);return render(true)};
addEventListener('beforeunload',e=>{if(ENDR.size)e.preventDefault()});
