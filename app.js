'use strict';
const app = document.querySelector('#app');
const disclaimer = '僅供記帳與回顧，不構成投資建議';
const routes = ['#/overview', '#/new', '#/holdings', '#/stock/', '#/history', '#/analysis', '#/reconcile', '#/more', '#/realized', '#/dividends'];
const state = {account: sessionStorage.getItem('account') || 'all', status: {}, entries: [], raw: [], ledger: {}, gross: false};
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const enc = encodeURIComponent;
// 名稱優先：日誌 > 券商匯出檔 > TWSE/TPEx 快取。畫面上一律只顯示名稱、不顯示代號（Kay 2026-11-30）；完全查無名稱時才退回代號。
const nameOf = (symbol, fallback) => state.status.names?.[symbol] || fallback || '';
const sym = (symbol, fallback) => `<span class="sym-name">${escape(nameOf(symbol, fallback) || symbol || '')}</span>`;
const symText = (symbol, fallback) => nameOf(symbol, fallback) || symbol || '';
// 記一筆：代號正規化與推斷（與 src/autofill.js 對齊；帳戶／單位依帳本，名稱／市場優先 status 快取）。
const normalizeSymbol = raw => String(raw ?? '').trim().toUpperCase();
const isCompleteSymbol = symbol => /^[0-9A-Z]{4,6}$/.test(symbol);
const inferSecurityType = symbol => !symbol ? null : String(symbol).startsWith('00') ? 'ETF' : /^\d{4}$/.test(symbol) ? '股票' : null;
const inferAccount = symbol => {
  const pos = [...new Set((state.ledger.positions || []).filter(p => p.symbol === symbol && p.Q > 0).map(p => p.account).filter(Boolean))];
  if (pos.length === 1) return pos[0];
  const acts = new Set(['買','賣','現金股利','股票股利','分割','減資']);
  const from = [...new Set((state.entries || []).filter(e => e.symbol === symbol && e.account && acts.has(e.action)).map(e => e.account))];
  if (from.length === 1) return from[0];
  if (String(symbol).startsWith('00')) return 'ETF';
  if (/^\d{4}$/.test(symbol)) return '富邦';
  return null;
};
const inferUnit = symbol => {
  const trades = (state.entries || []).filter(e => e.symbol === symbol && ['買','賣'].includes(e.action) && e.unit).sort((a, b) => String(a.datetime).localeCompare(String(b.datetime)));
  return trades.at(-1)?.unit || null;
};
const holdingHint = symbol => {
  const hits = (state.ledger.positions || []).filter(p => p.symbol === symbol && p.Q > 0);
  if (!hits.length) return '';
  return '目前持股：' + hits.map(p => `${p.account} ${money(p.Q)} 股`).join('、');
};
const modelLabel = m => ({legacy_export_5pct:'匯出檔 5 折（舊紀錄）', statement_full_with_rebate:'對帳單全額−月折讓'})[m] || m;
const money = n => n == null ? '—' : Number(n).toLocaleString('zh-TW', {maximumFractionDigits:2});
const percent = n => n == null ? '—' : `${money(n * 100)}%`;
const signed = (n, rate = false) => `<span class="${n > 0 ? 'up' : n < 0 ? 'down' : ''}">${rate ? percent(n) : money(n)}</span>`;
const json = obj => `<pre>${escape(JSON.stringify(obj, null, 2))}</pre>`;
const empty = text => `<div class="placeholder">${escape(text)}</div>`;
const card = (title, text) => `<article class="card"><h3>${escape(title)}</h3>${text}</article>`;
const cardH = (titleHtml, text) => `<article class="card"><h3>${titleHtml}</h3>${text}</article>`;
const link = (route, text) => `<a class="button" href="${escape(route)}">${escape(text)}</a>`;
const filtered = rows => rows.filter(e => state.account === 'all' || e.account === state.account);
// 不計入清單的紀錄：紀錄列表照常顯示（標「不計入」），其他統計一律排除。
const counted = rows => rows.filter(e => !e._excluded);
const isRegularPlan = e => e.regular_plan === true || (e.regular_plan === undefined && e.account === 'ETF' && e.trade_type === '零股' && e.commission === 1 && e.source === '匯入:券商庫存明細' && e.action === '買');
const now = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0,16);
async function api(path, data) {
  // 遠端記帳模式：每個寫入都帶 X-CSRF-Token（登入後由 /api/status 取得，只存在記憶體）。
  // 靜態版（GitHub Pages）：沒有伺服器，改由瀏覽器內的 LedgerBackend（Google Drive 或示範資料）處理同一組 API。
  if (window.LedgerBackend) return window.LedgerBackend.api(path, data);
  const headers = {'Content-Type':'application/json'};
  if (state.status?.csrfToken) headers['X-CSRF-Token'] = state.status.csrfToken;
  const response = await fetch(path, data === undefined ? {} : {method:'POST', headers, body:JSON.stringify(data)});
  if (response.status === 401) { location.href = '/login'; throw Error('需要重新登入'); }
  const result = await response.json();
  // iCloud 斷線／登入過期：伺服器拒絕寫入（503 ICLOUD_*），先跳出重新登入視窗。
  if (!response.ok && String(result.code || '').startsWith('ICLOUD_') && result.storage) storageUpdate(result.storage, true);
  if (!response.ok) throw Error(result.error || '讀取失敗，請稍後再試');
  return result;
}
function table(headers, rows) {
  return rows.length ? `<div class="scroll"><table class="responsive"><thead><tr>${headers.map(h=>`<th>${escape(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map((v,i)=>`<td data-label="${escape(headers[i])}">${v}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : empty('目前沒有紀錄');
}
// 富邦與 ETF 是同一個富邦證券帳戶的兩個庫存分類、共用一個交割帳戶：現金與本金只算合併數字，負現金警示也只看合併。
const isDayBook = () => window.LedgerSession?.book === 'daytrade';
const groupNote = () => state.ledger.cashGroup ? `<p class="muted info-line">富邦與 ETF 是同一個富邦證券帳戶的兩個庫存分類，共用一個交割帳戶；現金只算合併數字。</p>` : '';
function warning(a) {
  return a?.cashWarning ? `<div class="warning" role="alert"><strong>${escape(state.ledger.cashGroup?.label || '合併帳戶')}：合併現金為負，可能有入金未記錄</strong><p>可能缺少入金日期、股利或更早交易；請以券商交割戶餘額為準。</p></div>` : '';
}
const metrics = rows => `<div class="grid">${rows.map(([k,v])=>card(k,`<div class="metric">${v}</div>`)).join('')}</div>`;
const unrealLabel = () => '未實現（'+(state.gross?'未扣費稅':'扣費稅')+'）';
function summary(a) {
  if (!a) return empty('此帳戶尚無記帳資料');
  const tail = (a.capitalDateUnknown ? empty('入金日期未知（佔位）') : '') + (a.missingPrices?.length ? empty('部分持股缺少價格，市值與報酬尚不完整：'+a.missingPrices.map(x=>symText(x)).join('、')) : '');
  if (a.combined) return `<h2>${escape(a.account)}（庫存分類）</h2>` + groupNote() + metrics([['持有成本',money(a.cost)],['市值',money(a.marketValue)],[unrealLabel(),signed(state.gross?a.unrealizedGross:a.unrealized)],['已實現',signed(a.realized)],['股利',money(a.dividends)],['費用',money(a.totalFees)],['總報酬',signed(a.totalReturn)],['報酬率（僅供參考）',signed(a.returnRate,true)]]) + tail;
  return `<h2>${escape(state.ledger.cashGroup?.label || '全部帳戶')}</h2>` + warning(a) + metrics([['本金',money(a.capital)],['估計現金',money(a.cash)],['市值',money(a.marketValue)],['總資產',money(a.totalAssets)],['總報酬',signed(a.totalReturn)],['總報酬率',signed(a.returnRate,true)],['已實現',signed(a.realized)],[unrealLabel(),signed(state.gross?a.unrealizedGross:a.unrealized)],['股利',money(a.dividends)],['費用',money(a.totalFees)],['資金使用率',percent(a.utilization)]]) + tail;
}
function entryCard(e, controls = true) {
  return `<div class="entry${e._excluded?' excluded':''}" data-entry="${escape(e.id)}">` + cardH(`${escape(e.datetime?.slice(0,16).replace('T',' '))} · ${escape(e.action)} ${sym(e.symbol, e.name)}${e._excluded?' <span class="pill excluded-tag" title="列在不計入清單（config/excluded.json），不計入任何帳務">不計入</span>':''}`, `<p>${escape(e.account)} · ${e.executed?'已成交／執行':'未成交'}${isRegularPlan(e)?' · 定期定額（不需補理由）':''}</p><p>${escape(e.reason || '尚未填寫理由')}</p><p class="muted">${escape(e.emotion || '情緒未填')} · 信心 ${escape(e.confidence ?? '未填')} · ${escape((e.tags||[]).join('、'))}</p>${e.expectation?`<p>預期：${escape(e.expectation)}</p>`:''}${e.reviews?.length?`<details><summary>事後檢討 ${e.reviews.length} 筆</summary>${e.reviews.map(r=>json(r.outcome)).join('')}</details>`:''}${controls?`<div class="actions entry-actions"><button class="primary" data-edit="${escape(e.id)}">編輯</button><button data-void="${escape(e.id)}">作廢</button><button data-review="${escape(e.id)}">寫檢討</button>${link('#/new?amend='+enc(e.id),'完整更正表單')}</div><details><summary>更正歷史${(e._history||[]).length>1?`（已更正 ${(e._history.length-1)} 次）`:''}</summary>${json(state.raw.filter(r=>(e._history||[e.id]).includes(r.id)))}</details>`:''}`) + '</div>';
}
// 卡片上的「編輯」：就地補填或修改理由、情緒、信心、日期、價格、數量等；儲存＝追加一筆 corrects 紀錄（不改寫舊行）。定期定額也可編輯（理由非必填）。
const EDIT_NUMS = ['price','quantity','commission','tax','cash_amount','dividend_per_share','shares_change'];
function editForm(e){
 const v=state.status.vocab||{},emotions=['',...(v.emotions||[]),...(e.emotion&&!(v.emotions||[]).includes(e.emotion)?[e.emotion]:[])],trade=['買','賣'].includes(e.action);
 const cash=['入金','出金','現金股利','股票股利','分割','減資','其他調整'].includes(e.action);
 return `<form class="inline-edit" novalidate><h3>編輯紀錄</h3><p class="muted">儲存會追加一筆更正紀錄，原紀錄保留在「更正歷史」。${isRegularPlan(e)?'定期定額：理由可留空。':''}</p>
 <div class="edit-grid">${field('datetime','日期時間（台北）','datetime-local',e.datetime?.slice(0,16))}
 ${trade||e.price!=null?field('price','價格','number',e.price):''}${trade||e.quantity!=null?field('quantity','數量','number',e.quantity)+select('unit','單位',['股','張'],e.unit||'股'):''}
 ${trade?field('commission','手續費（改價量時留原值＝重新推算）','number',e.commission)+field('tax','證交稅','number',e.tax):''}
 ${cash||e.cash_amount!=null?field('cash_amount','實收／入出金金額','number',e.cash_amount):''}${e.action==='現金股利'||e.dividend_per_share!=null?field('dividend_per_share','每股股利','number',e.dividend_per_share):''}${['股票股利','分割','減資','其他調整'].includes(e.action)||e.shares_change!=null?field('shares_change','股數增減','number',e.shares_change):''}
 ${select('emotion','情緒',emotions,e.emotion||'')}${select('confidence','信心（1–5）',['','1','2','3','4','5'],e.confidence==null?'':String(e.confidence))}</div>
 <label class="check"><input type="checkbox" name="executed" ${e.executed?'checked':''}> 已成交／已執行</label>
 <label>理由<textarea name="reason" rows="3">${escape(e.reason)}</textarea></label>
 <details class="edit-tags"><summary>標籤（已選 ${(e.tags||[]).length}）</summary><div class="actions">${[...new Set([...(v.tags||[]),...(e.tags||[])])].map(t=>`<label class="pill"><input type="checkbox" name="tags" value="${escape(t)}" ${(e.tags||[]).includes(t)?'checked':''}> ${escape(t)}</label>`).join('')}</div></details>
 <label>備註<textarea name="note" rows="2">${escape(e.note)}</textarea></label>
 <div class="actions edit-buttons"><button class="primary" type="submit">儲存更正</button><button type="button" data-cancel>取消</button><button type="button" class="danger" data-void-start>作廢這筆…</button></div>
 <div class="void-confirm" hidden><label>作廢原因（必填）<textarea name="void_reason" rows="2"></textarea></label><p class="warning">作廢後這筆不再計入帳務，但原紀錄與更正歷史都會保留。確定要作廢嗎？</p><div class="actions edit-buttons"><button type="button" class="danger" data-void-confirm>確認作廢</button><button type="button" data-void-cancel>不要作廢</button></div></div>
 <p role="status" class="form-status"></p></form>`;
}
// 只送出有變動的欄位；價量改了但費稅沒手動改 → 清空費稅金額，讓伺服器依設定重新推算。
function editPayload(e,form){
 const f=new FormData(form),out={},num=k=>{const x=f.get(k);return x===''||x==null?null:Number(x);};
 const dt=String(f.get('datetime')||'');if(dt&&dt!==e.datetime?.slice(0,16))out.datetime=dt+':00+08:00';
 for(const k of EDIT_NUMS)if(form.elements[k]){const x=num(k);if(x!==(e[k]??null)){if(x!=null&&!Number.isFinite(x))throw Error('數字格式錯誤：'+k);out[k]=x;}}
 if(form.elements.unit&&f.get('unit')!==(e.unit||'股'))out.unit=f.get('unit');
 for(const k of ['reason','note','emotion'])if(String(f.get(k)??'')!==String(e[k]??''))out[k]=String(f.get(k)??'');
 const conf=f.get('confidence')?Number(f.get('confidence')):null;if(conf!==(e.confidence??null))out.confidence=conf;
 const executed=f.has('executed');if(executed!==!!e.executed)out.executed=executed;
 const tags=f.getAll('tags');if(JSON.stringify([...tags].sort())!==JSON.stringify([...(e.tags||[])].sort()))out.tags=tags;
 if(['買','賣'].includes(e.action)&&['price','quantity','unit'].some(k=>k in out)&&!('commission' in out)&&!('tax' in out))Object.assign(out,{gross_amount:null,commission:null,tax:null,net_amount:null,fee_rebate:null});
 const ex=out.executed??e.executed,price=out.price!==undefined?out.price:e.price,qty=out.quantity!==undefined?out.quantity:e.quantity;
 if(['買','賣'].includes(e.action)&&ex&&!(price>0&&qty>0))throw Error('已成交的買賣需要正的價格與數量');
 return out;
}
function openEdit(id){
 const e=state.entries.find(x=>x.id===id);const host=app.querySelector(`[data-entry="${CSS.escape(id)}"]`);if(!e||!host||host.querySelector('.inline-edit'))return;
 host.querySelector('.card').insertAdjacentHTML('beforeend',editForm(e));const form=host.querySelector('.inline-edit'),status=form.querySelector('.form-status'),box=form.querySelector('.void-confirm');
 form.scrollIntoView({block:'start',behavior:'smooth'});
 const busy=on=>form.querySelectorAll('button').forEach(b=>b.disabled=on);
 const done=async msg=>{await load();const again=[...app.querySelectorAll('[data-entry]')].find(x=>{const r=state.entries.find(y=>y.id===x.dataset.entry);return r&&r._history.includes(id);});const note=`<p class="saved" role="status">${escape(msg)}</p>`;if(again){again.scrollIntoView({block:'center'});again.querySelector('.card').insertAdjacentHTML('afterbegin',note);}else app.querySelector('section')?.insertAdjacentHTML('afterbegin',note);};
 form.querySelector('[data-cancel]').onclick=()=>form.remove();
 form.querySelector('[data-void-start]').onclick=()=>{box.hidden=false;box.querySelector('textarea').focus();};
 form.querySelector('[data-void-cancel]').onclick=()=>{box.hidden=true;};
 form.querySelector('[data-void-confirm]').onclick=async()=>{const reason=box.querySelector('textarea').value.trim();if(!reason){status.textContent='請填寫作廢原因';return;}busy(true);markBusy(form.querySelector('[data-void-confirm]'),true,'刪除中…');try{await api(`/api/entries/${enc(id)}/void`,{reason});await done('已作廢（原紀錄保留在更正歷史）');}catch(err){status.textContent=err.message;busy(false);markBusy(form.querySelector('[data-void-confirm]'),false);markBusy(form.querySelector('button[type=submit]'),false);}};
 form.onsubmit=async event=>{event.preventDefault();let payload;try{payload=editPayload(e,form);}catch(err){status.textContent=err.message;return;}if(!Object.keys(payload).length){status.textContent='沒有變更';return;}busy(true);markBusy(form.querySelector('button[type=submit]'),true,'儲存中…');status.textContent='儲存中…';try{await api(`/api/entries/${enc(id)}/amend`,payload);await done('已儲存更正');}catch(err){status.textContent=err.message;busy(false);markBusy(form.querySelector('[data-void-confirm]'),false);markBusy(form.querySelector('button[type=submit]'),false);}};
}
// ---------- 手機 App 風格：帳戶總覽／庫存／實現／股利（Kay 2026-11-30） ----------
// 台灣慣例：賺錢紅、虧損綠（.up／.down）。所有數字都來自 /api/ledger 與 journal；沒有資料來源的欄位顯示「—」並註明原因。
const sum = (rows, fn) => rows.reduce((n, x) => n + (fn(x) ?? 0), 0);
const annualize = (rate, days) => rate == null || !(days >= 1) || 1 + rate <= 0 ? null : Math.pow(1 + rate, 365 / days) - 1;
const tone = n => n > 0 ? 'up' : n < 0 ? 'down' : '';
const pct = n => n == null ? '—' : `${(n * 100).toLocaleString('zh-TW', {minimumFractionDigits:2, maximumFractionDigits:2})}%`;
const int = n => n == null ? '—' : Math.round(Number(n)).toLocaleString('zh-TW');
const priceFmt = n => n == null ? '—' : Number(n).toLocaleString('zh-TW', {minimumFractionDigits:2, maximumFractionDigits:2});
const sInt = n => `<span class="${tone(n)}">${int(n)}</span>`;
const sPct = n => `<span class="${n == null ? 'na' : tone(n)}">${pct(n)}</span>`;
const na = note => `<span class="na" title="${escape(note)}">—</span>`;
const tile = (label, value, sub = '') => `<div class="tile"><span class="tl">${label}</span><span class="tv">${value}</span>${sub ? `<span class="ts">${sub}</span>` : ''}</div>`;
const NOTE = {
  cash: '富邦與 ETF 是同一個富邦證券帳戶的兩個庫存分類、共用交割戶，拾股沒有分開記錄各分類的現金',
  annual: '入金日期未知（settings.initial_capital_date 未填），無法換算年化',
  today: '價格來源沒有前一個收盤價（例如券商匯出檔），無法計算漲跌'
};
// 入金期間：所有入金都有確定日期時，從第一筆入金起算；否則年化顯示「—」。
function capitalDays(accounts) {
  const l = state.ledger, list = accounts.map(a => a === 'all' ? l.all : l.accounts[a]).filter(Boolean);
  if (!list.length || list.some(a => a.capitalDateUnknown)) return null;
  const first = counted(filtered(state.entries)).filter(e => e.action === '入金' && e.executed && (accounts.includes('all') || accounts.includes(e.account))).map(e => Date.parse(e.datetime)).filter(Number.isFinite).sort((a, b) => a - b)[0];
  return first ? (Date.now() - first) / 86400000 : null;
}
function rateTile(label, rate, days, note) {
  const ann = annualize(rate, days);
  return tile(label, `${ann == null ? na(NOTE.annual) : sPct(ann)}<span class="slash">／</span>${sPct(rate)}`, note || '');
}
// 缺價只列目前庫存 > 0 的標的；庫存為負（賣出超過已記錄買進）另外提醒補登。
const missingHeld = a => (a.missingPrices || []).filter(x => (state.ledger.positions || []).some(p => p.symbol === x && p.Q > 0 && (a.account === 'all' || p.account === a.account)));
function negativeWarning() {
  const neg = filtered(state.ledger.positions || []).filter(p => p.Q < 0);
  // 沒有買進紀錄的賣出以成本 0 計入已實現，會讓已實現／總損益／報酬率偏高；把金額寫清楚。
  const zero = p => sum((state.ledger.realized || []).filter(r => r.account === p.account && r.symbol === p.symbol && !r.closed_lot && !r.cost), r => r.pnl);
  // 靜態版（Drive）：可一鍵把這檔加入不計入清單（先確認）
  const canEx = !!window.LedgerSession?.backend?.saveExcluded && !state.status?.readonly;
  return neg.length ? `<div class="warning" role="alert">${neg.map(p => `<p>${escape(symText(p.symbol, p.name))}（${escape(p.account)}）庫存為 ${int(p.Q)} 股：賣出超過已記錄的買進，未列入庫存，請補登買進紀錄${canEx ? '，或若這檔本來就不該算進拾股，把它加入不計入清單' : ''}。${zero(p) ? `目前這些賣出以成本 0 計算，已實現與總損益因此多算約 ${int(zero(p))}。` : ''}</p>${canEx ? `<button type="button" class="primary" data-exclude="${escape(p.symbol)}" data-exname="${escape(symText(p.symbol, p.name))}">加入不計入</button>` : ''}`).join('')}</div>` : '';
}
const sharedCash = () => { const all = state.ledger.all; return all ? `${sInt(all.cash)} <small class="shared-tag">帳戶共用</small>` : na(NOTE.cash); };
const sharedVal = k => { const all = state.ledger.all; if (!all) return na(NOTE.cash); const v = k === 'net' ? all.cash + all.cost + all.unrealized : all[k]; return `${int(v)} <small class="shared-tag">帳戶共用</small>`; };
function accountBlock(title, a, {combined, note}) {
  if (!a) return `<section class="acct-block"><h2>${escape(title)}</h2>${empty('此分類尚無資料')}</section>`;
  const days = capitalDays(combined ? ['all'] : [a.account]);
  const stock = (a.realized ?? 0) + (a.unrealized ?? 0), cap = a.capital || null;
  const cash = combined ? a.cash : null, netValue = combined ? a.cash + a.cost + a.unrealized : null;
  const cells = [
    tile('投資總額', int(a.capital)),
    tile('帳戶餘額（％）', combined ? `${sInt(cash)} <small>(${pct(cap ? cash / cap : null)})</small>` : sharedCash(), combined ? '估計：本金＋買賣與股利現金流' : '整個帳戶共用，不分開記'),
    tile('股票市值', int(a.marketValue), missingHeld(a).length ? '缺價：' + escape(missingHeld(a).map(x => symText(x)).join('、')) : ''),
    tile('帳戶現值', combined ? int(a.totalAssets) : sharedVal('totalAssets'), combined ? '餘額＋股票市值' : '整個帳戶'),
    tile('股息', int(a.dividends)),
    tile('帳戶淨值（％）', combined ? `${int(netValue)} <small>(${pct(cap ? netValue / cap : null)})</small>` : sharedVal('net'), combined ? '現值扣預估賣出費稅' : '整個帳戶'),
    tile('股票損益', sInt(stock), '已實現＋未實現'),
    rateTile('年化／報酬率', cap ? stock / cap : null, days),
    tile('總損益（含息）', sInt(a.totalReturn)),
    rateTile('年化／報酬率（含息）', cap ? a.totalReturn / cap : null, days)
  ];
  return `<section class="acct-block"><h2>${escape(title)}${note ? ` <small>${escape(note)}</small>` : ''}</h2><div class="tiles two">${cells.join('')}</div></section>`;
}
// 現金卡（IVY-6）：手機與桌機都在最上方明顯顯示估計現金。分類（ETF／富邦）只是同一個券商帳戶的庫存分類，
// 所以選了單一分類時顯示整個帳戶的現金，並註明是共用的帳戶現金，不再只顯示「—」。
function cashCard(scope) {
  const l = state.ledger, all = l.all; if (!all) return '';
  const acct = scope && scope !== 'all' ? scope : null, member = acct && l.accounts[acct]?.combined;
  const label = l.cashGroup?.label || (isDayBook() ? '當沖帳本' : '全部帳戶');
  const cash = all.cash, cap = all.capital;
  const note = member ? `${escape(acct)} 只是「${escape(label)}」的庫存分類，現金不分開記；這裡顯示整個帳戶的現金。`
    : isDayBook() ? '當沖帳本自己的現金：起始資金＋入出金＋買賣現金流，與波段／長期帳本分開。'
    : '估計：本金＋買賣與股利現金流' + (l.cashGroup ? `（${escape(label)}）` : '');
  return `<div class="cash-card" role="group" aria-label="現金餘額"><div class="cc-main"><span class="cc-label">現金餘額${member ? '（整個帳戶）' : ''}</span><span class="cc-value ${cash < 0 ? 'neg' : ''}">${int(cash)}</span></div>
   <div class="cc-side"><span>帳戶現值 <b>${int(all.totalAssets)}</b></span>${cap ? `<span>占本金 <b>${pct(cash / cap)}</b></span>` : ''}</div><small class="cc-note">${note}</small></div>`;
}
async function overview() {
  const l = state.ledger, all = l.all, days = capitalDays(['all']);
  const order = ['ETF', '富邦', ...Object.keys(l.accounts).filter(a => !['ETF', '富邦'].includes(a))].filter(a => l.accounts[a]);
  const todo = counted(filtered(state.entries)).filter(e => e.executed && ['買','賣'].includes(e.action) && !e.reason?.trim() && !isRegularPlan(e)).length;
  const selAcct = state.account;
  app.innerHTML = `<section data-page="overview"><h1 class="sr-only">帳戶總覽</h1>
  ${cashCard(selAcct)}
  <div class="hero tiles three">${tile('投資總額', int(all.capital))}${tile('總損益', sInt(all.totalReturn), '含息')}${rateTile('年化／報酬率', all.capital ? all.totalReturn / all.capital : null, days, '含息')}</div>
  ${warning(all)}${negativeWarning()}
  ${accountBlock('合計', all, {combined: true, note: state.ledger.cashGroup ? '同一富邦證券帳戶' : ''})}
  ${(isDayBook() && order.length <= 1 ? [] : order).map(a => accountBlock(a, l.accounts[a], {combined: false, note: '庫存分類 · 報酬率僅供參考'})).join('')}
  <div class="notes"><p>各分類的帳戶餘額／現值／淨值標「帳戶共用」：${escape(NOTE.cash)}，所以顯示整個帳戶的數字。${days == null ? '「—」表示沒有可靠資料：年化（' + escape(NOTE.annual) + '）。' : ''}</p><p>投資總額＝本金（settings：合計 ${int(all.capital)}，ETF／富邦是 Kay 的劃分）。股票損益＝已實現＋未實現（未實現扣預估賣出手續費與證交稅）；總損益＝股票損益＋股息。</p></div>
  <h2>待辦與對帳</h2><div class="actions">${link('#/history?missing=1', '待補理由 ' + todo)}${link('#/history?pending=1', '待檢討（依 T+20 結果）')}${state.status?.static ? '' : link('#/reconcile', '● 查看對帳狀態')}</div>${state.status?.static ? '' : '<div id="overview-check" class="muted">正在讀取對帳狀態…</div>'}
  <details><summary>價格日期與來源</summary>${priceInfo()}</details></section>`;
  const [report, analysisResult] = await Promise.all([state.status?.static ? {checks: {}} : api('/api/reconcile'), api('/api/analysis?account=' + enc(state.account))]);
  const pendingLink = app.querySelector('a[href="#/history?pending=1"]');
  if (pendingLink) pendingLink.textContent = '待檢討 ' + analysisResult.patterns.pendingReviews.length;
  const target = document.querySelector('#overview-check');
  if (target) target.innerHTML = Object.entries(report.checks).map(([k, v]) => `<a class="pill ${escape(v.status)}" href="#/reconcile">● ${escape(k)} ${statusLabel(v.status)}</a>`).join('');
}
function priceInfo(){return filtered(state.ledger.positions).filter(p=>p.Q>0).map(p=>`<p class="price-line">${sym(p.symbol,p.name)} <small>${escape(p.account)}</small>：<span class="muted">${escape(p.priceDate || '日期未知')} · ${escape(p.priceSource || '尚無價格來源')}</span></p>`).join('')||empty('尚無持股價格');}
function holdings(){
  const ps = filtered(state.ledger.positions).filter(p => p.Q > 0).sort((a, b) => (b.marketValue ?? -1) - (a.marketValue ?? -1));
  const priced = ps.filter(p => p.marketValue != null), mv = sum(priced, p => p.marketValue), cost = sum(ps, p => p.C), pricedCost = sum(priced, p => p.C);
  const unreal = sum(priced, p => p.unrealized), rate = pricedCost ? unreal / pricedCost : null;
  const days = pricedCost ? sum(priced, p => p.C * (p.holdDays ?? 0)) / pricedCost : null;
  const withDay = priced.filter(p => p.dayPnl != null), dayPnl = withDay.length ? sum(withDay, p => p.dayPnl) : null;
  const dayBase = sum(withDay, p => p.marketValue) - (dayPnl ?? 0), dayRate = dayPnl != null && dayBase ? dayPnl / dayBase : null;
  const dates = priced.map(p => p.priceDate).filter(Boolean).sort(), latest = dates.at(-1), oldest = dates[0];
  const sources = [...new Set(priced.map(p => p.priceSource).filter(Boolean))].map(s => ({TWSE:'證交所收盤', TPEX:'櫃買收盤'})[s] || s).join('、');
  const missing = ps.filter(p => p.marketValue == null);
  const summary = `<div class="hero tiles three">
    ${tile('持有成本', int(cost))}${tile('庫存損益', sInt(unreal), '損益試算・扣預估費稅')}${tile('年化／報酬率', `${sPct(annualize(rate, days))}<span class="slash">／</span>${sPct(rate)}`)}
    ${tile('今日損益', dayPnl == null ? na(NOTE.today) : sInt(dayPnl), withDay.length && withDay.length < priced.length ? `${withDay.length}/${priced.length} 檔有前收` : '')}${tile('股價更新時間', latest ? escape(latest.slice(5).replace('-', '/')) : '—', escape(sources ? sources + (oldest && oldest !== latest ? `・最舊 ${oldest.slice(5).replace('-', '/')}` : '') : '尚無價格'))}${tile('今日報酬率', dayRate == null ? na(NOTE.today) : sPct(dayRate))}</div>`;
  const cardOf = p => {
    const share = mv && p.marketValue != null ? p.marketValue / mv : null, ch = p.change;
    return `<a class="hcard" href="#/stock/${enc(p.account)}/${enc(p.symbol)}">
      <div class="hhead"><span class="hname">${sym(p.symbol, p.name)}${state.account === 'all' ? `<small class="tag">${escape(p.account)}</small>` : ''}</span><span class="hprice ${tone(ch)}">${priceFmt(p.price)}</span><span class="hchg ${tone(ch)}">${ch == null ? '<span class="na">—</span>' : `${ch > 0 ? '▲' : ch < 0 ? '▼' : ''}${priceFmt(Math.abs(ch))}（${pct(Math.abs(p.changePct))}）`}</span><span class="havg"><span class="hl">成本均價</span> <b>${p.Q ? priceFmt(p.average) : '—'}</b></span></div>
      <div class="hgrid"><span class="hl">庫存／市值（占比）</span><span class="hl">損益試算</span><span class="hl">年化／報酬率</span>
      <span class="hv">${int(p.Q)} 股<br>${int(p.marketValue)} <small>(${pct(share)})</small></span><span class="hv big">${p.unrealized == null ? '<span class="na">—</span>' : sInt(p.unrealized)}</span><span class="hv">${sPct(p.annualized)}<br>${sPct(p.returnRate)}</span></div></a>`;
  };
  app.innerHTML = `<section data-page="holdings"><h1 class="sr-only">庫存</h1>${cashCard(state.account)}${summary}${negativeWarning()}
  ${missing.length ? empty('缺少價格，未計入市值與損益：' + missing.map(p => symText(p.symbol, p.name)).join('、')) : ''}
  <div class="hlist">${ps.map(cardOf).join('') || empty('尚無持股')}</div>
  <div class="notes"><p>現價取「盤中快照」（交易日 09:00–13:30 每 30 分鐘一份，鉅亨網延遲報價，證交所備援）與「最近收盤價」（證交所／櫃買中心公開資料）中較新的一份，非即時報價；漲跌與今日損益＝現價 − 前一個收盤。</p><p>損益試算＝市值 − 預估賣出手續費與證交稅 − 持有成本（移動平均，含買進手續費）。年化以成本加權平均持有天數換算，持有越短波動越大。占比＝占目前列出持股的市值比例。</p></div></section>`;
}
// 已實現（IVY-7）：預設依股票分組，一檔一張卡（名稱為主），顯示該股已實現損益合計、報酬率、筆數；
// 排序預設「最近賣出日期」新到舊，可改「損益絕對值」大到小。點一檔進入該股明細（#/realized/<帳戶>/<代號>），列出每一筆已實現交易（與舊版相同的每筆內容）。
// 整體合計不變；年度篩選取代舊版的年度分段標題；頂部帳戶（分類）篩選照舊。
const rzState = {sort: 'recent', year: 'all'};
function rzGroups(rows) {
  const m = new Map();
  for (const r of rows) { const k = r.account + '|' + r.symbol; if (!m.has(k)) m.set(k, {account: r.account, symbol: r.symbol, name: r.name, rows: [], pnl: 0, cost: 0, net: 0, last: ''});
    const g = m.get(k); g.rows.push(r); g.pnl += r.pnl; g.cost += r.cost || 0; g.net += r.net || 0; if (String(r.date) > g.last) g.last = String(r.date); if (!g.name && r.name) g.name = r.name; }
  const list = [...m.values()];
  if (rzState.sort === 'pnl') list.sort((x, y) => Math.abs(y.pnl) - Math.abs(x.pnl) || y.last.localeCompare(x.last));
  else list.sort((x, y) => y.last.localeCompare(x.last) || Math.abs(y.pnl) - Math.abs(x.pnl));
  return list;
}
function realizedPage(){
  const allRows = filtered(state.ledger.realized).slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const years = [...new Set(allRows.map(r => r.date.slice(0, 4)))].sort().reverse();
  if (rzState.year !== 'all' && !years.includes(rzState.year)) rzState.year = 'all';
  const rows = rzState.year === 'all' ? allRows : allRows.filter(r => r.date.startsWith(rzState.year));
  const total = sum(rows, r => r.pnl), cost = sum(rows, r => r.cost), wins = rows.filter(r => r.pnl > 0).length;
  const groups = rzGroups(rows);
  const card = g => `<a class="rcard rz-card" href="#/realized/${enc(g.account)}/${enc(g.symbol)}">
    <div class="hhead"><span class="hname">${sym(g.symbol, g.name)}${state.account === 'all' && !isDayBook() ? `<small class="tag">${escape(g.account)}</small>` : ''}</span><span class="muted rz-last">最近賣出 ${escape(g.last.replaceAll('-', '/'))}</span><span class="rz-chev" aria-hidden="true">›</span></div>
    <div class="hgrid rz-grid"><span class="hl">已實現損益</span><span class="hl">報酬率</span><span class="hl">筆數</span><span class="hv big ${tone(g.pnl)}">${sInt(g.pnl)}</span><span class="hv">${sPct(g.cost ? g.pnl / g.cost : null)}</span><span class="hv">${int(g.rows.length)} <small>筆</small></span></div></a>`;
  app.innerHTML = `<section data-page="realized"><h1 class="sr-only">已實現</h1>
  <div class="hero tiles three">${tile('已實現損益', sInt(total))}${tile('報酬率', sPct(cost ? total / cost : null), '÷ 賣出部位成本')}${tile('筆數', `${int(rows.length)} <small>賺 ${wins}・賠 ${rows.filter(r => r.pnl < 0).length}</small>`)}</div>
  <div class="rz-tools"><label>年度 <select id="rz-year" aria-label="年度"><option value="all">全部</option>${years.map(y => `<option value="${escape(y)}" ${y === rzState.year ? 'selected' : ''}>${escape(y)}</option>`).join('')}</select></label>
   <label>排序 <select id="rz-sort" aria-label="排序"><option value="recent" ${rzState.sort === 'recent' ? 'selected' : ''}>最近賣出日期</option><option value="pnl" ${rzState.sort === 'pnl' ? 'selected' : ''}>損益金額（絕對值）</option></select></label>
   <span class="muted">${int(groups.length)} 檔</span></div>
  <div class="hlist rz-list">${groups.map(card).join('') || empty('尚無已實現紀錄')}</div>
  <div class="notes"><p>依股票分組，預設依最近賣出日期新到舊。每檔報酬率＝該股已實現損益合計 ÷ 該股賣出部位成本合計（成本含買進手續費；損益＝賣出淨收扣手續費與證交稅 − 移動平均成本）。點一檔可看每一筆已實現交易。</p><p>損益＝賣出淨收（扣手續費與證交稅）− 移動平均成本；匯入的已平倉批次以券商檔的成本與損益為準。</p></div></section>`;
  app.querySelector('#rz-year').onchange = e => { rzState.year = e.target.value; realizedPage(); };
  app.querySelector('#rz-sort').onchange = e => { rzState.sort = e.target.value; realizedPage(); };
}
// 明細：某一檔（某分類）的每一筆已實現交易
function realizedDetail(account, symbol){
  const rows = filtered(state.ledger.realized).filter(r => r.account === account && r.symbol === symbol && (rzState.year === 'all' || r.date.startsWith(rzState.year))).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const pnl = sum(rows, r => r.pnl), cost = sum(rows, r => r.cost), net = sum(rows, r => r.net);
  const name = symText(symbol, rows.find(r => r.name)?.name);
  app.innerHTML = `<section data-page="realized" class="rz-detail"><div class="rz-back"><a class="button" href="#/realized">‹ 返回已實現（依股票）</a></div>
   <h2 class="rz-title">${escape(name)}${!isDayBook() ? ` <small class="tag">${escape(account)}</small>` : ''}${rzState.year !== 'all' ? ` <small class="muted">${escape(rzState.year)} 年</small>` : ''}</h2>
   <div class="hero tiles three">${tile('已實現損益', sInt(pnl))}${tile('報酬率', sPct(cost ? pnl / cost : null), '÷ 賣出部位成本')}${tile('筆數', int(rows.length))}</div>
   <div class="hlist">${rows.map(r => `<div class="rcard"><div class="hhead"><span class="hname">${escape(r.date)}</span><span class="muted">${r.closed_lot ? '券商已平倉批次' : ''}</span><span class="big ${tone(r.pnl)}">${int(r.pnl)}</span></div><div class="hgrid"><span class="hl">賣出淨收</span><span class="hl">成本</span><span class="hl">報酬率</span><span class="hv">${int(r.net)}</span><span class="hv">${int(r.cost)}</span><span class="hv">${sPct(r.cost ? r.pnl / r.cost : null)}</span></div></div>`).join('') || empty('這一檔沒有已實現紀錄')}</div>
   <p class="muted">合計：賣出淨收 ${int(net)}、成本 ${int(cost)}。</p>
   <div class="notes"><p>損益＝賣出淨收（扣手續費與證交稅）− 移動平均成本；匯入的已平倉批次以券商檔的成本與損益為準。</p></div></section>`;
}
function dividendsPage(){
  const rows = counted(filtered(state.entries)).filter(e => e.executed === true && ['現金股利', '股票股利'].includes(e.action)).sort((a, b) => String(b.datetime).localeCompare(String(a.datetime)));
  const amt = e => e.action === '現金股利' ? (e.cash_amount ?? ((e.gross_dividend || 0) - (e.nhi_premium || 0) - (e.remit_fee || 0))) : null;
  const cash = rows.filter(e => e.action === '現金股利'), total = sum(cash, amt), thisYear = now().slice(0, 4);
  const bySym = Object.values(cash.reduce((m, e) => { const k = e.account + '|' + e.symbol; (m[k] ??= {e, n: 0, total: 0}); m[k].n++; m[k].total += amt(e); return m; }, {})).sort((a, b) => b.total - a.total);
  const years = [...new Set(rows.map(e => e.datetime.slice(0, 4)))];
  app.innerHTML = `<section data-page="dividends"><h1 class="sr-only">股利</h1>
  <div class="hero tiles three">${tile('累計現金股利', int(total))}${tile(thisYear + ' 年', int(sum(cash.filter(e => e.datetime.startsWith(thisYear)), amt)))}${tile('筆數', int(rows.length))}</div>
  ${bySym.length ? `<details class="card"><summary>依標的合計</summary>${table(['標的', '次數', '合計'], bySym.map(x => [sym(x.e.symbol, x.e.name) + (state.account === 'all' ? ` <small>${escape(x.e.account)}</small>` : ''), int(x.n), int(x.total)]))}</details>` : ''}
  ${years.map(y => { const ys = rows.filter(e => e.datetime.startsWith(y)); return `<h2 class="yearhead">${escape(y)} <span>${int(sum(ys.filter(e => e.action === '現金股利'), amt))}</span></h2><div class="hlist">${ys.map(e => `<div class="rcard"><div class="hhead"><span class="hname">${sym(e.symbol, e.name)}${state.account === 'all' ? `<small class="tag">${escape(e.account)}</small>` : ''}</span><span class="muted">${escape(e.datetime.slice(5, 10).replace('-', '/'))}</span><span class="big">${e.action === '現金股利' ? int(amt(e)) : '+' + int(e.shares_change) + ' 股'}</span></div><div class="hgrid"><span class="hl">類型</span><span class="hl">每股</span><span class="hl">補充保費／匯費</span><span class="hv">${escape(e.action)}</span><span class="hv">${e.dividend_per_share == null ? '—' : priceFmt(e.dividend_per_share)}</span><span class="hv">${e.nhi_premium || e.remit_fee ? int((e.nhi_premium || 0) + (e.remit_fee || 0)) : '—'}</span></div></div>`).join('')}</div>`; }).join('') || empty('尚未記錄股利。請匯入券商股利明細或在「交易」記一筆')}
  </section>`;
}
// 交易分頁：記一筆、紀錄（可編輯）、分析、對帳、更多都放在同一排子選單。
const TRADE_PAGES = ['history', 'new', 'analysis', 'reconcile', 'more'];
function subnav(page) {
  const items = [['new', '＋ 記一筆'], ['history', '紀錄'], ['analysis', '分析'], ['reconcile', '對帳'], ['more', '更多']].filter(([k]) => !(k === 'new' && state.status?.readonly) && !(k === 'reconcile' && state.status?.static));
  return `<div class="subnav" role="navigation" aria-label="交易">${items.map(([k, t]) => `<a href="#/${k}" ${k === 'new' ? 'data-sheet' : ''} ${k === page ? 'aria-current="page"' : ''}>${t}</a>`).join('')}</div>`;
}
function realizedGroups(){const rows=filtered(state.ledger.realized);return ['年度','標的'].map(dim=>{const groups={};for(const r of rows){const k=dim==='年度'?r.date.slice(0,4):r.account+'|'+r.symbol;groups[k]=(groups[k]||0)+r.pnl;}return table([dim,'已實現損益'],Object.entries(groups).map(([k,v])=>[dim==='年度'?escape(k):`${sym(k.split('|')[1])} <small>${escape(k.split('|')[0])}</small>`,signed(v)]));}).join('');}
// ---------- 個股主頁（仿券商 App：紅色頂列、摘要列、每筆買進一張卡）與詳細資訊頁 ----------
// 庫存批次用先進先出（FIFO）扣減賣出股數，與券商「庫存明細」一致；摘要列的持有成本／損益用帳本的移動平均成本。
const ICON = {
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  home: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11.5L12 4l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" fill="currentColor"/></svg>',
  edit: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-6M18.5 2.5a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7.5 7.5L12 3l4.5 4.5M8 10H5v11h14V10h-3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v16M4 12h16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  trash: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4h6v3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 12.5l5 5 10-11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'};
// *年化/報酬率：「年化 / 報酬率%」，年化算不出來（持有不到 1 天、虧損超過 50% 年化）顯示「-」
const annRet = (ann, ret) => ret == null ? '<span class="na">—</span>' : `<span class="${tone(ret)}">${ann == null ? '-' : (ann * 100).toFixed(2)} / ${(ret * 100).toFixed(2)}%</span>`;
function stockBar(title, {back = '#/holdings', actions = ''} = {}) {
  return `<div class="sbar"><a class="sbtn" href="${escape(back)}" data-back aria-label="返回">${ICON.back}</a><a class="sbtn" href="#/holdings" aria-label="首頁">${ICON.home}</a><h1 class="stitle">${escape(title)}</h1>${actions}</div>`;
}
// 返回：詳細資訊 → 個股主頁；個股主頁 → 進來之前的列表頁（庫存、已實現…），沒有就回庫存。
let lastListHash = '#/holdings'; const trackList = () => { if (!/^#\/stock\//.test(location.hash)) lastListHash = location.hash || '#/holdings'; }; window.addEventListener('hashchange', trackList); trackList();
function bindBack(target) { const b = app.querySelector('[data-back]'); if (b) b.onclick = e => { e.preventDefault(); location.hash = target === 'list' ? lastListHash : target; }; }
function quoteNote(q) {
  if (!q) return '目前沒有現價';
  const d = String(q.date || '').replaceAll('-', '/');
  return q.intraday ? `現價 ${priceFmt(q.close)}・${q.final ? '今日收盤快照' : '盤中快照'} ${escape(d)} ${escape(q.time || '')}（延遲報價）・來源 ${escape(q.sourceName)}` : `現價 ${priceFmt(q.close)}・收盤價 ${escape(d)}`;
}
async function stock(parts) {
  const account = parts[2], symbol = parts[3];
  if (parts[4] === 'detail') return stockDetail(account, symbol);
  if (state.account !== 'all' && account !== state.account) { app.innerHTML = '<section data-page="stock">' + empty('此標的不在目前帳戶，請切換頂部帳戶。') + '</section>'; return; }
  const s = await api(`/api/stock/${enc(account)}/${enc(symbol)}`), p = s.position, name = symText(symbol, p?.name || s.events?.find(e => e.name)?.name);
  const ro = !!state.status?.readonly;
  const key = account + '|' + symbol; if (lotEditKey !== key) { lotEditKey = key; lotEditing = false; }
  const actions = `<div class="sacts" role="group" aria-label="操作">${ro ? '' : `<button type="button" class="sact" data-act="edit" aria-label="${lotEditing ? '完成' : '編輯'}" aria-pressed="${lotEditing}">${lotEditing ? ICON.check : ICON.edit}</button>`}<button type="button" class="sact" data-act="share" aria-label="分享">${ICON.share}</button>${ro ? '' : `<button type="button" class="sact" data-act="add" aria-label="新增">${ICON.plus}</button>`}</div>`;
  const lots = (s.lots || []).slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const lotDesc = l => `${l.date} ${l.type} ${int(l.orig)} 股`;
  const lotAttr = l => ro || !l.id ? '' : ` data-lot="${escape(l.id)}" tabindex="0" title="點一下修改這筆交易" aria-label="修改這筆交易：${escape(lotDesc(l))}"`;
  const lotMinus = l => ro || !l.id ? '' : `<button type="button" class="lot-minus" data-lot-del="${escape(l.id)}" title="刪除這筆交易" aria-label="刪除這筆交易：${escape(lotDesc(l))}"><span aria-hidden="true">−</span></button>`;
  const lotCard = l => `<div class="lot"${lotAttr(l)}>${lotMinus(l)}<span class="ll">損益試算</span><span class="ll">*年化/報酬率</span><span class="lv ${tone(l.pnl)}">${l.pnl == null ? '<span class="na">—</span>' : int(l.pnl)}</span><span class="lv">${annRet(l.ann, l.ret)}</span>
   <span class="ll">庫存股數</span><span class="ll">持有成本</span><span class="lv">${int(l.qty)}${l.qty !== l.orig ? `<small>／原 ${int(l.orig)}</small>` : ''}</span><span class="lv">${int(l.cost)}</span>
   <span class="ll">成交價格</span><span class="ll">成交日期</span><span class="lv">${priceFmt(l.price)}</span><span class="lv">${escape(l.date)}</span>
   <span class="ll">交易類型</span><span class="ll">手續費</span><span class="lv">${escape(l.type)}</span><span class="lv">${int(l.commission)}</span></div>`;
  const lotQ = lots.reduce((n, l) => n + l.qty, 0);
  app.innerHTML = `<section data-page="stock" class="stockpage${lotEditing ? ' editing' : ''}">${stockBar(name, {actions})}
   ${p && p.Q > 0 ? `<div class="sband"><div><span>持有成本</span><b>${int(p.C)}</b></div><div><span>庫存損益</span><b class="${tone(p.unrealized)}">${p.unrealized == null ? '—' : int(p.unrealized)}</b></div><div><span>*年化/報酬率</span><b>${annRet(p.annualized, p.returnRate)}</b></div></div>` : '<div class="sband single"><div><span>目前無持股</span></div></div>'}
   <div class="sline"><span class="muted">${quoteNote(s.quote)}${state.account === 'all' ? `・${escape(account)}` : ''}</span><a class="slink" href="#/stock/${enc(account)}/${enc(symbol)}/detail">詳細資訊 ›</a></div>
   ${s.lots == null ? empty('這個版本的伺服器沒有提供庫存批次，請到「詳細資訊」查看。') : lots.length ? `<div class="lots">${lots.map(lotCard).join('')}</div>` : empty('沒有未賣出的買進批次')}
   ${p && lots.length && lotQ !== p.Q ? `<p class="notes">批次股數合計 ${int(lotQ)} 股，帳本為 ${int(p.Q)} 股（分割、減資或手動調整未反映在批次上），以帳本為準。</p>` : ''}
   <div class="notes"><p>每張卡片是一筆尚未賣完的買進（或配股）。賣出時依先進先出（FIFO）從最早的批次扣股數，與券商庫存明細相同；部分賣出的批次顯示剩下的股數（括號內為原始股數），持有成本與手續費按剩下的比例計算。</p><p>上方「持有成本」「庫存損益」用帳本的移動平均成本，和各批次加總可能差幾元。損益試算已扣預估賣出手續費與證交稅。</p></div></section>`;
  bindBack('list');
  app.querySelectorAll('[data-lot]').forEach(c => { c.onclick = () => lotEdit(c.dataset.lot, {account, symbol}); c.onkeydown = ev => { if (ev.target === c && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); lotEdit(c.dataset.lot, {account, symbol}); } }; });
  app.querySelectorAll('[data-lot-del]').forEach(b => b.onclick = ev => { ev.stopPropagation(); lotVoid(b.dataset.lotDel, {account, symbol}); });
  app.querySelectorAll('[data-act]').forEach(b => b.onclick = () => {
    const act = b.dataset.act;
    if (act === 'add') openTradeSheet({account, symbol, name, side: '買'});
    else if (act === 'share') shareStock(name, p, s.quote);
    else if (act === 'edit') {
      lotEditing = !lotEditing; app.querySelector('.stockpage').classList.toggle('editing', lotEditing);
      b.innerHTML = lotEditing ? ICON.check : ICON.edit; b.setAttribute('aria-label', lotEditing ? '完成' : '編輯'); b.setAttribute('aria-pressed', String(lotEditing));
    }
  });
}

// 庫存明細卡片上的「編輯」「刪除」：就地開底部視窗；編輯＝追加 corrects 更正紀錄、刪除＝追加作廢墓碑（原紀錄一律保留）。儲存後重新讀帳本並留在這檔的庫存明細。
function lotLabel(e) { return [(e.datetime || '').slice(0, 10), e.action, e.quantity != null ? int(e.quantity) + ' ' + (e.unit || '股') : '', e.price != null ? '@ ' + priceFmt(e.price) : ''].filter(Boolean).join(' '); }
async function lotDone(msg, {account, symbol}, voided) {
  closeSheet(); await load();
  if (voided) { const p = (state.ledger?.positions || []).find(x => x.account === account && x.symbol === symbol); if (!p || !(p.Q > 0)) location.hash = '#/holdings'; }
  toast(msg);
}
let lotEditing = false, lotEditKey = '';
// 點批次卡片：買賣紀錄開「修改」視窗（和「新增」同一個畫面，欄位帶入原值）；配股等其他紀錄開通用的編輯表單。
function lotEdit(id, ctx) {
  const e = state.entries.find(x => x.id === id); if (!e) { toast('找不到這筆紀錄，請重新整理'); return; }
  if (['買', '賣'].includes(e.action)) { openTradeSheet({edit: e, symbol: e.symbol, name: e.name || nameOf(e.symbol) || ''}); return; }
  const o = openSheet({title: '編輯這筆交易', ok: false, body: '<div class="sheet-pad lot-sheet">' + editForm(e) + '</div>'});
  const form = o.querySelector('.inline-edit'), status = form.querySelector('.form-status'), box = form.querySelector('.void-confirm');
  const busy = on => form.querySelectorAll('button').forEach(b => b.disabled = on);
  form.querySelector('[data-cancel]').onclick = closeSheet;
  form.querySelector('[data-void-start]').onclick = () => { box.hidden = false; box.querySelector('textarea').focus(); };
  form.querySelector('[data-void-cancel]').onclick = () => { box.hidden = true; };
  form.querySelector('[data-void-confirm]').onclick = async () => { const reason = box.querySelector('textarea').value.trim(); if (!reason) { status.textContent = '請填寫作廢原因'; return; } busy(true); try { await api('/api/entries/' + enc(id) + '/void', {reason}); await lotDone('已作廢（原紀錄保留在更正歷史）', ctx, true); } catch (err) { status.textContent = err.message; busy(false); markBusy(o.querySelector('[data-void-confirm]'), false); } };
  form.onsubmit = async event => { event.preventDefault(); let payload; try { payload = editPayload(e, form); } catch (err) { status.textContent = err.message; return; } if (!Object.keys(payload).length) { status.textContent = '沒有變更'; return; } busy(true); markBusy(form.querySelector('button[type=submit]'), true, '儲存中…'); status.textContent = '儲存中…'; try { await api('/api/entries/' + enc(id) + '/amend', payload); await lotDone('已儲存更正', ctx, false); } catch (err) { status.textContent = err.message; busy(false); markBusy(form.querySelector('button[type=submit]'), false); } };
}
function lotVoid(id, ctx) {
  const e = state.entries.find(x => x.id === id); if (!e) { toast('找不到這筆紀錄，請重新整理'); return; }
  const o = openSheet({title: '刪除這筆交易？', ok: false, body: '<div class="inline-edit lot-void"><p class="lot-void-sum"><b>' + escape(lotLabel(e)) + '</b></p><p class="warning">刪除後這筆不再計入帳務（庫存、成本、損益都會重算）。系統是「作廢」而不是真的抹掉：原紀錄與更正歷史都會保留。確定要刪除嗎？</p><label>原因（選填）<textarea name="void_reason" rows="2" placeholder="例如：重複登錄"></textarea></label><p role="status" class="form-status"></p><div class="actions edit-buttons"><button type="button" class="danger" data-void-confirm>確認刪除</button><button type="button" data-void-cancel>取消</button></div></div>'});
  const status = o.querySelector('.form-status'), ta = o.querySelector('textarea'), busy = on => o.querySelectorAll('button').forEach(b => b.disabled = on);
  o.querySelector('[data-void-cancel]').onclick = closeSheet;
  o.querySelector('[data-void-confirm]').onclick = async () => { const reason = ta.value.trim() || '從庫存明細刪除'; busy(true); const vb = o.querySelector('[data-void-confirm]'); markBusy(vb, true, '刪除中…'); try { await api('/api/entries/' + enc(id) + '/void', {reason}); await lotDone('已刪除（作廢；原紀錄保留在更正歷史）', ctx, true); } catch (err) { status.textContent = err.message; busy(false); markBusy(o.querySelector('[data-void-confirm]'), false); } };
}
// 分享：只分享自己選的摘要文字（手機叫出系統分享選單；不支援就複製到剪貼簿）
async function shareStock(name, p, q) {
  const text = p && p.Q > 0 ? `${name}\n持有 ${int(p.Q)} 股，持有成本 ${int(p.C)}\n庫存損益 ${p.unrealized == null ? '—' : int(p.unrealized)}（報酬率 ${p.returnRate == null ? '—' : (p.returnRate * 100).toFixed(2) + '%'}）\n${quoteNote(q).replace(/<[^>]+>/g, '')}` : `${name}\n目前無持股`;
  try { if (navigator.share) { await navigator.share({title: name, text}); return; } await navigator.clipboard.writeText(text); toast('已複製摘要'); } catch (e) { if (e?.name !== 'AbortError') toast('無法分享：' + e.message); }
}
// 編輯：列出這檔的交易紀錄，選一筆進入更正（追加 corrects 紀錄，不改舊行）
function editPicker(events, name) {
  const rows = events.filter(e => e.action !== '檢討').slice().sort((a, b) => String(b.datetime).localeCompare(String(a.datetime)));
  const body = rows.length ? `<div class="pick-list">${rows.map(e => `<a class="pick" href="#/new?amend=${enc(e.id)}"><b>${escape(e.datetime?.slice(0, 10))}</b><span>${escape(e.action)}${e.quantity != null ? ` ${int(e.quantity)} ${escape(e.unit || '股')}` : ''}${e.price != null ? ` @ ${priceFmt(e.price)}` : ''}</span><span class="muted">更正 ›</span></a>`).join('')}</div>` : empty('沒有可更正的紀錄');
  const s = openSheet({title: '選擇要更正的紀錄', body: `<p class="muted sheet-pad">${escape(name)}：更正會追加一筆新紀錄取代舊的，原始紀錄保留。</p>${body}`, ok: false});
  s.querySelectorAll('.pick').forEach(a => a.addEventListener('click', () => closeSheet()));
}
async function stockDetail(account, symbol) {
  const s = await api(`/api/stock/${enc(account)}/${enc(symbol)}`), p = s.position, name = symText(symbol, p?.name || s.events?.find(e => e.name)?.name);
  const today = now().slice(0, 10), first = (s.events || []).map(e => e.datetime?.slice(0, 10)).filter(Boolean).sort()[0] || today, floorDate = String(Number(today.slice(0, 4)) - 3) + today.slice(4), from = new Date(Date.parse((first < floorDate ? floorDate : first) + 'T00:00:00Z') - 7 * 86400000).toISOString().slice(0, 10);
  const [closes, a] = await Promise.all([api(`/api/prices?symbol=${enc(symbol)}&from=${from}&to=${today}`), api('/api/analysis?account=' + enc(state.account))]);
  const realized = (state.ledger.realized || []).filter(r => r.account === account && r.symbol === symbol).sort((x, y) => String(y.date).localeCompare(String(x.date)));
  const divs = (state.entries || []).filter(e => e.account === account && e.symbol === symbol && e.executed === true && ['現金股利', '股票股利'].includes(e.action)).sort((x, y) => String(y.datetime).localeCompare(String(x.datetime)));
  const divAmt = e => e.action === '現金股利' ? (e.cash_amount ?? ((e.gross_dividend || 0) - (e.nhi_premium || 0) - (e.remit_fee || 0))) : null;
  const trades = (s.events || []).filter(e => ['買', '賣'].includes(e.action) && e.executed === true);
  const realizedSum = realized.reduce((n, r) => n + r.pnl, 0), divSum = divs.reduce((n, e) => n + (divAmt(e) || 0), 0);
  const stat = (k, v) => `<div><span>${escape(k)}</span><b>${v}</b></div>`;
  app.innerHTML = `<section data-page="stock" class="stockpage detail">${stockBar(name + '・詳細資訊', {back: `#/stock/${enc(account)}/${enc(symbol)}`})}
   <div class="dbody">
   <h2>統計</h2><div class="stats">${stat('庫存股數', p ? int(p.Q) : '—')}${stat('平均成本', p?.Q ? priceFmt(p.average) : '—')}${stat('持有成本', p ? int(p.C) : '—')}${stat('市值', p?.marketValue == null ? '—' : int(p.marketValue))}${stat('庫存損益', p?.unrealized == null ? '—' : sInt(p.unrealized))}${stat('*年化/報酬率', p ? annRet(p.annualized, p.returnRate) : '—')}${stat('已實現損益', sInt(realizedSum))}${stat('累計現金股利', int(divSum))}${stat('扣息後成本', p?.dividendAdjustedCost == null ? '—' : priceFmt(p.dividendAdjustedCost))}${stat('買賣次數', `${int(trades.filter(e => e.action === '買').length)} 買・${int(trades.filter(e => e.action === '賣').length)} 賣`)}</div>
   <p class="muted">${quoteNote(s.quote)}・${escape(account)}</p>
   <h2>價格走勢</h2>${chart(closes, p?.average, s.events)}
   <h2>已實現損益</h2>${realized.length ? table(['日期', '賣出淨收', '成本', '損益'], realized.map(r => [escape(r.date), int(r.net), int(r.cost), sInt(r.pnl)])) : empty('尚無已實現紀錄')}
   <h2>股利</h2>${divs.length ? table(['日期', '類型', '每股', '金額／股數'], divs.map(e => [escape(e.datetime.slice(0, 10)), escape(e.action), e.dividend_per_share == null ? '—' : priceFmt(e.dividend_per_share), e.action === '現金股利' ? int(divAmt(e)) : '+' + int(e.shares_change) + ' 股'])) : empty('尚未記錄股利')}
   <h2>股數／成本歷程</h2>${table(['日期', '股數', '成本'], s.history.map(h => [escape(h.datetime.slice(0, 16).replace('T', ' ')), money(h.Q), money(h.C)]))}
   <h2>交易紀錄與理由</h2>${s.events.slice().reverse().map(e => entryCard(e) + table(['期間', '漲跌'], [5, 20, 60].map(n => { const r = a.outcomes.rows.find(r => r.id === e.id)?.results[n]; return [`${n} 交易日`, r?.status === 'complete' ? signed(r.return, true) : '尚未到期／資料不足']; }))).join('') || empty('沒有紀錄')}
   </div></section>`;
  bindBack(`#/stock/${enc(account)}/${enc(symbol)}`);
}
// ---------- 底部彈出視窗（新增交易、選紀錄）----------
function closeSheet() { const o = document.querySelector('.sheet-overlay'); if (!o) return; o.classList.remove('open'); document.body.classList.remove('sheet-open'); setTimeout(() => o.remove(), 200); }
// IVY-10：儲存／刪除進行中的即時回饋：停用按鈕並顯示「儲存中…」「刪除中…」與小轉圈，避免重複送出
function markBusy(btn, on, label) { if (!btn) return; const host = btn.closest('.sheet') || btn.closest('form') || btn.parentElement; let tag = host && host.querySelector(':scope > .busy-tag'); if (on) { btn.disabled = true; btn.classList.add('is-busy'); btn.setAttribute('aria-busy', 'true'); document.querySelectorAll('.toast').forEach(t => t.classList.remove('show')); if (host && !tag) { tag = document.createElement('span'); tag.className = 'busy-tag'; tag.setAttribute('role', 'status'); host.append(tag); } if (tag) tag.innerHTML = '<span class="spin" aria-hidden="true"></span>' + escape(label); if (!btn.querySelector('svg') && !btn.dataset.busyText) { btn.dataset.busyText = btn.textContent; btn.textContent = label; } } else { btn.disabled = false; btn.classList.remove('is-busy'); btn.removeAttribute('aria-busy'); tag?.remove(); if (btn.dataset.busyText) { btn.textContent = btn.dataset.busyText; delete btn.dataset.busyText; } } }
function openSheet({title, body, ok = true, onOk}) {
  closeSheet(); document.querySelector('.sheet-overlay')?.remove(); document.querySelector('.toast')?.classList.remove('show');
  const o = document.createElement('div'); o.className = 'sheet-overlay';
  o.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="${escape(title)}"><div class="sheet-head"><button type="button" class="sbtn" data-x aria-label="取消">${ICON.close}</button><h2>${escape(title)}</h2>${ok ? `<button type="button" class="sbtn" data-ok aria-label="儲存">${ICON.check}</button>` : '<span class="sbtn-space"></span>'}</div><div class="sheet-body">${body}</div></div>`;
  document.body.append(o); document.body.classList.add('sheet-open');
  requestAnimationFrame(() => o.classList.add('open'));
  o.addEventListener('click', e => { if (e.target === o) closeSheet(); });
  o.querySelector('[data-x]').onclick = closeSheet;
  if (ok && onOk) o.querySelector('[data-ok]').onclick = onOk;
  return o;
}
function toast(msg) { let t = document.querySelector('.toast'); if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.append(t); } t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2600); }
// ---------- 新增交易（買進／賣出）----------
// 交易類型：現貨（整張記「現股」、零股記「零股」）、融資（記 trade_type 融資；帳務上與現股相同：成本＝成交金額＋手續費，
// 不計融資自備款、利息與融資金額）、融券（放空，帳本還不支援，暫不開放儲存）。
function openTradeSheet(pre = {}) {
  if (state.status?.readonly) return;
  const ed = pre.edit || null, edShares = ed ? (Number(ed.quantity) || 0) * (ed.unit === '張' ? 1000 : 1) : 0;
  const accounts = isDayBook() ? ['當沖'] : [...new Set(['ETF', '富邦', ...Object.keys(state.ledger?.accounts || {})])];
  if (ed && !accounts.includes(ed.account)) accounts.push(ed.account);
  const acct0 = ed ? ed.account : pre.account || (state.account !== 'all' ? state.account : accounts[0]);
  const today = now().slice(0, 10);
  const seg = (name, opts, val) => `<div class="seg" role="radiogroup" data-seg="${name}">${opts.map(([v, t]) => `<button type="button" role="radio" data-v="${escape(v)}" aria-checked="${v === val}">${escape(t)}</button>`).join('')}</div>`;
  const o = openSheet({title: ed ? '修改' : '新增', body: `<form class="trade" novalidate autocomplete="off">
    <label class="tl">投資帳戶<select name="account" class="pill-select">${accounts.map(a => `<option ${a === acct0 ? 'selected' : ''}>${escape(a)}</option>`).join('')}</select></label>
    <label class="tl">股票代號（上市櫃、興櫃）</label><div class="symrow"><input name="symbol" inputmode="text" autocapitalize="characters" ${ed ? 'readonly' : ''} value="${escape(pre.symbol || '')}" aria-label="股票代號"><span class="symname" id="sym-name">${escape(pre.name || '')}</span></div>
    <span class="tl">交易類型</span>${seg('kind', [['現貨', '現貨'], ['融資', '融資'], ['融券', '融券']], ed && ['融資', '融券'].includes(ed.trade_type) ? ed.trade_type : '現貨')}
    <span class="tl">買進賣出</span>${seg('side', [['買', '買進'], ['賣', '賣出']], ed ? ed.action : pre.side || '買')}
    <div class="trow3"><label class="tl">成交日期<input name="date" type="date" value="${ed ? escape(ed.datetime.slice(0, 10)) : today}" max="${today}"></label><label class="tl">成交股數<input name="shares" type="number" inputmode="numeric" min="1" step="1" value="${ed ? edShares : ''}"></label><div class="inv"><button type="button" class="linkbtn" id="inv-pick">庫存選擇</button><div class="stepper"><button type="button" data-step="-1" aria-label="減少 1 股">−</button><button type="button" data-step="1" aria-label="增加 1 股">＋</button></div></div></div>
    <div class="trow3"><label class="tl">成交價格<input name="price" type="number" inputmode="decimal" step="any" min="0" value="${ed && ed.price != null ? ed.price : ''}"></label><label class="tl">手續費<input name="commission" type="number" inputmode="numeric" step="1" min="0" value="${ed && ed.commission != null ? ed.commission : ''}"></label><label class="tl right">淨收付<input name="net" readonly tabindex="-1" value="0"></label></div>
    <label class="tl">備註<input name="note" value="${ed ? escape(ed.note || '') : ''}"></label>
    <p class="muted small" id="fee-note">手續費依帳戶費率自動試算（可改）；賣出另扣證交稅。</p>
    <p class="form-err" id="trade-err" role="alert"></p>
    ${ed ? '' : '<p class="sheet-more"><a href="#/new">股利、入出金等其他紀錄 ›</a></p>'}</form>`, onOk: () => save()});
  const f = o.querySelector('form'), el = n => f.elements[n], err = o.querySelector('#trade-err'), nameEl = o.querySelector('#sym-name');
  let feeManual = !!ed && ed.commission != null, feeEdited = false, preview = null, sec = {name: pre.name || '', market: ed?.market || null, security_type: ed?.security_type || null}, seq = 0, timer = 0;
  const feeAuto = () => { if (ed && !feeEdited) feeManual = false; }; // 修改：價量日期帳戶買賣改了但手續費沒動 → 重新試算
  const segVal = n => o.querySelector(`[data-seg="${n}"] [aria-checked="true"]`)?.dataset.v;
  o.querySelectorAll('.seg button').forEach(b => b.onclick = () => { b.parentElement.querySelectorAll('button').forEach(x => x.setAttribute('aria-checked', String(x === b))); feeAuto(); recalc(); });
  if (o.querySelector('.sheet-more a')) o.querySelector('.sheet-more a').onclick = () => closeSheet();
  if (ed) o.querySelector('#inv-pick').hidden = true;
  const held = () => (state.ledger?.positions || []).filter(p => p.account === el('account').value && p.Q > 0);
  const lookup = async () => {
    const my = ++seq, code = el('symbol').value.trim().toUpperCase();
    if (!/^[0-9A-Z]{4,6}$/.test(code)) { nameEl.textContent = ''; sec = {name: '', market: null, security_type: null}; return; }
    const local = (state.ledger?.positions || []).find(p => p.symbol === code)?.name || nameOf(code);
    if (local) nameEl.textContent = local;
    try { const r = await api('/api/security?symbol=' + enc(code)); if (my !== seq) return; sec = {name: r.name || local || '', market: r.market, security_type: r.security_type}; nameEl.textContent = sec.name || '查無名稱'; } catch { if (my === seq && !local) nameEl.textContent = '查無名稱'; }
  };
  el('symbol').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { lookup(); recalc(); }, 250); });
  if (pre.symbol && !ed) lookup();
  o.querySelector('#inv-pick').onclick = () => {
    const list = held();
    const box = document.createElement('div'); box.className = 'inv-list';
    box.innerHTML = list.length ? list.map(p => `<button type="button" data-sym="${escape(p.symbol)}"><span>${escape(symText(p.symbol, p.name))}</span><small>${int(p.Q)} 股</small></button>`).join('') : '<p class="muted">這個帳戶目前沒有庫存</p>';
    o.querySelector('.inv-list')?.remove(); o.querySelector('.trow3').after(box);
    box.querySelectorAll('[data-sym]').forEach(b => b.onclick = () => { const p = list.find(x => x.symbol === b.dataset.sym); el('symbol').value = p.symbol; nameEl.textContent = symText(p.symbol, p.name); if (segVal('side') === '賣') el('shares').value = p.Q; box.remove(); lookup(); recalc(); });
  };
  o.querySelectorAll('[data-step]').forEach(b => b.onclick = () => { el('shares').value = Math.max(0, (Number(el('shares').value) || 0) + Number(b.dataset.step)) || ''; feeAuto(); recalc(); });
  el('commission').addEventListener('input', () => { feeEdited = true; feeManual = el('commission').value !== ''; recalc(true); });
  el('account').addEventListener('change', () => { feeAuto(); recalc(); });
  ['shares', 'price', 'date'].forEach(n => el(n).addEventListener('input', () => { feeAuto(); recalc(); }));
  const draft = () => {
    const side = segVal('side'), kind = segVal('kind'), shares = Number(el('shares').value), price = Number(el('price').value), date = el('date').value;
    const t = now(); const time = date === t.slice(0, 10) ? t.slice(11, 16) : '13:30';
    return {side, kind, shares, price, date, v: {action: side, account: el('account').value, datetime: `${date}T${time}:00+08:00`, symbol: el('symbol').value.trim().toUpperCase(), name: (nameEl.textContent && nameEl.textContent !== '查無名稱') ? nameEl.textContent : null,
      price, quantity: shares, unit: '股', trade_type: kind === '融資' ? '融資' : shares % 1000 === 0 ? '現股' : '零股', executed: true, regular_plan: false, tags: [], schema_version: 2, currency: 'TWD', source: '網站', market: sec.market || null, security_type: sec.security_type || null, ex_date: null, note: el('note').value.trim()}};
  };
  let rseq = 0;
  async function recalc(fromFee = false) {
    const d = draft(), my = ++rseq; err.textContent = '';
    if (!(d.shares > 0 && d.price > 0)) { el('net').value = '0'; if (!feeManual) el('commission').value = ''; preview = null; return; }
    try {
      const r = await api('/api/preview-fees', d.v); if (my !== rseq) return; preview = r;
      if (!feeManual) el('commission').value = r.commission;
      const fee = Number(el('commission').value) || 0, gross = Math.floor(r.gross);
      const net = d.side === '賣' ? gross - fee - r.tax : -(gross + fee);
      el('net').value = net.toLocaleString('zh-TW');
      o.querySelector('#fee-note').textContent = `${d.side === '賣' ? `證交稅 ${int(r.tax)} 元；` : ''}手續費${feeManual ? '（手動）' : r.model === 'statement_full_with_rebate' ? `：全額 ${int(r.charged)}、折讓 ${int(r.fee_rebate)}，實付 ${int(r.commission)}` : ' 依帳戶費率試算'}。淨收付＝${d.side === '賣' ? '成交金額 − 手續費 − 證交稅' : '−（成交金額＋手續費）'}。`;
    } catch (e) { if (my === rseq) err.textContent = e.message; }
  }
  let saving = false;
  async function save() {
    if (ed) return saveEdit();
    if (saving) return; const d = draft(), problems = [];
    if (!d.v.account) problems.push('請選擇投資帳戶');
    if (!/^[0-9A-Z]{4,6}$/.test(d.v.symbol)) problems.push('股票代號格式不對');
    if (d.kind === '融券') problems.push('融券（放空）帳本還不支援計算，暫時不能儲存');
    if (!/^\d{4}-\d\d-\d\d$/.test(d.date) || d.date > today) problems.push('成交日期不能是未來');
    if (!(Number.isInteger(d.shares) && d.shares > 0)) problems.push('成交股數要是正整數');
    if (!(d.price > 0)) problems.push('成交價格要大於 0');
    const fee = el('commission').value === '' ? null : Number(el('commission').value);
    if (fee != null && !(Number.isInteger(fee) && fee >= 0)) problems.push('手續費要是 0 以上的整數');
    if (d.side === '賣' && d.kind !== '融券') { const p = held().find(x => x.symbol === d.v.symbol); if (!p || p.Q < d.shares) problems.push(`賣出股數超過庫存（目前 ${int(p?.Q || 0)} 股）`); }
    if (problems.length) { err.textContent = problems.join('；'); return; }
    await recalc(); if (!preview) { err.textContent = err.textContent || '無法試算費用，請稍後再試'; return; }
    const commission = fee ?? preview.commission, tax = d.side === '賣' ? preview.tax : 0, gross = Math.floor(preview.gross);
    const v = {...d.v, commission, tax, other_fees: null, net_amount: d.side === '賣' ? gross - commission - tax : -(gross + commission), commission_estimated: !feeManual, tax_estimated: true};
    if (!feeManual && preview.fee_rebate != null) v.fee_rebate = preview.fee_rebate; else if (feeManual) v.fee_rebate = null;
    saving = true; const ok = o.querySelector('[data-ok]'); markBusy(ok, true, '儲存中…');
    try { await api('/api/entries', v); closeSheet(); toast(`已新增：${d.side === '賣' ? '賣出' : '買進'} ${v.name || v.symbol} ${int(d.shares)} 股`); await load(); }
    catch (e) { err.textContent = e.message; markBusy(ok, false); saving = false; }
  }
  // 修改：只送出有變動的欄位，追加 corrects 更正紀錄（原紀錄保留）；價量日期帳戶買賣改了但手續費沒改 → 清空費稅讓系統重算。
  async function saveEdit() {
    if (saving) return; const d = draft(), problems = [];
    if (!d.v.account) problems.push('請選擇投資帳戶');
    if (d.kind === '融券') problems.push('融券（放空）帳本還不支援計算，暫時不能儲存');
    if (!/^\d{4}-\d\d-\d\d$/.test(d.date) || d.date > today) problems.push('成交日期不能是未來');
    if (!(Number.isInteger(d.shares) && d.shares > 0)) problems.push('成交股數要是正整數');
    if (!(d.price > 0)) problems.push('成交價格要大於 0');
    const fee = el('commission').value === '' ? null : Number(el('commission').value);
    if (fee != null && !(Number.isInteger(fee) && fee >= 0)) problems.push('手續費要是 0 以上的整數');
    if (problems.length) { err.textContent = problems.join('；'); return; }
    const out = {}, note = el('note').value.trim();
    if (d.v.account !== ed.account) out.account = d.v.account;
    if (d.side !== ed.action) out.action = d.side;
    if (d.date !== ed.datetime.slice(0, 10)) out.datetime = `${d.date}T${ed.datetime.slice(11, 19) || '13:30:00'}${ed.datetime.slice(19) || '+08:00'}`;
    const sharesChanged = d.shares !== edShares;
    if (d.price !== Number(ed.price)) out.price = d.price;
    if (sharesChanged) { out.quantity = d.shares; out.unit = '股'; }
    const kind0 = ed.trade_type === '融資' ? '融資' : '現貨';
    if (d.kind !== kind0 || (sharesChanged && d.kind !== '融資')) out.trade_type = d.kind === '融資' ? '融資' : d.shares % 1000 === 0 ? '現股' : '零股';
    if (note !== String(ed.note || '')) out.note = note;
    if (feeEdited && fee !== (ed.commission ?? null)) {
      await recalc(); if (!preview) { err.textContent = err.textContent || '無法試算費用，請稍後再試'; return; }
      const commission = fee ?? preview.commission, tax = d.side === '賣' ? preview.tax : 0, gross = Math.floor(preview.gross);
      Object.assign(out, {gross_amount: gross, commission, tax, net_amount: d.side === '賣' ? gross - commission - tax : -(gross + commission), fee_rebate: null, commission_estimated: false, tax_estimated: true});
    } else if (['price', 'quantity', 'action', 'account', 'datetime'].some(k => k in out)) Object.assign(out, {gross_amount: null, commission: null, tax: null, net_amount: null, fee_rebate: null});
    if (!Object.keys(out).length) { closeSheet(); toast('沒有變更'); return; }
    saving = true; const ok = o.querySelector('[data-ok]'); markBusy(ok, true, '儲存中…');
    try { await api('/api/entries/' + enc(ed.id) + '/amend', out); closeSheet(); toast('已儲存更正'); await load(); }
    catch (e) { err.textContent = e.message; markBusy(ok, false); saving = false; }
  }
  if (pre.symbol) recalc();
  if (!ed) setTimeout(() => el(pre.symbol ? 'shares' : 'symbol').focus({preventScroll: true}), 250);
  return o;
}
document.addEventListener('click', e => { const a = e.target.closest?.('a[href="#/new"][data-sheet]'); if (!a || state.status?.readonly) return; e.preventDefault(); openTradeSheet({}); });
function chart(rows,average,events){
 if(!rows.length)return empty('目前沒有價格資料，可至更多頁回補價格。');
 const values=rows.map(r=>r.close).filter(Number.isFinite);if(!values.length)return empty('目前沒有可用價格');
 const min=Math.min(...values,average||values[0]),max=Math.max(...values,average||values[0]),x=i=>30+i/Math.max(rows.length-1,1)*740,y=v=>210-(v-min)/(max-min||1)*180;
 return `<svg viewBox="0 0 800 250" role="img" aria-label="歷史收盤價、均價與事件"><polyline fill="none" stroke="#266650" stroke-width="2" points="${rows.map((r,i)=>`${x(i)},${y(r.close)}`).join(' ')}"/>${average?`<line x1="30" x2="770" y1="${y(average)}" y2="${y(average)}" stroke="#b1772c" stroke-dasharray="5 5"/><text x="35" y="${y(average)-5}" font-size="12">均價 ${money(average)}</text>`:''}${events.map(e=>{const i=rows.findIndex(r=>r.date>=e.datetime.slice(0,10));return i<0?'':`<circle cx="${x(i)}" cy="${y(rows[i].close)}" r="4" fill="#d6336c"><title>${escape(e.action+' '+e.datetime)}</title></circle>`;}).join('')}<text x="30" y="240" font-size="12">${escape(rows[0].date)}</text><text x="660" y="240" font-size="12">${escape(rows.at(-1).date)}</text></svg>`;
}
function field(name,label,type='text',value=''){return `<label>${escape(label)}<input name="${escape(name)}" type="${type}" value="${escape(value??'')}" ${type==='number'?'step="any" inputmode="decimal"':''}></label>`;}
function select(name,label,options,value=''){return `<label>${escape(label)}<select name="${escape(name)}">${options.map(v=>`<option value="${escape(v)}" ${v===value?'selected':''}>${escape(v||'未填')}</option>`).join('')}</select></label>`;}
function newEntry(query){
 const original=state.entries.find(e=>e.id===query.get('amend')),e=original||{};
 const actions=(state.status.actions||['買','賣','不買','不賣','觀望','現金股利','股票股利','入金','出金','分割','減資','其他調整']).filter(a=>a!=='檢討');
 app.innerHTML=`<section data-page="new"><h1>${original?'更正紀錄':'記一筆'}</h1><p class="muted">先留下當下的想法，日後再回顧。</p><form id="entry-form"><fieldset><legend>動作</legend><div class="actions">${actions.map(a=>`<button type="button" data-action="${escape(a)}" class="${a===(e.action||'買')?'selected':''}">${escape(a)}</button>`).join('')}</div><input type="hidden" name="action" value="${escape(e.action||'買')}"></fieldset><div class="grid">${select('account','帳戶',isDayBook()?['當沖']:[...new Set(['ETF','富邦',...Object.keys(state.ledger.accounts)])],e.account||(isDayBook()?'當沖':state.account==='all'?'富邦':state.account))}${field('datetime','日期時間（台北時間）','datetime-local',e.datetime?.slice(0,16)||now())}${field('symbol','代號','text',e.symbol)}${field('name','名稱','text',e.name)}${field('price','價格','number',e.price)}${field('quantity','數量','number',e.quantity)}${select('unit','單位',['股','張'],e.unit||'股')}${select('trade_type','交易類型',['現股','零股','當沖'],e.trade_type||'現股')}${select('security_type','類型',['','股票','ETF','債券ETF'],e.security_type)}${select('market','市場',['','上市','上櫃','興櫃'],e.market)}</div><label><input name="executed" type="checkbox" ${e.executed!==false?'checked':''}> 已成交／已執行</label><label><input name="regular_plan" type="checkbox" ${isRegularPlan(e)?'checked':''}> 定期定額</label><fieldset><legend>費用與淨額（自動推算，可修改）</legend><div class="grid">${field('commission','手續費','number',e.commission)}${field('tax','證交稅','number',e.tax)}${field('other_fees','其他費用','number',e.other_fees)}${field('net_amount','交易淨額','number',e.net_amount)}</div><p id="fees-note" class="muted">尚未試算</p></fieldset><fieldset><legend>決策紀錄</legend><label>理由<textarea name="reason">${escape(e.reason)}</textarea></label><p>標籤</p><div class="actions">${(state.status.vocab.tags||[]).map(t=>`<label class="pill"><input type="checkbox" name="tags" value="${escape(t)}" ${(e.tags||[]).includes(t)?'checked':''}> ${escape(t)}</label>`).join('')}</div>${field('custom_tags','自訂標籤（以、分隔）','text',(e.tags||[]).filter(t=>!state.status.vocab.tags.includes(t)).join('、'))}<div class="grid">${select('emotion','情緒',['',...(state.status.vocab.emotions||[]),...((e.emotion&&!state.status.vocab.emotions.includes(e.emotion))?[e.emotion]:[])],e.emotion)}${select('confidence','信心',['','1','2','3','4','5'],String(e.confidence||''))}${field('expectation','預期','text',e.expectation)}${field('stop_loss_price','停損價','number',e.stop_loss_price)}${field('take_profit_price','停利價','number',e.take_profit_price)}${field('horizon_days','預計持有天數','number',e.horizon_days)}${field('market_context','市場狀況','text',e.market_context)}</div></fieldset><fieldset><legend>現金、股利與調整欄位</legend><div class="grid">${field('cash_amount','實收／入出金金額','number',e.cash_amount)}${field('ex_date','除息日','date',e.ex_date)}${field('dividend_per_share','每股股利','number',e.dividend_per_share)}${field('gross_dividend','扣款前金額','number',e.gross_dividend)}${field('nhi_premium','二代健保','number',e.nhi_premium)}${field('remit_fee','匯費','number',e.remit_fee)}${field('shares_change','股數增減','number',e.shares_change)}${field('split_ratio','分割比例','number',e.split_ratio)}</div></fieldset><label>備註<textarea name="note">${escape(e.note)}</textarea></label><button class="primary" type="submit">預覽將寫入的紀錄</button><div id="entry-preview"></div><p id="form-message" role="status"></p></form></section>`;
 const form=document.querySelector('#entry-form');let feeManual=false,revision=0,lastPreview=null;
 const collect=()=>{const f=new FormData(form),v={};for(const [k,value]of f){if(['tags','custom_tags'].includes(k))continue;v[k]=value;}for(const input of form.querySelectorAll('[type=number]'))v[input.name]=input.value===''?null:Number(input.value);v.confidence=v.confidence?Number(v.confidence):null;v.executed=f.has('executed');v.regular_plan=f.has('regular_plan');v.tags=[...new Set([...f.getAll('tags'),...(f.get('custom_tags')||'').split('、').map(t=>t.trim()).filter(Boolean)])];v.datetime=v.datetime+':00+08:00';if(['買','賣'].includes(v.action)){v.commission_estimated=!feeManual;v.tax_estimated=!feeManual;}else if(v.quantity==null){delete v.unit;delete v.trade_type;}if(['買','賣'].includes(v.action)){if(!feeManual&&lastPreview&&lastPreview.fee_rebate!=null&&v.commission===lastPreview.commission)v.fee_rebate=lastPreview.fee_rebate;else if(feeManual)v.fee_rebate=null;}v.schema_version=2;v.currency='TWD';v.source='網站';for(const k of ['ex_date','market','security_type'])if(!v[k])v[k]=null;return v;};
 form.querySelectorAll('[data-action]').forEach(b=>b.onclick=()=>{form.elements.action.value=b.dataset.action;form.querySelectorAll('[data-action]').forEach(x=>x.classList.toggle('selected',x===b));form.dispatchEvent(new Event('input'));});
 // 代號自動帶出名稱／市場／類型／帳戶／單位：只覆寫空白或先前自動帶出的值；手動改過的不碰。不填價格或數量。
 const AUTO_FIELDS=['name','market','security_type','account','unit'];
 const baseline=Object.fromEntries(AUTO_FIELDS.map(k=>[k,form.elements[k]?.value??'']));
 // 新建：帳戶／單位初值可被代號推斷覆寫。更正：既有欄位視為手動確認，只補空白。
 let autoPrev=original?{}:{account:baseline.account,unit:baseline.unit},applying=false,symbolTimer=0,symbolLookupSeq=0;
 form.elements.symbol.closest('label').insertAdjacentHTML('afterend','<p id="symbol-hint" class="muted"></p>');
 const hint=()=>document.querySelector('#symbol-hint');
 const markManual=name=>{if(!applying&&AUTO_FIELDS.includes(name))delete autoPrev[name];};
 for(const name of AUTO_FIELDS){const el=form.elements[name];if(!el)continue;el.addEventListener('input',()=>markManual(name));el.addEventListener('change',()=>markManual(name));}
 const writeAuto=values=>{applying=true;for(const[k,v]of Object.entries(values)){if(v==null||!form.elements[k])continue;form.elements[k].value=v;autoPrev[k]=v;}applying=false;};
 const applyProposed=proposed=>{
  if(!proposed)return;
  const current=Object.fromEntries(AUTO_FIELDS.map(k=>[k,form.elements[k]?.value??'']));
  const values={};
  for(const f of AUTO_FIELDS){if(proposed[f]==null||proposed[f]==='')continue;const cur=current[f]??'';const wasAuto=Object.hasOwn(autoPrev,f)&&cur===autoPrev[f];if(cur===''||wasAuto){values[f]=proposed[f];autoPrev[f]=proposed[f];}}
  writeAuto(values);
 };
 const revertSymbol=()=>{
  const current=Object.fromEntries(AUTO_FIELDS.map(k=>[k,form.elements[k]?.value??'']));
  const values={};for(const f of AUTO_FIELDS){if(Object.hasOwn(autoPrev,f)&&current[f]===autoPrev[f])values[f]=baseline[f]??'';}
  autoPrev={};applying=true;for(const[k,v]of Object.entries(values)){if(form.elements[k])form.elements[k].value=v;}applying=false;
  // 帳戶／單位還原後仍視為「尚未手動改」（對齊表單初值），之後再打代號可再帶出。
  autoPrev={account:form.elements.account.value,unit:form.elements.unit.value};
 };
 const runSymbolLookup=async()=>{
  const raw=form.elements.symbol.value,sym=normalizeSymbol(raw);
  if(raw!==sym){applying=true;form.elements.symbol.value=sym;applying=false;}
  const seq=++symbolLookupSeq;
  if(!sym){revertSymbol();if(hint())hint().textContent='';return;}
  if(!isCompleteSymbol(sym)){if(hint())hint().textContent='';return;}
  const local={symbol:sym,name:state.status.names?.[sym]||null,market:state.status.markets?.[sym]||null,security_type:inferSecurityType(sym),account:inferAccount(sym),unit:inferUnit(sym),found:!!state.status.names?.[sym]};
  applyProposed(local);
  if(hint())hint().textContent=holdingHint(sym)||'';
  if(local.found&&local.market)return;
  try{
   const result=await api('/api/security?symbol='+enc(sym));
   if(seq!==symbolLookupSeq||normalizeSymbol(form.elements.symbol.value)!==sym)return;
   if(result.name){(state.status.names=state.status.names||{})[sym]=result.name;}
   if(result.market){(state.status.markets=state.status.markets||{})[sym]=result.market;}
   applyProposed({symbol:sym,name:result.name,market:result.market,security_type:result.security_type||inferSecurityType(sym),account:inferAccount(sym),unit:inferUnit(sym)});
   if(hint())hint().textContent=result.found===false&&!result.name?'找不到此代號的名稱，請手動填寫':(holdingHint(sym)||'');
  }catch(err){if(seq!==symbolLookupSeq)return;if(hint()&&!form.elements.name.value)hint().textContent='找不到此代號的名稱，請手動填寫';}
 };
 form.elements.symbol.addEventListener('input',()=>{clearTimeout(symbolTimer);symbolTimer=setTimeout(runSymbolLookup,280);});
 form.elements.symbol.addEventListener('blur',()=>{clearTimeout(symbolTimer);runSymbolLookup();});
 if(form.elements.symbol.value){const s0=normalizeSymbol(form.elements.symbol.value);if(isCompleteSymbol(s0)){if(original){if(hint())hint().textContent=holdingHint(s0)||''; /* 更正：只補空白欄 */ runSymbolLookup();}else runSymbolLookup();}}
 form.addEventListener('input',async event=>{document.querySelector('#entry-preview').innerHTML='';if(['commission','tax','net_amount','other_fees'].includes(event.target.name)){feeManual=true;lastPreview=null;}const seq=++revision;if(feeManual)return;const v=collect();if(!['買','賣'].includes(v.action)||!(v.price>0&&v.quantity>0))return;try{const result=await api('/api/preview-fees',v);if(seq!==revision)return;lastPreview=result;for(const k of ['commission','tax','net_amount'])form.elements[k].value=result[k];document.querySelector('#fees-note').textContent=(result.model==='statement_full_with_rebate'?`手續費全額 ${money(result.charged)} 元，次月折讓退回 ${money(result.fee_rebate)} 元，實付 ${money(result.commission)} 元（約 6 折）`:`手續費 ${money(result.commission)} 元`)+(v.action==='賣'?`；證交稅 ${money(result.tax)} 元`:'')+'。推算費稅；手動修改後將標示為非推算。';}catch(err){document.querySelector('#fees-note').textContent=err.message;}});
 form.onsubmit=event=>{event.preventDefault();const payload=collect();document.querySelector('#entry-preview').innerHTML=json(payload)+'<button type="button" id="write-entry" class="primary">確認追加紀錄</button>';document.querySelector('#write-entry').onclick=async event=>{event.target.disabled=true;markBusy(event.target,true,'儲存中…');try{await api(original?`/api/entries/${enc(original.id)}/amend`:'/api/entries',payload);location.hash='#/history';await load();}catch(err){document.querySelector('#form-message').textContent=err.message;markBusy(event.target,false);}};};
}
async function history(query){
 let pending=null;if(query.has('pending'))pending=new Set((await api('/api/analysis?account='+enc(state.account))).patterns.pendingReviews);
 app.innerHTML=`<section data-page="history"><h1>交易紀錄</h1><form id="filters" class="card"><div class="grid">${field('search','搜尋理由或名稱')}<label>標的<select name="symbol"><option value="">全部</option>${[...new Map(filtered(state.entries).filter(e=>e.symbol).map(e=>[e.symbol,symText(e.symbol,e.name)])).entries()].sort((a,b)=>a[1].localeCompare(b[1],'zh-Hant')).map(([k,n])=>`<option value="${escape(k)}">${escape(n)}</option>`).join('')}</select></label>${select('action','動作',['',...(state.status.actions||[])])}</div><label><input name="missing" type="checkbox" ${query.has('missing')?'checked':''}> 只看缺理由</label><label><input name="pending" type="checkbox" ${query.has('pending')?'checked':''}> 只看已到 T+20 且未檢討</label></form><div id="records"></div></section>`;
 const form=document.querySelector('#filters');
 const render=()=>{const f=new FormData(form),search=String(f.get('search')).toLowerCase();let rows=filtered(state.entries).filter(e=>(!f.get('symbol')||e.symbol===f.get('symbol'))&&(!f.get('action')||e.action===f.get('action'))&&JSON.stringify(e).toLowerCase().includes(search)&&(!f.has('pending')||pending?.has(e.id)));if(f.has('missing'))rows=rows.filter(e=>!e._excluded&&e.executed&&['買','賣'].includes(e.action)&&!e.reason?.trim()&&!isRegularPlan(e));document.querySelector('#records').innerHTML=rows.slice().reverse().map(e=>entryCard(e)).join('')||empty('沒有符合條件的紀錄');if(f.has('missing'))document.querySelector('#records').innerHTML+='<h2>定期定額（不需補理由）</h2>'+filtered(state.entries).filter(isRegularPlan).map(e=>entryCard(e)).join('');};
 form.oninput=async()=>{if(form.elements.pending.checked&&!pending)pending=new Set((await api('/api/analysis?account='+enc(state.account))).patterns.pendingReviews);render();};form.onsubmit=e=>e.preventDefault();render();
}
async function analysis(){
 const a=await api('/api/analysis?account='+enc(state.account)),p=a.patterns,o=a.outcomes;
 app.innerHTML=`<section data-page="analysis"><h1>分析與回顧</h1><p>${disclaimer}</p><p class="muted">分析依頂部選擇的帳戶篩選。</p>${!p.sampleCount?empty('目前決策資料不足，先補上當時的理由、情緒或標籤，再觀察自己的決策習慣。')+link('#/history?missing=1','前往待補理由'):''}<p>${escape(o.exclusionMessage)}</p><h2>決策模式</h2>${p.summaries.map(s=>card('回顧觀察',`<p>${escape(s)}</p>`)).join('')}${table(['動作','筆數'],Object.entries(p.actions).map(([k,v])=>[escape(k),money(v)]))}${table(['標籤','筆數','占比'],p.tags.map(t=>[escape(t.tag),money(t.n),percent(t.share)]))}${table(['情緒','動作與筆數'],Object.entries(p.emotionActions).map(([k,v])=>[escape(k),escape(Object.entries(v).map(([a,n])=>`${a} ${n}`).join('、'))]))}${table(['信心','筆數'],Object.entries(p.confidence).map(([k,v])=>[escape(k),money(v)]))}<h2>結果評估</h2><p>未還原除權息；尚未到期的資料不納入結果統計。</p>${Object.entries(o.groups).map(([dim,groups])=>`<h3>${escape(({tags:'標籤',emotion:'情緒',confidence:'信心',action:'動作'})[dim])}</h3>${table(['分組','期間','樣本 n','平均','中位數','勝率'],Object.entries(groups).flatMap(([key,b])=>[5,20,60].map(n=>[escape(key),`${n} 日`,`${b[n].n} ${b[n].smallSample?'<span class="pill muted">樣本不足</span>':''}`,signed(b[n].average,true),signed(b[n].median,true),percent(b[n].winRate)])))}`).join('')}${table(['決策','5 日','20 日','60 日'],o.rows.filter(r=>filtered(state.entries).some(e=>e.id===r.id)).map(r=>[`${sym(r.symbol,state.entries.find(e=>e.id===r.id)?.name)} <small>${escape((state.entries.find(e=>e.id===r.id)?.datetime||'').slice(0,10))} ${escape(state.entries.find(e=>e.id===r.id)?.action||'')}</small>`,...[5,20,60].map(n=>r.results[n].status==='complete'?signed(r.results[n].return,true):'尚未到期／缺價格')]))}<h2>言行一致檢查</h2>${a.consistency.issues.length?table(['紀錄','事件','日期'],a.consistency.issues.map(i=>{const e=state.entries.find(x=>x.id===i.id);return [e?`${sym(e.symbol,e.name)} <small>${escape(e.action)}</small>`:escape(i.id),escape(({'short-hold':'長期計畫短期賣出','confidence-reversal':'高信心後短期賣出','stop-loss':'跌破停損價仍持有','take-profit':'達到停利價仍持有'})[i.rule]),escape(i.date||`${i.tradingDays} 個交易日`)];})):empty(a.consistency.reason)}<h2>待辦</h2><div class="actions">${link('#/history?missing=1','待補理由 '+filtered(state.entries).filter(e=>p.missingReasons.includes(e.id)).length)}${link('#/history?pending=1','待檢討 '+filtered(state.entries).filter(e=>p.pendingReviews.includes(e.id)).length)}</div><p>定期定額（不需補理由）：${filtered(state.entries).filter(isRegularPlan).length} 筆</p><h2>AI 摘要</h2><p>模式：${escape(state.status.aiMode)}。只送出去識別化資料：不含帳戶、金額、股數。</p><button id="ai">產生回顧摘要</button><div id="ai-result"></div><p class="muted">AI 產生，僅供回顧。${disclaimer}</p></section>`;
 document.querySelector('#ai').onclick=async event=>{const b=event.target;b.disabled=true;const out=document.querySelector('#ai-result');out.textContent='正在產生摘要…';try{const r=await api('/api/ai/insights',{account:state.account});out.innerHTML=`<p>${escape(r.mode)} · ${r.cached?'快取結果':'本次產生'} · 已過濾 ${money(r.dropped)} 點</p>`+r.insights.map(i=>card('回顧摘要',`<p>${escape(i.text)}</p>`)).join('');}catch(e){out.textContent=e.message;}finally{b.disabled=false;}};
}
const statusLabel = s => ({ok:'相符',warn:'需留意',fail:'不相符',skip:'未檢查'})[s]||'未知';
const checkNames=['股數','持有成本','均價','未實現損益','已實現損益','現價','匯入完整性','費率異常','現金'];
async function reconcilePage(){
 app.innerHTML=`<section data-page="reconcile"><h1>對帳</h1><form id="reconcile-form" class="card"><div class="grid">${field('date','券商檔日期（YYYYMMDD）')}${state.ledger.cashGroup?field('cash_all',state.ledger.cashGroup.label+' 交割戶實際餘額','number'):''}${Object.values(state.ledger.accounts).filter(a=>!a.combined).map(a=>field('cash_'+a.account,a.account+'交割戶實際餘額','number')).join('')}</div><div class="actions"><button type="submit">重新比對</button><button type="button" id="save-report">儲存報告</button></div><p id="report-message"></p></form><div id="checks">正在讀取…</div></section>`;
 const form=document.querySelector('#reconcile-form'),options=()=>Object.fromEntries([...new FormData(form)].filter(([,v])=>v!==''));
 const show=async()=>{const report=await api('/api/reconcile?'+new URLSearchParams(options()));document.querySelector('#checks').innerHTML=`<p>券商檔日期：${escape(report.date||'尚無檔案')}</p>`+Object.entries(report.checks).map(([k,c],i)=>card(k+' '+checkNames[i],`<strong class="${escape(c.status)}">● ${statusLabel(c.status)}</strong>${k==='R8'&&c.note?`<p class="info">ⓘ ${escape(c.note)}</p>${c.byModel?`<p class="muted">匯出檔 5 折舊紀錄 ${money(c.byModel.legacy_export_5pct)} 筆 · 對帳單全額−折讓 ${money(c.byModel.statement_full_with_rebate)} 筆</p>`:''}${(c.exceptions||[]).length?table(['標的','日期','公式','實際','推算'],c.exceptions.map(x=>{const e=state.entries.find(y=>y.id===x.id);return [sym(x.symbol,x.name),escape((e?.datetime||x.id).slice(0,10)),escape(modelLabel(x.model)),money(x.actual),money(x.expected)];})):''}`:''}${k==='R9'?(c.rows||[]).map(r=>`<p>${escape(r.label||r.account)}：本金 ${money(r.capital)} · 估計 ${money(r.estimatedCash)} · 實際 ${money(r.actual)} · 差額 ${signed(r.difference)}</p>${r.actual==null?empty('交割戶餘額未填'):''}${warning(r)}`).join(''):''}<details><summary>展開明細</summary>${detailTable(c.rows||[])}${json(Object.fromEntries(Object.entries(c).filter(([k])=>k!=='rows')))}</details>`)).join('');};
 form.onsubmit=async e=>{e.preventDefault();try{await show();}catch(err){document.querySelector('#report-message').textContent=err.message;}};
 document.querySelector('#save-report').onclick=async()=>{try{const r=await api('/api/reconcile/save',options());document.querySelector('#report-message').textContent='已儲存 '+r.file;}catch(e){document.querySelector('#report-message').textContent=e.message;}};await show();
}
function detailTable(rows){if(!rows.length)return empty('沒有明細');const keys=[...new Set(rows.flatMap(r=>Object.keys(r)))];return table(keys.map(k=>({account:'帳戶',symbol:'標的',model:'公式',charged:'全額手續費',fee_rebate:'月折讓',name:'名稱',label:'帳戶',capital:'本金',estimatedCash:'估計現金',difference:'差額',actual:'實際',expected:'推算',key:'項目',quantity:'股數',cost:'成本',broker:'券商',calculated:'重算',id:'紀錄',date:'日期',checked:'已檢查',regularPlan:'定期定額'})[k]||k),rows.map(r=>keys.map(k=>k==='symbol'?sym(r.symbol,r.name):k==='model'?escape(modelLabel(r.model)):escape(typeof r[k]==='object'?JSON.stringify(r[k]):r[k]))));}
// 匯出券商格式 CSV：富邦、ETF 分開，各三種檔（庫存明細／已實現損益／股利明細），格式同券商原始匯出檔。
function brokerExportSection(){const accounts=Object.keys(state.status?.settings?.accounts||{}).filter(a=>['富邦','ETF'].includes(a));const list=(accounts.length?accounts:['富邦','ETF']).sort((a,b)=>a==='富邦'?-1:b==='富邦'?1:0);const kinds=[['inventory','庫存明細'],['realized','已實現損益'],['dividends','股利明細']];
 return `<h2 id="broker-export-title">匯出券商格式 CSV</h2><p class="muted">與券商匯出檔同欄位、同格式（UTF-8 含 BOM，Excel 可直接開），富邦與 ETF 各自一個檔案。現價用快取收盤價，沒有就用券商檔現價，都沒有則留空。</p><div class="broker-export" aria-labelledby="broker-export-title">${list.map(a=>`<fieldset data-account="${escape(a)}"><legend>${escape(a)} 帳戶</legend><div class="actions">${kinds.map(([t,label])=>`<a class="button" data-broker-export="${t}" href="/api/export/broker?type=${t}&amp;account=${encodeURIComponent(a)}" download>${escape(a)}・${label}</a>`).join('')}</div></fieldset>`).join('')}</div>`;}
async function more(){
 const price=await api('/api/prices/status');
 app.innerHTML=`<section data-page="more"><h1>更多</h1><div class="actions">${link('#/history','紀錄')}${link('#/reconcile','對帳')}<a class="button" href="/api/export.jsonl" download="journal.jsonl">匯出 JSONL</a><a class="button" href="/api/export.csv" download="journal.csv">匯出 CSV</a></div>${brokerExportSection()}<h2 data-write>匯入舊版 JSON</h2><p data-write>先預覽，逐筆確認成交狀態與單位，再追加。</p><input id="import-file" type="file" accept=".json,application/json"><div id="migration"></div><h2>費率設定</h2><p>唯讀 settings.json · 推算，待 Kay 確認</p>${json(state.status.settings)}<h2>價格快取</h2><div id="price-status">${json(price)}</div><form id="backfill"><div class="grid">${field('symbols','代號（以、或逗號分隔）','text',filtered(state.ledger.positions).filter(p=>p.Q>0).map(p=>p.symbol).join('、'))}${field('from','回補起日','date','2026-01-01')}</div><button>回補價格</button><button type="button" id="refresh-price">更新進度</button><p id="price-message"></p></form><h2>系統狀態</h2><p>${escape(state.status.mode)} · ${escape(state.status.journal)} · ${money(state.status.count)} 筆</p><p>AI：${escape(state.status.aiMode)} · ${state.status.writable?'允許追加紀錄':'目前禁止寫入'}</p>${state.status.warnings.map(w=>empty(w)).join('')}${state.status.errors.length?card('資料壞行',json(state.status.errors)):''}</section>`;
 document.querySelector('#import-file').onchange=async event=>{const target=document.querySelector('#migration');try{const data=JSON.parse(await event.target.files[0].text());const result=await api('/api/migrate/localstorage',{preview:true,entries:Array.isArray(data)?data:data.entries});const entries=result.entries||[];target.innerHTML=json(result)+entries.map((e,i)=>`<div class="card"><p>${escape(e.datetime)} ${sym(e.symbol,e.name)} ${escape(e.action)}</p><label><input type="checkbox" data-import-index="${i}" ${e.executed?'checked':''}> 已成交</label><label>帳戶<select data-import-account="${i}"><option>富邦</option><option>ETF</option></select></label><label>單位<select data-import-unit="${i}"><option>股</option><option>張</option></select></label></div>`).join('')+(entries.length?'<button id="confirm-import">確認追加匯入紀錄</button>':'');if(entries.length)document.querySelector('#confirm-import').onclick=async event=>{event.target.disabled=true;try{for(const [i,e]of entries.entries()){e.account=target.querySelector(`[data-import-account="${i}"]`).value;e.executed=target.querySelector(`[data-import-index="${i}"]`).checked;e.unit=target.querySelector(`[data-import-unit="${i}"]`).value;}await api('/api/migrate/localstorage',{preview:false,entries});await load();}catch(err){target.append(document.createTextNode(err.message));event.target.disabled=false;}};}catch(e){target.textContent=e.message;}};
 document.querySelector('#backfill').onsubmit=async event=>{event.preventDefault();const f=new FormData(event.target);try{const result=await api('/api/prices/backfill',{symbols:String(f.get('symbols')).split(/[、,，\s]+/).filter(Boolean),from:f.get('from')});document.querySelector('#price-status').innerHTML=json(result);}catch(e){document.querySelector('#price-message').textContent=e.message;}};
 document.querySelector('#refresh-price').onclick=async()=>{try{document.querySelector('#price-status').innerHTML=json(await api('/api/prices/status'));}catch(e){document.querySelector('#price-message').textContent=e.message;}};
}
app.addEventListener('click',async event=>{
 const ed=event.target.closest('[data-edit]');if(ed){openEdit(ed.dataset.edit);return;}
 const b=event.target.closest('[data-void],[data-review]');if(!b)return;const id=b.dataset.void||b.dataset.review;const e=state.entries.find(e=>e.id===id);if(!e)return;
 const container=document.createElement('div');container.className='card';
 if(b.dataset.void)container.innerHTML='<h3>作廢紀錄</h3><p>將追加墓碑，保留原動作、日期時間及歷史。</p><form><label>作廢原因<textarea name="reason" required></textarea></label><button class="primary">確認作廢</button><button type="button" data-cancel>取消</button><p role="status"></p></form>';
 else container.innerHTML=`<h3>寫檢討</h3><p>另存為「檢討」紀錄，連結原決策。</p><form>${select('verdict','判斷',state.status.vocab.verdicts)}${select('score','評分',['','1','2','3','4','5'])}<label>學到什麼<textarea name="lesson"></textarea></label><label>補充<textarea name="note"></textarea></label><button class="primary">儲存檢討</button><button type="button" data-cancel>取消</button><p role="status"></p></form>`;
 b.closest('.card').append(container);container.querySelector('[data-cancel]').onclick=()=>container.remove();container.querySelector('form').onsubmit=async event=>{event.preventDefault();const f=Object.fromEntries(new FormData(event.target));if('score'in f)f.score=f.score?Number(f.score):null;const submit=event.target.querySelector('button');submit.disabled=true;markBusy(submit,true,b.dataset.void?'刪除中…':'儲存中…');try{await api(`/api/entries/${enc(id)}/${b.dataset.void?'void':'review'}`,b.dataset.void?f:{action:'檢討',review_of:id,outcome:f});await load();}catch(err){event.target.querySelector('[role=status]').textContent=err.message;markBusy(submit,false);}};
});
// 遠端模式：加上登出按鈕（一般表單 POST，伺服器清除會話）。唯讀：隱藏所有寫入與 AI；記帳：保留記一筆／更正／作廢／檢討，隱藏 AI、匯入、回補與存檔。
function applyMode(){const s=state.status||{};if(!s.remote&&!s.readonly)return;if(document.body.classList.contains('remote'))return;document.body.classList.add('remote');if(s.readonly)document.body.classList.add('readonly');document.querySelector('header').insertAdjacentHTML('beforeend',`<span class="badge">${s.readonly?'唯讀':'遠端記帳'}</span><form method="post" action="/logout" class="logout"><button type="submit">登出</button></form>`);}
let renderVersion=0;
async function render(){
 const version=++renderVersion;document.body.removeAttribute('data-ready');
 const hash=location.hash||'#/holdings',[path,search='']=hash.slice(1).split('?'),parts=path.split('/').map(decodeURIComponent);let page=parts[1]||'holdings';document.body.dataset.page=page;
 if(state.status?.readonly&&page==='new')page='history'; // 遠端唯讀：不提供記一筆／更正
 // 底部分頁：交易（含記一筆／紀錄／分析／對帳／更多）、庫存（含個股頁）、實現、股利；帳戶總覽在頂部。
 const tab=page==='more'?'more':TRADE_PAGES.includes(page)?'history':page==='stock'?'holdings':page;
 document.querySelectorAll('[data-tab]').forEach(a=>{if(a.dataset.tab===tab)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});
 app.innerHTML=`<section data-page="${escape(routes.some(r=>r.startsWith('#/'+page))?page:'overview')}"><p>正在載入…</p></section>`;
 try{switch(page){case'overview':await overview();break;case'new':newEntry(new URLSearchParams(search));break;case'holdings':holdings();break;case'stock':await stock(parts);break;case'history':await history(new URLSearchParams(search));break;case'analysis':await analysis();break;case'reconcile':await reconcilePage();break;case'more':await more();break;case'realized':if(parts[2]&&parts[3])realizedDetail(parts[2],parts[3]);else realizedPage();break;case'dividends':dividendsPage();break;default:await overview();}if(TRADE_PAGES.includes(page)&&version===renderVersion)app.querySelector('section')?.insertAdjacentHTML('afterbegin',subnav(page));if(version===renderVersion)window.LedgerHooks?.afterRender?.(page,app);}catch(e){app.innerHTML=`<section data-page="${escape(page)}"><h1>無法載入頁面</h1><div class="warning">${escape(e.message)}</div><button id="retry">重新載入</button></section>`;document.querySelector('#retry').onclick=()=>load();}finally{if(version===renderVersion)document.body.dataset.ready='1';}
}

// ---------- iCloud 儲存狀態：斷線或登入過期時跳出阻擋視窗，登入完成前不能記帳 ----------
const storageState = {status: null, dismissed: false, timer: null, step: 'password', prompt: '', examples: []};
const fmtTime = iso => iso ? String(iso).replace('T', ' ').slice(0, 16) : '尚未同步';
function storageBanner() {
  let el = document.querySelector('#storage-banner');
  const s = storageState.status;
  if (!s?.enabled || s.connected) { el?.remove(); document.body.classList.remove('storage-offline'); return; }
  document.body.classList.add('storage-offline');
  if (!el) { el = document.createElement('div'); el.id = 'storage-banner'; el.className = 'warning storage-banner'; el.setAttribute('role', 'alert'); document.querySelector('header').after(el); }
  el.innerHTML = `<strong>${escape(s.message)}</strong><p>目前顯示的是最後同步的本機副本（${escape(fmtTime(s.lastSyncAt || s.localCopy?.updatedAt))}），iCloud 恢復前暫停記帳。</p><button type="button" class="primary" data-storage-open>重新登入 iCloud</button>`;
  el.querySelector('[data-storage-open]').onclick = () => { storageState.dismissed = false; storageModal(); };
}
function storageModal() {
  const s = storageState.status;
  let el = document.querySelector('#storage-modal');
  if (!s?.enabled || s.connected || storageState.dismissed || s.state === 'unknown') { el?.remove(); return; }
  if (s.state === 'ICLOUD_CONFLICT' || s.state === 'ICLOUD_BUSY') { el?.remove(); return; } // 只顯示橫幅，不能靠登入解決
  if (!el) { el = document.createElement('div'); el.id = 'storage-modal'; el.className = 'modal-backdrop'; document.body.append(el); }
  else if (el.contains(document.activeElement) && el.dataset.step === storageState.step) return; // 正在輸入時不要重畫
  el.dataset.step = storageState.step;
  const q = storageState.step === 'code';
  const choices = storageState.examples.length ? `<div class="actions">${storageState.examples.map(x => `<button type="button" data-answer="${escape(x.value)}">${escape(x.label)}</button>`).join('')}</div>` : '';
  el.innerHTML = `<section class="modal" role="dialog" aria-modal="true" aria-labelledby="storage-title"><h2 id="storage-title">iCloud 已斷線或登入過期，請重新登入後再記帳</h2>
<p>${escape(s.message)}。資料放在「${escape(s.folder)}」；登入完成前不能記帳，最後同步：${escape(fmtTime(s.lastSyncAt))}。</p>
<form id="storage-form" autocomplete="off">${q ? `<p><strong>${escape(storageState.prompt)}</strong></p>${choices}<label>驗證碼<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="64" required autofocus></label><button class="primary">送出驗證碼</button>`
 : `<label>Apple ID（留空沿用上次）<input name="apple_id" type="email" autocomplete="username" maxlength="254"></label><label>Apple ID 密碼<input name="password" type="password" autocomplete="current-password" maxlength="256" required autofocus></label><p class="muted">請用一般 Apple ID 密碼（不能用 App 專用密碼）。送出後 iPhone 會跳出雙重驗證碼。密碼只交給 iCloud 連線程式，不會存進拾股的紀錄。</p><button class="primary">登入 iCloud</button>`}
<p role="status" id="storage-msg"></p></form>
<div class="actions"><button type="button" data-storage-retry>重試連線</button><button type="button" data-storage-later>先看資料（暫停記帳）</button></div>
<p class="muted">也可以在聊天傳「重新登入 iCloud」給 Jason，由他協助登入。</p></section>`;
  const msg = el.querySelector('#storage-msg'), form = el.querySelector('#storage-form');
  const submit = async data => {
    const button = form.querySelector('button.primary'); button.disabled = true; msg.textContent = q ? '驗證中…' : '登入中，請留意 iPhone 上的驗證碼…';
    try {
      const r = await api(q ? '/api/storage/icloud/verify' : '/api/storage/icloud/login', data);
      if (r.step === 'question') Object.assign(storageState, {step: 'code', prompt: r.prompt, examples: r.examples || []});
      else Object.assign(storageState, {step: 'password', prompt: '', examples: []});
      storageUpdate(r.status);
      if (r.step === 'done' && !r.status?.connected) { const m = document.querySelector('#storage-msg'); if (m) m.textContent = r.status?.message || ''; }
    } catch (e) {
      if (/逾時|重新輸入密碼|重新登入/.test(e.message)) Object.assign(storageState, {step: 'password', examples: []});
      storageModal(); const m = document.querySelector('#storage-msg'); if (m) m.textContent = e.message;
    }
  };
  form.onsubmit = event => { event.preventDefault(); const f = Object.fromEntries(new FormData(form)); form.reset(); submit(q ? {code: f.code} : {apple_id: f.apple_id || '', password: f.password}); };
  el.querySelectorAll('[data-answer]').forEach(b => b.onclick = () => submit({code: b.dataset.answer}));
  el.querySelector('[data-storage-retry]').onclick = () => checkStorage(true);
  el.querySelector('[data-storage-later]').onclick = () => { storageState.dismissed = true; el.remove(); };
}
function storageUpdate(status, reopen = false) {
  if (!status) return;
  const was = storageState.status?.connected;
  storageState.status = status; state.status.storage = status;
  if (reopen) storageState.dismissed = false;
  if (status.connected) Object.assign(storageState, {step: 'password', dismissed: false});
  storageBanner(); storageModal();
  if (was === false && status.connected && state.ledger.accounts) load();
}
async function checkStorage(force = false) {
  if (!state.status?.storage?.enabled) return;
  try { storageUpdate(await api('/api/storage/status' + (force ? '?refresh=1' : ''))); } catch {}
}
function watchStorage() {
  if (!state.status?.storage?.enabled || storageState.timer) return;
  storageUpdate(state.status.storage); checkStorage();
  storageState.timer = setInterval(() => checkStorage(), 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkStorage(); });
}
async function load(){try{const [status,journal,raw,ledger]=await Promise.all([api('/api/status'),api('/api/journal?view=resolved'),api('/api/journal?view=raw'),api('/api/ledger')]);Object.assign(state,{status,entries:journal.effective,raw:raw.entries,ledger});applyMode();watchStorage();await render();}catch(e){app.innerHTML=`<section data-page="overview"><h1>資料讀取失敗</h1><p>${escape(e.message)}</p><button id="retry">重試</button></section>`;document.querySelector('#retry').onclick=load;document.body.dataset.ready='1';}}
window.ledgerReload=load;document.querySelector('#account').value=state.account;
document.querySelector('#account').onchange=event=>{state.account=event.target.value;sessionStorage.setItem('account',state.account);render();};
window.addEventListener('hashchange',()=>{if(state.ledger.accounts)render();});
// 靜態版先顯示設定／登入畫面，準備好後由 boot.js 呼叫 ledgerReload()。
if(!window.LEDGER_STATIC)load();

// 負庫存警告上的「加入不計入」：確認後寫入 Drive 的 app-settings.json（舊的先備份），重新計算
document.addEventListener('click', async e => {
  const b = e.target.closest?.('[data-exclude]'); if (!b) return;
  const backend = window.LedgerSession?.backend; if (!backend?.saveExcluded) return;
  const symbol = b.dataset.exclude, name = b.dataset.exname || symbol;
  if (!confirm(`把「${name}」加入不計入清單？\n\n紀錄仍保留在帳本，但不再計入庫存、已實現、股利、總損益與報酬率。之後可在「更多・設定 › 不計入清單」移除。`)) return;
  b.disabled = true; b.textContent = '儲存中…';
  try { const snap = await backend.snapshot(); const list = [...snap.ex.values()].filter(x => x.symbol !== symbol); list.push({symbol, name: name !== symbol ? name : null, reason: '庫存為負，加入不計入'}); await backend.saveExcluded(list); await load(); }
  catch (err) { b.disabled = false; b.textContent = '加入不計入'; alert('儲存失敗：' + err.message); }
});
