/**
 * Content controls: text, heading, image, icon, badge, stat, progress and
 * alert. Style, level, tone and trend map onto token-styled classes and the
 * right elements; tone and trend are always written out or marked with a
 * symbol as well, never shown by colour alone.
 */
import { clean, safeUrl, setAttr } from '../dom.ts';
import type { ControlRenderer } from '../paint/types.ts';
import { bool, fieldStr, int, num, obj, oneOf, str } from '../paint/tree.ts';
import { isIsoDate, isIsoStamp } from '../paint/format.ts';
import { TONES, TONE_ICON, TONE_WORDS, labelOf, setText, text } from './common.ts';
import type { Tone } from './common.ts';
import { actionNodes, headerActions, place } from './header.ts';

/** Tells the page a picture from the internet was held; what the page does with it never changes the drawing. */
function held(fn: () => void): void {
  try {
    fn();
  } catch {
    // The picture stays unloaded whatever the page does.
  }
}

export const textControl: ControlRenderer = (ctx) => {
  const element = ctx.e.h('p', { class: 'oad-c-text', attrs: { dir: 'auto' } });
  return {
    element,
    update(node) {
      setText(element, text(node, 'value', 20000));
      setAttr(element, 'data-style', oneOf(node.props['style'], ['body', 'caption', 'emphasis'], 'body'));
    },
  };
};

/** View titles are the page's first heading, so heading levels 1 to 3 are drawn one level below. */
export const heading: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const element = h('div', { class: 'oad-c-heading' });
  let el: HTMLElement | undefined;
  let level = 0;
  return {
    element,
    update(node) {
      const l = Math.min(3, Math.max(1, int(node.props, 'level') ?? 2));
      if (l !== level || el === undefined) {
        level = l;
        const next = h(`h${l + 1}` as 'h2', { class: `oad-h${l}`, attrs: { dir: 'auto' } });
        if (el !== undefined) el.replaceWith(next);
        else element.append(next);
        el = next;
      }
      setText(el, text(node, 'value', 500));
    },
  };
};

const IMAGE_SCHEMES = ['https', 'http'] as const;
const HOST_SCHEMES = ['https', 'http', 'blob', 'data'] as const;

export const image: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const altText = h('span', { class: 'oad-c-image-alt-text', attrs: { dir: 'auto' } });
  const alt = h('div', { class: 'oad-c-image-alt', attrs: { role: 'img', hidden: true } }, ctx.icon('image'), altText);
  const element = h('div', { class: 'oad-c-image' }, alt);
  let img: HTMLImageElement | undefined;
  let source: string | null | undefined;
  let token = 0;

  const showAlt = (): void => {
    img?.remove();
    img = undefined;
    const a = str(ctx.node().props, 'alt') ?? '';
    const t = clean(a, 500);
    setText(altText, t === '' ? '' : t);
    setAttr(alt, 'aria-label', t === '' ? null : t);
    // A decorative image that cannot load leaves nothing behind.
    setAttr(alt, 'hidden', t === '');
    setAttr(alt, 'aria-hidden', t === '' ? 'true' : null);
  };
  const showImage = (address: string, schemes: readonly ('https' | 'http' | 'blob' | 'data')[]): void => {
    const href = safeUrl(address, schemes);
    if (href === undefined) {
      showAlt();
      return;
    }
    const a = clean(str(ctx.node().props, 'alt') ?? '', 500);
    const next = h('img', { src: href, attrs: { alt: a, loading: 'lazy', decoding: 'async' } });
    const mine = token;
    next.addEventListener('error', () => {
      if (mine === token) showAlt();
    });
    img?.remove();
    img = next;
    element.prepend(next);
    setAttr(alt, 'hidden', true);
  };

  return {
    element,
    update(node) {
      setAttr(element, 'data-size', oneOf(node.props['size'], ['small', 'medium', 'large', 'fill'], 'fill'));
      setAttr(element, 'data-fit', oneOf(node.props['fit'], ['contain', 'cover'], 'contain'));
      const blocked = node.blocked.some((b) => b.prop === 'source');
      const s = blocked ? null : (str(node.props, 'source') ?? null);
      const a = clean(str(node.props, 'alt') ?? '', 500);
      if (img !== undefined && img.getAttribute('alt') !== a) setAttr(img, 'alt', a);
      if (s === source) {
        if (img === undefined) showAlt();
        return;
      }
      source = s;
      token++;
      if (s === null || node.hidden) {
        showAlt();
        return;
      }
      if (/^https?:/i.test(s)) {
        if (ctx.holdPictures !== undefined) {
          showAlt();
          held(ctx.holdPictures);
          return;
        }
        showImage(s, IMAGE_SCHEMES);
        return;
      }
      // Anything else must be a reference this host issued; only the host can turn it into an address.
      const files = ctx.files;
      if (files === undefined) {
        showAlt();
        return;
      }
      showAlt();
      const mine = token;
      let pending: Promise<string | undefined>;
      try {
        pending = Promise.resolve(files.url(s));
      } catch {
        pending = Promise.resolve(undefined);
      }
      void pending.then(
        (u) => {
          if (mine !== token) return;
          if (typeof u === 'string') showImage(u, HOST_SCHEMES);
          else showAlt();
        },
        () => {
          if (mine === token) showAlt();
        },
      );
    },
    dispose() {
      token++;
    },
  };
};

export const icon: ControlRenderer = (ctx) => {
  const element = ctx.e.h('span', { class: 'oad-c-icon' });
  let name: string | undefined;
  let label: string | undefined;
  return {
    element,
    update(node) {
      const n = str(node.props, 'name');
      const l = clean(str(node.props, 'label') ?? '', 200);
      if (n === name && l === label) return;
      name = n;
      label = l;
      const svg = ctx.icon(n, l === '' ? undefined : l);
      element.replaceChildren();
      if (svg !== null) {
        element.append(svg);
        setAttr(element, 'role', null);
        setAttr(element, 'aria-label', null);
        setAttr(element, 'aria-hidden', l === '' ? 'true' : null);
      } else {
        // An unknown name draws nothing, but what the icon means is still said.
        setAttr(element, 'role', l === '' ? null : 'img');
        setAttr(element, 'aria-label', l === '' ? null : l);
        setAttr(element, 'aria-hidden', l === '' ? 'true' : null);
      }
    },
  };
};

export const badge: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const mark = h('span', { class: 'oad-badge-mark', attrs: { 'aria-hidden': 'true' } });
  const label = h('span', { attrs: { dir: 'auto' } });
  const element = h('span', { class: 'oad-badge oad-c-badge', attrs: { role: 'note' } }, mark, label);
  return {
    element,
    update(node) {
      const tone = oneOf(node.props['tone'], TONES, 'neutral');
      for (const t of TONES) element.classList.toggle(`oad-badge--${t}`, t === tone && t !== 'neutral');
      // The tone is told apart by lightness as well as hue (a problem is a solid fill), and given in words to assistive technology.
      setText(mark, '');
      setAttr(mark, 'hidden', true);
      setAttr(element, 'aria-description', TONE_WORDS[tone] === '' ? null : TONE_WORDS[tone]);
      setText(label, text(node, 'label', 200));
    },
  };
};

const TREND_ARROW: Record<string, string> = { up: '↑', down: '↓', flat: '→' };
const TREND_WORDS: Record<string, string> = { up: 'up', down: 'down', flat: 'unchanged' };
const SENTIMENT_WORDS: Record<string, string> = { positive: 'good news', negative: 'bad news', neutral: '' };

export const stat: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const labelId = ctx.id('stat');
  const label = h('span', { class: 'oad-c-stat-label', attrs: { id: labelId, dir: 'auto' } });
  const value = h('span', { class: 'oad-c-stat-value oad-figure', attrs: { dir: 'auto' } });
  const arrow = h('span', { class: 'oad-c-stat-arrow', attrs: { 'aria-hidden': 'true' } });
  const trendText = h('span', { attrs: { dir: 'auto' } });
  const trendWords = h('span', { class: 'oad-visually-hidden' });
  const trend = h('span', { class: 'oad-c-stat-trend', attrs: { hidden: true } }, arrow, trendWords, trendText);
  const element = h('div', { class: 'oad-c-stat', attrs: { role: 'group', 'aria-labelledby': labelId } }, label, value, trend);
  return {
    element,
    update(node) {
      setText(label, labelOf(node));
      const v = node.props['value'];
      // A whole amount is shown whole, as a figure reads best; an amount with cents keeps them.
      const digits = typeof v === 'number' && Number.isInteger(v) ? 0 : 2;
      // A date or a date and time given as such is shown for people.
      const shown = typeof v === 'number' && Number.isFinite(v) ? ctx.format.number(v, node.props['format'], node.props['currency'], { maximumFractionDigits: digits }) : typeof v === 'string' ? (isIsoDate(v) ? ctx.format.date(v, 'date') : isIsoStamp(v) ? ctx.format.date(v, 'datetime') : clean(v, 200)) : '';
      setText(value, shown);
      const t = obj(node.props, 'trend');
      const direction = oneOf(t?.['direction'], ['up', 'down', 'flat'], 'flat');
      const sentiment = oneOf(t?.['sentiment'], ['positive', 'negative', 'neutral'], 'neutral');
      setAttr(trend, 'hidden', t === undefined);
      setAttr(trend, 'data-sentiment', sentiment);
      setText(arrow, TREND_ARROW[direction] ?? '');
      const words = [`Trend ${TREND_WORDS[direction] ?? ''}`, SENTIMENT_WORDS[sentiment] ?? ''].filter((x) => x !== '').join(', ');
      setText(trendWords, `${words}. `);
      setText(trendText, clean(fieldStr(t, 'label') ?? '', 200));
    },
  };
};

export const progress: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const id = ctx.id('progress');
  const label = h('label', { class: 'oad-c-progress-label', attrs: { for: id, dir: 'auto' } });
  const amount = h('span', { class: 'oad-c-progress-amount oad-muted' });
  const bar = h('progress', { class: 'oad-c-progress-bar', attrs: { id } });
  const element = h('div', { class: 'oad-c-progress' }, h('div', { class: 'oad-c-progress-head' }, label, amount), bar);
  return {
    element,
    update(node) {
      setText(label, labelOf(node));
      const max = num(node.props, 'max');
      const m = max !== undefined && max > 0 ? max : 100;
      const v = num(node.props, 'value');
      setAttr(bar, 'max', m);
      if (v === undefined) {
        bar.removeAttribute('value');
        setText(amount, 'In progress');
        setAttr(bar, 'aria-valuetext', 'In progress');
        return;
      }
      const clamped = Math.min(m, Math.max(0, v));
      setAttr(bar, 'value', clamped);
      const pct = ctx.format.number(clamped / m, 'percent', undefined, { maximumFractionDigits: 0 });
      const fmt = node.props['format'] === 'currency' ? 'currency' : 'plain';
      const money = (x: number): string => ctx.format.number(x, fmt, node.props['currency'], { maximumFractionDigits: fmt === 'currency' && Number.isInteger(v) && Number.isInteger(m) ? 0 : 2 });
      // A percent format reads as the share alone: 0.62 of 1 is 62%, never 0.62 of 1 (62%).
      const words = (m === 100 && fmt === 'plain') || node.props['format'] === 'percent' ? pct : `${money(v)} of ${money(m)} (${pct})`;
      setText(amount, words);
      setAttr(bar, 'aria-valuetext', words);
    },
  };
};

export const alert: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const iconSlot = h('span', { class: 'oad-c-alert-icon' });
  const toneWords = h('span', { class: 'oad-visually-hidden' });
  const title = h('span', { attrs: { dir: 'auto' } });
  const message = h('p', { class: 'oad-c-alert-message', attrs: { dir: 'auto' } });
  const dismiss = h('button', { class: 'oad-btn oad-btn--quiet oad-btn--small oad-icon-btn', attrs: { type: 'button', 'aria-label': 'Dismiss' } }, ctx.icon('close'));
  const strong = h('p', { class: 'oad-strong' }, toneWords, title);
  const grow = h('div', { class: 'oad-grow' }, strong, message);
  const element = h('div', { class: 'oad-notice oad-c-alert' }, iconSlot, grow, dismiss);
  // With actions, the title and message are one block and the actions follow it on its line, or under it when there is no room;
  // the control to dismiss stays apart, after both.
  const textBlock = h('div', { class: 'oad-c-alert-text' });
  const actions = headerActions(ctx, () => (textBlock.parentNode === grow ? textBlock : null));
  let tone: Tone | undefined;
  dismiss.addEventListener('click', () => {
    if (bool(ctx.node().props, 'dismissible')) void ctx.event('dismiss', {});
  });
  return {
    element,
    update(node) {
      const t = oneOf(node.props['tone'], TONES, 'info');
      if (t !== tone) {
        tone = t;
        for (const x of TONES) element.classList.toggle(`oad-notice--${x}`, x === t);
        iconSlot.replaceChildren();
        const svg = ctx.icon(TONE_ICON[t]);
        if (svg !== null) iconSlot.append(svg);
        // Warnings and problems are announced at once; other tones wait for a pause.
        setAttr(element, 'role', t === 'warning' || t === 'danger' ? 'alert' : 'status');
        setText(toneWords, TONE_WORDS[t] === '' ? '' : `${TONE_WORDS[t]}: `);
      }
      setText(title, labelOf(node));
      const m = text(node, 'message', 4000);
      setText(message, m);
      setAttr(message, 'hidden', m === '');
      setAttr(dismiss, 'hidden', !(bool(node.props, 'dismissible') && ctx.can('dismiss')));
      const has = actionNodes(node).length > 0;
      if (has && textBlock.parentNode !== grow) {
        textBlock.append(strong, message);
        grow.replaceChildren(textBlock);
      } else if (!has && textBlock.parentNode === grow) {
        grow.replaceChildren(strong, message);
      }
      const acts = actions.update(node, labelOf(node));
      place(actions, grow, textBlock, acts);
      grow.classList.toggle('oad-c-headline', acts);
    },
    dispose() {
      actions.dispose();
    },
  };
};
