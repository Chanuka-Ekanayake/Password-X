// Build: copy src/ into dist/chrome and dist/firefox, swapping in the right manifest.
// No bundler, no dependencies - the extension ships the same ES modules it is written in.
import { cp, rm, mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const TARGETS = ['chrome', 'firefox'];
const SKIP = new Set(['manifest.chrome.json', 'manifest.firefox.json']);

for (const target of TARGETS) {
  const out = join('dist', target);
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });

  for (const entry of await readdir('src', { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    await cp(join('src', entry.name), join(out, entry.name), { recursive: true });
  }

  const manifest = await readFile(join('src', `manifest.${target}.json`), 'utf8');
  await writeFile(join(out, 'manifest.json'), manifest);
  console.log(`built dist/${target}`);
}
