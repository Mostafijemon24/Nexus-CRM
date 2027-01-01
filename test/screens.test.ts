// @ts-nocheck
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';

// All screens share one list of actions. A name that is used twice silently breaks the older screen.
test('no two screens use the same name for an action', () => {
  const html=readFileSync('web/index.html','utf8'),fs=[...html.matchAll(/src="\/js\/([^"]+)"/g)].map(m=>m[1]).filter(f=>f!=='start.js');
  const src=fs.map(f=>`globalThis.__f=${JSON.stringify(f)};\n`+readFileSync('web/js/'+f,'utf8')).join('\n');
  const any=new Proxy(function(){},{get:(t,k)=>k===Symbol.toPrimitive?()=>'':k===Symbol.iterator?function*(){}:any,apply:()=>any,construct:()=>any,set:()=>true});
  const own=new Map(),twice=[];const track=n=>new Proxy({},{set(t,k,v){const id=n+'.'+String(k);if(own.has(id))twice.push(`${id}: ${own.get(id)} and ${g.__f}`);own.set(id,g.__f);t[k]=v;return true}});
  const g={console,document:any,window:any,navigator:{language:'en',languages:['en']},location:{hash:'',host:'x',pathname:'/',origin:'x'},history:any,localStorage:{getItem:()=>null,setItem(){}},matchMedia:()=>any,setInterval(){},setTimeout(){},clearTimeout(){},addEventListener(){},Intl,MutationObserver:function(){return any},ResizeObserver:function(){return any},fetch:()=>any,URL,URLSearchParams,innerWidth:1000,track};g.globalThis=g;vm.createContext(g);
  let s=src;for(const n of['ACT','CHANGE','INPUT','FORMS','ROUTES'])s=s.replace(new RegExp(`\\b${n}=\\{`),`${n}=globalThis.__o_${n}={`);
  // objects are declared with literals: wrap them
  s=s.replace(/globalThis\.__o_(\w+)=\{\}/g,(m,n)=>`track('${n}')`);
  vm.runInContext(s, g); assert.ok(own.size > 200); assert.deepEqual(twice, []);
});

// The booking page has only a few of the files. A name that it lacks shows the customer an error in place of the free times.
test('the public booking page has every name it uses', () => {
  const fs=[...readFileSync('web/book.html','utf8').matchAll(/src="\/(js\/[^"]+)"/g)].map(m=>'web/'+m[1]);assert.ok(fs.length<16&&fs.includes('web/js/book.js'));
  const out=spawnSync(process.execPath,['node_modules/typescript/bin/tsc','--ignoreConfig','--allowJs','--checkJs','--noEmit','--target','es2023','--lib','es2023,dom,dom.iterable',...fs],{encoding:'utf8'}).stdout;
  const miss=[...new Set([...out.matchAll(/TS(?:2304|2552|2663): Cannot find name '([^']+)'/g)].map(m=>m[1]))].sort();
  // These are only used by the menus and the screens of people who are logged in.
  const crm='flSync mzCq mzDf mzNote mzOwn mzPick IB badge curC m2Bar m2Ext mboBan mboBye mboLeft mboNav mboTabs mfmt mtLine payBar pfAlso pfBack pfCal pfFaces pfHelpBtn pfHide pfMenu pfNice pfOwnZ pfStart pfZone pfZoneSel phoneSync pulse reList rpBell rpHidden rpLinks slAp slDeal slLink slWith'.split(' ');
  assert.ok(miss.length>5,'the check itself works');assert.deepEqual(miss.filter(x=>!crm.includes(x)),[]);
});

// A file that the package needs but that .dockerignore leaves out stops the installation on the server.
test('everything the server package copies is there', () => {
  const off=readFileSync('.dockerignore','utf8').split('\n').filter(Boolean),left=f=>off.reduce((o,l)=>{const n=l[0]==='!',p=n?l.slice(1):l;return new RegExp('^'+p.replaceAll('.','\\.').replaceAll('*','[^/]*')+'$').test(f)?!n:o},false);
  const l=readFileSync('Dockerfile','utf8').split('\n').filter(x=>/^COPY (?!--)/.test(x)).flatMap(x=>x.split(/\s+/).slice(1,-1));assert.ok(l.length>7);
  for(const f of l)assert.ok(existsSync(f)&&!left(f),f+' is not in the package');
});
