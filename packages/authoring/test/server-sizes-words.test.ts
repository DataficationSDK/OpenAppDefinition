/**
 * The tools' descriptions and the input schema of create_app name the sizes
 * the tools enforce: the default ones, and those that follow from another
 * limit of a definition.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connected } from './server-helpers.ts';

async function described(t: Parameters<typeof connected>[0], options: Parameters<typeof connected>[1] = {}): Promise<Map<string, { description: string; schema: any }>> {
  const c = await connected(t, options);
  const tools = (await c.client.listTools()).tools;
  return new Map(tools.map((tool) => [tool.name, { description: tool.description ?? '', schema: tool.inputSchema }]));
}

test('at the default limit, the descriptions name the sizes the tools enforce', async (t) => {
  const tools = await described(t);
  const all = [...tools.values()].map((x) => `${x.description} ${JSON.stringify(x.schema)}`).join('\n');
  assert.doesNotMatch(all, /MiB/);
  assert.match(tools.get('create_app')!.description, /The definition is at most 2\.5 MB and the sample at most 1 MB as compact JSON, and the whole call at most 7 MB; a longer call is refused unread\./);
  assert.match(tools.get('change_app')!.description, /A patch has at most 200 operations and is at most 5 MB as JSON, the definition it makes is at most 2\.5 MB and a sample at most 1 MB as compact JSON, and the whole call at most 7 MB/);
  assert.match(tools.get('import_app')!.description, /Only a file whose name ends in \.oad\.json, of at most 10\.5 MB, is read/);
  assert.match(tools.get('create_app')!.schema.properties.definition.description, /at most 2\.5 MB as compact JSON/);
  assert.match(tools.get('create_app')!.schema.properties.sample.description, /at most 1 MB as compact JSON/);
});

test('with another limit of a definition, the descriptions name the sizes that follow from it', async (t) => {
  const tools = await described(t, { maxDefinitionBytes: 4 * 1024 * 1024 });
  assert.match(tools.get('create_app')!.description, /The definition is at most 4 MB and the sample at most 1 MB as compact JSON, and the whole call at most 10 MB;/);
  assert.match(tools.get('change_app')!.description, /is at most 8 MB as JSON, the definition it makes is at most 4 MB/);
  assert.match(tools.get('import_app')!.description, /of at most 15 MB, is read/);
  assert.match(tools.get('create_app')!.schema.properties.definition.description, /at most 4 MB as compact JSON/);
});
