/**
 * Loaded with `node --import` before scripts/build.ts, so that a test can
 * make a second build whose host bundle differs from the first one's in its
 * bytes and nothing else: the build script's import of esbuild is answered
 * by build-variant-esbuild.ts, which puts a comment at the top of host.js
 * and passes everything else on unchanged. The build script itself runs as
 * written.
 */
import { registerHooks } from 'node:module';

const stand = new URL('./build-variant-esbuild.ts', import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'esbuild' && context.parentURL !== undefined && context.parentURL.endsWith('/scripts/build.ts')) return { url: stand, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
