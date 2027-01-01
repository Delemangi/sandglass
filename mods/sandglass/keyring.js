// Node only. secret-tool says the same for a login that isn't in the Linux
// keyring and for one it may not read: locked, or the person dismissed the
// prompt. `search` tells them apart, as it finds locked items without asking.
// `attributes` are those given to `secret-tool lookup`.
import { execFileSync } from 'node:child_process';

export const isLockedAway = (attributes) => {
  try {
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- secret-tool lives wherever the distribution installs it.
    const found = execFileSync('secret-tool', ['search', ...attributes], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5_000,
    });
    return found.trim() !== '';
  } catch {
    return false;
  }
};
