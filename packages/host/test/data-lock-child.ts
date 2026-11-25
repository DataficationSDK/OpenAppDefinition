/**
 * Run by data-lock.test.ts in a process of its own: waits until the moment
 * given, opens the app's data in the folder given, says whether it holds
 * it, and holds it a while so that the others that try at that moment find
 * it held.
 */
import { openAppData } from '../src/data.ts';

const [dir, appId, at] = [process.argv[2]!, process.argv[3]!, Number(process.argv[4])];
while (Date.now() < at) {
  // Every process of the trial tries at this one moment.
}
try {
  await openAppData(dir, appId);
  process.stdout.write('held\n');
  setTimeout(() => process.exit(0), 800);
} catch (e) {
  process.stdout.write(`refused: ${e instanceof Error ? e.message.slice(0, 2000) : ''}\n`);
  process.exit(0);
}
