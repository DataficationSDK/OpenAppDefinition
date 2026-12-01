/**
 * Scans this package's own source for APIs that insert markup, compile code
 * from strings, or attach handlers or styles as text. The test directory is
 * not scanned, because the patterns below are written in it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pkg } from './helpers.ts';

const FORBIDDEN: [RegExp, string][] = [
  [/\binnerHTML\b/, 'innerHTML'],
  [/\bouterHTML\b/, 'outerHTML'],
  [/\binsertAdjacentHTML\b/, 'insertAdjacentHTML'],
  [/\bdocument\s*\.\s*write(?:ln)?\b/, 'document.write'],
  [/\bcreateContextualFragment\b/, 'createContextualFragment'],
  [/\bDOMParser\b/, 'DOMParser'],
  [/\bparseFromString\b/, 'parseFromString'],
  [/\bsrcdoc\b/, 'srcdoc'],
  [/(?<![.\w$])eval\s*\(/, 'eval'],
  [/\bnew\s+Function\b/, 'new Function'],
  [/(?<![.\w$])Function\s*\(/, 'Function()'],
  [/\bset(?:Timeout|Interval)\s*\(\s*['"`]/, 'string timer'],
  [/setAttribute\s*\(\s*['"`]on/i, 'inline event handler attribute'],
  [/setAttribute\s*\(\s*['"`]style['"`]/i, 'style attribute'],
  [/\.style\.cssText\b/, 'style.cssText'],
  [/['"`]on[a-z]+['"`]\s*:/, 'event handler attribute in an attribute map'],
  [/\bjavascript:/i, 'javascript: address'],
];

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...files(path));
    else if (/\.(ts|html|css)$/.test(name)) out.push(path);
  }
  return out;
}

test('the package source uses no API that inserts markup or compiles code from strings', () => {
  const scanned = [...files(join(pkg, 'src')), ...files(join(pkg, 'gallery')), ...files(join(pkg, 'playground')), ...files(join(pkg, 'scripts'))];
  assert.ok(scanned.length > 10);
  const found: string[] = [];
  for (const file of scanned) {
    const text = readFileSync(file, 'utf8');
    text.split('\n').forEach((line, i) => {
      for (const [pattern, what] of FORBIDDEN) {
        if (pattern.test(line)) found.push(`${relative(pkg, file)}:${i + 1}: ${what}`);
      }
    });
  }
  // The gallery deliberately feeds hostile text, including a javascript: address, to the sheet.
  const allowed = found.filter((f) => !(f.startsWith('gallery/gallery.ts') && f.endsWith('javascript: address')));
  assert.deepEqual(allowed, []);
});

test('the source holds no invisible or direction-changing characters', () => {
  for (const file of [...files(join(pkg, 'src')), ...files(join(pkg, 'gallery')), ...files(join(pkg, 'playground')), ...files(join(pkg, 'scripts')), ...files(join(pkg, 'test'))]) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/u, relative(pkg, file));
  }
});

test('the painter and the control renderers exist, are scanned, and open no top-layer element but the raised copy of a moved item', () => {
  const drawing = [...files(join(pkg, 'src/paint')), ...files(join(pkg, 'src/controls'))];
  assert.ok(drawing.some((f) => f.endsWith('mount.ts')));
  assert.ok(drawing.filter((f) => f.includes('controls')).length >= 9);
  // The raised copy of a moved item and the faint trace over it are shown in the top layer as popovers, by lift.ts alone, which cuts them by hand to the app's region there.
  const lifting = join(pkg, 'src/paint/lift.ts');
  assert.ok(drawing.includes(lifting));
  const found: string[] = [];
  for (const file of drawing) {
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      const topLayer = file === lifting ? /\bshowModal\b|requestFullscreen|webkitRequestFullscreen/ : /\bshowModal\b|\bshowPopover\b|\bpopover\b|requestFullscreen|webkitRequestFullscreen/;
      if (topLayer.test(line) || /createElement\s*\(|createElementNS\s*\(/.test(line)) found.push(`${relative(pkg, file)}:${i + 1}`);
    });
  }
  // Only the element helper creates elements, and no other drawing code reaches the top layer.
  assert.deepEqual(found, []);
});
