/**
 * The fixed icon set: the icon vocabulary, the names the core catalog's
 * `IconName` type lists as known, drawn as strokes on a 24 by 24 grid. Path
 * data is static text in this file; a name from a definition only ever
 * selects an entry, so nothing from a definition reaches an SVG attribute.
 */
import type { Elements } from '../dom.ts';

const ICONS: Readonly<Record<string, string>> = Object.freeze({
  add: 'M12 5v14M5 12h14',
  remove: 'M5 12h14',
  edit: 'M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4',
  delete: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6',
  close: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12l5 5L19 7',
  search: 'M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14zM16 16l5 5',
  filter: 'M4 5h16l-6 7v6l-4 2v-8z',
  sort: 'M8 4v16M4 8l4-4 4 4M16 20V4M12 16l4 4 4-4',
  menu: 'M4 6h16M4 12h16M4 18h16',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  back: 'M15 5l-7 7 7 7',
  forward: 'M9 5l7 7-7 7',
  up: 'M5 15l7-7 7 7',
  down: 'M5 9l7 7 7-7',
  home: 'M4 11l8-7 8 7M6 9.5V20h12V9.5M10 20v-6h4v6',
  settings: 'M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6zM12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9L7 7M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1',
  user: 'M12 4a4 4 0 1 0 0 8a4 4 0 1 0 0-8zM4 21c0-4 4-7 8-7s8 3 8 7',
  users: 'M9 5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7zM2 20c0-3.5 3-6 7-6s7 2.5 7 6M16 5.2a3.5 3.5 0 0 1 0 6.6M18 14.5c2.4.7 4 2.8 4 5.5',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v5M16 3v5',
  clock: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM12 7v5l3 3',
  location: 'M12 21s7-6.5 7-12a7 7 0 0 0-14 0c0 5.5 7 12 7 12zM12 6.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5z',
  camera: 'M4 8h4l2-3h4l2 3h4v12H4zM12 10a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7z',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 8.5h.01',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  attach: 'M20 11l-8.5 8.5a5 5 0 0 1-7-7L13 4a3.3 3.3 0 0 1 4.7 4.7L9.3 17a1.7 1.7 0 0 1-2.3-2.3L15 7',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  upload: 'M12 20V9M7 14l5-5 5 5M5 4h14',
  share: 'M18 3a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5zM6 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5zM18 16a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5zM8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  mail: 'M3 6h18v12H3zM3 7l9 6 9-6',
  phone: 'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z',
  chat: 'M4 5h16v11H9l-5 4z',
  notification: 'M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0',
  star: 'M12 3l2.8 5.8 6.2.9-4.5 4.4 1.1 6.2L12 17.4l-5.6 2.9 1.1-6.2L3 9.7l6.2-.9z',
  heart: 'M12 20s-8-5-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 9c0 6-8 11-8 11z',
  info: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM12 11v6M12 7.5v.01',
  help: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.7M12 17v.01',
  warning: 'M12 4L2.5 20h19zM12 10v4M12 17v.01',
  error: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM9 9l6 6M15 9l-6 6',
  success: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM8 12l3 3 5-6',
  lock: 'M6 11h12v10H6zM8 11V8a4 4 0 0 1 8 0v3',
  play: 'M8 5v14l11-7z',
  pause: 'M8 5v14M16 5v14',
  stop: 'M6 6h12v12H6z',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  chart: 'M4 20h16M6 17v-4M12 17V8M18 17V4',
  dashboard: 'M4 4h6v8H4zM14 4h6v4h-6zM14 12h6v8h-6zM4 16h6v4H4z',
  list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  table: 'M4 5h16v14H4zM4 10h16M10 5v14',
  folder: 'M4 5h5l2 3h9v11H4z',
  tag: 'M5 5h7l7.5 7.5-7 7L5 12zM8.5 8.5h.01',
  inbox: 'M4 13h4.5l1.5 3h4l1.5-3H20M4 13v6h16v-6l-2.5-8h-11z',
  money: 'M3 6h18v12H3zM12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5zM6 12h.01M18 12h.01',
  undo: 'M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  redo: 'M15 14l5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13',
  eraser: 'M9 20l-5-5L13 6l5 5zM8.5 10.5l5 5M9 20h11',
  line: 'M5 19L19 5',
  rectangle: 'M4 7h16v10H4z',
  ellipse: 'M4 12a8 5.5 0 1 0 16 0a8 5.5 0 1 0-16 0z',
  text: 'M5 7V5h14v2M12 5v14M9.5 19h5',
  pointer: 'M6 3v15.5l4.2-4H17zM10.8 15l2.9 5.6',
  hand: 'M7.5 12.6V6.5a2 2 0 0 1 4 0V11M11.5 11V4.5a2 2 0 0 1 4 0V11M15.5 11V6.5a2 2 0 0 1 4 0V14a7 7 0 0 1-7 7h-.6a6 6 0 0 1-4.9-2.5l-2.9-3.2a1.55 1.55 0 0 1 2.3-2L7.5 14.6',
  fill: 'M3 12l7-7 7 7-7 7zM3 12h14M19.5 15.5s2 2.3 2 3.5a2 2 0 0 1-4 0c0-1.2 2-3.5 2-3.5z',
});

/** Icons the host itself uses that are not in the contract's vocabulary. */
const HOST_ICONS: Readonly<Record<string, string>> = Object.freeze({
  external: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  shield: 'M12 3l7 3v5.5c0 4.5-3 8-7 9.5-4-1.5-7-5-7-9.5V6z',
  app: 'M5 5h6v6H5zM13 5h6v6h-6zM5 13h6v6H5zM13 13h6v6h-6z',
  // Six dots in two columns: the grip an item is moved by.
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  // A globe: its outline, one meridian and the equator. The choice of the language an app is shown in.
  globe: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM3 12h18M12 3c2.4 2.5 3.6 5.5 3.6 9s-1.2 6.5-3.6 9c-2.4-2.5-3.6-5.5-3.6-9s1.2-6.5 3.6-9z',
});

/** Icons that point along the reading direction and are mirrored in right-to-left text. */
const DIRECTIONAL = new Set(['back', 'forward', 'external', 'undo', 'redo', 'list', 'chat']);

/** The icon names every host should know: the icon vocabulary. */
export const ICON_NAMES: readonly string[] = Object.freeze(Object.keys(ICONS));

export function hasIcon(name: unknown): boolean {
  return typeof name === 'string' && Object.hasOwn(ICONS, name);
}

/**
 * An icon as inline SVG, or null when the name is not in the set. Without a
 * label it is hidden from assistive technology; with one it is an image
 * named by the label.
 */
export function iconElement(e: Elements, name: unknown, label?: string, host = false): SVGSVGElement | null {
  if (typeof name !== 'string') return null;
  const d = Object.hasOwn(ICONS, name) ? ICONS[name] : host && Object.hasOwn(HOST_ICONS, name) ? HOST_ICONS[name] : undefined;
  if (d === undefined) return null;
  const labelled = typeof label === 'string' && label.trim() !== '';
  return e.s(
    'svg',
    {
      class: ['oad-icon', DIRECTIONAL.has(name) ? 'oad-icon--directional' : null],
      attrs: {
        viewBox: '0 0 24 24',
        width: 24,
        height: 24,
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 2,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        focusable: 'false',
        role: labelled ? 'img' : null,
        'aria-label': labelled ? label : null,
        'aria-hidden': labelled ? null : 'true',
        'data-icon': name,
      },
    },
    e.s('path', { attrs: { d } }),
  );
}
