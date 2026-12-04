/**
 * The part of the screen that runs the app: the runtime, the presenter and
 * the painter in the page, with nothing behind them.
 *
 * The app runs on the memory host (`memory-host.ts`), as a look runs: one
 * person, the owner of the instance (`OWNER` below), who holds every role
 * the app declares; services answered from the sample document, and every
 * other operation that would reach a network or a service failing as
 * unreachable; every permission request allowed; the person's own steps
 * answered as cancelled; code modules refused. Its clock is the page's time.
 *
 * The page is drawn with the browser version's shell, presenter and painter,
 * unchanged, through a session in the page (`createSession`) handed to
 * `createShell`: the shell shows neither App info nor, for an app without
 * main sections, a frame bar, and images of the app's files are `data:`
 * addresses. What the page says in its own words goes to `say`, never into
 * the app's region. Nothing here talks to anything outside the page.
 */
import { MAX_INCLUDED_CEILING, MemoryRegistry, appLanguages, check, fixedText, languageSetting, withoutAssetData } from '@openappdefinition/core';
import type { Definition, Diagnostic } from '@openappdefinition/core';
import type { InteractionHost, SampleDocument } from '@openappdefinition/providers';
import type { App, CodeRunner, Principal } from '@openappdefinition/runtime';
import { createSession, surfaceForm } from '@openappdefinition/view';
import type { ResolvedSurface, SessionResult, ViewSession } from '@openappdefinition/view';
import { createShell, fileAccessFor, sectionsOf, webControls } from '@openappdefinition/web';
import type { Shell } from '@openappdefinition/web';
import coreCatalog from '../../../../catalogs/core/core.oadcatalog.json' with { type: 'json' };
import defaultDesign from '../../../../catalogs/core/default.oaddesign.json' with { type: 'json' };
import { clean } from '../look-clean-text.ts';
import { memoryHost, refusingCodeRunner } from '../memory-host.ts';
import type { MemoryHost } from '../memory-host.ts';
import type { RunningApp, ScreenData, ScreenLine, StartApp, StartOptions } from './types.ts';
import { BEYOND_LINE, MAX_NAME, quoted } from './words.ts';
import { personLanguages } from './person-languages.ts';

/** The one person of the screen, as the reference host and a look name the owner by default. Holding no named roles, the owner holds every role the app declares. */
export const OWNER: Principal = Object.freeze({ id: 'local-user', kind: 'person', name: 'You', roles: [], onBehalfOf: null }) as Principal;

/** Timers fired in one turn of the page, at most; the rest fire in the next turns, so that many due timers cannot freeze the page. */
export const TIMERS_PER_TURN = 64;

/** Lines said through `say` in any one second, at most; more are dropped. */
export const LINES_PER_SECOND = 3;

/**
 * Included definitions the page takes from its data, at most: as many as an
 * app may include at the largest setting `maxIncluded`, since the tool server
 * holds an app to its own setting before it sends one. A list longer than
 * that, or one that holds anything but objects, is not taken.
 */
export const MAX_INCLUDED = MAX_INCLUDED_CEILING;

/** Problems named when a definition does not pass its checks, at most. */
export const PROBLEMS_SHOWN = 3;

/** How often the app's `now` moves while it runs and nothing else falls due, in ms. */
const TICK_MS = 1000;

/** Whether the page has said that a code module was called. Once in the life of the page. */
let codeSaid = false;

/** The page's own time zone and locale, read defensively. */
function pageTimeZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' && zone !== '' ? zone : 'UTC';
  } catch {
    return 'UTC';
  }
}

function pageLocale(): string {
  try {
    const language = (globalThis as { navigator?: { language?: unknown } }).navigator?.language;
    return typeof language === 'string' && language !== '' ? language : 'en-US';
  } catch {
    return 'en-US';
  }
}

function isoNow(ms: number): string {
  return new Date(ms).toISOString();
}

/** Calls `say` for the page, never more than `LINES_PER_SECOND` lines in a second, and never letting it throw. Returns false when the line was dropped. */
export function boundedSay(say: StartOptions['say']): (line: ScreenLine) => boolean {
  const recent: number[] = [];
  return (line) => {
    if (typeof say !== 'function') return true;
    const at = Date.now();
    while (recent.length > 0 && at - recent[0]! >= 1000) recent.shift();
    if (recent.length >= LINES_PER_SECOND) return false;
    recent.push(at);
    try {
      say(line);
    } catch {
      // What the page says is its caller's business; a failure there changes nothing here.
    }
    return true;
  };
}

/** What a check says when a document a definition names under `uses` is not among those the page holds. */
const NOT_HELD = new Set(['uses.catalogNotFound', 'uses.definitionNotFound', 'uses.designNotFound']);

/**
 * Whether the page cannot show the app because it names a document the page
 * does not hold: every error of the check is such a document not found (and
 * there is one), or the check passed but the design system was not found, so
 * that the app would be drawn in another look than its own.
 */
export function needsMore(list: readonly Diagnostic[]): boolean {
  const errors = list.filter((d) => d.severity === 'error');
  if (errors.length > 0) return errors.every((d) => NOT_HELD.has(d.code));
  return list.some((d) => d.code === 'uses.designNotFound');
}

/** The first few problems of a failed check, each quoted and cut (a check's words can hold the app's own), for one line of the page. */
function problems(list: readonly Diagnostic[]): string {
  const errors = list.filter((d) => d.severity === 'error');
  const shown = errors.slice(0, PROBLEMS_SHOWN).map((d) => {
    const at = typeof d.pointer === 'string' && d.pointer !== '' ? `${d.pointer}: ` : '';
    return quoted(`${at}${typeof d.message === 'string' ? d.message : ''}`);
  });
  const more = errors.length > shown.length ? ` (and ${errors.length - shown.length} more)` : '';
  return shown.length === 0 ? '' : ` Its first problems: ${shown.join('; ')}${more}.`;
}

/** The sentence for an app that did not open: its name and the reason, each quoted and cut. */
function didNotOpen(name: string, reason: unknown): string {
  return `${quoted(name, MAX_NAME)} did not open. The reason given: ${quoted(reason)}.`;
}

/**
 * Drives the memory host's clock from the page's time. A timer falls due
 * when it is due: the page sets one timer of its own for the earliest, and
 * sets it again whenever the app sets an earlier one. `now` moves once a
 * second besides. Each turn fires at most `TIMERS_PER_TURN` timers, in the
 * order they fall due, and leaves the rest for the next turn. While paused,
 * nothing moves; running again moves the clock to the present.
 */
export class PageTime {
  private wake: ReturnType<typeof setTimeout> | undefined;
  private wakeAt = Infinity;
  private tick: ReturnType<typeof setInterval> | undefined;
  private paused = false;
  private stopped = false;
  private readonly unlisten: () => void;
  private readonly memory: Pick<MemoryHost, 'clock'>;

  constructor(memory: Pick<MemoryHost, 'clock'>) {
    this.memory = memory;
    this.unlisten = memory.clock.listen((due) => {
      if (due < this.wakeAt) this.plan();
    });
  }

  start(): void {
    if (this.stopped) return;
    this.tick ??= setInterval(() => this.step(), TICK_MS);
    this.step();
  }

  setPaused(paused: boolean): void {
    if (this.stopped || paused === this.paused) return;
    this.paused = paused;
    if (paused) this.clear();
    else this.start();
  }

  stop(): void {
    this.stopped = true;
    this.clear();
    this.unlisten();
  }

  private clear(): void {
    if (this.tick !== undefined) clearInterval(this.tick);
    this.tick = undefined;
    if (this.wake !== undefined) clearTimeout(this.wake);
    this.wake = undefined;
    this.wakeAt = Infinity;
  }

  /** Sets the page's timer for the earliest thing that falls due. */
  private plan(): void {
    if (this.stopped || this.paused) return;
    const next = this.memory.clock.nextThing();
    if (this.wake !== undefined) clearTimeout(this.wake);
    this.wake = undefined;
    this.wakeAt = Infinity;
    if (next === undefined) return;
    this.wakeAt = next;
    this.wake = setTimeout(() => {
      this.wake = undefined;
      this.wakeAt = Infinity;
      this.step();
    }, Math.max(0, next - Date.now()));
  }

  /** Moves the clock to the present, firing what fell due on the way, a bounded number in this turn. */
  step(): void {
    if (this.stopped || this.paused) return;
    const clock = this.memory.clock;
    const target = Date.now();
    let fired = 0;
    while (fired < TIMERS_PER_TURN) {
      const next = clock.nextThing();
      if (next === undefined || next > target) break;
      clock.moveTo(next);
      const n = clock.fireDue(TIMERS_PER_TURN - fired);
      fired += n;
      if (n === 0) break;
    }
    const more = clock.nextThing();
    if (fired >= TIMERS_PER_TURN && more !== undefined && more <= target) {
      // More fell due than one turn fires: the clock stays where it is, so the rest fire in order, in the next turn.
      if (this.wake !== undefined) clearTimeout(this.wake);
      this.wakeAt = clock.time;
      this.wake = setTimeout(() => {
        this.wake = undefined;
        this.wakeAt = Infinity;
        this.step();
      }, 0);
      return;
    }
    clock.moveTo(target);
    this.plan();
  }
}

/** An address on the internet: http or https, or one relative to the scheme (`//host/...`). Leading spaces and slashes are taken as part of it, so no spelling slips past. */
const INTERNET = /^[\s/\\]*https?:|^\s*[/\\]{2}/i;

const REFUSED = Object.freeze({ allowed: false, code: 'egress.denied', record: '' });

/**
 * The app as the page's session sees it: the same app, except that it may
 * load nothing from the internet. Every http or https address a view would
 * load (an image's source, an image on a canvas) is refused before the
 * runtime is asked, as if the app were offline, and its control shows its
 * alternative. `refused` is called at a refusal until it returns anything
 * but false, so that the page says it once. A reference the host
 * issued (a file of the app) is decided by the app as before. The app's
 * parts are seen the same way. Everything else is the app itself, with its
 * methods bound to it.
 */
export function withoutInternet(app: App, refused: () => boolean | void): App {
  const seen = new WeakMap<object, unknown>();
  let said = false;
  const egress = (target: App) => (url: string): ReturnType<App['egress']> => {
    if (typeof url !== 'string' || INTERNET.test(url)) {
      if (!said) {
        try {
          said = refused() !== false;
        } catch {
          // What the page says is its own business; the address stays refused.
          said = true;
        }
      }
      return REFUSED;
    }
    return target.egress(url);
  };
  // The record of parts is fixed when the app loads, and may be frozen, which a proxy could not answer for with other values: it is seen as a frozen record of its own.
  const parts = (record: Record<string, App>): Record<string, App> => {
    const known = seen.get(record);
    if (known !== undefined) return known as Record<string, App>;
    const made: Record<string, App> = {};
    for (const key of Object.keys(record)) {
      const v = record[key] as unknown;
      made[key] = (v !== null && typeof v === 'object' ? wrap(v as App) : v) as App;
    }
    Object.freeze(made);
    seen.set(record, made);
    return made;
  };
  const wrap = (target: App): App => {
    const known = seen.get(target);
    if (known !== undefined) return known as App;
    const bound = new Map<PropertyKey, unknown>();
    const made = new Proxy(target, {
      get(t, key) {
        if (key === 'egress') {
          if (!bound.has(key)) bound.set(key, egress(t));
          return bound.get(key);
        }
        const v = Reflect.get(t, key, t) as unknown;
        if (key === 'parts' && v !== null && typeof v === 'object') return parts(v as Record<string, App>);
        if (typeof v !== 'function') return v;
        if (!bound.has(key)) bound.set(key, (v as (...a: unknown[]) => unknown).bind(t));
        return bound.get(key);
      },
      set: () => false,
      defineProperty: () => false,
      deleteProperty: () => false,
    });
    seen.set(target, made);
    return made;
  };
  return wrap(app);
}

/** Whether an element would take the browser somewhere when pressed: a link or an image map's area with an address, or anything naming a form's address. */
function leads(node: unknown): boolean {
  const el = node as { nodeType?: unknown; localName?: unknown; hasAttribute?: (name: string) => boolean } | null;
  if (el === null || typeof el !== 'object' || el.nodeType !== 1 || typeof el.hasAttribute !== 'function') return false;
  if ((el.localName === 'a' || el.localName === 'area') && el.hasAttribute('href')) return true;
  return el.hasAttribute('formaction') || el.hasAttribute('action') || el.hasAttribute('xlink:href');
}

/**
 * A second guard behind the painter's held links: in the capture phase, on
 * `root`, a press (any button, any modifier key, or the keyboard's own click)
 * on or inside anything that holds an address does nothing but call
 * `pressed`. Returns the function that removes the guard.
 */
export function holdPresses(root: Element, pressed: () => void): () => void {
  const guard = (event: Event): void => {
    let path: readonly EventTarget[];
    try {
      path = event.composedPath();
    } catch {
      path = [];
    }
    if (path.length === 0 && event.target !== null) path = [event.target];
    for (const node of path) {
      if (node === root) break;
      if (!leads(node)) continue;
      event.preventDefault();
      event.stopImmediatePropagation();
      try {
        pressed();
      } catch {
        // The press is stopped whatever the page does with it.
      }
      return;
    }
  };
  root.addEventListener('click', guard, true);
  root.addEventListener('auxclick', guard, true);
  return () => {
    root.removeEventListener('click', guard, true);
    root.removeEventListener('auxclick', guard, true);
  };
}

const ENDED: SessionResult = { ok: false, error: { code: 'session.ended', message: 'The app was stopped.' } };

/** The session as the painter sees it, which can be cut: after `cut` it draws nothing new and passes nothing on. */
function cuttable(inner: ViewSession): ViewSession & { cut(): void } {
  let cut = false;
  const pass = (run: () => Promise<SessionResult>): Promise<SessionResult> => (cut ? Promise.resolve(ENDED) : run());
  return {
    current: () => inner.current(),
    subscribe(listener: (surface: ResolvedSurface) => void) {
      return inner.subscribe((surface) => {
        if (!cut) listener(surface);
      });
    },
    event: (key, name, payload) => pass(() => inner.event(key, name, payload)),
    input: (key, prop, value) => pass(() => inner.input(key, prop, value)),
    back: () => pass(() => inner.back()),
    chooseSection: (key) => pass(() => inner.chooseSection(key)),
    answer: (question, yes) => pass(() => inner.answer(question, yes)),
    setShown: (count) => pass(() => inner.setShown(count)),
    setMode: (mode) => pass(() => inner.setMode(mode)),
    dispose: () => inner.dispose(),
    cut() {
      cut = true;
    },
  };
}

/** A running app that did not open. */
function closed(name: string, sampled: boolean, shell: Shell | undefined, stopped: () => void = () => {}): RunningApp {
  let done = false;
  return {
    open: false,
    name,
    sampled,
    setMode(mode) {
      if (!done && (mode === 'light' || mode === 'dark')) shell?.root.setMode(mode);
    },
    setPaused() {},
    setLanguages() {},
    async stop() {
      if (done) return;
      done = true;
      stopped();
      shell?.root.holdApp(true);
    },
  };
}

/** The app's name and icon; the name as a person reads it in `language` (`=t('key')` gives the key's text), or in the default language for `null`. */
function nameOf(definition: unknown, language: string | null): { name: string; icon: string | null } {
  const meta = (definition as { meta?: { name?: unknown; icon?: unknown } } | null)?.meta;
  const name = typeof meta?.name === 'string' ? clean(shownText(definition, meta.name, language), 120).trim() : '';
  return { name: name === '' ? 'App' : name, icon: typeof meta?.icon === 'string' ? clean(meta.icon, 60) : null };
}

/** A fixed text of the definition as a reader of `language` reads it; never throws. */
function shownText(definition: unknown, value: string, language: string | null): string {
  try {
    return fixedText(definition as Definition, value, language);
  } catch {
    return value;
  }
}

/** Whether a definition carries its texts in languages of its own (`localization`). */
function carriesLanguages(definition: unknown): boolean {
  const l = (definition as { localization?: unknown } | null)?.localization;
  return l !== null && typeof l === 'object' && !Array.isArray(l);
}

/** The app's own language tags in the order of its table; none when they cannot be read. */
function appLanguagesOf(definition: unknown): string[] {
  try {
    return appLanguages(definition as Definition).slice(0, 64);
  } catch {
    return [];
  }
}

/** What the shell keeps the person's choice of language under: the definition's id, else the app's name in the drafts folder. */
function appKeyOf(definition: unknown, data: ScreenData): string {
  const id = (definition as { id?: unknown } | null)?.id;
  return typeof id === 'string' && id !== '' ? id : String((data as { app?: unknown } | null)?.app ?? 'app');
}

/** The language the app is shown in for `person` who chose `choice`, before it opens: null for an app that declares none. */
function shownLanguageOf(definition: unknown, person: readonly string[], choice: string | null = null): { language: string | null; direction: 'ltr' | 'rtl' } {
  try {
    const shown = languageSetting(definition as Definition, person, choice);
    return { language: shown.language, direction: shown.direction };
  } catch {
    return { language: null, direction: 'ltr' };
  }
}

/** Starts the app that `data` holds in `root`. Never throws: an app that cannot open is said so in `root`. */
export const startApp: StartApp = async (root: Element, data: ScreenData, options: StartOptions = {}): Promise<RunningApp> => {
  // The definitions are loaded without the data of their assets: their pictures come by digest, from `options.pictures`.
  const definition = withoutAssetData((data as { definition?: unknown } | null)?.definition);
  const sample = (data as { sample?: unknown } | null)?.sample;
  const sampled = sample !== null && typeof sample === 'object' && !Array.isArray(sample);
  const say = boundedSay(options.say);
  const timeZone = typeof options.timeZone === 'string' && options.timeZone !== '' ? options.timeZone : pageTimeZone();
  const locale = typeof options.locale === 'string' && options.locale !== '' ? options.locale : pageLocale();
  // The person's languages: the host's locale, then the page's own. The app's frame is drawn in the language they choose from the first moment.
  let languages = Array.isArray(options.languages) ? [...options.languages] : personLanguages(options.locale);
  let told = shownLanguageOf(definition, languages);
  const { name, icon } = nameOf(definition, told.language);
  // An app that carries languages of its own: the person may choose one, which the shell keeps under the app's id (its
  // name may read differently in each language) and gives the session through `choice`, set once the session is open.
  const localized = carriesLanguages(definition);
  let choice: (language: string | null) => void = () => {};

  let shell: Shell;
  try {
    shell = createShell(root, {
      ...(localized
        ? {
            appKey: appKeyOf(definition, data),
            // The chat frame offers the choice in its own strip, in either mode: the shell draws no control of its own.
            languageControl: false,
            onLanguage: (language: string | null) => choice(language),
          }
        : {}),
      app: { name, icon },
      sections: sectionsOf(definition),
      // Drawn in its form from the start, so that nothing moves when the app arrives.
      form: surfaceForm(definition),
      // The page's region is the frame's; dialogs stay inside it.
      dialogs: 'contained',
      // The frame's window gains the focus at the press made in it: a mouse that was already inside counts from when it came in.
      countFromPointerEntry: true,
      appInfo: false,
      bar: 'sections',
      ...(options.mode === 'light' || options.mode === 'dark' ? { mode: options.mode } : {}),
    });
  } catch {
    return closed(name, sampled, undefined);
  }
  options.rooted?.(shell.root);
  // The choice the person made for this app on this device; where the page may keep nothing, the choice holds while the frame is open.
  let chosen: string | null = localized ? shell.keptLanguage() : null;
  if (chosen !== null) {
    told = shownLanguageOf(definition, languages, chosen);
    shell.setIdentity({ name: nameOf(definition, told.language).name });
  }
  // An app that declares its language turns its frame with it from the first moment; one that declares none follows the page, as before.
  if (told.language !== null) shell.setIdentity({}, { language: told.language, direction: told.direction });

  let memory: MemoryHost | undefined;
  let app: App | undefined;
  try {
    // The registry: the core catalog, the default design system and the definitions the app includes as parts, which travel with it, and nothing else.
    const registry = new MemoryRegistry();
    registry.tryAdd(coreCatalog);
    registry.tryAdd(defaultDesign);
    const included = (data as { included?: unknown } | null)?.included;
    if (Array.isArray(included) && included.length <= MAX_INCLUDED && included.every((d) => d !== null && typeof d === 'object' && !Array.isArray(d) && typeof (d as { oad?: unknown }).oad === 'string')) {
      for (const d of included) registry.tryAdd(withoutAssetData(d));
    }
    const checked = check(definition, registry);
    if (needsMore(checked.diagnostics)) {
      // The page holds only the built-in documents; the app itself finds the rest where it runs.
      shell.showClosed(BEYOND_LINE);
      return closed(name, sampled, shell);
    }
    if (!checked.ok || checked.linked === undefined) {
      shell.showClosed(`${quoted(name, MAX_NAME)} did not open: it does not pass its checks.${problems(checked.diagnostics)}`);
      return closed(name, sampled, shell);
    }
    const linked = checked.linked;

    // The first call of a code module in the life of the page is said once; every call is refused.
    const refusing = refusingCodeRunner();
    const codeRunner: CodeRunner = {
      run(module, input, limits) {
        if (!codeSaid) {
          codeSaid = true;
          say({ kind: 'code' });
        }
        return refusing.run(module, input, limits);
      },
    };
    // A step that needs the person is said each time, and answered as cancelled.
    const steps: InteractionHost = {
      ask(request) {
        const kind = (request as { interaction?: { kind?: unknown } } | null)?.interaction?.kind;
        if (typeof kind === 'string') say({ kind: 'step', step: clean(kind, 40) });
        return { done: false };
      },
    };
    const host = memoryHost(
      { linked, registry, sample: sampled ? (sample as SampleDocument) : undefined, people: [{ id: OWNER.id, name: OWNER.name!, roles: undefined, owner: true }] },
      { now: isoNow(Date.now()), decline: new Set(), askOptional: 'later', codeRunner, interactions: steps, env: { timeZone, locale, hostName: 'oad-screen', languages, ...(chosen === null ? {} : { language: chosen }) } },
    );
    memory = host;
    // A notification the app sends reaches nobody; the page says it, cleaned and cut as a look's notes cut it.
    host.providers.reference.notify?.onNotification((n) => {
      const body = typeof n.body === 'string' && n.body !== '' ? clean(n.body, 200) : undefined;
      say({ kind: 'notification', title: clean(n.title, 200), ...(body === undefined ? {} : { body }) });
    });

    const loaded = await host.host.load(linked.definition as Definition, { principal: OWNER, instance: 'screen', device: 'browser' });
    if (!loaded.ok) {
      host.dispose();
      shell.showClosed(didNotOpen(name, loaded.error.message));
      return closed(name, sampled, shell);
    }
    app = loaded.app;
    await app.open('visual');
    const opened = app;
    const files = host.providers.files;
    // The view loads nothing from the internet: an image with an address shows its alternative, and the page says why once.
    const session = cuttable(
      createSession(withoutInternet(opened, () => say({ kind: 'pictures' })), {
        controls: webControls,
        registry,
        acceptFiles: (refs) => Array.isArray(refs) && refs.every((r) => files.owns(r as never, opened.ref)),
      }),
    );
    const access = fileAccessFor(files, opened, { addresses: 'data', ...(options.pictures === undefined ? {} : { assetSource: options.pictures }) });
    const time = new PageTime(host);
    // A link that leaves the app is drawn so that it cannot be followed; a press says so in the page's own words.
    const link = (): void => {
      say({ kind: 'link' });
    };
    // It stays for the life of the region, after the app stops too, since what was drawn stays.
    holdPresses(root, link);
    // The frame's name and direction in the language the session shows. From its first surface on, the painter follows
    // the session: for the direction, and for the locale of its own figures, which then agree with the app's expressions.
    const shown = opened.language();
    if (shown.language !== null) shell.setIdentity({ name: nameOf(definition, shown.language).name }, { language: shown.language, direction: shown.direction });
    shell.connect(session, undefined, { files: access, locale, timeZone, holdLinks: link });
    time.start();

    let stopped = false;
    opened.onEnd(() => time.stop());
    let shownName = nameOf(definition, shown.language).name;
    const appTags = localized ? appLanguagesOf(definition) : [];
    /** Tells the frame what its language entry shows, from the session as it is now. */
    const tell = (): void => {
      if (stopped || options.languagesShown === undefined) return;
      const now = opened.language().language;
      options.languagesShown(appTags.length > 1 && now !== null ? { languages: appTags, shown: now, chosen } : undefined);
    };
    /** Once a change of the person's languages or choice has gone through: the frame's name, and the entry, in the language the session shows. */
    const follow = (): void => {
      const rename = (): void => {
        if (stopped) return;
        shownName = nameOf(definition, opened.language().language).name;
        shell.setIdentity({ name: shownName });
        tell();
      };
      rename();
      opened.settled().then(rename, () => {});
    };
    choice = (language) => {
      if (stopped) return;
      chosen = language;
      opened.setEnvironment({ language });
      follow();
    };
    tell();
    return {
      open: true,
      get name() {
        return shownName;
      },
      sampled,
      setMode(mode) {
        if (!stopped && (mode === 'light' || mode === 'dark')) shell.root.setMode(mode);
      },
      setPaused(paused) {
        if (!stopped) time.setPaused(paused === true);
      },
      setLanguages(next) {
        if (stopped || !Array.isArray(next)) return;
        const list = next.filter((l): l is string => typeof l === 'string' && l !== '').slice(0, 64);
        if (list.length === languages.length && list.every((l, i) => l === languages[i])) return;
        languages = list;
        opened.setEnvironment({ languages: list });
        // The name the frame shows follows the language the session shows once the change has gone through.
        follow();
      },
      choose(language) {
        if (stopped || !localized) return;
        // The shell keeps the choice where the page may keep it and gives it back through `choice`; the frame holds it meanwhile.
        shell.setLanguage(language);
      },
      async stop() {
        if (stopped) return;
        stopped = true;
        // The region keeps what it shows and takes no more input; nothing of the app runs after this.
        session.cut();
        shell.root.holdApp(true);
        time.stop();
        host.clock.stop();
        try {
          await session.dispose();
        } catch {
          // Ending is best effort; the clock and the session are stopped whatever happens.
        }
        try {
          await opened.dispose();
        } catch {
          // As above.
        }
        host.dispose();
        access.dispose();
      },
    };
  } catch (e) {
    try {
      await app?.dispose();
    } catch {
      // Nothing more can be done for an app that failed to start.
    }
    memory?.dispose();
    shell.showClosed(didNotOpen(name, e instanceof Error ? e.message : String(e)));
    return closed(name, sampled, shell);
  }
};
