module.exports = {
  root: true,
  extends: '@react-native',
  rules: {
    // Unused destructured fields start with _ ({ type: _t, ...rest }), and so do unused callback parameters: following the TypeScript convention, they are not reported
    '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true }],
  },
};
