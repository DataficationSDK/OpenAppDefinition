/**
 * Reference provider for `org.openappdefinition.core:notify`. `send`
 * reaches the person on whose behalf the call is made, and `sendTo` the
 * principal named, sent on that person's behalf. Each notification goes to
 * the host's `deliver` callback, which is told the person it is for, and,
 * unless turned off, into a bounded in-memory outbox per recipient that the
 * host can read and subscribe to. Nothing an app sends is readable by any
 * app.
 */
import type { AppRef, CapabilityProvider, PersonRef, ProviderInstance } from '@openappdefinition/runtime';
import {
  guarded,
  CORE_CATALOG,
  CORE_VERSION,
  Connection,
  OnceLogs,
  agentOf,
  instanceKey,
  jsonSize,
  fail,
  hostCallback,
  isObject,
  isoFromMs,
  clockMs,
  limitOption,
  nextId,
  optionalString,
  plainJson,
  randomIds,
  readConnect,
  readEnum,
  readInput,
  readPrincipal,
  readSignal,
  readString,
  requirePerson,
  throwIfAborted,
  DEFAULT_PROVIDER_NAMES,
  NOTICES_NOT_ASKED,
  containedScopes,
  providerName,
} from './util.ts';
import type { IdSource } from './util.ts';
import type { Clock } from '@openappdefinition/runtime';
import { SystemClock } from '@openappdefinition/runtime';

export type Urgency = 'low' | 'normal' | 'high';

/** One notification as the host receives it. */
export interface Notification {
  id: string;
  /** When it was sent, from the provider's clock. */
  at: string;
  app: AppRef;
  alias: string;
  /** The person on whose behalf it was sent: the person of the acting principal. */
  from: PersonRef;
  /** Whether an agent started the work that sent it, and which. */
  agent: { id: string; name?: string } | null;
  /** Id of the principal to notify: the sender themselves for `send`. */
  to: string;
  /** `send` notifies the current user; `sendTo` another principal. */
  kind: 'self' | 'other';
  title: string;
  body?: string;
  /** The view to open when the notification is opened; the host opens the start view when it does not exist. */
  view?: string;
  /** The input of that view; the host opens the start view when it does not fit the view's input. */
  viewInput?: Record<string, unknown>;
  urgency: Urgency;
}

/** What `deliver` is told besides the notification. */
export interface DeliveryContext {
  /** The principal id the notification is for. */
  to: string;
  signal: AbortSignal | undefined;
}

export interface NotifyOptions {
  id?: string;
  /** The name a person is shown for this provider when asked for a permission: plain text, at most 80 characters. Default: "Notifications sent by this host". */
  name?: string;
  clock?: Clock;
  newId?: IdSource;
  /**
   * Delivers a notification to the principal `ctx.to`. A sink that throws or
   * rejects fails the operation with a fixed message; the host's error text
   * is not passed on.
   */
  deliver?: (notification: Notification, ctx: DeliveryContext) => void | Promise<void>;
  /**
   * Whether `sendTo` may notify this principal id on behalf of `from`, the
   * person sending. Default: only `from` themselves, so an app cannot invent
   * recipients. `providersFor` allows the people of the directory it is
   * given.
   */
  canNotify?: (to: string, from: PersonRef, app: AppRef) => boolean;
  /**
   * The host's word that it shows every notification inside this app, on
   * the pages of the person it is for, and by itself passes none to
   * anything outside it. A notification to the person themselves
   * (`notify.self`) then stays inside the app, so nobody is asked for it
   * (`ProviderInstance.contained`). What the person turns on themselves in
   * the host's own interface, such as having the browser also show the
   * notices while the page is in the background, is their choice and does
   * not change this. A notification to another person reaches that person
   * and is asked as before. Default false.
   */
  shownInside?: boolean;
  /** Whether to keep the outbox. Default true. */
  outbox?: boolean;
  /** Most notifications kept for one recipient of one instance; older ones are dropped. Default 200. */
  outboxSize?: number;
  /** Most bytes (JSON text) of notifications kept for one recipient of one instance. Default 256 KiB. */
  outboxBytes?: number;
  /** Most bytes of notifications kept for one instance, all recipients together. Default 1 MiB. */
  instanceBytes?: number;
  /** Most recipients whose notifications one instance keeps; the least recently notified is dropped first. Default 1000. */
  maxRecipients?: number;
  /** Most instances whose outboxes are kept; the least recently used is dropped first. Default 1000. */
  maxInstances?: number;
}

export interface NotifyProvider extends CapabilityProvider {
  /** Notifications kept, oldest first: for one recipient, or for every recipient. */
  outbox(filter?: { to?: string; app?: AppRef }): Notification[];
  /** Hears every notification as it is sent. */
  onNotification(listener: (n: Notification) => void): () => void;
  clearOutbox(): void;
}

const URGENCIES = ['low', 'normal', 'high'] as const;
const TITLE = { min: 1, max: 200, singleLine: true };
const BODY = { max: 4000 };
const VIEW = { min: 1, max: 100, singleLine: true };
const ID = { min: 1, max: 256, singleLine: true };
const MAX_VIEW_INPUT = 16 * 1024;

interface Kept {
  n: Notification;
  bytes: number;
}

/**
 * The notifications one instance keeps, by recipient, within a count and a
 * byte budget per recipient and a byte budget for the instance. Only this
 * instance's own notifications are ever dropped to make room.
 */
class InstanceOutbox {
  readonly recipients = new Map<string, { items: Kept[]; bytes: number }>();
  bytes = 0;

  private readonly perRecipient: number;
  private readonly recipientBytes: number;
  private readonly instanceBytes: number;
  private readonly maxRecipients: number;

  constructor(perRecipient: number, recipientBytes: number, instanceBytes: number, maxRecipients: number) {
    this.perRecipient = perRecipient;
    this.recipientBytes = recipientBytes;
    this.instanceBytes = instanceBytes;
    this.maxRecipients = maxRecipients;
  }

  add(n: Notification, bytes: number): void {
    if (bytes > this.recipientBytes || bytes > this.instanceBytes) return;
    let r = this.recipients.get(n.to);
    if (r !== undefined) this.recipients.delete(n.to);
    else r = { items: [], bytes: 0 };
    this.recipients.set(n.to, r);
    r.items.push({ n, bytes });
    r.bytes += bytes;
    this.bytes += bytes;
    while (r.items.length > this.perRecipient || r.bytes > this.recipientBytes) this.dropOldest(n.to, r);
    while (this.recipients.size > this.maxRecipients || this.bytes > this.instanceBytes) {
      const [to, oldest] = this.recipients.entries().next().value as [string, { items: Kept[]; bytes: number }];
      this.dropOldest(to, oldest);
    }
  }

  private dropOldest(to: string, r: { items: Kept[]; bytes: number }): void {
    const k = r.items.shift();
    if (k !== undefined) {
      r.bytes -= k.bytes;
      this.bytes -= k.bytes;
    }
    if (r.items.length === 0) this.recipients.delete(to);
  }

  list(to?: string): Notification[] {
    if (to !== undefined) return (this.recipients.get(to)?.items ?? []).map((k) => k.n);
    return [...this.recipients.values()].flatMap((r) => r.items.map((k) => k.n));
  }
}

export function notifyProvider(options: NotifyOptions = {}): NotifyProvider {
  const clock = options.clock ?? new SystemClock();
  const ids = options.newId ?? randomIds();
  const keep = options.outbox !== false;
  const size = limitOption(options.outboxSize, 'outboxSize', 200);
  const recipientBytes = limitOption(options.outboxBytes, 'outboxBytes', 256 * 1024);
  const instanceBytes = limitOption(options.instanceBytes, 'instanceBytes', 1024 * 1024);
  const maxRecipients = limitOption(options.maxRecipients, 'maxRecipients', 1000);
  const maxInstances = limitOption(options.maxInstances, 'maxInstances', 1000);
  const boxes = new Map<string, InstanceOutbox>();
  const watchers = new Set<(n: Notification) => void>();
  const once = new OnceLogs(() => clockMs(clock));
  const canNotify = options.canNotify ?? ((to: string, from: PersonRef): boolean => to === from.id);

  const file = (n: Notification): void => {
    const key = instanceKey(n.app);
    let box = boxes.get(key);
    if (box !== undefined) boxes.delete(key);
    else box = new InstanceOutbox(size, recipientBytes, instanceBytes, maxRecipients);
    boxes.set(key, box);
    box.add(n, jsonSize(n));
    while (boxes.size > maxInstances) boxes.delete(boxes.keys().next().value as string);
  };

  const provider: NotifyProvider = {
    id: options.id ?? 'org.openappdefinition.providers.notify',
    name: providerName(options.name, DEFAULT_PROVIDER_NAMES.notify),
    contract: `${CORE_CATALOG}:notify`,
    version: CORE_VERSION,
    pricing: { model: 'free' },
    outbox(filter) {
      const app = filter?.app;
      const from = app === undefined ? [...boxes.values()] : [boxes.get(instanceKey(app))].filter((b): b is InstanceOutbox => b !== undefined);
      return from
        .flatMap((b) => b.list(filter?.to))
        .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
        .map((n) => structuredClone(n));
    },
    onNotification(listener) {
      watchers.add(listener);
      return () => {
        watchers.delete(listener);
      };
    },
    clearOutbox: () => boxes.clear(),
    connect(_config: unknown, ctx: unknown): ProviderInstance {
      const { app, alias, part } = readConnect(ctx);
      const conn = new Connection();
      return guarded({
        ...(options.shownInside === true ? { contained: containedScopes(['notify.self'], NOTICES_NOT_ASKED) } : {}),
        async call(operation, input, callCtx) {
          conn.check();
          const signal = readSignal(callCtx);
          throwIfAborted(signal);
          const principal = readPrincipal(callCtx);
          if (operation !== 'send' && operation !== 'sendTo') fail(`notify has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
          // The current user is the person of the acting principal; agents and the app never are.
          const person = requirePerson(callCtx, 'a notification');
          const fields = operation === 'send' ? ['title', 'body', 'view', 'viewInput', 'urgency'] : ['to', 'title', 'body', 'view', 'viewInput', 'urgency'];
          const v = readInput(input, operation, fields);
          let to: string;
          if (operation === 'sendTo') {
            to = readString(v['to'], 'to', ID);
            let allowed = false;
            try {
              allowed = canNotify(to, { ...person }, { ...app }) === true;
            } catch {
              allowed = false;
            }
            if (!allowed) fail('that person cannot be notified from this app');
          } else {
            to = person.id;
          }
          const n: Notification = {
            id: '',
            at: '',
            app: { ...app },
            alias,
            from: { ...person },
            agent: agentOf(principal),
            to,
            kind: operation === 'send' ? 'self' : 'other',
            title: readString(v['title'], 'title', TITLE),
            urgency: readEnum(v['urgency'], 'urgency', URGENCIES, 'normal'),
          };
          const body = optionalString(v['body'], 'body', BODY);
          if (body !== undefined) n.body = body;
          const view = optionalString(v['view'], 'view', VIEW);
          if (view !== undefined) n.view = view;
          if (v['viewInput'] !== undefined) {
            const vi = plainJson(v['viewInput'], 'viewInput');
            if (!isObject(vi)) fail('viewInput must be an object');
            if (JSON.stringify(vi).length > MAX_VIEW_INPUT) fail(`viewInput is larger than ${MAX_VIEW_INPUT} characters`);
            n.viewInput = vi;
          }
          return once.run(app, callCtx, [part, alias, operation], v, async (made) => {
            n.id = nextId(ids);
            n.at = isoFromMs(clockMs(clock));
            const deliver = options.deliver;
            if (deliver !== undefined) {
              await hostCallback(() => deliver(structuredClone(n), { to, signal }), signal, 'the notification could not be delivered');
            }
            made();
            if (keep) file(n);
            for (const w of [...watchers]) {
              try {
                w(structuredClone(n));
              } catch {
                // A failing watcher does not undo a delivered notification.
              }
            }
            return n.id;
          });
        },
        dispose: () => conn.dispose(),
      });
    },
  };
  return provider;
}
