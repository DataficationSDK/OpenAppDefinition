/**
 * The confirmation dialog for actions marked `confirm` (core.md section 8):
 * the function a host passes as `InvokeContext.confirm`. It shows which
 * action is about to run, the app's description of it, the input values and
 * who asked, and resolves `true` only when the person presses the approving
 * button. Escape, closing, disposing and any error resolve `false`. Focus
 * starts on the declining button.
 */
import type { Principal } from '@openappdefinition/grants';
import { clean, displayText, elements, uniqueId } from './dom.ts';
import type { Elements } from './dom.ts';
import { claimBlock, idText } from './approver.ts';
import { ACTIVATION_DELAY_MS } from './root.ts';
import type { HostRoot } from './root.ts';
import { principalWords } from './words.ts';

export interface ConfirmPrompt {
  action: string;
  description: string;
  input: unknown;
  /** Who is invoking, as the runtime passes it. */
  principal?: Principal;
}

export interface ConfirmOptions {
  /**
   * Who is invoking, for prompts that do not say. The runtime passes the
   * principal in the prompt, which is used first.
   */
  principal?: Principal;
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

export type ConfirmFunction = (prompt: ConfirmPrompt) => Promise<boolean>;

const MAX_FIELDS = 50;
const MAX_DEPTH = 4;

/** An input value as text nodes and nested lists. Strings are shown as they are; nothing is interpreted. */
export function valueNode(e: Elements, value: unknown, depth = 0): Node {
  const { h } = e;
  if (value === null) return e.text('nothing (null)');
  if (value === undefined) return e.text('not given');
  if (typeof value === 'string') {
    const { text, shortened } = displayText(value, 600);
    return e.fragment(h('span', { attrs: { dir: 'auto' } }, `“${text}”`), shortened ? h('span', { class: 'oad-small oad-muted' }, ' (shortened)') : null);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return e.text(String(value));
  if (depth >= MAX_DEPTH) return h('span', { class: 'oad-muted' }, 'more nested values');
  if (Array.isArray(value)) {
    if (value.length === 0) return e.text('an empty list');
    const list = h('ol', { class: 'oad-lines' });
    for (const item of value.slice(0, MAX_FIELDS)) list.append(h('li', null, valueNode(e, item, depth + 1)));
    if (value.length > MAX_FIELDS) list.append(h('li', { class: 'oad-muted' }, `and ${value.length - MAX_FIELDS} more`));
    return list;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length === 0) return e.text('no values');
    const dl = h('dl', { class: 'oad-values' });
    for (const key of keys.slice(0, MAX_FIELDS)) {
      const d = Object.getOwnPropertyDescriptor(value, key);
      dl.append(h('dt', { attrs: { dir: 'auto' } }, clean(key, 80)), h('dd', null, d !== undefined && 'value' in d ? valueNode(e, d.value, depth + 1) : e.text('not shown')));
    }
    if (keys.length > MAX_FIELDS) dl.append(h('dt', null, '…'), h('dd', { class: 'oad-muted' }, `and ${keys.length - MAX_FIELDS} more`));
    return dl;
  }
  return e.text('a value that cannot be shown');
}

/** Creates the confirmation function for one invocation context. */
export function createConfirm(root: HostRoot, options: ConfirmOptions = {}): ConfirmFunction {
  return async (prompt) => {
    if (root.disposed) return false;
    const signal = options.signal;
    const usable = signal !== undefined && signal !== null && typeof signal.addEventListener === 'function';
    if (usable && signal.aborted) return false;
    const e = elements(root.document);
    const { h } = e;
    const delay = options.activationDelayMs ?? ACTIVATION_DELAY_MS;
    try {
      const handle = root.openDialog<boolean>({
        dismissValue: false,
        build: (control) => {
          const titleId = uniqueId('confirm-title');
          const descId = uniqueId('confirm-desc');
          const action = typeof prompt?.action === 'string' ? prompt.action : '';
          const cancel = h('button', { class: 'oad-btn', attrs: { type: 'button', 'data-action': 'decline' }, on: { click: () => control.done(false) } }, 'Do not run');
          // A click that arrives right after the dialog appeared was aimed at something else.
          const onApprove = (): void => {
            if (usable && signal.aborted) return;
            if (control.shownFor() >= delay) control.done(true);
          };
          const approve = h('button', { class: 'oad-btn oad-btn--primary', attrs: { type: 'button', 'data-action': 'approve' }, on: { click: onApprove } }, 'Run this action');
          const facts = h('dl', { class: 'oad-facts' });
          facts.append(h('dt', null, 'Action'), h('dd', null, idText(e, action, 120)));
          const fromPrompt = prompt?.principal;
          const who = fromPrompt !== null && typeof fromPrompt === 'object' && typeof (fromPrompt as { id?: unknown }).id === 'string' && typeof (fromPrompt as { kind?: unknown }).kind === 'string' ? fromPrompt : options.principal;
          if (who !== undefined) {
            const p = who;
            facts.append(h('dt', null, 'Asked by'), h('dd', null, p.kind === 'person' && (p.onBehalfOf === null || p.onBehalfOf === undefined) ? `${principalWords(p)} (a person)` : principalWords(p)));
          }
          const content = e.fragment(
            h(
              'div',
              { class: 'oad-dialog-head' },
              h('div', { class: 'oad-grow oad-stack oad-stack--small' }, h('span', { class: 'oad-host-mark' }, 'Confirmation by this host'), h('h2', { class: 'oad-h2', attrs: { id: titleId } }, 'Confirm before this runs')),
            ),
            h(
              'div',
              { class: 'oad-dialog-body oad-stack' },
              h('p', { attrs: { id: descId } }, 'The app marks this action as needing your confirmation. It runs only if you choose to run it.'),
              options.appName !== undefined ? claimBlock(e, 'The app calls itself', options.appName, 120) : null,
              facts,
              claimBlock(e, 'What the app says this action does', prompt?.description ?? ''),
              h('div', { class: 'oad-stack oad-stack--small' }, h('h3', { class: 'oad-h4' }, 'With these values'), valueNode(e, prompt?.input)),
            ),
            h('div', { class: 'oad-dialog-foot' }, cancel, approve),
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
        return answer === true && !(usable && signal.aborted);
      } finally {
        if (usable) signal.removeEventListener('abort', onAbort);
      }
    } catch {
      return false;
    }
  };
}
