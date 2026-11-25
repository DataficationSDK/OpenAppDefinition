/** Shared parts of the tests of the tools of the app's page: a small to-do app, a page that holds a place for its key, and how a test reads a result and the served page as the page does. */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Client } from '@modelcontextprotocol/sdk/client';
import { PAGE_KEY_SLOT } from '../src/screen-server.ts';
import { HANDLE_META_KEY } from '../src/server-screen.ts';

/** A page in place of the built one, with the one place for the page key that the built page has. */
export function standInPage(body = '<p>the screen</p>'): { html: string; hash: string } {
  const html = `<!doctype html><html><head>${PAGE_KEY_SLOT}<title>stand-in</title></head><body>${body}</body></html>`;
  return { html, hash: `sha256-${createHash('sha256').update(html).digest('base64url')}` };
}

/** The page key a served document holds, or undefined when it holds none. */
export function keyIn(html: string): string | undefined {
  return /<meta name="oad-page-key" content="([A-Za-z0-9_-]{43})">/.exec(html)?.[1];
}

/** The document the server serves for its screen, read as a chat product reads it: at the address it lists. */
export async function servedPage(client: Client): Promise<{ uri: string; html: string }> {
  const { resources } = await client.listResources();
  const uri = resources[0]?.uri;
  if (typeof uri !== 'string') throw new Error('the server lists no screen');
  const read = await client.readResource({ uri });
  const text = (read.contents[0] as { text?: unknown } | undefined)?.text;
  if (typeof text !== 'string') throw new Error('the screen was read as no text');
  return { uri, html: text };
}

/** The page key, found as the page finds it: in the document the server serves. */
export async function pageKeyOf(client: Client): Promise<string> {
  const key = keyIn((await servedPage(client)).html);
  if (key === undefined) throw new Error('the served page holds no key');
  return key;
}
import { CORE } from './drafts-fixtures.ts';

/** A to-do list: a button adds a task, and the screen counts them. */
export function todo(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.todo',
    version: '1.0.0',
    meta: { name: 'To-do', description: 'A list of things to do.' },
    uses: { catalogs: { core: CORE } },
    types: {
      Task: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' } }, required: ['id', 'name'], additionalProperties: false },
    },
    state: { items: { type: 'Task[]', initial: [], scope: 'shared', conflict: 'merge', key: 'id', description: 'The things to do.' } },
    actions: { add: { description: 'Add a task.', steps: [{ append: 'state.items', value: { id: '=uuid()', name: 'Buy milk' } }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'To-do',
            body: { control: 'core:stack', children: [{ control: 'core:text', props: { value: '=`Tasks: ${size(state.items)}`' } }, { control: 'core:button', props: { label: 'Add a task' }, on: { press: { run: 'add' } } }] },
          },
        },
      },
    },
    ...extra,
  };
}

export type Raw = { content: { type: string; text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown>; _meta?: Record<string, unknown> };

export async function raw(client: Client, name: string, args: Record<string, unknown>): Promise<Raw> {
  return (await client.callTool({ name, arguments: args })) as Raw;
}

export function textOf(r: Raw): string {
  return r.content.map((c) => c.text).join('\n');
}

/** The handle a result gives the page, from its `_meta`; it is the same in its data. */
export function handleOf(r: Raw): string {
  const h = r._meta?.[HANDLE_META_KEY];
  if (typeof h !== 'string') throw new Error(`no handle in: ${JSON.stringify(r).slice(0, 400)}`);
  if (r.structuredContent?.['handle'] !== h) throw new Error('the handle in the data is not the one in _meta');
  return h;
}

/** The stored state of a draft's app as it is on disk. */
export function stateOnDisk(drafts: string, name: string): string {
  const apps = join(drafts, name, '.oad', 'apps');
  if (!existsSync(apps)) return '';
  for (const id of readdirSync(apps)) {
    const file = join(apps, id, 'state.json');
    if (existsSync(file)) return readFileSync(file, 'utf8');
  }
  return '';
}
