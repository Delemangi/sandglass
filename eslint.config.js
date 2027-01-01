import { base, node, perfectionist, prettier } from 'eslint-config-imperium';

// Modules Herdr provides to mods at runtime.
const HERDR_MODULES = ['^herdr$', '^gpui-kit$', '^gpui-base$'];

// What Herdr runs in QuickJS: main.js and every module it imports. The Node
// helpers (`*-usage.js`, `*-tier.js`, `claude-document.js`, `find-profiles.js`, `go-keyring.js`,
// `run-hidden.js`) are not listed.
const QUICKJS_FILES = [
  'mods/sandglass/actions.js',
  'mods/sandglass/cards.js',
  'mods/sandglass/context.js',
  'mods/sandglass/drag.js',
  'mods/sandglass/focus.js',
  'mods/sandglass/format.js',
  'mods/sandglass/launch.js',
  'mods/sandglass/layout.js',
  'mods/sandglass/main.js',
  'mods/sandglass/names.js',
  'mods/sandglass/options.js',
  'mods/sandglass/outages.js',
  'mods/sandglass/parse/**/*.js',
  'mods/sandglass/prefs.js',
  'mods/sandglass/providers/**/*.js',
  'mods/sandglass/reader.js',
  'mods/sandglass/renewals.js',
  'mods/sandglass/settings-page.js',
  'mods/sandglass/sha256.js',
  'mods/sandglass/state.js',
  'mods/sandglass/strip.js',
  'mods/sandglass/widgets.js',
  'mods/sandglass/wsl.js',
];
const NOT_IN_QUICKJS = 'Herdr runs this in QuickJS, which does not have it.';
const NODE_ONLY_GLOBALS = [
  'AbortSignal',
  'Buffer',
  'Intl',
  'Temporal',
  '__dirname',
  '__filename',
  'process',
  'require',
  'structuredClone',
];

const config = [
  { ignores: ['mods/sandglass/gpui-kit.d.ts'] },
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
    files: ['**/*.js'],
    ignores: ['**/test/**/*.test.js'],
    rules: { 'sonarjs/no-empty-test-file': ['off'] },
  },
  {
    files: ['mods/sandglass/main.js'],
    languageOptions: { globals: { localStorage: 'readonly' } },
  },
  {
    files: QUICKJS_FILES,
    rules: {
      'no-restricted-globals': [
        'error',
        ...NODE_ONLY_GLOBALS.map((name) => ({ message: NOT_IN_QUICKJS, name })),
      ],
      'no-restricted-imports': [
        'error',
        { patterns: [{ message: NOT_IN_QUICKJS, regex: '^node:' }] },
      ],
      'no-restricted-syntax': [
        'error',
        {
          message: NOT_IN_QUICKJS,
          selector: 'ImportExpression[source.value=/^node:/]',
        },
      ],
    },
  },
];

export default config;
