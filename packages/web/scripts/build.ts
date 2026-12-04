/**
 * Builds the browser bundles into dist/:
 *
 * - quickjs.wasm, the engine binary, and code-worker.js: the code worker,
 *   with the sandbox, which loads the binary;
 * - host.js: an ES module of everything src/index.ts exports, with the
 *   workspace packages it needs;
 * - gallery.html, gallery.css and gallery.js: the gallery page, which
 *   imports host.js;
 * - playground.html, playground.css, playground-page.css, playground.js and
 *   its chunks (playground-*.js): the playground, which runs the examples in
 *   the browser and imports host.js once an app is to run. playground.js
 *   defines the `oad-playground` element and imports the chunk of the form
 *   an element asks for: the full playground, or one app on its own
 *   (`show="app"`), which never fetches the editor; and
 *   examples/<name>.json with examples/documents/<file>.json: each
 *   example's definition and sample data, and once each the registry
 *   documents the examples need, read from the repository's examples/ and
 *   catalogs/;
 * - look.html, look.css and look.js: the look page, which draws hand-built
 *   views with the real painter and no runtime, also importing host.js;
 * - fonts/: the typefaces of the default design and their licences, which
 *   a host serves from its own origin (the painter's `assets` option).
 *
 * The three files that keep a fixed name (host.js, code-worker.js and
 * quickjs.wasm) are asked for at an address that carries a stamp of their
 * content: `?v=` and the first ten hexadecimal characters of the SHA-256 of
 * the built file. Each is written and stamped before what loads it is
 * built, with the stamp in its text: quickjs.wasm, then code-worker.js
 * (which fetches it), then host.js (whose code runner starts the worker by
 * default), then the pages. So a playground chunk's hashed name changes
 * whenever a file it loads changed, and every script names one address for
 * each of the three, so a page loads the host module once. Behind a cache,
 * the chunks and the stamped addresses may be kept for as long as one
 * likes; the pages, their first scripts and everything else with a fixed
 * name are asked for again each time (README.md, Build).
 *
 * Sourcemaps are written for every bundle, unless `--no-sourcemaps` is
 * given. The build fails if a Node built-in module would end up in a
 * browser bundle, and if the playground would compile code from strings.
 *
 * Run from packages/web: node scripts/build.ts [--no-sourcemaps] [--out <folder>]
 */
import { build } from 'esbuild';
import type { Metafile, Plugin } from 'esbuild';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { builtinModules, createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixedText } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { OWN, SAMPLE_ORDER, SAMPLE_WORDS } from '../playground/samples.ts';
import type { SampleEntry } from '../playground/samples.ts';

const pkg = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outAt = process.argv.indexOf('--out');
/** Where the build writes: `dist/`, or the folder `--out` names (a test builds into a folder of its own). */
const dist = outAt >= 0 && process.argv[outAt + 1] !== undefined ? resolve(process.argv[outAt + 1] as string) : join(pkg, 'dist');
const BUILTINS = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));
const sourcemap = !process.argv.includes('--no-sourcemaps');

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

/**
 * The gallery, the playground and the look page import the package from the
 * built host.js, so the pages exercise the real bundle. Every import names
 * the one address given (host.js with its stamp), so a page loads the module
 * once.
 */
function pagesUseHostBundle(address: string): Plugin {
  return {
    name: 'pages-use-host-bundle',
    setup(b) {
      b.onResolve({ filter: /\/src\/index\.ts$/ }, (args) => {
        if (['gallery', 'playground', 'look'].some((page) => args.importer.includes(join(pkg, page)))) return { path: address, external: true };
        return undefined;
      });
    },
  };
}

/** The first ten hexadecimal characters of the SHA-256 of a file in dist/: the stamp of its content. */
function stampOf(file: string): string {
  return createHash('sha256').update(readFileSync(join(dist, file))).digest('hex').slice(0, 10);
}

/** The address a script asks for a file of dist/ by: its name with the stamp of its content. */
function stamped(file: string): string {
  return `${file}?v=${stampOf(file)}`;
}

/** Loads the given modules, by real path, from the text given instead of from their files. */
function replacedModules(modules: ReadonlyMap<string, string>): Plugin {
  return {
    name: 'replaced-modules',
    setup(b) {
      b.onLoad({ filter: /\.ts$/ }, (args) => {
        const contents = modules.get(args.path);
        return contents === undefined ? undefined : { contents, loader: 'js', resolveDir: dirname(args.path) };
      });
    },
  };
}

const repo = resolve(pkg, '../..');

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

interface RegistryDocument {
  id: string;
  version: string;
  doc: unknown;
}

/** Every catalog, design system and definition in the repository, by id and version. */
function documents(): RegistryDocument[] {
  const out: RegistryDocument[] = [];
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
function needs(definition: unknown, all: RegistryDocument[]): RegistryDocument[] {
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
  return all.filter((x) => ids.has(x.id));
}

/** The file a registry document is written to under examples/documents/. Ids and versions hold only letters, digits, dots, dashes and plus signs. */
function documentFile(d: RegistryDocument): string {
  const name = `${d.id}@${d.version}`.replace(/[^A-Za-z0-9.@-]/g, '_');
  return `${name}.json`;
}

interface Written {
  name: string;
  meta: { name?: unknown; icon?: unknown; description?: unknown };
}

/**
 * The examples that declare a visual surface, written for the playground:
 * examples/<name>.json holds the definition's own text (its file as the
 * repository has it, byte for byte, so that the playground shows the lines a
 * reader was shown elsewhere), its sample data and the files of the registry
 * documents it needs, each written once to
 * examples/documents/, so that a visitor who tries several samples fetches
 * the core catalog and the default design only once. A definition keeps the
 * pictures it carries (`data` in its `assets`), as its file in the
 * repository does: the playground takes them out where a sample comes in,
 * as it does for a file a person opens, so a sample needs one request and
 * one way in, and only a sample that carries pictures is the larger for it.
 */
function writeExamples(): Written[] {
  const all = documents();
  const out = join(dist, 'examples');
  mkdirSync(join(out, 'documents'), { recursive: true });
  const written: Written[] = [];
  const shared = new Set<string>();
  // The examples, and this package's own fixtures (such as the support desk with its sections).
  const places = [join(repo, 'examples'), join(pkg, 'fixtures')].filter((d) => existsSync(d));
  for (const base of places) for (const e of readdirSync(base, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const file = join(base, e.name, `${e.name}.oad.json`);
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    const definition = JSON.parse(text) as { surfaces?: { visual?: unknown }; meta?: { name?: unknown; icon?: unknown; description?: unknown } };
    if (definition.surfaces?.visual === undefined) continue;
    const samplePath = join(base, e.name, 'sample-data.json');
    const sample = existsSync(samplePath) ? readJson(samplePath) : {};
    const docs = needs(definition, all);
    for (const d of docs) {
      const f = documentFile(d);
      if (shared.has(f)) continue;
      shared.add(f);
      writeFileSync(join(out, 'documents', f), JSON.stringify(d.doc));
    }
    writeFileSync(join(out, `${e.name}.json`), JSON.stringify({ text, sample, documents: docs.map(documentFile) }));
    // A name or a description that points at the app's own table of texts is listed as a reader of its default language reads it.
    const meta = definition.meta ?? {};
    const fixed = (v: unknown): unknown => (typeof v === 'string' ? fixedText(definition as unknown as Definition, v, null) : v);
    written.push({ name: e.name, meta: { ...meta, name: fixed(meta.name), description: fixed(meta.description) } });
  }
  return written.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The samples the playground holds, in the order `playground/samples.ts`
 * gives, each with the name, icon and description its definition gives and
 * the words the playground says about it. Every example of the repository
 * with a visual surface is listed, a sample the playground does not offer
 * among them (`offered: false`), so that an address naming it still opens
 * it; one without words fails the build, so a new example is never left out
 * by accident.
 */
function sampleList(written: Written[]): SampleEntry[] {
  const repoExamples = written.filter((w) => existsSync(join(repo, 'examples', w.name)));
  if (written.some((w) => w.name === OWN)) throw new Error(`an example is named ${OWN}, the name the playground's entry for a document of the visitor's own goes by: rename the example`);
  const missing = repoExamples.filter((w) => !SAMPLE_ORDER.includes(w.name)).map((w) => w.name);
  if (missing.length > 0) throw new Error(`playground/samples.ts says nothing about the example ${missing.join(', ')}: give it a line and a place in SAMPLE_ORDER`);
  const out: SampleEntry[] = [];
  for (const name of SAMPLE_ORDER) {
    const w = written.find((x) => x.name === name);
    const words = SAMPLE_WORDS[name];
    if (w === undefined || words === undefined) throw new Error(`playground/samples.ts lists ${name}, which is not an example with a visual surface`);
    const title = typeof w.meta.name === 'string' && w.meta.name.trim() !== '' ? w.meta.name.trim() : name;
    const about = typeof w.meta.description === 'string' && w.meta.description.trim() !== '' ? w.meta.description.trim() : null;
    // The first four members keep this order: a page that embeds the playground may read the list from the built module.
    const { line, ...rest } = words;
    out.push({ name, title, icon: typeof w.meta.icon === 'string' ? w.meta.icon : null, line, about, ...rest });
  }
  return out;
}

const common = {
  bundle: true,
  format: 'esm' as const,
  platform: 'browser' as const,
  target: ['es2022', 'chrome111', 'firefox113', 'safari16.4'],
  sourcemap,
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

/** What compiles code from strings at run time, which a page's Content Security Policy has to allow. */
function compilesFromStrings(text: string): string[] {
  return [
    /\bnew Function\s*\(/.test(text) || /[^.\w$]Function\s*\(\s*["'`]/.test(text) ? 'Function constructor' : '',
    // A call, not a method named eval: preceded by an operator, a bracket, a separator or a space.
    /[=(;,:!&|?\s]eval\s*\(/.test(text) ? 'eval' : '',
    /WebAssembly\.(?:compile|instantiate)/.test(text) ? 'WebAssembly compilation' : '',
  ].filter((x) => x !== '');
}

/**
 * The schema package's validators compiled ahead, as a module that stands
 * in for its `compile.ts`, so that the playground checks definitions in the
 * page without compiling code from strings. Returns the real path of the
 * module it replaces and the text that replaces it.
 */
async function validatorsCompiledAhead(): Promise<Map<string, string>> {
  const schema = dirname(dirname(createRequire(join(pkg, '../core/package.json')).resolve('@openappdefinition/schema')));
  const { standaloneValidators } = (await import(pathToFileURL(join(schema, 'src/standalone.ts')).href)) as { standaloneValidators(o: { kinds: readonly string[] }): string };
  return new Map([[realpathSync(join(schema, 'src/compile.ts')), standaloneValidators({ kinds: ['definition'] })]]);
}

async function main(): Promise<void> {
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });

  // Each file a page loads by a fixed name is written, then stamped, before what loads it is built: the engine binary, the worker that fetches it, the host bundle that starts the worker, then the pages.
  const require = createRequire(join(pkg, '../sandbox/package.json'));
  const wasm = require.resolve('@jitl/quickjs-wasmfile-release-sync/wasm');
  copyFileSync(wasm, join(dist, 'quickjs.wasm'));
  const engineFile = stamped('quickjs.wasm');

  const worker = await build({
    ...common,
    entryPoints: { 'code-worker': join(pkg, 'src/worker.ts') },
    outdir: dist,
    define: { __OAD_ENGINE_FILE__: JSON.stringify(engineFile) },
    plugins: [noNodeBuiltins, workspaceSideEffectFree],
  });
  checkInputs('code-worker.js', worker.metafile as Metafile);
  const workerFile = stamped('code-worker.js');

  const host = await build({
    ...common,
    entryPoints: { host: join(pkg, 'src/index.ts') },
    outdir: dist,
    define: { __OAD_WORKER_FILE__: JSON.stringify(workerFile) },
    plugins: [noNodeBuiltins, workspaceSideEffectFree],
  });
  checkInputs('host.js', host.metafile as Metafile);
  const hostFile = `./${stamped('host.js')}`;
  const files = { __OAD_WORKER_FILE__: JSON.stringify(workerFile), __OAD_ENGINE_FILE__: JSON.stringify(engineFile) };

  // The look page and the typefaces come first: they need nothing from the runtime.
  const look = await build({
    ...common,
    entryPoints: { look: join(pkg, 'look/look.ts') },
    outdir: dist,
    plugins: [pagesUseHostBundle(hostFile), noNodeBuiltins, workspaceSideEffectFree],
    loader: { '.json': 'json' },
  });
  checkInputs('look.js', look.metafile as Metafile);
  copyFileSync(join(pkg, 'look/look.html'), join(dist, 'look.html'));
  copyFileSync(join(pkg, 'look/look.css'), join(dist, 'look.css'));
  mkdirSync(join(dist, 'fonts'), { recursive: true });
  for (const f of readdirSync(join(pkg, 'assets/fonts'))) if (/\.(woff2|txt)$/.test(f)) copyFileSync(join(pkg, 'assets/fonts', f), join(dist, 'fonts', f));

  const gallery = await build({
    ...common,
    entryPoints: { gallery: join(pkg, 'gallery/gallery.ts') },
    outdir: dist,
    define: files,
    plugins: [pagesUseHostBundle(hostFile), noNodeBuiltins, workspaceSideEffectFree],
    loader: { '.json': 'json' },
  });
  checkInputs('gallery.js', gallery.metafile as Metafile);

  const examples = writeExamples();
  // The playground: a small first module that defines the element, the chunk of each form (the full playground, an app on its own), and the engine they import when an app is to run.
  const playground = await build({
    ...common,
    entryPoints: { playground: join(pkg, 'playground/playground.ts') },
    outdir: dist,
    splitting: true,
    chunkNames: 'playground-[name]-[hash]',
    loader: { '.css': 'text' },
    define: { ...files, __OAD_SAMPLES__: JSON.stringify(sampleList(examples)), __OAD_DOCUMENTS__: JSON.stringify(readdirSync(join(dist, 'examples/documents')).filter((f) => f.endsWith('.json')).sort()) },
    plugins: [pagesUseHostBundle(hostFile), replacedModules(await validatorsCompiledAhead()), noNodeBuiltins, workspaceSideEffectFree],
  });
  checkInputs('playground.js', playground.metafile as Metafile);
  const playgroundFiles = Object.keys((playground.metafile as Metafile).outputs).filter((f) => f.endsWith('.js')).map((f) => relative(dist, resolve(pkg, f)));
  for (const f of playgroundFiles) {
    const found = compilesFromStrings(readFileSync(join(dist, f), 'utf8'));
    if (found.length > 0) throw new Error(`${f} would compile code from strings (${found.join(', ')}), which the playground's policy does not allow`);
  }
  writeFileSync(join(dist, 'meta.json'), JSON.stringify({ host: host.metafile, worker: worker.metafile, look: look.metafile, gallery: gallery.metafile, playground: playground.metafile }));
  copyFileSync(join(pkg, 'gallery/gallery.html'), join(dist, 'gallery.html'));
  copyFileSync(join(pkg, 'gallery/gallery.css'), join(dist, 'gallery.css'));
  for (const f of ['playground.html', 'playground.css', 'playground-page.css']) copyFileSync(join(pkg, 'playground', f), join(dist, f));

  // Sizes, and what a Content Security Policy must allow: anything that compiles code from strings at run time.
  const report: string[] = [];
  const line = (file: string, extra = ''): void => {
    report.push(`${file.padEnd(48)} ${String(statSync(join(dist, file)).size).padStart(9)} bytes${extra}`);
  };
  for (const file of ['host.js', 'code-worker.js', 'look.js', 'gallery.js', ...playgroundFiles.sort((a, b) => (a === 'playground.js' ? -1 : b === 'playground.js' ? 1 : a.localeCompare(b)))]) {
    const found = compilesFromStrings(readFileSync(join(dist, file), 'utf8'));
    line(file, found.length > 0 ? `  uses: ${found.join(', ')}` : '');
  }
  for (const file of ['playground.html', 'playground.css', 'playground-page.css', 'quickjs.wasm']) line(file);
  for (const f of readdirSync(join(dist, 'fonts')).filter((x) => x.endsWith('.woff2')).sort()) line(`fonts/${f}`);
  for (const { name } of examples) line(`examples/${name}.json`);
  for (const f of readdirSync(join(dist, 'examples/documents')).sort()) line(`examples/documents/${f}`);
  writeFileSync(join(dist, 'build-report.txt'), `${report.join('\n')}\n`);
  process.stdout.write(`${report.join('\n')}\n`);
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exitCode = 1;
});
