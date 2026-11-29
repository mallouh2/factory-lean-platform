import type {authenticatedClient} from './authorization';

type Client = Awaited<ReturnType<typeof authenticatedClient>>['db'];
type Receipt = {item_id: string; order: string | null};

export async function receivingOrderReferences<T extends Receipt>(db: Client, factory: string, receipts: T[]) {
  if (!receipts.length) return receipts;
  const ids = [...new Set(receipts.map(receipt => receipt.item_id))];
  const {data, error} = await db.from('production_orders').select('id,code').eq('factory_id',factory).in('id',ids);
  if (error && error.code !== '42501') throw error;
  const codes = new Map(data?.map(row => [row.id, row.code]));
  return receipts.map(receipt => ({
    ...receipt,
    demand_reference:receipt.order,
    order:codes.get(receipt.item_id) ?? null,
  }));
}
