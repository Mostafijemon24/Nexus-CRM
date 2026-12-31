// First thing that runs: find out where we are and who is here.
const afterBoot=()=>{const b=ST.boot;ST.brand={...b.brand,color:b.brand.color||'#2f5bff'};b.accounts||=[];if(b.me){let s;try{s=sessionStorage.getItem('nexus.acc')}catch{}const w=s||store.get('acc');ST.acc=b.accounts.find(a=>a.id===w)||(agAdmin()?null:b.accounts[0])||null}};
(async()=>{const th=store.get('theme');if(th)document.documentElement.dataset.theme=th;
try{ST.boot=await get('/api/boot')}catch(e){$('#app').innerHTML=empty('triangle-alert',e.status===404?'There is no CRM at this address':'The CRM could not be opened',e.status===404?'Check the address for typing mistakes.':e.message);return}
afterBoot();const l=ST.boot.me?.lang||store.get('lang')||(navigator.language||'en').slice(0,2);if(LANGS[l]&&l!=='en')await langLoad(l).then(()=>{ST.lang=l},()=>{});langDir();enter(location.hash.slice(1))})();
