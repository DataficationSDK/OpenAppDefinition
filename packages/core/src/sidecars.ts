/**
 * The file names of the sidecar documents kept beside an OAD document: its
 * detached signatures and, for a definition, its history.
 */

function replaceFinalJson(fileName: string, suffix: string): string {
  if (typeof fileName !== 'string' || fileName === '') throw new TypeError('a sidecar is named after a file name');
  return fileName.endsWith('.json') ? `${fileName.slice(0, -'.json'.length)}${suffix}` : `${fileName}${suffix}`;
}

/**
 * The name of the signature sidecar of a document: its file name with the
 * final `.json` replaced by `.sig.json`, so `com.example.brand.oaddesign.json`
 * is signed by `com.example.brand.oaddesign.sig.json`. A name that does not
 * end in `.json` gets `.sig.json` appended.
 */
export function signatureSidecarName(fileName: string): string {
  return replaceFinalJson(fileName, '.sig.json');
}

/**
 * The name of the history sidecar of a definition: `x.oad.json` keeps its
 * history in `x.oad.history.json`. A name that does not end in `.json` gets
 * `.history.json` appended.
 */
export function historySidecarName(fileName: string): string {
  return replaceFinalJson(fileName, '.history.json');
}
