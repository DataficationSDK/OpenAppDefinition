/**
 * The road from the chat's page to a draft's running app. The page in the
 * chat paints the one running instance of a draft, as the owner's browser
 * page does, and each of its calls comes here; this process acts on the
 * app as the chat's page of the owner, a device of theirs of its own
 * (`chat`), whether the app runs in this process or in another one on the
 * same drafts folder. Either way it is reached in one way: over its
 * loopback address for the chat, as a browser page reaches its own, with a
 * link per draft kept between calls (its event stream) and ended after
 * `LINK_IDLE_MS` without a call for it.
 *
 * What a page sends is untrusted: a page may have been taken over by what
 * it paints. Every input is checked and bounded before anything is done
 * with it, and nothing a page sends names a path or an address: the name is
 * checked as a draft's name, and the address comes only from this process's
 * own start or from a record of another process that proved itself (see
 * server-owner.ts). A message of the view session protocol is checked
 * against the messages a page may send and sent on rewritten, with an id of
 * the road's own. The road carries the person's answers to what the host
 * asks them and never makes one: nothing is allowed, declined or narrowed
 * here. Polls never start an app; only a call that asks to start does.
 *
 * The chat's address carries its token: it is never given to a model,
 * never logged and never put in a refusal.
 *
 * The place of the person who reads the app in the chat (their languages,
 * their time zone) and the language they chose for it reach the app's
 * host as a browser page's do: in the address of the stream a link opens
 * (`events/<can>/<languages>~<choice>/<zone>`), and a choice made while
 * the stream is open by `POST language`. The road keeps, for each draft and
 * for as long as this process runs, the last place a page said and the
 * choice in force; nothing of either is written anywhere. A page that
 * begins a session and says another place than the link's ends that link,
 * and the next one opens at the address that says it: one app has one link
 * for every page of the chat that shows it, so the last page that said its
 * place decides.
 */
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { terminalText } from '@openappdefinition/host';
import { draftNameProblem } from './drafts.ts';
import type { Drafts } from './drafts.ts';
import { entryKind } from './drafts-files.ts';
import { loopbackPort } from './server-owner.ts';
import { STOPPING_WORDS } from './server-runs.ts';
import type { AppAt, DraftRuns } from './server-runs.ts';
import type { RunningProblems } from './app-road-problems.ts';

/** Why a call of the road was refused. `message` is shown to a person in the page: plain words, no server, port, process or thread. */
export interface RoadRefusal {
  ok: false;
  code: 'unknown-app' | 'not-started' | 'busy' | 'too-large' | 'bad-message' | 'no-answer' | 'unreachable' | 'stopping';
  message: string;
}

export interface ViewInput {
  /** The revision of the newest tree the page holds; -1 when it holds none or begins again. */
  since: number;
  /** One message of the view session protocol (`packages/view/src/protocol.ts`), as text. Left out: only ask what is new. */
  message?: string;
  /** Start the app when nothing runs it. Left out or false, nothing is ever started. */
  start?: boolean;
  /**
   * Where the person who reads the page is: their languages in order of
   * preference (the first is their locale) and their time zone. Kept for
   * the draft, and said in the address of every link opened for it after;
   * with a `hello` that says another place than the open link's, the link
   * is opened again at the address that says it.
   */
  place?: PagePlace;
  /** The language the person chose for the app, or null to follow their own languages again. Kept for the draft, and given to its session at once. */
  language?: string | null;
}

/** The place a page says: each part optional, each checked (`placeProblem`). */
export interface PagePlace {
  languages?: string[];
  timeZone?: string;
}

export type ViewAnswer =
  | {
      ok: true;
      state: 'running';
      /** Changes whenever the page must begin a new session: the app was started again, in place or elsewhere. */
      epoch: string;
      /** The version that runs, and whether it is the draft as it is on disk now (false: a newer version is held back). */
      version: string;
      current: boolean;
      /** The answer to `message`, when it asked for one. */
      id?: number;
      result?: unknown;
      /** Beside `id` and with no `result`: what was sent waits on a step the app put to the person (in `host`), and no result for it follows. */
      waitsOnStep?: true;
      /** The newest tree, only when its revision is above `since`. */
      tree?: unknown;
      /** The revision of `tree`, beside it. */
      revision?: number;
      /** What the host put to the person and still waits for, or said since the last call (a permission request, a step of theirs, a notification). */
      host?: unknown[];
      /** True when this call started the app. */
      started?: true;
      /** The language the person chose for the app, kept for it now; absent when they chose none. */
      chosen?: string;
      /** Where the link stood when this answer was made, for `changed`; never sent to the page. */
      mark?: LinkMark;
    }
  | { ok: true; state: 'asleep' };

/** Which link an answer was read from, and how many changes it had taken then. */
export interface LinkMark {
  readonly link: number;
  readonly changes: number;
}

/**
 * A place in the order in which the messages of one page are passed on to
 * its app. `ready` settles once every earlier turn of the same page is done;
 * `done` ends this one, and may be called more than once.
 */
export interface Turn {
  readonly ready: Promise<void>;
  done(): void;
}

/**
 * Hands out turns, one queue per page: a page's calls may be under way at
 * once and may take their own time to reach the app, while what they carry
 * is passed on in the order the calls came. A turn is taken as a call comes,
 * before anything is waited for, and done once its message was handed to
 * the app, or when the call ends without it. Nothing is kept for a page
 * that has no turn outstanding.
 */
export function createTurns(): (page: string) => Turn {
  const tails = new Map<string, Promise<void>>();
  return (page) => {
    const ready = tails.get(page) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((r) => {
      release = r;
    });
    // This turn is the page's last until another is taken; once done, and still the last, the page is forgotten.
    const tail = ready.then(() => mine);
    tails.set(page, tail);
    let ended = false;
    return {
      ready,
      done: () => {
        if (ended) return;
        ended = true;
        release();
        void tail.then(() => {
          if (tails.get(page) === tail) tails.delete(page);
        });
      },
    };
  };
}

export interface AppRoad {
  /** A call of the page's `app_view`. With `turn`, a message is handed to the app only once the turn is ready, and the turn is done once it was. */
  view(name: string, input: ViewInput, turn?: Turn): Promise<ViewAnswer | RoadRefusal>;
  /** The person's answer to a request the host put to them (`POST /answer` of the browser page). */
  answer(name: string, id: unknown, answer: unknown): Promise<{ ok: true } | RoadRefusal>;
  /** A part of App info, read as the owner (`POST /info`). */
  info(name: string, body: Record<string, unknown>): Promise<{ ok: true; value: unknown } | RoadRefusal>;
  /** A stored file of the instance, for a picture (`GET /files/<uri>`): at most 512 KiB, and only an image type. */
  file(name: string, uri: string): Promise<{ ok: true; mediaType: string; base64: string } | RoadRefusal>;
  /** A file the person chose (`POST /upload`), within the host's own limits. */
  upload(name: string, file: { name: string; mediaType: string; data: string }): Promise<{ ok: true; value: unknown } | RoadRefusal>;
  /** The address of the owner's browser page. Starts the app when nothing runs it. */
  browserAddress(name: string): Promise<{ ok: true; url: string; started: boolean } | RoadRefusal>;
  /**
   * Waits, holding no place of the draft's, until its link is no longer
   * where `mark` says: it took a tree or something the host said, it ended,
   * or another link took its place ('changed'), or until `signal` is aborted
   * ('aborted'). Settles at once when that is so already, and when the road
   * is closed; nothing is left waiting once it settled.
   */
  changed(name: string, mark: LinkMark, signal: AbortSignal): Promise<'changed' | 'aborted'>;
  /** How many drafts the road keeps a state for now: each with a link or a call under way, at most `MAX_ROAD_STATES`. */
  states(): number;
  /** Ends every link of this process. The apps it runs are closed by `DraftRuns`. */
  close(): Promise<void>;
}

/** The longest message of the session protocol a page may send, in characters, and the longest the road sends on after it rewrote it: the session's own bound. */
export const MAX_MESSAGE_CHARS = 65_536;
/** Drafts the road keeps a state for at once, at most: one with a link or a call under way. A state with neither is dropped at once. */
export const MAX_ROAD_STATES = 32;
/** Calls of the road under way at once for one draft, at most. */
export const MAX_IN_FLIGHT = 8;
/** The longest a call waits for its result, a start included, in milliseconds. */
export const CALL_WAIT_MS = 30_000;
/** The largest tree returned, in characters of JSON as the app sent it: a to-do list of a few thousand items fits. */
export const MAX_TREE_CHARS = 1_000_000;
/** The most entries of `host` in one answer. */
export const MAX_HOST_ENTRIES = 32;
/** The largest entry of `host`, in characters of JSON; a larger one is given as its type, id and kind, with `tooLarge`. So `host` holds at most 32 entries of 16,384 characters, 524,320 characters of JSON in all. */
export const MAX_HOST_ENTRY_CHARS = 16_384;
/** A link no call has used for this long is ended, in milliseconds. */
export const LINK_IDLE_MS = 30 * 60_000;
/** The largest picture returned, in bytes. */
export const MAX_FILE_BYTES = 512 * 1024;
/** The largest App info answer returned, in characters of JSON. */
export const MAX_INFO_CHARS = 100_000;
/** The largest answer to a request of the host, or App info question, a page may send, in characters of JSON. */
export const MAX_BODY_CHARS = 65_536;
/** The largest upload passed on, in characters of base64: the host's own default bound, which it checks again. */
export const MAX_UPLOAD_CHARS = 14 * 1024 * 1024;
/** The most of one event of the app's stream kept, in characters; of a longer one only its head is read. */
export const MAX_EVENT_CHARS = 2 * 1024 * 1024;
/** How long a link waits for its first tree before an answer goes without one (a permission review may hold it back). */
export const FIRST_TREE_MS = 5000;
/** How long a link keeps trying an address that answers 503, between an app and the one started in its place. */
export const REACH_MS = 5000;
/** The most languages a page says, as the host reads them in the address of a stream. */
export const MAX_PLACE_LANGUAGES = 8;
/** The longest language tag a page says, and the longest time zone. */
export const MAX_TAG_CHARS = 35;
export const MAX_ZONE_CHARS = 64;
/** Drafts whose place and chosen language the road keeps at once, at most; the one used least recently is forgotten first. */
export const MAX_KEPT_PLACES = 256;

/** A language tag as a page may say it: letters, digits and hyphens, at most `MAX_TAG_CHARS`. */
export const TAG_TEXT = /^[A-Za-z0-9-]{1,35}$/;
/** A time zone as a page may say it: at most three parts of letters, digits and `_+-`, at most `MAX_ZONE_CHARS` in all. */
export const ZONE_TEXT = /^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+){0,2}$/;

/** Whether `tag` is a language tag a page may say: of its shape, and already in its canonical form, as the host takes one. */
export function tagSaid(tag: unknown): tag is string {
  if (typeof tag !== 'string' || !TAG_TEXT.test(tag)) return false;
  try {
    return Intl.getCanonicalLocales(tag)[0] === tag;
  } catch {
    return false;
  }
}

/**
 * Why a place a page said cannot be taken, or undefined when it can: at most
 * `MAX_PLACE_LANGUAGES` distinct tags of their shape, and a zone of its
 * shape. A tag of its shape that is not in its canonical form is left out
 * where the place is used (`saidPlace`), as the host leaves it out.
 */
export function placeProblem(place: unknown): string | undefined {
  if (place === null || typeof place !== 'object' || Array.isArray(place)) return 'not an object';
  const p = place as Record<string, unknown>;
  for (const k of Object.keys(p)) if (k !== 'languages' && k !== 'timeZone') return 'an unknown member';
  const languages = p['languages'];
  if (languages !== undefined) {
    if (!Array.isArray(languages) || languages.length === 0 || languages.length > MAX_PLACE_LANGUAGES) return 'languages';
    if (!languages.every((l) => typeof l === 'string' && TAG_TEXT.test(l)) || new Set(languages).size !== languages.length) return 'languages';
  }
  const zone = p['timeZone'];
  if (zone !== undefined && (typeof zone !== 'string' || zone.length > MAX_ZONE_CHARS || !ZONE_TEXT.test(zone))) return 'timeZone';
  return undefined;
}

/** What the road keeps for one draft of what its pages said: the last place, and the language chosen for it. */
interface Said {
  place: PagePlace | undefined;
  chosen: string | undefined;
}

/** The place a page said, as it is kept: the tags in their canonical form only, and none of the arrays it sent. */
function saidPlace(place: PagePlace): PagePlace {
  const languages = (place.languages ?? []).filter((l) => tagSaid(l));
  return { ...(languages.length === 0 ? {} : { languages }), ...(place.timeZone === undefined ? {} : { timeZone: place.timeZone }) };
}

/** A place as one text, to tell whether two are the same. */
function placeKey(place: PagePlace | undefined): string {
  return place === undefined ? '' : `${(place.languages ?? []).join(',')}/${place.timeZone ?? ''}`;
}

/**
 * The path of a link's stream for a place and a choice: `events` when
 * neither is known, as for a page that says nothing. Otherwise the host
 * reads a place after what the page can do with the person's device; the
 * link can do nothing with one, which it says as `-`.
 */
function streamPath(place: PagePlace | undefined, chosen: string | undefined): string {
  const languages = place?.languages ?? [];
  const zone = place?.timeZone;
  if (languages.length === 0 && zone === undefined && chosen === undefined) return 'events';
  const said = `${languages.map((l) => encodeURIComponent(l)).join(',')}${chosen === undefined ? '' : `~${encodeURIComponent(chosen)}`}`;
  return `events/-/${said}${zone === undefined ? '' : `/${zone.split('/').map((p) => encodeURIComponent(p)).join('/')}`}`;
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']);
const TREE_PREFIX = '{"v":2,"type":"tree","tree":';
const REVISION_HEAD = /^\{"v":2,"type":"tree","tree":\{"revision":(\d{1,15}),/;
const RESULT_PREFIX = '{"v":2,"type":"result"';
const HEAD_CHARS = 512;

const WORDS: Record<RoadRefusal['code'], string> = {
  'unknown-app': 'There is no app by this name.',
  'not-started': 'The app is not open, and could not be opened. Ask in the chat what went wrong.',
  busy: 'The app is still busy with earlier steps. Try again in a moment.',
  'too-large': 'This is too large to show here. Open the app in your browser to see it.',
  'bad-message': 'That could not be done here.',
  'no-answer': 'The app did not answer in time. Try again.',
  unreachable: 'The app cannot be reached just now. Try again in a moment.',
  stopping: 'The app is closing.',
};

/** Said of an app whose folder or files are there but cannot be read now (a link, a folder moved while it runs). */
const FILES_UNREADABLE = 'The app\'s files cannot be read just now. Try again in a moment.';

function refuse(code: RoadRefusal['code'], message = WORDS[code]): RoadRefusal {
  return { ok: false, code, message };
}

/** The page's messages, with the fields each may carry, checked as the session's server checks them. */
const FIELDS: Record<string, readonly string[]> = {
  hello: [],
  event: ['id', 'key', 'name', 'payload'],
  input: ['id', 'key', 'prop', 'value'],
  back: ['id'],
  section: ['id', 'key', 'view'],
  answer: ['id', 'question', 'yes'],
  shown: ['id', 'count'],
  mode: ['id', 'mode'],
};

const short = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;

/**
 * A message a page may send, checked: exactly the fields of its type and
 * their bounds. Undefined for anything else.
 */
export function pageMessage(text: string): ({ type: string; id?: number } & Record<string, unknown>) | undefined {
  let m: unknown;
  try {
    m = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (m === null || typeof m !== 'object' || Array.isArray(m)) return undefined;
  const o = m as Record<string, unknown>;
  const type = o['type'];
  if (o['v'] !== 2 || typeof type !== 'string' || !Object.hasOwn(FIELDS, type)) return undefined;
  const allowed = FIELDS[type]!;
  for (const k of Object.keys(o)) if (k !== 'v' && k !== 'type' && !allowed.includes(k)) return undefined;
  if (type === 'hello') return { type };
  const id = o['id'];
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0) return undefined;
  switch (type) {
    case 'event':
      return short(o['key'], 16384) && short(o['name'], 128) ? { type, id, key: o['key'], name: o['name'], ...(Object.hasOwn(o, 'payload') ? { payload: o['payload'] } : {}) } : undefined;
    case 'input':
      return short(o['key'], 16384) && short(o['prop'], 128) && Object.hasOwn(o, 'value') ? { type, id, key: o['key'], prop: o['prop'], value: o['value'] } : undefined;
    case 'back':
      return { type, id };
    case 'section': {
      // A section is named by its key. A page of an earlier version of this package names it by its view,
      // which is the key of a section that is not repeated and opens without input: it is sent on as the key.
      const named = Object.hasOwn(o, 'key');
      if (named && Object.hasOwn(o, 'view')) return undefined;
      const key = named ? o['key'] : o['view'];
      return short(key, 512) ? { type, id, key } : undefined;
    }
    case 'answer':
      return short(o['question'], 128) && typeof o['yes'] === 'boolean' ? { type, id, question: o['question'], yes: o['yes'] } : undefined;
    case 'shown':
      return typeof o['count'] === 'number' && Number.isSafeInteger(o['count']) ? { type, id, count: o['count'] } : undefined;
    case 'mode':
      return o['mode'] === null || short(o['mode'], 64) ? { type, id, mode: o['mode'] } : undefined;
    default:
      return undefined;
  }
}

/** The JSON text of a value a page sent, when it is plain JSON within `max` characters; undefined otherwise. */
function jsonWithin(value: unknown, max: number): string | undefined {
  try {
    const text = JSON.stringify(value);
    return typeof text === 'string' && text.length <= max ? text : undefined;
  } catch {
    return undefined;
  }
}

/** The epoch of a link: the same for every link to one start of an app, and saying nothing of its address. */
function epochOf(chat: string, run: number): string {
  return createHash('sha256').update(`${chat}\n${run}`).digest('hex').slice(0, 32);
}

interface Answered {
  status: number;
  type: string;
  body: Buffer;
}

/** One request to a loopback address, its answer read up to `maxBytes`; 'too-large' beyond, undefined when nothing answered in time. */
function call(url: string, method: 'GET' | 'POST', body: string | undefined, maxBytes: number, waitMs = CALL_WAIT_MS): Promise<Answered | 'too-large' | undefined> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: Answered | 'too-large' | undefined): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      req.destroy();
      resolve(v);
    };
    const headers: Record<string, string> = { connection: 'close' };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(Buffer.byteLength(body));
    }
    const req = request(url, { method, agent: false, headers }, (res: IncomingMessage) => {
      const declared = Number(res.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxBytes) return finish('too-large');
      const parts: Buffer[] = [];
      let size = 0;
      res.on('data', (d: Buffer) => {
        size += d.length;
        if (size > maxBytes) return finish('too-large');
        parts.push(d);
      });
      res.on('end', () => finish({ status: res.statusCode ?? 0, type: String(res.headers['content-type'] ?? ''), body: Buffer.concat(parts) }));
      res.on('error', () => finish(undefined));
    });
    const timer = setTimeout(() => finish(undefined), waitMs);
    req.on('error', () => finish(undefined));
    req.end(body);
  });
}

/** The answer of the host about a value, as words a person may read: the host's own plain words, cleaned and cut. */
function hostWords(body: Buffer): string {
  const text = terminalText(body.toString('utf8').slice(0, 600), 300).trim();
  return text === '' ? WORDS['bad-message'] : text;
}

/**
 * A page's link to one start of an app: its event stream at the chat's
 * address, the newest tree, the requests of the host that wait for the
 * person and what the host said since the last call.
 */
class Link {
  readonly chat: string;
  /** Tells this link from every other link of the road. */
  readonly serial: number;
  /** Rises with each tree and each entry of the host the link takes, and when it ends. */
  changes = 0;
  run = 0;
  connection = '';
  ended = false;
  /** The place said in the address the link was opened at (`placeKey`). */
  place = '';
  tree: { revision: number; text: string | undefined } | undefined;
  readonly waiting = new Map<string, unknown>();
  said: unknown[] = [];
  private readonly results = new Map<number, (result: unknown) => void>();
  private readonly treeWaiters = new Set<() => void>();
  private readonly endWaiters = new Set<() => void>();
  /** Told when the host puts a step of the person's own to them (an interaction request) on this link. */
  private readonly stepWaiters = new Set<() => void>();
  /** Told at each change (`changes`). */
  readonly changeWaiters = new Set<() => void>();
  /** Given the text of each whole tree the link takes, with the start of the app it came from. */
  onTree: ((tree: string, run: number) => void) | undefined = undefined;
  private nextId = 1;
  private req: ReturnType<typeof request> | undefined;
  private readonly waitMs: number;

  constructor(chat: string, waitMs: number, serial: number) {
    this.chat = chat;
    this.waitMs = waitMs;
    this.serial = serial;
  }

  private changed(): void {
    this.changes++;
    for (const w of [...this.changeWaiters]) w();
  }

  /** Opens the stream at `path` and waits for its first event, which must carry `mark`. 503 means "not yet"; anything else ends it. */
  open(mark: string, path = 'events'): Promise<'ok' | 'retry' | 'failed'> {
    return new Promise((resolve) => {
      let settled = false;
      const settle = (v: 'ok' | 'retry' | 'failed'): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (v !== 'ok') this.end();
        resolve(v);
      };
      const timer = setTimeout(() => settle('failed'), REACH_MS);
      const req = request(`${this.chat}${path}`, { method: 'GET', agent: false, headers: { accept: 'text/event-stream' } }, (res) => {
        if (res.statusCode === 503) {
          res.resume();
          return settle('retry');
        }
        if (res.statusCode !== 200 || !String(res.headers['content-type'] ?? '').startsWith('text/event-stream')) {
          res.resume();
          return settle('failed');
        }
        res.setEncoding('utf8');
        let buffer = '';
        // Where the search for the end of an event goes on from, so that a long event is searched once.
        let searched = 0;
        let skipping: string | undefined;
        res.on('data', (chunk: string) => {
          let text = chunk;
          while (text.length > 0) {
            if (skipping !== undefined) {
              // An event too long to keep: only its head is read, and the rest is passed over.
              const at = text.indexOf('\n\n');
              if (at < 0) return;
              this.block(skipping, true, mark, settle);
              skipping = undefined;
              text = text.slice(at + 2);
              continue;
            }
            buffer += text;
            text = '';
            let at: number;
            while ((at = buffer.indexOf('\n\n', searched)) >= 0) {
              this.block(buffer.slice(0, at), false, mark, settle);
              buffer = buffer.slice(at + 2);
              searched = 0;
            }
            searched = Math.max(0, buffer.length - 1);
            if (buffer.length > MAX_EVENT_CHARS) {
              skipping = buffer.slice(0, HEAD_CHARS);
              buffer = '';
              searched = 0;
            }
          }
        });
        res.on('end', () => {
          settle('failed');
          this.end();
        });
        res.on('error', () => {
          settle('failed');
          this.end();
        });
      });
      req.on('error', () => {
        settle('failed');
        this.end();
      });
      // The stream never keeps this process alive: a process whose input ended ends, whatever links it holds. A call under way keeps it alive by its own bounded wait.
      req.on('socket', (socket) => socket.unref());
      req.end();
      this.req = req;
    });
  }

  /** One event of the stream: its name and data lines. `cut` when only its head was kept. */
  private block(block: string, cut: boolean, mark: string, settle: (v: 'ok' | 'retry' | 'failed') => void): void {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event: ')) event = line.slice(7);
      else if (line.startsWith('data: ')) data.push(line.slice(6));
    }
    if (data.length === 0) return;
    const text = data.join('\n');
    if (event === 'connection') {
      let first: { id?: unknown; run?: unknown; mark?: unknown } = {};
      try {
        first = cut ? {} : (JSON.parse(text) as typeof first);
      } catch {
        first = {};
      }
      if (first.mark !== mark || typeof first.id !== 'string' || typeof first.run !== 'number' || !Number.isSafeInteger(first.run)) return settle('failed');
      this.connection = first.id;
      this.run = first.run;
      return settle('ok');
    }
    // Nothing is taken from a stream that has not proved itself.
    if (this.connection === '') return;
    if (event === 'view') this.view(text, cut);
    else if (event === 'host') this.host(text, cut);
  }

  private view(text: string, cut: boolean): void {
    if (text.startsWith(TREE_PREFIX)) {
      const head = REVISION_HEAD.exec(text);
      let revision = head === null ? undefined : Number(head[1]);
      if (revision === undefined && !cut) {
        try {
          const r = (JSON.parse(text) as { tree?: { revision?: unknown } }).tree?.revision;
          if (typeof r === 'number' && Number.isSafeInteger(r)) revision = r;
        } catch {
          // Not a tree.
        }
      }
      if (revision === undefined) return;
      if (!cut && this.onTree !== undefined) {
        try {
          this.onTree(text, this.run);
        } catch {
          // What is counted of a tree changes nothing for the page.
        }
      }
      // A tree too long to return is kept as its revision alone.
      const tree = text.slice(TREE_PREFIX.length, -1);
      this.tree = { revision, text: cut || tree.length > MAX_TREE_CHARS ? undefined : tree };
      for (const w of [...this.treeWaiters]) w();
      this.changed();
      return;
    }
    if (cut) return;
    if (text.startsWith(RESULT_PREFIX)) {
      try {
        const m = JSON.parse(text) as { id?: unknown; result?: unknown };
        if (typeof m.id === 'number') this.results.get(m.id)?.(m.result);
      } catch {
        // Not a result.
      }
      return;
    }
    // The session at this address closed: the link ends, and the next call makes another.
    if (text === '{"v":2,"type":"closed"}') this.end();
  }

  private host(text: string, cut: boolean): void {
    let m: Record<string, unknown> | undefined;
    if (!cut) {
      try {
        const v = JSON.parse(text) as unknown;
        if (v !== null && typeof v === 'object' && !Array.isArray(v)) m = v as Record<string, unknown>;
      } catch {
        m = undefined;
      }
    }
    if (m === undefined) {
      // Of an entry too long to keep, its type, id and kind, which the host writes first.
      const head = /^\{"type":"([a-z]{1,32})"(?:,"id":"([A-Za-z0-9-]{1,64})")?(?:,"kind":"([a-z]{1,32})")?/.exec(text);
      if (head === null) return;
      m = { type: head[1], ...(head[2] === undefined ? {} : { id: head[2] }), ...(head[3] === undefined ? {} : { kind: head[3] }), tooLarge: true };
    } else if (text.length > MAX_HOST_ENTRY_CHARS) {
      m = { type: m['type'], ...(typeof m['id'] === 'string' ? { id: m['id'] } : {}), ...(typeof m['kind'] === 'string' ? { kind: m['kind'] } : {}), tooLarge: true };
    }
    const id = typeof m['id'] === 'string' ? m['id'] : undefined;
    if (m['type'] === 'request' && id !== undefined) {
      if (this.waiting.size < MAX_HOST_ENTRIES) this.waiting.set(id, m);
      // A page waiting for its first tree is answered now: the person has something to answer first.
      for (const w of [...this.treeWaiters]) w();
      // A step of the person's own may be what a call under way waits on: that call is answered now.
      if (m['kind'] === 'interaction') for (const w of [...this.stepWaiters]) w();
      this.changed();
      return;
    }
    if (m['type'] === 'withdrawn' && id !== undefined) this.waiting.delete(id);
    this.said.push(m);
    if (this.said.length > MAX_HOST_ENTRIES) this.said.splice(0, this.said.length - MAX_HOST_ENTRIES);
    this.changed();
  }

  /** Waits at most `ms` for a tree, when none came yet and nothing waits for the person. */
  firstTree(ms: number): Promise<void> {
    if (this.tree !== undefined || this.ended || this.waiting.size > 0) return Promise.resolve();
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.treeWaiters.delete(done);
        this.endWaiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.treeWaiters.add(done);
      this.endWaiters.add(done);
    });
  }

  /**
   * Sends one checked message with an id of the link's own and waits for its
   * result: 'ended' when the link ended first, and 'step' when the host put a
   * step of the person's own to them first. What was sent then waits on that
   * step, which may take the person minutes: the app is acting on it, and its
   * result, when it comes, is not waited for. `handed` is told once the
   * host answered the message's request, which it does once it handed the
   * message to the session.
   */
  async send(message: Record<string, unknown>, handed?: () => void): Promise<{ result: unknown } | 'ended' | 'step' | 'no-answer' | 'refused' | 'too-large'> {
    if (this.ended) return 'ended';
    const id = this.nextId++;
    const text = JSON.stringify({ v: 2, ...message, id });
    // Measured as it is sent on: the session ignores a longer message, which would leave the call waiting for nothing.
    if (text.length > MAX_MESSAGE_CHARS) return 'too-large';
    return new Promise((resolve) => {
      let done = false;
      const finish = (v: { result: unknown } | 'ended' | 'step' | 'no-answer' | 'refused' | 'too-large'): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.results.delete(id);
        this.endWaiters.delete(onEnd);
        this.stepWaiters.delete(onStep);
        resolve(v);
      };
      const onEnd = (): void => finish('ended');
      const onStep = (): void => finish('step');
      const timer = setTimeout(() => finish('no-answer'), this.waitMs);
      this.results.set(id, (result) => finish({ result }));
      this.endWaiters.add(onEnd);
      this.stepWaiters.add(onStep);
      void call(`${this.chat}view/${encodeURIComponent(this.connection)}`, 'POST', text, 4096).then((r) => {
        // The host answers the message's request once it handed the message to the session, before its result.
        handed?.();
        if (r === undefined || r === 'too-large') finish(this.ended ? 'ended' : 'no-answer');
        else if (r.status === 413) finish('too-large');
        else if (r.status !== 204) finish(r.status === 404 ? 'ended' : 'refused');
      });
    });
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.req?.destroy();
    for (const w of [...this.endWaiters]) w();
    this.changed();
  }
}

/** What the road keeps for one draft: its link, and the calls under way. */
interface DraftState {
  link: Link | undefined;
  inFlight: number;
  idle: ReturnType<typeof setTimeout> | undefined;
}

export interface AppRoadOptions {
  runs: DraftRuns;
  drafts: Drafts;
  /** The longest a call waits for its result, a start included. Default `CALL_WAIT_MS`; for a test that shows the bound. */
  callWaitMs?: number;
  /** Counts what could not be evaluated on each screen a draft's app sends the chat, for the next result of a tool about it. */
  problems?: RunningProblems;
}

/** Waits for `p` at most `ms`; undefined when the time ran out first. */
function within<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

export function createAppRoad(options: AppRoadOptions): AppRoad {
  const { runs, drafts } = options;
  const waitMs = options.callWaitMs ?? CALL_WAIT_MS;
  const states = new Map<string, DraftState>();
  // What the pages said of each draft: kept in memory only, for as long as this process runs, the one used least recently forgotten first.
  const said = new Map<string, Said>();
  let closed = false;
  let links = 0;

  const saidOf = (name: string): Said => {
    const s = said.get(name) ?? { place: undefined, chosen: undefined };
    said.delete(name);
    said.set(name, s);
    while (said.size > MAX_KEPT_PLACES) said.delete(said.keys().next().value!);
    return s;
  };

  /** The state of a draft that is known to be one: made when there is none, and refused (undefined) while every one of `MAX_ROAD_STATES` has a call under way. */
  const stateOf = (name: string): DraftState | undefined => {
    let s = states.get(name);
    if (s !== undefined) {
      // Kept in the order of use, so that the one used least recently is the first.
      states.delete(name);
      states.set(name, s);
      return s;
    }
    while (states.size >= MAX_ROAD_STATES) {
      const idle = [...states.entries()].find(([, v]) => v.inFlight === 0);
      if (idle === undefined) return undefined;
      drop(idle[0], idle[1]);
    }
    s = { link: undefined, inFlight: 0, idle: undefined };
    states.set(name, s);
    return s;
  };

  const drop = (name: string, s: DraftState): void => {
    if (s.idle !== undefined) clearTimeout(s.idle);
    s.idle = undefined;
    s.link?.end();
    s.link = undefined;
    if (states.get(name) === s) states.delete(name);
  };

  /** Why a call for a draft that did not pass the check is refused: there is no app by this name only when there is none. */
  const notADraft = async (name: string): Promise<RoadRefusal> => {
    const kind = await entryKind(drafts.files(name).folder).catch(() => 'other' as const);
    if (!runs.isRunning(name) && kind !== 'folder' && kind !== 'link') return refuse('unknown-app');
    return refuse('unreachable', FILES_UNREADABLE);
  };

  /**
   * Counts a call for a draft while it is under way, and keeps its link for
   * `LINK_IDLE_MS` after. Nothing is kept for a name that is not a draft's,
   * and a state with no link and no call under way is dropped at once.
   */
  const counted = async <T>(name: string, fn: (s: DraftState) => Promise<T | RoadRefusal>): Promise<T | RoadRefusal> => {
    if (closed) return refuse('stopping');
    if (draftNameProblem(name) !== undefined) return refuse('unknown-app');
    if (!(await drafts.check(name)).ok) return notADraft(name);
    if (closed) return refuse('stopping');
    const s = stateOf(name);
    if (s === undefined || s.inFlight >= MAX_IN_FLIGHT) return refuse('busy');
    s.inFlight++;
    if (s.idle !== undefined) clearTimeout(s.idle);
    s.idle = undefined;
    try {
      return await fn(s);
    } catch {
      return refuse('unreachable');
    } finally {
      s.inFlight--;
      if (s.inFlight === 0 && (s.link === undefined || s.link.ended)) drop(name, s);
      else if (s.inFlight === 0) {
        s.idle = setTimeout(() => drop(name, s), LINK_IDLE_MS);
        s.idle.unref();
      }
    }
  };

  /** Starts the draft here as `open_app` would, waiting a bounded time. */
  const start = async (name: string): Promise<{ ok: true; started: boolean; url: string } | RoadRefusal> => {
    const opened = await within(
      drafts.exclusive(name, () => runs.open(name)),
      waitMs,
    );
    if (opened === undefined) return refuse('no-answer', 'The app is taking long to open. Try again in a moment.');
    if (!opened.ok) return refuse(opened.message === STOPPING_WORDS ? 'stopping' : 'not-started');
    return { ok: true, started: opened.started, url: opened.url };
  };

  /**
   * The draft's running app and a link to it that serves now, started first
   * when `wanted`; 'asleep' when nothing runs it. A link is opened at the
   * address that says the place and the choice kept for the draft; with
   * `renew`, an open link that says another place is ended for one that says
   * the kept one.
   */
  const reach = async (name: string, s: DraftState, wanted: boolean, poll = false, renew = false): Promise<{ at: AppAt; link: Link; started: boolean } | 'asleep' | RoadRefusal> => {
    let started = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      let at = await runs.locate(name, { poll });
      if (at === undefined) {
        if (!wanted) return 'asleep';
        const opened = await start(name);
        if (!opened.ok) return opened;
        started ||= opened.started;
        at = await runs.locate(name);
        if (at === undefined) return refuse('unreachable');
      }
      // Only an address of this process's own start, or of a record that proved itself, is ever connected to.
      if (loopbackPort(at.chat) === undefined) return refuse('unreachable');
      const have = s.link;
      const kept = said.get(name);
      const place = placeKey(kept?.place);
      if (have !== undefined && !have.ended && have.chat === at.chat && have.run === at.run && (!renew || have.place === place)) return { at, link: have, started };
      have?.end();
      s.link = undefined;
      // Between an app and the one started in its place, its address answers 503 for a moment.
      const end = Date.now() + REACH_MS;
      for (;;) {
        const link = new Link(at.chat, waitMs, ++links);
        link.place = place;
        const problems = options.problems;
        // The start a screen comes from: the moment the record gives with the number the link's stream gives.
        const since = at.started;
        const version = at.version;
        if (problems !== undefined) link.onTree = (tree, run) => problems.seen(name, { started: since, run, version }, tree);
        const opened = await link.open(at.mark, streamPath(kept?.place, kept?.chosen));
        if (opened === 'ok') {
          if (closed) {
            link.end();
            return refuse('stopping');
          }
          s.link = link;
          return { at: { ...at, run: link.run }, link, started };
        }
        if (opened === 'failed' || Date.now() >= end || closed) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      // The app that answered there is gone or is another: where it runs is looked up once more.
    }
    return refuse('unreachable');
  };

  const hostOf = (link: Link): unknown[] | undefined => {
    const all = [...link.waiting.values(), ...link.said].slice(0, MAX_HOST_ENTRIES);
    link.said = [];
    return all.length === 0 ? undefined : all;
  };

  const view = (name: string, input: ViewInput, turn?: Turn): Promise<ViewAnswer | RoadRefusal> =>
    counted(name, async (s) => {
      if (input === null || typeof input !== 'object') return refuse('bad-message');
      const since = input.since;
      if (typeof since !== 'number' || !Number.isSafeInteger(since) || since < -1) return refuse('bad-message');
      if (input.start !== undefined && typeof input.start !== 'boolean') return refuse('bad-message');
      let message: ReturnType<typeof pageMessage>;
      if (input.message !== undefined) {
        if (typeof input.message !== 'string') return refuse('bad-message');
        if (input.message.length > MAX_MESSAGE_CHARS) return refuse('too-large', 'That was too large to send to the app.');
        message = pageMessage(input.message);
        if (message === undefined) return refuse('bad-message');
      }
      if (input.place !== undefined && placeProblem(input.place) !== undefined) return refuse('bad-message');
      const choosing = input.language !== undefined;
      // A chosen tag is taken in its canonical form only, as the host takes it.
      if (choosing && input.language !== null && !tagSaid(input.language)) return refuse('bad-message');
      const kept = saidOf(name);
      // The last page that said its place decides; a call that begins a session at another place opens the link again.
      const renew = input.place !== undefined && message?.type === 'hello';
      if (input.place !== undefined) kept.place = saidPlace(input.place);
      if (choosing) kept.chosen = input.language ?? undefined;
      // A poll sends nothing: it is answered with what is known now, never after a wait for the app to catch up with its files.
      const reached = await reach(name, s, input.start === true, message === undefined, renew);
      if (reached === 'asleep') return { ok: true, state: 'asleep' };
      if ('code' in reached) return reached;
      const { at, link, started } = reached;
      if (choosing) {
        // The session moves to the choice at once; the link's stream brings the app as it is shown then.
        const r = await call(`${link.chat}language`, 'POST', JSON.stringify({ language: kept.chosen ?? null }), 16_384);
        if (r === undefined || r === 'too-large') return refuse('no-answer');
        if (r.status === 400) return refuse('bad-message');
        if (r.status !== 200) return refuse('unreachable');
      }
      let id: number | undefined;
      let result: unknown;
      let step = false;
      let fresh = false;
      if (message !== undefined && message.type === 'hello') {
        // Beginning again: the current tree whatever `since` says, once there is one.
        await link.firstTree(FIRST_TREE_MS);
        fresh = true;
      } else if (message !== undefined) {
        // The person acted in the app: it counts as used, so that a start that needs room closes another first.
        if (at.here) runs.noteUse(name);
        const { id: theirs, type, ...fields } = message;
        // The messages of one page reach its app in the order the page sent them.
        if (turn !== undefined) await turn.ready;
        const sent = await link.send({ type, ...fields }, turn?.done);
        if (sent === 'ended') return cutShort(name);
        if (sent === 'no-answer') return refuse('no-answer');
        if (sent === 'too-large') return refuse('too-large', 'That was too large to send to the app.');
        if (sent === 'refused') return refuse('unreachable');
        id = theirs;
        // What was sent waits on a step put to the person: answered with the app as it is now and the step in
        // its listing, and with no result for what was sent.
        if (sent === 'step') step = true;
        else result = sent.result;
      } else if (since === -1) {
        await link.firstTree(FIRST_TREE_MS);
      }
      const tree = link.tree;
      const give = tree !== undefined && (fresh || tree.revision > since);
      if (give && tree.text === undefined) return refuse('too-large');
      const answer: ViewAnswer = {
        ok: true,
        state: 'running',
        epoch: epochOf(at.chat, link.run),
        version: at.version,
        current: at.current,
        ...(id === undefined ? {} : step ? { id, waitsOnStep: true as const } : { id, result }),
        ...(give ? { tree: JSON.parse(tree.text!) as unknown, revision: tree.revision } : {}),
        ...(started ? { started: true as const } : {}),
        ...(kept.chosen === undefined ? {} : { chosen: kept.chosen }),
        mark: { link: link.serial, changes: link.changes },
      };
      const host = hostOf(link);
      if (host !== undefined) answer.host = host;
      return answer;
    });

  /** What became of the app when a call for it was cut short: started again, closed, or its files cannot be read now. */
  const cutShort = async (name: string): Promise<RoadRefusal> => {
    if (!(await drafts.check(name)).ok) return refuse('unreachable', FILES_UNREADABLE);
    const at = await runs.locate(name, { poll: true });
    return at !== undefined ? refuse('stopping', 'The app was started again while this was under way. Try again.') : refuse('stopping', 'The app was closed while this was under way, and is paused now. Open it again to go on.');
  };

  /** A link to the draft's app that runs, never starting one. */
  const linked = async (name: string, s: DraftState): Promise<{ at: AppAt; link: Link } | RoadRefusal> => {
    const reached = await reach(name, s, false);
    if (reached === 'asleep') return refuse('not-started', 'The app is not open.');
    if ('code' in reached) return reached;
    return reached;
  };

  const answer = (name: string, id: unknown, value: unknown): Promise<{ ok: true } | RoadRefusal> =>
    counted(name, async (s) => {
      if (typeof id !== 'string' || id.length === 0 || id.length > 100) return refuse('bad-message');
      const body = jsonWithin({ id, answer: value }, MAX_BODY_CHARS);
      if (body === undefined) return refuse('too-large', 'That answer was too large to send to the app.');
      const got = await linked(name, s);
      if ('code' in got) return got;
      if (got.at.here) runs.noteUse(name);
      const r = await call(`${got.link.chat}answer`, 'POST', body, 4096);
      if (r === undefined || r === 'too-large') return refuse('no-answer');
      if (r.status === 204) {
        got.link.waiting.delete(id);
        return { ok: true as const };
      }
      if (r.status === 409) return refuse('bad-message', 'That question is no longer waiting for an answer.');
      if (r.status === 413) return refuse('too-large', 'That answer was too large to send to the app.');
      return refuse('unreachable');
    });

  const info = (name: string, body: Record<string, unknown>): Promise<{ ok: true; value: unknown } | RoadRefusal> =>
    counted(name, async (s) => {
      if (body === null || typeof body !== 'object' || Array.isArray(body)) return refuse('bad-message');
      const text = jsonWithin(body, MAX_BODY_CHARS);
      if (text === undefined) return refuse('too-large', 'That question was too large to send to the app.');
      const got = await linked(name, s);
      if ('code' in got) return got;
      const r = await call(`${got.link.chat}info`, 'POST', text, MAX_INFO_CHARS * 4);
      if (r === 'too-large') return refuse('too-large');
      if (r === undefined) return refuse('no-answer');
      if (r.status === 400) return refuse('bad-message');
      if (r.status === 413) return refuse('too-large', 'That question was too large to send to the app.');
      if (r.status !== 200) return refuse('unreachable');
      const json = r.body.toString('utf8');
      if (json.length > MAX_INFO_CHARS) return refuse('too-large');
      try {
        return { ok: true as const, value: JSON.parse(json) as unknown };
      } catch {
        return refuse('unreachable');
      }
    });

  const file = (name: string, uri: string): Promise<{ ok: true; mediaType: string; base64: string } | RoadRefusal> =>
    counted(name, async (s) => {
      if (typeof uri !== 'string' || uri.length === 0 || uri.length > 1024) return refuse('bad-message');
      const got = await linked(name, s);
      if ('code' in got) return got;
      // The uri is one segment of the host's own path for stored files, encoded whole, as the browser page sends it.
      const r = await call(`${got.link.chat}files/${encodeURIComponent(uri)}`, 'GET', undefined, MAX_FILE_BYTES);
      if (r === 'too-large') return refuse('too-large', 'This picture is too large to show here. Open the app in your browser to see it.');
      if (r === undefined) return refuse('no-answer');
      if (r.status === 404) return refuse('bad-message', 'There is no such picture.');
      if (r.status !== 200) return refuse('unreachable');
      const mediaType = r.type.split(';')[0]!.trim().toLowerCase();
      if (!IMAGE_TYPES.has(mediaType)) return refuse('bad-message', 'This file is not a picture that can be shown here.');
      return { ok: true as const, mediaType, base64: r.body.toString('base64') };
    });

  const upload = (name: string, f: { name: string; mediaType: string; data: string }): Promise<{ ok: true; value: unknown } | RoadRefusal> =>
    counted(name, async (s) => {
      if (f === null || typeof f !== 'object' || !short(f.name, 1024) || !short(f.mediaType, 255) || typeof f.data !== 'string') return refuse('bad-message');
      if (f.data.length > MAX_UPLOAD_CHARS) return refuse('too-large', 'The file is larger than this app accepts.');
      const got = await linked(name, s);
      if ('code' in got) return got;
      if (got.at.here) runs.noteUse(name);
      const r = await call(`${got.link.chat}upload`, 'POST', JSON.stringify({ name: f.name, mediaType: f.mediaType, data: f.data }), 64 * 1024);
      if (r === undefined || r === 'too-large') return refuse('no-answer');
      if (r.status === 200) {
        try {
          return { ok: true as const, value: JSON.parse(r.body.toString('utf8')) as unknown };
        } catch {
          return refuse('unreachable');
        }
      }
      if (r.status === 413) return refuse('too-large', hostWords(r.body));
      if (r.status === 400 || r.status === 411 || r.status === 503) return refuse('bad-message', hostWords(r.body));
      return refuse('unreachable');
    });

  const browserAddress = (name: string): Promise<{ ok: true; url: string; started: boolean } | RoadRefusal> =>
    counted(name, async () => {
      const at = await runs.locate(name);
      // Only an address of this computer, of the form a start gives, is ever given to the page.
      if (at !== undefined && loopbackPort(at.browser) === undefined) return refuse('unreachable');
      // The person asked for the app in their browser: a use of it.
      if (at?.here === true) runs.noteUse(name);
      if (at !== undefined) return { ok: true as const, url: at.browser, started: false };
      return start(name);
    });

  const changed = (name: string, mark: LinkMark, signal: AbortSignal): Promise<'changed' | 'aborted'> => {
    if (signal.aborted) return Promise.resolve('aborted');
    // Read without counting as a use: a wait keeps nothing alive.
    const link = states.get(name)?.link;
    if (closed || link === undefined || link.ended || link.serial !== mark.link || link.changes !== mark.changes) return Promise.resolve('changed');
    return new Promise((resolve) => {
      const done = (v: 'changed' | 'aborted'): void => {
        link.changeWaiters.delete(onChange);
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      };
      const onChange = (): void => done('changed');
      const onAbort = (): void => done('aborted');
      link.changeWaiters.add(onChange);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  };

  return {
    view,
    answer,
    info,
    file,
    upload,
    browserAddress,
    changed,
    states: () => states.size,
    async close(): Promise<void> {
      closed = true;
      for (const s of states.values()) {
        if (s.idle !== undefined) clearTimeout(s.idle);
        s.link?.end();
        s.link = undefined;
      }
      states.clear();
    },
  };
}
