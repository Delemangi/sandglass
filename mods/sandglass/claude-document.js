// Prints the parts of a Claude Code `.claude.json` that the panel shows: the
// account's names and the cached usage. Herdr reads files only up to 1 MiB,
// and this one can grow past that. Prints {} when there is no such file; exits
// with 1 when it can't be read (caught mid-write), so the panel asks again.
// Usage: node claude-document.js [--home <folder>] <file>
import fs from 'node:fs';

const ACCOUNT_FIELDS = [
  'accountUuid',
  'displayName',
  'emailAddress',
  'organizationName',
  'organizationType',
  'seatTier',
];

const read = (file) => {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- The file the panel asks for.
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') process.exitCode = 1;
    return null;
  }
};

const document = read(process.argv.at(-1));
const account = document?.oauthAccount;
const reply = {
  ...(document?.cachedUsageUtilization && {
    cachedUsageUtilization: document.cachedUsageUtilization,
  }),
  ...(account && {
    oauthAccount: Object.fromEntries(
      ACCOUNT_FIELDS.map((field) => [field, account[field]]),
    ),
  }),
};

process.stdout.write(`${JSON.stringify(reply)}\n`);
