/**
 * Run by app-road-two.test.ts in a process of its own: a road on the drafts
 * folder named first opens a link to the app named second, which another
 * process runs, says so on its output, then closes its runs and not its
 * road. Nothing else keeps it alive, so it must end by itself.
 */
import { openDrafts } from '../src/drafts.ts';
import { createAppRoad } from '../src/app-road.ts';
import { DraftRuns } from '../src/server-runs.ts';

const [folder, name] = [process.argv[2]!, process.argv[3]!];
const drafts = await openDrafts({ folder });
const runs = new DraftRuns({ drafts });
const road = createAppRoad({ runs, drafts });
const viewed = await road.view(name, { since: -1, message: JSON.stringify({ v: 2, type: 'hello' }) });
process.stdout.write(`${viewed.ok ? viewed.state : viewed.code}\n`);
await runs.closeAll();
