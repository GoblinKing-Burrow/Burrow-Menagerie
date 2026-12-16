import { createHash } from 'node:crypto';
import { WorldError } from './world.mjs';

export const categories = ['notebook', 'inventory', 'recent-interactions'];
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const budget = 900_000;

// Always scope before selection or cursor validation. The inventory owner tool's
// delegated access is deliberately not applicable here.
export function memoryOf(snapshot, agentId) {
  return [snapshot.notebook.filter(row => row.agentId === agentId),
    snapshot.items.filter(row => row.quantity > 0 && row.holder.kind === 'agent' && row.holder.agentId === agentId),
    snapshot.interactions.filter(row => row.participants.some(p => p.kind === 'agent' && p.agentId === agentId))
      .sort((a, b) => (b.when || b.createdAt).localeCompare(a.when || a.createdAt) || b.id.localeCompare(a.id))];
}

function shuffle(array, random) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

export function turnMemory(profileFiles, source, dream, random = Math.random) {
  const pools = source.map((rows, i) => (i === 2 ? rows.slice(0, 30) : rows)
    .map(({ revisions, history, ...current }) => current));
  const render = rows => ({ profileFiles, context: categories.map((name, i) => ({ name, content: JSON.stringify(rows[i]) })) });
  const full = render(pools);
  if (bytes(full) <= budget) return full;
  if (dream) throw new WorldError('resident_context_too_large', 503);

  const selected = pools.map(() => []);
  const result = render(selected);
  const disclosure = counts => JSON.stringify({ selection: 'random whole entries', recentWindow: 30,
    categories: categories.map((name, i) => ({ name, included: counts[i], eligible: pools[i].length })) });
  const notice = { name: 'memory-selection', content: disclosure(pools.map(rows => rows.length)) };
  result.context.push(notice);
  // Reserve maximum count widths. Each nested JSON element adds its escaped
  // string bytes minus the two outer quotes, plus a comma after the first.
  let left = budget - bytes(result);
  if (left < 0) throw new WorldError('resident_context_too_large', 503);
  const queues = pools.map(rows => shuffle([...rows.keys()], random));
  const order = shuffle([...queues.keys()], random);
  while (queues.some(queue => queue.length)) {
    for (const i of order) {
      while (queues[i].length) {
        const index = queues[i].pop();
        const cost = bytes(JSON.stringify(pools[i][index])) - 2 + Number(selected[i].length > 0);
        if (cost > left) continue;
        left -= cost;
        selected[i].push(index);
        break;
      }
    }
  }
  notice.content = disclosure(selected.map(rows => rows.length));
  for (const [i, indexes] of selected.entries()) {
    indexes.sort((a, b) => a - b);
    result.context[i].content = JSON.stringify(indexes.map(index => pools[i][index]));
  }
  if (bytes(result) > budget) throw new WorldError('resident_context_too_large', 503);
  return result;
}

// Sequential browse or exact ID, including revision/history data. The digest
// detects changed snapshots; only the trusted caller determines visibility.
export function lookup(snapshot, agentId, { category, entryId, cursor }) {
  const rows = memoryOf(snapshot, agentId)[categories.indexOf(category)];
  const hash = createHash('sha256').update(JSON.stringify([agentId, category, entryId]));
  for (const row of rows) hash.update(JSON.stringify(row));
  const revision = hash.digest('hex');
  let index = entryId ? rows.findIndex(row => row.id === entryId) : 0;
  let start = 0;
  if (cursor !== undefined) {
    const match = /^([a-f0-9]{64}):(\d+):(\d+)$/.exec(cursor);
    if (!match || match[1] !== revision || !rows[+match[2]] || (entryId && index !== +match[2]))
      throw new WorldError('stale_memory_cursor', 409);
    index = +match[2]; start = +match[3];
  }
  if (index < 0) throw new WorldError('memory_not_found', 404);
  if (!rows.length) return { ok: true, total: 0, nextCursor: null };
  const json = JSON.stringify(rows[index]);
  if (start >= json.length || /[\uDC00-\uDFFF]/.test(json[start])) throw new WorldError('invalid_memory_offset');
  // One notebook-text window per fragment; never split a surrogate pair.
  let end = Math.min(start + 8000, json.length);
  if (end < json.length && /[\uDC00-\uDFFF]/.test(json[end])) end--;
  const complete = end === json.length;
  const nextCursor = !complete ? `${revision}:${index}:${end}` :
    !entryId && index + 1 < rows.length ? `${revision}:${index + 1}:0` : null;
  return { ok: true, total: rows.length, entryId: rows[index].id, jsonPart: json.slice(start, end), complete, nextCursor };
}
