// 拾股靜態版啟動：設定畫面（貼 OAuth 用戶端 ID）→ Google 登入 → 找 Drive 上的帳本（沒有就匯入）→ 啟動 app.js。
// 示範模式：網址加 ?demo=1，使用內建假資料，所有寫入只留在這個分頁的記憶體。
(function(g){'use strict';
g.LEDGER_STATIC=true;
const S=()=>g.LedgerStatic,CFG=g.STOCK_LEDGER_CONFIG||{};
const app=()=>document.querySelector('#app');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const LS=g.localStorage;
// 「立即更新」剛抓好的快照固定網址（15 分鐘內有效，只是網址，不含資料）
const pinStore={get(){try{return JSON.parse(LS.getItem('ledger.pricePin')||'null');}catch{return null;}},set(v){try{LS.setItem('ledger.pricePin',JSON.stringify(v));}catch{}}};
// ---------- 帳本切換（IVY-6）：main＝波段／長期（原本的帳本），daytrade＝當沖獨立帳本 ----------
const bookParam=new URLSearchParams(location.search).get('book');
const currentBook=()=>bookParam==='daytrade'||bookParam==='main'?bookParam:(LS.getItem('ledger.book')==='daytrade'?'daytrade':'main');
const BOOK_LABEL={main:'波段／長期',daytrade:'當沖'};
let books=null;// {main:{store,backend}, daytrade:{store,backend}|null, kind, createDaytrade}
const demoParam=new URLSearchParams(location.search).get('demo');
const demo=demoParam!=null&&demoParam!=='import'&&demoParam!=='picker',demoPicker=demoParam==='picker',demoImport=demoParam==='import'||demoPicker;
// Google Picker 官方不支援手機瀏覽器
const isMobile=()=>/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)||(navigator.maxTouchPoints>1&&/Macintosh/.test(navigator.userAgent));
const SCOPE='https://www.googleapis.com/auth/drive.file';
const CLIENT_RE=/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/;
// 這台裝置手動貼的 ID（localStorage）優先於網站內建的 ID，方便臨時改用其他用戶端
const clientId=()=>LS.getItem('ledger.clientId')||CFG.googleClientId||'';
const origin=()=>location.origin;
const ready=()=>{document.body.dataset.ready='1';};
const screen=(page,html)=>{document.body.removeAttribute('data-ready');document.body.classList.add('gate');app().innerHTML=`<section data-page="${page}" class="static-screen">${html}</section>`;ready();};
const fetchJSON=async url=>{const r=await fetch(url,{cache:'no-cache'});if(!r.ok)throw new Error('讀取失敗：'+url);return r.json();};
const fetchText=async url=>{const r=await fetch(url,{cache:'no-cache'});if(!r.ok)throw new Error('讀取失敗：'+url);return r.text();};
async function defaults(){const [settings,schema,template,vocab]=await Promise.all(['settings','schema','template','vocab'].map(n=>fetchJSON(`./defaults/${n}.json`)));return {settings,schema,template,vocab};}
// IVY-10：寫入後的背景檢查結果（自動合併／衝突警告）→ 提示使用者，並重新讀取帳本更新畫面
let writesWatched=false;
function watchWrites(){if(writesWatched||!books)return;writesWatched=true;
 for(const k of ['main','daytrade']){const b=books[k];if(!b?.store?.onWriteEvent)continue;
  b.store.onWriteEvent(async ev=>{try{b.backend.invalidate();if(b.backend===g.LedgerSession?.backend)await g.ledgerReload?.();
    if(ev.type==='recovered'||b.backend===g.LedgerSession?.backend)toast(ev.message,ev.type==='recovered'?'':'bad');}catch{}});}}
function start(backend,store){document.body.classList.remove('gate');
 // 選擇要顯示的帳本：上次選的（這台裝置記住）或網址 ?book=
 const want=currentBook();const useDay=want==='daytrade'&&books?.daytrade;
 if(want==='daytrade'&&!books?.daytrade)LS.setItem('ledger.book','main');
 if(useDay){backend=books.daytrade.backend;store=books.daytrade.store;}
 g.LedgerBackend=backend;g.LedgerSession={backend,store,book:useDay?'daytrade':'main'};document.body.classList.add('static',store.kind==='demo'?'demo':'drive');
 document.body.classList.toggle('book-daytrade',!!useDay);
 if(useDay){try{sessionStorage.setItem('account','all');}catch{}}mountSwitcher();applyBookChrome();
 if(useDay)document.querySelector('.demo-banner.daytrade-banner')?.remove();
 if(store.kind==='demo'&&!document.querySelector('.demo-banner'))document.querySelector('header').insertAdjacentHTML('afterend','<div class="demo-banner">示範模式：全部是假資料，寫入只留在這個分頁，重新整理就還原。</div>');
 if(!location.hash||location.hash==='#/')location.hash='#/holdings';g.ledgerReload();initSync();watchWrites();initVersionCheck();startPriceTimer();}
// ---------- 同步 Owen 紀錄（IVY-8）----------
// 一個函式 runSync 服務所有觸發：開啟／登入、切換帳本（會重新載入）、回到分頁、每 5 分鐘、手動按鈕。
const OTHER={main:'daytrade',daytrade:'main'};
const SYNC_COOLDOWN=60e3,SYNC_EVERY=5*60e3;
const sync={busy:false,sums:{},finishedAt:0,wired:false,dismissed:'',toastT:0};
const bootNotes=[];let bootWarn=false;
const bookName=b=>BOOK_LABEL[b]+'帳本';
const tpeHM=ms=>{const t=new Date(ms+8*3600e3),p=n=>String(n).padStart(2,'0');return p(t.getUTCHours())+':'+p(t.getUTCMinutes());};
// 合併結果的白話說明：放錯帳本的不是壞行，另外計算；壞行只指真正的格式錯誤
const fmtMerge=(r,book=g.LedgerSession?.book||'main')=>{const wl=r.wrongLedger?.length||0,other=wl?BOOK_LABEL[r.wrongLedger[0].belongs||OTHER[book]]:'';
 return `合併 ${r.merged.length} 筆、已在帳本 ${r.already} 筆${r.duplicateImport.length?'、重複匯入略過 '+r.duplicateImport.length+' 筆':''}${r.conflicts.length?'、衝突 '+r.conflicts.length+' 筆（未合併）':''}${wl?'、'+wl+' 筆是'+other+'帳本紀錄，已略過':''}${r.invalid.length?'、壞行 '+r.invalid.length+' 筆（格式錯誤，未合併）':''}`;};
function notice(html,warn,tag){document.querySelector('.inbox-banner')?.remove();document.querySelector('header')?.insertAdjacentHTML('afterend',`<div class="inbox-banner${warn?' warn':''}" role="status"${tag?' data-tag="'+tag+'"':''}>${html} <button type="button" class="link" onclick="this.parentNode.remove()">關閉</button></div>`);return document.querySelector('.inbox-banner');}
function syncText(){const cur=g.LedgerSession?.book||'main',s=sync.sums[cur];
 if(sync.busy)return {t:'同步中…',c:'busy'};
 if(!s)return {t:'尚未同步',c:''};
 if(s.status==='unlinked')return {t:'未連結收件匣',c:'warn'};
 if(s.status==='error')return {t:s.relink?'請重新選收件匣':'同步失敗',c:'error'};
 const warn=s.wrongLedger||s.invalid||s.conflicts;
 return {t:'已同步 Owen・'+tpeHM(Date.parse(s.at))+(warn?'・有提醒':''),c:warn?'warn':'ok'};}
function renderSync(){const box=document.querySelector('.sync-box');if(!box)return;const x=syncText();
 box.dataset.state=x.c;box.querySelector('.sync-text').textContent=x.t;const cur=sync.sums[g.LedgerSession?.book||'main'];box.querySelector('.sync-text').title=cur?.error||'';
 const b=box.querySelector('.sync-btn');b.disabled=sync.busy;b.setAttribute('aria-busy',sync.busy?'true':'false');}
function toast(msg,kind=''){let el=document.querySelector('.sync-toast');if(!el){document.body.insertAdjacentHTML('beforeend','<div class="sync-toast" role="status" aria-live="polite"></div>');el=document.querySelector('.sync-toast');}
 el.textContent=msg;el.className='sync-toast show '+kind;clearTimeout(sync.toastT);sync.toastT=setTimeout(()=>el.classList.remove('show'),5000);}
// 提醒區：放錯帳本、衝突、壞行、讀不到收件匣；同樣的內容關掉後不會每 5 分鐘又跳出來
function syncIssues(){const out=[];let warn=false;
 for(const book of ['main','daytrade']){const s=sync.sums[book];if(!s)continue;const lab=bookName(book),other=BOOK_LABEL[OTHER[book]];
  for(const p of s.parts||[]){
   if(!p.ok){warn=true;out.push(p.relink?`${lab}：讀不到 Owen 收件匣「${esc(p.name)}」，<b>請重新選一次</b>（<a href="#/more?focus=owen">設定 › Owen 收件匣</a>）。`:`${lab}：Owen 收件匣「${esc(p.name)}」讀取失敗：${esc(p.error)}`);continue;}
   const r=p.report,wl=r.wrongLedger?.length||0;
   if(wl){warn=true;out.push(wl===r.total?`${lab}：「${esc(p.name)}」這 ${wl} 筆是${other}帳本紀錄，已略過；請切換到${other}帳本同步（或到<a href="#/more?focus=owen">設定</a>一鍵移到${other}帳本）。`:`${lab}：「${esc(p.name)}」有 ${wl} 筆是${other}帳本紀錄，已略過。`);}
   if(r.conflicts.length){warn=true;out.push(`${lab}：「${esc(p.name)}」有 ${r.conflicts.length} 筆和帳本內容衝突，未合併。`);}
   if(r.invalid.length){warn=true;out.push(`${lab}：「${esc(p.name)}」有 ${r.invalid.length} 筆壞行（格式錯誤，未合併）。`);}}}
 return {html:out.join('<br>'),warn};}
function refreshBanner(){document.querySelector('.inbox-banner[data-tag="sync"]')?.remove();
 const {html,warn}=syncIssues(),notes=bootNotes.splice(0),nw=bootWarn;bootWarn=false;
 const all=[html,...notes].filter(Boolean).join('<br>');if(!all)return;if(html&&!notes.length&&html===sync.dismissed)return;
 const el=notice(all+(warn?' 詳情在「設定」頁。':''),warn||nw,'sync');el?.querySelector('button.link')?.addEventListener('click',()=>{sync.dismissed=html;});}
function announce(res,cur,trigger){const manual=trigger==='manual';const entries=Object.entries(res);const total=entries.reduce((n,[,s])=>n+(s.merged||0),0);
 const errs=entries.filter(([,s])=>s.status==='error');let msg='',kind='';
 if(total){const det=entries.length>1?'（'+entries.filter(([,s])=>s.merged).map(([b,s])=>BOOK_LABEL[b]+' '+s.merged+' 筆').join('、')+'）':'';msg='已從 Owen 同步 '+total+' 筆新紀錄'+det;kind='ok';}
 else if(errs.length){if(manual||trigger==='start'){msg='同步失敗：'+(errs[0][1].error||'讀不到收件匣');kind='error';}}
 else if(res[cur]?.status==='unlinked'){if(manual)msg='還沒連結 Owen 收件匣，請到「設定」連結一次';}
 else if(manual)msg='目前已是最新（無新紀錄）';
 if(msg)toast(msg,kind);}
// trigger：start（開啟／登入／切換帳本後）、manual（按鈕）、focus（回到分頁／恢復網路）、interval（每 5 分鐘）。
// 回到分頁與定時有冷卻（60 秒內剛同步過就略過、分頁在背景或沒網路就略過），不會一直打 Drive。
async function runSync(trigger='manual',opt={}){if(!books||sync.busy)return null;
 if((trigger==='focus'||trigger==='interval')&&(Date.now()-sync.finishedAt<SYNC_COOLDOWN||document.hidden||navigator.onLine===false))return null;
 sync.busy=true;renderSync();
 const cur=g.LedgerSession?.book||'main',res={};
 for(const b of [cur,OTHER[cur]]){if(!books[b])continue;
  try{res[b]=await books[b].backend.syncAll({trigger});}
  catch(e){res[b]={status:'error',error:e.message,parts:[],merged:0,already:0,wrongLedger:0,invalid:0,conflicts:0,at:new Date().toISOString()};}}
 Object.assign(sync.sums,res);sync.busy=false;sync.finishedAt=Date.now();
 try{if(res[cur]?.merged)await g.ledgerReload();}catch{}
 renderSync();refreshBanner();if(!opt.quiet)announce(res,cur,trigger);return res;}
function initVersionCheck(){const meta=document.querySelector('meta[name="app-version"]'),cur=meta&&meta.content;if(!cur||!g.fetch)return;let last=0,shown=false;
 const show=ver=>{if(shown)return;shown=true;const bar=document.createElement('div');bar.className='update-bar';bar.setAttribute('role','status');bar.innerHTML='<span>拾股有新版本</span><button type="button">立即更新</button>';bar.querySelector('button').onclick=()=>{const u=new URL(location.href);u.searchParams.set('v',ver);location.replace(u.toString());};document.body.prepend(bar);};
 const check=async()=>{const now=Date.now();if(now-last<60000)return;last=now;try{const r=await g.fetch('./version.json?t='+now,{cache:'no-store'});if(!r.ok)return;const j=await r.json();if(j&&j.version&&j.version!==cur)show(j.version);}catch{}};
 check();g.addEventListener('focus',check);setInterval(check,10*60*1000);}
function initSync(){sync.sums={};renderSync();runSync('start');
 if(sync.wired)return;sync.wired=true;
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)runSync('focus');});
 g.addEventListener('focus',()=>runSync('focus'));g.addEventListener('online',()=>runSync('focus'));
 setInterval(()=>runSync('interval'),SYNC_EVERY);}
// ---------- 示範模式 ----------
async function startDemo(){const d=await defaults(),[journalText,settings,app,inboxText]=await Promise.all([fetchText('./demo/journal.ndjson'),fetchJSON('./demo/settings.json'),fetchJSON('./demo/app-settings.json'),fetchText('./demo/inbox-owen.ndjson').catch(()=>null)]);
 const store=S().createMemoryStore({journalText,settings,schema:d.schema,template:d.template,vocab:d.vocab,appSettings:app,inboxText});
 const prices=S().createPriceSource('./demo/prices/',undefined,{intraday:'./demo/prices/intraday/'});
 const [dtJournal,dtInbox]=await Promise.all([fetchText('./demo/daytrade-journal.ndjson'),fetchText('./demo/owen-daytrade-inbox.ndjson').catch(()=>null)]);
 const dtStore=S().createMemoryStore({journalText:dtJournal,settings:(()=>{const x={...settings,accounts:{當沖:{initial_capital:300000}},initial_capital:300000};delete x.broker_account_group;return x;})(),schema:d.schema,template:d.template,vocab:d.vocab,appSettings:{excluded:[],ledger:'daytrade',daytradeCapital:300000},inboxText:dtInbox,label:'示範模式（假資料・當沖帳本）'});
 dtStore.fileName='daytrade-journal.jsonl';
 books={kind:'demo',main:{store,backend:S().createBackend({store,prices,now:()=>new Date(),ledgerCheck:'main'})},daytrade:{store:dtStore,backend:S().createBackend({store:dtStore,prices,now:()=>new Date(),ledgerCheck:'daytrade'})}};
 books.daytrade.demoInbox=dtInbox;
 start(books.main.backend,store);}
// ---------- 設定畫面 ----------
function setupScreen(msg=''){screen('setup',`<h1>拾股・第一次設定</h1>
 <p>拾股的帳本放在你自己的 Google Drive。要先在 Google Cloud 建立一個「OAuth 用戶端 ID」（網頁應用程式），再貼到下面。用戶端 ID 不是密碼，可以公開。</p>
 <ol class="steps"><li>依照 repo 裡 <b>docs/google-oauth-setup.md</b> 建立專案、同意畫面（測試模式，把自己加為測試使用者）、啟用 Google Drive API。</li>
 <li>建立「網頁應用程式」類型的 OAuth 用戶端 ID，「已授權的 JavaScript 來源」填：<code>${esc(origin())}</code></li>
 <li>把用戶端 ID（結尾是 <code>.apps.googleusercontent.com</code>）貼在這裡：</li></ol>
 <form id="client-form" class="card"><label>OAuth 用戶端 ID<input name="client" autocomplete="off" spellcheck="false" placeholder="1234567890-xxxx.apps.googleusercontent.com" required></label><button class="primary">儲存並繼續</button><p role="status" class="form-status">${esc(msg)}</p></form>
 <p class="muted">只存在這台裝置的瀏覽器（localStorage）。之後也可以由管理者寫進網站的 config.js，所有裝置就不用再貼。</p>
 <p><a class="button" href="?demo=1#/holdings">先看示範（假資料）</a></p>`);
 document.querySelector('#client-form').onsubmit=e=>{e.preventDefault();const v=new FormData(e.target).get('client').trim();if(!CLIENT_RE.test(v)){e.target.querySelector('.form-status').textContent='格式不對：應該像 123456789012-abc123.apps.googleusercontent.com';return;}LS.setItem('ledger.clientId',v);signInScreen();};}
// ---------- Google 登入（Google Identity Services，權杖只放記憶體） ----------
let token=null,tokenExp=0,tokenClient=null,pending=null;
function loadGis(){return g.google?.accounts?.oauth2?Promise.resolve():new Promise((res,rej)=>{const s=document.createElement('script');s.src='https://accounts.google.com/gsi/client';s.async=true;s.onload=res;s.onerror=()=>rej(new Error('無法載入 Google 登入元件，請確認網路'));document.head.append(s);});}
async function requestToken(prompt){await loadGis();return new Promise((res,rej)=>{tokenClient=g.google.accounts.oauth2.initTokenClient({client_id:clientId(),scope:SCOPE,callback:r=>{if(r.error)return rej(new Error('Google 登入失敗：'+r.error));token=r.access_token;tokenExp=Date.now()+(Number(r.expires_in||3600)-120)*1000;res(token);},error_callback:e=>rej(new Error('Google 登入視窗被關閉或擋下（'+(e?.type||'未知')+'）'))});tokenClient.requestAccessToken({prompt});});}
async function getToken(){if(token&&Date.now()<tokenExp)return token;if(!pending)pending=requestToken('').finally(()=>{pending=null;});return pending;}
function signInScreen(msg=''){screen('signin',`<h1>拾股</h1><p>用 Google 帳號登入，讀寫你 Google Drive 裡的拾股帳本。</p><p class="muted">權限只有「本 App 建立的檔案」（drive.file），看不到你 Drive 的其他檔案。</p><button id="signin" class="primary big-btn">以 Google 登入</button><p role="status" class="form-status">${esc(msg)}</p><details><summary>更換 OAuth 用戶端 ID</summary><button id="reset-client">清除這台裝置存的用戶端 ID</button></details><p><a href="?demo=1#/holdings">看示範（假資料）</a></p>`);
 document.querySelector('#signin').onclick=async()=>{try{await requestToken('');await openDrive();}catch(e){signInScreen(e.message);}};
 document.querySelector('#reset-client').onclick=()=>{LS.removeItem('ledger.clientId');CFG.googleClientId?signInScreen('網站設定檔已內建用戶端 ID，清除只影響這台裝置的覆寫值'):setupScreen();};}
// ---------- 連上 Drive ----------
let drive=null;
async function openDrive(){if(!demoImport)drive=S().createDriveClient({getToken,onAuthError:()=>{token=null;}});g.__ledgerDrive=drive;screen('loading','<p>正在尋找 Google Drive 上的拾股帳本…</p>');
 const {ids,duplicates,extras}=await S().discover(drive);
 if(!ids.journal)return importScreen();
 const defs=await defaults();
 const store=S().createDriveStore({drive,ids,defaults:defs,storage:demoImport?null:LS});if(demoImport)store.label='示範匯入（假的 Drive，只在這個分頁）';
 const prices=S().createPriceSource(CFG.priceBase||'./data/prices/',undefined,{intraday:CFG.intradayBase||null,pinStore});
 books={kind:demoImport?'demo-import':'drive',drive,ids,defs,main:{store,backend:S().createBackend({store,prices,now:()=>new Date(),ledgerCheck:'main'})},daytrade:null};
 const dtIds=S().daytradeIds(ids);
 if(dtIds){try{await S().ensureDaytradeFiles(drive,dtIds);}catch(e){console.warn('當沖設定檔補建失敗',e);}
  const ds=S().createDriveStore({drive,ids:dtIds,defaults:defs,storage:demoImport?null:LS,backupPrefix:'daytrade-',roles:S().DT_ROLES});ds.fileName='daytrade-journal.jsonl';ds.label=(demoImport?'示範匯入（假的 Drive）・':'Google Drive')+'當沖帳本';
  books.daytrade={store:ds,backend:S().createBackend({store:ds,prices,now:()=>new Date(),ledgerCheck:'daytrade'})};}
 books.createDaytrade=async capital=>{const base=(await store.load()).settings;const r=await S().createDaytradeLedger(drive,ids,{capital,baseSettings:base});books.ids=r.ids;location.hash='#/overview';LS.setItem('ledger.book','daytrade');location.reload();};
 books.extras=extras||[];
 // 同一個資料夾裡真的重複的帳本／設定檔：用提醒區顯示（不再跳視窗擋住同步）；舊版留下的重複 app-settings／收件匣只做一次性的說明
 if(duplicates.length){bootNotes.push('Drive 上有重複的拾股檔案（'+duplicates.join('、')+'），目前使用最新修改的那一份。');bootWarn=true;}
 {const old=books.extras.filter(x=>x.key==='app'||x.key===S().DT.app||x.key==='inbox-owen'||x.key===S().DT[S().INBOX]),sig=old.map(x=>x.id).sort().join(',');
  if(old.length&&!demoImport&&LS.getItem('ledger.extrasNoted')!==sig){bootNotes.push('Drive「拾股」資料夾裡有 '+old.length+' 個舊版留下的重複小檔（設定檔或空收件匣），已自動選用正確的那一份，不影響使用；確認同步正常後可以到 Drive 手動丟垃圾桶（網站不會刪除任何檔案）。');try{LS.setItem('ledger.extrasNoted',sig);}catch{}}}
 start(books.main.backend,store);}
// 載入 Google Picker（apis.google.com/js/api.js）
function loadPickerApi(){if(g.google?.picker)return Promise.resolve();return new Promise((res,rej)=>{const go=()=>g.gapi.load('picker',{callback:res,onerror:()=>rej(new Error('無法載入 Google 選檔元件'))});if(g.gapi)return go();const s=document.createElement('script');s.src='https://apis.google.com/js/api.js';s.async=true;s.onload=go;s.onerror=()=>rej(new Error('無法載入 Google 選檔元件，請確認網路'));document.head.append(s);});}
// 示範模式的「假選檔視窗」：列出假 Drive 裡「拾股交接」資料夾的檔案（假資料），選完走與真的 Picker 相同的讀取流程
function fakePicker(drive,opt={}){return new Promise(res=>{const files=[...drive.files.values()].filter(f=>!f.appProperties.stockLedgerApp&&!f.folder&&(!opt.fileIds||opt.fileIds.includes(f.id)));
 document.body.insertAdjacentHTML('beforeend',`<div class="fake-picker" role="dialog" aria-label="選擇檔案"><div class="fp-box"><h3>選擇要匯入的拾股檔案 <small>（示範：假的 Google Drive）</small></h3><p class="muted">我的雲端硬碟 › 拾股交接</p>${files.map(f=>`<label class="fp-row"><input type="checkbox" value="${esc(f.id)}"> 📄 ${esc(f.name)} <span class="muted">${(new TextEncoder().encode(f.text).length/1024).toFixed(1)} KB</span></label>`).join('')}<div class="actions"><button type="button" class="fp-cancel">取消</button><button type="button" class="primary fp-ok">選取</button></div></div></div>`);
 const el=document.querySelector('.fake-picker'),done=v=>{el.remove();res(v);};el.querySelector('.fp-cancel').onclick=()=>done([]);
 el.querySelector('.fp-ok').onclick=()=>done([...el.querySelectorAll('input:checked')].map(i=>{const f=drive.files.get(i.value);return {id:f.id,name:f.name};}));});}
// Google Picker：只讀使用者選的檔案（drive.file）
async function pickFromDrive(drv,fake,opt={}){if(fake)return fakePicker(drv,opt);
  if(!CFG.googleApiKey)throw new Error('「從 Google Drive 選檔案」還在設定中（網站尚未設定 Google Picker 的 API 金鑰）。請先用下方「從這台裝置選檔案」，或等 Jason 通知設定完成。');
  await loadPickerApi();const tok=await getToken(),P=g.google.picker;
  return new Promise((res,rej)=>{const view=new P.DocsView(P.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(false).setMode(P.DocsViewMode.LIST);if(opt.fileIds)view.setFileIds(opt.fileIds.join(','));
   const picker=new P.PickerBuilder().setOAuthToken(tok).setDeveloperKey(CFG.googleApiKey).setAppId(String(CFG.googleAppId||(clientId().split('-')[0]))).setOrigin(location.origin).setLocale('zh-TW').setTitle(opt.title||'選擇要匯入的拾股檔案').addView(view).addView(new P.DocsView(P.ViewId.RECENTLY_PICKED)).enableFeature(P.Feature.MULTISELECT_ENABLED)
    .setCallback(d=>{if(d[P.Response.ACTION]===P.Action.PICKED)res((d[P.Response.DOCUMENTS]||[]).map(x=>({id:x[P.Document.ID],name:x[P.Document.NAME],mimeType:x[P.Document.MIME_TYPE]})));else if(d[P.Response.ACTION]===P.Action.CANCEL)res([]);}).build();picker.setVisible(true);});}
function importScreen(msg=''){screen('import',`<h1>把帳本放進 Google Drive</h1>${demoImport?`<div class="demo-banner">${demoPicker?'示範：從假的 Google Drive 選檔匯入（假資料，不會連到 Google）。':'示範匯入：檔案只上傳到這個分頁裡的「假 Drive」，不會連到 Google。可用來確認行數與 SHA-256 比對。'}</div>`:''}<p>Drive 上還沒有拾股帳本。請選擇帳本檔案，App 會在你的 Drive 建立「拾股」資料夾並上傳一份，上傳後自動下載比對行數、位元組數與 SHA-256。原始檔案不會被修改或刪除。</p>
 <section class="card" id="drive-pick"><h2>從 Google Drive 選檔案匯入</h2><p class="muted">選 Drive 上已放好的 journal（.jsonl）與 settings.json（可一次選兩個，例如「拾股交接」資料夾）。拾股只會讀取你選的檔案，不會修改或刪除它們。</p>
 <button type="button" id="pick-drive" class="primary">從 Google Drive 選檔案</button><div id="pick-note" class="muted" role="status"></div></section>
 <p class="muted">或從這台裝置選檔案：</p>
 <form id="import-form" class="card"><label>journal.jsonl（必要）<input type="file" name="journal"></label>
 <label>settings.json（建議，費率與本金）<input type="file" name="settings" accept=".json"></label>
 <details><summary>其他選用檔案（沒選就用內建預設）</summary><label>schema.json<input type="file" name="schema" accept=".json"></label><label>template.json<input type="file" name="template" accept=".json"></label><label>vocab.json<input type="file" name="vocab" accept=".json"></label></details>
 <label>不計入拾股的標的（選填，每行一筆：代號 名稱）<textarea name="excluded" rows="3" placeholder="例：1234 某某股票"></textarea></label>
 <div id="import-preview" class="muted"></div><button class="primary">上傳到 Google Drive</button><p role="status" class="form-status">${esc(msg)}</p></form>
 <details><summary>沒有舊帳本？</summary><button id="blank">建立空白帳本</button></details>`);
 const form=document.querySelector('#import-form'),status=form.querySelector('.form-status');
 // 讀原始位元組：嚴格 UTF-8 解碼（保留 BOM），SHA-256 算原始位元組，和電腦上 sha256sum 的結果相同
 let picked=null;const preview=document.querySelector('#import-preview');
 form.elements.journal.onchange=async()=>{picked=null;const f=form.elements.journal.files[0];if(!f)return;try{const buf=new Uint8Array(await f.arrayBuffer()),{text,bytes}=S().decodeExact(buf),sha=await S().sha256(buf);picked={name:f.name,text,bytes,sha,lines:S().lineCount(text),source:'這台裝置'};
   preview.innerHTML=`<b>${esc(f.name)}</b>：${picked.lines} 行、${bytes.toLocaleString()} 位元組<br>SHA-256 <code><b>${sha.slice(0,12)}</b>${sha.slice(12)}</code>`;}catch(e){preview.textContent=e.message;}};
 const run=async(journalText,files,excluded,source='這台裝置')=>{const btn=form.querySelector('button.primary');btn.disabled=true;try{const r=await S().importToDrive(drive,{journalText,files,appSettings:{excluded,updated_at:new Date().toISOString()}},{onProgress:m=>{status.textContent=m;}});
   screen('import-done',`<h1>${r.verified?'匯入完成，比對一致':'匯入完成，但比對不一致！'}</h1><table class="verify"><tr><th></th><th>行數</th><th>位元組</th><th>SHA-256</th></tr><tr><td>來源檔案（${esc(source)}）</td><td>${r.local.lines}</td><td>${r.local.bytes}</td><td><code><b>${r.local.sha256.slice(0,12)}</b>${r.local.sha256.slice(12)}</code></td></tr><tr><td>Drive 下載</td><td>${r.remote.lines}</td><td>${r.remote.bytes}</td><td><code><b>${r.remote.sha256.slice(0,12)}</b>${r.remote.sha256.slice(12)}</code></td></tr></table><p class="muted">請截圖這個畫面。行數與 SHA-256 前 12 碼要和交給你的數字相同。</p><p>${r.verified?'之後 Google Drive 上的這份就是正式帳本。原本的檔案請保留當備份。':'請不要繼續記帳，先截圖這個畫面回報。'}</p><button id="go" class="primary">${r.verified?'開始使用':'仍然開啟（唯讀檢查）'}</button>`);
   document.querySelector('#go').onclick=()=>openDrive();}catch(e){status.textContent=e.message;btn.disabled=false;}};
 form.onsubmit=async e=>{e.preventDefault();const f=new FormData(form),files={};for(const k of ['settings','schema','template','vocab']){const x=form.elements[k].files[0];if(x){const t=await x.text();try{JSON.parse(t);}catch{status.textContent=k+'.json 不是有效的 JSON';return;}files[k]=t;}}
  const excluded=String(f.get('excluded')||'').split('\n').map(l=>l.trim()).filter(Boolean).map(l=>{const [symbol,...rest]=l.split(/\s+/);return {symbol:symbol.toUpperCase(),name:rest.join(' ')||null,reason:'匯入時設定'};});
  for(const [k,v] of Object.entries(driveFiles))if(files[k]==null)files[k]=v;
  if(!picked){status.textContent='請先選擇 journal（從 Google Drive 或這台裝置，等上方出現行數與 SHA-256）';return;}run(picked.text,files,excluded,picked.source);};
 // ---------- 從 Google Drive 選檔（Google Picker，drive.file：被選的檔案才授權給本 App；只讀） ----------
 const driveFiles={},note=document.querySelector('#pick-note');
 const showPicked=()=>{const parts=[];if(picked)parts.push(`<b>${esc(picked.name)}</b>（${esc(picked.source)}）：${picked.lines} 行、${picked.bytes.toLocaleString()} 位元組<br>SHA-256 <code><b>${picked.sha.slice(0,12)}</b>${picked.sha.slice(12)}</code>`);
  for(const [k,v] of Object.entries(driveFiles))parts.push(`${esc(k)}.json：${esc(driveNames[k])}（Google Drive）SHA-256 <code>${esc(driveShas[k].slice(0,12))}…</code>`);preview.innerHTML=parts.join('<br>');};
 const driveNames={},driveShas={};
 async function usePicked(docs){const msgs=[];for(const d of docs){const bytes=await drive.downloadBytes(d.id),{text}=S().decodeExact(bytes),sha=await S().sha256(bytes),kind=S().classifyImportFile(d.name,text);
   if(kind==='journal'){picked={name:d.name,text,bytes:bytes.length,sha,lines:S().lineCount(text),source:'Google Drive'};form.elements.journal.value='';}
   else if(kind){try{JSON.parse(text);}catch{msgs.push(d.name+' 不是有效的 JSON');continue;}driveFiles[kind]=text;driveNames[kind]=d.name;driveShas[kind]=sha;}
   else msgs.push(d.name+'：看不出是帳本或設定檔，已略過');}
  showPicked();note.textContent=msgs.join('；')||(picked?'已讀取。請核對下方行數與 SHA-256，填好「不計入」後按「上傳到 Google Drive」。':'還沒選到帳本（journal）。');}
 const openPicker=()=>pickFromDrive(drive,demoPicker);
 const pickBtn=document.querySelector('#pick-drive');
 if(isMobile())note.innerHTML='這台看起來是手機或平板：Google 官方不支援在手機瀏覽器使用 Drive 選檔視窗，可能打不開。<b>建議用電腦瀏覽器開這個網站</b>完成這一次匯入；或改用下方「從這台裝置選檔案」。';
 if(!CFG.googleApiKey&&!demoPicker)note.textContent='「從 Google Drive 選檔案」還在設定中（網站尚未設定 Google Picker 的 API 金鑰）。目前請用下方「從這台裝置選檔案」。';
 pickBtn.onclick=async()=>{pickBtn.disabled=true;try{const docs=await openPicker();if(docs.length){note.textContent='讀取中…';await usePicked(docs);}}catch(e){note.textContent=e.message;}finally{pickBtn.disabled=false;}};
 document.querySelector('#blank').onclick=()=>run('',{},[]);}
// ---------- 「更多」頁：靜態版專用（Drive 狀態、不計入清單、匯出、登出） ----------
const fmtTpe=iso=>{if(!iso)return '—';const t=new Date(Date.parse(iso)+8*3600e3),p=n=>String(n).padStart(2,'0');return `${t.getUTCFullYear()}/${p(t.getUTCMonth()+1)}/${p(t.getUTCDate())} ${p(t.getUTCHours())}:${p(t.getUTCMinutes())}`;};
// 「代號 名稱」每行一筆（例：1234 某某股票），代號轉大寫
const parseExLines=text=>String(text||'').split('\n').map(l=>l.trim()).filter(Boolean).map(l=>{const [symbol,...rest]=l.split(/\s+/);return {symbol:symbol.toUpperCase(),name:rest.join(' ')||null,reason:null};}).filter(x=>/^[0-9A-Z]{4,6}$/.test(x.symbol));
let demoDrive=null,lastImportHtml='';
async function demoPickDrive(){if(demoDrive)return demoDrive;demoDrive=S().createMemoryDrive();const [j,st]=await Promise.all([fetchText('./demo/journal.ndjson'),fetchText('./demo/settings.json')]);const folder=demoDrive.addUserFile('拾股交接','',null);demoDrive.files.get(folder.id).folder=true;demoDrive.addUserFile('journal-示範.jsonl',j,folder.id);demoDrive.addUserFile('settings-示範.json',st,folder.id);demoDrive.addUserFile('owen-inbox.jsonl',await fetchText('./demo/owen-inbox.ndjson'),folder.id);demoDrive.addUserFile('owen-daytrade-inbox.jsonl',await fetchText('./demo/owen-daytrade-inbox.ndjson'),folder.id);return demoDrive;}
async function decorateMore(root){const sess=g.LedgerSession;if(!sess)return;const {backend,store}=sess,inboxId=store.ids?.[S().INBOX]||(store.loadInbox&&store.kind==='demo'?'示範':null),snap=await backend.snapshot(),list=[...snap.ex.values()],status=await backend.api('/api/prices/status');
 const info=store.info?await store.info().catch(()=>null):null,isDemo=store.kind==='demo',lines=snap.loaded.entries.length;
 root.innerHTML=`<section data-page="more"><h1>更多・設定</h1>${books?`<p class="book-now">目前帳本：<b>${esc(BOOK_LABEL[g.LedgerSession?.book||'main'])}</b>（下面的匯入、不計入清單、Owen 收件匣與匯出都是這個帳本的）</p>`:''}
 <h2>Google 帳號</h2><div class="card">${isDemo?'<p>示範模式（假資料，沒有登入 Google）。</p><p><a class="button" href="./">離開示範模式，以 Google 登入</a></p>':`<p>已以 Google 登入${info?.email?'：<b>'+esc(info.email)+'</b>':''}</p><div class="actions"><button id="signout">登出 Google</button></div>`}</div>
 ${await daytradeSection()}
 <h2 id="import">匯入到 Google Drive（從 Google Drive 選檔案）</h2><div class="card">
 <p><b>${isDemo?'示範帳本':'已匯入：'+esc(fmtTpe(info?.journal?.createdTime))}，${lines} 行</b>${snap.loaded.errors.length?'，壞行 '+snap.loaded.errors.length:''}</p>
 <p class="muted">${esc(store.label)}${store.kind==='drive'?'：我的雲端硬碟／拾股／journal.jsonl（每天第一次寫入前自動備份到「拾股備份」）':''}</p>
 <p class="muted">可以再選檔案：帳本（.jsonl）只會<b>追加帳本裡還沒有的紀錄</b>（依 id 比對；同 id 內容相同略過、內容不同列為衝突不合併；import_key 已存在略過），不會覆寫或重複。settings.json 會更新帳戶費率設定（舊的先備份到「拾股備份」）。app-settings.json 只會把它的不計入清單合併進來。</p>
 <div class="actions"><button type="button" id="more-pick" class="primary">從 Google Drive 選檔案</button><label class="button">從這台裝置選檔案<input type="file" id="more-file" multiple hidden></label></div>
 <div id="import-result" role="status">${lastImportHtml}</div></div>
 <h2>帳戶費率設定（settings.json）</h2><p>${info?.hasSettings||isDemo?'已匯入。':'<b>尚未匯入</b>：目前使用網站內建的預設費率。'}</p><p class="muted">影響新增買賣時試算的手續費／證交稅，以及庫存「損益試算」扣的預估賣出費用；不影響已記錄的金額。可在上方選交接資料夾裡的 settings 檔匯入。</p>
 <h2 id="excluded">不計入清單</h2><p class="muted">列在這裡的標的，紀錄仍保留在帳本（列表標「不計入」），但不計入庫存、已實現、股利、總損益、報酬率與帳戶總覽。改動會先把舊的 app-settings.json 備份到「拾股備份」。</p>
 <form id="ex-quick" class="card"><label>快速加入（每行一筆：代號 名稱，例如「1234 某某股票」）<textarea name="lines" rows="2" placeholder="1234 某某股票"></textarea></label><div class="actions"><button class="primary">加入不計入</button></div><p role="status" class="form-status"></p></form>
 <form id="ex-form" class="card"><div id="ex-rows">${(list.length?list:[{}]).map(x=>exRow(x)).join('')}</div><div class="actions"><button type="button" id="ex-add">＋ 新增一列</button><button class="primary">儲存清單</button></div><p role="status" class="form-status"></p></form>
 <h2>股價更新頻率</h2><form id="freq-form" class="card freq"><p class="muted">網站開著的時候，只在交易日台北時間 09:00–13:30 依這裡的頻率重新讀取股價；週末、休市日不更新。這個設定存在你的 Drive（app-settings.json），只影響你自己的網站；伺服器端的抓價排程固定每 30 分鐘一次，所有人共用。「盤中每 5 分鐘」只是網站每 5 分鐘重新讀一次已發布的盤中快照，不會讓伺服器多抓；快照本身目前約每 30 分鐘才更新一次，所以多數時候會讀到同一份。</p>
 ${Object.entries(S().REFRESH_MODES).map(([k,t])=>`<label><input type="radio" name="freq" value="${k}" ${k===refreshMode(snap)?'checked':''}> ${esc(t)}</label>`).join('')}
 <p class="muted">盤中價是證交所的延遲報價快照（每 30 分鐘一份，GitHub 排程可能再晚 5–30 分鐘）；13:30 那一份等收盤集合競價（約 13:31）後才抓。主畫面的「立即更新」${relayOn()?'會請伺服器馬上抓一次（盤中＝最新報價，收盤後＝今天收盤價；每 2 分鐘最多一次，約 1–3 分鐘完成）':'目前只能讀到最新已發布的那一份（直接抓價的代理尚未設定）'}。</p><p role="status" class="form-status" id="freq-status"></p></form>
 <h2>收盤價</h2><p>${esc(status.source)}：${esc(status.date||'尚無資料')}${status.prevDate?'（前一交易日 '+esc(status.prevDate)+'）':''}，共 ${status.count} 檔。</p>${status.intraday?`<p>盤中快照：${esc(status.intraday.date)} ${esc(status.intraday.time||'')}${status.intraday.final?'（收盤）':''}，共 ${status.intraday.count} 檔。</p>`:'<p class="muted">盤中快照：尚無資料。</p>'}
 <h2 id="owen">Owen 收件匣${g.LedgerSession?.book==='daytrade'?'（當沖帳本）':'（波段／長期帳本）'}</h2><p class="muted">選檔後網站會讀收件匣內容，自動判斷是波段／長期還是當沖的，連到對的帳本（目前顯示的是<b>${esc(BOOK_LABEL[g.LedgerSession?.book||'main'])}</b>帳本）。當沖的每一行要有 <code>"ledger":"daytrade"</code>。連錯帳本時，紀錄不會合併，也不算壞行。</p>
 <div class="card"><p class="muted">Owen 用他自己的 Google Drive 工具建立一個純文字收件匣（例如「拾股交接／owen-inbox.jsonl」），每次整檔重寫：保留舊的每一行、新紀錄加在最後。你在這裡選一次那個檔案，之後網站每次開啟都會讀它，依 id 合併進帳本（同 id 相同略過、內容不同列為衝突不合併、import_key 重複略過、壞行列出行號）。網站只讀這個檔案，不會修改或刪除。</p>
 <div id="linked-list">${linkedHtml(await backend.linkedConf(),backend.linkedStatus)}</div>
 <div class="actions"><button type="button" class="primary" id="link-owen">連結 Owen 收件匣（從 Google Drive 選檔案）</button></div><p role="status" class="form-status" id="link-status"></p></div>
 <h3>網站建立的收件匣與追加檔</h3><p class="muted">舊方式仍可用：Drive「拾股／inbox-owen.jsonl」（網站建立），每次開啟時一樣依 id 合併。收件匣本身網站只讀不改。</p>
 <p>${inboxId?'收件匣檔案 ID：<code>'+esc(inboxId)+'</code>':'（這個儲存體沒有收件匣）'}</p>
 <div id="merge-report">${mergeReport(backend.lastMerge)}</div>
 <div class="actions"><button id="merge-now">立即檢查收件匣</button><label class="button">匯入追加檔（.jsonl）<input type="file" id="delta-file" hidden></label></div><p role="status" class="form-status" id="merge-status"></p>
 <h2>匯出</h2><div class="actions"><button id="dl-jsonl">下載 journal.jsonl</button><button id="dl-csv">下載 CSV</button></div>
 <p class="muted">${esc(CFG.builtAt?'版本 '+CFG.builtAt.slice(0,16).replace('T',' ')+' UTC':'')}</p></section>`;
 const saveList=async(rows,st)=>{st.textContent='儲存中…';try{await backend.saveExcluded(rows);st.textContent='已儲存';await g.ledgerReload();}catch(err){st.textContent=err.message;}};
 const quick=root.querySelector('#ex-quick');quick.onsubmit=async e=>{e.preventDefault();const add=parseExLines(quick.elements.lines.value),st=quick.querySelector('.form-status');if(!add.length){st.textContent='請輸入「代號 名稱」，例如 1234 某某股票';return;}
  const m=new Map(list.map(x=>[x.symbol,x]));for(const x of add)m.set(x.symbol,{...m.get(x.symbol),...x,name:x.name||m.get(x.symbol)?.name||null});await saveList([...m.values()],st);};
 const form=root.querySelector('#ex-form');root.querySelector('#ex-add').onclick=()=>root.querySelector('#ex-rows').insertAdjacentHTML('beforeend',exRow({}));
 root.querySelector('#ex-rows').onclick=e=>{if(e.target.matches('[data-ex-del]'))e.target.closest('.ex-row').remove();};
 form.onsubmit=async e=>{e.preventDefault();const rows=[...form.querySelectorAll('.ex-row')].map(r=>({symbol:r.querySelector('[name=symbol]').value.trim().toUpperCase(),name:r.querySelector('[name=name]').value.trim()||null,reason:r.querySelector('[name=reason]').value.trim()||null})).filter(x=>x.symbol);
  await saveList(rows,form.querySelector('.form-status'));};
 // 匯入（再次選檔）：帳本走 id 合併；settings 備份後更新；app-settings 只合併不計入清單
 const out=root.querySelector('#import-result');
 async function importFiles(files){const msgs=[];let reload=false;
  for(const f of files){let text;try{text=S().decodeExact(f.bytes).text;}catch(e){msgs.push(`${esc(f.name)}：${esc(e.message)}`);continue;}
   const kind=S().classifyImportFile(f.name,text);
   if(kind==='journal'){const r=await backend.mergeText(text,f.name);reload||=r.merged.length>0;msgs.push(`<b>${esc(f.name)}</b>：共 ${r.total} 行；新增 ${r.merged.length} 筆、已在帳本 ${r.already} 筆${r.duplicateImport.length?`、import_key 重複略過 ${r.duplicateImport.length} 筆`:''}${r.conflicts.length?`、<span class="fail">衝突 ${r.conflicts.length} 筆（未合併）</span>`:''}${r.wrongLedger?.length?`、${r.wrongLedger.length} 筆是${BOOK_LABEL[r.wrongLedger[0].belongs]||''}帳本紀錄，已略過`:''}${r.invalid.length?`、<span class="fail">壞行 ${r.invalid.length}</span>`:''}。${r.merged.length?'':'帳本沒有變動。'}`+mergeReport(r).replace(/^<p>.*?<\/p>/,''));}
   else if(kind==='settings'){if(!confirm(`用「${f.name}」更新帳戶費率設定？舊的 settings.json 會先備份到「拾股備份」。`)){msgs.push(`${esc(f.name)}：已取消`);continue;}
    try{const r=await backend.saveSettings(text);reload=true;msgs.push(`<b>${esc(f.name)}</b>：帳戶費率設定已${r.created?'匯入':'更新（舊的已備份）'}。`);}catch(e){msgs.push(`${esc(f.name)}：${esc(e.message)}`);}}
   else if(kind==='app'){let j;try{j=JSON.parse(text);}catch{msgs.push(`${esc(f.name)}：不是有效的 JSON`);continue;}const add=[...g.LedgerCore.exclude.parseExcluded(j).values()];const m=new Map(list.map(x=>[x.symbol,x]));let n=0;for(const x of add)if(!m.has(x.symbol)){m.set(x.symbol,x);n++;}
    if(n){await backend.saveExcluded([...m.values()]);reload=true;}msgs.push(`<b>${esc(f.name)}</b>：不計入清單新增 ${n} 筆${n?'':'（都已在清單）'}。`);}
   else msgs.push(`${esc(f.name)}：看不出是帳本或設定檔，已略過（schema／template／vocab 用內建版本）。`);}
  lastImportHtml=`<p class="muted">上次匯入結果（${esc(fmtTpe(new Date().toISOString()))}）：</p>`+msgs.map(m=>`<div class="card">${m}</div>`).join('');out.innerHTML=lastImportHtml;if(reload)await g.ledgerReload();}
 const pickBtn=root.querySelector('#more-pick');
 pickBtn.onclick=async()=>{pickBtn.disabled=true;out.textContent='';try{const drv=isDemo?await demoPickDrive():g.__ledgerDrive;const docs=await pickFromDrive(drv,isDemo);if(!docs.length)return;out.textContent='讀取中…';const files=[];for(const d of docs)files.push({name:d.name,bytes:await drv.downloadBytes(d.id)});await importFiles(files);}catch(e){out.textContent=e.message;}finally{pickBtn.disabled=false;}};
 if(isMobile())pickBtn.insertAdjacentHTML('afterend','<p class="muted">手機瀏覽器可能打不開 Google 選檔視窗，建議用電腦，或用「從這台裝置選檔案」。</p>');
 root.querySelector('#more-file').onchange=async e=>{const files=[];for(const f of e.target.files)files.push({name:f.name,bytes:new Uint8Array(await f.arrayBuffer())});e.target.value='';try{await importFiles(files);}catch(err){out.textContent=err.message;}};
 const dl=async(kind,name,type)=>{const text=await backend.exportFile(kind),a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);};
 root.querySelector('#dl-jsonl').onclick=()=>dl('jsonl','journal.jsonl','application/x-ndjson');root.querySelector('#dl-csv').onclick=()=>dl('csv','journal.csv','text/csv');
 const ms=root.querySelector('#merge-status'),show=r=>{root.querySelector('#merge-report').innerHTML=mergeReport(r);};
 root.querySelector('#merge-now').onclick=async()=>{ms.textContent='檢查中…';try{await runSync('manual');const r=backend.lastMerge;ms.textContent=r?'完成':'沒有收件匣';if(r)show(r);root.querySelector('#linked-list').innerHTML=linkedHtml(await backend.linkedConf(),backend.linkedStatus);}catch(e){ms.textContent=e.message;}};
 root.querySelector('#delta-file').onchange=async e=>{const f=e.target.files[0];if(!f)return;ms.textContent='合併中…';try{const {text}=S().decodeExact(new Uint8Array(await f.arrayBuffer()));const r=await backend.mergeText(text,f.name);show(r);ms.textContent='完成';if(r.merged.length)await g.ledgerReload();}catch(err){ms.textContent=err.message;}};
 const ls=root.querySelector('#link-status'),drvFor=async()=>isDemo?await demoPickDrive():g.__ledgerDrive;
 async function linkPicked(docs,replace){const d=docs.find(x=>/\.(jsonl|ndjson|txt)$/i.test(x.name||''))||docs[0];if(!d)return;
  const cur=g.LedgerSession?.book||'main',drv=await drvFor();
  ls.textContent='讀取收件匣內容，判斷屬於哪個帳本…';
  // 先讀內容再決定連到哪個帳本：每一行有效紀錄都有 "ledger":"daytrade" → 當沖；都沒有 → 波段／長期（檔名有 daytrade／當沖也算當沖，內容是空的時候用）
  let text;if(isDemo){text=await drv.download(d.id);for(const k of ['main','daytrade'])books[k]?.store.addLinked?.(d.id,d.name,text);}else text=(await (books.main?.store||store).loadLinked(d.id)).text;
  const det=S().detectInboxLedger(text);let target=det.ledger==='daytrade'||det.ledger==='main'?det.ledger:(det.ledger==='unknown'&&/daytrade|當沖/i.test(d.name||'')?'daytrade':cur),why;
  why=det.ledger==='daytrade'?'每一行都有 "ledger":"daytrade"':det.ledger==='main'?'沒有任何一行標示 ledger:"daytrade"':det.ledger==='mixed'?'內容同時有兩個帳本的紀錄，只會合併屬於這個帳本的':'檔案還沒有紀錄，依目前帳本／檔名決定';
  if(!books[target]){ls.textContent=`「${d.name}」是當沖收件匣（${why}），但還沒建立當沖帳本；請先到上面「當沖獨立帳本」建立，再連結一次。`;return;}
  const tb=books[target].backend,ob=books[OTHER[target]]?.backend;
  if(replace&&replace!==d.id)await (books[cur].backend).unlinkInbox(replace);
  if(ob&&(await ob.linkedConf()).ids.includes(d.id))await ob.unlinkInbox(d.id); // 之前連到另一個帳本的話，改掉
  await tb.linkInbox(d.id,d.name);ls.textContent='已連結，讀取中…';const res=(await tb.mergeLinked()).find(x=>x.id===d.id);
  const where='已連結「'+esc(d.name)+'」到<b>'+bookName(target)+'</b>（'+why+'）';
  const msg=res?.ok?`${where}：${esc(fmtMerge(res.report,target))}。${target!==cur?`　你目前在${bookName(cur)}，切換到${bookName(target)}就會看到。`:''}`:`${where}，但讀取失敗：${esc(res?.error||'')}`;
  ls.innerHTML=msg;if(target===cur){await g.ledgerReload();for(let i=0;i<30;i++){const ls2=document.querySelector('#link-status');if(ls2&&ls2!==ls){ls2.innerHTML=msg;break;}await new Promise(r=>setTimeout(r,100));}} // 重新整理畫面後訊息要留著（等新畫面長出來再放回去）
  runSync('manual',{quiet:true});}
 root.querySelector('#link-owen').onclick=async e=>{const b=e.target;b.disabled=true;ls.textContent='';try{const docs=await pickFromDrive(await drvFor(),isDemo,{title:'選擇 Owen 的收件匣（.jsonl 純文字）'});if(docs.length)await linkPicked(docs);}catch(err){ls.textContent=err.message;}finally{b.disabled=false;}};
 root.querySelector('#linked-list').onclick=async e=>{const b=e.target.closest('button[data-act]');if(!b)return;const id=b.dataset.id;b.disabled=true;
  try{if(b.dataset.act==='unlink'){if(!confirm('解除連結這個 Owen 收件匣？已合併進帳本的紀錄不受影響；檔案本身不會被刪除。'))return;await backend.unlinkInbox(id);await g.ledgerReload();}
   else if(b.dataset.act==='move'){const to=OTHER[g.LedgerSession?.book||'main'],nm=backend.linkedStatus.find(x=>x.id===id)?.name||id;await books[to].backend.linkInbox(id,nm);await backend.unlinkInbox(id);ls.textContent='已把「'+nm+'」移到'+bookName(to)+'；切換到'+bookName(to)+'就會同步。';await runSync('manual',{quiet:true});await g.ledgerReload();}
   else if(b.dataset.act==='relink'){const docs=await pickFromDrive(await drvFor(),isDemo,{fileIds:[id],title:'請重新選一次 Owen 收件匣'});if(docs.length)await linkPicked(docs,id);}
   else if(b.dataset.act==='read'){const res=(await backend.mergeLinked()).find(x=>x.id===id);ls.textContent=res?.ok?`「${res.name}」：${fmtMerge(res.report)}。`:`讀取失敗：${res?.error||''}`;if(res?.report?.merged.length)await g.ledgerReload();else root.querySelector('#linked-list').innerHTML=linkedHtml(await backend.linkedConf(),backend.linkedStatus);}}
  catch(err){ls.textContent=err.message;}finally{b.disabled=false;}};
 bindDaytrade(root);if(location.hash.includes('focus=daytrade'))root.querySelector('#daytrade')?.scrollIntoView();
 if(location.hash.includes('focus=owen'))root.querySelector('#owen')?.scrollIntoView();
 if(location.hash.includes('focus=excluded'))root.querySelector('#excluded')?.scrollIntoView();
 root.querySelector('#freq-form').onchange=async e=>{const st=root.querySelector('#freq-status');st.textContent='儲存中…';try{await backend.saveAppSettingsPatch({priceRefresh:e.target.value});st.textContent='已儲存：'+S().REFRESH_MODES[e.target.value];}catch(err){st.textContent=err.message;}};
 const so=root.querySelector('#signout');if(so)so.onclick=()=>{try{if(token)g.google?.accounts?.oauth2?.revoke(token,()=>{});}catch{}token=null;location.reload();};}
const linkedHtml=(conf,status)=>{if(!conf.ids.length)return '<p>尚未連結 Owen 自己建立的收件匣。</p>';
 return conf.ids.map(id=>{const m=conf.meta[id]||{},st=status.find(x=>x.id===id),name=st?.name||m.name||id;
  const state=!st?'<span class="muted">這次開啟尚未讀取</span>':st.ok?`<span class="${st.report.conflicts.length||st.report.invalid.length?'fail':''}">上次合併 ${esc(fmtTpe(st.at))}：${esc(fmtMerge(st.report))}</span>`:`<span class="fail">${st.relink?'讀不到這個檔案（權限過期或檔案被移除）：請重新選一次 Owen 收件匣':'讀取失敗：'+esc(st.error)}</span>`;
  const detail=st?.ok?mergeReport(st.report).replace(/^<p>.*?<\/p>/,''):'';
  const curBook=g.LedgerSession?.book||'main',wrongAll=st?.ok&&st.report.total>0&&st.report.wrongLedger.length===st.report.total&&books?.[OTHER[curBook]];
  const moveBtn=wrongAll?`<button type="button" class="primary" data-act="move" data-id="${esc(id)}">移到${esc(bookName(OTHER[curBook]))}</button>`:'';
  return `<div class="linked-row"><p><b>📄 ${esc(name)}</b> <span class="muted">已連結 ${esc(fmtTpe(m.linked_at))}</span><br>${state}</p>${detail}<div class="actions">${st&&!st.ok&&st.relink?`<button type="button" class="primary" data-act="relink" data-id="${esc(id)}">請重新選一次 Owen 收件匣</button>`:`<button type="button" data-act="read" data-id="${esc(id)}">立即讀取</button>`}${moveBtn}<button type="button" data-act="unlink" data-id="${esc(id)}">解除連結</button></div></div>`;}).join('');};
const mergeReport=r=>!r?'<p class="muted">這次開啟尚未檢查。</p>':`<p>${esc(r.source||'')}（${esc(new Date(r.at).toLocaleString('zh-TW',{hour12:false}))}）：${esc(fmtMerge(r))}。</p>${[...r.conflicts.map(x=>`第 ${x.line} 行 ${esc(x.id)}：${esc(x.reason)}`),...r.invalid.map(x=>`第 ${x.line} 行${x.id?' '+esc(x.id):''}：${esc(x.reason)}`),...r.duplicateImport.map(x=>`第 ${x.line} 行 ${esc(x.id)}：import_key 已在帳本，略過`),...(r.wrongLedger?.length?[`${r.wrongLedger.length} 筆是${BOOK_LABEL[r.wrongLedger[0].belongs]||''}帳本紀錄，已略過（不算壞行）`]:[])].map(t=>`<div class="warning">${t}</div>`).join('')}`;
const exRow=x=>`<div class="ex-row grid"><label>代號<input name="symbol" value="${esc(x.symbol||'')}" autocomplete="off"></label><label>名稱<input name="name" value="${esc(x.name||'')}"></label><label>原因<input name="reason" value="${esc(x.reason||'')}"></label><button type="button" data-ex-del>移除</button></div>`;
g.LedgerHooks={afterRender(page,root){if(page==='more')decorateMore(root).catch(e=>{root.innerHTML=`<section data-page="more"><div class="warning">${esc(e.message)}</div></section>`;});if(page==='holdings'||page==='overview')priceBar(root).catch(()=>{});}};
// ---------- 帳本切換列（IVY-6）----------
function mountSwitcher(){if(!books||document.querySelector('.book-switch'))return;const hdr=document.querySelector('header');if(!hdr)return;
 const bar=document.createElement('div');bar.className='book-switch';bar.setAttribute('role','tablist');bar.setAttribute('aria-label','帳本');
 bar.innerHTML=`<span class="bs-label">帳本</span><button type="button" role="tab" data-book="main">波段／長期</button><button type="button" role="tab" data-book="daytrade">當沖</button><span class="sync-box" data-state=""><a class="sync-text" href="#/more?focus=owen">尚未同步</a><button type="button" class="sync-btn">同步 Owen 紀錄</button></span>`;
 hdr.after(bar);
 bar.onclick=e=>{if(e.target.closest('.sync-btn')){runSync('manual');return;}const b=e.target.closest('button[data-book]');if(!b)return;const k=b.dataset.book;if(k===g.LedgerSession?.book)return;
  if(bookParam){const u=new URL(location.href);u.searchParams.delete('book');history.replaceState(null,'',u.pathname+u.search+location.hash);}
  if(k==='daytrade'&&!books.daytrade){LS.setItem('ledger.book','daytrade-setup');location.hash='#/more?focus=daytrade';showDaytradeSetup();return;}
  LS.setItem('ledger.book',k);try{sessionStorage.setItem('account','all');}catch{}
  location.hash='#/holdings';location.reload();};}
function applyBookChrome(){const cur=g.LedgerSession?.book||'main';document.querySelectorAll('.book-switch button[data-book]').forEach(b=>{const on=b.dataset.book===cur;b.setAttribute('aria-selected',on?'true':'false');b.classList.toggle('on',on);if(b.dataset.book==='daytrade'&&books&&!books.daytrade)b.classList.add('unset');});
 const sel=document.querySelector('#account');if(sel&&cur==='daytrade'){sel.innerHTML='<option value="all">當沖</option>';sel.value='all';sel.disabled=true;}}
function showDaytradeSetup(){const root=document.querySelector('#app');if(root&&location.hash.startsWith('#/more'))decorateMore(root).catch(()=>{});}
const intc=n=>n==null||!Number.isFinite(+n)?'—':Math.round(+n).toLocaleString('en-US');
async function daytradeSection(){if(!books)return '';
 const cur=g.LedgerSession?.book||'main';
 if(!books.daytrade){const demoNote=books.kind==='drive'||books.kind==='demo-import'?'':`<p class="muted">示範模式：按下面的按鈕會在這個分頁建立一個空白的示範當沖帳本。</p>`;
  return `<h2 id="daytrade">當沖獨立帳本</h2><div class="card"><p>當沖可以另外記在一個<b>獨立的當沖帳本</b>：自己的紀錄、庫存、現金與損益統計，和波段／長期帳本完全分開。</p>${demoNote}
  <form id="dt-create" class="grid"><label>當沖起始資金（元）<input name="capital" type="number" min="0" step="1" value="${S().DT_DEFAULT_CAPITAL}" inputmode="numeric"></label><p class="muted">預設 <b>0</b>：先不設定起始資金，建立後可以在這裡修改，或由入金紀錄補上。填了金額會在當沖帳本寫一筆「入金」作為起始資金。</p><div class="actions"><button class="primary">建立當沖帳本</button></div><p role="status" class="form-status"></p></form>
  <p class="muted">會在你的 Google Drive「拾股／當沖」資料夾建立 daytrade-journal.jsonl、daytrade-settings.json、daytrade-app-settings.json。原本的波段／長期帳本不會被修改。</p></div>`;}
 const dt=books.daytrade,snap=await dt.backend.snapshot(),l=await dt.backend.api('/api/ledger'),cap=l.all?.capital??0;
 return `<h2 id="daytrade">當沖獨立帳本</h2><div class="card"><p>狀態：<b>已建立</b>　目前顯示：<b>${esc(BOOK_LABEL[cur])}帳本</b>　當沖帳本 ${snap.loaded.entries.length} 行。</p>
  <p>當沖起始資金（本金，含之後的入金／出金）：<b>${intc(cap)}</b> 元　估計現金：<b>${intc(l.all?.cash)}</b> 元</p>
  <form id="dt-capital" class="grid"><label>修改當沖起始資金（元）<input name="capital" type="number" min="0" step="1" value="${Math.round(cap)}" inputmode="numeric"></label><p class="muted">修改時不會改舊紀錄，而是在當沖帳本追加一筆入金（增加）或出金（減少）作為差額。</p><div class="actions"><button class="primary">儲存起始資金</button></div><p role="status" class="form-status"></p></form>
  <div class="actions">${cur==='daytrade'?'<button type="button" data-book-go="main">切換到波段／長期帳本</button>':'<button type="button" class="primary" data-book-go="daytrade">切換到當沖帳本</button>'}</div>
  <p class="muted">檔案：Google Drive「拾股／當沖／daytrade-journal.jsonl」。兩個帳本各自有 Owen 收件匣、不計入清單與設定。</p></div>`;}
function bindDaytrade(root){const f=root.querySelector('#dt-create');if(f)f.onsubmit=async e=>{e.preventDefault();const st=f.querySelector('.form-status'),v=Number(f.elements.capital.value);
  if(!Number.isFinite(v)||v<0){st.textContent='起始資金請填 0 或正整數';return;}
  if(!confirm(`建立當沖獨立帳本？起始資金 ${intc(v)} 元。原本的帳本不會被修改。`))return;
  st.textContent='建立中…';try{if(books.kind==='demo'){await createDemoDaytrade(v);}else await books.createDaytrade(v);}catch(err){st.textContent=err.message;}};
 const c=root.querySelector('#dt-capital');if(c)c.onsubmit=async e=>{e.preventDefault();const st=c.querySelector('.form-status'),v=Number(c.elements.capital.value);
  if(!Number.isFinite(v)||v<0){st.textContent='起始資金請填 0 或正整數';return;}
  try{const dt=books.daytrade.backend,l=await dt.api('/api/ledger'),diff=Math.round(v)-Math.round(l.all?.capital??0);if(!diff){st.textContent='金額沒有變動';return;}
   if(!confirm(`把當沖起始資金改成 ${intc(v)} 元？會追加一筆${diff>0?'入金':'出金'} ${intc(Math.abs(diff))} 元。`))return;
   st.textContent='儲存中…';await dt.api('/api/entries',{account:'當沖',action:diff>0?'入金':'出金',executed:true,cash_amount:Math.abs(diff),note:'調整當沖起始資金'});
   st.textContent='已儲存';await g.ledgerReload();await decorateMore(root);}catch(err){st.textContent=err.message;}};
 root.querySelectorAll('[data-book-go]').forEach(b=>b.onclick=()=>{LS.setItem('ledger.book',b.dataset.bookGo);location.hash='#/holdings';location.reload();});}
async function createDemoDaytrade(v){const d=await defaults();const iso=new Date(Date.now()+28800000).toISOString().slice(0,19)+'+08:00';
 const text=v>0?JSON.stringify({schema_version:2,id:'daytrade-capital-start',datetime:iso,recorded_at:iso,account:'當沖',symbol:null,action:'入金',executed:true,cash_amount:Math.round(v),note:'當沖起始資金',source:'網站'})+'\n':'';
 const st=S().createMemoryStore({journalText:text,settings:d.settings,schema:d.schema,template:d.template,vocab:d.vocab,appSettings:{excluded:[],ledger:'daytrade'},label:'示範模式（假資料・當沖帳本）'});st.fileName='daytrade-journal.jsonl';
 books.daytrade={store:st,backend:S().createBackend({store:st,prices:S().createPriceSource('./demo/prices/',undefined,{intraday:'./demo/prices/intraday/'}),now:()=>new Date(),ledgerCheck:'daytrade'})};
 LS.setItem('ledger.book','daytrade');location.hash='#/overview';location.reload();}
// ---------- 股價更新：頻率設定、盤中自動更新、「立即更新」----------
const DEFAULT_MODE='30',COOLDOWN=60e3;
const refreshMode=snap=>{const m=snap?.d?.appSettings?.priceRefresh;return m&&m in S().REFRESH_MODES?m:DEFAULT_MODE;};
const two=n=>String(n).padStart(2,'0');
const fmtTaipei=iso=>{if(!iso)return '—';const t=new Date(Date.parse(iso)+8*3600e3);return `${t.getUTCFullYear()}/${two(t.getUTCMonth()+1)}/${two(t.getUTCDate())} ${two(t.getUTCHours())}:${two(t.getUTCMinutes())}`;};
const ymd=d=>String(d||'').replaceAll('-','/');
let lastClick=0,refreshing=null;const done=new Set();
function dataLabel(st){const a=st?.active;if(!a)return '尚無股價資料';
 if(a.kind==='intraday')return a.final?`資料：今日收盤快照 ${ymd(a.date)} ${esc(a.time||'13:30')}（延遲報價；官方收盤價約 14:40 後補上）・來源 ${esc(a.sourceName)}`:`資料：盤中快照 ${ymd(a.date)} ${esc(a.time||'')}（延遲報價，伺服器每 30 分鐘一份）・來源 ${esc(a.sourceName)}`;
 return `資料：收盤價 ${ymd(a.date)}（證交所／櫃買中心）`;}
async function refreshPrices(opt){const sess=g.LedgerSession;if(!sess)return null;if(refreshing)return refreshing;
 refreshing=(async()=>{const {backend}=sess;backend.prices.refresh(opt||{});const st=await backend.prices.status();backend.invalidate();await g.ledgerReload();return st;})();
 try{return await refreshing;}finally{refreshing=null;}}
async function priceBar(root){const sess=g.LedgerSession;if(!sess?.backend?.prices)return;const sec=root.querySelector('section');if(!sec||sec.querySelector('.pricebar'))return;
 const st=await sess.backend.prices.status();
 const bar=document.createElement('div');bar.className='pricebar';
 bar.innerHTML=`<button type="button" id="price-now">立即更新</button><div class="pb-text"><b>最後更新：${fmtTaipei(st.fetchedAt)}</b><small class="muted">${dataLabel(st)}</small><small class="pb-msg" role="status"></small></div>`;
 const h=sec.querySelector('h1');(h?h.after(bar):sec.prepend(bar));
 const btn=bar.querySelector('button');
 const tick=()=>{if(!btn.isConnected)return;if(job){btn.disabled=true;return;}const left=Math.ceil((lastClick+cooldown()-Date.now())/1000);if(left>0){btn.disabled=true;btn.textContent=`${left} 秒後可再按`;setTimeout(tick,1000);}else{btn.disabled=false;btn.textContent='立即更新';}};
 paintJob();tick();
 btn.onclick=async()=>{if(job||Date.now()<lastClick+cooldown())return;lastClick=Date.now();btn.disabled=true;
  if(relayOn()){await directRefresh();return;}
  btn.textContent='更新中…';try{await refreshPrices();}catch(e){btn.textContent='更新失敗';}};}
// ---------- 「立即更新」直接抓價（經代理觸發 GitHub Action）----------
// 代理網址（CFG.priceRelayUrl）不是密鑰；GitHub 權杖只在代理（Cloudflare）那邊。沒設定代理 → 維持「讀最新已發布的快照」。
// 代理要求 Kay 的 Google ID token（Google Identity Services 一鍵登入／登入按鈕取得，只放記憶體與這個分頁的 sessionStorage，1 小時內有效）。
const RELAY_COOLDOWN=120e3;
const fakeRelayOn=()=>demo&&new URLSearchParams(location.search).get('relay')==='fake';
const relayUrl=()=>fakeRelayOn()?'fake:':String(CFG.priceRelayUrl||'').trim().replace(/\/+$/,'');
const relayOn=()=>!!relayUrl()&&(fakeRelayOn()||!demo);
const cooldown=()=>relayOn()?RELAY_COOLDOWN:COOLDOWN;
let job=null;// {t0, stage, msg, kind}
const mmss=ms=>{const s=Math.max(0,Math.floor(ms/1000));return `${Math.floor(s/60)}:${two(s%60)}`;};
function paintJob(){for(const bar of document.querySelectorAll('.pricebar')){const b=bar.querySelector('#price-now'),m=bar.querySelector('.pb-msg');
  if(job){if(b){b.disabled=true;b.textContent=`抓價中… ${mmss(Date.now()-job.t0)}`;}if(m){m.className='pb-msg';m.textContent=job.stage||'';}}
  else{if(b){const left=Math.ceil((lastClick+cooldown()-Date.now())/1000);b.disabled=left>0;b.textContent=left>0?`${left} 秒後可再按`:'立即更新';}
   if(m&&lastMsg){m.className='pb-msg'+(lastMsg.bad?' bad':'');m.textContent=lastMsg.text;}}}}
let lastMsg=null;
const setMsg=(text,bad=false)=>{lastMsg={text,bad};paintJob();};
// --- Google ID token（給代理驗證身分；不是 Drive 權杖）---
const SS=g.sessionStorage;let idTok=null;
const jwtExp=t=>{try{return JSON.parse(atob(t.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).exp*1000;}catch{return 0;}};
function cachedIdToken(){if(!idTok){try{idTok=SS.getItem('ledger.idt');}catch{}}return idTok&&jwtExp(idTok)-Date.now()>120e3?idTok:null;}
function dropIdToken(){idTok=null;try{SS.removeItem('ledger.idt');}catch{}}
async function getIdToken(){const c=cachedIdToken();if(c)return c;await loadGis();
 return new Promise((res,rej)=>{let settled=false;const sheet=document.createElement('div');sheet.className='idt-sheet';
  sheet.innerHTML=`<div class="idt-card" role="dialog" aria-label="確認 Google 帳號"><b>確認 Google 帳號</b><p class="muted">「立即更新」會請伺服器馬上抓一次股價，需要確認是你本人（只確認身分，不會多要 Drive 權限）。</p><div id="idt-btn"></div><button type="button" id="idt-cancel">取消</button></div>`;
  const finish=(err,t)=>{if(settled)return;settled=true;sheet.remove();try{g.google.accounts.id.cancel();}catch{}err?rej(err):res(t);};
  g.google.accounts.id.initialize({client_id:clientId(),auto_select:true,use_fedcm_for_prompt:true,cancel_on_tap_outside:false,itp_support:true,
   callback:r=>{if(!r?.credential)return finish(new Error('Google 沒有回傳身分憑證'));idTok=r.credential;try{SS.setItem('ledger.idt',idTok);}catch{}finish(null,idTok);}});
  document.body.append(sheet);
  try{g.google.accounts.id.renderButton(sheet.querySelector('#idt-btn'),{type:'standard',theme:'filled_blue',size:'large',text:'continue_with',locale:'zh-TW'});}catch{}
  sheet.querySelector('#idt-cancel').onclick=()=>finish(Object.assign(new Error('已取消'),{cancel:true}));
  try{g.google.accounts.id.prompt();}catch{}});}
// --- 代理呼叫（demo 的 relay=fake：假代理，畫面測試用）---
let fakeRuns=[];
async function fakeRelay(path,method){await new Promise(r=>setTimeout(r,300));
 if(path==='/dispatch'){const last=fakeRuns.at(-1);if(last&&Date.now()-last.t0<RELAY_COOLDOWN)return {status:429,body:{error:'rate',why:'間隔',retry_after:Math.ceil((last.t0+RELAY_COOLDOWN-Date.now())/1000)}};
  const r={id:String(1000+fakeRuns.length),t0:Date.now()};fakeRuns.push(r);return {status:202,body:{ok:true,workflow:'intraday',run_id:r.id}};}
 const r=fakeRuns.find(x=>path.endsWith('='+x.id));if(!r)return {status:404,body:{error:'run'}};const el=Date.now()-r.t0;
 return {status:200,body:{run_id:r.id,workflow:'intraday',status:el<3000?'queued':el<8000?'in_progress':'completed',conclusion:el<8000?null:'success',intraday_sha:null}};}
async function relayCall(path,method='GET',retry=true){if(fakeRelayOn())return fakeRelay(path,method);
 const t=await getIdToken();let r;
 try{r=await fetch(relayUrl()+path,{method,headers:{Authorization:'Bearer '+t},cache:'no-store'});}catch{return {status:0,body:{error:'network'}};}
 let body={};try{body=await r.json();}catch{}
 if(r.status===401&&retry){dropIdToken();return relayCall(path,method,false);}
 return {status:r.status,body};}
const sleepMs=ms=>new Promise(r=>setTimeout(r,ms));
async function directRefresh(){job={t0:Date.now(),stage:'送出抓價請求…'};lastMsg=null;const timer=setInterval(paintJob,1000);paintJob();
 const end=(text,bad)=>{job=null;clearInterval(timer);lastClick=Date.now();setMsg(text,bad);const cd=setInterval(()=>{if(job||Date.now()>lastClick+cooldown()+1500)clearInterval(cd);if(!job)paintJob();},1000);};
 const fallback=async why=>{try{await refreshPrices();}catch{}end(why+'；已改讀最新已發布的快照。',true);};
 try{
  let d;try{d=await relayCall('/dispatch','POST');}catch(e){job=null;clearInterval(timer);if(e.cancel){lastClick=0;setMsg('已取消，沒有抓價。');document.querySelectorAll('.pricebar #price-now').forEach(b=>{b.disabled=false;b.textContent='立即更新';});return;}return fallback('無法確認 Google 帳號（'+e.message+'）');}
  if(d.status===429){const s=d.body.retry_after||60;try{await refreshPrices();}catch{}return end(d.body.why==='每日上限'?'今天的直接抓價次數已用完（明天再試）；已讀最新快照。':`剛抓過，${s>=60?Math.ceil(s/60)+' 分鐘':s+' 秒'}後才能再直接抓價；已讀最新快照。`,true);}
  if(d.status===403)return fallback(d.body.error==='origin'?'代理拒絕這個網址':'這個 Google 帳號沒有直接抓價的權限');
  if(d.status===503&&d.body.error==='not-configured')return fallback('代理還沒設定 GitHub 權杖');
  if(d.status===0)return fallback('連不上抓價代理');
  if(d.status!==200&&d.status!==202)return fallback('抓價代理回應錯誤（'+d.status+'）');
  const kind=d.body.workflow;const id=d.body.run_id;
  job.stage=d.body.joined?'已有一次抓價在進行，等它完成…':'已送出，等 GitHub 開始執行…';paintJob();
  if(!id){await sleepMs(90e3);await refreshPrices({bustClose:kind==='close'});return end('已請伺服器抓價（查不到執行狀態），已重新讀取。');}
  let st=null;const limit=Date.now()+9*60e3;
  while(Date.now()<limit){await sleepMs(4000);const r=await relayCall('/status?run='+encodeURIComponent(id));
   if(r.status!==200){if(r.status===429||r.status>=500||r.status===0)continue;return fallback('查詢抓價狀態失敗（'+r.status+'）');}
   st=r.body;job.stage=st.status==='queued'||st.status==='waiting'||st.status==='pending'?'排隊中（等 GitHub 分配機器）…':st.status==='in_progress'?(kind==='close'?'抓收盤價並重新部署網站中…':'抓全市場報價中（約 1 分鐘）…'):'讀取新資料…';paintJob();
   if(st.status==='completed')break;}
  if(!st||st.status!=='completed')return fallback('等了 9 分鐘還沒抓完');
  if(st.conclusion!=='success')return fallback('伺服器抓價失敗（'+(st.conclusion||'未知')+'）');
  job.stage='讀取新資料…';paintJob();
  const s2=await refreshPrices({intradaySha:st.intraday_sha||null,bustClose:kind==='close'});
  const a=s2?.active,lbl=!a?'尚無資料':a.kind==='intraday'?`${a.final?'今日收盤':'盤中'} ${ymd(a.date)} ${a.time||''}`.trim():`收盤價 ${ymd(a.date)}`;
  end(`已抓到最新價：${lbl}（共 ${mmss(Date.now()-job.t0)}）`);
 }catch(e){return fallback('直接抓價失敗（'+e.message+'）');}}
async function closedList(){const p=g.LedgerSession?.backend?.prices;if(!p)return [];const cal=await p.calendar().catch(()=>null);return S().closedDates(cal);}
// IVY-11：讀到的快照比這個時間點預期的舊（伺服器還沒寫好，或 raw.githubusercontent 約 5 分鐘 CDN 快取）→ 每 2 分鐘補讀，直到讀到新的、到下一個時間點或 20 分鐘；只在交易時段。
let staleWatch=null;
async function noteFreshness(mode,slotMin){try{const sess=g.LedgerSession;if(!sess)return;const st=await sess.backend.prices.status();const today=S().taipeiParts(new Date()).date;
 if(S().snapshotMeetsSlot(mode,slotMin,st.intraday,today)){staleWatch=null;return;}
 const slots=S().refreshSlots(mode).filter(m=>m>slotMin),next=slots.length?slots[0]:13*60+50;
 const now=Date.now();staleWatch={mode,slotMin,until:Math.min(now+S().STALE_RETRY_MAX_MS,now+(next-slotMin)*60e3),nextAt:now+S().STALE_RETRY_MS};}catch{}}
async function staleTick(force=false){if(!staleWatch)return;const now=Date.now();if(now>staleWatch.until){staleWatch=null;return;}if(!force&&now<staleWatch.nextAt)return;
 const w=staleWatch;staleWatch={...w,nextAt:now+S().STALE_RETRY_MS};await refreshPrices();await noteFreshness(w.mode,w.slotMin);}
async function priceTick(force=false){const sess=g.LedgerSession;if(!sess||document.hidden)return;const snap=await sess.backend.snapshot(),mode=refreshMode(snap);if(mode==='off'){staleWatch=null;return;}
 const due=S().dueSlot(mode,new Date(),await closedList(),done);
 if(due){done.add(due.key);staleWatch=null;await refreshPrices();await noteFreshness(mode,due.min);return;}
 await staleTick(force);}
function startPriceTimer(){if(g.__priceTimer)return;g.__priceTimer=setInterval(()=>{priceTick().catch(()=>{});},30e3);
 // 回到前景：若還在等新快照，或目前快照比最近一個時間點預期的舊，就重新讀一次
 document.addEventListener('visibilitychange',async()=>{if(document.hidden)return;try{const sess=g.LedgerSession;if(!sess)return;const snap=await sess.backend.snapshot(),mode=refreshMode(snap);if(mode==='off')return;
  if(staleWatch){await priceTick(true);return;}
  const t=S().taipeiParts(new Date()),closed=await closedList();if(!S().isTradingDay(t.date,t.dow,closed)||t.min<9*60+5||t.min>13*60+50)return;
  const past=S().refreshSlots(mode).filter(m=>m<=t.min);if(!past.length)return;const st=await sess.backend.prices.status();
  if(!S().snapshotMeetsSlot(mode,past.at(-1),st.intraday,t.date)){await refreshPrices();await noteFreshness(mode,past.at(-1));}}catch{}});}
g.LedgerPriceRefresh={refreshPrices,dataLabel,fmtTaipei};
// 未處理的 Drive 登入過期：回到登入畫面
g.addEventListener('unhandledrejection',e=>{if(e.reason?.code==='AUTH')signInScreen('登入已過期，請重新登入');});
async function seedDemoPicker(){const [j,st]=await Promise.all([fetchText('./demo/journal.ndjson'),fetchText('./demo/settings.json')]);const folder=drive.addUserFile('拾股交接','',null);drive.files.get(folder.id).folder=true;drive.addUserFile('journal-示範.jsonl',j,folder.id);drive.addUserFile('settings-示範.json',st,folder.id);}
function boot(){if(demoImport){drive=S().createMemoryDrive();if(demoPicker)return seedDemoPicker().then(()=>importScreen());return importScreen();}if(demo)return startDemo().catch(e=>screen('setup',`<div class="warning">${esc(e.message)}</div>`));if(!clientId())return setupScreen();signInScreen();}
// boot.js 與 app.js 都是 defer：等 DOMContentLoaded（所有 defer 腳本執行完）再啟動，確保 ledgerReload 已定義。
if(document.readyState==='complete')boot();else document.addEventListener('DOMContentLoaded',boot);
})(window);
