/**
 * Reference provider for `org.openappdefinition.core:notify`. Each
 * notification goes to a host-supplied sink and, unless turned off, into a
 * bounded in-memory outbox the host can read and subscribe to. Nothing an
 * app sends is readable by any app.
 */
import type { AppRef, CapabilityProvider, Principal, ProviderInstance } from '@openappdefinition/runtime';
import {
  CORE_CATALOG,
  CORE_VERSION,
  Connection,
  Ring,
  actingPerson,
  fail,
  hostCallback,
  isoFromMs,
  clockMs,
  limitOption,
  nextId,
  optionalString,
  randomIds,
  readConnect,
  readEnum,
  readInput,
  readPrincipal,
  readSignal,
  readString,
  throwIfAborted,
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
  /** The principal that sent it: the acting user, or the app acting for them. */
  from: { id: string; kind: string };
  /** Id of the principal to notify. */
  to: string;
  /** `send` notifies the current user; `sendTo` another principal. */
  kind: 'self' | 'other';
  title: string;
  body?: string;
  view?: string;
  urgency: Urgency;
}

export interface NotifyOptions {
  id?: string;
  clock?: Clock;
  newId?: IdSource;
  /**
   * Delivers a notification. A sink that throws or rejects fails the
   * operation with a fixed message; the host's error text is not passed on.
   */
  deliver?: (notification: Notification, ctx: { signal: AbortSignal | undefined }) => void | Promise<void>;
  /**
   * Whether `sendTo` may notify this principal id on behalf of `from`.
   * Default: any id. A host with a directory should restrict it.
   */
  canNotify?: (to: string, from: Principal) => boolean;
  /** Whether to keep the outbox. Default true. */
  outbox?: boolean;
  /** Most notifications kept in the outbox; older ones are dropped. Default 200. */
  outboxSize?: number;
}

export interface NotifyProvider extends CapabilityProvider {
  /** Notifications sent so far, oldest first, at most `outboxSize`. */
  outbox(): Notification[];
  /** Hears every notification as it is sent. */
  onNotification(listener: (n: Notification) => void): () => void;
  clearOutbox(): void;
}

const URGENCIES = ['low', 'normal', 'high'] as const;
const TITLE = { min: 1, max: 200, singleLine: true };
const BODY = { max: 4000 };
const VIEW = { min: 1, max: 100, singleLine: true };
const ID = { min: 1, max: 256, singleLine: true };

export function notifyProvider(options: NotifyOptions = {}): NotifyProvider {
  const clock = options.clock ?? new SystemClock();
  const ids = options.newId ?? randomIds();
  const keep = options.outbox !== false;
  const box = new Ring<Notification>(limitOption(options.outboxSize, 'outboxSize', 200));
  const watchers = new Set<(n: Notification) => void>();

  const provider: NotifyProvider = {
    id: options.id ?? 'org.openappdefinition.providers.notify',
    contract: `${CORE_CATALOG}:notify`,
    version: CORE_VERSION,
    pricing: { model: 'free' },
    outbox: () => box.list().map((n) => structuredClone(n)),
    onNotification(listener) {
      watchers.add(listener);
      return () => {
        watchers.delete(listener);
      };
    },
    clearOutbox: () => box.clear(),
    connect(_config: unknown, ctx: unknown): ProviderInstance {
      const { app, alias } = readConnect(ctx);
      const conn = new Connection();
      return {
        async call(operation, input, callCtx) {
          conn.check();
          const signal = readSignal(callCtx);
          throwIfAborted(signal);
          const principal = readPrincipal(callCtx);
          if (operation !== 'send' && operation !== 'sendTo') fail(`notify has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
          const fields = operation === 'send' ? ['title', 'body', 'view', 'urgency'] : ['to', 'title', 'body', 'view', 'urgency'];
          const v = readInput(input, operation, fields);
          let to: string;
          if (operation === 'sendTo') {
            to = readString(v['to'], 'to', ID);
            if (options.canNotify !== undefined) {
              let allowed = false;
              try {
                allowed = options.canNotify(to, principal) === true;
              } catch {
                allowed = false;
              }
              if (!allowed) fail('that person cannot be notified from this app');
            }
          } else {
            // The current user is the person the caller acts for; agents and apps are never the current user.
            const person = actingPerson(principal);
            if (person === undefined) fail('the caller does not act for a person');
            to = person.id;
          }
          const n: Notification = {
            id: nextId(ids),
            at: isoFromMs(clockMs(clock)),
            app: { ...app },
            alias,
            from: { id: principal.id, kind: principal.kind },
            to,
            kind: operation === 'send' ? 'self' : 'other',
            title: readString(v['title'], 'title', TITLE),
            urgency: readEnum(v['urgency'], 'urgency', URGENCIES, 'normal'),
          };
          const body = optionalString(v['body'], 'body', BODY);
          if (body !== undefined) n.body = body;
          const view = optionalString(v['view'], 'view', VIEW);
          if (view !== undefined) n.view = view;
          const deliver = options.deliver;
          if (deliver !== undefined) {
            await hostCallback(() => deliver(structuredClone(n), { signal }), signal, 'the notification could not be delivered');
          }
          if (keep) box.push(n);
          for (const w of [...watchers]) {
            try {
              w(structuredClone(n));
            } catch {
              // A failing watcher does not undo a delivered notification.
            }
          }
          return n.id;
        },
        dispose: () => conn.dispose(),
      };
    },
  };
  return provider;
}
