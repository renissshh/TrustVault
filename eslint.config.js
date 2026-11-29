// One ESLint config for the whole repo: recommended rules, Node globals for the server and scripts,
// browser globals + React hooks rules for the website. Run with "npm run lint" in the project folder.
import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';

export default [
  { ignores: ['**/node_modules/', '**/dist/', 'mobile/android/', 'mobile/www/', 'server/storage/', 'server/dev-mail/'] },
  js.configs.recommended,
  {
    languageOptions: { globals: globals.node },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_|^next$|^req$|^res$', caughtErrors: 'none' }],
      'no-empty': ['error', { allowEmptyCatch: true }], // `catch {}` is used on purpose for best-effort steps
    },
  },
  // Playwright scripts: code inside page.evaluate() runs in the browser.
  { files: ['docs/video/**', 'tests/ui/**'], languageOptions: { globals: { ...globals.node, ...globals.browser } } },
  {
    files: ['client/**/*.{js,jsx}'],
    languageOptions: { globals: globals.browser, parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { 'react-hooks': reactHooks },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'warn' },
  },
];
