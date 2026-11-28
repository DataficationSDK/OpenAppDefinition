// Plain JavaScript that every Node from 18 on can read: the launcher imports it before anything else.

/** The oldest Node the command runs on, as major and minor. */
export const oldestNode = { major: 24, minor: 3 };

/**
 * Whether Node `version` (as `process.versions.node` gives it, with or without a leading `v`) runs the command.
 * A string that is not a version is not taken to be a Node that runs it.
 * @param {string} version
 * @returns {boolean}
 */
export function nodeRunsCommand(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (match === null) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > oldestNode.major || (major === oldestNode.major && minor >= oldestNode.minor);
}

/**
 * The one line that tells a person on Node `version` the command needs a later one, or undefined when it runs.
 * @param {string} version
 * @returns {string | undefined}
 */
export function nodeVersionProblem(version) {
  if (nodeRunsCommand(version)) return undefined;
  return `oad needs Node ${oldestNode.major}.${oldestNode.minor} or later (this is ${version}).`;
}
