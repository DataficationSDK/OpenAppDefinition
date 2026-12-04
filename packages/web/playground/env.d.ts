/** A stylesheet the build bundles as text (esbuild's text loader). */
declare module '*.css' {
  const text: string;
  export default text;
}

/** The samples the build lists, from `samples.ts` and each example's definition. */
declare const __OAD_SAMPLES__: import('./samples.ts').SampleEntry[] | undefined;

/** The files of `examples/documents/`, as the build writes them: every registry document the playground holds. */
declare const __OAD_DOCUMENTS__: string[] | undefined;

/** The worker bundle's address as the build gives it, with a stamp of the file's content: `code-worker.js?v=<stamp>`. */
declare const __OAD_WORKER_FILE__: string | undefined;

/** The engine binary's address as the build gives it, with a stamp of the file's content: `quickjs.wasm?v=<stamp>`. */
declare const __OAD_ENGINE_FILE__: string | undefined;
