/**
 * `run`, `approve` and `serve-mcp` against the host package itself: the
 * worked examples of the README and the help, printed exactly as shown
 * there, and the options this package declares for the host read back from
 * what the host returns. Every server listens on port 0 and is stopped in
 * the test that started it; every data directory is a temporary folder.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { COMMAND_HELP } from '../src/help.ts';
import { loadHost } from '../src/index.ts';
import type * as Real from '@openappdefinition/host';
import type { AgentStdioOptions, ApproveOptions, HostModule, LogKind, RunLimits, RunOptions, RunTimeouts, RunningApp } from '../src/index.ts';
import { repo, run, tempDir, writeJson } from './helpers.ts';
import type { RunResult } from './helpers.ts';

/** Waits for a condition the host meets in its own time; the limit only stops a hang. */
async function waitFor(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 6000 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(condition(), `timed out waiting for ${what}`);
}

/** Runs `oad run` on the real host until its first lines are printed, then interrupts it. */
async function runUntilStarted(argv: string[], data: string, host?: () => Promise<HostModule>, settle?: (r: RunResult) => boolean): Promise<RunResult> {
  let listener: ((signal: string) => void) | undefined;
  let seen: RunResult = { code: -1, stdout: '', stderr: '' };
  const pending = run([...argv, '--data', data], {
    ...(host === undefined ? {} : { host }),
    onSignal: (l) => {
      listener = l;
      return () => {};
    },
    onWrite: (r) => {
      seen = r;
    },
  });
  await waitFor(() => seen.stdout.includes('Press Ctrl+C to stop.\n') && (settle === undefined || settle(seen)), 'the app to start');
  listener!('SIGINT');
  return pending;
}

/** Output with what changes on every run (the port and the tokens) put as the README shows it. */
function shape(text: string): string {
  return text
    .replace(/127\.0\.0\.1:[0-9]+/g, '127.0.0.1:<port>')
    .replace(/\/[A-Za-z0-9_-]{20,}\//g, '/<token>/')
    .replace(/Bearer [A-Za-z0-9_-]+/g, 'Bearer <token>');
}

/** The words of a command line as a POSIX shell splits it, for the single quotes the examples use. */
function words(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2]!);
  return out;
}

/** The help of `run`, with a command continued over several lines joined into one. */
const RUN_HELP = COMMAND_HELP['run']!.replace(/ \\\n +/g, ' ');

/** The console block of the README whose command starts with `start`: the command's words and the lines it prints. */
function readmeExample(start: string): { line: string; argv: string[]; printed: string } {
  const readme = readFileSync(join(repo, 'packages/cli/README.md'), 'utf8');
  for (const m of readme.matchAll(/```console\n([\s\S]*?)```/g)) {
    const [first, ...rest] = m[1]!.split('\n');
    if (first!.startsWith(`$ ${start}`)) return { line: first!.slice(2), argv: words(first!.slice(2)).slice(1), printed: rest.join('\n') };
  }
  throw new Error(`the README has no example starting ${start}`);
}

const PURCHASE = 'oad run examples/purchase-approval/purchase-approval.oad.json';
const EXPENSE = 'oad run examples/expense-agent/expense-agent.oad.json';

test('the purchase approval example as three people prints exactly what the README shows, and the help gives the same command', async () => {
  const t = tempDir();
  try {
    const { line, argv, printed } = readmeExample(PURCHASE);
    const r = await runUntilStarted(argv, t.dir);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(shape(r.stdout), printed);
    assert.ok(RUN_HELP.includes(`  ${line}\n`), 'the help names the same command');
  } finally {
    t.done();
  }
});

test('the expense example with an agent prints exactly what the README shows, and the help gives the same command', async () => {
  const t = tempDir();
  try {
    const { line, argv, printed } = readmeExample(EXPENSE);
    const r = await runUntilStarted(argv, t.dir);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(shape(r.stdout), printed);
    assert.ok(RUN_HELP.includes(`  ${line}\n`), 'the help names the same command');
    // The token is printed once, on standard output, and never logged.
    const token = /Bearer ([A-Za-z0-9_-]+)/.exec(r.stdout)![1]!;
    assert.equal(r.stdout.split(token).length - 1, 1);
    assert.ok(!r.stderr.includes(token));
  } finally {
    t.done();
  }
});

/** Whether two types are the same, member for member. */
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

// What this package declares of the host is the host package's own: this does not type-check otherwise.
const declaredAsTheHost: [
  Same<RunningApp['name'], Real.RunningApp['name']>,
  Same<Parameters<RunningApp['dismiss']>, Parameters<Real.RunningApp['dismiss']>>,
  Same<Parameters<NonNullable<RunOptions['log']>>, Parameters<NonNullable<Real.RunOptions['log']>>>,
  Same<LogKind, Real.LogKind>,
  Same<RunLimits, Real.RunLimits>,
  Same<RunTimeouts, Real.RunTimeouts>,
  Same<RunOptions['limits'], Real.RunOptions['limits']>,
  Same<AgentStdioOptions['timeouts'], Real.AgentStdioOptions['timeouts']>,
  Same<ApproveOptions['timeouts'], Real.ApproveOptions['timeouts']>,
] = [true, true, true, true, true, true, true, true, true];

test('the options this package declares for the host are the host package\'s own: the people, the agent, the name and the kinds of log lines read back from runApp', async () => {
  assert.ok(declaredAsTheHost.every((same) => same));
  const t = tempDir();
  try {
    let running: RunningApp | undefined;
    const kinds: string[] = [];
    const host = async (): Promise<HostModule> => {
      const real = await loadHost();
      return {
        ...real,
        runApp: async (options) => {
          const log = options.log!;
          return (running = await real.runApp({
            ...options,
            log: (line, kind) => {
              if (kind !== undefined) kinds.push(kind);
              log(line, kind);
            },
          }));
        },
      };
    };
    const people = join(t.dir, 'people.json');
    writeJson(people, [{ id: 'u-0177', name: 'Dmitri Holt' }, { id: 'u-0412', name: 'Marisol Vega', devices: ['laptop', 'phone'] }, { id: 'u-0388', name: 'Sam Ortiz', roles: ['finance'] }]);
    const r = await runUntilStarted(['run', 'examples/purchase-approval/purchase-approval.oad.json', '--people', people, '--agent-for', 'u-0412', '--dev', '--port', '0'], join(t.dir, 'data'), host);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(running !== undefined);
    assert.deepEqual(
      running.people.map((p) => ({ id: p.id, name: p.name, owner: p.owner, devices: Object.keys(p.urls) })),
      [
        { id: 'u-0177', name: 'Dmitri Holt', owner: true, devices: ['browser'] },
        { id: 'u-0412', name: 'Marisol Vega', owner: false, devices: ['laptop', 'phone'] },
        { id: 'u-0388', name: 'Sam Ortiz', owner: false, devices: ['browser'] },
      ],
    );
    assert.equal(running.url, running.people[0]!.urls['browser']);
    assert.equal(running.agent?.for, 'u-0412');
    assert.equal(running.name, 'Purchase approvals');
    assert.match(r.stdout, /^Running Purchase approvals for 3 people\./);
    assert.equal(typeof running.dismiss, 'function');
    assert.deepEqual([...new Set(kinds)].sort(), ['agent', 'listening']);
    assert.match(r.stdout, /^ {2}Marisol Vega on phone +http:/m);
    assert.match(r.stdout, /^Agent acting for Marisol Vega: http:\/\/127\.0\.0\.1:[0-9]+\/mcp$/m);
  } finally {
    t.done();
  }
});

test('a person on their own sees one address; approve says whether the app can open; an app allowed to work in the background says so once', async () => {
  const t = tempDir();
  try {
    // Purchase approvals needs what is asked: notifying other people, and working while nobody has it open.
    const file = 'examples/purchase-approval/purchase-approval.oad.json';
    const one = await runUntilStarted(['run', file], join(t.dir, 'first'));
    assert.equal(one.code, 0, one.stderr);
    assert.equal(shape(one.stdout), 'Running Purchase approvals.\nOpen http://127.0.0.1:<port>/<token>/\nPress Ctrl+C to stop.\n');

    const data = join(t.dir, 'data');
    const declined = await run(['approve', file, '--data', data], { stdin: Readable.from([Buffer.from('no\n')]) });
    assert.equal(declined.code, 1, declined.stderr);
    assert.equal(declined.stdout, 'The app cannot open yet: something it needs is not allowed or not available here.\n');
    assert.match(declined.stderr, /Type yes or no: |type allow/);
    const allowed = await run(['approve', file, '--data', data, '--approve-all']);
    assert.equal(allowed.code, 0, allowed.stderr);
    assert.equal(allowed.stdout, 'The app can open: everything it needs is allowed.\n');

    const said = 'No page is open, and the app keeps running because it was allowed to work in the background. Press Ctrl+C to stop it.\n';
    const background = await runUntilStarted(['run', file], data, undefined, (r) => r.stdout.includes(said));
    assert.equal(background.code, 0, background.stderr);
    assert.equal(background.stdout.split(said).length - 1, 1);
    assert.doesNotMatch(background.stderr, /no page open/);
  } finally {
    t.done();
  }
});

test('serve-mcp on the host writes only protocol messages to standard output', async () => {
  const t = tempDir();
  try {
    const file = 'examples/expense-agent/expense-agent.oad.json';
    const allowed = await run(['approve', file, '--data', t.dir, '--approve-all']);
    assert.equal(allowed.code, 0, allowed.stderr);
    const stdin = new PassThrough();
    let seen: RunResult = { code: -1, stdout: '', stderr: '' };
    const pending = run(['serve-mcp', file, '--data', t.dir], { stdin, onWrite: (r) => void (seen = r) });
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })}\n`);
    await waitFor(() => seen.stdout.includes('"id":1'), 'the answer to initialize');
    stdin.end();
    const r = await pending;
    assert.equal(r.code, 0, r.stderr);
    for (const line of r.stdout.split('\n').filter((l) => l !== '')) assert.equal(JSON.parse(line).jsonrpc, '2.0');
  } finally {
    t.done();
  }
});

test('what the host refuses about the people, the agent, the roles or the configuration is passed on in its words', async () => {
  const t = tempDir();
  try {
    const file = 'examples/purchase-approval/purchase-approval.oad.json';
    const cases: [string[], RegExp][] = [
      [['--person', 'ana', '--person', 'ana'], /^oad: Two people have the id ana\. \(host\.options\)\n$/],
      [['--person', 'ana lima'], /^oad: A person id must be letters, digits, dots, hyphens or underscores[^\n]*\(host\.options\)\n$/],
      [['--person', 'ana', '--agent-for', 'zed'], /^oad: The agent's person must be one of the people\. \(host\.options\)\n$/],
      [['--roles', 'Finance'], /^oad: You's roles must be a list of role names, such as manager\. \(host\.options\)\n$/],
    ];
    for (const [extra, message] of cases) {
      const r = await run(['run', file, '--data', t.dir, ...extra]);
      assert.equal(r.code, 2, `${extra.join(' ')}: ${r.stderr}`);
      assert.match(r.stderr, message);
      assert.equal(r.stdout, '');
    }
  } finally {
    t.done();
  }
});

const PURCHASE_FILE = 'examples/purchase-approval/purchase-approval.oad.json';
const APP_DIR = 'apps/com.example.purchase-approval';

/**
 * Runs `argv` against the real host and checks that it is refused before
 * anything starts: one line in the host's words, made safe, ending with the
 * host's code, the status of a usage error, nothing on standard output, and
 * the data directory as it was.
 */
async function refusedAtStart(argv: string[], data: string, words: string, code = 'host.options'): Promise<void> {
  const before = snapshotOf(data);
  const r = await run([...argv, '--data', data], { stdin: '' });
  assert.equal(r.code, 2, r.stderr);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, `oad: ${words} (${code})\n`, 'one line, and nothing that repeats it');
  assert.deepEqual(snapshotOf(data), before, 'nothing on disk changed');
}

/** Every file under `dir` with its content, or null when there is no such folder. */
function snapshotOf(dir: string): Record<string, string> | null {
  if (!existsSync(dir)) return null;
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir, { recursive: true }) as string[]) {
    const path = join(dir, name);
    if (statSync(path).isFile()) out[name] = readFileSync(path, 'utf8');
  }
  return out;
}

/** A data directory where `approve --approve-all` set the purchase approval example up, its owner the default person. */
async function setUp(dir: string): Promise<string> {
  const data = join(dir, 'data');
  const r = await run(['approve', PURCHASE_FILE, '--data', data, '--approve-all']);
  assert.equal(r.code, 0, r.stderr);
  return data;
}

test('configuration the app does not declare is refused at start in the host\'s words', async () => {
  const t = tempDir();
  try {
    for (const command of ['run', 'approve', 'serve-mcp']) {
      await refusedAtStart([command, PURCHASE_FILE, '--config', 'nothere.field=1'], join(t.dir, 'data'), 'The configuration value nothere.field is for nothere, which is not a capability of this app. It declares: people, notify, scheduler.');
    }
  } finally {
    t.done();
  }
});

test('a member given a role the owner does not hold is refused at start in the host\'s words', async () => {
  const t = tempDir();
  try {
    const people = join(t.dir, 'people.json');
    writeJson(people, [{ id: 'ana', name: 'Ana', roles: [] }, { id: 'fin', name: `Fin${String.fromCharCode(0x1b)}[2J`, roles: ['finance'] }]);
    await refusedAtStart(['run', PURCHASE_FILE, '--people', people], join(t.dir, 'data'), "Fin is given the role finance, which the owner, Ana, does not hold: a member's roles come from the owner's. Leave the owner's roles out so that the owner holds every role, or give the owner finance too.");
  } finally {
    t.done();
  }
});

test('a member given a role the app does not declare is refused at start in the host\'s words', async () => {
  const t = tempDir();
  try {
    const people = join(t.dir, 'people.json');
    writeJson(people, [{ id: 'ana', name: 'Ana' }, { id: 'fin', name: 'Fin', roles: ['boss'] }]);
    await refusedAtStart(['run', PURCHASE_FILE, '--people', people], join(t.dir, 'data'), 'Fin is given the role boss, which this app does not declare. It declares: finance.');
  } finally {
    t.done();
  }
});

test('a different first person on a data directory set up before is refused at start in the host\'s words', async () => {
  const t = tempDir();
  try {
    const data = await setUp(t.dir);
    await refusedAtStart(['run', PURCHASE_FILE, '--person', 'ana'], data, 'This app was set up in this data directory by local-user, who stays its owner: whoever set an app up here owns it for as long as its data is kept. Name local-user first among the people, or use another data directory.');
  } finally {
    t.done();
  }
});

test('different owner\'s roles on a data directory set up before are refused at start in the host\'s words', async () => {
  const t = tempDir();
  try {
    const data = await setUp(t.dir);
    const people = join(t.dir, 'people.json');
    writeJson(people, [{ id: 'local-user', name: 'You', roles: [] }]);
    await refusedAtStart(['run', PURCHASE_FILE, '--people', people], data, "The owner, You, holds every role the app declares. An owner's roles were set when the app was first set up here and do not change. Leave the owner's roles out, or give exactly those.");
  } finally {
    t.done();
  }
});

test('data an earlier version of the host wrote is refused at start in the host\'s words, by every command', async () => {
  const t = tempDir();
  try {
    const data = await setUp(t.dir);
    const records = join(data, APP_DIR, 'records.json');
    writeFileSync(records, `${JSON.stringify({ format: 'oad-records', version: 1, collections: [] })}\n`);
    const words = `${records} was written by an earlier version of this host, which this version does not read. Nothing was changed. To go on, move the app's folder ${join(data, APP_DIR)} somewhere else; the app then starts empty and asks for its permissions again.`;
    for (const command of ['run', 'approve', 'serve-mcp']) await refusedAtStart([command, PURCHASE_FILE], data, words, 'host.data');
  } finally {
    t.done();
  }
});

test('as the README and the help say: shared by several people, the owner sees the optional permissions on the one sheet as the app is set up, and closing it asks again', async () => {
  const { HeadlessPage } = await import('../../host/test/helpers.ts');
  const t = tempDir();
  let listener: ((signal: string) => void) | undefined;
  let seen: RunResult = { code: -1, stdout: '', stderr: '' };
  // Purchase approvals, with its escalation made optional: a required request and an optional one, both asked.
  const definition = JSON.parse(readFileSync(join(repo, 'examples/purchase-approval/purchase-approval.oad.json'), 'utf8')) as { grants: Record<string, { required?: boolean }> };
  definition.grants['escalateUnattended']!.required = false;
  writeJson(join(t.dir, 'app', 'purchase-approval.oad.json'), definition);
  writeFileSync(join(t.dir, 'app', 'sample-data.json'), readFileSync(join(repo, 'examples/purchase-approval/sample-data.json')));
  const pending = run(['run', join(t.dir, 'app', 'purchase-approval.oad.json'), '--person', 'ana:Ana', '--person', 'ben:Ben', '--data', join(t.dir, 'data')], {
    onSignal: (l) => {
      listener = l;
      return () => {};
    },
    onWrite: (r) => {
      seen = r;
    },
  });
  try {
    await waitFor(() => seen.stdout.includes('Press Ctrl+C to stop.\n'), 'the app to start');
    const url = /^ {2}Ana \(owner\) +(http:\S+)$/m.exec(seen.stdout)![1]!;
    const first = await HeadlessPage.open(url);
    const sheet = await first.nextRequest('approve');
    const requests = sheet['requests'] as { key: string; required: boolean }[];
    assert.deepEqual(requests.map((r) => [r.key, r.required]).sort(), [['escalateUnattended', false], ['notifyApprovers', true]], 'one sheet, the optional request on it');
    // Closed without an answer: nothing is decided, and the next page asks again.
    assert.equal(await first.answer(sheet['id'], {}), 204);
    await first.waitFor(() => first.status?.['state'] === 'unanswered', 10_000, 'the page to say nothing was answered');
    first.close();
    const again = await HeadlessPage.open(url);
    const asked = await again.nextRequest('approve');
    assert.deepEqual((asked['requests'] as { key: string }[]).map((r) => r.key).sort(), ['escalateUnattended', 'notifyApprovers']);
    again.close();
  } finally {
    listener?.('SIGINT');
    const r = await pending;
    t.done();
    assert.equal(r.code, 0, r.stderr);
  }
});
