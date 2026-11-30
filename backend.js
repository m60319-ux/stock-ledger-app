// 拾股靜態版的「瀏覽器內伺服器」：用 LedgerCore（src/ 打包）處理與 server.js 相同的 /api/* 請求。
// 儲存體（store）可以是 Google Drive（drive.js）或記憶體（示範模式、測試）。寫入一律只追加。
(function(g){'use strict';
const C=()=>g.LedgerCore;
const FILES={settings:'/d/settings.json',schema:'/d/schema.json',template:'/d/template.json',vocab:'/d/vocab.json'};
const conf={settingsFile:FILES.settings,schemaFile:FILES.schema,templateFile:FILES.template,vocabFile:FILES.vocab};
const fail=(m,s=400)=>Object.assign(new Error(m),{status:s});
// ---------- 收盤價（GitHub Action 產生的公開 JSON：只有全市場收盤價，沒有任何持股資料） ----------
function createPriceSource(base,fetchImpl=g.fetch?.bind(g)){
 let latestP=null;const months=new Map();
 const get=async url=>{try{const r=await fetchImpl(url,{cache:'no-cache'});if(!r.ok)return null;return await r.json();}catch{return null;}};
 const latest=()=>latestP||(latestP=get(base+'latest.json'));
 let indexP=null;const index=()=>indexP||(indexP=get(base+'history/index.json'));
 // history/index.json 列出有哪些月份，避免對不存在的月份發出請求（沒有 index 時才逐月嘗試）
 const month=async ym=>{const idx=await index();if(idx&&Array.isArray(idx.months)&&!idx.months.includes(ym))return null;if(!months.has(ym))months.set(ym,get(base+'history/'+ym+'.json'));return months.get(ym);};
 async function getCloses(symbol,from,to){if(!/^[A-Za-z0-9]+$/.test(symbol||'')||!/^\d{4}-\d\d-\d\d$/.test(from)||!/^\d{4}-\d\d-\d\d$/.test(to)||from>to)throw fail('代號或日期格式無效');
  const out=[];let y=+from.slice(0,4),m=+from.slice(5,7);const ey=+to.slice(0,4),em=+to.slice(5,7);
  while(y<ey||(y===ey&&m<=em)){const h=await month(`${y}-${String(m).padStart(2,'0')}`);const col=h?.c?.[symbol];if(col)h.d.forEach((d,i)=>{if(col[i]!=null&&d>=from&&d<=to)out.push({date:d,close:col[i]});});m++;if(m>12){m=1;y++;}}
  return out;}
 async function quote(symbol){const l=await latest();const v=l?.c?.[symbol];if(!v||v[0]==null)return null;return {close:v[0],date:l.date,prevClose:v[1]??null,prevDate:v[1]!=null?l.prevDate:null,source:v[2]==='O'?'TPEX':'TWSE'};}
 return {latest,getCloses,quote,status:async()=>{const l=await latest();return {source:'GitHub Action 每日收盤價（證交所／櫃買中心公開資料）',date:l?.date||null,prevDate:l?.prevDate||null,count:l?Object.keys(l.c||{}).length:0,available:!!l};}};
}
// ---------- 收件匣合併（Owen 等外部寫入者）----------
// 外部寫入者只追加到自己的收件匣檔（例：inbox-owen.jsonl），網站載入時依 id 冪等合併進帳本：
// 帳本已有同 id 且內容相同 → 略過；同 id 內容不同 → 衝突（不合併、列出來）；import_key 已存在 → 視為重複匯入略過；
// 壞行／不符 schema → 不合併、列出行號。合併時原樣追加收件匣那一行（保留位元組與順序），從不修改或刪除收件匣。
const canon=v=>Array.isArray(v)?'['+v.map(canon).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}':JSON.stringify(v);
function planInboxMerge(journalText,inboxText,{schema,validateEntry}={}){
 const out={lines:'',merged:[],already:0,duplicateImport:[],conflicts:[],invalid:[],total:0};
 if(!inboxText)return out;
 const byId=new Map(),keys=new Set();
 for(const raw of String(journalText||'').split('\n')){if(!raw.trim())continue;let e;try{e=JSON.parse(raw);}catch{continue;}if(e&&e.id!=null)byId.set(String(e.id),canon(e));if(e&&e.import_key!=null&&!e.corrects)keys.add(e.import_key);}
 const parts=String(inboxText).split('\n');
 parts.forEach((raw0,i)=>{const raw=raw0.replace(/\r$/,'');if(!raw.trim())return;out.total++;const line=i+1;let e;
  try{e=JSON.parse(raw);}catch{out.invalid.push({line,reason:'不是有效的 JSON'});return;}
  if(!e||typeof e!=='object'||Array.isArray(e)){out.invalid.push({line,reason:'不是物件'});return;}
  if(typeof e.id!=='string'||!e.id.trim()){out.invalid.push({line,reason:'缺少 id'});return;}
  const id=e.id,c=canon(e);
  if(byId.has(id)){if(byId.get(id)===c)out.already++;else out.conflicts.push({line,id,reason:'帳本已有同 id 但內容不同'});return;}
  if(schema&&validateEntry){const errs=validateEntry(e,schema);if(errs.length){out.invalid.push({line,id,reason:'不符 schema：'+errs.slice(0,3).join('；')});return;}}
  if(e.import_key!=null&&!e.corrects&&keys.has(e.import_key)){out.duplicateImport.push({line,id,import_key:e.import_key});return;}
  byId.set(id,c);if(e.import_key!=null&&!e.corrects)keys.add(e.import_key);out.merged.push(id);out.lines+=raw+'\n';});
 return out;}
// ---------- 後端 ----------
function createBackend({store,prices,now=()=>new Date()}){
 let cache=null;
 async function snapshot(){if(cache)return cache;const d=await store.load();const core=C();
  const VFS=core.config.VFS;VFS[FILES.settings]=d.settings;VFS[FILES.schema]=d.schema;VFS[FILES.template]=d.template;if(d.vocab)VFS[FILES.vocab]=d.vocab;else delete VFS[FILES.vocab];
  const loaded=core.journal.parse(d.journalText),r=core.journal.resolve(loaded.entries),ex=core.exclude.parseExcluded(d.appSettings||{});
  cache={d,loaded,r,entries:r.effective,ex,counted:core.exclude.withoutExcluded(r.effective,ex),countedRaw:core.exclude.withoutExcluded(loaded.entries,ex)};return cache;}
 const invalidate=()=>{cache=null;};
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
  invalidate();return result;}
 async function api(path,data){
  const url=new URL(path,'http://local'),p=decodeURIComponent(url.pathname),method=data===undefined?'GET':'POST',core=C();
  const s=await snapshot(),{loaded,r,entries,ex,counted,countedRaw}=s,settings=s.d.settings;
  if(p==='/api/status'){const vocab=s.d.vocab||core.vocab.defaults;return {static:true,excluded:[...ex.values()],names:nameMap(loaded.entries),markets:marketMap(loaded.entries),mode:store.label,readonly:!!store.readonly,remote:false,storage:{enabled:false,provider:store.kind},journal:store.fileName||'journal.jsonl',count:loaded.entries.length,errors:loaded.errors,warnings:[...r.warnings,...(s.d.vocab?[]:['vocab.json 不存在，使用內建詞彙'])],aiMode:'停用',prices:await prices.status(),writable:!store.readonly,vocab,settings,actions:core.config.json(FILES.schema).properties.action.enum,disclaimer:'僅供記帳與回顧，不構成投資建議'};}
  if(p==='/api/journal')return url.searchParams.get('view')==='raw'?loaded:{...r,effective:ex.size?entries.map(e=>core.exclude.isExcluded(e,ex)?{...e,_excluded:true}:e):entries,errors:loaded.errors};
  if(p==='/api/ledger'){const result=await ledger(s),account=url.searchParams.get('account');if(account&&account!=='all')return {...result,positions:result.positions.filter(e=>e.account===account),summary:result.accounts[account]||null};return {...result,summary:result.all};}
  const st=p.match(/^\/api\/stock\/([^/]+)\/([^/]+)$/);if(st){const l=await ledger(s);return {position:l.positions.find(e=>e.account===st[1]&&e.symbol===st[2])||null,history:l.history.filter(e=>e.account===st[1]&&e.symbol===st[2]),events:entries.filter(e=>e.account===st[1]&&e.symbol===st[2])};}
  if(p==='/api/analysis'){const a=url.searchParams.get('account'),sel=counted.filter(e=>!a||a==='all'||e.account===a),vocab=s.d.vocab||core.vocab.defaults;const outcomes=await core.outcomes.evaluate(sel,prices,vocab),patterns=core.patterns.analyze(sel,outcomes,vocab),checks=await core.patterns.consistency(sel,prices);return {outcomes,patterns,consistency:checks};}
  if(p==='/api/security'){const symbol=core.autofill.normalizeSymbol(url.searchParams.get('symbol')||'');if(!core.autofill.isCompleteSymbol(symbol))throw fail('代號格式無效');const n=nameMap(loaded.entries)[symbol]||null,m=marketMap(loaded.entries)[symbol]||null;const q=await prices.quote(symbol);return {symbol,name:n,market:m||(q?(q.source==='TPEX'?'上櫃':'上市'):null),security_type:core.autofill.inferSecurityType(symbol),found:!!n};}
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
 async function mergeText(inboxText,source){const core=C();await snapshot();const schema=core.config.json(FILES.schema);let plan=null;
  await store.append(base=>{plan=planInboxMerge(base,inboxText,{schema,validateEntry:core.schema.validateEntry});return {lines:plan.lines,result:plan};});
  invalidate();const {lines,...report}=plan;lastMerge={...report,source,at:new Date().toISOString()};return lastMerge;}
 async function mergeInbox(){if(!store.loadInbox)return null;const inbox=await store.loadInbox();if(inbox==null)return null;return mergeText(inbox.text,inbox.name);}
 async function exportFile(kind){const s=await snapshot();return kind==='csv'?C().csv.stringify(s.entries):s.d.journalText;}
 async function saveSettings(text){const r=await store.saveSettings(text);invalidate();return r;}
 async function saveExcluded(list){await store.saveAppSettings({...(await snapshot()).d.appSettings,excluded:list,updated_at:C().config.nowISO()});invalidate();}
 return {api,invalidate,exportFile,saveExcluded,saveSettings,snapshot,mergeInbox,mergeText,get lastMerge(){return lastMerge;}};
}
// ---------- 記憶體儲存（示範模式與測試）：與 Drive 相同的只追加語意 ----------
function createMemoryStore({journalText='',settings,schema,template,vocab,appSettings={excluded:[]},inboxText=null,label='示範模式（假資料）'}){
 const st={journalText,version:1,appSettings};
 return {kind:'demo',label,fileName:'demo-journal.jsonl',
  async load(){return {journalText:st.journalText,settings,schema,template,vocab,appSettings:st.appSettings};},
  async append(build){const base=st.journalText,{lines,result}=await build(base);if(lines){if(st.journalText!==base)throw fail('帳本已被其他裝置修改，請重試',409);st.journalText=base+(base&&!base.endsWith('\n')?'\n':'')+lines;st.version++;}return result;},
  async saveAppSettings(v){st.appSettings=v;},
  async saveSettings(text){settings=JSON.parse(text);st.hasSettings=true;return {created:true};},
  async info(){return {journal:{createdTime:null,modifiedTime:null,bytes:null},hasSettings:!!st.hasSettings,email:null,name:null};},
  async loadInbox(){return inboxText==null?null:{name:'inbox-owen.jsonl（示範）',id:'demo',text:inboxText};},
  get text(){return st.journalText;}};
}
g.LedgerStatic=Object.assign(g.LedgerStatic||{},{planInboxMerge,createBackend,createMemoryStore,createPriceSource,FILES});
})(typeof globalThis!=='undefined'?globalThis:window);
