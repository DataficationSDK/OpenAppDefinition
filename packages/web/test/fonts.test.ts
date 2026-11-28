/** The typefaces of the default design: declared only from the page's own origin, never from anywhere else. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { BASE_CSS, FONT_FILES, assetsBase, fontFaceRules, installFontData, installFonts } from '../src/index.ts';
import { node, paint, view } from './paint-helpers.ts';

function page(url = 'https://host.example/app/index.html'): { window: Window; document: Document } {
  const window = new Window({ url });
  return { window, document: window.document as unknown as Document };
}

test('the assets address must be on the page’s own origin, over http or https, with nothing that could leave a CSS string', async () => {
  const { window, document } = page();
  assert.equal(assetsBase(document, '/oad/'), 'https://host.example/oad/');
  assert.equal(assetsBase(document, './static'), 'https://host.example/app/static/');
  assert.equal(assetsBase(document, 'https://host.example/oad/'), 'https://host.example/oad/');
  // What the address parser encodes can no longer end the string.
  assert.equal(assetsBase(document, '/a"b c/'), 'https://host.example/a%22b%20c/');
  for (const refused of [
    'https://fonts.example.com/oad/',
    '//cdn.example.net/oad/',
    'http://host.example/oad/',
    'https://host.example:8443/oad/',
    'javascript:alert(1)',
    'data:font/woff2;base64,AAAA',
    'blob:https://host.example/1234',
    'https://user:pw@host.example/oad/',
    '/oad/?v=1',
    '/oad/#x',
    '/oad/")format("woff2");}body{background:red}/*',
    "/oad/');x:url(/",
    '',
    42,
    null,
  ]) {
    assert.equal(assetsBase(document, refused), undefined, String(refused));
  }
  await window.happyDOM.close();
});

test('the font faces are declared with font-display swap for the bundled files', () => {
  const rules = fontFaceRules('https://host.example/oad/');
  assert.equal(FONT_FILES.length, 2);
  assert.match(rules, /@font-face \{ font-family: "Inter"; src: url\("https:\/\/host\.example\/oad\/fonts\/InterVariable\.woff2"\) format\("woff2"\);[^}]*font-display: swap; \}/);
  assert.match(rules, /@font-face \{ font-family: "Space Grotesk"; src: url\("https:\/\/host\.example\/oad\/fonts\/SpaceGrotesk-Variable\.woff2"\)[^}]*font-display: swap; \}/);
  // The base stylesheet itself still loads nothing.
  assert.doesNotMatch(BASE_CSS, /@font-face|url\(/);
});

test('installing the fonts adds one sheet to the document per address, and nothing for a refused one', async () => {
  const { window, document } = page();
  const sheets = () => (document as unknown as { adoptedStyleSheets: CSSStyleSheet[] }).adoptedStyleSheets;
  assert.equal(installFonts(document, 'https://elsewhere.example/oad/'), false);
  assert.equal(sheets().length, 0);
  assert.equal(installFonts(document, '/oad/'), true);
  assert.equal(installFonts(document, '/oad/'), true);
  assert.equal(sheets().length, 1);
  await window.happyDOM.close();
});

test('mount takes the assets option; without it, or with another origin, nothing is declared', async () => {
  for (const [assets, expected] of [[undefined, 0], ['https://cdn.example.net/oad/', 0], ['/oad/', 1]] as const) {
    const p = paint(view(node('text', { value: 'Hello' }, { key: '/t' })), assets === undefined ? {} : { assets });
    assert.equal((p.document as unknown as { adoptedStyleSheets: CSSStyleSheet[] }).adoptedStyleSheets.length, expected, String(assets));
    await p.close();
  }
});

test('a document given the files’ contents, read once for the page, has the faces from them and declares no rules that would ask for the files again', async () => {
  const { window, document } = page();
  const added: { family: string; size: number; weight: string }[] = [];
  class Face {
    constructor(family: string, source: ArrayBuffer, descriptors: Record<string, string>) {
      added.push({ family, size: source.byteLength, weight: descriptors['weight'] ?? '' });
    }
  }
  (window as unknown as { FontFace: unknown }).FontFace = Face;
  Object.defineProperty(document, 'fonts', { value: { add: () => undefined }, configurable: true });
  const sheets = () => (document as unknown as { adoptedStyleSheets: CSSStyleSheet[] }).adoptedStyleSheets;
  const asked: string[] = [];
  const read = async (url: string): Promise<ArrayBuffer | undefined> => {
    asked.push(url);
    return url.includes('Inter') ? new ArrayBuffer(8) : undefined;
  };
  assert.equal(installFontData(document, 'https://fonts.example.com/oad/', read), false, 'another origin is refused');
  assert.equal(installFontData(document, '/oad/', read), true);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(asked, ['https://host.example/oad/fonts/InterVariable.woff2', 'https://host.example/oad/fonts/SpaceGrotesk-Variable.woff2']);
  assert.deepEqual(added, [{ family: 'Inter', size: 8, weight: '100 900' }], 'a file that could not be read leaves the system’s font');
  // The host's own declaration for the same address adds nothing more, and a second call reads nothing again.
  assert.equal(installFonts(document, '/oad/'), true);
  assert.equal(sheets().length, 0);
  assert.equal(installFontData(document, '/oad/', read), true);
  assert.equal(asked.length, 2);
  await window.happyDOM.close();
});
