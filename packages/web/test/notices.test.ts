/**
 * The app's notifications as the shell shows them: the notice and its
 * parts, the app's words cleaned, cut and shown as text, three at once and
 * the line for more, leaving by itself and staying under the pointer,
 * `Open` and dismissing, the list in App info, and the browser's own
 * notifications where the page can use them.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { MAX_NOTICES, NOTIFICATION_WORDS, createHostRoot, createNotices, createShell, pageBrowserNotifications } from '../src/index.ts';
import type { BrowserNotifications, HostRoot, NoticeEntry, NoticeOptions, Notices, NotificationSource } from '../src/index.ts';
import { settle } from './paint-helpers.ts';

type PageWindow = Parameters<typeof pageBrowserNotifications>[0];

const windows: Window[] = [];
after(async () => {
  for (const w of windows) await w.happyDOM.close();
});

function win(): { w: Window; doc: Document; box: HTMLElement } {
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const box = doc.createElement('div');
  doc.body.appendChild(box);
  return { w, doc, box };
}

/** A clock moved by hand: timers fire as it moves. */
function handClock(): { now: () => number; setTimer: NonNullable<NoticeOptions['setTimer']>; clearTimer: NonNullable<NoticeOptions['clearTimer']>; move(ms: number): void; pending(): number } {
  let t = 0;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => t,
    setTimer: (fn, ms) => {
      const id = next++;
      timers.set(id, { at: t + ms, fn });
      return id;
    },
    clearTimer: (h) => {
      timers.delete(h as number);
    },
    move(ms) {
      const end = t + ms;
      for (;;) {
        let first: [number, { at: number; fn: () => void }] | undefined;
        for (const e of timers) if (e[1].at <= end && (first === undefined || e[1].at < first[1].at)) first = e;
        if (first === undefined) break;
        timers.delete(first[0]);
        t = first[1].at;
        first[1].fn();
      }
      t = end;
    },
    pending: () => timers.size,
  };
}

/** What the notices told the host. */
function standInSource(): NotificationSource & { calls: string[]; items: NoticeEntry[] } {
  const calls: string[] = [];
  const src = {
    calls,
    items: [] as NoticeEntry[],
    list: async () => ({ items: src.items, unseen: src.items.filter((n) => n.new !== false).length }),
    open: async (id: string) => {
      calls.push(`open ${id}`);
      return true;
    },
    dismiss: (id: string) => {
      calls.push(`dismiss ${id}`);
    },
    seen: (ids: string[]) => {
      calls.push(`seen ${ids.join(',')}`);
    },
    clear: async () => {
      calls.push('clear');
      src.items = [];
      return true;
    },
  };
  return src;
}

function entry(id: string, extra: Partial<NoticeEntry> = {}): NoticeEntry {
  return { id, at: new Date().toISOString(), title: `Title ${id}`, body: `Body of ${id}.`, opens: true, agent: null, new: true, ...extra };
}

function setup(options: Partial<NoticeOptions> = {}): { root: HostRoot; notices: Notices; clock: ReturnType<typeof handClock>; source: ReturnType<typeof standInSource>; lists: number[]; hidden: { value: boolean }; doc: Document } {
  const { doc, box } = win();
  const root = createHostRoot(box, { mode: 'light' });
  const clock = handClock();
  const source = standInSource();
  const lists: number[] = [];
  const hidden = { value: false };
  const notices = createNotices(root, { source, identity: () => ({ name: 'Reminders', icon: 'notification' }), openList: () => lists.push(1), now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, hidden: () => hidden.value, browser: null, ...options });
  return { root, notices, clock, source, lists, hidden, doc };
}

const toasts = (root: HostRoot): HTMLElement[] => Array.from(root.layer.querySelectorAll('.oad-toast')) as HTMLElement[];

test('a notice shows the app as the sender, the title, the beginning of the body, the time, Open and a way to dismiss it, in the host layer', () => {
  const { root, notices, doc } = setup();
  const before = doc.activeElement;
  notices.add([entry('a', { title: 'Pay the rent', body: 'It is due on Friday.' })]);
  const [n] = toasts(root);
  assert.ok(n !== undefined && root.layer.contains(n) && !root.app.contains(n), 'drawn in the host layer, where the app cannot draw');
  assert.equal(n.querySelector('.oad-toast-app')?.textContent, 'Reminders');
  assert.ok(n.querySelector('.oad-toast-icon svg') !== null, "the app's icon");
  assert.equal(n.querySelector('.oad-toast-title')?.textContent, 'Pay the rent');
  assert.equal(n.querySelector('.oad-toast-body')?.textContent, 'It is due on Friday.');
  assert.ok(n.querySelector('time.oad-toast-time')?.getAttribute('datetime'));
  assert.equal(n.querySelector('[data-action="open"]')?.textContent, NOTIFICATION_WORDS.open);
  assert.equal(n.querySelector('[data-action="dismiss"]')?.getAttribute('aria-label'), NOTIFICATION_WORDS.dismiss);
  assert.equal(n.querySelector('.oad-toast-words')?.getAttribute('data-source'), 'app', "the app's words are set apart");
  const live = root.layer.querySelector('[aria-live="polite"]');
  assert.equal(live?.textContent, NOTIFICATION_WORDS.announce('Reminders', 'Pay the rent'), 'announced politely');
  assert.equal(doc.activeElement, before, 'it never takes the focus');
  // One that names no view has no Open.
  notices.add([entry('b', { opens: false })]);
  assert.equal(toasts(root)[0]!.querySelector('[data-action="open"]'), null);
});

test("the app's words are cleaned and cut, and markup and addresses are shown as text, never as markup or a link", () => {
  const { root, notices } = setup();
  const long = 'word '.repeat(80);
  notices.add([entry('a', { title: `Hi\u202e there\u0007 <img src=x onerror=alert(1)> ${long}`, body: `<a href="https://example.com/x">click</a> https://example.com/pay\n\nsecond line ${long}` })]);
  const n = toasts(root)[0]!;
  const title = n.querySelector('.oad-toast-title')!.textContent!;
  const body = n.querySelector('.oad-toast-body')!.textContent!;
  assert.equal(title.includes('\u202e'), false, 'a direction override is removed');
  assert.equal(title.includes('\u0007'), false);
  assert.ok(title.includes('<img src=x onerror=alert(1)>'), 'markup is shown as text');
  assert.ok(Array.from(title).length <= 120 && title.endsWith('…'), 'the title is cut');
  assert.ok(Array.from(body).length <= 180 && body.endsWith('…'), 'the body is cut to its beginning');
  assert.ok(body.startsWith('<a href="https://example.com/x">click</a> https://example.com/pay second line'), 'on one line, as text');
  assert.equal(n.querySelector('img'), null);
  assert.equal(n.querySelector('a'), null, 'an address is never a link');
});

test('a notification sent for someone else, or by an agent, says so in the host\'s words', () => {
  const { root, notices } = setup();
  notices.add([entry('a', { agent: { id: 'helper', name: 'Helper' } })]);
  assert.equal(toasts(root)[0]!.querySelector('[data-note="agent"]')?.textContent, 'An agent acting for you started this: Helper.');
  notices.add([entry('b', { from: 'Sam Ortiz', agent: { id: 'helper' } })]);
  const n = toasts(root)[0]!;
  assert.equal(n.querySelector('[data-note="from"]')?.textContent, 'Sent by Sam Ortiz');
  assert.equal(n.querySelector('[data-note="agent"]')?.textContent, 'An agent acting for Sam Ortiz started this: helper.');
});

test('at most three show at once, the newest on top, and one line says how many more and opens the list', () => {
  const { root, notices, lists } = setup();
  notices.add([entry('1')]);
  notices.add([entry('5'), entry('4'), entry('3'), entry('2')]);
  assert.equal(toasts(root).length, MAX_NOTICES);
  assert.deepEqual(notices.shown(), ['5', '4', '3']);
  const more = root.layer.querySelector('.oad-toasts-more') as HTMLButtonElement;
  assert.equal(more.hidden, false);
  assert.equal(more.textContent, NOTIFICATION_WORDS.more(2));
  // The host said there are more it did not send.
  notices.add([], 7);
  assert.equal(more.textContent, NOTIFICATION_WORDS.more(9));
  more.click();
  assert.equal(lists.length, 1);
  // Taken down: the line goes with the last notice.
  notices.clear();
  assert.equal(toasts(root).length, 0);
  assert.equal(more.hidden, true);
});

test('a notice leaves by itself after ten seconds in view and counts as seen; under the pointer or the focus it stays; while the page is hidden it waits and is not seen', () => {
  const { root, notices, clock, source, hidden } = setup();
  notices.add([entry('a')]);
  clock.move(9_000);
  assert.equal(toasts(root).length, 1);
  clock.move(1_000);
  assert.equal(toasts(root).length, 0);
  assert.deepEqual(source.calls, ['seen a']);

  notices.add([entry('b')]);
  const n = toasts(root)[0]!;
  const PE = (root.document.defaultView as unknown as { PointerEvent: typeof PointerEvent; Event: typeof Event }).Event;
  n.dispatchEvent(new PE('pointerenter'));
  clock.move(60_000);
  assert.equal(toasts(root).length, 1, 'stays while the pointer is on it');
  n.dispatchEvent(new PE('pointerleave'));
  clock.move(9_000);
  assert.equal(toasts(root).length, 1, 'its time starts again in full');
  clock.move(1_000);
  assert.equal(toasts(root).length, 0);

  notices.add([entry('c')]);
  const c = toasts(root)[0]!;
  c.dispatchEvent(new PE('focusin'));
  clock.move(30_000);
  assert.equal(toasts(root).length, 1, 'stays while the focus is in it');
  c.dispatchEvent(new PE('focusout'));
  clock.move(10_000);
  assert.equal(toasts(root).length, 0);

  // Hidden: it waits, and only time in view counts.
  source.calls.length = 0;
  hidden.value = true;
  notices.add([entry('d')]);
  clock.move(60_000);
  assert.equal(toasts(root).length, 1, 'waits while the page is hidden');
  assert.deepEqual(source.calls, []);
  hidden.value = false;
  root.document.dispatchEvent(new PE('visibilitychange'));
  clock.move(5_000);
  hidden.value = true;
  root.document.dispatchEvent(new PE('visibilitychange'));
  clock.move(60_000);
  hidden.value = false;
  root.document.dispatchEvent(new PE('visibilitychange'));
  clock.move(9_000);
  assert.equal(toasts(root).length, 1, 'hidden part of the time: its ten seconds start again');
  clock.move(1_000);
  assert.deepEqual(source.calls, ['seen d']);
});

test('a notice waits under a host dialog and never covers it', async () => {
  const { root, notices, clock, source } = setup();
  notices.add([entry('a')]);
  const handle = root.openDialog<null>({ dismissValue: null, build: (control) => {
    const h = root.document.createElement('h2');
    h.id = 'd-title';
    h.textContent = 'A host dialog';
    h.tabIndex = -1;
    void control;
    return { content: h, labelledBy: 'd-title', initialFocus: h };
  } });
  await settle();
  assert.ok(root.layer.hasAttribute('data-active'));
  clock.move(60_000);
  assert.equal(toasts(root).length, 1, 'its time waits while the dialog is open');
  assert.deepEqual(source.calls, []);
  handle.dismiss();
  await settle();
  clock.move(10_000);
  assert.deepEqual(source.calls, ['seen a']);
});

test('Open asks the host to show the view and takes the notice down; dismissing tells the host it was seen', async () => {
  const { root, notices, source } = setup();
  notices.add([entry('a'), entry('b')]);
  (toasts(root).find((n) => n.getAttribute('data-id') === 'a')!.querySelector('[data-action="open"]') as HTMLButtonElement).click();
  (toasts(root).find((n) => n.getAttribute('data-id') === 'b')!.querySelector('[data-action="dismiss"]') as HTMLButtonElement).click();
  await settle();
  assert.deepEqual(source.calls, ['open a', 'dismiss b']);
  assert.equal(toasts(root).length, 0);
  // Seen on another page: taken down here too.
  notices.add([entry('c'), entry('d')]);
  notices.drop(['c']);
  assert.deepEqual(notices.shown(), ['d']);
});

test('App info lists the notifications newest first, says which are new, opens and clears them, and counts them seen once the part is in view', async () => {
  const { box } = win();
  const source = standInSource();
  source.items = [entry('2', { title: 'Second', new: true }), entry('1', { title: 'First <b>x</b>', new: false, opens: false })];
  const shell = createShell(box, { app: { name: 'Reminders', icon: 'notification' }, notifications: source, activationDelayMs: 0 });
  shell.openInfo('what');
  await settle(20);
  const part = (): HTMLElement => shell.root.layer.querySelector('.oad-info-panel[data-part="notifications"]') as HTMLElement;
  assert.ok(shell.root.layer.querySelector('[role="tab"][data-part="notifications"]'), 'the part is offered');
  assert.deepEqual(source.calls, [], 'listed in a part not in view: not seen yet');
  (shell.root.layer.querySelector('[role="tab"][data-part="notifications"]') as HTMLButtonElement).click();
  await settle(20);
  const rows = Array.from(part().querySelectorAll('.oad-info-notification'));
  assert.deepEqual(rows.map((r) => r.querySelector('.oad-toast-title')?.textContent), ['Second', 'First <b>x</b>']);
  assert.deepEqual(rows.map((r) => r.querySelector('[data-note="new"]') !== null), [true, false]);
  assert.deepEqual(rows.map((r) => r.querySelector('[data-action="open"]') !== null), [true, false]);
  assert.equal(part().querySelector('b'), null);
  assert.deepEqual(source.calls, ['seen 2']);
  (part().querySelector('[data-action="clear-notifications"]') as HTMLButtonElement).click();
  await settle(20);
  assert.ok((source.calls as string[]).includes('clear'));
  assert.equal(part().textContent?.includes(NOTIFICATION_WORDS.none), true);
  shell.dispose();
});

test('Open in the list closes App info and asks the host to show the view', async () => {
  const { box } = win();
  const source = standInSource();
  source.items = [entry('9')];
  const shell = createShell(box, { app: { name: 'Reminders', icon: null }, notifications: source, activationDelayMs: 0 });
  shell.openInfo('notifications');
  await settle(20);
  (shell.root.layer.querySelector('.oad-info-panel[data-part="notifications"] [data-action="open"]') as HTMLButtonElement).click();
  await settle(20);
  assert.ok(source.calls.includes('open 9'));
  assert.equal(shell.root.layer.querySelector('.oad-info-dialog'), null, 'App info closed');
  shell.dispose();
});

test('the shell: the line for more opens the Notifications part; without a source App info has no such part', async () => {
  const { box } = win();
  const source = standInSource();
  const shell = createShell(box, { app: { name: 'Reminders', icon: null }, notifications: source, activationDelayMs: 0 });
  shell.notices.add([entry('1'), entry('2'), entry('3'), entry('4')]);
  (shell.root.layer.querySelector('.oad-toasts-more') as HTMLButtonElement).click();
  await settle(20);
  assert.equal(shell.root.layer.querySelector('.oad-info-dialog')?.getAttribute('data-part'), 'notifications');
  shell.dispose();
  const other = win();
  const plain = createShell(other.box, { app: { name: 'Reminders', icon: null }, activationDelayMs: 0 });
  plain.openInfo();
  await settle(20);
  assert.equal(plain.root.layer.querySelector('[role="tab"][data-part="notifications"]'), null);
  plain.dispose();
});

/** The browser's own notifications, played by a stand-in. */
function standInBrowser(permission = 'default'): BrowserNotifications & { shown: [string, string][]; asked: number; state: string; press(): void } {
  const b = {
    shown: [] as [string, string][],
    asked: 0,
    state: permission,
    pressed: [] as (() => void)[],
    permission: () => b.state,
    request: async () => {
      b.asked++;
      b.state = 'granted';
      return b.state;
    },
    show: (title: string, body: string, pressed: () => void) => {
      b.shown.push([title, body]);
      b.pressed.push(pressed);
    },
    press: () => b.pressed.at(-1)?.(),
  };
  return b;
}

test('the control that asks the browser shows only where it can work, and only its press asks', async () => {
  // happy-dom's page is not on a connection treated as secure: the page's own interface is not offered.
  const { w } = win();
  assert.equal(pageBrowserNotifications(w as unknown as PageWindow), null);
  const fake = { isSecureContext: true, focus: () => undefined, Notification: Object.assign(function N() {}, { permission: 'default', requestPermission: async () => 'granted' }) };
  assert.notEqual(pageBrowserNotifications(fake as unknown as PageWindow), null);
  assert.equal(pageBrowserNotifications({ ...fake, isSecureContext: false } as unknown as PageWindow), null, 'not on a secure connection');
  assert.equal(pageBrowserNotifications({ ...fake, Notification: undefined } as unknown as PageWindow), null, 'no such interface');

  const source = standInSource();
  const draw = async (browser: BrowserNotifications | null): Promise<HTMLElement> => {
    const { box } = win();
    const root = createHostRoot(box, { mode: 'light' });
    const notices = createNotices(root, { source, identity: () => ({ name: 'R', icon: null }), openList: () => undefined, browser });
    const { notificationsPart, elements } = await import('../src/index.ts').then(async (m) => ({ notificationsPart: m.notificationsPart, elements: m.elements }));
    const part = notificationsPart(elements(root.document), { source, browser: notices.browser, appName: () => ({ name: 'R', icon: null }), close: () => undefined });
    root.layer.append(part.content);
    await part.ready;
    return part.content;
  };
  assert.equal((await draw(null)).querySelector('[data-action="background-notifications"]'), null);
  const b = standInBrowser();
  const content = await draw(b);
  const button = content.querySelector('[data-action="background-notifications"]') as HTMLButtonElement;
  assert.equal(button.textContent, NOTIFICATION_WORDS.background);
  assert.equal(b.asked, 0, 'never asked by itself');
  button.click();
  await settle(20);
  assert.equal(b.asked, 1);
  assert.equal(content.querySelector('[data-note="background-on"]')?.textContent, NOTIFICATION_WORDS.backgroundOn);
  assert.ok((await draw(standInBrowser('denied'))).querySelector('[data-note="background-blocked"]'));
});

test('while the page is hidden and the browser allows it, the browser shows one at most every ten seconds, the rest folded into one that says how many', () => {
  const b = standInBrowser('granted');
  const { notices, clock, hidden } = setup({ browser: b });
  notices.add([entry('a', { title: 'Visible', body: 'Shown in the page.' })]);
  assert.deepEqual(b.shown, [], 'not while the page is in front');
  hidden.value = true;
  notices.add([entry('b', { title: 'Pay the rent', body: 'It is due on Friday.' })]);
  assert.deepEqual(b.shown, [['Reminders', 'Pay the rent\nIt is due on Friday.']]);
  clock.move(1_000);
  notices.add([entry('c')]);
  notices.add([entry('d')]);
  notices.add([entry('e')]);
  assert.equal(b.shown.length, 1);
  clock.move(9_000);
  assert.deepEqual(b.shown.at(-1), ['Reminders', NOTIFICATION_WORDS.folded(3)]);
  assert.equal(b.shown.length, 2);
  // Not granted: none.
  const off = standInBrowser('default');
  const second = setup({ browser: off });
  second.hidden.value = true;
  second.notices.add([entry('x')]);
  assert.deepEqual(off.shown, []);
});
