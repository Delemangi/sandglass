import { parseJsonReply } from '../parse/common.js';
import { parseOpenCode } from '../parse/opencode.js';
import { runHelper } from './shared.js';

export const provider = {
  icon: 'icons/opencode.svg',
  id: 'opencode-go',
  name: 'OpenCode Go',
  program: 'opencode',
  tint: true,
  usageUrl: 'https://opencode.ai/auth',
};

const collectOpenCode = async (ctx) => {
  if (ctx.isCooling(provider.id)) return ctx.rateLimited(provider);
  const result = await runHelper(ctx, ['opencode-usage.js'], {
    timeout: 30_000,
  });
  // Exit code 2: no OpenCode login on this machine.
  if (!result || result.code === 2) return null;
  if (result.code !== 0) {
    return ctx.unavailable(provider, 'OpenCode usage unavailable');
  }
  const body = parseJsonReply(result.stdout);
  if (!body) {
    return ctx.unavailable(provider, 'OpenCode returned invalid usage');
  }
  if (body.error) {
    if (String(body.error).includes('429')) {
      ctx.cool(provider.id);
      return ctx.rateLimited(provider);
    }
    return {
      ...ctx.unavailable(provider, String(body.error).slice(0, 120)),
      offline: body.offline === true,
    };
  }
  const parsed = parseOpenCode(body);
  return parsed.windows.length === 0
    ? ctx.noPlan(provider, 'No OpenCode Go limits reported')
    : ctx.report(provider, parsed);
};

export const collect = collectOpenCode;
