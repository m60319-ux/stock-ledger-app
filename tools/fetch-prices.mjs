#!/usr/bin/env node
// 抓證交所（上市）與櫃買中心（上櫃）「全市場」每日收盤價，存成公開 JSON 給拾股靜態版使用。
// 只抓全市場行情（不依任何人的持股挑選代號），檔案裡只有：日期、代號、收盤價、市場別。沒有名稱、沒有持股、沒有金額。
// 用法：node tools/fetch-prices.mjs --out data/prices [--backfill 30]
//   --backfill N：往回補齊最近 N 個交易日（預設 3，已經有的日期會略過）
//   --max-new M：這次最多新抓 M 個交易日就結束（分段補歷史，每段提交一次；預設不限）
//   --summary FILE：把結果（新抓幾天、已涵蓋幾天、是否還有缺）寫成 JSON，給 workflow 判斷要不要再跑下一段
//   連線失敗的日期不記錄（下次重試）；證交所明確回覆無資料的日期記為休市（history/index.json 的 closed），之後不再查。
//   連續 5 天連線失敗就停止，避免卡住。
//   PRICE_OMIT 環境變數（選用，逗號或空白分隔）：不要寫進公開檔案的代號
import fs from 'node:fs';import path from 'node:path';
const KEEP=/^(\d{4}|00\d{2,4}[A-Z]?)$/; // 一般股票 4 碼、ETF 00 開頭；排除權證等
export function num(s){if(s==null)return null;s=String(s).replace(/<[^>]*>/g,'').replace(/[,\s]/g,'');if(!s||/^-+$/.test(s)||s==='---')return null;const n=Number(s);return Number.isFinite(n)&&n>0?n:null;}
export function parseTwse(j){if(!j||j.stat!=='OK'||!Array.isArray(j.tables))return null;const t=j.tables.find(t=>Array.isArray(t.fields)&&t.fields[0]==='證券代號'&&t.fields.includes('收盤價'));if(!t||!t.data?.length)return null;const ci=t.fields.indexOf('收盤價'),out={};for(const r of t.data){const s=String(r[0]).trim(),c=num(r[ci]);if(KEEP.test(s)&&c!=null)out[s]=c;}return out;}
export function parseTpex(j){if(!j||!Array.isArray(j.tables))return null;const t=j.tables.find(t=>Array.isArray(t.fields)&&t.fields[0]==='代號'&&t.fields.includes('收盤'));if(!t||!t.data?.length)return null;const ci=t.fields.indexOf('收盤'),out={};for(const r of t.data){const s=String(r[0]).trim(),c=num(r[ci]);if(KEEP.test(s)&&c!=null)out[s]=c;}return out;}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function getJSON(url,tries=3){for(let i=0;i<tries;i++){try{const r=await fetch(url,{headers:{'User-Agent':'stock-ledger-prices/1.0'},signal:AbortSignal.timeout(20000)});if(r.ok)return await r.json();}catch{}await sleep(3000*(i+1));}return null;}
export async function fetchDay(date,{get=getJSON,pause=sleep}={}){const ymd=date.replaceAll('-',''),roc=`${date.slice(0,4)}/${date.slice(5,7)}/${date.slice(8)}`;
 // 回傳 {status:'ok',T,O}｜{status:'closed'}（證交所回覆無資料＝休市或尚未公布）｜{status:'error'}（連線失敗或上櫃缺資料，下次重試）
 const twj=await get(`https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${ymd}&type=ALLBUT0999&response=json`);await pause(1500);
 if(twj==null)return {status:'error',why:'證交所連線失敗'};const tw=parseTwse(twj);if(!tw)return {status:'closed'};
 const tp=parseTpex(await get(`https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date=${roc}&type=AL&response=json`));await pause(1500);
 if(!tp)return {status:'error',why:'櫃買中心沒有資料或連線失敗'};
 return {status:'ok',T:tw,O:tp};}
// history/YYYY-MM.json：{d:[日期...], c:{代號:[收盤...]}, m:{代號:'T'|'O'}}
export function addDay(h,date,day,omit=new Set()){h??={d:[],c:{},m:{}};if(h.d.includes(date))return h;const d=[...h.d,date].sort(),i=d.indexOf(date);
 for(const k of Object.keys(h.c))h.c[k].splice(i,0,null);
 for(const [m,map] of Object.entries(day))for(const [s,c] of Object.entries(map)){if(omit.has(s))continue;if(!h.c[s])h.c[s]=Array(d.length).fill(null);h.c[s][i]=c;h.m[s]=m;}
 h.d=d;return h;}
// 移除某一天（例如當時上櫃資料沒抓到，要重抓）；沒有任何收盤價的代號一併移除
export function dropDay(h,date){const i=h.d.indexOf(date);if(i<0)return h;h.d.splice(i,1);for(const s of Object.keys(h.c)){h.c[s].splice(i,1);if(h.c[s].every(v=>v==null)){delete h.c[s];delete h.m[s];}}return h;}
export function latestFrom(months,omit=new Set()){const rows=[];for(const h of months)h.d.forEach((d,i)=>rows.push([d,h,i]));rows.sort((a,b)=>a[0].localeCompare(b[0]));
 const L=rows.at(-1),P=rows.at(-2);if(!L)return null;const c={};
 for(const [s,col] of Object.entries(L[1].c)){if(omit.has(s))continue;const v=col[L[2]];if(v==null)continue;const prev=P?P[1].c[s]?.[P[2]]??null:null;c[s]=[v,prev,L[1].m[s]];}
 return {date:L[0],prevDate:P?.[0]||null,source:'證交所／櫃買中心每日收盤行情',c};}
function taipeiToday(){return new Date(Date.now()+8*3600000).toISOString().slice(0,10);}
async function main(){const args=process.argv.slice(2),arg=(k,d)=>{const i=args.indexOf(k);return i>=0?args[i+1]:d;};
 const out=path.resolve(arg('--out','data/prices')),need=Number(arg('--backfill','3')),maxNew=Number(arg('--max-new','0'))||Infinity,summaryFile=arg('--summary',null);
 const omit=new Set(String(process.env.PRICE_OMIT||'').split(/[\s,]+/).filter(Boolean).map(s=>s.toUpperCase()));
 const hdir=path.join(out,'history');fs.mkdirSync(hdir,{recursive:true});
 const load=ym=>{try{return JSON.parse(fs.readFileSync(path.join(hdir,ym+'.json'),'utf8'));}catch{return null;}};
 const monthFiles=()=>fs.readdirSync(hdir).filter(f=>/^\d{4}-\d\d\.json$/.test(f)).sort();
 let idx={};try{idx=JSON.parse(fs.readFileSync(path.join(hdir,'index.json'),'utf8'));}catch{}
 const closed=new Set(idx.closed||[]),have=new Set(),thin=new Set();
 // 上櫃收盤少於 100 檔的日子視為當時沒抓完整（舊版會留下空的上櫃資料），重新抓並取代
 for(const f of monthFiles()){const h=load(f.slice(0,7));if(!h)continue;h.d.forEach((d,i)=>{have.add(d);let o=0;for(const [s,col] of Object.entries(h.c))if(h.m[s]==='O'&&col[i]!=null)o++;if(o<100)thin.add(d);});}
 if(thin.size)console.log('需要重抓（上櫃資料不完整）：',[...thin].sort().join(' '));
 // 每抓到一天就更新 index.json 與 latest.json，中途被停也不會留下不一致的檔案
 const writeIndex=()=>{const months=monthFiles();fs.writeFileSync(path.join(hdir,'index.json'),JSON.stringify({months:months.map(f=>f.slice(0,7)),closed:[...closed].sort()}));
  const latest=latestFrom(months.slice(-2).map(f=>load(f.slice(0,7))),omit);if(latest)fs.writeFileSync(path.join(out,'latest.json'),JSON.stringify(latest));return latest;};
 let found=0,fresh=0,errors=0,streak=0,stop='';const today=taipeiToday();
 for(let k=0;k<need*2+30&&found<need;k++){const date=new Date(Date.parse(today+'T00:00:00Z')-k*86400000).toISOString().slice(0,10),wd=new Date(date+'T00:00:00Z').getUTCDay();if(wd===0||wd===6)continue;
  if(have.has(date)&&!thin.has(date)){found++;continue;}
  if(closed.has(date))continue;
  // 當天 14:30（台北）以前還沒有收盤資料
  if(date===today&&new Date(Date.now()+8*3600000).toISOString().slice(11,16)<'14:30')continue;
  if(fresh>=maxNew){stop='max-new';break;}
  const day=await fetchDay(date);
  if(day.status==='closed'){console.log(date,'休市或尚無資料');if(date!==today)closed.add(date);streak=0;continue;}
  if(day.status!=='ok'&&thin.has(date)){found++;console.log(date,'重抓失敗，保留原資料');if(day.status==='error'){errors++;streak++;}continue;}
  if(day.status==='error'){errors++;streak++;console.log(date,'略過（'+day.why+'），下次重試');if(streak>=5){stop='errors';console.log('連續 5 天連線失敗，先停止');break;}continue;}
  streak=0;const ym=date.slice(0,7);let h0=load(ym);if(h0&&thin.has(date)){h0=dropDay(h0,date);thin.delete(date);}const h=addDay(h0,date,day,omit);fs.writeFileSync(path.join(hdir,ym+'.json'),JSON.stringify(h));have.add(date);found++;fresh++;writeIndex();
  console.log(date,'上市',Object.keys(day.T).length,'上櫃',Object.keys(day.O).length);}
 // 既有檔案也套用 PRICE_OMIT（之後新增的不公開代號會被移除）
 for(const f of monthFiles()){const h=load(f.slice(0,7));let dirty=false;for(const s of omit)if(h.c[s]){delete h.c[s];delete h.m[s];dirty=true;}if(dirty)fs.writeFileSync(path.join(hdir,f),JSON.stringify(h));}
 const latest=writeIndex(),days=[...have].sort();
 const summary={fresh,covered:found,target:need,errors,stop:stop||(found>=need?'done':'range'),more:found<need&&stop!=='errors',first:days[0]||null,last:days.at(-1)||null,tradingDays:days.length,tickers:latest?Object.keys(latest.c).length:0};
 if(summaryFile)fs.writeFileSync(summaryFile,JSON.stringify(summary));
 console.log('完成：新抓',fresh,'天；最新',latest?.date,'前一交易日',latest?.prevDate,'共',summary.tickers,'檔；資料範圍',summary.first,'～',summary.last,'（',summary.tradingDays,'個交易日）');}
if(import.meta.url===`file://${process.argv[1]}`)main().catch(e=>{console.error(e);process.exit(1);});
