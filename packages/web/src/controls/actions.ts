/**
 * Action controls: form, button and link.
 *
 * A form is never a native `<form>`, which could submit the page somewhere.
 * Its submit action sends waiting text input first, then `submit`; Enter in
 * a single-line field inside it does the same. While the form is not valid
 * the submit action stays available: pressing it shows which fields need
 * attention and moves focus to the first of them.
 *
 * A button and a form's submit action take one press at a time: while the
 * handler of a press runs, another press does nothing, and once it has run
 * for `WORKING_DELAY_MS` the button shows that it is working.
 */
import { clean, safeUrl, setAttr } from '../dom.ts';
import { knownDirection, showHostWords, showOrdered } from '../text-order.ts';
import type { ControlRenderer, RenderContext } from '../paint/types.ts';
import { bool, field, oneOf, str } from '../paint/tree.ts';
import { iconElement } from './icons.ts';
import { inHeadedCell, labelOf, setText, text } from './common.ts';

/**
 * How long the handler of a press runs before its button shows that it is
 * working. A handler that ends sooner shows nothing, so nothing flickers.
 */
export const WORKING_DELAY_MS = 400;

/** The words added to a button's name while it is working. */
export const WORKING_WORDS = ', working';

interface OnePress {
  /** Sends a press, unless one sent from this button is still unanswered. */
  run(send: () => Promise<unknown>): void;
  dispose(): void;
}

/**
 * One press at a time for `button`. While the request a press sent has no
 * answer, further presses are ignored. After `WORKING_DELAY_MS` the button
 * is marked `data-working` (its content is drawn faintly under a turning
 * mark, in the same size), `aria-busy` and `aria-disabled`, and its name
 * gains `WORKING_WORDS`. With the answer, success or failure, it is as
 * before.
 */
function onePress(ctx: RenderContext, button: HTMLElement): OnePress {
  const words = ctx.e.h('span', { class: 'oad-visually-hidden' }, WORKING_WORDS);
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const working = (on: boolean): void => {
    setAttr(button, 'data-working', on);
    setAttr(button, 'aria-busy', on ? 'true' : null);
    setAttr(button, 'aria-disabled', on ? 'true' : null);
    if (on) button.append(words);
    else words.remove();
  };
  const done = (): void => {
    pending = false;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    working(false);
  };
  return {
    run(send) {
      if (pending) return;
      pending = true;
      timer = setTimeout(() => {
        timer = undefined;
        if (pending) working(true);
      }, WORKING_DELAY_MS);
      let sent: Promise<unknown>;
      try {
        sent = Promise.resolve(send());
      } catch {
        sent = Promise.resolve();
      }
      void sent.then(done, done);
    },
    dispose() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      pending = false;
    },
  };
}

const SINGLE_LINE = new Set(['text', 'email', 'tel', 'url', 'password', 'search', 'number', 'date', 'time', 'datetime-local']);

export const form: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const body = h('div', { class: 'oad-c-form-body' });
  const summary = h('p', { class: 'oad-notice oad-notice--warning oad-small oad-c-form-summary', attrs: { id: ctx.id('form-status'), role: 'status', hidden: true } });
  const submitText = h('span', null);
  const submit = h('button', { class: 'oad-btn oad-btn--primary', attrs: { type: 'button', 'data-action': 'submit' } }, submitText);
  const cancel = h('button', { class: 'oad-btn', attrs: { type: 'button', hidden: true, 'data-action': 'cancel' } });
  const actions = h('div', { class: 'oad-c-form-actions' }, submit, cancel);
  const element = h('div', { class: 'oad-c-form', attrs: { role: 'form' } }, body, summary, actions);
  const press = onePress(ctx, submit);
  let wantFocus = false;

  const invalidKeys = (): string[] => {
    const d = ctx.node().display;
    const v = field(d, 'invalid');
    return Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : [];
  };
  const focusFirstInvalid = (): void => {
    const keys = new Set(invalidKeys());
    for (const el of Array.from(body.querySelectorAll('[data-oad-key]'))) {
      if (!keys.has(el.getAttribute('data-oad-key') ?? '')) continue;
      const target = el.querySelector<HTMLElement>('input:not([type="hidden"]):not([hidden]), textarea, select, button');
      if (target !== null) {
        target.focus();
        return;
      }
    }
  };
  const doSubmit = (): void => {
    if (!ctx.can('submit')) return;
    // A refusal because inputs are not acceptable yet is shown on the inputs, not as an error.
    press.run(() =>
      ctx.event('submit', {}, { report: (err) => !(err.code === 'action.invalidInput' && field(ctx.node().display, 'valid') !== true) }).then((r) => {
        if (r !== undefined && !r.ok && field(ctx.node().display, 'valid') !== true) {
          wantFocus = true;
          // The tree that marks the attempt may already be drawn.
          if (field(ctx.node().display, 'attempted') === true) {
            wantFocus = false;
            focusFirstInvalid();
          }
        }
      }),
    );
  };
  submit.addEventListener('click', doSubmit);
  cancel.addEventListener('click', () => {
    if (ctx.can('cancel')) void ctx.event('cancel', {});
  });
  body.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
    const t = event.target as HTMLElement | null;
    if (t === null || t.localName !== 'input') return;
    const type = (t.getAttribute('type') ?? 'text').toLowerCase();
    if (!SINGLE_LINE.has(type)) return;
    // Enter belongs to the nearest form only.
    if (t.closest('.oad-c-form') !== element) return;
    event.preventDefault();
    doSubmit();
  });

  return {
    element,
    update(node) {
      const label = labelOf(node);
      setAttr(element, 'aria-label', label === '' ? null : label);
      showOrdered(ctx.e, submitText, text(node, 'submitLabel', 120) || 'Submit', knownDirection(node, '/submitLabel'));
      const cancelLabel = str(node.props, 'cancelLabel');
      showOrdered(ctx.e, cancel, clean(cancelLabel ?? '', 120), knownDirection(node, '/cancelLabel'));
      setAttr(cancel, 'hidden', cancelLabel === undefined || !node.events.includes('cancel'));
      submit.disabled = node.disabled;
      cancel.disabled = node.disabled;
      ctx.children(body, node.children);
      const d = node.display;
      const attempted = field(d, 'attempted') === true;
      const valid = field(d, 'valid') === true;
      const n = invalidKeys().length;
      const show = attempted && !valid;
      showHostWords(ctx.e, summary, show ? (n === 1 ? '1 field needs attention before you can continue.' : `${n === 0 ? 'Some' : n} fields need attention before you can continue.`) : '');
      setAttr(summary, 'hidden', !show);
      setAttr(submit, 'aria-describedby', show ? summary.id : null);
      setAttr(element, 'data-valid', valid);
      if (show && wantFocus) {
        wantFocus = false;
        ctx.afterPaint(focusFirstInvalid);
      }
    },
    dispose() {
      press.dispose();
    },
  };
};

const EMPHASIS = ['high', 'medium', 'low'] as const;

export const button: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const iconSlot = h('span', { class: 'oad-c-button-icon', attrs: { hidden: true } });
  const label = h('span');
  const element = h('button', { class: 'oad-btn oad-c-button', attrs: { type: 'button' } }, iconSlot, label);
  const press = onePress(ctx, element);
  let iconName: string | undefined;
  element.addEventListener('click', () => {
    press.run(() => ctx.event('press', {}));
  });
  return {
    element,
    update(node) {
      const emphasis = oneOf(node.props['emphasis'], EMPHASIS, 'medium');
      const destructive = bool(node.props, 'destructive');
      element.classList.toggle('oad-btn--primary', emphasis === 'high' && !destructive);
      element.classList.toggle('oad-btn--danger', emphasis === 'high' && destructive);
      element.classList.toggle('oad-btn--quiet', emphasis === 'low');
      element.classList.toggle('oad-btn--caution', destructive && emphasis !== 'high');
      setAttr(element, 'data-destructive', destructive);
      showOrdered(ctx.e, label, labelOf(node, 'Button'), knownDirection(node, '/label'));
      const name = str(node.props, 'icon');
      if (name !== iconName) {
        iconName = name;
        iconSlot.replaceChildren();
        const svg = ctx.icon(name);
        if (svg !== null) iconSlot.append(svg);
        setAttr(iconSlot, 'hidden', svg === null);
      }
      // A button asked to show its icon alone does so when it has one; its label stays its name, and is shown as a tip
      // while the pointer rests on it or keyboard focus is on it. Without an icon it shows its label.
      const iconOnly = bool(node.props, 'iconOnly') && !iconSlot.hidden;
      element.classList.toggle('oad-c-button--icon', iconOnly);
      label.classList.toggle('oad-c-button-tip', iconOnly);
      // In a cell under a header a button with an icon shows the icon alone; its label stays for assistive technology.
      label.classList.toggle('oad-visually-hidden', !iconOnly && !iconSlot.hidden && inHeadedCell(ctx));
      element.disabled = node.disabled;
    },
    dispose() {
      press.dispose();
    },
  };
};

const LINK_SCHEMES = ['https', 'http', 'mailto', 'tel'] as const;

/**
 * A link to an address outside the app, as `core:link` draws one with a
 * `url`: a real link opened in a new browsing context with no handle on
 * this page, which shows where it leads before the person follows it; on a
 * page that holds such links, one that holds no address and whose every
 * press only calls the page; and for an address the link rules refuse, its
 * words alone, marked as not available. Its words go in its
 * `.oad-c-link-label`. A formatted text draws its links with this as well.
 */
export function addressLink(ctx: RenderContext, href: string | undefined): HTMLAnchorElement {
  const { h } = ctx.e;
  const safe = href === undefined ? undefined : safeUrl(href, LINK_SCHEMES);
  if (safe === undefined) return h('a', { class: 'oad-link oad-link--none', attrs: { 'aria-disabled': 'true' } }, h('span', { class: 'oad-c-link-label' }), h('span', { class: 'oad-small oad-muted', attrs: { dir: 'ltr', lang: 'en' } }, ' (not available)'));
  const url = new URL(safe);
  const where =
    url.protocol === 'mailto:'
      ? `email ${clean(decodeSafe(url.pathname), 120)}`
      : url.protocol === 'tel:'
        ? `phone ${clean(decodeSafe(url.pathname), 40)}`
        : url.host;
  const held = ctx.holdLinks;
  if (typeof held === 'function') {
    // Shown as it would be, but with no address to follow: every way of pressing it comes here and nowhere else.
    const a = h(
      'a',
      { class: 'oad-link oad-link--external oad-link--held', attrs: { role: 'link', tabindex: 0 } },
      h('span', { class: 'oad-c-link-label' }),
      ' ',
      h('span', { class: 'oad-c-link-host', attrs: { dir: 'ltr' } }, `(${where})`),
      iconElement(ctx.e, 'external', undefined, true),
      h('span', { class: 'oad-visually-hidden', attrs: { lang: 'en' } }, ', not opened here'),
    );
    const press = (event: Event): void => {
      event.preventDefault();
      event.stopPropagation();
      try {
        held();
      } catch {
        // What the page does with the press is its own; the link stays where it is.
      }
    };
    a.addEventListener('click', press);
    a.addEventListener('auxclick', press);
    a.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') press(event);
    });
    return a;
  }
  return h(
    'a',
    { class: 'oad-link oad-link--external', href: safe },
    h('span', { class: 'oad-c-link-label' }),
    ' ',
    h('span', { class: 'oad-c-link-host', attrs: { dir: 'ltr' } }, `(${where})`),
    iconElement(ctx.e, 'external', undefined, true),
    h('span', { class: 'oad-visually-hidden', attrs: { lang: 'en' } }, url.protocol === 'mailto:' || url.protocol === 'tel:' ? ', leaves the app' : ', opens in a new tab and leaves the app'),
  );
}

/**
 * A link. One to a view of the app asks the session to open it. One to an
 * address is a real link, opened in a new browsing context with no handle
 * on this page, and shows where it leads (its host, or the address of an
 * email or phone link) before the person follows it. On a page that holds
 * such links (`holdLinks`) it shows the same, holds no address, and a press
 * only calls the page.
 */
export const link: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const element = h('span', { class: 'oad-c-link' });
  let anchor: HTMLAnchorElement | undefined;
  let built = '';

  const build = (kind: string, href: string | undefined): HTMLAnchorElement => {
    if (kind === 'view') {
      const a = h('a', { class: 'oad-link', attrs: { role: 'link', tabindex: 0 } }, h('span', { class: 'oad-c-link-label' }));
      const go = (): void => {
        void ctx.event('activate', {});
      };
      a.addEventListener('click', (event) => {
        event.preventDefault();
        go();
      });
      a.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          go();
        }
      });
      return a;
    }
    return addressLink(ctx, href);
  };

  return {
    element,
    update(node) {
      const target = field(node.display, 'target');
      const kind = target === 'view' || (target === undefined && typeof node.props['view'] === 'string') ? 'view' : target === 'url' || (target === undefined && typeof node.props['url'] === 'string') ? 'url' : 'none';
      // A disabled address link is shown, but cannot be followed.
      const href = kind === 'url' && !node.disabled ? str(node.props, 'url') : undefined;
      const sig = `${kind}|${href ?? ''}`;
      if (sig !== built || anchor === undefined) {
        built = sig;
        const next = build(kind, href);
        if (anchor !== undefined) anchor.replaceWith(next);
        else element.append(next);
        anchor = next;
      }
      showOrdered(ctx.e, anchor.querySelector('.oad-c-link-label') as HTMLElement, labelOf(node, 'Link'), knownDirection(node, '/label'));
      if (kind === 'view') {
        setAttr(anchor, 'aria-disabled', node.disabled ? 'true' : null);
        setAttr(anchor, 'tabindex', node.disabled ? -1 : 0);
      }
    },
  };
};

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
