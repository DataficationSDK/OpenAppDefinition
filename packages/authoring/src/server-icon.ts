/**
 * The project's mark as the icons the tool server gives of itself: the SVG
 * for any size, and PNGs of 64 and 256 pixels a side drawn from it. Each is
 * carried whole in a `data:` address, so a chat product draws it without
 * fetching anything, offline too. The files are read once, the first time
 * the icons are asked for; one that cannot be read is left out.
 */
import { readFileSync } from 'node:fs';
import type { Icon } from '@modelcontextprotocol/sdk/types.js';

const FILES: readonly { file: string; mimeType: string; sizes: string }[] = [
  { file: 'mark.svg', mimeType: 'image/svg+xml', sizes: 'any' },
  { file: 'mark-64.png', mimeType: 'image/png', sizes: '64x64' },
  { file: 'mark-256.png', mimeType: 'image/png', sizes: '256x256' },
];

let icons: Icon[] | undefined;

/** The server's icons, each with its type and size. */
export function serverIcons(): Icon[] {
  icons ??= FILES.flatMap(({ file, mimeType, sizes }) => {
    try {
      const bytes = readFileSync(new URL(`../icon/${file}`, import.meta.url));
      return [{ src: `data:${mimeType};base64,${bytes.toString('base64')}`, mimeType, sizes: [sizes] }];
    } catch {
      return [];
    }
  });
  return icons.map((i) => ({ ...i, sizes: [...i.sizes!] }));
}
