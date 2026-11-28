/**
 * The colour mode of a page: every part of one page (the root and its host
 * layer, the app's frame, the app's drawing) is drawn in the mode that page
 * asks for, also when other pages of the same session ask for another one,
 * and all of them change together when the page's colour scheme changes.
 * The session stands for the host's one session of a person, which serves
 * every page of theirs; the colour scheme is a stand-in for the media query.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { connectSession, serveSession } from '@openappdefinition/view';
import type { LocalSession, ViewTransport } from '@openappdefinition/view';
import { createShell } from '../src/index.ts';
import type { Shell } from '../src/index.ts';
import { disposeCodeRunner, loadExample, settle } from './paint-helpers.ts';

const windows: Window[] = [];
after(async () => {
  for (const w of windows) await w.happyDOM.close();
  disposeCodeRunner();
});

/** Two ends of a connection between a page and the session, with the messages each way held back on request. */
function pipe(): { server: ViewTransport; client: ViewTransport; sent: string[]; hold(): void } {
  let toServer: ((text: string) => void) | undefined;
  let toClient: ((text: string) => void) | undefined;
  let held = false;
  const sent: string[] = [];
  const deliver = (to: () => ((text: string) => void) | undefined, text: string): void => {
    if (!held) queueMicrotask(() => to()?.(text));
  };
  return {
    sent,
    hold: () => {
      held = true;
    },
    server: {
      send: (text) => deliver(() => toClient, text),
      listen: (h) => {
        toServer = h;
        return () => (toServer = undefined);
      },
    },
    client: {
      send: (text) => {
        sent.push(text);
        deliver(() => toServer, text);
      },
      listen: (h) => {
        toClient = h;
        return () => (toClient = undefined);
      },
    },
  };
}

/** A colour scheme for the page in `w`, read through `matchMedia` and changed with `set`. */
function scheme(w: Window, dark: boolean): { set(dark: boolean): void } {
  const listeners = new Set<(e: { matches: boolean }) => void>();
  const state = { dark };
  const list = (query: string) => ({
    media: query,
    get matches() {
      return query.includes('prefers-color-scheme: dark') ? state.dark : false;
    },
    addEventListener: (_type: string, f: (e: { matches: boolean }) => void) => {
      if (query.includes('prefers-color-scheme')) listeners.add(f);
    },
    removeEventListener: (_type: string, f: (e: { matches: boolean }) => void) => listeners.delete(f),
  });
  Object.defineProperty(w, 'matchMedia', { configurable: true, value: list });
  return {
    set(next) {
      state.dark = next;
      for (const f of listeners) f({ matches: next });
    },
  };
}

interface Page {
  shell: Shell;
  scheme: { set(dark: boolean): void };
  wire: ReturnType<typeof pipe>;
  /** The mode each part of the page is drawn in, and the surface colour of the app's frame and drawing. */
  parts(): { root: string | null; frame: string | null; drawing: string | null; frameSurface: string; drawingSurface: string };
  /** Whether this page asked the session for a mode. */
  askedForMode(): boolean;
  close(): void;
}

/** A page of the person with its own colour scheme, connected to the session as the host's page is. */
async function page(session: LocalSession, dark: boolean): Promise<Page> {
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  const colours = scheme(w, dark);
  const doc = w.document as unknown as Document;
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const shell = createShell(container, { app: { name: 'Support dashboard', icon: 'chat' }, activationDelayMs: 0 });
  const wire = pipe();
  const served = serveSession(session, wire.server);
  shell.connect(connectSession(wire.client), undefined, { onRenderError: () => {} });
  await settle();
  const q = (sel: string): HTMLElement => (shell.root.shadow as ShadowRoot).querySelector(sel) as HTMLElement;
  assert.ok(q('.oad-surface .oad-view'), 'the app is drawn');
  return {
    shell,
    scheme: colours,
    wire,
    parts: () => ({
      root: shell.root.element.getAttribute('data-mode'),
      frame: q('.oad-shell').getAttribute('data-mode'),
      drawing: q('.oad-surface').getAttribute('data-mode'),
      frameSurface: q('.oad-shell').style.getPropertyValue('--oad-color-surface'),
      drawingSurface: q('.oad-surface').style.getPropertyValue('--oad-color-surface'),
    }),
    askedForMode: () => wire.sent.some((t) => (JSON.parse(t) as { type?: unknown }).type === 'mode'),
    close: () => {
      served.close();
      shell.dispose();
    },
  };
}

/** The surface colour of the app's design in light and in dark, read from the session itself. */
async function surfaces(session: LocalSession): Promise<{ light: string; dark: string }> {
  await session.setMode(null);
  const light = session.current().design.tokens.color['surface']!;
  await session.setMode('dark');
  const dark = session.current().design.tokens.color['surface']!;
  await session.setMode(null);
  assert.notEqual(light, dark);
  return { light, dark };
}

function assertDrawnIn(p: Page, mode: 'light' | 'dark', colour: string, what: string): void {
  assert.deepEqual(p.parts(), { root: mode, frame: mode, drawing: mode, frameSurface: colour, drawingSurface: colour }, what);
}

test('a page in light that opens while the session is in dark, as an earlier page of the person left it, is drawn whole in light', async () => {
  const { session } = await loadExample('support-dashboard');
  const colour = await surfaces(session);
  await session.setMode('dark');
  const light = await page(session, false);
  assertDrawnIn(light, 'light', colour.light, 'the page in light');
  assert.equal(light.askedForMode(), false, 'the page asks the session for nothing about its mode');
  light.close();
  await session.dispose();
});

test('two pages of one session open at once, one in dark and one in light, in either order, are each drawn whole in their own mode', async () => {
  for (const darkFirst of [true, false]) {
    const { session } = await loadExample('support-dashboard');
    const colour = await surfaces(session);
    const first = await page(session, darkFirst);
    const second = await page(session, !darkFirst);
    const [dark, light] = darkFirst ? [first, second] : [second, first];
    assertDrawnIn(dark, 'dark', colour.dark, `the page in dark (${darkFirst ? 'opened first' : 'opened second'})`);
    assertDrawnIn(light, 'light', colour.light, `the page in light (${darkFirst ? 'opened second' : 'opened first'})`);
    // A change of one page's scheme changes that page alone.
    dark.scheme.set(false);
    dark.scheme.set(true);
    await settle();
    assertDrawnIn(dark, 'dark', colour.dark, 'the page in dark, after its scheme changed and changed back');
    assertDrawnIn(light, 'light', colour.light, 'the page in light, after the other page\'s scheme changed');
    assert.equal(first.askedForMode() || second.askedForMode(), false);
    first.close();
    second.close();
    await session.dispose();
  }
});

test('when a page\'s colour scheme changes, its frame and drawing change with its root at once, with nothing from the session', async () => {
  const { session } = await loadExample('support-dashboard');
  const colour = await surfaces(session);
  const p = await page(session, false);
  assertDrawnIn(p, 'light', colour.light, 'before');
  // Nothing more reaches the page from the session, nor the session from the page.
  p.wire.hold();
  p.scheme.set(true);
  await settle();
  assertDrawnIn(p, 'dark', colour.dark, 'after a change to dark');
  p.scheme.set(false);
  await settle();
  assertDrawnIn(p, 'light', colour.light, 'after a change back to light');
  p.close();
  await session.dispose();
});

test('a mode the page asks for itself (root.setMode) reaches every part of that page, and an earlier one asked of another page does not', async () => {
  const { session } = await loadExample('support-dashboard');
  const colour = await surfaces(session);
  const a = await page(session, false);
  const b = await page(session, false);
  a.shell.root.setMode('dark');
  await settle();
  assertDrawnIn(a, 'dark', colour.dark, 'the page asked for dark');
  assertDrawnIn(b, 'light', colour.light, 'the other page');
  a.close();
  b.close();
  await session.dispose();
});
