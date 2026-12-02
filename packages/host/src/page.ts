/**
 * The page and its script. The script is bundled with esbuild from
 * `src/browser/main.ts` the first time a server starts in this process, and
 * the result is kept in memory; nothing is served from a path on disk.
 *
 * The page's Content Security Policy permits scripts only from its own
 * origin (no inline script, no `eval`), styles only from its own origin
 * (the web package applies its styles as constructable stylesheets and
 * custom properties, which `style-src` does not restrict), connections only
 * to its own origin, images and media from its own origin, `blob:` and
 * `data:` and the network origins the app's egress capabilities name, and
 * nothing else: no frames, no workers, no objects, no forms, no base URL.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'esbuild';
import { iconElement } from '@openappdefinition/web';
import { HostError, messageOf } from './errors.ts';

const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(PACKAGE_DIR, 'src', 'browser', 'main.ts');
const BUILTINS = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));

export interface PageBundle {
  script: string;
  /** What the bundle needs beyond the page's policy, if anything; empty when it compiles no code from strings. */
  needs: string[];
}

let bundle: Promise<PageBundle> | undefined;

/** Refuses every import of a Node built-in module, naming the importer relative to `base`. */
function noNodeBuiltins(base: string): Plugin {
  return {
    name: 'no-node-builtins',
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        const bare = args.path.split('/')[0] ?? args.path;
        if (args.path.startsWith('node:') || BUILTINS.has(args.path) || (BUILTINS.has(bare) && !args.path.startsWith('.'))) {
          return { errors: [{ text: `the Node built-in ${JSON.stringify(args.path)} would end up in the page (imported by ${relative(base, args.importer)})` }] };
        }
        return undefined;
      });
    },
  };
}

/** Workspace packages have no side effects at import, so modules the page does not use are dropped. */
const workspaceSideEffectFree: Plugin = {
  name: 'workspace-side-effect-free',
  setup(b) {
    b.onResolve({ filter: /^@openappdefinition\// }, async (args) => {
      if (args.pluginData === 'resolved') return undefined;
      const r = await b.resolve(args.path, { kind: args.kind, resolveDir: args.resolveDir, importer: args.importer, pluginData: 'resolved' });
      if (r.errors.length > 0) return { errors: r.errors };
      return { path: r.path, sideEffects: false };
    });
  },
};

/** Loads the given text in the place of each named module; imports in the text resolve from the module's own folder. */
function replaced(modules: ReadonlyMap<string, string>): Plugin {
  const escaped = [...modules.keys()].map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return {
    name: 'replaced-modules',
    setup(b) {
      if (modules.size === 0) return;
      b.onLoad({ filter: new RegExp(`^(?:${escaped.join('|')})$`) }, (args) => {
        const contents = modules.get(args.path);
        return contents === undefined ? undefined : { contents, loader: 'js', resolveDir: dirname(args.path) };
      });
    },
  };
}

/** What compiles code from strings at run time, which the page's policy does not allow. */
export function codeFromStrings(text: string): string[] {
  return [
    /\bnew Function\s*\(/.test(text) || /[^.\w$]Function\s*\(\s*["'`]/.test(text) ? 'the Function constructor' : '',
    /[=(;,:!&|?\s]eval\s*\(/.test(text) ? 'eval' : '',
  ].filter((x) => x !== '');
}

export interface BundleOptions {
  /** The module the script starts from, by absolute path. */
  entry: string;
  /** `esm` for a module script, as the host's page loads it, or `iife` for a classic script. Default: `esm`. */
  format?: 'esm' | 'iife';
  /** Modules whose text is replaced, by absolute path, with JavaScript to load in their place. Imports in that text resolve from the replaced module's folder. */
  replace?: Readonly<Record<string, string>>;
  /** The folder the bundler works from, and the importers of a refused Node built-in are named relative to. Default: the folder of `entry`. */
  base?: string;
}

export interface ScriptBundle extends PageBundle {
  /** How many bytes of the script each module gave, by absolute path. */
  inputs: Record<string, number>;
}

/**
 * Bundles a script for a page as the host bundles its own: for browsers of
 * the same target, minified, every import of a Node built-in refused, and
 * workspace packages treated as free of side effects. Rejects with a
 * `host.build` error that says why when the script cannot be built.
 */
export async function bundleScript(options: BundleOptions): Promise<ScriptBundle> {
  let esbuild: typeof import('esbuild');
  try {
    esbuild = await import('esbuild');
  } catch (e) {
    throw new HostError('host.build', `The page could not be built: esbuild is not available (${messageOf(e)}).`, { cause: e });
  }
  try {
    const base = options.base ?? dirname(options.entry);
    const modules = new Map<string, string>();
    for (const [path, text] of Object.entries(options.replace ?? {})) modules.set(realPath(path), text);
    const result = await esbuild.build({
      entryPoints: [options.entry],
      bundle: true,
      write: false,
      format: options.format ?? 'esm',
      platform: 'browser',
      target: ['es2022', 'chrome111', 'firefox113', 'safari16.4'],
      minify: true,
      legalComments: 'none',
      sourcemap: false,
      conditions: ['browser'],
      logLevel: 'silent',
      metafile: true,
      absWorkingDir: base,
      plugins: [noNodeBuiltins(base), workspaceSideEffectFree, replaced(modules)],
    });
    const file = result.outputFiles[0];
    if (file === undefined) throw new Error('esbuild wrote nothing');
    const inputs: Record<string, number> = {};
    for (const output of Object.values(result.metafile.outputs)) {
      for (const [path, info] of Object.entries(output.inputs)) inputs[join(base, path)] = info.bytesInOutput;
    }
    return { script: file.text, needs: codeFromStrings(file.text), inputs };
  } catch (e) {
    throw new HostError('host.build', `The page could not be built: ${messageOf(e)}`, { cause: e });
  }
}

function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The page's script, bundled once per process. */
export function pageBundle(): Promise<PageBundle> {
  bundle ??= bundleScript({ entry: ENTRY, base: PACKAGE_DIR }).then(({ script, needs }) => ({ script, needs }));
  bundle.catch(() => {
    bundle = undefined;
  });
  return bundle;
}

/** The typefaces of the default design, as the web package ships them. */
export const FONT_FILES = ['InterVariable.woff2', 'SpaceGrotesk-Variable.woff2'] as const;

let fonts: Map<string, Buffer> | undefined;

/**
 * The web package's bundled typefaces, read once from its `assets/fonts`
 * folder and kept in memory, so they are served like every other fixed file.
 * A typeface that cannot be read is left out: the design falls back to the
 * system's fonts.
 */
export function fontFiles(): Map<string, Buffer> {
  if (fonts !== undefined) return fonts;
  const out = new Map<string, Buffer>();
  let dir: string | undefined;
  try {
    dir = join(dirname(fileURLToPath(import.meta.resolve('@openappdefinition/web'))), '..', 'assets', 'fonts');
  } catch {
    dir = undefined;
  }
  for (const name of FONT_FILES) {
    if (dir === undefined) break;
    try {
      out.set(name, readFileSync(join(dir, name)));
    } catch {
      // Left out.
    }
  }
  fonts = out;
  return out;
}

/** What the page is told before its script runs, as a JSON data block (never run as script). */
export interface PageData {
  /**
   * The app's name, as the person in front of the host reads it, until the
   * page is told the language of its own session; the shell cleans it again
   * for display.
   */
  name: string;
  /** The definition's `id`: what the page keeps on this device for the app (the sidebar folded, a chosen language) is kept under it. */
  id: string;
  /** The app's semantic icon name (`meta.icon`), or null. */
  icon: string | null;
  /** The app's main sections, so the frame does not change when the first tree arrives. */
  sections: { view: string; label?: string | null; icon?: string | null }[];
  /** How the app is drawn, as the presenter decides it from the definition (`surfaceForm`), so the first frame is already the app's. */
  form: 'card' | 'page';
  /** The id of the person whose page this is. */
  you: string;
  /** Whether App info offers the developer parts. */
  developer: boolean;
  /**
   * This start's run number on its listener. A stream that connects again
   * and names another run reaches an app started in this one's place, so the
   * page loads itself again. Not a secret: it opens nothing.
   */
  run: number;
  /**
   * This address's mark. The host sends it back with the page and in the
   * first event of every stream, and the page acts on an answer only when
   * it carries this mark. The page never sends it.
   */
  mark: string;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** JSON that cannot end its script element or open a comment, whatever text it holds. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/** The page: the app's name as its title, its icon and manifest, the data the shell needs first, and the script. */
export function pageHtml(title: string, data: PageData): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<link rel="icon" href="icon.svg" type="image/svg+xml">
<link rel="manifest" href="manifest.webmanifest">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="app.css">
<script type="application/json" id="oad-app">${scriptJson(data)}</script>
<script type="module" src="app.js"></script>
</head>
<body>
<div id="oad-page"></div>
<noscript>This page needs JavaScript to show the app.</noscript>
</body>
</html>
`;
}

/**
 * The web app manifest, so that a browser can install the app as a window of
 * its own. Every address in it is relative to the page, so it stays under
 * the person's own address.
 */
export function manifestJson(name: string): string {
  return `${JSON.stringify({ name, short_name: name.length > 24 ? `${name.slice(0, 23)}…` : name, start_url: './', scope: './', display: 'standalone', background_color: '#ffffff', theme_color: ACCENT, icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }] })}\n`;
}

/** The default design's accent, behind the app's icon in the browser's tab and an installed window. */
const ACCENT = '#0f6e6e';

/**
 * The app's icon as the browser shows it: the icon's strokes, white on a
 * rounded square of the accent colour, as the shell draws it. The path data
 * comes from the web package's fixed icon set; a name from the definition
 * only selects an entry, so nothing from a definition reaches the SVG.
 */
export function iconSvg(name: string | null): string {
  let d: string | undefined;
  try {
    const node = iconElement({ s: (tag: string, opts: { attrs?: Record<string, unknown> }, ...children: unknown[]) => ({ tag, attrs: opts?.attrs ?? {}, children }) } as never, name) as unknown as { children?: { attrs?: { d?: unknown } }[] } | null;
    const path = node?.children?.[0]?.attrs?.d;
    d = typeof path === 'string' && /^[MmLlHhVvCcSsQqTtAaZz0-9 .,-]*$/.test(path) ? path : undefined;
  } catch {
    d = undefined;
  }
  const glyph = d === undefined ? '' : `<path d="${d}" transform="translate(4 4)" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${ACCENT}"/>${glyph}</svg>\n`;
}

/** The page's own stylesheet: the ground the shell is drawn on, following the system's colour scheme. */
export const PAGE_CSS = `:root { color-scheme: light dark; --page: #f6f7f9; }
@media (prefers-color-scheme: dark) { :root { --page: #121417; } }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; min-height: 100%; background: var(--page); }
body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
#oad-page { display: flex; flex-direction: column; min-height: 100vh; }
#oad-page > .oad-host { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; }
`;

/** The page's Content Security Policy, with the origins the app may load images and media from. */
export function pageCsp(mediaOrigins: readonly string[] = []): string {
  const extra = mediaOrigins.filter((o) => /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?$/.test(o));
  const media = ["'self'", 'blob:', 'data:', ...extra].join(' ');
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    `img-src ${media}`,
    `media-src ${media}`,
    "connect-src 'self'",
    "font-src 'self'",
    "manifest-src 'self'",
    "worker-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** The policy of stored files served directly: nothing in them can run or load anything. */
export const FILE_CSP = "sandbox; default-src 'none'; frame-ancestors 'none'";
