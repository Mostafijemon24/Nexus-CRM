// The chat inside a builder: say, type or show what should be different, and see it change. Pages, emails and forms use this same panel.
// A builder opens it with bcOpen({
//   kind, ref          what buildKind() in server/ai/build-chat.ts knows, and the number of the open design (one conversation for each person and design)
//   title, hints       hints: examples to press, in plain English
//   design()           the design as it is now
//   sel()              {id, label} of the selected part, or null
//   extra()            small facts for the AI, may be a promise (colours of the logo)
//   mark(), back(m)    remember the state, and go back to it: one mark for each answer
//   apply(ops, only)   makes the changes as ONE step for undo. Gives back {done: number, left: [plain sentences]}
// }). The builder calls bcSel() when another part is selected and bcClose() when it closes.
const BC={o:null,lines:[],busy:false,text:'',only:false,pic:null,n:0,ready:true};
const bcDots='<div class="m"><div class="bub aidots" role="status" aria-label="The AI is working"><i></i><i></i><i></i></div></div>';
const bcLine=(l,i)=>`<div class="m ${l.me?'out':''}">${l.pic?`<div class="bub bcpicd">${l.src?`<img src="${esc(l.src)}" alt="">`:ic('image')+'<span>Picture</span>'}</div>`:''}${l.x?`<div class="bub akt" data-no-tr dir="auto">${l.me?esc(l.x):mdOf(l.x)}</div>`:''}${l.me?'':`${l.left?.length?`<ul class="bcleft">${l.left.map(x=>`<li>${esc(x)}</li>`).join('')}</ul>`:''}${l.n?`<div class="row bcdone"><small class="muted"><span>Changes</span> <b class="num" data-no-tr>${l.n}</b></small>${l.mark!==undefined?l.undone?'<small class="muted">Taken back</small>':btn('Undo',{v:'s ghost',i:'undo-2',act:'bcundo:'+i,label:'Undo this change'}):''}</div>`:''}`}</div>`;
const bcMsgs=()=>(BC.lines.length?BC.lines.map(bcLine).join(''):`<div class="bchi"><p>Say what you want to see. It changes at once, and you can take back every step.</p><div class="col">${(BC.o.hints||[]).map((h,i)=>`<button type="button" class="btn s wrapb" data-act="bchint:${i}">${esc(h)}</button>`).join('')}</div></div>`)+(BC.busy?bcDots:'');
const bcOnly=()=>{const s=BC.o.sel?.();if(!s)BC.only=false;return s?`<label class="sw"><input type="checkbox" data-ch="bconly" ${BC.only?'checked':''}><span><b>Change only the selected part</b> <small>${esc(s.label||'')}</small></span></label>`:'<small class="muted">Select a part to change only that one.</small>'};
const bcPicH=()=>BC.pic?`<div class="row bcpic"><img src="${BC.pic}" alt=""><span class="grow">Picture</span>${icb('x','Remove the picture','bcpicx')}</div>`:'';
const bcHTML=()=>`<div class="bch"><h2>${ic('sparkles')}<span>${esc(BC.o.title||'Design by chat')}</span></h2>${icb('refresh-cw','Start again','bcnew')}${icb('x','Close','bcclose')}</div><div class="msgs" id="bcs" aria-live="polite">${bcMsgs()}</div><form class="bcf" id="bcform">${BC.ready?`<div id="bconly">${bcOnly()}</div><div id="bcpich">${bcPicH()}</div><textarea class="in" id="bcin" data-in="bcin" rows="3" aria-label="What should change?" placeholder="Make the title larger">${esc(BC.text)}</textarea><div class="row">${micB('bcin')}<label class="iconbtn" title="Show a picture" aria-label="Show a picture" tabindex="0">${ic('image')}<input type="file" accept="image/*" data-ch="bcpic" hidden></label><span class="grow"></span>${btn('Send',{v:'pri',i:'send',submit:1})}</div>`:note(`<p>No AI key is connected yet, so the AI cannot answer.</p>${isAdmin()?btn('Connect a key',{v:'s pri',go:'set-ai'}):'<span>An admin of this account can connect one in the AI settings.</span>'}`,'warn')}</form>`;
const bcPaint=()=>{const m=$('#bcs');if(!m)return;m.innerHTML=bcMsgs();m.scrollTop=m.scrollHeight};
const bcSel=()=>{const e=$('#bconly');if(e&&BC.o)e.innerHTML=bcOnly()};
const bcClose=()=>{MICR?.stop();$('#bcp')?.remove();document.body.classList.remove('bcon');BC.o=null;BC.n++;BC.busy=false};
const bcOpen=async o=>{if($('#bcp')&&BC.o?.ref===o.ref){$('#bcin')?.focus();return}bcClose();Object.assign(BC,{o,lines:[],text:'',only:false,pic:null,ready:true,route:ST.route+'/'+ST.arg});const n=BC.n,p=document.createElement('section');p.id='bcp';p.className='bcp';p.setAttribute('aria-label',o.title||'Design by chat');p.innerHTML=bcHTML();document.body.append(p);document.body.classList.add('bcon');$('#bcin')?.focus();const r=await get(A('/ai/build-chat?ref='+encodeURIComponent(o.ref)));if(n!==BC.n)return;BC.lines=[...r.lines,...BC.lines];if(r.ready!==BC.ready){BC.ready=r.ready;p.innerHTML=bcHTML()}bcPaint()};
const bcSend=async q=>{q=String(q||'').trim();const o=BC.o;if(!o||BC.busy||!BC.ready)return;if(!q&&!BC.pic)throw new ApiError('Say in a few words what you need',400);MICR?.stop();const n=++BC.n,pic=BC.pic,only=BC.only,sel=o.sel?.();
BC.lines.push({me:1,x:q,...(pic?{pic:1,src:pic}:{})});Object.assign(BC,{busy:true,text:'',pic:null});const i=$('#bcin');if(i)i.value='';$('#bcpich').innerHTML='';bcPaint();
try{const r=await api('POST',A('/ai/build-chat'),{kind:o.kind,ref:o.ref,design:o.design(),sel:sel?.id||'',only:only&&!!sel,text:q,pic:pic?{data:pic.split(',')[1]}:null,extra:await o.extra?.()||{}});if(n!==BC.n||BC.o!==o)return;
const l={x:r.text,n:0,left:r.left||[]};if(r.ops.length){const mark=o.mark(),z=o.apply(r.ops,only&&sel?sel.id:'');l.n=z.done;l.left=[...l.left,...(z.left||[])];if(z.done)l.mark=mark}BC.lines.push(l)}
catch(e){if(n===BC.n&&BC.o===o){BC.lines.pop();Object.assign(BC,{text:q,pic});const i=$('#bcin');if(i)i.value=q;const h=$('#bcpich');if(h)h.innerHTML=bcPicH();if(/No AI key/.test(e.message)){BC.ready=false;$('#bcp').innerHTML=bcHTML()}}throw e}
finally{if(n===BC.n){BC.busy=false;bcPaint();bcSel()}}};
Object.assign(ACT,{bcclose:()=>bcClose(),bcpicx:()=>{BC.pic=null;$('#bcpich').innerHTML=''},bchint:i=>bcSend(tr(BC.o.hints[i])),
bcnew:async()=>{await api('DELETE',A('/ai/build-chat?ref='+encodeURIComponent(BC.o.ref)));BC.n++;Object.assign(BC,{lines:[],busy:false});bcPaint()},
/** Goes back to how it was before this answer. What came after it is taken back too. */
bcundo:i=>{const l=BC.lines[i];if(!l||l.undone||l.mark===undefined)return;BC.o.back(l.mark);BC.lines.forEach((x,k)=>{if(k>=+i&&x.mark!==undefined)x.undone=1});bcPaint();toast('The earlier design is back')}});
CHANGE.bconly=t=>{BC.only=t.checked};CHANGE.bcpic=async t=>{const f=t.files[0];t.value='';if(!f)return;BC.pic=await shrink(f);$('#bcpich').innerHTML=bcPicH()};INPUT.bcin=t=>{BC.text=t.value};
document.addEventListener('submit',e=>{if(e.target.id!=='bcform')return;e.preventDefault();e.stopImmediatePropagation();bcSend($('#bcin')?.value).catch(x=>toast(x.message))},true);
document.addEventListener('keydown',e=>{if(e.target.id==='bcin'&&e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();bcSend(e.target.value).catch(x=>toast(x.message))}else if(e.key==='Escape'&&e.target.closest?.('#bcp')&&!$('#layer').innerHTML){e.stopImmediatePropagation();bcClose()}},true);
setInterval(()=>{if(BC.o&&BC.route!==ST.route+'/'+ST.arg)bcClose()},400);
