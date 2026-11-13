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
import { builtinModules } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'esbuild';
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

/** Refuses every import of a Node built-in module. */
const noNodeBuiltins: Plugin = {
  name: 'no-node-builtins',
  setup(b) {
    b.onResolve({ filter: /.*/ }, (args) => {
      const bare = args.path.split('/')[0] ?? args.path;
      if (args.path.startsWith('node:') || BUILTINS.has(args.path) || (BUILTINS.has(bare) && !args.path.startsWith('.'))) {
        return { errors: [{ text: `the Node built-in ${JSON.stringify(args.path)} would end up in the page (imported by ${relative(PACKAGE_DIR, args.importer)})` }] };
      }
      return undefined;
    });
  },
};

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

/** What compiles code from strings at run time, which the page's policy does not allow. */
export function codeFromStrings(text: string): string[] {
  return [
    /\bnew Function\s*\(/.test(text) || /[^.\w$]Function\s*\(\s*["'`]/.test(text) ? 'the Function constructor' : '',
    /[=(;,:!&|?\s]eval\s*\(/.test(text) ? 'eval' : '',
  ].filter((x) => x !== '');
}

/** The page's script, bundled once per process. */
export function pageBundle(): Promise<PageBundle> {
  bundle ??= (async () => {
    let esbuild: typeof import('esbuild');
    try {
      esbuild = await import('esbuild');
    } catch (e) {
      throw new HostError('host.build', `The page could not be built: esbuild is not available (${messageOf(e)}).`, { cause: e });
    }
    try {
      const result = await esbuild.build({
        entryPoints: [ENTRY],
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'browser',
        target: ['es2022', 'chrome111', 'firefox113', 'safari16.4'],
        minify: true,
        legalComments: 'none',
        sourcemap: false,
        conditions: ['browser'],
        logLevel: 'silent',
        absWorkingDir: PACKAGE_DIR,
        plugins: [noNodeBuiltins, workspaceSideEffectFree],
      });
      const file = result.outputFiles[0];
      if (file === undefined) throw new Error('esbuild wrote nothing');
      return { script: file.text, needs: codeFromStrings(file.text) };
    } catch (e) {
      throw new HostError('host.build', `The page could not be built: ${messageOf(e)}`, { cause: e });
    }
  })();
  bundle.catch(() => {
    bundle = undefined;
  });
  return bundle;
}

export const PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<link rel="icon" href="data:,">
<title>App on this computer</title>
<link rel="stylesheet" href="app.css">
<script type="module" src="app.js"></script>
</head>
<body>
<div id="oad-page"></div>
<noscript>This page needs JavaScript to show the app.</noscript>
</body>
</html>
`;

export const PAGE_CSS = `:root { color-scheme: light dark; }
html, body { margin: 0; padding: 0; min-height: 100%; background: Canvas; color: CanvasText; }
body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
#oad-page { min-height: 100vh; }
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
