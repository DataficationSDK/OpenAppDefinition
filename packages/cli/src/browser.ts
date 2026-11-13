/** Opening an address in the default browser with the platform's launcher. */
import { spawn } from 'node:child_process';

/** The launcher command and its arguments for one platform. The address is always a separate argument, never passed through a shell. */
export function launcher(platform: string, url: string): { command: string; args: string[] } {
  if (platform === 'darwin') return { command: 'open', args: [url] };
  if (platform === 'win32') return { command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] };
  return { command: 'xdg-open', args: [url] };
}

/** Only web addresses are opened: anything else could make the launcher open a local file or read the address as an option. */
export function openableUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Starts the launcher and resolves once it has started; rejects when it cannot be started. */
export function openInBrowser(url: string, platform: string = process.platform): Promise<void> {
  if (!openableUrl(url)) return Promise.reject(new Error('not a web address'));
  // The normalized form is percent-encoded and starts with the scheme, so it cannot hold spaces or control characters or be read as an option.
  const { command, args } = launcher(platform, new URL(url).href);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', detached: true, shell: false });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}
