import {useEffect, useId, useRef, useState} from 'react';
import {Field, localName} from '@/components/ui';
import {useWarehouses} from './WarehouseDefinitions';
import type {FeatureProps} from './types';

const units = {positions:'position', mass:'kg', volume:'m3', area:'m2', 'product-quantity':''} as const;
type Dimension = keyof typeof units;
type Scope = {kind:'warehouse'|'zone'; name?:string};
type Limit = {id:string; dimension:Dimension; unit:string; product?:string; value:string; source:string};
type Conversion = {constraint:string; product:string; unit:string; packaging:string; source:string; factor?:string;
  unitsPerPackage?:string; positionsPerPackage?:string; stackingRule?:string; nativeReceipt?:boolean};
type Load = {id:string; label?:string; product:string; unit:string; packaging:string; quantity:string; kind:string; source:string; movement?:string; ledger?:string};
type Opening = {at:string; complete:boolean; reference:string; differences:string; loads:Load[]};
type Evidence = {scope:Scope; limits:Limit[]; conversions:Conversion[]; opening:Opening|null};
type Revision = {revision:number; state:'draft'|'approved'; effective_at:string; evidence:Evidence};
type Movement = {ledger:string; movement:string; item:string; unit:string; kind:string; quantity:string; warehouse:string|null; posted_at:string;
  attribution_revision?:number; attribution?:{at:string; group:string; packaging:string; source:string}};
type CapacityRead = {installed:boolean; canEdit:boolean; canApprove:boolean; head:Revision|null; approved:Revision|null;
  movements:Movement[]; truncated?:boolean; review?:{state:string; missing?:string[]; opening:{occupancy:string; unit:string}[]|null;
    knownBreach:{occupancy:string; limit:string; unit:string}|null}};
type Say = (en:string, ar:string) => string;
type Item = {id:string; name:string; unit:string};
const blank = ():Evidence => ({scope:{kind:'warehouse'},limits:[{id:crypto.randomUUID(),dimension:'positions',unit:'position',value:'',source:''}],conversions:[],opening:null});
const newOpening = ():Opening => ({at:'',complete:false,reference:'',differences:'',loads:[]});
const toInput = (value:string) => value ? new Date(value).toISOString().slice(0,16) : '';
const fromInput = (value:string) => value ? new Date(value+'Z').toISOString() : '';
const unitText = (unit:string, say:Say) => ({
  position:say('positions','مواقع تخزين'),kg:say('kg','كغ'),m2:say('m²','م²'),m3:say('m³','م³'),
  meter:say('m','م'),piece:say('pieces','قطع'),
}[unit] ?? unit);
const scopeLabels = (say:Say) => ({
  positions:say('Storage positions','مواقع التخزين'), mass:say('Gross load mass','وزن الحمولة الإجمالي'),
  volume:say('Occupied volume','الحجم المشغول'), area:say('Occupied floor area','مساحة الأرضية المشغولة'),
  'product-quantity':say('Product quantity','كمية المنتج'),
});

export default function WarehouseCapacity(props:FeatureProps & {onBusyChange?:(busy:boolean)=>void}) {
  const {snapshot, lang, can} = props;
  const say:Say = (en, ar) => lang === 'ar' ? ar : en;
  const warehouses = useWarehouses(props);
  const [selected, setSelected] = useState('');
  const active = warehouses.rows.filter(w => w.active);
  const warehouse = active.find(w => w.id === selected) ?? active.find(w => w.storage_class === 'FINISHED') ?? active[0];
  const items = [...(snapshot.tables.products ?? []), ...(snapshot.tables.materials ?? [])].map(row => ({
    id:String(row.id), name:[localName(row,lang),row.code].filter(Boolean).join(' · '), unit:String(row.stock_unit ?? row.unit ?? ''),
  })).filter(item => item.unit);
  return <section className="warehouse-definitions warehouse-capacity">
    <Field label={say('Warehouse','المستودع')}><select value={warehouse?.id ?? ''} onChange={e=>setSelected(e.target.value)}
      disabled={!active.length}>
      {!active.length&&<option value="">{say('Select warehouse','اختر المستودع')}</option>}
      {active.map(w=><option key={w.id} value={w.id}>{lang==='ar' ? w.name_ar || w.name : w.name}</option>)}
    </select></Field>
    {warehouse ? <CapacityRecord key={warehouse.id} warehouse={warehouse.id} factory={String(snapshot.factory?.id)}
      canPrepare={can('settings','edit')} say={say} items={items} onBusyChange={props.onBusyChange}/> :
      <p role="status">{warehouses.ready ? say('Add an active Warehouse before configuring capacity.','أضف مستودعاً نشطاً قبل إعداد السعة.') :
        warehouses.error ? say('Warehouse settings are unavailable.','إعدادات المستودع غير متاحة.') : say('Loading warehouses…','جارٍ تحميل المستودعات…')}</p>}
  </section>;
}

function CapacityRecord({factory, warehouse, canPrepare, say, items, onBusyChange}:{
  factory:string; warehouse:string; canPrepare:boolean; say:Say; items:Item[]; onBusyChange?: (busy:boolean)=>void;
}) {
  const url = '/api/warehouses/capacity?'+new URLSearchParams({factory,warehouse});
  const [read,setRead] = useState<CapacityRead|null>(null);
  const [draft,setDraft] = useState<Evidence|null>(null);
  const [effective,setEffective] = useState('');
  const [reason,setReason] = useState('');
  const [error,setError] = useState('');
  const [notice,setNotice] = useState('');
  const [busy,setBusy] = useState(false);
  const [refresh,setRefresh] = useState(0);
  const [movementLimit,setMovementLimit] = useState(30);
  const retry = useRef<{intent:string; request:string}|null>(null);
  const pending = useRef(false);
  const label = scopeLabels(say);
  useEffect(()=>{
    const control = new AbortController();
    fetch(url,{cache:'no-store',signal:control.signal}).then(async response=>{
      if (!response.ok) throw Error(response.status===403 ? 'permissionError' : 'dataWarning');
      const payload = await response.json();
      if (!control.signal.aborted) setRead(payload);
    }).catch(e=>{if(!control.signal.aborted)setError(e.message);});
    return ()=>control.abort();
  },[url,refresh]);

  function loadDraft() {
    const record = read?.head ?? read?.approved;
    setDraft(record ? structuredClone(record.evidence) : blank());
    setEffective(record ? toInput(record.effective_at) : '');
    setReason('');
    setNotice('');
  }

  async function write(args:Record<string,unknown>) {
    if (!read?.installed || pending.current) return;
    const body = {factory,warehouse,...args};
    const intent = JSON.stringify(body);
    if (retry.current && retry.current.intent!==intent) {
      setError('capacity_request_pending');
      return;
    }
    retry.current ??= {intent,request:crypto.randomUUID()};
    pending.current=true;setBusy(true);onBusyChange?.(true);setError('');setNotice('');
    try {
      const response = await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({...body,request:retry.current.request})});
      const result = await response.json();
      if (!response.ok) {
        if (response.status < 500 || result.error === 'capacity_uninstalled') retry.current=null;
        throw Error(result.error);
      }
      retry.current=null;
      if (args.operation !== 'attribute') setDraft(null);
      setReason('');
      setNotice(args.operation==='draft' ? say('Draft saved.','حُفظت المسودة.') :
        args.operation==='approve' ? say('Evidence approved.','اعتُمدت الأدلة.') : say('Movement evidence recorded.','سُجل دليل الحركة.'));
      setRefresh(n=>n+1);
    } catch(e) {setError(e instanceof Error?e.message:'dataWarning');}
    finally {pending.current=false;setBusy(false);onBusyChange?.(false);}
  }

  function update(patch:Partial<Evidence>) {setDraft(current=>current&&({...current,...patch}));}
  const known = read?.review?.knownBreach;
  const approved = read?.approved;
  const gap = read?.review?.missing?.[0];
  const nextEvidence = gap === 'reconcile-opening' || gap === 'refresh-opening' ? say('Reconcile the physical opening.','سوِّ الرصيد الفعلي الافتتاحي.') :
    gap === 'attribute-receipts' || gap === 'attribute-departures' || gap === 'reconcile-movement-coverage' ?
    say('Verify which arrivals and departures belong to this area.','تحقق من حركات الدخول والخروج الخاصة بهذه المنطقة.') :
    gap ? say('Review physical loads and their conversion evidence.','راجع الحمولات الفعلية وأدلة التحويل الخاصة بها.') : null;
  const canEdit = Boolean(read?.canEdit && canPrepare);
  return <>
    {error&&<p role="alert">{error==='permissionError' ? say('You do not have access to this Warehouse.','لا تملك صلاحية عرض هذا المستودع.') :
      error==='capacity_revision' ? say('Evidence changed. Refresh and reopen the draft.','تغيّرت الأدلة. حدّث الصفحة وأعد فتح المسودة.') :
      error==='capacity_request_pending' ? say('Retry the previous request before changing the evidence.','أعد محاولة الطلب السابق قبل تغيير الأدلة.') :
      error==='capacity_effective' ? say('Choose an effective time after the last approved revision.','اختر وقت سريان بعد آخر إصدار معتمد.') :
      error.startsWith('capacity_') && error!=='capacity_uninstalled' ? say('Review the units, evidence references and scope.','راجع الوحدات ومراجع الأدلة والنطاق.') :
      say('The latest capacity records could not be loaded.','تعذر تحميل أحدث سجلات السعة.')} <button type="button" onClick={()=>{
        setError('');setRefresh(n=>n+1);
      }}>{say('Refresh','تحديث')}</button></p>}
    {notice&&<p role="status">{notice}</p>}
    {!read&&!error&&<p role="status">{say('Loading capacity…','جارٍ تحميل السعة…')}</p>}
    {read&&<>
      <div className="warehouse-linked-order warehouse-capacity-status">
        <strong>{approved ? say('Approved measurement evidence','أدلة قياس معتمدة') :
          read.head?.state==='draft' ? say('Draft configuration','إعداد مسودة') :
          read.head?.state==='approved' ? say('Approval scheduled','اعتماد مجدول') :
          say('Capacity not configured','السعة غير مهيأة')}</strong>
        {!read.installed&&<p>{say('Settings preview. Saving requires the pending database update.',
          'معاينة الإعدادات. يتطلب الحفظ تحديث قاعدة البيانات المعلّق.')}</p>}
        {approved?.evidence.limits.map(limit=><p key={limit.id}>{label[limit.dimension]} · <bdi dir="ltr">{limit.value}</bdi> {unitText(limit.unit,say)}</p>)}
        <p>{read.review?.state==='advisory-ready' ? say('Ready for advisory review','جاهز للمراجعة الاستشارية') :
          say('Current occupancy unavailable','الإشغال الحالي غير متاح')}</p>
        {nextEvidence&&<p>{nextEvidence}</p>}
        {read.review?.opening?.map((row,i)=><p key={i}>{say('Reconciled opening','الرصيد الفعلي الافتتاحي')} · <bdi dir="ltr">{row.occupancy}</bdi> {unitText(row.unit,say)}</p>)}
        {known&&<p role="status">{say('Opening exceeds the measured limit','الرصيد الافتتاحي يتجاوز الحد المقاس')} · <bdi dir="ltr">{known.occupancy} / {known.limit}</bdi> {unitText(known.unit,say)}</p>}
      </div>
      {!draft&&canEdit&&<button type="button" className="primary" onClick={loadDraft}>
        {read.installed ? (read.head?.state==='draft' ? say('Edit draft','تحرير المسودة') : say('Prepare configuration','إعداد السعة')) :
          say('Preview configuration','معاينة الإعداد')}
      </button>}
      {!draft&&!canEdit&&!read.canApprove&&<p>{say('An authorized settings editor can prepare configuration.','يمكن لمحرر الإعدادات المخوّل إعداد السعة.')}</p>}
      {draft&&<form onInvalid={e=>{const section=(e.target as HTMLElement).closest('details');if(section)section.open=true;}}
        onSubmit={e=>{e.preventDefault();void write({operation:'draft',expected:read.head?.revision??0,
        effective:fromInput(effective),reason,evidence:draft});}}>
        <fieldset disabled={busy}>
          <div className="warehouse-capacity-grid">
            <Field label={say('Measurement scope','نطاق القياس')}><select value={draft.scope.kind}
              onChange={e=>update({scope:e.target.value==='warehouse'?{kind:'warehouse'}:{kind:'zone',name:''}})}>
              <option value="warehouse">{say('Entire Warehouse','المستودع بالكامل')}</option><option value="zone">{say('Measured zone','منطقة مقاسة')}</option>
            </select></Field>
            {draft.scope.kind==='zone'&&<Text label={say('Zone name','اسم المنطقة')} value={draft.scope.name??''}
              onChange={name=>update({scope:{kind:'zone',name}})} />}
            <Field label={say('Effective time (UTC)','وقت السريان (UTC)')}><input type="datetime-local" dir="ltr" required value={effective}
              onChange={e=>setEffective(e.target.value)}/></Field>
          </div>
          {draft.limits.map((limit,index)=><div className="warehouse-capacity-grid" key={limit.id}>
            <Field label={say('Measurement type','نوع القياس')}><select value={limit.dimension} onChange={e=>{
              const dimension=e.target.value as Dimension;
              update({limits:draft.limits.map(x=>x.id===limit.id?{...x,dimension,unit:units[dimension],product:undefined,value:''}:x),
                conversions:draft.conversions.filter(x=>x.constraint!==limit.id)});
            }}>{Object.entries(label).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select></Field>
            {limit.dimension==='product-quantity'&&<ItemPicker say={say} items={items} value={limit.product??''} onChange={item=>
              update({limits:draft.limits.map(x=>x.id===limit.id?{...x,product:item.id,unit:item.unit}:x)})}/>}
            <Text label={say('Capacity limit','حد السعة')+(limit.unit ? ' · '+unitText(limit.unit,say) : '')} value={limit.value}
              mode="decimal" onChange={value=>update({limits:draft.limits.map(x=>x.id===limit.id?{...x,value}:x)})}/>
            <Text label={say('Measurement source','مصدر القياس')} value={limit.source}
              onChange={source=>update({limits:draft.limits.map(x=>x.id===limit.id?{...x,source}:x)})}/>
            {index>0&&<button type="button" onClick={()=>update({limits:draft.limits.filter(x=>x.id!==limit.id),
              conversions:draft.conversions.filter(x=>x.constraint!==limit.id)})}>{say('Remove dimension','إزالة البعد')}</button>}
          </div>)}
          <button type="button" onClick={()=>update({limits:[...draft.limits,blank().limits[0]]})}>{say('Add dimension','إضافة بعد')}</button>
          <details><summary>{say('Product and packaging conversions','تحويلات المنتجات والتعبئة')}</summary>
            <Conversions draft={draft} update={update} say={say} items={items} packagingId={factory+'-'+warehouse}/>
          </details>
          <details><summary>{say('Opening reconciliation','تسوية الرصيد الافتتاحي')}</summary>
            <OpeningFields draft={draft} update={update} movements={read.movements} say={say} items={items}/>
          </details>
          <Text label={say('Revision reason','سبب الإصدار')} value={reason} onChange={setReason}/>
        </fieldset>
        <footer className="receipt-actions">
          <button type="button" disabled={busy||!!retry.current} onClick={()=>setDraft(null)}>{say('Close preview','إغلاق المعاينة')}</button>
          <button className="primary" disabled={!read.installed||busy}>{say('Save draft','حفظ المسودة')}</button>
        </footer>
      </form>}
      {!draft&&read.head?.state==='draft'&&read.canApprove&&<form onSubmit={e=>{e.preventDefault();void write({
        operation:'approve',expected:read.head!.revision,effective:null,evidence:null,reason});}}>
        <details><summary>{say('Review the pending draft','مراجعة المسودة المعلّقة')}</summary>
          <p>{say('Revision','الإصدار')} <bdi dir="ltr">{read.head.revision}</bdi> ·
            {read.head.evidence.scope.kind==='zone' ? read.head.evidence.scope.name : say('Entire Warehouse','المستودع بالكامل')}</p>
          {read.head.evidence.limits.map(limit=><p key={limit.id}>{label[limit.dimension]} · <bdi dir="ltr">{limit.value}</bdi> {unitText(limit.unit,say)} · {limit.source}</p>)}
          {read.head.evidence.conversions.map((rule,i)=><p key={i}>{items.find(x=>x.id===rule.product)?.name} · {rule.packaging} · <bdi dir="ltr">{rule.unitsPerPackage ?? rule.factor}</bdi> · {rule.source}</p>)}
          {read.head.evidence.opening&&<details><summary>{say('Opening evidence','دليل الرصيد الافتتاحي')} · {read.head.evidence.opening.reference}</summary>
            <p><bdi dir="ltr">{toInput(read.head.evidence.opening.at).replace('T',' ')} UTC</bdi> · {read.head.evidence.opening.complete ?
              say('Complete physical count','جرد فعلي كامل') : read.head.evidence.opening.differences}</p>
            {read.head.evidence.opening.loads.map(load=><p key={load.id}>{items.find(x=>x.id===load.product)?.name} ·
              <bdi dir="ltr">{load.quantity}</bdi> {unitText(load.unit,say)} · {load.label || load.packaging} · {load.source}</p>)}
          </details>}
          <Text label={say('Approval reason','سبب الاعتماد')} value={reason} onChange={setReason}/>
          <button className="primary" disabled={busy}>{say('Approve evidence','اعتماد الأدلة')}</button>
        </details>
      </form>}
      <details><summary>{say('Physical movements','الحركات الفعلية')}</summary>
        <p>{say('Posted arrivals can identify a Warehouse. Pooled dispatches need verified origin and time.',
          'قد يحدد الاستلام المسجّل مستودعاً. يحتاج الصرف المجمّع إلى مصدر ووقت موثّقين.')}</p>
        {read.truncated&&<p role="status">{say('Only the most recent movements are shown. Coverage is incomplete.','تظهر أحدث الحركات فقط. التغطية غير مكتملة.')}</p>}
        {read.movements.slice(0,movementLimit).map(m=><MovementField key={m.ledger+':'+m.movement+':'+(m.attribution_revision??0)} movement={m}
          scope={approved?.evidence.scope} groups={approved?.evidence.opening?.loads??[]} editable={read.canApprove} say={say} items={items} busy={busy} write={write}/>)}
        {movementLimit<read.movements.length&&<button type="button" onClick={()=>setMovementLimit(n=>n+30)}>{say('Show more movements','عرض المزيد من الحركات')}</button>}
      </details>
    </>}
  </>;
}

function Text({label,value,onChange,mode}:{label:string;value:string;onChange:(v:string)=>void;mode?:'decimal'}) {
  return <Field label={label}><input required maxLength={240} value={value} inputMode={mode} dir={mode?'ltr':undefined}
    onChange={e=>onChange(e.target.value)}/></Field>;
}
function ItemPicker({say,items,value,onChange}:{say:Say;items:Item[];value:string;onChange:(item:Item)=>void}) {
  return <Field label={say('Product or material','المنتج أو المادة')}><select required value={value} onChange={e=>{
    const item=items.find(x=>x.id===e.target.value);
    if(item)onChange(item);
  }}><option value="">{say('Select item','اختر الصنف')}</option>
    {items.map(x=><option key={x.id} value={x.id}>{x.name} · {unitText(x.unit,say)}</option>)}
  </select></Field>;
}

type Editor = {draft:Evidence; update:(patch:Partial<Evidence>)=>void; say:Say; items:Item[]};
function Conversions({draft,update,say,items,packagingId}:Editor&{packagingId:string}) {
  const label=scopeLabels(say);
  const change=(index:number,patch:Partial<Conversion>)=>update({conversions:draft.conversions.map((x,i)=>i===index?{...x,...patch}:x)});
  return <>
    <datalist id={packagingId}>{[...new Set(draft.conversions.map(x=>x.packaging).filter(Boolean))].map(p=><option key={p} value={p}/>)}</datalist>
    {draft.conversions.map((rule,i)=>{
      const dimension=draft.limits.find(limit=>limit.id===rule.constraint)?.dimension;
      return <div className="warehouse-capacity-grid warehouse-linked-order" key={i}>
        <Field label={say('Applies to','ينطبق على')}><select required value={rule.constraint} onChange={e=>change(i,{
          constraint:e.target.value,unitsPerPackage:undefined,positionsPerPackage:undefined,stackingRule:undefined,factor:undefined,nativeReceipt:false})}>
          {draft.limits.map(limit=><option key={limit.id} value={limit.id}>{label[limit.dimension]}</option>)}</select></Field>
        <ItemPicker say={say} items={items} value={rule.product} onChange={x=>change(i,{product:x.id,unit:x.unit})}/>
        <Field label={say('Verified packaging','التعبئة الموثّقة')}><input required maxLength={100} list={packagingId}
          value={rule.packaging} onChange={e=>change(i,{packaging:e.target.value})}/></Field>
        {dimension==='positions'?<>
          <Text label={say('Stock units per package','وحدات المخزون لكل عبوة')} value={rule.unitsPerPackage??''} mode="decimal" onChange={unitsPerPackage=>change(i,{unitsPerPackage})}/>
          <Text label={say('Positions per package','مواقع التخزين لكل عبوة')} value={rule.positionsPerPackage??''} mode="decimal" onChange={positionsPerPackage=>change(i,{positionsPerPackage})}/>
          <Text label={say('Verified stacking rule','قاعدة التكديس الموثّقة')} value={rule.stackingRule??''} onChange={stackingRule=>change(i,{stackingRule})}/>
        </>:<Text label={say('Capacity used per stock unit','السعة المستخدمة لكل وحدة مخزون')} value={rule.factor??''} mode="decimal" onChange={factor=>change(i,{factor})}/>}
        <Text label={say('Conversion evidence','دليل التحويل')} value={rule.source} onChange={source=>change(i,{source})}/>
        {dimension!=='positions'&&draft.scope.kind==='warehouse'&&<label><input type="checkbox" checked={rule.nativeReceipt??false}
          onChange={e=>change(i,{nativeReceipt:e.target.checked})}/>{say('Verified for all posted receipts of this item','موثّق لكل استلام مسجّل لهذا الصنف')}</label>}
        <button type="button" onClick={()=>update({conversions:draft.conversions.filter((_,j)=>j!==i)})}>{say('Remove conversion','إزالة التحويل')}</button>
      </div>;
    })}
    <button type="button" onClick={()=>update({conversions:[...draft.conversions,{constraint:draft.limits[0].id,product:'',unit:'',packaging:'',source:''}]})}>{say('Add conversion','إضافة تحويل')}</button>
  </>;
}

function OpeningFields({draft,update,say,items,movements}:Editor&{movements:Movement[]}) {
  const opening=draft.opening;
  if (!opening) return <button type="button" onClick={()=>update({opening:newOpening()})}>{say('Prepare opening','إعداد الرصيد الافتتاحي')}</button>;
  const patch=(patch:Partial<Opening>)=>update({opening:{...opening,...patch}});
  const change=(id:string,fields:Partial<Load>)=>patch({loads:opening.loads.map(load=>load.id===id?{...load,...fields}:load)});
  const empty=():Load=>({id:crypto.randomUUID(),product:'',unit:'',quantity:'',packaging:'',kind:'finished',source:''});
  return <>
    <div className="warehouse-capacity-grid">
      <Field label={say('Physical observation time (UTC)','وقت الجرد الفعلي (UTC)')}><input type="datetime-local" dir="ltr" required
        value={opening.at ? toInput(opening.at):''} onChange={e=>patch({at:fromInput(e.target.value)})}/></Field>
      <Text label={say('Physical observation reference','مرجع الجرد الفعلي')} value={opening.reference} onChange={reference=>patch({reference})}/>
    </div>
    <p>{say('Use a physical count across all shared loads. A posted receipt can supply item and unit; confirm the quantity still present.',
      'استخدم جرداً فعلياً لكل الحمولات المشتركة. يحدد الاستلام المسجّل الصنف والوحدة؛ أكّد الكمية المتبقية فعلياً.')}</p>
    {opening.loads.map(load=><div className="warehouse-capacity-grid warehouse-linked-order" key={load.id}>
      <ItemPicker say={say} items={items} value={load.product} onChange={x=>change(load.id,{product:x.id,unit:x.unit,movement:undefined,ledger:undefined})}/>
      <Text label={say('Quantity physically present','الكمية الموجودة فعلياً')} value={load.quantity} mode="decimal" onChange={quantity=>change(load.id,{quantity})}/>
      <Text label={say('Physical group reference','مرجع المجموعة الفعلية')} value={load.label??''} onChange={label=>change(load.id,{label})}/>
      <Text label={say('Verified packaging type','نوع التعبئة الموثّق')} value={load.packaging} onChange={packaging=>change(load.id,{packaging})}/>
      <Field label={say('Physical load type','نوع الحمولة الفعلية')}><select value={load.kind} onChange={e=>change(load.id,{kind:e.target.value})}>
        <option value="finished">{say('Finished goods','منتجات جاهزة')}</option><option value="raw">{say('Raw materials','مواد خام')}</option>
        <option value="wip">{say('Work in progress','إنتاج قيد التنفيذ')}</option><option value="staging">{say('Staging','تجهيز')}</option>
        <option value="held">{say('Quality held','محجوز للجودة')}</option></select></Field>
      <Text label={say('Load evidence','دليل الحمولة')} value={load.source} onChange={source=>change(load.id,{source})}/>
      <button type="button" onClick={()=>patch({loads:opening.loads.filter(x=>x.id!==load.id)})}>{say('Remove load','إزالة الحمولة')}</button>
    </div>)}
    <div className="row-actions"><button type="button" onClick={()=>patch({loads:[...opening.loads,empty()]})}>{say('Add physical load','إضافة حمولة فعلية')}</button>
      {movements.some(m=>['receipt','opening_reference'].includes(m.kind)&&m.warehouse)&&<Field label={say('Use posted source','استخدام مصدر مسجّل')}><select value=""
        onChange={e=>{const m=movements.find(m=>m.movement===e.target.value);if(m)patch({loads:[...opening.loads,{...empty(),
          product:m.item,unit:m.unit,ledger:m.ledger,movement:m.movement,kind:m.ledger==='raw'?'raw':'finished'}]});}}>
        <option value="">{say('Select a stock source','اختر مصدر مخزون')}</option>{movements.filter(m=>['receipt','opening_reference'].includes(m.kind)&&m.warehouse&&!opening.loads.some(x=>x.movement===m.movement)).map(m=>
          <option key={m.movement} value={m.movement}>{items.find(x=>x.id===m.item)?.name} · {m.quantity} · {toInput(m.posted_at).replace('T',' ')}</option>)}</select></Field>}
    </div>
    <label><input type="checkbox" checked={opening.complete} onChange={e=>patch({complete:e.target.checked,differences:e.target.checked?'':opening.differences})}/>
      {say('All shared physical loads were reconciled','تمت تسوية جميع الحمولات الفعلية المشتركة')}</label>
    {!opening.complete&&<Text label={say('Unresolved differences','الفروقات غير المحسومة')} value={opening.differences} onChange={differences=>patch({differences})}/>}
  </>;
}

function MovementField({movement:m,scope,groups,editable,say,items,busy,write}:{
  movement:Movement; scope?:Scope; groups:Load[]; editable:boolean; say:Say; items:Item[]; busy:boolean; write:(args:Record<string,unknown>)=>Promise<void>;
}) {
  const detail=useId();
  const [at,setAt]=useState(toInput(m.attribution?.at??m.posted_at)),[group,setGroup]=useState(m.attribution?.group??''),
    [packaging,setPackaging]=useState(m.attribution?.packaging??''),[source,setSource]=useState(m.attribution?.source??''),[reason,setReason]=useState('');
  return <details className="warehouse-linked-order" id={detail}>
    <summary>{m.kind==='opening_reference'?say('Opening balance reference','مرجع الرصيد الافتتاحي'):m.kind==='receipt'?say('Receipt','استلام'):say('Departure','خروج')} · {items.find(x=>x.id===m.item)?.name} ·
      <bdi dir="ltr">{m.quantity}</bdi> {unitText(m.unit,say)}</summary>
    <p>{m.attribution ? say('Physical evidence linked','تم ربط الدليل الفعلي') : m.warehouse ? say('Warehouse destination recorded','وجهة المستودع مسجّلة') :
      say('Physical origin unresolved','المصدر الفعلي غير محدد')} · <bdi dir="ltr">{toInput(m.posted_at).replace('T',' ')} UTC</bdi></p>
    {m.kind!=='opening_reference'&&scope&&editable&&<form onSubmit={e=>{e.preventDefault();void write({operation:'attribute',ledger:m.ledger,movement:m.movement,
      expected:m.attribution_revision??0,evidence:{scope,at:fromInput(at),group,packaging,source,reason}});}}>
      <fieldset disabled={busy} className="warehouse-capacity-grid">
        <Field label={say('Verified physical time (UTC)','الوقت الفعلي الموثّق (UTC)')}><input type="datetime-local" dir="ltr" required value={at} onChange={e=>setAt(e.target.value)}/></Field>
        {groups.some(x=>x.product===m.item&&x.unit===m.unit)&&<Field label={say('Use opening group','استخدام مجموعة افتتاحية')}><select value={groups.some(x=>x.id===group)?group:''}
          onChange={e=>{const chosen=groups.find(x=>x.id===e.target.value);if(chosen){setGroup(chosen.id);setPackaging(chosen.packaging);}}}>
          <option value="">{say('Select an existing group','اختر مجموعة موجودة')}</option>
          {groups.filter(x=>x.product===m.item&&x.unit===m.unit).map(x=><option key={x.id} value={x.id}>{x.label||x.source} · {x.packaging}</option>)}
        </select></Field>}
        <Text label={say('Physical packing group','مجموعة التعبئة الفعلية')} value={group} onChange={setGroup}/>
        <Text label={say('Verified packaging','التعبئة الموثّقة')} value={packaging} onChange={setPackaging}/>
        <Text label={say('Evidence reference','مرجع الدليل')} value={source} onChange={setSource}/>
        <Text label={say('Attribution reason','سبب الإسناد')} value={reason} onChange={setReason}/>
      </fieldset>
      <button className="primary" disabled={busy}>{say('Record evidence','تسجيل الدليل')}</button>
    </form>}
  </details>;
}
