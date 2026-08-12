// ESLint flat config for apps/web (Next.js 15.5, flat config; `next lint` is deprecated).
//
// Phase 1 scope: ONLY the hex-color ban is active. Everything inherited from
// eslint-config-next (core-web-vitals + typescript) is turned OFF so the
// pre-existing codebase produces zero noise. The rule set is deliberately
// expanded in later phases of the design-system revamp.
//
// The legacy configs are converted with FlatCompat, matching the documented
// Next.js 15 flat-config setup.

import { FlatCompat } from '@eslint/eslintrc';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({ baseDirectory: __dirname });

// eslint-config-next: core-web-vitals + typescript, converted to flat config.
const nextConfigs = [...compat.extends('next/core-web-vitals', 'next/typescript')];

// Phase 1: silence every rule shipped by the Next configs. Later phases flip
// these back on as the codebase is migrated.
const nextRulesOff = {};
for (const config of nextConfigs) {
  for (const rule of Object.keys(config.rules ?? {})) {
    nextRulesOff[rule] = 'off';
  }
}

// The only active rule: hardcoded 6-digit hex colors are banned in source.
const HEX_BAN = [
  'error',
  {
    selector: 'Literal[value=/^#[0-9a-fA-F]{6}$/]',
    message: 'Hardcoded hex colors are banned. Import from @/design-tokens instead.',
  },
];

/** @type {import('eslint').Linter.FlatConfig[]} */
export default [
  {
    ignores: [
      '**/node_modules/**',
      '**/.next/**',
      '**/coverage/**',
      '**/public/**',
      '**/next-env.d.ts',
      // Not linted by this config (guards already skip them too).
      '**/*.css',
      '**/*.md',
      '**/*.json',
      '**/*.tsbuildinfo',
    ],
  },
  {
    // Phase 1: every Next rule is off, so every pre-existing eslint-disable
    // directive in the codebase is "unused". Reporting them is noise; this is
    // re-enabled in later phases alongside the Next rule set.
    linterOptions: { reportUnusedDisableDirectives: 'off' },
  },
  // eslint-config-next core-web-vitals + typescript, all rules off.
  ...nextConfigs.map((config) => ({ ...config, rules: nextRulesOff })),
  {
    // Hex ban — source TS/TSX only (JSX classes and runtime chart colors).
    files: ['**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': HEX_BAN,
    },
  },
  {
    // The token module IS the source of truth for hex values, and the
    // tailwind config imports (and, pre-cleanup, re-declares) legacy hex
    // aliases — both are allowed to contain hex.
    files: ['src/design-tokens/**/*.{ts,tsx}', 'tailwind.config.ts'],
    rules: {
      'no-restricted-syntax': 'off',
    },
  },
];
