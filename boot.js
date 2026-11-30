// 拾股靜態版啟動：設定畫面（貼 OAuth 用戶端 ID）→ Google 登入 → 找 Drive 上的帳本（沒有就匯入）→ 啟動 app.js。
// 示範模式：網址加 ?demo=1，使用內建假資料，所有寫入只留在這個分頁的記憶體。
(function(g){'use strict';
g.LEDGER_STATIC=true;
const S=()=>g.LedgerStatic,CFG=g.STOCK_LEDGER_CONFIG||{};
const app=()=>document.querySelector('#app');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const LS=g.localStorage;
const demo=new URLSearchParams(location.search).has('demo');
const SCOPE='https://www.googleapis.com/auth/drive.file';
const CLIENT_RE=/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/;
const clientId=()=>CFG.googleClientId||LS.getItem('ledger.clientId')||'';
const origin=()=>location.origin;
const ready=()=>{document.body.dataset.ready='1';};
const screen=(page,html)=>{document.body.removeAttribute('data-ready');document.body.classList.add('gate');app().innerHTML=`<section data-page="${page}" class="static-screen">${html}</section>`;ready();};
const fetchJSON=async url=>{const r=await fetch(url,{cache:'no-cache'});if(!r.ok)throw new Error('讀取失敗：'+url);return r.json();};
const fetchText=async url=>{const r=await fetch(url,{cache:'no-cache'});if(!r.ok)throw new Error('讀取失敗：'+url);return r.text();};
async function defaults(){const [settings,schema,template,vocab]=await Promise.all(['settings','schema','template','vocab'].map(n=>fetchJSON(`./defaults/${n}.json`)));return {settings,schema,template,vocab};}
function start(backend,store){document.body.classList.remove('gate');g.LedgerBackend=backend;g.LedgerSession={backend,store};document.body.classList.add('static',store.kind==='demo'?'demo':'drive');
 if(store.kind==='demo'&&!document.querySelector('.demo-banner'))document.querySelector('header').insertAdjacentHTML('afterend','<div class="demo-banner">示範模式：全部是假資料，寫入只留在這個分頁，重新整理就還原。</div>');
 if(!location.hash||location.hash==='#/')location.hash='#/holdings';g.ledgerReload();}
// ---------- 示範模式 ----------
async function startDemo(){const d=await defaults(),[journalText,settings,app]=await Promise.all([fetchText('./demo/journal.ndjson'),fetchJSON('./demo/settings.json'),fetchJSON('./demo/app-settings.json')]);
 const store=S().createMemoryStore({journalText,settings,schema:d.schema,template:d.template,vocab:d.vocab,appSettings:app});
 start(S().createBackend({store,prices:S().createPriceSource('./demo/prices/'),now:()=>new Date()}),store);}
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
async function openDrive(){drive=S().createDriveClient({getToken,onAuthError:()=>{token=null;}});screen('loading','<p>正在尋找 Google Drive 上的拾股帳本…</p>');
 const {ids,duplicates}=await S().discover(drive);
 if(!ids.journal)return importScreen();
 const store=S().createDriveStore({drive,ids,defaults:await defaults()});
 start(S().createBackend({store,prices:S().createPriceSource(CFG.priceBase||'./data/prices/')}),store);
 if(duplicates.length)setTimeout(()=>alert('Drive 上有重複的拾股檔案（'+duplicates.join('、')+'），目前使用最新修改的那一份。'),50);}
function importScreen(msg=''){screen('import',`<h1>把帳本放進 Google Drive</h1><p>Drive 上還沒有拾股帳本。請選擇電腦或手機裡的檔案，App 會在你的 Drive 建立「拾股」資料夾並上傳，上傳後自動下載比對行數與 SHA-256。原始檔案不會被修改或刪除。</p>
 <form id="import-form" class="card"><label>journal.jsonl（必要）<input type="file" name="journal" accept=".jsonl,.json,.txt,application/json,text/plain" required></label>
 <label>settings.json（建議，費率與本金）<input type="file" name="settings" accept=".json"></label>
 <details><summary>其他選用檔案（沒選就用內建預設）</summary><label>schema.json<input type="file" name="schema" accept=".json"></label><label>template.json<input type="file" name="template" accept=".json"></label><label>vocab.json<input type="file" name="vocab" accept=".json"></label></details>
 <label>不計入拾股的標的（選填，每行一筆：代號 名稱）<textarea name="excluded" rows="3" placeholder="例：1234 某某股票"></textarea></label>
 <div id="import-preview" class="muted"></div><button class="primary">上傳到 Google Drive</button><p role="status" class="form-status">${esc(msg)}</p></form>
 <details><summary>沒有舊帳本？</summary><button id="blank">建立空白帳本</button></details>`);
 const form=document.querySelector('#import-form'),status=form.querySelector('.form-status');
 form.elements.journal.onchange=async()=>{const f=form.elements.journal.files[0];if(!f)return;const t=await f.text();document.querySelector('#import-preview').textContent=`${f.name}：${S().lineCount(t)} 行，SHA-256 ${await S().sha256(t)}`;};
 const run=async(journalText,files,excluded)=>{const btn=form.querySelector('button.primary');btn.disabled=true;try{const r=await S().importToDrive(drive,{journalText,files,appSettings:{excluded,updated_at:new Date().toISOString()}},{onProgress:m=>{status.textContent=m;}});
   screen('import-done',`<h1>${r.verified?'匯入完成，比對一致':'匯入完成，但比對不一致！'}</h1><table><tr><th></th><th>行數</th><th>SHA-256</th></tr><tr><td>本機檔案</td><td>${r.local.lines}</td><td><code>${r.local.sha256}</code></td></tr><tr><td>Drive 下載</td><td>${r.remote.lines}</td><td><code>${r.remote.sha256}</code></td></tr></table><p>${r.verified?'之後 Google Drive 上的這份就是正式帳本。原本的檔案請保留當備份。':'請不要繼續記帳，先截圖這個畫面回報。'}</p><button id="go" class="primary">${r.verified?'開始使用':'仍然開啟（唯讀檢查）'}</button>`);
   document.querySelector('#go').onclick=()=>openDrive();}catch(e){status.textContent=e.message;btn.disabled=false;}};
 form.onsubmit=async e=>{e.preventDefault();const f=new FormData(form),files={};for(const k of ['settings','schema','template','vocab']){const x=form.elements[k].files[0];if(x){const t=await x.text();try{JSON.parse(t);}catch{status.textContent=k+'.json 不是有效的 JSON';return;}files[k]=t;}}
  const excluded=String(f.get('excluded')||'').split('\n').map(l=>l.trim()).filter(Boolean).map(l=>{const [symbol,...rest]=l.split(/\s+/);return {symbol:symbol.toUpperCase(),name:rest.join(' ')||null,reason:'匯入時設定'};});
  run(await form.elements.journal.files[0].text(),files,excluded);};
 document.querySelector('#blank').onclick=()=>run('',{},[]);}
// ---------- 「更多」頁：靜態版專用（Drive 狀態、不計入清單、匯出、登出） ----------
async function decorateMore(root){const sess=g.LedgerSession;if(!sess)return;const {backend,store}=sess,snap=await backend.snapshot(),list=[...snap.ex.values()],status=await backend.api('/api/prices/status');
 root.innerHTML=`<section data-page="more"><h1>更多</h1>
 <h2>資料存放</h2><p>${esc(store.label)}${store.kind==='drive'?'：我的雲端硬碟／拾股／journal.jsonl（每天第一次寫入前自動備份到「拾股備份」）':''}</p><p class="muted">共 ${snap.loaded.entries.length} 行紀錄${snap.loaded.errors.length?'，壞行 '+snap.loaded.errors.length:''}。</p>
 <h2>不計入拾股的標的</h2><p class="muted">列在這裡的標的，紀錄仍保留在帳本（列表標「不計入」），但不計入庫存、已實現、股利、總損益、報酬率與帳戶總覽。</p>
 <form id="ex-form" class="card"><div id="ex-rows">${(list.length?list:[{}]).map(x=>exRow(x)).join('')}</div><div class="actions"><button type="button" id="ex-add">＋ 新增一列</button><button class="primary">儲存設定</button></div><p role="status" class="form-status"></p></form>
 <h2>收盤價</h2><p>${esc(status.source)}：${esc(status.date||'尚無資料')}${status.prevDate?'（前一交易日 '+esc(status.prevDate)+'）':''}，共 ${status.count} 檔。</p>
 <h2>匯出</h2><div class="actions"><button id="dl-jsonl">下載 journal.jsonl</button><button id="dl-csv">下載 CSV</button></div>
 ${store.kind==='drive'?'<h2>帳號</h2><div class="actions"><button id="signout">登出 Google</button></div>':'<h2>示範模式</h2><p><a class="button" href="./">離開示範模式</a></p>'}
 <p class="muted">${esc(CFG.builtAt?'版本 '+CFG.builtAt.slice(0,16).replace('T',' ')+' UTC':'')}</p></section>`;
 const form=root.querySelector('#ex-form');root.querySelector('#ex-add').onclick=()=>root.querySelector('#ex-rows').insertAdjacentHTML('beforeend',exRow({}));
 root.querySelector('#ex-rows').onclick=e=>{if(e.target.matches('[data-ex-del]'))e.target.closest('.ex-row').remove();};
 form.onsubmit=async e=>{e.preventDefault();const rows=[...form.querySelectorAll('.ex-row')].map(r=>({symbol:r.querySelector('[name=symbol]').value.trim().toUpperCase(),name:r.querySelector('[name=name]').value.trim()||null,reason:r.querySelector('[name=reason]').value.trim()||null})).filter(x=>x.symbol);
  const st=form.querySelector('.form-status');st.textContent='儲存中…';try{await backend.saveExcluded(rows);st.textContent='已儲存';await g.ledgerReload();}catch(err){st.textContent=err.message;}};
 const dl=async(kind,name,type)=>{const text=await backend.exportFile(kind),a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);};
 root.querySelector('#dl-jsonl').onclick=()=>dl('jsonl','journal.jsonl','application/x-ndjson');root.querySelector('#dl-csv').onclick=()=>dl('csv','journal.csv','text/csv');
 const so=root.querySelector('#signout');if(so)so.onclick=()=>{try{if(token)g.google?.accounts?.oauth2?.revoke(token,()=>{});}catch{}token=null;location.reload();};}
const exRow=x=>`<div class="ex-row grid"><label>代號<input name="symbol" value="${esc(x.symbol||'')}" autocomplete="off"></label><label>名稱<input name="name" value="${esc(x.name||'')}"></label><label>原因<input name="reason" value="${esc(x.reason||'')}"></label><button type="button" data-ex-del>移除</button></div>`;
g.LedgerHooks={afterRender(page,root){if(page==='more')decorateMore(root).catch(e=>{root.innerHTML=`<section data-page="more"><div class="warning">${esc(e.message)}</div></section>`;});}};
// 未處理的 Drive 登入過期：回到登入畫面
g.addEventListener('unhandledrejection',e=>{if(e.reason?.code==='AUTH')signInScreen('登入已過期，請重新登入');});
function boot(){if(demo)return startDemo().catch(e=>screen('setup',`<div class="warning">${esc(e.message)}</div>`));if(!clientId())return setupScreen();signInScreen();}
// boot.js 與 app.js 都是 defer：等 DOMContentLoaded（所有 defer 腳本執行完）再啟動，確保 ledgerReload 已定義。
if(document.readyState==='complete')boot();else document.addEventListener('DOMContentLoaded',boot);
})(window);
