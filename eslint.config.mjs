import { FlatCompat } from '@eslint/eslintrc';

const compat = new FlatCompat({ baseDirectory: import.meta.dirname });

export default [
  { linterOptions: { reportUnusedDisableDirectives: false } },
  { ignores: ['.next/**', 'out/**', 'build/**', 'next-env.d.ts'] },
  ...compat.config({
    extends: ['next/core-web-vitals'],
    rules: { '@next/next/no-img-element': 'off' },
  }),
];
