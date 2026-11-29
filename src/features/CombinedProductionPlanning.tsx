import { useRef, useState } from 'react';
import { formatTime, localName } from '@/components/ui';
import { useFulfillment } from './useFulfillment';
import { useSupply } from './useSupply';
import WarehouseReservations, { type InventoryExplanation } from './WarehouseReservations';
import type { FeatureProps } from './types';
import type { Row } from '@/types';
import { decimalCompare, decimalSubtract } from '@/utils/quality-quantities.mjs';

type Source = { id: string; code: string; product_id: string; unit: string; recipe: string; quantity: number };
type Draft = { parent_order_id: string; product_id: string; candidate_line_id: string; unit: string; total_quantity: number };
type Demand = { id: string; source: string | null; sales: string | null; quantity: number; incoming: number | null; deadline: string | null; warehouse_allocated: number; customer_delivered: number | null };
type Props = Pick<FeatureProps, 'snapshot' | 't' | 'lang' | 'can' | 'command'>;
type Original = { source_item_id: string; sales_line_id: string | null; demand_quantity_at_creation: number; priority: string };
type Details = { reference?: string; unit: string; demands?: Demand[]; original?: Original[];
  alternatives?: { id: string; code: string }[]; received?: string | null; availableStock?: string | null;
  salesLines?: Record<string,{customer?:string;quantity:number;delivered:number;reserved:number}>;
  order?: { item: Row; product: Row } };

function canReadDemand(can: Props['can']) {
  return can('orders','view') && can('sales_orders','view') && can('warehouse','view');
}

export function CombinedOrderCaption({ snapshot, t, lang, can, item, tooltip = false }: Omit<Props,'command'> & { item: string; tooltip?: boolean }) {
  const { data } = useFulfillment<Details>(snapshot,'combined',1,canReadDemand(can),{ item });
  const customers = new Set(data?.demands?.flatMap(row => row.sales ? [row.sales] : []));
  const earliest = data?.demands?.filter(row => row.sales && row.deadline)
    .reduce<string | null>((first,row) => !first || Date.parse(row.deadline!) < Date.parse(first) ? row.deadline : first,null);
  const count = customers.size.toLocaleString(lang);
  return <small className="aps-planning-caption">
    {[!tooltip && t('apsCombined'), data?.demands && (lang==='ar' ? `طلبات العملاء: ${count}` : `${count} customer ${customers.size===1?'order':'orders'}`),
      !tooltip && data?.demands?.some(row => !row.sales) && t('stockReplenishment')].filter(Boolean).join(' · ')}
    {!tooltip && earliest && <span> · {lang==='ar'?'أقرب موعد للعميل':'Earliest customer deadline'} <bdi>{formatTime(earliest,lang,String(snapshot.factory?.timezone || 'UTC'))}</bdi></span>}
  </small>;
}

function DemandTable({data, t, lang, zone}: {data: Details; t: Props['t']; lang: Props['lang']; zone: string}) {
  const say = (en: string, ar: string) => lang==='ar'?ar:en;
  const headers = [say('Demand','الطلب'),say('Original requirement','الاحتياج الأصلي'),say('Originally required','المطلوب أصلاً'),
    say('Assigned','المخصص للأمر'),t('requiredBy'),t('priority'),say('Allocation and delivery','التخصيص والتسليم')];
  const qty = (value: unknown) => value==null?t('notAvailable'):String(value)+' '+t(data.unit);
  return <table className="aps-demand-table"><thead><tr>{headers.map(label=><th key={label} scope="col">{label}</th>)}</tr></thead><tbody>
    {data.demands?.map(row=>{
      const originals = data.original?.filter(link => row.sales ? link.sales_line_id===row.id : link.source_item_id===row.id) || [];
      const required = new Set(originals.map(link=>String(link.demand_quantity_at_creation)));
      const priorities = [...new Set(originals.map(link=>link.priority))];
      const cells = [row.sales || t('stockReplenishment'),row.source || t('notAvailable'),
        required.size===1?qty([...required][0]):t('notAvailable'),qty(row.quantity),
        row.deadline?formatTime(row.deadline,lang,zone):t(row.sales?'apsUndated':'apsNoDeadline'),
        priorities.length?priorities.map(priority=>t('priority_'+priority)).join(' / '):t('notAvailable'),
        row.sales ? <div>{t('apsAllocated')} <bdi>{qty(row.warehouse_allocated)}</bdi><br/>{t('apsCustomerDelivered')} <bdi>{qty(row.customer_delivered)}</bdi><br/>{t('apsCurrentIncoming')} <bdi>{qty(row.incoming ?? 0)}</bdi></div>
          : t('notAvailable')];
      return <tr key={row.id}>{cells.map((cell,i)=><td key={headers[i]} data-label={headers[i]}>{typeof cell==='string'?<bdi>{cell}</bdi>:cell}</td>)}</tr>;
    })}
  </tbody></table>;
}

function HistoryValues({ fields }: { fields: [string, React.ReactNode, BarPart['kind']?][] }) {
  return <dl className="aps-history-values">{fields.map(([label, value, kind]) =>
    <div key={label}><dt>{kind && <span className={`aps-history-key is-${kind}`} aria-hidden="true"/>}{label}</dt>
      <dd>{typeof value === 'string' ? <bdi>{value}</bdi> : value}</dd></div>)}</dl>;
}

type BarPart = { label: string; amount: unknown; kind: 'customer' | 'remaining' | 'received' | 'quality' | 'recorded' };

function QuantityTrack({ total, parts }: { total: unknown; parts: BarPart[] }) {
  const maximum = Number(total);
  if (!(maximum > 0) || !Number.isFinite(maximum) || parts.some(({ amount }) =>
    amount == null || !Number.isFinite(Number(amount)) || Number(amount) < 0)) return null;
  return <div aria-hidden="true" className="aps-history-track">
    {parts.map(({ label, amount, kind }) => <span key={label} className={`aps-history-fill is-${kind}`}
      style={{ width: `${Math.min(Number(amount) / maximum, 1) * 100}%` }}/>)}
  </div>;
}

export function CombinedProductionHistory({ snapshot, t, lang, can, item, entry }: Omit<Props,'command'> & { item: string; entry: string }) {
  const { data } = useFulfillment<Details>(snapshot,'combined',1,!!item&&canReadDemand(can),{ item, detail:'1', entry });
  const [showInventory,setShowInventory]=useState(false);
  if (!data?.reference || !data.order?.item) return null;
  const say = (en:string,ar:string) => lang==='ar'?ar:en;
  const job = data.order.item;
  const unit = t(data.unit === 'meter' ? 'meterShort' : data.unit === 'piece' ? 'pieceShort' : data.unit);
  const qty = (v:unknown) => v==null?t('notAvailable'):String(v)+' '+unit;
  const percent = new Intl.NumberFormat(lang, {style:'percent', maximumFractionDigits:1});
  function share(amount: unknown, total: unknown) {
    const ratio = Number(amount) / Number(total);
    return amount != null && Number(total) > 0 && Number.isFinite(ratio) && ratio >= 0 ? percent.format(ratio) : null;
  }
  const lineNames = [...new Set([job.line_id,job.actual_line_id].filter(Boolean))]
    .map(id=>localName(snapshot.tables.production_lines?.find(line=>line.id===id),lang)).filter(Boolean);
  const demand = data.demands || [];
  const customers = demand.filter(row => row.sales);
  const replenishment = demand.filter(row => !row.sales);
  const remainder = data.received == null ? null : customers.reduce<string | null>(
    (left, row) => left === null ? null : decimalSubtract(left, String(row.warehouse_allocated)), String(data.received));
  const booked = remainder === null || decimalCompare(remainder, '0') === -1 ? null
    : decimalSubtract(String(data.received), remainder);
  const stages: BarPart[] = [
    { label:say('Recorded','المسجل'), amount:job.produced_quantity, kind:'recorded' },
    { label:say('Quality approved','معتمد من الجودة'), amount:job.accepted_good_quantity, kind:'quality' },
    { label:say('Warehouse received','المستلم في المستودع'), amount:data.received, kind:'received' },
    ...(job.accepted_remaining_quantity != null ? [{
      label:say('Remaining production','الإنتاج المتبقي'), amount:job.accepted_remaining_quantity, kind:'remaining' as const,
    }] : []),
  ];
  // The receipt records customer attribution. Replenishment links record planning intent.
  const atReceipt: BarPart[] = [
    { label:say('Customer-attributed at receipt','مخصص للعملاء وقت الاستلام'), amount:booked, kind:'customer' },
    { label:say('Added to shared inventory at receipt','دخل المخزون المشترك وقت الاستلام'), amount:booked === null ? null : remainder, kind:'remaining' },
  ];
  const zone = String(snapshot.factory?.timezone || 'UTC');
  function requirement(row: Demand) {
    const originals = data?.original?.filter(link => row.sales ? link.sales_line_id === row.id : link.source_item_id === row.id) || [];
    const required = [...new Set(originals.map(link => String(link.demand_quantity_at_creation)))];
    const priorities = [...new Set(originals.map(link => link.priority))];
    return { required: required.length === 1 ? qty(required[0]) : t('notAvailable'),
      priority: priorities.length ? priorities.map(priority => t('priority_'+priority)).join(' / ') : t('notAvailable') };
  }
  function references(value: string | null) {
    return value ? <span className="aps-history-refs">{value.split(', ').map((code, index) =>
      <bdi key={index} className="aps-history-reference">{code}</bdi>)}</span> : t('notAvailable');
  }
  return <section className="aps-combined-history" aria-label={t('apsCombined')}>
    <h3>{t('apsCombined')}</h3>
    <p className="aps-history-context">{[lineNames.join(' / '), t(String(job.status))].filter(Boolean).join(' · ')}</p>
    <p className="aps-history-target">{say('Required production','الإنتاج المطلوب')} <bdi>{qty(job.target_quantity)}</bdi></p>
    <dl className="aps-history-stages">
      {stages.map(stage => <div key={stage.kind}>
        <dt>{stage.label}</dt><dd>
          <div className="aps-history-stage-value"><bdi>{qty(stage.amount)}</bdi>
            {share(stage.amount, job.target_quantity) && <span>
              <bdi className="aps-history-share">{share(stage.amount, job.target_quantity)}</bdi>
              <span className="aps-history-denominator"> {say('of required','من المطلوب')}</span>
            </span>}
          </div>
          <QuantityTrack total={job.target_quantity} parts={[stage]}/>
        </dd>
      </div>)}
    </dl>
    <section className="aps-history-receipt" aria-label={say('Allocation at time of receipt','التخصيص وقت الاستلام')}>
      <h4>{say('Allocation at time of receipt','التخصيص وقت الاستلام')} <bdi>{qty(data.received)}</bdi></h4>
      <QuantityTrack total={data.received} parts={atReceipt}/>
      <HistoryValues fields={atReceipt.map(part => [part.label, <>
        <bdi>{qty(part.amount)}</bdi>
        {share(part.amount, data.received) && <span className="aps-history-denominator">
          {' · '}<bdi>{share(part.amount, data.received)}</bdi> {say('of receipt','من المستلم')}
        </span>}
      </>, part.kind])}/>
    </section>
    <details className="aps-history-inventory" onToggle={event=>setShowInventory(event.currentTarget.open)}>
      <summary><span className="aps-history-pool">{say('Current available stock for this product','المخزون الحر لهذا المنتج حالياً')}
        {' '}<bdi>{qty(data.availableStock)}</bdi></span></summary>
      {showInventory && <CurrentProductInventory snapshot={snapshot} t={t} lang={lang} can={can} product={String(job.product_id)} unit={data.unit}/>}
    </details>
    <details className="aps-history-breakdown">
      <summary>{t('apsDemandDetails')} <bdi className="aps-history-count">{demand.length.toLocaleString(lang)}</bdi></summary>
      <ul className="aps-history-demands">
        {customers.map(row => {
          const original = requirement(row);
          const current = data.salesLines?.[row.id];
          const delivered = current?.delivered ?? row.customer_delivered;
          const outstanding = current?.quantity != null && delivered != null
            ? decimalSubtract(String(current.quantity), String(delivered)) : null;
          const unreserved = outstanding !== null && current?.reserved != null
            ? decimalSubtract(outstanding, String(current.reserved)) : null;
          const coverage: BarPart[] = [
            { label:say('Delivered','تم التسليم'), amount:delivered, kind:'received' },
            { label:say('Reserved','محجوز'), amount:current?.reserved, kind:'customer' },
            { label:say('Still unreserved','المتبقي غير المحجوز'), amount:unreserved, kind:'remaining' },
          ];
          return <li className="aps-history-card" key={row.id}>
            <div className="aps-history-card-heading">
              <strong dir="auto">{current?.customer || t('salesNoReference')}</strong>
              {references(row.sales)}
            </div>
            <HistoryValues fields={[
              [say('Originally required','المطلوب أصلاً'),original.required],
              [say('Remaining to deliver','المتبقي للتسليم'),qty(outstanding)],
            ]}/>
            <div className="aps-history-coverage">
              <QuantityTrack total={current?.quantity} parts={coverage}/>
              <HistoryValues fields={coverage.map(part => [part.label, qty(part.amount), part.kind])}/>
            </div>
            <details className="aps-history-allocation">
              <summary>{say('Requirement and allocation','الاحتياج والتخصيص')}</summary>
              <HistoryValues fields={[
                [say('Original production requirement','احتياج الإنتاج الأصلي'),references(row.source)],
                [say('Assigned to this order','المخصص لهذا الأمر'),qty(row.quantity)],
                [t('requiredBy'),row.deadline ? formatTime(row.deadline,lang,zone) : t('apsUndated')],
                [t('priority'),original.priority],
              ]}/>
              <HistoryValues fields={[
                [t('apsAllocated'),qty(row.warehouse_allocated)],
                [t('apsCurrentIncoming'),qty(row.incoming ?? 0)],
              ]}/>
            </details>
          </li>;
        })}
        {replenishment.length > 0 && <li className="aps-history-card">
          <div className="aps-history-card-heading"><strong>{t('stockReplenishment')}</strong></div>
          {replenishment.map(row => <HistoryValues key={row.id} fields={[
            [say('Original production requirement','احتياج الإنتاج الأصلي'),references(row.source)],
            [say('Originally required','المطلوب أصلاً'),requirement(row).required],
            [say('Planned for replenishment','المخطط لتجديد المخزون'),qty(row.quantity)],
          ]}/>)}
        </li>}
      </ul>
    </details>
  </section>;
}

function CurrentProductInventory({snapshot,t,lang,can,product,unit}: Omit<Props,'command'> & {product:string;unit:string}) {
  const [page,setPage]=useState(1);
  const read=useSupply<InventoryExplanation>(snapshot,'context',{item:product,item_type:'finished',unit,page:String(page)},
    can('warehouse','view'),'/api/warehouse-inventory');
  const say=(en:string,ar:string)=>lang==='ar'?ar:en;
  const stockUnit=t(unit==='meter'?'meterShort':unit==='piece'?'pieceShort':unit);
  const qty=(value:string|null|undefined)=>value==null?t('notAvailable'):value+' '+stockUnit;
  if (read.error) return <p role="alert">{t(read.error)}</p>;
  if (!read.data) return <p role="status">{t('loading')}</p>;
  return <div className="aps-history-inventory-detail">
    <HistoryValues fields={[
      [say('Total physical stock','إجمالي المخزون الفعلي'),qty(read.data.summary.on_hand)],
      [say('Total reserved stock','إجمالي المخزون المحجوز'),qty(read.data.summary.reserved)],
      [say('Current available stock','المخزون الحر حالياً'),qty(read.data.summary.available)],
    ]}/>
    <p>{say('Stock can be reserved after receipt. Eligible stock is allocated by customer priority, delivery deadline, and order age.',
      'قد يُحجز المخزون بعد الاستلام. يُخصص المخزون المؤهل حسب أولوية العميل وموعد التسليم وأقدمية الطلب.')}</p>
    {can('sales_orders','view')&&<WarehouseReservations props={{snapshot,t,lang,can}} data={read.data} unit={unit} busy={read.busy} onPage={setPage}/>}
  </div>;
}

export function CombinedDemandDetails({ snapshot, t, lang, can, command, item }: Props & { item: string }) {
  const allowed = can('orders','view') && can('sales_orders','view') && can('warehouse','view');
  const { data, loading, error, refresh } = useFulfillment<Details>(snapshot, 'combined', 1, allowed, { item, detail:'1' });
  const zone = String(snapshot.factory?.timezone || 'UTC');
  const [destination, setDestination] = useState('');
  const [fromLine, setFromLine] = useState('');
  const [toLine, setToLine] = useState('');
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const swap = useRef({ pending: false, intent: '', id: '' });
  const other = useFulfillment<Details>(snapshot, 'combined', 1, allowed && !!destination, { item: destination });
  const eligible = (rows?: Demand[]) => (rows || []).filter(row => row.sales && (row.incoming || 0)>0 && !row.warehouse_allocated);
  const from = eligible(data?.demands).find(row => row.id===fromLine);
  const to = eligible(other.data?.demands).find(row => row.id===toLine);
  const maximum = Math.min(from?.incoming || 0,to?.incoming || 0);
  async function submitSwap() {
    if (swap.current.pending || !from || !to || fromLine===toLine || !reason.trim() || !(Number(quantity)>0 && Number(quantity)<=maximum)) return;
    const args = { factory: String(snapshot.factory?.id || ''), first_item: item, second_item: destination,
      first_line: fromLine, second_line: toLine, quantity, reason: reason.trim() };
    const intent = JSON.stringify(args);
    const id = swap.current.intent===intent ? swap.current.id : crypto.randomUUID();
    swap.current = { pending: true, intent, id };
    setSaving(true);
    setMessage('');
    try {
      await command('aps_swap_unreceived_allocations', { ...args, request_id: id });
      setQuantity('');
      setMessage('apsSwapSaved');
      refresh();
      other.refresh();
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : 'error');
    } finally {
      swap.current.pending = false;
      setSaving(false);
    }
  }
  if (!allowed) return null;
  return <details className="delivery-context">
    <summary>{t('apsDemandDetails')}</summary>
    {loading && <p role="status">{t('loading')}</p>}
    {error && <p role="alert">{t(error)}</p>}
    {data?.demands && <DemandTable data={data} t={t} lang={lang} zone={zone}/>}
    {can('orders','edit') && !!data?.alternatives?.length && <details>
      <summary>{t('apsSwap')}</summary>
      <form onSubmit={event => { event.preventDefault(); void submitSwap(); }}>
        <div className="planning-filters">
          <label>{t('apsOtherOrder')} <select value={destination} disabled={saving} onChange={e=>{setDestination(e.target.value);setToLine('');}}>
            <option value="">{t('select')}</option>
            {data.alternatives.map(row=><option key={row.id} value={row.id}>{row.code}</option>)}
          </select></label>
          <label>{t('apsThisDemand')} <select value={fromLine} disabled={saving} onChange={e=>setFromLine(e.target.value)}>
            <option value="">{t('select')}</option>
            {eligible(data.demands).map(row=><option key={row.id} value={row.id}>{row.sales} · {row.incoming}</option>)}
          </select></label>
          <label>{t('apsOtherDemand')} <select value={toLine} disabled={saving || !other.data} onChange={e=>setToLine(e.target.value)}>
            <option value="">{t('select')}</option>
            {eligible(other.data?.demands).filter(row=>row.id!==fromLine).map(row=><option key={row.id} value={row.id}>{row.sales} · {row.incoming}</option>)}
          </select></label>
          <label>{t('quantity')} <input type="number" required min="0" max={maximum} step="any" value={quantity} disabled={saving} onChange={e=>setQuantity(e.target.value)}/></label>
        </div>
        <label>{t('reason')} <input required maxLength={2000} disabled={saving} value={reason} onChange={e=>setReason(e.target.value)}/></label>
        {' '}<button disabled={saving || !(maximum>0) || !reason.trim()}>{t('apsSwap')}</button>
      </form>
      {message && <p role={message==='apsSwapSaved'?'status':'alert'}>{t(message)}</p>}
    </details>}
  </details>;
}

export default function CombinedProductionPlanning({ snapshot, t, lang, can, command }: Props) {
  const allowed = can('orders','edit') && can('sales_orders','view') && can('warehouse','view');
  const read = useFulfillment<{ sources: Source[]; drafts: Draft[] }>(snapshot, 'combined', 1, allowed);
  const [product, setProduct] = useState('');
  const [line, setLine] = useState('');
  const [quantities, setQuantities] = useState<Record<string,string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const draftAttempt = useRef({ intent: '', id: '' });
  const discardAttempts = useRef(new Map<string,string>());
  if (!read.data || !allowed) return null;
  const products = (snapshot.tables.products || []).filter(p => read.data?.sources.some(source => source.product_id === p.id));
  const sources = read.data.sources.filter(source => source.product_id === product);
  const demands = sources.flatMap(source => {
    const quantity = quantities[source.id]?.trim();
    return quantity ? [{ source_item_id: source.id, recipe_id: source.recipe, quantity }] : [];
  });
  const name = (id: string, rows: typeof products) => localName(rows.find(row => row.id === id), lang);

  async function submit(parent?: string, discard = false) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    const factory = String(snapshot.factory?.id || '');
    try {
      if (parent && discard) {
        const requestId = discardAttempts.current.get(parent) || crypto.randomUUID();
        discardAttempts.current.set(parent, requestId);
        await command('aps_discard_combined_draft', { factory, parent, request_id: requestId });
        discardAttempts.current.delete(parent);
      } else if (parent) {
        await command('aps_confirm_combined_order', { factory, parent });
      } else {
        const intent = JSON.stringify({ factory, line, demands });
        if (draftAttempt.current.intent !== intent) draftAttempt.current = { intent, id: crypto.randomUUID() };
        await command('aps_create_combined_order_draft', { factory, parent: draftAttempt.current.id, candidate_line: line, demands });
        setQuantities({});
      }
      read.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'error');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <details className="delivery-context">
    <summary>{t('apsCombined')}</summary>
    <form onSubmit={event => { event.preventDefault(); void submit(); }}>
      <div className="planning-filters">
        <label>{t('product')} <select value={product} disabled={busy} onChange={event => { setProduct(event.target.value); setQuantities({}); }}>
          <option value="">{t('select')}</option>
          {products.map(row => <option key={String(row.id)} value={String(row.id)}>{localName(row, lang)}</option>)}
        </select></label>
        <label>{t('line')} <select value={line} disabled={busy} onChange={event => setLine(event.target.value)}>
          <option value="">{t('select')}</option>
          {(snapshot.tables.production_lines || []).filter(row => !row.archived).map(row =>
            <option key={String(row.id)} value={String(row.id)}>{localName(row, lang)}</option>)}
        </select></label>
      </div>
      {product && sources.length < 2 && <p>{t('apsTwoSources')}</p>}
      {sources.length >= 2 && <ul>{sources.map(source => <li key={source.id}>
        <label><bdi>{source.code} · {source.quantity} {t(source.unit)}</bdi>
          {' · '}{t('quantity')} <input type="number" inputMode="decimal" min="0" max={source.quantity} step="any"
            value={quantities[source.id] || ''} disabled={busy} onChange={event => setQuantities(previous => ({ ...previous, [source.id]: event.target.value }))}/></label>
      </li>)}</ul>}
      <button type="submit" disabled={!line || demands.length < 2 || busy}>{t('apsSaveDraft')}</button>
    </form>
    {read.data.drafts.length > 0 && <ul>{read.data.drafts.map(draft => <li key={draft.parent_order_id}>
      <bdi>{name(draft.product_id, snapshot.tables.products || [])} · {draft.total_quantity} {t(draft.unit)}</bdi>
      {' · '}{name(draft.candidate_line_id, snapshot.tables.production_lines || [])}
      {' '}<button type="button" disabled={busy} onClick={() => void submit(draft.parent_order_id)}>{t('apsConfirmOrder')}</button>
      {' '}<button type="button" disabled={busy} onClick={() => void submit(draft.parent_order_id,true)}>{t('apsDiscardDraft')}</button>
    </li>)}</ul>}
    {busy && <p role="status">{t('loading')}</p>}
    {error && <p role="alert">{t(error)}</p>}
  </details>;
}
