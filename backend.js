// 拾股靜態版的「瀏覽器內伺服器」：用 LedgerCore（src/ 打包）處理與 server.js 相同的 /api/* 請求。
// 儲存體（store）可以是 Google Drive（drive.js）或記憶體（示範模式、測試）。寫入一律只追加。
(function(g){'use strict';
const C=()=>g.LedgerCore;
const FILES={settings:'/d/settings.json',schema:'/d/schema.json',template:'/d/template.json',vocab:'/d/vocab.json'};
const conf={settingsFile:FILES.settings,schemaFile:FILES.schema,templateFile:FILES.template,vocabFile:FILES.vocab};
const fail=(m,s=400)=>Object.assign(new Error(m),{status:s});
// ---------- 收盤價（GitHub Action 產生的公開 JSON：只有全市場收盤價，沒有任何持股資料） ----------
// 盤中快照（intraday 分支的 quotes.json，由「盤中快照」Action 每 30 分鐘寫入）與收盤價（latest.json），取較新的一份。
// 盤中快照只在「日期比最新收盤日新」時採用；官方收盤價出來後（同一天）改用收盤價。
// pinStore（選用）：{get(),set(v)}，記住「立即更新」剛抓好的那一份快照的固定網址（commit），網頁重新整理後 15 分鐘內仍優先比較它，
// 因為 raw.githubusercontent.com 的 intraday/ 網址有約 5 分鐘 CDN 快取、而且忽略 ?t= 參數。
function createPriceSource(base,fetchImpl=g.fetch?.bind(g),{intraday=null,pinStore=null}={}){
 let latestP=null,snapP=null,calP=null,fetchedAt=null,bust='';const months=new Map();
 const PIN_TTL=15*60e3;
 const pinnedBase=()=>{const v=pinStore?.get?.();return v&&v.base&&Date.now()-v.at<PIN_TTL?v.base:null;};
 const snapKey=v=>v?`${v.date} ${v.final?'99:99':v.time||''} ${v.at||''}`:'';
 const okSnap=v=>v&&/^\d{4}-\d\d-\d\d$/.test(v.date||'')&&v.c?v:null;
 const get=async url=>{try{const r=await fetchImpl(url,{cache:'no-cache'});if(!r.ok)return null;return await r.json();}catch{return null;}};
 const latest=()=>latestP||(latestP=get(base+'latest.json'+bust).then(v=>{fetchedAt=new Date();return v;}));
 // 快照：intraday/ 分支網址＋（若有）剛抓好的固定 commit 網址，取比較新的一份
 const snapshot=()=>!intraday?Promise.resolve(null):snapP||(snapP=(async()=>{const pb=pinnedBase();
  const [a,b]=await Promise.all([get(intraday+'quotes.json?t='+Date.now()).then(okSnap),pb?get(pb+'quotes.json').then(okSnap):null]);
  return a&&b?(snapKey(b)>snapKey(a)?b:a):a||b;})());
 const calendar=()=>!intraday?Promise.resolve(null):calP||(calP=get(intraday+'calendar.json'));
 let namesP=null;const names=()=>!intraday?Promise.resolve(null):namesP||(namesP=get(intraday+'names.json'));
 let indexP=null;const index=()=>indexP||(indexP=get(base+'history/index.json'));
 // history/index.json 列出有哪些月份，避免對不存在的月份發出請求（沒有 index 時才逐月嘗試）
 const month=async ym=>{const idx=await index();if(idx&&Array.isArray(idx.months)&&!idx.months.includes(ym))return null;if(!months.has(ym))months.set(ym,get(base+'history/'+ym+'.json'));return months.get(ym);};
 async function getCloses(symbol,from,to){if(!/^[A-Za-z0-9]+$/.test(symbol||'')||!/^\d{4}-\d\d-\d\d$/.test(from)||!/^\d{4}-\d\d-\d\d$/.test(to)||from>to)throw fail('代號或日期格式無效');
  const out=[];let y=+from.slice(0,4),m=+from.slice(5,7);const ey=+to.slice(0,4),em=+to.slice(5,7);
  while(y<ey||(y===ey&&m<=em)){const h=await month(`${y}-${String(m).padStart(2,'0')}`);const col=h?.c?.[symbol];if(col)h.d.forEach((d,i)=>{if(col[i]!=null&&d>=from&&d<=to)out.push({date:d,close:col[i]});});m++;if(m>12){m=1;y++;}}
  return out;}
 const sourceNames=new Map([['cnyes','鉅亨網'],['twse-mis','證交所（備援）'],['cnyes+twse-mis','鉅亨網＋證交所備援']]);
 const snapSource=s=>{const via=sourceNames.has(s.via)?s.via:'twse-mis';return {via,sourceName:sourceNames.get(via)};};
 const closeSource='GitHub Action 每日收盤價（證交所／櫃買中心公開資料）';
 const useSnap=(l,s)=>!!s&&(!l||s.date>(l.date||''));
 async function quote(symbol){const [l,s]=await Promise.all([latest(),snapshot()]);
  if(useSnap(l,s)){const v=s.c[symbol];if(v&&v[0]!=null){const lv=l?.c?.[symbol];return {close:v[0],date:s.date,time:s.time||null,prevClose:v[1]??lv?.[0]??null,prevDate:l?.date||null,source:s.final?'收盤快照':'盤中快照 '+(s.time||''),market:v[2]==='O'?'TPEX':'TWSE',intraday:true,final:!!s.final,...snapSource(s)};}}
  const v=l?.c?.[symbol];if(!v||v[0]==null)return null;return {close:v[0],date:l.date,prevClose:v[1]??null,prevDate:v[1]!=null?l.prevDate:null,source:v[2]==='O'?'TPEX':'TWSE'};}
 // 立即更新：丟掉快取重新讀（盤中快照＋收盤價）；不會讓伺服器端多抓一次。
 // opt.intradaySha：「立即更新」經代理抓好後的 intraday 分支 commit → 直接讀那個 commit 的檔案（不受 CDN 快取影響）
 // opt.bustClose：收盤價剛重新部署 → latest.json 加 ?t= 避開瀏覽器快取
 function refresh(opt={}){latestP=null;snapP=null;indexP=null;months.clear();bust=opt.bustClose?'?t='+Date.now():'';
  if(opt.intradaySha&&/^[0-9a-f]{40}$/.test(opt.intradaySha)&&intraday&&/\/intraday\/$/.test(intraday))pinStore?.set?.({base:intraday.replace(/\/intraday\/$/,'/'+opt.intradaySha+'/'),at:Date.now()});}
 const snapshotStatus=s=>({date:s.date,time:s.time||null,final:!!s.final,at:s.at||null,source:s.source||'證交所基本市況報導（盤中延遲報價）',...snapSource(s)});
 async function status(){const [l,s]=await Promise.all([latest(),snapshot()]);const snap=useSnap(l,s);
  return {source:closeSource,date:l?.date||null,prevDate:l?.prevDate||null,count:l?Object.keys(l.c||{}).length:0,available:!!l,fetchedAt:fetchedAt?fetchedAt.toISOString():null,
   active:snap?{kind:'intraday',...snapshotStatus(s)}:l?{kind:'close',date:l.date,source:closeSource,via:null}:null,
   intraday:s?{...snapshotStatus(s),count:Object.keys(s.c).length}:null};}
 return {latest,getCloses,quote,status,refresh,calendar,snapshot,names};
}
// ---------- 台股交易時段（台北時間 09:00–13:30，週一到週五，排除休市日）----------
function taipeiParts(d=new Date()){const t=new Date(d.getTime()+8*3600e3);const p=n=>String(n).padStart(2,'0');return {date:`${t.getUTCFullYear()}-${p(t.getUTCMonth()+1)}-${p(t.getUTCDate())}`,dow:t.getUTCDay(),min:t.getUTCHours()*60+t.getUTCMinutes(),hm:`${p(t.getUTCHours())}:${p(t.getUTCMinutes())}`};}
const OPEN=9*60,CLOSE=13*60+30;
function isTradingDay(date,dow,closed=[]){return dow>=1&&dow<=5&&!(closed||[]).includes(date);}
// 自動更新的時間點（台北時間，分鐘）：Action 排程在 :00／:30 開跑、約 1–5 分鐘寫好檔案，所以網頁在 +5 分鐘讀；
// 13:30 那一次要等收盤集合競價撮合完成（Action 等到 13:31 之後才抓），網頁在 13:40 讀這份收盤快照。
const REFRESH_MODES={'5':'盤中每 5 分鐘','30':'盤中每 30 分鐘','60':'盤中每 1 小時','close':'只在收盤後更新一次（13:30 收盤快照）','off':'不自動更新（只用「立即更新」）'};
function refreshSlots(mode){const s=[];if(mode==='5')for(let m=OPEN;m<CLOSE;m+=5)s.push(m+5);else if(mode==='30')for(let m=OPEN;m<CLOSE;m+=30)s.push(m+5);else if(mode==='60')for(let m=OPEN;m<CLOSE;m+=60)s.push(m+5);if(mode in REFRESH_MODES&&mode!=='off')s.push(CLOSE+10);return s;}
// 回傳現在該觸發的時間點（分鐘）或 null。done：已觸發過的 key 集合（`日期 分鐘`）。每個時間點只在 20 分鐘內有效，避免晚開網頁時補跑舊的。
function dueSlot(mode,now,closed,done){const t=taipeiParts(now);if(!isTradingDay(t.date,t.dow,closed))return null;
 // 每個時間點的有效期間：原本 20 分鐘；每 5 分鐘模式縮為 5 分鐘，避免舊的時間點在下一個之後仍被補跑。
 const win=mode==='5'?5:20;
 for(const m of refreshSlots(mode).slice().reverse()){if(t.min>=m&&t.min<m+win){const k=t.date+' '+m;return done&&done.has(k)?null:{key:k,min:m};}}return null;}
// IVY-11：某個自動更新時間點預期看到的快照。伺服器在 :00／:30 開跑，快照時間約是開跑後 1–3 分鐘；
// 所以時間點 m 預期「最近一個 :00／:30 排程」之後的快照：快照日期是今天，且快照時間 ≥ 該排程時間 − 2 分鐘（5 分鐘模式也以 30 分鐘排程為準，因為伺服器仍每 30 分鐘寫一次）。
// 13:40 讀收盤快照：要 final 或時間 ≥ 13:25。
function snapshotMeetsSlot(mode,slotMin,snap,today){if(!snap||snap.date!==today)return false;
 if(slotMin>=CLOSE+10)return !!snap.final||String(snap.time||'')>='13:25';
 const sched=Math.floor((slotMin-5)/30)*30;const mm=/^(\d\d):(\d\d)/.exec(String(snap.time||''));if(!mm)return false;
 return (+mm[1]*60+(+mm[2]))>=sched-2;}
// 補讀：讀到的快照比預期舊時，每 2 分鐘再讀一次，直到讀到新的、或到下一個時間點、或超過 20 分鐘；只在交易時段內（到 13:50）。
const STALE_RETRY_MS=2*60e3,STALE_RETRY_MAX_MS=20*60e3;
function closedDates(cal){if(!cal)return [];return Object.values(cal.closed||{}).flat().filter(x=>/^\d{4}-\d\d-\d\d$/.test(x));}
// ---------- 收件匣合併（Owen 等外部寫入者）----------
// 外部寫入者只追加到自己的收件匣檔（例：inbox-owen.jsonl），網站載入時依 id 冪等合併進帳本：
// 帳本已有同 id 且內容相同 → 略過；同 id 內容不同 → 衝突（不合併、列出來）；import_key 已存在 → 視為重複匯入略過；
// 壞行／不符 schema → 不合併、列出行號。合併時原樣追加收件匣那一行（保留位元組與順序），從不修改或刪除收件匣。
const canon=v=>Array.isArray(v)?'['+v.map(canon).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}':JSON.stringify(v);
// ledgerCheck（選用，當沖帳本用）：'daytrade' → 只收 ledger 為 "daytrade" 的行；'main' → 不收 ledger 為 "daytrade" 的行（放錯收件匣的不當沖紀錄不合併）。
function planInboxMerge(journalText,inboxText,{schema,validateEntry,ledgerCheck=null}={}){
 const out={lines:'',merged:[],already:0,duplicateImport:[],conflicts:[],invalid:[],wrongLedger:[],total:0};
 if(!inboxText)return out;
 const byId=new Map(),keys=new Set();
 for(const raw of String(journalText||'').split('\n')){if(!raw.trim())continue;let e;try{e=JSON.parse(raw);}catch{continue;}if(e&&e.id!=null)byId.set(String(e.id),canon(e));if(e&&e.import_key!=null&&!e.corrects)keys.add(e.import_key);}
 const parts=String(inboxText).split('\n');
 parts.forEach((raw0,i)=>{const raw=raw0.replace(/\r$/,'');if(!raw.trim())return;out.total++;const line=i+1;let e;
  try{e=JSON.parse(raw);}catch{out.invalid.push({line,reason:'不是有效的 JSON'});return;}
  if(!e||typeof e!=='object'||Array.isArray(e)){out.invalid.push({line,reason:'不是物件'});return;}
  if(typeof e.id!=='string'||!e.id.trim()){out.invalid.push({line,reason:'缺少 id'});return;}
  const id=e.id,c=canon(e);
  // 放錯帳本的紀錄不是壞行：單獨計算（wrongLedger），不合併、不算 invalid。belongs＝這行屬於哪個帳本。
  if(ledgerCheck==='daytrade'&&e.ledger!=='daytrade'){out.wrongLedger.push({line,id,belongs:'main'});return;}
  if(ledgerCheck==='main'&&e.ledger==='daytrade'){out.wrongLedger.push({line,id,belongs:'daytrade'});return;}
  if(byId.has(id)){if(byId.get(id)===c)out.already++;else out.conflicts.push({line,id,reason:'帳本已有同 id 但內容不同'});return;}
  if(schema&&validateEntry){const errs=validateEntry(e,schema);if(errs.length){out.invalid.push({line,id,reason:'不符 schema：'+errs.slice(0,3).join('；')});return;}}
  if(e.import_key!=null&&!e.corrects&&keys.has(e.import_key)){out.duplicateImport.push({line,id,import_key:e.import_key});return;}
  byId.set(id,c);if(e.import_key!=null&&!e.corrects)keys.add(e.import_key);out.merged.push(id);out.lines+=raw+'\n';});
 return out;}
// 依內容判斷收件匣屬於哪個帳本：每一行有效紀錄都有 "ledger":"daytrade" → daytrade；都沒有 → main；混在一起 → mixed；沒有任何有效紀錄 → unknown
function detectInboxLedger(text){let day=0,main=0,bad=0;for(const raw of String(text||'').split('\n')){const s=raw.replace(/\r$/,'');if(!s.trim())continue;let e;try{e=JSON.parse(s);}catch{bad++;continue;}if(!e||typeof e!=='object'||Array.isArray(e)||typeof e.id!=='string'){bad++;continue;}if(e.ledger==='daytrade')day++;else main++;}
 return {ledger:day&&!main?'daytrade':main&&!day?'main':day&&main?'mixed':'unknown',daytrade:day,main,bad};}
const SHORT=(m,n=160)=>String(m??'').replace(/\s+/g,' ').slice(0,n);
// ---------- 後端 ----------
function createBackend({store,prices,now=()=>new Date(),ledgerCheck=null}){
 let cache=null;
 // IVY-10：寫入後用記憶體裡已知的帳本內容重建，不再重抓 Drive；store.cached() 沒有可用內容時才重新讀取
 function adopt(){const c=store.cached?.();if(!c){cache=null;return;}cache=null;pendingAdopt=c;}
 let pendingAdopt=null;
 async function snapshot(){if(cache)return cache;const d=pendingAdopt||await store.load();pendingAdopt=null;const core=C();
  const VFS=core.config.VFS;VFS[FILES.settings]=d.settings;VFS[FILES.schema]=d.schema;VFS[FILES.template]=d.template;if(d.vocab)VFS[FILES.vocab]=d.vocab;else delete VFS[FILES.vocab];
  const loaded=core.journal.parse(d.journalText),r=core.journal.resolve(loaded.entries),ex=core.exclude.parseExcluded(d.appSettings||{});
  cache={d,loaded,r,entries:r.effective,ex,counted:core.exclude.withoutExcluded(r.effective,ex),countedRaw:core.exclude.withoutExcluded(loaded.entries,ex)};return cache;}
 const invalidate=()=>{cache=null;pendingAdopt=null;};
 function nameMap(entries){const m={};for(const e of [...entries].sort((a,b)=>String(a.datetime).localeCompare(String(b.datetime))))if(e.symbol&&typeof e.name==='string'&&e.name.trim())m[e.symbol]=e.name.trim();return m;}
 function marketMap(entries){const m={};for(const e of [...entries].sort((a,b)=>String(a.datetime).localeCompare(String(b.datetime))))if(e.symbol&&e.market)m[e.symbol]=e.market;return m;}
 async function priceMap(s){const core=C(),open=new Set(core.ledger.compute(s.counted,s.d.settings,{}).positions.filter(x=>x.Q>0).map(x=>x.symbol)),p={};
  for(const sym of open){const q=await prices.quote(sym);if(q)p[sym]=q;}return p;}
 async function ledger(s){return C().ledger.compute(s.counted,s.d.settings,await priceMap(s),{now:now()});}
 // 與 append-worker.js 相同的規則：import_key 去重、prepare、business 驗證；交給 store 在版本檢查下追加。
 async function append(inputs){const core=C();const result=await store.append(text=>{
   const loaded=core.journal.parse(text);if(loaded.errors.length)throw fail('帳本有壞行，請先修復後再寫入',422);
   const existing=loaded.entries,keys=new Set(existing.map(e=>e.import_key).filter(k=>k!=null)),entries=[],skipped=[],schema=core.config.json(FILES.schema);
   for(const input of inputs){if(input.import_key!=null&&!input.corrects&&keys.has(input.import_key)){skipped.push(input);continue;}
    const e=core.schema.prepare(input,conf,[...existing,...entries],input.corrects||input.review_of?'amend':'new');core.schema.business(e,[...existing,...entries],schema);entries.push(e);if(e.import_key!=null)keys.add(e.import_key);}
   return {lines:entries.map(e=>JSON.stringify(e)+'\n').join(''),result:{entries,skipped}};});
  adopt();return result;}
 async function api(path,data){
  const url=new URL(path,'http://local'),p=decodeURIComponent(url.pathname),method=data===undefined?'GET':'POST',core=C();
  const s=await snapshot(),{loaded,r,entries,ex,counted,countedRaw}=s,settings=s.d.settings;
  if(p==='/api/status'){const vocab=s.d.vocab||core.vocab.defaults;return {static:true,excluded:[...ex.values()],names:nameMap(loaded.entries),markets:marketMap(loaded.entries),mode:store.label,readonly:!!store.readonly,remote:false,storage:{enabled:false,provider:store.kind},journal:store.fileName||'journal.jsonl',count:loaded.entries.length,errors:loaded.errors,warnings:[...r.warnings,...(s.d.vocab?[]:['vocab.json 不存在，使用內建詞彙'])],aiMode:'停用',prices:await prices.status(),writable:!store.readonly,vocab,settings,actions:core.config.json(FILES.schema).properties.action.enum,disclaimer:'僅供記帳與回顧，不構成投資建議'};}
  if(p==='/api/journal')return url.searchParams.get('view')==='raw'?loaded:{...r,effective:ex.size?entries.map(e=>core.exclude.isExcluded(e,ex)?{...e,_excluded:true}:e):entries,errors:loaded.errors};
  if(p==='/api/ledger'){const result=await ledger(s),account=url.searchParams.get('account');if(account&&account!=='all')return {...result,positions:result.positions.filter(e=>e.account===account),summary:result.accounts[account]||null};return {...result,summary:result.all};}
  const st=p.match(/^\/api\/stock\/([^/]+)\/([^/]+)$/);if(st){const l=await ledger(s),pm=await priceMap(s),asof=core.config.nowISO().slice(0,10).replaceAll('-','');let lots=null;try{lots=core['broker-export'].build(countedRaw,{account:st[1],settings,prices:pm,asof,names:nameMap(loaded.entries)}).lots.filter(x=>x.symbol===st[2]);}catch{}return {lots,quote:pm[st[2]]||null,position:l.positions.find(e=>e.account===st[1]&&e.symbol===st[2])||null,history:l.history.filter(e=>e.account===st[1]&&e.symbol===st[2]),events:entries.filter(e=>e.account===st[1]&&e.symbol===st[2])};}
  if(p==='/api/analysis'){const a=url.searchParams.get('account'),sel=counted.filter(e=>!a||a==='all'||e.account===a),vocab=s.d.vocab||core.vocab.defaults;const outcomes=await core.outcomes.evaluate(sel,prices,vocab),patterns=core.patterns.analyze(sel,outcomes,vocab),checks=await core.patterns.consistency(sel,prices);return {outcomes,patterns,consistency:checks};}
  if(p==='/api/security'){const symbol=core.autofill.normalizeSymbol(url.searchParams.get('symbol')||'');if(!core.autofill.isCompleteSymbol(symbol))throw fail('代號格式無效');const n=nameMap(loaded.entries)[symbol]||(prices.names?(await prices.names())?.[symbol]:null)||null,m=marketMap(loaded.entries)[symbol]||null;const q=await prices.quote(symbol);return {symbol,name:n,market:m||(q?((q.market||q.source)==='TPEX'?'上櫃':'上市'):null),security_type:core.autofill.inferSecurityType(symbol),found:!!n};}
  if(p==='/api/prices')return prices.getCloses(url.searchParams.get('symbol')||'',url.searchParams.get('from')||'',url.searchParams.get('to')||'');
  if(p==='/api/prices/status')return prices.status();
  if(p==='/api/preview-fees')return core.fees.previewFees(data,settings);
  if(p==='/api/reconcile')return {date:null,checks:{}};
  if(store.readonly&&method==='POST')throw fail('唯讀：不允許寫入',405);
  if(p==='/api/entries'&&method==='POST')return append([data]);
  const edit=p.match(/^\/api\/entries\/([^/]+)\/(amend|void|review)$/);
  if(edit&&method==='POST'){const b=data||{},original=loaded.entries.find(e=>e.id===edit[1]);if(!original)throw fail('找不到紀錄',404);const target=entries.find(e=>e._history.includes(original.id));if(!target)throw fail('紀錄已作廢或不在有效更正鏈',422);let e,mode=edit[2];
   if(mode==='void'){if(typeof b.reason!=='string'||!b.reason.trim())throw fail('作廢原因必填');e={datetime:target.datetime,account:target.account,symbol:target.symbol,name:target.name,action:target.action,executed:false,void:true,corrects:target.id,note:'作廢：'+b.reason.trim()};}
   else if(mode==='amend')e={...target,...b,id:undefined,corrects:target.id,void:false};
   else{const outcome={...(b.outcome||b),reviewed_at:core.config.nowISO()};if(core.config.json(FILES.schema).properties.action.enum.includes('檢討'))e={account:target.account,symbol:target.symbol,name:target.name,action:'檢討',review_of:target.id,executed:false,outcome};else{e={...target,id:undefined,corrects:target.id,outcome};mode='amend-fallback';}}
   return {...await append([e]),mode};}
  throw fail('靜態版不支援這個功能：'+p,404);
 }
 // 讀取 store 的收件匣（或使用者選的追加檔），在版本檢查下冪等合併。
 let lastMerge=null;
 async function mergeText(inboxText,source){const core=C();const snap0=await snapshot();const schema=core.config.json(FILES.schema);let plan=null;
  // 空的收件匣：不用再下載一次帳本
  if(!String(inboxText||'').trim()){plan=planInboxMerge('',inboxText);plan.ledgerLines=snap0.loaded.entries.length;const {lines:l0,...rep0}=plan;lastMerge={...rep0,source,at:new Date().toISOString()};return lastMerge;}
  await store.append(base=>{plan=planInboxMerge(base,inboxText,{schema,validateEntry:core.schema.validateEntry,ledgerCheck});plan.ledgerLines=String(base||'').split('\n').filter(l=>l.trim()).length+plan.merged.length;return {lines:plan.lines,result:plan};});
  if(plan.merged.length)adopt(); // 沒有新紀錄就不用重讀帳本
  const {lines,...report}=plan;lastMerge={...report,source,at:new Date().toISOString()};return lastMerge;}
 async function mergeInbox(){if(!store.loadInbox)return null;const inbox=await store.loadInbox();if(inbox==null)return null;return mergeText(inbox.text,inbox.name);}
 async function exportFile(kind){const s=await snapshot();return kind==='csv'?C().csv.stringify(s.entries):s.d.journalText;}
 // ---------- 連結的 Owen 收件匣（Owen 用自己的連接器建立、Kay 用選檔視窗授權給本 App；網站只讀不寫）----------
 let linkedStatus=[];
 const linkedConf=async()=>{const a=(await snapshot()).d.appSettings||{};return {ids:Array.isArray(a.ownerInboxIds)?a.ownerInboxIds.filter(x=>typeof x==='string'&&x):[],meta:a.ownerInboxMeta&&typeof a.ownerInboxMeta==='object'?a.ownerInboxMeta:{}};};
 async function mergeLinked(){const {ids,meta}=await linkedConf(),out=[];
  for(const id of ids){try{if(!store.loadLinked)throw fail('這個儲存體不支援連結收件匣');const f=await store.loadLinked(id);const r=await mergeText(f.text,f.name);out.push({id,name:f.name,ok:true,report:r,at:r.at});}
   catch(e){out.push({id,name:meta[id]?.name||id,ok:false,relink:[401,403,404].includes(e.status)||e.code==='AUTH',error:e.message,at:new Date().toISOString()});}}
  linkedStatus=out;return out;}
 async function linkInbox(id,name){if(typeof id!=='string'||!id)throw fail('檔案 ID 無效');const {ids,meta}=await linkedConf();
  await saveAppSettingsPatch({ownerInboxIds:[...new Set([...ids,id])],ownerInboxMeta:{...meta,[id]:{name:name||null,linked_at:C().config.nowISO()}}});}
 async function unlinkInbox(id){const {ids,meta}=await linkedConf(),m={...meta};delete m[id];await saveAppSettingsPatch({ownerInboxIds:ids.filter(x=>x!==id),ownerInboxMeta:m});linkedStatus=linkedStatus.filter(x=>x.id!==id);}
 // ---------- 同步（開啟、切換帳本、回到分頁、定時、手動按鈕共用）----------
 // 讀網站建立的收件匣與所有連結的 Owen 收件匣，依 id 合併；回傳彙總，並（盡力）更新同步狀態檔 sync-status.json（只放筆數／時間，沒有金額、價格、股票名稱）。
 let lastSummary=null,statusSig='',statusAt=0,prevStatus,syncing=null;
 const cnt=(r,k)=>Array.isArray(r[k])?r[k].length:(r[k]||0);
 async function syncAll({trigger='manual'}={}){if(syncing)return syncing;syncing=(async()=>{
  const parts=[];
  try{await store.ensureInbox?.();const r=await mergeInbox();if(r)parts.push({id:store.ids?.['inbox-owen']||null,name:'inbox-owen.jsonl',linked:false,ok:true,report:r});}
  catch(e){parts.push({id:null,name:'inbox-owen.jsonl',linked:false,ok:false,error:SHORT(e.message)});}
  try{for(const x of await mergeLinked())parts.push({id:x.id,name:x.name,linked:true,ok:x.ok,report:x.report,error:x.ok?null:SHORT(x.error),relink:!!x.relink});}
  catch(e){parts.push({id:null,name:'（連結的收件匣）',linked:true,ok:false,error:SHORT(e.message)});}
  const ok=parts.filter(p=>p.ok),bad=parts.filter(p=>!p.ok),linked=parts.filter(p=>p.linked);
  const sumOf=k=>ok.reduce((n,p)=>n+cnt(p.report,k),0);
  const agg={merged:sumOf('merged'),already:sumOf('already'),wrongLedger:sumOf('wrongLedger'),invalid:sumOf('invalid'),conflicts:sumOf('conflicts'),duplicateImport:sumOf('duplicateImport')};
  const hasSource=linked.length>0||ok.some(p=>!p.linked&&p.report.total>0);
  const status=bad.length?'error':hasSource?'ok':'unlinked';
  const primary=linked[0]||ok.find(p=>!p.linked&&p.report.total>0)||null;
  const lastOk=[...ok].reverse().find(p=>p.report.ledgerLines!=null);
  const ledgerLines=lastOk?lastOk.report.ledgerLines:(await snapshot()).loaded.entries.length;
  const at=C().config.nowISO();
  const sum={trigger,at,status,...agg,ledgerLines,inboxTotalLines:ok.reduce((n,p)=>n+(p.report.total||0),0),linkedCount:linked.length,error:bad.length?bad[0].error:null,relink:bad.some(p=>p.relink),parts};
  // 同步狀態檔：每次開啟／手動一定寫；定時／回到分頁只在內容有變或超過 10 分鐘才寫，避免一直打 Drive
  if(store.saveSyncStatus){try{
   if(prevStatus===undefined)prevStatus=(await store.loadSyncStatus?.().catch(()=>null))||null;
   const mergedNow=agg.merged>0;
   const doc={schemaVersion:1,ledger:ledgerCheck==='daytrade'?'daytrade':'main',lastSyncAt:at,lastMergeCount:agg.merged,lastMergedAt:mergedNow?at:(prevStatus?.lastMergedAt??null),totalLedgerLines:ledgerLines,
    inboxFileId:primary?.id||null,inboxFileName:primary?.name||null,inboxTotalLines:sum.inboxTotalLines,alreadyCount:agg.already,wrongLedgerCount:agg.wrongLedger,invalidCount:agg.invalid,conflictCount:agg.conflicts,status,error:sum.error,
    inboxes:parts.filter(p=>p.linked||p.report?.total>0).map(p=>({fileId:p.id,fileName:p.name,linked:p.linked,ok:p.ok,totalLines:p.report?.total??null,merged:p.report?cnt(p.report,'merged'):null,already:p.report?.already??null,wrongLedger:p.report?cnt(p.report,'wrongLedger'):null,invalid:p.report?cnt(p.report,'invalid'):null,conflict:p.report?cnt(p.report,'conflicts'):null,error:p.error||null}))};
   const {lastSyncAt,...rest}=doc,sig=JSON.stringify(rest),fresh=trigger==='start'||trigger==='manual';
   if(fresh||sig!==statusSig||Date.now()-statusAt>600000){await store.saveSyncStatus(doc);statusSig=sig;statusAt=Date.now();prevStatus=doc;sum.statusWritten=true;}
  }catch(e){sum.statusError=SHORT(e.message);}}
  lastSummary=sum;return sum;})().finally(()=>{syncing=null;});return syncing;}
 async function saveSettings(text){const r=await store.saveSettings(text);invalidate();return r;}
 async function saveAppSettingsPatch(patch){await store.saveAppSettings({...(await snapshot()).d.appSettings,...patch,updated_at:C().config.nowISO()});invalidate();}
 async function saveExcluded(list){await store.saveAppSettings({...(await snapshot()).d.appSettings,excluded:list,updated_at:C().config.nowISO()});invalidate();}
 return {api,invalidate,exportFile,saveExcluded,saveSettings,saveAppSettingsPatch,mergeLinked,linkInbox,unlinkInbox,linkedConf,syncAll,get lastSummary(){return lastSummary;},get ledgerKind(){return ledgerCheck==='daytrade'?'daytrade':'main';},get linkedStatus(){return linkedStatus;},prices,snapshot,mergeInbox,mergeText,get lastMerge(){return lastMerge;}};
}
// ---------- 記憶體儲存（示範模式與測試）：與 Drive 相同的只追加語意 ----------
function createMemoryStore({journalText='',settings,schema,template,vocab,appSettings={excluded:[]},inboxText=null,label='示範模式（假資料）'}){
 const st={journalText,version:1,appSettings,syncStatus:null},linked=new Map();
 return {kind:'demo',label,fileName:'demo-journal.jsonl',
  async load(){return {journalText:st.journalText,settings,schema,template,vocab,appSettings:st.appSettings};},
  async append(build){const base=st.journalText,{lines,result}=await build(base);if(lines){if(st.journalText!==base)throw fail('帳本已被其他裝置修改，請重試',409);st.journalText=base+(base&&!base.endsWith('\n')?'\n':'')+lines;st.version++;}return result;},
  async saveAppSettings(v){st.appSettings=v;},
  async saveSettings(text){settings=JSON.parse(text);st.hasSettings=true;return {created:true};},
  async info(){return {journal:{createdTime:null,modifiedTime:null,bytes:null},hasSettings:!!st.hasSettings,email:null,name:null};},
  async loadInbox(){return inboxText==null?null:{name:'inbox-owen.jsonl（示範）',id:'demo',text:inboxText};},
  async saveSyncStatus(v){st.syncStatus=v;return {created:false};},async loadSyncStatus(){return st.syncStatus;},
  // 示範：Owen 自己建立、Kay 用選檔視窗連結的收件匣（只讀）
  addLinked(id,name,text){linked.set(id,{name,text});},
  async loadLinked(id){const f=linked.get(id);if(!f)throw fail('Google Drive 錯誤 404：找不到檔案或沒有權限',404);return {id,name:f.name,text:f.text};},
  get text(){return st.journalText;}};
}
g.LedgerStatic=Object.assign(g.LedgerStatic||{},{planInboxMerge,detectInboxLedger,createBackend,createMemoryStore,createPriceSource,FILES,taipeiParts,isTradingDay,refreshSlots,dueSlot,taipeiParts,closedDates,REFRESH_MODES,snapshotMeetsSlot,STALE_RETRY_MS,STALE_RETRY_MAX_MS});
})(typeof globalThis!=='undefined'?globalThis:window);
