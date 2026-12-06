/**
 * A stand-in for the thread a look runs in, for the tests of what the caller
 * does when that thread misbehaves. What it does is named by the source's
 * definition: `memory` allocates until its heap is full, `throw` throws,
 * `exit` exits, `wait` waits for ever, `spin` never yields, `screen`
 * posts one screen and then waits for ever, `screens` posts two, the
 * second with the short form of the first, and then waits for ever, and
 * `acts` posts the screen the app opened on and those after the first two
 * of ten acts given, and then waits for ever.
 */
import { parentPort, workerData } from 'node:worker_threads';

const what = (workerData as { source?: { definition?: string } } | undefined)?.source?.definition;
const port = parentPort!;
if (what === 'memory') {
  const kept: unknown[] = [];
  for (;;) kept.push(Array.from({ length: 1_000_000 }, (_, i) => ({ i })));
} else if (what === 'throw') {
  throw new Error('broken at /Users/someone/secret/place.ts on purpose');
} else if (what === 'exit') {
  process.exit(3);
} else if (what === 'wait') {
  setInterval(() => {}, 60_000);
} else if (what === 'spin') {
  for (;;) {
    // Never yields.
  }
} else if (what === 'screen') {
  const screen = { after: 'opened', text: 'view home "Home"', problems: [] };
  port.postMessage({ kind: 'progress', progress: {
      app: { id: 'com.example.thread', name: 'Thread', version: '1.0.0' },
      person: { id: 'local-user', name: 'You', owner: true, roles: [], everyRole: true },
      keeps: [{ name: 'items', scope: 'shared', list: true }],
      warnings: [{ severity: 'warning', code: 'flow.unreachable', pointer: '/flows/f', message: 'state b cannot be reached' }],
      sections: [], asked: [], notes: ['a note of the look'], screen } });
  setInterval(() => {}, 60_000);
} else if (what === 'screens') {
  const base = { sections: [], asked: [], notes: [] };
  port.postMessage({ kind: 'progress', progress: { ...base, screen: { after: 'opened', text: `view home "Home"\n${'x'.repeat(100_000)}`, problems: [] } } });
  port.postMessage({ kind: 'progress', progress: { ...base, previous: { after: 'opened', text: '(not printed)', problems: [] }, screen: { after: 'press "Go"', text: 'view home "Home"', problems: [] } } });
  setInterval(() => {}, 60_000);
} else if (what === 'acts') {
  const base = { sections: [], asked: [], notes: [] };
  const walk = (done: number) => ({ given: 10, todo: 10, started: done, done });
  port.postMessage({ kind: 'progress', progress: { ...base, walk: walk(0), screen: { after: 'opened', text: 'view home "Home"', problems: [] } } });
  port.postMessage({ kind: 'progress', progress: { ...base, walk: walk(1), screen: { after: 'press "Go"', text: 'view home "Home"', problems: [] } } });
  port.postMessage({ kind: 'progress', progress: { ...base, walk: walk(2), screen: { after: 'press "Go"', text: 'view home "Home"', problems: [] } } });
  setInterval(() => {}, 60_000);
}
