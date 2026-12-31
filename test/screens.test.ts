// @ts-nocheck
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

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
