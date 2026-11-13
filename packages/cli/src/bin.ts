#!/usr/bin/env node
import { main } from './main.ts';
import { processIo } from './process.ts';

const code = await main(process.argv.slice(2), processIo());
process.exitCode = code;
// 130 means a second interruption asked to stop without waiting for the app.
if (code === 130) process.exit(code);
