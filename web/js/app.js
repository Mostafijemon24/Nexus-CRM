// Menu, talking to the server, router, shell, and the one place where clicks and typing are handled.
// The menu lists only screens that work. A new module adds its line here together with its screen.
const NAV={sub:[
['Dashboard','layout-dashboard','dashboard'],
['Conversations','messages-square',[['inbox','Inbox'],['calls','Calls'],['snippets','Snippets']]],
'Leads and sales',
['Contacts','users',[['contacts','Contacts'],['restore','Restore']]],
['Deals','kanban',[['opps','Pipeline board'],['forecast','Forecast'],['set-pipelines','Pipeline setup']]],
['Calendar','calendar',[['calendar','Calendar'],['appointments','Bookings'],['set-calendars','Calendar setup']]],
['Tasks','list-checks','tasks'],
['Payments','credit-card',[['invoices','Invoices'],['estimates','Estimates'],['documents','Documents'],['orders','Orders'],['subscriptions','Subscriptions'],['pay-links','Payment links'],['tap-pay','Take a payment'],['transactions','Transactions'],['products','Products'],['pay-integrations','Providers and settings']]],
'Builders',
['Pages and forms','layout-template',[['pages','Pages'],['forms','Forms'],['emails','Email designs']]],
['Automation','workflow',[['workflows','Workflows'],['email-auto','Email automation'],['campaigns','Campaigns'],['keywords','Key words']]],
['AI agents','bot',[['ai-home','Overview'],['convo-ai','Chat agents'],['voice-ai','Phone agents'],['knowledge','Knowledge'],['ai-logs','Usage and cost']]],
'',
['Settings','settings',[['set-profile','Business profile'],['set-staff','Team and permissions'],['set-phone','Phone and SMS'],['set-email','Mailbox'],['set-ai','AI'],['set-forward','Email forwarding'],['set-target','Answer target'],['set-sites','Connect a website'],['set-domains','Page domains'],['set-fields','Custom fields'],['set-billing','Billing and wallet'],['set-backup','Backups'],['set-audit','Audit log']],'admin']],
agency:[
['Dashboard','layout-dashboard','a-dashboard'],'Clients',
['Sub-accounts','building-2','a-accounts'],['Plans and reselling','package-check',[['a-saas','Plans for clients'],['a-resell','Reselling'],['a-snapshots','Snapshots']]],['Billing and usage','receipt','a-billing'],'Your brand',
['White label','palette','a-whitelabel'],['Domains','link','a-domains'],['AI','sparkles',[['a-ai','AI key and limits'],['a-ai-logs','Usage and cost']]],
'',
['Team','users','a-team'],['Backups','database-backup','a-backups'],['Audit log','clock','a-audit']],
platform:[
['Overview','gauge','p-home'],['Agencies','building-2','p-agencies'],['Plans and pricing','package-check','p-plans'],['Licences','key','p-licences'],['Backups','database-backup','p-backups'],['Audit log','clock','p-audit'],['Platform settings','settings','p-config'],['Build progress','list-checks','p-ready']]};
const LEVELS={sub:['Sub-account','building'],agency:['Agency','building-2'],platform:['Platform owner','shield-check']},ROUTES={};
for(const [lv,gs] of Object.entries(NAV))for(const [g,i,k] of gs.filter(Array.isArray))(Array.isArray(k)?k:[[k,g]]).forEach(([r,l])=>ROUTES[r]={lv,g,l,i});
Object.assign(ROUTES,{contact:{lv:'sub',g:'Contacts',l:'Contact',i:'users',par:'contacts'},'set-calendar':{lv:'sub',g:'Calendar',l:'Calendar setup',i:'calendar',par:'set-calendars'},invoice:{lv:'sub',g:'Payments',l:'Invoice',i:'receipt',par:'invoices'},document:{lv:'sub',g:'Payments',l:'Document',i:'file-text',par:'documents'},me:{g:'',l:'My login',i:'user',any:1}});
const crumb=r=>{const x=ROUTES[r];return!x||x.any?'':x.lv==='sub'?x.g:LEVELS[x.lv][0]},parOf=r=>ROUTES[r]?.par||r;
const scr=(id,o)=>SCREENS[id]=o;

/* Server */
class ApiError extends Error{constructor(m,status,field){super(m);this.status=status;this.field=field}}
const api=async(method,url,body)=>{let r;try{r=await fetch(url,{method,headers:{'x-nexus':'1',...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)})}catch{throw new ApiError('No connection to the server. Check your internet and try again.',0)}
let j={};try{j=await r.json()}catch{}if(r.ok)return j;if(r.status===401&&ST.boot?.me&&(j.error==='Please log in'||!j.error)){location.reload();await new Promise(()=>{})}throw new ApiError(j.error||'Something went wrong on the server. Try again.',r.status,j.field)};
const get=u=>api('GET',u),A=(p='')=>`/api/accounts/${ST.acc.id}${p}`;
const qs=o=>{const s=new URLSearchParams(Object.entries(o).filter(([,v])=>v!==''&&v!=null&&v!==false)).toString();return s?'?'+s:''};

/* Dates, in the account's own time zone */
const loc=()=>ST.lang==='en'?'en-GB':ST.lang==='bn'?'bn-BD-u-nu-latn':ST.lang==='ar'?'ar-u-nu-latn':ST.lang==='ur'?'ur-u-nu-latn':ST.lang==='hi'?'hi-u-nu-latn':ST.lang;
const tz=()=>ST.level==='sub'&&ST.acc?.timezone||undefined;
const when=(d,o={dateStyle:'medium',timeStyle:'short'})=>d?`<span data-no-tr class="nowrap">${esc(new Intl.DateTimeFormat(loc(),{...o,timeZone:tz()}).format(new Date(d)))}</span>`:'<span>Never</span>',day=d=>when(d,{dateStyle:'medium'});
const bytes=n=>n==null?'':n<1e3?n+' B':n<1e6?(n/1e3).toFixed(0)+' KB':n<1e9?(n/1e6).toFixed(1)+' MB':(n/1e9).toFixed(2)+' GB';
const zones=()=>{const l=Intl.supportedValuesOf?.('timeZone')||[];return l.includes('UTC')?l:['UTC',...l]};
const empty=(i,t,p,b='')=>`<div class="empty">${ic(i)}<h3>${esc(t)}</h3><p>${esc(p)}</p>${b?`<div style="margin-top:14px">${b}</div>`:''}</div>`;
const tbl=(cols,rows,none)=>rows.length?`<div class="tbl"><table><thead><tr>${cols.map(c=>`<th class="${c[1]||''}">${esc(c[0])}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`:none;
const copyBox=(v,l)=>`<div class="codebox"><input class="in" readonly value="${esc(v)}" aria-label="${esc(l)}">${btn('Copy',{i:'copy',act:'copy'})}</div>`;
ACT.copy=()=>{const i=EL.parentElement.querySelector('input');i.select();(navigator.clipboard?.writeText(i.value)??Promise.reject()).then(()=>toast('Copied'),()=>{document.execCommand('copy');toast('Copied')})};
const linkBox=(title,r,to)=>modal(title,`<p>${r.sent?'We have sent this link by email. You can also send it yourself.':'Send this link to the person yourself. It works once.'}</p><p>${u(to)}</p>${copyBox(r.link,'Link')}${r.sent===false&&!ST.boot.mail?note('Email is not set up on this server yet, so links are not sent by themselves.'):''}`,{foot:`<div class="mf">${btn('Done',{v:'pri',act:'closer'})}</div>`});
ACT.closer=()=>{close();render()};

/* Forms: every form says who handles it. Problems are shown next to the field they belong to. */
const FORMS={};
const showErr=(f,e)=>{$$('.errmsg,.ferr',f).forEach(x=>x.remove());$$('.err',f).forEach(x=>x.classList.remove('err'));const i=e.field&&f.querySelector(`[name="${CSS.escape(e.field)}"]`);if(!(e instanceof ApiError))console.error(e);const m=e instanceof ApiError?e.message:'Something went wrong. Try again.';if(i){i.classList.add('err');i.insertAdjacentHTML('afterend',`<div class="errmsg" role="alert">${esc(m)}</div>`);i.focus()}else{(f.querySelector('.mb')||f).insertAdjacentHTML('afterbegin',`<div class="ferr" role="alert">${esc(m)}</div>`);f.querySelector('.ferr').scrollIntoView({block:'nearest'})}};
document.addEventListener('submit',async e=>{e.preventDefault();const f=e.target,h=f.dataset.form?FORMS[f.dataset.form]:onSubmit;if(!h||f._busy)return;const b=e.submitter;f._busy=true;if(b)b.disabled=true;try{await h(vals(f),f)}catch(x){if(f.isConnected)showErr(f,x);else toast(x.message)}finally{f._busy=false;if(b)b.disabled=false}});
const saved=(t='Saved')=>{close();render(true);toast(t)};

/* Shell */
const MARK=()=>ST.brand.logo?`<img src="${esc(ST.brand.logo)}" alt="" style="width:100%;height:100%;object-fit:contain">`:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 18.5V6l12 12V5.5"/><circle cx="6" cy="18.5" r="1.6" fill="currentColor"/><circle cx="18" cy="5.5" r="1.6" fill="currentColor"/></svg>';
const brandRow=()=>`<div class="brandrow"><span class="mark" ${ST.brand.logo?'style="background:none"':''}>${MARK()}</span><span class="trunc" data-bn data-no-tr>${esc(ST.brand.name)}</span></div>`;

const applyBrand=()=>{const b=ST.brand,r=document.documentElement.style,w=1.05/(lum(b.color)+.05);r.setProperty('--brand',b.color);r.setProperty('--brand-ink',w>=4.5?'#fff':'#0b1210');$$('[data-bn]').forEach(e=>e.textContent=b.name);const m=$('#brc');if(m)m.textContent=w>=4.5?'White text is easy to read on this colour.':'This colour is light, so buttons use dark text.'};
const isAdmin=()=>ST.acc?.role==='admin',agAdmin=()=>/owner|admin/.test(ST.boot.agencyRole||''),first=g=>Array.isArray(g[2])?g[2].map(x=>x[0]).find(can):can(g[2])?g[2]:null,menu=lv=>{const no=lv==='sub'&&!agAdmin()?ST.brand.menu||[]:[],l=NAV[lv].filter(g=>!Array.isArray(g)||(g[3]!=='admin'||isAdmin())&&first(g)&&!no.includes(Array.isArray(g[2])?g[2][0][0]:g[2]));return l.filter((g,i)=>Array.isArray(g)||!g||Array.isArray(l[i+1]))};
const navGroup=r=>{const x=ROUTES[r];return NAV[x?.lv]?.find(g=>Array.isArray(g)&&g[0]===x.g)};
const sideHTML=()=>{const lv=ST.level,c=parOf(ST.route),cg=navGroup(c)?.[0],pins=ST.pins.filter(p=>ROUTES[p]?.lv===lv&&can(p)),b=(r,l,i,on)=>`<button data-go="${r}" ${on?'aria-current="page"':''}>${ic(i)}<span class="trunc">${esc(l)}</span>${r==='inbox'?`<span class="count" data-unread data-no-tr ${ST.unread?'':'hidden'}>${ST.unread||''}</span>`:''}</button>`;
return`${brandRow()}<button class="switcher" data-act="switcher" aria-label="Switch account or level">${ic(LEVELS[lv][1])}<span class="grow trunc">${lv==='platform'?'Your platform':u(lv==='sub'?ST.acc.name:ST.boot.agency.name)}<small>${esc(LEVELS[lv][0])}</small></span>${ic('chevrons-up-down')}</button><nav class="nav" aria-label="Main">${pins.length?`<div class="cap">Pinned</div>${pins.map(p=>b(p,ROUTES[p].l,ROUTES[p].i,p===c)).join('')}`:''}${menu(lv).map(g=>!Array.isArray(g)?g?`<div class="cap">${esc(g)}</div>`:'<div style="height:14px"></div>':b(first(g),g[0],g[1],g[0]===cg)).join('')}${lv==='sub'?(ST.brand.links||[]).map(x=>`<a class="navx" href="${esc(x.url)}" target="_blank" rel="noreferrer">${ic('external-link')}<span class="trunc" data-no-tr>${esc(x.name)}</span></a>`).join(''):''}</nav><div class="sidefoot"><button data-act="lang">${ic('languages')}<span data-no-tr>${LANGS[ST.lang][0]}</span></button><button data-act="theme">${ic('sun')}<span>Light or dark</span></button></div>`};
const subHTML=()=>{const k=navGroup(ST.route)?.[2];if(!Array.isArray(k)||k.length<2||ROUTES[ST.route].par)return'';return`<nav class="subnav" aria-label="${esc(ROUTES[ST.route].g)}">${k.filter(([r])=>can(r)).map(([r,l])=>`<button data-go="${r}" ${r===ST.route?'aria-current="page"':''}>${esc(l)}</button>`).join('')}</nav>`};
const topHTML=()=>`<button class="iconbtn menubtn" data-act="menu" aria-label="Open menu">${ic('menu')}<i class="dot" id="mdot" ${ST.level==='sub'&&ST.unread?'':'hidden'}></i></button><button class="searchbtn" data-act="cmd" aria-label="Search">${ic('search')}<span>${ST.level==='sub'?'Search contacts, deals and screens':'Search screens'}</span><kbd>Ctrl K</kbd></button><span class="grow"></span>${ST.level==='sub'?icb('sparkles','Ask AI','askai')+icb('phone','Phone','dial')+icb('plus','Add','quick'):''}<button class="iconbtn" data-act="me" aria-label="Your account">${av(ST.boot.me.name)}</button>`;

/* Router: #screen/argument. Each screen first loads its data, then draws. */
/** Which part of a plan a menu group or a screen belongs to. */
const PART={Conversations:'inbox',calls:'phone','set-phone':'phone',Calendar:'calendar',Deals:'deals','Pages and forms':'sites',Automation:'flows','AI agents':'ai','set-ai':'ai',Payments:'money'};
const can=r=>{const x=ROUTES[r];if(!x||!SCREENS[r])return false;if(x.any)return true;if(x.lv==='platform')return!!ST.boot.platform;if(x.lv==='agency')return agAdmin();return!!ST.acc&&!(ST.acc.off||[]).includes(PART[r]||PART[x.g])&&(isAdmin()||!/^(set-|ai-logs$|pay-integrations$)/.test(r))&&!(ST.acc.only&&/^(pages|forms|emails|form|build|workflows|wf-edit|email-auto|campaigns?|keywords|ai-home|convo-ai|convo-edit|voice-ai|voice-edit|knowledge)$/.test(r))};
const home=()=>ST.boot.platform?'p-home':agAdmin()&&!ST.acc?'a-dashboard':ST.acc?'dashboard':agAdmin()?'a-dashboard':'none';
let D={},seq=0;
/** Redraws the screen. A search box somebody is typing in keeps its text, focus and cursor. */
function draw(keep){const a=document.activeElement,k=keep&&a?.id&&a.type==='search'?[a.id,a.value,a.selectionStart]:null;paint(keep);const e=k&&document.getElementById(k[0]);if(e){e.value=k[1];e.focus({preventScroll:true});e.setSelectionRange(k[2],k[2])}}
function paint(keep){const app=$('#app'),s=SCREENS[ST.route],old=$('#view'),y=keep&&old?old.scrollTop:0,ys=keep?$$('.fb>*,.bld>*').map(e=>[e.scrollTop,e.scrollLeft]):[],ny=$('.nav')?.scrollTop||0,body=ST.err?empty('triangle-alert','This page could not be opened',ST.err.message,ST.err.status===402&&can(ST.boot.pay&&ST.boot.pay!=='ok'?'a-billing':'set-billing')?btn('Open billing',{go:ST.boot.pay&&ST.boot.pay!=='ok'?'a-billing':'set-billing',v:'pri'}):btn('Try again',{act:'again',v:'pri'})):s.render();
document.title=(ROUTES[ST.route]?.l?tr(ROUTES[ST.route].l)+' | ':'')+ST.brand.name;
app.className=s.full?'full':'';app.innerHTML=s.full?`<main id="view">${body}</main>`:`<aside class="side" id="side">${sideHTML()}</aside><div class="main"><header class="topbar">${topHTML()}</header>${payBar()}${subHTML()}<main class="view ${s.flush&&!ST.err?'flush':''}" id="view" tabindex="-1">${body}</main></div>`;
applyBrand();if($('.nav'))$('.nav').scrollTop=ny;if(keep){$('#view').scrollTop=y;$$('.fb>*,.bld>*').forEach((e,i)=>{if(ys[i])[e.scrollTop,e.scrollLeft]=ys[i]})}$('.subnav [aria-current]')?.scrollIntoView({block:'nearest',inline:'nearest'});if(ST.level==='sub'&&ST.acc&&!ST.pub){badge();phoneSync().catch(()=>{})}if(!ST.err)s.after?.();drawCharts()}
/** Loads again and draws. keep: stay at the same place and show the old content until the new one is there. */
async function render(keep){const s=SCREENS[ST.route],n=++seq;clearTimeout(ST.timer);if(s.load){if(!keep&&!s.full){D={};const v=$('#view');if(v&&$('#side')){v.innerHTML='<div class="sk"><i></i><i></i><i></i></div>';$('#side').innerHTML=sideHTML()}}try{const d=await s.load();if(n!==seq)return;D=d||{};ST.err=null}catch(e){if(n!==seq)return;if(!(e instanceof ApiError))console.error(e);ST.err=e}}else ST.err=null;draw(keep)}
ACT.again=()=>render();ACT.tab=(k,...v)=>{ST.tab[k]=v.join(':');draw(true)};
const go=r=>{if(location.hash==='#'+r)return enter(r);location.hash=r};
const enter=h=>{const[r0,...a]=h.split('/');let r=r0;if(!ST.boot.me&&!/^(login|signup|forgot|invite|reset|setup)$/.test(r))r=ST.boot.setup?'setup':'login';if(!ST.boot.me&&ST.boot.setup)r='setup';if(ST.boot.me&&!/^(invite|reset)$/.test(r)&&!can(r))r=home();popClose();if($('#layer').innerHTML)close();if(ST.route!==r){ST.sel=new Set();ST.job=null}ST.route=r;ST.arg=a.join('/');const x=ROUTES[r];if(x&&!x.any)ST.level=x.lv;else if(ST.boot.me)ST.level=ST.boot.platform?'platform':ST.acc?'sub':'agency';$('#side')?.classList.remove('open');render()};
addEventListener('hashchange',()=>ST.pub||enter(location.hash.slice(1)));
const useAcc=i=>{ST.acc=ST.boot.accounts.find(a=>a.id===i)||null;if(ST.acc){store.set('acc',i);try{sessionStorage.setItem('nexus.acc',i)}catch{}}ST.q={};ST.sel=new Set();ST.tab={};ST.unread=0;ST.lq=null;Object.assign(IB,{q:'',tab:'all',ch:'',draft:{},last:undefined,stamp:null});setTimeout(()=>pulse().catch(()=>{}),300)};

/* Clicks, keys, typing */
const run=(el,e)=>{const[n,...a]=el.dataset.act.split(':');popEl&&!popEl.contains(el)&&popClose();const f=ACT[n];if(!f){console.error('No action: '+n);return}const p=popEl;EL=el;Promise.resolve().then(()=>f(...a)).catch(x=>{if(!(x instanceof ApiError))console.error(x);toast(x instanceof ApiError?x.message:'Something went wrong. Try again.')});if(p)setTimeout(()=>{if(p===popEl)popClose()})};
document.addEventListener('click',e=>{const t=e.target,g=t.closest('[data-go],[data-act]');if(!g){if(popEl&&!popEl.contains(t))popClose();if(t.matches('[data-scrim]'))close();if($('#side.open')&&!t.closest('#side'))$('#side').classList.remove('open');return}if(g.matches('tr')&&t.closest('input,select,a,label'))return;if(g.dataset.go!=null){popClose();go(g.dataset.go)}else run(g,e)});
document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'&&ST.boot?.me&&$('#side')){e.preventDefault();ACT.cmd()}else if(e.key==='Escape'){if(popEl)popClose();else if($('#layer').innerHTML)close();else $('#side')?.classList.remove('open')}
if(e.key==='Tab'&&$('#layer').innerHTML){const f=$$('#layer button,#layer input,#layer select,#layer textarea,#layer a').filter(x=>!x.disabled&&x.offsetParent),a=document.activeElement;if(e.shiftKey&&a===f[0]){e.preventDefault();f.at(-1).focus()}else if(!e.shiftKey&&a===f.at(-1)){e.preventDefault();f[0].focus()}}});
const INPUT={},CHANGE={};document.addEventListener('input',e=>{const k=e.target.dataset?.in;if(k)INPUT[k]?.(e.target)});document.addEventListener('change',e=>{const k=e.target.dataset?.ch;if(k)Promise.resolve(CHANGE[k]?.(e.target)).catch(x=>toast(x.message))});
let rz;addEventListener('resize',()=>{clearTimeout(rz);rz=setTimeout(()=>{popClose();drawCharts()},80)});

/* Search palette: screens at once, contacts from the server */
let cmdI=0,cmdT;const cmdShow=l=>{cmdI=0;const r=$('.cmd .res');if(r)r.innerHTML=l.map((x,i)=>`<button type="button" class="mi ${i?'':'on'}" data-act="cmdgo:${esc(x[3])}">${ic(x[2])}<span class="grow">${x[4]?u(x[0]):esc(x[0])}</span><span class="muted sm">${x[4]?u(x[1]):esc(x[1])}</span></button>`).join('')||'<div class="empty">Nothing found. Try another word.</div>'};
const cmdList=q=>{q=q.toLowerCase().trim();const s=Object.entries(ROUTES).filter(([r,x])=>can(r)&&!x.par&&(!q||(x.l+' '+crumb(r)+' '+(I18N[ST.lang]?.[x.l]||'')).toLowerCase().includes(q))).map(([r,x])=>[x.l,x.any?'':LEVELS[x.lv][0],x.i,r]);cmdShow(s);clearTimeout(cmdT);if(ST.acc&&q.length>1)cmdT=setTimeout(async()=>{const[r,d]=await Promise.all([get(A('/contacts'+qs({q}))).catch(()=>null),get(A('/deals'+qs({view:'list',pipeline:'all',q}))).catch(()=>null)]);if(r&&$('#cmdq')?.value.toLowerCase().trim()===q)cmdShow([...r.rows.slice(0,8).map(c=>[c.name,c.email||c.phone||'','user','contact/'+c.id,1]),...(d?.rows||[]).slice(0,5).map(x=>[x.name,x.contact||'','kanban','opps/'+x.id,1]),...s])},200)};
document.addEventListener('keydown',e=>{if(!$('#cmdq'))return;const l=$$('.cmd .mi');if(/^Arrow(Down|Up)$/.test(e.key)){e.preventDefault();l[cmdI]?.classList.remove('on');cmdI=(cmdI+(e.key==='ArrowDown'?1:-1)+l.length)%l.length;l[cmdI]?.classList.add('on');l[cmdI]?.scrollIntoView({block:'nearest'})}else if(e.key==='Enter'){e.preventDefault();l[cmdI]?.click()}});
INPUT.cmd=t=>cmdList(t.value);
ACT.quick=()=>pop(EL,[['New message','newmsg','square-pen'],['Add contact','newc','user-plus'],['Add deal','newdeal','kanban'],['Add task','newtask','list-checks'],['Book appointment','newap','calendar-plus'],...(can('invoices')?[['New invoice','go:invoice/new/Invoice','receipt'],['Text to pay','t2p','credit-card']]:[])].filter(x=>x[1]!=='newmsg'||can('inbox')).filter(x=>x[1]!=='newdeal'||can('opps')).filter(x=>x[1]!=='newap'||can('calendar')));
Object.assign(ACT,{close,cmd:()=>{layer(`<div class="scrim" data-scrim><div class="modal cmd" role="dialog" aria-modal="true" aria-label="Search"><input id="cmdq" data-in="cmd" type="search" autocomplete="off" placeholder="Search" aria-label="Search"><div class="res"></div></div></div>`);cmdList('')},cmdgo:(...r)=>{close();go(r.join(':'))},menu:()=>$('#side').classList.add('open'),go:(...r)=>go(r.join(':')),
switcher:()=>pop(EL,`${ST.boot.accounts.length>8?`<input class="in" type="search" data-in="acc" placeholder="Search" aria-label="Search" style="margin-bottom:6px">`:''}${ST.boot.accounts.length?`<div class="muted sm" style="padding:4px 10px">Sub-accounts</div>`:''}<div id="accl">${ST.boot.accounts.map(x=>`<button class="mi ${ST.level==='sub'&&ST.acc?.id===x.id?'on':''}" data-act="acc:${x.id}" data-n="${esc(x.name.toLowerCase())}">${av(x.name)}${u(x.name)}</button>`).join('')}</div>${agAdmin()?`<div class="muted sm" style="padding:10px 10px 4px">Other levels</div><button class="mi" data-go="a-dashboard">${ic('building-2')}<span>Agency</span></button>`:''}${ST.boot.platform?`<button class="mi" data-go="p-home">${ic('shield-check')}<span>Platform owner</span></button>`:''}`),
acc:i=>{useAcc(i);go('dashboard')},
me:()=>pop(EL,[[{html:u(ST.boot.me.name)},'go:me','user'],['My login','go:me','key-round'],['Language','lang','languages'],['Light or dark','theme','sun'],['Log out','logout','log-out']].slice(1)),
logout:async()=>{await api('POST','/api/auth/logout',{});location.hash='';location.reload()},
theme:()=>{const d=document.documentElement,dark=(d.dataset.theme||(matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light'))==='dark';d.dataset.theme=dark?'light':'dark';store.set('theme',d.dataset.theme);drawCharts()},
pin:id=>{const p=ST.pins,i=p.indexOf(id);i<0?p.push(id):p.splice(i,1);store.set('pins',p);draw(true)}});
INPUT.acc=t=>$$('#accl [data-n]').forEach(b=>b.hidden=!b.dataset.n.includes(t.value.toLowerCase()));

/* Audit log, the same on all levels */
const auditScreen=(id,url)=>scr(id,{load:async()=>({rows:await get(url())}),render:()=>head(id,'Audit log','Who changed what, and when. Nobody can edit or delete these lines.')+tbl([['When'],['Who'],['Action'],['Item'],...(id==='set-audit'?[]:[['Place']]),['IP address']],D.rows.map(r=>`<tr><td>${when(r.at)}</td><td>${r.who?u(r.who):'System'}</td><td>${esc(r.action)}</td><td>${u(r.item||'')}</td>${id==='set-audit'?'':`<td>${u(r.place||'')}</td>`}<td class="num">${u(r.ip||'')}</td></tr>`),empty('clock','Nothing here yet','Changes appear here as they happen.'))+(D.rows.length&&D.rows.length%50===0&&!D.end?`<div class="tfoot"><span></span>${btn('Show older',{act:'older:'+id})}</div>`:'')});
ACT.older=async id=>{const base={'set-audit':A('/audit'),'a-audit':'/api/agency/audit','p-audit':'/api/platform/audit'}[id],m=await get(base+'?before='+D.rows.at(-1).id);D.rows.push(...m);if(!m.length)D.end=1;draw(true)};
auditScreen('set-audit',()=>A('/audit'));auditScreen('a-audit',()=>'/api/agency/audit');auditScreen('p-audit',()=>'/api/platform/audit');
