#!/usr/bin/env node
// 盤中快照：交易日台北 09:00–13:30，每 30 分鐘抓一次「全市場」盤中成交價（鉅亨網延遲報價，缺漏時由證交所基本市況報導備援），
// 寫成 quotes.json 給拾股網站讀；另寫 names.json（全市場代號→名稱，給「新增」輸入代號時帶出名稱，不含 PRICE_OMIT）。只有：日期、時間、代號、成交價、昨收、市場別。沒有名稱、沒有持股、沒有金額。
// 代號清單取自 main 分支的 data/prices/latest.json（全市場收盤價清單），扣掉 PRICE_OMIT。
// 用法：node tools/fetch-intraday.mjs --out <intraday 分支目錄> --list data/prices/latest.json [--summary FILE]
//   - 週末、休市日（證交所休市日曆 calendar.json）、09:00 前、14:00 後：不抓（GitHub 排程常延遲 5–30 分鐘，13:30 那一次最晚到 14:00 仍會執行）、不寫 quotes.json（只更新休市日曆）。
//   - --manual（或環境變數 MANUAL=true，網站「立即更新」經代理觸發）：交易日 14:00 後也抓一次（盤中報價在收盤後到隔日開盤前仍是當天 13:30 收盤價），可在證交所／櫃買每日收盤行情公布前就拿到今天收盤價。
//   - 13:25 之後開跑的那一次＝收盤那一次：等到 13:31 再抓，若多數代號的成交時間還沒到 13:30 就每 90 秒重抓，最多到 13:40，
//     抓到 13:30 收盤集合競價結果時標記 final:true。
//   - 報價資料日期不是今天（臨時休市，例如颱風假）→ 不寫。
//   - 鉅亨網每批 200 檔、間隔 400 毫秒。mis 備援每批 120 檔、間隔 2.5 秒（mis 對過於頻繁的請求會暫時封鎖 IP）。
import fs from 'node:fs';import path from 'node:path';
import { fetchAllCnyes } from './cnyes.mjs';
export const OPEN=9*60,CLOSE=13*60+30,LATE=14*60;
// 補抓：最多 2 次、每次間隔 45 秒；缺不到 20 檔就不補（多半是今天本來就沒成交的冷門股）
export const RETRY_MISSING=2,RETRY_DELAY=45000,RETRY_MIN_MISSING=20;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export function taipei(d=new Date()){const t=new Date(d.getTime()+8*3600e3);const p=n=>String(n).padStart(2,'0');return {date:`${t.getUTCFullYear()}-${p(t.getUTCMonth()+1)}-${p(t.getUTCDate())}`,dow:t.getUTCDay(),min:t.getUTCHours()*60+t.getUTCMinutes(),hms:`${p(t.getUTCHours())}:${p(t.getUTCMinutes())}:${p(t.getUTCSeconds())}`};}
export function num(s){if(s==null)return null;s=String(s).replace(/,/g,'').trim();if(!s||/^-+$/.test(s))return null;const n=Number(s);return Number.isFinite(n)&&n>0?n:null;}
// 證交所休市日曆（rwd holidaySchedule）：去掉「開始交易日／最後交易日」這類其實有交易的列
export function parseHolidays(j){if(!j||j.stat!=='ok'&&j.stat!=='OK'||!Array.isArray(j.data))return null;
 return j.data.filter(r=>/^\d{4}-\d\d-\d\d$/.test(r[0])&&!/開始交易|最後交易/.test(r[1]||'')).map(r=>r[0]).sort();}
// 收盤判定：13:30 成交的代號占九成以上＝收盤；或連兩次檢查 13:30 的檔數沒再增加（且過半）＝收盤（今天有成交但沒參加收盤集合競價的冷門股不會再更新）
export function isFinal(after,total,prevAfter=null){if(!total)return false;if(after/total>=0.9)return true;return prevAfter!=null&&after===prevAfter&&after/total>=0.5;}
export function isTradingDay(date,dow,closed=[]){return dow>=1&&dow<=5&&!closed.includes(date);}
// mis getStockInfo：z＝最近成交價（'-' 表示這一刻沒有成交）、pz＝前一筆成交價、y＝昨收、t＝時間、d＝日期 YYYYMMDD
// IVY-11：mis 的 z 與 pz 常常同時是 '-'（2026-12-29 盤中實測：2454、00881、00762 都是），但同一筆資料的 trade.z／trade.t 是當天最近一筆成交價與時間。
// z、pz 都沒有時改用 trade.z（必須 trade.t 是合法時間、累積成交量 v>0，代表今天確實成交過）；絕不用昨收 y。沒有 trade 表示今天還沒成交 → 不填。
export function parseMis(j){if(!j||j.rtcode!=='0000'||!Array.isArray(j.msgArray))return null;
 return j.msgArray.map(r=>{let price=num(r.z)??num(r.pz),t=r.t||null;
  if(price==null&&r.trade&&typeof r.trade==='object'){const tz=num(r.trade.z),vol=Number(String(r.v??'').replace(/,/g,''));
   if(tz!=null&&/^\d\d:\d\d(:\d\d)?$/.test(String(r.trade.t||''))&&vol>0){price=tz;t=String(r.trade.t).length===5?r.trade.t+':00':String(r.trade.t);}}
  return {s:String(r.c||''),ex:r.ex==='otc'?'O':'T',d:r.d?`${r.d.slice(0,4)}-${r.d.slice(4,6)}-${r.d.slice(6,8)}`:null,t,price,y:num(r.y),n:typeof r.n==='string'?r.n.trim():''};}).filter(r=>r.s);}
const SNAPSHOT_SOURCES = {
 'cnyes': '鉅亨網報價（盤中延遲報價）',
 'cnyes+twse-mis': '鉅亨網報價（部分代號用證交所基本市況報導備援）',
 'twse-mis': '證交所基本市況報導（盤中延遲報價，鉅亨網失敗改用備援）',
};
// time＝最多代號共同的成交時間（個別代號可能更早，因為那一刻沒有成交）
export function buildSnapshot(rows,{date,omit=new Set(),final=false,at=new Date(),via='twse-mis'}){const c={},n={};
 for(const r of rows){if(omit.has(r.s)||r.d!==date||r.price==null)continue;c[r.s]=[r.price,r.y,r.ex];if(r.t)n[r.t]=(n[r.t]||0)+1;}
 const time=Object.entries(n).sort((a,b)=>b[1]-a[1]||b[0].localeCompare(a[0]))[0]?.[0]||'';
 return {date,time:time.slice(0,5),final,at:at.toISOString(),source:SNAPSHOT_SOURCES[via],via,c};}
// 全市場代號→名稱（新增交易時輸入代號自動帶出名稱用）；不含 PRICE_OMIT
export function buildNames(rows,omit=new Set()){const out={};for(const r of rows){if(!r.s||omit.has(r.s)||!r.n)continue;out[r.s]=r.n;}return Object.fromEntries(Object.entries(out).sort((a,b)=>a[0].localeCompare(b[0])));}
async function getJSON(url,tries=3){for(let i=0;i<tries;i++){try{const r=await fetch(url,{headers:{'User-Agent':'stock-ledger-intraday/1.0'},signal:AbortSignal.timeout(15000)});if(r.ok)return await r.json();}catch{}await sleep(3000*(i+1));}return null;}
export async function fetchAll(list,{get=getJSON,pause=sleep,batch=120,gap=2500}={}){const rows=[];let failed=0;
 for(let i=0;i<list.length;i+=batch){const q=list.slice(i,i+batch).map(([s,m])=>`${m==='O'?'otc':'tse'}_${s}.tw`).join('|');
  const r=parseMis(await get(`https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${encodeURIComponent(q).replace(/%7C/g,'|')}&json=1&delay=0`));
  if(r)rows.push(...r);else failed++;if(i+batch<list.length)await pause(gap);}
 return {rows,failed};}
const eligibleSymbol = (s, omit) => /^(\d{4}|00\d{2,4}[A-Z]?)$/.test(s) && !omit.has(s);
// 有「今天的成交價」才算有資料；鉅亨網有價格但日期不是今天（或沒有時間）也算缺，交給備援
const hasToday=(row,date)=>!!row&&row.price!=null&&(!date||row.d===date);
export async function fetchQuotes(list, { getCnyes, getMis, pause, omit = new Set(), date = null } = {}) {
 const eligible = list.filter(([s]) => eligibleSymbol(s, omit));
 const primary = await fetchAllCnyes(eligible, { get: getCnyes, pause });
 const rows = new Map(primary.rows.map(row => [row.s, row]));
 const missing = eligible.filter(([s]) => !hasToday(rows.get(s), date));
 if (!missing.length) return { rows: [...rows.values()], failed: primary.failed, via: 'cnyes', misCount: 0 };

 const fallback = await fetchAll(missing, { get: getMis, pause });
 const requested = new Set(missing.map(([s]) => s));
 const filled = new Set();
 for (const row of fallback.rows) {
  if (!requested.has(row.s)) continue;
  const primaryRow = rows.get(row.s);
  if (hasToday(row, date)) filled.add(row.s);
  if (hasToday(row, date) || !primaryRow) rows.set(row.s, { ...row, n: primaryRow?.n || row.n });
 }
 const hasPrimaryPrice = primary.rows.some(row => row.price != null);
 const via = hasPrimaryPrice ? (filled.size ? 'cnyes+twse-mis' : 'cnyes') : 'twse-mis';
 return { rows: [...rows.values()], failed: primary.failed + fallback.failed, via, misCount: filled.size };
}
async function refreshCalendar(file,today){let cal={};try{cal=JSON.parse(fs.readFileSync(file,'utf8'));}catch{}cal.closed??={};
 const y=+today.slice(0,4);let changed=false;
 for(const yr of [y,y+1]){const old=cal.closed[yr];if(old&&cal.checked===today)continue;
  const list=parseHolidays(await getJSON(`https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?date=${yr}0101&response=json`,2));await sleep(1500);
  if(list&&list.length&&list.some(d=>d.startsWith(yr+'-'))){const v=list.filter(d=>d.startsWith(yr+'-'));if(JSON.stringify(v)!==JSON.stringify(old)){cal.closed[yr]=v;changed=true;}}}
 if(cal.checked!==today){cal.checked=today;changed=true;}cal.source='證交所休市日曆（不含颱風等臨時休市）';
 if(changed)fs.writeFileSync(file,JSON.stringify(cal)+'\n');return Object.values(cal.closed).flat();}
async function main(){const args=process.argv.slice(2),arg=(k,d)=>{const i=args.indexOf(k);return i>=0?args[i+1]:d;};
 const out=path.resolve(arg('--out','.')),listFile=arg('--list','data/prices/latest.json'),summaryFile=arg('--summary',null);
 const omit=new Set(String(process.env.PRICE_OMIT||'').split(/[\s,]+/).filter(Boolean).map(s=>s.toUpperCase()));
 const manual=args.includes('--manual')||process.env.MANUAL==='true';
 const done=s=>{console.log(s.message);if(summaryFile)fs.writeFileSync(summaryFile,JSON.stringify(s));};
 fs.mkdirSync(out,{recursive:true});let now=taipei();
 const closed=await refreshCalendar(path.join(out,'calendar.json'),now.date);
 if(!isTradingDay(now.date,now.dow,closed))return done({wrote:false,message:`${now.date} 休市（週末或休市日），不抓`});
 if(now.min<OPEN||now.min>LATE&&!manual)return done({wrote:false,message:`台北 ${now.hms} 不在 09:00–13:30 交易時段，不抓`});
 const latest=JSON.parse(fs.readFileSync(listFile,'utf8'));
 const list=Object.entries(latest.c||{}).filter(([s])=>eligibleSymbol(s,omit)).map(([s,v])=>[s,v[2]==='O'?'O':'T']);
 const closing=now.min>=CLOSE-5;let rows,failed,via,final=false,prevAfter=null;
 if(closing){const wait=Date.parse(`${now.date}T13:31:00+08:00`)-Date.now();if(wait>0){console.log(`收盤那一次：等 ${Math.round(wait/1000)} 秒到 13:31（收盤集合競價）`);await sleep(wait);}}
 for(;;){({rows,failed,via}=await fetchQuotes(list,{omit,date:now.date}));
  // IVY-11：同一輪內對「還沒有今天成交價」的代號補抓最多 2 次（間隔 45 秒），只重抓缺的代號，請求量有限。收盤那一次本來就會重抓，不再加。
  if(!closing&&rows.length){for(let k=0;k<RETRY_MISSING&&taipei().min<CLOSE+10;k++){
   const have=new Set(rows.filter(r=>hasToday(r,now.date)).map(r=>r.s));const miss=list.filter(([s])=>!have.has(s));
   if(miss.length<RETRY_MIN_MISSING)break;
   console.log(`補抓第 ${k+1} 次：${miss.length} 檔還沒有今天的成交價，${RETRY_DELAY/1000} 秒後重抓`);await sleep(RETRY_DELAY);
   const again=await fetchQuotes(miss,{omit,date:now.date});const byS=new Map(rows.map(r=>[r.s,r]));let added=0;
   for(const r of again.rows){if(hasToday(r,now.date)){if(!hasToday(byS.get(r.s),now.date))added++;byS.set(r.s,r);}else if(!byS.has(r.s))byS.set(r.s,r);}
   rows=[...byS.values()];failed+=again.failed;if(again.via&&again.via!==via&&via==='cnyes')via=again.via;
   console.log(`補抓第 ${k+1} 次：補到 ${added} 檔`);}}
  now=taipei();
  if(!closing)break;const today=rows.filter(r=>r.d===now.date&&r.price!=null),after=today.filter(r=>(r.t||'')>='13:30:00').length;
  final=isFinal(after,today.length,prevAfter);prevAfter=after;console.log(`收盤檢查：${after}/${today.length} 檔已有 13:30 收盤成交`);
  if(final||now.min>=CLOSE+10)break;await sleep(90000);}
 if(!rows.length)return done({wrote:false,message:`盤中報價全部失敗（${failed} 批），不寫`,failed});
 const dates=new Set(rows.map(r=>r.d));if(!dates.has(now.date))return done({wrote:false,message:`報價資料日期 ${[...dates].join(',')} 不是今天 ${now.date}（臨時休市？），不寫`});
 const snap=buildSnapshot(rows,{date:now.date,omit,final,via});
 for(const s of omit)if(snap.c[s])throw new Error('不公開代號出現在快照中');
 fs.writeFileSync(path.join(out,'quotes.json'),JSON.stringify(snap)+'\n');
 const names=buildNames(rows,omit),nf=path.join(out,'names.json'),nt=JSON.stringify(names)+'\n';for(const x of omit)if(names[x])throw new Error('不公開代號出現在名稱表中');
 if(Object.keys(names).length>100&&(!fs.existsSync(nf)||fs.readFileSync(nf,'utf8')!==nt))fs.writeFileSync(nf,nt);
 done({wrote:true,message:`寫入 ${now.date} ${snap.time} 盤中快照 ${Object.keys(snap.c).length}/${list.length} 檔${final?'（收盤）':''}；失敗 ${failed} 批`,count:Object.keys(snap.c).length,total:list.length,failed,final,time:snap.time});}
if(import.meta.url===`file://${process.argv[1]}`)main().catch(e=>{console.error(e.message);process.exit(1);});
