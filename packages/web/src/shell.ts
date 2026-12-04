/**
 * The shell: the whole window an app runs in. The app owns it: its icon and
 * name, its own main sections (a sidebar on a wide window, a compact bar on
 * a narrow one), its views, and a panel beside a view for what was opened
 * from it. The host keeps one button, App info, and draws everything of its
 * own (the App info panel, the permission sheet, a request asked later, a
 * confirmation an agent asks for, the person's own steps such as choosing a
 * file, the dialog for copying or pasting when the browser does that only
 * from a press, the app's notifications, and the notice that the app is no
 * longer available) in the host layer, which the app cannot draw over.
 *
 * Two ways in: `createShell` for any `ViewSession` (a session in the page,
 * or one connected to a host process with `connectSession`), and
 * `mountLocalApp` for a runtime in the page, which loads the app on a
 * `Host` and wires everything itself.
 */
import { explain } from '@openappdefinition/inspect';
import type { FileRef, FileStore, InteractionHost, InteractionRequest, InteractionResult } from '@openappdefinition/providers';
import type { App, ApprovalContext, ApprovalRequest, Approver, Decision, DeclinedAtLoad, Host, LoadOptions, LoadResult } from '@openappdefinition/runtime';
import { connectSession, createSession, surfaceForm } from '@openappdefinition/view';
import type { LocalSession, NavigationSectionItem, Question, ResolvedNavigation, ResolvedSurface, Section, SessionOptions, ViewSession, ViewTransport } from '@openappdefinition/view';
import { fixedText, languageSetting, link, looksLikeAssetRef } from '@openappdefinition/core';
import type { AssetSource, Definition, Linked, Registry } from '@openappdefinition/core';
import { AssetBytes, assetEntryAt, takeApartAssets } from './assets.ts';
import { clean, elements, exactString, setAttr, uniqueId } from './dom.ts';
import { appLanguage, directionOf, hostWords, ordered, quotedNameParts, setAppLanguage, showOrdered } from './text-order.ts';
import type { AppLanguage } from './text-order.ts';
import { applyAppDesign } from './theme.ts';
import { createApprover } from './approver.ts';
import type { WebApprover } from './approver.ts';
import { createConfirm } from './confirm.ts';
import { createDeviceHost } from './device.ts';
import type { DeviceHost } from './device.ts';
import { iconElement } from './controls/icons.ts';
import { webControls } from './controls/index.ts';
import { LANGUAGE_WORDS, fillLanguageOptions, infoPanel, languageRow, permissionTitle } from './info.ts';
import type { AppInfoSource, InfoPart, LanguageOffer, LanguageRow, PermissionEntry } from './info.ts';
import { createInteractionHost, hostLine } from './interactions.ts';
import { createNotices } from './notices.ts';
import { pageLanguages } from './page-place.ts';
import type { NotificationSource, Notices } from './notices.ts';
import { mount } from './paint/mount.ts';
import { installFonts } from './paint/fonts.ts';
import type { FileAccess, FileRefLike, MountOptions, Mounted, SimplifiedPart } from './paint/types.ts';
import { ACTIVATION_DELAY_MS, createHostRoot } from './root.ts';
import type { AnchorRect, HostRoot, HostRootOptions } from './root.ts';
import { CONNECTION_LOST_WORDS, RETURNING_WORDS, STOPPED_LOOKING_WORDS, endedWords, nameText, quotedName, titleCase } from './words.ts';
import { NAVIGATION_WORDS } from './words.ts';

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
  /**
   * Options for drawing the app's views (files, locale, renderers, assets and
   * so on). The app's language and direction are not among them: they come
   * from the session (its surface, and before it `setIdentity`).
   */
  paint?: Omit<MountOptions, 'language' | 'direction'>;
  /**
   * Called when the person chooses the language of the app on this device
   * (`Shell.setLanguage`), after the choice is kept: the host gives it to the
   * app's session (`SessionEnvironmentPatch.language`), which shows the app
   * in it when it is one of the app's own languages. `null` is "follow my
   * device".
   */
  onLanguage?: (language: string | null) => void;
  /**
   * Whether the frame itself offers the person the choice of the app's
   * language. Default true. With `onLanguage`, and while the app carries
   * more than one language, the frame then draws a `Language` button just
   * before App info in its bar, made as App info is (its globe alone in the
   * folded strip and on a narrow window), and a `Language`
   * row in App info, each the browser's own list: `Match my device`, then
   * the app's languages by their own names. A host that draws that choice
   * in its own interface around the frame passes `false`, so the person meets one
   * control and not two; `Shell.setLanguage` still keeps and gives a choice.
   */
  languageControl?: boolean;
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
  /**
   * Names the app for what the frame remembers on this device: whether the
   * person folded the sidebar to a strip of icons. Nothing of the app's data
   * is kept with it. `mountLocalApp` passes the definition's `id`; without
   * it the app's name stands in.
   */
  appKey?: string;
  /**
   * Whether the frame has the App info button. Default true. Without it,
   * nothing of the host is in the frame: for a page with nothing behind it
   * to tell about.
   */
  appInfo?: boolean;
  /**
   * When the frame bar (the app's icon, name and sections) is drawn:
   * `always` (the default), or only while the app has main sections
   * (`sections`), so that an app without them is named once, by its view's
   * own title. With `sections` the sidebar is as tall as its content, at
   * most the window, so that a page whose height follows its content can
   * grow and shrink with it.
   */
  bar?: 'always' | 'sections';
  /**
   * How the app is drawn before its surface arrives, as the presenter
   * decides it from the definition (`surfaceForm`): `card` for an app of one
   * view and no navigation, drawn as one card with no bar on top, its name
   * and App info in one quiet line under the card; `page` (the default) for
   * every other app. The surface's own `form` replaces it once it is drawn.
   */
  form?: 'card' | 'page';
  /**
   * Where the person's notifications are kept, for a page that shows them:
   * `Open`, dismissing and what was seen go there, and App info gains its
   * Notifications part, which reads them. Without it the notices still show
   * what a host adds, and App info has no such part.
   */
  notifications?: NotificationSource;
}

/** One of the app's main sections, as the frame draws it before the app's surface arrives. */
export interface FrameSection {
  view: string;
  label?: string | null;
  icon?: string | null;
  /** The heading of the group the section stands in, when the definition writes it as text. */
  group?: string | null;
}

/**
 * The main sections a definition lists (`surfaces.visual.navigation`), for
 * the frame before the app opens: the sections that are certain without
 * running the app, those of a group in its place under the group's heading
 * when it is written as text. A section or group shown only under a
 * condition, and a section repeated for the app's data, are only known once
 * the app runs, so the first frame leaves them out.
 */
export function sectionsOf(definition: unknown): FrameSection[] {
  const nav = (definition as { surfaces?: { visual?: { navigation?: unknown } } } | null)?.surfaces?.visual?.navigation;
  if (!Array.isArray(nav)) return [];
  const out: FrameSection[] = [];
  const add = (item: unknown, group?: string | null): void => {
    if (item === null || typeof item !== 'object' || typeof (item as { view?: unknown }).view !== 'string') return;
    const { view, label, icon, when, each } = item as { view: string; label?: unknown; icon?: unknown; when?: unknown; each?: unknown };
    if (when !== undefined || each !== undefined) return;
    // A label written as an expression is only known once the app runs; until then the view's name stands in.
    out.push({ view, label: typeof label === 'string' && !label.startsWith('=') ? label : null, icon: typeof icon === 'string' ? icon : null, ...(group === undefined ? {} : { group }) });
  };
  for (const item of nav.slice(0, 12)) {
    if (item === null || typeof item !== 'object' || !Object.hasOwn(item, 'group')) {
      add(item);
      continue;
    }
    const { when, sections, group } = item as { when?: unknown; sections?: unknown; group?: unknown };
    // A heading written as an expression is only known once the app runs: until then its sections stand without one.
    const heading = typeof group === 'string' && !group.startsWith('=') && group.trim() !== '' ? group : null;
    if (when === undefined && Array.isArray(sections)) for (const section of sections.slice(0, 12)) add(section, heading);
  }
  return out;
}

export interface Shell {
  readonly root: HostRoot;
  /** The permission sheet, and the small prompt for a request asked when the person's own act first needs it. */
  readonly approver: WebApprover;
  /** The person's own steps (choosing files, saving, capturing, sharing), drawn in the host layer. */
  readonly interactions: InteractionHost;
  /**
   * The answers to a host's questions to this device (its position, its
   * clipboard), through the browser; a dialog in the host layer asks for a
   * press where the browser copies or pastes only from one.
   */
  readonly device: DeviceHost;
  /** The app's notifications shown at the top of the page; a host adds those it is sent (see notices.ts). */
  readonly notices: Notices;
  readonly identity: AppIdentity;
  /**
   * Names the app in the frame and the page's title. `shown`, from the app
   * handle (`App.language()`) or from what the host worked out for the
   * session, is the language the app is shown in and its direction: the
   * frame takes them until the session's surface says its own.
   */
  setIdentity(app: Partial<AppIdentity>, shown?: { language: string | null; direction: 'ltr' | 'rtl' }): void;
  /**
   * The person's choice of the app's language on this device: one of the
   * app's own language tags (`ResolvedSurface.languages`), or `null` to
   * follow the languages of their device. The choice is kept on this device
   * under the app's key (`ShellOptions.appKey`), and `ShellOptions.onLanguage`
   * gives it to the session, which turns the app's texts and direction in
   * place.
   */
  setLanguage(language: string | null): void;
  /** The language the person chose for the app on this device, kept by `setLanguage`; `null` when none. */
  keptLanguage(): string | null;
  /** Draws a session's surface in the shell, with what App info reads. */
  connect(session: ViewSession, info?: AppInfoSource, paint?: Omit<MountOptions, 'language' | 'direction'>): void;
  /** The app did not open, or stays closed: says so in the host's words. */
  showClosed(text: string): void;
  /**
   * Whether the connection to the app's host is up. A slim banner shows only
   * while it is lost. Once it is lost, the view that stays on screen is held
   * inert and loads nothing more: an image not loaded yet loses its address
   * and shows its alternative, and a link to the page's own origin cannot be
   * followed. The region is used again once a view, or a notice of the host,
   * is drawn in it after the connection is up again.
   */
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
   * The host stops in order to start again: one quiet line says so
   * (`RETURNING_WORDS`) in place of the closed notice, and the app's region
   * is held inert, since nothing is sent until the page opens again. The
   * connection banner does not replace the line.
   */
  showReturning(): void;
  /**
   * The page stopped looking for its app without finding it (after
   * `showReturning`, or after its connection was lost for good): the one
   * line says so (`STOPPED_LOOKING_WORDS`), in place of the line about the
   * app returning or the connection, and the app's region is held inert.
   * The connection banner does not replace it.
   */
  showStoppedLooking(): void;
  /**
   * The app did not open because permissions it needs are turned off. Names
   * each that this person may turn on (`title`, as the permission sheet words
   * it) and offers one button that turns them on and opens the app: `turnOn`
   * is called with their keys after a deliberate press, and must load again
   * allowing them. Without `turnOn`, it only says that they could not be
   * turned on here. With `others`, it also says, naming nothing, that
   * something else it needs was turned off by the person who answers for it.
   */
  showTurnedOff(needed: readonly TurnedOffPermission[], turnOn?: (keys: string[]) => void | Promise<void>, others?: boolean): void;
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
  // The app's language and direction, as the app's session says them (`setIdentity`, then each surface): none until then,
  // and none ever for an app without `localization`.
  let told: AppLanguage = { language: null, direction: null };
  let identity: AppIdentity = { name: clean(options.app?.name ?? '', 120) || 'App', icon: typeof options.app?.icon === 'string' ? options.app.icon : null };
  const developer = options.developer === true;
  const delay = options.activationDelayMs;

  // The app's frame: its icon and name, its sections and the one host button; then the views.
  const icon = h('span', { class: 'oad-shell-icon', attrs: { 'aria-hidden': 'true' } });
  const name = h('span', { class: 'oad-shell-name' });
  // The navigation's own controls: one folds the sidebar to a strip of icons, one opens the sections as a panel on a narrow window.
  const foldButton = h('button', { class: 'oad-shell-fold', attrs: { type: 'button', 'data-action': 'fold-navigation' } }, iconElement(e, 'menu') ?? '') as HTMLButtonElement;
  const menuButton = h('button', { class: 'oad-shell-menu', attrs: { type: 'button', 'data-action': 'sections', 'aria-expanded': 'false' } }) as HTMLButtonElement;
  const brand = h('div', { class: 'oad-shell-brand' }, icon, name, foldButton);
  const sections = h('ul', { class: 'oad-shell-sections', attrs: { hidden: true } });
  const infoMark = h('span', { class: 'oad-shell-info-mark', attrs: { hidden: true } }, h('span', { class: 'oad-visually-hidden' }, ', with notes about this computer'));
  const infoButton = h('button', { class: 'oad-shell-info oad-hosted', attrs: { type: 'button', 'data-action': 'app-info', 'aria-haspopup': 'dialog' } }, iconElement(e, 'shield', undefined, true) ?? '', hostWords(e, 'App info'), infoMark) as HTMLButtonElement;
  const withInfo = options.appInfo !== false;
  let infoRenamed: (() => void) | undefined;
  // The choice of the language the app is shown in: a button drawn as App info is, a globe and the word `Language`,
  // just before App info. The browser's own list lies over the whole of it, unseen, so a press opens the list the
  // system draws, where nothing clips it. The list is the control and carries the name; the seen word is kept out of
  // what is read aloud, so the name is said once. Only for a host that carries the choice to the session and draws no
  // choice of its own around the frame; shown only while the app carries more than one language.
  const offersLanguage = typeof options.onLanguage === 'function' && options.languageControl !== false;
  const languageSelect = h('select', { class: 'oad-shell-language-list', attrs: { 'aria-label': LANGUAGE_WORDS.label, 'data-action': 'language', dir: 'ltr', lang: 'en' } }) as HTMLSelectElement;
  const languageWord = hostWords(e, LANGUAGE_WORDS.label);
  languageWord.classList.add('oad-shell-language-word');
  languageWord.setAttribute('aria-hidden', 'true');
  const globe = h('span', { class: 'oad-shell-language oad-hosted' }, iconElement(e, 'globe', undefined, true) ?? '', languageWord, languageSelect);
  const barOnlyForSections = options.bar === 'sections';
  const nav = h('nav', { class: 'oad-shell-nav' }, brand, menuButton, sections, withInfo ? infoButton : null);
  const main = h('div', { class: 'oad-shell-main' });
  // Under an app drawn as a card, in place of the bar: the app's icon and name at the start, App info at the end.
  const footIcon = h('span', { class: 'oad-shell-foot-icon', attrs: { 'aria-hidden': 'true' } });
  const footName = h('span', { class: 'oad-shell-foot-name' });
  const foot = h('div', { class: 'oad-shell-foot oad-hosted', attrs: { hidden: true } }, h('span', { class: 'oad-shell-foot-app' }, footIcon, footName));
  let form: 'card' | 'page' = options.form === 'card' ? 'card' : 'page';
  const frame = h('div', { class: 'oad-shell', attrs: { 'data-nav': 'top', 'data-state': 'loading', 'data-bar': barOnlyForSections ? 'sections' : null, 'data-form': form === 'card' ? 'card' : null } }, nav, main);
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
  const notices = createNotices(root, { ...notifyOptions(options, () => identity, () => told.language, (part) => openInfo(part)), keepClear: () => (withInfo ? [infoButton, globe] : [globe]) });

  let session: ViewSession | undefined;
  let info: AppInfoSource | undefined;
  let painted: Mounted | undefined;
  /** Whether a surface of the session drawn now said the app's language: from then on it decides. */
  let surfaced = false;
  let unsubscribe: (() => void) | undefined;
  let simplified: readonly SimplifiedPart[] = [];
  let missing: string[] = [];
  let sectionKey = '';
  let disposed = false;
  let ended = false;
  let returning = false;
  /** The connection to the app's host is lost: the app's region is held until a view is drawn again over a connection. */
  let lost = false;
  let pressed: { el: Element; at: number } | undefined;
  const agentQuestions = new Map<string, AbortController>();

  const drawIdentity = (): void => {
    const glyph = iconElement(e, identity.icon ?? 'app') ?? iconElement(e, 'app', undefined, true);
    icon.replaceChildren(glyph ?? '');
    showOrdered(e, name, identity.name);
    footIcon.replaceChildren(iconElement(e, identity.icon ?? 'app') ?? iconElement(e, 'app', undefined, true) ?? '');
    showOrdered(e, footName, identity.name);
    // A long name is cut with an ellipsis in the frame; the whole of it is a hover away and in App info.
    name.setAttribute('title', exactString(identity.name, 120));
    nav.setAttribute('aria-label', identity.name);
    // App info, while open, names the app as the frame now does.
    infoRenamed?.();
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
    describeApp: () => ({ name: identity.name, description: '', language: told.language }),
    anchor: anchorRect,
    ...(delay === undefined ? {} : { activationDelayMs: delay }),
  });
  const interactions = createInteractionHost(root, { appName: identity.name, ...(delay === undefined ? {} : { activationDelayMs: delay }) });
  const device = createDeviceHost(root, { appName: identity.name, ...(delay === undefined ? {} : { activationDelayMs: delay }) });
  const askInteraction: InteractionHost = { ask: (request: InteractionRequest): Promise<InteractionResult> => Promise.resolve(interactions.ask({ ...request, app: { ...request.app, name: typeof request.app?.name === 'string' ? request.app.name : identity.name } })) };

  /*
   * The app's main navigation. In a wide window it is a sidebar: the app's
   * name and the control that folds it on top, the sections in the middle,
   * scrolling inside themselves, App info at the foot. Folded, it is a strip
   * of icons; the choice is the person's and is remembered for this app on
   * this device. In a narrow window it is a sideways bar, or, for a
   * navigation of groups or of more than `BAR_MOST` sections, one control
   * that shows the chosen section and opens the whole navigation as a panel
   * under it. The stylesheet draws each form; this code only marks which.
   */
  const win = root.document.defaultView;
  const sectionsId = uniqueId('nav');
  setAttr(sections, 'id', sectionsId);
  setAttr(menuButton, 'aria-controls', sectionsId);
  setAttr(foldButton, 'aria-controls', sectionsId);
  // One tip for the navigation: a section's whole label, or the name of a control drawn as its icon alone.
  const tip = h('div', { class: 'oad-shell-tip', attrs: { 'aria-hidden': 'true', hidden: true } });
  nav.append(tip);

  /** Whether the window is narrow: the stylesheet then lays the frame out as a grid with the sections under the name. */
  const narrow = (): boolean => {
    try {
      return win?.getComputedStyle(nav).display === 'grid';
    } catch {
      return false;
    }
  };
  const focusedElement = (): Element | null => (sections.getRootNode() as Document | ShadowRoot).activeElement ?? null;
  const currentRow = (): HTMLElement | null => sections.querySelector<HTMLElement>('.oad-shell-section[aria-current="page"]');

  /** Scrolls the sections, and only them, so that `row` is in view: to the middle when it was out of it. */
  const reveal = (row: Element | null): void => {
    if (row === null) return;
    try {
      if (sections.scrollHeight <= sections.clientHeight + 1) return;
      const box = sections.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      if (r.top >= box.top && r.bottom <= box.bottom) return;
      sections.scrollTop += r.top + r.height / 2 - (box.top + box.height / 2);
    } catch {
      // Bringing it into view is best effort.
    }
  };

  // Whether the sidebar is folded: kept on this device under the app's key, never with any of the app's data.
  const foldKey = `oad.navigation.folded:${clean(options.appKey ?? identity.name, 200)}`;
  const store = (): Storage | null => {
    try {
      return win?.localStorage ?? null;
    } catch {
      return null;
    }
  };
  // The language the person chose for the app: kept on this device under the app's key too, read when a session opens.
  const languageKey = `oad.language:${clean(options.appKey ?? identity.name, 200)}`;
  let folded = false;
  try {
    folded = store()?.getItem(foldKey) === '1';
  } catch {
    folded = false;
  }
  const drawFold = (): void => {
    setAttr(frame, 'data-folded', folded);
    foldButton.setAttribute('aria-label', folded ? NAVIGATION_WORDS.unfold : NAVIGATION_WORDS.fold);
    foldButton.setAttribute('aria-expanded', folded ? 'false' : 'true');
  };
  // The first frame is already drawn in the remembered form.
  drawFold();
  let foldTimer: ReturnType<typeof setTimeout> | undefined;
  foldButton.addEventListener('click', () => {
    folded = !folded;
    try {
      const s = store();
      if (folded) s?.setItem(foldKey, '1');
      else s?.removeItem(foldKey);
    } catch {
      // A page that may not store anything keeps the choice for the visit.
    }
    hideTip();
    // The width changes over a moment; the stylesheet animates it only while this mark is set.
    setAttr(frame, 'data-folding', true);
    if (foldTimer !== undefined) clearTimeout(foldTimer);
    foldTimer = setTimeout(() => setAttr(frame, 'data-folding', false), 320);
    drawFold();
    reveal(currentRow());
  });

  /** The tip beside a row of the sidebar or the strip, or under a row of the narrow panel. */
  let tipTimer: ReturnType<typeof setTimeout> | undefined;
  function hideTip(): void {
    if (tipTimer !== undefined) clearTimeout(tipTimer);
    tipTimer = undefined;
    if (!tip.hidden) {
      tip.hidden = true;
      tip.textContent = '';
    }
  }
  /** Whether the word `Language` is drawn in its button: the stylesheet takes it out of sight in the strip and on a narrow window. */
  const languageWordSeen = (): boolean => {
    try {
      const r = languageWord.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    } catch {
      return true;
    }
  };
  const tipText = (target: Element): string | null => {
    if (target === foldButton) return foldButton.getAttribute('aria-label');
    // Language, as App info: its name shows as a tip only where its word is not seen (the strip, a narrow window).
    if (target === globe) return languageWordSeen() ? null : LANGUAGE_WORDS.label;
    const wide = !narrow();
    if (target === infoButton) return wide && folded ? 'App info' : null;
    const label = target.querySelector('.oad-shell-label') as HTMLElement | null;
    if (label === null) return null;
    // Folded, every section shows its label here; open, only a label cut short does.
    if (wide && folded) return label.textContent;
    return label.scrollWidth > label.clientWidth + 1 ? label.textContent : null;
  };
  const showTip = (target: HTMLElement): void => {
    const text = tipText(target);
    if (text === null || text === '' || !target.isConnected) return;
    showOrdered(e, tip, text);
    tip.hidden = false;
    try {
      const n = nav.getBoundingClientRect();
      const r = target.getBoundingClientRect();
      // Beside the sidebar and the strip; under a control of a bar.
      const side = frame.getAttribute('data-nav') === 'side' && !narrow();
      setAttr(tip, 'data-place', side ? 'side' : 'below');
      tip.style.setProperty('--oad-tip-top', `${Math.round(side ? r.top - n.top + r.height / 2 : r.bottom - n.top + 4)}px`);
      tip.style.setProperty('--oad-tip-start', `${Math.round(side ? 0 : directionOf(nav) === 'rtl' ? n.right - r.right : r.left - n.left)}px`);
    } catch {
      // Placing it is best effort.
    }
  };
  const tipTarget = (event: Event): HTMLElement | null => {
    const t = event.target as Element | null;
    const found = t?.closest?.('.oad-shell-section, .oad-shell-fold, .oad-shell-info, .oad-shell-language') ?? null;
    return found !== null && nav.contains(found) ? (found as HTMLElement) : null;
  };
  nav.addEventListener('pointerover', (event) => {
    const target = tipTarget(event);
    hideTip();
    if (target === null) return;
    // The pointer rests on it for a moment first, as for a button shown as its icon alone.
    tipTimer = setTimeout(() => showTip(target), 400);
  });
  nav.addEventListener('pointerleave', hideTip);
  // The list a press on the Language button opens is the system's: no tip is shown over it, nor once a key opens it.
  let globePressedAt = -Infinity;
  globe.addEventListener('pointerdown', () => {
    globePressedAt = root.now();
    hideTip();
  });
  languageSelect.addEventListener('keydown', hideTip);
  nav.addEventListener('focusin', (event) => {
    const target = tipTarget(event);
    hideTip();
    if (target === globe && root.now() - globePressedAt < 1000) return;
    let visible = true;
    try {
      // The Language button's focus is its list's.
      visible = (target === globe ? languageSelect : target)?.matches(':focus-visible') ?? false;
    } catch {
      visible = true;
    }
    if (target !== null && visible) showTip(target);
  });
  nav.addEventListener('focusout', hideTip);
  sections.addEventListener('scroll', hideTip, { passive: true });

  // On a narrow window, a navigation of groups or many sections is one control that opens it as a panel.
  let panelOpen = false;
  /** Room kept free at the foot of the window, where a message of the app may show, under the panel. */
  const PANEL_FOOT = 96;
  const outside = (event: Event): void => {
    if (disposed) {
      root.document.removeEventListener('pointerdown', outside, true);
      return;
    }
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    if (path.includes(sections) || path.includes(menuButton)) return;
    closePanel(false);
  };
  const openPanel = (): void => {
    if (panelOpen || disposed) return;
    panelOpen = true;
    setAttr(nav, 'data-open', true);
    menuButton.setAttribute('aria-expanded', 'true');
    try {
      const r = menuButton.getBoundingClientRect();
      const foot = win?.innerHeight;
      if (typeof foot === 'number' && foot > 0) sections.style.setProperty('--oad-nav-panel-max', `${Math.max(176, Math.floor(foot - r.bottom - 6 - PANEL_FOOT))}px`);
      // A frame as tall as its content grows while the panel is open, so that the panel is not cut off at its foot.
      frame.style.setProperty('--oad-nav-open-height', `${Math.ceil(sections.getBoundingClientRect().bottom - frame.getBoundingClientRect().top + 16)}px`);
    } catch {
      // The stylesheet's own limits hold.
    }
    root.document.addEventListener('pointerdown', outside, true);
    const row = currentRow() ?? sections.querySelector<HTMLElement>('.oad-shell-section');
    reveal(row);
    try {
      row?.focus({ preventScroll: true });
    } catch {
      // Focus is best effort.
    }
  };
  function closePanel(focusBack: boolean): void {
    if (!panelOpen) return;
    panelOpen = false;
    hideTip();
    setAttr(nav, 'data-open', false);
    menuButton.setAttribute('aria-expanded', 'false');
    root.document.removeEventListener('pointerdown', outside, true);
    const at = focusedElement();
    if (focusBack || (at !== null && sections.contains(at))) {
      try {
        menuButton.focus({ preventScroll: true });
      } catch {
        // Focus is best effort.
      }
    }
  }
  menuButton.addEventListener('click', () => (panelOpen ? closePanel(true) : openPanel()));
  // Focus that leaves the panel for something else closes it.
  sections.addEventListener('focusout', (event) => {
    const next = (event as FocusEvent).relatedTarget as Element | null;
    if (panelOpen && next !== null && !sections.contains(next) && next !== menuButton) closePanel(false);
  });

  // The arrow keys move between sections in the sidebar, the strip and the panel; Home and End go to the first and last.
  nav.addEventListener('keydown', (event) => {
    const k = event as KeyboardEvent;
    if (k.key === 'Escape') {
      hideTip();
      if (panelOpen) {
        k.preventDefault();
        k.stopPropagation();
        closePanel(true);
      }
      return;
    }
    if (k.key !== 'ArrowDown' && k.key !== 'ArrowUp' && k.key !== 'Home' && k.key !== 'End') return;
    const from = (k.target as Element | null)?.closest?.('.oad-shell-section') ?? null;
    if (from === null || !sections.contains(from)) return;
    // The sideways bar keeps the keys as they were.
    if (frame.getAttribute('data-nav-form') === 'bar' && narrow()) return;
    const rows = Array.from(sections.querySelectorAll<HTMLElement>('.oad-shell-section'));
    const at = rows.indexOf(from as HTMLElement);
    if (at < 0) return;
    const next = k.key === 'Home' ? 0 : k.key === 'End' ? rows.length - 1 : k.key === 'ArrowDown' ? Math.min(rows.length - 1, at + 1) : Math.max(0, at - 1);
    k.preventDefault();
    rows[next]?.focus();
  });

  /** The first character of a label as it is written: what the strip shows for a section without an icon. */
  const initialOf = (label: string): string => {
    const text = label.trim();
    try {
      const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
      if (Segmenter !== undefined) for (const s of new Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) return s.segment;
    } catch {
      // Fall back to the first code point.
    }
    return Array.from(text)[0] ?? '';
  };

  /** One section's row: its icon, its label and a count above zero, chosen by its key and marked when it is current. */
  const sectionRow = (s: Section | FrameSection): Element => {
    const current = (s as { current?: unknown }).current === true;
    const key = typeof (s as { key?: unknown }).key === 'string' ? (s as Section).key : s.view;
    const count = (s as { count?: unknown }).count;
    const shownCount = typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? String(count) : null;
    const label = clean(s.label, 256) || titleCase(s.view);
    const glyph = iconElement(e, s.icon);
    const button = h(
      'button',
      { class: 'oad-shell-section', attrs: { type: 'button', 'data-view': clean(s.view, 120), 'data-key': clean(key, 600), 'aria-current': current ? 'page' : null, 'data-initial': glyph === null ? initialOf(label) : null, 'data-mark': shownCount === null ? null : (count as number) > 99 ? '99+' : shownCount } },
      glyph ?? '',
      h('span', { class: 'oad-shell-label' }, ordered(e, label)),
      // The count is part of the section's name: "Random, 3". Folded, the strip shows it as a mark, at most 99+.
      shownCount === null ? '' : h('span', { class: 'oad-visually-hidden' }, ', '),
      shownCount === null ? '' : h('span', { class: 'oad-badge', attrs: { 'data-count': shownCount } }, shownCount),
    );
    button.addEventListener('click', () => {
      closePanel(true);
      if (session === undefined || ended || disposed) return;
      void session.chooseSection(key);
    });
    return h('li', null, button);
  };

  /**
   * The rows of the navigation, in order: each offered section; a group's
   * heading, a line of text that names the group its sections are in, left
   * out when the group offers none; and, when sections were left out, a last
   * line that says how many more there are.
   */
  const navigationRows = (list: readonly (Section | FrameSection)[], navigation: ResolvedNavigation): Element[] => {
    const rows = (items: readonly NavigationSectionItem[]): Element[] => {
      const out: Element[] = [];
      for (const item of items) {
        if (item === null || typeof item !== 'object' || !Array.isArray(item.sections)) continue;
        for (const i of item.sections) {
          const s = typeof i === 'number' ? list[i] : undefined;
          if (s !== undefined && s !== null && typeof s === 'object' && typeof s.view === 'string') out.push(sectionRow(s));
        }
      }
      return out;
    };
    const out: Element[] = [];
    for (const item of Array.isArray(navigation.items) ? navigation.items : []) {
      if (item === null || typeof item !== 'object') continue;
      if (item.kind !== 'group') {
        out.push(...rows([item]));
        continue;
      }
      const inside = rows(Array.isArray(item.items) ? item.items : []);
      if (inside.length === 0) continue;
      const id = uniqueId('oad-nav-group');
      const heading = h('span', { class: ['oad-help', 'oad-shell-group'], attrs: { id } }, ordered(e, clean(item.heading, 80)));
      out.push(h('li', { attrs: { 'data-group': '' } }, heading, h('ul', { class: 'oad-shell-sections', attrs: { role: 'group', 'aria-labelledby': id } }, ...inside)));
    }
    const more = navigation.leftOut;
    if (typeof more === 'number' && Number.isSafeInteger(more) && more > 0) out.push(h('li', { attrs: { 'data-more': NAVIGATION_WORDS.moreShort(more) } }, h('span', { class: 'oad-help' }, hostWords(e, NAVIGATION_WORDS.more(more)))));
    return out;
  };

  /** The sections of the first frame, before the app's surface arrives, arranged under the headings the definition writes as text. */
  const frameNavigation = (offered: readonly FrameSection[]): ResolvedNavigation => {
    const items: ResolvedNavigation['items'] = [];
    let open: { heading: string; items: NavigationSectionItem[] } | undefined;
    offered.forEach((s, i) => {
      const heading = typeof s.group === 'string' ? s.group : null;
      const item: NavigationSectionItem = { kind: 'section', sections: [i], leftOut: 0 };
      if (heading === null) {
        open = undefined;
        items.push(item);
      } else if (open !== undefined && open.heading === heading) open.items.push(item);
      else {
        open = { heading, items: [item] };
        items.push({ kind: 'group', heading, items: open.items });
      }
    });
    return { items, leftOut: 0 };
  };

  /** The control of the narrow form: the chosen section as its row shows it, or the app's name when none is chosen. */
  const drawMenu = (): void => {
    const chosen = currentRow();
    const parts: (Node | string)[] = [h('span', { class: 'oad-visually-hidden' }, `${NAVIGATION_WORDS.sections} `)];
    if (chosen === null) parts.push(h('span', { class: 'oad-shell-label' }, ordered(e, identity.name)));
    else for (const c of Array.from(chosen.childNodes)) parts.push(c.cloneNode(true));
    parts.push(h('span', { class: 'oad-shell-menu-mark', attrs: { 'aria-hidden': 'true' } }, iconElement(e, 'down') ?? ''));
    menuButton.replaceChildren(...parts);
  };

  /** At most this many sections, and no group, and a narrow window shows them as a sideways bar. */
  const BAR_MOST = 12;
  let currentKey: string | null = null;
  const drawSections = (list: readonly (Section | FrameSection)[] | null, navigation: ResolvedNavigation | null = null): void => {
    const offered = Array.isArray(list) ? list.filter((x) => x !== null && typeof x === 'object' && typeof x.view === 'string').slice(0, 200) : [];
    const given = navigation !== null && typeof navigation === 'object' && Array.isArray(navigation.items) ? navigation : null;
    // Before the app's surface arrives, the sections of a group whose heading is certain stand under it.
    const arranged = given ?? (offered.some((s) => typeof (s as FrameSection).group === 'string') ? frameNavigation(offered as FrameSection[]) : null);
    const any = offered.length > 0 || (arranged !== null && arranged.items.length > 0);
    frame.setAttribute('data-nav', any ? 'side' : 'top');
    setAttr(sections, 'hidden', !any);
    if (barOnlyForSections) setAttr(nav, 'hidden', !any);
    const grouped = arranged !== null && arranged.items.some((i) => i !== null && typeof i === 'object' && i.kind === 'group');
    frame.setAttribute('data-nav-form', grouped || offered.length > BAR_MOST ? 'menu' : 'bar');
    if (!any) closePanel(false);
    const key = JSON.stringify([offered, arranged]);
    if (key === sectionKey) return;
    sectionKey = key;
    // Focus stays on the section it was on when the rows are drawn again.
    const at = focusedElement();
    const focusedKey = at !== null && sections.contains(at) ? at.getAttribute('data-key') : null;
    hideTip();
    sections.replaceChildren(...(arranged === null ? offered.map(sectionRow) : navigationRows(given !== null && Array.isArray(list) ? list : offered, arranged)));
    if (focusedKey !== null) {
      const again = Array.from(sections.querySelectorAll<HTMLElement>('.oad-shell-section')).find((b) => b.getAttribute('data-key') === focusedKey);
      try {
        again?.focus({ preventScroll: true });
      } catch {
        // Focus is best effort.
      }
    }
    drawMenu();
    // The chosen section is brought into view when the page opens and whenever the choice changes.
    const chosen = currentRow()?.getAttribute('data-key') ?? null;
    const moved = chosen !== null && chosen !== currentKey;
    currentKey = chosen;
    queueMicrotask(() => {
      edges();
      if (moved) reveal(currentRow());
    });
  };

  // The frame the app will have, before its surface arrives.
  drawSections(Array.isArray(options.sections) ? options.sections : null);

  // A bar of sections that scrolls sideways shows at its edges that there is more.
  function edges(): void {
    const max = sections.scrollWidth - sections.clientWidth;
    const at = Math.abs(sections.scrollLeft);
    setAttr(sections, 'data-more-end', max > 2 && at < max - 2);
    setAttr(sections, 'data-more-start', max > 2 && at > 2);
    // A list of sections taller than its place scrolls inside the sidebar, and fades at the side that has more.
    const down = sections.scrollHeight - sections.clientHeight;
    setAttr(sections, 'data-scrolls', down > 1);
    setAttr(sections, 'data-more-above', down > 2 && sections.scrollTop > 2);
    setAttr(sections, 'data-more-below', down > 2 && sections.scrollTop < down - 2);
  }
  sections.addEventListener('scroll', edges, { passive: true });
  win?.addEventListener('resize', edges);
  // The sidebar changes its height also without the window: when it is folded, or when the typefaces arrive.
  const Sizes = (win as unknown as { ResizeObserver?: new (cb: () => void) => { observe(el: Element): void; disconnect(): void } } | null)?.ResizeObserver;
  const navSizes = Sizes === undefined ? undefined : new Sizes(() => edges());
  navSizes?.observe(nav);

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
      void ask({ action: q.action, part: Array.isArray(q.part) ? q.part : [], description: q.description, ...(q.descriptionDirection === 'ltr' || q.descriptionDirection === 'rtl' ? { descriptionDirection: q.descriptionDirection } : {}), input: q.input, agent: q.kind === 'agent' ? q.agent : null, elsewhere: q.kind === 'person', message: q.message, ...(Array.isArray((q as { cut?: unknown }).cut) ? { cut: (q as { cut: { pointer: string; length: number }[] }).cut } : {}) }).then((yes) => {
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

  /**
   * Once the page is no longer connected to its app, nothing on it asks for
   * more: every image that has not finished loading loses its address (it
   * would otherwise be fetched later, when scrolled near, from whatever then
   * answers at the page's origin) and shows its alternative, and a link to
   * the page's own origin can no longer be followed. The next view drawn
   * over a connection draws its own images again.
   */
  const stopLoading = (): void => {
    let origin: string | undefined;
    try {
      origin = new URL(root.document.baseURI).origin;
    } catch {
      origin = undefined;
    }
    for (const part of [root.app, root.layer]) {
      for (const img of Array.from(part.querySelectorAll('img'))) {
        if ((img as HTMLImageElement).complete === true && (img.getAttribute('src') ?? '') !== '') continue;
        if (!img.hasAttribute('src') && !img.hasAttribute('srcset')) continue;
        img.removeAttribute('srcset');
        img.removeAttribute('src');
        // The control that drew it shows its alternative, as for an image that could not load.
        const PlainEvent = root.document.defaultView?.Event;
        if (PlainEvent !== undefined) img.dispatchEvent(new PlainEvent('error'));
      }
      for (const a of Array.from(part.querySelectorAll('a[href]'))) {
        let at: string | undefined;
        try {
          at = new URL(a.getAttribute('href') ?? '', root.document.baseURI).origin;
        } catch {
          at = undefined;
        }
        if (at === undefined || at === origin) a.removeAttribute('href');
      }
    }
  };

  const showEnded = (reason?: string | null): void => {
    if (ended || disposed) return;
    ended = true;
    // The one line about the app returning no longer holds once the app is no longer available.
    if (returning) banner.hidden = true;
    frame.setAttribute('data-state', 'ended');
    // Inert from now on: a host dialog that opens and closes afterwards does not undo it.
    root.holdApp(true);
    stopLoading();
    for (const c of agentQuestions.values()) c.abort();
    agentQuestions.clear();
    notice.replaceChildren(
      hostLine(e, 'Shown by this computer'),
      h('h2', { class: 'oad-h3' }, ...quotedNameParts(e, nameText(identity.name), told.language), ' is no longer available to you'),
      h('p', null, `${endedWords(reason)} Nothing you do here is sent any more.`),
    );
    notice.hidden = false;
  };

  // The app's own design styles its frame too: its navigation is the app's. It is drawn in this page's mode, the
  // root's, and follows the root at once when that changes, as the app's drawing does. Its families are written for the
  // direction the app reads in, as the app's own are, so the app's name and its sections' labels read as its texts do.
  let designText = '';
  let design: unknown;
  const drawDesign = (): void => {
    designText = applyAppDesign(frame, design, root.mode, designText, told.language !== null && told.direction === 'rtl' ? 'rtl' : 'ltr');
  };
  const Changes = win?.MutationObserver;
  const modeChanges = Changes === undefined ? undefined : new Changes(() => !disposed && design !== undefined && drawDesign());
  modeChanges?.observe(root.element, { attributes: true, attributeFilter: ['data-mode'] });
  /**
   * The frame of an app drawn as a card has no bar on top: the app's name and
   * App info are in the line under the card, which the painter draws at the
   * card's width. Every other app keeps the bar.
   */
  const drawForm = (next: 'card' | 'page'): void => {
    form = next;
    setAttr(frame, 'data-form', form === 'card' ? 'card' : null);
    const card = form === 'card';
    setAttr(foot, 'hidden', !(card && withInfo));
    if (withInfo) {
      if (card && infoButton.parentNode !== foot) foot.append(infoButton);
      else if (!card && infoButton.parentNode !== nav) nav.insertBefore(infoButton, tip.parentNode === nav ? tip : null);
    }
    if (card) setAttr(nav, 'hidden', true);
    else if (!barOnlyForSections) setAttr(nav, 'hidden', false);
  };
  drawForm(form);

  /*
   * The choice of the app's language. The surface says the app's own
   * languages (`languages`, only when there are more than one) and the one
   * shown; the list offers `Match my device`, then those languages. The
   * choice in force is the one kept on this device when it is one of them.
   * A choice made here is held for this shell too, for a device that keeps
   * nothing.
   */
  let offered: readonly string[] = [];
  let shownLanguage: string | null = null;
  let chosenHere: string | null | undefined;
  let infoLanguage: LanguageRow | undefined;
  const readKept = (): string | null => {
    try {
      return keptTag(store()?.getItem(languageKey));
    } catch {
      return null;
    }
  };
  const languageOffer = (): LanguageOffer | null => {
    if (!offersLanguage || offered.length < 2) return null;
    const kept = chosenHere !== undefined ? chosenHere : readKept();
    return { languages: offered, chosen: kept !== null && offered.includes(kept) ? kept : '', shown: shownLanguage };
  };
  const chooseLanguage = (language: string | null): void => shell.setLanguage(language);
  /** Shows the Language button in the bar and the row in App info while there is a choice, each with the choice in force. */
  const drawLanguage = (): void => {
    const offer = languageOffer();
    if (offer === null) {
      if (globe.parentNode !== null) {
        globe.remove();
        setAttr(nav, 'data-language', false);
      }
    } else {
      fillLanguageOptions(e, languageSelect, offer);
      // Beside App info and before it in reading order; where the frame has no App info, at the end of the bar.
      const before = withInfo && infoButton.parentNode === nav ? infoButton : tip.parentNode === nav ? tip : null;
      if (globe.parentNode !== nav || globe.nextSibling !== before) nav.insertBefore(globe, before);
      setAttr(nav, 'data-language', true);
    }
    infoLanguage?.update(offer);
  };
  languageSelect.addEventListener('change', () => {
    hideTip();
    chooseLanguage(languageSelect.value === '' ? null : languageSelect.value);
  });

  const onSurface = (s: ResolvedSurface): void => {
    if (disposed) return;
    // The surface before the first one arrives says nothing of the app: the form given at the start stays until then.
    if (s.revision > 0) drawForm(s.form === 'card' ? 'card' : 'page');
    // The surface says the app's language and direction (the painter sets them on the app's region); the frame's own
    // readers (the sheet, the notices) follow.
    if (s.language !== undefined || s.direction !== undefined) {
      told = appLanguage(s, told.direction === null ? {} : { language: told.language, direction: told.direction });
      surfaced = true;
    }
    design = s.design;
    drawDesign();
    drawSections(s.sections, s.navigation ?? null);
    offered = Array.isArray(s.languages) ? s.languages.filter((tag): tag is string => keptTag(tag) !== null).slice(0, 64) : [];
    shownLanguage = typeof s.language === 'string' ? s.language : null;
    drawLanguage();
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
          appName: () => quotedName(identity.name, 120),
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
          ...(options.notifications === undefined ? {} : { notifications: { source: options.notifications, browser: notices.browser, identity: () => identity } }),
          language: () => {
            const offer = languageOffer();
            if (offer === null || disposed) return null;
            infoLanguage = languageRow(e, offer, chooseLanguage);
            return infoLanguage.element;
          },
        });
        control.dialog.classList.add('oad-info-dialog');
        infoRenamed = panel.renamed;
        return { content: panel.content, labelledBy: panel.titleId, initialFocus: panel.heading };
      },
    });
    infoOpen = handle;
    setAttr(infoButton, 'aria-expanded', 'true');
    void handle.result.then(() => {
      infoOpen = undefined;
      infoLanguage = undefined;
      infoRenamed = undefined;
      setAttr(infoButton, 'aria-expanded', null);
    });
  };
  infoButton.addEventListener('click', () => openInfo());

  /** What the host draws in the app's region over a connection can be used again. */
  const release = (): void => {
    if (!lost && !ended && !returning) root.holdApp(false);
  };

  const showClosed = (text: string): void => {
    if (disposed) return;
    frame.setAttribute('data-state', 'closed');
    release();
    main.replaceChildren(h('div', { class: 'oad-shell-closed oad-hosted', attrs: { dir: 'ltr', lang: 'en' } }, hostLine(e, 'Shown by this computer'), h('p', { class: 'oad-shell-closed-text' }, exactString(text, 600))));
  };

  const showTurnedOff = (needed: readonly TurnedOffPermission[], turnOn?: (keys: string[]) => void | Promise<void>, others = false): void => {
    if (disposed) return;
    const list = (Array.isArray(needed) ? needed : []).filter((n) => n !== null && typeof n === 'object' && typeof n.key === 'string').slice(0, 20);
    frame.setAttribute('data-state', 'closed');
    const app = quotedName(identity.name);
    const one = list.length === 1;
    // What someone else answers for is said without naming it.
    const elsewhere = others === true ? 'Something else it needs was turned off by the person who answers for it.' : null;
    const lead = list.length === 0
      ? `${app} did not open because something it needs was turned off by the person who answers for it.`
      : turnOn === undefined
        ? `${app} did not open because ${one ? 'something it needs is' : 'things it needs are'} turned off, and ${one ? 'it' : 'they'} could not be turned on here:`
        : `${app} did not open because ${one ? 'something it needs is' : 'things it needs are'} turned off:`;
    const items = list.length === 0 ? null : h('ul', { class: 'oad-lines oad-shell-closed-list' }, ...list.map((n) => h('li', { attrs: { 'data-permission': clean(n.key, 120) } }, ordered(e, clean(n.title, 200).trim() || titleCase(clean(n.key, 120))))));
    const box = h('div', { class: 'oad-shell-closed oad-hosted', attrs: { 'data-closed': 'turned-off', dir: 'ltr', lang: 'en' } }, hostLine(e, 'Shown by this computer'), h('p', { class: 'oad-shell-closed-text' }, lead), items, list.length > 0 && elsewhere !== null ? h('p', { class: 'oad-shell-closed-text', attrs: { 'data-note': 'others' } }, elsewhere) : null);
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
    release();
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
    device,
    notices,
    get identity() {
      return { ...identity };
    },
    setIdentity(app, shown) {
      identity = { name: clean(app.name ?? identity.name, 120) || identity.name, icon: app.icon === undefined ? identity.icon : app.icon };
      if (shown !== undefined && shown !== null && typeof shown === 'object') {
        told = appLanguage({ language: shown.language ?? null, direction: shown.direction === 'rtl' ? 'rtl' : 'ltr' });
        // Until a surface arrives the frame is the app's region: it turns with the app from the first moment.
        if (!surfaced) setAppLanguage(root.app, told);
        if (design !== undefined) drawDesign();
      }
      drawIdentity();
    },
    setLanguage(language) {
      if (disposed) return;
      const chosen = language === null ? null : keptTag(language);
      if (language !== null && chosen === null) return;
      try {
        if (chosen === null) store()?.removeItem(languageKey);
        else store()?.setItem(languageKey, chosen);
      } catch {
        // Not kept on this device: the choice still holds for this session.
      }
      chosenHere = chosen;
      drawLanguage();
      try {
        options.onLanguage?.(chosen);
      } catch {
        // A failing callback changes nothing here.
      }
    },
    keptLanguage() {
      return readKept();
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
      surfaced = false;
      // The painter is told the language the frame holds now, until the session's own surface says it.
      const { language: _language, direction: _direction, ...given } = { ...(options.paint ?? {}), ...(paint ?? {}) } as MountOptions;
      const opts: MountOptions = { ...given, language: told.language, ...(told.direction === null ? {} : { direction: told.direction }) };
      const userSimplified = opts.onSimplified;
      painted = mount(next, root, {
        ...opts,
        container: main,
        appName: () => identity.name,
        foot,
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
    showTurnedOff: (needed, turnOn, others) => showTurnedOff(needed, turnOn, others),
    setConnection(online) {
      if (!disposed && !online) {
        // The view that stays on screen is inert and loads nothing more until a view is drawn again over a connection.
        lost = true;
        root.holdApp(true);
        stopLoading();
      } else lost = false;
      if (returning) return;
      banner.replaceChildren(online ? '' : CONNECTION_LOST_WORDS);
      banner.hidden = online;
    },
    showReturning() {
      if (ended || disposed) return;
      returning = true;
      frame.setAttribute('data-state', 'returning');
      root.holdApp(true);
      stopLoading();
      banner.replaceChildren(RETURNING_WORDS);
      banner.hidden = false;
    },
    showStoppedLooking() {
      if (ended || disposed) return;
      returning = true;
      frame.setAttribute('data-state', 'returning');
      root.holdApp(true);
      stopLoading();
      banner.replaceChildren(STOPPED_LOOKING_WORDS);
      banner.hidden = false;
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
      notices.dispose();
      main.removeEventListener('pointerdown', onPress, true);
      main.removeEventListener('keydown', onPress, true);
      win?.removeEventListener('resize', edges);
      navSizes?.disconnect();
      modeChanges?.disconnect();
      root.dispose();
    },
  };
  return shell;
}

/** A language tag as a choice is kept: letters, digits and hyphens, at most 35 characters; `null` for anything else. */
function keptTag(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 35 && /^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$/.test(value) ? value : null;
}

/** What the notices are given: where the notifications are kept, the app's name and icon, and the way to the list. */
function notifyOptions(options: ShellOptions, identity: () => AppIdentity, language: () => string | null, openInfo: (part: InfoPart) => void): Parameters<typeof createNotices>[1] {
  return { ...(options.notifications === undefined ? {} : { source: options.notifications }), identity: () => ({ ...identity(), language: language() }), openList: () => openInfo('notifications') };
}

/** The person whose App info this is, when the source says. */
function youOf(info: AppInfoSource | undefined): string | undefined {
  const you = info?.you;
  return typeof you === 'string' ? you : undefined;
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
  /** A person's name by id, in place of the name the session gives, for who allowed a permission. Asked only of ids the session itself names. */
  nameOf?: (id: string) => string | undefined;
  /** Adds the host's own view of the log (`records`), for App info's developer part. Default off. */
  developer?: boolean;
}

/** What App info reads, from a session on a runtime in the page. */
export function appInfoFromApp(app: App, host: Host, options: LocalInfoOptions = {}): AppInfoSource {
  const ref = app.ref;
  const me = app.session.person?.id;
  return {
    ...(me === undefined ? {} : { you: me }),
    explanation: () => explain(app.linked),
    // Who allowed each and when, exactly as the session says it: the person themselves or the owner, and otherwise no one.
    permissions(): PermissionEntry[] {
      return app.grants().map((r) => {
        const by = r.allowedBy;
        const allowedBy: PermissionEntry['allowedBy'] = by === undefined ? null : { id: by.id, name: options.nameOf?.(by.id) ?? by.name, you: by.you };
        return { key: r.key, name: r.name, part: r.part, status: r.status, byUse: r.byUse, contained: r.contained, ...(r.notAsked === undefined ? {} : { notAsked: r.notAsked }), required: r.required, personal: r.personal, answerable: r.answerable, ...(r.request === undefined ? {} : { request: r.request }), allowedBy, allowedAt: r.allowedAt ?? null };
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
    // Who uses the instance, what happened and the report, exactly as this person's session reads them.
    people: (after) => app.people(after === undefined ? {} : { after }),
    activity: (after) => app.audit(after === undefined ? { order: 'newest' } : { order: 'newest', after }),
    report: () => app.currentReport(),
    // The host's own view of the log, for the developer option only.
    ...(options.developer === true ? { records: () => host.audit.query({ app: ref }) } : {}),
  };
}

export interface LocalAppOptions extends ShellOptions {
  /** The runtime host. Its approver and interaction host should be `router`'s, so the sheet and the person's steps reach this shell. */
  host: Host;
  /**
   * The definition to load. It may carry the bytes of its pictures (`data` in
   * its `assets`): they are taken out and kept for the life of the mount, and
   * the app is loaded from the definition without them. A definition whose
   * pictures are more than every host accepts (core section 18.1), or whose
   * `data` breaks a rule, does not open, and the shell says why.
   */
  definition: unknown;
  /**
   * Bytes of pictures held elsewhere, for assets that came without `data`.
   * The bytes the mount took from its definitions are looked at first. An
   * answer is checked against the entry (digest and type) before it is used,
   * once for each digest.
   */
  assetSource?: AssetSource;
  /** Who loads it, on which instance and device. */
  load: LoadOptions;
  /** Routes what the host asks this person to this shell. */
  router?: ShellRouter;
  /** The providers' file store, for images the app shows and files the person chooses. */
  files?: FileStore;
  /**
   * The registry, for the presenter's default design system and for the
   * included definitions of the app's parts. It should be the registry the
   * runtime host reads: the included definitions found in it are taken apart
   * like the definition, so a part shows its own pictures.
   */
  registry?: Registry;
  /** Further options of the presenter's session (control models, limits). */
  session?: Omit<SessionOptions, 'controls' | 'registry' | 'acceptFiles'>;
  /** For App info: a person's name by id, in place of the name the session gives for who allowed a permission. */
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

/** The bytes as base64, in pieces small enough for any engine's argument limit. */
function base64(bytes: Uint8Array): string | undefined {
  const encode = (globalThis as { btoa?: (text: string) => string }).btoa;
  if (encode === undefined) return undefined;
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return encode(text);
}

/** The largest file a person's choice adds to the store, as the interaction host's own bound. */
const MAX_FILE_BYTES = 25 * 1024 * 1024;

/** Options of `fileAccessFor`. */
export interface FileAccessOptions {
  /** The largest file a person's choice adds, in bytes. Default and most 25 MiB. */
  maxFileBytes?: number;
  /** `data` for `data:` addresses, for a page whose policy refuses `blob:`. Default `blob`. */
  addresses?: 'blob' | 'data';
  /** Bytes of pictures the caller holds, by digest, such as those `splitAssets` took from the definition. */
  assetBytes?: ReadonlyMap<string, Uint8Array>;
  /** Bytes of pictures held elsewhere, asked after `assetBytes`. Every answer is checked against the entry before it is used. */
  assetSource?: AssetSource;
}

/**
 * File access for one app instance: addresses for the pictures the app
 * carries and for images in the providers' file store, and chosen files added
 * as handed over by the person.
 *
 * An asset reference (`asset:<name>`) is resolved in the definition of the
 * part that draws it (`from.part`, the app itself when absent): the entry of
 * that name, its digest, the bytes for it (from `assetBytes`, then from
 * `assetSource`, checked against the entry's digest and type), and an address
 * typed by the entry's `type`. An asset with no bytes that fit gives no
 * address. Any other value is a reference the file store issued to this app.
 *
 * Addresses are `blob:` addresses (or `data:` addresses, with
 * `addresses: 'data'`), kept by the part and the value and released by
 * `dispose`. Without a store, only pictures the app carries are shown and no
 * file can be added. A file larger than `maxFileBytes` (default 25 MiB, the
 * interaction host's bound) is refused, and nothing of that choice is added.
 */
export function fileAccessFor(store: FileStore | undefined, app: App, options: FileAccessOptions = {}): FileAccess & { dispose(): void } {
  const urls = new Map<string, string>();
  const pending = new Map<string, Promise<string | undefined>>();
  const doc = globalThis as { URL?: typeof URL; Blob?: typeof Blob };
  const dataAddresses = options.addresses === 'data';
  const maxBytes = typeof options.maxFileBytes === 'number' && Number.isFinite(options.maxFileBytes) && options.maxFileBytes > 0 ? Math.min(options.maxFileBytes, MAX_FILE_BYTES) : MAX_FILE_BYTES;
  const pictures = new AssetBytes(new Map(options.assetBytes ?? []), options.assetSource);
  let disposed = false;
  const address = (bytes: Uint8Array, mediaType: string): string | undefined => {
    if (dataAddresses) {
      const text = base64(bytes);
      return text === undefined ? undefined : `data:${mediaType};base64,${text}`;
    }
    if (doc.URL?.createObjectURL !== undefined && doc.Blob !== undefined) return doc.URL.createObjectURL(new doc.Blob([bytes as BlobPart], { type: mediaType }));
    return undefined;
  };
  const keep = (key: string, url: string | undefined): string | undefined => {
    if (url === undefined) return undefined;
    if (disposed) {
      if (!dataAddresses) doc.URL?.revokeObjectURL?.(url);
      return undefined;
    }
    urls.set(key, url);
    return url;
  };
  const access: FileAccess & { dispose(): void } = {
    url(uri, from) {
      if (disposed || typeof uri !== 'string') return undefined;
      const part = Array.isArray(from?.part) ? from.part.filter((p): p is string => typeof p === 'string') : [];
      const key = JSON.stringify([part, uri]);
      const known = urls.get(key);
      if (known !== undefined) return known;
      if (looksLikeAssetRef(uri)) {
        let found: ReturnType<typeof assetEntryAt>;
        try {
          found = assetEntryAt(app.linked, part, uri);
        } catch {
          found = undefined;
        }
        if (found === undefined) return undefined;
        const entry = found.entry;
        const waiting = pending.get(key);
        if (waiting !== undefined) return waiting;
        const made = pictures.get(entry).then((bytes) => (bytes === undefined || disposed ? undefined : keep(key, address(bytes, entry.type))));
        pending.set(key, made);
        void made.finally(() => pending.delete(key));
        return made;
      }
      if (store === undefined) return undefined;
      const f = store.resolve(uri, app.ref);
      if (f === undefined || !IMAGE_TYPES.has(f.mediaType)) return undefined;
      return keep(key, address(f.bytes, f.mediaType));
    },
    dispose() {
      disposed = true;
      if (!dataAddresses) for (const u of urls.values()) doc.URL?.revokeObjectURL?.(u);
      urls.clear();
    },
  };
  if (store !== undefined) {
    access.add = async (chosen) => {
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
    };
  }
  return access;
}

/**
 * The definition of an app and of every part it includes from `registry`,
 * each taken apart (`takeApartAssets`): the definition without picture bytes
 * and the bytes of them all by digest, or why one of them is refused.
 */
function takeApartWithParts(definition: unknown, registry: Registry | undefined): { ok: true; definition: unknown; bytes: Map<string, Uint8Array> } | { ok: false; message: string } {
  const root = takeApartAssets(definition, 'The app');
  if (!root.ok) return root;
  const bytes = new Map(root.bytes);
  if (registry === undefined || root.definition === null || typeof root.definition !== 'object') return { ok: true, definition: root.definition, bytes };
  let linked: Linked | undefined;
  try {
    linked = link(root.definition as Definition, registry).linked;
  } catch {
    linked = undefined;
  }
  const seen = new Set<unknown>();
  const visit = (l: Linked): string | undefined => {
    for (const part of Object.values(l.parts)) {
      if (seen.has(part.definition)) continue;
      seen.add(part.definition);
      const id = (part.definition as { id?: unknown }).id;
      const taken = takeApartAssets(part.definition, `The included app ${JSON.stringify(typeof id === 'string' ? id.slice(0, 200) : 'without an id')}`);
      if (!taken.ok) return taken.message;
      for (const [d, b] of taken.bytes) if (!bytes.has(d)) bytes.set(d, b);
      const deeper = visit(part);
      if (deeper !== undefined) return deeper;
    }
    return undefined;
  };
  const refused = linked === undefined ? undefined : visit(linked);
  return refused === undefined ? { ok: true, definition: root.definition, bytes } : { ok: false, message: refused };
}

/**
 * What a load that failed on a decline says (`LoadResult.declined`), as the
 * notice that the app did not open shows it: the requests this person may
 * turn on, each titled as the permission sheet titles it, and whether
 * something else was declined by the person who answers for it. Undefined
 * when the load did not fail on a decline.
 */
export function declinedPermissions(declined: DeclinedAtLoad | undefined | null): { needed: TurnedOffPermission[]; others: boolean } | undefined {
  if (declined === undefined || declined === null || typeof declined !== 'object') return undefined;
  const requests = Array.isArray(declined.requests) ? declined.requests : [];
  const needed: TurnedOffPermission[] = [];
  for (const r of requests.slice(0, 20)) {
    if (r === null || typeof r !== 'object' || typeof r.key !== 'string') continue;
    let title: string;
    try {
      title = permissionTitle(r, typeof r.name === 'string' ? r.name : r.key);
    } catch {
      title = titleCase(clean(r.key, 120));
    }
    needed.push({ key: r.key, title });
  }
  const others = declined.others === true;
  return needed.length === 0 && !others ? undefined : { needed, others };
}

/** Whether a failed load left a required request unanswered (the person said "Not now"). */
function leftUnanswered(loaded: LoadResult): boolean {
  if (loaded.ok) return false;
  const items = Array.isArray(loaded.report?.items) ? loaded.report.items : [];
  return items.some((i) => i !== null && typeof i === 'object' && i.kind === 'grant' && i.status === 'missing' && i.note === 'not asked yet' && (i.detail as { required?: unknown } | undefined)?.required === true);
}

/**
 * Loads an app on a runtime in the page and draws it in a new shell in
 * `container`. When it does not open because required permissions stand
 * turned off, the shell names them and offers to turn them on: that press
 * loads it again with `LoadOptions.allow` naming them, and `app`, `session`
 * and `loaded` then follow the new load.
 */
export async function mountLocalApp(container: Element, options: LocalAppOptions): Promise<LocalApp> {
  // The door: the definition and the included ones are taken apart before anything else reads them.
  const taken = takeApartWithParts(options.definition, options.registry);
  const meta = (options.definition as { meta?: { name?: unknown; icon?: unknown } } | null)?.meta;
  const rawName = typeof meta?.name === 'string' ? meta.name : undefined;
  const appKey = options.appKey ?? (typeof (options.definition as { id?: unknown } | null)?.id === 'string' ? (options.definition as { id: string }).id : undefined);
  let app: App | undefined;
  // Until the app is loaded, its name and language as its session will show them, by the same rule (the sheet may
  // come first): from the person's languages the session is given, else this browser's, and the language chosen.
  const shownBefore = (choice: string | null): { name: string; language: string; direction: 'ltr' | 'rtl' } | undefined => {
    if (rawName === undefined) return undefined;
    try {
      const setting = languageSetting(options.definition as Definition, options.load.env?.languages ?? pageLanguages(), choice);
      return setting.language === null ? undefined : { name: fixedText(options.definition as Definition, rawName, setting.language), language: setting.language, direction: setting.direction };
    } catch {
      // A definition the load refuses: the name stays as written.
      return undefined;
    }
  };
  const named = shownBefore(options.load.env?.language ?? null);
  const shell = createShell(container, {
    ...options,
    app: { name: named?.name ?? rawName ?? options.app?.name, icon: typeof meta?.icon === 'string' ? meta.icon : (options.app?.icon ?? null) },
    sections: options.sections ?? sectionsOf(options.definition),
    form: options.form ?? surfaceForm(options.definition),
    ...(appKey === undefined ? {} : { appKey }),
    // The person's choice of language goes to the app's session, which turns the app in place.
    onLanguage: (language) => {
      try {
        app?.setEnvironment({ language });
      } catch {
        // A session that has ended takes nothing more.
      }
      options.onLanguage?.(language);
    },
  });
  // The language the person chose here before, kept on this device: the session opens in it.
  const kept = shell.keptLanguage();
  const load: LoadOptions = kept === null || (options.load.env !== undefined && Object.hasOwn(options.load.env, 'language')) ? options.load : { ...options.load, env: { ...(options.load.env ?? {}), language: kept } };
  const first = load === options.load ? named : shownBefore(load.env?.language ?? null);
  if (first !== undefined) shell.setIdentity({ name: first.name }, { language: first.language, direction: first.direction });
  const personId = options.load.principal.kind === 'person' ? options.load.principal.id : undefined;
  const unroute = options.router !== undefined && personId !== undefined ? options.router.add(personId, shell) : undefined;
  let loaded!: LoadResult;
  let session: LocalSession | undefined;
  /** Stops following the language of the session drawn now. */
  let unfollow: (() => void) | undefined;
  let access: (FileAccess & { dispose(): void }) | undefined;
  let gone = false;

  const open = async (allow: readonly string[] | undefined): Promise<void> => {
    if (!taken.ok) {
      loaded = { ok: false, report: { ok: false, items: [] }, diagnostics: [], error: { code: 'document.invalid', message: taken.message } } as unknown as LoadResult;
      shell.showClosed(`${quotedName(shell.identity.name)} did not open: ${clean(taken.message, 600)}`);
      return;
    }
    let result: LoadResult;
    try {
      result = await options.host.load(taken.definition, allow === undefined ? load : { ...load, allow: [...(load.allow ?? []), ...allow] });
    } catch (err) {
      result = { ok: false, report: { ok: false, items: [] }, diagnostics: [], error: { code: 'action.failed', message: err instanceof Error ? err.message : String(err) } } as LoadResult;
    }
    if (gone) {
      if (result.ok) await result.app.dispose();
      return;
    }
    loaded = result;
    if (!result.ok) {
      const off = declinedPermissions(result.declined);
      if (off !== undefined) {
        // Allowed once from here and still off: this person cannot turn them on, so the button is not offered again.
        const tried = allow !== undefined && off.needed.some((n) => allow.includes(n.key));
        shell.showTurnedOff(off.needed, tried || off.needed.length === 0 ? undefined : (keys) => open(keys), off.others);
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
    // The app's name and language from its session: at once, and again whenever the language it is shown in changes.
    unfollow?.();
    unfollow = undefined;
    if (rawName !== undefined && opened.language().language !== null) {
      let shownLanguage: string | null | undefined;
      const follow = (): void => {
        const now = opened.language();
        if (now.language === shownLanguage) return;
        shownLanguage = now.language;
        shell.setIdentity({ name: opened.fixedText(rawName) }, now);
      };
      follow();
      unfollow = made.subscribe(() => follow());
    }
    access?.dispose();
    access = fileAccessFor(files, opened, { assetBytes: taken.bytes, ...(options.assetSource === undefined ? {} : { assetSource: options.assetSource }) });
    // The presenter's surface says when, and why, the session ended; the shell shows it from there.
    shell.connect(made, appInfoFromApp(opened, options.host, { ...(options.nameOf === undefined ? {} : { nameOf: options.nameOf }), developer: options.developer === true }), { files: access });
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
      unfollow?.();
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
  /** It did not open because required permissions stand declined: the failed load's `declined`, as the runtime gave it. */
  | { declined: DeclinedAtLoad }
  /** It did not open for another reason, in the host's words. */
  | { closed: string };

export interface RemoteAppOptions extends ShellOptions {
  /** The channel to the presenter session served by the host process (`serveSession` on the other side). Omitted when the load failed. */
  transport?: ViewTransport;
  /** What App info reads, over the host's own channel. */
  info?: AppInfoSource;
  /**
   * The load failed because required permissions stand declined: the failed
   * load's `declined` (`LoadResult.declined`), as the runtime gave it. The
   * shell names the requests this person may turn on instead of connecting,
   * offers to turn them on when `reopen` is given, and says without naming
   * anything when something else was declined by the person who answers for it.
   */
  declined?: DeclinedAtLoad;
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
    const off = 'declined' in r ? declinedPermissions(r.declined) : undefined;
    if (off !== undefined) {
      const again = off.needed.some((n) => tried.includes(n.key));
      shell.showTurnedOff(off.needed, reopen === undefined || again || off.needed.length === 0 ? undefined : turnOn(tried), off.others);
      return;
    }
    shell.showClosed('closed' in r && typeof r.closed === 'string' ? r.closed : `${quotedName(shell.identity.name)} did not open.`);
  };
  if (options.transport !== undefined) shell.connect(connectSession(options.transport), options.info);
  else if (options.declined !== undefined) show({ declined: options.declined }, []);
  return shell;
}
