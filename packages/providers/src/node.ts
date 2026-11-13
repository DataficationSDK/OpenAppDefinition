/**
 * Node-only helpers: reading sample documents from disk and keeping a
 * record store in a file.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { RecordStore } from './records.ts';
import type { SampleDocument } from './scripted.ts';

/** Reads a sample document. A missing file reads as an empty document. */
export function readSample(path: string): SampleDocument {
  if (!existsSync(path)) return {};
  const value = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${path} is not a sample document`);
  return value as SampleDocument;
}

/** Reads the `sample-data.json` beside a definition file, as the examples keep it. */
export function readSampleBeside(definitionPath: string): SampleDocument {
  return readSample(join(dirname(definitionPath), 'sample-data.json'));
}

/** Loads a record store from a file written by `saveRecords`. A missing file leaves the store as it is. */
export function loadRecords(store: RecordStore, path: string): boolean {
  if (!existsSync(path)) return false;
  store.restore(JSON.parse(readFileSync(path, 'utf8')) as unknown);
  return true;
}

/** Writes a record store to a file, replacing it in one step so a crash never leaves half a file. */
export function saveRecords(store: RecordStore, path: string): void {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(store.snapshot(), null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(temp, path);
}
