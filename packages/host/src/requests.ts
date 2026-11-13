/**
 * Requests the host puts to the person in the browser: permission approval
 * and confirmation. Each has a random id and is answered at most once. An
 * answer is checked for shape by the request's own validator before it
 * reaches the runtime, which validates it again; anything that does not fit
 * counts as a refusal. A request that is not answered in time is refused.
 *
 * A request is refused at once when no page is connected, except one that
 * is made to wait for a page (the permission review when the app starts,
 * since the page cannot be open before the address exists). Requests still
 * waiting are shown again to a page that connects, so a reload loses
 * nothing.
 */
import { randomUUID } from 'node:crypto';

export type RequestKind = 'approve' | 'confirm';

export interface AskOptions<T> {
  /** Longest wait for an answer, in ms. */
  timeoutMs: number;
  /** What a refusal is: no answer, no page, too many requests, a malformed answer. */
  refusal: T;
  /** Turns a raw answer from the page into a value, or the refusal. Never throws. */
  validate(raw: unknown): T;
  /** Wait for a page instead of refusing when none is connected. */
  waitForPage?: boolean;
  /** Withdraws the request when aborted. */
  signal?: AbortSignal;
}

interface Pending {
  id: string;
  kind: RequestKind;
  message: Record<string, unknown>;
  finish(raw: unknown, answered: boolean): void;
}

export interface RequestsOptions {
  /** Most requests waiting at once. Further ones are refused. */
  maxPending: number;
  /** How many pages are connected now. */
  connected(): number;
  /** Sends a message to every connected page. */
  broadcast(message: Record<string, unknown>): void;
  log(line: string): void;
}

export class HostRequests {
  private readonly pending = new Map<string, Pending>();
  private readonly options: RequestsOptions;
  private closed = false;

  constructor(options: RequestsOptions) {
    this.options = options;
  }

  /** Puts a request to the person. Resolves with the validated answer or the refusal; never rejects. */
  ask<T>(kind: RequestKind, message: Record<string, unknown>, options: AskOptions<T>): Promise<T> {
    if (this.closed) return Promise.resolve(options.refusal);
    if (options.waitForPage !== true && this.options.connected() === 0) {
      this.options.log(`${kind === 'approve' ? 'a permission review' : 'a confirmation'} was refused: no page is open`);
      return Promise.resolve(options.refusal);
    }
    if (this.pending.size >= this.options.maxPending) {
      this.options.log(`${kind === 'approve' ? 'a permission review' : 'a confirmation'} was refused: too many requests are waiting`);
      return Promise.resolve(options.refusal);
    }
    if (options.signal?.aborted === true) return Promise.resolve(options.refusal);
    const id = randomUUID();
    return new Promise<T>((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        this.options.log(`${kind === 'approve' ? 'the permission review' : 'the confirmation'} was not answered in time and counts as refused`);
        finish(undefined, false);
      }, options.timeoutMs);
      const onAbort = (): void => finish(undefined, false);
      options.signal?.addEventListener('abort', onAbort, { once: true });
      const finish = (raw: unknown, answered: boolean): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        this.pending.delete(id);
        this.options.broadcast({ type: 'withdrawn', id });
        let value = options.refusal;
        if (answered) {
          try {
            value = options.validate(raw);
          } catch {
            value = options.refusal;
          }
        }
        resolve(value);
      };
      const entry: Pending = { id, kind, message: { type: 'request', id, kind, ...message }, finish };
      this.pending.set(id, entry);
      this.options.broadcast(entry.message);
    });
  }

  /** Delivers an answer from a page. Returns false for an id that is not waiting (unknown, or answered already). */
  answer(id: unknown, raw: unknown): boolean {
    if (typeof id !== 'string') return false;
    const p = this.pending.get(id);
    if (p === undefined) return false;
    p.finish(raw, true);
    return true;
  }

  /** The messages of requests still waiting, for a page that just connected. */
  waiting(): Record<string, unknown>[] {
    return [...this.pending.values()].map((p) => p.message);
  }

  /** Refuses everything waiting and every later request. */
  close(): void {
    this.closed = true;
    for (const p of [...this.pending.values()]) p.finish(undefined, false);
  }

  get size(): number {
    return this.pending.size;
  }
}
