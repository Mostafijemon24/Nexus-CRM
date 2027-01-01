// First thing that runs on the public booking page. This page has only the files it needs, so it opens fast on a customer's phone.
// The names below belong to files that are left out here (profile.js, mobile.js, ends.js). They answer as those do when nobody is logged in.
const myZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
const pfDate=()=>'',pfNum=()=>loc(),pfFace=()=>'',pfLogo=()=>'',pfName=()=>ST.brand.name,pfAccent=()=>ST.brand.color,pfHM=t=>t,pfKeep=()=>{},gpOf=()=>'',gpNewsBar=()=>'',gpStart=()=>{},gpTag=t=>esc(t),gpNm=()=>'',pfGid=()=>'',FAMAP={},FANEW=0,FA={},faTake=async()=>{},faPut=()=>{},faWrote=()=>{},faMay=()=>0,faSoon=p=>p.then(()=>1,()=>1),faShown=()=>{},gdHello=()=>{},faBehind=()=>{};
const mboLost=async()=>null,mboGot=()=>{},mboShare=()=>'',mboHush=()=>1;
const RP={last:Date.now()};
const enAsk=async()=>false,enSend=()=>{},enBack=()=>{};
(async()=>{const m=/^\/(book|booking)\/([^/]+)$/.exec(location.pathname),dark=t=>{if(t)document.documentElement.dataset.theme=t};dark(store.get('theme'));try{ST.boot=await get('/api/boot')}catch(e){$('#app').innerHTML=empty('triangle-alert',e.status===404?'There is no CRM at this address':'The CRM could not be opened',e.status===404?'Check the address for typing mistakes.':e.message);return}
const b=ST.boot,s=document.createElement('style');dark(store.get('theme')||b.look?.theme);ST.brand={...b.brand,color:b.brand.color||'#2f5bff'};s.id='brandcss';s.textContent=b.brand.css||'';document.head.append(s);ST.pub=1;ST.level='pub';ST.route='pub-'+m[1];ST.arg=decodeURIComponent(m[2]);render()})();
