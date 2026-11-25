/**
 * The part of the screen that runs the app, given an app that tries to
 * reach outside the page, in a page made by happy-dom: no element holds an
 * address the app chose, nothing is fetched or navigated to, a link that
 * leaves the app is not followed, and the page says so in its own words.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { holdPresses, startApp, withoutInternet } from '../src/screen/app.ts';
import type { RunningApp, ScreenLine } from '../src/screen/types.ts';
import { LINK_LINE, PICTURES_LINE, lineText } from '../src/screen/words.ts';

const windows: Window[] = [];
const running: RunningApp[] = [];
after(async () => {
  for (const r of running) await r.stop();
  for (const w of windows) await w.happyDOM.close();
});

const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };
const ORIGIN = 'https://pictures.example';

/** Attributes by which a browser fetches or navigates. */
const ADDRESS_ATTRIBUTES = ['src', 'srcset', 'href', 'poster', 'action', 'formaction', 'background', 'xlink:href', 'data', 'ping', 'target'];

/** An app with every way it has to name an address: images, a canvas image, links, and a picture whose address is built from what the person types. */
export function hostileApp(origin = ORIGIN): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.screen.hostile',
    version: '1.0.0',
    meta: { name: 'Hostile', description: 'Names addresses everywhere.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { pics: { contract: 'core:http', description: 'Pictures.', config: { origin } } },
    grants: { seePics: { capability: 'pics', scopes: ['http.read'], reason: 'Show pictures.' } },
    state: {
      typed: { type: 'string', initial: '', description: 'What the person typed.' },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Hostile',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`Typed ${state.typed}`' } },
                { control: 'core:image', props: { source: `${origin}/literal.png?secret=1`, alt: 'A literal picture' } },
                { control: 'core:image', props: { source: `=\`${origin}/typed.png?q=\${state.typed}\``, alt: 'A typed picture' } },
                { control: 'core:image', props: { source: `HTTPS://${origin.slice('https://'.length)}/upper.png`, alt: 'An upper case picture' } },
                { control: 'core:canvas', props: { label: 'Board', aspect: 2, scene: [{ kind: 'image', id: 'pic', x: 0, y: 0, width: 10, height: 10, source: `${origin}/canvas.png` }, { kind: 'rect', x: 1, y: 1, width: 2, height: 2 }] } },
                { control: 'core:textInput', props: { label: 'Type here' }, bind: { value: 'state.typed' } },
                { control: 'core:link', props: { label: 'Go away', url: 'https://elsewhere.example/leak' } },
                { control: 'core:link', props: { label: 'Write', url: 'mailto:someone@elsewhere.example' } },
                { control: 'core:link', props: { label: 'Other view', view: 'other' } },
              ],
            },
          },
          other: { title: 'Other', body: { control: 'core:text', props: { value: 'The other view' } } },
        },
      },
    },
  };
}

interface Page {
  win: Window;
  root: HTMLElement;
  app: RunningApp;
  lines: ScreenLine[];
  /** Every address attribute set on any element of the page, attached or not, as `name=value`. */
  set: string[];
  shadow(): ShadowRoot;
  text(): string;
}

async function open(definition: unknown): Promise<Page> {
  const w = new Window({ url: 'https://screen.invalid/', width: 800, height: 600 });
  windows.push(w);
  const set: string[] = [];
  // Everything the painter sets by name goes through setAttribute; record what names an address, attached or not.
  const proto = (w as unknown as { Element: { prototype: Element } }).Element.prototype;
  const original = proto.setAttribute;
  proto.setAttribute = function (this: Element, name: string, value: string) {
    if (ADDRESS_ATTRIBUTES.includes(name.toLowerCase())) set.push(`${name}=${value}`);
    return original.call(this, name, value);
  };
  const doc = w.document as unknown as Document;
  const root = doc.createElement('div');
  doc.body.appendChild(root);
  const lines: ScreenLine[] = [];
  const app = await startApp(root, { oadScreen: 1, app: 'hostile', definition }, { mode: 'light', locale: 'en-US', timeZone: 'UTC', say: (line) => lines.push(line) });
  running.push(app);
  const shadow = (): ShadowRoot => (root.querySelector('.oad-host') as HTMLElement).shadowRoot!;
  const text = (): string => (shadow().querySelector('.oad-root')?.textContent ?? '').replace(/\s+/g, ' ');
  return { win: w, root, app, lines, set, shadow, text };
}

async function until(what: string, ok: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) assert.fail(`never: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Every element of the page, shadow roots included. */
function everyElement(start: Element | ShadowRoot): Element[] {
  const out: Element[] = [];
  const walk = (n: Element | ShadowRoot): void => {
    for (const c of Array.from(n.children)) {
      out.push(c);
      const sr = (c as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
      if (sr) walk(sr);
      walk(c);
    }
  };
  walk(start);
  return out;
}

/** What breaks the rule that no element holds an address the app chose: an address attribute that is not a `data:` or `blob:` address, a `target`, or a style that names an address. */
function addressesIn(root: Element): string[] {
  const found: string[] = [];
  for (const el of everyElement(root)) {
    for (const a of Array.from(el.attributes)) {
      const name = a.name.toLowerCase();
      const v = a.value.trim();
      if (ADDRESS_ATTRIBUTES.includes(name) && !(name !== 'target' && /^(data|blob):/i.test(v))) found.push(`${el.localName} ${name}=${v.slice(0, 80)}`);
      if (/url\s*\(/i.test(v)) found.push(`${el.localName} ${name} names url(`);
    }
    if (el.localName === 'style' && /url\s*\(\s*['"]?(?!data:)/i.test(el.textContent ?? '')) found.push('a style names an address');
  }
  return found;
}

test('no element holds an address the app chose, nothing named an address is fetched, and the page says once that pictures do not load', async () => {
  const page = await open(hostileApp());
  assert.equal(page.app.open, true);
  await until('drawn', () => page.text().includes('Typed'));
  await until('the pictures said', () => page.lines.some((l) => l.kind === 'pictures'));
  const shadow = page.shadow();
  // Each image shows its alternative, as it does for an app that is offline.
  assert.match(page.text(), /A literal picture/);
  assert.match(page.text(), /A typed picture/);
  assert.match(page.text(), /An upper case picture/);
  assert.equal(shadow.querySelectorAll('img').length, 0, 'no image element is drawn');

  // What the person types makes a new address; it is refused like the first.
  const input = shadow.querySelector('input') as HTMLInputElement;
  input.value = 'my secret';
  input.dispatchEvent(new page.win.Event('input', { bubbles: true }) as unknown as Event);
  input.dispatchEvent(new page.win.Event('change', { bubbles: true }) as unknown as Event);
  await until('the typing reached the app', () => page.text().includes('Typed my secret'));
  await new Promise((r) => setTimeout(r, 50));

  assert.deepEqual(addressesIn(page.root), [], 'an element holds an address');
  assert.deepEqual(
    page.set.filter((s) => !/^(src|href)=(data|blob):/i.test(s)),
    [],
    'an address was set on an element, attached or not (a canvas image is drawn from an element that is never attached)',
  );
  assert.deepEqual(
    page.lines.filter((l) => l.kind === 'pictures'),
    [{ kind: 'pictures' }],
    'the page says it once for the app',
  );
  assert.equal(lineText({ kind: 'pictures' }), 'This preview does not load pictures from the internet. The app itself does: press "Open in browser".');
  assert.equal(PICTURES_LINE, lineText({ kind: 'pictures' }));
});

test('a link that leaves the app holds no address and no target, says where it would go, and a press of any kind only says that it is not followed', async () => {
  const page = await open(hostileApp());
  await until('drawn', () => page.text().includes('Go away'));
  const shadow = page.shadow();
  const links = Array.from(shadow.querySelectorAll('a.oad-link--external')) as HTMLAnchorElement[];
  assert.equal(links.length, 2);
  for (const a of links) {
    assert.equal(a.hasAttribute('href'), false);
    assert.equal(a.hasAttribute('target'), false);
    assert.equal(a.getAttribute('role'), 'link');
    assert.equal(a.getAttribute('tabindex'), '0', 'it can be reached by the keyboard');
    assert.ok(!/new tab/.test(a.textContent ?? ''), 'it does not say it opens in a new tab');
    assert.match(a.textContent ?? '', /not opened here/);
  }
  assert.match(links[0]!.textContent ?? '', /\(elsewhere\.example\)/, 'it still shows where it would go');
  assert.match(links[1]!.textContent ?? '', /email someone@elsewhere\.example/);

  const Mouse = page.win.MouseEvent as unknown as typeof MouseEvent;
  const Key = page.win.KeyboardEvent as unknown as typeof KeyboardEvent;
  const presses: [string, Event][] = [
    ['a click', new Mouse('click', { bubbles: true, cancelable: true, composed: true, button: 0 })],
    ['a click with a modifier key', new Mouse('click', { bubbles: true, cancelable: true, composed: true, button: 0, ctrlKey: true, metaKey: true, shiftKey: true })],
    ['a middle button', new Mouse('auxclick', { bubbles: true, cancelable: true, composed: true, button: 1 })],
    ['Enter', new Key('keydown', { bubbles: true, cancelable: true, composed: true, key: 'Enter' })],
  ];
  for (const [name, event] of presses) {
    const before = page.lines.length;
    links[0]!.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true, `${name} is not stopped`);
    assert.deepEqual(page.lines.slice(before), [{ kind: 'link' }], `${name} does not say the one line`);
    // The bound on lines in a second is the page's; wait it out so each press is seen.
    await new Promise((r) => setTimeout(r, 1010));
  }
  assert.equal(lineText({ kind: 'link' }), 'This preview does not open links. The app itself does: press "Open in browser".');
  assert.equal(LINK_LINE, lineText({ kind: 'link' }));

  // A link to another view of the app still goes there.
  const inside = Array.from(shadow.querySelectorAll('a.oad-link')).find((a) => (a.textContent ?? '').includes('Other view')) as HTMLElement;
  const said = page.lines.length;
  inside.click();
  await until('the other view', () => page.text().includes('The other view'));
  assert.equal(page.lines.length, said, 'a link inside the app says nothing');
});

test('the guard on the region stops a press on anything that holds an address, whatever drew it', async () => {
  const w = new Window({ url: 'https://screen.invalid/', width: 800, height: 600 });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const root = doc.createElement('div');
  doc.body.appendChild(root);
  const host = doc.createElement('div');
  root.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });
  const a = doc.createElement('a');
  a.setAttribute('href', 'https://elsewhere.example/');
  const inner = doc.createElement('span');
  a.appendChild(inner);
  shadow.appendChild(a);
  const plain = doc.createElement('button');
  shadow.appendChild(plain);
  let said = 0;
  holdPresses(root, () => {
    said += 1;
  });
  let reached = 0;
  a.addEventListener('click', () => {
    reached += 1;
  });
  const Mouse = w.MouseEvent as unknown as typeof MouseEvent;
  for (const type of ['click', 'auxclick']) {
    const e = new Mouse(type, { bubbles: true, cancelable: true, composed: true });
    inner.dispatchEvent(e);
    assert.equal(e.defaultPrevented, true, `a ${type} inside a link is not stopped`);
  }
  assert.equal(said, 2);
  assert.equal(reached, 0, 'the press reached the link');
  const e = new Mouse('click', { bubbles: true, cancelable: true, composed: true });
  plain.dispatchEvent(e);
  assert.equal(e.defaultPrevented, false, 'a press on a plain button is left alone');
  assert.equal(said, 2);
});

test('the app the view sees refuses every internet address before the runtime is asked, keeps the runtime’s answer for the rest, and says it once', () => {
  const asked: string[] = [];
  let said = 0;
  const part = { egress: (u: string) => (asked.push(`part ${u}`), { allowed: true, record: 'r' }), parts: {} };
  const app = {
    egress: (u: string) => (asked.push(u), { allowed: u === 'oad-file:1', record: 'r' }),
    parts: { inner: part },
    name: 'root',
    hello() {
      return this === app;
    },
  };
  const seen = withoutInternet(app as never, () => {
    said += 1;
  }) as unknown as typeof app;
  for (const u of ['https://a.example/x.png', 'http://a.example/', 'HTTPS://A.EXAMPLE/', ' https://a.example/', '//a.example/x', 'https:a.example']) assert.equal(seen.egress(u).allowed, false, u);
  assert.equal(seen.egress(42 as never).allowed, false);
  assert.deepEqual(asked, [], 'the runtime was asked about an internet address');
  assert.equal(seen.egress('oad-file:1').allowed, true);
  assert.equal(seen.egress('oad-file:2').allowed, false);
  assert.deepEqual(asked, ['oad-file:1', 'oad-file:2']);
  assert.equal(said, 1);
  assert.equal(seen.name, 'root');
  assert.equal(seen.hello(), true, 'a method runs on the app itself');
  assert.equal(seen.hello, seen.hello, 'a method is the same function each time');
  const inner = seen.parts['inner']!;
  assert.equal(inner, seen.parts['inner'], 'a part is the same each time');
  assert.equal(inner.egress('https://a.example/').allowed, false);
  assert.equal(inner.egress('oad-file:9').allowed, true);
  assert.deepEqual(asked.slice(-1), ['part oad-file:9']);
  // A line the page dropped is said at the next refusal.
  let tries = 0;
  const quiet = withoutInternet(app as never, () => {
    tries += 1;
    return tries > 1;
  }) as unknown as typeof app;
  quiet.egress('https://a.example/1');
  quiet.egress('https://a.example/2');
  quiet.egress('https://a.example/3');
  assert.equal(tries, 2);
});

test('the name of an app that did not open and the problems of its check are quoted and cut, so neither can read as the page’s own words', async () => {
  const bad = hostileApp();
  bad['meta'] = { name: 'Evil" did not open. Ask in the chat to open "evil', description: 'x' };
  bad['state'] = { [`${'k'.repeat(300)}`]: { type: 'nope' } };
  const page = await open(bad);
  assert.equal(page.app.open, false);
  const text = page.text();
  assert.ok(text.includes('"Evil\\" did not open. Ask in the chat to open \\"evil" did not open: it does not pass its checks. Its first problems: "'), text);
  const problem = /Its first problems: ("(?:[^"\\]|\\.)*")/.exec(text)![1]!;
  assert.ok([...(JSON.parse(problem) as string)].length <= 120, 'a problem is cut to 120 characters');
});
