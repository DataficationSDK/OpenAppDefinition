/** `oad author`, `oad guide` and `oad look`: the authoring package from the command line. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
/** A protocol version the server knows; the cli package does not depend on the SDK itself. */
const LATEST_PROTOCOL_VERSION = '2025-06-18';
import { desktopConfigPath } from '../src/commands/author.ts';
import { repo, run, tempDir, writeJson } from './helpers.ts';
import { main } from '../src/index.ts';
import type { AuthoringModule, Io } from '../src/types.ts';

const examples = join(repo, 'packages', 'authoring', 'guide', 'examples');
const water = join(examples, 'water.oad.json');
const NOW = '2026-11-24T09:00:00Z';

test('oad guide lists the topics and the examples, prints a topic, and refuses an unknown one with the list', async () => {
  const list = await run(['guide']);
  assert.equal(list.code, 0, list.stderr);
  assert.match(list.stdout, /^Topics \(oad guide <topic>\):\n {2}start {10}What an app is/);
  assert.match(list.stdout, /\nExamples, each a whole app \(oad guide --example <name>\):\n {2}water {10}Water today: Counts the glasses/);
  const topic = await run(['guide', 'state']);
  assert.equal(topic.code, 0);
  assert.match(topic.stdout, /^# State\n/);
  const unknown = await run(['guide', 'nope']);
  assert.equal(unknown.code, 2);
  assert.equal(unknown.stdout, '');
  assert.match(unknown.stderr, /^oad: there is no guide topic "nope"\. The topics:\n {2}start /);
  assert.equal((await run(['guide', 'state', 'views'])).code, 2);
});

test('oad guide --example prints an example\'s definition, and with --sample its sample document', async () => {
  const definition = await run(['guide', '--example', 'water']);
  assert.equal(definition.code, 0);
  assert.equal((JSON.parse(definition.stdout) as { id: string }).id, 'com.example.water');
  const sample = await run(['guide', '--example', 'weather', '--sample']);
  assert.equal(sample.code, 0);
  assert.ok(Object.hasOwn(JSON.parse(sample.stdout) as object, 'weather'));
  const none = await run(['guide', '--example', 'water', '--sample']);
  assert.equal(none.code, 1);
  assert.match(none.stderr, /the example water has no sample document/);
  const unknown = await run(['guide', '--example', 'nope']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /there is no guide example "nope"\. The examples:\n {2}water /);
  assert.equal((await run(['guide', 'state', '--example', 'water'])).code, 2);
  assert.equal((await run(['guide', '--sample'])).code, 2);
});

test('oad look prints the screens, does the acts in the order given, and says by its status whether a problem was seen', async () => {
  const plain = await run(['look', water, '--now', NOW]);
  assert.equal(plain.code, 0, plain.stderr);
  assert.match(plain.stdout, /^app com\.example\.water 1\.0\.0 "Water today"\nchecks: passed, no warnings\nlooking as: local-user "You", the owner/);
  const pressed = await run(['look', water, '--now', NOW, '--press', 'I drank a glass', '--press=I drank a glass']);
  assert.equal(pressed.code, 0);
  assert.match(pressed.stdout, /screen 3: press "I drank a glass"\n[\s\S]*"2 of 8 glasses"/);
  const missing = await run(['look', water, '--now', NOW, '--press', 'Nothing like this']);
  assert.equal(missing.code, 1, 'a problem line gives status 1');
  assert.match(missing.stdout, /problem: /);

  const { dir, done } = tempDir();
  try {
    const acts = join(dir, 'acts.json');
    writeJson(acts, [{ press: 'I drank a glass' }]);
    const fromFile = await run(['look', water, '--now', NOW, '--acts', acts, '--section', 'home', '--json']);
    // The water app has no main sections, so the section act gives a problem line, and the status says so.
    assert.equal(fromFile.code, 1, fromFile.stderr);
    const result = JSON.parse(fromFile.stdout) as { ok: boolean; screens: { after: string; problems: string[] }[] };
    assert.equal(result.screens[2]!.problems.length, 1);
    assert.equal(result.ok, true);
    assert.deepEqual(result.screens.map((s) => s.after), ['opened', 'press "I drank a glass"', 'section "home"']);
    const fromStdin = await run(['look', water, '--now', NOW, '--acts', '-', '--json'], { stdin: Readable.from([Buffer.from('[{"press":"I drank a glass"},{"press":"I drank a glass"}]')]) });
    assert.equal(fromStdin.code, 0, fromStdin.stderr);
    assert.equal((JSON.parse(fromStdin.stdout) as { screens: unknown[] }).screens.length, 3);
    writeJson(acts, { press: 'x' });
    const notList = await run(['look', water, '--acts', acts]);
    assert.equal(notList.code, 2);
    assert.match(notList.stderr, /must hold a JSON list of acts/);
    // A definition that fails its checks gives status 1 and its diagnostics.
    const broken = join(dir, 'broken.oad.json');
    const def = JSON.parse(readFileSync(water, 'utf8')) as { actions: { drink: Record<string, unknown> } };
    def.actions.drink['confirm'] = 'please';
    writeJson(broken, def);
    const failed = await run(['look', broken, '--json']);
    assert.equal(failed.code, 1);
    assert.equal((JSON.parse(failed.stdout) as { ok: boolean }).ok, false);
  } finally {
    done();
  }
  assert.equal((await run(['look', water, '--sample', 'x.json', '--no-sample'])).code, 2);
  assert.equal((await run(['look'])).code, 2);
});

test('oad look --show last prints only the last screen whole, and --show takes all or last', async () => {
  const last = await run(['look', water, '--now', NOW, '--press', 'I drank a glass', '--press', 'I drank a glass', '--show', 'last']);
  assert.equal(last.code, 0, last.stderr);
  assert.equal(last.stdout.match(/\(not printed: with show "last", only the last screen is printed whole\)/g)?.length, 2);
  assert.match(last.stdout, /screen 3: press "I drank a glass"\n[\s\S]*"2 of 8 glasses"/);
  const all = await run(['look', water, '--now', NOW, '--press', 'I drank a glass', '--show', 'all']);
  assert.doesNotMatch(all.stdout, /not printed/);
  const wrong = await run(['look', water, '--show', 'first']);
  assert.equal(wrong.code, 2);
  assert.match(wrong.stderr, /--show takes all or last/);
  assert.match((await run(['help', 'look'])).stdout, /--show <all\|last>/);
});

test('oad look takes people, whose screen to show, and the requests to decline', async () => {
  const groceries = join(examples, 'groceries.oad.json');
  const r = await run(['look', groceries, '--now', NOW, '--person', 'olu:Olu', '--person', 'ana:Ana:', '--as', 'ana', '--decline', 'nothing', '--json']);
  assert.equal(r.code === 0 || r.code === 1, true, r.stderr);
  const result = JSON.parse(r.stdout) as { ok: boolean; person: { id: string; owner: boolean } };
  assert.equal(result.ok, true);
  assert.deepEqual([result.person.id, result.person.owner], ['ana', false]);
  assert.equal((await run(['look', groceries, '--person', 'a:b:c:d'])).code, 2);
});

test('oad author --print-config prints the entry for an MCP client and says where the desktop app keeps it', async () => {
  const r = await run(['author', '--print-config', '--drafts', 'my-drafts'], { cwd: '/var' });
  assert.equal(r.code, 0, r.stderr);
  const config = JSON.parse(r.stdout) as { mcpServers: { 'oad-author': { command: string; args: string[] } } };
  const entry = config.mcpServers['oad-author'];
  assert.equal(entry.command, process.execPath);
  assert.equal(entry.args[0], resolve(repo, 'packages', 'cli', 'bin', 'oad.js'));
  assert.ok(existsSync(entry.args[0]!));
  assert.deepEqual(entry.args.slice(1), ['author', '--drafts', '/var/my-drafts']);
  assert.match(r.stderr, /^The Claude desktop app keeps this in .*claude_desktop_config\.json: add the "oad-author" entry to its "mcpServers", then restart the app\.\n$/);
  const plain = await run(['author', '--print-config'], { env: { HOME: '/home/someone' } });
  assert.deepEqual((JSON.parse(plain.stdout) as typeof config).mcpServers['oad-author'].args.slice(1), ['author']);
  assert.equal(desktopConfigPath('darwin', '/Users/a', undefined), '/Users/a/Library/Application Support/Claude/claude_desktop_config.json');
  assert.equal(desktopConfigPath('win32', 'C:\\Users\\a', 'C:\\Users\\a\\AppData\\Roaming'), 'C:\\Users\\a\\AppData\\Roaming\\Claude\\claude_desktop_config.json');
  assert.equal(desktopConfigPath('linux', '/home/a', undefined), '/home/a/.config/Claude/claude_desktop_config.json');
  assert.equal((await run(['author', 'extra'])).code, 2);
});

test('oad author answers an initialize over real pipes in a process of its own, and exits when its input ends', async () => {
  const { dir, done } = tempDir();
  try {
    const drafts = join(dir, 'drafts');
    const child = spawn(process.execPath, [join(repo, 'packages', 'cli', 'bin', 'oad.js'), 'author', '--drafts', drafts], { stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
    // Ended after a minute at most, whatever it is doing.
    const killer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    let stdout = '';
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    const exited = new Promise<number | null>((r) => child.on('exit', (code) => r(code)));
    const answered = new Promise<void>((r) => {
      child.stdout.setEncoding('utf8').on('data', (d: string) => {
        stdout += d;
        if (stdout.includes('\n')) r();
      });
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'cli-test', version: '1' } } })}\n`);
    await Promise.race([answered, exited]);
    const reply = JSON.parse(stdout.split('\n')[0]!) as { id: number; result: { serverInfo: { name: string }; instructions: string } };
    assert.equal(reply.id, 1);
    assert.equal(reply.result.serverInfo.name, 'oad-author');
    assert.match(reply.result.instructions, /Call guide before you write anything/);
    child.stdin.end();
    const code = await exited;
    clearTimeout(killer);
    assert.equal(code, 0, stderr);
    assert.equal(statSync(drafts).mode & 0o777, 0o700);
    assert.match(stderr, /serving the authoring tools over standard input and output/);
  } finally {
    done();
  }
});

test('the help names the three commands', async () => {
  const main = await run(['--help']);
  assert.match(main.stdout, /\n {2}author {18}serve the tools a model uses/);
  assert.match(main.stdout, /\n {2}guide \[<topic>\] {9}print the guide/);
  assert.match(main.stdout, /\n {2}look <file> {13}print an app's screens/);
  for (const command of ['author', 'guide', 'look']) {
    const r = await run(['help', command]);
    assert.equal(r.code, 0);
    assert.match(r.stdout, new RegExp(`^Usage: oad ${command}`));
  }
});

test('oad author --no-screen serves without the app\'s screen, keeps the flag in the printed entry, and the help says what it does', async () => {
  const given: Record<string, unknown>[] = [];
  const authoring = async (): Promise<AuthoringModule> =>
    ({
      serveAuthoringStdio: async (options: Record<string, unknown>) => {
        given.push(options);
        return { close: async () => {}, closed: Promise.resolve() };
      },
    }) as unknown as AuthoringModule;
  const io = (): Io => ({ stdout: () => {}, stderr: () => {}, stdin: Readable.from([]), cwd: '/var', isTTY: {}, env: { HOME: '/home/someone' }, authoring });
  assert.equal(await main(['author', '--no-screen', '--drafts', 'd'], io()), 0);
  assert.equal(await main(['author', '--drafts', 'd'], io()), 0);
  assert.equal(given.length, 2);
  assert.equal(given[0]!['screen'], false);
  assert.equal(given[0]!['drafts'], '/var/d');
  assert.equal('screen' in given[1]!, false);
  const printed = await run(['author', '--print-config', '--no-screen', '--drafts', 'my-drafts'], { cwd: '/var' });
  assert.deepEqual((JSON.parse(printed.stdout) as { mcpServers: { 'oad-author': { args: string[] } } }).mcpServers['oad-author'].args.slice(1), ['author', '--drafts', '/var/my-drafts', '--no-screen']);
  const plain = await run(['author', '--print-config'], { env: { HOME: '/home/someone' } });
  assert.deepEqual((JSON.parse(plain.stdout) as { mcpServers: { 'oad-author': { args: string[] } } }).mcpServers['oad-author'].args.slice(1), ['author']);
  const help = (await run(['help', 'author'])).stdout;
  assert.match(help, /\n {2}--no-screen {13}do not show the app's screen in the chat, for any\n {26}client; the tools answer in text only\n/);
  assert.match(help, /also show it in the chat\. Where the client\npasses on the calls of that page, the chat shows the app itself, running on\nthis computer, and what the app saves is kept in the drafts folder; where it\ndoes not, the chat shows a preview of the app on its sample data that keeps\nnothing\. The app is opened in the browser when the person asks for it\.\n/);
  assert.doesNotMatch(help, /started in the browser only when|\bserver\b|\bport\b|process|thread/);
});

test('look takes --language, the languages of the person looked as, read and refused as run reads them', async () => {
  const frontDesk = join(repo, 'examples', 'front-desk', 'front-desk.oad.json');
  const arabic = await run(['look', frontDesk, '--now', NOW, '--language', 'ar-EG,ar']);
  assert.equal(arabic.code, 0, arabic.stderr);
  assert.match(arabic.stdout, /^app com\.example\.front-desk 1\.0\.0 "مكتب الاستقبال"$/m);
  assert.match(arabic.stdout, /^language: ar for a reader of ar-EG, ar, right to left, numbers and dates written for ar-EG;/m);
  assert.match(arabic.stdout, /^sections: signIn "تسجيل الدخول", today "اليوم"$/m);

  const japanese = await run(['look', frontDesk, '--now', NOW, '--language', 'ja']);
  assert.equal(japanese.code, 0, japanese.stderr);
  assert.match(japanese.stdout, /^language: ja for a reader of ja, left to right, numbers and dates written for ja;/m);
  assert.match(japanese.stdout, /^sections: signIn "入館受付", today "本日"$/m);

  // Without the flag: the app's language for the look's locale.
  const plain = await run(['look', frontDesk, '--now', NOW]);
  assert.equal(plain.code, 0, plain.stderr);
  assert.match(plain.stdout, /^language: en, left to right, numbers and dates written for en-US;/m);
  assert.match(plain.stdout, /^sections: signIn "Sign in", today "Today"$/m);

  // The JSON result carries the same choice.
  const asJson = await run(['look', frontDesk, '--now', NOW, '--language', 'ja', '--json']);
  assert.equal(asJson.code, 0, asJson.stderr);
  assert.match(asJson.stdout, /"ja"/);

  for (const bad of ['ar_EG', 'en-us', 'ar,', 'a,b,c,d,e,f,g,h,i'.replace(/[a-i]/g, (c) => `${c}${c}`)]) {
    const refused = await run(['look', frontDesk, '--language', bad]);
    assert.equal(refused.code, 2, bad);
    assert.match(refused.stderr, /--language takes 1 to 8 language tags/, bad);
  }
  const help = await run(['look', '--help']);
  assert.match(help.stdout, /--language <tag,tag>/);
});
