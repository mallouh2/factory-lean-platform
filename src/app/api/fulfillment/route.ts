import { NextRequest, NextResponse } from 'next/server';
import { authenticatedClient, authorize, safeError } from '@/services/authorization';
import { inventoryColumns, validInventoryFilters } from '@/utils/warehouse-inventory.mjs';

export async function GET(req: NextRequest) {
  try {
    const factory = req.nextUrl.searchParams.get('factory') || '';
    const mode = req.nextUrl.searchParams.get('mode') || 'sales';
    const page = Number(req.nextUrl.searchParams.get('page') || 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) throw Error('invalid_input');
    const definitions = {
      sales: ['sales_orders', 'sales_orders_page'],
      identities: ['factory','order_identity_context'],
      warehouse: ['warehouse', 'warehouse_page'],
      inventory: ['warehouse', 'warehouse_inventory'],
      stored_wip: ['warehouse','warehouse_stored_unfinished'],
      production: ['orders', 'fulfillment_production_context'],
      combined: ['orders', 'aps_combined_planning_read'],
      slot: ['orders', 'sales_planning_slot'],
      guidance: ['orders', 'sales_planning_guidance'],
      movements: ['warehouse', 'warehouse_movements'],
      pool: ['warehouse','pooled_dispatch_context'],
      confirmation: ['sales_orders','sales_confirmation_preview'],
    } as const;
    if (!Object.hasOwn(definitions, mode)) throw Error('invalid_input');
    const [module, rpc] = definitions[mode as keyof typeof definitions];
    const context = await authenticatedClient();
    await authorize(factory, module, 'view', context);
    const filters = mode === 'inventory' ? JSON.parse(req.nextUrl.searchParams.get('filters') || '{}') : {};
    const sort = req.nextUrl.searchParams.get('sort') || 'name', direction = req.nextUrl.searchParams.get('direction') || 'asc';
    if (mode === 'inventory' && (!validInventoryFilters(filters) || !inventoryColumns.some(c => c[0] === sort) || !['asc','desc'].includes(direction))) throw Error('invalid_input');
    const args = mode === 'identities' ? {factory} : mode === 'pool'||mode==='confirmation' ? {factory,sales_order:req.nextUrl.searchParams.get('order')} : mode === 'inventory' ? { factory, page, filters, sort, direction } : mode === 'movements'
      ? { factory, item: req.nextUrl.searchParams.get('item'), item_type: req.nextUrl.searchParams.get('item_type'), page }
      : mode === 'production' || mode === 'slot' || mode === 'guidance' || mode === 'combined'
      ? { factory, item: req.nextUrl.searchParams.get('item') || null }
      : { factory, page };
    const { data, error } = await context.db.rpc(rpc, args);
    if (mode === 'combined' && (error?.code === '42883' || error?.code === 'PGRST202'))
      return NextResponse.json(null, { headers: { 'Cache-Control': 'private, no-store' } });
    if (error) throw error;
    if (mode === 'combined' && args.item && data?.reference && req.nextUrl.searchParams.has('detail')) {
      const detail = await context.db.rpc('aps_combined_order_draft', { factory, parent: args.item });
      if (detail.error) throw detail.error;
      const entry = req.nextUrl.searchParams.get('entry');
      if (!entry) return NextResponse.json({ ...data, original: detail.data?.demands }, { headers: { 'Cache-Control': 'private, no-store' } });
      const order = await context.db.rpc('manufactured_output_order_read', { factory, target: args.item });
      if (order.error) throw order.error;
      const output = await context.db.rpc('manufactured_output_read', { factory, mode: 'entry', target: entry, page: 0 });
      const h = output.data?.rows?.find((row: { item_id?: string }) => row.item_id === args.item);
      const item = order.data?.item;
      const [receipt, stock, sales] = await Promise.all([
        h ? context.db.rpc('production_compensation_read', { factory, target: h.id }) : null,
        item ? context.db.rpc('warehouse_inventory_context', { factory, item: item.product_id, item_type: 'finished', unit: item.unit, page: 1 }) : null,
        context.db.rpc('sales_orders_page', { factory, page: 1 }),
      ]);
      type Sale = { code: string; customer_reference?: string; lines: { id: string; quantity: number; dispatched_quantity: number; reserved_quantity: number }[] };
      const listed = new Map<string, Sale>((sales.data?.rows || []).map((row: Sale) => [row.code, row]));
      const salesIds = new Map<string,string>((detail.data?.demands || []).flatMap(
        (row: { sales_line_id?: string; sales_order_id?: string }) => row.sales_line_id&&row.sales_order_id ? [[row.sales_line_id,row.sales_order_id]] : []));
      const missing = new Set<string>();
      for (const row of data.demands || []) {
        const id = salesIds.get(row.id) || row.sales_order_id;
        if (id && row.sales && !listed.has(row.sales)) missing.add(id);
      }
      for (const id of missing) {
        const result = await context.db.rpc('sales_orders_page', { factory, page: 1, selected: id });
        if (result.data?.selected?.code) listed.set(result.data.selected.code,result.data.selected);
      }
      const salesLines = Object.fromEntries((data.demands || []).flatMap((row: { id: string; sales?: string }) => {
        const sale = row.sales ? listed.get(row.sales) : undefined;
        const line = sale?.lines?.find(line => line.id === row.id);
        return line ? [[row.id,{ customer: sale?.customer_reference, quantity: line.quantity, delivered: line.dispatched_quantity, reserved: line.reserved_quantity }]] : [];
      }));
      return NextResponse.json({ ...data, original: detail.data?.demands, order: order.data,
        received: receipt?.data?.received ?? null, availableStock: stock?.data?.summary?.available ?? null, salesLines },
        { headers: { 'Cache-Control': 'private, no-store' } });
    }
    return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    const result = safeError(error);
    return NextResponse.json(result.error === 'error' ? { error: 'dataWarning' } : result,
      { status: result.error === 'unauthorized' ? 401 : result.error === 'permissionError' ? 403 : 400 });
  }
}
