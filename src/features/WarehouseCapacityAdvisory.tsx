import {useEffect,useRef,useState} from 'react';
import {formatTime} from '@/components/ui';
import {useWarehouses} from './WarehouseDefinitions';
import type {FeatureProps} from './types';
import './warehouse-advisory.css';

type Frame={occupancy:string;at:string;limit:string|null};
type Metric={id:string;dimension:string;unit:string;occupancy:string};
type Dimension={id:string;dimension:string;unit:string;baselinePeak:Frame;peak:Frame;firstBreach:Frame|null;
  minimumHeadroom:string|null;remainingCapacity:string|null;incrementalPeak:string};
type Result={state:string;revision?:string;evidenceClass?:string;missing?:string[];opening?:Metric[]|null;current?:Metric[];knownBreach?:Metric|null;
  evidenceRevision?:number|null;comparison?:{binding?:{id:string};conservative:Dimension[];expected?:{measurements:{id:string;peak:Frame}[]}}|null;
  alternatives?:{id:string;kind:string;state:string;reason?:string;outcome?:string}[]};

type Props=Pick<FeatureProps,'snapshot'|'t'|'lang'>&{
  item:string;line:string;start:string;finish:string;timezone:string;initialOpen?:boolean;
};

export default function WarehouseCapacityAdvisory(props:Props) {
  const [open,setOpen]=useState(Boolean(props.initialOpen));
  return <details className="planning-support warehouse-advisory" open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary>{props.lang==='ar'?'سعة المستودع المقترحة':'Warehouse capacity advisory'}</summary>
    {open&&<CapacityReview {...props}/>}
  </details>;
}

function CapacityReview(props:Props) {
  const {snapshot,item,line,start,finish,lang,timezone}=props;
  const say=(en:string,ar:string)=>lang==='ar'?ar:en;
  const {rows,ready,error}=useWarehouses(props);
  const warehouses=rows.filter(row=>row.active&&row.storage_class==='FINISHED');
  const [selected,setSelected]=useState('');
  const warehouse=warehouses.find(w=>w.id===selected)??(warehouses.length===1?warehouses[0]:null);
  const factory=String(snapshot.factory?.id??'');
  const key=JSON.stringify([factory,warehouse?.id,item,line,start,finish,snapshot.fetchedAt]);
  const [report,setReport]=useState<{key:string;value:Result}|null>(null);
  const [busy,setBusy]=useState(false);
  const fetchIdentity=useRef<AbortController|null>(null);
  const latestKey=useRef(key);
  latestKey.current=key;
  const present=report?.key===key?report.value:null;
  useEffect(()=>()=>fetchIdentity.current?.abort(),[]);
  async function review(refresh=false) {
    if (!warehouse || !line || !start || !finish) return;
    fetchIdentity.current?.abort();
    const controller=new AbortController();
    fetchIdentity.current=controller;
    const expected=refresh?present?.revision:undefined;
    setReport(null);setBusy(true);
    const params=new URLSearchParams({factory,warehouse:warehouse.id,item,line,start,finish,...expected?{expected}:{}});
    try {
      const response=await fetch('/api/planning-warehouse-capacity?'+params,{cache:'no-store',signal:controller.signal});
      const value=await response.json();
      if(!controller.signal.aborted&&latestKey.current===key)setReport({key,value});
    } catch {
      if(!controller.signal.aborted&&latestKey.current===key)setReport({key,value:{state:'unavailable'}});
    } finally {
      if(!controller.signal.aborted)setBusy(false);
    }
  }
  const reason=(code:string)=>({
    'approved-warehouse-limits':say('An authorized Warehouse user can configure measured limits.','يمكن لمستخدم المستودع المخوّل إعداد الحدود المقاسة.'),
    'reconcile-opening':say('Reconcile the physical opening.','سوِّ الرصيد الفعلي الافتتاحي.'),
    'refresh-opening':say('Reconcile a current opening for this measurement revision.','سوِّ رصيداً افتتاحياً حديثاً لهذا الإصدار.'),
    'reconcile-movement-coverage':say('Verify all physical movements since the opening.','تحقق من جميع الحركات الفعلية منذ الجرد الافتتاحي.'),
    'attribute-receipts':say('Verify the location and packing of incoming loads.','تحقق من موقع الحمولات الواردة وتعبئتها.'),
    'attribute-departures':say('Verify the physical origins and timing of departures.','تحقق من مواقع خروج الحمولات وأوقاتها.'),
    'verified-receipt-evidence':say('Verify when and where this load will physically arrive.','تحقق من مكان وصول هذه الحمولة فعلياً ووقته.'),
    'verified-receipt-timing':say('Confirm the physical receipt window.','أكّد الفترة المتوقعة للاستلام الفعلي.'),
    'reconcile-late-posting':say('Reconcile movements recorded after the opening.','سوِّ الحركات التي سُجلت بعد الجرد الافتتاحي.'),
    'movement-scope-truncated':say('The captured movement history is incomplete.','سجل الحركات المتاح غير مكتمل.'),
    'verify-movement-quantity':say('Verify the movement quantity at supported precision.','تحقق من كمية الحركة بالدقة المدعومة.'),
    'customer-commitment':say('Customer commitment prevents this option.','التزام العميل يمنع هذا الخيار.'),
    'protected-production':say('Protected production prevents this option.','الإنتاج المحمي يمنع هذا الخيار.'),
    'unverified-alternative-evidence':say('This alternative needs independent physical evidence.','يحتاج هذا البديل إلى أدلة فعلية مستقلة.'),
  } as Record<string,string>)[code]??say('Review the physical movement and conversion evidence.','راجع أدلة الحركات الفعلية والتحويلات.');
  const status=(state:string)=>({
    unconfigured:say('Capacity not configured','السعة غير مهيأة'),
    incomplete:say('Incomplete physical evidence','الأدلة الفعلية غير مكتملة'),
    'candidate-unavailable':say('Candidate comparison unavailable','مقارنة المقترح غير متاحة'),
    'no-projected-breach':say('No projected breach in this review','لا تجاوز متوقع ضمن هذه المراجعة'),
    'projected-breach':say('Candidate exceeds capacity','المقترح يتجاوز السعة'),
    'existing-breach':say('Existing breach is not worsened','المقترح لا يزيد التجاوز الحالي'),
    'worsens-breach':say('Candidate worsens a breach','المقترح يزيد تجاوز السعة'),
    stale:say('Evidence changed. Run the review again.','تغيّرت الأدلة. أعد تشغيل المراجعة.'),
    'unauthorized-scope':say('Warehouse capacity evidence is restricted.','أدلة سعة المستودع مقيّدة.'),
  } as Record<string,string>)[state]??say('Capacity review unavailable','مراجعة السعة غير متاحة');
  const dimension=(value:string)=>({
    mass:say('Gross load mass','وزن الحمولة الإجمالي'),positions:say('Storage positions','مواقع التخزين'),
    area:say('Floor area','مساحة الأرضية'),volume:say('Occupied volume','الحجم المشغول'),
    'product-quantity':say('Product quantity','كمية المنتج'),
  } as Record<string,string>)[value]??'';
  const unit=(value:string)=>({kg:say('kg','كغ'),position:say('positions','مواقع تخزين'),
    m2:say('m²','م²'),m3:say('m³','م³'),meter:say('m','م'),piece:say('pieces','قطع')} as Record<string,string>)[value]??value;
  const amount=(value:string|null, u:string)=><>{value==null?'—':<><bdi dir="ltr">{value}</bdi> {unit(u)}</>}</>;
  const binding=present?.comparison?.conservative.find(row=>row.id===present.comparison?.binding?.id);
  const state=present?.state??'';
  const tone=['projected-breach','existing-breach','worsens-breach'].includes(state)?'warning':
    state==='no-projected-breach'?'success':'neutral';
  return <div className="warehouse-advisory-body">
    {error&&<p role="status">{status('unavailable')}</p>}
    {ready&&warehouses.length>1&&<label>{say('Warehouse to assess','المستودع المراد تقييمه')} <select value={selected}
      onChange={e=>setSelected(e.target.value)}><option value="">{say('Select a Warehouse','اختر مستودعاً')}</option>
      {warehouses.map(w=><option value={w.id} key={w.id}>{lang==='ar'?w.name_ar||w.name:w.name}</option>)}</select></label>}
    {warehouses.length===1&&<strong dir="auto">{lang==='ar'?warehouses[0].name_ar||warehouses[0].name:warehouses[0].name}</strong>}
    {ready&&!warehouses.length&&<p>{say('Configure an active Finished Goods Warehouse.','أعدّ مستودع منتجات جاهزة نشطاً.')}</p>}
    {(!line||!start||!finish)&&<p>{say('Choose a valid proposed slot to review capacity.','اختر موعد إنتاج مقترحاً صالحاً لمراجعة السعة.')}</p>}
    {present&&<section className="warehouse-advisory-result" data-tone={tone} aria-live="polite">
      {present.evidenceClass==='synthetic'&&<p>{say('Controlled example','مثال اختباري')}</p>}
      <strong>{status(state)}</strong>
      {present.knownBreach&&<p>{say('Verified opening already exceeds the limit.','الرصيد الافتتاحي الموثّق يتجاوز الحد.')}</p>}
      {binding&&<p>{say('Binding limit','القيد الأساسي')} · {dimension(binding.dimension)} · {amount(binding.peak.limit,binding.unit)}</p>}
      {present.comparison?.conservative.map(row=><section key={row.id}>
        <h4>{dimension(row.dimension)}</h4>
        <dl className="planning-editor-facts">
          <div><dt>{say('Current occupancy','الإشغال الحالي')}</dt><dd>{amount(present.current?.find(x=>x.id===row.id)?.occupancy??null,row.unit)}</dd></div>
          <div><dt>{say('Baseline peak','ذروة الوضع الحالي')}</dt><dd>{amount(row.baselinePeak.occupancy,row.unit)}</dd></div>
          <div><dt>{say('Expected peak','الذروة المتوقعة')}</dt><dd>{amount(present.comparison?.expected?.measurements.find(x=>x.id===row.id)?.peak.occupancy??null,row.unit)}</dd></div>
          <div><dt>{say('Conservative peak','الذروة التحفظية')}</dt><dd>{amount(row.peak.occupancy,row.unit)}</dd></div>
          <div><dt>{say('Least remaining space','أقل سعة متبقية')}</dt><dd>{amount(row.minimumHeadroom,row.unit)}</dd></div>
          <div><dt>{say('Change in peak','التغيّر في الذروة')}</dt><dd>{amount(row.incrementalPeak,row.unit)}</dd></div>
          {row.firstBreach&&<div><dt>{say('First breach','أول تجاوز')}</dt><dd><bdi>{formatTime(row.firstBreach.at,lang,timezone)}</bdi></dd></div>}
        </dl>
      </section>)}
      {!present.comparison&&<p>{say('Current occupancy and projected peak are unavailable.','الإشغال الحالي والذروة المتوقعة غير متاحين.')}</p>}
      {present.opening?.map(m=><p key={m.dimension}>{say('Verified opening','الرصيد الافتتاحي الموثّق')} · {amount(m.occupancy,m.unit)}</p>)}
      {!!present.missing?.length&&<ul>{[...new Set(present.missing.map(reason))].map(message=><li key={message}>{message}</li>)}</ul>}
      {present.alternatives?.map(option=><p key={option.id}>
        {option.state==='capacity-only'?say('Later receipt · capacity only. Verify staging and Planning independently.','استلام لاحق · تقييم السعة فقط. تحقق من التجهيز والتخطيط بشكل مستقل.'):
          reason(option.reason??'unverified-alternative-evidence')}
      </p>)}
    </section>}
    <div className="planning-gap-choices"><button type="button" disabled={busy||!warehouse||!line||!start||!finish}
      onClick={()=>void review(Boolean(present?.revision))}>{busy?say('Checking…','جارٍ التحقق…'):
        present?.revision?say('Refresh capacity review','حدّث مراجعة السعة'):say('Check capacity','تحقق من السعة')}</button>
      {ready&&state!=='unauthorized-scope'&&<a href="/?view=warehouse&capacity=1">{say('Warehouse settings','إعدادات المستودع')}</a>}
    </div>
  </div>;
}
