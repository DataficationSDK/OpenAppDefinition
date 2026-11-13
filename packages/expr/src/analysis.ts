import type { Expr } from './ast.ts';

/** Macro variables in scope during a walk, innermost first. */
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
      return;
    case 'method':
      walk(node.target, bound, v);
      v.fn?.(node.name);
      for (const a of node.args) walk(a, bound, v);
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
 * duplicates. Macro-bound variables are excluded. A path stops before the
 * first index that is not a string literal.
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

/** Distinct root identifiers an expression reads, excluding macro-bound variables. */
export function freeIdentifiers(expr: Expr): string[] {
  const out = new Set<string>();
  walk(expr, null, { root: (n) => out.add(n) });
  return [...out];
}
