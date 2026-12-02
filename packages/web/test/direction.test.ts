/**
 * Where the painter sets an app's direction and language, and how it orders
 * a text: the attributes go on the app's region only, a surface that carries
 * its own language decides over what the host told, and each text reads in
 * the direction its language or its first strong character gives.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { node, paint, settle, view } from './paint-helpers.ts';

const attrs = (el: Element): (string | null)[] => [el.getAttribute('dir'), el.getAttribute('lang')];

test('with no language told, the app\'s region carries no direction and no language', async () => {
  const p = paint(view(node('text', { value: 'Hello' }, { key: '/t' })));
  await settle();
  assert.deepEqual(attrs(p.root.app), [null, null]);
  await p.close();
});

test('the language and direction told are set on the app\'s region and never on the host\'s layer', async () => {
  const p = paint(view(node('text', { value: 'مرحبا' }, { key: '/t' })), { language: 'ar', direction: 'rtl' });
  await settle();
  assert.deepEqual(attrs(p.root.app), ['rtl', 'ar']);
  assert.deepEqual(attrs(p.root.layer), [null, null]);
  assert.deepEqual(attrs(p.root.app.parentElement as Element), [null, null]);
  await p.close();
});

test('a surface that carries a language decides, null included; one that does not leaves what the host told', async () => {
  const tree = view(node('text', { value: 'Hello' }, { key: '/t' }));
  const p = paint(tree, { language: 'ar', direction: 'rtl' });
  await settle();
  p.session.push({ ...tree, revision: 2, language: 'he', direction: 'rtl' });
  await settle();
  assert.deepEqual(attrs(p.root.app), ['rtl', 'he'], 'the surface\'s own language and direction');
  p.session.push({ ...tree, revision: 3, language: null });
  await settle();
  assert.deepEqual(attrs(p.root.app), [null, null], 'a surface with no language of its own: neither attribute');
  p.session.push({ ...tree, revision: 4 });
  await settle();
  assert.deepEqual(attrs(p.root.app), ['rtl', 'ar'], 'a surface that says nothing: what the host told');
  await p.close();
});

test('each text reads in its own direction inside an element that keeps the app\'s, or in the direction the view knows for it', async () => {
  const p = paint(view(node('stack', {}, { key: '/s', children: [
    node('text', { value: 'مرحبا (Ledger v2)!' }, { key: '/a' }),
    node('text', { value: 'Hello' }, { key: '/b' }),
    node('text', { value: '-1,250' }, { key: '/c' }),
    { ...node('text', { value: 'Hello' }, { key: '/d' }), texts: { '/value': 'rtl' as const } },
  ] })));
  await settle();
  const order = (key: string): (string | null)[] => [p.el(key).getAttribute('dir'), p.el(key).querySelector(':scope > bdi')?.getAttribute('dir') ?? null];
  assert.deepEqual(order('/a'), [null, 'rtl']);
  assert.deepEqual(order('/b'), [null, 'ltr']);
  assert.deepEqual(order('/c'), [null, 'ltr'], 'a text with no letter reads left to right');
  assert.deepEqual(order('/d'), [null, 'rtl'], 'the direction the view knows for the prop');
  assert.equal(p.el('/a').textContent, 'مرحبا (Ledger v2)!', 'the text is as it was: no character is added');
  await p.close();
});
