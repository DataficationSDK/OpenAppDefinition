import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { ElementError, clean, displayText, elements, safeStyleValue, safeUrl, setAttr } from '../src/index.ts';
import type { SafeUrl } from '../src/index.ts';
import { dom } from './helpers.ts';

const d = dom();
after(() => d.close());
const e = elements(d.document);

const HOSTILE = [
  '<img src=x onerror=alert(1)>',
  '<script>alert(1)</script>',
  '"><svg onload=alert(1)>',
  "'; background: url(https://evil.example/x); '",
  '&lt;b&gt;bold&lt;/b&gt;',
  '\u202eevil\u202c',
];

test('strings become text nodes, never markup', () => {
  for (const s of HOSTILE) {
    const el = e.h('div', { class: 'x' }, s, e.h('span', null, s), [s, [s]]);
    assert.equal(el.querySelectorAll('img, script, svg, b').length, 0);
    assert.equal(el.childNodes[0]?.nodeType, 3);
    assert.equal(el.textContent, s.repeat(4));
  }
});

test('only allowlisted elements, attributes and style properties are accepted', () => {
  assert.throws(() => e.h('script' as 'div'), ElementError);
  assert.throws(() => e.h('iframe' as 'div'), ElementError);
  assert.throws(() => e.h('style' as 'div'), ElementError);
  assert.throws(() => e.h('div', { attrs: { onclick: 'alert(1)' } }), ElementError);
  assert.throws(() => e.h('div', { attrs: { onClick: 'alert(1)' } }), ElementError);
  assert.throws(() => e.h('div', { attrs: { style: 'color: red' } }), ElementError);
  assert.throws(() => e.h('a', { attrs: { href: 'javascript:alert(1)' } }), ElementError);
  assert.throws(() => e.h('img', { attrs: { src: 'https://evil.example/x.png' } }), ElementError);
  assert.throws(() => e.h('div', { attrs: { srcdoc: '<b>' } }), ElementError);
  assert.throws(() => e.h('div', { attrs: { 'aria-foo': 'x' } }), ElementError);
  assert.throws(() => e.h('div', { attrs: { 'data-X': 'x' } }), ElementError);
  const ok = e.h('div', { attrs: { id: 'a', role: 'note', 'aria-label': HOSTILE[0], 'data-kind': HOSTILE[2], hidden: true, title: false } });
  assert.equal(ok.getAttribute('aria-label'), HOSTILE[0]);
  assert.equal(ok.getAttribute('hidden'), '');
  assert.equal(ok.hasAttribute('title'), false);
  assert.equal(ok.children.length, 0);
  const el = e.h('div');
  assert.throws(() => setAttr(el, 'formaction', 'x'), ElementError);
});

test('style values that could load a resource or escape are refused', () => {
  for (const v of ['url(https://evil.example/x)', 'URL(x)', 'image-set("x" 1x)', 'red; background: url(x)', 'red}', 'expression(alert(1))', '\\75 rl(x)', 'var(--x)"', 'cross-fade(a, b)']) {
    assert.equal(safeStyleValue(v), false, v);
  }
  for (const v of ['12px', '50%', 'calc(100% - 4px)', '#ffaa00', 'var(--oad-color-accent)', 'translateX(4px)']) assert.equal(safeStyleValue(v), true, v);
  assert.throws(() => e.h('div', { styles: { 'background-image': '#fff' } }), ElementError);
  assert.throws(() => e.h('div', { styles: { width: 'url(x)' } }), ElementError);
  assert.throws(() => e.h('div', { styles: { '--evil': '1' } }), ElementError);
  const ok = e.h('div', { styles: { width: '40%', '--oad-progress': 0.4 } });
  assert.equal(ok.style.getPropertyValue('width'), '40%');
});

test('safeUrl accepts only the listed schemes and refuses tricks', () => {
  assert.equal(safeUrl('https://example.com/a?b=1', ['https']), 'https://example.com/a?b=1');
  assert.equal(safeUrl('http://example.com/', ['https']), undefined);
  assert.equal(safeUrl('HTTPS://Example.com/', ['https']), 'https://example.com/');
  for (const bad of [
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    ' javascript:alert(1)',
    'java\nscript:alert(1)',
    'java\u0000script:alert(1)',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'data:text/html,<script>alert(1)</script>',
    'data:image/svg+xml;base64,PHN2Zz4=',
    'https://bank.example@evil.example/',
    'https://user:pw@evil.example/',
    '//evil.example/x',
    '/relative/path',
    'https://exa\u200bmple.com/',
    'https://example.com/\u202egpj.exe',
    '',
    42,
    null,
  ]) {
    assert.equal(safeUrl(bad, ['http', 'https', 'mailto', 'tel', 'blob', 'data']), undefined, String(bad));
  }
  assert.equal(safeUrl('mailto:a@example.com', ['https']), undefined);
  assert.equal(safeUrl('mailto:a@example.com', ['mailto']), 'mailto:a@example.com');
  assert.equal(safeUrl('tel:+15550100', ['tel']), 'tel:+15550100');
  assert.equal(safeUrl('data:image/png;base64,iVBORw0KGgo=', ['data']), 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(safeUrl('data:image/png;base64,iVBORw0KGgo=', ['https']), undefined);
  assert.equal(safeUrl('blob:https://example.com/1234', ['blob']), 'blob:https://example.com/1234');
  assert.equal(safeUrl('blob:null/1234', ['blob']), undefined);
});

test('links set only from safeUrl, opened apart from the host', () => {
  const href = safeUrl('https://example.com/terms', ['https']);
  assert.ok(href !== undefined);
  const a = e.h('a', { href }, 'Terms');
  assert.equal(a.getAttribute('href'), 'https://example.com/terms');
  assert.equal(a.getAttribute('rel'), 'noopener noreferrer');
  assert.equal(a.getAttribute('target'), '_blank');
  // A cast cannot smuggle an address past the filter.
  assert.throws(() => e.h('a', { href: 'javascript:alert(1)' as SafeUrl }), ElementError);
  assert.throws(() => e.h('div', { href }), ElementError);
});

test('displayText removes direction overrides and invisible characters and caps length', () => {
  assert.equal(clean('a\u202eb\u202cc\u200bd\u2066e\u2069'), 'abcde');
  assert.equal(clean('line\u0000one\u2028two'), 'line one two');
  const long = displayText('x'.repeat(50), 10);
  assert.equal(long.shortened, true);
  assert.equal([...long.text].length, 10);
  assert.equal(displayText(undefined).text, '');
});
