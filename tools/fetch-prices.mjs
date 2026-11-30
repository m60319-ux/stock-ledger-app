#!/usr/bin/env node
// 抓證交所（上市）與櫃買中心（上櫃）「全市場」每日收盤價，存成公開 JSON 給拾股靜態版使用。
// 只抓全市場行情（不依任何人的持股挑選代號），檔案裡只有：日期、代號、收盤價、市場別。沒有名稱、沒有持股、沒有金額。
// 用法：node tools/fetch-prices.mjs --out data/prices [--backfill 30]
//   --backfill N：往回補齊最近 N 個交易日（預設 3，已經有的日期會略過）
//   PRICE_OMIT 環境變數（選用，逗號或空白分隔）：不要寫進公開檔案的代號
import fs from 'node:fs';import path from 'node:path';
const KEEP=/^(\d{4}|00\d{2,4}[A-Z]?)$/; // 一般股票 4 碼、ETF 00 開頭；排除權證等
export function num(s){if(s==null)return null;s=String(s).replace(/<[^>]*>/g,'').replace(/[,\s]/g,'');if(!s||/^-+$/.test(s)||s==='---')return null;const n=Number(s);return Number.isFinite(n)&&n>0?n:null;}
export function parseTwse(j){if(!j||j.stat!=='OK'||!Array.isArray(j.tables))return null;const t=j.tables.find(t=>Array.isArray(t.fields)&&t.fields[0]==='證券代號'&&t.fields.includes('收盤價'));if(!t||!t.data?.length)return null;const ci=t.fields.indexOf('收盤價'),out={};for(const r of t.data){const s=String(r[0]).trim(),c=num(r[ci]);if(KEEP.test(s)&&c!=null)out[s]=c;}return out;}
export function parseTpex(j){if(!j||!Array.isArray(j.tables))return null;const t=j.tables.find(t=>Array.isArray(t.fields)&&t.fields[0]==='代號'&&t.fields.includes('收盤'));if(!t||!t.data?.length)return null;const ci=t.fields.indexOf('收盤'),out={};for(const r of t.data){const s=String(r[0]).trim(),c=num(r[ci]);if(KEEP.test(s)&&c!=null)out[s]=c;}return out;}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function getJSON(url,tries=3){for(let i=0;i<tries;i++){try{const r=await fetch(url,{headers:{'User-Agent':'stock-ledger-prices/1.0'},signal:AbortSignal.timeout(30000)});if(r.ok)return await r.json();}catch{}await sleep(2000*(i+1));}return null;}
export async function fetchDay(date,{get=getJSON,pause=sleep}={}){const ymd=date.replaceAll('-',''),roc=`${date.slice(0,4)}/${date.slice(5,7)}/${date.slice(8)}`;
 const tw=parseTwse(await get(`https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${ymd}&type=ALLBUT0999&response=json`));await pause(1500);
 if(!tw)return null;const tp=parseTpex(await get(`https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date=${roc}&type=AL&response=json`))||{};await pause(1500);
 return {T:tw,O:tp};}
// history/YYYY-MM.json：{d:[日期...], c:{代號:[收盤...]}, m:{代號:'T'|'O'}}
export function addDay(h,date,day,omit=new Set()){h??={d:[],c:{},m:{}};if(h.d.includes(date))return h;const d=[...h.d,date].sort(),i=d.indexOf(date);
 for(const k of Object.keys(h.c))h.c[k].splice(i,0,null);
 for(const [m,map] of Object.entries(day))for(const [s,c] of Object.entries(map)){if(omit.has(s))continue;if(!h.c[s])h.c[s]=Array(d.length).fill(null);h.c[s][i]=c;h.m[s]=m;}
 h.d=d;return h;}
export function latestFrom(months,omit=new Set()){const rows=[];for(const h of months)h.d.forEach((d,i)=>rows.push([d,h,i]));rows.sort((a,b)=>a[0].localeCompare(b[0]));
 const L=rows.at(-1),P=rows.at(-2);if(!L)return null;const c={};
 for(const [s,col] of Object.entries(L[1].c)){if(omit.has(s))continue;const v=col[L[2]];if(v==null)continue;const prev=P?P[1].c[s]?.[P[2]]??null:null;c[s]=[v,prev,L[1].m[s]];}
 return {date:L[0],prevDate:P?.[0]||null,source:'證交所／櫃買中心每日收盤行情',c};}
function taipeiToday(){return new Date(Date.now()+8*3600000).toISOString().slice(0,10);}
async function main(){const args=process.argv.slice(2),arg=(k,d)=>{const i=args.indexOf(k);return i>=0?args[i+1]:d;};
 const out=path.resolve(arg('--out','data/prices')),need=Number(arg('--backfill','3')),omit=new Set(String(process.env.PRICE_OMIT||'').split(/[\s,]+/).filter(Boolean).map(s=>s.toUpperCase()));
 const hdir=path.join(out,'history');fs.mkdirSync(hdir,{recursive:true});
 const load=ym=>{try{return JSON.parse(fs.readFileSync(path.join(hdir,ym+'.json'),'utf8'));}catch{return null;}};
 const have=new Set();for(const f of fs.readdirSync(hdir).filter(f=>/^\d{4}-\d\d\.json$/.test(f)))for(const d of load(f.slice(0,7))?.d||[])have.add(d);
 let found=0,changed=new Set();const today=taipeiToday();
 for(let k=0;k<need*2+10&&found<need;k++){const date=new Date(Date.parse(today+'T00:00:00Z')-k*86400000).toISOString().slice(0,10),wd=new Date(date+'T00:00:00Z').getUTCDay();if(wd===0||wd===6)continue;
  if(have.has(date)){found++;continue;}
  // 當天 14:30（台北）以前還沒有收盤資料
  if(date===today&&new Date(Date.now()+8*3600000).toISOString().slice(11,16)<'14:30')continue;
  const day=await fetchDay(date);if(!day){console.log(date,'非交易日或尚無資料');continue;}
  const ym=date.slice(0,7);const h=addDay(load(ym),date,day,omit);fs.writeFileSync(path.join(hdir,ym+'.json'),JSON.stringify(h));changed.add(ym);have.add(date);found++;
  console.log(date,'上市',Object.keys(day.T).length,'上櫃',Object.keys(day.O).length);}
 // 既有檔案也套用 PRICE_OMIT（之後新增的不公開代號會被移除）
 const months=fs.readdirSync(hdir).filter(f=>/^\d{4}-\d\d\.json$/.test(f)).sort();
 for(const f of months){const h=load(f.slice(0,7));let dirty=false;for(const s of omit)if(h.c[s]){delete h.c[s];delete h.m[s];dirty=true;}if(dirty)fs.writeFileSync(path.join(hdir,f),JSON.stringify(h));}
 fs.writeFileSync(path.join(hdir,'index.json'),JSON.stringify({months:months.map(f=>f.slice(0,7))}));
 const recent=months.slice(-2).map(f=>load(f.slice(0,7)));const latest=latestFrom(recent,omit);if(latest)fs.writeFileSync(path.join(out,'latest.json'),JSON.stringify(latest));
 console.log('完成：最新',latest?.date,'前一交易日',latest?.prevDate,'共',latest?Object.keys(latest.c).length:0,'檔');}
if(import.meta.url===`file://${process.argv[1]}`)main().catch(e=>{console.error(e);process.exit(1);});
