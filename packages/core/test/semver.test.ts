import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, isValidRange, maxSatisfying, parseVersion, satisfies } from '../src/semver.ts';

test('parseVersion accepts strict semver 2.0.0', () => {
  assert.deepEqual(parseVersion('1.2.3'), { major: 1, minor: 2, patch: 3, prerelease: [], build: [], raw: '1.2.3' });
  const v = parseVersion('1.0.0-alpha.1+build.5');
  assert.deepEqual(v?.prerelease, ['alpha', 1]);
  assert.deepEqual(v?.build, ['build', '5']);
  assert.ok(parseVersion('0.0.0-0'));
});

test('parseVersion rejects everything else', () => {
  for (const bad of ['', '1', '1.2', 'v1.2.3', ' 1.2.3', '1.2.3 ', '01.2.3', '1.02.3', '1.2.3-01', '1.2.3-', '1.2.3+', '1.2.3-a..b', '9007199254740993.0.0', 'x.1.2']) {
    assert.equal(parseVersion(bad), undefined, bad);
  }
  assert.equal(parseVersion(42 as unknown as string), undefined);
  assert.equal(parseVersion('1.2.3-' + 'a'.repeat(1000)), undefined);
});

test('compareVersions follows semver precedence', () => {
  const ordered = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '1.1.0', '2.0.0'];
  for (let i = 0; i < ordered.length - 1; i++) {
    assert.equal(compareVersions(ordered[i]!, ordered[i + 1]!), -1, `${ordered[i]} < ${ordered[i + 1]}`);
    assert.equal(compareVersions(ordered[i + 1]!, ordered[i]!), 1);
  }
  assert.equal(compareVersions('1.0.0+a', '1.0.0+b'), 0);
  assert.equal(compareVersions('10.0.0', '9.0.0'), 1);
});

test('compareVersions throws TypeError on an unparsable string', () => {
  assert.throws(() => compareVersions('nope', '1.0.0'), TypeError);
});

const cases: [string, string, boolean][] = [
  ['1.2.3', '1.2.3', true],
  ['1.2.4', '1.2.3', false],
  ['1.2.3', '=1.2.3', true],
  ['1.2.3', '>=1.2.0 <2.0.0', true],
  ['2.0.0', '>=1.2.0 <2.0.0', false],
  ['1.9.9', '^1.2.0', true],
  ['2.0.0', '^1.2.0', false],
  ['1.1.9', '^1.2.0', false],
  ['0.2.5', '^0.2.3', true],
  ['0.3.0', '^0.2.3', false],
  ['0.0.3', '^0.0.3', true],
  ['0.0.4', '^0.0.3', false],
  ['0.0.9', '^0.0', true],
  ['0.1.0', '^0.0', false],
  ['0.9.0', '^0', true],
  ['1.0.0', '^0', false],
  ['0.1.5', '^0.1.x', true],
  ['1.2.9', '~1.2.3', true],
  ['1.3.0', '~1.2.3', false],
  ['1.2.2', '~1.2.3', false],
  ['1.9.0', '~1', true],
  ['2.0.0', '~1', false],
  ['1.2.0', '~1.2', true],
  ['1.5.0', '1.x', true],
  ['2.0.0', '1.x', false],
  ['1.2.7', '1.2.*', true],
  ['1.3.0', '1.2.X', false],
  ['5.0.0', '*', true],
  ['5.0.0', 'x', true],
  ['0.0.0', '*', true],
  ['1.0.0', '>1', false],
  ['2.0.0', '>1', true],
  ['1.3.0', '>1.2', true],
  ['1.2.9', '>1.2', false],
  ['0.9.9', '<1', true],
  ['1.0.0', '<1', false],
  ['1.9.0', '<=1', true],
  ['2.0.0', '<=1', false],
  ['1.2.9', '<=1.2', true],
  ['1.3.0', '<=1.2', false],
  ['1.0.0', '>*', false],
  ['1.0.0', '<*', false],
  ['1.2.3', '1.2.3 - 2.3.4', true],
  ['2.3.4', '1.2.3 - 2.3.4', true],
  ['2.3.5', '1.2.3 - 2.3.4', false],
  ['1.2.0', '1.2 - 2.3.4', true],
  ['2.3.9', '1.2.3 - 2.3', true],
  ['2.4.0', '1.2.3 - 2.3', false],
  ['2.9.9', '1.2.3 - 2', true],
  ['3.0.0', '1.2.3 - 2', false],
  ['1.5.0', '1.x || 2.0.0 - 2.3.0', true],
  ['2.2.0', '1.x || 2.0.0 - 2.3.0', true],
  ['2.4.0', '1.x || 2.0.0 - 2.3.0', false],
  ['3.1.0', '^1.0.0 || ^3.0.0', true],
  ['1.2.3-beta.2', '>=1.2.3-beta.1 <1.3.0', true],
  ['1.2.4-beta.2', '>=1.2.3-beta.1 <1.3.0', false],
  ['1.0.0-beta', '*', false],
  ['1.0.0-beta', '^1.0.0', false],
  ['1.0.0-beta.2', '^1.0.0-beta.1', true],
  ['1.0.1-beta', '^1.0.0-beta.1', false],
  ['2.0.0-beta', '^1.0.0', false],
  ['1.2.3-rc.1', '~1.2.3-beta', true],
  ['1.2.3+build', '1.2.3', true],
  ['1.2.3', '1.2.3+meta', true],
];

for (const [version, range, expected] of cases) {
  test(`satisfies(${version}, ${range}) is ${expected}`, () => {
    assert.equal(satisfies(version, range), expected);
  });
}

test('isValidRange accepts the range syntax', () => {
  for (const r of ['1.2.3', '^0.1.0', '~1', '>=1.0.0 <2.0.0', '1.x || 2.0.0 - 2.3.0', '*', 'X', '1.2.3-beta.1', '<=1.2', '>=*']) {
    assert.ok(isValidRange(r), r);
  }
});

test('isValidRange rejects malformed ranges without throwing', () => {
  for (const r of ['', ' ', 'latest', '^^1.0.0', '>= 1.0.0', '1.0.0  2.0.0', '1.0.0||2.0.0', '1 - 2 - 3', 'v1.2.3', '01.2.3', '1.2.3.4', '~>1.0', '1.0.0 || ', '9007199254740993', 'x'.repeat(2000)]) {
    assert.equal(isValidRange(r), false, r);
    assert.equal(satisfies('1.0.0', r), false, r);
  }
  assert.equal(isValidRange(null as unknown as string), false);
  assert.equal(satisfies(null as unknown as string, '*'), false);
});

test('maxSatisfying picks the highest matching version', () => {
  const versions = ['1.0.0', '1.2.0', '1.10.0', '2.0.0', '2.0.0-beta', 'garbage', '1.9.9'];
  assert.equal(maxSatisfying(versions, '^1.0.0'), '1.10.0');
  assert.equal(maxSatisfying(versions, '>=2.0.0-beta'), '2.0.0');
  assert.equal(maxSatisfying(versions, '~1.2'), '1.2.0');
  assert.equal(maxSatisfying(versions, '^3.0.0'), undefined);
  assert.equal(maxSatisfying(versions, 'bad range'), undefined);
  assert.equal(maxSatisfying('nope' as unknown as string[], '*'), undefined);
});

test('isValidRange agrees with the schema pattern for semverRange', async () => {
  const { readFileSync } = await import('node:fs');
  const common = JSON.parse(readFileSync(new URL('../../../spec/0.1/schema/common.schema.json', import.meta.url), 'utf8'));
  const pattern = new RegExp(common.$defs.semverRange.pattern, 'u');
  const corpus = [
    '1.2.3', '^1.2.3', '~1.2', '1.x', '1.X.x', '*', 'x', '>=1.0.0 <2.0.0', '1 - 2', '1.2.3 - 2.3.4', '1.x || >=2.5.0 || 5.0.0 - 7.2.3',
    '1.2.3-beta.1+b', '=1.0.0', '<1', '<=1.2', '>1.2.3-rc', '^0.0.1', '~0.1.x', '>= 1.0.0', '1.0.0 - ', ' 1.0.0', '1.0.0 ', '1.0.0||2.0.0',
    '^ 1.0.0', 'v1', '1.2.3.4', '01', '1.2.03', '~>1.0', '', 'latest', '1.0.0-', '1.0.0 - 2.0.0 - 3.0.0', '1 2', '^1 ~2', '1.2.3-01',
  ];
  for (const r of corpus) assert.equal(isValidRange(r), pattern.test(r), r);
});
