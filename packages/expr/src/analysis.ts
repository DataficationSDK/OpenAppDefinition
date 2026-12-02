import type { Expr } from './ast.ts';
import type { PathSegment } from './paths.ts';

/**
 * The `env` fields a function reads from the scope, given its number of
 * arguments (the receiver of a method call counts).
 */
export function envFieldsRead(name: string, argCount: number): readonly string[] {
  switch (name) {
    case 'formatNumber':
      return ['locale', 'currency'];
    case 'formatDate':
      return ['locale', 'timezone'];
    case 'relativeTime':
      return ['now', 'today', 'locale'];
    case 'plural':
      return ['locale'];
    case 't':
      return ['language', 'locale'];
    case 'atTime':
      return argCount < 3 ? ['timezone'] : [];
    case 'dateIn':
      return argCount < 2 ? ['timezone'] : [];
    default:
      return [];
  }
}

/** Macro and `let` variables in scope during a walk, innermost first. */
interface Bound {
  name: string;
  parent: Bound | null;
}

function isBound(b: Bound | null, name: string): boolean {
  for (let x = b; x; x = x.parent) if (x.name === name) return true;
  return false;
}

interface Visitor {
  path?(path: string[]): void;
  root?(name: string): void;
  fn?(name: string): void;
}

/**
 * Returns the static path of a member or index chain rooted at a free
 * identifier, or `null` if the chain is not static. Dynamic parts are walked
 * so that the paths they read are reported too.
 */
function staticPath(node: Expr, bound: Bound | null, v: Visitor): string[] | null {
  switch (node.kind) {
    case 'ident':
      if (isBound(bound, node.name)) return null;
      v.root?.(node.name);
      return [node.name];
    case 'member': {
      const p = staticPath(node.target, bound, v);
      return p ? [...p, node.name] : null;
    }
    case 'index': {
      const p = staticPath(node.target, bound, v);
      const idx = node.index;
      if (p && idx.kind === 'literal' && typeof idx.value === 'string') return [...p, idx.value];
      if (p) v.path?.(p);
      walk(idx, bound, v);
      return null;
    }
    default:
      walk(node, bound, v);
      return null;
  }
}

function walk(node: Expr, bound: Bound | null, v: Visitor): void {
  switch (node.kind) {
    case 'literal':
      return;
    case 'ident':
    case 'member':
    case 'index': {
      const p = staticPath(node, bound, v);
      if (p) v.path?.(p);
      return;
    }
    case 'call':
      v.fn?.(node.name);
      for (const a of node.args) walk(a, bound, v);
      for (const f of envFieldsRead(node.name, node.args.length)) v.path?.(['env', f]);
      return;
    case 'method':
      walk(node.target, bound, v);
      v.fn?.(node.name);
      for (const a of node.args) walk(a, bound, v);
      for (const f of envFieldsRead(node.name, node.args.length + 1)) v.path?.(['env', f]);
      return;
    case 'let':
      v.fn?.('let');
      walk(node.value, bound, v);
      walk(node.body, { name: node.name, parent: bound }, v);
      return;
    case 'macro':
      walk(node.target, bound, v);
      v.fn?.(node.name);
      walk(node.body, { name: node.variable, parent: bound }, v);
      return;
    case 'has':
      v.fn?.('has');
      walk(node.path, bound, v);
      return;
    case 'default':
      v.fn?.('default');
      walk(node.value, bound, v);
      walk(node.fallback, bound, v);
      return;
    case 'unary':
      walk(node.operand, bound, v);
      return;
    case 'binary':
      walk(node.left, bound, v);
      walk(node.right, bound, v);
      return;
    case 'conditional':
      walk(node.test, bound, v);
      walk(node.consequent, bound, v);
      walk(node.alternate, bound, v);
      return;
    case 'list':
      for (const i of node.items) walk(i, bound, v);
      return;
    case 'map':
      for (const e of node.entries) walk(e.value, bound, v);
      return;
    case 'template':
      for (const e of node.values) walk(e, bound, v);
      return;
    default:
      return;
  }
}

class PathSet {
  private readonly seen = new Set<string>();
  readonly paths: string[][] = [];

  add(p: string[]): void {
    const key = JSON.stringify(p);
    if (!this.seen.has(key)) {
      this.seen.add(key);
      this.paths.push(p);
    }
  }
}

/**
 * Root-anchored static paths an expression reads, in first-read order, without
 * duplicates. Variables bound by list macros and `let` are excluded. A path
 * stops before the first index that is not a string literal. Functions that
 * read `env` add the fields they read, after the references of their
 * arguments.
 */
export function references(expr: Expr): string[][] {
  const set = new PathSet();
  walk(expr, null, { path: (p) => set.add(p) });
  return set.paths;
}

/** Collects references from several expressions into one deduplicated list. */
export function referencesOfAll(exprs: Iterable<Expr>): string[][] {
  const set = new PathSet();
  for (const e of exprs) walk(e, null, { path: (p) => set.add(p) });
  return set.paths;
}

/** Names of the functions and macros an expression calls, without duplicates. */
export function functionsUsed(expr: Expr): string[] {
  const out = new Set<string>();
  walk(expr, null, { fn: (n) => out.add(n) });
  return [...out];
}

/**
 * The references of a path: the path up to its first selector, then the
 * references of each selector expression, without duplicates.
 */
export function pathReferences(path: readonly PathSegment[]): string[][] {
  const set = new PathSet();
  const first = path.findIndex((s) => typeof s !== 'string');
  set.add((first < 0 ? path : path.slice(0, first)) as string[]);
  for (const s of path) if (typeof s !== 'string') walk(s.tree, null, { path: (p) => set.add(p) });
  return set.paths;
}

/** Distinct root identifiers an expression reads, excluding variables bound by list macros and `let`. */
export function freeIdentifiers(expr: Expr): string[] {
  const out = new Set<string>();
  walk(expr, null, { root: (n) => out.add(n) });
  return [...out];
}
