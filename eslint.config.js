import { base, node, perfectionist, prettier } from 'eslint-config-imperium';

// Modules Herdr provides to mods at runtime.
const HERDR_MODULES = ['^herdr$', '^gpui-kit$', '^gpui-base$'];

const config = [
  { ignores: ['mods/agent-usage/gpui-kit.d.ts'] },
  ...base,
  node,
  prettier,
  perfectionist,
  {
    rules: {
      // Field names mirror the providers' JSON replies.
      camelcase: ['error', { properties: 'never' }],
      'import-x/no-unresolved': ['error', { ignore: HERDR_MODULES }],
      // Herdr's QuickJS runtime and Node 24 have no Temporal.
      'unicorn/prefer-temporal': ['off'],
    },
  },
  {
    // eslint-plugin-sonarjs 4.2.3 applies this rule to every file, not only tests.
    files: ['**/*.{js,mjs}'],
    ignores: ['**/test/**'],
    rules: { 'sonarjs/no-empty-test-file': ['off'] },
  },
  {
    files: ['mods/agent-usage/main.js'],
    languageOptions: { globals: { localStorage: 'readonly' } },
  },
];

export default config;
