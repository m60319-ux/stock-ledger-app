// 拾股靜態版啟動：設定畫面（貼 OAuth 用戶端 ID）→ Google 登入 → 找 Drive 上的帳本（沒有就匯入）→ 啟動 app.js。
// 示範模式：網址加 ?demo=1，使用內建假資料，所有寫入只留在這個分頁的記憶體。
(function(g){'use strict';
g.LEDGER_STATIC=true;
const S=()=>g.LedgerStatic,CFG=g.STOCK_LEDGER_CONFIG||{};
const app=()=>document.querySelector('#app');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const LS=g.localStorage;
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
function start(backend,store){document.body.classList.remove('gate');g.LedgerBackend=backend;g.LedgerSession={backend,store};document.body.classList.add('static',store.kind==='demo'?'demo':'drive');
 if(store.kind==='demo'&&!document.querySelector('.demo-banner'))document.querySelector('header').insertAdjacentHTML('afterend','<div class="demo-banner">示範模式：全部是假資料，寫入只留在這個分頁，重新整理就還原。</div>');
 if(!location.hash||location.hash==='#/')location.hash='#/holdings';g.ledgerReload();mergeOnStart(backend,store);}
// 啟動時合併 Owen 收件匣（冪等：同 id 不會重複寫入）；有合併、衝突或壞行時在畫面上方提示
const fmtMerge=r=>`合併 ${r.merged.length} 筆、已在帳本 ${r.already} 筆${r.duplicateImport.length?'、重複匯入略過 '+r.duplicateImport.length+' 筆':''}${r.conflicts.length?'、衝突 '+r.conflicts.length+' 筆（未合併）':''}${r.invalid.length?'、壞行 '+r.invalid.length+' 筆（未合併）':''}`;
function notice(html,warn){document.querySelector('.inbox-banner')?.remove();document.querySelector('header')?.insertAdjacentHTML('afterend',`<div class="inbox-banner${warn?' warn':''}" role="status">${html} <button type="button" class="link" onclick="this.parentNode.remove()">關閉</button></div>`);}
async function mergeOnStart(backend,store){try{await store.ensureInbox?.();const r=await backend.mergeInbox();if(!r)return;
  if(r.merged.length)await g.ledgerReload();
  if(r.merged.length||r.conflicts.length||r.invalid.length)notice(`Owen 收件匣：${esc(fmtMerge(r))}。${r.conflicts.length||r.invalid.length?'詳情在「更多」頁。':''}`,!!(r.conflicts.length||r.invalid.length));}
 catch(e){notice('Owen 收件匣合併失敗：'+esc(e.message),true);}}
// ---------- 示範模式 ----------
async function startDemo(){const d=await defaults(),[journalText,settings,app,inboxText]=await Promise.all([fetchText('./demo/journal.ndjson'),fetchJSON('./demo/settings.json'),fetchJSON('./demo/app-settings.json'),fetchText('./demo/inbox-owen.ndjson').catch(()=>null)]);
 const store=S().createMemoryStore({journalText,settings,schema:d.schema,template:d.template,vocab:d.vocab,appSettings:app,inboxText});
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
async function openDrive(){if(!demoImport)drive=S().createDriveClient({getToken,onAuthError:()=>{token=null;}});screen('loading','<p>正在尋找 Google Drive 上的拾股帳本…</p>');
 const {ids,duplicates}=await S().discover(drive);
 if(!ids.journal)return importScreen();
 const store=S().createDriveStore({drive,ids,defaults:await defaults(),storage:demoImport?null:LS});if(demoImport)store.label='示範匯入（假的 Drive，只在這個分頁）';
 start(S().createBackend({store,prices:S().createPriceSource(CFG.priceBase||'./data/prices/')}),store);
 if(duplicates.length)setTimeout(()=>alert('Drive 上有重複的拾股檔案（'+duplicates.join('、')+'），目前使用最新修改的那一份。'),50);}
// 載入 Google Picker（apis.google.com/js/api.js）
function loadPickerApi(){if(g.google?.picker)return Promise.resolve();return new Promise((res,rej)=>{const go=()=>g.gapi.load('picker',{callback:res,onerror:()=>rej(new Error('無法載入 Google 選檔元件'))});if(g.gapi)return go();const s=document.createElement('script');s.src='https://apis.google.com/js/api.js';s.async=true;s.onload=go;s.onerror=()=>rej(new Error('無法載入 Google 選檔元件，請確認網路'));document.head.append(s);});}
// 示範模式的「假選檔視窗」：列出假 Drive 裡「拾股交接」資料夾的檔案（假資料），選完走與真的 Picker 相同的讀取流程
function fakePicker(drive){return new Promise(res=>{const files=[...drive.files.values()].filter(f=>!f.appProperties.stockLedgerApp&&!f.folder);
 document.body.insertAdjacentHTML('beforeend',`<div class="fake-picker" role="dialog" aria-label="選擇檔案"><div class="fp-box"><h3>選擇要匯入的拾股檔案 <small>（示範：假的 Google Drive）</small></h3><p class="muted">我的雲端硬碟 › 拾股交接</p>${files.map(f=>`<label class="fp-row"><input type="checkbox" value="${esc(f.id)}"> 📄 ${esc(f.name)} <span class="muted">${(new TextEncoder().encode(f.text).length/1024).toFixed(1)} KB</span></label>`).join('')}<div class="actions"><button type="button" class="fp-cancel">取消</button><button type="button" class="primary fp-ok">選取</button></div></div></div>`);
 const el=document.querySelector('.fake-picker'),done=v=>{el.remove();res(v);};el.querySelector('.fp-cancel').onclick=()=>done([]);
 el.querySelector('.fp-ok').onclick=()=>done([...el.querySelectorAll('input:checked')].map(i=>{const f=drive.files.get(i.value);return {id:f.id,name:f.name};}));});}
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
 async function openPicker(){if(demoPicker)return fakePicker(drive);
  if(!CFG.googleApiKey)throw new Error('「從 Google Drive 選檔案」還在設定中（網站尚未設定 Google Picker 的 API 金鑰）。請先用下方「從這台裝置選檔案」，或等 Jason 通知設定完成。');
  await loadPickerApi();const tok=await getToken(),P=g.google.picker;
  return new Promise((res,rej)=>{const view=new P.DocsView(P.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(false).setMode(P.DocsViewMode.LIST);
   const picker=new P.PickerBuilder().setOAuthToken(tok).setDeveloperKey(CFG.googleApiKey).setAppId(String(CFG.googleAppId||(clientId().split('-')[0]))).setOrigin(location.origin).setLocale('zh-TW').setTitle('選擇要匯入的拾股檔案').addView(view).addView(new P.DocsView(P.ViewId.RECENTLY_PICKED)).enableFeature(P.Feature.MULTISELECT_ENABLED)
    .setCallback(d=>{if(d[P.Response.ACTION]===P.Action.PICKED)res((d[P.Response.DOCUMENTS]||[]).map(x=>({id:x[P.Document.ID],name:x[P.Document.NAME],mimeType:x[P.Document.MIME_TYPE]})));else if(d[P.Response.ACTION]===P.Action.CANCEL)res([]);}).build();picker.setVisible(true);});}
 const pickBtn=document.querySelector('#pick-drive');
 if(isMobile())note.innerHTML='這台看起來是手機或平板：Google 官方不支援在手機瀏覽器使用 Drive 選檔視窗，可能打不開。<b>建議用電腦瀏覽器開這個網站</b>完成這一次匯入；或改用下方「從這台裝置選檔案」。';
 if(!CFG.googleApiKey&&!demoPicker)note.textContent='「從 Google Drive 選檔案」還在設定中（網站尚未設定 Google Picker 的 API 金鑰）。目前請用下方「從這台裝置選檔案」。';
 pickBtn.onclick=async()=>{pickBtn.disabled=true;try{const docs=await openPicker();if(docs.length){note.textContent='讀取中…';await usePicked(docs);}}catch(e){note.textContent=e.message;}finally{pickBtn.disabled=false;}};
 document.querySelector('#blank').onclick=()=>run('',{},[]);}
// ---------- 「更多」頁：靜態版專用（Drive 狀態、不計入清單、匯出、登出） ----------
async function decorateMore(root){const sess=g.LedgerSession;if(!sess)return;const {backend,store}=sess,inboxId=store.ids?.[S().INBOX]||(store.loadInbox&&store.kind==='demo'?'示範':null),snap=await backend.snapshot(),list=[...snap.ex.values()],status=await backend.api('/api/prices/status');
 root.innerHTML=`<section data-page="more"><h1>更多</h1>
 <h2>資料存放</h2><p>${esc(store.label)}${store.kind==='drive'?'：我的雲端硬碟／拾股／journal.jsonl（每天第一次寫入前自動備份到「拾股備份」）':''}</p><p class="muted">共 ${snap.loaded.entries.length} 行紀錄${snap.loaded.errors.length?'，壞行 '+snap.loaded.errors.length:''}。</p>
 <h2>不計入拾股的標的</h2><p class="muted">列在這裡的標的，紀錄仍保留在帳本（列表標「不計入」），但不計入庫存、已實現、股利、總損益、報酬率與帳戶總覽。</p>
 <form id="ex-form" class="card"><div id="ex-rows">${(list.length?list:[{}]).map(x=>exRow(x)).join('')}</div><div class="actions"><button type="button" id="ex-add">＋ 新增一列</button><button class="primary">儲存設定</button></div><p role="status" class="form-status"></p></form>
 <h2>收盤價</h2><p>${esc(status.source)}：${esc(status.date||'尚無資料')}${status.prevDate?'（前一交易日 '+esc(status.prevDate)+'）':''}，共 ${status.count} 檔。</p>
 <h2>Owen 收件匣與追加檔</h2><p class="muted">Owen 只追加到 Drive「拾股／inbox-owen.jsonl」，網站每次開啟時依 id 合併進帳本（同 id 不會重複；內容不同的同 id 視為衝突、不合併）。收件匣本身網站只讀不改。</p>
 <p>${inboxId?'收件匣檔案 ID：<code>'+esc(inboxId)+'</code>':'（這個儲存體沒有收件匣）'}</p>
 <div id="merge-report">${mergeReport(backend.lastMerge)}</div>
 <div class="actions"><button id="merge-now">立即檢查收件匣</button><label class="button">匯入追加檔（.jsonl）<input type="file" id="delta-file" hidden></label></div><p role="status" class="form-status" id="merge-status"></p>
 <h2>匯出</h2><div class="actions"><button id="dl-jsonl">下載 journal.jsonl</button><button id="dl-csv">下載 CSV</button></div>
 ${store.kind==='drive'?'<h2>帳號</h2><div class="actions"><button id="signout">登出 Google</button></div>':'<h2>示範模式</h2><p><a class="button" href="./">離開示範模式</a></p>'}
 <p class="muted">${esc(CFG.builtAt?'版本 '+CFG.builtAt.slice(0,16).replace('T',' ')+' UTC':'')}</p></section>`;
 const form=root.querySelector('#ex-form');root.querySelector('#ex-add').onclick=()=>root.querySelector('#ex-rows').insertAdjacentHTML('beforeend',exRow({}));
 root.querySelector('#ex-rows').onclick=e=>{if(e.target.matches('[data-ex-del]'))e.target.closest('.ex-row').remove();};
 form.onsubmit=async e=>{e.preventDefault();const rows=[...form.querySelectorAll('.ex-row')].map(r=>({symbol:r.querySelector('[name=symbol]').value.trim().toUpperCase(),name:r.querySelector('[name=name]').value.trim()||null,reason:r.querySelector('[name=reason]').value.trim()||null})).filter(x=>x.symbol);
  const st=form.querySelector('.form-status');st.textContent='儲存中…';try{await backend.saveExcluded(rows);st.textContent='已儲存';await g.ledgerReload();}catch(err){st.textContent=err.message;}};
 const dl=async(kind,name,type)=>{const text=await backend.exportFile(kind),a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);};
 root.querySelector('#dl-jsonl').onclick=()=>dl('jsonl','journal.jsonl','application/x-ndjson');root.querySelector('#dl-csv').onclick=()=>dl('csv','journal.csv','text/csv');
 const ms=root.querySelector('#merge-status'),show=r=>{root.querySelector('#merge-report').innerHTML=mergeReport(r);};
 root.querySelector('#merge-now').onclick=async()=>{ms.textContent='檢查中…';try{const r=await backend.mergeInbox();ms.textContent=r?'完成':'沒有收件匣';if(r){show(r);if(r.merged.length)await g.ledgerReload();}}catch(e){ms.textContent=e.message;}};
 root.querySelector('#delta-file').onchange=async e=>{const f=e.target.files[0];if(!f)return;ms.textContent='合併中…';try{const {text}=S().decodeExact(new Uint8Array(await f.arrayBuffer()));const r=await backend.mergeText(text,f.name);show(r);ms.textContent='完成';if(r.merged.length)await g.ledgerReload();}catch(err){ms.textContent=err.message;}};
 const so=root.querySelector('#signout');if(so)so.onclick=()=>{try{if(token)g.google?.accounts?.oauth2?.revoke(token,()=>{});}catch{}token=null;location.reload();};}
const mergeReport=r=>!r?'<p class="muted">這次開啟尚未檢查。</p>':`<p>${esc(r.source||'')}（${esc(new Date(r.at).toLocaleString('zh-TW',{hour12:false}))}）：${esc(fmtMerge(r))}。</p>${[...r.conflicts.map(x=>`第 ${x.line} 行 ${esc(x.id)}：${esc(x.reason)}`),...r.invalid.map(x=>`第 ${x.line} 行${x.id?' '+esc(x.id):''}：${esc(x.reason)}`),...r.duplicateImport.map(x=>`第 ${x.line} 行 ${esc(x.id)}：import_key 已在帳本，略過`)].map(t=>`<div class="warning">${t}</div>`).join('')}`;
const exRow=x=>`<div class="ex-row grid"><label>代號<input name="symbol" value="${esc(x.symbol||'')}" autocomplete="off"></label><label>名稱<input name="name" value="${esc(x.name||'')}"></label><label>原因<input name="reason" value="${esc(x.reason||'')}"></label><button type="button" data-ex-del>移除</button></div>`;
g.LedgerHooks={afterRender(page,root){if(page==='more')decorateMore(root).catch(e=>{root.innerHTML=`<section data-page="more"><div class="warning">${esc(e.message)}</div></section>`;});}};
// 未處理的 Drive 登入過期：回到登入畫面
g.addEventListener('unhandledrejection',e=>{if(e.reason?.code==='AUTH')signInScreen('登入已過期，請重新登入');});
async function seedDemoPicker(){const [j,st]=await Promise.all([fetchText('./demo/journal.ndjson'),fetchText('./demo/settings.json')]);const folder=drive.addUserFile('拾股交接','',null);drive.files.get(folder.id).folder=true;drive.addUserFile('journal-示範.jsonl',j,folder.id);drive.addUserFile('settings-示範.json',st,folder.id);}
function boot(){if(demoImport){drive=S().createMemoryDrive();if(demoPicker)return seedDemoPicker().then(()=>importScreen());return importScreen();}if(demo)return startDemo().catch(e=>screen('setup',`<div class="warning">${esc(e.message)}</div>`));if(!clientId())return setupScreen();signInScreen();}
// boot.js 與 app.js 都是 defer：等 DOMContentLoaded（所有 defer 腳本執行完）再啟動，確保 ledgerReload 已定義。
if(document.readyState==='complete')boot();else document.addEventListener('DOMContentLoaded',boot);
})(window);
