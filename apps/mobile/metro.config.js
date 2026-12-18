const path = require('path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

// Dependencies are installed flat in the repo root node_modules (nodeLinker: hoisted in the root pnpm-workspace.yaml).
// Metro's package exports resolution does not understand the conditional array of @babel/runtime, so point it straight at the flat directory.
const root = path.resolve(__dirname, '../..');

/**
 * Metro configuration
 * https://reactnative.dev/docs/metro
 *
 * @type {import('@react-native/metro-config').MetroConfig}
 */
const config = {
  // Dependencies are in the repo root node_modules, and Metro must be able to see the repo root (otherwise it cannot find packages under the root)
  watchFolders: [root],
  resolver: {
    unstable_enablePackageExports: false,
    // The local dev environment's database, logs, shards (services/*/.run*) and build output are written constantly, and Metro would keep refreshing the app when it sees them
    blockList: [/services\/[^/]+\/\.run[^/]*\/.*/, /apps\/mobile\/ios\/build\/.*/, /apps\/mobile\/\.phone-inbox\.local\/.*/],
    extraNodeModules: {
      '@babel/runtime': path.join(root, 'node_modules/@babel/runtime'),
    },
    // package exports is turned off (see above), so subpaths must be pointed at by hand: the system native tab bar is at @react-navigation/bottom-tabs/unstable
    resolveRequest: (context, moduleName, platform) => {
      if (moduleName === '@react-navigation/bottom-tabs/unstable') {
        return context.resolveRequest(context, path.join(root, 'node_modules/@react-navigation/bottom-tabs/lib/module/unstable/index.js'), platform);
      }
      return context.resolveRequest(context, moduleName, platform);
    },
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
