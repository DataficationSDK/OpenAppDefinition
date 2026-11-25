/**
 * The screen's page, for Node only: one complete HTML document that holds
 * the whole app runner (runtime, presenter, painter) as one script, with no
 * data in it. The app arrives later, from the chat product.
 *
 * The script is bundled as the host bundles its own page (same target, Node
 * built-ins refused, workspace packages free of side effects), with one
 * module replaced: the schema package's `compile.ts`, whose Ajv compiles
 * code from strings, gives way to the validators compiled ahead for the
 * kinds of document the page can meet (definitions, catalogs and design
 * systems; nothing in the page validates a history or a signature). The
 * page so compiles no code from strings and runs under a policy without
 * 'unsafe-eval'. It loads nothing by address: no fonts, no images, no
 * other scripts; the typefaces are the system's.
 *
 * The page is served packed: the bundle is gzipped and carried as base64
 * text inside a small inline script, which unpacks it with the browser's
 * `DecompressionStream` and runs it by adding one classic inline script
 * element whose text is the bundle. Nothing is compiled from a string and
 * nothing is loaded from an address, so the same policy holds. The plain
 * form, with the bundle inline as it is, exists for reading the page.
 */
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { constants, gzipSync } from 'node:zlib';
import { bundleScript } from '@openappdefinition/host';
import { standaloneValidators } from '@openappdefinition/schema/standalone';

export interface ScreenPage {
  /** The whole document. */
  html: string;
  /** Its length in UTF-8 bytes. */
  bytes: number;
  /** A digest of `html` (`sha256-` and base64url), the same for the same sources. */
  hash: string;
}

export interface ScreenPageOptions {
  /** The module the script starts from, by absolute path. Default: `src/screen/main.ts`. For tests. */
  entry?: string;
  /**
   * True (the default): the bundle is carried gzipped and unpacked in the
   * frame. False: the bundle is inline as it is, for a person reading the
   * page. Both forms run the same bundle.
   */
  pack?: boolean;
}

/**
 * The element of the built page's head that carries the page's key, empty.
 * The server that serves the page writes its key into it: the page reads
 * the key as it starts and sends it with each of its own tool calls.
 */
export const PAGE_KEY_ELEMENT = '<meta name="oad-page-key" content="">';

/** The line the packed page shows when it cannot unpack or start its script. */
export const CANNOT_SHOW = 'This screen cannot be shown here.';

/** The kinds of document the page can be asked to check. */
const PAGE_KINDS = ['definition', 'catalog', 'design'] as const;

const ENTRY = fileURLToPath(new URL('./screen/main.ts', import.meta.url));
const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));

/** The page's own styles: the page is the frame's whole document, in the system's typefaces. The last two rules are for the line the packed page shows when it cannot start. */
const SCREEN_CSS = `:root { color-scheme: light dark; }
html, body { margin: 0; padding: 0; }
body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
.oad-screen-cannot { margin: 0; padding: 8px 12px; font: 12px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; color: #5f6368; }
@media (prefers-color-scheme: dark) { .oad-screen-cannot { color: #a3a7ad; } }`;

const built = new Map<string, Promise<ScreenPage>>();

/** Why a build failed, in one line: the first thing the bundler or the host said, without their framing words. */
function reason(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  const lines = text
    .replace(/^The page could not be built: /, '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !/^Build failed with \d+ errors?:?$/.test(l));
  // esbuild says where (`file:line:column: ERROR: [plugin: name] `) before what.
  const line = (lines[0] ?? '').replace(/^error: /, '').replace(/^.*?: ERROR: (?:\[plugin: [^\]]*\] )?/, '').replace(/\.$/, '');
  if (line === '') return 'the bundler gave no reason';
  return line.length <= 300 ? line : `${line.slice(0, 299)}...`;
}

/** A script that cannot close its element or open a comment inside it, whatever it holds. */
export function inlineScript(script: string): string {
  return script.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
}

/**
 * The bundle gzipped at the best compression and written as base64. The
 * output depends only on the text: the header's time is zero, and its
 * operating system byte, which zlib sets from the platform it was built
 * for, is written as "unknown" so that every platform gives the same bytes.
 */
export function packScript(script: string): string {
  const gz = gzipSync(Buffer.from(script, 'utf8'), { level: constants.Z_BEST_COMPRESSION, memLevel: 9 });
  gz[9] = 255;
  return gz.toString('base64');
}

/**
 * The packed page's only script: it unpacks the bundle and runs it by
 * adding one classic inline script element. The base64 text sits in a
 * string, so it stays inert until unpacked, and it cannot end the string
 * or the element early (base64 has no quote, backslash or `<`). Whatever
 * goes wrong (no `DecompressionStream`, a damaged text, a script that
 * throws while it is added), it shows one quiet line and throws nothing.
 */
export function bootstrap(packed: string): string {
  return `(function () {
  var PACKED = "${packed}";
  var shown = false;
  function cannot() {
    if (shown) return;
    shown = true;
    var line = document.createElement("p");
    line.className = "oad-screen-cannot";
    line.textContent = ${JSON.stringify(CANNOT_SHOW)};
    document.body.replaceChildren(line);
  }
  function run(code) {
    var failed = false;
    function seen(e) { failed = true; e.preventDefault(); }
    window.addEventListener("error", seen);
    var script = document.createElement("script");
    script.text = code;
    try { document.body.appendChild(script); } catch (e) { failed = true; }
    window.removeEventListener("error", seen);
    if (failed) cannot();
  }
  try {
    var text = atob(PACKED), bytes = new Uint8Array(text.length);
    for (var i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    var stream = new DecompressionStream("gzip"), writer = stream.writable.getWriter(), reader = stream.readable.getReader();
    var decoder = new TextDecoder("utf-8", { fatal: true }), code = "";
    writer.write(bytes).catch(cannot);
    writer.close().catch(cannot);
    var next = function (chunk) {
      if (chunk.done) return run(code + decoder.decode());
      code += decoder.decode(chunk.value, { stream: true });
      return reader.read().then(next);
    };
    reader.read().then(next).catch(cannot);
  } catch (e) { cannot(); }
})();`;
}

function documentWith(script: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
${PAGE_KEY_ELEMENT}
<title>App</title>
<style>
${SCREEN_CSS}
</style>
</head>
<body>
<script>${script}</script>
</body>
</html>
`;
}

async function build(entry: string, pack: boolean): Promise<ScreenPage> {
  let script: string;
  try {
    // The schema's Ajv compiler is replaced by the validators compiled ahead.
    const compile = fileURLToPath(import.meta.resolve('@openappdefinition/schema/compile'));
    const bundle = await bundleScript({ entry, format: 'iife', base: PACKAGE_DIR, replace: { [compile]: standaloneValidators({ kinds: PAGE_KINDS }) } });
    if (bundle.needs.length > 0) throw new Error(`the script would compile code from strings (${bundle.needs.join(', ')})`);
    script = bundle.script;
  } catch (e) {
    throw new Error(`The screen's page could not be built: ${reason(e)}.`, { cause: e });
  }
  const html = documentWith(pack ? inlineScript(bootstrap(packScript(script))) : inlineScript(script));
  return { html, bytes: Buffer.byteLength(html), hash: `sha256-${createHash('sha256').update(html).digest('base64url')}` };
}

/**
 * The screen's page, built once per process for each entry and form. A
 * build that failed is tried again on the next call. Rejects with one plain
 * sentence that says why the page could not be built; never throws.
 */
export function screenPage(options: ScreenPageOptions = {}): Promise<ScreenPage> {
  const entry = options.entry ?? ENTRY;
  const pack = options.pack ?? true;
  const key = `${pack ? 'packed' : 'plain'}:${entry}`;
  let page = built.get(key);
  if (page === undefined) {
    page = build(entry, pack);
    built.set(key, page);
    page.catch(() => {
      if (built.get(key) === page) built.delete(key);
    });
  }
  return page;
}
