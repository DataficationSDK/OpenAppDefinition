/**
 * Stands in for esbuild where build-variant.ts sends the build script's
 * import: the build of the host bundle (the entry point named `host`) gets
 * a comment at its top, which changes the bytes of host.js and nothing it
 * does; every other build is passed on as it was asked for.
 */
import { build as realBuild } from 'esbuild';
import type { BuildOptions } from 'esbuild';

/** The comment put at the top of host.js. */
export const HOST_BANNER = '/* another build of the host bundle */';

export function build(options: BuildOptions): ReturnType<typeof realBuild> {
  const entries = options.entryPoints;
  const isHost = entries !== undefined && !Array.isArray(entries) && 'host' in entries;
  return realBuild(isHost ? { ...options, banner: { js: HOST_BANNER } } : options);
}
