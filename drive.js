// Google Drive 儲存（drive.file 權限：只看得到本 App 建立的檔案）。
// 寫入流程（只追加）：讀最新內容與版本 → 每日第一次寫入前在「拾股備份」資料夾留一份當天備份 → 追加 → 寫回前再確認版本沒變
// → 寫回後檢查 Drive 修訂紀錄：若中間有別台裝置寫入，先還原對方內容再重做追加 → 最後下載比對，一致才算成功。
(function(g){'use strict';
const API='https://www.googleapis.com/drive/v3',UP='https://www.googleapis.com/upload/drive/v3';
const TAG='stockLedgerApp',ROLE='stockLedger';
const fail=(m,s=400,code)=>Object.assign(new Error(m),{status:s,code});
const META='id,name,version,headRevisionId,modifiedTime,size,appProperties,parents';
async function sha256(text){const b=await g.crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');}
const lineCount=text=>text.split('\n').filter(l=>l.trim()).length;
const taipeiDate=(d=new Date())=>new Date(+d+28800000).toISOString().slice(0,10);
function createDriveClient({getToken,fetchImpl=g.fetch?.bind(g),onAuthError}){
 async function req(url,opt={},as='json'){const token=await getToken();const r=await fetchImpl(url,{...opt,headers:{...(opt.headers||{}),Authorization:'Bearer '+token}});
  if(r.status===401){onAuthError?.();throw fail('Google 登入已過期，請重新登入',401,'AUTH');}
  if(!r.ok){let m='';try{m=(await r.json()).error?.message||'';}catch{}throw fail('Google Drive 錯誤 '+r.status+(m?'：'+m:''),r.status>=500?503:r.status);}
  return as==='text'?r.text():as==='none'?null:r.json();}
 const q=s=>encodeURIComponent(s);
 return {
  list:query=>req(`${API}/files?q=${q(query)}&spaces=drive&pageSize=100&fields=${q('files('+META+')')}`).then(x=>x.files||[]),
  meta:id=>req(`${API}/files/${id}?fields=${q(META)}`),
  download:id=>req(`${API}/files/${id}?alt=media`,{cache:'no-store'},'text'),
  revisions:id=>req(`${API}/files/${id}/revisions?pageSize=1000&fields=${q('revisions(id,modifiedTime)')}`).then(x=>x.revisions||[]),
  revisionText:(id,rid)=>req(`${API}/files/${id}/revisions/${rid}?alt=media`,{},'text'),
  createFolder:(name,role,parent)=>req(`${API}/files?fields=${q(META)}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,mimeType:'application/vnd.google-apps.folder',appProperties:{[TAG]:'1',[ROLE]:role},...(parent?{parents:[parent]}:{})})}),
  create:(name,role,parent,text,mime='text/plain')=>{const b='ledger'+Math.random().toString(16).slice(2);const body=`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({name,mimeType:mime,appProperties:{[TAG]:'1',[ROLE]:role},parents:[parent]})}\r\n--${b}\r\nContent-Type: ${mime}; charset=UTF-8\r\n\r\n${text}\r\n--${b}--`;return req(`${UP}/files?uploadType=multipart&fields=${q(META)}`,{method:'POST',headers:{'Content-Type':'multipart/related; boundary='+b},body});},
  update:(id,text,mime='text/plain')=>req(`${UP}/files/${id}?uploadType=media&fields=${q(META)}`,{method:'PATCH',headers:{'Content-Type':mime+'; charset=UTF-8'},body:text}),
  copy:(id,name,parent)=>req(`${API}/files/${id}/copy?fields=${q(META)}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,parents:[parent],appProperties:{[TAG]:'1',[ROLE]:'backup'}})})
 };
}
// 找出本 App 在 Drive 建立的檔案（依 appProperties 的角色）
async function discover(drive){const files=await drive.list(`appProperties has { key='${TAG}' and value='1' } and trashed=false`);const by={};
 for(const f of files){const role=f.appProperties?.[ROLE];if(!role||role==='backup')continue;(by[role]??=[]).push(f);}
 for(const k of Object.keys(by))by[k].sort((a,b)=>String(b.modifiedTime).localeCompare(String(a.modifiedTime)));
 return {ids:Object.fromEntries(Object.entries(by).map(([k,v])=>[k,v[0].id])),duplicates:Object.entries(by).filter(([,v])=>v.length>1).map(([k])=>k)};}
const ROLES=['journal','settings','schema','template','vocab','app'];
const NAMES={journal:'journal.jsonl',settings:'settings.json',schema:'schema.json',template:'template.json',vocab:'vocab.json',app:'app-settings.json'};
// 第一次使用：把本機檔案建立到 Drive「拾股」資料夾，下載回來比對行數與 SHA-256
async function importToDrive(drive,{journalText,files={},appSettings={excluded:[]}},{onProgress=()=>{}}={}){
 if(typeof journalText!=='string')throw fail('請選擇 journal.jsonl');
 const folder=await drive.createFolder('拾股','folder');onProgress('已建立「拾股」資料夾');
 const backups=await drive.createFolder('拾股備份','backups',folder.id);
 const ids={folder:folder.id,backups:backups.id};
 const j=await drive.create(NAMES.journal,'journal',folder.id,journalText);ids.journal=j.id;onProgress('已上傳 journal.jsonl');
 for(const role of ['settings','schema','template','vocab'])if(files[role]!=null){const f=await drive.create(NAMES[role],role,folder.id,typeof files[role]==='string'?files[role]:JSON.stringify(files[role],null,2),'application/json');ids[role]=f.id;onProgress('已上傳 '+NAMES[role]);}
 const a=await drive.create(NAMES.app,'app',folder.id,JSON.stringify(appSettings,null,2),'application/json');ids.app=a.id;
 const back=await drive.download(j.id),local={lines:lineCount(journalText),sha256:await sha256(journalText)},remote={lines:lineCount(back),sha256:await sha256(back)};
 return {ids,local,remote,verified:local.lines===remote.lines&&local.sha256===remote.sha256};}
function createDriveStore({drive,ids,defaults,storage=g.localStorage,now=()=>new Date(),maxAttempts=4}){
 const parseJSON=(t,name)=>{try{return JSON.parse(t);}catch{throw fail(name+' 不是有效的 JSON',422);}};
 let appVersion=null;
 async function load(){const out={};const jobs=ROLES.filter(r=>ids[r]).map(async r=>{out[r]=await drive.download(ids[r]);});await Promise.all(jobs);
  if(ids.app)appVersion=(await drive.meta(ids.app)).version;
  return {journalText:out.journal??'',settings:out.settings?parseJSON(out.settings,'settings.json'):defaults.settings,schema:out.schema?parseJSON(out.schema,'schema.json'):defaults.schema,template:out.template?parseJSON(out.template,'template.json'):defaults.template,vocab:out.vocab?parseJSON(out.vocab,'vocab.json'):defaults.vocab,appSettings:out.app?parseJSON(out.app,'app-settings.json'):{excluded:[]}};}
 async function dailyBackup(){const day=taipeiDate(now()).replaceAll('-',''),key='ledger.backup.'+ids.journal;if(storage?.getItem(key)===day)return null;
  const name=`journal-${day}.jsonl`;let found=[];try{found=await drive.list(`name='${name}' and '${ids.backups}' in parents and trashed=false`);}catch{}
  let copy=null;if(!found.length)copy=await drive.copy(ids.journal,name,ids.backups);storage?.setItem(key,day);return copy;}
 async function append(build){
  for(let attempt=1;attempt<=maxAttempts;attempt++){
   const m1=await drive.meta(ids.journal),base=await drive.download(ids.journal);
   const {lines,result}=await build(base);if(!lines)return result;
   if(ids.backups)await dailyBackup();
   const next=base+(base&&!base.endsWith('\n')?'\n':'')+lines;
   if(!next.startsWith(base))throw fail('內部錯誤：新內容不是舊內容的延伸',500);
   const m2=await drive.meta(ids.journal);if(String(m2.version)!==String(m1.version))continue; // 讀取後有人寫入 → 重來
   const up=await drive.update(ids.journal,next);
   const revs=await drive.revisions(ids.journal),i=revs.findIndex(r=>r.id===up.headRevisionId),prev=i>0?revs[i-1]:null;
   if(prev&&m1.headRevisionId&&prev.id!==m1.headRevisionId){ // 檢查與上傳之間有別台裝置寫入
    const theirs=await drive.revisionText(ids.journal,prev.id);
    if(!theirs.startsWith(base))throw fail('Drive 上的帳本被非追加方式修改，已停止寫入；請到「拾股備份」比對',409,'CONFLICT');
    await drive.update(ids.journal,theirs);continue; // 還原對方的內容，再重做這次追加
   }
   const check=await drive.download(ids.journal);
   if(check!==next){if(check.startsWith(next))return result;throw fail('寫入後下載比對不一致，請重新整理後確認',409,'VERIFY');}
   return result;}
  throw fail('帳本一直被其他裝置更新，請稍後再試',409,'BUSY');}
 async function saveAppSettings(v){const text=JSON.stringify(v,null,2);
  if(!ids.app){const f=await drive.create(NAMES.app,'app',ids.folder,text,'application/json');ids.app=f.id;appVersion=f.version;return;}
  const m=await drive.meta(ids.app);if(appVersion!=null&&String(m.version)!==String(appVersion))throw fail('設定已在其他裝置修改，請重新整理後再改',409);
  const r=await drive.update(ids.app,text,'application/json');appVersion=r.version;}
 return {kind:'drive',label:'Google Drive',fileName:NAMES.journal,load,append,saveAppSettings,ids};
}
g.LedgerStatic=Object.assign(g.LedgerStatic||{},{createDriveClient,createDriveStore,importToDrive,discover,sha256,lineCount,NAMES});
})(typeof globalThis!=='undefined'?globalThis:window);
