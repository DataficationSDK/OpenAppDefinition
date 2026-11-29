/**
 * Stand-ins for the tests of the page that paints the app running on this
 * computer: the page in a happy-dom window under a fake host, the tools'
 * answers as the page receives them, and trees for the painter.
 */
import { runScreen } from '../src/screen/frame-run.ts';
import type { Screen } from '../src/screen/frame-run.ts';
import { HANDLE_KEY } from '../src/screen/bridge.ts';
import { ALL_CAPABILITIES, fakeHost, fakeStart, hostContext, initializeResult, manualClock, screenData, settle } from './screen-frame-fakes.ts';
import type { FakeApp, FakeHost, ManualClock, Sent } from './screen-frame-fakes.ts';

type T = { after(fn: () => Promise<void>): void };

export interface LivePage {
  host: FakeHost;
  clock: ManualClock;
  screen: Screen;
  /** Preview apps started, if any. */
  apps: FakeApp[];
  /** Every `tools/call` the page sent, in order. */
  calls(): Sent[];
  /** The calls of one tool. */
  callsOf(tool: string): Sent[];
  /** Answers the call with this JSON-RPC id with a result. */
  answer(id: number | string | undefined, result: Record<string, unknown>): void;
  /** Fails the call with this id, as a chat product that refused it. */
  fail(id: number | string | undefined): void;
  /** The text of the page. */
  text(): string;
  /** The button with this label that is not hidden. */
  button(label: string): HTMLButtonElement | undefined;
}

export interface LiveSetup {
  caps?: Record<string, unknown>;
  /** The structured content of the tool result. Default: screen data with a definition. */
  data?: unknown;
  /** The handle, and where the result carries it. Default: `h-1` in `_meta`. */
  handle?: string | null;
  handleIn?: 'meta' | 'content' | 'both';
  /** The page's key in its document: the test key by default, none for null, or any other text as it is. */
  key?: string | null;
  /** Whether the frame is in view when the page starts. Default true. */
  inView?: boolean;
  /** Whether the document is hidden when the page starts. Default false. */
  hidden?: boolean;
  /** Whether the observer of sight tells each new observer where the frame is (the default), or says nothing until told to. */
  observer?: 'tells' | 'silent';
}

export async function livePage(t: T, o: LiveSetup = {}): Promise<LivePage> {
  const host = fakeHost({
    ...(o.key === undefined ? {} : { key: o.key }),
    ...(o.inView === undefined ? {} : { inView: o.inView }),
    ...(o.hidden === undefined ? {} : { hidden: o.hidden }),
    ...(o.observer === undefined ? {} : { observer: o.observer }),
  });
  t.after(() => host.close());
  const clock = manualClock();
  const fake = fakeStart();
  const screen = runScreen({ window: host.window as unknown as Window, startApp: fake.start, clock, parent: host.parent });
  (screen.chrome.root as unknown as { getBoundingClientRect: () => { height: number } }).getBoundingClientRect = () => ({ height: 200 });
  host.answer('ui/initialize', initializeResult(o.caps ?? ALL_CAPABILITIES, hostContext()));
  await settle();
  const handle = o.handle === undefined ? 'h-1' : o.handle;
  const where = o.handleIn ?? 'meta';
  let data = (o.data ?? screenData()) as Record<string, unknown>;
  if (handle !== null && (where === 'content' || where === 'both')) data = { ...data, handle };
  const result: Record<string, unknown> = { content: [{ type: 'text', text: 'Saved.' }], structuredContent: data };
  if (handle !== null && (where === 'meta' || where === 'both')) result['_meta'] = { [HANDLE_KEY]: handle };
  host.deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: result });
  await settle();
  const calls = (): Sent[] => host.sent.filter((s) => s.method === 'tools/call');
  return {
    host,
    clock,
    screen,
    apps: fake.apps,
    calls,
    callsOf: (tool) => calls().filter((c) => c.params?.['name'] === tool),
    answer(id, r) {
      host.deliver({ jsonrpc: '2.0', id, result: r });
    },
    fail(id) {
      host.deliver({ jsonrpc: '2.0', id, error: { code: -32000, message: 'refused' } });
    },
    text: () => (screen.chrome.root.textContent ?? '').replace(/\s+/g, ' ').trim(),
    button: (label) => ([...screen.chrome.root.querySelectorAll('button')] as HTMLButtonElement[]).find((b) => b.textContent === label && !b.hidden && !b.closest('[hidden]')),
  };
}

/** The arguments of a call. */
export function argsOf(call: Sent | undefined): Record<string, unknown> {
  return ((call?.params?.['arguments'] ?? {}) as Record<string, unknown>) ?? {};
}

/** The answer of `app_view` for an app that runs, whose answers are given here unless `extra` says otherwise. */
export function running(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { content: [{ type: 'text', text: 'The app runs.' }], structuredContent: { oadApp: 1, state: 'running', epoch: 'e1', version: '1', current: true, newest: true, answers: 'here', ...extra } };
}

/** The answer of `app_view` for an app that does not run. */
export function asleep(newest = true): Record<string, unknown> {
  return { content: [{ type: 'text', text: 'The app is not running.' }], structuredContent: { oadApp: 1, state: 'asleep', newest } };
}

/** A refusal of the tools themselves. */
export function refused(code: string, message: string): Record<string, unknown> {
  return { isError: true, content: [{ type: 'text', text: message }], structuredContent: { oadApp: 1, refused: code, message } };
}

let counter = 0;
const CORE = 'org.openappdefinition.core';

/** A node of a tree, as the presenter writes it. */
export function node(name: string, props: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): Record<string, unknown> {
  counter++;
  return {
    key: `/n${counter}`,
    pointer: '',
    part: [],
    id: null,
    control: `${CORE}:${name}`,
    replaced: null,
    degraded: [],
    accessibility: { role: 'generic', alternateRoles: [], label: typeof props['label'] === 'string' ? props['label'] : null, keyboard: [] },
    variant: null,
    props,
    hidden: false,
    disabled: false,
    events: [],
    handled: [],
    writable: {},
    problems: [],
    blocked: [],
    error: null,
    display: null,
    children: [],
    slots: {},
    ...extra,
  };
}

/** A tree of one view with this root, at this revision. */
export function tree(revision: number, root: Record<string, unknown> | null = null, title = 'Home'): Record<string, unknown> {
  return {
    form: 'page',
    revision,
    ended: false,
    end: null,
    sections: null,
    views: [{ visit: 1, position: 0, view: 'home', title, root, modal: null }],
    depth: 1,
    canGoBack: false,
    shown: 1,
    questions: [],
    design: { id: 'org.openappdefinition.design.default', version: '0.2.0', mode: null, tokens: { color: {}, space: {}, type: {}, radius: {}, motion: {} } },
    diagnostics: [],
  };
}

/** Clicks an element with an event marked as the person's own, as the browser marks a real press. */
export function trustedClick(el: Element): void {
  const win = el.ownerDocument.defaultView as unknown as { MouseEvent: typeof MouseEvent };
  const event = new win.MouseEvent('click', { bubbles: true, cancelable: true, composed: true, button: 0 });
  Object.defineProperty(event, 'isTrusted', { value: true });
  el.dispatchEvent(event);
}

/** Lets the page's promises and the painter settle, and moves the clock by `ms`. */
export async function pass(page: LivePage, ms = 0): Promise<void> {
  await settle();
  if (ms > 0) await page.clock.advance(ms);
  await settle();
}
