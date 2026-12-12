// Syntax-checks every script the mod ships, without running it.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';

const MOD_DIR = path.join(import.meta.dirname, '..', 'mods', 'sandglass');

const files = readdirSync(MOD_DIR, { recursive: true })
  .filter((name) => name.endsWith('.js'))
  .map((name) => path.join(MOD_DIR, name));

const failed = files.filter((file) => {
  const result = spawnSync(process.execPath, ['--check', file], {
    stdio: 'inherit',
    timeout: 60_000,
  });
  return result.status !== 0;
});

if (failed.length > 0) {
  process.exitCode = 1;
} else {
  process.stdout.write(`Checked ${files.length} files.\n`);
}
