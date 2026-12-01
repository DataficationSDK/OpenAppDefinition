/**
 * `fetchBytes` before it connects: what it refuses from the address alone or
 * from what the resolver gives, so that nothing that is not on the public
 * internet is ever contacted. None of these tests opens a connection; the
 * connection opener they give fails the test if it is called.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchBytes, isPublicAddress } from '../src/fetch-bytes.ts';
import { PUBLIC_V4, PUBLIC_V6, neverConnect, optionsFor, publicNames, table } from './fetch-bytes-fixtures.ts';

/** IPv4 addresses in every range that is not the public internet. */
const NOT_PUBLIC_V4 = [
  '0.0.0.0', // unspecified, this network
  '0.1.2.3',
  '10.0.0.1', // private
  '10.255.255.255',
  '100.64.0.1', // carrier-grade NAT
  '100.127.255.254',
  '127.0.0.1', // loopback
  '127.255.0.1',
  '169.254.169.254', // link-local, where cloud metadata services answer
  '172.16.0.1', // private
  '172.31.255.255',
  '192.0.0.8', // protocol assignments
  '192.0.2.1', // documentation
  '192.88.99.1', // relay anycast
  '192.168.1.1', // private
  '198.18.0.1', // benchmarking
  '198.19.255.255',
  '198.51.100.7', // documentation
  '203.0.113.9', // documentation
  '224.0.0.1', // multicast
  '239.255.255.250',
  '240.0.0.1', // reserved
  '255.255.255.255', // broadcast
];

/** IPv6 addresses in every range that is not the public internet, IPv4 written inside IPv6 among them. */
const NOT_PUBLIC_V6 = [
  '::', // unspecified
  '::1', // loopback
  '::ffff:127.0.0.1', // IPv4-mapped loopback
  '::ffff:7f00:1', // the same, in hexadecimal
  '::ffff:10.1.2.3', // IPv4-mapped private
  '::ffff:169.254.169.254', // IPv4-mapped link-local
  '::ffff:100.64.0.1', // IPv4-mapped carrier-grade NAT
  '::127.0.0.1', // IPv4-compatible
  '::ffff:0:127.0.0.1', // IPv4-translated
  '::ffff:0:5db8:d822', // IPv4-translated, even of a public address
  '64:ff9b::127.0.0.1', // NAT64 of loopback
  '64:ff9b::c0a8:101', // NAT64 of 192.168.1.1
  '64:ff9b:1::5db8:d822', // local-use NAT64
  '100::1', // discard
  '2001::1', // Teredo
  '2001:0:4136:e378:8000:63bf:3fff:fdd2', // Teredo
  '2001:2::1', // benchmarking
  '2001:10::1', // ORCHID
  '2001:db8::1', // documentation
  '3fff::1', // documentation
  '2002:7f00:1::1', // 6to4 of loopback
  '2002:c0a8:101::1', // 6to4 of 192.168.1.1
  '2002:a9fe:a9fe::1', // 6to4 of 169.254.169.254
  'fc00::1', // unique local
  'fd12:3456:789a::1',
  'fe80::1', // link-local
  'fe80::1%en0', // link-local with a zone
  '2a00:1450:4001:80b::200e%en0', // a zone, even on a global address
  'fec0::1', // site-local
  'ff02::1', // multicast
  '4000::1', // outside global unicast
  'e000::1',
];

const PUBLIC = [PUBLIC_V4, '8.8.8.8', '1.1.1.1', '172.15.255.255', '172.32.0.1', '100.63.255.255', '100.128.0.1', '192.0.1.1', '198.20.0.1', '223.255.255.254', PUBLIC_V6, '2a00:1450:4001:80b::200e', '2001:200::1', '::ffff:93.184.216.34', '::ffff:5db8:d822', '64:ff9b::93.184.216.34', '2002:5db8:d822::1', '3fff:1000::1'];

test('isPublicAddress: every range that is not the public internet is refused, in both families', () => {
  for (const a of [...NOT_PUBLIC_V4, ...NOT_PUBLIC_V6]) assert.equal(isPublicAddress(a), false, a);
});

test('isPublicAddress: public addresses are taken, also IPv4 written inside IPv6 when that IPv4 address is public', () => {
  for (const a of PUBLIC) assert.equal(isPublicAddress(a), true, a);
});

test('isPublicAddress: what is not an address is not public', () => {
  for (const a of ['', 'example.com', '1.2.3', '1.2.3.4.5', '256.1.1.1', '::g', '1::2::3', '[::1]', '0x7f.1']) assert.equal(isPublicAddress(a), false, a);
});

async function refusedBeforeConnecting(address: string, code: string, names = publicNames()) {
  const lead = neverConnect();
  const result = await fetchBytes(address, optionsFor(lead, names));
  assert.equal(result.ok, false, address);
  if (!result.ok) assert.equal(result.code, code, `${address}: ${result.message}`);
  assert.equal(lead.asked.length, 0, `${address}: no connection is opened`);
  return { result, names };
}

test('fetchBytes: switched off, nothing is resolved or contacted', async () => {
  const names = publicNames();
  const lead = neverConnect();
  for (const allowed of [false, undefined, 'yes', 1]) {
    const result = await fetchBytes('https://pictures.example.com/a.png', { ...optionsFor(lead, names), allowed: allowed as boolean });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.code, 'off');
      assert.match(result.message, /switched off/);
    }
  }
  assert.equal(names.asked.length, 0);
  assert.equal(lead.asked.length, 0);
  // Not even an address that is not one is looked at.
  const garbage = await fetchBytes(42, { allowed: false, hosts: 'any', maxBytes: 10 });
  assert.equal(garbage.ok === false && garbage.code, 'off');
});

test('fetchBytes: only https', async () => {
  for (const address of ['http://pictures.example.com/a.png', 'ftp://pictures.example.com/a.png', 'file:///etc/passwd', 'data:image/png;base64,AAAA', 'ws://pictures.example.com/', 'HTTP://pictures.example.com/']) {
    const { names } = await refusedBeforeConnecting(address, 'not-https');
    assert.equal(names.asked.length, 0, address);
  }
});

test('fetchBytes: no user name or password in the address', async () => {
  for (const address of ['https://user:secret@pictures.example.com/a.png', 'https://user@pictures.example.com/a.png', 'https://:secret@pictures.example.com/a.png']) {
    const { result, names } = await refusedBeforeConnecting(address, 'bad-address');
    assert.equal(names.asked.length, 0, address);
    assert.equal(result.ok === false && result.message.includes('secret'), false, 'the refusal does not repeat the password');
  }
});

test('fetchBytes: what is not a complete address is refused', async () => {
  for (const address of [42, '', 'pictures.example.com/a.png', '/a.png', 'https://', `https://pictures.example.com/${'a'.repeat(9000)}`, 'https://pictures.example.com:0/']) {
    await refusedBeforeConnecting(address as string, 'bad-address');
  }
});

test('fetchBytes: every non-public IP literal is refused without resolving or connecting', async () => {
  const literals = [
    ...NOT_PUBLIC_V4.map((a) => `https://${a}/x.png`),
    ...NOT_PUBLIC_V6.filter((a) => !a.includes('%')).map((a) => `https://[${a}]/x.png`),
    // Other ways of writing loopback that the address parser turns into 127.0.0.1.
    'https://127.1/x.png',
    'https://0x7f.1/x.png',
    'https://0x7f000001/x.png',
    'https://2130706433/x.png',
    'https://0177.0.0.1/x.png',
    'https://[::ffff:127.0.0.1]:8443/x.png',
    'https://[0:0:0:0:0:ffff:7f00:0001]/x.png',
  ];
  for (const address of literals) {
    const { names } = await refusedBeforeConnecting(address, 'not-public');
    assert.equal(names.asked.length, 0, address);
  }
});

test('fetchBytes: names used only on this computer or private networks are refused without resolving them', async () => {
  for (const address of ['https://localhost/x.png', 'https://LOCALHOST./x.png', 'https://a.localhost/x.png', 'https://printer.local/x.png', 'https://db.internal/x.png', 'https://router.home.arpa/x.png', 'https://intranet/x.png', 'https://nas.lan/x.png']) {
    const names = table({});
    await refusedBeforeConnecting(address, 'not-public', names);
    assert.deepEqual(names.asked, [], address);
  }
});

test('fetchBytes: a name that resolves to any non-public address is refused as not found on the public internet, in both families', async () => {
  for (const a of [...NOT_PUBLIC_V4, ...NOT_PUBLIC_V6]) {
    const names = table({ 'pictures.example.com': [a] });
    await refusedBeforeConnecting('https://pictures.example.com/x.png', 'no-name', names);
    assert.deepEqual(names.asked, ['pictures.example.com'], a);
  }
});

test('fetchBytes: a name that resolves to one public and one private address is refused, whichever comes first', async () => {
  for (const found of [[PUBLIC_V4, '10.0.0.5'], ['10.0.0.5', PUBLIC_V4], [PUBLIC_V6, '::1'], [PUBLIC_V4, PUBLIC_V6, 'fd00::1'], [PUBLIC_V4, 'not an address']]) {
    await refusedBeforeConnecting('https://pictures.example.com/x.png', 'no-name', table({ 'pictures.example.com': found }));
  }
});

test('fetchBytes: a name that cannot be resolved, or resolves to nothing, is refused as not found', async () => {
  await refusedBeforeConnecting('https://missing.example.com/x.png', 'no-name', table({}));
  await refusedBeforeConnecting('https://pictures.example.com/x.png', 'no-name', table({ 'pictures.example.com': [] }));
});

test('fetchBytes: a name on the person\'s own network and a name that does not exist cannot be told apart', async () => {
  const inside = await refusedBeforeConnecting('https://wiki.example.com/x.png', 'no-name', table({ 'wiki.example.com': ['10.1.2.3'] }));
  const nowhere = await refusedBeforeConnecting('https://wiki.example.com/x.png', 'no-name', table({}));
  const mixed = await refusedBeforeConnecting('https://wiki.example.com/x.png', 'no-name', table({ 'wiki.example.com': [PUBLIC_V4, 'fd00::7'] }));
  assert.deepEqual(inside.result, nowhere.result);
  assert.deepEqual(mixed.result, nowhere.result);
  assert.equal(nowhere.result.ok === false && nowhere.result.message, 'The host name was not found on the public internet, so nothing was fetched.');
});

/** Fetches `address` with `hosts`, never connecting; gives the result and the names the resolver was asked for. */
async function withHosts(address: string, hosts: unknown) {
  const names = table({ 'upload.wikimedia.org': ['10.0.0.1'], 'a.b.upload.wikimedia.org': ['10.0.0.1'], 'pictures.example.com': ['10.0.0.1'], 'xn--bcher-kva.example': ['10.0.0.1'] });
  const lead = neverConnect();
  const result = await fetchBytes(address, { ...optionsFor(lead, names), hosts: hosts as 'any' });
  assert.equal(lead.asked.length, 0);
  return { result, asked: names.asked };
}

function codeOf(result: { ok: boolean; code?: string }): string | undefined {
  return result.ok ? undefined : result.code;
}

test('hosts: only hosts on the list are fetched from, checked before anything is resolved', async () => {
  const list = ['.wikimedia.org', 'Pictures.Example.COM.', 'bücher.example'];
  // Taken by the list: they go on to be resolved (here to a private address, so nothing is contacted).
  for (const address of ['https://upload.wikimedia.org/a.png', 'https://a.b.upload.wikimedia.org/a.png', 'https://UPLOAD.wikimedia.org./a.png', 'https://pictures.example.com/a.png', 'https://pictures.example.com:8443/a.png', 'https://bücher.example/a.png', 'https://xn--bcher-kva.example/a.png']) {
    const { result, asked } = await withHosts(address, list);
    assert.equal(codeOf(result), 'no-name', address);
    assert.equal(asked.length, 1, address);
  }
  // Not taken: refused before the name is looked up.
  for (const address of ['https://wikimedia.org/a.png', 'https://evilwikimedia.org/a.png', 'https://upload.wikimedia.org.evil.example/a.png', 'https://example.com/a.png', 'https://www.pictures.example.com/a.png', 'https://bucher.example/a.png']) {
    const { result, asked } = await withHosts(address, list);
    assert.equal(codeOf(result), 'not-listed', address);
    assert.deepEqual(asked, [], address);
  }
});

test('hosts: an IP literal only when the list holds it; a suffix entry never takes a literal', async () => {
  const cases: [string, unknown, string][] = [
    ['https://93.184.216.34/a.png', ['.34', '.216.34', 'example.com'], 'not-listed'],
    ['https://93.184.216.35/a.png', ['93.184.216.34'], 'not-listed'],
    ['https://93.184.216.34/a.png', ['93.184.216.34'], 'no-connection'],
    ['https://[2606:2800:220:1:248:1893:25c8:1946]/a.png', ['[2606:2800:220:1:248:1893:25c8:1946]'], 'no-connection'],
    ['https://[2606:2800:220:1:248:1893:25c8:1946]/a.png', ['2606:2800:220:1:248:1893:25C8:1946'], 'no-connection'],
    ['https://[2606:2800:220:1:248:1893:25c8:1947]/a.png', ['2606:2800:220:1:248:1893:25c8:1946'], 'not-listed'],
    ['https://127.0.0.1/a.png', ['127.0.0.1'], 'not-public'],
    ['https://127.0.0.1/a.png', 'any', 'not-public'],
    ['https://127.0.0.1/a.png', ['example.com'], 'not-listed'],
  ];
  for (const [address, hosts, code] of cases) {
    const lead = neverConnect();
    const result = await fetchBytes(address, { ...optionsFor(lead, table({})), hosts: hosts as 'any' });
    assert.equal(codeOf(result), code, `${address} with ${JSON.stringify(hosts)}`);
  }
});

test('hosts: the scheme and credentials are checked first; an empty list, or no list, refuses every address', async () => {
  assert.equal(codeOf((await withHosts('http://example.com/a.png', ['.wikimedia.org'])).result), 'not-https');
  assert.equal(codeOf((await withHosts('https://u:p@example.com/a.png', ['.wikimedia.org'])).result), 'bad-address');
  for (const hosts of [[], undefined, 'all', ['', '.', 'https://x.example/', 'a b', 'x.example:443', 42]]) {
    const { result, asked } = await withHosts('https://upload.wikimedia.org/a.png', hosts);
    assert.equal(codeOf(result), 'not-listed', JSON.stringify(hosts));
    assert.deepEqual(asked, []);
  }
  const empty = await withHosts('https://upload.wikimedia.org/a.png', []);
  assert.equal(empty.result.ok === false && empty.result.message, 'No hosts are on the list of hosts fetched from, so nothing was fetched.');
});

test('hosts: the refusal names the first 12 hosts, then how many more', async () => {
  const few = await withHosts('https://example.com/a.png', ['.wikimedia.org', 'pictures.example.com']);
  assert.equal(few.result.ok === false && few.result.message, 'Only these hosts are fetched from: .wikimedia.org, pictures.example.com; this address is on another host, so nothing was fetched.');
  const many = Array.from({ length: 15 }, (_, i) => `h${i}.example.com`);
  const lots = await withHosts('https://example.com/a.png', many);
  const said = lots.result.ok === false ? lots.result.message : '';
  assert.ok(said.includes('h0.example.com, h1.example.com'), said);
  assert.ok(said.includes('h11.example.com and 3 more;'), said);
  assert.ok(!said.includes('h12.example.com'), said);
});

test('fetchBytes: a resolver that never answers is given up at the total time, leaving no timer', async () => {
  const before = process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
  const lead = neverConnect();
  const started = Date.now();
  const result = await fetchBytes('https://pictures.example.com/x.png', { allowed: true, hosts: 'any', maxBytes: 10, totalMs: 300, testOnly: { resolve: () => new Promise(() => {}), connect: lead.connect } });
  assert.equal(result.ok === false && result.code, 'timeout');
  assert.ok(Date.now() - started < 2000);
  assert.equal(process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length, before);
  assert.equal(lead.asked.length, 0);
});

test('fetchBytes: a resolver or connection opener that throws gives a refusal, never an exception', async () => {
  const throwing = await fetchBytes('https://pictures.example.com/x.png', { allowed: true, hosts: 'any', maxBytes: 10, testOnly: { resolve: () => { throw new Error('boom'); } } });
  assert.equal(throwing.ok === false && throwing.code, 'no-name');
  const names = publicNames();
  const lead = neverConnect();
  const result = await fetchBytes('https://pictures.example.com/x.png', optionsFor(lead, names));
  assert.equal(result.ok === false && result.code, 'no-connection');
  assert.equal(lead.asked.length, 1);
  assert.equal((await fetchBytes('https://pictures.example.com/x.png', null as never)).ok, false);
});
