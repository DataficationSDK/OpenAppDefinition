/**
 * A formatted text in the painter: what is drawn for each construct, the
 * roles assistive technology meets, links drawn and held as a core:link
 * with a url is, nothing from the value ever becoming markup or loading
 * anything, a plain text drawn exactly as before, and a growing value
 * drawing again only the blocks that changed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFormattedText, safeLinkAddress } from '@openappdefinition/view';
import type { Json, ViewNode } from '@openappdefinition/view';
import { node, paint, settle, view } from './paint-helpers.ts';

/** A text node as the presenter gives it: a markdown one carries what the reader read of its value. */
function textNode(value: string, props: Record<string, Json> = {}, extra: Partial<ViewNode> = {}): ViewNode {
  const markdown = props['format'] === 'markdown';
  const read = markdown ? readFormattedText(value, safeLinkAddress) : undefined;
  return node('text', { value, style: 'body', format: 'plain', ...props }, { key: '/t', accessibility: { role: 'paragraph', alternateRoles: [], label: null, keyboard: [] }, display: read === undefined ? null : ({ format: 'markdown', blocks: read.blocks, links: read.links, leftOut: read.leftOut } as unknown as Json), ...extra });
}

const tree = (n: ViewNode) => view(node('stack', {}, { key: '/', children: [n] }));

const ALL = `# Title
Some **strong**, *emphasis* and \`code\`.

## Part
- one
- two
  - inner

3. three
4. four

> quoted

---

\`\`\`js
let a = 1;
\`\`\`

| Name | Cost |
| --- | ---: |
| Tea | 3 |

### Detail
See [the guide](https://example.com/guide).`;

test('each construct is drawn as the element that means it, and assistive technology meets lists, tables with header cells, code and headings below the view\'s own', async () => {
  const p = paint(tree(textNode(ALL, { format: 'markdown' })));
  await settle();
  const t = p.el('/t');
  assert.equal(t.localName, 'div');
  assert.ok(t.classList.contains('oad-c-text') && t.classList.contains('oad-c-text--formatted'));
  assert.equal(t.getAttribute('role'), null, 'the text keeps no role of its own beyond what its blocks are');
  assert.equal(t.getAttribute('aria-label'), null);
  assert.deepEqual(Array.from(t.children).map((c) => c.localName), ['h5', 'p', 'h6', 'ul', 'ol', 'blockquote', 'hr', 'pre', 'div', 'h6', 'p']);
  assert.equal(t.querySelector('h5')!.textContent, 'Title');
  assert.ok(t.querySelector('h6.oad-c-text-h3'), 'level 3 is drawn small');
  assert.equal(t.querySelector('p strong')!.textContent, 'strong');
  assert.equal(t.querySelector('p em')!.textContent, 'emphasis');
  assert.equal(t.querySelector('p code')!.textContent, 'code');
  assert.equal(t.querySelector('ol')!.getAttribute('start'), '3');
  assert.equal(t.querySelectorAll('ul > li').length, 3, 'two items, and one inside the second');
  assert.equal(t.querySelector('ul li ul li')!.textContent, 'inner');
  assert.equal(t.querySelector('pre')!.getAttribute('dir'), 'ltr');
  assert.equal(t.querySelector('pre > code')!.textContent, 'let a = 1;');
  assert.deepEqual(Array.from(t.querySelectorAll('thead th')).map((th) => [th.textContent, th.getAttribute('scope')]), [['Name', 'col'], ['Cost', 'col']]);
  assert.equal(t.querySelector('tbody td[data-align="end"]')!.textContent, '3');
  assert.ok(t.querySelector('.oad-c-table-wrap > table'), 'a table scrolls inside its own box');
  // Each block takes the app's direction; its words read in their own order inside it.
  for (const el of t.querySelectorAll('p, h5, h6')) {
    assert.equal(el.getAttribute('dir'), null);
    assert.equal(el.querySelector(':scope > bdi')?.getAttribute('dir'), 'ltr');
  }
  await p.close();
});

test('a link is drawn by the code that draws a core:link with a url: it shows where it really leads, opens apart from the page, and an address the rules refuse is words alone', async () => {
  const value = 'Go to [https://bank.example](https://other.example/x), mail <mailto:a@example.com>, or [click](javascript:alert(1)).';
  const p = paint(tree(textNode(value, { format: 'markdown' })));
  await settle();
  const t = p.el('/t');
  const links = Array.from(t.querySelectorAll('a'));
  assert.equal(links.length, 2, 'the refused address is no link');
  const [web, mail] = links as HTMLAnchorElement[];
  assert.equal(web!.getAttribute('href'), 'https://other.example/x');
  assert.equal(web!.getAttribute('target'), '_blank');
  assert.equal(web!.getAttribute('rel'), 'noopener noreferrer');
  assert.match(web!.textContent ?? '', /^https:\/\/bank\.example \(other\.example\)/, 'its words say one address, and it shows the one it leads to');
  assert.match(web!.textContent ?? '', /opens in a new tab and leaves the app$/);
  assert.match(mail!.textContent ?? '', /\(email a@example\.com\)/);
  assert.match(t.textContent ?? '', /or click\.$/);
  // An address the painter refuses on its own, whatever the presenter sent, is drawn as core:link draws one.
  const forged = node('text', { value: 'x', format: 'markdown' }, { key: '/f', display: { format: 'markdown', blocks: [{ kind: 'paragraph', runs: [{ text: 'run', link: 0 }] }], links: ['javascript:alert(1)'], leftOut: {} } as unknown as Json });
  const q = paint(tree(forged));
  await settle();
  const a = q.el('/f').querySelector('a')!;
  assert.equal(a.hasAttribute('href'), false);
  assert.equal(a.getAttribute('aria-disabled'), 'true');
  assert.match(a.textContent ?? '', /run \(not available\)/);
  await p.close();
  await q.close();
});

test('where a host holds links, a link in a formatted text is held the same way, and a formatted text sends nothing to the session', async () => {
  let held = 0;
  const p = paint(tree(textNode('See [the guide](https://example.com/guide).', { format: 'markdown' })), { holdLinks: () => held++ });
  await settle();
  const a = p.el('/t').querySelector('a')!;
  assert.equal(a.hasAttribute('href'), false);
  assert.match(a.textContent ?? '', /the guide \(example\.com\).*, not opened here$/);
  const e = new p.window.MouseEvent('click', { bubbles: true, cancelable: true }) as unknown as Event;
  a.dispatchEvent(e);
  assert.equal(e.defaultPrevented, true);
  assert.equal(held, 1);
  p.el('/t').click();
  await settle();
  assert.equal(p.session.calls.filter((c) => c.kind === 'event' || c.kind === 'input').length, 0, 'no event, no write, no view opened');
  await p.close();
});

test('nothing in the value becomes markup, sets a handler or loads anything', async () => {
  const value = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)> &lt;b&gt; &amp;',
    '![picture](https://example.com/p.png)',
    '[x](javascript:alert(1)) [y](data:text/html,<b>) <javascript:alert(1)>',
    '**<b onclick="x()">bold</b>** `<i>code</i>`',
    '| <th> | <style>x</style> |\n| --- | --- |\n| <td onmouseover=x> | </table> |',
    '```\n</pre><script>alert(2)</script>\n```',
    '# <h1>head</h1>',
    '> <iframe src="https://example.com"></iframe>',
  ].join('\n\n');
  const p = paint(tree(textNode(value, { format: 'markdown' })));
  await settle();
  const t = p.el('/t');
  const allowed = new Set(['p', 'h5', 'h6', 'bdi', 'strong', 'em', 'code', 'pre', 'ul', 'ol', 'li', 'blockquote', 'hr', 'div', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a', 'span', 'svg', 'path', 'br']);
  for (const el of t.querySelectorAll('*')) {
    assert.ok(allowed.has(el.localName), `no ${el.localName} element`);
    for (const attr of Array.from(el.attributes)) {
      assert.doesNotMatch(attr.name, /^on/i, `${el.localName} ${attr.name}`);
      assert.doesNotMatch(attr.value, /javascript:|data:|<|alert/i, `${el.localName} ${attr.name}=${attr.value}`);
    }
  }
  assert.equal(t.querySelectorAll('img, script, iframe, style, object, embed, link, source, video, audio').length, 0);
  assert.equal(t.querySelectorAll('a').length, 0, 'no address here is one the link rules accept');
  for (const literal of ['<script>alert(1)</script>', '<img src=x onerror=alert(1)> &lt;b&gt; &amp;', '![picture](https://example.com/p.png)', '<b onclick="x()">bold</b>', '<i>code</i>', '</pre><script>alert(2)</script>', '<iframe src="https://example.com"></iframe>']) {
    assert.ok((t.textContent ?? '').includes(literal), `shown as characters: ${literal}`);
  }
  // Display data built by hand, with markup in every string, is text all the same.
  const forged = node('text', { value: 'x', format: 'markdown' }, { key: '/f', display: { format: 'markdown', blocks: [{ kind: '<img src=x onerror=alert(1)>', runs: [{ text: '<b>x</b>', strong: '<i>' }] }, { kind: 'heading', level: '<h1>', runs: '<p>' }, { kind: 'code', text: '</pre><img src=x>' }, { kind: 'table', align: ['" onclick="x'], header: [[{ text: '<th>' }]], rows: '<tr>' }, { kind: 'list', ordered: true, start: '1" onclick="x', items: [[{ kind: 'paragraph', runs: [{ text: 'i', link: '0' }] }]] }], links: '<a>', leftOut: null } as unknown as Json });
  const q = paint(tree(forged));
  await settle();
  const f = q.el('/f');
  assert.equal(f.querySelectorAll('img, b, i, a').length, 0);
  for (const el of f.querySelectorAll('*')) for (const attr of Array.from(el.attributes)) assert.doesNotMatch(attr.name + attr.value, /onclick|onerror|</i);
  await p.close();
  await q.close();
});

test('a plain text is drawn exactly as before', async () => {
  const p = paint(tree(textNode('# Not a heading\n**not strong**', { style: 'caption' })));
  await settle();
  const t = p.el('/t');
  assert.equal(t.localName, 'p');
  assert.equal(t.getAttribute('class'), 'oad-c-text');
  assert.equal(t.getAttribute('dir'), null, 'the paragraph takes the app\'s direction');
  assert.equal(t.firstElementChild?.getAttribute('dir'), 'ltr', 'its words read in their own order');
  assert.equal(t.getAttribute('data-style'), 'caption');
  assert.equal(t.childNodes.length, 1);
  assert.equal(t.textContent, '# Not a heading\n**not strong**');
  await p.close();
});

test('a text whose format changes puts one drawing in the other\'s place, which the painter marks as its own', async () => {
  const p = paint(tree(textNode('**a**')));
  await settle();
  assert.equal(p.el('/t').localName, 'p');
  p.session.push(tree(textNode('**a**', { format: 'markdown' })));
  await settle();
  const md = p.el('/t');
  assert.equal(md.localName, 'div');
  assert.equal(md.getAttribute('data-oad-control'), 'org.openappdefinition.core:text');
  assert.equal(md.querySelector('strong')!.textContent, 'a');
  assert.equal(p.qa('[data-oad-key="/t"]').length, 1);
  p.session.push(tree(textNode('**b**')));
  await settle();
  assert.equal(p.el('/t').localName, 'p');
  assert.equal(p.el('/t').textContent, '**b**');
  assert.equal(p.qa('[data-oad-key="/t"]').length, 1);
  await p.close();
});

test('a reply that grows draws again only the blocks that changed', async () => {
  const words = 'The **reply** grows as it arrives, with a [link](https://example.com/a) and `code`. ';
  const paragraphs = Array.from({ length: 10 }, (_, i) => `## Part ${i + 1}\n\n${words.repeat(5)}\n\n- one\n- two`).join('\n\n');
  const full = paragraphs.slice(0, 4000);
  assert.equal(full.length, 4000);
  const p = paint(tree(textNode(full.slice(0, 20), { format: 'markdown' })));
  await settle();
  let rebuilt = 0;
  let reused = 0;
  let previous: Element[] = Array.from(p.el('/t').children);
  let before: string[] = [];
  const started = performance.now();
  for (let step = 1; step <= 200; step++) {
    const value = full.slice(0, 20 + Math.round(((full.length - 20) * step) / 200));
    p.session.push(tree(textNode(value, { format: 'markdown' })));
    await settle(1);
    const now = Array.from(p.el('/t').children);
    const blocks = readFormattedText(value, safeLinkAddress).blocks.map((b) => JSON.stringify(b));
    // A block read the same as before is the same element; only blocks that changed, and new ones, are drawn again.
    blocks.forEach((b, i) => {
      if (before[i] === b) assert.equal(now[i], previous[i], `step ${step}, block ${i}`);
    });
    for (const el of now) (previous.includes(el) ? reused++ : rebuilt++);
    previous = now;
    before = blocks;
  }
  const took = performance.now() - started;
  await settle();
  assert.ok(rebuilt >= 200 && rebuilt <= 200 * 2, `${rebuilt} blocks drawn again over 200 updates`);
  assert.equal(p.el('/t').children.length, readFormattedText(full, safeLinkAddress).blocks.length, 'the whole reply is drawn');
  assert.ok(took < 5000, `200 updates took ${took.toFixed(0)} ms`);
  if (process.env['OAD_SHOW_TIMES'] === '1') console.log(`200 updates of a reply growing to 4000 characters: ${took.toFixed(0)} ms, ${rebuilt} blocks drawn again, ${reused} kept`);
  await p.close();
});

test('a disabled formatted text shows its links, but they cannot be followed', async () => {
  const p = paint(tree(textNode('See [the guide](https://example.com/guide).', { format: 'markdown' }, { disabled: true })));
  await settle();
  const a = p.el('/t').querySelector('a')!;
  assert.equal(a.hasAttribute('href'), false);
  assert.match(a.textContent ?? '', /the guide \(not available\)/);
  await p.close();
});

test('a text cut by its bounds says so where it ends', async () => {
  const p = paint(tree(textNode('word '.repeat(4100), { format: 'markdown' }, { degraded: ['the text is longer than 20000 characters; the rest is not shown'] })));
  await settle();
  const t = p.el('/t');
  assert.equal(t.lastElementChild!.textContent, 'The rest of this text is not shown.');
  await p.close();
});
