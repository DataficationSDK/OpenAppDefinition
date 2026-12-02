/**
 * Input controls, each with a native form control where one fits, a real
 * label, and hint and problem text tied to the control with
 * `aria-describedby`. Values are sent as writes of `value` (or the `change`
 * event where the node offers no write); text is sent at a pace, discrete
 * choices at once. When a request is refused the control shows the tree's
 * value again.
 */
import { clean, exactString, setAttr, setStyle } from '../dom.ts';
import { hostWords, knownDirection, showHostWords, showOrdered } from '../text-order.ts';
import { contrastRatio } from '../theme.ts';
import { PALETTE_LIMIT, choiceForm, choiceKey, choiceOptions, optionMark as markOf } from '@openappdefinition/view';
import type { ChoiceForm, ChoiceValue, Json, SessionResult, ViewNode } from '@openappdefinition/view';
import type { ControlRenderer, RenderContext } from '../paint/types.ts';
import { bool, field, fieldNum, fieldStr, int, isPlain, list, num, oneOf, str } from '../paint/tree.ts';
import { fromZoned, isIsoDate, isIsoStamp, isIsoTime, pad2, zonedParts } from '../paint/format.ts';
import { Touched, describe, fieldShell, inHeadedCell, keyed, labelOf, requiredShown, sendValue, setText } from './common.ts';
import { hasIcon } from './icons.ts';

/** The words for the person a failed `files.add` carries in its `words`, cleaned and bounded, or undefined when it carries none. */
function failureWords(err: unknown): string | undefined {
  const words = err !== null && typeof err === 'object' ? (err as { words?: unknown }).words : undefined;
  if (typeof words !== 'string') return undefined;
  const text = clean(words, 600).replace(/\s+/g, ' ').trim();
  return text === '' ? undefined : text;
}

/** Writes a field's value without moving the caret relative to the end of the text. */
function writeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string, focused: boolean): void {
  if (el.value === value) return;
  if (!focused) {
    el.value = value;
    return;
  }
  const fromEnd = el.value.length - (el.selectionEnd ?? el.value.length);
  el.value = value;
  const pos = Math.max(0, value.length - fromEnd);
  try {
    el.setSelectionRange(pos, pos);
  } catch {
    // Not every input type has a selection.
  }
}

function isFocused(el: Element): boolean {
  const root = el.getRootNode() as Document | ShadowRoot;
  return root.activeElement === el;
}

/** After a refusal the tree may not change, so the control is brought back to the tree's value itself. */
function resyncOnRefusal(p: Promise<SessionResult | undefined>, resync: () => void): void {
  void p.then((r) => {
    if (r === undefined || !r.ok) resync();
  });
}

const TEXT_TYPES: Record<string, string> = { text: 'text', email: 'email', phone: 'tel', url: 'url', secret: 'password' };
const INPUT_MODES: Record<string, string> = { email: 'email', phone: 'tel', url: 'url' };

export const textInput: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const id = ctx.id('text');
  const shell = fieldShell(ctx, id);
  let control: HTMLInputElement | HTMLTextAreaElement | undefined;
  let multiline: boolean | undefined;
  const touch = new Touched();
  // Whether the field counts as touched for showing problems. It follows the person's touch only while the tree
  // holds what the field shows: leaving the field (pressing a button below it) while a value is still on its way
  // shows no problem about the old value, so nothing under the pointer moves between press and release.
  let shownTouched = false;
  let composing = false;
  const pacer = ctx.pacer(
    (v) => touch.send(ctx, v),
    () => sync(ctx.node()),
  );

  const attach = (el: HTMLInputElement | HTMLTextAreaElement): void => {
    el.addEventListener('input', () => {
      if (composing) return;
      pacer.set(el.value === '' ? null : el.value);
    });
    el.addEventListener('compositionstart', () => {
      composing = true;
    });
    el.addEventListener('compositionend', () => {
      composing = false;
      pacer.set(el.value === '' ? null : el.value);
    });
    el.addEventListener('blur', () => {
      touch.touch();
      pacer.flush();
      sync(ctx.node());
    });
    el.addEventListener('keydown', (event) => {
      if ((event as KeyboardEvent).key === 'Enter' && el.localName === 'input') pacer.flush();
    });
  };

  const sync = (node: ViewNode): void => {
    if (control === undefined) return;
    const v = str(node.props, 'value') ?? '';
    // The tree's problems describe the tree's value. While the field holds another (still on its way, or being
    // composed), whether they are shown does not change.
    const stale = pacer.busy || composing;
    if (!pacer.busy && !composing) writeValue(control, v, isFocused(control));
    touch.observe(str(node.props, 'value') ?? null, pacer.busy || composing);
    shownTouched = stale ? shownTouched : touch.value;
    const invalid = shell.update(node, { label: labelOf(node), hint: clean(str(node.props, 'hint') ?? '', 500), touched: shownTouched, required: bool(node.props, 'required') });
    describe(control, shell, invalid);
  };

  return {
    element: shell.wrapper,
    update(node) {
      const ml = bool(node.props, 'multiline');
      if (ml !== multiline) {
        multiline = ml;
        const next = ml ? h('textarea', { class: 'oad-input', attrs: { id } }) : h('input', { class: 'oad-input', attrs: { id } });
        attach(next);
        if (control !== undefined) {
          next.value = control.value;
          control.replaceWith(next);
        } else shell.wrapper.insertBefore(next, shell.hint.nextSibling);
        control = next;
      }
      const c = control as HTMLInputElement | HTMLTextAreaElement;
      const kind = oneOf(node.props['kind'], ['text', 'email', 'phone', 'url', 'secret'], 'text');
      if (c.localName === 'input') {
        setAttr(c, 'type', TEXT_TYPES[kind] ?? 'text');
        // A telephone number, an email address and a web address read left to right in an app of either direction.
        setAttr(c, 'dir', kind === 'email' || kind === 'phone' || kind === 'url' ? 'ltr' : null);
        setAttr(c, 'inputmode', INPUT_MODES[kind] ?? null);
        setAttr(c, 'autocomplete', kind === 'secret' ? 'off' : kind === 'email' ? 'email' : kind === 'phone' ? 'tel' : kind === 'url' ? 'url' : null);
        setAttr(c, 'enterkeyhint', ctx.ancestor('org.openappdefinition.core:form') !== undefined ? 'send' : null);
      }
      setAttr(c, 'spellcheck', kind === 'text' ? null : 'false');
      const maxLength = int(node.props, 'maxLength');
      setAttr(c, 'maxlength', maxLength !== undefined && maxLength > 0 ? maxLength : null);
      setAttr(c, 'aria-required', requiredShown(ctx, bool(node.props, 'required')) ? 'true' : null);
      c.disabled = node.disabled;
      sync(node);
    },
  };
};

/** Parses a number typed in the person's locale: group separators are ignored, the locale's decimal mark or a point is the decimal mark. */
export function parseLocaleNumber(text: string, locale: string): number | undefined {
  const t = text.trim();
  if (t === '') return undefined;
  let decimal = '.';
  let group = ',';
  try {
    const parts = new Intl.NumberFormat(locale).formatToParts(12345.6);
    decimal = parts.find((p) => p.type === 'decimal')?.value ?? '.';
    group = parts.find((p) => p.type === 'group')?.value ?? ',';
  } catch {
    // Use the defaults.
  }
  let s = t.replace(/[\s  ]/g, '');
  if (group !== decimal) s = s.split(group).join('');
  if (decimal !== '.') s = s.split(decimal).join('.');
  s = s.replace(/^−/, '-');
  if (!/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(s)) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

function decimals(n: number): number {
  const m = /(?:\.(\d+))?(?:e-(\d+))?$/.exec(String(n));
  return (m?.[1]?.length ?? 0) + Number(m?.[2] ?? 0);
}

/**
 * The step nearest to `n`, counting from `base` (the control's min, or 0) as
 * the presenter does, which refuses a value between steps. Kept inside
 * `min` and `max` by moving to the nearest step that is.
 */
export function snapToStep(n: number, step: number | undefined, base: number, min?: number, max?: number): number {
  if (step === undefined || !Number.isFinite(step) || step <= 0) return n;
  const digits = Math.min(10, Math.max(decimals(step), decimals(base)));
  const at = (k: number): number => Number((base + k * step).toFixed(digits));
  let k = Math.round((n - base) / step);
  if (max !== undefined && at(k) > max) k = Math.floor((max - base) / step + 1e-9);
  if (min !== undefined && at(k) < min) k = Math.ceil((min - base) / step - 1e-9);
  return at(k);
}

/**
 * A number field. It is a text field with the spinbutton role, so that a
 * value can be shown formatted for the locale (with grouping, a currency
 * symbol or a percent sign) while the person is not editing it. Percent
 * values are fractions: 0.25 is shown and typed as 25 %.
 */
export const numberInput: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const id = ctx.id('number');
  const shell = fieldShell(ctx, id);
  const unitId = ctx.id('unit');
  const before = h('span', { class: 'oad-c-adorn', attrs: { 'aria-hidden': 'true' } });
  const after = h('span', { class: 'oad-c-adorn', attrs: { 'aria-hidden': 'true' } });
  const unitWords = h('span', { class: 'oad-visually-hidden', attrs: { id: unitId } });
  const input = h('input', { class: 'oad-input oad-c-number', attrs: { id, dir: 'ltr', type: 'text', inputmode: 'decimal', role: 'spinbutton', autocomplete: 'off', spellcheck: 'false' } });
  const box = h('div', { class: 'oad-c-input-box' }, before, input, after, unitWords);
  shell.wrapper.insertBefore(box, shell.hint.nextSibling);
  const touch = new Touched();
  let shownTouched = false;
  let localProblem = false;
  const pacer = ctx.pacer(
    (v) => touch.send(ctx, v),
    () => sync(ctx.node()),
  );

  const scale = (node: ViewNode): number => (node.props['format'] === 'percent' ? 100 : 1);
  const shown = (node: ViewNode, v: number | undefined, editing: boolean): string => {
    if (v === undefined) return '';
    const s = v * scale(node);
    if (editing) {
      // While editing: digits and the locale's decimal mark, no grouping.
      const plain = Number(s.toPrecision(12));
      try {
        return new Intl.NumberFormat(ctx.format.locale, { useGrouping: false, maximumFractionDigits: 10 }).format(plain);
      } catch {
        return String(plain);
      }
    }
    const fmt = node.props['format'];
    const step = num(node.props, 'step');
    const digits = fmt === 'currency' ? 2 : step !== undefined && step > 0 && step < 1 ? Math.min(10, Math.ceil(-Math.log10(step))) : 6;
    try {
      return new Intl.NumberFormat(ctx.format.locale, { maximumFractionDigits: digits, minimumFractionDigits: fmt === 'currency' && !Number.isInteger(s) ? 2 : 0 }).format(Number(s.toPrecision(12)));
    } catch {
      return String(s);
    }
  };
  const parse = (node: ViewNode): { ok: boolean; value: number | null } => {
    const t = input.value;
    if (t.trim() === '') return { ok: true, value: null };
    const n = parseLocaleNumber(t, ctx.format.locale);
    if (n === undefined) return { ok: false, value: null };
    return { ok: true, value: snapToStep(n / scale(node), num(node.props, 'step'), num(node.props, 'min') ?? 0) };
  };
  const step = (dir: 1 | -1): void => {
    const node = ctx.node();
    const p = parse(node);
    const given = num(node.props, 'step');
    const s = given !== undefined && given > 0 ? given : 1;
    const min = num(node.props, 'min');
    const max = num(node.props, 'max');
    const from = p.ok && p.value !== null ? p.value : (min ?? 0);
    let next = snapToStep(from + dir * s, given !== undefined && given > 0 ? given : undefined, min ?? 0, min, max);
    if (min !== undefined && next < min) next = min;
    if (max !== undefined && next > max) next = max;
    input.value = shown(node, next, true);
    localProblem = false;
    pacer.set(next);
    render(node);
  };

  input.addEventListener('input', () => {
    const node = ctx.node();
    const p = parse(node);
    localProblem = !p.ok;
    if (p.ok) pacer.set(p.value);
    else pacer.cancel();
    render(node);
  });
  input.addEventListener('focus', () => {
    if (!pacer.busy) input.value = shown(ctx.node(), num(ctx.node().props, 'value'), true);
  });
  input.addEventListener('blur', () => {
    touch.touch();
    pacer.flush();
    sync(ctx.node());
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      step(event.key === 'ArrowUp' ? 1 : -1);
    } else if (event.key === 'Enter') pacer.flush();
  });

  const render = (node: ViewNode): void => {
    touch.observe(num(node.props, 'value') ?? null, pacer.busy);
    // As for text: while a value of the person's is on its way, whether the tree's problems are shown does not change.
    if (!pacer.busy) shownTouched = touch.value;
    const invalid = shell.update(node, { label: labelOf(node), hint: clean(str(node.props, 'hint') ?? '', 500), touched: shownTouched, required: bool(node.props, 'required') });
    if (localProblem) {
      shell.error.replaceChildren(h('span', { class: 'oad-error-mark', attrs: { 'aria-hidden': 'true' } }, '!'), ' This is not a number. Use digits, such as 1250.50.');
      setAttr(shell.error, 'hidden', false);
    }
    setAttr(input, 'aria-describedby', [unitWords.textContent !== '' ? unitId : null, shell.describedBy(), localProblem ? shell.error.id : null].filter((x, i, a) => x !== null && a.indexOf(x) === i).join(' ') || null);
    setAttr(input, 'aria-invalid', invalid || localProblem ? 'true' : null);
  };

  const sync = (node: ViewNode): void => {
    const v = num(node.props, 'value');
    if (!pacer.busy && !localProblem) {
      const focused = isFocused(input);
      writeValue(input, shown(node, v, focused), focused);
    }
    setAttr(input, 'aria-valuenow', v === undefined ? null : v * scale(node));
    setAttr(input, 'aria-valuetext', v === undefined ? null : ctx.format.number(v, node.props['format'], node.props['currency']));
    render(node);
  };

  return {
    element: shell.wrapper,
    update(node) {
      const fmt = oneOf(node.props['format'], ['plain', 'currency', 'percent'], 'plain');
      const k = scale(node);
      if (fmt === 'currency') {
        const c = ctx.format.currencySymbol(node.props['currency']);
        setText(c.before ? before : after, c.symbol);
        setText(c.before ? after : before, '');
        showHostWords(ctx.e, unitWords, `Amount in ${c.code}`);
      } else if (fmt === 'percent') {
        setText(before, '');
        setText(after, '%');
        showHostWords(ctx.e, unitWords, 'Percent');
      } else {
        setText(before, '');
        setText(after, '');
        showHostWords(ctx.e, unitWords, '');
      }
      setAttr(before, 'hidden', before.textContent === '');
      setAttr(after, 'hidden', after.textContent === '');
      const min = num(node.props, 'min');
      const max = num(node.props, 'max');
      setAttr(input, 'aria-valuemin', min === undefined ? null : min * k);
      setAttr(input, 'aria-valuemax', max === undefined ? null : max * k);
      setAttr(input, 'aria-required', requiredShown(ctx, bool(node.props, 'required')) ? 'true' : null);
      setAttr(input, 'enterkeyhint', ctx.ancestor('org.openappdefinition.core:form') !== undefined ? 'send' : null);
      input.disabled = node.disabled;
      sync(node);
    },
  };
};

const DATE_TYPES = { date: 'date', datetime: 'datetime-local', time: 'time' } as const;

/** A UTC timestamp as the value of a `datetime-local` field in the person's time zone. */
function toLocalField(value: string, timeZone: string | undefined): string {
  if (!isIsoStamp(value)) return '';
  const p = zonedParts(Date.parse(value), timeZone);
  return `${String(p.year).padStart(4, '0')}-${pad2(p.month)}-${pad2(p.day)}T${pad2(p.hour)}:${pad2(p.minute)}`;
}

/** The value of a `datetime-local` field as a UTC timestamp. */
function fromLocalField(value: string, timeZone: string | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (m === null) return null;
  const ms = fromZoned(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), timeZone);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().replace(/\.000Z$/, 'Z');
}

export const dateInput: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const id = ctx.id('date');
  const shell = fieldShell(ctx, id);
  const input = h('input', { class: 'oad-input oad-c-date', attrs: { id, type: 'date' } });
  shell.wrapper.insertBefore(input, shell.hint.nextSibling);
  const touch = new Touched();
  let mode: 'date' | 'datetime' | 'time' = 'date';

  const fieldValue = (v: string | undefined): string => {
    if (v === undefined) return '';
    if (mode === 'datetime') return toLocalField(v, ctx.format.timeZone);
    if (mode === 'time') return isIsoTime(v) ? v.slice(0, 5) : '';
    return isIsoDate(v) ? v : '';
  };
  const send = (): void => {
    const raw = input.value;
    let v: string | null;
    if (raw === '') v = null;
    else if (mode === 'datetime') v = fromLocalField(raw, ctx.format.timeZone);
    else v = raw;
    if (v === null && raw !== '') return;
    resyncOnRefusal(touch.send(ctx, v), () => sync(ctx.node()));
  };
  input.addEventListener('change', send);
  input.addEventListener('blur', () => {
    touch.touch();
    sync(ctx.node());
  });
  input.addEventListener('keydown', (event) => {
    // A native picker closes on Escape by itself; the key goes no further, so it never dismisses an enclosing dialog by accident.
    if (event.key === 'Escape') event.stopPropagation();
  });

  const sync = (node: ViewNode): void => {
    const v = str(node.props, 'value');
    touch.observe(v ?? null, false);
    const want = fieldValue(v);
    if (!isFocused(input) && input.value !== want) input.value = want;
    const hint = clean(str(node.props, 'hint') ?? '', 500);
    let note = '';
    if (mode === 'datetime') {
      const zone = ctx.format.timeZone ?? (() => {
        try {
          return new Intl.DateTimeFormat().resolvedOptions().timeZone;
        } catch {
          return undefined;
        }
      })();
      if (typeof zone === 'string' && zone !== '') note = `Times are in your time zone (${exactString(zone, 64)}).`;
    }
    const invalid = shell.update(node, { label: labelOf(node), hint, note, touched: touch.value, required: bool(node.props, 'required') });
    describe(input, shell, invalid);
  };

  return {
    element: shell.wrapper,
    update(node) {
      mode = oneOf(node.props['mode'], ['date', 'datetime', 'time'], 'date');
      setAttr(input, 'type', DATE_TYPES[mode]);
      const min = str(node.props, 'min');
      const max = str(node.props, 'max');
      setAttr(input, 'min', min === undefined ? null : fieldValue(min) || null);
      setAttr(input, 'max', max === undefined ? null : fieldValue(max) || null);
      setAttr(input, 'aria-required', requiredShown(ctx, bool(node.props, 'required')) ? 'true' : null);
      input.disabled = node.disabled;
      sync(node);
    },
  };
};

export const toggle: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const id = ctx.id('toggle');
  const labelId = ctx.id('toggle-label');
  const hintId = ctx.id('toggle-hint');
  // Named by its label alone and described by its hint, though both sit inside the label element that makes all of it a target.
  const input = h('input', { class: 'oad-c-switch-input', attrs: { id, type: 'checkbox', role: 'switch', 'aria-labelledby': labelId } });
  const labelText = h('span', { class: 'oad-c-switch-label', attrs: { id: labelId } });
  const hint = h('span', { class: 'oad-help oad-c-switch-hint', attrs: { id: hintId, hidden: true } });
  const state = h('span', { class: 'oad-c-switch-state oad-small oad-muted', attrs: { 'aria-hidden': 'true' } });
  const element = h('label', { class: 'oad-c-switch', attrs: { for: id } }, input, h('span', { class: 'oad-c-switch-track', attrs: { 'aria-hidden': 'true' } }), h('span', { class: 'oad-c-switch-text' }, labelText, hint), state);
  const sync = (node: ViewNode): void => {
    const on = node.props['value'] === true;
    input.checked = on;
    showHostWords(ctx.e, state, on ? 'On' : 'Off');
  };
  input.addEventListener('change', () => {
    showHostWords(ctx.e, state, input.checked ? 'On' : 'Off');
    resyncOnRefusal(sendValue(ctx, input.checked), () => sync(ctx.node()));
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      input.click();
    }
  });
  return {
    element,
    update(node) {
      showOrdered(ctx.e, labelText, labelOf(node), knownDirection(node, '/label'));
      const hintText = clean(str(node.props, 'hint') ?? '', 500);
      showOrdered(ctx.e, hint, hintText, knownDirection(node, '/hint'));
      setAttr(input, 'aria-describedby', hintText === '' ? null : hintId);
      // In a cell under a header the switch alone is shown; its label and hint stay for assistive technology.
      const cell = inHeadedCell(ctx);
      labelText.classList.toggle('oad-visually-hidden', cell);
      setAttr(hint, 'hidden', hintText === '');
      hint.classList.toggle('oad-visually-hidden', cell);
      setAttr(state, 'hidden', cell);
      input.disabled = node.disabled;
      sync(node);
    },
  };
};

/** A choice option's value: text, a number or a boolean. */
interface Option {
  /** How the page names the option: text is its own name; a number or a boolean is marked, so that 3 and "3" stay two options. */
  key: string;
  value: ChoiceValue;
  label: string;
  description: string;
  /** The option's symbol, when the host draws it. */
  icon: string | undefined;
  /** The design color the option names, as a canvas fill names one. */
  swatch: string | undefined;
}

const keyOf = choiceKey;

/** The options the page offers, as the text of a view names them too, with their texts cleaned. */
function optionsOf(node: ViewNode): Option[] {
  return choiceOptions(list(node.props, 'options'), hasIcon).map((o) => ({ key: o.key, value: o.value, label: clean(o.label ?? String(o.value), 300), description: clean(o.description ?? '', 500), icon: o.icon, swatch: o.swatch }));
}

export { PALETTE_LIMIT, choiceForm };

/** The mark an option shows before its label in the radio form, or in a palette in place of it: its color or its symbol. */
function optionMark(ctx: RenderContext, o: Option, form: ChoiceForm): Element | null {
  const mark = markOf(o, form);
  if (mark === undefined) return null;
  if (mark.kind === 'icon') return ctx.icon(mark.name);
  const el = ctx.e.h('span', { class: 'oad-c-dot', attrs: { 'aria-hidden': 'true' } });
  dotColors.set(el, mark.name);
  setStyle(el, '--oad-c-dot-color', ctx.colorValue(mark.name, 'accent'));
  return el;
}

/** The color token each color dot shows, so that a change of mode can draw it again in the new mode. */
const dotColors = new WeakMap<Element, string>();

/** Below this contrast with what is behind it a color dot is given a visible edge (the contrast WCAG asks of parts of a control). */
const DOT_CONTRAST = 3;

/** A one pixel canvas to read colors back through, made when first needed. */
interface Probe {
  make(): HTMLCanvasElement;
  g?: CanvasRenderingContext2D | null;
}

/** A CSS color as the page computes it, as `#rrggbb`, or undefined when it is transparent or cannot be read. */
function hexOf(color: string, probe: Probe): string | undefined {
  const hex = /^#[0-9a-f]{6}$/i.exec(color.trim());
  if (hex !== null) return color.trim();
  const rgb = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(color.trim());
  const byte = (v: string): string => Math.max(0, Math.min(255, Math.round(Number(v)))).toString(16).padStart(2, '0');
  if (rgb !== null) {
    const alpha = rgb[4] === undefined ? 1 : rgb[4].endsWith('%') ? Number(rgb[4].slice(0, -1)) / 100 : Number(rgb[4]);
    return alpha < 0.5 ? undefined : `#${byte(rgb[1]!)}${byte(rgb[2]!)}${byte(rgb[3]!)}`;
  }
  // Any other form (a mixed color, a named one) is read back through a one pixel canvas.
  if (probe.g === undefined) {
    try {
      const c = probe.make();
      c.width = 1;
      c.height = 1;
      probe.g = c.getContext('2d', { willReadFrequently: true });
    } catch {
      probe.g = null;
    }
  }
  const g = probe.g;
  if (g === null || g === undefined) return undefined;
  try {
    g.clearRect(0, 0, 1, 1);
    g.fillStyle = '#00000000';
    g.fillStyle = color;
    g.fillRect(0, 0, 1, 1);
    const [r, gg, b, a] = g.getImageData(0, 0, 1, 1).data;
    return (a ?? 0) < 128 ? undefined : `#${byte(String(r))}${byte(String(gg))}${byte(String(b))}`;
  } catch {
    return undefined;
  }
}

/**
 * Gives each color dot in `box` whose color has less than 3 to 1 contrast
 * with what is behind it a visible edge (`data-edge`), without changing its
 * color: the design's outline color where that has the contrast, its text
 * color where it does not (`data-edge="strong"`). What is behind a dot is
 * the nearest element around it with a background color of its own.
 */
function edgeDots(ctx: RenderContext, box: Element): void {
  const view = ctx.document.defaultView;
  if (view === null || typeof view.getComputedStyle !== 'function') return;
  const probe: Probe = { make: () => ctx.e.h('canvas') };
  for (const dot of Array.from(box.querySelectorAll<HTMLElement>('.oad-c-dot'))) {
    const fill = hexOf(dot.style.getPropertyValue('--oad-c-dot-color'), probe);
    let behind: string | undefined;
    for (let el = dot.parentElement; el !== null && behind === undefined; el = el.parentElement ?? ((el.getRootNode() as ShadowRoot).host as HTMLElement | undefined) ?? null) {
      behind = hexOf(view.getComputedStyle(el).backgroundColor, probe);
    }
    if (fill === undefined || behind === undefined || contrastRatio(fill, behind) >= DOT_CONTRAST) {
      setAttr(dot, 'data-edge', null);
      continue;
    }
    const outline = hexOf(view.getComputedStyle(dot).getPropertyValue('--oad-ui-outline'), probe);
    setAttr(dot, 'data-edge', outline !== undefined && contrastRatio(outline, behind) >= DOT_CONTRAST ? '' : 'strong');
  }
}

/**
 * Keeps the edges of the color dots in `box` right: after each drawing, and
 * when the mode or the design of the page around it changes (its nearest
 * element with `data-mode`), which changes what is behind the dots. A change
 * of the page's mode draws each dot again in the color its token has in the
 * mode the paint context gives colors in (that of a canvas around it that
 * keeps a mode of its own, or the page's).
 */
function dotEdges(ctx: RenderContext, box: Element): { check(): void; dispose(): void } {
  let watched: Element | null = null;
  let observer: MutationObserver | undefined;
  const stopHearing = ctx.onModeChange(() => {
    for (const dot of Array.from(box.querySelectorAll<HTMLElement>('.oad-c-dot'))) {
      const name = dotColors.get(dot);
      if (name !== undefined) setStyle(dot, '--oad-c-dot-color', ctx.colorValue(name, 'accent'));
    }
    if (box.isConnected) edgeDots(ctx, box);
  });
  const Observer = (ctx.document.defaultView as unknown as { MutationObserver?: typeof MutationObserver } | null)?.MutationObserver;
  const run = (): void => {
    if (!box.isConnected || box.querySelector('.oad-c-dot') === null) return;
    edgeDots(ctx, box);
    const around = box.closest('[data-mode]');
    if (around !== watched && Observer !== undefined) {
      observer?.disconnect();
      watched = around;
      if (around !== null) {
        observer = new Observer(() => edgeDots(ctx, box));
        observer.observe(around, { attributes: true, attributeFilter: ['data-mode', 'style', 'class'] });
      }
    }
  };
  return {
    check: () => ctx.afterPaint(run),
    dispose() {
      observer?.disconnect();
      observer = undefined;
      watched = null;
      stopHearing();
    },
  };
}

export const choice: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const id = ctx.id('choice');
  let mode: 'radio' | 'select' | 'swatch' | 'icon' | undefined;
  let shell = fieldShell(ctx, id, 'label');
  let select: HTMLSelectElement | undefined;
  let fieldset: HTMLFieldSetElement | undefined;
  const radios = new Map<string, HTMLElement>();
  const element = h('div', { class: 'oad-c-choice' });
  const touch = new Touched();
  const name = ctx.id('choice-group');
  const edges = dotEdges(ctx, element);

  const sync = (node: ViewNode): void => {
    // The picked option by its name in the page; the value itself is sent as the option gives it.
    const value = keyOf(field(node.props, 'value')) ?? null;
    touch.observe(value, false);
    const options = optionsOf(node);
    const wanted = choiceForm(options);
    if (wanted !== mode) {
      mode = wanted;
      element.replaceChildren();
      radios.clear();
      select = undefined;
      fieldset = undefined;
      if (wanted === 'select') {
        shell = fieldShell(ctx, id, 'label');
        select = h('select', { class: 'oad-select', attrs: { id } });
        select.addEventListener('change', () => {
          const v = select!.value === '' ? null : (optionsOf(ctx.node()).find((o) => o.key === select!.value)?.value ?? null);
          touch.touch();
          resyncOnRefusal(touch.send(ctx, v), () => sync(ctx.node()));
        });
        select.addEventListener('blur', () => {
          touch.touch();
        });
        shell.wrapper.insertBefore(select, shell.hint.nextSibling);
        element.append(shell.wrapper);
      } else if (wanted === 'radio') {
        shell = fieldShell(ctx, id, 'legend');
        const optionsBox = h('div', { class: 'oad-c-options' });
        fieldset = h('fieldset', { class: 'oad-field oad-c-choice-set', attrs: { role: 'radiogroup' } }, shell.label, shell.hint, optionsBox, shell.error);
        element.append(fieldset);
      } else {
        // A palette: the same radio group, each option drawn as its color or its symbol, its label its name and tip.
        shell = fieldShell(ctx, id, 'legend');
        const optionsBox = h('div', { class: 'oad-c-palette-row', attrs: { 'data-kind': wanted } });
        fieldset = h('fieldset', { class: 'oad-field oad-c-choice-set oad-c-palette', attrs: { role: 'radiogroup', 'data-kind': wanted } }, shell.label, shell.hint, h('div', { class: 'oad-c-palette-box' }, optionsBox), shell.error);
        element.append(fieldset);
      }
    }
    const required = bool(node.props, 'required');
    if (mode === 'select' && select !== undefined) {
      const items: { id: string; item: Option | null }[] = [];
      if (value === null || !required) items.push({ id: '\u0000none', item: null });
      for (const o of options) items.push({ id: o.key, item: o });
      const map = new Map<string, HTMLElement>();
      for (const el of Array.from(select.children) as HTMLElement[]) map.set(el.getAttribute('data-id') ?? '', el);
      keyed(
        select,
        map,
        items,
        (o, key) => h('option', { attrs: { value: o === null ? '' : o.key, 'data-id': key } }),
        (el, o) => setText(el, o === null ? (required ? 'Choose one' : 'None') : o.label),
        () => {},
      );
      if (!isFocused(select) || select.value !== (value ?? '')) select.value = value !== null && options.some((o) => o.key === value) ? value : '';
      select.disabled = node.disabled;
      setAttr(select, 'aria-required', requiredShown(ctx, required) ? 'true' : null);
      const invalid = shell.update(node, { label: labelOf(node), hint: clean(str(node.props, 'hint') ?? '', 500), touched: touch.value, required });
      describe(select, shell, invalid);
    } else if (fieldset !== undefined && (mode === 'swatch' || mode === 'icon')) {
      const kind = mode;
      const box = fieldset.querySelector('.oad-c-palette-row') as HTMLElement;
      keyed(
        box,
        radios,
        options.map((o) => ({ id: o.key, item: o })),
        (o) => {
          const rid = ctx.id('radio');
          const descId = ctx.id('radio-desc');
          const input = h('input', { class: 'oad-c-palette-input', attrs: { type: 'radio', name, id: rid, value: o.key } });
          input.addEventListener('change', () => {
            if (!input.checked) return;
            const picked = optionsOf(ctx.node()).find((x) => x.key === input.value);
            if (picked === undefined) return;
            touch.touch();
            resyncOnRefusal(touch.send(ctx, picked.value), () => sync(ctx.node()));
          });
          return h(
            'label',
            { class: 'oad-c-palette-item', attrs: { for: rid } },
            input,
            h('span', { class: 'oad-c-palette-mark' }),
            h('span', { class: 'oad-c-button-tip oad-c-palette-tip' }),
            h('span', { class: 'oad-help', attrs: { id: descId, hidden: true } }),
          );
        },
        (el, o) => {
          const input = el.querySelector('input') as HTMLInputElement;
          const mark = el.querySelector('.oad-c-palette-mark') as HTMLElement;
          const desc = el.querySelector('.oad-help') as HTMLElement;
          const drawn = optionMark(ctx, o, kind);
          if (drawn !== null) mark.replaceChildren(drawn);
          showOrdered(ctx.e, el.querySelector('.oad-c-palette-tip') as HTMLElement, o.label);
          showOrdered(ctx.e, desc, o.description);
          setAttr(input, 'aria-describedby', o.description === '' ? null : desc.id);
          input.checked = o.key === value;
          input.disabled = node.disabled;
          setAttr(el, 'data-checked', input.checked);
        },
        () => {},
      );
      const invalid = shell.update(node, { label: labelOf(node), hint: clean(str(node.props, 'hint') ?? '', 500), touched: touch.value, required });
      setAttr(fieldset, 'aria-describedby', shell.describedBy());
      setAttr(fieldset, 'aria-invalid', invalid ? 'true' : null);
      setAttr(fieldset, 'aria-required', requiredShown(ctx, required) ? 'true' : null);
      setAttr(fieldset, 'aria-labelledby', shell.label.id);
      fieldset.disabled = node.disabled;
    } else if (fieldset !== undefined) {
      const box = fieldset.querySelector('.oad-c-options') as HTMLElement;
      keyed(
        box,
        radios,
        options.map((o) => ({ id: o.key, item: o })),
        (o) => {
          const rid = ctx.id('radio');
          const descId = ctx.id('radio-desc');
          const input = h('input', { attrs: { type: 'radio', name, id: rid, value: o.key } });
          input.addEventListener('change', () => {
            if (!input.checked) return;
            const picked = optionsOf(ctx.node()).find((x) => x.key === input.value);
            if (picked === undefined) return;
            touch.touch();
            resyncOnRefusal(touch.send(ctx, picked.value), () => sync(ctx.node()));
          });
          return h(
            'label',
            { class: 'oad-check oad-c-option', attrs: { for: rid } },
            input,
            h('span', { class: 'oad-c-option-text' }, h('span', { class: 'oad-c-option-label' }), h('span', { class: 'oad-help', attrs: { id: descId, hidden: true } })),
          );
        },
        (el, o) => {
          const input = el.querySelector('input') as HTMLInputElement;
          const labelEl = el.querySelector('.oad-c-option-label') as HTMLElement;
          const desc = el.querySelector('.oad-help') as HTMLElement;
          // An option with a color or a symbol shows it before its label; one without is drawn as before.
          const mark = optionMark(ctx, o, 'radio');
          const had = el.querySelector(':scope > .oad-c-option-mark');
          if (mark === null) had?.remove();
          else if (had !== null) had.replaceChildren(mark);
          else input.after(ctx.e.h('span', { class: 'oad-c-option-mark' }, mark));
          showOrdered(ctx.e, labelEl, o.label);
          showOrdered(ctx.e, desc, o.description);
          setAttr(desc, 'hidden', o.description === '');
          setAttr(input, 'aria-describedby', o.description === '' ? null : desc.id);
          input.checked = o.key === value;
          input.disabled = node.disabled;
        },
        () => {},
      );
      const invalid = shell.update(node, { label: labelOf(node), hint: clean(str(node.props, 'hint') ?? '', 500), touched: touch.value, required });
      setAttr(fieldset, 'aria-describedby', shell.describedBy());
      setAttr(fieldset, 'aria-invalid', invalid ? 'true' : null);
      setAttr(fieldset, 'aria-required', requiredShown(ctx, required) ? 'true' : null);
      setAttr(fieldset, 'aria-labelledby', shell.label.id);
      fieldset.disabled = node.disabled;
    }
    if (mode !== 'select') edges.check();
  };
  return { element, update: sync, dispose: () => edges.dispose() };
};

export const multiChoice: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const shell = fieldShell(ctx, ctx.id('multi'), 'legend');
  const box = h('div', { class: 'oad-c-options' });
  const fieldset = h('fieldset', { class: 'oad-field oad-c-choice-set' }, shell.label, shell.hint, box, shell.error);
  const element = h('div', { class: 'oad-c-multichoice' }, fieldset);
  const boxes = new Map<string, HTMLElement>();
  const touch = new Touched();

  const current = (): ChoiceValue[] => {
    const node = ctx.node();
    const options = optionsOf(node);
    const picked = new Set<string>();
    for (const el of boxes.values()) {
      const input = el.querySelector('input') as HTMLInputElement;
      if (input.checked) picked.add(input.value);
    }
    return options.filter((o) => picked.has(o.key)).map((o) => o.value);
  };
  const sync = (node: ViewNode): void => {
    touch.observe(list(node.props, 'value'), false);
    const values = new Set(list(node.props, 'value').map(keyOf).filter((k): k is string => k !== undefined));
    const options = optionsOf(node);
    keyed(
      box,
      boxes,
      options.map((o) => ({ id: o.key, item: o })),
      (o) => {
        const cid = ctx.id('check');
        const input = h('input', { attrs: { type: 'checkbox', id: cid, value: o.key } });
        input.addEventListener('change', () => {
          touch.touch();
          resyncOnRefusal(touch.send(ctx, current()), () => sync(ctx.node()));
        });
        return h(
          'label',
          { class: 'oad-check oad-c-option', attrs: { for: cid } },
          input,
          h('span', { class: 'oad-c-option-text' }, h('span', { class: 'oad-c-option-label' }), h('span', { class: 'oad-help', attrs: { id: ctx.id('check-desc'), hidden: true } })),
        );
      },
      (el, o) => {
        const input = el.querySelector('input') as HTMLInputElement;
        const desc = el.querySelector('.oad-help') as HTMLElement;
        showOrdered(ctx.e, el.querySelector('.oad-c-option-label') as HTMLElement, o.label);
        showOrdered(ctx.e, desc, o.description);
        setAttr(desc, 'hidden', o.description === '');
        setAttr(input, 'aria-describedby', o.description === '' ? null : desc.id);
        input.checked = values.has(o.key);
        input.disabled = node.disabled;
      },
      () => {},
    );
    const required = bool(node.props, 'required');
    const invalid = shell.update(node, { label: labelOf(node), hint: clean(str(node.props, 'hint') ?? '', 500), touched: touch.value, required });
    setAttr(fieldset, 'aria-describedby', shell.describedBy());
    setAttr(fieldset, 'aria-invalid', invalid ? 'true' : null);
    setAttr(fieldset, 'aria-labelledby', shell.label.id);
    fieldset.disabled = node.disabled;
  };
  return { element, update: sync };
};

export const slider: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const id = ctx.id('slider');
  const shell = fieldShell(ctx, id);
  const input = h('input', { class: 'oad-c-range', attrs: { id, type: 'range' } });
  const output = h('output', { class: 'oad-c-range-value', attrs: { for: id, 'aria-hidden': 'true' } });
  shell.wrapper.insertBefore(h('div', { class: 'oad-c-range-row' }, input, output), shell.hint.nextSibling);
  const pacer = ctx.pacer(
    (v) => sendValue(ctx, v),
    () => sync(ctx.node()),
  );
  const words = (node: ViewNode, v: number): string => ctx.format.number(v, node.props['format'], node.props['currency']);
  input.addEventListener('input', () => {
    const node = ctx.node();
    const raw = Number(input.value);
    if (!Number.isFinite(raw)) return;
    // A browser snaps a range to its step by itself; this does the same where one does not, so only a value the presenter takes is sent.
    const min = num(node.props, 'min') ?? 0;
    const v = snapToStep(raw, num(node.props, 'step'), min, min, num(node.props, 'max') ?? 100);
    showOrdered(ctx.e, output, words(ctx.node(), v));
    setAttr(input, 'aria-valuetext', words(ctx.node(), v));
    pacer.set(v);
  });
  input.addEventListener('change', () => pacer.flush());
  const sync = (node: ViewNode): void => {
    const min = num(node.props, 'min') ?? 0;
    const max = num(node.props, 'max') ?? 100;
    const step = num(node.props, 'step');
    setAttr(input, 'min', min);
    setAttr(input, 'max', max);
    setAttr(input, 'step', step !== undefined && step > 0 ? step : 'any');
    const v = num(node.props, 'value') ?? min;
    if (!pacer.busy) {
      input.value = String(v);
      showOrdered(ctx.e, output, words(node, v));
      setAttr(input, 'aria-valuetext', words(node, v));
    }
    input.disabled = node.disabled;
    const invalid = shell.update(node, { label: labelOf(node), touched: false });
    describe(input, shell, invalid);
  };
  return { element: shell.wrapper, update: sync };
};

const ACCEPT: Record<string, string> = {
  image: 'image/*',
  video: 'video/*',
  audio: 'audio/*',
  text: 'text/*',
  document: '.pdf,.doc,.docx,.odt,.rtf,.txt,.md,application/pdf',
  spreadsheet: '.csv,.xls,.xlsx,.ods,text/csv',
};

function sizeWords(ctx: RenderContext, bytes: number | undefined): string {
  if (bytes === undefined || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${ctx.format.number(bytes / 1024, 'plain', undefined, { maximumFractionDigits: 0 })} KB`;
  return `${ctx.format.number(bytes / (1024 * 1024), 'plain', undefined, { maximumFractionDigits: 1 })} MB`;
}

export const fileInput: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const id = ctx.id('file');
  const shell = fieldShell(ctx, id, 'span');
  const chooserText = h('span', { attrs: { id: ctx.id('file-button') } });
  const button = h('button', { class: 'oad-btn oad-c-file-button', attrs: { type: 'button', id } }, ctx.icon('attach'), chooserText);
  const picker = h('input', { attrs: { type: 'file', hidden: true, tabindex: -1, 'aria-hidden': 'true' } });
  const files = h('ul', { class: 'oad-c-files' });
  const note = h('p', { class: 'oad-help', attrs: { hidden: true } });
  shell.wrapper.insertBefore(h('div', { class: 'oad-c-file-row' }, button, picker), shell.hint.nextSibling);
  shell.wrapper.insertBefore(files, shell.hint.nextSibling?.nextSibling ?? null);
  shell.wrapper.append(note);
  const items = new Map<string, HTMLElement>();
  const touch = new Touched();
  let busy = false;

  const value = (): Json[] => list(ctx.node().props, 'value').filter((f) => isPlain(f) && typeof f['id'] === 'string');
  const send = (next: Json[]): void => {
    touch.touch();
    resyncOnRefusal(touch.send(ctx, next), () => sync(ctx.node()));
  };
  button.addEventListener('click', () => {
    if (ctx.files?.add === undefined || busy) return;
    picker.value = '';
    picker.click();
  });
  picker.addEventListener('change', () => {
    const chosen = Array.from(picker.files ?? []);
    const add = ctx.files?.add;
    if (chosen.length === 0 || add === undefined) return;
    const node = ctx.node();
    const multiple = bool(node.props, 'multiple');
    busy = true;
    setAttr(button, 'aria-busy', 'true');
    let p: Promise<unknown[]>;
    try {
      p = Promise.resolve(add.call(ctx.files, multiple ? chosen : chosen.slice(0, 1)));
    } catch (err) {
      p = Promise.reject(err);
    }
    void p
      .then(
        (refs) => {
          const good = (Array.isArray(refs) ? refs : []).filter((r) => isPlain(r) && typeof r['id'] === 'string' && typeof r['name'] === 'string' && typeof r['mediaType'] === 'string') as Json[];
          if (good.length === 0) return;
          send(multiple ? [...value(), ...good] : good.slice(0, 1));
        },
        // A failure that carries words for the person (`words`, a host's reason for refusing a file) shows them, cleaned as every text here; any other, one sentence.
        (err: unknown) => ctx.notify({ code: 'view.failed', message: failureWords(err) ?? 'The chosen files could not be added.' }),
      )
      .finally(() => {
        busy = false;
        setAttr(button, 'aria-busy', null);
      });
  });

  const sync = (node: ViewNode): void => {
    const list_ = value();
    touch.observe(list_, false);
    const multiple = bool(node.props, 'multiple');
    const canAdd = ctx.files?.add !== undefined && (ctx.can('change') || ctx.canWrite('value'));
    showHostWords(ctx.e, chooserText, list_.length === 0 ? (multiple ? 'Choose files' : 'Choose a file') : multiple ? 'Add more files' : 'Replace the file');
    setAttr(button, 'aria-labelledby', `${shell.label.id} ${chooserText.id}`);
    button.disabled = node.disabled || !canAdd;
    showHostWords(ctx.e, note, ctx.files?.add === undefined ? 'This host cannot take new files here. Files already attached can be removed.' : '');
    setAttr(note, 'hidden', ctx.files?.add !== undefined);
    const kinds = list(node.props, 'accept').filter((k): k is string => typeof k === 'string');
    const accept = kinds.includes('any') || kinds.length === 0 ? null : kinds.map((k) => ACCEPT[k]).filter((x) => x !== undefined).join(',');
    setAttr(picker, 'accept', accept === '' ? null : accept);
    setAttr(picker, 'multiple', multiple);
    const capture = oneOf(node.props['capture'], ['none', 'camera', 'microphone'], 'none');
    setAttr(picker, 'capture', capture === 'camera' ? 'environment' : capture === 'microphone' ? 'user' : null);
    keyed(
      files,
      items,
      list_.map((f, i) => ({ id: `${fieldStr(f, 'id')}#${i}`, item: f })),
      () => {
        const name = h('span', { class: 'oad-c-file-name' });
        const size = h('span', { class: 'oad-small oad-muted' });
        const remove = h('button', { class: 'oad-btn oad-btn--quiet oad-btn--small', attrs: { type: 'button' } }, ctx.icon('close'), hostWords(ctx.e, 'Remove'));
        const li = h('li', { class: 'oad-c-file' }, ctx.icon('file'), h('span', { class: 'oad-grow' }, name, ' ', size), remove);
        remove.addEventListener('click', () => {
          const target = li.getAttribute('data-file') ?? '';
          const rest = value().filter((f) => fieldStr(f, 'id') !== target);
          send(rest);
        });
        return li;
      },
      (li, f) => {
        const fileName = clean(fieldStr(f, 'name') ?? 'file', 200);
        setAttr(li, 'data-file', fieldStr(f, 'id') ?? '');
        showOrdered(ctx.e, li.querySelector('.oad-c-file-name') as HTMLElement, fileName);
        showOrdered(ctx.e, li.querySelector('.oad-small') as HTMLElement, sizeWords(ctx, fieldNum(f, 'size')));
        const remove = li.querySelector('button') as HTMLButtonElement;
        setAttr(remove, 'aria-label', `Remove ${exactString(fieldStr(f, 'name') ?? 'file', 200)}`);
        remove.disabled = node.disabled || !(ctx.can('change') || ctx.canWrite('value'));
      },
      () => {},
    );
    setAttr(files, 'hidden', list_.length === 0);
    const invalid = shell.update(node, { label: labelOf(node), touched: touch.value, required: bool(node.props, 'required') });
    describe(button, shell, invalid);
  };
  return { element: shell.wrapper, update: sync };
};
