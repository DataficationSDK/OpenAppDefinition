/**
 * The playground's editor: a plain text area, with the document's colors
 * and line numbers drawn under and beside it for the lines in view only,
 * so that a long document stays quick to type in. The text area keeps the
 * text, the caret, the selection and the browser's own undo; nothing here
 * ever sets its value while a person types, so the caret never jumps.
 *
 * Long lines wrap at the width of the panel, as the browser breaks them:
 * wrapping is how the text is shown, never a change of it. Each line's
 * height is measured in a hidden copy of the text area's box (same font,
 * same width, same rules for breaking lines), so that the colors, the
 * numbers and the marks sit on the rows the text area draws, in any script.
 * A line of printable ASCII short enough to fit for certain is not
 * measured: it takes one row. Lines are measured again when they change,
 * when the width changes and when a font arrives, and the line at the top
 * of the view stays there. A text too large to wrap affordably
 * (`WRAP_MAX_TEXT`, `WRAP_MAX_LINE`) is shown unwrapped, one row per line,
 * scrolling sideways.
 *
 * Keys: Tab and Shift+Tab indent and outdent the lines of the selection
 * (Tab with no selection inserts two spaces); Enter keeps the indentation
 * of the line, one step deeper after an opening bracket; Escape and then
 * Tab leave the editor, as the field's description says.
 */
import type { Elements } from '../src/dom.ts';
import { lineStarts, lineTokens, placeOf } from './json.ts';
import type { TokenKind } from './json.ts';

const INDENT = '  ';
const LINE_HEIGHT = 20;
const PAD_TOP = 12;
const PAD_BOTTOM = 40;
const PAD_INLINE = 14;
/** Lines drawn beyond the ones in view, above and below, so a quick scroll does not show bare text. */
const OVERSCAN = 12;
/** How much of a line is colored; the rest of a longer line is drawn in the text's own color. */
const COLORED = 4000;
/** The longest text, in characters, that the editor wraps. A longer one is shown unwrapped. */
export const WRAP_MAX_TEXT = 1_500_000;
/** The longest line, in characters, that the editor wraps. A text with a longer line is shown unwrapped. */
export const WRAP_MAX_LINE = 20_000;
/** Lines that hold only these characters can be counted instead of measured. */
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

const CLASS: Record<TokenKind, string | null> = {
  name: 'oadpg-t-name',
  string: 'oadpg-t-string',
  number: 'oadpg-t-number',
  literal: 'oadpg-t-literal',
  punct: 'oadpg-t-punct',
  space: null,
  other: 'oadpg-t-other',
};

export interface EditorOptions {
  /** The text area's accessible name. */
  label: string;
  /** Ids of elements that describe the text area. */
  describedBy?: string;
  /** Called after each change of the text a person makes, and after `replaceAll`. */
  onChange?: () => void;
  /** Called when a person presses the save key (Ctrl+S or Command+S). */
  onSave?: () => void;
}

/** A line marked in the editor: a finding's line, or the line a person was taken to. */
export interface LineMark {
  line: number;
  tone: 'danger' | 'warning' | 'focus';
  /** A column to mark with a caret below it, for where a text stops being JSON. */
  column?: number;
}

/** Columns of a line (from 0) that a change rewrote: `from` up to, not including, `to`. */
export interface ChangedWords {
  line: number;
  from: number;
  to: number;
}

/** What `agreement` finds: the heights the editor computed for the text, against the heights the text area gives the same text. */
export interface Agreement {
  /** Whether the editor wraps the text it holds. */
  wrapping: boolean;
  /** The width the lines wrap at, in pixels. */
  width: number;
  lines: number;
  /** For several beginnings of the text (its first `k` lines, the whole text last): the height of their rows as the editor computed it, and as a text area of the same box lays them out. */
  beginnings: { k: number; computed: number; actual: number }[];
  /** The whole text in the editor's own text area, when it is taller than its view: its scroll height, and the height the editor computed with the text area's padding. */
  whole: { computed: number; actual: number } | null;
  /** The first line (from 1) whose height the editor computed differently, or null where every beginning agrees. */
  firstDifferent: number | null;
  /** Milliseconds the check took. */
  ms: number;
}

/** Where a line may be cut so that the colored part and the rest meet between two characters that stand on their own. */
function colorCut(line: string): number {
  if (line.length <= COLORED) return line.length;
  let cut = COLORED;
  // A space or a mark of punctuation shortly before the limit, so that no letter is split from its accents.
  for (let i = COLORED; i > COLORED - 64; i--) {
    if (' ,:[]{}"'.includes(line[i - 1] as string)) return i;
  }
  const c = line.charCodeAt(cut - 1);
  if (c >= 0xd800 && c <= 0xdbff) cut--;
  return cut;
}

export class Editor {
  readonly element: HTMLElement;
  readonly textarea: HTMLTextAreaElement;
  private readonly layer: HTMLElement;
  private readonly gutter: HTMLElement;
  private readonly gutterInner: HTMLElement;
  private readonly marksLayer: HTMLElement;
  private readonly measure: HTMLElement;
  private readonly code: HTMLElement;
  private readonly e: Elements;
  private lines: string[] = [''];
  private starts: number[] = [0];
  /** Each line's height in pixels, or -1 where it waits to be measured. */
  private heights: number[] = [LINE_HEIGHT];
  /** Where each line starts below the first, in pixels; one more entry than lines. */
  private tops = new Float64Array([0, LINE_HEIGHT]);
  private topsFresh = true;
  private unmeasured = 0;
  /** Whether long lines wrap: false for a text too large to wrap affordably. */
  private wrapping = true;
  /** The box the heights were measured in: the text area's width and the room its scroll bar takes. Empty before the first measuring. */
  private box = '';
  /** How many characters of printable ASCII fit on a row for certain, at the width measured. */
  private fits = 0;
  /** The line at the top of the view as last drawn, and how far into it the view starts, as a share of its height. */
  private anchor = { line: 0, share: 0, scrollTop: 0 };
  private marks: LineMark[] = [];
  /** Lines (from 0) a change made for the visitor rewrote, marked with the highlighter until the text is set again. */
  private changedLines = new Set<number>();
  /** The columns a change rewrote, by line (from 0), marked more strongly inside their line. */
  private changedWords = new Map<number, [number, number][]>();
  private frame = 0;
  private escaped = false;
  private readonly spent: number[] = [];
  private readonly drawn: number[] = [];
  private readonly measured: { lines: number; ms: number; n: number }[] = [];
  private measuredCount = 0;
  private charWidth = 0;

  private readonly options: EditorOptions;

  constructor(e: Elements, options: EditorOptions) {
    this.e = e;
    this.options = options;
    const { h } = e;
    this.textarea = h('textarea', {
      class: 'oadpg-input',
      attrs: { spellcheck: 'false', autocomplete: 'off', 'aria-label': options.label, 'aria-describedby': options.describedBy, translate: 'no' },
    });
    this.textarea.setAttribute('autocapitalize', 'off');
    this.textarea.setAttribute('autocorrect', 'off');
    this.layer = h('pre', { class: 'oadpg-layer', attrs: { 'aria-hidden': 'true' } });
    this.marksLayer = h('div', { class: 'oadpg-marks', attrs: { 'aria-hidden': 'true' } });
    this.measure = h('div', { class: 'oadpg-measure', attrs: { 'aria-hidden': 'true' } });
    this.gutterInner = h('div', { class: 'oadpg-gutter-inner' });
    this.gutter = h('div', { class: 'oadpg-gutter', attrs: { 'aria-hidden': 'true' } }, this.gutterInner);
    this.code = h('div', { class: 'oadpg-code' }, this.measure, this.marksLayer, this.layer, this.textarea);
    this.element = h('div', { class: 'oadpg-editor' }, this.gutter, this.code);
    this.setWrapping(true);
    this.textarea.addEventListener('input', () => this.edited());
    this.textarea.addEventListener('scroll', () => this.schedule());
    this.textarea.addEventListener('keydown', (ev) => this.key(ev));
    const Observer = (e.document.defaultView as (Window & typeof globalThis) | null)?.ResizeObserver;
    // Called after the browser lays out the new width and before it paints: the rows are measured and drawn for the frame that shows them.
    if (Observer !== undefined) new Observer(() => this.render()).observe(this.textarea);
    // A font that arrives changes the width of the characters, and with it where lines wrap.
    e.document.fonts?.addEventListener('loadingdone', () => {
      this.charWidth = 0;
      if (this.box !== '') this.box = 'fonts';
      this.schedule();
    });
  }

  /** The text as it stands. */
  text(): string {
    return this.textarea.value;
  }

  /** Sets the whole text, as when a sample is chosen: the browser's undo starts again from here. */
  setText(text: string): void {
    this.textarea.value = text;
    this.textarea.setSelectionRange(0, 0);
    this.textarea.scrollTop = 0;
    this.textarea.scrollLeft = 0;
    this.anchor = { line: 0, share: 0, scrollTop: 0 };
    this.marks = [];
    this.changedLines = new Set();
    this.changedWords = new Map();
    this.reread(true);
    this.render();
  }

  /** Replaces the whole text as one edit a person can undo, as "Undo to the sample" does. */
  replaceAll(text: string): void {
    const ta = this.textarea;
    ta.focus();
    ta.setSelectionRange(0, ta.value.length);
    this.insert(text);
    ta.setSelectionRange(0, 0);
    ta.scrollTop = 0;
  }

  /**
   * Marks these lines (from 0) with the highlighter, as lines a change made
   * for the visitor rewrote, and inside them the columns it rewrote with a
   * stronger mark; an empty list takes the marks away.
   */
  setChanged(lines: readonly number[], words: readonly ChangedWords[] = []): void {
    this.changedLines = new Set(lines);
    this.changedWords = new Map();
    for (const w of words) {
      if (w.to <= w.from) continue;
      const list = this.changedWords.get(w.line) ?? [];
      list.push([w.from, w.to]);
      this.changedWords.set(w.line, list);
    }
    for (const list of this.changedWords.values()) list.sort((a, b) => a[0] - b[0]);
    this.render();
  }

  /** The lines (from 0) marked as changed. */
  changed(): number[] {
    return [...this.changedLines].sort((a, b) => a - b);
  }

  /** The columns marked as rewritten inside the changed lines, by line (from 0). */
  changedColumns(): ChangedWords[] {
    return [...this.changedWords.entries()].sort((a, b) => a[0] - b[0]).flatMap(([line, list]) => list.map(([from, to]) => ({ line, from, to })));
  }

  /** Shows these lines marked. */
  setMarks(marks: LineMark[]): void {
    this.marks = marks;
    this.render();
  }

  /**
   * Moves the caret to an offset (selecting up to `end`), puts its line in
   * the middle of the view by its real place, all its rows in view where
   * the view is tall enough (otherwise the row of the offset), and marks
   * the line for a moment.
   */
  goTo(offset: number, end = offset): void {
    const ta = this.textarea;
    const at = Math.max(0, Math.min(offset, ta.value.length));
    const to = Math.max(at, Math.min(end, ta.value.length));
    // The editor scrolls itself to the line; the page around it stays where it is.
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(at, to);
    const { line, column } = placeOf(this.starts, at);
    this.ensureMeasured();
    const top = this.topOf(line);
    const height = this.heightOf(line);
    const view = ta.clientHeight;
    if (height <= view - 2 * LINE_HEIGHT || !this.wrapping) {
      ta.scrollTop = Math.max(0, PAD_TOP + top + height / 2 - view / 2);
    } else {
      // A line taller than the view: the row of the offset goes to the middle.
      const row = this.rowTop(line, column);
      ta.scrollTop = Math.max(0, PAD_TOP + top + row + LINE_HEIGHT / 2 - view / 2);
    }
    if (!this.wrapping) {
      const x = PAD_INLINE + column * this.measureChar();
      if (x < ta.scrollLeft || x > ta.scrollLeft + ta.clientWidth - 40) ta.scrollLeft = Math.max(0, x - 80);
    }
    const kept = this.marks.filter((m) => m.tone !== 'focus');
    this.setMarks([...kept, { line, tone: 'focus' }]);
    const win = this.e.document.defaultView;
    win?.setTimeout(() => {
      this.marks = this.marks.filter((m) => m.tone !== 'focus');
      this.render();
    }, 1600);
  }

  /** The line of an offset, from 0. */
  lineOf(offset: number): number {
    return placeOf(this.starts, offset).line;
  }

  /** Whether the editor wraps the text it holds; a text too large to wrap affordably is shown unwrapped. */
  wraps(): boolean {
    return this.wrapping;
  }

  /** Milliseconds each of the latest changes took to handle, newest last. */
  costs(): number[] {
    return [...this.spent];
  }

  /** Milliseconds each of the latest drawings of the lines in view took, newest last (measuring lines included). */
  drawings(): number[] {
    return [...this.drawn];
  }

  /** Each of the latest measurings of lines: how many lines were measured, the milliseconds it took and its number since the editor began, newest last. */
  measurings(): { lines: number; ms: number; n: number }[] {
    return this.measured.map((m) => ({ ...m }));
  }

  /**
   * Checks the heights the editor computed against the browser's own: a
   * text area of the same box as the editor's is given the first `k` lines
   * of the text, for several `k` and for the whole text, and its height is
   * compared with the sum the editor computed for those lines. Where they
   * differ, the first line that differs is found by halving. Leaves the
   * editor as it was.
   */
  agreement(count = 12): Agreement {
    const t0 = performance.now();
    const ta = this.textarea;
    this.ensureMeasured();
    const doc = this.e.document;
    const probe = doc.createElement('textarea');
    probe.className = 'oadpg-input oadpg-probe';
    probe.setAttribute('aria-hidden', 'true');
    probe.tabIndex = -1;
    if (!this.wrapping) probe.setAttribute('wrap', 'off');
    // The same box as the editor's text area, its scroll bar included, one pixel tall, so that its scroll height is the height of its rows and padding.
    probe.style.setProperty('overflow-y', ta.offsetWidth - ta.clientWidth > 0 ? 'scroll' : 'hidden');
    this.code.append(probe);
    const n = this.lines.length;
    const heightOf = (k: number): number => {
      probe.value = this.lines.slice(0, k).join('\n');
      return probe.scrollHeight - PAD_TOP - PAD_BOTTOM;
    };
    const ks = new Set<number>([1, n]);
    for (let i = 1; i < count; i++) ks.add(Math.max(1, Math.round((n * i) / count)));
    const beginnings = [...ks].sort((a, b) => a - b).map((k) => ({ k, computed: this.topOf(k), actual: heightOf(k) }));
    let firstDifferent: number | null = null;
    const wrong = beginnings.find((b) => Math.abs(b.computed - b.actual) > 0.5);
    if (wrong !== undefined) {
      // The first beginning that differs, by halving: every beginning before it agrees.
      let lo = 0;
      let hi = wrong.k;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (Math.abs(this.topOf(mid) - heightOf(mid)) > 0.5) hi = mid;
        else lo = mid;
      }
      firstDifferent = hi;
    }
    probe.remove();
    const total = this.topOf(n) + PAD_TOP + PAD_BOTTOM;
    const whole = total > ta.clientHeight ? { computed: total, actual: ta.scrollHeight } : null;
    return { wrapping: this.wrapping, width: this.wrapWidth(), lines: n, beginnings, whole, firstDifferent, ms: performance.now() - t0 };
  }

  /**
   * A change of the text: the lines are read again at once, and drawn in the
   * next frame, so that the input handler never makes the browser lay out
   * the text area before it would anyway. Lines that may wrap are measured
   * when they are drawn.
   */
  private edited(): void {
    const t0 = performance.now();
    this.reread(false);
    this.spent.push(performance.now() - t0);
    if (this.spent.length > 200) this.spent.shift();
    this.schedule();
    this.options.onChange?.();
  }

  /** Reads the lines again; with `all`, every line is weighed again, otherwise only those that changed. */
  private reread(all: boolean): void {
    const value = this.textarea.value;
    const before = this.lines;
    const lines = value.split('\n');
    this.lines = lines;
    this.starts = lineStarts(value);
    const digits = String(lines.length).length;
    this.element.style.setProperty('--oadpg-digits', String(Math.max(2, digits)));
    let longest = 0;
    for (const l of lines) if (l.length > longest) longest = l.length;
    const wrap = value.length <= WRAP_MAX_TEXT && longest <= WRAP_MAX_LINE;
    if (wrap !== this.wrapping) {
      this.setWrapping(wrap);
      all = true;
    }
    if (all || this.box === '') {
      this.heights = lines.map((l) => this.weigh(l));
      this.unmeasured = 0;
      for (const v of this.heights) if (v < 0) this.unmeasured++;
    } else {
      // Only the lines between what stayed the same at the start and at the end are weighed again.
      const old = this.heights;
      let head = 0;
      const most = Math.min(before.length, lines.length);
      while (head < most && before[head] === lines[head]) head++;
      let tail = 0;
      while (tail < most - head && before[before.length - 1 - tail] === lines[lines.length - 1 - tail]) tail++;
      for (let i = head; i < old.length - tail; i++) if ((old[i] as number) < 0) this.unmeasured--;
      const middle = lines.slice(head, lines.length - tail).map((l) => this.weigh(l));
      for (const v of middle) if (v < 0) this.unmeasured++;
      // The same number of lines, as when a person types inside a line: the heights are changed in place.
      if (lines.length === before.length) for (let i = 0; i < middle.length; i++) old[head + i] = middle[i] as number;
      else this.heights = [...old.slice(0, head), ...middle, ...old.slice(old.length - tail)];
    }
    this.topsFresh = false;
  }

  /** A line's height where it can be known without measuring (one row), or -1 where it must be measured. */
  private weigh(line: string): number {
    if (!this.wrapping || line.length === 0) return LINE_HEIGHT;
    if (this.box !== '' && line.length <= this.fits && PRINTABLE_ASCII.test(line)) return LINE_HEIGHT;
    return -1;
  }

  private setWrapping(wrap: boolean): void {
    this.wrapping = wrap;
    this.element.toggleAttribute('data-wrap', wrap);
    // Without wrapping, each line of the text area is one row of the colors under it.
    if (wrap) this.textarea.removeAttribute('wrap');
    else this.textarea.setAttribute('wrap', 'off');
    if (wrap) this.textarea.scrollLeft = 0;
    this.box = '';
  }

  private schedule(): void {
    if (this.frame !== 0) return;
    const win = this.e.document.defaultView;
    if (win === null) {
      this.render();
      return;
    }
    this.frame = win.requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  private measureChar(): number {
    if (this.charWidth > 0) return this.charWidth;
    const probe = this.e.h('span', null, '0000000000');
    this.layer.append(probe);
    const w = probe.getBoundingClientRect().width / 10;
    probe.remove();
    if (w > 0) this.charWidth = w;
    return w > 0 ? w : 8;
  }

  /** The width of the text area's text, in pixels, as the hidden copy has it. */
  private wrapWidth(): number {
    const style = this.measure.ownerDocument.defaultView?.getComputedStyle(this.measure);
    const inline = style === undefined ? 2 * PAD_INLINE : Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
    return this.measure.getBoundingClientRect().width - inline;
  }

  /**
   * Measures what waits to be measured: every line when the box changed
   * (the width, the scroll bar, a font), otherwise the lines that changed.
   * Keeps the line at the top of the view where it was.
   */
  private ensureMeasured(): void {
    if (!this.wrapping) {
      if (!this.topsFresh) this.computeTops();
      return;
    }
    const ta = this.textarea;
    const width = ta.getBoundingClientRect().width;
    if (width === 0) return;
    const bar = ta.offsetWidth - ta.clientWidth;
    const box = `${width}:${bar}`;
    if (box !== this.box) {
      const was = this.box;
      this.element.style.setProperty('--pg-scrollbar', `${bar}px`);
      this.box = box;
      this.fits = this.countFits();
      this.heights = this.lines.map((l) => this.weigh(l));
      this.unmeasured = 0;
      for (const v of this.heights) if (v < 0) this.unmeasured++;
      this.measureLines();
      this.computeTops();
      // The line at the top of the view stays at the top, whatever the new width does to the lines above it.
      if (was !== '' && this.anchor.scrollTop > PAD_TOP) {
        const line = Math.min(this.anchor.line, this.lines.length - 1);
        ta.scrollTop = PAD_TOP + this.topOf(line) + this.anchor.share * this.heightOf(line);
      }
      return;
    }
    if (this.unmeasured > 0) this.measureLines();
    if (!this.topsFresh) this.computeTops();
  }

  /** How many characters of printable ASCII fit on one row for certain: the widest such character is measured, with a pixel to spare. */
  private countFits(): number {
    const { h } = this.e;
    const chars: HTMLElement[] = [];
    for (let c = 0x20; c <= 0x7e; c++) chars.push(h('span', null, String.fromCharCode(c).repeat(8)));
    this.measure.replaceChildren(h('div', { class: 'oadpg-measure-chars' }, ...chars));
    let widest = 0;
    for (const s of chars) widest = Math.max(widest, s.getBoundingClientRect().width / 8);
    const width = this.wrapWidth();
    this.measure.replaceChildren();
    if (widest <= 0 || width <= 0) return 0;
    return Math.max(0, Math.floor((width - 1) / widest));
  }

  /** Lays the lines waiting to be measured out in the hidden copy, all at once, and reads their heights. */
  private measureLines(): void {
    const t0 = performance.now();
    const doc = this.e.document;
    const at: number[] = [];
    const rows: HTMLElement[] = [];
    for (let i = 0; i < this.heights.length; i++) {
      if ((this.heights[i] as number) >= 0) continue;
      const div = doc.createElement('div');
      div.textContent = this.lines[i] as string;
      at.push(i);
      rows.push(div);
    }
    if (rows.length === 0) {
      this.unmeasured = 0;
      return;
    }
    this.measure.replaceChildren(...rows);
    for (let j = 0; j < rows.length; j++) {
      const height = (rows[j] as HTMLElement).getBoundingClientRect().height;
      this.heights[at[j] as number] = height > 0 ? height : LINE_HEIGHT;
    }
    this.measure.replaceChildren();
    this.unmeasured = 0;
    this.topsFresh = false;
    this.measured.push({ lines: rows.length, ms: performance.now() - t0, n: ++this.measuredCount });
    if (this.measured.length > 50) this.measured.shift();
  }

  /** How far below the top of its line the row holding `column` starts, from the hidden copy. */
  private rowTop(line: number, column: number): number {
    const text = this.lines[line] ?? '';
    const c = Math.min(Math.max(0, column), Math.max(0, text.length - 1));
    const div = this.e.document.createElement('div');
    const mark = this.e.document.createElement('span');
    mark.textContent = text.slice(c, c + 1);
    div.append(text.slice(0, c), mark, text.slice(c + 1));
    this.measure.replaceChildren(div);
    const y = mark.getBoundingClientRect().top - div.getBoundingClientRect().top;
    this.measure.replaceChildren();
    return Math.max(0, y);
  }

  private computeTops(): void {
    const n = this.heights.length;
    const tops = new Float64Array(n + 1);
    let y = 0;
    for (let i = 0; i < n; i++) {
      tops[i] = y;
      const v = this.heights[i] as number;
      y += v < 0 ? LINE_HEIGHT : v;
    }
    tops[n] = y;
    this.tops = tops;
    this.topsFresh = true;
  }

  private topOf(line: number): number {
    if (!this.topsFresh) this.computeTops();
    return this.tops[Math.max(0, Math.min(line, this.lines.length))] as number;
  }

  private heightOf(line: number): number {
    const v = this.heights[line] ?? LINE_HEIGHT;
    return v < 0 ? LINE_HEIGHT : v;
  }

  /** The line at a height below the first line's top. */
  private lineAt(y: number): number {
    const tops = this.tops;
    let lo = 0;
    let hi = this.lines.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((tops[mid] as number) <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Draws the colors and the numbers of the lines in view. */
  private render(): void {
    const t0 = performance.now();
    this.draw();
    this.drawn.push(performance.now() - t0);
    if (this.drawn.length > 200) this.drawn.shift();
  }

  /** The nodes of one line: its tokens colored up to `COLORED` characters, the rest as it is, and the columns a change rewrote marked. */
  private lineNodes(line: string, words: [number, number][] | undefined, limit: number): (Node | string)[] {
    const { h } = this.e;
    const cut = colorCut(line);
    const pieces: { text: string; cls: string | null }[] = lineTokens(line.slice(0, cut)).map((t) => ({ text: t.text, cls: CLASS[t.kind] }));
    if (cut < line.length) pieces.push({ text: line.slice(cut, Math.max(cut, limit)), cls: null });
    if (words === undefined || words.length === 0) return pieces.map((p) => (p.cls === null ? p.text : h('span', { class: p.cls }, p.text)));
    const out: (Node | string)[] = [];
    let at = 0;
    for (const p of pieces) {
      let from = 0;
      while (from < p.text.length) {
        const col = at + from;
        const inside = words.find(([a, b]) => col >= a && col < b);
        // The piece goes on up to the next edge of a marked run.
        let stop = p.text.length;
        for (const [a, b] of words) {
          if (a > col && a - at < stop) stop = a - at;
          if (b > col && b - at < stop) stop = b - at;
        }
        const text = p.text.slice(from, stop);
        const cls = [p.cls, inside === undefined ? null : 'oadpg-w'].filter((c): c is string => c !== null);
        out.push(cls.length === 0 ? text : h('span', { class: cls }, text));
        from = stop;
      }
      at += p.text.length;
    }
    return out;
  }

  private draw(): void {
    const { h } = this.e;
    const ta = this.textarea;
    this.ensureMeasured();
    if (!this.topsFresh) this.computeTops();
    const top = ta.scrollTop;
    const height = ta.clientHeight || 600;
    const n = this.lines.length;
    const first = Math.max(0, this.lineAt(top - PAD_TOP) - OVERSCAN);
    const last = Math.min(n, this.lineAt(top - PAD_TOP + height) + 1 + OVERSCAN);
    const y0 = PAD_TOP + this.topOf(first) - top;
    const left = this.wrapping ? 0 : ta.scrollLeft;
    // Unwrapped, a very long line is drawn up to a little past the right edge of the view.
    const limit = this.wrapping ? Number.POSITIVE_INFINITY : COLORED + Math.ceil((left + ta.clientWidth) / Math.max(1, this.measureChar() / 2)) + 64;
    const marked = new Set<number>(this.changedLines);
    for (const m of this.marks) if (m.tone !== 'focus') marked.add(m.line);
    const code: Node[] = [];
    const numbers: Node[] = [];
    for (let i = first; i < last; i++) {
      const line = this.lines[i] as string;
      const rows = this.heightOf(i);
      const el = h('span', { class: marked.has(i) ? ['oadpg-line', 'oadpg-line--marked'] : 'oadpg-line' }, ...this.lineNodes(line, this.changedWords.get(i), limit), '\n');
      const num = h('span', { class: this.changedLines.has(i) ? ['oadpg-num', 'oadpg-num--changed'] : 'oadpg-num' }, String(i + 1));
      if (rows !== LINE_HEIGHT) {
        el.style.height = `${rows}px`;
        num.style.height = `${rows}px`;
      }
      code.push(el);
      numbers.push(num);
    }
    this.layer.replaceChildren(...code);
    this.layer.style.transform = `translate(${-left}px, ${y0}px)`;
    this.gutterInner.replaceChildren(...numbers);
    this.gutterInner.style.transform = `translateY(${y0}px)`;
    const bands: Node[] = [];
    const band = (line: number, cls: string): void => {
      const b = h('span', { class: ['oadpg-band', cls] });
      b.style.transform = `translateY(${PAD_TOP + this.topOf(line) - top}px)`;
      b.style.height = `${this.heightOf(line)}px`;
      bands.push(b);
    };
    for (const line of this.changedLines) if (line >= first && line < last) band(line, 'oadpg-band--changed');
    for (const m of this.marks) {
      if (m.line < first || m.line >= last) continue;
      band(m.line, `oadpg-band--${m.tone}`);
      if (m.column !== undefined) {
        const at = this.columnPlace(m.line - first, m.column);
        if (at !== null) {
          const caret = h('span', { class: 'oadpg-stop' });
          caret.style.transform = `translate(${at.x}px, ${at.y - 3}px)`;
          bands.push(caret);
        }
      }
    }
    this.marksLayer.replaceChildren(...bands);
    // The line at the top of the view, kept for a change of width.
    const at = this.lineAt(Math.max(0, top - PAD_TOP));
    this.anchor = { line: at, scrollTop: top, share: (top - PAD_TOP - this.topOf(at)) / this.heightOf(at) };
  }

  /** Where a column of a drawn line is, below its character, relative to the code area: read from the drawn line, so that it is right on every row of a wrapped line and in any script. */
  private columnPlace(index: number, column: number): { x: number; y: number } | null {
    const el = this.layer.children[index];
    if (el === undefined) return null;
    const box = this.code.getBoundingClientRect();
    const walker = this.e.document.createTreeWalker(el, 4);
    let left = column;
    let lastNode: Text | null = null;
    for (let node = walker.nextNode() as Text | null; node !== null; node = walker.nextNode() as Text | null) {
      const text = node.data;
      if (text === '\n') break;
      lastNode = node;
      if (left < text.length) {
        const range = this.e.document.createRange();
        range.setStart(node, left);
        range.setEnd(node, left + 1);
        const r = range.getClientRects()[0] ?? range.getBoundingClientRect();
        return { x: r.left - box.left, y: r.bottom - box.top };
      }
      left -= text.length;
    }
    if (lastNode !== null && lastNode.data.length > 0) {
      // At the end of the line: just after its last character.
      const range = this.e.document.createRange();
      range.setStart(lastNode, lastNode.data.length - 1);
      range.setEnd(lastNode, lastNode.data.length);
      const rects = range.getClientRects();
      const r = rects[rects.length - 1] ?? range.getBoundingClientRect();
      return { x: r.right - box.left, y: r.bottom - box.top };
    }
    const r = (el as HTMLElement).getBoundingClientRect();
    return { x: r.left + PAD_INLINE - box.left, y: r.top + LINE_HEIGHT - box.top };
  }

  /** Inserts text at the selection as an edit the browser can undo. Returns false where the browser offers no such edit. */
  private insert(text: string): boolean {
    const doc = this.e.document as Document & { execCommand?: (command: string, ui: boolean, value: string) => boolean };
    try {
      if (typeof doc.execCommand === 'function' && doc.execCommand('insertText', false, text)) return true;
    } catch {
      // Falls back below.
    }
    const ta = this.textarea;
    const start = ta.selectionStart;
    ta.setRangeText(text, start, ta.selectionEnd, 'end');
    this.edited();
    return true;
  }

  private key(ev: KeyboardEvent): void {
    const ta = this.textarea;
    if (ev.key === 'Escape') {
      this.escaped = true;
      return;
    }
    if (ev.key === 'Tab' && this.escaped) {
      // Escape and then Tab leave the editor, as the browser's Tab does anywhere else.
      this.escaped = false;
      return;
    }
    this.escaped = false;
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && ev.key.toLowerCase() === 's') {
      ev.preventDefault();
      this.options.onSave?.();
      return;
    }
    if (ev.key === 'Tab' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      ev.preventDefault();
      const { selectionStart: start, selectionEnd: end, value } = ta;
      if (!ev.shiftKey && start === end) {
        this.insert(INDENT);
        return;
      }
      this.shiftLines(start, end, value, ev.shiftKey ? -1 : 1);
      return;
    }
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.isComposing) {
      const { selectionStart: start, value } = ta;
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      const indent = /^[ \t]*/.exec(value.slice(lineStart, start))?.[0] ?? '';
      const before = value.slice(lineStart, start).trimEnd();
      const opens = before.endsWith('{') || before.endsWith('[');
      ev.preventDefault();
      this.insert(`\n${indent}${opens ? INDENT : ''}`);
    }
  }

  /** Indents (+1) or outdents (-1) every line the selection touches, keeping the same text selected. */
  private shiftLines(start: number, end: number, value: string, by: 1 | -1): void {
    const ta = this.textarea;
    const from = value.lastIndexOf('\n', start - 1) + 1;
    // A selection that ends at the start of a line does not take that line.
    const stop = end > start && value[end - 1] === '\n' ? end - 1 : end;
    const lineEnd = value.indexOf('\n', stop);
    const to = lineEnd < 0 ? value.length : lineEnd;
    const block = value.slice(from, to).split('\n');
    let firstDelta = 0;
    let total = 0;
    const changed = block.map((line, i) => {
      let next: string;
      if (by > 0) next = line === '' && block.length > 1 ? line : INDENT + line;
      else next = line.startsWith(INDENT) ? line.slice(INDENT.length) : line.replace(/^[ \t]/, '');
      const delta = next.length - line.length;
      if (i === 0) firstDelta = delta;
      total += delta;
      return next;
    });
    const text = changed.join('\n');
    if (text === value.slice(from, to)) return;
    ta.setSelectionRange(from, to);
    this.insert(text);
    const newStart = Math.max(from, start + firstDelta);
    const newEnd = Math.max(newStart, end + total);
    ta.setSelectionRange(newStart, start === end ? newStart : newEnd);
  }
}
