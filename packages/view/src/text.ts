/**
 * A plain-text outline of a resolved view: roles, labels, values and state,
 * one node per line. Used in tests, in terminals and to read a view without
 * a browser. The output depends only on the tree, so it is deterministic.
 */
import { isObject } from './json.ts';
import type { Json, ResolvedView, ViewNode } from './types.ts';

const CORE = 'org.openappdefinition.core:';

function q(v: Json | undefined): string {
  if (typeof v === 'string') return JSON.stringify(v.length > 200 ? `${v.slice(0, 200)}...` : v);
  if (v === undefined) return 'none';
  const t = JSON.stringify(v);
  return t.length > 200 ? `${t.slice(0, 200)}...` : t;
}

function shortName(control: string | null): string {
  if (control === null) return 'placeholder';
  return control.startsWith(CORE) ? control.slice(CORE.length) : control;
}

function optionLabel(props: Record<string, Json>, value: Json | undefined): string {
  const options = Array.isArray(props['options']) ? props['options'] : [];
  const found = options.find((o) => isObject(o) && o['value'] === value);
  return isObject(found) && typeof found['label'] === 'string' ? q(found['label']) : q(value);
}

/** Facts about a node beyond its role and label, by control. */
function facts(node: ViewNode): string[] {
  const p = node.props;
  const out: string[] = [];
  const d = isObject(node.display) ? node.display : {};
  switch (shortName(node.control)) {
    case 'stack':
      if (p['direction'] === 'horizontal') out.push('horizontal');
      break;
    case 'grid':
      out.push(`${q(p['columns'])} columns`);
      break;
    case 'group':
      if (typeof p['description'] === 'string') out.push(q(p['description']));
      break;
    case 'text':
      out.push(q(p['value']));
      if (p['style'] !== undefined && p['style'] !== 'body') out.push(String(p['style']));
      break;
    case 'heading':
      out.push(`level ${q(p['level'])}`, q(p['value']));
      break;
    case 'stat':
      out.push(`value ${q(p['value'])}`);
      if (p['format'] !== undefined && p['format'] !== 'plain') out.push(String(p['format']));
      if (isObject(p['trend'])) out.push(`trend ${q(p['trend']['direction'])}${typeof p['trend']['label'] === 'string' ? ` ${q(p['trend']['label'])}` : ''}`);
      break;
    case 'progress':
      out.push(p['value'] === null || p['value'] === undefined ? 'in progress' : `${q(p['value'])} of ${q(p['max'])}`);
      break;
    case 'badge':
      if (p['tone'] !== undefined && p['tone'] !== 'neutral') out.push(String(p['tone']));
      break;
    case 'alert':
      out.push(String(p['tone']));
      if (typeof p['message'] === 'string') out.push(q(p['message']));
      if (p['dismissible'] === true) out.push('dismissible');
      break;
    case 'button':
      if (p['emphasis'] !== undefined && p['emphasis'] !== 'medium') out.push(`${String(p['emphasis'])} emphasis`);
      if (p['destructive'] === true) out.push('destructive');
      if (typeof p['icon'] === 'string') out.push(`icon ${p['icon']}`);
      break;
    case 'link':
      if (typeof p['view'] === 'string') out.push(`to view ${p['view']}`);
      else if (typeof p['url'] === 'string') out.push(`to ${q(p['url'])}`);
      else out.push('to nowhere');
      break;
    case 'image':
      out.push(p['source'] === null || p['source'] === undefined ? 'not loaded' : `source ${q(p['source'])}`);
      break;
    case 'icon':
      out.push(String(p['name']));
      break;
    case 'textInput':
    case 'numberInput':
    case 'dateInput':
    case 'slider':
      out.push(`value ${q(p['value'] ?? null)}`);
      if (p['required'] === true) out.push('required');
      break;
    case 'toggle':
      out.push(p['value'] === true ? 'on' : 'off');
      break;
    case 'choice':
      out.push(`value ${p['value'] === null || p['value'] === undefined ? 'none' : optionLabel(p, p['value'])}`);
      out.push(`options ${(Array.isArray(p['options']) ? p['options'] : []).map((o) => optionLabel(p, isObject(o) ? o['value'] : null)).join(', ')}`);
      if (p['required'] === true) out.push('required');
      break;
    case 'multiChoice':
      out.push(`value ${(Array.isArray(p['value']) ? p['value'] : []).map((v) => optionLabel(p, v)).join(', ') || 'none'}`);
      break;
    case 'fileInput':
      out.push(`${Array.isArray(p['value']) ? p['value'].length : 0} file(s)`);
      if (p['required'] === true) out.push('required');
      break;
    case 'form':
      out.push(d['valid'] === true ? 'valid' : 'not valid');
      if (typeof p['submitLabel'] === 'string') out.push(`submit ${q(p['submitLabel'])}`);
      if (typeof p['cancelLabel'] === 'string') out.push(`cancel ${q(p['cancelLabel'])}`);
      break;
    case 'list':
      out.push(`${q(d['count'] ?? 0)} item(s)`);
      if (d['count'] === 0 && typeof p['empty'] === 'string') out.push(`empty ${q(p['empty'])}`);
      break;
    case 'table':
      out.push(`${q(d['count'] ?? 0)} row(s)`);
      if (d['pageCount'] !== 1) out.push(`page ${q(d['page'])} of ${d['pageCount'] === null ? 'unknown' : q(d['pageCount'])}`);
      if (isObject(d['sort'])) out.push(`sorted by ${q(d['sort']['field'])} ${String(d['sort']['direction'])}`);
      if (d['count'] === 0 && typeof p['empty'] === 'string') out.push(`empty ${q(p['empty'])}`);
      break;
    case 'chart':
      out.push(String(p['kind']), `${Array.isArray(p['items']) ? p['items'].length : 0} record(s)`);
      out.push(`series ${(Array.isArray(p['series']) ? p['series'] : []).map((s) => (isObject(s) ? q(s['label']) : '')).join(', ')}`);
      break;
    case 'canvas':
      out.push(`${Array.isArray(p['scene']) ? p['scene'].length : 0} shape(s)`);
      if (typeof p['summary'] === 'string') out.push(q(p['summary']));
      break;
    case 'tabs':
      out.push(`tabs ${(Array.isArray(d['tabs']) ? d['tabs'] : []).map((t) => (isObject(t) ? `${t['index'] === d['selected'] ? '*' : ''}${q(t['label'])}` : '')).join(', ')}`);
      break;
    case 'dialog':
      out.push(p['open'] === true ? 'open' : 'closed');
      break;
    default:
      if (!node.control?.startsWith(CORE)) {
        for (const k of Object.keys(p).sort()) {
          const v = p[k];
          if (v === null || typeof v === 'object' || k === labelPropOf(node)) continue;
          out.push(`${k} ${q(v)}`);
        }
      }
  }
  return out;
}

function labelPropOf(node: ViewNode): string | undefined {
  for (const [k, v] of Object.entries(node.props)) if (typeof v === 'string' && v === node.accessibility.label) return k;
  return undefined;
}

function flags(node: ViewNode): string[] {
  const out: string[] = [];
  if (node.replaced !== null) out.push(`${node.replaced.by} for ${shortName(node.replaced.requested)}`);
  if (node.variant !== null) out.push(`variant ${node.variant}`);
  if (node.hidden) out.push('hidden');
  if (node.disabled) out.push('disabled');
  for (const p of node.problems) out.push(`problem: ${p.message}`);
  for (const b of node.blocked) out.push(`blocked ${b.prop}${b.path} (${b.code})`);
  for (const d of node.degraded) out.push(`degraded: ${d}`);
  if (node.handled.length > 0) out.push(`on ${node.handled.join(', ')}`);
  const bound = Object.entries(node.writable).filter(([, m]) => m === 'bound').map(([k]) => k);
  if (bound.length > 0) out.push(`bound ${bound.join(', ')}`);
  return out;
}

function line(node: ViewNode, depth: number): string {
  const head = `${'  '.repeat(depth)}- ${node.accessibility.role} (${shortName(node.control)})${node.accessibility.label === null ? '' : ` ${q(node.accessibility.label)}`}`;
  const rest = [...facts(node), ...flags(node).map((f) => `[${f}]`)];
  return rest.length === 0 ? head : `${head} ${rest.join(' ')}`;
}

function inline(node: ViewNode): string {
  const rest = [...facts(node), ...flags(node).map((f) => `[${f}]`)];
  return `${node.accessibility.role} (${shortName(node.control)})${node.accessibility.label === null ? '' : ` ${q(node.accessibility.label)}`}${rest.length === 0 ? '' : ` ${rest.join(' ')}`}`;
}

function isLeaf(node: ViewNode): boolean {
  return node.children.length === 0 && Object.values(node.slots).every((s) => s.length === 0);
}

function rows(node: ViewNode, depth: number, out: string[]): void {
  const d = isObject(node.display) ? node.display : {};
  const cells = Array.isArray(node.slots['cell']) ? node.slots['cell'] : [];
  const byId = new Map(cells.map((c) => [c.id, c.nodes]));
  const columns = Array.isArray(node.props['columns']) ? node.props['columns'] : [];
  const pad = '  '.repeat(depth + 1);
  out.push(`${pad}columns: ${columns.map((c) => (isObject(c) ? q(c['label']) : '')).join(' | ')}`);
  for (const row of Array.isArray(d['rows']) ? d['rows'] : []) {
    if (!isObject(row)) continue;
    const nested: [string, ViewNode[]][] = [];
    const parts = (Array.isArray(row['cells']) ? row['cells'] : []).map((c) => {
      if (!isObject(c)) return '';
      if (typeof c['slot'] === 'string') {
        const found = byId.get(c['slot']) ?? [];
        if (found.length === 0) return '(empty)';
        if (found.every(isLeaf)) return `(${found.map(inline).join('; ')})`;
        nested.push([String(c['field']), found]);
        return '(below)';
      }
      return q(c['value']);
    });
    out.push(`${pad}row${row['selected'] === true ? ' [selected]' : ''}: ${parts.join(' | ')}`);
    for (const [field, found] of nested) {
      out.push(`${pad}  cell ${field}:`);
      for (const n of found) walk(n, depth + 3, out);
    }
  }
}

function walk(node: ViewNode, depth: number, out: string[]): void {
  out.push(line(node, depth));
  if (node.control === `${CORE}table`) {
    rows(node, depth, out);
  } else {
    for (const [slot, instances] of Object.entries(node.slots).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      for (const inst of instances) {
        if (inst.nodes.length === 0) continue;
        out.push(`${'  '.repeat(depth + 1)}${slot} ${inst.id}:`);
        for (const n of inst.nodes) walk(n, depth + 2, out);
      }
    }
  }
  for (const c of node.children) walk(c, depth + 1, out);
}

/** Renders a resolved view as an indented plain-text outline. */
export function renderText(view: ResolvedView): string {
  const out: string[] = [];
  out.push(`view ${view.view ?? '(none)'}${view.title === null ? '' : ` ${q(view.title)}`}${view.canGoBack ? ' [can go back]' : ''}`);
  out.push(`design ${view.design.id} ${view.design.version}${view.design.mode === null ? '' : ` mode ${view.design.mode}`}`);
  if (view.root !== null) walk(view.root, 0, out);
  else out.push('(nothing to show)');
  if (view.diagnostics.length > 0) {
    out.push('diagnostics:');
    for (const d of view.diagnostics) out.push(`  ${d.code}: ${d.message}${d.pointer === undefined ? '' : ` at ${d.part !== undefined && d.part.length > 0 ? `${d.part.join('.')}:` : ''}${d.pointer}`}`);
  }
  return `${out.join('\n')}\n`;
}
