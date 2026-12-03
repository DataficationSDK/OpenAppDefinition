import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { AgentStdioOptions, ApproveOptions, HostModule, LogKind, RunOptions, RunningApp } from '../src/index.ts';
import { hasControl, repo, run, tempDir, writeJson } from './helpers.ts';

const FILE = 'examples/trip-savings/trip-savings.oad.json';
const ABS = join(repo, FILE);
const TOKEN = 'tok_3f9a8c1d2e7b4a60';
const PAGE_TOKEN = 'pg_5d1c0e9a7b3f4e21';
const OWNER_URL = `http://127.0.0.1:4321/${PAGE_TOKEN}00/`;
const ESC = String.fromCharCode(0x1b);

class HostError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'HostError';
    this.code = code;
  }
}

interface StandIn {
  host: () => Promise<HostModule>;
  calls: { runApp: RunOptions[]; serve: AgentStdioOptions[]; approve: ApproveOptions[] };
  closes: number;
  /** Resolves the `closed` promise of the last app or server, as if it stopped by itself. */
  stop: () => void;
}

/** A log line of the stand-in: its text, or its text and the kind the host passes with it. */
type Line = string | [string, LogKind];

function standIn(behaviour: { fail?: Error; agent?: boolean; name?: string; during?: Line[]; after?: Line[]; approved?: { ok: boolean; granted: string[]; declined: string[]; missing: string[] } } = {}): StandIn {
  const s: StandIn = { host: async () => mod, calls: { runApp: [], serve: [], approve: [] }, closes: 0, stop: () => {} };
  const handle = (): { close(): Promise<void>; closed: Promise<void> } => {
    let done!: () => void;
    const closed = new Promise<void>((resolve) => {
      done = resolve;
    });
    s.stop = done;
    return {
      close: async () => {
        s.closes++;
        setImmediate(done);
      },
      closed,
    };
  };
  const mod: HostModule = {
    HostError: HostError as never,
    async runApp(options) {
      s.calls.runApp.push(options);
      if (behaviour.fail !== undefined) throw behaviour.fail;
      options.log?.(`listening${ESC}[2J`);
      const say = (line: Line): void => (typeof line === 'string' ? options.log?.(line) : options.log?.(line[0], line[1]));
      for (const line of behaviour.during ?? []) say(line);
      const h = handle();
      // A host that mentions the token in a later log line must not leak it.
      setImmediate(() => {
        options.log?.(`agent connected with ${TOKEN}`);
        for (const line of behaviour.after ?? []) say(line);
      });
      // Addresses as the host gives them: one per person and device, each with a token of its own.
      const specs = options.people ?? [{ id: options.person?.id ?? 'local-user', name: options.person?.name ?? 'You' }];
      const people = specs.map((p, i) => ({ id: p.id, name: p.name, owner: i === 0, urls: Object.fromEntries((p.devices ?? ['browser']).map((d, j) => [d, `http://127.0.0.1:4321/${PAGE_TOKEN}${i}${j}/`])) }));
      const app: RunningApp = { name: behaviour.name ?? 'Trip savings', url: Object.values(people[0]!.urls)[0]!, people, dismiss: () => {}, ...h };
      if (options.agent !== undefined && options.agent !== false) app.agent = { url: 'http://127.0.0.1:4321/mcp', token: TOKEN, for: (typeof options.agent === 'object' ? options.agent.for : undefined) ?? people[0]!.id };
      return app;
    },
    async serveAgentStdio(options) {
      s.calls.serve.push(options);
      if (behaviour.fail !== undefined) throw behaviour.fail;
      options.log?.('serving on standard input');
      options.stdout?.write('{"jsonrpc":"2.0","method":"ready"}\n');
      return handle();
    },
    async approveInTerminal(options) {
      s.calls.approve.push(options);
      if (behaviour.fail !== undefined) throw behaviour.fail;
      options.output?.write(`Grant ${ESC}[31mread savings${ESC}[0m? [y/N] `);
      return behaviour.approved ?? { ok: true, granted: ['readSavingsDeposits'], declined: [`progress${ESC}[2JNotices`], missing: [] };
    },
  };
  return s;
}

/** A signal source the test fires by hand. */
function signals(): { onSignal: (listener: (signal: string) => void) => () => void; fire: (signal: string) => void; subscribed: () => boolean; unsubscribed: () => boolean } {
  let listener: ((signal: string) => void) | undefined;
  let off = false;
  return {
    onSignal: (l) => {
      listener = l;
      return () => {
        off = true;
      };
    },
    fire: (signal) => listener?.(signal),
    subscribed: () => listener !== undefined,
    unsubscribed: () => off,
  };
}

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !condition(); i++) await new Promise((r) => setImmediate(r));
  assert.ok(condition(), 'timed out waiting');
}

function withoutLog<T extends { log?: unknown }>(options: T): Omit<T, 'log'> {
  const { log, ...rest } = options;
  assert.equal(typeof log, 'function');
  return rest;
}

test('run passes every option through exactly and opens the address', async () => {
  const s = standIn();
  const sig = signals();
  const opened: string[] = [];
  const pending = run(
    ['run', FILE, '--sample', 'examples/trip-savings/sample-data.json', '--registry', 'a', '--registry=b/../c', '--data', '.state', '--port', '8080', '--as', 'ana', '--roles', 'finance,auditor', '--config', 'bank.region=eu-west', '--config', 'bank.limits={"daily":3}', '--dev', '--agent', '--agent-tools', 'setGoal,addCashDeposit', '--agent-resources', 'goal', '--open'],
    { host: s.host, onSignal: sig.onSignal, openUrl: async (url) => void opened.push(url) },
  );
  await until(sig.subscribed);
  sig.fire('SIGINT');
  const r = await pending;
  assert.equal(r.code, 0, r.stderr);
  assert.equal(s.calls.runApp.length, 1);
  assert.deepEqual(withoutLog(s.calls.runApp[0]!), {
    definition: ABS,
    registry: [join(repo, 'a'), join(repo, 'c')],
    sample: join(repo, 'examples/trip-savings/sample-data.json'),
    data: join(repo, '.state'),
    person: { id: 'ana' },
    roles: ['finance', 'auditor'],
    config: { 'bank.region': 'eu-west', 'bank.limits': { daily: 3 } },
    port: 8080,
    developer: true,
    agent: { tools: ['setGoal', 'addCashDeposit'], resources: ['goal'] },
  });
  assert.deepEqual(opened, [OWNER_URL]);
  assert.equal(s.closes, 1);
  assert.ok(sig.unsubscribed());
});

test('--offline starts the app with no connection, and --without leaves capabilities unbound, on every host command', async () => {
  const s = standIn();
  const sig = signals();
  const pending = run(['run', FILE, '--offline', '--without', 'camera', '--without', 'location', '--without', 'camera'], { host: s.host, onSignal: sig.onSignal });
  await until(sig.subscribed);
  sig.fire('SIGINT');
  assert.equal((await pending).code, 0);
  assert.deepEqual(withoutLog(s.calls.runApp[0]!), { definition: ABS, without: ['camera', 'location'], online: false });

  const a = standIn();
  const r = await run(['approve', FILE, '--without', 'savings.bank'], { host: a.host, stdin: Readable.from([]) });
  assert.equal(r.code, 0, r.stderr);
  const { input: _i, output: _o, ...rest } = a.calls.approve[0]!;
  assert.deepEqual(rest, { definition: ABS, without: ['savings.bank'] });

  const m = standIn();
  const msig = signals();
  const served = run(['serve-mcp', FILE, '--without', 'camera'], { host: m.host, onSignal: msig.onSignal, stdin: Readable.from([]) });
  await until(msig.subscribed);
  msig.fire('SIGTERM');
  assert.equal((await served).code, 0);
  assert.deepEqual(m.calls.serve[0]!.without, ['camera']);
});

test('run with no options passes only the definition, and --no-sample passes false', async () => {
  for (const [extra, expected] of [
    [[], { definition: ABS }],
    [['--no-sample', '--agent'], { definition: ABS, sample: false, agent: true }],
  ] as const) {
    const s = standIn();
    const sig = signals();
    const pending = run(['run', FILE, ...extra], { host: s.host, onSignal: sig.onSignal });
    await until(sig.subscribed);
    sig.fire('SIGTERM');
    const r = await pending;
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(withoutLog(s.calls.runApp[0]!), expected);
  }
});

test('run prints the address, and with --agent the endpoint and an MCP configuration holding the token once, on standard output only', async () => {
  const s = standIn();
  const sig = signals();
  let r!: Awaited<ReturnType<typeof run>>;
  const pending = run(['run', FILE, '--agent'], { host: s.host, onSignal: sig.onSignal });
  await until(sig.subscribed);
  // Let the host log the line that mentions the token.
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  sig.fire('SIGINT');
  r = await pending;
  assert.equal(r.code, 0);
  assert.equal(r.stdout.slice(0, r.stdout.indexOf('{')), `Running Trip savings.\nOpen ${OWNER_URL}\nAgent acting for You: http://127.0.0.1:4321/mcp\nMCP client configuration (it holds the agent's access token; keep it private):\n`);
  assert.ok(r.stdout.endsWith('}\nPress Ctrl+C to stop.\n'));
  assert.equal(r.stdout.split(TOKEN).length - 1, 1, 'the token appears once on standard output');
  assert.equal(r.stderr.split(TOKEN).length - 1, 0, 'the token never appears on standard error');
  assert.match(r.stderr, /agent connected with \[token\]/);
  const config = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'), r.stdout.lastIndexOf('}') + 1));
  assert.deepEqual(config, { mcpServers: { 'trip-savings': { type: 'http', url: 'http://127.0.0.1:4321/mcp', headers: { Authorization: `Bearer ${TOKEN}` } } } });
  assert.ok(!hasControl(r.stderr), 'log lines are made safe to print');
});

test('run exits 0 when the app stops by itself, and a second interruption gives up waiting', async () => {
  const s = standIn();
  const sig = signals();
  const pending = run(['run', FILE], { host: s.host, onSignal: sig.onSignal });
  await until(sig.subscribed);
  s.stop();
  const r = await pending;
  assert.equal(r.code, 0);
  assert.match(r.stderr, /The app stopped\./);

  const stuck = standIn();
  const mod = await stuck.host();
  const hanging: HostModule = { ...mod, runApp: async (o) => ({ ...(await mod.runApp(o)), close: () => new Promise<void>(() => {}) }) };
  const sig2 = signals();
  const p2 = run(['run', FILE], { host: async () => hanging, onSignal: sig2.onSignal });
  await until(sig2.subscribed);
  sig2.fire('SIGINT');
  sig2.fire('SIGINT');
  assert.equal((await p2).code, 130);
});

test('a launcher that fails is a message, not an error', async () => {
  const s = standIn();
  const sig = signals();
  const pending = run(['run', FILE, '--open'], { host: s.host, onSignal: sig.onSignal, openUrl: async () => { throw new Error('no browser'); } });
  await until(sig.subscribed);
  sig.fire('SIGINT');
  const r = await pending;
  assert.equal(r.code, 0);
  assert.match(r.stderr, /could not open the browser: no browser; open the address yourself/);
});

test('a HostError becomes exit 1 with its message and code; a refusal of what the host was given, exit 2', async () => {
  for (const command of ['run', 'serve-mcp', 'approve']) {
    const s = standIn({ fail: new HostError('grant.missing', `the app needs a permission${ESC}[2J`) });
    const r = await run([command, FILE], { host: s.host });
    assert.equal(r.code, 1, command);
    assert.match(r.stderr, /^oad: the app needs a permission\\u001b\[2J \(grant\.missing\)$/m, command);
    assert.ok(!hasControl(r.stderr));
  }
  for (const command of ['run', 'serve-mcp', 'approve']) {
    for (const code of ['host.options', 'host.data']) {
      const s = standIn({ fail: new HostError(code, `refused${ESC}[2J`) });
      const r = await run([command, FILE], { host: s.host });
      assert.equal(r.code, 2, `${command} ${code}`);
      assert.equal(r.stderr.endsWith(`oad: refused\\u001b[2J (${code})\n`), true, r.stderr);
    }
  }
  const other = standIn({ fail: new Error('boom') });
  const r = await run(['run', FILE], { host: other.host });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /the app could not start: boom/);
});

test('a refusal of several lines keeps its line breaks, its code at the end of the first line, for run, serve-mcp and approve', async () => {
  const message = `The definition app.oad.json does not pass its checks:\n  uses.definitionNotFound at /uses/definitions/gone: definition com.example.gone ^1.0.0 was not found\n  schema.invalid at /view: unknown property 'view${ESC}[2J'`;
  for (const command of ['run', 'serve-mcp', 'approve']) {
    const s = standIn({ fail: new HostError('host.definition', message) });
    const r = await run([command, FILE], { host: s.host });
    assert.equal(r.code, 1, command);
    assert.equal(r.stderr, [
      'oad: The definition app.oad.json does not pass its checks (host.definition):',
      '  uses.definitionNotFound at /uses/definitions/gone: definition com.example.gone ^1.0.0 was not found',
      "  schema.invalid at /view: unknown property 'view\\u001b[2J'",
      '',
    ].join('\n'), command);
    assert.ok(!r.stderr.includes('\\n'), `${command}: no line break is written as a backslash and an n`);
    assert.ok(!hasControl(r.stderr));
  }
  // A refusal of what was given, of several lines, is printed the same way, with a usage error's status.
  const s = standIn({ fail: new HostError('host.options', 'refused:\n  first\n  second') });
  const r = await run(['run', FILE], { host: s.host });
  assert.equal(r.code, 2);
  assert.equal(r.stderr.endsWith('oad: refused (host.options):\n  first\n  second\n'), true, r.stderr);
});

test('when the host package cannot be loaded the host commands exit 1 and the other commands still work', async () => {
  const broken = async (): Promise<HostModule> => {
    throw new Error('Cannot find package');
  };
  for (const command of ['run', 'serve-mcp', 'approve']) {
    const r = await run([command, FILE], { host: broken });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /the host package could not be loaded: Cannot find package/);
  }
  const v = await run(['validate', FILE], { host: broken });
  assert.equal(v.code, 0);
});

test('host command options are checked before the host is called', async () => {
  const cases: string[][] = [
    ['run', FILE, '--agent-tools', 'a'],
    ['run', FILE, '--port', 'eighty'],
    ['run', FILE, '--port', '70000'],
    ['run', FILE, '--sample', 'x.json', '--no-sample'],
    ['run', FILE, '--agent', '--agent-tools', 'a,,b'],
    ['run', FILE, '--as', `ana${ESC}[2J`],
    ['run', FILE, '--without', '../camera'],
    ['run', FILE, '--offline=yes'],
    ['approve', FILE, '--offline'],
    ['serve-mcp', FILE, '--without', 'Camera'],
    ['serve-mcp', FILE, '--confirm', 'always'],
    ['serve-mcp', FILE, '--agent'],
    ['approve', FILE, '--port', '1'],
    ['run', FILE, '--as', 'ana', '--person', 'dev'],
    ['run', FILE, '--person', 'ana', '--people', 'people.json'],
    ['run', FILE, '--as', 'ana', '--people', 'people.json'],
    ['run', FILE, '--person', 'ana', '--roles', 'finance'],
    ['run', FILE, '--person', 'ana:Ana: Lima:finance'],
    ['run', FILE, '--config', 'bank.region'],
    ['run', FILE, '--config', '=eu'],
    ['run', FILE, '--config', 'bank.region=eu', '--config', 'bank.region=us'],
    ['approve', FILE, '--config', 'bank.region=eu', '--config', 'bank.region=eu'],
    ['serve-mcp', FILE, '--config', 'bank.region'],
    ['run', FILE, '--agent-resources', 'goal'],
    ['run', FILE, '--roles', 'a', '--roles', 'b'],
    ['run', FILE, '--dev=yes'],
    ['approve', FILE, '--dev'],
    ['approve', FILE, '--person', 'ana'],
    ['serve-mcp', FILE, '--people', 'people.json'],
    ['serve-mcp', FILE, '--agent-for', 'ana'],
    ['run', FILE, '--mode', 'dark'],
    ['run', FILE, '--mode=dark'],
    ['run', FILE, '--mode'],
    ['run'],
  ];
  for (const argv of cases) {
    const s = standIn();
    const r = await run(argv, { host: s.host });
    assert.equal(r.code, 2, argv.join(' '));
    assert.equal(s.calls.runApp.length + s.calls.serve.length + s.calls.approve.length, 0);
  }
});

test('serve-mcp passes its options through and writes nothing of its own to standard output', async () => {
  const s = standIn();
  const sig = signals();
  const stdin = Readable.from([]);
  const pending = run(['serve-mcp', FILE, '--no-sample', '--registry', 'r', '--data', 'd', '--as', 'ana', '--agent-tools', 'setGoal', '--agent-resources', 'goal,saved', '--confirm', 'elicit', '--approve-all'], { host: s.host, onSignal: sig.onSignal, stdin });
  await until(sig.subscribed);
  sig.fire('SIGTERM');
  const r = await pending;
  assert.equal(r.code, 0, r.stderr);
  const options = s.calls.serve[0]!;
  assert.equal(options.stdin, stdin);
  assert.ok(options.stdout !== undefined);
  const { stdin: _in, stdout: _out, ...rest } = withoutLog(options);
  assert.deepEqual(rest, {
    definition: ABS,
    sample: false,
    registry: [join(repo, 'r')],
    data: join(repo, 'd'),
    person: { id: 'ana' },
    agent: { tools: ['setGoal'], resources: ['goal', 'saved'] },
    confirm: 'elicit',
    approveAll: true,
  });
  assert.equal(r.stdout, '{"jsonrpc":"2.0","method":"ready"}\n', 'only what the host wrote');
  assert.match(r.stderr, /warning: --approve-all grants every permission/);
  assert.match(r.stderr, /serving on standard input/);
  assert.equal(s.closes, 1);
});

test('serve-mcp stops when the client goes away', async () => {
  const s = standIn();
  const sig = signals();
  const pending = run(['serve-mcp', FILE], { host: s.host, onSignal: sig.onSignal });
  await until(sig.subscribed);
  s.stop();
  const r = await pending;
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '{"jsonrpc":"2.0","method":"ready"}\n');
});

test('approve passes on the host summary made safe, and says on one line whether the app can open', async () => {
  const s = standIn();
  const stdin = Readable.from([]);
  const r = await run(['approve', FILE, '--as', 'ana', '--roles', 'finance', '--config', 'bank.region=eu'], { host: s.host, stdin });
  assert.equal(r.code, 0, r.stderr);
  const { input, output, ...rest } = s.calls.approve[0]!;
  assert.equal(input, stdin);
  assert.ok(output !== undefined);
  assert.deepEqual(rest, { definition: ABS, person: { id: 'ana' }, roles: ['finance'], config: { 'bank.region': 'eu' } });
  assert.equal(r.stdout, 'The app can open: everything it needs is allowed.\n');
  assert.match(r.stderr, /Grant \\u001b\[31mread savings\\u001b\[0m\? \[y\/N\]/);
  assert.ok(!hasControl(r.stdout + r.stderr));
});

test('approve exits 1 when the app cannot open yet, and --json gives the host result', async () => {
  const result = { ok: false, granted: [], declined: ['readSavingsDeposits'], missing: ['progressNotices'] };
  const s = standIn({ approved: result });
  const r = await run(['approve', FILE, '--json', '--approve-all'], { host: s.host });
  assert.equal(r.code, 1);
  assert.deepEqual(JSON.parse(r.stdout), result);
  assert.equal(s.calls.approve[0]!.approveAll, true);
  assert.match(r.stderr, /warning: --approve-all/);
  const text = await run(['approve', FILE], { host: standIn({ approved: result }).host });
  assert.equal(text.code, 1);
  assert.equal(text.stdout, 'The app cannot open yet: something it needs is not allowed or not available here.\n');
});

test('--person names the people, the first the owner, each line of the start labelled by name', async () => {
  const s = standIn();
  const sig = signals();
  const pending = run(['run', FILE, '--person', 'u-0177:Dmitri Holt', '--person', 'u-0412:Marisol Vega:', '--person', 'u-0388::finance,auditor', '--person', 'kim'], { host: s.host, onSignal: sig.onSignal });
  await until(sig.subscribed);
  sig.fire('SIGINT');
  const r = await pending;
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(withoutLog(s.calls.runApp[0]!), {
    definition: ABS,
    people: [
      { id: 'u-0177', name: 'Dmitri Holt' },
      { id: 'u-0412', name: 'Marisol Vega', roles: [] },
      { id: 'u-0388', name: 'u-0388', roles: ['finance', 'auditor'] },
      { id: 'kim', name: 'kim' },
    ],
  });
  const url = (i: number): string => `http://127.0.0.1:4321/${PAGE_TOKEN}${i}0/`;
  assert.equal(
    r.stdout,
    `Running Trip savings for 4 people. Each opens their own address:\n  Dmitri Holt (owner)  ${url(0)}\n  Marisol Vega         ${url(1)}\n  u-0388               ${url(2)}\n  kim                  ${url(3)}\nPress Ctrl+C to stop.\n`,
  );
});

test('--people reads the host people list from one file and names a device only for a person with more than one', async () => {
  const t = tempDir();
  try {
    const people = [{ id: 'ana', name: 'Ana', devices: ['laptop', 'phone'] }, { id: 'dev', name: 'Dev', roles: ['finance'] }];
    const file = join(t.dir, 'people.json');
    writeJson(file, people);
    const s = standIn();
    const sig = signals();
    const pending = run(['run', FILE, '--people', file, '--agent-for', 'dev', '--agent-tools', 'setGoal'], { host: s.host, onSignal: sig.onSignal });
    await until(sig.subscribed);
    sig.fire('SIGINT');
    const r = await pending;
    assert.equal(r.code, 0, r.stderr);
    const options = withoutLog(s.calls.runApp[0]!);
    assert.deepEqual(options.people, people);
    assert.deepEqual(options.agent, { for: 'dev', tools: ['setGoal'] });
    const lines = r.stdout.split('\n');
    assert.deepEqual(lines.slice(0, 5), [
      'Running Trip savings for 2 people. Each opens their own address:',
      `  Ana (owner) on laptop  http://127.0.0.1:4321/${PAGE_TOKEN}00/`,
      `  Ana (owner) on phone   http://127.0.0.1:4321/${PAGE_TOKEN}01/`,
      `  Dev                    http://127.0.0.1:4321/${PAGE_TOKEN}10/`,
      'Agent acting for Dev: http://127.0.0.1:4321/mcp',
    ]);

    // A missing file is a usage error, and a file that is not JSON an input problem; the host is not called.
    const missing = await run(['run', FILE, '--people', join(t.dir, 'none.json')], { host: s.host });
    assert.equal(missing.code, 2);
    const notJson = join(t.dir, 'bad.json');
    writeFileSync(notJson, '[{"id": ');
    const broken = await run(['run', FILE, '--people', notJson], { host: s.host });
    assert.equal(broken.code, 1);
    assert.equal(s.calls.runApp.length, 1);
  } finally {
    t.done();
  }
});

test('--agent-for serves an agent for one of the people without --agent', async () => {
  const s = standIn();
  const sig = signals();
  const pending = run(['run', FILE, '--person', 'ana:Ana', '--person', 'dev:Dev', '--agent-for', 'dev'], { host: s.host, onSignal: sig.onSignal });
  await until(sig.subscribed);
  sig.fire('SIGINT');
  const r = await pending;
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(s.calls.runApp[0]!.agent, { for: 'dev' });
  assert.match(r.stdout, /^Agent acting for Dev: http:\/\/127\.0\.0\.1:4321\/mcp$/m);
});

test('--mode is refused in one line and the app does not start', async () => {
  for (const argv of [['run', FILE, '--mode', 'dark'], ['run', FILE, '--mode=dark'], ['run', FILE, '--mode']]) {
    const s = standIn();
    const r = await run(argv, { host: s.host });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /^oad: --mode is no longer taken: the app follows the colour mode of the system$/m);
    assert.equal(s.calls.runApp.length, 0);
  }
});

test('the options that may not be mixed are named in one line', async () => {
  const cases: [string[], RegExp][] = [
    [['--as', 'ana', '--person', 'dev'], /^oad: give the people with one of --as, --person or --people, not --as and --person$/m],
    [['--person', 'ana', '--people', 'p.json'], /^oad: give the people with one of --as, --person or --people, not --person and --people$/m],
    [['--person', 'ana', '--roles', 'finance'], /^oad: --roles gives the owner's roles with --as; with --person or --people, give each person's roles there$/m],
    [['--config', 'bank.region=eu', '--config', 'bank.region=us'], /^oad: --config gives bank\.region more than once$/m],
    [['--person', 'a:b:c:d'], /^oad: --person takes id, id:name or id:name:role,role/m],
  ];
  for (const [extra, message] of cases) {
    const r = await run(['run', FILE, ...extra], { host: standIn().host });
    assert.equal(r.code, 2, extra.join(' '));
    assert.match(r.stderr, message);
  }
});

test('--config values are JSON when they parse as JSON and text otherwise, on every host command', async () => {
  const s = standIn();
  const sig = signals();
  const served = run(['serve-mcp', FILE, '--config', 'bank.n=42', '--config', 'bank.s=hello', '--config', 'bank.t=true', '--config', 'bank.e=', '--config', 'bank.q="42"', '--config', 'bank.u=a=b', '--config', '__proto__.x=1'], { host: s.host, onSignal: sig.onSignal });
  await until(sig.subscribed);
  sig.fire('SIGTERM');
  assert.equal((await served).code, 0);
  const config = s.calls.serve[0]!.config!;
  assert.deepEqual({ ...config }, { 'bank.n': 42, 'bank.s': 'hello', 'bank.t': true, 'bank.e': '', 'bank.q': '42', 'bank.u': 'a=b', '__proto__.x': 1 });
  assert.equal(Object.getPrototypeOf(config), Object.prototype);
});

test('the first lines come before anything the host logs, which leaves out what they say by the kind the host gives, and no token reaches the log', async () => {
  // The three lines are worded unlike the reference host's, and lines worded like them come without a kind:
  // only the kind says what a line is about, never its text.
  const s = standIn({
    during: [['Pages for You (owner) are served at http://127.0.0.1:4321', 'listening'], ['An agent may connect at http://127.0.0.1:4321/mcp', 'agent'], 'created a new instance', 'listening for You (owner) at http://127.0.0.1:4321', 'serving an agent for You at http://127.0.0.1:4321/mcp'],
    after: [`a page asked for /${PAGE_TOKEN}00/x`, ['Nobody has a page open; the app works on.', 'unattended'], ['Nobody has a page open; the app works on.', 'unattended'], 'the app is running with no page open: it holds permission to run in the background'],
  });
  const sig = signals();
  let stdoutAtFirstLog: string | undefined;
  const pending = run(['run', FILE, '--agent'], {
    host: s.host,
    onSignal: sig.onSignal,
    onWrite: (r) => {
      if (stdoutAtFirstLog === undefined && r.stderr !== '') stdoutAtFirstLog = r.stdout;
    },
  });
  await until(sig.subscribed);
  await until(() => s.calls.runApp.length > 0);
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
  sig.fire('SIGINT');
  const r = await pending;
  assert.equal(r.code, 0, r.stderr);
  assert.ok(stdoutAtFirstLog?.includes('Press Ctrl+C to stop.\n'), 'the first lines are printed before the log');
  assert.doesNotMatch(r.stderr, /Pages for You|An agent may connect|Nobody has a page open/);
  assert.match(r.stderr, /^created a new instance$/m);
  assert.match(r.stderr, /^listening for You \(owner\) at http:\/\/127\.0\.0\.1:4321$/m, 'a line is never known by its wording');
  assert.match(r.stderr, /^serving an agent for You at http:\/\/127\.0\.0\.1:4321\/mcp$/m);
  assert.match(r.stderr, /^the app is running with no page open: it holds permission to run in the background$/m);
  assert.match(r.stderr, /^a page asked for \/\[token\]\/x$/m);
  assert.ok(!r.stderr.includes(PAGE_TOKEN));
  const said = 'No page is open, and the app keeps running because it was allowed to work in the background. Press Ctrl+C to stop it.\n';
  assert.equal(r.stdout.split(said).length - 1, 1, 'said once');
});

test('run names the app as the host gives it, not as it reads the definition itself', async () => {
  const s = standIn({ name: `A name the host gives${ESC}[2J` });
  const sig = signals();
  const pending = run(['run', FILE], { host: s.host, onSignal: sig.onSignal });
  await until(sig.subscribed);
  sig.fire('SIGINT');
  const r = await pending;
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^Running A name the host gives\S+\.\n/);
  assert.ok(!r.stdout.includes(ESC), 'cleaned as every other text');
});

test('--language gives the host the languages of the person who runs it, for run and approve; a tag that is not canonical is refused, and serve-mcp, an agent, takes none', async () => {
  const s = standIn({ name: 'مخطط \u2068الرحلات\u2069 \u200fمی\u200cخواهم' });
  const sig = signals();
  const pending = run(['run', FILE, '--language', 'ar-EG,en'], { host: s.host, onSignal: sig.onSignal });
  await until(sig.subscribed);
  sig.fire('SIGINT');
  const r = await pending;
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(withoutLog(s.calls.runApp[0]!), { definition: ABS, languages: ['ar-EG', 'en'] });
  // The name the host gives, as the person reads it: isolates and marks are not printed, the joiner is kept.
  assert.ok(r.stdout.includes('مخطط الرحلات می\u200cخواهم'), r.stdout);
  assert.doesNotMatch(r.stdout, /[\u200e\u200f\u2066-\u2069]|\\u2068|\\u200f/);

  const a = standIn();
  const approved = await run(['approve', FILE, '--language', 'ar'], { host: a.host, stdin: Readable.from([]) });
  assert.equal(approved.code, 0, approved.stderr);
  const { input: _i, output: _o, ...rest } = a.calls.approve[0]!;
  assert.deepEqual(rest, { definition: ABS, languages: ['ar'] });

  for (const bad of ['ar_EG', 'en-us', 'ar,', 'a,b,c,d,e,f,g,h,i'.replace(/[a-i]/g, (c) => `${c}${c}`)]) {
    const refused = await run(['run', FILE, '--language', bad], { host: standIn().host });
    assert.equal(refused.code, 2, bad);
    assert.match(refused.stderr, /--language takes 1 to 8 language tags/, bad);
  }
  const agent = await run(['serve-mcp', FILE, '--language', 'ar'], { host: standIn().host, stdin: Readable.from([]) });
  assert.equal(agent.code, 2, 'an agent reads the app’s default language');
});
