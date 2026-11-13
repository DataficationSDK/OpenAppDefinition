import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire, builtinModules } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The package runs in browsers as well as Node, so its source must not reach
// for Node built-ins, and neither may anything it loads at runtime.

const srcDir = fileURLToPath(new URL('../src/', import.meta.url));
const builtins = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : name.endsWith('.ts') ? [path] : [];
  });
}

function specifiers(text: string): string[] {
  const found: string[] = [];
  const patterns = [
    /\bfrom\s+['"]([^'"]+)['"]/g,
    /\bimport\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) for (const match of text.matchAll(pattern)) found.push(match[1]!);
  return found;
}

test('no file under src imports a Node built-in module', () => {
  const offenders: string[] = [];
  for (const file of sourceFiles(srcDir)) {
    const text = readFileSync(file, 'utf8');
    for (const spec of specifiers(text)) {
      if (spec.startsWith('node:') || builtins.has(spec)) offenders.push(`${relative(srcDir, file)}: ${spec}`);
    }
    if (/\brequire\s*\(/.test(text)) offenders.push(`${relative(srcDir, file)}: uses require`);
    if (/\bprocess\.|\b__dirname\b|\b__filename\b/.test(text)) offenders.push(`${relative(srcDir, file)}: uses a Node global`);
  }
  assert.deepEqual(offenders, []);
});

test('the schemas are imported as JSON modules from spec/0.2/schema', () => {
  const text = readFileSync(join(srcDir, 'schemas.ts'), 'utf8');
  for (const kind of ['common', 'definition', 'catalog', 'design', 'history', 'signature']) {
    assert.match(text, new RegExp(`from '\\.\\./\\.\\./\\.\\./spec/0\\.2/schema/${kind}\\.schema\\.json' with \\{ type: 'json' \\}`));
  }
});

test('the Ajv build the package uses loads no Node built-in and no dynamic require', () => {
  const require = createRequire(join(srcDir, 'validate.ts'));
  const entry = require.resolve('ajv/dist/2020.js');
  const seen = new Set<string>();
  const problems: string[] = [];
  const visit = (file: string): void => {
    if (seen.has(file) || !file.endsWith('.js')) return;
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/\brequire\(([^)]*)\)/g)) {
      const argument = match[1]!.trim();
      const literal = /^["']([^"']+)["']$/.exec(argument);
      if (literal === null) {
        problems.push(`${file}: dynamic require(${argument})`);
        continue;
      }
      const spec = literal[1]!;
      if (builtins.has(spec)) {
        problems.push(`${file}: requires ${spec}`);
      } else if (spec.startsWith('.')) {
        const base = resolve(dirname(file), spec);
        const target = [base, `${base}.js`, join(base, 'index.js')].find((p) => existsSync(p) && statSync(p).isFile());
        if (target !== undefined) visit(target);
      } else {
        visit(createRequire(file).resolve(spec));
      }
    }
  };
  visit(entry);
  assert.ok(seen.size > 20, 'the walk should reach the Ajv modules');
  assert.deepEqual(problems, []);
});
