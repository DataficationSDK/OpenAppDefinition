#!/usr/bin/env node
// The oad command. It is plain JavaScript so that a Node too old to run the TypeScript sources can still read it
// and say in one line which Node is needed. The sources are loaded only once the version is known to run them.
import { nodeVersionProblem } from './node-version.js';

const problem = nodeVersionProblem(process.versions.node);
if (problem === undefined) {
  await import('../src/bin.ts');
} else {
  process.stderr.write(`${problem}\n`);
  process.exitCode = 1;
}
