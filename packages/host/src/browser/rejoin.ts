/**
 * What the page does when its host stops or its event stream connects
 * again, decided here with nothing of a browser in it: the requests, the
 * reload, the stream, the shell's lines and the clock are handed in, so a
 * test moves the clock by hand and checks every decision.
 *
 * The page acts only on what its own host proves. Each address of each
 * person has a mark, made with its token, as hard to guess and independent
 * of it. The host gives it to the page in the page's data, and sends it back
 * with the app's page (in the `OAD-Mark` header, beside the run number in
 * `OAD-Run`) and in the first event of every stream. The page never sends
 * it. A program that binds the port once the host let it go sees the token
 * in the path of a request but never the mark, so it cannot pass for the
 * host. The one rule: the page loads itself again when, and only when, an
 * answer that carries its own mark says that another run now serves at its
 * address. Nothing else makes the page load anything.
 *
 * The second rule: the page sends only to a host that has just proved
 * itself. Every request its script makes to its origin, apart from the
 * event stream itself and the looking's plain GET of its address
 * (`askPage`), goes through `pageSender`, which makes no request unless the
 * stream open now has proved itself the app's (`PageLife.proved`) and
 * rejects instead. So after a host died without telling its pages, what the
 * person types or presses reaches nothing, whatever answers at the port. A
 * stream that opens and never sends a first event stays unproved: the page
 * shows the connection as lost and sends nothing, and no timer ends it.
 *
 * - The host said it stops in order to return (an app started in place of
 *   this one, on the same listener): the page says so in one quiet line,
 *   closes its stream and looks for the app.
 * - The page's stream gave up (the browser gives up a stream for good when
 *   it is answered with anything but a stream): the page looks for the app
 *   in the same way, unless the host had ended this address.
 * - Looking: the page asks its own address at once and then at gaps that
 *   grow to about five seconds, for at most a minute, one request at a time,
 *   and never more than once per page. The app's page with this page's mark
 *   and another run means "load yourself again"; a 503 or a refused
 *   connection means "not yet"; 404 means the address is nobody's; anything
 *   else (the same run, or an answer without this page's mark) ends the
 *   looking.
 * - The first event of a stream: with the page's mark and its run, the
 *   stream goes on; with the mark and another run, the page loads itself
 *   again; without the mark, the stream is not the app's, so the page closes
 *   it and shows that the app stopped. Nothing on a stream is acted on
 *   before its first event proved it.
 * - An end the host announced as final (it stops and does not return, or
 *   this person's access ended) closes the stream at once, so the page asks
 *   the port nothing more. A stream that drops without the host having said
 *   anything is connected again by the browser, as always.
 */

/** The response header in which the host sends the address's mark with the app's page. */
export const MARK_HEADER = 'OAD-Mark';
/** The response header in which the host sends its run number with the app's page. */
export const RUN_HEADER = 'OAD-Run';

/** The first gap after the request made at once. */
export const FIRST_GAP_MS = 1_000;
/** Each gap is this much longer than the one before, up to `MAX_GAP_MS`. */
export const GAP_GROWTH = 1.5;
export const MAX_GAP_MS = 5_000;
/** How long the page looks for its app in all. */
export const LOOK_FOR_MS = 60_000;
/** How long one request may take before it is given up. */
export const REQUEST_MS = 10_000;

/**
 * What the page's address answered: the app's page in another run, the
 * app's page in the page's own run, nobody's address (404), not yet (503 or
 * a refused connection), or something that is not the app.
 */
export type PageAnswer = 'page' | 'same' | 'nobody' | 'later' | 'foreign';

/** Why the page stopped looking. */
export type StopReason = 'page' | 'same' | 'nobody' | 'foreign' | 'time' | 'stopped';

/** What the page learns from one answer at its address: the status and three headers. */
export interface PageReply {
  status: number;
  contentType: string | null;
  mark: string | null;
  run: string | null;
}

/** What the page knows of the host that served it: its address's mark and the run. */
export interface Own {
  mark: unknown;
  run: unknown;
}

/** The clock the looking runs on. */
export interface LookClock {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export interface LookOptions extends LookClock {
  /** Asks the page's own address once. A rejection counts as `'later'`. It must settle once `signal` aborts. */
  ask(signal: AbortSignal): Promise<PageAnswer>;
  /** Told once, when the looking stops. */
  onStop(why: StopReason): void;
}

export interface Looking {
  /** Stops looking: the timer is cleared and a request under way is given up. */
  stop(): void;
  /** Whether it still looks. */
  readonly active: boolean;
  /** How many requests it has sent. */
  readonly asked: number;
}

/**
 * Whether a status the host sent says that this person's access ended (taken
 * away, or dismissed by the owner): after it, the page never looks for its
 * app again.
 */
export function endsForGood(status: Record<string, unknown>): boolean {
  return status['state'] === 'ended' && (status['reason'] === 'access' || status['reason'] === 'dismissed');
}

/**
 * Whether `candidate` is the page's own mark. It takes the same time
 * whatever the candidate holds, up to its length, as the host's comparison
 * of a token does; a page without a mark matches nothing.
 */
export function sameMark(own: unknown, candidate: unknown): boolean {
  if (typeof own !== 'string' || own.length === 0 || typeof candidate !== 'string') return false;
  let diff = own.length ^ candidate.length;
  for (let i = 0; i < own.length; i++) diff |= own.charCodeAt(i) ^ (i < candidate.length ? candidate.charCodeAt(i) : 0);
  return diff === 0;
}

/** A run number as the host writes it: a whole number from 1, in decimal digits. */
function runNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 1 ? value : undefined;
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,14}$/.test(value)) return undefined;
  return Number(value);
}

function isHtml(contentType: string | null | undefined): boolean {
  return typeof contentType === 'string' && contentType.trim().toLowerCase().startsWith('text/html');
}

/** What an answer at the page's address means, given what the page knows of its host. */
export function pageAnswer(reply: PageReply, own: Own): PageAnswer {
  if (reply.status === 503) return 'later';
  if (reply.status === 404) return 'nobody';
  if (reply.status !== 200 || !isHtml(reply.contentType) || !sameMark(own.mark, reply.mark)) return 'foreign';
  const run = runNumber(reply.run);
  const mine = runNumber(own.run);
  if (run === undefined || mine === undefined) return 'foreign';
  return run === mine ? 'same' : 'page';
}

/**
 * What the first event of a stream means: the app that served the page
 * (`'same'`), an app started in its place (`'reload'`), or not the app at
 * all (`'foreign'`). Only a `connection` event with the page's mark is the
 * app's.
 */
export function firstEvent(type: string, data: unknown, own: Own): 'same' | 'reload' | 'foreign' {
  if (type !== 'connection' || data === null || typeof data !== 'object') return 'foreign';
  const first = data as Record<string, unknown>;
  if (!sameMark(own.mark, first['mark'])) return 'foreign';
  const run = runNumber(first['run']);
  const mine = runNumber(own.run);
  if (run === undefined || mine === undefined) return 'foreign';
  return run === mine ? 'same' : 'reload';
}

/**
 * Asks `url` (the page's own address) once with a plain GET that carries
 * nothing else: no credentials, no referrer, no cache, and no redirect is
 * followed. The body is not read.
 */
export async function askPage(url: string, signal: AbortSignal, fetchFn: typeof fetch = fetch): Promise<PageReply> {
  const res = await fetchFn(url, { method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal });
  const reply: PageReply = { status: res.status, contentType: res.headers.get('content-type'), mark: res.headers.get(MARK_HEADER), run: res.headers.get(RUN_HEADER) };
  await res.body?.cancel().catch(() => {});
  return reply;
}

/**
 * Looks for the app: one request at once, then one after each gap. At most
 * one request is under way and at most one timer is set at any moment: the
 * gap before the next request, or the limit of the request under way. Any
 * answer but "not yet" ends it.
 */
export function lookForApp(options: LookOptions): Looking {
  const deadline = options.now() + LOOK_FOR_MS;
  let gap = FIRST_GAP_MS;
  let timer: unknown;
  let request: AbortController | undefined;
  let active = true;
  let asked = 0;

  /** The gap before the next request; each is longer than the one before, up to the most. */
  const nextGap = (): number => {
    const now = gap;
    gap = Math.min(MAX_GAP_MS, Math.round(gap * GAP_GROWTH));
    return now;
  };
  const clear = (): void => {
    if (timer !== undefined) options.clearTimer(timer);
    timer = undefined;
  };
  const finish = (why: StopReason): void => {
    if (!active) return;
    active = false;
    clear();
    request?.abort();
    request = undefined;
    options.onStop(why);
  };
  const wait = (ms: number): void => {
    const left = deadline - options.now();
    if (left <= 0) return finish('time');
    timer = options.setTimer(() => {
      timer = undefined;
      if (options.now() >= deadline) finish('time');
      else send();
    }, Math.min(ms, left));
  };
  const send = (): void => {
    if (!active) return;
    const controller = new AbortController();
    request = controller;
    asked++;
    // A request is given up at its own limit, or when the time to look is over, whichever comes first.
    timer = options.setTimer(
      () => {
        timer = undefined;
        controller.abort();
      },
      Math.max(1, Math.min(REQUEST_MS, deadline - options.now())),
    );
    let answer: Promise<PageAnswer>;
    try {
      answer = options.ask(controller.signal);
    } catch {
      answer = Promise.resolve('later');
    }
    answer
      .catch((): PageAnswer => 'later')
      .then((a) => {
        if (!active || request !== controller) return;
        request = undefined;
        clear();
        if (a !== 'later') return finish(a);
        wait(nextGap());
      });
  };

  send();

  return {
    stop: () => finish('stopped'),
    get active() {
      return active;
    },
    get asked() {
      return asked;
    },
  };
}

/** What the page's decisions act on: what it knows of its host, its stream, its shell and its address. */
export interface PageParts extends LookClock {
  /** The run number in the page's data. */
  run: unknown;
  /** The mark in the page's data. It is compared here and sent nowhere. */
  mark: unknown;
  /** Asks the page's own address once (`askPage`). */
  ask(signal: AbortSignal): Promise<PageReply>;
  /** Loads the page again. */
  reload(): void;
  /** Closes the page's event stream, so the browser does not connect it again. */
  closeStream(): void;
  /** The shell's ended notice, with the reason. */
  showEnded(reason: string | null): void;
  /** The shell's one quiet line: the app returns, and the page opens again by itself. */
  showReturning(): void;
  /** The shell's one line: the page stopped looking for the app. */
  showStoppedLooking(): void;
}

export interface PageLife {
  /** The host's `ended` status. */
  ended(status: Record<string, unknown>): void;
  /** The host's `closed` status: the host stops, for good or in order to return. */
  closed(status: Record<string, unknown>): void;
  /** A stream opened (or opened again): nothing on it is acted on until its first event proved it. */
  opened(): void;
  /**
   * An event that arrived on the stream, by its type and its text. Returns
   * whether the page acts on it: only once the stream's first event proved
   * it the app's, and only while the page still listens.
   */
  event(type: string, text: string): boolean;
  /**
   * The first event of a stream (`connection`), read. `'same'`: the stream
   * goes on. `'reload'`: another run serves, and the page loads itself
   * again. `'refused'`: not the app's stream, or the page no longer listens.
   */
  connected(first: unknown): 'same' | 'reload' | 'refused';
  /**
   * The stream failed. `closed` says whether the browser gave it up for
   * good; one it connects again by itself is left to it.
   */
  streamFailed(closed: boolean): void;
  /**
   * Whether the page may send to its origin: true from the moment the first
   * event of the stream open now proved it the app's, until that stream
   * fails, is closed, or the page's host ends.
   */
  readonly proved: boolean;
  /** The looking under way or done, if any. */
  readonly looking: Looking | undefined;
}

/** What `pageSender` rejects with when the page's stream has not proved itself the app's. */
export const NOT_CONNECTED = 'The page is not connected to its app.';

/**
 * The one way the page's script sends to its origin: a POST of JSON text
 * with no credentials, cache or referrer. It makes no request unless
 * `life.proved` is true at the moment of the call, and rejects instead.
 */
export function pageSender(life: Pick<PageLife, 'proved'>, fetchFn: typeof fetch = fetch): (url: string, body: string) => Promise<Response> {
  return (url, body) => {
    if (!life.proved) return Promise.reject(new Error(NOT_CONNECTED));
    return fetchFn(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
  };
}

/** Most texts `inOrder` keeps waiting for their turn; one beyond them is not sent, as a request the page could not make. */
export const MAX_WAITING_SENDS = 256;

export interface InOrder {
  /** Sends the text once every text given before it was sent and answered. */
  send(text: string): void;
  /** Drops what waits; nothing more is sent. */
  stop(): void;
}

/**
 * Sends texts one at a time, each once the request of the one before it was
 * answered, so that they reach the host in the order they were given: the
 * browser may carry requests made at once over connections of their own,
 * and the host takes each message as its request arrives. The host answers
 * a message's request as soon as it handed the message on, so the wait is
 * one round trip and not the work the message asks for. A request that
 * fails or is refused does not hold back the ones after it.
 */
export function inOrder(send: (text: string) => Promise<unknown>, max = MAX_WAITING_SENDS): InOrder {
  const waiting: string[] = [];
  let busy = false;
  let stopped = false;
  const next = (): void => {
    if (busy || stopped) return;
    const text = waiting.shift();
    if (text === undefined) return;
    busy = true;
    let sent: Promise<unknown>;
    try {
      sent = Promise.resolve(send(text));
    } catch {
      sent = Promise.resolve();
    }
    void sent
      .catch(() => {})
      .then(() => {
        busy = false;
        next();
      });
  };
  return {
    send(text) {
      if (stopped || waiting.length >= max) return;
      waiting.push(text);
      next();
    },
    stop() {
      stopped = true;
      waiting.length = 0;
    },
  };
}

/**
 * The press that turns permissions on and opens the app: sends the keys
 * with `send` (the page's `POST reopen`) and records them in `tried` once
 * the host answered, whatever it answered, so they are not offered again. A
 * send that never left (the page not connected) or got no answer records
 * nothing, so the person can press again once the page is connected.
 * Resolves with the host's status, or rejects.
 */
export async function reopenAllowing(keys: readonly string[], tried: string[], send: (body: string) => Promise<Response>): Promise<unknown> {
  const res = await send(JSON.stringify({ allow: [...keys] }));
  tried.push(...keys);
  if (!res.ok) throw new Error('not available');
  return (await res.json()) as unknown;
}

/** The page's decisions about the ends of its host and its stream. */
export function pageLife(parts: PageParts): PageLife {
  const own: Own = { mark: parts.mark, run: parts.run };
  /** This person's access ended: the page never looks for the app again. */
  let endedForGood = false;
  /** The host ended this address in this run, for whatever reason. */
  let addressEnded = false;
  /** The page asks nothing more and acts on nothing more. */
  let over = false;
  let streamClosed = false;
  /** Whether the stream open now has proved itself the app's. */
  let proved = false;
  let looking: Looking | undefined;

  const closeStream = (): void => {
    proved = false;
    if (streamClosed) return;
    streamClosed = true;
    parts.closeStream();
  };
  const reload = (): void => {
    if (over) return;
    over = true;
    closeStream();
    parts.reload();
  };
  /** Stops for good: the stream is closed, any looking stops, and nothing more is asked. */
  const end = (): void => {
    over = true;
    looking?.stop();
    closeStream();
  };
  const look = (returning: boolean): void => {
    looking = lookForApp({
      ask: (signal) => parts.ask(signal).then((reply) => pageAnswer(reply, own)),
      now: () => parts.now(),
      setTimer: (fn, ms) => parts.setTimer(fn, ms),
      clearTimer: (handle) => parts.clearTimer(handle),
      onStop: (why) => {
        if (why === 'stopped') return;
        if (why === 'page') return reload();
        over = true;
        // The address is nobody's: the person no longer has it.
        if (why === 'nobody') parts.showEnded('access');
        // The page's own run, after its stream was refused (too many pages, say): it stays as it is.
        else if (why === 'same' && !returning) return;
        else parts.showStoppedLooking();
      },
    });
  };

  const life: PageLife = {
    ended(status) {
      addressEnded = true;
      // Access taken away or dismissed is final for this person: the stream is closed, and the page does not look for the app again.
      if (endsForGood(status)) {
        endedForGood = true;
        end();
      }
      parts.showEnded(typeof status['reason'] === 'string' ? status['reason'] : null);
    },
    closed(status) {
      if (status['returning'] === true && !endedForGood && !over) {
        if (looking !== undefined) return;
        parts.showReturning();
        // The page looks by itself, so the browser does not also connect the stream again.
        closeStream();
        look(true);
        return;
      }
      // The host stops and does not return: the page asks the port nothing more.
      end();
      parts.showEnded('stopped');
    },
    opened() {
      proved = false;
    },
    event(type, text) {
      if (over || streamClosed) return false;
      if (proved) return true;
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch {
        data = undefined;
      }
      return life.connected(type === 'connection' ? data : undefined) === 'same';
    },
    connected(first) {
      if (over || streamClosed) return 'refused';
      const decision = firstEvent('connection', first, own);
      if (decision === 'same') {
        proved = true;
        return 'same';
      }
      if (decision === 'reload') {
        reload();
        return 'reload';
      }
      // Not the app's stream: whatever answers at the port now is not this page's host.
      end();
      parts.showEnded('stopped');
      return 'refused';
    },
    streamFailed(closed) {
      // Nothing is sent from here on until another stream's first event proved it the app's.
      proved = false;
      if (!closed || over || streamClosed || addressEnded || looking !== undefined) return;
      streamClosed = true;
      look(false);
    },
    get proved() {
      return proved && !over && !streamClosed;
    },
    get looking() {
      return looking;
    },
  };
  return life;
}
