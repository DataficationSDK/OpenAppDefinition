import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FLOOR_ASSET_BYTES, FLOOR_ASSET_DATA_CHARS, digestBytesSync, encodeBase64, makeAssetEntry, withoutAssetData } from '@openappdefinition/core';
import { agentManifest, explain, explainChange, renderChange, renderExplanation } from '../src/index.ts';
import type { ChangeExplanation } from '../src/index.ts';
import { gif, jpeg, png, pngOfLength } from '../../core/test/pictures.ts';
import { linkWith } from './load.ts';

type Def = Record<string, unknown>;

function entry(bytes: Uint8Array, withData = true): Def {
  const made = makeAssetEntry(bytes, { withData });
  assert.ok(made.ok);
  return { ...made.entry };
}

// The largest asset every host accepts: 786,432 bytes, 1,048,576 characters of base64.
const largestBytes = pngOfLength(FLOOR_ASSET_BYTES, 4, 4);
const largest: Def = { type: 'image/png', digest: digestBytesSync(largestBytes), width: 4, height: 4, data: encodeBase64(largestBytes) };
assert.equal((largest['data'] as string).length, FLOOR_ASSET_DATA_CHARS);

const web = {
  capabilities: { img: { contract: 'core:http', description: 'Pictures from the web.', config: { origin: 'https://img.example' } } },
  grants: { pics: { capability: 'img', scopes: ['http.read'], reason: 'Show pictures.' } },
};

function app(assets: Def | undefined, body: Def = { control: 'core:text', props: { value: 'Hello.' } }, extra: Def = {}, version = '1.0.0'): Def {
  return {
    oad: '0.2',
    id: 'com.example.pictures',
    version,
    meta: { name: 'Pictures', description: 'Shows pictures.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    ...(assets !== undefined ? { assets } : {}),
    surfaces: { visual: { start: 'home', views: { home: { title: 'Home', body } } } },
    ...extra,
  };
}

const image = (source: string): Def => ({ control: 'core:image', props: { source, alt: 'A picture.' } });

async function change(before: Def, after: Def): Promise<ChangeExplanation> {
  return explainChange(await linkWith(before, []), await linkWith(after, []));
}

function everything(c: ChangeExplanation): string {
  return [renderChange(c, 'text'), renderChange(c, 'markdown'), JSON.stringify(c)].join('\n');
}

/** Whether any run of 12 characters of the data appears in the text. */
function quotes(text: string, data: string): boolean {
  for (let i = 0; i + 12 <= data.length; i += 997) if (text.includes(data.slice(i, i + 12))) return true;
  return text.includes(data.slice(-12));
}

test('a picture added, removed or replaced is one line that names it with its type and size', async () => {
  const logo = entry(png(64, 32));
  const added = await change(app({}), app({ logo }, undefined, {}, '1.1.0'));
  const lines = added.changes.filter((c) => c.pointer.startsWith('/assets'));
  assert.equal(lines.length, 1);
  assert.equal(renderChange(added, 'text').includes(`New picture: logo, a PNG picture of 64 by 32 pixels, ${png(64, 32).length} bytes.`), true);
  const removed = await change(app({ logo }), app({}));
  assert.deepEqual(removed.changes.filter((c) => c.pointer.startsWith('/assets')).map((c) => c.kind), ['removed']);
  assert.match(renderChange(removed, 'text'), /The picture logo \(a PNG picture of 64 by 32 pixels, \d+ bytes\) was removed\./);
  const replaced = await change(app({ logo }), app({ logo: entry(gif(3, 3), false) }));
  assert.deepEqual(replaced.changes.filter((c) => c.pointer.startsWith('/assets')).map((c) => [c.kind, c.pointer]), [['changed', '/assets/logo']]);
  assert.match(renderChange(replaced, 'text'), /The picture logo was replaced: it is now a GIF picture of 3 by 3 pixels\./);
  const credited = await change(app({ logo }), app({ logo: { ...logo, credit: 'By A. Example, CC0.' } }));
  assert.match(renderChange(credited, 'text'), /The details of the picture logo \(its size, source or credit\) changed\./);
  // The same picture with or without its bytes is no change at all.
  for (const [b, a] of [[app({ logo }), app(withoutAssetData({ logo }) as Def)], [app(withoutAssetData({ logo }) as Def), app({ logo })]] as const) {
    const c = await change(b, a);
    assert.equal(c.permissions.length + c.changes.length, 0);
  }
});

test('no output of the change view prints the data of a picture of the largest size', async () => {
  const runs = [
    await change(app({}), app({ big: largest }, image('asset:big'))),
    await change(app({ big: largest }, image('asset:big')), app({})),
    await change(app({ big: entry(jpeg(8, 8)) }), app({ big: largest })),
    await change(app({ big: largest }), app({ big: entry(jpeg(8, 8)) })),
    await change(app({ big: { ...largest, credit: 'One.' } }, image('asset:big'), web), app({ big: { ...largest, credit: 'Two.' } }, image('asset:big'), web)),
  ];
  for (const c of runs) {
    const text = everything(c);
    assert.ok(text.length < 100_000, 'the output is small');
    assert.ok(!quotes(text, largest['data'] as string), 'no part of the data is printed');
  }
});

test('the change view does not take an asset: value for content loaded from the web', async () => {
  const logo = entry(png(2, 2));
  const scene = [{ kind: 'image', x: 0, y: 0, width: 1, height: 1, source: 'asset:logo' }];
  const canvas = { control: 'core:canvas', props: { label: 'Board', scene } };
  for (const body of [image('asset:logo'), canvas]) {
    const c = await change(app({ logo }, undefined, web), app({ logo }, body, web));
    assert.doesNotMatch(renderChange(c, 'text'), /loads content from the web/);
  }
  // A web address beside an asset is still reported.
  const both = { control: 'core:stack', children: [image('asset:logo'), image('https://img.example/a.png')] };
  assert.match(renderChange(await change(app({ logo }, undefined, web), app({ logo }, both, web)), 'text'), /loads content from the web for its image control \(the source prop\), from “https:\/\/img\.example”/);
});

test('the explanation lists the credits of the pictures that have one, and nothing else of them', async () => {
  const logo = entry(png(8, 8));
  const credited = app({
    logo: { ...logo, credit: 'Logo by A. Example, CC BY 4.0.', source: 'https://pictures.example/logo.png' },
    sprite: { ...entry(gif(2, 2), false), credit: 'Sprite made for the tests.' },
    plain: { ...entry(jpeg(8, 8)), source: 'https://pictures.example/plain.jpg' },
    big: largest,
  }, image('asset:logo'));
  const explanation = explain(await linkWith(credited, []));
  const section = explanation.sections.find((s) => s.id === 'credits');
  assert.ok(section !== undefined);
  assert.equal(explanation.sections.at(-1), section);
  assert.deepEqual(section.entries, []);
  const text = renderExplanation(explanation, 'text');
  assert.match(text, /^CREDITS$/m);
  assert.match(text, /^Credit for a picture: “Logo by A\. Example, CC BY 4\.0\.” \(from “https:\/\/pictures\.example\/logo\.png”\)$/m);
  assert.match(text, /^Credit for a picture: “Sprite made for the tests\.”$/m);
  assert.doesNotMatch(text, /plain\.jpg/, 'a picture without a credit is not listed, whatever its source');
  assert.doesNotMatch(text, /image\/png|PNG picture|8 by 8/, 'no type or size of a picture is listed');
  assert.match(text, /It shows logo, a picture the app carries/);
  for (const out of [text, renderExplanation(explanation, 'markdown'), JSON.stringify(explanation), JSON.stringify(agentManifest(await linkWith(credited, [])))]) {
    assert.ok(!quotes(out, largest['data'] as string), 'no part of the data is printed');
    assert.ok(!quotes(out, logo['data'] as string), 'no part of the data is printed');
  }
});

test('an app none of whose pictures has a credit is explained as if it had no assets', async () => {
  const bare = app(undefined);
  const pictures = app({ logo: entry(png(8, 8)), sprite: { ...entry(gif(2, 2), false), source: 'https://pictures.example/sprite.gif' } });
  const a = explain(await linkWith(bare, []));
  const b = explain(await linkWith(pictures, []));
  assert.equal(b.sections.some((s) => s.id === 'credits'), false);
  assert.equal(renderExplanation(b, 'text'), renderExplanation(a, 'text'));
  assert.equal(renderExplanation(b, 'markdown'), renderExplanation(a, 'markdown'));
  assert.deepEqual(b, a);
});
