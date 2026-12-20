import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function collectSources(dir, files = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      collectSources(path, files);
      continue;
    }
    if (name.endsWith('.d.ts')) continue;
    if (/\.(ts|js|mts|mjs)$/.test(name)) files.push(path);
  }
  return files;
}

const files = collectSources('src');
if (files.length === 0) {
  console.error('compile: no source files found under src/');
  process.exit(1);
}

const result = spawnSync(
  'bun',
  [
    'build',
    '--no-bundle',
    '--outdir',
    'dist',
    '--root',
    'src',
    '--target',
    'node',
    '--format',
    'esm',
    '--packages',
    'external',
    '--sourcemap=external',
    ...files,
  ],
  { stdio: 'inherit' },
);

process.exit(result.status ?? 1);
