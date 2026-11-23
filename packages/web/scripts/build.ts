/**
 * Builds the browser bundles into dist/:
 *
 * - host.js: an ES module of everything src/index.ts exports, with the
 *   workspace packages it needs;
 * - code-worker.js: the code worker, with the sandbox, and quickjs.wasm,
 *   the engine binary it loads;
 * - gallery.html, gallery.css and gallery.js: the gallery page, which
 *   imports host.js;
 * - playground.html, playground.css and playground.js: a page that runs
 *   the examples in the browser, also importing host.js, and
 *   examples/<name>.json: each example's definition, the registry
 *   documents it needs and its sample data, read from the repository's
 *   examples/ and catalogs/;
 * - look.html, look.css and look.js: the look page, which draws hand-built
 *   views with the real painter and no runtime, also importing host.js;
 * - fonts/: the typefaces of the default design and their licences, which
 *   a host serves from its own origin (the painter's `assets` option).
 *
 * Sourcemaps are written for every bundle. The build fails if a Node
 * built-in module would end up in a browser bundle.
 *
 * Run from packages/web: node scripts/build.ts
 */
import { build } from 'esbuild';
import type { Metafile, Plugin } from 'esbuild';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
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

/** The gallery, the playground and the look page import the package from the built host.js, so the pages exercise the real bundle. */
const pagesUseHostBundle: Plugin = {
  name: 'pages-use-host-bundle',
  setup(b) {
    b.onResolve({ filter: /\/src\/index\.ts$/ }, (args) => {
      if (['gallery', 'playground', 'look'].some((page) => args.importer.includes(join(pkg, page)))) return { path: './host.js', external: true };
      return undefined;
    });
  },
};

const repo = resolve(pkg, '../..');

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** Every catalog, design system and definition in the repository, by id and version. */
function documents(): { id: string; version: string; doc: unknown }[] {
  const out: { id: string; version: string; doc: unknown }[] = [];
  const add = (dir: string, suffixes: string[]): void => {
    if (!existsSync(dir)) return;
    for (const f of readdirSync(dir).sort()) {
      if (!suffixes.some((x) => f.endsWith(x))) continue;
      const doc = readJson(join(dir, f)) as { id?: unknown; version?: unknown };
      if (typeof doc.id === 'string' && typeof doc.version === 'string') out.push({ id: doc.id, version: doc.version, doc });
    }
  };
  add(join(repo, 'catalogs/core'), ['.oadcatalog.json', '.oaddesign.json']);
  add(join(repo, 'examples/catalogs'), ['.oadcatalog.json', '.oaddesign.json']);
  for (const e of readdirSync(join(repo, 'examples'), { withFileTypes: true })) if (e.isDirectory()) add(join(repo, 'examples', e.name), ['.oad.json']);
  return out;
}

/** The registry documents a definition needs: its catalogs, its design system and its parts' definitions, with theirs. */
function needs(definition: unknown, all: { id: string; version: string; doc: unknown }[]): unknown[] {
  const ids = new Set<string>(['org.openappdefinition.core', 'org.openappdefinition.design.default']);
  const visit = (d: unknown): void => {
    const uses = (d as { uses?: { catalogs?: Record<string, { id?: unknown }>; definitions?: Record<string, { id?: unknown }>; design?: { id?: unknown } } }).uses ?? {};
    for (const c of Object.values(uses.catalogs ?? {})) if (typeof c.id === 'string') ids.add(c.id);
    if (typeof uses.design?.id === 'string') ids.add(uses.design.id);
    for (const p of Object.values(uses.definitions ?? {})) {
      if (typeof p.id !== 'string' || ids.has(p.id)) continue;
      ids.add(p.id);
      for (const x of all.filter((y) => y.id === p.id)) visit(x.doc);
    }
  };
  visit(definition);
  return all.filter((x) => ids.has(x.id)).map((x) => x.doc);
}

/** The examples that declare a visual surface, written for the playground. */
function writeExamples(): string[] {
  const all = documents();
  const out = join(dist, 'examples');
  mkdirSync(out, { recursive: true });
  const names: string[] = [];
  // The examples, and this package's own fixtures (such as the support desk with its sections).
  const places = [join(repo, 'examples'), join(pkg, 'fixtures')].filter((d) => existsSync(d));
  for (const base of places) for (const e of readdirSync(base, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const file = join(base, e.name, `${e.name}.oad.json`);
    if (!existsSync(file)) continue;
    const definition = readJson(file) as { surfaces?: { visual?: unknown } };
    if (definition.surfaces?.visual === undefined) continue;
    const samplePath = join(base, e.name, 'sample-data.json');
    const sample = existsSync(samplePath) ? readJson(samplePath) : {};
    writeFileSync(join(out, `${e.name}.json`), JSON.stringify({ definition, documents: needs(definition, all), sample }));
    names.push(e.name);
  }
  return names.sort();
}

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

  // The look page and the typefaces come first: they need nothing from the runtime.
  const look = await build({
    ...common,
    entryPoints: { look: join(pkg, 'look/look.ts') },
    outdir: dist,
    plugins: [pagesUseHostBundle, noNodeBuiltins, workspaceSideEffectFree],
    loader: { '.json': 'json' },
  });
  checkInputs('look.js', look.metafile as Metafile);
  copyFileSync(join(pkg, 'look/look.html'), join(dist, 'look.html'));
  copyFileSync(join(pkg, 'look/look.css'), join(dist, 'look.css'));
  mkdirSync(join(dist, 'fonts'), { recursive: true });
  for (const f of readdirSync(join(pkg, 'assets/fonts'))) if (/\.(woff2|txt)$/.test(f)) copyFileSync(join(pkg, 'assets/fonts', f), join(dist, 'fonts', f));

  const require = createRequire(join(pkg, '../sandbox/package.json'));
  const wasm = require.resolve('@jitl/quickjs-wasmfile-release-sync/wasm');
  copyFileSync(wasm, join(dist, 'quickjs.wasm'));

  const gallery = await build({
    ...common,
    entryPoints: { gallery: join(pkg, 'gallery/gallery.ts') },
    outdir: dist,
    plugins: [pagesUseHostBundle, noNodeBuiltins, workspaceSideEffectFree],
    loader: { '.json': 'json' },
  });
  checkInputs('gallery.js', gallery.metafile as Metafile);
  const playground = await build({
    ...common,
    entryPoints: { playground: join(pkg, 'playground/playground.ts') },
    outdir: dist,
    plugins: [pagesUseHostBundle, noNodeBuiltins, workspaceSideEffectFree],
  });
  checkInputs('playground.js', playground.metafile as Metafile);
  writeFileSync(join(dist, 'meta.json'), JSON.stringify({ host: host.metafile, worker: worker.metafile, look: look.metafile, gallery: gallery.metafile, playground: playground.metafile }));
  copyFileSync(join(pkg, 'gallery/gallery.html'), join(dist, 'gallery.html'));
  copyFileSync(join(pkg, 'gallery/gallery.css'), join(dist, 'gallery.css'));
  copyFileSync(join(pkg, 'playground/playground.html'), join(dist, 'playground.html'));
  copyFileSync(join(pkg, 'playground/playground.css'), join(dist, 'playground.css'));
  const examples = writeExamples();

  // What a Content Security Policy must allow: anything that compiles code from strings at run time.
  const report: string[] = [];
  for (const file of ['host.js', 'code-worker.js', 'look.js', 'gallery.js', 'playground.js']) {
    const text = readFileSync(join(dist, file), 'utf8');
    const found = [
      /\bnew Function\s*\(/.test(text) || /[^.\w$]Function\s*\(\s*["'`]/.test(text) ? 'Function constructor' : '',
      // A call, not a method named eval: preceded by an operator, a bracket, a separator or a space.
      /[=(;,:!&|?\s]eval\s*\(/.test(text) ? 'eval' : '',
      /WebAssembly\.(?:compile|instantiate)/.test(text) ? 'WebAssembly compilation' : '',
    ].filter((x) => x !== '');
    report.push(`${file.padEnd(40)} ${String(statSync(join(dist, file)).size).padStart(9)} bytes${found.length > 0 ? `  uses: ${found.join(', ')}` : ''}`);
  }
  report.push(`${'quickjs.wasm'.padEnd(40)} ${String(statSync(join(dist, 'quickjs.wasm')).size).padStart(9)} bytes`);
  for (const f of readdirSync(join(dist, 'fonts')).filter((x) => x.endsWith('.woff2')).sort()) report.push(`${`fonts/${f}`.padEnd(40)} ${String(statSync(join(dist, 'fonts', f)).size).padStart(9)} bytes`);
  for (const name of examples) {
    const file = `examples/${name}.json`;
    report.push(`${file.padEnd(40)} ${String(statSync(join(dist, file)).size).padStart(9)} bytes`);
  }
  writeFileSync(join(dist, 'build-report.txt'), `${report.join('\n')}\n`);
  process.stdout.write(`${report.join('\n')}\n`);
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exitCode = 1;
});
