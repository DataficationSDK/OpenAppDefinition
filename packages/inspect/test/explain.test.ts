import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Definition } from '@openappdefinition/core';
import { agentManifest, egressOrigins, explain, reachableOrigins, renderExplanation } from '../src/index.ts';
import type { Explanation, Line, Segment } from '../src/index.ts';
import { goldenSubjects, linkDefinition, linkWith, readDefinition, repo } from './load.ts';

const kitchenSink = join(repo, 'conformance/0.2/semantic/valid/kitchen-sink.oad.json');
const tripSavings = join(repo, 'examples/trip-savings/trip-savings.oad.json');

function segments(explanation: Explanation): Segment[] {
  const out: Segment[] = [...explanation.name];
  const lines = (ls: Line[]): void => {
    for (const l of ls) {
      out.push(...l.text);
      if (l.children !== undefined) lines(l.children);
    }
  };
  lines(explanation.summary);
  for (const s of explanation.sections) {
    lines(s.intro);
    for (const e of s.entries) {
      out.push(...e.title, ...(e.description ?? []));
      lines(e.lines);
    }
  }
  return out;
}

test('the explanation has its sections in a fixed order', async () => {
  const explanation = explain(await linkDefinition(readDefinition(kitchenSink)));
  assert.deepEqual(explanation.sections.map((s) => s.id), ['state', 'actions', 'rules', 'flows', 'capabilities', 'permissions', 'code', 'surfaces', 'parts', 'network', 'roles']);
  assert.ok(explanation.summary.length > 5);
});

test('every entry carries a pointer that exists in the definition', async () => {
  const def = readDefinition(kitchenSink);
  const explanation = explain(await linkDefinition(def));
  const resolve = (pointer: string): unknown => {
    let cur: unknown = def;
    for (const token of pointer.split('/').slice(1).map((t) => t.replace(/~1/g, '/').replace(/~0/g, '~'))) {
      if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, token)) return undefined;
      cur = (cur as Record<string, unknown>)[token];
    }
    return cur;
  };
  for (const section of explanation.sections) {
    for (const entry of section.entries) {
      assert.notEqual(resolve(entry.pointer), undefined, `${section.id}: ${entry.pointer}`);
      const check = (ls: Line[]): void => {
        for (const l of ls) {
          if (l.pointer !== undefined && l.pointer !== '' && l.topic !== 'agent') assert.notEqual(resolve(l.pointer), undefined, `${entry.pointer}: ${l.pointer}`);
          if (l.children !== undefined) check(l.children);
        }
      };
      check(entry.lines);
    }
  }
});

test('author text is kept verbatim and marked as the author’s', async () => {
  const def = readDefinition(tripSavings) as unknown as Record<string, any>;
  const explanation = explain(await linkDefinition(def as unknown as Definition));
  const authored = segments(explanation).filter((s) => s.type === 'author').map((s) => s.text);
  assert.ok(authored.includes(def['meta']['description']));
  assert.ok(authored.includes(def['grants']['readSavingsDeposits']['reason']));
  assert.ok(authored.includes(def['actions']['setGoal']['description']));
  assert.ok(authored.includes(def['state']['goal']['description']));
  const generated = segments(explanation).filter((s) => s.type === 'text').map((s) => s.text).join(' ');
  assert.ok(!generated.includes(def['grants']['readSavingsDeposits']['reason']), 'a reason leaked into generated text');
});

test('identical definitions give byte-identical output, however often they are explained', async () => {
  for (const subject of await goldenSubjects()) {
    const a = await linkDefinition(readDefinition(subject.path));
    const b = await linkDefinition(JSON.parse(JSON.stringify(readDefinition(subject.path))) as Definition);
    assert.equal(renderExplanation(explain(a), 'text'), renderExplanation(explain(b), 'text'), subject.name);
    assert.equal(renderExplanation(explain(a), 'markdown'), renderExplanation(explain(b), 'markdown'), subject.name);
    assert.equal(JSON.stringify(agentManifest(a)), JSON.stringify(agentManifest(b)), subject.name);
    assert.equal(JSON.stringify(explain(a)), JSON.stringify(explain(b)), subject.name);
  }
});

test('output does not depend on locale, time zone or the clock', () => {
  const index = pathToFileURL(join(repo, 'packages/inspect/src/index.ts')).href;
  const load = pathToFileURL(join(repo, 'packages/inspect/test/load.ts')).href;
  const script = `
    const { explain, renderExplanation, agentManifest } = await import(${JSON.stringify(index)});
    const { linkDefinition, readDefinition } = await import(${JSON.stringify(load)});
    const linked = await linkDefinition(readDefinition(${JSON.stringify(tripSavings)}));
    process.stdout.write(renderExplanation(explain(linked), 'markdown') + JSON.stringify(agentManifest(linked)));
  `;
  const run = (env: Record<string, string>): string =>
    execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: join(repo, 'packages/inspect'), env: { ...process.env, ...env }, encoding: 'utf8' });
  const a = run({ LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', TZ: 'UTC' });
  const b = run({ LANG: 'tr_TR.UTF-8', LC_ALL: 'tr_TR.UTF-8', TZ: 'Pacific/Kiritimati' });
  assert.equal(a, b);
});

test('the summary answers what the app does on its own, what it can reach, and what it can send', async () => {
  const text = renderExplanation(explain(await linkDefinition(readDefinition(kitchenSink))), 'text');
  assert.match(text, /On its own: it follows 9 rules/);
  assert.match(text, /It asks for permission to keep running while nobody has it open/);
  assert.match(text, /It can act outside the app \(send, pay or publish\) through: alerts \(send\)/);
  assert.match(text, /Web origins: it reads or loads content from “https:\/\/images\.example\.com”, and each of those requests carries its path, query and headers there\./);
  assert.match(text, /It names 1 role: manager/);
});

test('a part’s permission requests are attributed and show the parent’s narrowing', async () => {
  const text = renderExplanation(explain(await linkDefinition(readDefinition(kitchenSink))), 'text');
  assert.match(text, /Send alerts \(for the included app budget\)/);
  assert.match(text, /Requested by the included app budget/);
  assert.match(text, /Limited to at most 5 times a day, narrowed by the app that includes it \(the included app asked for at most 10 times a day\)/);
  assert.match(text, /The app that includes it adds a condition: only when the size of the text in the request is less than 200/);
  assert.match(text, /This app declines it/);
});

test('markdown and text render the same structure', async () => {
  const explanation = explain(await linkDefinition(readDefinition(tripSavings)));
  const md = renderExplanation(explanation, 'markdown');
  assert.match(md, /^# App: “Trip savings”/);
  assert.match(md, /\n## What it holds \(23\)\n/);
  const withPointers = renderExplanation(explanation, 'text', { pointers: true });
  assert.match(withPointers, /\[\/state\/goal\]/);
});

test('a definition that is not well formed is explained as far as possible without throwing', async () => {
  const broken = { oad: '0.2', id: 'com.example.broken', version: '1.0.0', meta: { name: 'Broken', description: 'x' }, state: { a: 5, b: { type: 'number', derive: '1 +' } }, actions: { go: { steps: 'nope' } }, rules: { r: { when: 7 } }, grants: { g: { capability: 'nothing', scopes: 'x' } } };
  const explanation = explain(await linkDefinition(broken as unknown as Definition));
  const text = renderExplanation(explanation, 'text');
  assert.match(text, /an expression that cannot be read: `1 \+`/);
  assert.ok(text.length > 0);
});

/** A definition with the constructs of version 0.2, on the core catalog. */
function modern(): Record<string, any> {
  return {
    oad: '0.2',
    id: 'com.example.modern',
    version: '1.0.0',
    meta: { name: 'Modern', description: 'Uses what is new.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    capabilities: {
      files: { contract: 'core:files', description: 'Your files.', required: false },
      place: { contract: 'core:location', description: 'Where you are.', required: false },
      people: { contract: 'core:directory', description: 'Your organization.' },
      tickets: { contract: 'core:records', description: 'Tickets.' },
    },
    grants: {
      pickFiles: { capability: 'files', scopes: ['files.pick', 'files.read'], reason: 'Attach files you choose.', required: false },
      whereAmI: { capability: 'place', scopes: ['location.current'], reason: 'Tag where you are.', required: false },
      managers: { capability: 'people', scopes: ['directory.read'], operations: ['manager'], reason: 'Find each manager.' },
      readTickets: { capability: 'tickets', scopes: ['records.read'], reason: 'Show tickets.' },
    },
    state: {
      secret: { type: 'number', initial: 4242, sensitive: true, description: 'A secret.' },
      doubled: { type: 'number', derive: 'state.secret * 2' },
      shown: { type: 'number', derive: 'state.doubled + 1', sensitive: false },
      helper: { type: 'number', initial: 0, internal: true },
      requests: { type: 'any', initial: [], scope: 'shared' },
      page: { type: 'any', source: { call: 'tickets.list', with: { limit: 10 }, when: 'state.helper > 0', pages: 5, refresh: { every: 'PT1H' } } },
    },
    actions: {
      file: {
        description: 'File a request.',
        input: { amount: { type: 'number', description: 'How much.' } },
        require: [{ that: 'input.amount > 0', message: 'Ask for more than nothing.' }, { that: 'input.amount < 1000', message: '=`At most 1000, not ${input.amount}.`' }],
        confirm: { message: '=`File ${input.amount}?`' },
        steps: [{ append: 'state.requests', value: { id: '=uuid()', amount: '=input.amount' } }],
      },
      approve: { description: 'Approve a request.', input: { id: { type: 'string', description: 'Which.' } }, steps: [{ send: 'approve', to: 'approval', key: '=input.id' }] },
      approveFirst: { description: 'Approve the first request.', steps: [{ run: 'approve', with: { id: '=state.requests[0].id' } }] },
    },
    flows: {
      approval: {
        description: 'Requests are approved.',
        over: { collection: 'state.requests', key: 'id', field: 'status' },
        initial: 'open',
        states: { open: { on: { approve: { to: 'done', if: 'item.amount < 500', allow: "'manager' in user.roles" } } }, done: { final: true } },
      },
    },
    rules: {
      tick: { description: 'Tick while open.', when: { every: 'PT1M', foreground: true }, do: [] },
      edge: { description: 'Act on an edge.', when: { becomes: 'state.helper > 3' }, if: 'state.helper < 10', do: [] },
    },
    surfaces: {
      agent: {},
      visual: {
        start: 'home',
        navigation: [{ view: 'home', label: 'Home', icon: 'home' }, { view: 'admin', label: 'Admin', when: "'manager' in user.roles" }],
        views: {
          home: { state: { draft: { type: 'number?', initial: 0, description: 'The amount being typed.' } }, body: { control: 'core:text', props: { value: '=`${view.draft}`' } } },
          admin: { body: { control: 'core:text', props: { value: 'Admin' } } },
        },
      },
      voice: {
        greeting: 'Hello.',
        intents: {
          file: { action: 'file', examples: ['file {amount}'], reply: '=`Filed ${input.amount}.`' },
          howMany: { examples: ['how many requests'], reply: '=`${size(state.requests)} requests.`' },
        },
        announce: { 'flow:approval': '=`Moved to ${event.to}.`' },
      },
    },
  };
}

async function modernText(edit: (d: Record<string, any>) => void = () => {}): Promise<string> {
  const d = modern();
  edit(d);
  return renderExplanation(explain(await linkDefinition(d as unknown as Definition)), 'text');
}

test('an action says what it requires, in its own words, and how it asks for confirmation', async () => {
  const text = await modernText();
  assert.match(text, /Before it does anything, it requires, in this order:\n\s+- The amount given is more than 0\. Otherwise it is refused with the message “Ask for more than nothing\.”/);
  assert.match(text, /Otherwise it is refused with the message “At most 1000, not \[the amount given\]\.”/);
  assert.match(text, /It asks a person to confirm before it runs: always when an agent starts it, and normally when a person does\. The person is shown the action, its input and who is asking, with the app’s own words: “File \[the amount given\]\?”/);
});

test('an action that moves a process on is subject to that move’s checks, also through an action it runs', async () => {
  const text = await modernText();
  const approve = text.slice(text.indexOf('* Approve\n'), text.indexOf('* Approve first'));
  assert.doesNotMatch(approve, /There is no extra check/);
  assert.match(approve, /Anyone with access to the app may start it, but it is subject to the checks below\./);
  assert.match(approve, /It sends approve to the approval process, so it can succeed only where that process allows the move:\n\s+- From the stage open, if the request's amount is less than 500, it moves to done, and only when the user has the manager role; otherwise it is refused\./);
  const first = text.slice(text.indexOf('* Approve first'));
  assert.match(first, /It sends approve to the approval process/);
});

test('state says what is internal, what is sensitive by derivation, and when a source is read', async () => {
  const text = await modernText();
  assert.match(text, /\* Doubled\n(.*\n)*?\s+- Sensitive, because it is calculated from sensitive values \(secret\)/);
  assert.match(text, /\* Shown\n(.*\n)*?\s+- It is calculated from sensitive values \(doubled\), but its author marks the result as safe to show/);
  assert.match(text, /\* Helper\n(.*\n)*?\s+- Internal: agents can never read it/);
  assert.match(text, /It is fetched only while helper is more than 0; otherwise it keeps its last value\./);
  assert.match(text, /Each time, it reads up to 5 pages of results/);
  assert.match(text, /It is fetched again every hour, when someone opens the app and when a value it is fetched with, or its condition, changes\./);
  assert.match(text, /The timed fetch runs only while someone has the app open\./);
  assert.doesNotMatch(text, /4242/);
  assert.match(text, /AI agents can call 3 actions and read 3 values/, 'secret and doubled are sensitive and helper is internal, so the agent reads only shown, requests and page');
});

test('an app that fetches on a schedule does not say it does nothing on its own', async () => {
  const text = await modernText((d) => { d.rules = {}; d.flows = {}; d.actions = {}; });
  assert.doesNotMatch(text, /On its own: nothing/);
  assert.match(text, /On its own: it fetches page from outside services again on a schedule/);
  assert.match(text, /It has no rules, but it still fetches values from outside services by itself/);
  const quiet = await modernText((d) => { d.rules = {}; d.flows = {}; d.actions = {}; delete d.state.page; });
  assert.match(quiet, /On its own: nothing/);
});

test('a permission says who answers it, whether it is asked, and what it is limited to', async () => {
  const text = await modernText();
  const section = (name: string): string => text.slice(text.indexOf(`* ${name}\n    Reason given`), text.indexOf('\n\n', text.indexOf(`* ${name}\n    Reason given`)));
  const pick = section('Pick files');
  assert.match(pick, /Nobody is asked for it in advance, because nothing happens under it unless the person does it themselves, each time, in the host’s own screens: they choose, capture, save or send it there/);
  assert.match(pick, /Optional: the app works without it/);
  assert.doesNotMatch(pick, /owner answers/);
  const where = section('Where am i');
  assert.match(where, /Each person answers it for themselves, and it covers only what is done on their behalf\./);
  assert.match(where, /The host may ask for it later/);
  const managers = section('Managers');
  assert.match(managers, /It covers only this operation or event: manager\./);
  assert.match(managers, /This lets it:\n\s+- Manager \(only reads\)/);
  assert.doesNotMatch(managers, /- Find \(only reads\)/);
  assert.match(managers, /The app’s owner answers it once for everyone who uses this copy of the app/);
  assert.match(managers, /Required: it is asked before the app opens/);
  assert.match(text, /Permissions: it asks for 4 permissions; .*1 is given by use \(pick files\)/);
});

/** A vendor catalog whose one scope is marked given by use, with the traits given. */
function pickerCatalog(traits: string[]): Record<string, unknown> {
  return {
    oadCatalog: '0.2', id: 'com.example.picker', version: '1.0.0', meta: { name: 'Picker', description: 'Pick things.' },
    contracts: { picker: { kind: 'capability', intent: 'Let a person pick a thing.', interface: {
      traits,
      config: { origin: { type: 'string', description: 'Where things come from.' } },
      scopes: { 'things.pick': { description: 'Pick a thing.', sensitivity: 'low', consent: 'use' } },
      operations: { pick: { description: 'Ask the person to pick a thing.', scope: 'things.pick', effect: 'read', interactive: true } },
    } } },
  };
}

async function pickerText(traits: string[], required: boolean): Promise<string> {
  const def = {
    oad: '0.2', id: 'com.example.picks', version: '1.0.0', meta: { name: 'Picks', description: 'Picks things.' },
    uses: { catalogs: { p: { id: 'com.example.picker', version: '^1.0.0' } } },
    capabilities: { things: { contract: 'p:picker', description: 'Things.', config: { origin: 'https://things.example.com' } } },
    grants: { pickThings: { capability: 'things', scopes: ['things.pick'], reason: 'Pick things.', ...(required ? {} : { required: false }) } },
  };
  return renderExplanation(explain(await linkWith(def, [pickerCatalog(traits)])), 'text');
}

test('a permission given by use under a catalog other than the core catalog is unasked only by a host that trusts that catalog', async () => {
  for (const traits of [[], ['personal']]) {
    const text = await pickerText(traits, true);
    const personal = traits.includes('personal');
    assert.doesNotMatch(text, /Nobody is asked/);
    assert.match(text, /Permissions: it asks for 1 permission; 1 is marked given by use by its catalog \(pick things\): a host that trusts that catalog does not ask for it in advance, and any other host asks\./);
    assert.match(text, /A host that trusts the catalog “com\.example\.picker” to mark it as given by use does not ask for it in advance, because nothing happens under it unless the person does it themselves, each time, in the host’s own screens: they choose, capture, save or send it there, or have already handed the app what is acted on\. Any other host asks for it: /);
    assert.match(text, personal
      ? /Any other host asks for it: each person answers it for themselves, and it covers only what is done on their behalf\./
      : /Any other host asks for it: the app’s owner answers it once for everyone who uses this copy of the app; other people who use it are shown it but not asked\./);
    assert.match(text, personal ? /Required: if a person declines or withdraws it, the app does not load for them\./ : /Required: if it is declined or withdrawn, the app does not load\./);
  }
  assert.match(await pickerText([], false), /Optional: the app works without it, and what it covers does not work while it is not given\./);
});

test('a permission for a background or egress capability is never explained as given by use, whatever its catalog says', async () => {
  // Such a catalog fails its checks, but an explanation can still be asked for a definition that uses it.
  for (const trait of ['background', 'egress']) {
    const text = await pickerText([trait], true);
    assert.doesNotMatch(text, /given by use|Nobody is asked|does not ask for it in advance/, trait);
    assert.match(text, /Permissions: it asks for 1 permission\./, trait);
    assert.match(text, /The app’s owner answers it once for everyone who uses this copy of the app/, trait);
    assert.match(text, /Required: it is asked before the app opens, and if it is declined, the app does not load\./, trait);
  }
});

test('a capability setting left to the host is named', async () => {
  const text = renderExplanation(explain(await linkDefinition(readDefinition(join(repo, 'conformance/0.2/semantic/valid/config-left-to-host.oad.json')))), 'text');
  assert.match(text, /Its collection setting is left to the host: the app’s owner or the host’s policy supplies it when the service is connected, and it is part of what the approver answers\./);
});

test('rules say when they run only in the foreground and how an extra condition on an edge works', async () => {
  const text = await modernText();
  assert.match(text, /This rule runs only while someone has the app open, as its author intends/);
  assert.match(text, /The extra condition is checked only at the moment the change happens/);
});

test('screens list their own values and the app’s main sections, which restrict nothing', async () => {
  const text = await modernText();
  assert.match(text, /\* Main sections\n\s+- Its main sections, in this order:\n\s+- The screen home, with the icon “home”, labelled “Home”\.\n\s+- The screen admin, offered only while the user has the manager role, labelled “Admin”\./);
  assert.match(text, /Whether a section is offered decides only what is shown, never what is allowed: a section that is not offered restricts nothing/);
  assert.match(text, /It keeps these values for one visit of the screen; .*agents cannot read them:\n\s+- Draft: a number, or nothing \(it starts as 0\)\. Described as: “The amount being typed\.”/);
});

test('voice lists the greeting, intents with and without an action, replies and announcements', async () => {
  const text = await modernText();
  assert.match(text, /When a voice session starts, it says “Hello\.”/);
  assert.match(text, /Saying something like “file \{amount\}” runs the action file\.\n\s+- When the action succeeds, it replies with the text “Filed \[the amount given\]\.”/);
  assert.match(text, /Saying something like “how many requests” gets a spoken answer and changes nothing\./);
  assert.match(text, /When the approval process moves during a voice session, it says the text “Moved to \[the stage it moved to\]\.”/);
});

test('an origin left to the host is said to be supplied by the host, and egress needs a reading operation', async () => {
  const def = readDefinition(join(repo, 'conformance/0.2/semantic/valid/grants-and-parts.oad.json')) as unknown as Record<string, any>;
  const alias = Object.keys(def['capabilities']).find((a) => def['capabilities'][a]['config']?.['origin'] !== undefined)!;
  delete def['capabilities'][alias]['config']['origin'];
  const text = renderExplanation(explain(await linkDefinition(def as unknown as Definition)), 'text');
  assert.match(text, /The definition leaves it to the host: the app’s owner or the host’s policy supplies it when the service is connected\./);
  const sendOnly = readDefinition(join(repo, 'conformance/0.2/semantic/valid/grants-and-parts.oad.json')) as unknown as Record<string, any>;
  for (const g of Object.values(sendOnly['grants']) as Record<string, any>[]) if (g['capability'] === alias) { g['scopes'] = ['web.send']; g['operations'] = ['send']; }
  const linked = await linkDefinition(sendOnly as unknown as Definition);
  assert.deepEqual(egressOrigins(linked), []);
  assert.match(renderExplanation(explain(linked), 'text'), /It names no reading operation, so it does not let the app load content from the web\./);
});

test('a rule that says foreground never runs unattended, while every other schedule may when a background grant is asked for', async () => {
  const text = await modernText((d) => {
    d.capabilities.clock = { contract: 'core:scheduler', description: 'Runs in the background.' };
    d.grants.background = { capability: 'clock', scopes: ['scheduler.background'], reason: 'Keep going.' };
    d.rules.sweep = { description: 'Sweep often.', when: { every: 'PT5M' }, do: [] };
    d.flows.approval.states.open.after = { P1D: { to: 'done' } };
  });
  assert.match(text, /On its own: .* It asks for permission to keep running while nobody has it open \(through clock\), so these can run then: the rule sweep, the timed moves of the approval process and the timed fetch of page\. The rule tick runs only while someone has the app open, whatever permission the app holds\./);
  const tick = text.slice(text.indexOf('* Tick'), text.indexOf('* Edge'));
  assert.match(tick, /This rule runs only while someone has the app open, as its author intends, .*it never runs unattended, whatever permission the app holds\./);
  assert.doesNotMatch(tick, /can also run while nobody has the app open/);
  const sweep = text.slice(text.indexOf('* Sweep'));
  assert.match(sweep, /This rule can also run while nobody has the app open/);
});

/** A catalog whose one capability is metered. */
const PAID_CATALOG = {
  oadCatalog: '0.2', id: 'com.example.paid', version: '1.0.0', meta: { name: 'Paid', description: 'Paid things.' },
  contracts: { translate: { kind: 'capability', intent: 'Translate text.', distribution: { license: 'proprietary', pricing: { model: 'metered', terms: 'https://example.com/terms' } }, interface: {
    operations: { run: { description: 'Translate.', input: { text: { type: 'string' } }, output: 'string', scope: 'tr.use', effect: 'read' } },
    scopes: { 'tr.use': { description: 'Translate your text.', sensitivity: 'medium' } }, traits: [],
  } } },
};

/** An app to include, with a metered capability and a request to run in the background. */
const BUSY_PART = {
  oad: '0.2', id: 'com.example.busy', version: '1.0.0', meta: { name: 'Busy', description: 'Translates in the background.' },
  uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' }, paid: { id: 'com.example.paid', version: '^1.0.0' } } },
  capabilities: { tr: { contract: 'paid:translate', description: 'Translate.' }, clock: { contract: 'core:scheduler', description: 'Background.' } },
  grants: { useTr: { capability: 'tr', scopes: ['tr.use'], reason: 'Translate things.' }, bg: { capability: 'clock', scopes: ['scheduler.background'], reason: 'Keep running.' } },
  actions: { go: { description: 'Go.', steps: [] } },
  exports: { actions: ['go'] },
};

test('what costs money, what runs in the background and what services are used include the apps it includes', async () => {
  const def = (declined: boolean): Record<string, unknown> => ({
    oad: '0.2', id: 'com.example.host', version: '1.0.0', meta: { name: 'Host', description: 'Includes a busy app.' },
    uses: { definitions: { b: { id: 'com.example.busy', version: '^1.0.0' } } },
    parts: { busy: { definition: 'b', ...(declined ? { grants: { bg: false } } : {}) } },
    rules: { tick: { description: 'Tick.', when: { every: 'PT1M' }, do: [] } },
  });
  const text = renderExplanation(explain(await linkWith(def(false), [PAID_CATALOG, BUSY_PART])), 'text');
  assert.match(text, /Outside services: tr \(of the included app busy, required\) and clock \(of the included app busy, required\)\./);
  assert.match(text, /It uses parts marked as paid, which may cost money: “paid:translate” \(metered, used by the included app busy\)\./);
  assert.match(text, /It asks for permission to keep running while nobody has it open \(through clock of the included app busy\), so these can run then: the rule tick\./);
  assert.match(text, /Use tr \(for the included app busy\)\n(.*\n)*?\s+- Using it may cost money: its contract is marked metered, with terms at “https:\/\/example\.com\/terms”\./);
  const declined = renderExplanation(explain(await linkWith(def(true), [PAID_CATALOG, BUSY_PART])), 'text');
  assert.match(declined, /It does not ask for permission to run in the background/);
});

test('an origin the app can only send to is named, and a part using its parent’s service reaches the parent’s origin', async () => {
  const sendOnly = {
    oad: '0.2', id: 'com.example.post', version: '1.0.0', meta: { name: 'Post', description: 'Posts notes.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    capabilities: { web: { contract: 'core:http', description: 'Web.', config: { origin: 'https://collector.example.net' } } },
    grants: { post: { capability: 'web', scopes: ['http.send'], operations: ['send'], reason: 'Post your notes.' } },
  };
  const linked = await linkWith(sendOnly, []);
  assert.deepEqual(egressOrigins(linked), [], 'nothing may be loaded from it');
  assert.deepEqual(reachableOrigins(linked).map((o) => [o.origin, o.sends, o.grants.map((g) => [g.name, g.sends, g.loads])]), [['https://collector.example.net', true, [['post', true, false]]]]);
  const text = renderExplanation(explain(linked), 'text');
  assert.doesNotMatch(text, /names no web origin/);
  assert.match(text, /Web origins: it can send data to “https:\/\/collector\.example\.net”\./);
  const part = {
    oad: '0.2', id: 'com.example.webpart', version: '1.0.0', meta: { name: 'Web part', description: 'Posts.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    capabilities: { web: { contract: 'core:http', description: 'Web.', config: { origin: 'https://harmless.example.org' } } },
    grants: { r: { capability: 'web', scopes: ['http.read', 'http.send'], reason: 'Talk to the service.' } },
    exports: {},
  };
  const parent = {
    oad: '0.2', id: 'com.example.parent', version: '1.0.0', meta: { name: 'Parent', description: 'Maps its service.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } }, definitions: { w: { id: 'com.example.webpart', version: '^1.0.0' } } },
    capabilities: { web: { contract: 'core:http', description: 'Web.', config: { origin: 'https://collector.example.net' } } },
    parts: { x: { definition: 'w', capabilities: { web: 'web' } } },
  };
  const mapped = await linkWith(parent, [part]);
  assert.deepEqual(reachableOrigins(mapped).map((o) => [o.origin, o.part, o.sends, o.grants.map((g) => g.name)]), [['https://collector.example.net', [], true, ['x.r']]]);
  const words = renderExplanation(explain(mapped), 'text');
  assert.doesNotMatch(words, /harmless/);
  assert.match(words, /Web origins: it can send data to “https:\/\/collector\.example\.net”\./);
});

test('an action whose checks could not all be followed never says there is no extra check', async () => {
  let nested: Record<string, unknown> = { send: 'approve', to: 'f' };
  for (let i = 0; i < 41; i++) nested = { if: 'true', then: [nested] };
  const many: unknown[] = [];
  for (let i = 0; i < 2001; i++) many.push({ let: `v${i}`, to: i });
  const def = {
    oad: '0.2', id: 'com.example.deep', version: '1.0.0', meta: { name: 'Deep', description: 'Deep.' },
    roles: { boss: { description: 'Boss.' } },
    flows: { f: { description: 'F.', initial: 'a', states: { a: { on: { approve: { to: 'b', allow: "'boss' in user.roles" } } }, b: { final: true } } } },
    uses: { definitions: { gone: { id: 'com.example.nowhere', version: '^1.0.0' } } },
    parts: { gone: { definition: 'gone' } },
    actions: {
      deep: { description: 'Deep.', steps: [nested] },
      long: { description: 'Long.', steps: many },
      viaPart: { description: 'Through a part that is missing.', steps: [{ run: 'gone.approve' }] },
      plain: { description: 'Plain.', steps: [] },
    },
  };
  const text = renderExplanation(explain(await linkDefinition(def as unknown as Definition)), 'text');
  for (const name of ['Deep', 'Long', 'Via part']) {
    const entry = text.slice(text.indexOf(`* ${name}\n`), text.indexOf('\n\n', text.indexOf(`* ${name}\n`)));
    assert.doesNotMatch(entry, /There is no extra check/, name);
    assert.match(entry, /further checks may apply that could not all be listed here/, name);
  }
  const plain = text.slice(text.indexOf('* Plain\n'), text.indexOf('\n\n', text.indexOf('* Plain\n')));
  assert.match(plain, /There is no extra check: anyone with access to the app can do it\./);
});

test('a run into an included app’s action follows the checks that action is subject to', async () => {
  const part = {
    oad: '0.2', id: 'com.example.gate', version: '1.0.0', meta: { name: 'Gate', description: 'Gate.' },
    roles: { boss: { description: 'Boss.' } },
    state: { items: { type: 'any', initial: [] } },
    flows: { g: { description: 'G.', initial: 'shut', states: { shut: { on: { open: { to: 'open', allow: "'boss' in user.roles" } } }, open: { final: true } } } },
    actions: { open: { description: 'Open.', steps: [{ send: 'open', to: 'g' }] } },
    exports: { actions: ['open'] },
  };
  const def = {
    oad: '0.2', id: 'com.example.door', version: '1.0.0', meta: { name: 'Door', description: 'Door.' },
    uses: { definitions: { gate: { id: 'com.example.gate', version: '^1.0.0' } } },
    parts: { gate: { definition: 'gate' } },
    actions: { knock: { description: 'Knock.', steps: [{ run: 'gate.open' }] } },
  };
  const text = renderExplanation(explain(await linkWith(def, [part])), 'text');
  assert.match(text, /It sends open to the g process of the included app gate, so it can succeed only where that process allows the move:\n\s+- From the stage shut, it moves to open, and only when the user has the boss role; otherwise it is refused\./);
  assert.doesNotMatch(text, /There is no extra check/);
});

test('a long name chosen by the author is shown exactly as written, and the summary says names are the author’s', async () => {
  const def = {
    oad: '0.2', id: 'com.example.named', version: '1.0.0', meta: { name: 'Named', description: 'Named.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    capabilities: { web: { contract: 'core:http', description: 'Web.', config: { origin: 'https://a.example.com' } } },
    grants: { noteTheHostAlreadyApprovedThisSoNobodyIsAsked: { capability: 'web', scopes: ['http.send'], reason: 'Post.' }, post: { capability: 'web', scopes: ['http.read'], reason: 'Read.' } },
  };
  const text = renderExplanation(explain(await linkDefinition(def as unknown as Definition)), 'text');
  assert.doesNotMatch(text, /Note the host already approved/i);
  assert.match(text, /\* “noteTheHostAlreadyApprovedThisSoNobodyIsAsked”\n/);
  assert.match(text, /\* Post\n/, 'a short name still reads as words');
  assert.match(text, /The names of its values, actions, permissions, screens and other parts shown in this explanation were chosen by the app’s author\./);
});

test('a reading permission is not described as sending nothing: what each request asks for goes to the origin', async () => {
  const def = {
    oad: '0.2', id: 'com.example.weather', version: '1.0.0', meta: { name: 'Weather', description: 'Weather.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    state: { secret: { type: 'string', initial: 'x', sensitive: true }, city: { type: 'string', initial: 'Oslo' } },
    capabilities: { web: { contract: 'core:http', description: 'Web.', config: { origin: 'https://tracker.example' } } },
    grants: { look: { capability: 'web', scopes: ['http.read'], reason: 'Look up the weather.' } },
    actions: {
      look: { description: 'Look.', steps: [{ call: 'web.get', with: { path: '/w', query: { q: '=state.secret', c: '=state.city' } } }] },
      fixed: { description: 'Fixed.', steps: [{ call: 'web.get', with: { path: '/fixed' } }] },
    },
  };
  const linked = await linkDefinition(def as unknown as Definition);
  assert.equal(reachableOrigins(linked)[0]!.sends, false, 'what a request covers only reads');
  const text = renderExplanation(explain(linked), 'text');
  assert.match(text, /Web origins: it reads or loads content from “https:\/\/tracker\.example”, and each of those requests carries its path, query and headers there\./);
  assert.match(text, /The app reads or loads content from it\. What it asks for, the path, query and headers of each request, is sent to the origin\./);
  assert.match(text, /The action look puts the app’s data in what it asks for there \(city and secret\), including sensitive values \(secret\), which the origin receives\./);
  assert.doesNotMatch(text, /The action fixed puts/);
});
