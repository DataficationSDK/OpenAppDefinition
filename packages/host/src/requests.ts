/**
 * Requests the host puts to one person in the browser: a permission review
 * (the runtime's `Approver.decide`), the person's own steps of an
 * interactive operation (the providers' `InteractionHost.ask`), and a
 * question to the device one page of theirs is open on (its position, its
 * clipboard; see device.ts). Each has a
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
 *
 * A request made for one page (`page`) is sent to that page only, is
 * answered only from it, is never shown to another page, and is refused at
 * once when that page is not connected or as soon as it goes away.
 */
import { randomUUID } from 'node:crypto';

export type RequestKind = 'approve' | 'interaction' | 'device';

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
  /**
   * The one page (a connection of the person's) the request is for: it is
   * sent there only and answered only from there, and refused when that
   * page is not connected or goes away. Needs `RequestsOptions.sendTo`.
   */
  page?: string;
}

interface Pending {
  id: string;
  person: string;
  kind: RequestKind;
  /** The one page the request is for, when it is for one. */
  page?: string;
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
  /** Sends a message to one connected page of `person`; false when that page is not connected (or not theirs). For requests made for one page. */
  sendTo?(person: string, page: string, message: Record<string, unknown>): boolean;
  log(line: string): void;
}

const WORDS: Record<RequestKind, string> = { approve: 'a permission review', interaction: "a step of the person's own", device: "a question to the person's device" };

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
    const page = options.page;
    if (page !== undefined && this.options.sendTo === undefined) return Promise.resolve(options.refusal);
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
        if (page === undefined) this.options.send(person, { type: 'withdrawn', id });
        else this.options.sendTo!(person, page, { type: 'withdrawn', id });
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
      const entry: Pending = { id, person, kind, ...(page === undefined ? {} : { page }), message: { type: 'request', id, kind, ...message }, finish };
      this.pending.set(id, entry);
      if (page === undefined) {
        this.options.send(person, entry.message);
        return;
      }
      // A request for one page that cannot reach it is refused at once.
      if (!this.options.sendTo!(person, page, entry.message)) {
        this.options.log(`${WORDS[kind]} was refused: the page it was for is not open`);
        finish(undefined, false);
      }
    });
  }

  /**
   * Delivers an answer from a page of `person` (`page`, the connection it
   * came over, when the page says). Returns false for an id that is not
   * waiting (unknown, answered already, addressed to someone else, or made
   * for another page than the one answering).
   */
  answer(person: string, id: unknown, raw: unknown, page?: string): boolean {
    if (typeof id !== 'string') return false;
    const p = this.pending.get(id);
    if (p === undefined || p.person !== person) return false;
    if (p.page !== undefined && p.page !== page) return false;
    p.finish(raw, true);
    return true;
  }

  /** The messages of requests still waiting for a person, for a page of theirs that just connected. A request made for one page is not among them. */
  waiting(person: string): Record<string, unknown>[] {
    return [...this.pending.values()].filter((p) => p.person === person && p.page === undefined).map((p) => p.message);
  }

  /** The messages of the requests waiting that were made for `page`. */
  waitingAt(page: string): Record<string, unknown>[] {
    return [...this.pending.values()].filter((p) => p.page === page).map((p) => p.message);
  }

  /** A page went away: every request made for it is refused, as if it had not been answered. Returns how many there were. */
  pageGone(page: string): number {
    let n = 0;
    for (const p of [...this.pending.values()]) {
      if (p.page !== page) continue;
      n++;
      p.finish(undefined, false);
    }
    return n;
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
