/**
 * The session protocol: a `ViewSession` served across any transport that
 * carries text. The server half wraps a session and treats every incoming
 * message as hostile; the client half implements the same interface over
 * the messages, so a painter cannot tell a remote session from a local one.
 *
 * Messages are JSON objects with `v: 2`.
 *
 * Client to server:
 *   { v, type: 'hello' }                                   asks for the current surface
 *   { v, type: 'event', id, key, name, payload? }
 *   { v, type: 'input', id, key, prop, value }
 *   { v, type: 'back', id }
 *   { v, type: 'section', id, key }
 *   { v, type: 'answer', id, question, yes }
 *   { v, type: 'shown', id, count }
 *   { v, type: 'mode', id, mode }
 *
 * Server to client:
 *   { v, type: 'tree', tree }                              after every change, and in answer to hello
 *   { v, type: 'result', id, result }
 *   { v, type: 'closed' }
 */
import { deepFreeze, isObject, toJson } from './json.ts';
import { END_REASONS, QUESTION_KINDS } from './session.ts';
import { doneOf } from './text.ts';
import type { ResolvedSurface, SessionResult, ViewSession } from './types.ts';

export const PROTOCOL_VERSION = 2;

/** A transport that carries text messages in both directions. */
export interface ViewTransport {
  send(text: string): void;
  /** Starts delivering incoming messages to `handler`. Returns a function that stops. */
  listen(handler: (text: string) => void): () => void;
}

export type ClientMessage =
  | { v: 2; type: 'hello' }
  | { v: 2; type: 'event'; id: number; key: string; name: string; payload?: unknown }
  | { v: 2; type: 'input'; id: number; key: string; prop: string; value: unknown }
  | { v: 2; type: 'back'; id: number }
  | { v: 2; type: 'section'; id: number; key: string }
  | { v: 2; type: 'answer'; id: number; question: string; yes: boolean }
  | { v: 2; type: 'shown'; id: number; count: number }
  | { v: 2; type: 'mode'; id: number; mode: string | null };

export type ServerMessage = { v: 2; type: 'tree'; tree: ResolvedSurface } | { v: 2; type: 'result'; id: number; result: SessionResult } | { v: 2; type: 'closed' };

export interface ServeOptions {
  /** Longest incoming message, in UTF-16 code units. Longer ones are ignored. Default 65536. */
  maxMessageLength?: number;
  /**
   * Most requests one client may have unanswered. Further ones are refused at once. Default 64.
   * Answers, shown-view counts and modes do not count against it: they have an allowance of their own
   * (`MAX_PROMPT_PENDING`), so requests queued behind a question never block its answer.
   */
  maxPending?: number;
}

/** Most answers, shown-view counts and modes one client may have unanswered at once. */
export const MAX_PROMPT_PENDING = 8;

export interface SessionServer {
  /** Stops serving and tells the client. The session itself stays open. */
  close(): void;
}

const MAX_KEY = 16384;
const MAX_NAME = 128;

function isId(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

function boundedString(v: unknown, max: number): v is string {
  return typeof v === 'string' && v.length <= max;
}

const FAILED: SessionResult = { ok: false, error: { code: 'action.failed', message: 'the request failed' } };

/**
 * Serves a session over a transport. Incoming messages are size-capped,
 * parsed defensively and checked field by field; only the fields the
 * protocol defines are read, so a client can never pass locals, pointers or
 * state paths. Anything malformed or unknown is ignored. Nothing here throws.
 */
export function serveSession(session: ViewSession, transport: ViewTransport, options: ServeOptions = {}): SessionServer {
  const maxLength = typeof options.maxMessageLength === 'number' && options.maxMessageLength > 0 ? options.maxMessageLength : 65536;
  const maxPending = typeof options.maxPending === 'number' && options.maxPending > 0 ? options.maxPending : 64;
  let closed = false;
  let pending = 0;
  let promptPending = 0;
  let lastSent = -1;
  /** The revision a `hello` last had sent again although this client had been sent it already. */
  let resent = -1;

  const send = (message: ServerMessage): void => {
    if (closed && message.type !== 'closed') return;
    try {
      transport.send(JSON.stringify(message));
    } catch {
      // A transport that fails to send drops the message; the next surface replaces it.
    }
  };

  const sendTree = (tree: ResolvedSurface, force: boolean): void => {
    if (!force && tree.revision === lastSent) return;
    lastSent = tree.revision;
    send({ v: 2, type: 'tree', tree });
  };

  /** Runs a request and sends its result. `prompt` requests take effect at once and are counted apart. */
  const answer = (id: number, work: () => Promise<SessionResult>, prompt = false): void => {
    if (prompt ? promptPending >= MAX_PROMPT_PENDING : pending >= maxPending) {
      send({ v: 2, type: 'result', id, result: { ok: false, error: { code: 'action.forbidden', message: 'too many requests are waiting for an answer' } } });
      return;
    }
    if (prompt) promptPending++;
    else pending++;
    let p: Promise<SessionResult>;
    try {
      p = work();
    } catch {
      p = Promise.resolve(FAILED);
    }
    Promise.resolve(p)
      .then(
        (result) => (isObject(result) && typeof result.ok === 'boolean' ? (toJson(result) as unknown as SessionResult) : FAILED),
        () => FAILED,
      )
      .then((result) => {
        if (prompt) promptPending--;
        else pending--;
        send({ v: 2, type: 'result', id, result });
      });
  };

  const receive = (text: unknown): void => {
    if (closed || typeof text !== 'string' || text.length > maxLength) return;
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (!isObject(msg) || msg['v'] !== PROTOCOL_VERSION || typeof msg['type'] !== 'string') return;
    const type = msg['type'];
    if (type === 'hello') {
      // A hello gets the surface when this client has not been sent the current revision, and one resend
      // of a revision it has been sent; further hellos for the same revision are ignored.
      const tree = session.current();
      if (tree.revision === lastSent) {
        if (resent === tree.revision) return;
        resent = tree.revision;
      }
      sendTree(tree, true);
      return;
    }
    const id = msg['id'];
    if (!isId(id)) return;
    // A request the server understands but whose fields are malformed is answered, so a client never waits forever.
    const malformed = (): void => send({ v: 2, type: 'result', id, result: { ok: false, error: { code: 'action.forbidden', message: 'the request is malformed' } } });
    switch (type) {
      case 'event': {
        const key = msg['key'];
        const name = msg['name'];
        if (!boundedString(key, MAX_KEY) || !boundedString(name, MAX_NAME)) return malformed();
        const payload = Object.hasOwn(msg, 'payload') ? toJson(msg['payload']) : undefined;
        answer(id, () => session.event(key, name, payload));
        return;
      }
      case 'input': {
        const key = msg['key'];
        const prop = msg['prop'];
        if (!boundedString(key, MAX_KEY) || !boundedString(prop, MAX_NAME) || !Object.hasOwn(msg, 'value')) return malformed();
        const value = toJson(msg['value']);
        answer(id, () => session.input(key, prop, value));
        return;
      }
      case 'back':
        answer(id, () => session.back());
        return;
      case 'section': {
        const key = msg['key'];
        if (!boundedString(key, MAX_KEY)) return malformed();
        answer(id, () => session.chooseSection(key));
        return;
      }
      case 'answer': {
        const question = msg['question'];
        const yes = msg['yes'];
        if (!boundedString(question, MAX_NAME) || typeof yes !== 'boolean') return malformed();
        answer(id, () => session.answer(question, yes), true);
        return;
      }
      case 'shown': {
        const count = msg['count'];
        if (typeof count !== 'number' || !Number.isSafeInteger(count)) return malformed();
        answer(id, () => session.setShown(count), true);
        return;
      }
      case 'mode': {
        const mode = msg['mode'];
        if (mode !== null && !boundedString(mode, 64)) return malformed();
        answer(id, () => session.setMode(mode), true);
        return;
      }
      default:
        return;
    }
  };

  let stopListening: () => void = () => {};
  let unsubscribe: () => void = () => {};
  try {
    unsubscribe = session.subscribe((tree) => sendTree(tree, false));
  } catch {
    unsubscribe = () => {};
  }
  try {
    stopListening = transport.listen((text) => {
      try {
        receive(text);
      } catch {
        // Bad input never stops the server.
      }
    });
  } catch {
    stopListening = () => {};
  }
  sendTree(session.current(), true);

  return {
    close(): void {
      if (closed) return;
      closed = true;
      try {
        unsubscribe();
        stopListening();
      } catch {
        // Already stopped.
      }
      send({ v: 2, type: 'closed' });
    },
  };
}

export interface ConnectOptions {
  /** Longest incoming message, in UTF-16 code units. Default 16 MiB. */
  maxMessageLength?: number;
  /** Longest request this client sends; longer ones are refused without sending, as a server would ignore them. Default 65536. */
  maxRequestLength?: number;
}

/** The surface before the first one arrives. */
export function emptySurface(): ResolvedSurface {
  return deepFreeze({
    form: 'page',
    revision: 0,
    ended: false,
    end: null,
    sections: null,
    navigation: null,
    views: [],
    depth: 0,
    canGoBack: false,
    shown: 1,
    questions: [],
    design: { id: '', version: '', mode: null, tokens: { color: {}, space: {}, type: {}, radius: {}, motion: {} }, modes: {} },
    diagnostics: [],
  });
}

function isSurface(v: unknown): v is ResolvedSurface {
  return (
    isObject(v) &&
    (v['form'] === 'card' || v['form'] === 'page') &&
    typeof v['revision'] === 'number' &&
    typeof v['ended'] === 'boolean' &&
    (v['end'] === null || (isObject(v['end']) && END_REASONS.includes(v['end']['reason'] as never))) &&
    (v['sections'] === null || Array.isArray(v['sections'])) &&
    (v['navigation'] === undefined || v['navigation'] === null || (isObject(v['navigation']) && Array.isArray(v['navigation']['items']))) &&
    Array.isArray(v['views']) &&
    v['views'].every((x) => isObject(x) && (x['root'] === null || isObject(x['root']))) &&
    Array.isArray(v['questions']) &&
    v['questions'].every((x) => isObject(x) && QUESTION_KINDS.includes(x['kind'] as never)) &&
    isObject(v['design']) &&
    Array.isArray(v['diagnostics'])
  );
}

/** The client half: a `ViewSession` whose requests and surfaces travel over a transport. */
export class RemoteSession implements ViewSession {
  private readonly transport: ViewTransport;
  private readonly maxLength: number;
  private readonly maxRequest: number;
  private readonly listeners = new Set<(surface: ResolvedSurface) => void>();
  private readonly waiting = new Map<number, (result: SessionResult) => void>();
  private readonly inFlight = new Set<Promise<SessionResult>>();
  private readonly stop: () => void;
  private tree: ResolvedSurface = emptySurface();
  private nextId = 1;
  private closed = false;

  constructor(transport: ViewTransport, options: ConnectOptions = {}) {
    this.transport = transport;
    this.maxLength = typeof options.maxMessageLength === 'number' && options.maxMessageLength > 0 ? options.maxMessageLength : 16 * 1024 * 1024;
    this.maxRequest = typeof options.maxRequestLength === 'number' && options.maxRequestLength > 0 ? options.maxRequestLength : 65536;
    let stop: () => void = () => {};
    try {
      stop = transport.listen((text) => {
        try {
          this.receive(text);
        } catch {
          // A malformed message from the server is dropped.
        }
      });
    } catch {
      stop = () => {};
    }
    this.stop = stop;
    this.post({ v: 2, type: 'hello' });
  }

  current(): ResolvedSurface {
    return this.tree;
  }

  subscribe(listener: (surface: ResolvedSurface) => void): () => void {
    if (typeof listener !== 'function' || this.closed) return () => {};
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Resolves when every request sent so far has been answered. */
  async settled(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.allSettled([...this.inFlight]);
  }

  event(key: string, name: string, payload?: unknown): Promise<SessionResult> {
    return this.request((id) => ({ v: 2, type: 'event', id, key, name, ...(payload === undefined ? {} : { payload }) }));
  }

  input(key: string, prop: string, value: unknown): Promise<SessionResult> {
    return this.request((id) => ({ v: 2, type: 'input', id, key, prop, value: value === undefined ? null : value }));
  }

  back(): Promise<SessionResult> {
    return this.request((id) => ({ v: 2, type: 'back', id }));
  }

  chooseSection(key: string): Promise<SessionResult> {
    return this.request((id) => ({ v: 2, type: 'section', id, key }));
  }

  answer(question: string, yes: boolean): Promise<SessionResult> {
    return this.request((id) => ({ v: 2, type: 'answer', id, question, yes }));
  }

  setShown(count: number): Promise<SessionResult> {
    return this.request((id) => ({ v: 2, type: 'shown', id, count }));
  }

  setMode(mode: string | null): Promise<SessionResult> {
    return this.request((id) => ({ v: 2, type: 'mode', id, mode }));
  }

  async dispose(): Promise<void> {
    this.close();
  }

  private close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.stop();
    } catch {
      // Already stopped.
    }
    for (const resolve of this.waiting.values()) resolve({ ok: false, error: { code: 'action.failed', message: 'the session is closed' } });
    this.waiting.clear();
    this.listeners.clear();
  }

  private post(message: ClientMessage): 'sent' | 'failed' | 'tooLarge' {
    try {
      const text = JSON.stringify(message);
      if (text.length > this.maxRequest) return 'tooLarge';
      this.transport.send(text);
      return 'sent';
    } catch {
      return 'failed';
    }
  }

  private request(build: (id: number) => ClientMessage): Promise<SessionResult> {
    if (this.closed) return Promise.resolve({ ok: false, error: { code: 'action.failed', message: 'the session is closed' } });
    const id = this.nextId++;
    const p = new Promise<SessionResult>((resolve) => {
      this.waiting.set(id, resolve);
      const posted = this.post(build(id));
      if (posted !== 'sent') {
        this.waiting.delete(id);
        resolve(posted === 'tooLarge' ? { ok: false, error: { code: 'action.invalidInput', message: 'the request is too large to send' } } : { ok: false, error: { code: 'action.failed', message: 'the request could not be sent' } });
      }
    });
    this.inFlight.add(p);
    void p.finally(() => this.inFlight.delete(p));
    return p;
  }

  private receive(text: unknown): void {
    if (this.closed || typeof text !== 'string' || text.length > this.maxLength) return;
    const msg: unknown = JSON.parse(text);
    if (!isObject(msg) || msg['v'] !== PROTOCOL_VERSION) return;
    switch (msg['type']) {
      case 'tree': {
        const tree = msg['tree'];
        if (!isSurface(tree) || tree.revision <= this.tree.revision) return;
        this.tree = deepFreeze(tree);
        for (const l of [...this.listeners]) {
          try {
            l(this.tree);
          } catch {
            // A listener's failure is its own.
          }
        }
        return;
      }
      case 'result': {
        const id = msg['id'];
        const result = msg['result'];
        if (!isId(id)) return;
        const resolve = this.waiting.get(id);
        if (resolve === undefined) return;
        this.waiting.delete(id);
        const ok = isObject(result) && result['ok'] === true;
        const error = isObject(result) ? result['error'] : undefined;
        // What the app said it did comes with the result, checked as any message from the other side is.
        const done = ok ? doneOf(result) : undefined;
        resolve(
          ok
            ? done === undefined ? { ok: true } : { ok: true, done }
            : { ok: false, error: isObject(error) && typeof error['code'] === 'string' && typeof error['message'] === 'string' ? { code: error['code'], message: error['message'] } : { code: 'action.failed', message: 'the request failed' } },
        );
        return;
      }
      case 'closed':
        this.close();
        return;
      default:
        return;
    }
  }
}

/** Connects to a served session. */
export function connectSession(transport: ViewTransport, options: ConnectOptions = {}): RemoteSession {
  return new RemoteSession(transport, options);
}
