/**
 * Held pictures: with `holdPictures` a picture the view names by an address
 * on the internet is never given to an element, its alternative text shows,
 * and the page is told; a picture the host serves is shown as before.
 * Without the option nothing changes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { node, paint, settle, view } from './paint-helpers.ts';

const tree = () =>
  view(
    node('stack', {}, {
      key: '/',
      children: [
        node('image', { source: 'https://pictures.example/cat.png', alt: 'A cat' }, { key: '/web' }),
        node('image', { source: 'HTTP://pictures.example/dog.png', alt: 'A dog' }, { key: '/upper' }),
        node('image', { source: 'oad-file:1', alt: 'Kept' }, { key: '/ref' }),
      ],
    }),
  );

test('held pictures: an image from the internet shows its alternative and only calls the page; a picture the host serves still shows', async () => {
  let held = 0;
  const files = { url: () => 'data:image/png;base64,iVBORw0KGgo=' };
  const p = paint(tree(), {
    files,
    holdPictures: () => {
      held += 1;
    },
  });
  await settle();
  for (const key of ['/web', '/upper']) {
    assert.equal(p.el(key).querySelectorAll('img').length, 0, key);
    assert.match(p.el(key).textContent ?? '', key === '/web' ? /A cat/ : /A dog/);
  }
  assert.equal(held, 2);
  const kept = p.el('/ref').querySelector('img');
  assert.ok(kept !== null, 'a picture the host serves is shown');
  assert.match(kept.getAttribute('src') ?? '', /^data:image\/png;base64,/);
  for (const img of p.q('.oad-surface').querySelectorAll('img')) assert.doesNotMatch(img.getAttribute('src') ?? '', /pictures\.example/);
  await p.close();
});

test('held pictures: a page that throws when told changes nothing in the drawing', async () => {
  const p = paint(tree(), {
    holdPictures: () => {
      throw new Error('the page failed');
    },
  });
  await settle();
  assert.equal(p.el('/web').querySelectorAll('img').length, 0);
  assert.match(p.el('/web').textContent ?? '', /A cat/);
  await p.close();
});

test('without holdPictures an image from the internet is loaded as before', async () => {
  const p = paint(tree());
  await settle();
  const img = p.el('/web').querySelector('img');
  assert.ok(img !== null);
  assert.equal(img.getAttribute('src'), 'https://pictures.example/cat.png');
  await p.close();
});
