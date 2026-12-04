/**
 * The playground's editor: a plain text area, with the document's colours
 * and line numbers drawn under and beside it for the lines in view only,
 * so that a long document stays quick to type in. The text area keeps the
 * text, the caret, the selection and the browser's own undo; nothing here
 * ever sets its value while a person types, so the caret never jumps.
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
const PAD_INLINE = 14;
/** Lines drawn beyond the ones in view, above and below, so a quick scroll does not show bare text. */
const OVERSCAN = 12;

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
  /** A column to mark with a caret below the line, for where a text stops being JSON. */
  column?: number;
}

export class Editor {
  readonly element: HTMLElement;
  readonly textarea: HTMLTextAreaElement;
  private readonly layer: HTMLElement;
  private readonly gutter: HTMLElement;
  private readonly gutterInner: HTMLElement;
  private readonly marksLayer: HTMLElement;
  private readonly e: Elements;
  private lines: string[] = [''];
  private starts: number[] = [0];
  private marks: LineMark[] = [];
  /** Lines (from 0) a change made for the visitor rewrote, marked with the highlighter until the text is set again. */
  private changedLines = new Set<number>();
  private frame = 0;
  private escaped = false;
  private readonly spent: number[] = [];
  private readonly drawn: number[] = [];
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
    // No wrapping, so that each line of the text area is one line of the colours under it.
    this.textarea.setAttribute('wrap', 'off');
    this.textarea.setAttribute('autocapitalize', 'off');
    this.textarea.setAttribute('autocorrect', 'off');
    this.layer = h('pre', { class: 'oadpg-layer', attrs: { 'aria-hidden': 'true' } });
    this.marksLayer = h('div', { class: 'oadpg-marks', attrs: { 'aria-hidden': 'true' } });
    this.gutterInner = h('div', { class: 'oadpg-gutter-inner' });
    this.gutter = h('div', { class: 'oadpg-gutter', attrs: { 'aria-hidden': 'true' } }, this.gutterInner);
    this.element = h('div', { class: 'oadpg-editor' }, this.gutter, h('div', { class: 'oadpg-code' }, this.marksLayer, this.layer, this.textarea));
    this.textarea.addEventListener('input', () => this.edited());
    this.textarea.addEventListener('scroll', () => this.schedule());
    this.textarea.addEventListener('keydown', (ev) => this.key(ev));
    const Observer = (e.document.defaultView as (Window & typeof globalThis) | null)?.ResizeObserver;
    if (Observer !== undefined) new Observer(() => this.schedule()).observe(this.textarea);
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
    this.marks = [];
    this.changedLines = new Set();
    this.reread();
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

  /** Marks these lines (from 0) with the highlighter, as lines a change made for the visitor rewrote; an empty list takes the marks away. */
  setChanged(lines: readonly number[]): void {
    this.changedLines = new Set(lines);
    this.render();
  }

  /** The lines (from 0) marked as changed. */
  changed(): number[] {
    return [...this.changedLines].sort((a, b) => a - b);
  }

  /** Shows these lines marked. */
  setMarks(marks: LineMark[]): void {
    this.marks = marks;
    this.render();
  }

  /** Moves the caret to an offset (selecting up to `end`), puts its line in the middle of the view and marks it for a moment. */
  goTo(offset: number, end = offset): void {
    const ta = this.textarea;
    const at = Math.max(0, Math.min(offset, ta.value.length));
    const to = Math.max(at, Math.min(end, ta.value.length));
    // The editor scrolls itself to the line; the page around it stays where it is.
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(at, to);
    const { line, column } = placeOf(this.starts, at);
    ta.scrollTop = Math.max(0, PAD_TOP + line * LINE_HEIGHT - ta.clientHeight / 2 + LINE_HEIGHT / 2);
    const x = PAD_INLINE + column * this.measureChar();
    if (x < ta.scrollLeft || x > ta.scrollLeft + ta.clientWidth - 40) ta.scrollLeft = Math.max(0, x - 80);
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

  /** Milliseconds each of the latest changes took to handle, newest last. */
  costs(): number[] {
    return [...this.spent];
  }

  /** Milliseconds each of the latest drawings of the lines in view took, newest last. */
  drawings(): number[] {
    return [...this.drawn];
  }

  /**
   * A change of the text: the lines are read again at once, and drawn in the
   * next frame, so that the input handler never makes the browser lay out
   * the text area before it would anyway.
   */
  private edited(): void {
    const t0 = performance.now();
    this.reread();
    this.spent.push(performance.now() - t0);
    if (this.spent.length > 200) this.spent.shift();
    this.schedule();
    this.options.onChange?.();
  }

  private reread(): void {
    const value = this.textarea.value;
    this.lines = value.split('\n');
    this.starts = lineStarts(value);
    const digits = String(this.lines.length).length;
    this.element.style.setProperty('--oadpg-digits', String(Math.max(2, digits)));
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

  /** Draws the colours and the numbers of the lines in view. */
  private render(): void {
    const t0 = performance.now();
    this.draw();
    this.drawn.push(performance.now() - t0);
    if (this.drawn.length > 200) this.drawn.shift();
  }

  private draw(): void {
    const { h } = this.e;
    const ta = this.textarea;
    const top = ta.scrollTop;
    const height = ta.clientHeight || 600;
    const first = Math.max(0, Math.floor((top - PAD_TOP) / LINE_HEIGHT) - OVERSCAN);
    const last = Math.min(this.lines.length, Math.ceil((top - PAD_TOP + height) / LINE_HEIGHT) + OVERSCAN);
    const shift = `translate(${-ta.scrollLeft}px, ${PAD_TOP + first * LINE_HEIGHT - top}px)`;
    const code: Node[] = [];
    const numbers: Node[] = [];
    for (let i = first; i < last; i++) {
      const line = this.lines[i] as string;
      // A very long line is drawn in part; the text area still holds all of it.
      const tokens = lineTokens(line.length > 4000 ? line.slice(0, 4000) : line);
      const spans = tokens.map((t) => (CLASS[t.kind] === null ? t.text : h('span', { class: CLASS[t.kind] as string }, t.text)));
      code.push(h('span', { class: 'oadpg-line' }, ...spans, '\n'));
      numbers.push(h('span', { class: this.changedLines.has(i) ? ['oadpg-num', 'oadpg-num--changed'] : 'oadpg-num' }, String(i + 1)));
    }
    this.layer.replaceChildren(...code);
    this.layer.style.transform = shift;
    this.gutterInner.replaceChildren(...numbers);
    this.gutterInner.style.transform = `translateY(${PAD_TOP + first * LINE_HEIGHT - top}px)`;
    const bands: Node[] = [];
    for (const line of this.changedLines) {
      if (line < first || line >= last) continue;
      const band = h('span', { class: ['oadpg-band', 'oadpg-band--changed'] });
      band.style.transform = `translateY(${PAD_TOP + line * LINE_HEIGHT - top}px)`;
      bands.push(band);
    }
    for (const m of this.marks) {
      if (m.line < first || m.line >= last) continue;
      const band = h('span', { class: ['oadpg-band', `oadpg-band--${m.tone}`] });
      band.style.transform = `translateY(${PAD_TOP + m.line * LINE_HEIGHT - top}px)`;
      bands.push(band);
      if (m.column !== undefined) {
        const caret = h('span', { class: 'oadpg-stop' });
        caret.style.transform = `translate(${PAD_INLINE + m.column * this.measureChar() - ta.scrollLeft}px, ${PAD_TOP + (m.line + 1) * LINE_HEIGHT - top - 3}px)`;
        bands.push(caret);
      }
    }
    this.marksLayer.replaceChildren(...bands);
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
