/**
 * Requests the host puts to one person in the browser: a permission review
 * (the runtime's `Approver.decide`) and the person's own steps of an
 * interactive operation (the providers' `InteractionHost.ask`). Each has a
 * random id, is addressed to exactly one person, is shown only on that
 * person's pages and is answered at most once, only through that person's
 * own address. An answer is checked for shape by the request's own
 * validator before it reaches the runtime or the provider, which check it
 * again; anything that does not fit counts as a refusal. A request that is
 * not answered in time is refused.
 *
 * A request is refused at once when none of the person's pages is
 * connected, except one made to wait for a page (the permission review as
 * the app starts, since the page cannot be open before its address exists).
 * Requests still waiting are shown again to a page of that person that
 * connects, so a reload loses nothing.
 */
import { randomUUID } from 'node:crypto';

export type RequestKind = 'approve' | 'interaction';

export interface AskOptions<T> {
  /** Longest wait for an answer, in ms. */
  timeoutMs: number;
  /** What a refusal is: no answer, no page, too many requests, a malformed answer. */
  refusal: T;
  /** Turns a raw answer from the page into a value, or the refusal. May be asynchronous; never rejects. */
  validate(raw: unknown): T | Promise<T>;
  /** Wait for a page instead of refusing when none of the person's pages is connected. */
  waitForPage?: boolean;
  /** Withdraws the request when aborted. */
  signal?: AbortSignal;
  /** Called instead of resolving with the refusal when no page of the person is connected and `waitForPage` is not set. */
  noPage?: () => T;
}

interface Pending {
  id: string;
  person: string;
  kind: RequestKind;
  message: Record<string, unknown>;
  finish(raw: unknown, answered: boolean): void;
}

export interface RequestsOptions {
  /** Most requests waiting for one person at once. Further ones are refused. */
  maxPending: number;
  /** How many of a person's pages are connected now. */
  connected(person: string): number;
  /** Sends a message to every connected page of one person. */
  send(person: string, message: Record<string, unknown>): void;
  log(line: string): void;
}

const WORDS: Record<RequestKind, string> = { approve: 'a permission review', interaction: "a step of the person's own" };

export class HostRequests {
  private readonly pending = new Map<string, Pending>();
  private readonly options: RequestsOptions;
  private closed = false;

  constructor(options: RequestsOptions) {
    this.options = options;
  }

  private countFor(person: string): number {
    let n = 0;
    for (const p of this.pending.values()) if (p.person === person) n++;
    return n;
  }

  /** Puts a request to one person. Resolves with the validated answer or the refusal; rejects only when `noPage` throws. */
  ask<T>(person: string, kind: RequestKind, message: Record<string, unknown>, options: AskOptions<T>): Promise<T> {
    if (this.closed) return Promise.resolve(options.refusal);
    if (options.waitForPage !== true && this.options.connected(person) === 0) {
      this.options.log(`${WORDS[kind]} was refused: no page of the person is open`);
      if (options.noPage !== undefined) {
        try {
          return Promise.resolve(options.noPage());
        } catch (e) {
          return Promise.reject(e);
        }
      }
      return Promise.resolve(options.refusal);
    }
    if (this.countFor(person) >= this.options.maxPending) {
      this.options.log(`${WORDS[kind]} was refused: too many requests are waiting for the person`);
      return Promise.resolve(options.refusal);
    }
    if (options.signal?.aborted === true) return Promise.resolve(options.refusal);
    const id = randomUUID();
    return new Promise<T>((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        this.options.log(`${WORDS[kind]} was not answered in time and counts as refused`);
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
        this.options.send(person, { type: 'withdrawn', id });
        if (!answered) {
          resolve(options.refusal);
          return;
        }
        let value: T | Promise<T>;
        try {
          value = options.validate(raw);
        } catch {
          value = options.refusal;
        }
        Promise.resolve(value).then(resolve, () => resolve(options.refusal));
      };
      const entry: Pending = { id, person, kind, message: { type: 'request', id, kind, ...message }, finish };
      this.pending.set(id, entry);
      this.options.send(person, entry.message);
    });
  }

  /**
   * Delivers an answer from a page of `person`. Returns false for an id that
   * is not waiting (unknown, answered already, or addressed to someone else).
   */
  answer(person: string, id: unknown, raw: unknown): boolean {
    if (typeof id !== 'string') return false;
    const p = this.pending.get(id);
    if (p === undefined || p.person !== person) return false;
    p.finish(raw, true);
    return true;
  }

  /** The messages of requests still waiting for a person, for a page of theirs that just connected. */
  waiting(person: string): Record<string, unknown>[] {
    return [...this.pending.values()].filter((p) => p.person === person).map((p) => p.message);
  }

  /** Refuses everything waiting for one person, as if it had not been answered. Returns how many there were. */
  refuseAll(person: string): number {
    let n = 0;
    for (const p of [...this.pending.values()]) {
      if (p.person !== person) continue;
      n++;
      p.finish(undefined, false);
    }
    return n;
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
