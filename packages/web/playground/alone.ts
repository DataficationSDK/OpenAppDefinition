/**
 * One app on its own: `<oad-playground class="oadpg-root" show="app"
 * example="component-gallery">`. The sample the attribute `example` names
 * runs in the real host and the real shell, in a frame that fills the
 * element, with nothing of the playground around it: no list, no document,
 * no editor. The attribute `view` opens one of its views in place of the
 * start, when the definition has it and it needs no input.
 *
 * - The app is the real thing: every control works, permission questions
 *   are asked in its window, requests to the web are refused (and a short
 *   line over the app says so), and the sample's data is fresh each time
 *   the app starts.
 * - It reads and writes nothing of the page's address. Changing `example`
 *   or `view` while the element is in the page starts what they now name.
 * - Each element runs an app of its own: two on one page are independent.
 * - The colour mode follows `data-theme` on the page's `<html>`, the
 *   system's without it.
 * - The element is named for the app it shows, and focus moves into the
 *   app's window and out of it in the page's order. A permission sheet
 *   that appears while the person is elsewhere in the page takes neither
 *   the focus nor the keys (the page does not scroll to it); it holds them
 *   from when the focus comes into the app's window, by Tab or a press.
 */
import { SAMPLES, SAMPLE_NAME, applyRootMode, baseStyles, e, heldWords, here, onPageMode, pageMode, windowDocument, windowStyles } from './common.ts';
import type { Mode, WindowFrame } from './common.ts';
import { viewOf } from './reading.ts';
import { DEFAULT_PEOPLE } from './samples.ts';
import type { SamplePerson } from './samples.ts';
import STYLES from './alone.css';
import type { Memory, Running, Sample } from './engine.ts';

const { h } = e;
const engine = import('./engine.ts');

let sheet: CSSStyleSheet | undefined;
function aloneStyles(): CSSStyleSheet {
  if (sheet === undefined) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
  }
  return sheet;
}

/** An element showing one app: started when it enters the page, stopped when it leaves, started again when its attributes change. */
export interface AloneApp {
  connect(): void;
  disconnect(): void;
  update(): void;
}

/** A name or a view as it may be said back: short, and only what was given. */
const quoted = (text: string): string => `“${text.length > 64 ? `${text.slice(0, 64)}…` : text}”`;

export function aloneApp(element: HTMLElement): AloneApp {
  const shadow = element.shadowRoot ?? element.attachShadow({ mode: 'open' });
  shadow.adoptedStyleSheets = [baseStyles(), aloneStyles()];

  const waiting = h('div', { class: 'oadpg-waiting', attrs: { 'aria-hidden': 'true' } }, h('span'), h('span'), h('span'));
  const frame: WindowFrame & { box: HTMLElement } = { iframe: document.createElement('iframe'), sheet: undefined, box: h('div', { class: 'oadpg-alone-window' }) };
  const message = h('p', { class: 'oadpg-alone-message', attrs: { hidden: true } });
  const said = h('p', { attrs: { role: 'status' } });
  const root = h('section', { class: ['oadpg', 'oadpg--alone'], attrs: { role: 'region', 'aria-label': 'An app', 'data-state': 'loading' } }, frame.box, message, h('div', { class: 'oadpg-stage-note' }, said));
  shadow.replaceChildren(root);

  let generation = 0;
  let queue: Promise<void> = Promise.resolve();
  let running: Running | undefined;
  let starting: AbortController | undefined;
  let memory: { name: string; memory: Memory } | undefined;
  let loaded: Sample | undefined;
  let runs = 0;
  let codeRuns = 0;
  let saidTimer: ReturnType<typeof setTimeout> | undefined;

  const mode = (): Mode => pageMode();
  const applyMode = (): void => {
    applyRootMode(root, mode());
    running?.setMode(mode());
    frame.sheet?.replaceSync(windowStyles(mode()));
  };
  applyMode();
  onPageMode(applyMode);
  addEventListener('pagehide', () => {
    leaveStart();
    void stop();
  });

  function newFrame(): void {
    // A frame is made again each time the element enters the page: one taken out of the page loses its document.
    const iframe = document.createElement('iframe');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    // Named for a screen reader with aria-label, not title: a title on the frame is shown by the browser as a tip wherever the pointer rests in the app.
    iframe.setAttribute('aria-label', 'The app');
    frame.iframe = iframe;
    frame.sheet = undefined;
    frame.box.replaceChildren(iframe, waiting);
  }

  function setState(name: 'loading' | 'ready' | 'failed' | 'said'): void {
    root.setAttribute('data-state', name);
  }

  function say(text: string): void {
    said.textContent = text;
    if (saidTimer !== undefined) clearTimeout(saidTimer);
    saidTimer = setTimeout(() => {
      said.textContent = '';
    }, 6000);
  }

  /** A plain sentence in place of the app. */
  function tell(text: string): void {
    frame.box.hidden = true;
    message.hidden = false;
    message.textContent = text;
    setState('said');
  }

  function named(title: string): void {
    root.setAttribute('aria-label', title);
    frame.iframe.setAttribute('aria-label', `${title}, the app`);
  }

  async function stop(): Promise<void> {
    const r = running;
    running = undefined;
    if (r !== undefined) await r.dispose();
  }

  function serial(task: () => Promise<void>): Promise<void> {
    const next = queue.then(task, task);
    queue = next.catch(() => undefined);
    return next;
  }

  /** Ends a start still opening (asking its permission sheet, say) at once, so that what comes next does not wait for its answer. */
  function leaveStart(): void {
    starting?.abort();
    starting = undefined;
  }

  function show(): Promise<void> {
    const mine = ++generation;
    leaveStart();
    return serial(async () => {
      if (mine !== generation) return;
      await stop();
      const name = (element.getAttribute('example') ?? '').trim();
      const view = element.getAttribute('view');
      root.removeAttribute('data-view');
      if (name === '') {
        named('An app');
        tell('No sample is named: the attribute example names the one to show, such as example="component-gallery".');
        return;
      }
      if (!SAMPLE_NAME.test(name)) {
        named('An app');
        tell(`There is no sample named ${quoted(name)} here.`);
        return;
      }
      const listed = SAMPLES.find((x) => x.name === name);
      named(listed?.title ?? name);
      message.hidden = true;
      frame.box.hidden = false;
      waiting.hidden = false;
      setState('loading');
      if (loaded?.name !== name) {
        loaded = undefined;
        const response = await fetch(here(`examples/${encodeURIComponent(name)}.json`), { credentials: 'same-origin' }).catch(() => undefined);
        if (mine !== generation) return;
        if (response?.status === 404) {
          named('An app');
          tell(`There is no sample named ${quoted(name)} here.`);
          return;
        }
        if (response === undefined || !response.ok) {
          tell(`The sample ${quoted(name)} could not be loaded${response === undefined ? '' : ` (${response.status})`}. Loading the page again may help.`);
          return;
        }
        const m = await engine;
        loaded = await m.loadSample(name, response.json() as Promise<unknown>);
        if (mine !== generation) return;
      }
      const m = await engine;
      const sample = loaded;
      const title = m.shownName(sample.definition) ?? listed?.title ?? name;
      named(title);
      if (view !== null) {
        const opens = viewOf(sample.definition, view);
        if (opens === 'missing') {
          tell(`${title} has no view named ${quoted(view)}.`);
          return;
        }
        if (opens === 'needs-input') {
          tell(`The view ${quoted(view)} of ${title} needs input to open, so it cannot be opened on its own.`);
          return;
        }
      }
      const checked = m.checkDocument(sample.definition, sample);
      if (!checked.ok || checked.linked === undefined) {
        tell(`The sample ${title} does not pass the check, so it cannot run here.`);
        return;
      }
      // Permissions answered are kept while the element shows the same sample; another sample starts with none.
      if (memory?.name !== name) memory = { name, memory: m.freshMemory() };
      const people: readonly SamplePerson[] = listed?.people ?? DEFAULT_PEOPLE;
      const doc = await windowDocument(frame, mode());
      if (mine !== generation) return;
      // The window is uncovered before the app opens: the permission sheet, when the app asks, is in it.
      waiting.hidden = true;
      const leave = new AbortController();
      starting = leave;
      let started: Running;
      try {
        started = await m.run({
          frames: [{ document: doc, person: people[0] as SamplePerson }],
          definition: sample.definition,
          linked: checked.linked,
          sample,
          mode: mode(),
          ...(view === null ? {} : { start: view }),
          memory: memory.memory,
          people: [...people],
          onHeld: (what, detail) => say(heldWords(what, detail)),
          onSurface: (s) => root.setAttribute('data-view', s.views[s.views.length - 1]?.view ?? ''),
          onCodeRun: () => root.setAttribute('data-code-runs', String(++codeRuns)),
          embedded: true,
          signal: leave.signal,
        });
      } catch (err) {
        // A start left for another (the attribute changed, the element left the page) is ended by the engine, its question unanswered.
        if (leave.signal.aborted || err instanceof m.Superseded) return;
        throw err;
      } finally {
        if (starting === leave) starting = undefined;
      }
      if (mine !== generation) {
        await started.dispose();
        return;
      }
      running = started;
      runs++;
      root.setAttribute('data-runs', String(runs));
      setState(running.opened[0]?.app === undefined ? 'failed' : 'ready');
    }).catch((err: unknown) => {
      if (mine !== generation) return;
      tell(`The app could not run here: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
      setState('failed');
    });
  }

  /** For a check of the page: how many apps are open in the page. */
  (element as HTMLElement & { oadPlayground?: unknown }).oadPlayground = { liveApps: async () => (await engine).liveApps() };

  return {
    connect() {
      newFrame();
      void show();
    },
    disconnect() {
      generation++;
      leaveStart();
      void serial(() => stop());
    },
    update() {
      void show();
    },
  };
}
