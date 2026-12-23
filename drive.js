// Google Drive 儲存（drive.file 權限：只看得到本 App 建立的檔案）。
// 寫入流程（只追加）：讀最新內容與版本 → 每日第一次寫入前在「拾股備份」資料夾留一份當天備份 → 追加 → 寫回前再確認版本沒變
// → 寫回後檢查 Drive 修訂紀錄：若中間有別台裝置寫入，先還原對方內容再重做追加 → 最後下載比對，一致才算成功。
(function(g){'use strict';
const API='https://www.googleapis.com/drive/v3',UP='https://www.googleapis.com/upload/drive/v3';
const TAG='stockLedgerApp',ROLE='stockLedger';
const fail=(m,s=400,code)=>Object.assign(new Error(m),{status:s,code});
const META='id,name,mimeType,version,headRevisionId,modifiedTime,createdTime,size,appProperties,parents';
// 字串以 UTF-8 計算；ArrayBuffer／Uint8Array 直接算原始位元組
const toBytes=d=>typeof d==='string'?new TextEncoder().encode(d):d instanceof Uint8Array?d:new Uint8Array(d);
async function sha256(data){const b=await g.crypto.subtle.digest('SHA-256',toBytes(data));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');}
const lineCount=text=>text.split('\n').filter(l=>l.trim()).length;
// 嚴格 UTF-8 解碼並保留 BOM：解出的字串再編碼回去會和原檔逐位元組相同；不是 UTF-8 就拒絕（避免上傳後內容被換掉）
function decodeExact(buf){const bytes=toBytes(buf);let text;try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{throw fail('檔案不是 UTF-8 文字檔，無法匯入',422);}return {text,bytes:bytes.length};}
const taipeiDate=(d=new Date())=>new Date(+d+28800000).toISOString().slice(0,10);
function createDriveClient({getToken,fetchImpl=g.fetch?.bind(g),onAuthError}){
 async function req(url,opt={},as='json'){const token=await getToken();const r=await fetchImpl(url,{...opt,headers:{...(opt.headers||{}),Authorization:'Bearer '+token}});
  if(r.status===401){onAuthError?.();throw fail('Google 登入已過期，請重新登入',401,'AUTH');}
  if(!r.ok){let m='';try{m=(await r.json()).error?.message||'';}catch{}throw fail('Google Drive 錯誤 '+r.status+(m?'：'+m:''),r.status>=500?503:r.status);}
  return as==='bytes'?r.arrayBuffer().then(b=>new Uint8Array(b)):as==='text'?r.text():as==='none'?null:r.json();}
 const q=s=>encodeURIComponent(s);
 return {
  // 跟著 nextPageToken 讀完所有頁（每天的備份檔也算 App 檔案，超過 100 個時不能漏掉帳本）
  list:async query=>{const out=[];let tok='';for(let i=0;i<30;i++){const x=await req(`${API}/files?q=${q(query)}&spaces=drive&pageSize=100&fields=${q('nextPageToken,files('+META+')')}${tok?'&pageToken='+q(tok):''}`);out.push(...(x.files||[]));tok=x.nextPageToken;if(!tok)break;}return out;},
  meta:id=>req(`${API}/files/${id}?fields=${q(META)}`),
  download:id=>req(`${API}/files/${id}?alt=media`,{cache:'no-store'},'text'),
  downloadBytes:id=>req(`${API}/files/${id}?alt=media`,{cache:'no-store'},'bytes'),
  revisions:id=>req(`${API}/files/${id}/revisions?pageSize=1000&fields=${q('revisions(id,modifiedTime)')}`).then(x=>x.revisions||[]),
  revisionText:(id,rid)=>req(`${API}/files/${id}/revisions/${rid}?alt=media`,{},'text'),
  createFolder:(name,role,parent)=>req(`${API}/files?fields=${q(META)}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,mimeType:'application/vnd.google-apps.folder',appProperties:{[TAG]:'1',[ROLE]:role},...(parent?{parents:[parent]}:{})})}),
  create:(name,role,parent,text,mime='text/plain')=>{const b='ledger'+Math.random().toString(16).slice(2);const body=`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({name,mimeType:mime,appProperties:{[TAG]:'1',[ROLE]:role},parents:[parent]})}\r\n--${b}\r\nContent-Type: ${mime}; charset=UTF-8\r\n\r\n${text}\r\n--${b}--`;return req(`${UP}/files?uploadType=multipart&fields=${q(META)}`,{method:'POST',headers:{'Content-Type':'multipart/related; boundary='+b},body});},
  update:(id,text,mime='text/plain')=>req(`${UP}/files/${id}?uploadType=media&fields=${q(META+',md5Checksum')}`,{method:'PATCH',headers:{'Content-Type':mime+'; charset=UTF-8'},body:text}),
  about:()=>req(`${API}/about?fields=${q('user(emailAddress,displayName)')}`).then(x=>x.user||null),
  copy:(id,name,parent)=>req(`${API}/files/${id}/copy?fields=${q(META)}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,parents:[parent],appProperties:{[TAG]:'1',[ROLE]:'backup'}})})
 };
}
// 找出本 App 在 Drive 建立的檔案（依 appProperties 的角色），並依「所在資料夾」分開：
// 波段／長期帳本只用波段資料夾（拾股）裡的檔案；當沖帳本只用當沖資料夾（拾股／當沖）裡的檔案。
// 不分資料夾、只看「最新修改」會讓當沖的 app-settings.json／inbox-owen.jsonl 蓋掉波段的（2026-12 同步中斷的原因）。
const ROLES=['journal','settings','schema','template','vocab','app'];
const INBOX='inbox-owen',SYNC='sync-status';
// 當沖獨立帳本（IVY-6）：放在「拾股／當沖」子資料夾，角色名稱都加 daytrade- 前綴，和原本的帳本完全分開。
const DT={folder:'daytrade-folder',journal:'daytrade-journal',settings:'daytrade-settings',app:'daytrade-app',[INBOX]:'daytrade-'+INBOX,sync:'daytrade-'+SYNC};
const DT_NAMES={[DT.journal]:'daytrade-journal.jsonl',[DT.settings]:'daytrade-settings.json',[DT.app]:'daytrade-app-settings.json',[DT[INBOX]]:'daytrade-inbox-owen.jsonl',[DT.sync]:'daytrade-sync-status.json'};
const NAMES={journal:'journal.jsonl',settings:'settings.json',schema:'schema.json',template:'template.json',vocab:'vocab.json',app:'app-settings.json',[INBOX]:'inbox-owen.jsonl',sync:'sync-status.json'};
// 兩個帳本各自的「網站設定檔／網站建立的收件匣／同步狀態檔」角色與檔名
const MAIN_ROLES={app:'app',appName:NAMES.app,inbox:INBOX,inboxName:NAMES[INBOX],sync:SYNC,syncName:NAMES.sync};
const DT_ROLES={app:DT.app,appName:DT_NAMES[DT.app],inbox:DT[INBOX],inboxName:DT_NAMES[DT[INBOX]],sync:DT.sync,syncName:DT_NAMES[DT.sync]};
const DT_DEFAULT_CAPITAL=0;
const newestFirst=(a,b)=>String(b.modifiedTime).localeCompare(String(a.modifiedTime));
async function discover(drive){const files=await drive.list(`appProperties has { key='${TAG}' and value='1' } and trashed=false`);
 const by={};for(const f of files){const role=f.appProperties?.[ROLE];if(!role||role==='backup')continue;(by[role]??=[]).push(f);}
 for(const k of Object.keys(by))by[k].sort(newestFirst);
 const parent=f=>f.parents?.[0]||null,inDir=(list,dir)=>dir?list.filter(f=>parent(f)===dir):list;
 const ids={},duplicates=[],extras=[];
 // 波段資料夾＝最新的 journal 所在的資料夾；沒有 journal 時退回角色 folder
 const mainDir=by.journal?.[0]?parent(by.journal[0]):(by.folder?.[0]?.id||null);
 // 當沖資料夾＝角色 daytrade-folder（優先在波段資料夾底下的那個）；沒有時用 daytrade-journal 所在的資料夾
 const dtFolders=by[DT.folder]||[];
 const dtDir=(dtFolders.find(f=>parent(f)===mainDir)||dtFolders[0])?.id||(by[DT.journal]?.[0]?parent(by[DT.journal][0]):null);
 const take=(key,list,{critical=false}={})=>{if(!list.length)return;ids[key]=list[0].id;if(list.length>1){if(critical)duplicates.push(key);for(const f of list.slice(1))extras.push({key,id:f.id,name:f.name,modifiedTime:f.modifiedTime,why:'older'});}};
 for(const role of [...ROLES,INBOX,SYNC,'backups'])take(role,inDir(by[role]||[],mainDir),{critical:['journal','settings','schema','template','vocab'].includes(role)});
 if(mainDir)ids.folder=mainDir;
 if(ids[SYNC])ids.sync=ids[SYNC];
 if(dtDir)ids[DT.folder]=dtDir;
 if(dtDir){
  take(DT.journal,inDir(by[DT.journal]||[],dtDir),{critical:true});take(DT.settings,inDir(by[DT.settings]||[],dtDir),{critical:true});take(DT.sync,inDir(by[DT.sync]||[],dtDir));
  // 當沖資料夾裡舊版留下的 app-settings.json／inbox-owen.jsonl 也算當沖帳本的（取最新修改的一份，不再新建）
  const legacy=(role,names)=>files.filter(f=>parent(f)===dtDir&&(f.appProperties?.[ROLE]===role||names.includes(f.name))).sort(newestFirst);
  take(DT.app,legacy(DT.app,['app-settings.json',DT_NAMES[DT.app]]));
  take(DT[INBOX],legacy(DT[INBOX],['inbox-owen.jsonl',DT_NAMES[DT[INBOX]]]));
 }
 // 其他資料夾裡、沒被選到的同角色檔案：只列出來（不影響使用）
 for(const role of [...ROLES,INBOX,SYNC]){for(const f of by[role]||[]){if(f.id===ids[role]||extras.some(x=>x.id===f.id))continue;if(parent(f)===dtDir&&dtDir&&[ 'app',INBOX].includes(role))continue;extras.push({key:role,id:f.id,name:f.name,modifiedTime:f.modifiedTime,why:'other-folder'});}}
 return {ids,duplicates:[...new Set(duplicates)],extras,folders:{main:mainDir,daytrade:dtDir}};}
// 建立當沖帳本：子資料夾＋空白帳本＋設定（沿用波段帳本的費率，本金改為當沖起始資金、不分 ETF／富邦分類）＋網站設定＋網站建立的收件匣。
// 起始資金 > 0 時寫一筆「入金」作為起始資金（id daytrade-capital-start）；之後在設定頁修改時以入金／出金追加差額，不改舊紀錄。
async function createDaytradeLedger(drive,mainIds,{capital=DT_DEFAULT_CAPITAL,baseSettings={},now=()=>new Date()}={}){
 const found=await discover(drive);if(found.ids[DT.journal])return {ids:found.ids,existed:true};
 const folder=await drive.createFolder('當沖',DT.folder,mainIds.folder);
 const cap=Number.isFinite(+capital)&&+capital>=0?Math.round(+capital):DT_DEFAULT_CAPITAL;
 let journal='';
 if(cap>0){const iso=new Date(+now()+28800000).toISOString().slice(0,19)+'+08:00';journal=JSON.stringify({schema_version:2,id:'daytrade-capital-start',datetime:iso,recorded_at:iso,account:'當沖',symbol:null,action:'入金',executed:true,cash_amount:cap,note:'當沖起始資金',source:'網站'})+'\n';}
 const st={...JSON.parse(JSON.stringify(baseSettings||{})),initial_capital:cap,accounts:{當沖:{initial_capital:cap}},ledger:'daytrade'};delete st.broker_account_group;
 const ids={...found.ids,[DT.folder]:folder.id};
 ids[DT.journal]=(await drive.create(DT_NAMES[DT.journal],DT.journal,folder.id,journal)).id;
 ids[DT.settings]=(await drive.create(DT_NAMES[DT.settings],DT.settings,folder.id,JSON.stringify(st,null,2),'application/json')).id;
 ids[DT.app]=(await drive.create(DT_NAMES[DT.app],DT.app,folder.id,JSON.stringify({excluded:[],ledger:'daytrade',daytradeCapital:cap},null,2),'application/json')).id;
 ids[DT[INBOX]]=(await drive.create(DT_NAMES[DT[INBOX]],DT[INBOX],folder.id,'')).id;
 return {ids,existed:false,capital:cap};}
// 把 discover 的結果轉成當沖帳本的 store ids；沒有當沖帳本時回 null
function daytradeIds(ids){if(!ids[DT.journal])return null;return {folder:ids[DT.folder]||ids.folder,backups:ids.backups,journal:ids[DT.journal],settings:ids[DT.settings],app:ids[DT.app],[INBOX]:ids[DT[INBOX]],sync:ids[DT.sync],schema:ids.schema,template:ids.template,vocab:ids.vocab};}
// 當沖資料夾缺網站設定檔或收件匣時（例如建立流程中途中斷）補建一次；已有的（含舊版留下、被 discover 採用的）一律不再新建。
async function ensureDaytradeFiles(drive,dtIds){const made=[];if(!dtIds||!dtIds.folder)return made;
 if(!dtIds.app){const f=await drive.create(DT_NAMES[DT.app],DT.app,dtIds.folder,JSON.stringify({excluded:[],ledger:'daytrade'},null,2),'application/json');dtIds.app=f.id;made.push(DT_NAMES[DT.app]);}
 if(!dtIds[INBOX]){const f=await drive.create(DT_NAMES[DT[INBOX]],DT[INBOX],dtIds.folder,'');dtIds[INBOX]=f.id;made.push(DT_NAMES[DT[INBOX]]);}
 return made;}
// 第一次使用：把本機檔案建立到 Drive「拾股」資料夾，下載回來比對行數與 SHA-256
async function importToDrive(drive,{journalText,files={},appSettings={excluded:[]}},{onProgress=()=>{}}={}){
 if(typeof journalText!=='string')throw fail('請選擇 journal.jsonl');
 const folder=await drive.createFolder('拾股','folder');onProgress('已建立「拾股」資料夾');
 const backups=await drive.createFolder('拾股備份','backups',folder.id);
 const ids={folder:folder.id,backups:backups.id};
 const j=await drive.create(NAMES.journal,'journal',folder.id,journalText);ids.journal=j.id;onProgress('已上傳 journal.jsonl');
 for(const role of ['settings','schema','template','vocab'])if(files[role]!=null){const f=await drive.create(NAMES[role],role,folder.id,typeof files[role]==='string'?files[role]:JSON.stringify(files[role],null,2),'application/json');ids[role]=f.id;onProgress('已上傳 '+NAMES[role]);}
 const a=await drive.create(NAMES.app,'app',folder.id,JSON.stringify(appSettings,null,2),'application/json');ids.app=a.id;
 const ib=await drive.create(NAMES[INBOX],INBOX,folder.id,'');ids[INBOX]=ib.id;onProgress('已建立 Owen 收件匣 inbox-owen.jsonl');
 // 用原始位元組比對：本機（字串 UTF-8 編碼＝原檔位元組）vs Drive 下載的位元組
 const localBytes=toBytes(journalText),back=await drive.downloadBytes(j.id),backText=new TextDecoder('utf-8',{ignoreBOM:true}).decode(back);
 const local={lines:lineCount(journalText),bytes:localBytes.length,sha256:await sha256(localBytes)},remote={lines:lineCount(backText),bytes:back.length,sha256:await sha256(back)};
 return {ids,local,remote,verified:local.lines===remote.lines&&local.bytes===remote.bytes&&local.sha256===remote.sha256};}
function createDriveStore({drive,ids,defaults,storage=g.localStorage,now=()=>new Date(),maxAttempts=4,backupPrefix='',roles=MAIN_ROLES}){
 const parseJSON=(t,name)=>{try{return JSON.parse(t);}catch{throw fail(name+' 不是有效的 JSON',422);}};
 let appVersion=null;
 // 同一個分頁裡「建立檔案」只做一次（避免同時兩個動作各建一份）
 const creating={};const createOnce=(k,fn)=>creating[k]??=fn().finally(()=>{delete creating[k];});
 async function load(){const out={};const jobs=ROLES.filter(r=>r!=='journal'&&ids[r]).map(async r=>{out[r]=await drive.download(ids[r]);});
  // 帳本：下載前後各看一次版本，版本相同才把內容記成「這個版本的快取」（下載途中有人寫入就不快取）
  const jid=ids.journal;let jm=null;
  if(jid)jobs.push((async()=>{for(let k=0;k<3;k++){const a=await drive.meta(jid);out.journal=await drive.download(jid);const b=await drive.meta(jid);jm=b;if(String(a.headRevisionId)===String(b.headRevisionId))return;}})());
  await Promise.all(jobs);
  if(jid&&jm)remember(out.journal??'',jm);
  if(ids.app)appVersion=(await drive.meta(ids.app)).version;
  const loaded={journalText:out.journal??'',settings:out.settings?parseJSON(out.settings,'settings.json'):defaults.settings,schema:out.schema?parseJSON(out.schema,'schema.json'):defaults.schema,template:out.template?parseJSON(out.template,'template.json'):defaults.template,vocab:out.vocab?parseJSON(out.vocab,'vocab.json'):defaults.vocab,appSettings:out.app?parseJSON(out.app,'app-settings.json'):{excluded:[]}};
  cfg=loaded;await resumePending();
  return jcache&&jcache.text!==loaded.journalText?{...loaded,journalText:jcache.text}:loaded;}
 // ---- IVY-10：寫入加速（資料安全不變）----
 // 記憶體快取：最近一次讀到／寫入的帳本內容與它的 headRevisionId。寫入前只查一次版本：版本沒變就直接用快取內容，不必重抓整份帳本。
 let jcache=null,cfg=null;
 const remember=(text,m)=>{if(m&&m.headRevisionId)jcache={text,head:String(m.headRevisionId)};else jcache=null;};
 const bytesOf=t=>toBytes(t).length;
 const listeners=new Set();const emit=ev=>{for(const f of listeners){try{f(ev);}catch(e){console.warn('寫入事件處理失敗',e);}}};
 const onWriteEvent=f=>{listeners.add(f);return()=>listeners.delete(f);};
 // 同一個分頁的寫入（含背景驗證）排隊：下一筆寫入會等上一筆的背景驗證結束，連續快速刪除也不會互相搶
 let chain=Promise.resolve();const bg=new Set();const track=p=>{bg.add(p);p.then(()=>bg.delete(p),()=>bg.delete(p));return p;};
 async function idle(){for(let k=0;k<50;k++){const c=chain;await c.catch(()=>{});await Promise.allSettled([...bg]);if(chain===c&&!bg.size)return;}}
 const pkey=()=>'ledger.pendingVerify.'+ids.journal;
 const readPending=()=>{try{return JSON.parse(storage?.getItem(pkey())||'[]');}catch{return [];}};
 const writePending=list=>{try{if(list.length)storage?.setItem(pkey(),JSON.stringify(list));else storage?.removeItem(pkey());}catch{}};
 // 每日備份：背景執行，不擋儲存。用「寫入前的內容」另存新檔（不用 copy），所以就算背景比寫入晚完成，備份仍是寫入前的狀態。
 let backupJob=null;
 function dailyBackup(preText){if(!ids.backups||backupJob)return;
  const day=taipeiDate(now()).replaceAll('-',''),key='ledger.backup.'+ids.journal;if(storage?.getItem(key)===day)return;
  backupJob=(async()=>{const name=`${backupPrefix}journal-${day}.jsonl`;let found=[];try{found=await drive.list(`name='${name}' and '${ids.backups}' in parents and trashed=false`);}catch{}
   if(!found.length)await drive.create(name,'backup',ids.backups,preText);
   storage?.setItem(key,day);})().catch(e=>{console.warn('每日備份失敗，下次寫入時再試',e);}).finally(()=>{backupJob=null;});
  track(backupJob);}
 // 讀寫入前的最新內容：版本與快取相同→用快取；不同→重新下載（保留完整的衝突檢查）；沒有快取→查版本與下載同時進行
 async function readBase(){const jid=ids.journal;
  if(jcache){const m=await drive.meta(jid);if(m.headRevisionId&&String(m.headRevisionId)===jcache.head)return {m,base:jcache.text,cached:true};
   return {m,base:await drive.download(jid),cached:false};}
  const [m,base]=await Promise.all([drive.meta(jid),drive.download(jid)]);return {m,base,cached:false};}
 async function appendNow(build){
  for(let attempt=1;attempt<=maxAttempts;attempt++){
   const {m:m1,base,cached}=await readBase();
   let built;try{built=await build(base);}catch(e){if(cached)jcache=null;throw e;}
   const {lines,result}=built;if(!lines)return {result,verify:null};
   dailyBackup(base);
   const next=base+(base&&!base.endsWith('\n')?'\n':'')+lines;
   if(!next.startsWith(base))throw fail('內部錯誤：新內容不是舊內容的延伸',500);
   let up;try{up=await drive.update(ids.journal,next);}catch(e){jcache=null;throw e;}
   // 上傳回應帶回新版本與大小：大小相同就直接確認寫入成功並更新快取，畫面不必再重抓帳本
   const sizeOk=up&&up.size!=null&&Number(up.size)===bytesOf(next);
   if(sizeOk&&up.headRevisionId)remember(next,up);else jcache=null;
   const pend={baseHead:m1.headRevisionId||null,ourRev:up?.headRevisionId||null,baseLen:base.length,nextLen:next.length,at:Date.now()};
   if(pend.ourRev)writePending([...readPending(),pend]);
   const job=track(verifyLater(pend,next,sizeOk));
   return {result,verify:job};}
  throw fail('帳本一直被其他裝置更新，請稍後再試',409,'BUSY');}
 // 背景驗證：檢查 Drive 修訂紀錄。若「讀取後、上傳前」有別台裝置寫入，我們的上傳會蓋掉對方：
 // 對方是追加 → 把對方的內容接回，再接上我們這次追加的行（以及之後追加的內容）；對方是非追加修改 → 不自動改，提醒使用者比對備份。
 async function verifyLater(pend,next,sizeOk){let outcome;
  try{outcome=await verifyWrite(pend,next,sizeOk);}catch(e){outcome={status:'unknown',error:e};}
  if(outcome.status!=='unknown')writePending(readPending().filter(p=>p.ourRev!==pend.ourRev));
  if(outcome.status==='recovered')emit({type:'recovered',message:'偵測到其他裝置同時寫入，已自動合併，兩邊的紀錄都保留。'});
  else if(outcome.status==='conflict')emit({type:'conflict',message:'警告：寫入時帳本被其他裝置以非追加方式修改，請到「拾股備份」比對後確認資料。'});
  else if(outcome.status==='verify')emit({type:'verify',message:'警告：寫入後檢查發現帳本內容和預期不一致，請重新整理後確認。'});
  else if(outcome.status==='unknown')emit({type:'pending',message:'寫入後的背景檢查暫時無法完成，下次開啟或重新整理時會再檢查一次。'});
  return outcome;}
 async function verifyWrite(pend,next,sizeOk){const jid=ids.journal;
  const revs=await drive.revisions(jid),i=pend.ourRev?revs.findIndex(r=>r.id===pend.ourRev):-1;
  const prev=i>0?revs[i-1]:null;
  if(i>=0&&prev&&pend.baseHead&&prev.id!==pend.baseHead){
   const theirs=await drive.revisionText(jid,prev.id);
   const base=next.slice(0,pend.baseLen);
   if(!theirs.startsWith(base)){jcache=null;return {status:'conflict'};}
   // 對方內容＋我們追加的行；若之後還有別的追加（目前內容以 next 開頭），一併保留
   for(let k=0;k<maxAttempts;k++){
    const cur=await drive.download(jid),cm=await drive.meta(jid);
    const tail=cur===next?'':cur.startsWith(next)?cur.slice(next.length):null;
    if(tail==null){ // 目前內容不是我們寫的延伸：可能已被合併或其他修改
     const added=next.slice(base.length);
     if(cur.startsWith(theirs)&&(cur.includes(added.trim())||!added.trim())){remember(cur,cm);return {status:'ok'};}
     jcache=null;return {status:'verify'};}
    // 我們追加的行如果已經在對方內容裡（例如兩台裝置同時合併同一份收件匣），就不再接一次，避免重複
    const add=next.slice(base.length),addLines=add.split('\n').filter(l=>l.trim()),theirsLines=new Set(theirs.split('\n'));
    const dup=addLines.length>0&&addLines.every(l=>theirsLines.has(l));
    const merged=dup?theirs+(tail&&!theirs.endsWith('\n')?'\n':'')+tail.replace(/^\n/,''):theirs+(theirs&&!theirs.endsWith('\n')&&add&&add[0]!=='\n'?'\n':'')+add+tail;
    const up=await drive.update(jid,merged);
    const after=await drive.revisions(jid),j=after.findIndex(r=>r.id===up.headRevisionId);
    if(j>0&&after[j-1].id!==cm.headRevisionId){continue;} // 合併途中又有人寫入 → 重讀再合併
    remember(merged,up);return {status:'recovered'};}
   jcache=null;return {status:'verify'};}
  if(!sizeOk||i<0){const check=await drive.download(jid);
   if(check===next)return {status:'ok'};
   if(check.startsWith(next))return {status:'ok'};
   jcache=null;return {status:'verify'};}
  return {status:'ok'};}
 // 上次關閉頁面前還沒做完的背景驗證：下次讀取帳本時補做
 async function resumePending(){const list=readPending();if(!list.length)return;
  for(const pend of list){try{const ourText=await drive.revisionText(ids.journal,pend.ourRev);
    const o=await verifyWrite(pend,ourText,true);
    if(o.status!=='unknown')writePending(readPending().filter(p=>p.ourRev!==pend.ourRev));
    if(o.status==='recovered'){emit({type:'recovered',message:'上次寫入時有其他裝置同時寫入，已自動合併。'});}
    else if(o.status==='conflict'||o.status==='verify')emit({type:o.status,message:'警告：上次寫入後的檢查發現帳本可能被其他裝置修改，請到「拾股備份」比對。'});
   }catch(e){console.warn('補做寫入檢查失敗',e);}}}
 function append(build){const run=chain.then(()=>appendNow(build),()=>appendNow(build));
  // 下一筆寫入要等這一筆的背景驗證結束（驗證失敗也不擋）
  chain=run.then(x=>x&&x.verify?x.verify.then(()=>{},()=>{}):undefined,()=>{});
  return run.then(x=>x.result);}
 // 給後端：寫入後直接用記憶體內容重建畫面（不必重抓）。設定檔還沒讀過或背景檢查發現問題時回 null → 後端改為重新讀取。
 function cached(){return cfg&&jcache?{...cfg,journalText:jcache.text}:null;}
 // 覆寫設定檔前先把舊的複製一份到「拾股備份」（檔名加台北時間），從不刪除
 const stamp=()=>new Date(+now()+28800000).toISOString().slice(0,19).replace(/[-:]/g,'').replace('T','-');
 async function backupCopy(id,base){if(!ids.backups||!id)return null;return drive.copy(id,`${backupPrefix}${base}-${stamp()}.json`,ids.backups);}
 async function saveAppSettings(v){const text=JSON.stringify(v,null,2);
  if(!ids.app){const f=await createOnce('app',()=>drive.create(roles.appName,roles.app,ids.folder,text,'application/json'));ids.app=f.id;appVersion=f.version;return;}
  const m=await drive.meta(ids.app);if(appVersion!=null&&String(m.version)!==String(appVersion))throw fail('設定已在其他裝置修改，請重新整理後再改',409);
  await backupCopy(ids.app,'app-settings');
  const r=await drive.update(ids.app,text,'application/json');appVersion=r.version;}
 // 匯入帳戶費率設定（settings.json）：已有就先備份再覆寫，沒有就建立
 async function saveSettings(text){parseJSON(text,'settings.json');
  if(ids.settings){await backupCopy(ids.settings,'settings');await drive.update(ids.settings,text,'application/json');return {created:false};}
  const f=await drive.create(NAMES.settings,'settings',ids.folder,text,'application/json');ids.settings=f.id;return {created:true};}
 // 連結的收件匣（使用者用選檔視窗授權的檔案）：只讀。Google 文件格式（被轉檔）不能用；嚴格 UTF-8。
 async function loadLinked(id){const m=await drive.meta(id);
  if(String(m.mimeType||'').startsWith('application/vnd.google-apps'))throw fail(`「${m.name}」是 Google 文件格式，不是純文字檔；請 Owen 用純文字（text/plain）重新建立`,422);
  const {text}=decodeExact(await drive.downloadBytes(id));return {id,name:m.name,text,modifiedTime:m.modifiedTime||null};}
 async function info(){const [m,user]=await Promise.all([drive.meta(ids.journal),drive.about?drive.about().catch(()=>null):null]);
  return {journal:{createdTime:m.createdTime||null,modifiedTime:m.modifiedTime||null,bytes:Number(m.size)||null},hasSettings:!!ids.settings,email:user?.emailAddress||null,name:user?.displayName||null};}
 // Owen 收件匣：網站只讀不寫（只有 Owen 追加）；舊帳本沒有時由網站建立空檔（drive.file 只能讀本 App 建立的檔案）
 async function ensureInbox(){if(ids[INBOX]||!ids.folder)return ids[INBOX]||null;const f=await createOnce('inbox',()=>drive.create(roles.inboxName,roles.inbox,ids.folder,''));ids[INBOX]=f.id;return f.id;}
 // 同步狀態檔（給 Owen 看：有沒有同步進帳本）：只放筆數與時間，沒有金額、價格、股票名稱。固定更新同一個檔（沒有才建立一次），不備份、不做版本衝突檢查。
 async function saveSyncStatus(v){const text=JSON.stringify(v,null,2);
  if(!ids.sync){const f=await createOnce('sync',()=>drive.create(roles.syncName,roles.sync,ids.folder,text,'application/json'));ids.sync=f.id;return {created:true};}
  await drive.update(ids.sync,text,'application/json');return {created:false};}
 async function loadSyncStatus(){if(!ids.sync)return null;try{return JSON.parse(await drive.download(ids.sync));}catch{return null;}}
 async function loadInbox(){if(!ids[INBOX])return null;return {name:roles.inboxName,id:ids[INBOX],text:await drive.download(ids[INBOX])};}
 return {kind:'drive',label:'Google Drive',fileName:NAMES.journal,load,append,cached,idle,onWriteEvent,saveAppSettings,saveSettings,info,loadLinked,loadInbox,ensureInbox,saveSyncStatus,loadSyncStatus,ids};
}
// 從 Google Drive 選來的檔案：依內容（必要時參考檔名）判斷是帳本還是設定檔。只讀、不改。
function classifyImportFile(name,text){const n=String(name||'').toLowerCase(),t=String(text||'').replace(/^\uFEFF/,'');
 const lines=t.split('\n').map(l=>l.trim()).filter(Boolean);
 if(lines.length){let ok=0;for(const l of lines.slice(0,50)){try{const e=JSON.parse(l);if(e&&typeof e==='object'&&!Array.isArray(e)&&'id' in e&&'action' in e)ok++;}catch{}}if(ok&&ok===Math.min(50,lines.length))return 'journal';}
 if(!t.trim())return n.endsWith('.jsonl')?'journal':null;
 let j;try{j=JSON.parse(t);}catch{return null;}if(!j||typeof j!=='object'||Array.isArray(j))return null;
 if(j.properties&&j.properties.action)return 'schema';
 if(Array.isArray(j.excluded)||/app-settings/.test(n))return 'app';
 if('commission_rate' in j||'tax_rates' in j||'initial_capital' in j||/settings/.test(n))return 'settings';
 if(/vocab/.test(n))return 'vocab';if(/template/.test(n))return 'template';return null;}
// 記憶體裡的「假 Google Drive」：介面與 createDriveClient 相同，給示範匯入（?demo=import）與測試用，不連網。
function createMemoryDrive(){const files=new Map();let n=0,rev=0;
 const meta=f=>({id:f.id,name:f.name,mimeType:f.mimeType||(f.folder?'application/vnd.google-apps.folder':'text/plain'),version:String(f.version),headRevisionId:f.revs.at(-1).id,modifiedTime:f.modifiedTime,createdTime:f.createdTime,size:String(toBytes(f.text).length),appProperties:{...f.appProperties},parents:[...f.parents]});
 const mk=(name,appProperties,parents,text)=>{const id='mem'+(++n),f={id,name,appProperties,parents,text,version:1,revs:[{id:'r'+(++rev),text}],modifiedTime:new Date(Date.now()+n).toISOString()};f.createdTime=f.modifiedTime;files.set(id,f);return meta(f);};
 const get=id=>{const f=files.get(id);if(!f)throw fail('Google Drive 錯誤 404',404);return f;};
 return {files,
  list:async q=>{const m=q.match(/name='([^']+)' and '([^']+)' in parents/);return [...files.values()].filter(f=>m?f.name===m[1]&&f.parents.includes(m[2]):f.appProperties[TAG]==='1').map(meta);},
  meta:async id=>meta(get(id)),download:async id=>get(id).text,downloadBytes:async id=>toBytes(get(id).text),
  revisions:async id=>get(id).revs.map(r=>({id:r.id})),revisionText:async(id,rid)=>get(id).revs.find(r=>r.id===rid).text,
  createFolder:async(name,role,parent)=>mk(name,{[TAG]:'1',[ROLE]:role},parent?[parent]:[],''),
  create:async(name,role,parent,text)=>mk(name,{[TAG]:'1',[ROLE]:role},[parent],text),
  update:async(id,text)=>{const f=get(id);f.text=text;f.version++;f.revs.push({id:'r'+(++rev),text});f.modifiedTime=new Date().toISOString();return meta(f);},
  copy:async(id,name,parent)=>mk(name,{[TAG]:'1',[ROLE]:'backup'},[parent],get(id).text),
  about:async()=>({emailAddress:'示範帳號（假的 Drive）',displayName:'示範帳號'}),
  // 示範：使用者自己（或 Jason 用連接器）放進 Drive 的檔案，沒有本 App 的標記
  addUserFile:(name,text,parent)=>{const m=mk(name,{},parent?[parent]:[],text);return m;}};}
g.LedgerStatic=Object.assign(g.LedgerStatic||{},{createDaytradeLedger,daytradeIds,ensureDaytradeFiles,MAIN_ROLES,DT_ROLES,SYNC,DT,DT_NAMES,DT_DEFAULT_CAPITAL,createDriveClient,createMemoryDrive,classifyImportFile,createDriveStore,importToDrive,discover,sha256,lineCount,decodeExact,NAMES,INBOX});
})(typeof globalThis!=='undefined'?globalThis:window);
