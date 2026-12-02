/**
 * Content controls: text, heading, image, icon, badge, stat, progress and
 * alert. Style, level, tone and trend map onto token-styled classes and the
 * right elements; tone and trend are always written out or marked with a
 * symbol as well, never shown by colour alone.
 */
import { clean, safeUrl, setAttr } from '../dom.ts';
import { textDirection } from '../direction.ts';
import { hostWords, knownDirection, ordered, showElement, showHostWords, showOrdered } from '../text-order.ts';
import type { ControlRenderer, RenderContext } from '../paint/types.ts';
import { bool, fieldStr, int, isPlain, num, obj, oneOf, str } from '../paint/tree.ts';
import { isIsoDate, isIsoStamp } from '../paint/format.ts';
import { addressLink } from './actions.ts';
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

type Rec = Record<string, unknown>;

function recs(v: unknown): Rec[] {
  return Array.isArray(v) ? v.filter((x): x is Rec => isPlain(x)) : [];
}

/**
 * The heading levels of a formatted text. A view's own headings reach `h4`
 * (its title is `h1`, `core:heading` is drawn one level below its level,
 * a group's title is `h2` to `h4`), so a heading inside a text is always
 * below them: level 1 is `h5`, levels 2 and 3 are `h6`.
 */
const TEXT_HEADINGS = { 1: 'h5', 2: 'h6', 3: 'h6' } as const;

/** The addresses a block's links lead to, so that a block whose words are unchanged but whose link changed is drawn again. */
function addressesOf(b: unknown, links: readonly unknown[], out: unknown[]): unknown[] {
  if (Array.isArray(b)) for (const x of b) addressesOf(x, links, out);
  else if (isPlain(b)) {
    if (typeof b['link'] === 'number') out.push(links[b['link']]);
    for (const k of ['runs', 'items', 'blocks', 'header', 'rows']) if (k in b) addressesOf(b[k], links, out);
  }
  return out;
}

/**
 * Draws a formatted text from the blocks and runs the presenter read; the
 * value itself is never read here. Everything is built as elements and
 * text nodes, and a link is drawn by the code that draws a `core:link` with
 * a `url`, so it is held, refused and shown leading where it leads as that
 * link is.
 */
function drawFormatted(ctx: RenderContext, block: Rec, links: readonly unknown[], disabled: boolean): HTMLElement {
  const { h } = ctx.e;
  // The runs of a block in one element of their own, ordered by the direction of their words together; the block takes the app's.
  const runs = (list: unknown, block: HTMLElement): HTMLElement => {
    const into = h('bdi');
    let anchor: { at: number; label: HTMLElement } | undefined;
    for (const r of recs(list)) {
      const words = clean(typeof r['text'] === 'string' ? r['text'] : '', 20000);
      let piece: Node = ctx.e.text(words);
      if (r['code'] === true) piece = h('code', { class: 'oad-c-text-code' }, piece);
      if (r['emphasis'] === true) piece = h('em', null, piece);
      if (r['strong'] === true) piece = h('strong', null, piece);
      const at = typeof r['link'] === 'number' && Number.isInteger(r['link']) ? r['link'] : undefined;
      if (at === undefined) {
        anchor = undefined;
        into.append(piece);
        continue;
      }
      if (anchor?.at !== at) {
        const address = links[at];
        const a = addressLink(ctx, disabled || typeof address !== 'string' ? undefined : address);
        into.append(a);
        anchor = { at, label: a.querySelector('.oad-c-link-label') as HTMLElement };
      }
      anchor.label.append(piece);
    }
    into.setAttribute('dir', textDirection(into.textContent ?? ''));
    if (into.firstChild !== null) block.append(into);
    return block;
  };
  const blocks = (list: unknown, into: HTMLElement): HTMLElement => {
    for (const b of recs(list)) into.append(drawFormatted(ctx, b, links, disabled));
    return into;
  };
  switch (block['kind']) {
    case 'heading': {
      const level = block['level'] === 2 || block['level'] === 3 ? block['level'] : 1;
      return runs(block['runs'], h(TEXT_HEADINGS[level], { class: `oad-c-text-h oad-c-text-h${level}` }));
    }
    case 'list': {
      const ordered = block['ordered'] === true;
      const start = typeof block['start'] === 'number' && Number.isInteger(block['start']) ? block['start'] : 1;
      const list = h(ordered ? 'ol' : 'ul', { class: 'oad-c-text-list', attrs: { ...(ordered && start !== 1 ? { start } : {}) } });
      for (const item of Array.isArray(block['items']) ? block['items'] : []) list.append(blocks(item, h('li', null)));
      return list;
    }
    case 'code':
      // Code reads left to right whatever the text around it, and scrolls sideways inside itself.
      return h('pre', { class: 'oad-c-text-block', attrs: { dir: 'ltr' } }, h('code', null, clean(typeof block['text'] === 'string' ? block['text'] : '', 20000)));
    case 'quote':
      return blocks(block['blocks'], h('blockquote', { class: 'oad-c-text-quote' }));
    case 'rule':
      return h('hr', { class: 'oad-c-text-rule' });
    case 'table': {
      const align = Array.isArray(block['align']) ? block['align'] : [];
      const cell = (tag: 'th' | 'td', c: unknown, i: number): HTMLElement => {
        const a = align[i];
        return runs(c, h(tag, { attrs: { ...(tag === 'th' ? { scope: 'col' } : {}), ...(a === 'center' || a === 'end' ? { 'data-align': a } : {}) } }));
      };
      const header = Array.isArray(block['header']) ? block['header'] : [];
      const rows = Array.isArray(block['rows']) ? block['rows'] : [];
      const table = h(
        'table',
        { class: 'oad-c-table-grid' },
        h('thead', null, h('tr', null, header.map((c, i) => cell('th', c, i)))),
        h('tbody', null, rows.map((row) => h('tr', null, (Array.isArray(row) ? row : []).map((c, i) => cell('td', c, i))))),
      );
      return h('div', { class: 'oad-c-table-box oad-c-text-table' }, h('div', { class: 'oad-c-table-wrap' }, table));
    }
    default:
      return runs(block['runs'], h('p', { class: 'oad-c-text-p' }));
  }
}

/**
 * A text. A plain one is one paragraph of its value. A formatted one draws
 * the blocks the presenter read, and when the value grows (a reply that
 * arrives in parts) draws again only the blocks that changed: each block is
 * kept with what it was drawn from, and one drawn from the same is kept.
 * The two are different elements, so a text whose format changes puts the
 * one in the other's place.
 */
export const textControl: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const plain = h('p', { class: 'oad-c-text' });
  let formatted: HTMLElement | undefined;
  let more: HTMLElement | undefined;
  let current: HTMLElement = plain;
  let drawn: { sig: string; el: HTMLElement }[] = [];
  // The painter reads the element anew after each update and marks it again (its key, its control, whether it is hidden).
  const swap = (next: HTMLElement): void => {
    if (current.parentNode !== null) current.replaceWith(next);
    current = next;
  };
  return {
    get element(): HTMLElement {
      return current;
    },
    update(node) {
      const style = oneOf(node.props['style'], ['body', 'caption', 'emphasis'], 'body');
      const d = node.display;
      if (!(isPlain(d) && d['format'] === 'markdown' && Array.isArray(d['blocks']))) {
        if (current !== plain) {
          swap(plain);
          drawn = [];
          formatted?.replaceChildren();
        }
        showOrdered(ctx.e, plain, text(node, 'value', 20000), knownDirection(node, '/value'));
        setAttr(plain, 'data-style', style);
        return;
      }
      if (formatted === undefined) formatted = h('div', { class: 'oad-c-text oad-c-text--formatted' });
      if (current !== formatted) swap(formatted);
      setAttr(formatted, 'data-style', style);
      const links = Array.isArray(d['links']) ? d['links'] : [];
      const blocks = recs(d['blocks']);
      const next: { sig: string; el: HTMLElement }[] = [];
      blocks.forEach((b, i) => {
        const sig = `${node.disabled ? 1 : 0}${JSON.stringify(b)}${JSON.stringify(addressesOf(b, links, []))}`;
        const old = drawn[i];
        if (old !== undefined && old.sig === sig) {
          next.push(old);
          return;
        }
        const el = drawFormatted(ctx, b, links, node.disabled);
        if (old !== undefined) old.el.replaceWith(el);
        else if (more !== undefined && more.parentNode === formatted) formatted!.insertBefore(el, more);
        else formatted!.append(el);
        next.push({ sig, el });
      });
      for (const old of drawn.slice(blocks.length)) old.el.remove();
      drawn = next;
      // A text cut by the bounds says so where it ends.
      const left = isPlain(d['leftOut']) ? d['leftOut'] : {};
      const cut = (typeof left['characters'] === 'number' && left['characters'] > 0) || (typeof left['blocks'] === 'number' && left['blocks'] > 0);
      if (cut && more === undefined) more = h('p', { class: 'oad-c-text-more' }, 'The rest of this text is not shown.');
      if (cut) formatted.append(more!);
      else more?.remove();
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
        const next = h(`h${l + 1}` as 'h2', { class: `oad-h${l}` });
        if (el !== undefined) el.replaceWith(next);
        else element.append(next);
        el = next;
        el.textContent = '';
      }
      showOrdered(ctx.e, el, text(node, 'value', 500), knownDirection(node, '/value'));
    },
  };
};

const IMAGE_SCHEMES = ['https', 'http'] as const;
const HOST_SCHEMES = ['https', 'http', 'blob', 'data'] as const;

export const image: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const altText = h('span', { class: 'oad-c-image-alt-text' });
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
    showOrdered(ctx.e, altText, t, knownDirection(ctx.node(), '/alt'));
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
        pending = Promise.resolve(files.url(s, { part: [...node.part] }));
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
  const label = h('span');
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
      showOrdered(ctx.e, label, text(node, 'label', 200), knownDirection(node, '/label'));
    },
  };
};

const TREND_ARROW: Record<string, string> = { up: '↑', down: '↓', flat: '→' };
const TREND_WORDS: Record<string, string> = { up: 'up', down: 'down', flat: 'unchanged' };
const SENTIMENT_WORDS: Record<string, string> = { positive: 'good news', negative: 'bad news', neutral: '' };

export const stat: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const labelId = ctx.id('stat');
  const label = h('span', { class: 'oad-c-stat-label', attrs: { id: labelId } });
  const value = h('span', { class: 'oad-c-stat-value oad-figure' });
  const arrow = h('span', { class: 'oad-c-stat-arrow', attrs: { 'aria-hidden': 'true' } });
  const trendText = h('span');
  const trendWords = h('span', { class: 'oad-visually-hidden' });
  const trend = h('span', { class: 'oad-c-stat-trend', attrs: { hidden: true } }, arrow, trendWords, trendText);
  const element = h('div', { class: 'oad-c-stat', attrs: { role: 'group', 'aria-labelledby': labelId } }, label, value, trend);
  return {
    element,
    update(node) {
      showOrdered(ctx.e, label, labelOf(node), knownDirection(node, '/label'));
      const v = node.props['value'];
      // A whole amount is shown whole, as a figure reads best; an amount with cents keeps them.
      const digits = typeof v === 'number' && Number.isInteger(v) ? 0 : 2;
      // A date or a date and time given as such is shown for people.
      const shown = typeof v === 'number' && Number.isFinite(v) ? ctx.format.number(v, node.props['format'], node.props['currency'], { maximumFractionDigits: digits }) : typeof v === 'string' ? (isIsoDate(v) ? ctx.format.date(v, 'date') : isIsoStamp(v) ? ctx.format.date(v, 'datetime') : clean(v, 200)) : '';
      // A figure the host formatted keeps its sign and its symbol with its digits; a text of the app reads in its own order.
      showOrdered(ctx.e, value, shown, typeof v === 'string' && !isIsoDate(v) && !isIsoStamp(v) ? knownDirection(node, '/value') : undefined);
      const t = obj(node.props, 'trend');
      const direction = oneOf(t?.['direction'], ['up', 'down', 'flat'], 'flat');
      const sentiment = oneOf(t?.['sentiment'], ['positive', 'negative', 'neutral'], 'neutral');
      setAttr(trend, 'hidden', t === undefined);
      setAttr(trend, 'data-sentiment', sentiment);
      setText(arrow, TREND_ARROW[direction] ?? '');
      setAttr(arrow, 'data-direction', direction);
      const words = [`Trend ${TREND_WORDS[direction] ?? ''}`, SENTIMENT_WORDS[sentiment] ?? ''].filter((x) => x !== '').join(', ');
      showHostWords(ctx.e, trendWords, `${words}. `);
      showOrdered(ctx.e, trendText, clean(fieldStr(t, 'label') ?? '', 200), knownDirection(node, '/trend/label'));
    },
  };
};

export const progress: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const id = ctx.id('progress');
  const label = h('label', { class: 'oad-c-progress-label', attrs: { for: id } });
  const amount = h('span', { class: 'oad-c-progress-amount oad-muted' });
  const bar = h('progress', { class: 'oad-c-progress-bar', attrs: { id } });
  const element = h('div', { class: 'oad-c-progress' }, h('div', { class: 'oad-c-progress-head' }, label, amount), bar);
  return {
    element,
    update(node) {
      showOrdered(ctx.e, label, labelOf(node), knownDirection(node, '/label'));
      const max = num(node.props, 'max');
      const m = max !== undefined && max > 0 ? max : 100;
      const v = num(node.props, 'value');
      setAttr(bar, 'max', m);
      if (v === undefined) {
        bar.removeAttribute('value');
        showHostWords(ctx.e, amount, 'In progress');
        setAttr(bar, 'aria-valuetext', 'In progress');
        return;
      }
      const clamped = Math.min(m, Math.max(0, v));
      setAttr(bar, 'value', clamped);
      const pct = ctx.format.number(clamped / m, 'percent', undefined, { maximumFractionDigits: 0 });
      const fmt = node.props['format'] === 'currency' ? 'currency' : 'plain';
      const money = (x: number): string => ctx.format.number(x, fmt, node.props['currency'], { maximumFractionDigits: fmt === 'currency' && Number.isInteger(v) && Number.isInteger(m) ? 0 : 2 });
      // A percent format reads as the share alone: 0.62 of 1 is 62%, never 0.62 of 1 (62%).
      const share = (m === 100 && fmt === 'plain') || node.props['format'] === 'percent';
      const words = share ? pct : `${money(v)} of ${money(m)} (${pct})`;
      // The host's sentence reads left to right in English, each figure kept in one piece.
      showElement(amount, share ? ordered(ctx.e, pct) : hostWords(ctx.e, ordered(ctx.e, money(v)), ' of ', ordered(ctx.e, money(m)), ' (', ordered(ctx.e, pct), ')'));
      setAttr(bar, 'aria-valuetext', words);
    },
  };
};

export const alert: ControlRenderer = (ctx) => {
  const { h } = ctx.e;
  const iconSlot = h('span', { class: 'oad-c-alert-icon' });
  const toneWords = h('span', { class: 'oad-visually-hidden' });
  const title = h('span');
  const message = h('p', { class: 'oad-c-alert-message' });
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
        showHostWords(ctx.e, toneWords, TONE_WORDS[t] === '' ? '' : `${TONE_WORDS[t]}: `);
      }
      showOrdered(ctx.e, title, labelOf(node), knownDirection(node, '/label'));
      const m = text(node, 'message', 4000);
      showOrdered(ctx.e, message, m, knownDirection(node, '/message'));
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
