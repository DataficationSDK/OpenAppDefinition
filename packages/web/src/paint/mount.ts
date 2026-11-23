/**
 * The painter: draws a session's resolved view into a host root's app
 * region and reports what the person did, by key.
 *
 * It reconciles rather than rebuilds. Every node is drawn once per key and
 * updated in place for each new tree; a container's elements are moved only
 * when their order changed, and focus, the caret and selection of a text
 * field are put back if a move disturbed them. A renderer that throws is
 * contained to its node, which is then drawn as a placeholder.
 *
 * It sends only what the tree offers: an event the node lists, or a prop the
 * node lets a painter write, always for the key of the node drawn. It never
 * evaluates anything from the definition and never touches the runtime.
 *
 * Fields being typed in: a text field sends its value after a pause in
 * typing (and at once on blur, on Enter and before any other request of the
 * view). While a value it sent has not been answered, or a typed value is
 * still waiting, the tree's value for that field is not written into it, so
 * a tree that echoes an earlier value cannot undo typing. Once every value
 * it sent has been answered, the field shows the tree's value again, so an
 * app that clears or rewrites a field is seen.
 */
import { applyTokens, familyValue, tokenProperty } from '../theme.ts';
import { clean, elements, setAttr, uniqueId } from '../dom.ts';
import type { HostRoot } from '../root.ts';
import type { Json, ResolvedView, SessionResult, ViewNode, ViewSession } from '@openappdefinition/view';
import { coreRenderers } from '../controls/index.ts';
import { iconElement } from '../controls/icons.ts';
import { createFormats } from './format.ts';
import { MAX_DEPTH, isNode, isPlain } from './tree.ts';
import { installFonts } from './fonts.ts';
import type { ControlRenderer, ControlView, Formats, MountOptions, Mounted, Pacer, RenderContext, RequestOptions, SimplifiedPart } from './types.ts';

const TOKEN_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const HEX = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;
const MAX_MESSAGES = 3;

interface NodeView {
  key: string;
  kind: string;
  node: ViewNode;
  view: ControlView;
  parent: NodeView | undefined;
  depth: number;
  containers: Set<Element>;
  pacers: Set<PacerImpl>;
  pending: number;
  failed: boolean;
  disposed: boolean;
}

class PacerImpl implements Pacer {
  private waiting: { value: unknown } | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inflight = 0;
  private stopped = false;
  private readonly send: (value: unknown) => Promise<SessionResult | undefined>;
  private readonly idle: (() => void) | undefined;
  private readonly delay: number;

  constructor(send: (value: unknown) => Promise<SessionResult | undefined>, idle: (() => void) | undefined, delay: number) {
    this.send = send;
    this.idle = idle;
    this.delay = delay;
  }

  get busy(): boolean {
    return this.waiting !== undefined || this.inflight > 0;
  }

  set(value: unknown): void {
    if (this.stopped) return;
    this.waiting = { value };
    this.clearTimer();
    // Over a slow link one value at a time is on its way; the newest waits for the answer.
    if (this.inflight === 0) this.timer = setTimeout(() => this.flush(), this.delay);
  }

  flush(): void {
    this.clearTimer();
    const w = this.waiting;
    if (w === undefined || this.stopped) return;
    this.waiting = undefined;
    this.inflight++;
    let p: Promise<unknown>;
    try {
      p = this.send(w.value);
    } catch {
      p = Promise.resolve();
    }
    void p.then(
      () => this.answered(),
      () => this.answered(),
    );
  }

  cancel(): void {
    this.clearTimer();
    this.waiting = undefined;
  }

  stop(): void {
    this.cancel();
    this.stopped = true;
  }

  private answered(): void {
    this.inflight--;
    if (this.stopped) return;
    if (this.waiting !== undefined) {
      if (this.inflight === 0) {
        this.clearTimer();
        this.timer = setTimeout(() => this.flush(), this.delay);
      }
      return;
    }
    if (this.inflight === 0) {
      try {
        this.idle?.();
      } catch {
        // Bringing the field up to date is best effort.
      }
    }
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }
}

function normalizeResult(r: unknown): SessionResult {
  if (isPlain(r) && r['ok'] === true) return { ok: true };
  const error = isPlain(r) ? r['error'] : undefined;
  const code = isPlain(error) && typeof error['code'] === 'string' ? clean(error['code'], 64) : 'view.failed';
  const message = isPlain(error) && typeof error['message'] === 'string' ? clean(error['message'], 500) : 'The request could not be completed.';
  return { ok: false, error: { code, message } };
}

function isElement(x: unknown): x is HTMLElement {
  return x !== null && typeof x === 'object' && (x as Node).nodeType === 1 && typeof (x as Element).setAttribute === 'function';
}

function deepActive(root: HostRoot): Element | null {
  let a: Element | null = root.activeElement();
  while (a !== null && a.shadowRoot !== null && a.shadowRoot.activeElement !== null) a = a.shadowRoot.activeElement;
  return a;
}

const FOCUSABLE = 'a[href], [role="link"][tabindex], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

function focusables(container: Element): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.closest('[hidden], [inert]') === null);
}

/** Draws a session into a host root's app region. */
export function mount(session: ViewSession, root: HostRoot, options: MountOptions = {}): Mounted {
  const doc = root.document;
  const e = elements(doc);
  const { h } = e;
  const renderers: Record<string, ControlRenderer> = { ...coreRenderers() };
  for (const [name, r] of Object.entries(options.renderers ?? {})) if (typeof r === 'function') renderers[name] = r;
  const formats = createFormats({ locale: options.locale, timeZone: options.timeZone, currency: options.currency });
  const delay = typeof options.inputDelayMs === 'number' && Number.isFinite(options.inputDelayMs) && options.inputDelayMs >= 0 ? Math.min(options.inputDelayMs, 5000) : 300;

  // The typefaces of the design, from the host's own origin when it says where the package's assets are served.
  if (options.assets !== undefined) installFonts(doc, options.assets);

  // The surface: a bar with the way back and the title, messages, the view, and the overlay layer.
  const titleEl = h('h1', { class: 'oad-surface-title', attrs: { tabindex: -1, dir: 'auto' } });
  const backButton = h('button', { class: 'oad-btn oad-btn--quiet oad-surface-back', attrs: { type: 'button', hidden: true, 'data-action': 'back' } }, iconElement(e, 'back'), h('span', null, 'Back'));
  const bar = h('div', { class: 'oad-surface-bar' }, backButton, titleEl);
  const messages = h('div', { class: 'oad-surface-messages', attrs: { 'aria-live': 'assertive' } });
  const content = h('div', { class: 'oad-surface-content' });
  const empty = h('p', { class: 'oad-muted oad-surface-empty', attrs: { hidden: true } }, 'There is nothing to show here.');
  const overlays = h('div', { class: 'oad-surface-overlays' });
  const main = h('div', { class: 'oad-surface-main' }, bar, messages, content, empty);
  const surface = h('div', { class: 'oad-surface', attrs: { 'data-oad-surface': true } }, main, overlays);
  root.app.appendChild(surface);

  let disposed = false;
  let current: ResolvedView | undefined;
  let designText = '';
  let lastView: string | null | undefined;
  const maps = new WeakMap<Element, Map<string, NodeView>>();
  const pacers = new Set<PacerImpl>();
  const reported = new Set<string>();
  let seen = new Set<string>();
  let afterPaint: (() => void)[] = [];
  let noteItems: SimplifiedPart[] = [];
  let simplified: readonly SimplifiedPart[] = Object.freeze([]);
  let notesShown = '[]';

  const reportRender = (v: { key: string; node: ViewNode }, message: string): void => {
    if (reported.has(v.key)) return;
    reported.add(v.key);
    const detail = { key: v.key, control: v.node.control, message: clean(message, 300) };
    if (options.onRenderError !== undefined) {
      try {
        options.onRenderError(detail);
      } catch {
        // A failing callback changes nothing here.
      }
    } else {
      (globalThis as { console?: { warn(...a: unknown[]): void } }).console?.warn('A control could not be drawn and is shown as a placeholder.', detail);
    }
  };

  const showMessage = (error: { code: string; message: string }): void => {
    if (disposed) return;
    if (options.onError !== undefined) {
      try {
        options.onError({ code: error.code, message: error.message });
      } catch {
        // A failing callback changes nothing here.
      }
      return;
    }
    const text = clean(error.message, 500);
    for (const m of Array.from(messages.children)) if (m.getAttribute('data-message') === text) m.remove();
    const item = h(
      'div',
      { class: 'oad-notice oad-notice--danger oad-surface-message', attrs: { 'data-message': text, 'data-code': clean(error.code, 64) } },
      h('span', { class: 'oad-notice-mark', attrs: { 'aria-hidden': 'true' } }, '!'),
      h('p', { class: 'oad-grow' }, h('span', { class: 'oad-strong' }, 'That did not work. '), text),
    );
    const dismiss = h('button', { class: 'oad-btn oad-btn--quiet oad-btn--small oad-icon-btn', attrs: { type: 'button', 'aria-label': 'Dismiss this message' }, on: { click: () => item.remove() } }, iconElement(e, 'close'));
    item.append(dismiss);
    messages.prepend(item);
    while (messages.children.length > MAX_MESSAGES) messages.lastElementChild?.remove();
  };

  const flushAll = (): void => {
    for (const p of [...pacers]) p.flush();
  };

  const track = (v: NodeView | undefined, run: () => Promise<SessionResult>, opts: RequestOptions | undefined): Promise<SessionResult> => {
    if (v !== undefined) {
      v.pending++;
      v.view.element.setAttribute('data-oad-pending', '');
    }
    let p: Promise<SessionResult>;
    try {
      p = Promise.resolve(run());
    } catch (err) {
      p = Promise.reject(err);
    }
    return p.then(normalizeResult, (): SessionResult => ({ ok: false, error: { code: 'view.failed', message: 'The request could not be sent.' } })).then((r) => {
      if (v !== undefined) {
        v.pending--;
        if (v.pending <= 0 && !v.disposed) v.view.element.removeAttribute('data-oad-pending');
      }
      if (!r.ok && !disposed) {
        const report = opts?.report;
        const show = report === undefined ? true : typeof report === 'function' ? report(r.error) : report;
        if (show) showMessage(r.error);
      }
      return r;
    });
  };

  // Dialogs drawn inside the app region.
  const modals: HTMLElement[] = [];
  const modalReturn = new Map<HTMLElement, Element | null>();
  const applyInert = (): void => {
    const top = modals[modals.length - 1];
    setAttr(main, 'inert', top !== undefined);
    for (const o of Array.from(overlays.children)) {
      const active = modals.includes(o as HTMLElement);
      setAttr(o, 'inert', active && o !== top);
    }
    surface.toggleAttribute('data-oad-modal', top !== undefined);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    const top = modals[modals.length - 1];
    if (top === undefined || event.key !== 'Tab') return;
    const list = focusables(top);
    if (list.length === 0) {
      event.preventDefault();
      return;
    }
    const active = deepActive(root);
    const first = list[0] as HTMLElement;
    const last = list[list.length - 1] as HTMLElement;
    const inside = active !== null && top.contains(active);
    if (event.shiftKey && (!inside || active === first)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (!inside || active === last)) {
      event.preventDefault();
      first.focus();
    }
  };
  const onFocusIn = (event: FocusEvent): void => {
    const top = modals[modals.length - 1];
    const target = event.target as Element | null;
    if (top === undefined || target === null || top.contains(target)) return;
    (focusables(top)[0] ?? top).focus();
  };
  surface.addEventListener('keydown', onKeyDown);
  surface.addEventListener('focusin', onFocusIn);

  const placeholderView = (v: NodeView, reason: 'placeholder' | 'missing' | 'failed' | 'malformed'): ControlView => {
    const label = h('span', { class: 'oad-strong' });
    const why = h('span', { class: 'oad-small oad-muted' });
    const element = h('div', { class: 'oad-placeholder', attrs: { role: 'note' } }, iconElement(e, 'info'), h('span', { class: 'oad-placeholder-text' }, label, why));
    return {
      element,
      update(node) {
        const l = typeof node.accessibility?.label === 'string' && node.accessibility.label.trim() !== '' ? clean(node.accessibility.label, 200) : 'A part of this app';
        label.textContent = l;
        why.textContent = reason === 'failed' || reason === 'malformed' ? 'could not be drawn here.' : 'cannot be shown by this host.';
        setAttr(element, 'data-oad-placeholder', reason);
      },
    };
  };

  const kindOf = (node: ViewNode): string => {
    if (node.control === null) return '#placeholder';
    return Object.hasOwn(renderers, node.control) ? node.control : `#missing:${node.control}`;
  };

  const markCommon = (v: NodeView): void => {
    const el = v.view.element;
    const node = v.node;
    el.setAttribute('data-oad-key', node.key);
    if (node.control !== null) el.setAttribute('data-oad-control', node.control);
    else el.removeAttribute('data-oad-control');
    setAttr(el, 'hidden', node.hidden || el.hasAttribute('data-oad-self-hidden'));
    const degraded = node.replaced !== null || node.degraded.length > 0;
    setAttr(el, 'data-oad-degraded', degraded);
    setAttr(el, 'data-oad-replaced', node.replaced === null ? null : clean(node.replaced.by, 32));
    if (degraded && !node.hidden) {
      const label = node.accessibility.label !== null && node.accessibility.label.trim() !== '' ? clean(node.accessibility.label, 120) : 'A part of this view';
      const key = node.key;
      if (node.replaced !== null && node.replaced.by !== 'placeholder') noteItems.push({ key, label, note: node.replaced.by === 'fallback' ? 'is shown with the app’s simpler alternative.' : 'is shown with a simpler control.' });
      else if (node.replaced !== null) noteItems.push({ key, label, note: 'cannot be shown by this host.' });
      if (node.degraded.length > 0) noteItems.push({ key, label, note: `is shown with less detail: ${node.degraded.map((d) => clean(d, 200)).join('; ')}` });
    }
  };

  const disposeView = (v: NodeView): void => {
    if (v.disposed) return;
    v.disposed = true;
    for (const c of v.containers) {
      const m = maps.get(c);
      if (m !== undefined) for (const child of m.values()) disposeView(child);
      maps.delete(c);
    }
    for (const p of v.pacers) {
      p.stop();
      pacers.delete(p);
    }
    try {
      v.view.dispose?.();
    } catch {
      // Disposal is best effort.
    }
    v.view.element.remove();
  };

  const contextFor = (v: NodeView): RenderContext => {
    const ctx: RenderContext = {
      e,
      document: doc,
      node: () => v.node,
      can: (name) => !v.disposed && !v.node.hidden && !v.node.disabled && v.node.events.includes(name),
      canWrite: (prop) => !v.disposed && !v.node.hidden && !v.node.disabled && Object.hasOwn(v.node.writable, prop),
      handles: (name) => v.node.handled.includes(name),
      event(name, payload, opts) {
        if (disposed || !ctx.can(name)) return Promise.resolve(undefined);
        flushAll();
        const body = isPlain(payload) ? payload : {};
        return track(v, () => session.event(v.node.key, name, body), opts);
      },
      input(prop, value, opts) {
        if (disposed || !ctx.canWrite(prop)) return Promise.resolve(undefined);
        flushAll();
        return track(v, () => session.input(v.node.key, prop, value), opts);
      },
      pacer(send, idle) {
        const p = new PacerImpl(send, idle, delay);
        v.pacers.add(p);
        pacers.add(p);
        return p;
      },
      flush: flushAll,
      children: (container, nodes) => reconcile(container, nodes, v),
      ancestor(control) {
        for (let p = v.parent; p !== undefined; p = p.parent) if (p.node.control === control) return p.node;
        return undefined;
      },
      depth(control) {
        let n = 0;
        for (let p = v.parent; p !== undefined; p = p.parent) if (p.node.control === control) n++;
        return n;
      },
      ancestors() {
        const out: ViewNode[] = [];
        for (let p = v.parent; p !== undefined; p = p.parent) out.push(p.node);
        return out;
      },
      format: formats as Formats,
      files: options.files,
      currency: formats.defaultCurrency,
      colorVar(name, fallback = '--oad-ui-text') {
        const fb = /^--oad-[a-z0-9-]{1,64}$/.test(fallback) ? fallback : '--oad-ui-text';
        if (typeof name !== 'string' || !TOKEN_NAME.test(name)) return `var(${fb})`;
        return `var(${tokenProperty('color', name)}, var(${fb}))`;
      },
      colorValue(name, fallback) {
        const colors = isPlain(current?.design?.tokens?.color) ? (current!.design.tokens.color as Record<string, unknown>) : {};
        const pick = (n: unknown): string | undefined => {
          if (typeof n !== 'string' || !Object.hasOwn(colors, n)) return undefined;
          const c = colors[n];
          return typeof c === 'string' && HEX.test(c) ? c : undefined;
        };
        return pick(name) ?? pick(fallback) ?? '#808080';
      },
      fontFamily(token = 'body') {
        const types = isPlain(current?.design?.tokens?.type) ? (current!.design.tokens.type as Record<string, unknown>) : {};
        const t = Object.hasOwn(types, token) ? types[token] : undefined;
        return familyValue(isPlain(t) ? t['family'] : undefined) ?? 'system-ui, sans-serif';
      },
      icon: (name, label) => iconElement(e, name, label),
      id: (prefix) => uniqueId(prefix.replace(/[^a-z0-9-]/gi, '').slice(0, 24) || 'n'),
      overlays,
      modal(overlay) {
        if (!modals.includes(overlay)) {
          modalReturn.set(overlay, deepActive(root));
          modals.push(overlay);
          applyInert();
        }
        return () => {
          const i = modals.indexOf(overlay);
          if (i < 0) return;
          modals.splice(i, 1);
          applyInert();
          const back = modalReturn.get(overlay) ?? null;
          modalReturn.delete(overlay);
          if (!disposed && back !== null && back.isConnected && typeof (back as HTMLElement).focus === 'function') {
            try {
              (back as HTMLElement).focus();
            } catch {
              // The element can no longer take focus.
            }
          }
        };
      },
      afterPaint: (fn) => {
        afterPaint.push(fn);
      },
      direction() {
        try {
          return doc.defaultView?.getComputedStyle(surface).direction === 'rtl' ? 'rtl' : 'ltr';
        } catch {
          return 'ltr';
        }
      },
      notify: (error) => showMessage(error),
    };
    return ctx;
  };

  const createView = (node: ViewNode, parent: NodeView | undefined): NodeView => {
    const v: NodeView = { key: node.key, kind: kindOf(node), node, view: undefined as unknown as ControlView, parent, depth: (parent?.depth ?? 0) + 1, containers: new Set(), pacers: new Set(), pending: 0, failed: false, disposed: false };
    const kind = v.kind;
    if (kind === '#placeholder') v.view = placeholderView(v, 'placeholder');
    else if (kind.startsWith('#missing:')) v.view = placeholderView(v, 'missing');
    else {
      try {
        v.view = (renderers[kind] as ControlRenderer)(contextFor(v));
        if (v.view === null || typeof v.view !== 'object' || typeof v.view.update !== 'function' || !isElement(v.view.element)) throw new Error('the renderer returned no drawing');
        v.view.update(node);
      } catch (err) {
        failView(v, err);
        return v;
      }
    }
    try {
      if (!v.failed && (kind === '#placeholder' || kind.startsWith('#missing:'))) v.view.update(node);
    } catch (err) {
      failView(v, err);
      return v;
    }
    markCommon(v);
    return v;
  };

  const failView = (v: NodeView, err: unknown): void => {
    reportRender(v, err instanceof Error ? err.message : String(err));
    const old = v.view as ControlView | undefined;
    // Whatever the failed drawing created inside is let go.
    for (const c of v.containers) {
      const m = maps.get(c);
      if (m !== undefined) for (const child of m.values()) disposeView(child);
      maps.delete(c);
    }
    v.containers.clear();
    for (const p of v.pacers) {
      p.stop();
      pacers.delete(p);
    }
    v.pacers.clear();
    try {
      old?.dispose?.();
    } catch {
      // Disposal is best effort.
    }
    v.failed = true;
    v.kind = '#failed';
    v.view = placeholderView(v, 'failed');
    v.view.update(v.node);
    if (old !== undefined && isElement(old.element) && old.element.parentNode !== null) old.element.replaceWith(v.view.element);
    markCommon(v);
  };

  const updateView = (v: NodeView, node: ViewNode): void => {
    v.node = node;
    try {
      v.view.update(node);
    } catch (err) {
      failView(v, err);
      return;
    }
    markCommon(v);
  };

  const malformed = (key: string, parent: NodeView | undefined): NodeView => {
    const node: ViewNode = {
      key, pointer: '', part: [], id: null, control: null, replaced: null, degraded: [], accessibility: { role: 'note', label: null, keyboard: [] },
      variant: null, props: {}, hidden: false, disabled: false, events: [], handled: [], writable: {}, problems: [], blocked: [], display: null, children: [], slots: {},
    };
    const v: NodeView = { key, kind: '#malformed', node, view: undefined as unknown as ControlView, parent, depth: (parent?.depth ?? 0) + 1, containers: new Set(), pacers: new Set(), pending: 0, failed: true, disposed: false };
    v.view = placeholderView(v, 'malformed');
    v.view.update(node);
    markCommon(v);
    return v;
  };

  function reconcile(container: Element, nodes: readonly ViewNode[], parent: NodeView | undefined): void {
    if (disposed || parent?.disposed === true) return;
    const before = maps.get(container) ?? new Map<string, NodeView>();
    if (parent !== undefined) parent.containers.add(container);
    const next = new Map<string, NodeView>();
    const order: NodeView[] = [];
    const list = Array.isArray(nodes) ? nodes : [];
    const depth = (parent?.depth ?? 0) + 1;
    for (const raw of list) {
      if (!isNode(raw) || depth > MAX_DEPTH) {
        const key = `#malformed:${order.length}`;
        if (parent !== undefined) reportRender({ key: `${parent.key}/${key}`, node: parent.node }, depth > MAX_DEPTH ? 'the view is nested too deeply' : 'a node of the tree is malformed');
        const old = before.get(key);
        const v = old !== undefined && old.kind === '#malformed' ? old : malformed(key, parent);
        next.set(key, v);
        order.push(v);
        continue;
      }
      if (seen.has(raw.key) || next.has(raw.key)) {
        reportRender({ key: `#duplicate:${raw.key}`, node: raw }, 'two nodes of the tree have the same key; the second is not drawn');
        continue;
      }
      seen.add(raw.key);
      let v = before.get(raw.key);
      if (v !== undefined && v.kind !== kindOf(raw) && !(v.failed && v.kind === '#failed' && v.node.control === raw.control)) {
        disposeView(v);
        v = undefined;
      }
      if (v === undefined) v = createView(raw, parent);
      else updateView(v, raw);
      next.set(raw.key, v);
      order.push(v);
    }
    for (const [k, v] of before) if (!next.has(k) || next.get(k) !== v) disposeView(v);
    maps.set(container, next);
    let cursor = container.firstChild;
    for (const v of order) {
      const el = v.view.element;
      if (el === cursor) cursor = cursor.nextSibling;
      else container.insertBefore(el, cursor);
    }
  }

  const paint = (view: ResolvedView): void => {
    if (disposed) return;
    if (!isPlain(view)) return;
    current = view;
    seen = new Set();
    noteItems = [];
    const active = deepActive(root);
    const selection = active !== null && 'selectionStart' in active ? { start: (active as HTMLInputElement).selectionStart, end: (active as HTMLInputElement).selectionEnd, dir: (active as HTMLInputElement).selectionDirection } : undefined;

    // Design tokens of the app's own design system, applied to the surface only.
    const design = isPlain(view.design) ? view.design : undefined;
    const text = JSON.stringify(design ?? null);
    if (text !== designText) {
      designText = text;
      applyTokens(surface, isPlain(design?.tokens) ? design!.tokens : {});
      const mode = typeof design?.mode === 'string' ? design.mode : 'light';
      surface.setAttribute('data-mode', mode === 'dark' ? 'dark' : mode === 'light' ? 'light' : 'other');
    }

    const title = typeof view.title === 'string' ? clean(view.title, 200) : '';
    if (titleEl.textContent !== title) titleEl.textContent = title;
    setAttr(titleEl, 'hidden', title === '');
    setAttr(backButton, 'hidden', view.canGoBack !== true);
    setAttr(bar, 'hidden', title === '' && view.canGoBack !== true);

    const rootNode = view.root;
    reconcile(content, rootNode === null || rootNode === undefined ? [] : [rootNode], undefined);
    setAttr(empty, 'hidden', rootNode !== null && rootNode !== undefined);

    // Parts drawn in a simpler form are not described inside the app's view: they are handed to whoever mounted
    // the painter, so the host can say so in its own interface. The callback runs only when the list changes.
    const noteText = JSON.stringify(noteItems.slice(0, 50));
    if (noteText !== notesShown) {
      notesShown = noteText;
      simplified = Object.freeze(noteItems.slice(0, 50).map((x) => Object.freeze({ ...x })));
      if (options.onSimplified !== undefined) {
        try {
          options.onSimplified(simplified);
        } catch {
          // A failing callback changes nothing here.
        }
      }
    }

    // Focus survives moves; a new view moves focus to its title when focus was in the surface.
    if (active !== null && active.isConnected && surface.contains(active) && deepActive(root) !== active && typeof (active as HTMLElement).focus === 'function') {
      try {
        (active as HTMLElement).focus({ preventScroll: true });
        if (selection !== undefined && selection.start !== null && selection.end !== null) (active as HTMLInputElement).setSelectionRange(selection.start, selection.end, selection.dir ?? 'none');
      } catch {
        // Not every field has a selection.
      }
    }
    const viewName = typeof view.view === 'string' ? view.view : null;
    if (lastView !== undefined && viewName !== lastView) {
      const focusWasHere = active === null || !active.isConnected || surface.contains(active);
      if (focusWasHere && title !== '') afterPaint.push(() => titleEl.focus({ preventScroll: false }));
    }
    lastView = viewName;
    const jobs = afterPaint;
    afterPaint = [];
    for (const fn of jobs) {
      try {
        fn();
      } catch {
        // Focus moves are best effort.
      }
    }
  };

  let scheduled = false;
  let latest: ResolvedView | undefined;
  const schedule = (view: ResolvedView): void => {
    latest = view;
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (latest !== undefined) paint(latest);
    });
  };

  backButton.addEventListener('click', () => {
    if (disposed) return;
    flushAll();
    void track(undefined, () => session.back(), undefined);
  });

  // The host's mode decides the app's mode.
  let modeAsked: string | null | undefined;
  const syncMode = (): void => {
    if (disposed) return;
    const m = root.mode === 'light' ? null : root.mode;
    if (m === modeAsked) return;
    modeAsked = m;
    void track(undefined, () => session.setMode(m), { report: false });
  };
  const Observer = doc.defaultView?.MutationObserver;
  const observer = Observer === undefined ? undefined : new Observer(() => syncMode());
  observer?.observe(root.element, { attributes: true, attributeFilter: ['data-mode'] });

  let initial: ResolvedView | undefined;
  try {
    initial = session.current();
  } catch {
    initial = undefined;
  }
  if (initial !== undefined) {
    paint(initial);
    const d = isPlain(initial.design) ? initial.design : undefined;
    modeAsked = typeof d?.mode === 'string' ? d.mode : null;
  }
  syncMode();
  const unsubscribe = session.subscribe((view) => schedule(view));

  return {
    get simplified() {
      return simplified;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        unsubscribe();
      } catch {
        // Nothing more to stop.
      }
      observer?.disconnect();
      surface.removeEventListener('keydown', onKeyDown);
      surface.removeEventListener('focusin', onFocusIn);
      const m = maps.get(content);
      if (m !== undefined) for (const v of m.values()) disposeView(v);
      maps.delete(content);
      for (const p of pacers) p.stop();
      pacers.clear();
      modals.splice(0);
      surface.remove();
    },
  };
}

/** For tests and renderers: the tree value as JSON. */
export type { Json };
