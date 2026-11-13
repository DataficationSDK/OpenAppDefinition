/**
 * Builds the browser bundles into dist/:
 *
 * - host.js: an ES module of everything src/index.ts exports, with the
 *   workspace packages it needs;
 * - code-worker.js: the code worker, with the sandbox, and quickjs.wasm,
 *   the engine binary it loads;
 * - gallery.html, gallery.css and gallery.js: the gallery page, which
 *   imports host.js.
 *
 * Sourcemaps are written for every bundle. The build fails if a Node
 * built-in module would end up in a browser bundle.
 *
 * Run from packages/web: node scripts/build.ts
 */
import { build } from 'esbuild';
import type { Metafile, Plugin } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(pkg, 'dist');
const BUILTINS = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));

/** Refuses every import of a Node built-in module, naming the importer. */
const noNodeBuiltins: Plugin = {
  name: 'no-node-builtins',
  setup(b) {
    b.onResolve({ filter: /.*/ }, (args) => {
      const bare = args.path.split('/')[0] ?? args.path;
      if (args.path.startsWith('node:') || BUILTINS.has(args.path) || (BUILTINS.has(bare) && !args.path.startsWith('.'))) {
        return { errors: [{ text: `the Node built-in ${JSON.stringify(args.path)} would end up in a browser bundle (imported by ${relative(pkg, args.importer)})` }] };
      }
      return undefined;
    });
  },
};

/**
 * Workspace packages are free of side effects at import, apart from module
 * state that is only used through their exports, so esbuild may drop the
 * modules a bundle does not use.
 */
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

/** The gallery imports the package from the built host.js, so the page exercises the real bundle. */
const galleryUsesHostBundle: Plugin = {
  name: 'gallery-uses-host-bundle',
  setup(b) {
    b.onResolve({ filter: /\/src\/index\.ts$/ }, (args) => {
      if (args.importer.includes(`${join(pkg, 'gallery')}`)) return { path: './host.js', external: true };
      return undefined;
    });
  },
};

const common = {
  bundle: true,
  format: 'esm' as const,
  platform: 'browser' as const,
  target: ['es2022', 'chrome111', 'firefox113', 'safari16.4'],
  sourcemap: true,
  minify: true,
  legalComments: 'linked' as const,
  metafile: true,
  logLevel: 'warning' as const,
  conditions: ['browser'],
  absWorkingDir: pkg,
};

function checkInputs(name: string, meta: Metafile): void {
  for (const input of Object.keys(meta.inputs)) {
    if (input.startsWith('(disabled):') || /(^|\/)node:/.test(input)) throw new Error(`${name}: ${input} is a Node module and must not be in a browser bundle`);
  }
}

async function main(): Promise<void> {
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });

  const host = await build({
    ...common,
    entryPoints: { host: join(pkg, 'src/index.ts') },
    outdir: dist,
    plugins: [noNodeBuiltins, workspaceSideEffectFree],
  });
  checkInputs('host.js', host.metafile as Metafile);

  const worker = await build({
    ...common,
    entryPoints: { 'code-worker': join(pkg, 'src/worker.ts') },
    outdir: dist,
    plugins: [noNodeBuiltins, workspaceSideEffectFree],
  });
  checkInputs('code-worker.js', worker.metafile as Metafile);

  const require = createRequire(join(pkg, '../sandbox/package.json'));
  const wasm = require.resolve('@jitl/quickjs-wasmfile-release-sync/wasm');
  copyFileSync(wasm, join(dist, 'quickjs.wasm'));

  const gallery = await build({
    ...common,
    entryPoints: { gallery: join(pkg, 'gallery/gallery.ts') },
    outdir: dist,
    plugins: [galleryUsesHostBundle, noNodeBuiltins, workspaceSideEffectFree],
    loader: { '.json': 'json' },
  });
  checkInputs('gallery.js', gallery.metafile as Metafile);
  writeFileSync(join(dist, 'meta.json'), JSON.stringify({ host: host.metafile, worker: worker.metafile, gallery: gallery.metafile }));
  copyFileSync(join(pkg, 'gallery/gallery.html'), join(dist, 'gallery.html'));
  copyFileSync(join(pkg, 'gallery/gallery.css'), join(dist, 'gallery.css'));

  // What a Content Security Policy must allow: anything that compiles code from strings at run time.
  const report: string[] = [];
  for (const file of ['host.js', 'code-worker.js', 'gallery.js']) {
    const text = readFileSync(join(dist, file), 'utf8');
    const found = [
      /\bnew Function\s*\(/.test(text) || /[^.\w$]Function\s*\(\s*["'`]/.test(text) ? 'Function constructor' : '',
      // A call, not a method named eval: preceded by an operator, a bracket, a separator or a space.
      /[=(;,:!&|?\s]eval\s*\(/.test(text) ? 'eval' : '',
      /WebAssembly\.(?:compile|instantiate)/.test(text) ? 'WebAssembly compilation' : '',
    ].filter((x) => x !== '');
    report.push(`${file.padEnd(16)} ${String(statSync(join(dist, file)).size).padStart(9)} bytes${found.length > 0 ? `  uses: ${found.join(', ')}` : ''}`);
  }
  report.push(`${'quickjs.wasm'.padEnd(16)} ${String(statSync(join(dist, 'quickjs.wasm')).size).padStart(9)} bytes`);
  writeFileSync(join(dist, 'build-report.txt'), `${report.join('\n')}\n`);
  process.stdout.write(`${report.join('\n')}\n`);
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exitCode = 1;
});
