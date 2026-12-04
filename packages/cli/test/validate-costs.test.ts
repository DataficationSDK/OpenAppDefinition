/**
 * `oad validate --costs`: a definition that passes its checks has its first
 * screen drawn once in memory, and an expression that used more than 80
 * percent of the cost budget of one expression, or ran out of it, is a
 * warning. Without `--costs` nothing is drawn, and a file without such an
 * expression prints the same either way.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { look } from '@openappdefinition/authoring';
import { repo, run, tempDir, writeJson } from './helpers.ts';

const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };
const SCENE = '/surfaces/visual/views/home/body/children/1/props/scene';

/**
 * A canvas whose scene builds a list of `n` numbers before it draws one
 * square: about two cost units for each number, so the size of the list sets
 * what the scene costs.
 */
function squareApp(n: number): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.square',
    version: '1.0.0',
    meta: { name: 'Square', description: 'One square on a canvas.' },
    uses: { catalogs: { core: CORE } },
    state: { step: { type: 'integer', initial: 0, description: 'Steps taken.' } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Square',
            body: {
              control: 'core:stack',
              children: [
                { control: 'core:text', props: { value: '=`Step ${state.step}`' } },
                { control: 'core:canvas', props: { label: 'Board', aspect: 2, scene: `=size(range(${n})) > state.step ? [{kind: 'rect', x: 0.1, y: 0.1, width: 0.2, height: 0.2, fill: 'accent'}] : []` } },
              ],
            },
          },
        },
      },
    },
  };
}

/** About 89 percent of the budget, more than it, and a few hundred units. */
const NEAR = 44_500;
const OVER = 52_000;
const CHEAP = 100;

function exampleApps(): string[] {
  return readdirSync(join(repo, 'examples'))
    .filter((name) => existsSync(join(repo, 'examples', name, `${name}.oad.json`)))
    .sort();
}

test('--costs warns about a scene that used more than 80 percent of its budget on the first screen, and the exit status stays that of a warning', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, 'square.oad.json');
    writeJson(file, squareApp(NEAR));
    const r = await run(['validate', '--costs', file]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, '');
    const lines = r.stdout.split('\n');
    assert.equal(lines.length, 3);
    assert.match(
      lines[0]!,
      /^ {2}warning expression\.cost at \/surfaces\/visual\/views\/home\/body\/children\/1\/props\/scene: the scene of "Board" used 89,\d{3} of the 100,000 cost units one expression may use \(89 percent\) when the first screen was drawn; a frame that needs more is not drawn, so an animation stutters, and a canvas whose scene cannot be drawn at all shows a placeholder\. Move what is the same on every frame into a derived state entry/,
    );
    assert.equal(lines[1], `${file}: definition passes (0 errors, 1 warning)`);
    // A warning of the costs counts as every warning does: a failure only with --strict.
    const strict = await run(['validate', '--costs', '--strict', file]);
    assert.equal(strict.code, 1);
    assert.match(strict.stdout, /definition fails \(0 errors, 1 warning\) \(warnings count as failures with --strict\)\n$/);
    // Without --costs nothing is drawn.
    const plain = await run(['validate', file]);
    assert.equal(plain.code, 0);
    assert.equal(plain.stdout, `${file}: definition passes (0 errors, 0 warnings)\n`);
  } finally {
    t.done();
  }
});

test('--costs says when an expression ran out of its budget on the first screen', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, 'square.oad.json');
    writeJson(file, squareApp(OVER));
    const r = await run(['validate', '--costs', file]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^ {2}warning expression\.cost at \/surfaces\/visual\/views\/home\/body\/children\/1\/props\/scene: the scene of "Board" needed more than the 100,000 cost units one expression may use when the first screen was drawn, so it failed; a frame that needs more is not drawn/);
    assert.match(r.stdout, /: definition passes \(0 errors, 1 warning\)\n$/);
    const json = JSON.parse((await run(['validate', '--costs', '--json', file])).stdout) as { files: { warnings: number; diagnostics: { code: string; pointer: string }[]; costs?: unknown }[] };
    assert.equal(json.files[0]!.warnings, 1);
    assert.deepEqual(json.files[0]!.diagnostics.map((d) => [d.code, d.pointer]), [['expression.cost', SCENE]]);
    assert.deepEqual(Object.keys(json.files[0]!.costs as object).sort(), ['drawn', 'evaluations']);
  } finally {
    t.done();
  }
});

test('a definition that fails its checks is not drawn', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, 'square.oad.json');
    const app = squareApp(OVER);
    (app['state'] as Record<string, unknown>)['broken'] = { type: 'integer', initial: 'not a number', description: 'Wrong.' };
    writeJson(file, app);
    const r = await run(['validate', '--costs', '--json', file]);
    assert.equal(r.code, 1);
    const json = JSON.parse(r.stdout) as { files: { errors: number; diagnostics: { code: string }[]; costs?: unknown }[] };
    assert.ok(json.files[0]!.errors > 0);
    assert.ok(json.files[0]!.diagnostics.every((d) => d.code !== 'expression.cost'));
    assert.equal(json.files[0]!.costs, undefined);
  } finally {
    t.done();
  }
});

test('--costs prints what plain validate prints, byte for byte, for a cheap app and for every example of the repository', async () => {
  const t = tempDir();
  try {
    const cheap = join(t.dir, 'square.oad.json');
    writeJson(cheap, squareApp(CHEAP));
    const files: [string, string[]][] = [[cheap, []], ...exampleApps().map((name): [string, string[]] => [`examples/${name}/${name}.oad.json`, name === 'trip-planner' ? ['--registry', 'examples/trip-savings'] : []])];
    for (const [file, extra] of files) {
      const plain = await run(['validate', ...extra, file]);
      const costs = await run(['validate', '--costs', ...extra, file]);
      assert.equal(costs.code, plain.code, file);
      assert.equal(costs.stdout, plain.stdout, file);
      assert.equal(costs.stderr, plain.stderr, file);
      assert.match(plain.stdout, /: definition passes \(/, file);
    }
  } finally {
    t.done();
  }
});

test('--costs gives the same costs as the look of the authoring tools for the same app', async () => {
  const t = tempDir();
  try {
    for (const n of [NEAR, OVER]) {
      const file = join(t.dir, `square-${n}.oad.json`);
      writeJson(file, squareApp(n));
      const looked = await look({ definition: file, sample: false }, { show: 'last', timeoutMs: 20_000 });
      assert.ok(looked.ok, looked.failure);
      assert.equal(looked.costs?.length, 1, JSON.stringify(looked.costs));
      const checked = JSON.parse((await run(['validate', '--costs', '--json', file])).stdout) as { files: { diagnostics: { code: string; message: string }[] }[] };
      const warned = checked.files[0]!.diagnostics.filter((d) => d.code === 'expression.cost');
      assert.equal(warned.length, 1);
      const used = (text: string): string | undefined => /used ([\d,]+) of the 100,000 cost units/.exec(text)?.[1];
      if (n === NEAR) {
        assert.ok(used(looked.costs![0]!) !== undefined, looked.costs![0]);
        assert.equal(used(warned[0]!.message), used(looked.costs![0]!));
      } else {
        assert.match(looked.costs![0]!, /needed more than the 100,000 cost units one expression may use/);
        assert.match(warned[0]!.message, /needed more than the 100,000 cost units one expression may use/);
      }
      // Both name the same place.
      assert.ok(looked.costs![0]!.startsWith(`the scene of "Board" (${SCENE})`), looked.costs![0]);
      assert.ok(warned[0]!.message.startsWith('the scene of "Board" '));
    }
  } finally {
    t.done();
  }
});
