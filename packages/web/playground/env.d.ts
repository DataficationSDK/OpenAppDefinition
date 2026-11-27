/** A stylesheet the build bundles as text (esbuild's text loader). */
declare module '*.css' {
  const text: string;
  export default text;
}

/** The samples the build lists, from `samples.ts` and each example's definition. */
declare const __OAD_SAMPLES__: import('./samples.ts').SampleEntry[] | undefined;
