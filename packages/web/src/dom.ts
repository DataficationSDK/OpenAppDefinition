/**
 * The element helper every part of this package builds its interface with.
 *
 * Text from definitions, catalogs, providers and state is untrusted. The
 * helper only ever turns strings into text nodes, sets attributes from a
 * fixed allowlist, and offers no way to insert markup. Addresses reach
 * `href` and `src` only through `safeUrl`, which accepts the schemes a caller
 * lists and nothing else.
 */

/** Schemes a caller may allow for an address. Anything else is never accepted. */
export type UrlScheme = 'http' | 'https' | 'mailto' | 'tel' | 'blob' | 'data';

declare const safeUrlBrand: unique symbol;

/** An address that passed `safeUrl`. Only this type can become an `href` or `src`. */
export type SafeUrl = string & { readonly [safeUrlBrand]: true };

/** Image types a `data:` address may carry. SVG is excluded because it can hold script and remote references. */
const DATA_IMAGE = /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/]+={0,2}$/;

// C0 and C1 controls, and the characters browsers strip or ignore inside an
// address. An address that holds any of them is refused rather than cleaned,
// so what is shown is exactly what would be followed.
const UNSAFE_ADDRESS_CHARS = /[\u0000-\u0020\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/u;

const MAX_URL = 8192;
const MAX_DATA_URL = 2 * 1024 * 1024;

/**
 * Returns the normalized address when `value` is an absolute address whose
 * scheme is in `schemes`, and `undefined` otherwise. Relative references,
 * addresses with embedded credentials (`https://bank@evil.example`), control
 * or invisible characters, and `data:` addresses other than base64 raster
 * images are refused. Script and file schemes, and every other
 * scheme can never be listed.
 */
export function safeUrl(value: unknown, schemes: readonly UrlScheme[]): SafeUrl | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  const limit = schemes.includes('data') && value.startsWith('data:') ? MAX_DATA_URL : MAX_URL;
  if (value.length > limit) return undefined;
  if (UNSAFE_ADDRESS_CHARS.test(value)) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  if (!(ALL_SCHEMES as readonly string[]).includes(scheme)) return undefined;
  if (!schemes.includes(scheme as UrlScheme)) return undefined;
  switch (scheme) {
    case 'http':
    case 'https':
      if (url.username !== '' || url.password !== '' || url.hostname === '') return undefined;
      return url.href as SafeUrl;
    case 'mailto':
    case 'tel':
      return url.href as SafeUrl;
    case 'blob': {
      // A blob address names its creating origin; only blobs this page could have made are accepted.
      const inner = url.pathname;
      let origin: URL;
      try {
        origin = new URL(inner);
      } catch {
        return undefined;
      }
      if (origin.protocol !== 'http:' && origin.protocol !== 'https:') return undefined;
      return url.href as SafeUrl;
    }
    case 'data':
      return DATA_IMAGE.test(value) ? (value as SafeUrl) : undefined;
    default:
      return undefined;
  }
}

const ALL_SCHEMES: readonly UrlScheme[] = ['http', 'https', 'mailto', 'tel', 'blob', 'data'];

/** Attributes the helper sets. Everything else, including every `on*` attribute and `style`, is refused. */
const ATTRIBUTES = new Set([
  'id',
  'role',
  'title',
  'lang',
  'dir',
  'tabindex',
  'hidden',
  'for',
  'type',
  'name',
  'colspan',
  'rowspan',
  'scope',
  'headers',
  'datetime',
  'open',
  'inert',
  'autocomplete',
  'placeholder',
  'min',
  'max',
  'step',
  'inputmode',
  'maxlength',
  'minlength',
  'pattern',
  'required',
  'readonly',
  'multiple',
  'size',
  'alt',
  'width',
  'height',
  'loading',
  'decoding',
  'part',
  'slot',
  'start',
  'reversed',
  'value',
  'label',
  'list',
  'form',
  'accept',
  'spellcheck',
  'translate',
  'enterkeyhint',
  'download',
  'referrerpolicy',
  // A hint to open the camera or microphone for a file input; it names a source, never an address.
  'capture',
]);

const ARIA = /^aria-(?:activedescendant|atomic|autocomplete|busy|checked|colcount|colindex|colspan|controls|current|describedby|description|details|disabled|errormessage|expanded|flowto|haspopup|hidden|invalid|keyshortcuts|label|labelledby|level|live|modal|multiline|multiselectable|orientation|owns|placeholder|posinset|pressed|readonly|relevant|required|roledescription|rowcount|rowindex|rowspan|selected|setsize|sort|valuemax|valuemin|valuenow|valuetext)$/;
const DATA_ATTRIBUTE = /^data-[a-z][a-z0-9-]{0,63}$/;

/** Elements the helper creates. Script, style, frames, objects, forms that submit and links without `safeUrl` are not among them. */
const TAGS = new Set([
  'a',
  'abbr',
  'article',
  'aside',
  'b',
  'bdi',
  'blockquote',
  'br',
  'button',
  // Drawn into only through its 2D context; it holds no markup and loads nothing itself.
  'canvas',
  'caption',
  'code',
  'col',
  'colgroup',
  'data',
  'dd',
  'del',
  'details',
  'dfn',
  'dialog',
  'div',
  'dl',
  'dt',
  'em',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'i',
  'img',
  'input',
  'ins',
  'kbd',
  'label',
  'legend',
  'li',
  'main',
  'mark',
  'meter',
  'nav',
  'ol',
  'optgroup',
  'option',
  'output',
  'p',
  'pre',
  'progress',
  'q',
  's',
  'samp',
  'section',
  'select',
  'small',
  'span',
  'strong',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'textarea',
  'tfoot',
  'th',
  'thead',
  'time',
  'tr',
  'u',
  'ul',
  'var',
  'wbr',
]);

/** Properties set directly on the element, for form state that attributes do not track. */
export interface ElementProperties {
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  selected?: boolean;
  indeterminate?: boolean;
  open?: boolean;
}

/**
 * CSS properties a caller may set through `styles`. Values are checked by
 * `safeStyleValue`, so nothing set this way can load a resource or reach
 * outside the declaration.
 */
const STYLE_PROPERTIES = new Set([
  'width',
  'height',
  'min-width',
  'max-width',
  'min-height',
  'max-height',
  'inline-size',
  'block-size',
  'flex-basis',
  'flex-grow',
  'flex-shrink',
  'grid-column',
  'grid-row',
  'grid-template-columns',
  'aspect-ratio',
  'gap',
  'order',
  'opacity',
  'transform',
  'inset-inline-start',
  'inset-block-start',
  'color',
  'background-color',
  'border-color',
  'stroke',
  'fill',
]);

const STYLE_VALUE = /^[A-Za-z0-9 .,%#()+*/-]{1,200}$/;

/**
 * True when `value` may be set as a CSS value through the CSS object model:
 * only letters, digits, spaces and arithmetic punctuation, and no function
 * that can fetch (`url`, `image`, `image-set`, `cross-fade`, `element`,
 * `src`) or escape.
 */
export function safeStyleValue(value: string): boolean {
  if (!STYLE_VALUE.test(value)) return false;
  return !/(?:url|image|src|element|expression|cross-fade|paint)\s*\(/i.test(value);
}

/** A custom property this package or the painter may set: `--oad-` and a lowercase name. */
const CUSTOM_PROPERTY = /^--oad-[a-z0-9-]{1,96}$/;

export type Child = Node | string | number | null | undefined | false | readonly Child[];

type Listener = (event: Event) => void;

export interface Props {
  class?: string | readonly (string | false | null | undefined)[];
  /** Attributes from the allowlist. `true` sets an empty attribute; `false`, `null` and `undefined` leave it out. */
  attrs?: Record<string, string | number | boolean | null | undefined>;
  /** Element properties, for form state. */
  props?: ElementProperties;
  /** `href` of a link. Only a value returned by `safeUrl`. */
  href?: SafeUrl;
  /** `src` of an image. Only a value returned by `safeUrl`. */
  src?: SafeUrl;
  /** CSS properties from the allowlist, and `--oad-*` custom properties, set through the CSS object model. */
  styles?: Record<string, string | number>;
  /** Event listeners, added with `addEventListener`. */
  on?: Record<string, Listener>;
}

/** Thrown when a caller asks for something the helper does not allow. It names what was refused, never a value. */
export class ElementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ElementError';
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * SVG elements the helper creates. Nothing that references another
 * resource or document is among them: no `image`, `use`, `a`,
 * `foreignObject`, `script`, `style`, animation, filters or patterns.
 */
const SVG_TAGS = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'title', 'desc']);

/** SVG attributes whose values are geometry: numbers, lists of numbers and path commands only. */
const SVG_GEOMETRY = new Set(['viewBox', 'd', 'points', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'stroke-width', 'stroke-dasharray', 'opacity', 'fill-opacity', 'stroke-opacity', 'font-size', 'font-weight', 'dx', 'dy']);
const GEOMETRY_VALUE = /^[0-9eE.,\s+\-MmLlHhVvCcSsQqTtAaZz%]{0,20000}$/;

/** SVG presentation attributes with keyword values, checked like CSS values so none can name a resource. */
const SVG_PRESENTATION = new Set(['fill', 'stroke', 'transform', 'stroke-linecap', 'stroke-linejoin', 'text-anchor', 'dominant-baseline', 'preserveAspectRatio', 'vector-effect', 'pointer-events', 'focusable', 'paint-order']);

/** SVG attributes that hold inert text. */
const SVG_TEXT = new Set(['id', 'role', 'tabindex', 'lang', 'dir']);

/** Properties of an SVG element. There is no way to give one an address. */
export interface SvgProps {
  class?: string | readonly (string | false | null | undefined)[];
  attrs?: Record<string, string | number | boolean | null | undefined>;
  styles?: Record<string, string | number>;
  on?: Record<string, Listener>;
}

/** Sets one allowlisted SVG attribute, checking its value by kind. */
export function setSvgAttr(el: Element, name: string, value: string | number | boolean | null | undefined): void {
  const text = SVG_TEXT.has(name) || ARIA.test(name) || DATA_ATTRIBUTE.test(name);
  if (!text && !SVG_GEOMETRY.has(name) && !SVG_PRESENTATION.has(name)) {
    throw new ElementError(`the SVG attribute ${JSON.stringify(name.slice(0, 64))} is not allowed`);
  }
  if (value === false || value === null || value === undefined) {
    el.removeAttribute(name);
    return;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) throw new ElementError(`the SVG attribute ${name} needs a finite number`);
  const s = value === true ? '' : String(value);
  if (SVG_GEOMETRY.has(name) && !GEOMETRY_VALUE.test(s)) throw new ElementError(`the value for the SVG attribute ${name} is not geometry`);
  if (SVG_PRESENTATION.has(name) && s !== '' && !safeStyleValue(s)) throw new ElementError(`the value for the SVG attribute ${name} is not allowed`);
  el.setAttribute(name, s);
}

export interface Elements {
  readonly document: Document;
  /** Creates an element from the allowlist with the given properties and children. Strings become text nodes. */
  h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K];
  /** Creates an SVG element from the allowlist. Strings become text nodes. */
  s<K extends keyof SVGElementTagNameMap>(tag: K, props?: SvgProps | null, ...children: Child[]): SVGElementTagNameMap[K];
  /** A text node. */
  text(value: unknown): Text;
  /** A document fragment holding the children. */
  fragment(...children: Child[]): DocumentFragment;
}

/** Applies allowlisted attributes, properties, styles and listeners to an element this helper did not necessarily create. */
export function setProps(el: HTMLElement, props: Props): void {
  if (props.class !== undefined) {
    const list = typeof props.class === 'string' ? props.class.split(/\s+/) : props.class;
    for (const c of list) if (typeof c === 'string' && c !== '') el.classList.add(c);
  }
  if (props.attrs !== undefined) {
    for (const [name, value] of Object.entries(props.attrs)) setAttr(el, name, value);
  }
  if (props.href !== undefined) {
    if (el.localName !== 'a') throw new ElementError('href is only set on links');
    el.setAttribute('href', checkedUrl(props.href));
    // Links leave the host: open them apart from it, and never give the destination a handle on this page.
    el.setAttribute('target', '_blank');
    el.setAttribute('rel', 'noopener noreferrer');
    el.setAttribute('referrerpolicy', 'no-referrer');
  }
  if (props.src !== undefined) {
    if (el.localName !== 'img') throw new ElementError('src is only set on images');
    el.setAttribute('src', checkedUrl(props.src));
    el.setAttribute('referrerpolicy', 'no-referrer');
  }
  if (props.props !== undefined) {
    const p = props.props;
    const target = el as unknown as Record<string, unknown>;
    if (p.value !== undefined) target['value'] = String(p.value);
    if (p.checked !== undefined) target['checked'] = p.checked === true;
    if (p.disabled !== undefined) target['disabled'] = p.disabled === true;
    if (p.selected !== undefined) target['selected'] = p.selected === true;
    if (p.indeterminate !== undefined) target['indeterminate'] = p.indeterminate === true;
    if (p.open !== undefined) target['open'] = p.open === true;
  }
  if (props.styles !== undefined) {
    for (const [name, raw] of Object.entries(props.styles)) setStyle(el, name, raw);
  }
  if (props.on !== undefined) {
    for (const [type, listener] of Object.entries(props.on)) {
      if (typeof listener !== 'function') throw new ElementError(`the listener for ${type} is not a function`);
      el.addEventListener(type, listener);
    }
  }
}

/** Sets one allowlisted attribute. */
export function setAttr(el: Element, name: string, value: string | number | boolean | null | undefined): void {
  const lower = name.toLowerCase();
  if (lower !== name || !(ATTRIBUTES.has(name) || ARIA.test(name) || DATA_ATTRIBUTE.test(name))) {
    throw new ElementError(`the attribute ${JSON.stringify(name.slice(0, 64))} is not allowed`);
  }
  if (value === false || value === null || value === undefined) {
    el.removeAttribute(name);
    return;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) throw new ElementError(`the attribute ${name} needs a finite number`);
  el.setAttribute(name, value === true ? '' : String(value));
}

/** Sets one allowlisted CSS property or `--oad-*` custom property through the CSS object model. */
export function setStyle(el: HTMLElement | SVGElement, name: string, raw: string | number): void {
  if (!STYLE_PROPERTIES.has(name) && !CUSTOM_PROPERTY.test(name)) throw new ElementError(`the style property ${JSON.stringify(name.slice(0, 64))} is not allowed`);
  const value = typeof raw === 'number' ? (Number.isFinite(raw) ? String(raw) : '') : raw;
  if (value === '' || !safeStyleValue(value)) throw new ElementError(`the value for the style property ${name} is not allowed`);
  el.style.setProperty(name, value);
}

function checkedUrl(value: SafeUrl): string {
  // The brand is a compile-time promise; check again so a cast cannot smuggle an address in.
  if (safeUrl(value, ALL_SCHEMES) !== value) throw new ElementError('the address did not pass safeUrl');
  return value;
}

function append(doc: Document, parent: Node, child: Child): void {
  if (child === null || child === undefined || child === false) return;
  if (typeof child === 'string' || typeof child === 'number') {
    parent.appendChild(doc.createTextNode(String(child)));
    return;
  }
  if (Array.isArray(child)) {
    for (const c of child as readonly Child[]) append(doc, parent, c);
    return;
  }
  parent.appendChild(child as Node);
}

/** The element helper bound to one document. */
export function elements(doc: Document): Elements {
  return {
    document: doc,
    h(tag, props, ...children) {
      if (!TAGS.has(tag)) throw new ElementError(`the element ${JSON.stringify(String(tag).slice(0, 32))} is not allowed`);
      const el = doc.createElement(tag);
      if (props !== null && props !== undefined) setProps(el, props);
      for (const c of children) append(doc, el, c);
      return el;
    },
    s(tag, props, ...children) {
      if (!SVG_TAGS.has(tag)) throw new ElementError(`the SVG element ${JSON.stringify(String(tag).slice(0, 32))} is not allowed`);
      const el = doc.createElementNS(SVG_NS, tag) as SVGElementTagNameMap[typeof tag];
      if (props !== null && props !== undefined) {
        if (props.class !== undefined) {
          const list = typeof props.class === 'string' ? props.class.split(/\s+/) : props.class;
          for (const c of list) if (typeof c === 'string' && c !== '') el.classList.add(c);
        }
        if (props.attrs !== undefined) for (const [name, value] of Object.entries(props.attrs)) setSvgAttr(el, name, value);
        if (props.styles !== undefined) for (const [name, raw] of Object.entries(props.styles)) setStyle(el, name, raw);
        if (props.on !== undefined) {
          for (const [type, listener] of Object.entries(props.on)) {
            if (typeof listener !== 'function') throw new ElementError(`the listener for ${type} is not a function`);
            el.addEventListener(type, listener);
          }
        }
      }
      for (const c of children) append(doc, el, c);
      return el;
    },
    text(value) {
      return doc.createTextNode(typeof value === 'string' ? value : String(value));
    },
    fragment(...children) {
      const f = doc.createDocumentFragment();
      for (const c of children) append(doc, f, c);
      return f;
    },
  };
}

/** The document views use when the caller gives none. */
export function defaultDocument(doc?: Document): Document {
  const d = doc ?? (globalThis as { document?: Document }).document;
  if (d === undefined) throw new ElementError('no document is available; pass one in the options');
  return d;
}

/** Removes every child of a node. */
export function clear(node: Node): void {
  while (node.firstChild !== null) node.removeChild(node.firstChild);
}

// Embeddings and overrides (U+202A to U+202E) can reorder the text around
// them, so author text could make a host label read differently: they are
// removed, with the other invisible formatting characters. Other controls
// become spaces.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/gu;
// Painted text keeps the joiners (U+200C, U+200D), the direction marks
// (U+200E, U+200F, U+061C) and the isolates (U+2066 to U+2069) when they are
// balanced: every place that puts painted text among words of its own holds
// it in an element that isolates it.
const PAINTED_REMOVED = /[\u200b\u202a-\u202e\u2060-\u2065\ufeff]/gu;
// Text that is put into a string (an accessible name, a title) or that a
// person approves or reads back keeps only the joiners: a direction mark
// would show the parts of a value in another order than the value has.
const EXACT_REMOVED = /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu;

function asText(value: unknown): string {
  return typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
}

function shorten(s: string, max: number): { text: string; shortened: boolean } {
  const chars = [...s];
  if (chars.length <= max) return { text: s, shortened: false };
  return { text: `${chars.slice(0, Math.max(1, max - 1)).join('')}…`, shortened: true };
}

/**
 * The text with only its balanced isolates: an opener (U+2066 to U+2068) is
 * kept when a later U+2069 on the same line closes it, and a U+2069 only when
 * it closes an open opener. A line break ends every open isolate.
 */
function balancedIsolates(s: string): string {
  if (!/[\u2066-\u2069]/u.test(s)) return s;
  const chars = [...s];
  const keep = chars.map(() => true);
  let open: number[] = [];
  const endLine = (): void => {
    for (const i of open) keep[i] = false;
    open = [];
  };
  chars.forEach((ch, i) => {
    if (ch === '\n' || ch === '\r') endLine();
    else if (ch >= '\u2066' && ch <= '\u2068') open.push(i);
    else if (ch === '\u2069') {
      if (open.length > 0) open.pop();
      else keep[i] = false;
    }
  });
  endLine();
  return chars.filter((_, i) => keep[i]).join('');
}

/**
 * Untrusted text prepared for display in an element of the painter's own:
 * embeddings, overrides and other invisible characters removed, control
 * characters replaced by spaces, and the length capped at `max` characters
 * with an ellipsis. The joiners and the direction marks stay, and so do the
 * isolates that are balanced on their line once the text is shortened.
 * Returns the shown text and whether it was shortened.
 */
export function displayText(value: unknown, max = 2000): { text: string; shortened: boolean } {
  const { text, shortened } = shorten(asText(value).replace(PAINTED_REMOVED, '').replace(CONTROL, ' '), max);
  return { text: balancedIsolates(text), shortened };
}

/** `displayText` without the flag. */
export function clean(value: unknown, max = 2000): string {
  return displayText(value, max).text;
}

/**
 * Untrusted text prepared for a string the painter builds (an accessible
 * name, a title, a sentence written as text) or for a value a person approves
 * or reads back: as `displayText`, except that the direction marks and the
 * isolates are removed too. Only the joiners stay.
 */
export function exactString(value: unknown, max = 2000): string {
  return shorten(asText(value).replace(EXACT_REMOVED, '').replace(CONTROL, ' '), max).text;
}

let idCounter = 0;

/** A document-unique id for labelling elements. */
export function uniqueId(prefix: string): string {
  idCounter += 1;
  return `oad-${prefix}-${idCounter.toString(36)}`;
}
