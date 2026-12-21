import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { z } from 'zod';
import { ASK_STATUS_SOURCE, ASK_STATUS_MESSAGE_TYPE } from './ask-constants.mjs';

const offset = z.int().nonnegative();
const identity = z.string().min(1);
const ref = z.strictObject({ seq: offset, hash: z.string().regex(/^[a-f0-9]{64}$/) });
const owner = z.strictObject({
  id: identity, createdAt: offset, kind: z.enum(['direct', 'ptc']),
  root: ref, start: ref, notice: ref.optional(), result: ref,
  incomplete: z.strictObject({ total: offset, answered: offset }).optional(),
});
const questions = z.array(z.object({
  // Keep only fields the native ask tool forwards to the question service.
  id: z.string(), question: z.string(), header: z.string().optional(),
  options: z.array(z.object({ label: z.string(), description: z.string().optional() })).default([]),
  multi_select: z.boolean().default(false),
})).min(1);
const output = z.strictObject({ answers: z.array(z.strictObject({
  id: z.string(), selected: z.array(z.string()), custom: z.string().optional(),
})) });
const states = z.array(z.object({
  id: z.string(), state: z.enum(['answered', 'skipped', 'expired']), selected: z.array(offset),
}));

function hash(value) {
  const text = JSON.stringify(value, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
  return createHash('sha256').update(text).digest('hex');
}
function keyOf({ id, createdAt }, kind, seq) {
  return hash([1, id, createdAt, kind, seq]);
}
function reference(event) {
  return { seq: event.seq, hash: hash(event) };
}
function initialStates(notice, start, result, kind, rootCallId, callId) {
  const inserted = notice.data.inserted;
  if (notice.type !== 'agent/inbox/spliced' || !(start.seq < notice.seq && notice.seq < result.seq) ||
      !Array.isArray(inserted) || inserted.length !== 1 || !identity.safeParse(inserted[0].id).success) return;
  const source = inserted[0].source;
  if (source?.kind !== ASK_STATUS_SOURCE || source.messageType !== ASK_STATUS_MESSAGE_TYPE ||
      source.version !== 1 || source.initial !== true || !identity.safeParse(source.batchId).success ||
      source.callKind !== kind || source.rootCallId !== rootCallId || source.callId !== callId ||
      source.startSeq !== start.seq) return;
  return states.parse(source.questions);
}

// Only the execution observer supplies canonical, after checking tools/result.
// On replay, an incomplete marker proves counts, never the hidden answer text.
function facts({ root, start, notice, result, canonical, incomplete }, inherited) {
  const a = start.data, b = result.data, r = root.data;
  if (root.type !== 'tool/call' || root.seq < inherited || !(start.seq < result.seq) ||
      !offset.safeParse(r.turn).success || !offset.safeParse(r.step).success ||
      !identity.safeParse(r.callId).success || a.name !== 'ask_user_question' || b.error !== undefined) return;
  const direct = start.type === 'tool/call';
  const kind = direct ? 'direct' : 'ptc';
  const callId = direct ? a.callId : a.subCallId;
  const body = direct ? b.message : b;
  if (body?.isError !== false || !Array.isArray(body.content) || body.content.length !== 1 ||
      body.content[0].type !== 'text' || typeof body.content[0].text !== 'string') return;
  if (direct) {
    if (root.seq !== start.seq || (root !== start && hash(root) !== hash(start)) ||
        result.type !== 'tool/result' || result.surfaceOp !== 'append' ||
        !Array.isArray(result.sourceEventSeqs) || result.sourceEventSeqs.length !== 1 ||
        result.sourceEventSeqs[0] !== start.seq || a.turn !== b.turn || a.step !== b.step ||
        body.role !== 'tool' || body.toolCallId !== callId || body.source?.kind !== 'tool' ||
        body.source.callId !== callId) return;
  } else if (start.type !== 'tool/ptc-dispatch-start' || result.type !== 'tool/ptc-dispatch' ||
      !(root.seq < start.seq) || a.rootCallId !== r.callId || !identity.safeParse(a.parentCallId).success ||
      !identity.safeParse(callId).success || ['rootCallId', 'parentCallId', 'subCallId', 'name'].some(k => a[k] !== b[k]) ||
      hash(a.arguments) !== hash(b.arguments)) return;

  const args = direct ? JSON.parse(a.arguments) : a.arguments;
  const rows = questions.parse(args.questions);
  if (new Set(rows.map(q => q.id)).size !== rows.length) return;
  const marks = notice && initialStates(notice, start, result, kind, r.callId, callId);
  if (notice && marks?.length !== rows.length) return;
  if (incomplete) {
    if (incomplete.total !== rows.length || incomplete.answered !== (marks
      ? marks.filter(mark => mark.state === 'answered').length : rows.length)) return;
    for (const [i, q] of rows.entries()) {
      const mark = marks?.[i];
      if (mark && (mark.id !== q.id || mark.selected.some(index => index >= q.options.length)
        || new Set(mark.selected).size !== mark.selected.length || (!q.multi_select && mark.selected.length > 1)
        || (mark.state !== 'answered' && mark.selected.length))) return;
      q.state = mark?.state ?? 'answered';
      q.selected = mark?.selected ?? [];
    }
    return { seq: result.seq, kind, questions: rows, incomplete: true };
  }
  let displayed;
  try { displayed = JSON.parse(body.content[0].text); } catch { /* A preview is not an answer. */ }
  const { answers } = output.parse(canonical ?? displayed);
  const byId = new Map(answers.map(answer => [answer.id, answer]));
  if (byId.size !== answers.length) return;
  for (const [i, q] of rows.entries()) {
    const mark = marks?.[i];
    if (mark && mark.id !== q.id) return;
    q.state = mark?.state ?? 'answered';
    const answer = byId.get(q.id);
    if (q.state !== 'answered') {
      if (answer || mark.selected.length) return;
      q.selected = [];
      continue;
    }
    if (!answer || (!answer.selected.length && !answer.custom?.trim())) return;
    byId.delete(q.id);
    const labels = q.options.map(o => o.label);
    q.selected = mark?.selected ?? answer.selected.map(label => {
      const index = labels.indexOf(label);
      return index === labels.lastIndexOf(label) ? index : -1;
    });
    if (q.selected.length !== answer.selected.length || (!q.multi_select && q.selected.length > 1) ||
        new Set(q.selected).size !== q.selected.length ||
        q.selected.some((index, j) => labels[index] !== answer.selected[j])) return;
    if (answer.custom !== undefined) q.custom = answer.custom;
  }
  if (byId.size) return;
  if (canonical && !equal(displayed, canonical)) {
    // A different display may also be a protective filter. Retain no value or
    // inferred selection; only the original journal can supply those on read.
    return { kind, incomplete: { total: rows.length, answered: answers.length } };
  }
  return { seq: result.seq, kind, questions: rows };
}

/** One per host row, not per preset. Only the execution observer may save a
 * token-bound, taken-over settlement, after comparing its frozen tool output.
 * The Remote receiver owns authorization before AND after awaiting read(). */
export function createAskRecords(ctx) {
  const memory = new Map();
  let closed = false, draining = Promise.resolve();
  let active = openRecords(ctx, memory, ctx.storageDomain, draining);
  function detach() {
    const previous = active;
    active = undefined;
    if (previous) draining = previous.close();
    return draining;
  }
  function attach(service) {
    if (closed) return;
    detach();
    const generation = active = openRecords(ctx, memory, service, draining);
    return () => {
      if (active === generation) return detach();
      return generation.close();
    };
  }
  return {
    attach,
    save(input) {
      if (closed) return false;
      active ??= openRecords(ctx, memory, undefined, draining);
      return active.save(input);
    },
    async read(id, seqs, signal) {
      if (closed) return [];
      active ??= openRecords(ctx, memory, undefined, draining);
      const generation = active;
      const rows = await generation.read(id, seqs, signal);
      return active === generation ? rows : [];
    },
    close() {
      if (!closed) {
        closed = true;
        draining = detach().then(() => memory.clear());
      }
      return draining;
    },
  };
}

// Writes and cleanup belong to one provider. A successor cannot open until
// the prior domain drains. Only unsaved, body-free references survive detach.
function openRecords(ctx, memory, service, previous) {
  const jobs = new Set();
  const pending = new Map(memory);
  function persist(key, item) {
    if (!table) { pending.set(key, item); return; }
    track(Promise.resolve().then(async () => {
      if (memory.get(key) !== item) return;
      await table.put(key, item);
      if (memory.get(key) === item) memory.delete(key);
    }).catch(() => warn('write')));
  }
  let writeRevision = 0;
  const lifetime = new AbortController();
  const stopped = lifetime.signal;
  let domain, table, closing;
  function warn(stage) {
    try { ctx.logger?.warn(`[async-tools] ask record ${stage} unavailable`); } catch {}
  }
  function track(job) {
    jobs.add(job);
    job.finally(() => jobs.delete(job));
  }
  async function open() {
    try {
      await previous;
      if (!service) return;
      const { defineDomain, domainTable } = await import('@deepseek-ai/dsh-storage-domain');
      domain = await service.open(defineDomain({
        name: 'dsh_async_tools_ask', version: 1, layout: 'per-record', tables: { owners: domainTable(owner) },
      }));
      table = domain.table('owners');
      for (const [key, item] of pending) persist(key, item);
      pending.clear();
      track(sweep().catch(() => warn('cleanup')));
    } catch { warn('storage'); }
  }
  const ready = open();

  // Only delete snapshotted keys. A put pending or committed since the scan
  // supersedes the old value, even if the execution reused the same seq.
  async function prune(id, entries, orphan = false) {
    if (stopped.aborted || !ctx.sessions || !ctx.sessionPersistence || !table) return;
    const persistence = ctx.sessionPersistence;
    const stat = await persistence.stat(id, { signal: stopped });
    if (stopped.aborted || !ctx.sessionPersistence || (stat !== undefined && (stat?.header?.id !== id ||
        !offset.safeParse(stat.header.createdAt).success))) return;
    const live = ctx.sessions.get(id);
    if (live && (live.header?.id !== id || !offset.safeParse(live.header.createdAt).success)) return;
    const keys = [];
    for (const [key, item] of entries) {
      if (memory.has(key) || table.get(key) !== item || live?.header.createdAt === item.createdAt) continue;
      if (stat?.header.createdAt !== item.createdAt || (orphan && !live)) keys.push(key);
    }
    if (keys.length) await table.deleteMany(keys);
  }
  async function sweep() {
    if (stopped.aborted || !ctx.sessionPersistence || !ctx.sessions) return;
    const groups = new Map();
    for (const [key, item] of table.entries()) {
      if (key !== keyOf(item, item.kind, item.result.seq)) continue;
      if (!groups.has(item.id)) groups.set(item.id, []);
      groups.get(item.id).push([key, item]);
    }
    for (const [id, entries] of groups) {
      if (stopped.aborted) return;
      try { await prune(id, entries); } catch { warn('cleanup'); }
    }
  }
  function save({ session, root, start, notice, result, canonical }) {
    if (stopped.aborted) return false;
    try {
      const { id, createdAt } = session.header;
      if (session.id !== id || root.seq < session.firstLiveSeq) return false;
      const record = facts({ root, start, notice, result, canonical }, session.inheritedEventCount);
      if (!record) return false;
      const item = owner.parse({ id, createdAt, kind: record.kind, root: reference(root), start: reference(start),
        ...(notice ? { notice: reference(notice) } : {}), result: reference(result),
        ...(record.incomplete ? { incomplete: record.incomplete } : {}) });
      const key = keyOf(item, item.kind, result.seq);
      writeRevision++;
      memory.set(key, item);
      persist(key, item);
      return true;
    } catch { return false; }
  }

  async function read(id, seqs, signal) {
    if (!identity.safeParse(id).success || !Array.isArray(seqs) || !seqs.length ||
        !seqs.every(seq => Number.isSafeInteger(seq) && seq >= 0) || stopped.aborted || signal?.aborted) return [];
    try {
      const cancel = signal ? AbortSignal.any([signal, stopped]) : stopped;
      await ready;
      cancel.throwIfAborted();
      const live = ctx.sessions.get(id);
      const revision = writeRevision;
      // Both supported sessionData providers close the read handle themselves,
      // including on read failure. The returned snapshot owns no lease.
      const data = live ?? await ctx.sessionData.open(id, { mode: 'read', signal: cancel });
      if (data.header.id !== id) return [];
      const cache = new Map();
      async function event(ref) {
        cancel.throwIfAborted();
        if (!cache.has(ref.seq)) {
          const events = await data.readEvents(ref.seq, ref.seq + 1);
          cache.set(ref.seq, events.length === 1 ? events[0] : undefined);
        }
        const e = cache.get(ref.seq);
        return e?.seq === ref.seq && hash(e) === ref.hash ? e : undefined;
      }
      const records = [], orphans = [];
      for (const seq of new Set(seqs)) {
        cancel.throwIfAborted();
        for (const kind of ['direct', 'ptc']) {
          const key = keyOf(data.header, kind, seq);
          try {
            const item = memory.get(key) ?? table?.get(key);
            if (!item || item.id !== id || item.createdAt !== data.header.createdAt ||
                item.kind !== kind || item.result.seq !== seq) continue;
            const start = await event(item.start), result = await event(item.result);
            if (!live && !start && !result && Number.isSafeInteger(data.persistedEventCount)) {
              orphans.push([key, item]);
            }
            if (!start || !result) continue;
            const root = await event(item.root), notice = item.notice && await event(item.notice);
            if (!root || (item.notice && !notice)) continue;
            const row = facts({ root, start, notice, result, incomplete: item.incomplete }, data.inheritedEventCount);
            if (row?.kind === kind) records.push(row);
          } catch { warn('verification'); }
        }
      }
      cancel.throwIfAborted();
      if (ctx.sessions.get(id) !== live) return [];
      if (orphans.length && revision === writeRevision) track(prune(id, orphans, true).catch(() => warn('cleanup')));
      return records;
    } catch { return []; }
  }
  function close() {
    lifetime.abort();
    return closing ??= (async () => {
      await ready;
      await Promise.all(jobs);
      pending.clear();
      try { await domain?.close(); } catch { warn('close'); }
    })();
  }
  return { save, read, close };
}
