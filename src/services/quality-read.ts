import type { authenticatedClient } from './authorization';
import type { Row } from '@/types';

type Client = Awaited<ReturnType<typeof authenticatedClient>>['db'];

async function readPage(db: Client, factory: string, query: Record<string, unknown>, signal?: AbortSignal) {
  const request = db.rpc('quality_read', {factory, query});
  const {data, error} = await (signal ? request.abortSignal(signal) : request);
  if (error) throw error;
  return data;
}

// The installed Quality reader searches both order and parent codes.
// Scope the authorized result to visible order codes before paginating it.
export async function readQualityOrderMatches(db: Client, factory: string, query: Record<string, unknown>, signal?: AbortSignal) {
  const search = String(query.order ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9-]{1,100}$/.test(search)) return [];
  const normalized = /^\d{7}$/.test(search) ? 'PO-' + search : search;
  const exact = /^PO-\d{7}$/.test(normalized);
  const load = (page: number) => readPage(db, factory, {...query, order:normalized, page}, signal);
  const first = await load(1);
  const total = Number(first.total);
  if (total > 10000) throw Error('historyOrderScopeLimit');
  const rows: Row[] = first.rows;
  const seen = new Set(rows.map(row => row.id));
  for (let page = 2; rows.length < total; page++) {
    const next = await load(page);
    if (Number(next.total) !== total || !next.rows.length) throw Error('tableExportChanged');
    for (const row of next.rows) {
      if (seen.has(row.id)) throw Error('tableExportChanged');
      seen.add(row.id);
      rows.push(row);
    }
  }
  return rows.filter(row => {
    const code = String(row.item_code ?? '').toUpperCase();
    return exact ? code === normalized : code.includes(normalized);
  });
}
