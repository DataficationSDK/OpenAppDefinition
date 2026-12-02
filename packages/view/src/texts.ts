/**
 * The direction of each text of a node whose language is known
 * (`ViewNode.texts`). A text's language is known when the definition writes
 * it as a plain literal (the default language) or as exactly one `t()` call
 * (the language of the table its entry comes from). The app says which:
 * `App.textDirection`. A text joined in an expression or read from state has
 * no known language, and a definition without `localization` has none
 * anywhere.
 *
 * The texts are found by the prop's declared type: a place of type `string`
 * (with no `enum`, `const`, `pattern` or `format`), inside lists and objects
 * of the catalog's types, where the definition writes the value itself.
 */
import type { App } from '@openappdefinition/runtime';
import { isObject, own } from './json.ts';
import type { Json } from './types.ts';

type Direction = 'ltr' | 'rtl';

const MAX_DEPTH = 8;
/** Most texts listed for one node: a node with more lists its first ones. */
const MAX_TEXTS = 500;

function token(t: string): string {
  return t.replace(/~/g, '~0').replace(/\//g, '~1');
}

/** A plain text schema: a string with nothing that makes it a name, a code or a choice of words. */
function isTextSchema(schema: Record<string, unknown>): boolean {
  return schema['type'] === 'string' && !('enum' in schema) && !('const' in schema) && !('pattern' in schema) && !('format' in schema);
}

class Walk {
  readonly out: Record<string, Direction> = {};
  count = 0;
  readonly app: App;
  readonly types: Record<string, unknown>;
  constructor(app: App, types: Record<string, unknown>) {
    this.app = app;
    this.types = types;
  }

  /** A prop's type as a catalog writes it: `string`, `Name`, `Name[]`, each perhaps followed by `?`, or an inline schema. */
  ref(type: unknown, authored: unknown, shown: Json | undefined, pointer: string, depth: number): void {
    if (depth > MAX_DEPTH || this.count >= MAX_TEXTS) return;
    if (typeof type === 'string') {
      const t = type.endsWith('?') ? type.slice(0, -1) : type;
      if (t.endsWith('[]')) {
        if (Array.isArray(authored) && Array.isArray(shown)) authored.forEach((a, i) => this.ref(t.slice(0, -2), a, shown[i], `${pointer}/${i}`, depth + 1));
        return;
      }
      if (t === 'string') return this.text(authored, shown, pointer);
      const named = own(this.types, t);
      if (isObject(named)) this.schema(named, authored, shown, pointer, depth + 1);
      return;
    }
    if (isObject(type)) this.schema(type, authored, shown, pointer, depth + 1);
  }

  /** A JSON Schema as a catalog's types write it. */
  schema(schema: Record<string, unknown>, authored: unknown, shown: Json | undefined, pointer: string, depth: number): void {
    if (depth > MAX_DEPTH || this.count >= MAX_TEXTS) return;
    const ref = schema['$ref'];
    if (typeof ref === 'string') {
      const name = ref.startsWith('#/types/') ? ref.slice(8) : undefined;
      const named = name === undefined ? undefined : own(this.types, name);
      if (isObject(named)) this.schema(named, authored, shown, pointer, depth + 1);
      return;
    }
    if (isTextSchema(schema)) return this.text(authored, shown, pointer);
    if (schema['type'] === 'array' && isObject(schema['items'])) {
      const items = schema['items'];
      if (Array.isArray(authored) && Array.isArray(shown)) authored.forEach((a, i) => this.schema(items, a, shown[i], `${pointer}/${i}`, depth + 1));
      return;
    }
    const props = schema['properties'];
    if (isObject(props) && isObject(authored) && isObject(shown)) {
      for (const k of Object.keys(authored)) {
        const sub = own(props, k);
        if (isObject(sub) && Object.hasOwn(shown, k)) this.schema(sub, own(authored, k), (shown as Record<string, Json>)[k], `${pointer}/${token(k)}`, depth + 1);
      }
    }
  }

  /** One text: listed when the definition writes it and it is shown as written. */
  text(authored: unknown, shown: Json | undefined, pointer: string): void {
    if (typeof authored !== 'string' || typeof shown !== 'string') return;
    const d = this.app.textDirection(authored);
    if (d === null) return;
    this.out[pointer] = d;
    this.count++;
  }
}

/**
 * The texts of a node whose language is known, by JSON Pointer within its
 * props, or undefined when there are none. `authored` is the node's `props`
 * as the definition writes them; `shown` the props the node shows; `skip`
 * the props whose value does not come from the definition (bound, kept by
 * the presenter, or set by the control's model).
 */
export function knownTexts(app: App, declared: Record<string, unknown>, types: unknown, authored: unknown, shown: Record<string, Json>, skip: ReadonlySet<string>): Record<string, Direction> | undefined {
  if (!isObject(authored)) return undefined;
  const walk = new Walk(app, isObject(types) ? types : {});
  for (const k of Object.keys(authored)) {
    if (skip.has(k) || !Object.hasOwn(shown, k)) continue;
    const f = own(declared, k);
    if (!isObject(f)) continue;
    walk.ref(f['type'], own(authored, k), shown[k], `/${token(k)}`, 0);
  }
  return walk.count === 0 ? undefined : walk.out;
}
