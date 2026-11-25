/**
 * The notifications an app sent, kept for the person each is for and shown
 * on that person's pages.
 *
 * - The notify provider hears every notification as it is sent
 *   (`onNotification`, after the call made its effect). The host keeps it
 *   here for its recipient, with whether that person has seen it, and the
 *   data directory writes it to `notifications.json` with the app's other
 *   data, so it survives the host stopping. Nothing waits for a page: `send`
 *   and `sendTo` return as they do without a page, and showing happens
 *   afterwards.
 * - What is kept is bounded as the provider bounds its own outbox
 *   (`NOTIFICATION_BOUNDS`: its defaults of `outboxSize`, `outboxBytes`,
 *   `instanceBytes` and `maxRecipients`); the oldest go first, and only
 *   ever the oldest of the same recipient, or of the recipient notified
 *   least recently.
 * - A page sees a notification as `pageNotification` gives it: the words,
 *   the time, whether it opens a view, who started it, and whether it is
 *   new. The view's input stays here; opening goes through the host by id.
 *
 * Only the person a notification is for reads it, marks it seen or clears
 * it: every read and change here names that person.
 */
import type { Notification } from '@openappdefinition/providers';

/** One notification as the host keeps it for its recipient. */
export interface KeptNotification {
  id: string;
  /** When it was sent, as the provider's clock gave it. */
  at: string;
  /** The person it is for. */
  to: string;
  /** `send` notifies the sender; `sendTo` another person, on the sender's behalf. */
  kind: 'self' | 'other';
  /** The person on whose behalf it was sent. */
  from: { id: string; name?: string };
  /** The agent whose work sent it, when an agent's did. */
  agent: { id: string; name?: string } | null;
  title: string;
  body?: string;
  view?: string;
  viewInput?: Record<string, unknown>;
  /** Whether the person it is for has seen it. */
  seen: boolean;
}

/** One notification as a page is told of it. */
export interface PageNotification {
  id: string;
  at: string;
  title: string;
  /** The beginning of the body. */
  body?: string;
  /** Whether it names a view to open. */
  opens: boolean;
  /** The agent whose work sent it. */
  agent: { id: string; name?: string } | null;
  /** For a notification sent on another person's behalf: that person's name. */
  from?: string;
  /** Whether the person has not seen it yet. */
  new: boolean;
}

export interface NotificationBounds {
  /** Most notifications kept for one person. */
  perRecipient: number;
  /** Most bytes (JSON text) kept for one person. */
  recipientBytes: number;
  /** Most bytes kept for everyone together. */
  instanceBytes: number;
  /** Most people whose notifications are kept; the one notified least recently goes first. */
  maxRecipients: number;
}

/** The notify provider's own outbox bounds, which the host keeps to: 200 and 256 KiB per person, 1 MiB in all, 1000 people. */
export const NOTIFICATION_BOUNDS: Readonly<NotificationBounds> = Object.freeze({ perRecipient: 200, recipientBytes: 256 * 1024, instanceBytes: 1024 * 1024, maxRecipients: 1000 });

/** The longest beginning of a body a page is sent: more than a notice or a row of the list shows. */
export const PAGE_BODY_CHARS = 600;

const FORMAT = 'oad-host-notifications';
const VERSION = 1;

interface Entry {
  n: KeptNotification;
  bytes: number;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function sizeOf(n: KeptNotification): number {
  return Buffer.byteLength(JSON.stringify(n), 'utf8');
}

function who(v: unknown, what: string): { id: string; name?: string } {
  if (!isObject(v) || typeof v['id'] !== 'string' || v['id'] === '' || v['id'].length > 256) throw new TypeError(`${what} has no usable id`);
  const name = v['name'];
  if (name !== undefined && typeof name !== 'string') throw new TypeError(`${what} has a name that is not text`);
  return { id: v['id'], ...(typeof name === 'string' ? { name: name.slice(0, 200) } : {}) };
}

/** A kept notification read back from the file: every field checked, nothing else kept. */
function readKept(v: unknown): KeptNotification {
  if (!isObject(v)) throw new TypeError('a notification is not an object');
  const text = (k: string, max: number, optional = false): string | undefined => {
    const x = v[k];
    if (x === undefined && optional) return undefined;
    if (typeof x !== 'string' || x.length > max) throw new TypeError(`a notification has no usable ${k}`);
    return x;
  };
  const kind = v['kind'];
  if (kind !== 'self' && kind !== 'other') throw new TypeError('a notification has no usable kind');
  if (typeof v['seen'] !== 'boolean') throw new TypeError('a notification does not say whether it was seen');
  const viewInput = v['viewInput'];
  if (viewInput !== undefined && !isObject(viewInput)) throw new TypeError('a notification has a view input that is not an object');
  const body = text('body', 4000, true);
  const view = text('view', 100, true);
  return {
    id: text('id', 256)!,
    at: text('at', 64)!,
    to: text('to', 256)!,
    kind,
    from: who(v['from'], 'a notification sender'),
    agent: v['agent'] === null || v['agent'] === undefined ? null : who(v['agent'], 'the agent of a notification'),
    title: text('title', 200)!,
    ...(body === undefined ? {} : { body }),
    ...(view === undefined ? {} : { view }),
    ...(viewInput === undefined ? {} : { viewInput: viewInput as Record<string, unknown> }),
    seen: v['seen'],
  };
}

/** What a page is told of a kept notification; `nameOf` gives a person's name as the host knows them. */
export function pageNotification(n: KeptNotification, nameOf: (id: string) => string | undefined): PageNotification {
  const body = n.body === undefined ? undefined : Array.from(n.body).slice(0, PAGE_BODY_CHARS).join('');
  return {
    id: n.id,
    at: n.at,
    title: n.title,
    ...(body === undefined || body === '' ? {} : { body }),
    opens: n.view !== undefined,
    agent: n.agent === null ? null : { ...n.agent },
    ...(n.kind === 'other' ? { from: nameOf(n.from.id) ?? n.from.name ?? n.from.id } : {}),
    new: !n.seen,
  };
}

/**
 * The notifications kept for the people of one instance, by person, each
 * person's oldest first. Changes are told to `onChange` listeners (the data
 * directory, which writes them shortly).
 */
export class NotificationStore {
  private readonly bounds: NotificationBounds;
  /** By person, the person notified least recently first. */
  private readonly people = new Map<string, { items: Entry[]; bytes: number }>();
  private bytes = 0;
  private readonly listeners = new Set<() => void>();

  constructor(bounds: Partial<NotificationBounds> = {}) {
    this.bounds = { ...NOTIFICATION_BOUNDS, ...bounds };
  }

  /** Calls `listener` after each change. Returns a function that stops. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private changed(): void {
    for (const l of [...this.listeners]) {
      try {
        l();
      } catch {
        // A listener's failure is its own.
      }
    }
  }

  /**
   * Keeps a notification the provider sent for its recipient, unseen.
   * Returns what was kept, or undefined when it is larger than one person's
   * share and so is not kept.
   */
  add(sent: Notification): KeptNotification | undefined {
    const n: KeptNotification = {
      id: String(sent.id),
      at: String(sent.at),
      to: String(sent.to),
      kind: sent.kind === 'other' ? 'other' : 'self',
      from: { id: String(sent.from?.id ?? ''), ...(typeof sent.from?.name === 'string' ? { name: sent.from.name } : {}) },
      agent: sent.agent === null || sent.agent === undefined ? null : { id: String(sent.agent.id), ...(typeof sent.agent.name === 'string' ? { name: sent.agent.name } : {}) },
      title: String(sent.title),
      ...(typeof sent.body === 'string' ? { body: sent.body } : {}),
      ...(typeof sent.view === 'string' ? { view: sent.view } : {}),
      ...(sent.viewInput === undefined ? {} : { viewInput: structuredClone(sent.viewInput) }),
      seen: false,
    };
    if (!this.put(n)) return undefined;
    this.changed();
    return { ...n };
  }

  /** Files one notification within the bounds. False when it alone is larger than a person's share or the whole. */
  private put(n: KeptNotification): boolean {
    const bytes = sizeOf(n);
    if (bytes > this.bounds.recipientBytes || bytes > this.bounds.instanceBytes) return false;
    let r = this.people.get(n.to);
    if (r !== undefined) this.people.delete(n.to);
    else r = { items: [], bytes: 0 };
    this.people.set(n.to, r);
    r.items.push({ n, bytes });
    r.bytes += bytes;
    this.bytes += bytes;
    while (r.items.length > this.bounds.perRecipient || r.bytes > this.bounds.recipientBytes) this.dropOldest(n.to, r);
    while (this.people.size > this.bounds.maxRecipients || this.bytes > this.bounds.instanceBytes) {
      const [to, oldest] = this.people.entries().next().value as [string, { items: Entry[]; bytes: number }];
      this.dropOldest(to, oldest);
    }
    return true;
  }

  private dropOldest(to: string, r: { items: Entry[]; bytes: number }): void {
    const e = r.items.shift();
    if (e !== undefined) {
      r.bytes -= e.bytes;
      this.bytes -= e.bytes;
    }
    if (r.items.length === 0) this.people.delete(to);
  }

  /** The person's notifications, newest first. */
  list(person: string): KeptNotification[] {
    return (this.people.get(person)?.items ?? []).map((e) => ({ ...e.n })).reverse();
  }

  /** The person's notifications not seen yet, newest first. */
  unseen(person: string): KeptNotification[] {
    return this.list(person).filter((n) => !n.seen);
  }

  /** One of the person's notifications. */
  get(person: string, id: string): KeptNotification | undefined {
    const e = this.people.get(person)?.items.find((x) => x.n.id === id);
    return e === undefined ? undefined : { ...e.n };
  }

  /** Marks the person's notifications with these ids as seen. Returns the ids that were not seen until now. */
  markSeen(person: string, ids: readonly string[]): string[] {
    const r = this.people.get(person);
    if (r === undefined) return [];
    const wanted = new Set(ids);
    const out: string[] = [];
    for (const e of r.items) {
      if (!wanted.has(e.n.id) || e.n.seen) continue;
      e.n.seen = true;
      out.push(e.n.id);
    }
    if (out.length > 0) this.changed();
    return out;
  }

  /** Forgets every notification kept for the person. Returns how many there were. */
  clear(person: string): number {
    const r = this.people.get(person);
    if (r === undefined) return 0;
    this.people.delete(person);
    this.bytes -= r.bytes;
    this.changed();
    return r.items.length;
  }

  /** What the data directory writes: every person's notifications, oldest first, the person notified least recently first. */
  snapshot(): { format: string; version: number; people: { to: string; items: KeptNotification[] }[] } {
    return { format: FORMAT, version: VERSION, people: [...this.people].map(([to, r]) => ({ to, items: r.items.map((e) => ({ ...e.n })) })) };
  }

  /** Puts back what `snapshot` gave. Throws, and keeps nothing, when it is not that. */
  restore(value: unknown): void {
    if (!isObject(value) || value['format'] !== FORMAT || value['version'] !== VERSION || !Array.isArray(value['people'])) throw new TypeError('it is not a list of notifications this host keeps');
    const read: KeptNotification[] = [];
    for (const p of value['people']) {
      if (!isObject(p) || typeof p['to'] !== 'string' || !Array.isArray(p['items'])) throw new TypeError('a person\'s notifications are not a list');
      for (const item of p['items']) {
        const n = readKept(item);
        if (n.to !== p['to']) throw new TypeError('a notification is kept for another person than its own');
        read.push(n);
      }
    }
    this.people.clear();
    this.bytes = 0;
    // Put back in the order kept, within the bounds as they are now.
    for (const n of read) this.put(n);
  }
}
