/**
 * The guide for writing an app: topics in Markdown that a person or a model
 * reads one at a time, and the example apps they quote. Topic files and
 * examples live in `guide/` beside this package's sources. The reference
 * parts of some topics (the core controls and capabilities) are rendered from
 * the core catalog when the topic is read, so they cannot go stale.
 *
 * Reading is synchronous, from files only, with no network and no writing.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixedText } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { CORE_CATALOG_DIRECTORY } from '@openappdefinition/core/node';

export interface GuideTopic {
  id: string;
  title: string;
  /** One sentence that lets a reader decide whether to ask for the topic. */
  summary: string;
  /** Size in bytes (UTF-8) of the topic as `readGuide` returns it. */
  bytes: number;
}

export interface GuideExample {
  name: string;
  /** The app's `meta.name`. */
  title: string;
  /** The app's `meta.description`. */
  summary: string;
  /** The text of the definition file. */
  definition: string;
  /** The text of the sample document, for an app that uses a service. */
  sample?: string;
}

const GUIDE_DIRECTORY = fileURLToPath(new URL('../guide/', import.meta.url));
const EXAMPLES_DIRECTORY = join(GUIDE_DIRECTORY, 'examples');

/** The topics in reading order, `start` first. */
const TOPICS: readonly { id: string; title: string; summary: string }[] = [
  { id: 'start', title: 'Writing your first app', summary: 'What an app is, the smallest complete app, a list you can add to and change, the fields of a record, the controls and list functions a first app uses, the examples to start from, how to work, and the mistakes every newcomer makes; enough for a first app.' },
  { id: 'state', title: 'State', summary: 'Stored, derived and sourced values, their types, where each value lives (scope) and who sees it.' },
  { id: 'expressions', title: 'Expressions', summary: 'The expression language: where the leading = goes, operators, functions, dates and times, list macros, and the habits from other languages that break here.' },
  { id: 'actions', title: 'Actions and steps', summary: 'Actions with input, allow, require and confirm, every step kind, handling failures, and doing an outside effect once.' },
  { id: 'views', title: 'Views', summary: 'The visual surface: views, nodes, props, bindings, handlers, view state, forms, navigation and main sections, and the card an app of one view is drawn as.' },
  { id: 'controls', title: 'Controls', summary: 'Every core control with its props, events and slots, generated from the core catalog, with advice on which to use.' },
  { id: 'capabilities', title: 'Capabilities and grants', summary: 'Using the outside world through a capability contract, asking for permission with a grant request, when each request is asked, and every core capability with its operations, generated from the core catalog.' },
  { id: 'sample-data', title: 'Sample data', summary: 'How a sample document answers for a service so an app runs without one, and how to write it.' },
  { id: 'mistakes', title: 'Mistakes and their fixes', summary: 'The mistakes nothing reports, then the diagnostics a writer meets most, each with its cause and its fix.' },
  { id: 'rules', title: 'Rules', summary: 'Reacting to changes, events, time and the app opening: triggers, edges and timers.' },
  { id: 'flows', title: 'Flows', summary: 'State machines for processes with named stages: singleton and collection flows, transitions, guards and timers.' },
  { id: 'code', title: 'Code modules', summary: 'Logic that expressions cannot say, or would have to say in several places, written once as a small sandboxed function: when to write one and when not, how an action calls it, and its limits and failures.' },
  { id: 'people', title: 'People and roles', summary: 'Several people on one app: shared state, ids and names, roles, only the owner may, who uses the app, and who may act.' },
  { id: 'agents', title: 'Agents', summary: 'What an app gives an agent: tools, resources, events and instructions, and how to keep what is private off the agent surface.' },
  { id: 'parts', title: 'Parts: apps inside apps', summary: 'Including a whole app inside another, for a piece several apps share or one that is useful alone and inside a larger app (most apps need none): exports, uses.definitions, parts, and how to work with both apps as drafts.' },
  { id: 'changing', title: 'Changing an app', summary: 'Editing an app in small steps with patches, the changes that need a person\'s yes, history, versions, and what happens to the data of people who use it.' },
  { id: 'languages', title: 'Texts in several languages', summary: 'An app\'s own texts in several languages: the localization table, keys, blanks and forms, t() in expressions and =t(\'key\') in fixed places, adding a language or a key, right to left, looking as a reader of a language, and what each check of it means.' },
];

/** The example apps, in the order the guide introduces them. */
const EXAMPLES: readonly string[] = ['water', 'reading', 'timeoff', 'weather', 'plants', 'groceries', 'booking', 'notes', 'jar', 'gift', 'guests', 'postage'];

const GENERATED = /^<!-- generated: ([a-z-]+) -->$/;
const CHECK_COMMENT = /^<!-- (expr|names)\b[^>]*-->$/;

function readText(path: string): string {
  return readFileSync(path, 'utf8');
}

function topicIds(): string {
  return TOPICS.map((t) => t.id).join(', ');
}

/** The path of a topic's source file, marks and generation markers included. */
export function guideTopicPath(id: string): string {
  if (!TOPICS.some((t) => t.id === id)) throw new Error(`there is no guide topic "${id}"; the topics are: ${topicIds()}`);
  return join(GUIDE_DIRECTORY, `${id}.md`);
}

/** The topic as Markdown, with its generated parts in place and the lines that only mark checks removed. */
export function readGuide(id: string): string {
  const source = readText(guideTopicPath(id));
  const out: string[] = [];
  for (const line of source.split('\n')) {
    const generated = GENERATED.exec(line);
    if (generated !== null) {
      out.push(renderGenerated(generated[1]!).trimEnd());
      continue;
    }
    if (CHECK_COMMENT.test(line)) continue;
    out.push(line);
  }
  return out.join('\n');
}

export function guideTopics(): GuideTopic[] {
  return TOPICS.map((t) => ({ ...t, bytes: Buffer.byteLength(readGuide(t.id), 'utf8') }));
}

/**
 * The path of an example's definition file, or of its sample document.
 * Throws for an unknown example, and for a sample the example does not have.
 */
export function guideExamplePath(name: string, file: 'definition' | 'sample' = 'definition'): string {
  if (!EXAMPLES.includes(name)) throw new Error(`there is no guide example "${name}"; the examples are: ${EXAMPLES.join(', ')}`);
  return join(EXAMPLES_DIRECTORY, file === 'definition' ? `${name}.oad.json` : `${name}.sample.json`);
}

export function guideExamples(): GuideExample[] {
  return EXAMPLES.map((name) => {
    const definition = readText(guideExamplePath(name));
    const parsed = JSON.parse(definition) as Definition & { meta: { name: string; description: string } };
    const meta = parsed.meta;
    // An example in several languages names itself by its texts' keys: the list shows the default language's words.
    const example: GuideExample = { name, title: fixedText(parsed, meta.name, null), summary: fixedText(parsed, meta.description, null), definition };
    let sample: string | undefined;
    try {
      sample = readText(guideExamplePath(name, 'sample'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    if (sample !== undefined) example.sample = sample;
    return example;
  });
}

// The parts rendered from the core catalog.

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

interface Field {
  type: Json;
  description?: string;
  default?: Json;
  required?: boolean;
  bindable?: boolean;
  remote?: boolean;
}

interface Contract {
  kind: 'control' | 'capability';
  intent: string;
  interface: {
    props?: Record<string, Field>;
    events?: Record<string, { description: string; payload?: Record<string, Field>; scope?: string }>;
    outputs?: Record<string, Field>;
    slots?: Record<string, { description: string; scope?: Record<string, Json>; required?: boolean }>;
    children?: 'none' | 'one' | 'many';
    config?: Record<string, Field>;
    operations?: Record<string, { description: string; input?: Record<string, Field>; output?: Json; scope: string; effect: string; interactive?: boolean; paging?: JsonObject }>;
    scopes?: Record<string, { description: string; sensitivity: string; consent?: string }>;
    traits?: string[];
  };
}

interface Catalog {
  types: Record<string, JsonObject>;
  contracts: Record<string, Contract>;
}

let catalogCache: Catalog | undefined;

function catalog(): Catalog {
  catalogCache ??= JSON.parse(readText(join(CORE_CATALOG_DIRECTORY, 'core.oadcatalog.json'))) as Catalog;
  return catalogCache;
}

function isObject(value: Json | undefined): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** A type reference in a few characters: `string`, `"a" \| "b"`, `integer 1 to 6`, `Spacing`. */
function typeText(type: Json | undefined): string {
  if (typeof type === 'string') return type;
  if (!isObject(type)) return 'any';
  if (Array.isArray(type['enum'])) return type['enum'].map((v) => JSON.stringify(v)).join(' \\| ');
  if (typeof type['$ref'] === 'string') return type['$ref'].replace('#/types/', '');
  const t = type['type'];
  if (Array.isArray(t)) return t.map((x) => String(x)).join(' \\| ');
  if (t === 'array') return type['items'] === undefined ? 'list' : `${typeText(type['items'])}[]`;
  if (t === 'object') return 'object';
  const min = typeof type['minimum'] === 'number' ? type['minimum'] : undefined;
  const max = typeof type['maximum'] === 'number' ? type['maximum'] : undefined;
  const range = min !== undefined && max !== undefined ? ` ${min} to ${max}` : min !== undefined ? ` from ${min}` : max !== undefined ? ` up to ${max}` : '';
  return `${String(t)}${range}`;
}

/** One field of a field map: `name` type, then whether it is required or its default. */
function fieldText(name: string, f: Field, marks: string[] = []): string {
  const tail: string[] = [...marks];
  if (f.default !== undefined) tail.push(`default ${JSON.stringify(f.default)}`);
  else if (f.required !== false) tail.push('required');
  return `\`${name}\` ${typeText(f.type)}${tail.length > 0 ? ` (${tail.join(', ')})` : ''}`;
}

function firstSentence(text: string): string {
  const end = text.search(/\.(\s|$)/);
  return end < 0 ? text : text.slice(0, end + 1);
}

/** One variant of a type whose variants are told apart by a constant `kind`: the kind, then its other fields. */
function variantText(variant: JsonObject): string {
  const props = isObject(variant['properties'] ?? null) ? (variant['properties'] as Record<string, JsonObject>) : {};
  const required = Array.isArray(variant['required']) ? (variant['required'] as string[]) : [];
  const kind = isObject(props['kind'] ?? null) ? (props['kind'] as JsonObject)['const'] : undefined;
  const fields = Object.entries(props)
    .filter(([p]) => p !== 'kind')
    .map(([p, s]) => `\`${p}\`${required.includes(p) ? '' : '?'} ${typeText(s as Json)}`);
  return `${JSON.stringify(kind ?? null)} (${fields.join(', ')})`;
}

/** Whether a variant of a type is told apart by a constant `kind`. */
function hasKind(variant: JsonObject): boolean {
  const props = variant['properties'];
  return isObject(props ?? null) && isObject((props as JsonObject)['kind'] ?? null) && Object.hasOwn((props as JsonObject)['kind'] as JsonObject, 'const');
}

/** One alternative of a type that is not told apart by `kind`: an object with its fields, or a value with the first sentence of what it says. */
function alternativeText(variant: JsonObject): string {
  const props = variant['properties'];
  if (isObject(props ?? null)) {
    const required = Array.isArray(variant['required']) ? (variant['required'] as string[]) : [];
    return `{ ${Object.entries(props as Record<string, Json>).map(([p, s]) => `\`${p}\`${required.includes(p) ? '' : '?'} ${typeText(s)}`).join(', ')} }`;
  }
  const said = typeof variant['description'] === 'string' ? variant['description'].split('. ')[0]!.replace(/\.$/, '') : '';
  return said === '' ? typeText(variant) : `${typeText(variant)} (${said})`;
}

/** The shared types the controls use, with their members, so a prop's type can be looked up. */
function sharedTypes(names: readonly string[]): string[] {
  const lines: string[] = [];
  for (const name of names) {
    const t = catalog().types[name];
    if (t === undefined) continue;
    let shape: string;
    if (isObject(t['properties'] ?? null)) {
      const props = t['properties'] as Record<string, Field & JsonObject>;
      const required = Array.isArray(t['required']) ? (t['required'] as string[]) : [];
      shape = Object.entries(props)
        .map(([p, s]) => `\`${p}\`${required.includes(p) ? '' : '?'} ${typeText(s as Json)}`)
        .join(', ');
    } else if (Array.isArray(t['oneOf'])) {
      const variants = (t['oneOf'] as Json[]).filter(isObject);
      shape = variants.every(hasKind) ? `one of these, told apart by \`kind\`: ${variants.map(variantText).join('; ')}` : variants.map(alternativeText).join(', or ');
    } else {
      shape = typeText(t);
    }
    lines.push(`- \`${name}\`: ${shape}`);
  }
  return lines;
}

const CONTROL_TYPES = ['Spacing', 'Emphasis', 'Tone', 'NumberFormat', 'ChoiceValue', 'ChoiceOption', 'Trend', 'TableColumn', 'SortKey', 'ChartSeries', 'ChartGoal', 'ChartValue', 'Shape', 'PathPoint', 'Fill', 'GradientStop', 'Shadow', 'Motion', 'FileKind', 'FileRef'];

function renderControls(): string {
  const out: string[] = [];
  out.push('Every control also takes `variant`, `hidden` and `disabled`. "Required" props must be set in `props` or bound in `bind`. A bindable prop can be bound; a remote prop can make the host fetch from the network, unless it is `"asset:<name>"`.');
  out.push('');
  out.push('Types the props use:');
  out.push('');
  out.push(...sharedTypes(CONTROL_TYPES));
  for (const [name, c] of Object.entries(catalog().contracts)) {
    if (c.kind !== 'control') continue;
    const i = c.interface;
    out.push('');
    out.push(`### core:${name}`);
    out.push('');
    out.push(firstSentence(c.intent));
    out.push('');
    const props = Object.entries(i.props ?? {}).map(([p, f]) => fieldText(p, f, [...(f.bindable === true ? ['bindable'] : []), ...(f.remote === true ? ['remote'] : [])]));
    out.push(`- Props: ${props.length > 0 ? props.join('; ') : 'none'}.`);
    const events = Object.entries(i.events ?? {}).map(([e, ev]) => {
      const payload = Object.entries(ev.payload ?? {}).map(([p, f]) => `\`${p}\` ${typeText(f.type)}`);
      return `\`${e}\` with ${payload.length > 0 ? `\`event\` holding ${payload.join(', ')}` : 'no payload'}`;
    });
    if (events.length > 0) out.push(`- Events: ${events.join('; ')}.`);
    const outputs = Object.entries(i.outputs ?? {}).map(([o, f]) => `\`${o}\` ${typeText(f.type)}`);
    if (outputs.length > 0) out.push(`- Outputs (bind them to read them): ${outputs.join('; ')}.`);
    const slots = Object.entries(i.slots ?? {}).map(([s, sl]) => {
      const vars = Object.keys(sl.scope ?? {}).map((v) => `\`${v}\``);
      // A slot with no names of its own is one node, drawn once, that reads what a child at its place would.
      if (vars.length === 0) return `\`${s}\`${sl.required === true ? ' (required)' : ''}, one node drawn once, which reads the names around the control`;
      return `\`${s}\`${sl.required === true ? ' (required)' : ''}, whose node reads ${vars.join(', ')}`;
    });
    if (slots.length > 0) out.push(`- Slots: ${slots.join('; ')}.`);
    if ((i.children ?? 'none') !== 'none') out.push(`- Children: ${i.children}.`);
  }
  return out.join('\n');
}

function renderCapabilities(): string {
  const out: string[] = [];
  out.push('Scopes marked "given by use" are never asked: the person\'s own act at that moment is the consent. Every other scope is asked. "Personal" means each person answers for themselves.');
  for (const [name, c] of Object.entries(catalog().contracts)) {
    if (c.kind !== 'capability') continue;
    const i = c.interface;
    out.push('');
    out.push(`### core:${name}`);
    out.push('');
    out.push(firstSentence(c.intent));
    out.push('');
    const traits = i.traits ?? [];
    if (traits.length > 0) out.push(`- Traits: ${traits.map((t) => `\`${t}\``).join(', ')}.`);
    const config = Object.entries(i.config ?? {}).map(([p, f]) => fieldText(p, f));
    if (config.length > 0) out.push(`- Config: ${config.join('; ')}.`);
    for (const [s, sc] of Object.entries(i.scopes ?? {})) {
      out.push(`- Scope \`${s}\` (${sc.sensitivity}${sc.consent === 'use' ? ', given by use' : ''}): ${firstSentence(sc.description)}`);
    }
    for (const [o, op] of Object.entries(i.operations ?? {})) {
      const input = Object.entries(op.input ?? {}).map(([p, f]) => fieldText(p, f));
      const flags = [`\`${op.scope}\``, op.effect, ...(op.interactive === true ? ['interactive'] : []), ...(op.paging !== undefined ? ['paged'] : [])];
      out.push(`- Operation \`${o}\` (${flags.join(', ')}): input ${input.length > 0 ? input.join('; ') : 'none'}; output ${op.output === undefined ? 'none' : typeText(op.output)}. ${firstSentence(op.description)}`);
    }
    for (const [e, ev] of Object.entries(i.events ?? {})) {
      const payload = Object.entries(ev.payload ?? {}).map(([p, f]) => `\`${p}\` ${typeText(f.type)}`);
      out.push(`- Event \`${e}\` (\`${ev.scope ?? ''}\`): payload ${payload.join(', ')}. ${firstSentence(ev.description)}`);
    }
  }
  return out.join('\n');
}

/** One line for each core capability, with what a step or a rule names of it, so a reader can go straight to the ones they need. */
function renderCapabilityIndex(): string {
  const out = ['| Capability | Operations | Events |', '| --- | --- | --- |'];
  for (const [name, c] of Object.entries(catalog().contracts)) {
    if (c.kind !== 'capability') continue;
    const list = (names: string[]): string => names.map((n) => `\`${n}\``).join(', ') || 'none';
    out.push(`| \`core:${name}\` | ${list(Object.keys(c.interface.operations ?? {}))} | ${list(Object.keys(c.interface.events ?? {}))} |`);
  }
  return out.join('\n');
}

/** The icon names every host knows: the known values of the core catalog's IconName type. */
export function iconNames(): string[] {
  const known = (catalog().types['IconName'] as { known?: unknown } | undefined)?.known;
  return Array.isArray(known) ? known.filter((n): n is string => typeof n === 'string') : [];
}

function renderIcons(): string {
  return `Icon names every host knows (for \`icon\` props, \`meta.icon\` and a main section's \`icon\`): ${iconNames().map((n) => `\`${n}\``).join(', ')}. A name the host does not know shows no symbol, and the check warns about it (\`value.notKnown\`).`;
}

/** The controls a first app uses, each with the props it is most often given besides those it must be. */
const FIRST_CONTROLS: Record<string, string[]> = {
  stack: ['direction', 'gap'],
  text: ['style'],
  button: ['emphasis', 'icon', 'destructive'],
  form: ['submitLabel', 'cancelLabel'],
  textInput: ['value', 'required', 'multiline'],
  numberInput: ['value', 'min', 'max'],
  dateInput: ['value', 'mode', 'min'],
  choice: ['value', 'required'],
  toggle: ['value'],
  list: ['itemKey', 'empty'],
  table: ['itemKey', 'empty'],
  chart: ['format'],
  stat: ['format'],
  badge: ['tone'],
  alert: ['message', 'tone'],
};

function renderFirstControls(): string {
  const out = ['| Control | Must be given | Often given | Raises |', '| --- | --- | --- | --- |'];
  for (const [name, often] of Object.entries(FIRST_CONTROLS)) {
    const c = catalog().contracts[name];
    if (c === undefined) throw new Error(`the core catalog has no control ${name}`);
    const props = c.interface.props ?? {};
    for (const p of often) if (props[p] === undefined) throw new Error(`the control ${name} has no prop ${p}`);
    const required = Object.entries(props).filter(([, f]) => f.default === undefined && f.required !== false).map(([p]) => `\`${p}\``);
    for (const [slot, sl] of Object.entries(c.interface.slots ?? {})) if (sl.required === true) required.push(`slot \`${slot}\``);
    const shown = often.map((p) => `\`${p}\`${props[p]!.bindable === true ? ' (bindable)' : ''}`);
    if ((c.interface.children ?? 'none') !== 'none') shown.unshift('`children`');
    // The payload of the first event only: the one a first app handles; the controls topic has the rest.
    const events = Object.entries(c.interface.events ?? {}).map(([e, ev], i) => `\`${e}\`${i === 0 && Object.keys(ev.payload ?? {}).length > 0 ? ` (${Object.keys(ev.payload ?? {}).map((f) => `\`event.${f}\``).join(', ')})` : ''}`);
    out.push(`| \`core:${name}\` | ${required.join(', ') || 'nothing'} | ${shown.join(', ')} | ${events.join(', ')} |`);
  }
  return out.join('\n');
}

function renderGenerated(what: string): string {
  if (what === 'first-controls') return renderFirstControls();
  if (what === 'controls') return renderControls();
  if (what === 'icons') return renderIcons();
  if (what === 'capabilities') return renderCapabilities();
  if (what === 'capability-index') return renderCapabilityIndex();
  throw new Error(`the guide has no generated part named "${what}"`);
}
