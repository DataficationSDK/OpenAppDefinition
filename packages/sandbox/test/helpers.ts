import assert from 'node:assert/strict';
import { CodeError } from '../src/index.ts';
import type { CodeErrorCode, CodeModule } from '../src/index.ts';

export const js = (source: string): CodeModule => ({ runtime: 'js', source });

/** A module whose default export is `body`, written as a function expression. */
export const fn = (body: string): CodeModule => js(`export default ${body};`);

/** Asserts that `promise` rejects with a CodeError of `code` whose detail matches `detail`. */
export async function rejectsWith(
  promise: Promise<unknown>,
  code: CodeErrorCode,
  detail?: RegExp,
): Promise<CodeError> {
  let caught: unknown;
  try {
    const value = await promise;
    assert.fail(`expected ${code}, got result ${JSON.stringify(value)}`);
  } catch (e) {
    caught = e;
  }
  if (!(caught instanceof CodeError)) throw caught;
  assert.equal(caught.code, code, `expected ${code}, got ${caught.code}: ${caught.message} (${caught.detail})`);
  if (detail) assert.match(caught.detail ?? '', detail);
  assertNoHostLeak(caught);
  return caught;
}

/** Host paths and host stack frames must never appear in an error that crosses the boundary. */
export function assertNoHostLeak(error: CodeError): void {
  for (const text of [error.message, error.detail ?? '']) {
    assert.doesNotMatch(text, /node_modules|\/Users\/|\/home\/|[A-Z]:\\|file:\/\/|\.ts:\d|\.mjs|\.wasm|at .*\(/);
  }
}

/** Measures how long the promise returned by `start` takes to settle, in milliseconds. */
export async function timed<T>(start: () => Promise<T>): Promise<{ ms: number; promise: Promise<T> }> {
  const begin = performance.now();
  const promise = start();
  await Promise.allSettled([promise]);
  return { ms: performance.now() - begin, promise };
}
