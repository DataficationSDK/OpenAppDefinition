/**
 * The page's script. The page is the web package's shell and nothing else:
 * the app owns the window, with its own name, icon and sections, and the
 * host's one control, App info, is drawn by the shell. The script connects
 * to the host process that runs the app (server-sent events from the host,
 * POST requests back) and carries over that channel the view session
 * protocol, whose messages go one after another in the order the
 * session gave them (`inOrder`), App info as this person reads it, and
 * what the host asks this person: the permission sheet and the person's
 * own steps (choosing a file, saving one, a capture, sharing). In the
 * address of its stream the page tells the host which of the device's
 * position, copying and pasting its browser lets it do, and it answers the
 * host's questions to the device through the shell (`shell.device`). It
 * also says there that it shows the host's notifications, which the shell
 * draws (`shell.notices`); opening, dismissing and what the person saw go
 * back to the host. And it says there its time zone and languages
 * (`pagePlace`, `pageLanguages`), with the language the person chose for
 * this app on this device (`shell.keptLanguage`), which the host checks and
 * gives this person's session on this device; the page paints the app with
 * the zone and language the host answers it holds for that session, so that
 * what the app formats itself and what the painter formats agree. For an
 * app with `localization` the host also says the language the session shows
 * the app in and the app's name in it, so the frame, the bar and the title
 * are the app's from the first moment. A language the person chooses
 * (`shell.setLanguage`) is told to the host, which moves the session to it,
 * and every stream the page opens after says it.
 *
 * Every address is relative to the page, whose path carries this person's
 * token, so no request leaves without it and none can name another origin
 * or another person.
 *
 * What the page does when the host stops, a stream connects again or a
 * stream gives up, and whether an event on a stream is acted on at all, is
 * decided in `rejoin.ts` (`pageLife`); this script only wires it.
 */
import { connectSession } from '@openappdefinition/view';
import type { FileRefLike, RemoteSession, ViewTransport } from '@openappdefinition/view';
import { FONT_FILES, createShell, declinedPermissions, pageLanguages, pagePlace, quotedName } from '@openappdefinition/web';
import type { AppInfoSource, NoticePage, NotificationSource, PagePlace, Shell } from '@openappdefinition/web';
import type { DeclinedAtLoad } from '@openappdefinition/runtime';
import { refusalText, refusalWords } from './refusal.ts';
import { askPage, inOrder, pageLife, pageSender, reopenAllowing } from './rejoin.ts';
import type { InOrder } from './rejoin.ts';

/**
 * Where the files route serves a value: a picture the app carries
 * (`asset:<name>`) under the path of the part that draws it, one segment for
 * each part name, so that an app and its part each get their own picture of
 * the same name; any other value is a stored file, served by its uri alone.
 */
function filesPath(uri: string, from: { part: readonly string[] } | undefined): string {
  const part = uri.startsWith('asset:') && from !== undefined && Array.isArray(from.part) ? from.part.map((p) => `${encodeURIComponent(String(p))}/`).join('') : '';
  return `${part}${encodeURIComponent(uri)}`;
}

interface PageData {
  name: string;
  id: string;
  icon: string | null;
  sections: { view: string; label?: string | null; icon?: string | null }[];
  form: 'card' | 'page';
  you: string;
  developer: boolean;
  /** The run of the host that served this page; not a secret. */
  run: number | null;
  /** The mark the host proves itself with to this page. It is compared, never sent. */
  mark: string | null;
}

const base = new URL('./', location.href);
const at = (path: string): string => new URL(path, base).href;
const doc = document;

function readData(): PageData {
  try {
    const v = JSON.parse(doc.getElementById('oad-app')?.textContent ?? '{}') as Partial<PageData>;
    return { name: String(v.name ?? ''), id: typeof v.id === 'string' ? v.id : '', icon: typeof v.icon === 'string' ? v.icon : null, sections: Array.isArray(v.sections) ? v.sections : [], form: v.form === 'card' ? 'card' : 'page', you: String(v.you ?? ''), developer: v.developer === true, run: typeof v.run === 'number' ? v.run : null, mark: typeof v.mark === 'string' ? v.mark : null };
  } catch {
    return { name: '', id: '', icon: null, sections: [], form: 'page', you: '', developer: false, run: null, mark: null };
  }
}

/**
 * Every request this script sends to its origin, apart from the event stream
 * and the looking's GET of the page's address, goes through here: through
 * `pageSender`, which sends nothing unless the stream open now proved itself
 * the app's, and rejects instead.
 */
function post(path: string, body: string): Promise<Response> {
  return send(at(path), body);
}

async function postJson(path: string, value: unknown): Promise<unknown> {
  const res = await post(path, JSON.stringify(value));
  if (!res.ok) throw new Error('not available');
  return (await res.json()) as unknown;
}

function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

function fromBase64(text: string): Uint8Array {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Hands a file the person chose to the host, which keeps it for this instance as handed over by this person. */
async function uploadOne(name: string, mediaType: string, bytes: Uint8Array): Promise<FileRefLike> {
  const res = await post('upload', JSON.stringify({ name, mediaType: mediaType === '' ? 'application/octet-stream' : mediaType, data: toBase64(bytes) }));
  // A refusal says why in the host's own words (a file chosen earlier not used yet, the room for the people who share the app used up), kept as text.
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    // The words also travel as `words`, which the file input shows the person.
    const words = refusalWords(res.status, body);
    throw Object.assign(new Error(refusalText(res.status, body)), words === undefined ? {} : { words });
  }
  return (await res.json()) as FileRefLike;
}

async function upload(files: File[]): Promise<FileRefLike[]> {
  const out: FileRefLike[] = [];
  for (const file of files) out.push(await uploadOne(file.name, file.type, new Uint8Array(await file.arrayBuffer())));
  return out;
}

const data = readData();
const container = doc.getElementById('oad-page');
if (container === null) throw new Error('the page has no container');
/** The page's own time zone and language, read once, as it says them to the host. */
const ownPlace: PagePlace = pagePlace();
/** What the app is painted with: the place the host holds for this person's session here, as it last said. */
let painting: PagePlace = ownPlace;

/** A zone and language the host says it holds, when this browser can paint with them; undefined otherwise. */
function heldPlace(raw: unknown): PagePlace | undefined {
  if (raw === null || typeof raw !== 'object') return undefined;
  const { timezone, locale } = raw as Record<string, unknown>;
  if (typeof timezone !== 'string' || typeof locale !== 'string') return undefined;
  try {
    new Intl.DateTimeFormat(locale, { timeZone: timezone });
  } catch {
    return undefined;
  }
  return { timeZone: timezone, locale };
}

/**
 * The language the host says the session here shows the app in, and the
 * app's name in it: the frame takes them at once, before the session's first
 * view arrives. Said only for an app with `localization`.
 */
function showIn(raw: unknown): void {
  if (raw === null || typeof raw !== 'object') return;
  const { language, direction, name } = raw as Record<string, unknown>;
  if (typeof language !== 'string' || (direction !== 'ltr' && direction !== 'rtl')) return;
  shell.setIdentity(typeof name === 'string' && name.trim() !== '' ? { name } : {}, { language, direction });
}

/** The place to paint with is the one the host holds; a session on screen is painted again with it when it changed. */
function paintWith(raw: unknown): void {
  const held = heldPlace(raw);
  if (held === undefined || (held.timeZone === painting.timeZone && held.locale === painting.locale)) return;
  painting = held;
  if (session !== undefined) shell.connect(session, info, paintOptions());
}

function paintOptions(): { locale: string; timeZone: string } {
  return { locale: painting.locale, timeZone: painting.timeZone };
}

/** The person's notifications, kept by the host; every request names this page's connection, so the host knows the page that acted. */
const notifications: NotificationSource = {
  list: async () => (await postJson('notifications', { do: 'list' })) as NoticePage,
  open: async (id) => {
    try {
      await postJson('notifications', { do: 'open', id, ...(connection === undefined ? {} : { connection }) });
      return true;
    } catch {
      return false;
    }
  },
  dismiss: async (id) => {
    await post('notifications', JSON.stringify({ do: 'dismiss', id, ...(connection === undefined ? {} : { connection }) })).catch(() => undefined);
  },
  seen: async (ids) => {
    await post('notifications', JSON.stringify({ do: 'seen', ids, ...(connection === undefined ? {} : { connection }) })).catch(() => undefined);
  },
  clear: async () => {
    const res = await post('notifications', JSON.stringify({ do: 'clear', ...(connection === undefined ? {} : { connection }) })).catch(() => undefined);
    return res?.ok === true;
  },
};

const shell: Shell = createShell(container, {
  notifications,
  app: { name: data.name, icon: data.icon },
  ...(data.id === '' ? {} : { appKey: data.id }),
  // A language the person chooses: the host moves the session here to it, and every stream opened after says it.
  onLanguage: (language) => void chooseLanguage(language),
  sections: data.sections,
  form: data.form,
  developer: data.developer,
  paint: {
    assets: './oad/',
    // A stored file is asked for only while the stream is proved, like every other request; otherwise the view shows its alternative.
    files: { url: (uri, from) => (life.proved ? at(`files/${filesPath(uri, from)}`) : undefined), add: upload },
    locale: ownPlace.locale,
    timeZone: ownPlace.timeZone,
  },
  onIdentity: (identity) => {
    if (identity.name.trim() !== '') doc.title = identity.name;
  },
});

// Every face the page declares is loaded now, from the host that just served the page, so that none is first asked
// for later, when whatever then holds the port could answer.
for (const face of FONT_FILES) void doc.fonts?.load(`1em "${face.family}"`).catch(() => undefined);

/** App info, read through this person's own session on the host. */
const info: AppInfoSource = {
  you: data.you,
  explanation: () => postJson('info', { part: 'explanation' }) as never,
  permissions: () => postJson('info', { part: 'permissions' }) as never,
  setPermission: async (key, on) => {
    try {
      return (await postJson('info', { part: 'setPermission', key, on })) as { ok: boolean; message?: string };
    } catch {
      return { ok: false };
    }
  },
  people: (after) => postJson('info', { part: 'people', ...(after === undefined ? {} : { after }) }) as never,
  activity: (after) => postJson('info', { part: 'activity', ...(after === undefined ? {} : { after }) }) as never,
  ...(data.developer ? { report: () => postJson('info', { part: 'report' }) as never, records: () => postJson('info', { part: 'records' }) as never } : {}),
  // The host names the file, and says what it holds besides the app, for the owner alone; anyone else is refused, and offered nothing.
  downloadFile: async () => {
    const r = (await postJson('info', { part: 'download' }).catch(() => undefined)) as { name?: unknown; included?: unknown; designs?: unknown; catalogs?: unknown; notCarried?: unknown } | undefined;
    if (typeof r?.name !== 'string') return null;
    const count = (n: unknown): number => (typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 0);
    const catalogs = Array.isArray(r.catalogs) ? r.catalogs.filter((c): c is string => typeof c === 'string') : [];
    return {
      name: r.name,
      included: count(r.included),
      ...(count(r.designs) > 0 ? { designs: count(r.designs) } : {}),
      ...(catalogs.length > 0 ? { catalogs } : {}),
      ...(typeof r.notCarried === 'string' ? { notCarried: r.notCarried } : {}),
    };
  },
  // An ordinary download from the host that served the page, which answers it with the file to save; asked for only
  // while the stream is proved, like every other request, so that nothing is saved from whatever else holds the port.
  download: () => {
    if (!life.proved) return;
    const a = doc.createElement('a');
    a.href = at('download');
    a.download = '';
    a.hidden = true;
    doc.body.appendChild(a);
    a.click();
    a.remove();
  },
};

let connection: string | undefined;
let ready = false;
let session: RemoteSession | undefined;
let deliver: ((text: string) => void) | undefined;
/** The session's messages to the host, sent one after another in the order the session gave them. */
let outgoing: InOrder | undefined;
/** Requests to turn on that the person already pressed for, so they are not offered again. */
const tried: string[] = [];

function stopSession(): void {
  void session?.dispose();
  session = undefined;
  deliver = undefined;
  outgoing?.stop();
  outgoing = undefined;
}

function startSession(): void {
  if (!ready || connection === undefined || session !== undefined) return;
  const id = connection;
  const out = inOrder((text) => post(`view/${encodeURIComponent(id)}`, text));
  outgoing = out;
  const transport: ViewTransport = {
    send: (text) => out.send(text),
    listen: (handler) => {
      deliver = handler;
      return () => {
        if (deliver === handler) deliver = undefined;
      };
    },
  };
  session = connectSession(transport);
  shell.connect(session, info, paintOptions());
}

function showDeclined(declined: DeclinedAtLoad): void {
  const off = declinedPermissions(declined);
  if (off === undefined) {
    shell.showClosed(`${quotedName(data.name)} did not open.`);
    return;
  }
  const again = off.needed.some((n) => tried.includes(n.key));
  shell.showTurnedOff(off.needed, again || off.needed.length === 0 ? undefined : (keys) => reopen(keys), off.others);
}

async function reopen(keys: string[]): Promise<void> {
  try {
    onStatus((await reopenAllowing(keys, tried, (body) => post('reopen', body))) as Record<string, unknown>);
  } catch {
    shell.showClosed(`${quotedName(data.name)} did not open.`);
  }
}

/**
 * The one control on the shell's notice for an app that stays closed because
 * what it needs went unanswered: it asks the host to put the sheet to this
 * person again.
 */
function offerSheet(): void {
  const notice = container?.querySelector('.oad-shell-closed');
  if (notice === null || notice === undefined) return;
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'oad-btn oad-btn--primary';
  button.setAttribute('data-action', 'show-sheet');
  button.textContent = 'Show what it needs';
  button.addEventListener('click', () => {
    button.disabled = true;
    postJson('reopen', {}).then(
      (status) => onStatus(status as Record<string, unknown>),
      () => {
        button.disabled = false;
      },
    );
  });
  const actions = doc.createElement('div');
  actions.className = 'oad-shell-closed-actions';
  actions.append(button);
  notice.append(actions);
}

let lastState: unknown;

/** The manifest link, while it is taken out of the page. */
let manifestLink: Element | undefined;

/**
 * The page's manifest is the one address left in it that the browser may
 * fetch later by itself (to offer installing the app). Once the page is no
 * longer connected to its app it goes, so that nothing answering at the port
 * then can be fetched as the app's; the shell does the same for the view.
 */
function letGoOfManifest(): void {
  const link = doc.querySelector('link[rel="manifest"]');
  if (link === null) return;
  manifestLink = link;
  link.remove();
}

/** The link goes back once a stream proved itself the host's, so the app can be installed from the page as before. */
function putBackManifest(): void {
  if (manifestLink === undefined) return;
  doc.head.append(manifestLink);
  manifestLink = undefined;
}

const life = pageLife({
  run: data.run,
  mark: data.mark,
  ask: (signal) => askPage(base.href, signal),
  reload: () => location.reload(),
  closeStream: () => {
    streamStopped = true;
    events.close();
  },
  showEnded: (reason) => {
    letGoOfManifest();
    shell.showEnded(reason);
  },
  showReturning: () => {
    letGoOfManifest();
    shell.showReturning();
  },
  showStoppedLooking: () => {
    letGoOfManifest();
    shell.showStoppedLooking();
  },
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});
const send = pageSender(life);

function onStatus(msg: Record<string, unknown>): void {
  const state = msg['state'];
  if (state === lastState && state !== 'declined') return;
  lastState = state;
  if (state !== 'ready') {
    ready = false;
    stopSession();
  }
  switch (state) {
    case 'ready':
      ready = true;
      startSession();
      return;
    case 'waiting':
      shell.showClosed(`${quotedName(data.name)} is not set up yet. ${String(msg['owner'] ?? 'Its owner')} sets it up, and this page opens by itself once that is done.`);
      return;
    case 'declined':
      showDeclined(msg['declined'] as DeclinedAtLoad);
      return;
    case 'unanswered':
      shell.showClosed(`${quotedName(data.name)} is not open because what it needs was not answered.`);
      offerSheet();
      return;
    case 'failed':
      shell.showClosed(typeof msg['message'] === 'string' ? msg['message'] : 'The app did not open.');
      return;
    case 'ended':
      life.ended(msg);
      return;
    case 'closed':
      life.closed(msg);
      return;
    default:
      // Loading: the shell shows its quiet placeholder of a view.
      return;
  }
}

const shown = new Set<string>();
const withdrawals = new Map<string, AbortController>();
/** The questions to the device over the stream open now: they end with it, since only that stream's connection can answer them. */
const deviceQuestions = new Set<string>();

/** Ends every question to the device still open: the stream they came over is gone. */
function endDeviceQuestions(): void {
  for (const id of [...deviceQuestions]) onWithdrawn(id);
  deviceQuestions.clear();
}

/** The person's own step, carried out in the shell; its result goes back to the host as it travels. */
async function interaction(msg: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
  const request = (msg['request'] ?? {}) as Record<string, unknown>;
  const raw = (request['interaction'] ?? {}) as Record<string, unknown>;
  const interactionValue = raw['kind'] === 'saveFile' ? { ...raw, bytes: fromBase64(String(raw['data'] ?? '')) } : raw;
  const result = (await shell.interactions.ask({ ...request, interaction: interactionValue, signal } as never)) as Record<string, unknown>;
  if (result?.['done'] !== true) return { done: false };
  const send = async (f: unknown): Promise<FileRefLike> => {
    const c = f as { name: string; mediaType: string; bytes: Uint8Array | string };
    const bytes = typeof c.bytes === 'string' ? new TextEncoder().encode(c.bytes) : c.bytes;
    return uploadOne(c.name, c.mediaType, bytes);
  };
  const out: Record<string, unknown> = { done: true };
  if (Array.isArray(result['files'])) out['files'] = await Promise.all(result['files'].map(send));
  if (result['file'] !== undefined) out['file'] = await send(result['file']);
  if (typeof result['name'] === 'string') out['name'] = result['name'];
  return out;
}

async function onRequest(msg: Record<string, unknown>): Promise<void> {
  const id = msg['id'];
  if (typeof id !== 'string' || shown.has(id)) return;
  shown.add(id);
  // The host withdraws a request that timed out or was cancelled; what shows it then closes as a refusal.
  const controller = new AbortController();
  withdrawals.set(id, controller);
  // A question to the device is answered over the connection it came over, and only there.
  const over = msg['kind'] === 'device' ? connection : undefined;
  let answer: unknown;
  try {
    if (msg['kind'] === 'approve') {
      const meta = (msg['meta'] ?? { name: '', description: '' }) as { name: string; description: string };
      const decided = shell.approver.decide(msg['requests'] as never, { app: msg['app'] as never, principal: msg['principal'] as never, meta, ...(typeof msg['moment'] === 'string' ? { moment: msg['moment'] as never } : {}) });
      answer = await Promise.race([decided, new Promise((resolve) => controller.signal.addEventListener('abort', () => resolve({}), { once: true }))]);
    } else if (msg['kind'] === 'interaction') {
      answer = await interaction(msg, controller.signal).catch(() => ({ done: false }));
    } else if (msg['kind'] === 'device') {
      if (over === undefined) return;
      deviceQuestions.add(id);
      answer = await shell.device.answer(msg['device'], { app: msg['app'] as never, agent: msg['agent'] as never, signal: controller.signal });
    } else return;
  } finally {
    withdrawals.delete(id);
    deviceQuestions.delete(id);
  }
  if (!shown.has(id) || controller.signal.aborted) return;
  shown.delete(id);
  // The connection the answer comes over tells the host which page the person acted in.
  await post('answer', JSON.stringify({ id, answer, ...(connection === undefined ? {} : { connection }) })).catch(() => {});
}

function onWithdrawn(id: unknown): void {
  if (typeof id !== 'string') return;
  shown.delete(id);
  withdrawals.get(id)?.abort();
  withdrawals.delete(id);
}

function onHost(text: string): void {
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return;
  }
  if (msg === null || typeof msg !== 'object') return;
  if (msg['type'] === 'status') onStatus(msg);
  else if (msg['type'] === 'request') void onRequest(msg);
  else if (msg['type'] === 'withdrawn') onWithdrawn(msg['id']);
  else if (msg['type'] === 'notifications') shell.notices.add(msg['added'], msg['more']);
  else if (msg['type'] === 'notificationsSeen') shell.notices.drop(msg['ids']);
  else if (msg['type'] === 'notificationsCleared') shell.notices.clear();
  else if (msg['type'] === 'place') {
    showIn(msg['shown']);
    paintWith(msg);
  }
}

/**
 * The language the person chose is said to the host, which moves the
 * session here to it at once and tells the page what it now shows. The
 * stream open now still says the choice it opened with, so when it is lost
 * the page opens the next one itself, at the address that says the new one.
 */
async function chooseLanguage(language: string | null): Promise<void> {
  try {
    const answer = (await postJson('language', { language })) as Record<string, unknown>;
    showIn(answer['shown']);
    paintWith(answer['place']);
  } catch {
    // Not said now: the next stream says it.
  }
}

// What this browser lets the page do with the device is said in the address of the stream itself, so the host knows it
// from the first moment of every connection, also for what the app does as it opens. This page always shows the host's
// notifications, so it always says `notify`. Its languages (its locale first, then the person's other languages, then
// the language the person chose for this app after a tilde) and time zone follow, the zone's own slashes kept.
const can = shell.device.can();
const said = [can.position ? 'position' : '', can.clipboardWrite ? 'copy' : '', can.clipboardRead ? 'paste' : '', 'notify'].filter((word) => word !== '').join('+');
function streamAddress(): string {
  // Each tag is escaped on its own: the commas and the tilde between them are what the host reads them by.
  const languages = [ownPlace.locale, ...pageLanguages().filter((l) => l !== ownPlace.locale)].slice(0, 8).map((tag) => encodeURIComponent(tag)).join(',');
  const chosen = shell.keptLanguage();
  const where = [`${languages}${chosen === null ? '' : `~${encodeURIComponent(chosen)}`}`, ...ownPlace.timeZone.split('/').map((part) => encodeURIComponent(part))].join('/');
  return at(`events/${said}/${where}`);
}
/** How long the page waits before it opens a stream in place of one that was lost, as the host tells the browser to. */
const STREAM_RETRY_MS = 2000;
let events = new EventSource(streamAddress());
/** Set once the page stopped its stream for good; no stream is opened after. */
let streamStopped = false;
listen(events);

/** Acts on what arrives on a stream of the page. */
function listen(stream: EventSource): void {
  stream.addEventListener('open', () => {
    // Nothing on a stream is acted on, and nothing is sent, until its first event proved it the host's; the connection
    // is shown as back only then.
    life.opened();
  });
  stream.addEventListener('connection', (event) => {
    const text = (event as MessageEvent<string>).data;
    // Not the app's stream, or one that reached an app started in place of the one that served this page: `life` acts on it.
    if (!life.event('connection', text)) return;
    let first: Record<string, unknown>;
    try {
      first = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }
    if (first === null || typeof first !== 'object') return;
    const id = first['id'];
    if (typeof id !== 'string') return;
    // A new stream is a new connection: the session starts again over it once the host says the app is open.
    stopSession();
    endDeviceQuestions();
    // The host shows a new connection every notification not seen yet, so the notices of the stream before are taken down first:
    // none shows twice, and the line for those beyond the ones shown counts each once.
    shell.notices.clear();
    connection = id;
    lastState = undefined;
    // The session over this stream is painted with the place the host holds for it, and named in its language.
    showIn(first['shown']);
    paintWith(first['place']);
    putBackManifest();
    shell.setConnection(true);
  });
  stream.addEventListener('view', (event) => {
    const text = (event as MessageEvent<string>).data;
    if (life.event('view', text)) deliver?.(text);
  });
  stream.addEventListener('host', (event) => {
    const text = (event as MessageEvent<string>).data;
    if (life.event('host', text)) onHost(text);
  });
  // The host names every event it sends; an unnamed one first on a stream is not the host's.
  stream.addEventListener('message', (event) => void life.event('message', (event as MessageEvent<string>).data));
  stream.addEventListener('error', () => {
    // A stream the browser gave up for good (it was answered with something other than a stream) is decided in `life`,
    // which first stops the page sending anything.
    life.streamFailed(stream.readyState === EventSource.CLOSED);
    // The session over that stream is over: a new one starts once another stream's first event proved it and the host
    // says the app is open.
    stopSession();
    endDeviceQuestions();
    connection = undefined;
    // Nothing is shown about the connection until it is lost. From now on the view that stays is inert and loads nothing
    // more, until a view is drawn again over a stream that proved itself.
    letGoOfManifest();
    shell.setConnection(false);
    // A stream whose address no longer says what the page says now (the person chose another language since it opened)
    // is not left to connect again at its old address: the page opens the next one itself, after the same wait.
    if (stream === events && stream.readyState !== EventSource.CLOSED && streamAddress() !== stream.url) {
      stream.close();
      setTimeout(() => {
        if (streamStopped || stream !== events) return;
        events = new EventSource(streamAddress());
        listen(events);
      }, STREAM_RETRY_MS);
    }
  });
}
