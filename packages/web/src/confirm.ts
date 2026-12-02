/**
 * The confirmation dialog for actions marked `confirm` (core.md section 8),
 * drawn in the host layer: the function a host passes as
 * `InvokeContext.confirm`, and the dialog the shell shows when an agent of
 * the person asks to run such an action, or when the person's own work in
 * another session of theirs could not ask there. It says who is asking and
 * for whom, leads with the action's description as the app's words (its
 * name and part path small beneath), shows the app's message as the app's
 * words and the input as quiet label and value pairs, and resolves `true`
 * only when the person presses the approving button. Escape, closing,
 * disposing and any error resolve `false`. Focus starts on the declining
 * button.
 */
import type { Principal } from '@openappdefinition/grants';
import { clean, elements, exactString, uniqueId } from './dom.ts';
import { ordered } from './text-order.ts';
import type { Elements } from './dom.ts';
import { PRESS_AGAIN, claimBlock, idText, tellPressAgain } from './approver.ts';
import { hostLine } from './interactions.ts';
import { ACTIVATION_DELAY_MS } from './root.ts';
import type { HostRoot } from './root.ts';
import { principalWords, quotedName } from './words.ts';

export interface ConfirmPrompt {
  action: string;
  /** The path of the part that declares the action, outermost first; empty for the app's own. */
  part?: readonly string[];
  description: string;
  /** The direction of the language `description` is written in, when the runtime says it (`Question.descriptionDirection`). */
  descriptionDirection?: 'ltr' | 'rtl';
  input: unknown;
  /** Who is invoking, as the runtime passes it. */
  principal?: Principal;
  /** The agent asking, when the question is about work an agent does for the person elsewhere. */
  agent?: { id: string; name: string | null } | null;
  /**
   * The question is about the person's own work in another session of
   * theirs that had no way to ask there. Names no agent; ignored when
   * `agent` is given.
   */
  elsewhere?: boolean;
  /** The action's `confirm` message: the app's own words (`app`), or the host's when it could not be evaluated. */
  message?: { text: string; by: 'app' | 'host' } | null;
  /** Text values of `input` that were cut before they reached the host. */
  cut?: CutValues;
}

export interface ConfirmOptions {
  /** The app's own name, shown as the app's words. */
  appName?: string;
  /** How long after the dialog appears the approving button ignores activation. Default 500 ms. */
  activationDelayMs?: number;
  /**
   * Lets the host withdraw the question: when it aborts, an open or queued
   * dialog closes and the answer is `false`. One already aborted answers
   * `false` without showing anything.
   */
  signal?: AbortSignal;
}

/** Asks the person. `signal`, which the runtime passes, withdraws the question when it stops waiting for the answer. */
export type ConfirmFunction = (prompt: ConfirmPrompt, signal?: AbortSignal) => Promise<boolean>;

/** One signal that aborts when either does. */
function eitherSignal(a: AbortSignal | undefined, b: AbortSignal | undefined): AbortSignal | undefined {
  const ok = (s: AbortSignal | undefined): s is AbortSignal => s !== undefined && s !== null && typeof s.addEventListener === 'function';
  if (!ok(a)) return ok(b) ? b : undefined;
  if (!ok(b)) return a;
  const c = new AbortController();
  if (a.aborted || b.aborted) c.abort();
  else {
    a.addEventListener('abort', () => c.abort(), { once: true });
    b.addEventListener('abort', () => c.abort(), { once: true });
  }
  return c.signal;
}

const MAX_FIELDS = 50;
const MAX_VALUE = 16384;
const MAX_DEPTH = 4;

/** Text values that were cut before they reached the host: the JSON Pointer of each, with the length of the whole text in UTF-16 code units. */
export type CutValues = readonly { pointer: string; length: number }[];

function pointerPart(key: string): string {
  return key.replace(/~/g, '~0').replace(/\//g, '~1');
}

/**
 * Characters that change how text reads without being seen: invisible,
 * direction-changing and control characters (a line break and a tab stay).
 * The joiners U+200C and U+200D stay, because Persian spelling and joined
 * emoji need them. The direction marks do not: a person approves this value,
 * and a mark would show its parts in another order than the value has.
 */
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u202a-\u202e\u2028\u2029\u2060-\u2069\ufeff]/gu;

/**
 * A text value exactly as it is, cleaned only of characters that cannot be
 * seen or that change the direction of what follows, and whether cleaning
 * changed it. Nothing else is removed: quotation marks stay, because the
 * value is shown apart in its own box and never inside a sentence of the host.
 */
export function exactText(value: string, max = MAX_VALUE): { text: string; cleaned: boolean; shortened: boolean } {
  const kept = value.replace(HIDDEN, '');
  const chars = Array.from(kept);
  const shortened = chars.length > max;
  return { text: shortened ? `${chars.slice(0, max - 1).join('')}…` : kept, cleaned: kept.length !== value.length, shortened };
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** A date (`2026-11-09`) or a date and time in UTC (`2026-11-09T10:42:00Z`) as a person reads it; undefined for anything else. */
export function dateWords(value: string): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/.exec(value);
  if (m === null) return undefined;
  const month = MONTHS[Number(m[2]) - 1];
  const day = Number(m[3]);
  if (month === undefined || day < 1 || day > 31) return undefined;
  const date = `${day} ${month} ${m[1]}`;
  if (m[4] === undefined) return date;
  if (!Number.isFinite(new Date(value).getTime())) return undefined;
  return `${date}, ${m[4]}:${m[5]} ${m[7] === 'Z' ? 'UTC' : `UTC${m[7]}`}`;
}

/** A field name of the input as a label: `dueDate` reads "Due date". */
function labelWords(key: string): string {
  const words = clean(key, 80).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ').trim();
  if (words === '') return clean(key, 80);
  const plain = words.split(/\s+/).map((w, i) => (i > 0 && /^[A-Z][a-z]+$/.test(w) ? w.toLowerCase() : w)).join(' ');
  return plain.charAt(0).toUpperCase() + plain.slice(1);
}

/**
 * An input value for a person: text exactly as it is (with a note when
 * hidden characters were removed or when it was cut), numbers with the
 * locale's separators, dates and times in words, true and false as Yes and
 * No, lists as lists and records as label and value pairs. Nothing is
 * interpreted, and nothing is dropped or shortened without saying so.
 */
export function valueNode(e: Elements, value: unknown, depth = 0, cut?: CutValues, at = ''): Node {
  const { h } = e;
  if (value === null) return h('span', { class: 'oad-muted' }, 'Nothing');
  if (value === undefined) return h('span', { class: 'oad-muted' }, 'Not given');
  if (typeof value === 'string') {
    // Shown whole: the presenter already bounds a question's input (16384 characters of JSON) and marks what it cut.
    const whole = Array.isArray(cut) ? cut.find((c) => c !== null && typeof c === 'object' && c.pointer === at && typeof c.length === 'number' && Number.isFinite(c.length)) : undefined;
    const notes = (cleaned: boolean, shortened: boolean): (HTMLElement | null)[] => [
      cleaned ? h('span', { class: 'oad-value-note', attrs: { 'data-cleaned': '' } }, 'Hidden characters were removed from it.') : null,
      whole !== undefined ? h('span', { class: 'oad-value-note oad-cut', attrs: { 'data-cut': String(Math.trunc(whole.length)) } }, `Cut short: the whole text is ${Math.trunc(whole.length).toLocaleString('en-US')} characters long.`) : shortened ? h('span', { class: 'oad-value-note' }, 'Shortened here because it is very long.') : null,
    ];
    const date = whole === undefined ? dateWords(value) : undefined;
    if (date !== undefined) return h('time', { class: 'oad-value-text', attrs: { datetime: value, title: value } }, date);
    const { text, cleaned, shortened } = exactText(value);
    if (text === '') return e.fragment(h('span', { class: 'oad-muted' }, 'Empty text'), ...notes(cleaned, shortened));
    return e.fragment(h('span', { class: 'oad-value-text' }, ordered(e, text)), ...notes(cleaned, shortened));
  }
  if (typeof value === 'number') return h('span', { class: 'oad-value-number' }, Number.isFinite(value) ? new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 }).format(value) : String(value));
  if (typeof value === 'boolean') return e.text(value ? 'Yes' : 'No');
  if (depth >= MAX_DEPTH) return h('span', { class: 'oad-muted' }, 'More nested values, not shown here');
  if (Array.isArray(value)) {
    if (value.length === 0) return h('span', { class: 'oad-muted' }, 'An empty list');
    const list = h('ol', { class: 'oad-value-list' });
    value.slice(0, MAX_FIELDS).forEach((item, i) => list.append(h('li', null, valueNode(e, item, depth + 1, cut, `${at}/${i}`))));
    if (value.length > MAX_FIELDS) list.append(h('li', { class: 'oad-muted' }, `and ${value.length - MAX_FIELDS} more, not shown here`));
    return list;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 0) return h('span', { class: 'oad-muted' }, 'No values');
    const dl = h('dl', { class: depth === 0 ? 'oad-values' : 'oad-values oad-values--nested' });
    for (const key of keys.slice(0, MAX_FIELDS)) {
      const d = Object.getOwnPropertyDescriptor(value, key);
      dl.append(h('dt', { attrs: { 'data-key': clean(key, 80) } }, ordered(e, labelWords(key))), h('dd', null, d !== undefined && 'value' in d ? valueNode(e, d.value, depth + 1, cut, `${at}/${pointerPart(key)}`) : h('span', { class: 'oad-muted' }, 'Not shown')));
    }
    if (keys.length > MAX_FIELDS) dl.append(h('dt', null, '…'), h('dd', { class: 'oad-muted' }, `and ${keys.length - MAX_FIELDS} more, not shown here`));
    return dl;
  }
  return h('span', { class: 'oad-muted' }, 'A value that cannot be shown');
}

/** The input of a question as one quiet box of label and value pairs. */
export function valuesBox(e: Elements, value: unknown, cut?: CutValues): HTMLElement {
  const node = valueNode(e, value, 0, cut);
  if (node.nodeType === 1 && (node as Element).classList.contains('oad-values')) return node as HTMLElement;
  return e.h('div', { class: 'oad-values oad-values--single' }, node);
}

const answeredNo = new WeakMap<HostRoot, Set<() => void>>();

/**
 * Calls `listener` each time the person answers no in a dialog of this root
 * that asks about their own work in this page (not one an agent asks, nor
 * one about work started elsewhere). A dialog withdrawn by the host or
 * closed with the root is not an answer. Returns a function that stops it.
 */
export function onAnsweredNo(root: HostRoot, listener: () => void): () => void {
  let set = answeredNo.get(root);
  if (set === undefined) {
    set = new Set();
    answeredNo.set(root, set);
  }
  set.add(listener);
  return () => {
    answeredNo.get(root)?.delete(listener);
  };
}

/** Creates the confirmation function for one invocation context. */
export function createConfirm(root: HostRoot, options: ConfirmOptions = {}): ConfirmFunction {
  return async (prompt, given) => {
    if (root.disposed) return false;
    const signal = eitherSignal(options.signal, given);
    const usable = signal !== undefined && signal !== null && typeof signal.addEventListener === 'function';
    if (usable && signal.aborted) return false;
    const e = elements(root.document);
    const { h } = e;
    const delay = options.activationDelayMs ?? ACTIVATION_DELAY_MS;
    try {
      const handle = root.openDialog<boolean>({
        dismissValue: false,
        build: (control) => {
          control.dialog.classList.add('oad-confirm-dialog');
          const titleId = uniqueId('confirm-title');
          const descId = uniqueId('confirm-desc');
          const part = Array.isArray(prompt?.part) ? prompt.part.filter((p): p is string => typeof p === 'string') : [];
          const actionName = typeof prompt?.action === 'string' ? prompt.action : '';
          const cancel = h('button', { class: 'oad-btn', attrs: { type: 'button', 'data-action': 'decline' }, on: { click: () => control.done(false) } }, 'Do not run');
          // Empty and hidden until a press of the person's own comes too soon.
          const again = h('p', { class: 'oad-dialog-status', attrs: { role: 'status', 'aria-live': 'polite', hidden: true, 'data-part': 'press-again' } });
          // A click that arrives right after the dialog appeared was aimed at something else. The person is told to press again.
          const onApprove = (event: Event): void => {
            if (usable && signal.aborted) return;
            if (control.shownFor() >= delay) {
              control.done(true);
              return;
            }
            if (again.hidden && tellPressAgain(event)) {
              again.hidden = false;
              again.textContent = PRESS_AGAIN;
              // The line makes the dialog taller and may move the button: the delay then counts from now.
              control.measure();
            }
          };
          const approve = h('button', { class: 'oad-btn oad-btn--primary', attrs: { type: 'button', 'data-action': 'approve' }, on: { click: onApprove } }, 'Run it');
          const fromPrompt = prompt?.principal;
          const who = fromPrompt !== null && typeof fromPrompt === 'object' && typeof (fromPrompt as { id?: unknown }).id === 'string' && typeof (fromPrompt as { kind?: unknown }).kind === 'string' ? fromPrompt : undefined;
          const agent = prompt?.agent !== null && typeof prompt?.agent === 'object' && typeof prompt.agent.id === 'string' ? prompt.agent : undefined;
          const elsewhere = agent === undefined && prompt?.elsewhere === true;
          const app = options.appName !== undefined ? quotedName(options.appName) : 'the app';
          // Who is asking and for whom, in the host's words.
          let title: string;
          let lead: string;
          if (agent !== undefined) {
            const name = typeof agent.name === 'string' && agent.name.trim() !== '' ? exactString(agent.name, 80) : exactString(agent.id, 80);
            title = 'An agent asks to run this for you';
            lead = `${name}, an agent working for you, wants to run this in ${app}. It runs only if you say so.`;
          } else if (elsewhere) {
            title = 'Run what you started elsewhere?';
            lead = `You started this in another session of ${app}, which could not ask you there. It runs only if you say so.`;
          } else {
            title = 'Confirm before this runs';
            lead = who === undefined ? `${options.appName !== undefined ? app.charAt(0).toUpperCase() + app.slice(1) : 'The app'} asks you to confirm this. It runs only if you say so.` : `Asked by ${who.kind === 'person' && (who.onBehalfOf === null || who.onBehalfOf === undefined) ? `${principalWords(who)} (a person)` : principalWords(who)}. It runs only if you say so.`;
          }
          const message = prompt?.message !== null && typeof prompt?.message === 'object' && typeof prompt.message.text === 'string' ? prompt.message : undefined;
          const description = typeof prompt?.description === 'string' ? prompt.description : '';
          const hasInput = prompt?.input !== undefined && !(prompt.input !== null && typeof prompt.input === 'object' && !Array.isArray(prompt.input) && Object.keys(prompt.input).length === 0);
          const content = e.fragment(
            h(
              'div',
              { class: 'oad-dialog-body oad-confirm' },
              hostLine(e),
              h('div', { class: 'oad-confirm-head' }, h('h2', { class: 'oad-confirm-title', attrs: { id: titleId } }, title), h('p', { class: 'oad-confirm-lead', attrs: { id: descId } }, lead)),
              h(
                'div',
                { class: 'oad-confirm-action' },
                description.trim() === '' ? h('p', { class: 'oad-muted' }, 'The app does not say what this action does.') : claimBlock(e, 'What it does, in the app’s words', description, undefined, undefined, prompt?.descriptionDirection === 'rtl' || prompt?.descriptionDirection === 'ltr' ? prompt.descriptionDirection : undefined),
                h('p', { class: 'oad-confirm-id' }, 'Action ', idText(e, [...part, actionName].filter((p) => p !== '').join('.'), 160)),
              ),
              message === undefined ? null : message.by === 'app' ? claimBlock(e, 'What the app says about it', message.text) : h('p', { class: 'oad-host-words oad-hosted' }, clean(message.text, 500)),
              h('div', { class: 'oad-confirm-values' }, h('h3', { class: 'oad-confirm-label' }, hasInput ? 'With these values' : 'With no values'), hasInput ? valuesBox(e, prompt?.input, Array.isArray(prompt?.cut) ? prompt.cut : undefined) : null),
            ),
            h('div', { class: 'oad-dialog-foot' }, again, cancel, approve),
          );
          return { content, labelledBy: titleId, describedBy: descId, initialFocus: cancel };
        },
      });
      // Withdrawn by the host: the dialog closes as any dismissal does, returning focus, and the answer is no.
      const onAbort = (): void => handle.dismiss();
      if (usable) {
        if (signal.aborted) handle.dismiss();
        else signal.addEventListener('abort', onAbort, { once: true });
      }
      try {
        const answer = await handle.result;
        const withdrawn = (usable && signal.aborted) || root.disposed;
        const own = !(prompt?.agent !== null && typeof prompt?.agent === 'object') && prompt?.elsewhere !== true;
        if (answer !== true && !withdrawn && own) {
          for (const listener of [...(answeredNo.get(root) ?? [])]) {
            try {
              listener();
            } catch {
              // A failing listener changes nothing here.
            }
          }
        }
        return answer === true && !(usable && signal.aborted);
      } finally {
        if (usable) signal.removeEventListener('abort', onAbort);
      }
    } catch {
      return false;
    }
  };
}
