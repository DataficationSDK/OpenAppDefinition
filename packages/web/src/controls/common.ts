/**
 * Pieces shared by the core renderers: the label, hint and problem text of
 * an input, tone words and marks, and keyboard helpers. Every text from a
 * node is cleaned and becomes a text node.
 */
import { clean, setAttr } from '../dom.ts';
import { hostWords, knownDirection, ordered, showHostWords, showOrdered } from '../text-order.ts';
import type { SessionResult, ViewNode } from '@openappdefinition/view';
import type { RenderContext } from '../paint/types.ts';
import { field, str } from '../paint/tree.ts';

export const CORE = 'org.openappdefinition.core:';
export const FORM = `${CORE}form`;

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';
export const TONES: readonly Tone[] = ['neutral', 'info', 'success', 'warning', 'danger'];

/** A mark that carries a tone's meaning without colour. */
export const TONE_MARK: Record<Tone, string> = { neutral: '', info: 'i', success: '✓', warning: '!', danger: '!' };
/** The tone in words, for assistive technology. */
export const TONE_WORDS: Record<Tone, string> = { neutral: '', info: 'Information', success: 'Success', warning: 'Warning', danger: 'Problem' };
export const TONE_ICON: Record<Tone, string> = { neutral: 'info', info: 'info', success: 'success', warning: 'warning', danger: 'error' };

/** Text of a prop, cleaned for display. */
export function text(node: ViewNode, prop: string, max = 2000): string {
  return clean(str(node.props, prop) ?? '', max);
}

/** The node's accessible label, cleaned. */
/**
 * Whether a control is drawn in a cell of a table whose cell columns all
 * have a header: the header already names what the control is about, so the
 * control shows no label of its own (it keeps it for assistive technology),
 * and cells do not repeat the row's name.
 */
export function inHeadedCell(ctx: RenderContext): boolean {
  const table = ctx.ancestor('org.openappdefinition.core:table');
  if (table === undefined) return false;
  const columns = table.props['columns'];
  if (!Array.isArray(columns)) return false;
  const custom = columns.filter((c) => c !== null && typeof c === 'object' && (c as { format?: unknown }).format === 'custom');
  return custom.length > 0 && custom.every((c) => typeof (c as { label?: unknown }).label === 'string' && ((c as { label: string }).label.trim() !== ''));
}

export function labelOf(node: ViewNode, fallback = ''): string {
  const l = node.accessibility?.label;
  return typeof l === 'string' && l.trim() !== '' ? clean(l, 300) : fallback;
}

/** Sets an element's text only when it changed, so selection and screen readers are not disturbed. */
export function setText(el: Element, value: string): void {
  if (el.textContent !== value) el.textContent = value;
}

/** Whether problems of an input are shown now: always for the author's own error, otherwise once touched or after its form tried to submit. */
export function showProblems(ctx: RenderContext, node: ViewNode, touched: boolean): boolean {
  if (node.problems.some((p) => p.code === 'error')) return true;
  if (touched) return true;
  const form = ctx.ancestor(FORM);
  return form !== undefined && field(form.display, 'attempted') === true;
}

/**
 * Whether an input is shown as required: `required` means a value must be
 * given before an enclosing form can submit, so an input says it only inside
 * a form. The words beside the label and `aria-required` both follow this,
 * so a screen reader announces what the page shows.
 */
export function requiredShown(ctx: RenderContext, required: boolean): boolean {
  return required && ctx.ancestor(FORM) !== undefined;
}

export interface FieldShell {
  readonly wrapper: HTMLElement;
  readonly label: HTMLElement;
  readonly hint: HTMLElement;
  readonly error: HTMLElement;
  /** Ids the control should name in `aria-describedby`. */
  describedBy(): string | null;
  /** Brings label, hint and problems up to date; returns whether the input is shown as invalid. */
  /** `note` is a sentence of the host's own, shown after the app's hint. */
  update(node: ViewNode, options: { label: string; hint?: string; note?: string; touched: boolean; required?: boolean }): boolean;
}

/**
 * The frame of a form field: a visible label tied to the control, an
 * optional hint, and problem text tied to the control for screen readers.
 * `labelTag` is `label` for a single control, `legend` inside a fieldset or
 * `span` when the caller ties the name itself.
 */
export function fieldShell(ctx: RenderContext, controlId: string, labelTag: 'label' | 'legend' | 'span' = 'label'): FieldShell {
  const { h } = ctx.e;
  const hintId = ctx.id('hint');
  const errorId = ctx.id('error');
  const labelId = ctx.id('label');
  const requiredMark = h('span', { class: 'oad-required' });
  const labelText = h('span', null);
  const label =
    labelTag === 'label'
      ? h('label', { class: 'oad-label', attrs: { for: controlId, id: labelId } }, labelText, requiredMark)
      : labelTag === 'legend'
        ? h('legend', { class: 'oad-label', attrs: { id: labelId } }, labelText, requiredMark)
        : h('span', { class: 'oad-label', attrs: { id: labelId } }, labelText, requiredMark);
  const hint = h('p', { class: 'oad-help', attrs: { id: hintId, hidden: true } });
  const error = h('p', { class: 'oad-error', attrs: { id: errorId, hidden: true } });
  const wrapper = h('div', { class: 'oad-field' }, label, hint);
  let hasHint = false;
  let hasError = false;
  return {
    wrapper,
    label,
    hint,
    error,
    describedBy: () => [hasHint ? hintId : null, hasError ? errorId : null].filter((x) => x !== null).join(' ') || null,
    update(node, o) {
      showOrdered(ctx.e, labelText, o.label, knownDirection(node, '/label'));
      // The space stays outside the host's words, so it parts them from the label in either direction.
      const required = requiredShown(ctx, o.required === true);
      if (required && requiredMark.childNodes.length === 0) requiredMark.replaceChildren(' ', hostWords(ctx.e, '(required)'));
      else if (!required && requiredMark.firstChild !== null) requiredMark.replaceChildren();
      const hintText = o.hint ?? '';
      const note = o.note ?? '';
      hasHint = hintText !== '' || note !== '';
      if (note === '') showOrdered(ctx.e, hint, hintText, knownDirection(node, '/hint'));
      else hint.replaceChildren(...(hintText === '' ? [] : [ordered(ctx.e, hintText, knownDirection(node, '/hint')), ' ']), hostWords(ctx.e, note));
      setAttr(hint, 'hidden', !hasHint);
      const shown = node.problems.length > 0 && showProblems(ctx, node, o.touched);
      hasError = shown;
      error.replaceChildren();
      if (shown) {
        // The author's own message is the app's text; every other problem is said in the host's words.
        const said = node.problems.map((p, i) => [i > 0 ? ' ' : '', p.code === 'error' ? ordered(ctx.e, clean(p.message, 300)) : hostWords(ctx.e, clean(p.message, 300))]);
        error.append(h('span', { class: 'oad-error-mark', attrs: { 'aria-hidden': 'true' } }, '!'), ' ', ...said.flat());
      }
      setAttr(error, 'hidden', !shown);
      if (error.parentNode === null) wrapper.append(error);
      return shown;
    },
  };
}

/** Sets `aria-describedby` and `aria-invalid` on a control. */
export function describe(el: Element, shell: FieldShell, invalid: boolean): void {
  setAttr(el, 'aria-describedby', shell.describedBy());
  setAttr(el, 'aria-invalid', invalid ? 'true' : null);
}

/** Moves among items with arrow keys, Home and End; returns the new position or undefined when the key is not one of them. */
export function arrowMove(event: KeyboardEvent, index: number, count: number, axis: 'vertical' | 'horizontal', rtl: boolean): number | undefined {
  if (count === 0) return undefined;
  const next = axis === 'vertical' ? 'ArrowDown' : rtl ? 'ArrowLeft' : 'ArrowRight';
  const prev = axis === 'vertical' ? 'ArrowUp' : rtl ? 'ArrowRight' : 'ArrowLeft';
  switch (event.key) {
    case next:
      return Math.min(count - 1, index + 1);
    case prev:
      return Math.max(0, index - 1);
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return undefined;
  }
}

/** Whether an event started on an interactive element inside a row or item, which keeps its own meaning. */
export function fromInteractive(event: Event, boundary: Element): boolean {
  let t = event.target as Element | null;
  while (t !== null && t !== boundary) {
    const tag = t.localName;
    if (tag === 'button' || tag === 'a' || tag === 'input' || tag === 'select' || tag === 'textarea' || tag === 'label' || t.getAttribute('role') === 'link' || t.getAttribute('contenteditable') !== null) return true;
    t = t.parentElement;
  }
  return false;
}

/**
 * Keeps one element per id in `container`, in the order of `items`:
 * elements of ids seen before are updated in place and moved only when out
 * of order, new ids get a new element, and elements of ids no longer listed
 * are dropped. A repeated id is drawn once.
 */
export function keyed<T>(
  container: Element,
  map: Map<string, HTMLElement>,
  items: readonly { id: string; item: T }[],
  make: (item: T, id: string) => HTMLElement,
  update: (el: HTMLElement, item: T, position: number) => void,
  drop: (el: HTMLElement) => void,
): void {
  const next = new Map<string, HTMLElement>();
  const order: HTMLElement[] = [];
  for (const { id, item } of items) {
    if (next.has(id)) continue;
    const el = map.get(id) ?? make(item, id);
    next.set(id, el);
    order.push(el);
    update(el, item, order.length - 1);
  }
  for (const [id, el] of map) {
    if (next.get(id) !== el) {
      drop(el);
      el.remove();
    }
  }
  map.clear();
  for (const [id, el] of next) map.set(id, el);
  let cursor = container.firstChild;
  for (const el of order) {
    if (el === cursor) cursor = cursor.nextSibling;
    else container.insertBefore(el, cursor);
  }
}

/**
 * Whether the person has worked on an input's current value. Problems of an
 * untouched input wait until its form tries to submit. A value the app sets
 * itself (not one the person sent), such as a field cleared after a
 * successful submit, makes the input untouched again.
 */
export class Touched {
  value = false;
  private seen: string | undefined;
  private readonly sent = new Set<string>();

  touch(): void {
    this.value = true;
  }

  /** Sends a value the person chose, remembering it as theirs. */
  send(ctx: RenderContext, v: unknown): Promise<SessionResult | undefined> {
    if (this.sent.size > 50) this.sent.clear();
    this.sent.add(JSON.stringify(v ?? null));
    return sendValue(ctx, v);
  }

  /** Looks at the tree's value; `busy` while values of the person's are still on their way. */
  observe(v: unknown, busy: boolean): void {
    const k = JSON.stringify(v ?? null);
    // The answer to a request can arrive before the tree that holds the sent value, so sent values are kept until the app sets one of its own.
    if (!busy && this.seen !== undefined && k !== this.seen && !this.sent.has(k)) {
      this.value = false;
      this.sent.clear();
    } else if (!busy && this.sent.has(k)) {
      // The tree now holds what the person sent: earlier values of theirs no longer count.
      this.sent.clear();
    }
    this.seen = k;
  }
}

/** Sends a new value of an input: as a write of `value` where the node allows it, otherwise as its `change` event. */
export function sendValue(ctx: RenderContext, value: unknown): Promise<SessionResult | undefined> {
  if (ctx.canWrite('value')) return ctx.input('value', value);
  return ctx.event('change', { value });
}

/** The value as text for a table cell or chart label, by the column's format. */
/** Fraction digits a number is written with, at most 3. */
function fractionDigits(n: number): number {
  if (!Number.isFinite(n) || Number.isInteger(n)) return 0;
  const m = /\.(\d+)/.exec(n.toFixed(6).replace(/0+$/, ''));
  return m === null ? 0 : Math.min(3, (m[1] as string).length);
}

/**
 * The decimals the numbers of one column share, so they line up: money
 * keeps two decimals in a column where any amount has cents and is whole
 * where none has (whether or not the column names its currency); other
 * numbers take the most decimals any of them has. Undefined for other
 * formats.
 */
export function columnDigits(format: string, values: readonly unknown[]): number | undefined {
  if (format !== 'number' && format !== 'currency') return undefined;
  let most = 0;
  for (const v of values) if (typeof v === 'number') most = Math.max(most, fractionDigits(v));
  return format === 'currency' ? (most > 0 ? 2 : 0) : most;
}

export function formatCell(ctx: RenderContext, value: unknown, format: string, currency: unknown, digits?: number): string {
  if (value === null || value === undefined) return '';
  const fixed = digits === undefined ? {} : { minimumFractionDigits: digits, maximumFractionDigits: digits };
  switch (format) {
    case 'number':
      return typeof value === 'number' ? ctx.format.number(value, 'plain', undefined, fixed) : clean(value, 500);
    case 'currency':
      return typeof value === 'number' ? ctx.format.number(value, 'currency', currency, fixed) : clean(value, 500);
    case 'percent':
      return typeof value === 'number' ? ctx.format.number(value, 'percent') : clean(value, 500);
    case 'date':
      return typeof value === 'string' ? ctx.format.date(value, 'date') : clean(value, 500);
    case 'datetime':
      return typeof value === 'string' ? ctx.format.date(value, 'datetime') : clean(value, 500);
    case 'boolean':
      return value === true ? 'Yes' : value === false ? 'No' : clean(value, 500);
    default:
      if (typeof value === 'string') return clean(value, 2000);
      if (typeof value === 'number' || typeof value === 'boolean') return String(value);
      return clean(JSON.stringify(value), 500);
  }
}
