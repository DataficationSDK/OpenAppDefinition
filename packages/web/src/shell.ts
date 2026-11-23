/**
 * The shell: the whole window an app runs in. The app owns it: its icon and
 * name, its own main sections (a sidebar on a wide window, a compact bar on
 * a narrow one), its views, and a panel beside a view for what was opened
 * from it. The host keeps one button, App info, and draws everything of its
 * own (the App info panel, the permission sheet, a request asked later, a
 * confirmation an agent asks for, the person's own steps such as choosing a
 * file, and the notice that the app is no longer available) in the host
 * layer, which the app cannot draw over.
 *
 * Two ways in: `createShell` for any `ViewSession` (a session in the page,
 * or one connected to a host process with `connectSession`), and
 * `mountLocalApp` for a runtime in the page, which loads the app on a
 * `Host` and wires everything itself.
 */
import { explain } from '@openappdefinition/inspect';
import type { AuditEntry } from '@openappdefinition/grants';
import type { FileRef, FileStore, InteractionHost, InteractionRequest, InteractionResult } from '@openappdefinition/providers';
import type { App, ApprovalContext, ApprovalRequest, Approver, Decision, Host, LoadOptions, LoadResult } from '@openappdefinition/runtime';
import { connectSession, createSession } from '@openappdefinition/view';
import type { LocalSession, Question, ResolvedSurface, Section, SessionOptions, ViewSession, ViewTransport } from '@openappdefinition/view';
import type { Registry } from '@openappdefinition/core';
import { clean, elements, setAttr } from './dom.ts';
import { applyTokens } from './theme.ts';
import { createApprover } from './approver.ts';
import type { WebApprover } from './approver.ts';
import { createConfirm } from './confirm.ts';
import { iconElement } from './controls/icons.ts';
import { webControls } from './controls/index.ts';
import { infoPanel, permissionTitle } from './info.ts';
import type { AppInfoSource, InfoPart, PermissionEntry, PersonEntry } from './info.ts';
import { createInteractionHost, hostLine } from './interactions.ts';
import { mount } from './paint/mount.ts';
import { installFonts } from './paint/fonts.ts';
import type { FileAccess, FileRefLike, MountOptions, Mounted, SimplifiedPart } from './paint/types.ts';
import { ACTIVATION_DELAY_MS, createHostRoot } from './root.ts';
import type { AnchorRect, HostRoot, HostRootOptions } from './root.ts';
import { endedWords, quotedName, splitContract, titleCase } from './words.ts';

/** The app's own name and semantic icon, for the shell and for the page's title and icon. */
export interface AppIdentity {
  name: string;
  /** A semantic icon name (`meta.icon`), or `null`. */
  icon: string | null;
}

export interface ShellOptions extends Omit<HostRootOptions, 'label'> {
  /** The app's name and icon, until a connected app says otherwise. */
  app?: Partial<AppIdentity>;
  /** Adds the developer part to App info: the resolution report and the raw records. Default false. */
  developer?: boolean;
  /** How long after a host dialog, sheet or in-place confirmation appears its approving button ignores activation. Default 500 ms. */
  activationDelayMs?: number;
  /** Options for drawing the app's views (files, locale, renderers, assets and so on). */
  paint?: MountOptions;
  /** Called when the app's name or icon changes, so a host can set the page's title and icon. */
  onIdentity?: (identity: AppIdentity) => void;
  /**
   * The app's main sections before its surface arrives (the definition's
   * `surfaces.visual.navigation`), so the frame is the frame the app will
   * have while the sheet is up and while it loads: the sidebar on a wide
   * window, the compact bar on a narrow one. `mountLocalApp` reads them from
   * the definition; a host of a remote app passes them. The surface's own
   * sections replace them once it is drawn.
   */
  sections?: readonly FrameSection[];
}

/** One of the app's main sections, as the frame draws it before the app's surface arrives. */
export interface FrameSection {
  view: string;
  label?: string | null;
  icon?: string | null;
}

/** The main sections a definition lists (`surfaces.visual.navigation`), for the frame before the app opens. */
export function sectionsOf(definition: unknown): FrameSection[] {
  const nav = (definition as { surfaces?: { visual?: { navigation?: unknown } } } | null)?.surfaces?.visual?.navigation;
  if (!Array.isArray(nav)) return [];
  const out: FrameSection[] = [];
  for (const item of nav.slice(0, 12)) {
    if (item === null || typeof item !== 'object' || typeof (item as { view?: unknown }).view !== 'string') continue;
    const { view, label, icon } = item as { view: string; label?: unknown; icon?: unknown };
    // A label written as an expression is only known once the app runs; until then the view's name stands in.
    out.push({ view, label: typeof label === 'string' && !label.startsWith('=') ? label : null, icon: typeof icon === 'string' ? icon : null });
  }
  return out;
}

export interface Shell {
  readonly root: HostRoot;
  /** The permission sheet, and the small prompt for a request asked when the person's own act first needs it. */
  readonly approver: WebApprover;
  /** The person's own steps (choosing files, saving, capturing, sharing), drawn in the host layer. */
  readonly interactions: InteractionHost;
  readonly identity: AppIdentity;
  setIdentity(app: Partial<AppIdentity>): void;
  /** Draws a session's surface in the shell, with what App info reads. */
  connect(session: ViewSession, info?: AppInfoSource, paint?: MountOptions): void;
  /** The app did not open, or stays closed: says so in the host's words. */
  showClosed(text: string): void;
  /** Whether the connection to the app's host is up. A slim banner shows only while it is lost. */
  setConnection(online: boolean): void;
  /** Opens App info at one of its parts. */
  openInfo(part?: InfoPart): void;
  /**
   * Shows that the session ended, with the reason (`endedWords`). The shell
   * calls it itself when the surface it draws ends (`surface.end.reason`);
   * a host calls it for a session that ended in a way the surface cannot
   * carry, such as a channel that closed for good. Nothing is sent after it,
   * and the app's region stays inert.
   */
  showEnded(reason?: string | null): void;
  /**
   * The app did not open because permissions it needs are turned off. Names
   * each (`title`, as the permission sheet words it) and offers one button
   * that turns them on and opens the app: `turnOn` is called with their keys
   * after a deliberate press, and must load again allowing them. Without
   * `turnOn`, it only says that they could not be turned on here.
   */
  showTurnedOff(needed: readonly TurnedOffPermission[], turnOn?: (keys: string[]) => void | Promise<void>): void;
  /** The control the person last pressed in the app, for anchoring a prompt next to it. */
  lastPressed(): Element | null;
  dispose(): void;
}

/** A permission the app needs that stands turned off, as the notice that the app did not open names it. */
export interface TurnedOffPermission {
  /** The request's key: part path and name joined with dots. */
  key: string;
  /** What it lets the app do, as the permission sheet titles it (`permissionTitle`). */
  title: string;
}

/** Creates the shell in `container`. */
export function createShell(container: Element, options: ShellOptions = {}): Shell {
  const root = createHostRoot(container, { ...options, label: 'App' });
  // The typefaces of the design, before anything is drawn: the sheet may come first.
  if (options.paint?.assets !== undefined) installFonts(root.document, options.paint.assets);
  const e = elements(root.document);
  const { h } = e;
  let identity: AppIdentity = { name: clean(options.app?.name ?? '', 120) || 'App', icon: typeof options.app?.icon === 'string' ? options.app.icon : null };
  const developer = options.developer === true;
  const delay = options.activationDelayMs;

  // The app's frame: its icon and name, its sections and the one host button; then the views.
  const icon = h('span', { class: 'oad-shell-icon', attrs: { 'aria-hidden': 'true' } });
  const name = h('span', { class: 'oad-shell-name', attrs: { dir: 'auto' } });
  const brand = h('div', { class: 'oad-shell-brand' }, icon, name);
  const sections = h('ul', { class: 'oad-shell-sections', attrs: { hidden: true } });
  const infoMark = h('span', { class: 'oad-shell-info-mark', attrs: { hidden: true } }, h('span', { class: 'oad-visually-hidden' }, ', with notes about this computer'));
  const infoButton = h('button', { class: 'oad-shell-info oad-hosted', attrs: { type: 'button', 'data-action': 'app-info', 'aria-haspopup': 'dialog' } }, iconElement(e, 'shield', undefined, true) ?? '', h('span', null, 'App info'), infoMark) as HTMLButtonElement;
  const nav = h('nav', { class: 'oad-shell-nav' }, brand, sections, infoButton);
  const main = h('div', { class: 'oad-shell-main' });
  const frame = h('div', { class: 'oad-shell', attrs: { 'data-nav': 'top', 'data-state': 'loading' } }, nav, main);
  root.app.appendChild(frame);
  // While the sheet is up and while the app loads, a quiet placeholder of a view in the frame the app will have.
  main.append(
    h(
      'div',
      { class: 'oad-shell-loading oad-hosted', attrs: { role: 'status', 'aria-busy': 'true' } },
      h('span', { class: 'oad-visually-hidden' }, 'Opening the app…'),
      h('span', { class: 'oad-skeleton oad-skeleton--title', attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'oad-skeleton oad-skeleton--line', attrs: { 'aria-hidden': 'true' } }),
      h('span', { class: 'oad-skeleton oad-skeleton--block', attrs: { 'aria-hidden': 'true' } }),
    ),
  );
  // Host notices: a slim banner while the connection is lost, and the notice that the app is no longer available.
  const banner = h('div', { class: 'oad-host-banner', attrs: { role: 'status', hidden: true } });
  const notice = h('div', { class: 'oad-host-notice', attrs: { hidden: true } });
  root.layer.append(banner, notice);

  let session: ViewSession | undefined;
  let info: AppInfoSource | undefined;
  let painted: Mounted | undefined;
  let unsubscribe: (() => void) | undefined;
  let simplified: readonly SimplifiedPart[] = [];
  let missing: string[] = [];
  let sectionKey = '';
  let disposed = false;
  let ended = false;
  let pressed: { el: Element; at: number } | undefined;
  const agentQuestions = new Map<string, AbortController>();

  const drawIdentity = (): void => {
    const glyph = iconElement(e, identity.icon ?? 'app') ?? iconElement(e, 'app', undefined, true);
    icon.replaceChildren(glyph ?? '');
    name.textContent = identity.name;
    // A long name is cut with an ellipsis in the frame; the whole of it is a hover away and in App info.
    name.setAttribute('title', identity.name);
    nav.setAttribute('aria-label', identity.name);
    try {
      options.onIdentity?.({ ...identity });
    } catch {
      // A failing callback changes nothing here.
    }
  };
  drawIdentity();

  // What the person last pressed in the app, so a request asked for it is shown next to it.
  const onPress = (event: Event): void => {
    if (event.type === 'keydown' && (event as KeyboardEvent).key !== 'Enter' && (event as KeyboardEvent).key !== ' ') return;
    const target = event.target as Element | null;
    if (target !== null && main.contains(target)) pressed = { el: target.closest('button, a, input, select, textarea, [role="row"], [tabindex]') ?? target, at: root.now() };
  };
  main.addEventListener('pointerdown', onPress, true);
  main.addEventListener('keydown', onPress, true);
  const lastPressed = (): Element | null => (pressed !== undefined && pressed.el.isConnected && root.now() - pressed.at < 120000 ? pressed.el : null);
  const anchorRect = (): AnchorRect | null => {
    const el = lastPressed();
    if (el === null) return null;
    try {
      const r = el.getBoundingClientRect();
      return { top: r.top, left: r.left, bottom: r.bottom, right: r.right };
    } catch {
      return null;
    }
  };

  const approver = createApprover(root, {
    describeApp: () => ({ name: identity.name, description: '' }),
    anchor: anchorRect,
    ...(delay === undefined ? {} : { activationDelayMs: delay }),
  });
  const interactions = createInteractionHost(root, { appName: identity.name, ...(delay === undefined ? {} : { activationDelayMs: delay }) });
  const askInteraction: InteractionHost = { ask: (request: InteractionRequest): Promise<InteractionResult> => Promise.resolve(interactions.ask({ ...request, app: { ...request.app, name: typeof request.app?.name === 'string' ? request.app.name : identity.name } })) };

  const drawSections = (list: readonly (Section | FrameSection)[] | null): void => {
    const offered = Array.isArray(list) ? list.filter((x) => x !== null && typeof x === 'object' && typeof x.view === 'string').slice(0, 12) : [];
    frame.setAttribute('data-nav', offered.length > 0 ? 'side' : 'top');
    setAttr(sections, 'hidden', offered.length === 0);
    const key = JSON.stringify(offered);
    if (key === sectionKey) return;
    sectionKey = key;
    sections.replaceChildren(
      ...offered.map((s) => {
        const current = (s as { current?: unknown }).current === true;
        const button = h('button', { class: 'oad-shell-section', attrs: { type: 'button', 'data-view': clean(s.view, 120), 'aria-current': current ? 'page' : null } }, iconElement(e, s.icon) ?? '', h('span', { attrs: { dir: 'auto' } }, clean(s.label, 80) || titleCase(s.view)));
        button.addEventListener('click', () => {
          if (session === undefined || ended || disposed) return;
          void session.chooseSection(s.view);
        });
        return h('li', null, button);
      }),
    );
    queueMicrotask(() => edges());
  };

  // The frame the app will have, before its surface arrives.
  drawSections(Array.isArray(options.sections) ? options.sections : null);

  // A bar of sections that scrolls sideways shows at its edges that there is more.
  const edges = (): void => {
    const max = sections.scrollWidth - sections.clientWidth;
    const at = Math.abs(sections.scrollLeft);
    setAttr(sections, 'data-more-end', max > 2 && at < max - 2);
    setAttr(sections, 'data-more-start', max > 2 && at > 2);
  };
  sections.addEventListener('scroll', edges, { passive: true });
  const win = root.document.defaultView;
  win?.addEventListener('resize', edges);

  /**
   * A confirmation an agent of this person asks for work it does elsewhere, or one about this person's own
   * work in another session of theirs that could not ask there: a dialog of the host that says who asks.
   */
  const drawAgentQuestions = (questions: Question[]): void => {
    const waiting = new Set<string>();
    for (const q of questions) {
      if ((q.kind !== 'agent' && q.kind !== 'person') || typeof q.id !== 'string') continue;
      waiting.add(q.id);
      if (agentQuestions.has(q.id)) continue;
      const controller = new AbortController();
      agentQuestions.set(q.id, controller);
      const ask = createConfirm(root, { appName: identity.name, signal: controller.signal, ...(delay === undefined ? {} : { activationDelayMs: delay }) });
      void ask({ action: q.action, part: Array.isArray(q.part) ? q.part : [], description: q.description, input: q.input, agent: q.kind === 'agent' ? q.agent : null, elsewhere: q.kind === 'person', message: q.message, ...(Array.isArray((q as { cut?: unknown }).cut) ? { cut: (q as { cut: { pointer: string; length: number }[] }).cut } : {}) }).then((yes) => {
        if (controller.signal.aborted || session === undefined) return;
        void session.answer(q.id, yes);
      });
    }
    for (const [id, controller] of agentQuestions) {
      if (!waiting.has(id)) {
        controller.abort();
        agentQuestions.delete(id);
      }
    }
  };

  const showEnded = (reason?: string | null): void => {
    if (ended || disposed) return;
    ended = true;
    frame.setAttribute('data-state', 'ended');
    // Inert from now on: a host dialog that opens and closes afterwards does not undo it.
    root.holdApp(true);
    for (const c of agentQuestions.values()) c.abort();
    agentQuestions.clear();
    notice.replaceChildren(
      hostLine(e, 'Shown by this computer'),
      h('h2', { class: 'oad-h3' }, `${quotedName(identity.name)} is no longer available to you`),
      h('p', null, `${endedWords(reason)} Nothing you do here is sent any more.`),
    );
    notice.hidden = false;
  };

  let designText = '';
  const onSurface = (s: ResolvedSurface): void => {
    if (disposed) return;
    // The app's own design styles its frame too: its navigation is the app's.
    const design = s.design !== null && typeof s.design === 'object' ? s.design : undefined;
    const text = JSON.stringify(design ?? null);
    if (text !== designText) {
      designText = text;
      applyTokens(frame, design?.tokens !== undefined && design.tokens !== null ? (design.tokens as never) : {});
      const mode = typeof design?.mode === 'string' ? design.mode : 'light';
      frame.setAttribute('data-mode', mode === 'dark' ? 'dark' : mode === 'light' ? 'light' : 'other');
    }
    drawSections(s.sections);
    drawAgentQuestions(Array.isArray(s.questions) ? s.questions : []);
    // While a question of this person's own event waits, choosing a section is refused anyway.
    setAttr(sections, 'inert', Array.isArray(s.questions) && s.questions.some((q) => q.kind === 'event'));
  };

  const updateMark = (): void => {
    const notes = simplified.length + missing.length;
    setAttr(infoMark, 'hidden', notes === 0);
    setAttr(infoButton, 'data-notes', notes > 0 ? String(notes) : null);
  };

  const refreshMissing = async (): Promise<void> => {
    if (info?.report === undefined) return;
    try {
      const report = await info.report();
      missing = (report?.items ?? [])
        .filter((i) => i.status === 'missing' && (i.kind === 'capability' || i.kind === 'control'))
        .slice(0, 20)
        .map((i) => `${titleCase(clean(i.name, 80))} is not available on this computer.`);
    } catch {
      missing = [];
    }
    updateMark();
  };

  let infoOpen: { dismiss(): void } | undefined;
  const openInfo = (part?: InfoPart): void => {
    if (disposed || infoOpen !== undefined) return;
    let firstPart = part;
    const handle = root.openDialog<null>({
      dismissValue: null,
      placement: 'anchor',
      anchor: () => {
        const r = infoButton.getBoundingClientRect();
        return { top: r.top, left: r.left, bottom: r.bottom, right: r.right };
      },
      build: (control) => {
        const panel = infoPanel(e, {
          source: info ?? {},
          appName: quotedName(identity.name, 120),
          you: session === undefined ? undefined : youOf(info),
          developer,
          simplified,
          missing,
          first: firstPart,
          close: () => control.done(null),
          // Turning on a request not answered yet: App info closes, the sheet is shown, and App info opens again afterwards.
          askFor: (key) => {
            const source = info;
            control.done(null);
            if (source?.setPermission === undefined) return;
            void handle.result
              .then(() => source.setPermission!(key, true))
              .catch(() => undefined)
              .then(() => {
                if (!disposed && info === source) openInfo('permissions');
              });
          },
          onPart: (p) => {
            firstPart = p;
            control.dialog.setAttribute('data-part', p);
          },
        });
        control.dialog.classList.add('oad-info-dialog');
        return { content: panel.content, labelledBy: panel.titleId, initialFocus: panel.heading };
      },
    });
    infoOpen = handle;
    setAttr(infoButton, 'aria-expanded', 'true');
    void handle.result.then(() => {
      infoOpen = undefined;
      setAttr(infoButton, 'aria-expanded', null);
    });
  };
  infoButton.addEventListener('click', () => openInfo());

  const showClosed = (text: string): void => {
    if (disposed) return;
    frame.setAttribute('data-state', 'closed');
    main.replaceChildren(h('div', { class: 'oad-shell-closed oad-hosted' }, hostLine(e, 'Shown by this computer'), h('p', { class: 'oad-shell-closed-text' }, clean(text, 600))));
  };

  const showTurnedOff = (needed: readonly TurnedOffPermission[], turnOn?: (keys: string[]) => void | Promise<void>): void => {
    if (disposed) return;
    const list = (Array.isArray(needed) ? needed : []).filter((n) => n !== null && typeof n === 'object' && typeof n.key === 'string').slice(0, 20);
    frame.setAttribute('data-state', 'closed');
    const app = quotedName(identity.name);
    const one = list.length === 1;
    const lead = turnOn === undefined
      ? `${app} did not open because ${one ? 'something it needs is' : 'things it needs are'} turned off, and ${one ? 'it' : 'they'} could not be turned on here:`
      : `${app} did not open because ${one ? 'something it needs is' : 'things it needs are'} turned off:`;
    const items = h('ul', { class: 'oad-lines oad-shell-closed-list' }, ...list.map((n) => h('li', { attrs: { dir: 'auto', 'data-permission': clean(n.key, 120) } }, clean(n.title, 200).trim() || titleCase(clean(n.key, 120)))));
    const box = h('div', { class: 'oad-shell-closed oad-hosted', attrs: { 'data-closed': 'turned-off' } }, hostLine(e, 'Shown by this computer'), h('p', { class: 'oad-shell-closed-text' }, lead), items);
    let keep: HTMLButtonElement | undefined;
    if (turnOn !== undefined && list.length > 0) {
      const keys = list.map((n) => n.key);
      // Turning a decline around is the person's own act in the host's interface: a deliberate press, after the delay.
      const on = h('button', { class: 'oad-btn oad-btn--primary', attrs: { type: 'button', 'data-action': 'turn-on' } }, one ? 'Turn it on and open' : 'Turn them on and open') as HTMLButtonElement;
      keep = h('button', { class: 'oad-btn', attrs: { type: 'button', 'data-action': 'keep-off' } }, one ? 'Keep it off' : 'Keep them off') as HTMLButtonElement;
      const shown = root.activation(() => on);
      let busy = false;
      on.addEventListener('click', () => {
        if (busy || disposed || shown.elapsed() < (delay ?? ACTIVATION_DELAY_MS)) return;
        busy = true;
        on.disabled = true;
        void Promise.resolve()
          .then(() => turnOn(keys))
          .catch(() => undefined)
          .then(() => {
            busy = false;
            on.disabled = false;
          });
      });
      keep.addEventListener('click', () => showClosed(`${app} stays closed. Nothing was turned on.`));
      box.append(h('div', { class: 'oad-shell-closed-actions' }, keep, on));
    }
    main.replaceChildren(box);
    // Focus starts on the declining choice, as for every approving button.
    try {
      keep?.focus({ preventScroll: true });
    } catch {
      // Focus is best effort.
    }
  };

  const shell: Shell = {
    root,
    approver,
    interactions: askInteraction,
    get identity() {
      return { ...identity };
    },
    setIdentity(app) {
      identity = { name: clean(app.name ?? identity.name, 120) || identity.name, icon: app.icon === undefined ? identity.icon : app.icon };
      drawIdentity();
    },
    connect(next, source, paint) {
      if (disposed) return;
      unsubscribe?.();
      painted?.dispose();
      session = next;
      info = source;
      ended = false;
      root.holdApp(false);
      notice.hidden = true;
      notice.replaceChildren();
      frame.setAttribute('data-state', 'open');
      main.replaceChildren();
      const opts: MountOptions = { ...(options.paint ?? {}), ...(paint ?? {}) };
      const userSimplified = opts.onSimplified;
      painted = mount(next, root, {
        ...opts,
        container: main,
        ...(delay === undefined ? {} : { activationDelayMs: delay }),
        onSimplified: (parts) => {
          simplified = parts;
          updateMark();
          userSimplified?.(parts);
        },
        // The presenter says when the session ended, and why.
        onEnded: (reason) => showEnded(reason),
      });
      unsubscribe = next.subscribe((s) => onSurface(s));
      try {
        onSurface(next.current());
      } catch {
        // The first surface arrives with the next change.
      }
      void refreshMissing();
    },
    showClosed: (text) => showClosed(text),
    showTurnedOff: (needed, turnOn) => showTurnedOff(needed, turnOn),
    setConnection(online) {
      banner.replaceChildren(online ? '' : 'The connection to this app was lost. Trying again…');
      banner.hidden = online;
    },
    openInfo,
    showEnded: (reason) => showEnded(reason),
    lastPressed,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const c of agentQuestions.values()) c.abort();
      agentQuestions.clear();
      unsubscribe?.();
      painted?.dispose();
      approver.dispose();
      main.removeEventListener('pointerdown', onPress, true);
      main.removeEventListener('keydown', onPress, true);
      win?.removeEventListener('resize', edges);
      root.dispose();
    },
  };
  return shell;
}

/** The person whose App info this is, when the source says. */
function youOf(info: AppInfoSource | undefined): string | undefined {
  return (info as { you?: string } | undefined)?.you;
}

/**
 * Sends each approval and interaction to the shell of the person it is for,
 * so that one `Host` in the page can serve several people's shells side by
 * side. A request for a person with no shell is declined (approvals stay
 * unanswered, interactions are cancelled).
 */
export interface ShellRouter {
  readonly approver: Approver;
  readonly interactions: InteractionHost;
  /** Routes what is asked of `person` (a person's id) to `shell`. Returns the function that stops it. */
  add(person: string, shell: Shell): () => void;
}

export function createShellRouter(): ShellRouter {
  const shells = new Map<string, Shell>();
  const personOf = (p: unknown): string | undefined => {
    let at = p as { id?: unknown; kind?: unknown; onBehalfOf?: unknown } | null | undefined;
    for (let i = 0; i < 16 && at !== null && at !== undefined; i++) {
      if (at.kind === 'person' && typeof at.id === 'string') return at.id;
      at = at.onBehalfOf as typeof at;
    }
    return undefined;
  };
  return {
    approver: {
      decide(requests: ApprovalRequest[], ctx: ApprovalContext): Promise<Record<string, Decision>> {
        const person = personOf(ctx?.principal);
        const shell = person === undefined ? undefined : shells.get(person);
        return shell === undefined ? Promise.resolve({}) : shell.approver.decide(requests, ctx);
      },
    },
    interactions: {
      ask(request: InteractionRequest): Promise<InteractionResult> {
        const shell = shells.get(request?.person?.id);
        return shell === undefined ? Promise.resolve({ done: false }) : Promise.resolve(shell.interactions.ask(request));
      },
    },
    add(person, shell) {
      shells.set(person, shell);
      return () => {
        if (shells.get(person) === shell) shells.delete(person);
      };
    },
  };
}

export interface LocalInfoOptions {
  /** A person's or agent's name by id, for People and for who allowed a permission. */
  nameOf?: (id: string) => string | undefined;
}

/** What App info reads, from a session on a runtime in the page. */
export function appInfoFromApp(app: App, host: Host, options: LocalInfoOptions = {}): AppInfoSource & { you: string | undefined } {
  const ref = app.ref;
  const me = app.session.person?.id;
  const owner = (): string | undefined => host.grants.owner(ref)?.id;
  const nameOf = (id: string): string => options.nameOf?.(id) ?? (id === owner() ? 'the owner' : 'another person');
  return {
    you: me,
    explanation: () => explain(app.linked),
    permissions(): PermissionEntry[] {
      return app.grants().map((r) => {
        let allowedBy: PermissionEntry['allowedBy'] = null;
        let allowedAt: string | null = null;
        if (r.status === 'held') {
          const live = host.grants.list({ app: ref, request: r.name, part: r.part }).filter((g) => g.revokedAt === undefined && (!r.personal || g.person?.id === me));
          const g = live[live.length - 1];
          if (g !== undefined) {
            allowedBy = { name: nameOf(g.issuer.id), you: g.issuer.id === me };
            allowedAt = g.issuedAt;
          }
        }
        return { key: r.key, name: r.name, part: r.part, status: r.status, byUse: r.byUse, required: r.required, personal: r.personal, answerable: r.answerable, ...(r.request === undefined ? {} : { request: r.request }), allowedBy, allowedAt };
      });
    },
    async setPermission(key, on) {
      const r = app.grants().find((x) => x.key === key);
      if (r === undefined) return { ok: false, message: 'There is no such permission.' };
      if (!on) {
        const out = app.revoke(key);
        return out.ok ? { ok: true } : { ok: false, message: out.error.message };
      }
      if (r.status === 'declined') {
        const out = app.allow(key);
        return out.ok ? { ok: true } : { ok: false, message: out.error.message };
      }
      const asked = await app.ask([key]);
      return { ok: asked.held.includes(key) };
    },
    people(): PersonEntry[] {
      const own = owner();
      const seen = new Map<string, PersonEntry>();
      for (const g of host.grants.list({ app: ref, kind: 'access' })) {
        if (g.revokedAt !== undefined || seen.has(g.holder.id)) continue;
        seen.set(g.holder.id, { id: g.holder.id, name: options.nameOf?.(g.holder.id) ?? g.holder.id, you: g.holder.id === me, owner: g.holder.id === own, agent: g.holder.kind !== 'person' });
      }
      return [...seen.values()];
    },
    activity(): readonly AuditEntry[] {
      const actions = Object.keys((app.definition as { actions?: Record<string, unknown> }).actions ?? {});
      const reader = host.grants.auditReader(ref, app.session.principal, actions);
      if (reader === null) return [];
      return host.audit.readFor(ref, reader, {}) as readonly AuditEntry[];
    },
    report: () => app.report,
    records: () => host.audit.query({ app: ref }),
  };
}

export interface LocalAppOptions extends ShellOptions {
  /** The runtime host. Its approver and interaction host should be `router`'s, so the sheet and the person's steps reach this shell. */
  host: Host;
  /** The definition to load. */
  definition: unknown;
  /** Who loads it, on which instance and device. */
  load: LoadOptions;
  /** Routes what the host asks this person to this shell. */
  router?: ShellRouter;
  /** The providers' file store, for images the app shows and files the person chooses. */
  files?: FileStore;
  /** The registry, for the presenter's default design system. */
  registry?: Registry;
  /** Further options of the presenter's session (control models, limits). */
  session?: Omit<SessionOptions, 'controls' | 'registry' | 'acceptFiles'>;
  /** For App info: a person's or agent's name by id. */
  nameOf?: (id: string) => string | undefined;
}

export interface LocalApp {
  readonly shell: Shell;
  /** The load's result. */
  readonly loaded: LoadResult;
  readonly app: App | undefined;
  readonly session: LocalSession | undefined;
  dispose(): Promise<void>;
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/svg+xml']);

/** The largest file a person's choice adds to the store, as the interaction host's own bound. */
const MAX_FILE_BYTES = 25 * 1024 * 1024;

/**
 * File access for one app instance from the providers' file store: blob
 * addresses for images, and chosen files added as handed over by the
 * person. A file larger than `maxFileBytes` (default 25 MiB, the interaction
 * host's bound) is refused, and nothing of that choice is added.
 */
export function fileAccessFor(store: FileStore, app: App, options: { maxFileBytes?: number } = {}): FileAccess & { dispose(): void } {
  const urls = new Map<string, string>();
  const doc = globalThis as { URL?: typeof URL; Blob?: typeof Blob };
  const maxBytes = typeof options.maxFileBytes === 'number' && Number.isFinite(options.maxFileBytes) && options.maxFileBytes > 0 ? Math.min(options.maxFileBytes, MAX_FILE_BYTES) : MAX_FILE_BYTES;
  return {
    url(uri) {
      const known = urls.get(uri);
      if (known !== undefined) return known;
      const f = store.resolve(uri, app.ref);
      if (f === undefined || !IMAGE_TYPES.has(f.mediaType) || doc.URL?.createObjectURL === undefined || doc.Blob === undefined) return undefined;
      const url = doc.URL.createObjectURL(new doc.Blob([f.bytes as BlobPart], { type: f.mediaType }));
      urls.set(uri, url);
      return url;
    },
    async add(chosen) {
      const picked = chosen.slice(0, 20);
      // Sizes are checked before anything is read.
      if (picked.some((file) => typeof file.size !== 'number' || !(file.size <= maxBytes))) throw new Error('A chosen file is larger than this host takes.');
      const out: FileRefLike[] = [];
      const person = app.session.person;
      for (const file of picked) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (bytes.byteLength > maxBytes) throw new Error('A chosen file is larger than this host takes.');
        const fileName = clean(file.name, 200).replace(/[\\/:*?"<>|]/g, '_') || 'file';
        const ref: FileRef = store.add({ name: fileName, mediaType: file.type || 'application/octet-stream', bytes }, app.ref, person === null ? { via: 'pick' } : { person, via: 'pick' });
        out.push(ref);
      }
      return out;
    },
    dispose() {
      for (const u of urls.values()) doc.URL?.revokeObjectURL?.(u);
      urls.clear();
    },
  };
}

/** The required requests a failed load names as standing declined, from its report. */
export function turnedOffKeys(loaded: LoadResult): string[] {
  if (loaded.ok) return [];
  const items = Array.isArray(loaded.report?.items) ? loaded.report.items : [];
  return items
    .filter((i) => i !== null && typeof i === 'object' && i.kind === 'grant' && i.status === 'missing' && i.note === 'declined' && (i.detail as { required?: unknown } | undefined)?.required === true)
    .map((i) => i.name)
    .filter((k): k is string => typeof k === 'string')
    .slice(0, 20);
}

/** Whether a failed load left a required request unanswered (the person said "Not now"). */
function leftUnanswered(loaded: LoadResult): boolean {
  if (loaded.ok) return false;
  const items = Array.isArray(loaded.report?.items) ? loaded.report.items : [];
  return items.some((i) => i !== null && typeof i === 'object' && i.kind === 'grant' && i.status === 'missing' && i.note === 'not asked yet' && (i.detail as { required?: unknown } | undefined)?.required === true);
}

const own = (o: unknown, k: string): unknown => (o !== null && typeof o === 'object' && Object.hasOwn(o, k) ? (o as Record<string, unknown>)[k] : undefined);

/**
 * Titles for requests of a definition as the permission sheet words them:
 * the catalog's words for the request's scopes, or what a code request asks.
 * A request of an included part, or one whose catalog the registry does not
 * hold, is titled by its name.
 */
export function requestTitles(definition: unknown, registry: Registry | undefined, keys: readonly string[]): TurnedOffPermission[] {
  return keys.map((key) => {
    const name = key.split('.').at(-1) ?? key;
    const req = key.includes('.') ? undefined : own(own(definition, 'grants'), key);
    if (req === undefined || req === null || typeof req !== 'object') return { key, title: permissionTitle(undefined, name) };
    if (!Object.hasOwn(req, 'capability')) return { key, title: permissionTitle({ target: { code: key } } as unknown as ApprovalRequest, name) };
    const contract = own(own(own(definition, 'capabilities'), String(own(req, 'capability'))), 'contract');
    let scopes: { description: string }[] = [];
    try {
      const { catalog: alias, name: contractName } = splitContract(typeof contract === 'string' ? contract : '');
      const use = own(own(own(definition, 'uses'), 'catalogs'), alias);
      const id = own(use, 'id');
      const range = own(use, 'version');
      const catalog = registry !== undefined && typeof id === 'string' && typeof range === 'string' ? registry.catalog(id, range) : undefined;
      const declared = own(own(own(own(catalog, 'contracts'), contractName), 'interface'), 'scopes');
      const asked = own(req, 'scopes');
      scopes = (Array.isArray(asked) ? asked : []).filter((x): x is string => typeof x === 'string').map((x) => {
        const d = own(own(declared, x), 'description');
        return { description: typeof d === 'string' ? d : x };
      });
    } catch {
      scopes = [];
    }
    return { key, title: permissionTitle({ target: { scopes } } as unknown as ApprovalRequest, name) };
  });
}

/**
 * Loads an app on a runtime in the page and draws it in a new shell in
 * `container`. When it does not open because required permissions stand
 * turned off, the shell names them and offers to turn them on: that press
 * loads it again with `LoadOptions.allow` naming them, and `app`, `session`
 * and `loaded` then follow the new load.
 */
export async function mountLocalApp(container: Element, options: LocalAppOptions): Promise<LocalApp> {
  const meta = (options.definition as { meta?: { name?: unknown; icon?: unknown } } | null)?.meta;
  const shell = createShell(container, {
    ...options,
    app: { name: typeof meta?.name === 'string' ? meta.name : options.app?.name, icon: typeof meta?.icon === 'string' ? meta.icon : (options.app?.icon ?? null) },
    sections: options.sections ?? sectionsOf(options.definition),
  });
  const personId = options.load.principal.kind === 'person' ? options.load.principal.id : undefined;
  const unroute = options.router !== undefined && personId !== undefined ? options.router.add(personId, shell) : undefined;
  let loaded!: LoadResult;
  let app: App | undefined;
  let session: LocalSession | undefined;
  let access: (FileAccess & { dispose(): void }) | undefined;
  let gone = false;

  const open = async (allow: readonly string[] | undefined): Promise<void> => {
    let result: LoadResult;
    try {
      result = await options.host.load(options.definition, allow === undefined ? options.load : { ...options.load, allow: [...(options.load.allow ?? []), ...allow] });
    } catch (err) {
      result = { ok: false, report: { ok: false, items: [] }, diagnostics: [], error: { code: 'action.failed', message: err instanceof Error ? err.message : String(err) } } as LoadResult;
    }
    if (gone) {
      if (result.ok) await result.app.dispose();
      return;
    }
    loaded = result;
    if (!result.ok) {
      const off = turnedOffKeys(result);
      if (off.length > 0) {
        // Allowed once from here and still off: this person cannot turn them on, so the button is not offered again.
        const tried = allow !== undefined && off.some((k) => allow.includes(k));
        shell.showTurnedOff(requestTitles(options.definition, options.registry, off), tried ? undefined : (keys) => open(keys));
        return;
      }
      const name = quotedName(shell.identity.name);
      shell.showClosed(leftUnanswered(result) ? `${name} stays closed. Nothing was allowed, and it asks again only when you open it.` : `${name} did not open: ${clean(result.error.message, 300)}`);
      return;
    }
    const opened = result.app;
    await opened.open('visual');
    const files = options.files;
    const made = createSession(opened, {
      ...(options.session ?? {}),
      controls: webControls,
      ...(options.registry === undefined ? {} : { registry: options.registry }),
      ...(files === undefined ? {} : { acceptFiles: (refs: FileRefLike[]) => refs.every((r) => files.owns(r, opened.ref)) }),
    });
    app = opened;
    session = made;
    access = files === undefined ? undefined : fileAccessFor(files, opened);
    // The presenter's surface says when, and why, the session ended; the shell shows it from there.
    shell.connect(made, appInfoFromApp(opened, options.host, options.nameOf === undefined ? {} : { nameOf: options.nameOf }), access === undefined ? {} : { files: access });
  };
  await open(undefined);

  return {
    shell,
    get loaded() {
      return loaded;
    },
    get app() {
      return app;
    },
    get session() {
      return session;
    },
    async dispose() {
      if (gone) return;
      gone = true;
      unroute?.();
      shell.dispose();
      access?.dispose();
      await session?.dispose();
      await app?.dispose();
    },
  };
}

/** What the host's own channel answers when it loads the app again for `RemoteAppOptions.reopen`. */
export type RemoteOpen =
  /** It opened: the channel to the new presenter session, and what App info reads. */
  | { transport: ViewTransport; info?: AppInfoSource }
  /** It did not open because required permissions stand turned off (the load's report names them as declined). */
  | { turnedOff: TurnedOffPermission[] }
  /** It did not open for another reason, in the host's words. */
  | { closed: string };

export interface RemoteAppOptions extends ShellOptions {
  /** The channel to the presenter session served by the host process (`serveSession` on the other side). Omitted when the load failed. */
  transport?: ViewTransport;
  /** What App info reads, over the host's own channel. */
  info?: AppInfoSource;
  /**
   * The load failed because these required permissions stand turned off
   * (declined, and not changed since): the shell names them instead of
   * connecting, and offers to turn them on when `reopen` is given.
   */
  turnedOff?: TurnedOffPermission[];
  /**
   * Loads the app again on the host with `LoadOptions.allow` naming `allow`,
   * after the person pressed the button that turns those permissions on.
   * Without it the shell only says that they could not be turned on here.
   */
  reopen?: (allow: string[]) => Promise<RemoteOpen>;
}

/**
 * Draws an app whose runtime runs on a server: connects to its presenter
 * session through `transport` and draws it in a new shell. Approvals and the
 * person's own steps that arrive over the host's own channel are answered
 * with `shell.approver.decide` and `shell.interactions.ask`. When the load
 * failed because required permissions stand turned off, the shell names
 * them and `reopen` loads it again allowing them.
 */
export function mountRemoteApp(container: Element, options: RemoteAppOptions): Shell {
  const shell = createShell(container, options);
  const reopen = options.reopen;
  const turnOn = (tried: readonly string[]) => async (keys: string[]): Promise<void> => {
    let r: RemoteOpen;
    try {
      r = await reopen!(keys);
    } catch {
      r = { closed: `${quotedName(shell.identity.name)} did not open.` };
    }
    show(r, [...tried, ...keys]);
  };
  const show = (r: RemoteOpen | undefined, tried: readonly string[]): void => {
    if (r === undefined || r === null || typeof r !== 'object') return;
    if ('transport' in r && r.transport !== undefined) {
      shell.connect(connectSession(r.transport), r.info);
      return;
    }
    if ('turnedOff' in r && Array.isArray(r.turnedOff)) {
      const again = r.turnedOff.some((n) => tried.includes(n?.key));
      shell.showTurnedOff(r.turnedOff, reopen === undefined || again ? undefined : turnOn(tried));
      return;
    }
    shell.showClosed('closed' in r && typeof r.closed === 'string' ? r.closed : `${quotedName(shell.identity.name)} did not open.`);
  };
  if (options.transport !== undefined) shell.connect(connectSession(options.transport), options.info);
  else if (Array.isArray(options.turnedOff)) show({ turnedOff: options.turnedOff }, []);
  return shell;
}
