// 自動產生（scripts/build-static.js），請勿手改。來源：src/*.js
(function(g){'use strict';const defs={},cache={};function define(id,fn){defs[id]=fn;}function require(id){if(Object.hasOwn(cache,id))return cache[id].exports;if(!defs[id])throw new Error('模組不存在：'+id);const module={exports:{}};cache[id]=module;defs[id](require,module,module.exports);return module.exports;}
define("node:fs",function(require,module,exports){
module.exports={readFileSync(){throw Object.assign(new Error("瀏覽器沒有檔案系統"),{code:"ENOENT"});},existsSync(){return false;}};
});
define("node:path",function(require,module,exports){
module.exports={join:(...a)=>a.join("/"),basename:s=>String(s).split("/").pop(),dirname:s=>String(s).split("/").slice(0,-1).join("/")||"/"};
});
define("node:crypto",function(require,module,exports){
module.exports={};
});
define("./config",function(require,module,exports){
// 瀏覽器版 src/config.js：設定檔改由記憶體中的虛擬檔案（VFS）提供（Drive 或示範資料載入後放進來）。
const VFS=globalThis.__LEDGER_VFS__||(globalThis.__LEDGER_VFS__={});
function json(file){if(!Object.hasOwn(VFS,file)){const e=new Error('找不到設定檔：'+file);e.code='ENOENT';throw e;}return structuredClone(VFS[file]);}
function nowISO(date=new Date()){return new Date(+date+28800000).toISOString().replace(/\.\d{3}Z$/,'+08:00');}
function fail(message,status=400){return Object.assign(new Error(message),{status});}
module.exports={VFS,json,nowISO,fail,assertWritable(){},ROOT:'/'};

});
define("./journal",function(require,module,exports){
const fs = require('node:fs');
function parse(text) {
 const entries=[],errors=[];
 text.split(/\r?\n/).forEach((s,i)=>{ if(!s.trim()) return; try { const e=JSON.parse(s); if(!e || typeof e!=='object' || Array.isArray(e)) throw Error('紀錄必須是物件'); entries.push({...e,schema_version:e.schema_version??1,_line:i+1}); } catch {errors.push({line:i+1,message:'無效 JSON 紀錄'});} });
 return {entries,errors};
}
function read(file) {return parse(fs.readFileSync(file,'utf8'));}
function createReader(file) {let stamp='',value; return ()=>{const s=fs.statSync(file), next=`${s.mtimeMs}:${s.size}:${s.ino}`; if(next!==stamp){value=read(file); stamp=next;} return structuredClone(value);};}
function resolve(entries) {
 const map=new Map(entries.map((e,i)=>[e.id,{...e,_line:e._line??i+1}])), children=new Map(), warnings=[],chains=[],effective=[],seen=new Set();
 for(const e of map.values()) if(e.corrects) { if(!map.has(e.corrects)) warnings.push(`更正目標不存在：${e.corrects}`); else {const a=children.get(e.corrects)||[];a.push(e);children.set(e.corrects,a);} }
 for(const [id,a] of children) if(a.length>1) warnings.push(`更正鏈分岔：${id}`);
 const choose=a=>a.slice().sort((a,b)=>a.recorded_at&&b.recorded_at ? Date.parse(a.recorded_at)-Date.parse(b.recorded_at)||a._line-b._line : a._line-b._line).at(-1);
 // 先偵測所有環，包含沒有根節點的元件。
 const bad=new Set();
 for(const e of map.values()) {const path=[],local=new Set(); let x=e; while(x){if(local.has(x.id)){path.forEach(id=>bad.add(id)); warnings.push(`更正鏈循環：${x.id}`);break;} local.add(x.id);path.push(x.id);x=map.get(x.corrects);} }
 const reviews=[];
 for(const root of map.values()) {
  if((root.corrects&&map.has(root.corrects))||bad.has(root.id)) continue;
  const history=[];let e=root;
  while(e){seen.add(e.id);history.push(e.id);const a=children.get(e.id);if(!a)break;e=choose(a);}
  chains.push({origin:root.id,ids:history,void:!!e.void});
  if(e.void)continue;
  const out={...e,_origin_id:root.id,_history:history,reviews:[]};
  if(e.action==='檢討'||e.review_of)reviews.push(out);else effective.push(out);
 }
 for(const r of reviews){const target=effective.find(e=>e._history.includes(r.review_of));if(target)target.reviews.push(r);else warnings.push(`檢討目標不在有效紀錄：${r.review_of}`);}
 const compare=(a,b)=>a<b?-1:a>b?1:0;
 effective.sort((a,b)=>compare(a.datetime||'',b.datetime||'')||compare(String(a.id),String(b.id)));
 return {effective,chains,warnings:[...new Set(warnings)]};
}
module.exports={parse,read,resolve,createReader};

});
define("./fees",function(require,module,exports){
const floor=x=>Math.floor(x+1e-9);
const sharesOf=e=>(e.quantity||0)*(e.unit==='張'?1000:1);
const securityType=e=>e.security_type||(String(e.symbol).startsWith('00')?'ETF':'股票');
function accountFees(s,a){return {commission_rate:0.001425,commission_discount:1,min_commission:20,...s,...s.accounts?.[a]};}
function estCommission(s,a,g,regular=false){const f=accountFees(s,a);return regular&&f.regular_plan_commission!=null?f.regular_plan_commission:Math.max(floor(g*f.commission_rate*f.commission_discount),f.min_commission);}
function taxRate(s,sec,tt){const t=s.tax_rates||{stock:.003,etf:.001,day_trade:.0015};return tt==='當沖'&&sec==='股票'?t.day_trade:['ETF','債券ETF'].includes(sec)?t.etf:t.stock;}
function estTax(s,sec,g,tt){return floor(g*taxRate(s,sec,tt));}
// 對帳單實收模式（settings.commission_model.statement_full_with_rebate，Kay 2026-11-03 決定）：
// 先收全額 charged = floor(成交金額×0.1425%)（最低 1 元；定期定額每筆 1 元），次月退 fee_rebate = floor(charged×0.4)，實付 commission = charged − fee_rebate（約 6 折）。
function statementFee(s,a,g,regular=false){const f=accountFees(s,a),m=s?.commission_model?.statement_full_with_rebate||{},rate=m.rebate_rate??0.4;
 const charged=regular?(f.regular_plan_commission??1):Math.max(floor(g*f.commission_rate),f.min_commission??1),fee_rebate=floor(charged*rate);return {charged,fee_rebate,commission:charged-fee_rebate};}
const usesStatementModel=s=>s?.commission_model?.for_new_entries==='statement_full_with_rebate';
// 舊紀錄（券商匯出檔）沿用 5 折；對帳單匯入的紀錄用實收模式。依 source 與 import_raw 判斷。
function commissionModelOf(e){if(['匯入:券商庫存明細','匯入:券商已實現損益'].includes(e.source))return 'legacy_export_5pct';if(e.source==='匯入:富邦對帳單')return e.import_raw&&e.import_raw['手續費']!=null?'statement_full_with_rebate':'legacy_export_5pct';return 'statement_full_with_rebate';}
function previewFees(e,s){const gross=(e.price||0)*sharesOf(e),st=usesStatementModel(s)?statementFee(s,e.account,gross,e.regular_plan):null,commission=st?st.commission:estCommission(s,e.account,gross,e.regular_plan),tax=e.action==='賣'?estTax(s,securityType(e),gross,e.trade_type):0;return {gross,commission,tax,net_amount:e.action==='賣'?floor(gross)-commission-tax-(e.other_fees||0):-(floor(gross)+commission),estimated:true,model:st?'statement_full_with_rebate':'discount',charged:st?.charged??null,fee_rebate:st?.fee_rebate??null};}
module.exports={statementFee,usesStatementModel,commissionModelOf,floor,sharesOf,securityType,estCommission,estTax,taxRate,accountFees,previewFees};

});
define("./ledger",function(require,module,exports){
const {resolve}=require('./journal');
const {sharesOf,securityType,estCommission,estTax,floor}=require('./fees');
// 年化：(1+報酬率)^(365/持有天數)−1；天數 <1 或本金歸零時不換算。
const annualize=(rate,days)=>rate==null||!(days>=1)||1+rate<=0?null:Math.pow(1+rate,365/days)-1;
function compute(entries,settings={},prices={},opts={}) {
 const asOf=opts.now!=null?+new Date(opts.now):Date.now();
 const positions=new Map(), accounts={},realized=[],warnings=[],history=[];
 const acct=a=>accounts[a]??(accounts[a]={account:a,capital:0,dividends:0,cashflow:0,fees:{buy_commission:0,buy_tax:0,sell_commission:0,sell_tax:0,other_fees:0},capitalDateUnknown:false});
 for(const e of resolve(entries).effective) {
  if(['不買','不賣','觀望','檢討'].includes(e.action)||e.executed!==true)continue;
  const a=e.account||'未指定',s=acct(a),key=a+'|'+e.symbol,act=e.action,q=sharesOf(e);
  if(['買','賣','現金股利','股票股利','分割','減資'].includes(act)&&!positions.has(key))positions.set(key,{account:a,symbol:e.symbol,name:e.name,sec:securityType(e),Q:0,C:0,lots:0,realized_ma:0,div:0});
  const p=positions.get(key);
  if(act==='買') {
   if(e.closed_lot){warnings.push(`${e.id} 已平倉買入未計持股`);continue;}
   const cost=e.net_amount!=null?-e.net_amount:(e.gross_amount??e.price*q)+(e.commission||0);
   {const t=Date.parse(e.datetime);if(Number.isFinite(t)){const base=p.Q>0&&p.openT!=null&&p.C>0?p.C:0;p.openT=base+cost>0?((p.openT||0)*base+t*cost)/(base+cost):t;}}p.Q+=q;p.C+=cost;p.lots++;s.cashflow-=cost;s.fees.buy_commission+=e.commission||0;s.fees.buy_tax+=e.tax||0;
  } else if(act==='賣') {
   const net=e.net_amount??((e.gross_amount??e.price*q)-(e.commission||0)-(e.tax||0));
   s.fees.sell_commission+=e.commission||0;s.fees.sell_tax+=e.tax||0;s.fees.other_fees+=e.other_fees||0;
   let cost,pnl;
   if(e.closed_lot){cost=e.cost_basis||0;pnl=e.realized_pnl||0;s.fees.buy_commission+=e.buy_commission||0;s.cashflow+=net-cost;}
   else {if(p.Q<q)warnings.push(`${e.id} 賣出超過持股`);cost=p.Q?p.C/p.Q*q:0;pnl=net-cost;p.Q-=q;p.C-=cost;p.realized_ma+=pnl;s.cashflow+=net;}
   realized.push({account:a,symbol:e.symbol,name:e.name,date:e.datetime.slice(0,10),id:e.id,pnl,cost,net,closed_lot:!!e.closed_lot});
  } else if(act==='入金'){s.capital+=e.cash_amount||0;if(e.datetime_estimated)s.capitalDateUnknown=true;}
  else if(act==='出金')s.capital-=Math.abs(e.cash_amount||0);
  else if(act==='現金股利'){const amt=e.cash_amount??((e.gross_dividend||0)-(e.nhi_premium||0)-(e.remit_fee||0));s.dividends+=amt;p.div+=amt;s.cashflow+=amt;}
  else if(act==='股票股利')p.Q+=e.shares_change||0;
  else if(['分割','減資'].includes(act)){if(e.shares_change!=null)p.Q+=e.shares_change;else if(e.split_ratio)p.Q=floor(p.Q*e.split_ratio);if(act==='減資'&&e.cash_amount){p.C-=e.cash_amount;s.cashflow+=e.cash_amount;}}
  else if(act==='其他調整'){s.cashflow+=e.cash_amount||0;if(p)p.Q+=e.shares_change||0;}
  if(p)history.push({id:e.id,datetime:e.datetime,account:a,symbol:e.symbol,Q:p.Q,C:p.C});
 }
 for(const s of Object.values(accounts))Object.assign(s,{cost:0,marketValue:0,unrealized:0,unrealizedGross:0,realized:realized.filter(r=>r.account===s.account).reduce((n,r)=>n+r.pnl,0),missingPrices:[]});
 for(const p of positions.values()) {
  const s=acct(p.account),value=prices[p.account+'|'+p.symbol]??prices[p.symbol],v=typeof value==='number'?{close:value}:value;
  p.average=p.Q?p.C/p.Q:0;p.dividendAdjustedCost=p.Q?(p.C-p.div)/p.Q:null;
  p.price=v?.close??null;p.priceDate=v?.date??null;p.priceSource=v?.source??null;
  p.marketValue=p.price==null?null:p.Q*p.price;p.sellCommission=p.marketValue==null?null:estCommission(settings,p.account,p.marketValue);p.sellTax=p.marketValue==null?null:estTax(settings,p.sec,p.marketValue);
  p.unrealized=p.marketValue==null?null:p.marketValue-p.sellCommission-p.sellTax-p.C;p.unrealizedGross=p.marketValue==null?null:p.marketValue-p.C;
  // 漲跌與今日損益：只有價格來源同時給前一個收盤價（TWSE/TPEx 收盤序列）時才計算；券商匯出檔只有單一價格 → null。
  p.prevClose=v?.prevClose??null;p.prevDate=v?.prevDate??null;p.change=p.price!=null&&p.prevClose!=null?p.price-p.prevClose:null;p.changePct=p.change!=null&&p.prevClose?p.change/p.prevClose:null;p.dayPnl=p.change!=null?p.Q*p.change:null;
  // 持有天數：成本加權平均買進時間（與移動平均成本一致）到 asOf；報酬率＝損益試算÷持有成本。
  p.openDate=p.Q>0&&p.openT!=null?new Date(p.openT+8*3600000).toISOString().slice(0,10):null;p.holdDays=p.Q>0&&p.openT!=null?Math.max(0,(asOf-p.openT)/86400000):null;delete p.openT;
  p.returnRate=p.unrealized!=null&&p.C>0?p.unrealized/p.C:null;p.annualized=annualize(p.returnRate,p.holdDays);
  s.cost+=p.C;if(p.Q&&p.price==null)s.missingPrices.push(p.symbol);s.marketValue+=p.marketValue||0;s.unrealized+=p.unrealized||0;s.unrealizedGross+=p.unrealizedGross||0;
 }
 for(const s of Object.values(accounts)) {s.cash=s.capital+s.cashflow;s.totalAssets=s.cash+s.marketValue;s.totalReturn=s.realized+s.unrealized+s.dividends;s.returnRate=s.capital?s.totalReturn/s.capital:null;s.utilization=s.capital?s.cost/s.capital:null;s.totalFees=Object.values(s.fees).reduce((a,b)=>a+b,0);if(s.cash<0)s.cashWarning='現金為負，可能有入金未記錄';}
 const all={account:'all',fees:{},capitalDateUnknown:Object.values(accounts).some(s=>s.capitalDateUnknown)};
 for(const k of ['capital','dividends','cashflow','cost','marketValue','unrealized','unrealizedGross','realized','cash','totalAssets','totalReturn','totalFees'])all[k]=Object.values(accounts).reduce((n,s)=>n+s[k],0);
 for(const s of Object.values(accounts))for(const [k,v]of Object.entries(s.fees))all.fees[k]=(all.fees[k]||0)+v;
 all.returnRate=all.capital?all.totalReturn/all.capital:null;all.utilization=all.capital?all.cost/all.capital:null;
 const group=fn=>{const m={};for(const r of realized){const k=fn(r);m[k]=(m[k]||0)+r.pnl;}return m;};
 // 同一個券商帳戶的多個庫存分類（settings.broker_account_group.same_broker_account）：本金與現金只在合併層級計算；
 // 分類只看持股與損益，分類報酬率僅供參考（本金分配只是 Kay 的劃分），分類層級不顯示現金、不發負現金警示。
 const bg=settings?.broker_account_group,grouped=bg?.same_broker_account&&Array.isArray(bg.members)?new Set(bg.members):null;
 const cashGroup=grouped?{label:bg.label||'同一券商帳戶',members:Object.keys(accounts).filter(a=>grouped.has(a)),capital:0,cash:0}:null;
 if(cashGroup){for(const m of cashGroup.members){const s=accounts[m];cashGroup.capital+=s.capital;cashGroup.cash+=s.cash;s.combined=true;s.returnRateNote='僅供參考';for(const k of ['cash','totalAssets','cashWarning','utilization'])delete s[k];}
  cashGroup.cashWarning=cashGroup.cash<0?'合併現金為負，可能有入金未記錄':null;}
 all.cashWarning=all.cash<0?'合併現金為負，可能有入金未記錄':null;if(cashGroup)all.cashGroup=cashGroup.label;
 return {positions:[...positions.values()],accounts,all,cashGroup,realized,realizedByAccount:group(r=>r.account),realizedByYear:group(r=>r.date.slice(0,4)),realizedBySymbol:group(r=>r.account+'|'+r.symbol),warnings,history};
}
module.exports={compute,annualize};

});
define("./vocab",function(require,module,exports){
const {json} = require('./config');
const defaults = {emotions:['冷靜','有信心','期待','興奮','貪婪','FOMO','猶豫','焦慮','害怕','不甘心','後悔','無感'],emotion_aliases:{恐懼:'害怕','貪婪/FOMO':'FOMO',平靜:'冷靜',怕:'害怕',緊張:'焦慮',怕錯過:'FOMO',自信:'有信心'},tags:['技術面','基本面','籌碼面','消息面','產業趨勢','評價','股利','資金配置','避險','停損','停利','定期定額','直覺','他人推薦'],tag_aliases:{'情緒/FOMO':'直覺','長期存股':'股利',技術面突破:'技術面',消息:'消息面',籌碼:'籌碼面',估值太高:'評價',估值便宜:'評價'},tag_alias_notes:{'情緒/FOMO':'標籤改直覺，情緒設為 FOMO'},verdicts:['對','錯','不確定']};
function loadVocab(file) { try { return {vocab:json(file),warnings:[]}; } catch(e) { if(e.code!=='ENOENT') throw e; return {vocab:defaults,warnings:['vocab.json 不存在，使用內建詞彙']}; } }
function normalize(e,v=defaults) { return {...e,emotion:[...new Set((e.tags||[]).includes('情緒/FOMO') ? ['FOMO'] : (e.emotion||'').split('、').map(x=>v.emotion_aliases?.[x.trim()] || x.trim()).filter(Boolean))].join('、'),tags:[...new Set((e.tags||[]).map(t=>v.tag_aliases?.[t]||t))]}; }
function isRegularPlan(e) { return e.regular_plan===true || (e.regular_plan===undefined && e.account==='ETF' && e.trade_type==='零股' && e.commission===1 && e.source==='匯入:券商庫存明細' && e.action==='買'); }
module.exports={defaults,loadVocab,normalize,isRegularPlan};

});
define("./schema",function(require,module,exports){
const {fail,json,nowISO}=require('./config');
const {compute}=require('./ledger');
const {sharesOf,previewFees,floor,securityType}=require('./fees');
const {isRegularPlan}=require('./vocab');
const dt={type:'string',format:'date-time'},nn={type:['number','null'],minimum:0};
const optional={schema_version:{type:'integer',minimum:1},recorded_at:dt,void:{type:'boolean'},review_of:{type:['string','null']},outcome:{type:['object','null'],properties:{reviewed_at:dt,verdict:{enum:['對','錯','不確定']},score:{type:['integer','null'],minimum:1,maximum:5},lesson:{type:'string'},note:{type:'string'}}},market:{enum:['上市','上櫃','興櫃',null]},regular_plan:{type:'boolean'},decision_ref:{type:['string','null']},horizon_days:{type:['integer','null'],minimum:1},stop_loss_price:nn,take_profit_price:nn,ex_date:{type:['string','null'],format:'date'},gross_dividend:nn,nhi_premium:nn,remit_fee:nn};
function validDate(v){return /^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;}
function validate(value,schema,at='$') {
 const errors=[];const error=m=>errors.push(`${at}：${m}`);
 const types=Array.isArray(schema.type)?schema.type:[schema.type];
 const match=t=>t===undefined || (t==='null'?value===null:t==='array'?Array.isArray(value):t==='integer'?Number.isInteger(value):t==='object'?value!==null&&typeof value==='object'&&!Array.isArray(value):t==='number'?typeof value==='number'&&Number.isFinite(value):typeof value===t);
 if(!types.some(match)){error('型別不符');return errors;}
 if(schema.enum&&!schema.enum.includes(value))error('不在允許選項中');
 if(Object.hasOwn(schema,'const')&&value!==schema.const)error('固定值不符');
 if(typeof value==='number'){if(value<schema.minimum)error('小於最小值');if(value>schema.maximum)error('大於最大值');}
 if(typeof value==='string'){
  if(schema.format==='date'&&!validDate(value))error('日期無效');
  if(schema.format==='date-time'&&(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)||!validDate(value.slice(0,10))||!Number.isFinite(Date.parse(value))))error('時間需有效且帶時區');
 }
 if(value&&typeof value==='object'&&!Array.isArray(value)){for(const k of schema.required||[])if(!Object.hasOwn(value,k))error(`缺少 ${k}`);for(const[k,s]of Object.entries(schema.properties||{}))if(Object.hasOwn(value,k))errors.push(...validate(value[k],s,`${at}.${k}`));}
 if(Array.isArray(value)&&schema.items)value.forEach((v,i)=>errors.push(...validate(v,schema.items,`${at}[${i}]`)));
 return errors;
}
function validateEntry(e,schema){const properties={...optional,...schema.properties};return validate(e,{...schema,properties});}
function prepare(input,c,existing,kind='new') {
 const template=json(c.templateFile),schema=json(c.schemaFile),base={};
 for(const[k,v]of Object.entries(template)){const t=schema.properties?.[k]?.type;base[k]=Array.isArray(v)?[]:typeof v==='boolean'?false:t==='string'?'':null;}
 const e={...base,...input,schema_version:2,recorded_at:nowISO(),currency:'TWD',source:input.source?.startsWith('匯入:舊版')||(kind==='amend'&&input.corrects&&input.source?.startsWith('匯入:'))?input.source:'網站'};
 // 更正匯入紀錄時保留原 source（費率模型、定期定額判斷與對帳依賴它），另記 edited_via。
 if(kind==='amend'&&input.corrects&&input.source?.startsWith('匯入:'))e.edited_via='網站';
 for(const k of Object.keys(e))if(k.startsWith('_')||k==='reviews')delete e[k];
 if(!e.datetime)e.datetime=nowISO();
 if(isRegularPlan(input))e.regular_plan=true;
 if(!e.security_type&&e.symbol&&['買','賣','不買','不賣','觀望','現金股利','股票股利'].includes(e.action))e.security_type=securityType(e);
 if(!e.id){const stamp=kind==='new'?e.datetime:nowISO(),stem=stamp.slice(0,10).replaceAll('-','')+'-'+stamp.slice(11,16).replace(':','')+'-'+(e.symbol||e.action);e.id=stem;let n=2;while(existing.some(x=>x.id===e.id))e.id=stem+'-'+n++;}
 if(['買','賣'].includes(e.action)&&e.executed){const p=previewFees(e,json(c.settingsFile));if(e.gross_amount==null)e.gross_amount=p.gross;
 for(const k of ['commission','tax'])if(e[k]==null){e[k]=p[k];e[k+'_estimated']=true;}
 if(e.fee_rebate==null&&p.fee_rebate!=null&&e.commission===p.commission)e.fee_rebate=p.fee_rebate;
 if(e.net_amount==null)e.net_amount=e.action==='買'?-(floor(e.gross_amount)+e.commission):floor(e.gross_amount)-e.commission-e.tax-(e.other_fees||0);
 }

 return e;
}
function business(e,existing,schema) {
 const errors=validateEntry(e,schema);
 if(!e.account)errors.push('帳戶必填');
 if(!e.datetime?.endsWith('+08:00'))errors.push('datetime 必須使用 +08:00');
 if(existing.some(x=>x.id===e.id))errors.push('id 已存在');
 for(const k of ['corrects','review_of','decision_ref'])if(e[k]&&!existing.some(x=>x.id===e[k]))errors.push(`${k} 目標不存在`);
 if(e.void&&!e.corrects)errors.push('作廢必須指定 corrects');
 if(e.action==='檢討'&&!e.review_of)errors.push('檢討必須指定 review_of');
 if(e.corrects){const {chains}=require('./journal').resolve(existing);if(chains.some(c=>c.void&&c.ids.includes(e.corrects)))errors.push('不能更正已作廢的鏈');}
 if(['買','賣'].includes(e.action)&&e.executed===true&&(!e.symbol||!(e.price>0)||!(e.quantity>0)||!['張','股'].includes(e.unit)))errors.push('成交需代號、正價格、正數量與單位');
 if(e.confidence!=null&&(!Number.isInteger(e.confidence)||e.confidence<1||e.confidence>5))errors.push('信心需為 1–5');
 if(e.action==='賣'&&e.executed&&!e.closed_lot){const before=require('./journal').resolve(existing).effective.filter(x=>!x._history.includes(e.corrects)),p=compute(before).positions.find(p=>p.account===e.account&&p.symbol===e.symbol);if(sharesOf(e)>(p?.Q||0))errors.push('賣出股數超過持股');}
 if(errors.length)throw fail(errors.join('；'),422);
 // 鎖內檢查：同一筆已被其他裝置／伺服器更正或作廢過，就不再分岔（本機 8787 與遠端同時更正同一筆時，後到者 409）。
 if(e.corrects&&existing.some(x=>x.corrects===e.corrects))throw fail('這筆紀錄剛被更正或作廢過，請重新整理後再操作',409);
}
module.exports={validate,validateEntry,prepare,business,validDate};

});
define("./autofill",function(require,module,exports){
'use strict';
/** 記一筆／更正：代號正規化與自動帶出決策（純函式，前端邏輯對齊這份）。 */

function normalizeSymbol(raw) {
  return String(raw ?? '').trim().toUpperCase();
}

/** 代號看起來完整才查（拒絕「23」這類半成品）。4 碼個股或 4–6 碼（含 00881、006208、00632R）。 */
function isCompleteSymbol(symbol) {
  return /^[0-9A-Z]{4,6}$/.test(symbol);
}

function inferSecurityType(symbol) {
  if (!symbol) return null;
  if (String(symbol).startsWith('00')) return 'ETF';
  if (/^\d{4}$/.test(symbol)) return '股票';
  return null;
}

function marketLabel(code) {
  if (code === 'TWSE' || code === '上市') return '上市';
  if (code === 'TPEX' || code === '上櫃') return '上櫃';
  return null;
}

/** 帳戶：若此代號只出現在一個帳戶就用它；否則 00→ETF、四碼→富邦。 */
function inferAccount(symbol, entries = [], positions = []) {
  const fromPos = [...new Set((positions || []).filter(p => p.symbol === symbol && p.Q > 0).map(p => p.account).filter(Boolean))];
  if (fromPos.length === 1) return fromPos[0];
  const acts = new Set(['買', '賣', '現金股利', '股票股利', '分割', '減資']);
  const fromEntries = [...new Set((entries || []).filter(e => e.symbol === symbol && e.account && acts.has(e.action)).map(e => e.account))];
  if (fromEntries.length === 1) return fromEntries[0];
  if (String(symbol).startsWith('00')) return 'ETF';
  if (/^\d{4}$/.test(symbol)) return '富邦';
  return null;
}

/** 單位：取此代號最近一筆買賣的 unit。 */
function inferUnit(symbol, entries = []) {
  const trades = (entries || [])
    .filter(e => e.symbol === symbol && ['買', '賣'].includes(e.action) && e.unit)
    .sort((a, b) => String(a.datetime).localeCompare(String(b.datetime)));
  return trades.at(-1)?.unit || null;
}

/** 賣出提示用：目前持股（不寫入數量欄）。 */
function holdingHint(symbol, positions = []) {
  const hits = (positions || []).filter(p => p.symbol === symbol && p.Q > 0);
  if (!hits.length) return '';
  return '目前持股：' + hits.map(p => `${p.account} ${Number(p.Q).toLocaleString('zh-TW')} 股`).join('、');
}

const AUTO_FIELDS = ['name', 'market', 'security_type', 'account', 'unit'];

/**
 * 只覆寫空白欄，或仍等於上次自動帶出值的欄位；手動改過的不碰。
 * @returns {{values: object, auto: object}}
 */
function applyAutoFill(current, autoPrev, proposed) {
  const values = {};
  const auto = {...(autoPrev || {})};
  for (const f of AUTO_FIELDS) {
    if (proposed[f] == null || proposed[f] === '') continue;
    const cur = current[f] ?? '';
    const wasAuto = Object.hasOwn(auto, f) && cur === auto[f];
    const empty = cur === '' || cur == null;
    if (empty || wasAuto) {
      values[f] = proposed[f];
      auto[f] = proposed[f];
    }
  }
  return {values, auto};
}

/** 代號清空時：把仍為自動帶出的欄位還原成 baseline（表單初值）。 */
function revertAutoFill(current, autoPrev, baseline = {}) {
  const values = {};
  const auto = {};
  for (const f of AUTO_FIELDS) {
    if (Object.hasOwn(autoPrev || {}, f) && (current[f] ?? '') === autoPrev[f]) {
      values[f] = baseline[f] ?? '';
    }
  }
  return {values, auto};
}

/** 組出建議值（快取／查詢結果＋帳本推斷）。lookup 可缺 name／market。 */
function proposeFromSymbol(symbol, {names = {}, markets = {}, lookup = null, entries = [], positions = []} = {}) {
  const sym = normalizeSymbol(symbol);
  if (!isCompleteSymbol(sym)) return null;
  const fromLookup = lookup && lookup.symbol === sym ? lookup : null;
  const name = fromLookup?.name || names[sym] || null;
  const market = fromLookup?.market || marketLabel(markets[sym]) || null;
  const security_type = fromLookup?.security_type || inferSecurityType(sym);
  const account = inferAccount(sym, entries, positions);
  const unit = inferUnit(sym, entries);
  return {symbol: sym, name, market, security_type, account, unit, found: !!(name || fromLookup?.found)};
}

module.exports = {
  normalizeSymbol, isCompleteSymbol, inferSecurityType, marketLabel,
  inferAccount, inferUnit, holdingHint, applyAutoFill, revertAutoFill, proposeFromSymbol, AUTO_FIELDS
};

});
define("./outcomes",function(require,module,exports){
const {normalize,isRegularPlan}=require('./vocab');
const DECISIONS=['買','賣','不買','不賣','觀望'];
const hasDecision=e=>!!(e.reason?.trim()||e.tags?.length||e.emotion?.trim());
function statistics(rows){const values=rows.map(r=>r.return).sort((a,b)=>a-b),n=values.length;return {n,average:n?values.reduce((a,b)=>a+b,0)/n:null,median:n?(values[Math.floor((n-1)/2)]+values[Math.ceil((n-1)/2)])/2:null,winRate:n?rows.filter(r=>r.correct).length/n:null,smallSample:n<5};}
async function evaluate(entries,prices,vocab){const rows=[],groups={tags:{},emotion:{},confidence:{},action:{}},excluded={regularPlan:0,missingDecision:0},to=new Date().toISOString().slice(0,10);
 for(const raw of entries){if(isRegularPlan(raw))excluded.regularPlan++;else if(!hasDecision(raw))excluded.missingDecision++;
 if(!DECISIONS.includes(raw.action)||!raw.symbol)continue;const e=normalize(raw,vocab),date=e.datetime.slice(0,10);
 // 只替可分析的決策（有理由／標籤／情緒、非定期定額）抓價格，且只抓到 60 個交易日所需的範圍（約 120 日曆天）。
 if(isRegularPlan(raw)||!hasDecision(raw)){rows.push({id:e.id,symbol:e.symbol,results:{5:{status:'excluded'},20:{status:'excluded'},60:{status:'excluded'}},eligible:false});continue;}
 const until=new Date(Date.parse(date+'T00:00:00Z')+120*86400000).toISOString().slice(0,10);let closes=[];try{closes=await prices.getCloses(e.symbol,date,until<to?until:to,e.market);}catch{}const base=e.price>0?e.price:closes.find(c=>c.date>=date)?.close,future=closes.filter(c=>c.date>date),results={};
 for(const n of [5,20,60]){const target=future[n-1];results[n]=!target||!base?{status:'pending'}:{status:'complete',date:target.date,close:target.close,return:target.close/base-1,correct:['買','不賣'].includes(e.action)?target.close/base-1>0:target.close/base-1<=0};}
 const eligible=!isRegularPlan(raw)&&hasDecision(raw);rows.push({id:e.id,symbol:e.symbol,results,eligible});
 if(eligible)for(const [dim,keys]of Object.entries({tags:e.tags||[],emotion:(e.emotion||'').split('、').filter(Boolean),confidence:e.confidence==null?[]:[e.confidence],action:[e.action]}))for(const key of keys){groups[dim][key]??={5:[],20:[],60:[]};for(const n of [5,20,60])if(results[n].status==='complete')groups[dim][key][n].push(results[n]);}
 }
 for(const dim of Object.values(groups))for(const bucket of Object.values(dim))for(const n of [5,20,60])bucket[n]=statistics(bucket[n]);
 return {rows,groups,excluded,total:entries.length,sampleCount:rows.filter(r=>r.eligible).length,note:'未還原除權息',exclusionMessage:`${entries.length} 筆中 ${excluded.missingDecision} 筆缺決策資料、${excluded.regularPlan} 筆定期定額，已排除`};
}
module.exports={evaluate,statistics,hasDecision,DECISIONS};

});
define("./patterns",function(require,module,exports){
const {normalize,isRegularPlan}=require('./vocab');
const {hasDecision,DECISIONS}=require('./outcomes');
const {sharesOf}=require('./fees');
function analyze(entries,outcomes={rows:[]},vocab){const decisions=entries.filter(e=>DECISIONS.includes(e.action)&&!isRegularPlan(e)&&hasDecision(e)).map(e=>normalize(e,vocab)),count=(fn)=>{const m={};for(const e of decisions)for(const k of [].concat(fn(e)||[]))if(k!==''&&k!=null)m[k]=(m[k]||0)+1;return m;},actions=count(e=>e.action),tags=count(e=>e.tags),confidence=count(e=>e.confidence),matrix={};
 for(const e of decisions)for(const em of (e.emotion||'').split('、').filter(Boolean)){matrix[em]??={};matrix[em][e.action]=(matrix[em][e.action]||0)+1;}
 const summaries=[];for(const action of Object.keys(actions)){const list=decisions.filter(e=>e.action===action),m={};for(const e of list)for(const t of e.tags||[])m[t]=(m[t]||0)+1;const top=Object.entries(m).sort((a,b)=>b[1]-a[1])[0];if(top)summaries.push(`你${action}時最常依據 ${top[0]}（占 ${Math.round(top[1]/list.length*100)}%）`);}
 for(const [em,m]of Object.entries(matrix)){const top=Object.entries(m).sort((a,b)=>b[1]-a[1])[0];summaries.push(`情緒為${em}時主要動作是${top[0]}（${top[1]} 筆）`);}
 const mostCommon=Object.entries(actions).sort((a,b)=>b[1]-a[1])[0];if(mostCommon)summaries.unshift(`最常見的動作是${mostCommon[0]}（${mostCommon[1]} 筆，占 ${Math.round(mostCommon[1]/decisions.length*100)}%）`);
 const confidenceAverages={};for(const action of Object.keys(actions)){const list=decisions.filter(e=>e.action===action&&e.confidence!=null);if(list.length)confidenceAverages[action]=list.reduce((n,e)=>n+e.confidence,0)/list.length;}
 const reviewed=decisions.filter(e=>e.outcome||e.reviews?.length).length;
 summaries.push(`事後檢討完成率：${decisions.length?Math.round(reviewed/decisions.length*100):0}%（${reviewed}/${decisions.length}）`);
 return {confidenceAverages,sampleCount:decisions.length,actions,tags:Object.entries(tags).map(([tag,n])=>({tag,n,share:n/decisions.length})).sort((a,b)=>b.n-a.n),emotionActions:matrix,confidence,reviewRate:decisions.length?reviewed/decisions.length:0,summaries,missingReasons:entries.filter(e=>e.executed&&['買','賣'].includes(e.action)&&!e.reason?.trim()&&!isRegularPlan(e)).map(e=>e.id),regularPlans:entries.filter(isRegularPlan).map(e=>e.id),pendingReviews:decisions.filter(e=>!e.outcome&&!e.reviews?.length&&outcomes.rows.find(r=>r.id===e.id)?.results?.[20]?.status==='complete').map(e=>e.id)};
}
async function consistency(entries,prices){const issues=[];let insufficient=0;for(const e of entries.filter(e=>e.action==='買'&&e.executed&&!isRegularPlan(e)&&(e.horizon_days>=60||(e.tags||[]).includes('長期存股')||e.confidence===5||e.stop_loss_price!=null||e.take_profit_price!=null))){let closes=[];try{closes=await prices.getCloses(e.symbol,e.datetime.slice(0,10),new Date().toISOString().slice(0,10),e.market);}catch{}if(!closes.length){insufficient++;continue;}const sells=entries.filter(s=>s.action==='賣'&&s.executed&&!s.closed_lot&&s.account===e.account&&s.symbol===e.symbol&&s.datetime>e.datetime).sort((a,b)=>a.datetime.localeCompare(b.datetime)),sell=sells[0],days=sell?closes.filter(c=>c.date>e.datetime.slice(0,10)&&c.date<=sell.datetime.slice(0,10)).length:null;
 if(sell&&(e.horizon_days>=60||(e.tags||[]).includes('長期存股'))&&days<=20)issues.push({id:e.id,rule:'short-hold',sellId:sell.id,tradingDays:days});
 if(sell&&e.confidence===5&&days<=5)issues.push({id:e.id,rule:'confidence-reversal',sellId:sell.id,tradingDays:days});
 for(const [field,rule,hit]of [['stop_loss_price','stop-loss',c=>c.close<e.stop_loss_price],['take_profit_price','take-profit',c=>c.close>=e.take_profit_price]])if(e[field]!=null){const trigger=closes.find(c=>c.date>e.datetime.slice(0,10)&&hit(c));if(trigger){const sold=sells.filter(s=>s.datetime.slice(0,10)<=trigger.date).reduce((n,s)=>n+sharesOf(s),0);if(sold<sharesOf(e))issues.push({id:e.id,rule,date:trigger.date});}}
 }return {issues,reason:insufficient?'部分紀錄缺少交易日價格，無法檢查':issues.length?'':'目前無符合規則的事件'};}
module.exports={analyze,consistency};

});
define("./csv",function(require,module,exports){
const fs=require('node:fs');
const crypto=require('node:crypto');
function num(s){if(s==null)return null;s=String(s).trim().replace(/[,，元]/g,'').replace(/−/g,'-');if(['','-','--','—'].includes(s))return null;if(/^\(.*\)$/.test(s))s='-'+s.slice(1,-1);const n=Number(s);if(!Number.isFinite(n))throw Error('CSV 數字無效');return n;}
function parse(text){text=text.replace(/^\uFEFF/,'');const rows=[];let row=[],cell='',quoted=false;
 for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}else if(c===','&&!quoted){row.push(cell.trim());cell='';}else if(c==='\n'&&!quoted){row.push(cell.trim());if(row.some(Boolean))rows.push(row);row=[];cell='';}else cell+=c;}
 if(quoted)throw Error('CSV 引號未結束');if(cell||row.length){row.push(cell.trim());rows.push(row);}const head=rows.shift()||[];return rows.map(r=>Object.fromEntries(head.map((h,i)=>[h,r[i]||''])));
}
function read(file){return parse(fs.readFileSync(file,'utf8'));}
const col=(r,...keys)=>{for(const k of keys)if(Object.hasOwn(r,k))return r[k];throw Error('CSV 缺少欄位');};
function importKeys(rows,kind){const seen=new Map();return rows.map(r=>{const inv=kind==='inventory',parts=[r['投資帳戶'],col(r,'股票代碼','代碼'),col(r,...(inv?['交易日期','日期']:['成交日期'])),... (inv?[r['庫存股數'],col(r,'成交價格','成交價'),r['持有成本']]:[r['成交股數'],r['成交價格'],r['投資成本'],r['實現損益']]).map(v=>String(num(v)??''))],base=JSON.stringify(parts),occ=seen.get(base)||0;seen.set(base,occ+1);return (inv?'inv-':'rlz-')+crypto.createHash('sha1').update([kind,...parts,occ].join('|')).digest('hex').slice(0,16);});}
function stringify(entries){const head=[...new Set(entries.flatMap(e=>Object.keys(e).filter(k=>!k.startsWith('_')&&k!=='reviews')))],cell=v=>'"'+String(v==null?'':typeof v==='object'?JSON.stringify(v):v).replaceAll('"','""')+'"';return '\uFEFF'+[head,...entries.map(e=>head.map(k=>e[k]))].map(row=>row.map(cell).join(',')).join('\r\n');}
module.exports={num,parse,read,col,importKeys,stringify};

});
define("./exclude",function(require,module,exports){
// 不計入拾股的標的（本機伺服器：config/excluded.json，可用 EXCLUDE_FILE 覆寫；靜態版：Drive 上的 app-settings.json）。
// 只影響計算；journal 原始紀錄不刪不改。
const fs=require('node:fs');
// data：{symbols:[代號字串或 {symbol,name,reason}]}（靜態版的 app-settings.json 用 excluded 欄位，同樣格式）
function parseExcluded(data){
 const list=Array.isArray(data?.symbols)?data.symbols:Array.isArray(data?.excluded)?data.excluded:[];
 const m=new Map();for(const x of list){const s=typeof x==='string'?x:x?.symbol;if(typeof s==='string'&&s.trim())m.set(s.trim().toUpperCase(),{symbol:s.trim().toUpperCase(),name:typeof x==='object'?x.name||null:null,reason:typeof x==='object'?x.reason||null:null});}
 return m;
}
function loadExcluded(file){
 let data;try{data=JSON.parse(fs.readFileSync(file,'utf8'));}catch(e){if(e.code==='ENOENT')return new Map();throw Object.assign(new Error('不計入清單格式錯誤：'+file),{status:500});}
 return parseExcluded(data);
}
const isExcluded=(e,ex)=>!!e&&typeof e.symbol==='string'&&ex.has(e.symbol.trim().toUpperCase());
const withoutExcluded=(entries,ex)=>ex.size?entries.filter(e=>!isExcluded(e,ex)):entries;
module.exports={parseExcluded,loadExcluded,isExcluded,withoutExcluded};

});
define("./broker-export",function(require,module,exports){
// 券商格式 CSV 匯出：重現富邦匯出檔（inventory／realized／dividends-<帳戶>帳戶-YYYYMMDD.csv）的欄位、格式與編碼。
// 原始檔：UTF-8 含 BOM、LF 換行、最後一行沒有換行、不加引號；金額欄是 Python 浮點字串（1429.0、18.31），股數是整數。
// 只讀日誌，不寫任何檔案。
const {resolve}=require('./journal');
const {floor,sharesOf,securityType,estCommission,estTax}=require('./fees');
const HEADERS={
 inventory:['投資帳戶','股票代碼','股票名稱','交易類型','交易日期','庫存股數','成交價格','持有成本','現價','損益試算','*年化/報酬率','手續費','証交稅','借券費','備註'],
 realized:['投資帳戶','股票代碼','股票名稱','交易類型','成交日期','成交股數','成交價格','投資成本','實現損益','*年化/報酬率','買手續費','賣手續費','証交稅','備註','借券費','利息'],
 dividends:['投資帳戶','股票代碼','股票名稱','配發日期','配發股數','配發現金','其他費用','備註'],
};
const TYPES=Object.keys(HEADERS);
const clean=x=>{const v=Math.round(x*1e4)/1e4;return Object.is(v,-0)?0:v;};
// 浮點欄：整數補 .0（1429 → 1429.0），其餘保留原小數（18.31、124.7）。
function fmtFloat(x){if(x==null||x===''||!Number.isFinite(Number(x)))return '';const v=clean(Number(x));return Number.isInteger(v)?v.toFixed(1):String(v);}
function fmtInt(x){if(x==null||!Number.isFinite(Number(x)))return '';const v=Math.round(Number(x));return String(Object.is(v,-0)?0:v);}
const dateOf=e=>String(e.datetime||'').slice(0,10);
const dayMs=864e5;
// 損益試算：券商無條件捨去「往零」（負數 −311.7 → −311），以未取整成本計；2026-11-03 檔 71 列中 70 列吻合。
const trunc=x=>Math.trunc(x+(x<0?-1e-9:1e-9));
// 年化（複利）＝ (1+報酬率)^(365/持有天數) − 1；券商在年化低於 −50% 或持有天數 ≤ 0 時顯示「-」。
function annualized(ret,days){if(!(days>0)||!Number.isFinite(ret)||ret<=-1)return '-';const a=((1+ret)**(365/days)-1)*100;return !Number.isFinite(a)||a< -50?'-':a.toFixed(2);}
const ratio=(ann,ret)=>`${ann} / ${(ret*100).toFixed(2)}%`;
function cell(v){v=v==null?'':String(v);return /[",\r\n]/.test(v)?'"'+v.replaceAll('"','""')+'"':v;}
function toCSV(type,rows){return '\uFEFF'+[HEADERS[type],...rows.map(r=>HEADERS[type].map(h=>r[h]))].map(r=>r.map(cell).join(',')).join('\n');}
function isoAsof(asof){if(!/^\d{8}$/.test(asof))throw Object.assign(Error('日期格式無效'),{status:400});return `${asof.slice(0,4)}-${asof.slice(4,6)}-${asof.slice(6)}`;}
function priceOf(prices,account,symbol){const v=prices?.[account+'|'+symbol]??prices?.[symbol];if(v==null)return null;const close=typeof v==='number'?v:v.close;return Number.isFinite(close)?close:null;}
const rawOf=(e,field)=>e.import_raw&&Object.hasOwn(e.import_raw,field)?e.import_raw:null;
// 依帳戶重播有效紀錄（更正鏈已由 resolve 取代原始紀錄），庫存以先進先出（FIFO）批次扣減。
function build(entries,{account,settings={},prices={},asof,names={},excludeIds}={}){
 if(!account)throw Object.assign(Error('請指定帳戶'),{status:400});
 const asofDate=isoAsof(asof),asofMs=Date.parse(asofDate);
 const lineOf=new Map(entries.map((e,i)=>[e.id,e._line??i+1]));
 const effective=resolve(entries).effective.filter(e=>e.executed===true&&e.account===account&&dateOf(e)&&dateOf(e)<=asofDate&&!(excludeIds&&excludeIds.has(e.id)));
 const order=e=>lineOf.get(e._origin_id)??lineOf.get(e.id)??0;
 effective.sort((a,b)=>dateOf(a).localeCompare(dateOf(b))||order(a)-order(b));
 const lots=new Map(),realized=[],dividends=[],warnings=[];
 const nameOf=e=>(typeof e.name==='string'&&e.name.trim())||names[e.symbol]||'';
 for(const e of effective){
  const q=sharesOf(e),key=e.symbol,list=lots.get(key)||[];lots.set(key,list);
  if(e.action==='買'){
   if(e.closed_lot)continue; // 已平倉的買入：成本已併入已實現損益那一筆
   const cost=e.net_amount!=null?-e.net_amount:floor(e.gross_amount??e.price*q)+(e.commission||0);
   const raw=rawOf(e,'庫存股數');
   // 券商損益試算用未取整的成交金額＋手續費（持有成本欄顯示取整後的值）。
   const exactCost=e.gross_amount!=null?e.gross_amount+(e.commission||0):cost;
   list.push({e,qty:q,orig:q,cost,exactCost,commission:e.commission||0,tax:e.tax||0,type:raw?.['交易類型']||(e.trade_type==='融資'?'融資買入':'現股買入'),date:dateOf(e),order:order(e),note:raw?.['備註']||'',lend:raw?.['借券費']});
  } else if(e.action==='賣'){
   const raw=rawOf(e,'實現損益'),gross=e.gross_amount??e.price*q;
   let cost,pnl,buyCommission,ann;
   if(e.closed_lot){cost=e.cost_basis||0;pnl=e.realized_pnl??(e.net_amount??floor(gross)-(e.commission||0)-(e.tax||0))-cost;buyCommission=e.buy_commission||0;}
   else{let need=q,heldDays=0;cost=0;buyCommission=0;
    for(const lot of list){if(!need)break;if(!lot.qty)continue;const take=Math.min(need,lot.qty),share=take/lot.orig;const c=lot.cost*share;cost+=c;buyCommission+=lot.commission*share;heldDays+=c*(Date.parse(dateOf(e))-Date.parse(lot.date))/dayMs;lot.qty-=take;need-=take;}
    if(need)warnings.push(`${e.id} 賣出股數超過庫存`);
    cost=Math.round(cost);buyCommission=Math.round(buyCommission);
    const net=e.net_amount??(floor(gross)-(e.commission||0)-(e.tax||0)-(e.other_fees||0));pnl=net-cost;
    ann=annualized(cost?pnl/cost:NaN,cost?heldDays/cost:0);}
   const ret=cost?pnl/cost:0,rawRatio=raw?.['*年化/報酬率'];
   // 匯入的已實現紀錄：買進日期不在檔內，年化沿用券商原值；其餘依 FIFO 批次的成本加權持有天數計算。
   const annText=rawRatio&&e.closed_lot&&csvNum(raw['實現損益'])===pnl&&csvNum(raw['投資成本'])===cost?rawRatio.split(' / ')[0]:(ann??'-');
   realized.push({e,order:order(e),row:{'投資帳戶':account,'股票代碼':e.symbol,'股票名稱':nameOf(e),'交易類型':raw?.['交易類型']||(e.trade_type==='融資'?'融資賣出':'現買現賣'),'成交日期':dateOf(e),'成交股數':fmtInt(q),'成交價格':fmtFloat(e.price),'投資成本':fmtFloat(cost),'實現損益':fmtFloat(pnl),'*年化/報酬率':ratio(annText,ret),'買手續費':fmtFloat(buyCommission),'賣手續費':fmtFloat(e.commission||0),'証交稅':fmtFloat(e.tax||0),'備註':raw?.['備註']||'','借券費':raw?.['借券費']!=null&&raw['借券費']!==''?raw['借券費']:'0.0','利息':raw?.['利息']!=null&&raw['利息']!==''?raw['利息']:'0.0'}});
  } else if(e.action==='現金股利'||e.action==='股票股利'){
   const raw=rawOf(e,'配發現金'),stock=e.action==='股票股利'?(e.shares_change||0):0;
   const cash=e.action==='現金股利'?(e.gross_dividend??e.cash_amount??0):0,other=(e.nhi_premium||0)+(e.remit_fee||0)+(e.other_fees||0);
   dividends.push({row:{'投資帳戶':account,'股票代碼':e.symbol,'股票名稱':nameOf(e),'配發日期':dateOf(e),'配發股數':fmtInt(stock),'配發現金':fmtFloat(cash),'其他費用':fmtFloat(other),'備註':raw?.['備註']||''}});
   if(stock>0)list.push({e,qty:stock,orig:stock,cost:0,exactCost:0,commission:0,tax:0,type:'配股',date:dateOf(e),order:order(e),note:'',lend:null});
  } else if(['分割','減資','其他調整'].includes(e.action)&&(e.shares_change||e.split_ratio))warnings.push(`${e.id} ${e.action} 未反映在券商格式庫存批次`);
 }
 const inventory=[];
 for(const list of lots.values())for(const lot of list){if(lot.qty<=0)continue;const e=lot.e,cost=Math.round(lot.cost*lot.qty/lot.orig),commission=Math.round(lot.commission*lot.qty/lot.orig),price=priceOf(prices,account,e.symbol);
  let pnl=null,ratioText='',ret=null,ann=null;
  if(price!=null){const mv=lot.qty*price;pnl=trunc(mv-estCommission(settings,account,mv)-estTax(settings,securityType(e),mv)-lot.exactCost*lot.qty/lot.orig);ret=cost?pnl/cost:0;ann=annualized(ret,(asofMs-Date.parse(lot.date))/dayMs);ratioText=ratio(ann,ret);}
  inventory.push({date:lot.date,order:lot.order,lot:{symbol:e.symbol,id:e.id,date:lot.date,type:lot.type,qty:lot.qty,orig:lot.orig,price:lot.type==='配股'?0:e.price,cost,commission,price_now:price,pnl,ret,ann:ann==null||ann==='-'?null:Number(ann)/100,trade_type:e.trade_type||null,regular_plan:!!e.regular_plan},row:{'投資帳戶':account,'股票代碼':e.symbol,'股票名稱':nameOf(e),'交易類型':lot.type,'交易日期':lot.date,'庫存股數':fmtInt(lot.qty),'成交價格':fmtFloat(lot.type==='配股'?0:e.price),'持有成本':fmtFloat(cost),'現價':price==null?'':fmtFloat(price),'損益試算':pnl==null?'':fmtFloat(pnl),'*年化/報酬率':ratioText,'手續費':fmtFloat(commission),'証交稅':fmtFloat(lot.tax),'借券費':lot.lend!=null&&lot.lend!==''?lot.lend:'0.0','備註':lot.note}});}
 inventory.sort((a,b)=>a.date.localeCompare(b.date)||a.order-b.order);
 return {lots:inventory.map(x=>x.lot),inventory:inventory.map(x=>x.row),realized:realized.map(x=>x.row),dividends:dividends.map(x=>x.row),warnings};
}
function csvNum(s){if(s==null)return null;const n=Number(String(s).replace(/,/g,''));return Number.isFinite(n)?n:null;}
function filename(type,account,asof){return `${type}-${account}帳戶-${asof}.csv`;}
function contentDisposition(name){const ascii=name.replace(/[^\x20-\x7e]/g,'').replace(/["\\]/g,'')||'export.csv';return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;}
function exportCSV(entries,type,opts){if(!TYPES.includes(type))throw Object.assign(Error('匯出類型無效'),{status:400});const r=build(entries,opts);return {csv:toCSV(type,r[type]),rows:r[type].length,filename:filename(type,opts.account,opts.asof),warnings:r.warnings};}
module.exports={HEADERS,TYPES,build,toCSV,exportCSV,filename,contentDisposition,fmtFloat,fmtInt,annualized};

});
const core={};for(const m of ["journal","fees","ledger","vocab","schema","autofill","outcomes","patterns","csv","exclude","broker-export"])core[m]=require('./'+m);core.config=require('./config');g.LedgerCore=core;})(typeof globalThis!=='undefined'?globalThis:window);
