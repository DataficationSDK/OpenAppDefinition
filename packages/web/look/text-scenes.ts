/**
 * Scenes of formatted text for the look page: a reply that uses every
 * construct of the subset, and a text at its edges (a wide table, a long
 * line of code, right-to-left words, markup that is shown as its
 * characters, and a text cut by its bounds). Their display is read by the
 * presenter's own reader, as a session gives it.
 */
import { FORMATTED_TEXT_LIMITS, readFormattedText, safeLinkAddress } from '@openappdefinition/view';
import type { FormattedLimits, Json, ViewNode } from '@openappdefinition/view';
import { n } from './session.ts';
import type { Scene } from './session.ts';

const page = (title: string, children: ViewNode[]): ReturnType<Scene> => ({ title, root: n('stack', { gap: 'large' }, { key: '/t', children }), tables: [] });

/** A `core:text` with `format: "markdown"`, drawn from what the presenter reads of its value. */
function formatted(key: string, value: string, props: Record<string, Json> = {}, limits: FormattedLimits = FORMATTED_TEXT_LIMITS): ViewNode {
  const read = readFormattedText(value, safeLinkAddress, limits);
  return n('text', { value, format: 'markdown', ...props }, { key, accessibility: { role: 'paragraph', alternateRoles: [], label: null, keyboard: [] }, display: { format: 'markdown', blocks: read.blocks, links: read.links, leftOut: read.leftOut } as unknown as Json });
}

export const REPLY = `## A week in Lisbon

Here is what I found for **Lisbon in March**. Prices are *estimates* and change daily; the raw figures are in \`fares.csv\`.

### What to book first

1. Flights, while fares are low
2. A place to stay
   - Alfama is close to the old town
   - Belém is quieter in the evening
3. Train tickets to Sintra

- Pack a light jacket
- Bring shoes for steep streets

> Most museums are closed on Mondays.

| Stay | Nights | Cost |
| --- | ---: | ---: |
| Apartment in Alfama | 7 | 980 |
| Hotel by the river | 7 | 1,260 |

\`\`\`sh
sort -t, -k3 -n fares.csv | head -5
\`\`\`

---

Read the [city guide](https://example.com/lisbon/guide), see <https://example.com/lisbon> or write to [the trip desk](mailto:trips@example.com).`;

export const formattedText: Scene = () =>
  page('A formatted reply', [
    n('text', { value: 'The assistant answered:' }),
    formatted('/t/reply', REPLY),
    formatted('/t/caption', 'Written by *the travel assistant*; check the dates before you book.', { style: 'caption' }),
  ]);

const WIDE = [
  '| Route | Operator | Departs | Arrives | Days | Seats left | Fare class | Price |',
  '| --- | --- | --- | --- | --- | ---: | --- | ---: |',
  ...Array.from({ length: 12 }, (_, i) => `| Lisbon to Porto, platform ${i + 1} | Regional Northern Railways | 0${i % 10}:15 | 1${i % 10}:05 | Monday to Friday | ${40 - i} | Second class, flexible | ${24 + i}.50 |`),
].join('\n');

const EDGES = `A wide table scrolls inside itself:

${WIDE}

A long line of code scrolls inside itself too:

\`\`\`
const route = { from: "Lisbon", to: "Porto", departs: "2027-03-14T08:15:00Z", seats: 40, fare: "second-class-flexible", operator: "Regional Northern Railways" };
\`\`\`

Words from right to left keep their direction:

- مرحبا **بالعالم**، هذه رحلة إلى لشبونة
- שלום *עולם*, נסיעה לליסבון

Markup outside the subset is shown as its characters: <script>alert(1)</script>, ![a picture](https://example.com/p.png), [a link that would run code](javascript:alert(1)) and &lt;b&gt;.

Prose keeps its signs: 2*3*4, snake_case_name, 2**10, a * b and price* (see below).`;

export const formattedEdges: Scene = () => {
  // Cut as the bound cuts a longer text, at a bound small enough to see whole.
  const long = formatted('/t/cut', 'This text is longer than this scene lets a formatted text be, so it ends where the bound falls and says that the rest is not shown. '.repeat(4), {}, { ...FORMATTED_TEXT_LIMITS, characters: 300 });
  return page('Formatted text at its edges', [formatted('/t/edges', EDGES), { ...long, degraded: ['the text is longer than 300 characters; the rest is not shown'] }]);
};

export const TEXT_SCENES: Record<string, Scene> = { formattedText, formattedEdges };
