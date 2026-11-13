/**
 * The page's script. It connects to the host process that runs the app:
 * server-sent events from the host, POST requests back. Over that channel
 * it carries the view session protocol (the app's view is drawn by the web
 * package's painter in the host root's app region) and the host's own
 * requests to the person: the permission review and confirmations, shown
 * with the web package's permission sheet and confirmation dialog.
 *
 * Every address is relative to the page, whose path carries the access
 * token, so no request leaves without it and none can name another origin.
 */
import { connectSession } from '@openappdefinition/view';
import type { FileRefLike, RemoteSession, ViewTransport } from '@openappdefinition/view';
import { auditView, claimBlock, createApprover, createConfirm, createHostRoot, elements, explanationView, reportView } from '@openappdefinition/web';
import type { HostRoot, WebApprover } from '@openappdefinition/web';
import type { AuditEntry } from '@openappdefinition/grants';
import { mountView } from '../painter.ts';

interface AppInfo {
  name: string;
  description: string;
}

interface StatusMessage {
  type: 'status';
  state: 'loading' | 'ready' | 'failed' | 'closed';
  message?: string;
  app?: AppInfo;
  mode?: string | null;
}

const base = new URL('./', location.href);
const at = (path: string): string => new URL(path, base).href;
const doc = document;
const e = elements(doc);
const { h } = e;

function post(path: string, body: string): Promise<Response> {
  return fetch(at(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
}

const container = doc.getElementById('oad-page');
if (container === null) throw new Error('the page has no container');
const root: HostRoot = createHostRoot(container, { label: 'The app' });

// The host bar sits beside the app region, inside the host root, so the app cannot draw over it.
const nameSlot = h('div', { class: 'oad-grow' });
const status = h('p', { class: 'oad-small oad-muted', attrs: { role: 'status', 'aria-live': 'polite' } }, 'Connecting to the app…');
const button = (label: string, action: () => void): HTMLButtonElement => h('button', { class: 'oad-btn oad-btn--small', attrs: { type: 'button' }, on: { click: action } }, label);
const modeButton = button('Dark', () => toggleMode());
const bar = h(
  'header',
  { class: 'oad-row oad-spread oad-pad', attrs: { 'aria-label': 'Host' } },
  h('div', { class: 'oad-stack oad-stack--small oad-grow' }, h('span', { class: 'oad-host-mark' }, 'Running on this computer'), nameSlot, status),
  h(
    'nav',
    { class: 'oad-row', attrs: { 'aria-label': 'About this app' } },
    button('What it does', () => void showInfo('explanation')),
    button('Resolution report', () => void showInfo('report')),
    button('Activity', () => void showInfo('audit')),
    modeButton,
  ),
);
root.element.insertBefore(bar, root.app);

// The root follows the person's colour scheme until a mode is chosen; the app's view follows the root.
let mode: 'light' | 'dark' = root.mode === 'dark' ? 'dark' : 'light';
let modeChosen = false;
let connection: string | undefined;
let ready = false;
let session: RemoteSession | undefined;
let mounted: { dispose(): void } | undefined;
let deliver: ((text: string) => void) | undefined;
let appInfo: AppInfo | undefined;

function setStatus(text: string): void {
  status.textContent = text;
}

function setMode(next: 'light' | 'dark'): void {
  mode = next;
  root.setMode(mode);
  modeButton.textContent = mode === 'dark' ? 'Light' : 'Dark';
  void session?.setMode(mode === 'dark' ? 'dark' : null);
}

function toggleMode(): void {
  modeChosen = true;
  setMode(mode === 'dark' ? 'light' : 'dark');
}
modeButton.textContent = mode === 'dark' ? 'Light' : 'Dark';

function stopSession(): void {
  mounted?.dispose();
  mounted = undefined;
  void session?.dispose();
  session = undefined;
  deliver = undefined;
}

function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

async function upload(files: File[]): Promise<FileRefLike[]> {
  const out: FileRefLike[] = [];
  for (const file of files) {
    const data = toBase64(new Uint8Array(await file.arrayBuffer()));
    const res = await post('upload', JSON.stringify({ name: file.name, mediaType: file.type === '' ? 'application/octet-stream' : file.type, data }));
    if (!res.ok) throw new Error(`the file ${file.name} could not be added`);
    out.push((await res.json()) as FileRefLike);
  }
  return out;
}

function startSession(): void {
  if (!ready || connection === undefined || session !== undefined) return;
  const id = connection;
  const transport: ViewTransport = {
    send: (text) => {
      void post(`view/${encodeURIComponent(id)}`, text).catch(() => {});
    },
    listen: (handler) => {
      deliver = handler;
      return () => {
        if (deliver === handler) deliver = undefined;
      };
    },
  };
  session = connectSession(transport);
  let timeZone: string | undefined;
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    timeZone = undefined;
  }
  mounted = mountView(session, root, {
    files: { url: (uri) => at(`files/${encodeURIComponent(uri)}`), add: upload },
    locale: navigator.language,
    ...(timeZone === undefined ? {} : { timeZone }),
    onError: () => setStatus('Something on this page did not work. Reload to try again.'),
  });
  if (mode === 'dark') void session.setMode('dark');
}

function onStatus(msg: StatusMessage): void {
  if (msg.app !== undefined && appInfo === undefined) {
    appInfo = { name: String(msg.app.name), description: String(msg.app.description) };
    nameSlot.replaceChildren(claimBlock(e, 'The app calls itself', appInfo.name, 120));
  }
  // A mode the host was started with applies until the person chooses one here.
  if (!modeChosen && (msg.mode === 'dark' || msg.mode === 'light') && msg.mode !== mode) setMode(msg.mode);
  switch (msg.state) {
    case 'loading':
      setStatus(msg.message ?? 'Opening the app…');
      return;
    case 'ready':
      setStatus('');
      ready = true;
      startSession();
      return;
    case 'failed':
      setStatus(msg.message ?? 'The app could not be opened.');
      return;
    case 'closed':
      setStatus('The app has stopped. You can close this page.');
      stopSession();
      ready = false;
      return;
  }
}

const shown = new Set<string>();
const approvers = new Map<string, WebApprover>();
const confirmations = new Map<string, AbortController>();

async function onRequest(msg: Record<string, unknown>): Promise<void> {
  const id = msg['id'];
  if (typeof id !== 'string' || shown.has(id)) return;
  shown.add(id);
  let answer: unknown;
  if (msg['kind'] === 'approve') {
    const meta = (msg['meta'] ?? {}) as AppInfo;
    const approver = createApprover(root, { describeApp: () => ({ name: meta.name, description: meta.description }) });
    approvers.set(id, approver);
    setStatus('The app is waiting for your decision about its permissions.');
    answer = await approver.decide(msg['requests'] as never, { app: msg['app'] as never, principal: msg['principal'] as never, meta });
    approvers.delete(id);
  } else if (msg['kind'] === 'confirm') {
    // The host withdraws a request that timed out or was cancelled; the dialog then closes as a refusal.
    const controller = new AbortController();
    confirmations.set(id, controller);
    const confirm = createConfirm(root, { principal: msg['principal'] as never, signal: controller.signal, ...(appInfo === undefined ? {} : { appName: appInfo.name }) });
    answer = await confirm(msg['prompt'] as never);
    confirmations.delete(id);
  } else return;
  if (!shown.has(id)) return;
  shown.delete(id);
  await post('answer', JSON.stringify({ id, answer })).catch(() => {});
}

function onWithdrawn(id: unknown): void {
  if (typeof id !== 'string') return;
  shown.delete(id);
  // An open permission sheet declines when its approver is disposed, and a confirmation closes when its signal aborts.
  approvers.get(id)?.dispose();
  approvers.delete(id);
  confirmations.get(id)?.abort();
  confirmations.delete(id);
}

function onHost(text: string): void {
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return;
  }
  if (msg === null || typeof msg !== 'object') return;
  if (msg['type'] === 'status') onStatus(msg as unknown as StatusMessage);
  else if (msg['type'] === 'request') void onRequest(msg);
  else if (msg['type'] === 'withdrawn') onWithdrawn(msg['id']);
}

function viewOf(kind: string, data: unknown): HTMLElement {
  if (kind === 'explanation') return explanationView(data as never, { document: doc });
  if (kind === 'report') return reportView(data as never, { document: doc });
  const records = (Array.isArray((data as { records?: unknown }).records) ? (data as { records: AuditEntry[] }).records : []) as AuditEntry[];
  const byId = new Map(records.map((r) => [r.id, r]));
  const why = (id: string): AuditEntry[] => {
    const chain: AuditEntry[] = [];
    let current = byId.get(id);
    while (current !== undefined && chain.length < 64) {
      chain.unshift(current);
      current = current.cause === undefined ? undefined : byId.get(current.cause);
    }
    return chain;
  };
  return auditView(records, { document: doc, why, limit: 500 });
}

async function showInfo(kind: 'explanation' | 'report' | 'audit'): Promise<void> {
  let data: unknown;
  try {
    const res = await fetch(at(`info/${kind}`), { credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
    if (!res.ok) {
      setStatus('That is not available yet.');
      return;
    }
    data = await res.json();
  } catch {
    setStatus('The host could not be reached.');
    return;
  }
  const view = viewOf(kind, data);
  await root.openDialog<undefined>({
    dismissValue: undefined,
    build: (control) => {
      const close = h('button', { class: 'oad-btn', attrs: { type: 'button' }, on: { click: () => control.done(undefined) } }, 'Close');
      const heading = view.querySelector('h1, h2, h3, h4');
      const labelledBy = heading?.id !== undefined && heading.id !== '' ? heading.id : (view.getAttribute('aria-labelledby') ?? '');
      return { content: e.fragment(h('div', { class: 'oad-dialog-body oad-stack' }, view), h('div', { class: 'oad-dialog-foot' }, close)), labelledBy, initialFocus: close };
    },
  }).result;
}

const events = new EventSource(at('events'));
events.addEventListener('connection', (event) => {
  let id: unknown;
  try {
    id = (JSON.parse((event as MessageEvent<string>).data) as { id?: unknown }).id;
  } catch {
    return;
  }
  if (typeof id !== 'string') return;
  // A new stream is a new connection: the session starts again over it.
  stopSession();
  connection = id;
  startSession();
});
events.addEventListener('view', (event) => deliver?.((event as MessageEvent<string>).data));
events.addEventListener('host', (event) => onHost((event as MessageEvent<string>).data));
events.addEventListener('error', () => {
  if (events.readyState === EventSource.CLOSED) setStatus('The connection to the app has ended. Reload to try again.');
  else setStatus('Reconnecting to the app…');
});
