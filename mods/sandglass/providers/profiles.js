// Several logins for one CLI live in sibling config folders: `~/.claude`,
// `~/.claude-2`, `~/.codex-work`. This finds them (plus folders from the
// settings) and gives each a stable card id.
import { parseJsonReply } from '../parse/common.js';
import { parseWslPath } from '../wsl.js';
import { runHelper } from './shared.js';

const PROFILES_TTL_MS = 10 * 60 * 1_000;
const NOT_ID_CHARACTERS = /[^\da-z-]+/gu;
const LEADING_DOT = /^\./u;

export const baseName = (dir) => dir.split('/').findLast(Boolean) ?? dir;

// ".claude-2" → "claude-2"; another folder name gets the base id as prefix.
const idFor = (base, folder) => {
  const name = folder
    .replace(LEADING_DOT, '')
    .toLowerCase()
    .replaceAll(NOT_ID_CHARACTERS, '-');
  return name.startsWith(base) ? name : `${base}-${name}`;
};

// Herdr mods cannot list folders, so a Node helper does; without Node, the
// likely names (`<folder>`, `<folder>-2` to `-9`) are checked directly. A
// folder counts when it holds one of `markers` (its login file first).
const discoverFolders = async (ctx, { folder, markers }) => {
  const result = await runHelper(
    ctx,
    ['find-profiles.js', folder, ...markers],
    {
      timeout: 10_000,
    },
  );
  const listed = result?.code === 0 ? parseJsonReply(result.stdout) : null;
  if (Array.isArray(listed?.profiles)) {
    return listed.profiles.filter((name) => typeof name === 'string');
  }
  const likely = [
    folder,
    ...Array.from({ length: 8 }, (_, i) => `${folder}-${i + 2}`),
  ];
  const found = await Promise.all(
    likely.map(async (name) => {
      for (const marker of markers) {
        if (await ctx.readText(ctx.inHome(name, marker))) return name;
      }
      return null;
    }),
  );
  return found.filter(Boolean);
};

const foldersKey = (base) => `${base}-profiles`;

// Looks for login folders again on the next read.
export const forgetProfiles = (ctx) => {
  for (const base of ['claude', 'codex']) ctx.forget(foldersKey(base));
};

// Which machine a settings folder is on: its WSL distribution (lower case),
// or null for this one.
const machineOf = (dir) => parseWslPath(dir)?.distro.toLowerCase() ?? null;

// Folders found before that have lost their login, or are gone: their cards go
// at once. Each is looked at again, as a failed search finds nothing either.
const dropLost = async (ctx, { base, found, ids, markers }) => {
  // A folder renamed or moved may have kept its card's id.
  const lost = (ctx.folders.get(base) ?? []).filter(
    (name) => !found.includes(name) && !ids.has(idFor(base, name)),
  );
  const unsure = await Promise.all(
    lost.map(async (name) => {
      const files = await Promise.all(
        markers.map((marker) => ctx.readLogin(ctx.inHome(name, marker))),
      );
      if (files.some(({ gone }) => !gone)) {
        ctx.unread(idFor(base, name));
        return name;
      }
      ctx.drop(idFor(base, name));
      return null;
    }),
  );
  ctx.folders.set(base, [...found, ...unsure.filter(Boolean)]);
};

// Every profile to read: the default folder, siblings with a login, and the
// settings' folders (which can also label a found one). Each has `dir`, `id`
// and, from the settings, `label`; the default one has `isDefault`. A folder
// inside a WSL distribution is read by that distribution's context only, so
// only while it runs.
export const findProfiles = async (ctx, { base, extra, folder, markers }) => {
  const folders = await ctx.remember(foldersKey(base), PROFILES_TTL_MS, () =>
    discoverFolders(ctx, { folder, markers }),
  );
  const profiles = [{ dir: ctx.inHome(folder), isDefault: true }];
  const found = folders ?? [];
  for (const name of found) {
    if (name !== folder) profiles.push({ dir: ctx.inHome(name) });
  }
  const here = ctx.wsl?.distro.toLowerCase() ?? null;
  for (const { dir, label } of extra) {
    const path = ctx.expand(dir);
    if (machineOf(path) !== here) continue;
    const known = profiles.find(
      (p) => p.dir.toLowerCase() === path.toLowerCase(),
    );
    if (known) known.label = label;
    else profiles.push({ dir: path, label });
  }

  const used = new Set();
  const named = profiles.map((profile) => {
    let id = profile.isDefault ? base : idFor(base, baseName(profile.dir));
    while (used.has(id)) id = `${id}-x`;
    used.add(id);
    return { ...profile, id };
  });
  await dropLost(ctx, { base, found, ids: used, markers });
  return named;
};
