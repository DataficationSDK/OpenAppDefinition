/**
 * The tool server's side of the screen: pure helpers that say whether a
 * client can draw the screen, declare the extension, describe the screen's
 * resource, mark a tool as one that carries the screen, and build what a
 * tool result carries for it. Names and shapes follow the MCP Apps extension
 * (`io.modelcontextprotocol/ui`, version 2026-01-26).
 */
import type { ScreenData } from './screen/types.ts';

/** The extension's identifier. */
export const SCREEN_EXTENSION = 'io.modelcontextprotocol/ui';

/** The media type of the screen's page. */
export const SCREEN_MIME_TYPE = 'text/html;profile=mcp-app';

/** What the server declares among its capabilities for the extension (merge it into the server's capabilities, beside `resources: {}`). */
export const SCREEN_SERVER_CAPABILITIES: { extensions: Record<string, object> } = Object.freeze({
  extensions: Object.freeze({ [SCREEN_EXTENSION]: Object.freeze({}) }),
}) as { extensions: Record<string, object> };

const URI_PREFIX = 'ui://oad-author/screen-';
const URI_PATTERN = /^ui:\/\/oad-author\/screen-[A-Za-z0-9_-]{12}\.html$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Whether a client's declared capabilities list the extension with the
 * page's media type.
 */
export function clientDrawsScreens(capabilities: unknown): boolean {
  if (!isRecord(capabilities)) return false;
  const extensions = capabilities['extensions'];
  if (!isRecord(extensions)) return false;
  const ui = extensions[SCREEN_EXTENSION];
  if (!isRecord(ui)) return false;
  const types = ui['mimeTypes'];
  return Array.isArray(types) && types.includes(SCREEN_MIME_TYPE);
}

/** A built screen page. */
export interface ScreenPage {
  html: string;
  /** A hash of the page; its first 12 characters (after a `sha256-` prefix, when it has one) name the resource. */
  hash: string;
}

/** The screen's resource as `resources/list` gives it. */
export type ScreenResourceEntry = {
  uri: string;
  name: string;
  title: string;
  description: string;
  mimeType: string;
  _meta: { ui: { prefersBorder: true } };
};

/** What `resources/read` answers for the screen. */
export type ScreenResourceRead = {
  contents: [{ uri: string; mimeType: string; text: string; _meta: { ui: { prefersBorder: true } } }];
};

export interface ScreenResource {
  uri: string;
  entry: ScreenResourceEntry;
  read: ScreenResourceRead;
}

/**
 * The screen's resource for a built page. The address holds the start of
 * the page's hash, so a host's cache never serves an old page under it. The
 * page asks for nothing: no `domain`, no `csp`, no `permissions`.
 */
export function screenResource(page: ScreenPage): ScreenResource {
  if (!isRecord(page) || typeof page.html !== 'string' || page.html.length === 0) throw new TypeError('the screen page has no HTML');
  // A digest written as `sha256-<base64url>` is named by its digest, not by the name of its algorithm.
  const digest = typeof page.hash === 'string' ? page.hash.replace(/^sha(?:256|384|512)-/, '') : '';
  if (!/^[A-Za-z0-9_-]{12}/.test(digest)) throw new TypeError('the screen page needs a hash of at least 12 letters, digits, hyphens or underscores');
  const uri = `${URI_PREFIX}${digest.slice(0, 12)}.html`;
  const meta = (): { ui: { prefersBorder: true } } => ({ ui: { prefersBorder: true } });
  return {
    uri,
    entry: {
      uri,
      name: 'oad-screen',
      title: 'App screen',
      description: 'Shows the app a tool answered with, running in the chat with sample data in place of its services.',
      mimeType: SCREEN_MIME_TYPE,
      _meta: meta(),
    },
    read: { contents: [{ uri, mimeType: SCREEN_MIME_TYPE, text: page.html, _meta: meta() }] },
  };
}

/** Whether `uri` names a screen resource of this server, of this page or an earlier one. */
export function isScreenUri(uri: unknown): boolean {
  return typeof uri === 'string' && URI_PATTERN.test(uri);
}

/** The `_meta` of a tool that carries the screen: the current form, and the older flat form the specification still names. */
export function screenToolMeta(uri: string): { ui: { resourceUri: string }; 'ui/resourceUri': string } {
  if (!isScreenUri(uri)) throw new TypeError('not the address of a screen resource');
  return { ui: { resourceUri: uri }, 'ui/resourceUri': uri };
}

export interface ScreenContentInput {
  app: string;
  definition: unknown;
  sample?: unknown;
  version?: string;
  address?: string;
}

/** Deepest nesting of the JSON the screen's data may hold. */
export const MAX_SCREEN_DEPTH = 256;

function plain(value: unknown, where: string, depth: number, seen: Set<object>): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`${where} holds a number JSON cannot carry`);
    return value;
  }
  if (typeof value !== 'object') throw new TypeError(`${where} holds a ${typeof value}, which is not JSON`);
  if (depth > MAX_SCREEN_DEPTH) throw new TypeError(`${where} is nested more than ${MAX_SCREEN_DEPTH} deep`);
  if (seen.has(value)) throw new TypeError(`${where} refers to itself`);
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((v, i) => plain(v, `${where}[${i}]`, depth + 1, seen));
    const proto = Object.getPrototypeOf(value) as unknown;
    if (proto !== Object.prototype && proto !== null) throw new TypeError(`${where} holds an object that is not plain JSON`);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      out[k] = plain(v, `${where}.${k}`, depth + 1, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/**
 * The `structuredContent` of a tool result that carries the screen: a
 * `ScreenData` holding a copy in plain JSON, with members that are undefined
 * left out. Throws a TypeError for a value JSON cannot carry.
 */
export function screenContent(input: ScreenContentInput): ScreenData {
  if (!isRecord(input) || typeof input.app !== 'string' || input.app.length === 0) throw new TypeError('the screen needs the app\'s name');
  if (input.definition === undefined) throw new TypeError('the screen needs the definition');
  const out: ScreenData = { oadScreen: 1, app: input.app, definition: plain(input.definition, 'definition', 0, new Set()) };
  if (input.sample !== undefined) out.sample = plain(input.sample, 'sample', 0, new Set());
  if (input.version !== undefined) {
    if (typeof input.version !== 'string') throw new TypeError('the version is not text');
    out.version = input.version;
  }
  if (input.address !== undefined) {
    if (typeof input.address !== 'string') throw new TypeError('the address is not text');
    out.address = input.address;
  }
  return out;
}

const FALLBACK_REASON_MAX = 300;

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;'));
}

/**
 * A tiny complete page for when the real one could not be built: it says so,
 * with the reason small and cleaned. It holds no script.
 */
export function fallbackScreenHtml(reason: unknown): string {
  let text = typeof reason === 'string' ? reason : reason instanceof Error ? reason.message : '';
  text = text.replace(/[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu, '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu, ' ');
  const chars = [...text];
  if (chars.length > FALLBACK_REASON_MAX) text = `${chars.slice(0, FALLBACK_REASON_MAX - 1).join('')}…`;
  const reasonLine = text.trim() === '' ? '' : `<p class="why">${escapeHtml(text.trim())}</p>`;
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>App screen</title>' +
    '<style>:root{color-scheme:light dark}body{margin:0;padding:12px 16px;font:13px/1.4 system-ui,sans-serif;color:#6b6f76}p{margin:0}.why{margin-top:4px;font-size:11px;opacity:.8;overflow-wrap:anywhere}</style>' +
    `</head><body><p>The app's screen could not be drawn here. The app itself is at the address in the chat.</p>${reasonLine}</body></html>`
  );
}
