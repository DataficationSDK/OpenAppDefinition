/** Shared test setup: a happy-dom window, the repository's catalogs and examples, and small event helpers. */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Window } from 'happy-dom';
import { MemoryRegistry, check } from '@openappdefinition/core';
import { providersFor } from '@openappdefinition/providers';
import { ManualClock } from '@openappdefinition/runtime';
import type { App, Host, LoadOptions, LoadResult } from '@openappdefinition/runtime';
import type { TestContext } from 'node:test';
import type { Definition, Linked } from '@openappdefinition/core';
import type { ApprovalRequest, CapabilityProvider, Principal, ProviderInstance } from '@openappdefinition/runtime';

export const here = dirname(fileURLToPath(import.meta.url));
export const pkg = resolve(here, '..');
export const repo = resolve(pkg, '../..');

export interface Dom {
  window: Window;
  document: Document;
  container: HTMLElement;
  close(): Promise<void>;
}

/** A fresh window with a container element in its body. */
export function dom(): Dom {
  const window = new Window({ url: 'http://localhost/' });
  const document = window.document as unknown as Document;
  const container = document.createElement('div');
  document.body.appendChild(container);
  return {
    window,
    document,
    container,
    close: async () => {
      await window.happyDOM.close();
    },
  };
}

export function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function exampleNames(): string[] {
  const dir = join(repo, 'examples');
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(join(dir, e.name, `${e.name}.oad.json`)))
    .map((e) => e.name)
    .sort();
}

export function example(name: string): { definition: Definition; sample: Record<string, Record<string, unknown>> } {
  const dir = join(repo, 'examples', name);
  const samplePath = join(dir, 'sample-data.json');
  return {
    definition: readJson(join(dir, `${name}.oad.json`)) as Definition,
    sample: (existsSync(samplePath) ? readJson(samplePath) : {}) as Record<string, Record<string, unknown>>,
  };
}

/** The core catalogs, the example catalogs and every example definition. */
export function registry(): MemoryRegistry {
  const reg = new MemoryRegistry();
  const add = (dir: string, suffixes: string[]): void => {
    for (const f of readdirSync(dir).sort()) if (suffixes.some((s) => f.endsWith(s))) reg.tryAdd(readJson(join(dir, f)));
  };
  add(join(repo, 'catalogs/core'), ['.oadcatalog.json', '.oaddesign.json']);
  add(join(repo, 'examples/catalogs'), ['.oadcatalog.json', '.oaddesign.json']);
  for (const name of exampleNames()) add(join(repo, 'examples', name), ['.oad.json']);
  return reg;
}

export function linked(definition: Definition, reg = registry()): Linked {
  const r = check(definition, reg);
  if (r.linked === undefined) throw new Error('does not link');
  return r.linked;
}

/**
 * The providers of the providers package for an example, answering from
 * its sample data as a host answers from it (`$records`, `$people` and
 * `$demo` included), on a clock of their own so that nothing they set to
 * run later keeps a test running.
 */
export function sampleProviders(l: Linked, sample: Record<string, unknown>, clock: ManualClock = new ManualClock('2026-11-13T09:00:00Z')): CapabilityProvider[] {
  let n = 0;
  return providersFor(l, { sample: sample as never, clock, newId: () => `id-${++n}` }).providers;
}

/**
 * The same providers, as a host whose services are real would bind them:
 * no connection promises to keep anything inside the app, so every request
 * on them that is not given by use is put to the person.
 */
export function askedProviders(providers: readonly CapabilityProvider[]): CapabilityProvider[] {
  return providers.map((p) => ({
    id: p.id,
    ...(p.name === undefined ? {} : { name: p.name }),
    contract: p.contract,
    version: p.version,
    ...(p.pricing === undefined ? {} : { pricing: p.pricing }),
    async connect(config, ctx) {
      const inner = await p.connect(config, ctx);
      const out: ProviderInstance = { call: (operation, input, c) => inner.call(operation, input, c), dispose: () => inner.dispose?.() };
      if (typeof inner.subscribe === 'function') out.subscribe = (event, listener) => inner.subscribe!(event, listener);
      return out;
    },
  }));
}

/**
 * Loads a definition on a host for test `t`, and closes the app when the
 * test ends, whether it passed or failed: an app left open by a failed
 * assertion would keep its timers, and the test file, running.
 */
export function loadFor(t: TestContext, host: Host, definition: unknown, options: LoadOptions): Promise<LoadResult> {
  let app: App | undefined;
  t.after(async () => {
    try {
      await app?.dispose();
    } catch {
      // Closed already.
    }
  });
  return host.load(definition as Definition, options).then((r) => {
    if (r.ok) app = r.app;
    return r;
  });
}

export const alice: Principal = { id: 'alice', kind: 'person', name: 'Alice', roles: [], onBehalfOf: null };
export const helper: Principal = { id: 'agent-1', kind: 'agent', name: 'Helper', roles: [], onBehalfOf: alice };
export const app = { id: 'com.example.test', instance: 'i-1' };

/** Lets queued promise callbacks run. */
export async function ticks(n = 5): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r));
}

export function key(w: Window, target: EventTarget, name: string, init: { shiftKey?: boolean } = {}): KeyboardEvent {
  const event = new w.KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init }) as unknown as KeyboardEvent;
  target.dispatchEvent(event);
  return event;
}

/** Ticks a checkbox or picks a radio the way a person would, firing `change`. */
export function choose(w: Window, input: HTMLInputElement, checked = true): void {
  input.checked = checked;
  input.dispatchEvent(new w.Event('change', { bubbles: true }) as unknown as Event);
}

export function select(w: Window, el: HTMLSelectElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new w.Event('change', { bubbles: true }) as unknown as Event);
}

/** A capability request with sensible defaults. */
export function capRequest(over: Partial<ApprovalRequest> & { scopes?: { name: string; description?: string; sensitivity?: string }[] } = {}): ApprovalRequest {
  const { scopes, ...rest } = over;
  return {
    name: 'readThings',
    part: [],
    target: {
      capability: 'store',
      contract: 'org.openappdefinition.core:records',
      scopes: (scopes ?? [{ name: 'records.read', description: 'Read records in the collection.', sensitivity: 'medium' }]).map((s) => ({ name: s.name, description: s.description ?? s.name, sensitivity: s.sensitivity ?? 'medium', consent: 'asked' })),
    },
    reason: 'Read the records.',
    required: true,
    provider: { id: 'test.records' },
    askedOf: { id: 'alice', kind: 'person', name: 'Alice' },
    personal: false,
    replaces: false,
    sensitivity: (scopes ?? []).some((x) => x.sensitivity === 'high') ? 'high' : 'medium',
    traits: { background: false, egress: false },
    code: false,
    ...rest,
    key: [...(rest.part ?? []), rest.name ?? 'readThings'].join('.'),
  } as ApprovalRequest;
}

export function codeRequest(over: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return { name: 'scoring', part: [], target: { code: 'scoreWord' }, reason: 'Scores a word.', required: true, askedOf: { id: 'alice', kind: 'person' }, personal: false, replaces: false, sensitivity: 'high', traits: { background: false, egress: false }, code: true, ...over, key: [...(over.part ?? []), over.name ?? 'scoring'].join('.') } as ApprovalRequest;
}
