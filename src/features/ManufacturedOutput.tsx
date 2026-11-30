import OrderReference from '@/components/OrderReference';
import QualityUnfinishedGroups from './QualityUnfinishedGroups';
import {qualityOperationLabels} from '@/utils/quality-operation-labels.mjs';
import OutputRecordLinks from './OutputRecordLinks';
import OutputDemandDetails from './OutputDemandDetails';
import ChangeoverScrapReview from './ChangeoverScrapReview';
import OutputAccounting, {type OutputAccountingState} from './OutputAccounting';
import {useEffect,useRef,useState} from 'react';
import {Dialog,Field,formatTime} from '@/components/ui';
import {inspectionValid,outputTotal} from '@/utils/manufactured-output.mjs';
import {recordingNumber} from '@/utils/production-recording-intent.mjs';
import {decimalCompare,decimalMultiply,decimalSubtract} from '@/utils/quality-quantities.mjs';
import {inspectionDraft} from '@/utils/quality-inspection.mjs';
import type {FeatureProps} from './types';
export type OutputGroup={id:string;quantity:string;missing_operations:string[];released?:string;restriction?:string};
export type OutputOperation={id:string;name:string;name_ar?:string};
const words={
 preview:['Local workflow preview — output awaits Quality and Warehouse.','معاينة محلية — الإنتاج بانتظار الجودة والمستودع.'],
 unfinished:['Unfinished output','إنتاج غير مكتمل'],missing:['Missing operations','العمليات المتبقية'],add:['Add unfinished quantity group','إضافة مجموعة كمية غير مكتملة'],
 quantity:['Quantity','الكمية'],remove:['Remove group','حذف المجموعة'],configuration:['Configure this product’s operations before recording unfinished output.','حدد عمليات هذا المنتج قبل تسجيل إنتاج غير مكتمل.'],
 original:['Technician’s original recording','التسجيل الأصلي للفني'],current:['Current recorded quantity','الكمية المسجلة الحالية'],quality:['Quality determination','قرار الجودة'],
 waiting:['Inspection required','الفحص مطلوب'],released:['Released for Warehouse handoff','مصرح بتسليمه للمستودع'],noStock:['Release does not add Warehouse stock.','التصريح لا يضيف رصيداً للمستودع.'],
 latest:['Latest Quality result','أحدث نتيجة للجودة'],finished:['Finished','مكتمل'],inspect:['Inspect / amend','فحص / تعديل'],save:['Save Quality determination','حفظ قرار الجودة'],
 rejected:['Rejected Production','إنتاج مرفوض'],reason:['Findings and reason','النتائج والسبب'],
 history:['Previous decisions','القرارات السابقة'],notice:['Quality updates','تحديثات الجودة'],read:['Mark read','تحديد كمقروء'],
 unread:['Unread','غير مقروء'],ackHelp:['Quality’s decision is already authoritative. Reading it does not approve or complete any work.','قرار الجودة نافذ بالفعل. القراءة لا تعتمد أي عمل ولا تنهيه.'],
 choose:['Select a production record','اختر سجل إنتاج'],total:['Physical output total','إجمالي الإنتاج الفعلي'],
 invalid:['Keep quantities balanced and enter a reason. Check quantities and missing operations.','حافظ على توازن الكميات وأدخل سبباً. تحقق من الكميات والعمليات المتبقية.'],
 uncertain:['The result is unconfirmed. Retry the same request before changing it.','النتيجة غير مؤكدة. أعد نفس الطلب قبل تغييره.'],
 correction:['Changing recorded quantities requires Quality reinspection. Unfinished group resizing is not available in this phase.','تغيير الكميات المسجلة يتطلب إعادة فحص الجودة. تعديل حجم مجموعات الإنتاج غير المكتمل غير متاح في هذه المرحلة.']
} as const;
export const outputText=(lang:string,key:keyof typeof words)=>words[key][lang==='ar'?1:0];
const outputUnit=(lang:string,u:string)=>lang==='ar'?({meter:'متر',piece:'قطعة',kg:'كجم'}[u]||u):u;
export function OutputGroupsEditor({groups,onChange,operations,unit,lang,quality=false,disabled=false,groupNotes=false}:{groups:OutputGroup[];onChange:(g:OutputGroup[])=>void;operations:OutputOperation[];unit:string;lang:string;quality?:boolean;disabled?:boolean;groupNotes?:boolean}){
 const label=(k:keyof typeof words)=>outputText(lang,k);
 const update=(id:string,p:Partial<OutputGroup>)=>onChange(groups.map(g=>g.id===id?{...g,...p}:g));
 return <div className="prv3-details" dir={lang==='ar'?'rtl':'ltr'}>
  {!operations.length&&<p role="status">{label('configuration')}</p>}
  {groups.map((g,i)=><fieldset key={g.id} disabled={disabled}><legend>{label('quantity')} {i+1} · {unit}</legend>
   <div className="prv3-fields"><Field label={label('quantity')}><input inputMode="decimal" value={g.quantity} onChange={e=>update(g.id,{quantity:e.target.value})}/></Field>
   {quality&&<Field label={label('released')}><input inputMode="decimal" value={g.released||'0'} onChange={e=>update(g.id,{released:e.target.value})}/></Field>}</div>
   <fieldset><legend>{label('missing')}</legend>{quality&&<small>{label('finished')}: {lang==='ar'?'لا تحدد أي عملية':'leave all operations unchecked'}</small>}
    {operations.map(o=><label className="prv3-check" key={o.id}><input type="checkbox" checked={g.missing_operations.includes(o.id)} onChange={e=>update(g.id,{missing_operations:e.target.checked?[...g.missing_operations,o.id]:g.missing_operations.filter(id=>id!==o.id)})}/>{lang==='ar'?o.name_ar||o.name:o.name}</label>)}</fieldset>
   {quality&&<Field label={lang==='ar'?'تعليمات الاسترداد أو الفصل (اختياري)':'Recovery / separation instructions (optional)'}><input maxLength={500} value={g.restriction||''} onChange={e=>update(g.id,{restriction:e.target.value})}/></Field>}
   {groupNotes&&<Field label={lang==='ar'?'ملاحظات المجموعة':'Group Notes'}><input maxLength={500} value={g.restriction||''} onChange={e=>update(g.id,{restriction:e.target.value})}/></Field>}
   <button type="button" onClick={()=>onChange(groups.filter(x=>x.id!==g.id))}>{label('remove')}</button>
  </fieldset>)}
  <button type="button" disabled={disabled||groups.length>=100||(!quality&&!operations.length)} onClick={()=>onChange([...groups,{id:crypto.randomUUID(),quantity:'',released:'0',missing_operations:[]}])}>{label('add')}</button>
 </div>;
}
type Decision={revision:string;groups:OutputGroup[];rejected:string;actual_rejected_kg?:string;reason:string};
type Row={accounting?:OutputAccountingState;id:string;entry_id:string;item_id:string;unit:string;created_at?:string;source?:{recorded_at?:string;scrap_kg?:string;startup_kg?:string;discarded_quantity?:string};product_id?:string;product_name:string;product_name_ar:string;request_code:string;item_code:string;line_name:string;shift_name:string;original:OutputGroup[];recorded:OutputGroup[];operations:Record<string,{name:string;name_ar?:string}>;revision:string;notification_revision:string;quality:Decision|null;unread:boolean;can_inspect:boolean;history:{operation:string;revision:string;at:string;actor:string;actor_name?:string;result:Decision}[]};
function Groups({groups,row,lang,showRelease=true}:{groups:OutputGroup[];row:Row;lang:string;showRelease?:boolean}){return <ul>{groups.map(g=><li key={g.id}><bdi>{g.quantity} {outputUnit(lang,row.unit)}</bdi> · {g.missing_operations.length?g.missing_operations.map(id=>lang==='ar'?row.operations[id]?.name_ar||row.operations[id]?.name:row.operations[id]?.name).join(' + '):outputText(lang,'finished')}{showRelease&&g.released&&<> · {outputText(lang,'released')}: <bdi>{g.released} {outputUnit(lang,row.unit)}</bdi></>}</li>)}</ul>}
export type OutputNotice=Row;
export function OutputDetails({row,lang,props,view='quality'}:{row:Row;lang:FeatureProps['lang'];props:FeatureProps;view?:'quality'|'production'}){return <>
 <p><strong><OrderReference reference={row.item_code || props.t('notAvailable')} item={row.item_id}/> · {lang==='ar'?row.product_name_ar||row.product_name:row.product_name}</strong></p>
 <OutputAccounting accounting={row.accounting} finding={row.quality} operations={row.operations} unit={outputUnit(lang,row.unit)} lang={lang}/>
 <h4>{outputText(lang,'original')}</h4><Groups groups={row.original} row={row} lang={lang} showRelease={false}/>
 {JSON.stringify(row.recorded)!==JSON.stringify(row.original)&&<><h4>{outputText(lang,'current')}</h4><Groups groups={row.recorded} row={row} lang={lang} showRelease={false}/></>}
 <h4>{outputText(lang,'latest')}</h4>{row.quality?<><Groups groups={row.quality.groups} row={row} lang={lang}/><p>{outputText(lang,'rejected')}: <bdi>{row.quality.rejected} {outputUnit(lang,row.unit)}</bdi></p><p dir="auto">{row.quality.reason}</p>{row.quality.actual_rejected_kg&&<p>KG: <bdi>{row.quality.actual_rejected_kg}</bdi></p>}</>:<p role="status">{outputText(lang,'waiting')}</p>}
 {row.accounting?.applied&&<details><summary>{lang==='ar'?'التصنيف المطبق محاسبياً':'Accounting classification applied'}</summary><Groups groups={row.accounting.applied.groups} row={row} lang={lang}/><p>{lang==='ar'?'هذا تصنيف محاسبي وليس إثباتاً للاستلام الفعلي.':'This is an accounting classification, not proof of physical receipt.'}</p></details>}
 <OutputRecordLinks props={props} record={{entry_id:row.entry_id,output_id:row.id,item_id:row.item_id}} omit={view}/>
 <OutputDemandDetails props={props} output={row.id}/>
 {view==='quality'&&row.source?.scrap_kg!=null&&<ChangeoverScrapReview key={row.entry_id} props={props} entry={row.entry_id}/>}
 <p>{outputText(lang,'noStock')}</p>
 {!!row.history.length&&<details><summary>{outputText(lang,'history')}</summary>{row.history.map(e=><section key={e.revision}><p><bdi>{formatTime(e.at,lang,String(props.snapshot.factory?.timezone||'UTC'))}</bdi> · {e.actor_name||e.actor} · #{e.revision}</p><p dir="auto">{e.result.reason}</p>{e.result.groups&&<Groups groups={e.result.groups} row={row} lang={lang}/>}</section>)}</details>}
 </>}
export default function ManufacturedOutput(props:FeatureProps&{entry?:string;notifications?:boolean;focusEntry?:string;related?:boolean}){
 const {snapshot:s,t,lang,entry,notifications,focusEntry}=props,factory=String(s.factory?.id||'');
 const [readDone,setReadDone]=useState(false);
 const [writeEnabled,setWriteEnabled]=useState(true);
 const [rows,setRows]=useState<Row[]>([]),[available,setAvailable]=useState(false),[page,setPage]=useState(0),[more,setMore]=useState(false),[reload,setReload]=useState(0),[selected,setSelected]=useState(''),[detail,setDetail]=useState(false),[edit,setEdit]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [groups,setGroups]=useState<OutputGroup[]>([]),[total,setTotal]=useState('0'),[rejected,setRejected]=useState('0'),[unfinishedTarget,setUnfinishedTarget]=useState('0'),[reason,setReason]=useState('');
 const [approveMode,setApproveMode]=useState(false),[manualWeight,setManualWeight]=useState(false),[weightBasis,setWeightBasis]=useState('');const editRevision=useRef<string|null>(null);
 const [requiresFollowup,setRequiresFollowup]=useState(false),[observation,setObservation]=useState(''),[requestedAction,setRequestedAction]=useState('');
 useEffect(()=>{setRequiresFollowup(false);setObservation('');setRequestedAction('');},[selected]);
 const finishedId=useRef('');
 const finishedGroups=useRef<OutputGroup[]>([]);
 const pending=useRef<string|null>(null),row=rows.find(r=>r.id===selected)||null,locked=useRef(false);
 const [ready,setReady]=useState(false),storageKey=`factory-lean:output:v2:${s.user.id}:${factory}:${notifications?'read':'quality'}`;
 const [saved,setSaved]=useState(false),[search,setSearch]=useState(''),[measured,setMeasured]=useState('');
 useEffect(()=>{setReady(false);pending.current=null;if(entry){setReady(true);return;}try{const saved=sessionStorage.getItem(storageKey);if(saved){const parsed=JSON.parse(saved);if(parsed?.command!=='manufactured_output_command'||parsed.args?.factory!==factory||!['QUALITY','ACKNOWLEDGE'].includes(parsed.args?.operation)||typeof parsed.args.request_id!=='string')throw Error();pending.current=saved;setSelected(parsed.args.target);}setReady(true);}catch{setError('pcStorageError');}},[storageKey,factory,entry]);
 const mode=entry?'entry':notifications?'notifications':'quality';
 useEffect(()=>{const abort=new AbortController();setError('');setReadDone(false);fetch('/api/manufactured-output?'+new URLSearchParams({factory,mode,page:String(page),...((entry||focusEntry)?{target:entry||focusEntry||''}:{})}),{cache:'no-store',signal:abort.signal}).then(async r=>{if(!r.ok)throw Error('dataWarning');const d=await r.json();if(!Array.isArray(d.rows))throw Error('dataWarning');setAvailable(d.available===true);setWriteEnabled(d.write_enabled!==false);setRows(d.rows);setMore(d.has_more===true);setReadDone(true);if(entry||focusEntry)setSelected(d.rows[0]?.id||'');}).catch(e=>{if(e.name!=='AbortError'){setError('dataWarning');setReadDone(true);}});return()=>abort.abort();},[factory,mode,entry,focusEntry,page,reload,s.fetchedAt]);
 const label=(k:keyof typeof words)=>outputText(lang,k);
 async function command(operation:string,payload:Record<string,unknown>){
  if(operation==='QUALITY'&&!pending.current){if(requiresFollowup&&(observation.trim().length<3||requestedAction.trim().length<3)){setError('output_reason');return;}payload={...payload,requires_followup:requiresFollowup,...(requiresFollowup?{observation,requested_action:requestedAction}:{})};}
  if(!pending.current&&!writeEnabled){setError('outputPaused');return;}
  if((!row&&!pending.current)||locked.current||!ready)return;locked.current=true;setBusy(true);setError('');setSaved(false);
  const body=pending.current||JSON.stringify({command:'manufactured_output_command',args:{factory,operation,target:row!.id,payload,expected_revision:Number(edit&&editRevision.current?editRevision.current:row!.revision),request_id:crypto.randomUUID()}});
  try{sessionStorage.setItem(storageKey,body);if(sessionStorage.getItem(storageKey)!==body)throw Error('pcStorageError');pending.current=body;
   const response=await fetch('/api/manufactured-output',{method:'POST',headers:{'Content-Type':'application/json'},body,signal:AbortSignal.timeout(20000)});const result=await response.json();
   if(!response.ok){if(result.outcome==='REJECTED'){pending.current=null;sessionStorage.removeItem(storageKey);}throw Error(response.status===401||response.status===403?'permissionError':typeof result.reason==='string'&&result.reason.startsWith('output_')?result.reason:result.error==='recordingContextChanged'?'recordingContextChanged':result.outcome==='REJECTED'?'recordingValidation':'dataWarning');}
   if(result.data?.output_id!==JSON.parse(body).args.target)throw Error('dataWarning');
   sessionStorage.removeItem(storageKey);pending.current=null;setSaved(true);setRequiresFollowup(false);setObservation('');setRequestedAction('');setEdit(false);setReload(n=>n+1);
  }catch(e){setError(e instanceof Error?e.message:'dataWarning');}finally{locked.current=false;setBusy(false);}
 }
 const failures:Record<string,[string,string]>={
  output_measured_weight:['Enter the measured weight of rejected production in KG. Keep previously recorded Production Scrap separate.','أدخل الوزن المقاس للإنتاج المرفوض بالكيلوغرام. أبقِ توالف الإنتاج المسجلة سابقاً منفصلة.'],
  output_revision:['This inspection changed. Refresh and review the latest result.','تغير هذا الفحص. حدّث الصفحة وراجع أحدث نتيجة.'],
  output_reinspection_required:['The production record changed. Refresh before inspecting it.','تغير سجل الإنتاج. حدّثه قبل الفحص.'],
  output_conservation:['The total must equal finished, unfinished and rejected quantities.','يجب أن يساوي الإجمالي مجموع المكتمل وغير المكتمل والمرفوض.'],
  output_groups:['Check each quantity group and its missing operations.','تحقق من كمية كل مجموعة والعمليات المتبقية لها.'],
  output_quantity:['Enter valid quantities in the displayed unit.','أدخل كميات صحيحة بالوحدة المعروضة.'],
  output_operations:['Select only this product’s configured operations.','حدد فقط العمليات المعرفة لهذا المنتج.'],
  output_reason:['Enter a correction reason of 3–2000 characters.','أدخل سبب التصحيح من ٣ إلى ٢٠٠٠ حرف.'],
  output_stock_unavailable:['Stock is committed, consumed or not physically identifiable. Resolve its allocation first.','المخزون محجوز أو مستهلك أو غير محدد فعلياً. عالج تخصيصه أولاً.'],
  output_quality_hold:['This output is held for Quality reconciliation. Review its Details.','هذا الإنتاج موقوف لتسوية الجودة. راجع التفاصيل.'],
  output_reconciliation_required:['Physical stock or allocated work must be reconciled. Open Details.','يجب تسوية المخزون الفعلي أو العمل المخصص. افتح التفاصيل.'],
 };
 const errorText=error==='output_paused'?t('outputPaused'):failures[error]?.[lang==='ar'?1:0]||t(error);
 const followupFields=<fieldset disabled={busy||!!pending.current}><label className="quality-followup-check"><input type="checkbox" checked={requiresFollowup} onChange={e=>setRequiresFollowup(e.target.checked)}/>{lang==='ar'?'يتطلب متابعة من الإنتاج':'Requires Production Follow-Up'}</label>{requiresFollowup&&<><Field label={lang==='ar'?'ملاحظة الجودة':'Quality Note'}><textarea maxLength={2000} value={observation} onChange={e=>setObservation(e.target.value)}/></Field><Field label={lang==='ar'?'الإجراء التصحيحي المطلوب':'Requested Production Action'}><textarea maxLength={2000} value={requestedAction} onChange={e=>setRequestedAction(e.target.value)}/></Field></>}</fieldset>;
 const recordedSummary=row?<dl className="quality-recorded-summary">{[[lang==='ar'?'إجمالي تسجيل الفني':'Original technician total',outputTotal(row.recorded),outputUnit(lang,row.unit)],[lang==='ar'?'المكتمل المسجل':'Recorded finished',outputTotal(row.recorded.filter(g=>!g.missing_operations.length)),outputUnit(lang,row.unit)],[lang==='ar'?'غير المكتمل المسجل':'Recorded unfinished',outputTotal(row.recorded.filter(g=>g.missing_operations.length)),outputUnit(lang,row.unit)],[lang==='ar'?'توالف الإنتاج المسجلة':'Production Scrap',row.source?.scrap_kg??'—','KG'],...(decimalCompare(row.source?.startup_kg,'0')===1?[[lang==='ar'?'توالف بدء التشغيل':'Startup Scrap',row.source!.startup_kg!,'KG']]:[]),...(decimalCompare(row.source?.discarded_quantity,'0')===1?[[lang==='ar'?'المدخل المستبعد':'Discarded input',row.source!.discarded_quantity!,outputUnit(lang,row.unit)]]:[])].map(([label,value,unit])=><div key={label}><dt>{label}</dt><dd><bdi>{value} {unit}</bdi></dd></div>)}</dl>:null;
 const options=row?Object.entries(row.operations).map(([id,o])=>({id,...o})):[];
 const groupTotal=(()=>{try{return outputTotal(groups);}catch{return null;}})();
 const operationLabels=qualityOperationLabels(options,s.tables.production_routing_steps||[],s.tables.work_centers||[],lang);
 const draft=row?inspectionDraft(total,rejected,groups,row.unit,options,finishedId.current,finishedGroups.current,unfinishedTarget):null;
 const rejectedQuantity=draft?.rejected??rejected;
 const hasRejection=decimalCompare(rejectedQuantity,'0')===1;
 const massValid=hasRejection?decimalCompare(measured,'0')===1:!measured||decimalCompare(measured,'0')===0;
 const product=s.tables.products?.find(p=>p.id===row?.product_id);const estimate=product?.stock_unit===row?.unit&&decimalCompare(product?.unit_weight_kg,'0')===1?decimalMultiply(rejectedQuantity,product?.unit_weight_kg):null;
 useEffect(()=>{if(!edit)return;if(decimalCompare(rejectedQuantity,'0')===0){setMeasured('0');setManualWeight(false);setWeightBasis('0');}else if(!manualWeight){setMeasured(estimate||'');setWeightBasis(rejected);}},[edit,rejected,rejectedQuantity,estimate,manualWeight]);
 const validation=draft?.error??(manualWeight&&weightBasis!==rejected?'weightReview':reason.trim().length<3||reason.length>2000?'reason':!massValid?'weight':null);
 const say=(en:string,ar:string)=>lang==='ar'?ar:en;
 const explanation=validation?({groupTotal:say('Group quantities must match the unfinished total.','يجب أن تطابق كميات المجموعات إجمالي الإنتاج غير المكتمل.'),weightReview:say('Review the measured weight after changing the rejected quantity.','راجع الوزن المقاس بعد تغيير الكمية المرفوضة.'),weight:say('Enter the actual measured rejected weight in KG; do not include earlier Production Scrap.','أدخل الوزن الفعلي المقاس للإنتاج المرفوض بالكيلوغرام دون توالف الإنتاج السابقة.'),group_scope:say('Separately tracked finished groups need reconciliation before changing their combined quantity. Open Details.','تتطلب المجموعات المكتملة المتتبعة بشكل منفصل تسوية قبل تغيير إجمالي كميتها. افتح التفاصيل.'),reason:say('Enter a correction reason (at least 3 characters).','أدخل سبب التصحيح (٣ أحرف على الأقل).'),operations:say('Select the missing operations for every unfinished group.','حدد العمليات المتبقية لكل مجموعة غير مكتملة.'),excess:say('Rejected and unfinished quantities exceed the total output.','تتجاوز الكميات المرفوضة وغير المكتملة إجمالي الإنتاج.'),whole:say('Enter whole quantities for pieces.','أدخل أعداداً صحيحة للقطع.'),quantity:say('Enter valid positive group quantities in the displayed unit.','أدخل كميات صحيحة موجبة للمجموعات بالوحدة المعروضة.')}[validation as string]):'';
 function modify(){if(!row)return;const current=row.quality?.groups||row.recorded;finishedGroups.current=current.filter(g=>!g.missing_operations.length).map(g=>({...g}));finishedId.current=current.find(g=>!g.missing_operations.length)?.id||crypto.randomUUID();setGroups(current.filter(g=>g.missing_operations.length).map(g=>({...g})));setUnfinishedTarget(outputTotal(current.filter(g=>g.missing_operations.length)));setTotal(String((row.quality as Decision&{total?:string})?.total||outputTotal([...current,{quantity:row.quality?.rejected||'0'}])));setRejected(row.quality?.rejected||'0');setManualWeight(!!row.quality?.actual_rejected_kg);setWeightBasis(row.quality?.rejected||'0');setApproveMode(false);editRevision.current=row.revision;setMeasured(row.quality?.actual_rejected_kg||'');setReason('');setEdit(true);}
 function changeUnfinished(value:string){setUnfinishedTarget(value);try{const amount=recordingNumber(value);if(amount==='0')setGroups([]);else if(groups.length<=1)setGroups([{...(groups[0]||{id:crypto.randomUUID(),missing_operations:[]}),quantity:amount}]);}catch{/* Invalid input stays visible and cannot be submitted. */}}
 function changeGroups(next:OutputGroup[]){setGroups(next);try{const sum=outputTotal(next),target=recordingNumber(unfinishedTarget);if(groupTotal===target||sum===target)setUnfinishedTarget(sum);}catch{/* Complete the new group before submitting. */}}
 function decision(values:OutputGroup[]){return values.map(g=>{const old=row?.quality?.groups.find(x=>x.id===g.id);return {...g,id:old&&(JSON.stringify([...old.missing_operations].sort())!==JSON.stringify([...g.missing_operations].sort())||(old.restriction||'')!==(g.restriction||''))?crypto.randomUUID():g.id,quantity:recordingNumber(g.quantity),released:recordingNumber(g.released||'0')};});}
 function approve(){if(!row)return;const current=row.quality?.groups||row.recorded;void command('QUALITY',{groups:decision(current.map(g=>({...g,released:g.quantity}))),rejected:row.quality?.rejected||'0',actual_rejected_kg:row.quality?.actual_rejected_kg||'0',total:outputTotal([...current,{quantity:row.quality?.rejected||'0'}]),reason:row.quality?say('Inspection confirms the current Quality result.','الفحص يؤكد نتيجة الجودة الحالية.'):say('Inspection matches the recorded result.','الفحص مطابق للنتيجة المسجلة.')});}
 if(!available&&(focusEntry||props.related)&&!error)return <p role="status">{t(readDone?'notAvailable':'loading')}</p>;
 if(!available)return error?<p role="alert">{errorText} <button onClick={()=>setReload(n=>n+1)}>{t('refresh')}</button></p>:null;
 if((entry||focusEntry)&&readDone&&!row)return props.related||focusEntry?<p role="status">{t('notAvailable')}</p>:null;
 if(entry)return row?<section><h3>{label('quality')}</h3><OutputDetails row={row} lang={lang} props={props} view="production"/></section>:null;
 if(notifications&&!rows.length&&!pending.current&&!error)return null;
 return <section dir={lang==='ar'?'rtl':'ltr'} className="quality-v2"><h3>{notifications?label('notice'):say('Inspect production output','فحص الإنتاج')}</h3>
 {saved&&<p role="status">{notifications?say('Marked as read.','تم التحديد كمقروء.'):say('Inspection saved. Warehouse receiving remains a separate action.','تم حفظ الفحص. يبقى الاستلام في المستودع إجراءً منفصلاً.')}</p>}
 {!writeEnabled&&<p role="status">{t('outputPaused')}</p>}
 {pending.current&&!edit&&<p role="alert">{label('uncertain')} <button disabled={busy||!ready} onClick={()=>void command('',{})}>{t('retry')}</button></p>}
 {error&&<p role="alert">{errorText} <button onClick={()=>setReload(n=>n+1)}>{t('refresh')}</button></p>}

 {focusEntry&&row&&<OutputDetails row={row} lang={lang} props={props}/>}
 {!focusEntry&&!notifications&&<><label>{say('Search pending inspections','بحث الفحوص المعلقة')}<input type="search" value={search} onChange={e=>setSearch(e.target.value)}/></label><div className="table-wrap"><table><thead><tr>{[say('Production','الإنتاج'),t('product'),t('quantity'),t('date'),t('status')].map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{rows.filter(r=>[r.item_code,r.product_name,r.product_name_ar].some(v=>v?.toLowerCase().includes(search.toLowerCase()))).map(r=><tr key={r.id} aria-selected={selected===r.id} onClick={()=>setSelected(r.id)}><td><button disabled={busy||!!pending.current} onClick={()=>setSelected(r.id)}><OrderReference reference={r.item_code || t('notAvailable')} item={r.item_id}/></button></td><td>{lang==='ar'?r.product_name_ar||r.product_name:r.product_name}</td><td><bdi>{outputTotal(r.recorded)} {outputUnit(lang,r.unit)}</bdi></td><td>{formatTime(r.created_at||r.source?.recorded_at||r.history[0]?.at,lang,String(s.factory?.timezone||'UTC'))}</td><td>{label('waiting')}</td></tr>)}</tbody></table></div></>}
 {!focusEntry&&notifications&&rows.map(r=><article key={r.id}><strong><bdi>{r.item_code}</bdi> · {lang==='ar'?r.product_name_ar||r.product_name:r.product_name}</strong><p>{label('original')}: {outputTotal(r.recorded)} {outputUnit(lang,r.unit)}</p><Groups groups={r.recorded} row={r} lang={lang} showRelease={false}/>{r.quality&&<><p>{say('Finished quantity change','تغير الكمية المكتملة')}: <bdi>{decimalSubtract(outputTotal(r.quality.groups.filter(g=>!g.missing_operations.length)),outputTotal(r.recorded.filter(g=>!g.missing_operations.length)))} {outputUnit(lang,r.unit)}</bdi></p><Groups groups={r.quality.groups} row={r} lang={lang}/><p>{label('rejected')}: {r.quality.rejected} {outputUnit(lang,r.unit)}</p><p dir="auto">{r.quality.reason}</p></>}<button onClick={()=>{setSelected(r.id);setDetail(true);}}>{t('historyViewDetails')}</button></article>)}
 {row&&<div className="quality-inspection-summary"><strong>{lang==='ar'?row.product_name_ar||row.product_name:row.product_name}</strong><p><OrderReference reference={row.item_code || t('notAvailable')} item={row.item_id}/> · {row.line_name} · {row.shift_name}</p>{recordedSummary}
 {notifications?<><Groups groups={row.recorded} row={row} lang={lang} showRelease={false}/>{row.quality&&<><h4>{label('latest')}</h4><Groups groups={row.quality.groups} row={row} lang={lang}/><p>{label('rejected')}: {row.quality.rejected} {outputUnit(lang,row.unit)}</p><p dir="auto">{row.quality.reason}</p></>}<button disabled={!writeEnabled||!row.unread||busy} onClick={()=>row.notification_revision&&void command('ACKNOWLEDGE',{quality_revision:Number(row.notification_revision)})}>{label('read')}</button></>:<><Groups groups={row.quality?.groups||row.recorded} row={row} lang={lang} showRelease={false}/><div className="row-actions"><button className="primary" disabled={!writeEnabled||!row.can_inspect||busy||!ready||!!pending.current} onClick={()=>{modify();setApproveMode(true);setReason(say('Inspection matches the recorded result.','الفحص مطابق للنتيجة المسجلة.'));}}>{say('Approve as Recorded','اعتماد كما سُجل')}</button><button disabled={!writeEnabled||!row.can_inspect||busy||!ready||!!pending.current} onClick={modify}>{say('Modify inspection','تعديل الفحص')}</button></div>{!row.can_inspect&&<p role="status">{t('noPermission')}</p>}</>}
 {!notifications&&row.source?.scrap_kg!=null&&!detail&&
  <ChangeoverScrapReview key={row.entry_id} props={props} entry={row.entry_id}/>}
 </div>}
 {!notifications&&!rows.length&&readDone&&<p role="status">{say('No production records awaiting inspection. Use Production History for earlier decisions.','لا توجد سجلات إنتاج بانتظار الفحص. راجع سجل الإنتاج للقرارات السابقة.')}</p>}
 {!focusEntry&&<div><button disabled={!page||!!pending.current} onClick={()=>{setPage(p=>p-1);setSelected('');}}>{t('previous')}</button><button disabled={!more||!!pending.current} onClick={()=>{setPage(p=>p+1);setSelected('');}}>{t('next')}</button></div>}
 {detail&&row&&<Dialog title={label('quality')} t={t} onClose={()=>setDetail(false)} className="prv3-dialog"><div className="prv3-body"><OutputDetails row={row} lang={lang} props={props}/></div></Dialog>}
 {edit&&row&&<Dialog title={approveMode?say('Approve as Recorded','اعتماد كما سُجل'):row.quality?say('Edit Quality Inspection','تعديل فحص الجودة'):say('Production Quality Inspection','فحص جودة الإنتاج')} t={t} busy={busy} onClose={()=>{if(!pending.current)setEdit(false);}} className="prv3-dialog quality-inspection-dialog"><div className="prv3-body" dir={lang==='ar'?'rtl':'ltr'}>
  <header className="qi-identity"><strong>{lang==='ar'?row.product_name_ar||row.product_name:row.product_name}</strong><p><span>{t('productionOrder')} <OrderReference reference={row.item_code} item={row.item_id}/></span><span>{row.line_name}</span></p></header>{recordedSummary}
  <fieldset hidden={approveMode} disabled={busy||!!pending.current||approveMode}>
  <Field label={say('Actual Total','الإجمالي الفعلي')+' · '+outputUnit(lang,row.unit)}><input inputMode="decimal" value={total} onChange={e=>setTotal(e.target.value)}/></Field><small>{say('Correct the measured total before classifying it. A recording error is not rejected material.','صحح الإجمالي المقاس قبل تصنيفه. خطأ التسجيل ليس مادة مرفوضة.')}</small>
  <div className="qi-quantities"><Field label={say('Rejected Quantity','الكمية المرفوضة')+' · '+outputUnit(lang,row.unit)}><input inputMode="decimal" value={rejected} onChange={e=>setRejected(e.target.value)}/></Field><Field label={say('Recoverable Unfinished Quantity','الكمية غير المكتملة القابلة للاسترداد')+' · '+outputUnit(lang,row.unit)}><input inputMode="decimal" value={unfinishedTarget} onChange={e=>changeUnfinished(e.target.value)}/></Field><div className="qi-rejected"><span>{say('Accepted Finished Quantity','الكمية المكتملة المقبولة')}</span><output aria-live="polite">{draft?.finished==null?say('Check quantities','تحقق من الكميات'):<bdi>{draft.finished} {outputUnit(lang,row.unit)}</bdi>}</output></div></div>
  {(decimalCompare(draft?.unfinished,'0')===1||groups.length>0)&&<QualityUnfinishedGroups groups={groups} onChange={changeGroups} operations={operationLabels} unit={outputUnit(lang,row.unit)} lang={lang}/>}
  {hasRejection&&<><Field label={say('Actual Rejected Weight (kg)','الوزن الفعلي للكمية المرفوضة (كجم)')}><input inputMode="decimal" value={measured} onChange={e=>{setMeasured(e.target.value);setManualWeight(true);setWeightBasis(rejected);}}/></Field>{manualWeight&&weightBasis!==rejected&&<p role="alert">{say('Rejected quantity changed. Review your measured weight.','تغيرت الكمية المرفوضة. راجع الوزن المقاس.')}<button type="button" onClick={()=>setWeightBasis(rejected)}>{say('Confirm measured weight','تأكيد الوزن المقاس')}</button></p>}<small>{say('Exclude previously recorded Production Scrap.','لا تضمّن توالف الإنتاج المسجلة سابقاً.')}</small></>}
  <Field label={hasRejection?say('Rejection Reason','سبب الرفض'):say('Reason for correction','سبب التصحيح')}><textarea value={reason} minLength={3} maxLength={2000} onChange={e=>setReason(e.target.value)}/></Field></fieldset>
  {approveMode&&<p>{say('Approve every recorded classification unchanged. Warehouse receipt remains separate.','اعتماد جميع التصنيفات المسجلة دون تغيير. يبقى استلام المستودع منفصلاً.')}</p>}{followupFields}
  {!approveMode&&explanation&&<p role="status">{explanation}</p>}{error&&<p role="alert">{errorText}{!pending.current&&<button onClick={()=>{setEdit(false);setReload(n=>n+1);}}>{t('refresh')}</button>}</p>}{pending.current&&!busy&&<p role="alert">{label('uncertain')}</p>}
  <details className="qi-audit"><summary>{say('Inspection history','سجل الفحص')}</summary><p>{say('Recorded at','وقت التسجيل')}: {formatTime(row.source?.recorded_at,lang,String(s.factory?.timezone||'UTC'))}</p>{row.history.map(event=><p key={event.revision}><bdi>{formatTime(event.at,lang,String(s.factory?.timezone||'UTC'))}</bdi> · #{event.revision} · <span dir="auto">{event.result.reason}</span></p>)}</details>
 </div><footer className="prv3-footer"><button type="button" disabled={busy||!!pending.current} onClick={()=>setEdit(false)}>{t('cancel')}</button><button className="primary" disabled={busy||(!pending.current&&(!writeEnabled||requiresFollowup&&(observation.trim().length<3||requestedAction.trim().length<3)||!approveMode&&!!validation))} onClick={()=>approveMode?approve():draft&&'groups' in draft&&void command('QUALITY',{groups:decision(draft.groups),rejected:draft.rejected,actual_rejected_kg:hasRejection?measured:'0',total:draft.total,reason})}>{pending.current?t('retry'):say('Save Quality Decision','حفظ قرار الجودة')}</button></footer>
 </Dialog>}
 </section>;
}
