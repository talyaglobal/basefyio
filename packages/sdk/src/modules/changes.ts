/**
 * Shared machinery behind `on()` on collections (`bf.db.<name>.on`) and tables
 * (`bf.tables.<name>.on`): one realtime channel per client, client-side filter
 * matching, and the streaming subscription object.
 */

import type { RealtimeChangePayload, RealtimeChannel, RealtimeClient } from './realtime.js';

export type ChangeType = 'INSERT' | 'UPDATE' | 'DELETE';

/** A change to a document (collection) or a row (table). */
export interface ChangeEvent<D> {
  type: ChangeType;
  /** The new document/row (INSERT, UPDATE); the deleted one on a DELETE (when the server sent it whole). */
  document: D | null;
  /** UPDATE only: what the server sends about the old row, which is just its key, never the old values. */
  previous?: Partial<D>;
  eventId: string;
  commitTimestamp: string;
}

/** Filter shape shared by collections and tables (a NoSqlFilter-compatible object). */
export type ChangeFilter = Record<string, unknown>;

/* ─────────────── client-side filter ─────────────── */

const FILTER_OPS = new Set([
  '$eq', '$ne', '$gt', '$gte', '$lt', '$lte', '$in', '$nin', '$contains', '$exists', '$regex', '$iregex',
]);
const isOpObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) &&
  Object.keys(v).length > 0 && Object.keys(v).every((k) => k.startsWith('$'));
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const getPath = (obj: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((o, k) => (o != null && typeof o === 'object' ? (o as any)[k] : undefined), obj);

/** Throws on operators the client-side matcher does not know, so a typo never silently matches everything. */
export function assertSupportedFilter(filter: ChangeFilter | undefined): void {
  for (const [k, v] of Object.entries(filter ?? {})) {
    if (k === '$and' || k === '$or') {
      for (const f of v as ChangeFilter[]) assertSupportedFilter(f);
    } else if (k.startsWith('$')) {
      throw new TypeError(`on(): unsupported filter operator ${k}`);
    } else if (isOpObject(v)) {
      for (const op of Object.keys(v)) {
        if (!FILTER_OPS.has(op)) throw new TypeError(`on(): unsupported filter operator ${op}`);
      }
    }
  }
}

function matchOp(actual: unknown, op: string, arg: any): boolean {
  switch (op) {
    case '$eq': return same(actual, arg);
    case '$ne': return !same(actual, arg);
    case '$gt': return actual != null && (actual as any) > arg;
    case '$gte': return actual != null && (actual as any) >= arg;
    case '$lt': return actual != null && (actual as any) < arg;
    case '$lte': return actual != null && (actual as any) <= arg;
    case '$in': return Array.isArray(arg) && arg.some((x) => same(x, actual));
    case '$nin': return Array.isArray(arg) && !arg.some((x) => same(x, actual));
    case '$exists': return (actual !== undefined) === !!arg;
    case '$regex': return typeof actual === 'string' && new RegExp(arg).test(actual);
    case '$iregex': return typeof actual === 'string' && new RegExp(arg, 'i').test(actual);
    case '$contains':
      if (Array.isArray(actual)) return actual.some((x) => same(x, arg));
      if (typeof actual === 'string') return actual.includes(String(arg));
      if (actual && typeof actual === 'object' && arg && typeof arg === 'object') {
        return Object.entries(arg).every(([k, v]) => same((actual as any)[k], v));
      }
      return false;
    default: return false;
  }
}

/** Client-side match of a document's fields against a filter (the operator subset `on()` supports). */
export function matchesFilter(data: unknown, filter: ChangeFilter | undefined): boolean {
  for (const [k, v] of Object.entries(filter ?? {})) {
    if (k === '$and') { if (!(v as ChangeFilter[]).every((f) => matchesFilter(data, f))) return false; continue; }
    if (k === '$or') { if (!(v as ChangeFilter[]).some((f) => matchesFilter(data, f))) return false; continue; }
    const actual = getPath(data, k);
    if (isOpObject(v)) {
      if (!Object.entries(v).every(([op, arg]) => matchOp(actual, op, arg))) return false;
    } else if (!same(actual, v)) return false;
  }
  return true;
}

/* ─────────────── hub: one channel per client ─────────────── */

type ChangeCb = (change: RealtimeChangePayload) => void;
export type ChangeKind = 'collection' | 'table';

/**
 * One realtime channel (one stream) per client, shared by every `on()` call on every
 * collection and table. It is opened by the first subscription and closed by the last unsubscribe.
 */
export class ChangesHub {
  private channel: RealtimeChannel | null = null;
  private ready: Promise<void> = Promise.resolve();
  private readonly wired = new Set<string>();
  private readonly listeners = new Map<string, Set<ChangeCb>>();
  private count = 0;

  constructor(private readonly getRealtime: () => RealtimeClient) {}

  add(kind: ChangeKind, name: string, cb: ChangeCb): { ready: Promise<void>; remove: () => void } {
    const key = `${kind}:${name}`;
    let set = this.listeners.get(key);
    if (!set) this.listeners.set(key, (set = new Set()));
    set.add(cb);
    this.count++;

    const first = !this.channel;
    if (!this.channel) {
      this.channel = this.getRealtime().channel('sdk-changes');
      this.wired.clear();
    }
    const channel = this.channel;
    if (!this.wired.has(key)) {
      this.wired.add(key);
      channel.on('data_change', kind === 'table' ? { table: name } : { collection: name }, (change) => {
        for (const l of [...(this.listeners.get(key) ?? [])]) l(change);
      });
    }
    if (first) {
      this.ready = channel.subscribe().then(() => undefined, () => undefined);
    }

    let removed = false;
    return {
      ready: this.ready,
      remove: () => {
        if (removed) return;
        removed = true;
        set!.delete(cb);
        if (--this.count === 0 && this.channel) {
          this.channel.unsubscribe();
          this.channel = null;
        }
      },
    };
  }
}

/* ─────────────── the subscription ─────────────── */

const BUFFER_MAX = 100;

/** True for the resolve/reject functions the JS runtime passes to `then` on `await` / `Promise.resolve`. */
function isRuntimeResolver(fn: unknown): boolean {
  if (typeof fn !== 'function' || (fn as { name?: string }).name !== '') return false;
  return /\{\s*\[native code\]\s*\}\s*$/.test(Function.prototype.toString.call(fn));
}

/**
 * What `on()` returns: a live stream of changes.
 *
 * `then(cb)` here is a **stream listener, not a one-shot promise**: `cb` runs on EVERY matching
 * change until `unsubscribe()`. It returns the subscription itself, so `.then(a).then(b)` registers
 * both and `.catch(fn)` registers an error handler (errors thrown by a callback; delivery goes on).
 * `await sub` (the runtime calls `then` with its own resolve/reject) is the exception: it resolves
 * once with the next event and does not loop; do not `return` a subscription from an async
 * function. Events arriving before the first listener are kept (last 100) and replayed to it.
 */
export class ChangeSubscription<E> {
  private readonly listeners: Array<(e: E) => unknown> = [];
  private readonly errorHandlers: Array<(err: unknown) => void> = [];
  private readonly buffer: E[] = [];
  private readonly waiters: Array<{ resolve: (e: E) => void; reject: (e: unknown) => void }> = [];
  private closed = false;
  private warned = false;
  private remove: () => void = () => {};
  /** Resolves once the stream is open (or the subscription ended first). Never rejects. */
  ready: Promise<void> = Promise.resolve();

  /** @internal wired by the owner of the subscription. */
  attach(entry: { ready: Promise<void>; remove: () => void }, handler?: (e: E) => void): this {
    this.ready = entry.ready;
    this.remove = entry.remove;
    if (handler) this.listeners.push(handler);
    return this;
  }

  /** @internal */
  deliver(event: E): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter.resolve(event);
    if (this.listeners.length > 0) {
      this.dispatch(event);
    } else if (!waiter) {
      this.buffer.push(event);
      if (this.buffer.length > BUFFER_MAX) {
        this.buffer.shift();
        if (!this.warned) {
          this.warned = true;
          console.warn(`basefyio: on() buffered more than ${BUFFER_MAX} events before a listener was registered; dropping the oldest`);
        }
      }
    }
  }

  private dispatch(event: E): void {
    for (const cb of [...this.listeners]) {
      try {
        const r = cb(event);
        if (r && typeof (r as Promise<unknown>).then === 'function') {
          (r as Promise<unknown>).then(undefined, (err) => this.fail(err));
        }
      } catch (err) {
        this.fail(err);
      }
    }
  }

  private fail(err: unknown): void {
    for (const h of [...this.errorHandlers]) {
      try { h(err); } catch { /* an error handler must not stop the stream */ }
    }
  }

  /**
   * Register a listener for every matching change; returns this subscription.
   * `onError` runs when a listener throws. See the class note about `await`.
   */
  then(onEvent?: ((event: E) => unknown) | null, onError?: ((err: unknown) => void) | null): this {
    if (isRuntimeResolver(onEvent)) {
      // `await sub` / Promise.resolve(sub): one event, once, no loop.
      const resolve = onEvent as (e: E) => void;
      const reject = (isRuntimeResolver(onError) ? onError : () => {}) as (e: unknown) => void;
      const first = this.buffer.shift();
      if (first !== undefined) resolve(first);
      else if (this.closed) reject(new Error('unsubscribed'));
      else this.waiters.push({ resolve, reject });
      return this;
    }
    if (typeof onError === 'function') this.errorHandlers.push(onError);
    if (typeof onEvent === 'function') {
      this.listeners.push(onEvent);
      if (this.buffer.length > 0) {
        // Replay once the current synchronous chain (`.then(a).then(b)`) has registered everyone.
        queueMicrotask(() => {
          if (this.closed) return;
          for (const e of this.buffer.splice(0)) this.dispatch(e);
        });
      }
    }
    return this;
  }

  /** Register an error handler (a listener that threw); returns this subscription. */
  catch(onError: (err: unknown) => void): this {
    this.errorHandlers.push(onError);
    return this;
  }

  /** Resolves with the next matching event (events seen while nobody listened are buffered). */
  next(): Promise<E> {
    const e = this.buffer.shift();
    if (e !== undefined) return Promise.resolve(e);
    if (this.closed) return Promise.reject(new Error('unsubscribed'));
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  /** Stop listening: no more callbacks; the shared stream closes with the last subscription. */
  unsubscribe(): void {
    if (this.closed) return;
    this.closed = true;
    this.remove();
    this.listeners.length = 0;
    for (const w of this.waiters.splice(0)) w.reject(new Error('unsubscribed'));
  }
}

/** Build the event from a realtime payload; `dataOf` picks the fields the filter reads. */
export function subscribeChanges<D>(
  hub: ChangesHub,
  kind: ChangeKind,
  name: string,
  filter: ChangeFilter | undefined,
  dataOf: (row: any) => unknown,
  handler?: (event: ChangeEvent<D>) => void,
): ChangeSubscription<ChangeEvent<D>> {
  assertSupportedFilter(filter);
  const sub = new ChangeSubscription<ChangeEvent<D>>();
  const entry = hub.add(kind, name, (change) => {
    const row = (change.type === 'DELETE' ? change.old : change.new) as any;
    if (!matchesFilter(dataOf(row), filter)) return;
    const event: ChangeEvent<D> = {
      type: change.type,
      document: (row as D) ?? null,
      eventId: change.eventId,
      commitTimestamp: change.commitTimestamp,
    };
    if (change.type === 'UPDATE' && change.old) event.previous = change.old as Partial<D>;
    sub.deliver(event);
  });
  return sub.attach(entry, handler);
}
