import { codexResetCount, parseCodex } from '../parse/codex.js';
import { baseName, findProfiles } from './profiles.js';
import { USER_AGENT } from './shared.js';

export const provider = {
  icon: 'mods/sandglass/codex.svg',
  id: 'codex',
  name: 'Codex',
  program: 'codex',
  tint: false,
  usageUrl: 'https://chatgpt.com/codex/settings/usage',
};

// Codex renews an old login by itself when it runs.
export const SIGN_IN = 'Run codex to refresh the login';

const FOLDER = '.codex';
const USAGE = 'https://chatgpt.com/backend-api/wham/usage';
// The usage resets themselves, for when they expire; asked only while the
// account holds some, and again when their count changes or after an hour.
const RESETS = 'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits';
const RESETS_TTL_MS = 60 * 60 * 1_000;

const fetchResets = async (ctx, headers) => {
  try {
    return await ctx.getJson(RESETS, headers);
  } catch {
    return null;
  }
};

const resetList = (ctx, { count, headers, id }) =>
  count > 0
    ? ctx.remember(`codex-resets:${id}:${count}`, RESETS_TTL_MS, () =>
        fetchResets(ctx, headers),
      )
    : null;

// "Default" for ~/.codex, "work" for ~/.codex-work, else the folder name.
const labelFor = (profile) => {
  if (profile.label) return profile.label;
  if (profile.isDefault) return 'Default';
  const folder = baseName(profile.dir);
  return folder.startsWith(`${FOLDER}-`)
    ? folder.slice(FOLDER.length + 1)
    : folder;
};

const collectProfile = async (ctx, profile, label) => {
  const { gone, json: auth } = await ctx.readLogin(`${profile.dir}/auth.json`);
  const tokens = auth?.tokens;
  const card = {
    ...provider,
    account: label,
    // A failed read has only the folder's label, not the account's (state.js).
    accountKey: String(tokens?.account_id ?? profile.id),
    configDir: profile.isDefault ? null : profile.dir,
    id: profile.id,
    // Named in the props, so not on the settings page.
    ...(label && profile.label && { labelled: true }),
    profile: baseName(profile.dir),
  };
  if (!tokens?.access_token) {
    // Signed out, rather than a file that couldn't be read this time.
    if (gone || auth) ctx.drop(card.id);
    else ctx.unread(card.id);
    return null;
  }
  // A login already read elsewhere this refresh (a copy in WSL) is asked once.
  if (!ctx.claim(tokens.access_token)) {
    ctx.dropCopy(card.id);
    return null;
  }
  // After the claim, so a copy of the login in WSL isn't asked instead.
  const hidden = ctx.hiddenCard(card);
  if (hidden) return hidden;
  if (ctx.isCooling(card.id)) return ctx.rateLimited(card);

  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${tokens.access_token}`,
    'User-Agent': USER_AGENT,
  };
  if (tokens.account_id) {
    headers['ChatGPT-Account-Id'] = String(tokens.account_id);
  }

  try {
    const body = await ctx.getJson(USAGE, headers);
    const resets = await resetList(ctx, {
      count: codexResetCount(body),
      headers,
      id: card.id,
    });
    const parsed = parseCodex(body, { now: ctx.now(), resets });
    const account =
      label && parsed.account ? `${label} · ${parsed.account}` : null;
    return ctx.report(card, {
      ...parsed,
      account: account ?? parsed.account ?? label,
    });
  } catch (error) {
    return ctx.failed(card, error, SIGN_IN);
  }
};

// One card per Codex login (`~/.codex`, `~/.codex-*`, the settings' folders);
// with several, each account also names its folder.
export const collect = async (ctx) => {
  const profiles = await findProfiles(ctx, {
    base: provider.id,
    extra: ctx.settings().codex,
    folder: FOLDER,
    markers: ['auth.json'],
  });
  const named = profiles.length > 1;
  return Promise.all(
    profiles.map((profile) =>
      collectProfile(ctx, profile, named ? labelFor(profile) : null),
    ),
  );
};
