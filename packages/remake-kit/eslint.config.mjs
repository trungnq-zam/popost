import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { globalIgnores } from 'eslint/config';

// Lint config of packages/remake-kit only, so the repository's root config (shared with upstream popost) stays untouched.
export default tseslint.config(globalIgnores(['**/dist', 'adapters/**/bin']), {
  files: ['**/*.{ts,mjs}'],
  extends: [js.configs.recommended, ...tseslint.configs.recommended],
  languageOptions: { ecmaVersion: 2023, globals: globals.node },
  rules: {
    '@typescript-eslint/no-explicit-any': 'error',
    '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
  },
});
