import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { BASE_CSS, DEFAULT_DESIGN, adoptBaseStyles, applyTokens, contrastRatio, familyValue, readableMuted, resolveTokens, servedWithoutRightToLeftScript, tokenDeclarations, tokenProperty } from '../src/index.ts';
import { applyAppDesign, applyRegionFamilies } from '../src/theme.ts';
import { dom, readJson, repo } from './helpers.ts';

const d = dom();
after(() => d.close());

test('the built-in default design system equals the catalog file', () => {
  const file = readJson(join(repo, 'catalogs/core/default.oaddesign.json')) as { tokens: unknown; modes: unknown };
  assert.deepEqual(DEFAULT_DESIGN, { tokens: file.tokens, modes: file.modes });
});

test('valid tokens become custom properties', () => {
  const { declarations, problems } = tokenDeclarations((DEFAULT_DESIGN as { tokens: unknown }).tokens);
  assert.deepEqual(problems, []);
  const map = new Map(declarations);
  assert.equal(map.get('--oad-color-surface-raised'), '#f5f6f8');
  assert.equal(map.get('--oad-space-medium'), '16px');
  assert.equal(map.get('--oad-radius-large'), '20px');
  assert.equal(map.get('--oad-motion-quick'), '120ms');
  assert.equal(map.get('--oad-type-body-family'), '"Inter", system-ui, sans-serif');
  assert.equal(map.get('--oad-type-heading1-family'), '"Space Grotesk", system-ui, sans-serif');
  assert.equal(map.get('--oad-type-body-size'), '15px');
  assert.equal(map.get('--oad-type-heading1-weight'), '600');
  assert.equal(map.get('--oad-type-caption-line-height'), '1.4');
  assert.equal(tokenProperty('color', 'onAccent'), '--oad-color-on-accent');
});

test('token values that try to inject CSS are skipped and reported', () => {
  const hostile = {
    color: {
      surface: 'red; } body { background: url(https://evil.example/x) } .x {',
      text: '#fff',
      accent: 'url(https://evil.example/track)',
      outline: '#12345',
      good: '#123456',
      'bad-name': '#000000',
    },
    space: { small: -4, medium: Number.NaN, large: '12px', huge: Number.POSITIVE_INFINITY, fine: 4 },
    radius: { medium: '8px; color: red' },
    motion: { quick: -1 },
    type: {
      body: { family: 'Inter"; } * { background: url(x) } .x { font-family: "', size: 16, weight: 400 },
      title: { family: 'Inter', size: 24, weight: 1001 },
      caption: { family: "x', url(https://evil.example)", size: 12, weight: 400 },
      fine: { family: 'Source Sans 3', size: 14, weight: 400, lineHeight: 1.5 },
      generic: { family: 'monospace', size: 14, weight: 400 },
    },
    script: { x: '<script>' },
  };
  const { declarations, problems } = tokenDeclarations(hostile);
  const set = new Map(declarations);
  assert.deepEqual([...set.keys()].sort(), [
    '--oad-color-good',
    '--oad-space-fine',
    '--oad-type-fine-family',
    '--oad-type-fine-line-height',
    '--oad-type-fine-size',
    '--oad-type-fine-weight',
    '--oad-type-generic-family',
    '--oad-type-generic-size',
    '--oad-type-generic-weight',
  ]);
  assert.equal(set.get('--oad-type-fine-family'), '"Source Sans 3", system-ui, sans-serif');
  const reported = problems.map((p) => p.token).sort();
  for (const t of ['color.surface', 'color.accent', 'color.outline', 'color.bad-name', 'space.small', 'space.medium', 'space.large', 'space.huge', 'radius.medium', 'motion.quick', 'type.body', 'type.title', 'type.caption', 'script']) {
    assert.ok(reported.includes(t), `${t} reported`);
  }
  for (const [, value] of declarations) assert.doesNotMatch(value, /[;{}\\<>]|url\(/i);
  assert.equal(familyValue('Comic "Sans'), undefined);
  assert.equal(familyValue('serif'), 'serif');
});

test('applyTokens sets properties through the CSS object model and removes stale ones', () => {
  const el = d.document.createElement('div');
  const calls: [string, string][] = [];
  const style = el.style;
  const original = style.setProperty.bind(style);
  style.setProperty = (name: string, value: string | null, priority?: string): void => {
    calls.push([name, String(value)]);
    original(name, value, priority);
  };
  const first = applyTokens(el, { color: { surface: '#ffffff', text: '#000000' }, space: { small: 4 } });
  assert.equal(first.problems.length, 0);
  assert.equal(el.style.getPropertyValue('--oad-color-surface'), '#ffffff');
  assert.ok(calls.length === 3);
  const second = applyTokens(el, { color: { surface: '#000000', text: 'javascript:alert(1)' } });
  assert.equal(second.problems.length, 1);
  assert.equal(el.style.getPropertyValue('--oad-color-surface'), '#000000');
  assert.equal(el.style.getPropertyValue('--oad-color-text'), '');
  assert.equal(el.style.getPropertyValue('--oad-space-small'), '');
  assert.equal(applyTokens(el, 'not tokens').problems.length, 1);
});

test('modes override base tokens and may not introduce new ones', () => {
  const r = resolveTokens(DEFAULT_DESIGN, 'dark');
  assert.equal(r.tokens.color?.['surface'], '#1b1e24');
  assert.equal(r.tokens.space?.['small'], 8);
  assert.deepEqual(r.problems, []);
  const extra = resolveTokens({ tokens: { color: { surface: '#ffffff' } }, modes: { dark: { color: { surface: '#000000', sneaky: '#ff0000' } } } }, 'dark');
  assert.equal(extra.tokens.color?.['surface'], '#000000');
  assert.equal(extra.tokens.color?.['sneaky'], undefined);
  assert.equal(extra.problems[0]?.token, 'color.sneaky');
  const proto = resolveTokens(JSON.parse('{"tokens":{"__proto__":{"x":1},"color":{"surface":"#ffffff"}}}'), undefined);
  assert.equal(Object.getPrototypeOf(proto.tokens), Object.prototype);
  assert.equal(resolveTokens(DEFAULT_DESIGN, 'unknownMode').tokens.color?.['surface'], '#ffffff');
});

/** A selector list split at commas outside parentheses. */
function topLevel(selector: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of selector) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(current);
      current = '';
    } else current += ch;
  }
  out.push(current);
  return out;
}

test('the base stylesheet is static, loads nothing and styles only the host root', () => {
  assert.doesNotMatch(BASE_CSS, /url\(|@import|expression\(|@font-face/i);
  for (const rule of BASE_CSS.split('}')) {
    const selector = rule.split('{')[0]?.trim() ?? '';
    if (selector === '' || selector.startsWith('@') || selector.startsWith('/*')) continue;
    const last = selector.split('\n').pop()?.trim() ?? '';
    if (last === '' || last.startsWith('@')) continue;
    for (const part of topLevel(last)) assert.ok(/^(\.oad-root|:host)/.test(part.trim()), `unscoped selector ${part}`);
  }
  assert.match(BASE_CSS, /prefers-reduced-motion: reduce/);
});

test('base styles are adopted once, with a style element where constructable sheets are missing', () => {
  const host = d.document.createElement('div');
  const shadow = host.attachShadow({ mode: 'open' });
  adoptBaseStyles(shadow);
  adoptBaseStyles(shadow);
  assert.equal((shadow as unknown as { adoptedStyleSheets: unknown[] }).adoptedStyleSheets.length, 1);
  const w = d.window as unknown as { CSSStyleSheet?: unknown };
  const saved = w.CSSStyleSheet;
  delete w.CSSStyleSheet;
  try {
    const other = d.document.createElement('div').attachShadow({ mode: 'open' });
    adoptBaseStyles(other, { nonce: 'n0nce' });
    adoptBaseStyles(other);
    const styles = other.querySelectorAll('style');
    assert.equal(styles.length, 1);
    assert.equal(styles[0]?.getAttribute('nonce'), 'n0nce');
    assert.equal(styles[0]?.textContent, BASE_CSS);
  } finally {
    w.CSSStyleSheet = saved;
  }
});

test('muted text that a mode leaves unreadable is derived from the text colour', () => {
  // A dark mode that names only text and surface keeps the light mode's muted grey, which reads at 2.47 to 1.
  const muted = readableMuted('#f2f2f2', '#555555', '#1a1a1a');
  assert.notEqual(muted, '#555555');
  assert.ok(contrastRatio(muted as string, '#1a1a1a') >= 4.5, String(muted));
  assert.ok(contrastRatio(muted as string, '#1a1a1a') < contrastRatio('#f2f2f2', '#1a1a1a'), 'still quieter than the text');
  assert.equal(readableMuted('#16181d', '#5b6270', '#ffffff'), '#5b6270', 'a readable muted colour is kept');
  const el = d.document.createElement('div');
  applyTokens(el, { color: { surface: '#1a1a1a', text: '#f2f2f2', textMuted: '#555555' } });
  assert.equal(el.style.getPropertyValue('--oad-color-text-muted'), muted);
});

test('in a region that reads right to left a served typeface without the script gives way to the system interface typeface', () => {
  assert.equal(servedWithoutRightToLeftScript('Inter'), true);
  assert.equal(servedWithoutRightToLeftScript('space grotesk'), true);
  assert.equal(servedWithoutRightToLeftScript('Noto Naskh Arabic'), false);
  // Left to right, every family is written as before.
  assert.equal(familyValue('Inter'), '"Inter", system-ui, sans-serif');
  assert.equal(familyValue('Inter', 'ltr'), '"Inter", system-ui, sans-serif');
  // Right to left, a served family that holds no script written right to left is left out.
  assert.equal(familyValue('Inter', 'rtl'), 'system-ui, sans-serif');
  assert.equal(familyValue('Space Grotesk', 'rtl'), 'system-ui, sans-serif');
  // A family the host does not serve may be installed with the script: it stays first.
  assert.equal(familyValue('Noto Naskh Arabic', 'rtl'), '"Noto Naskh Arabic", system-ui, sans-serif');
  assert.equal(familyValue('serif', 'rtl'), 'serif');
  assert.equal(familyValue('system-ui', 'rtl'), 'system-ui, sans-serif');
  assert.equal(familyValue('Comic "Sans', 'rtl'), undefined);

  const tokens = (DEFAULT_DESIGN as { tokens: unknown }).tokens;
  const ltr = new Map(tokenDeclarations(tokens).declarations);
  const rtl = new Map(tokenDeclarations(tokens, 'rtl').declarations);
  assert.equal(ltr.get('--oad-type-body-family'), '"Inter", system-ui, sans-serif');
  assert.equal(ltr.get('--oad-type-figure-family'), '"Space Grotesk", system-ui, sans-serif');
  assert.equal(rtl.get('--oad-type-body-family'), 'system-ui, sans-serif');
  assert.equal(rtl.get('--oad-type-heading1-family'), 'system-ui, sans-serif');
  assert.equal(rtl.get('--oad-type-figure-family'), 'system-ui, sans-serif');
  // Only the families differ.
  for (const [name, value] of ltr) if (!name.endsWith('-family')) assert.equal(rtl.get(name), value, name);
});

test('the app design is applied with the families of its direction, and a region carries those of its own', () => {
  const el = d.document.createElement('div');
  const design = { tokens: { type: { body: { family: 'Inter', size: 15, weight: 400 }, quote: { family: 'Amiri', size: 15, weight: 400 } }, color: { surface: '#ffffff' } } };
  const ltrText = applyAppDesign(el, design, 'light', '');
  assert.equal(el.style.getPropertyValue('--oad-type-body-family'), '"Inter", system-ui, sans-serif');
  const rtlText = applyAppDesign(el, design, 'light', ltrText, 'rtl');
  assert.notEqual(rtlText, ltrText);
  assert.equal(el.style.getPropertyValue('--oad-type-body-family'), 'system-ui, sans-serif');
  assert.equal(el.style.getPropertyValue('--oad-type-quote-family'), '"Amiri", system-ui, sans-serif');
  assert.equal(el.style.getPropertyValue('--oad-color-surface'), '#ffffff');
  applyAppDesign(el, design, 'light', rtlText, 'ltr');
  assert.equal(el.style.getPropertyValue('--oad-type-body-family'), '"Inter", system-ui, sans-serif');

  const part = d.document.createElement('div');
  applyRegionFamilies(part, design, 'light', 'rtl');
  assert.equal(part.style.getPropertyValue('--oad-type-body-family'), 'system-ui, sans-serif');
  assert.equal(part.style.getPropertyValue('--oad-type-quote-family'), '"Amiri", system-ui, sans-serif');
  assert.equal(part.style.getPropertyValue('--oad-type-body-size'), '', 'a region carries families only');
  assert.equal(part.style.getPropertyValue('--oad-color-surface'), '');
  applyRegionFamilies(part, design, 'light', 'ltr');
  assert.equal(part.style.getPropertyValue('--oad-type-body-family'), '"Inter", system-ui, sans-serif');
  applyRegionFamilies(part, design, 'light', undefined);
  assert.equal(part.style.getPropertyValue('--oad-type-body-family'), '');
  assert.equal(part.style.getPropertyValue('--oad-type-quote-family'), '');
});
