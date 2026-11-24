/**
 * Run by look-safety.test.ts in a process of its own: looks that call the
 * web, notify, remind, choose a file, fail half way and run out of time,
 * then nothing more. The process must then exit by itself.
 */
import { look } from '../src/look.ts';
import { runLook } from '../src/look-run.ts';

const [safety, stuck] = process.argv.slice(2) as [string, string];
const now = '2026-11-13T12:00:00Z';
const acts = [{ press: 'Fetch' }, { press: 'Notify' }, { press: 'Remind' }, { press: 'Choose' }];

const a = await look({ definition: safety }, { now, acts });
const b = await runLook({ definition: safety }, { now, acts }, {
  step: (name) => {
    if (name === 'act 3') throw new Error('stopped on purpose');
  },
});
const c = await look({ definition: stuck }, { now, timeoutMs: 3000, acts: Array.from({ length: 8 }, () => ({ press: 'Spin' })) });
process.stdout.write(
  JSON.stringify({
    safety: a.ok && a.screens.length === 5,
    failed: b.ok && b.notes.includes('the look stopped because something went wrong: stopped on purpose'),
    timed: c.notes.some((n) => n.startsWith('the look reached its time limit of 3000 ms')),
  }),
);
