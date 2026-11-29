const config = require('./.shell/pkg/vue.config')(__dirname);

/*
 * The release is the stable channel (agents/docs/live-dev/plan.md §6.3): the entry gate reads
 * process.env.DEV_CHANNEL, which this defines 'stable' for every build-pkg. Only the extension-live
 * tool's config, which wraps this one (live-tool.mjs), defines it 'live', after this has run.
 *
 * When RELEASE_FAST_BUILD=1 is set in the cluster's release Job, skip thread-loader worker pools,
 * source maps, bundle analyzer and fork-ts-checker, and persist webpack's filesystem cache in
 * RELEASE_WEBPACK_CACHE across releases so incremental release builds complete in ~10-15s.
 */
if (process.env.RELEASE_FAST_BUILD === '1') {
  config.parallel = false;
  config.productionSourceMap = false;
}

const shellChain = config.chainWebpack;

config.chainWebpack = (chain) => {
  if (typeof shellChain === 'function') {
    shellChain(chain);
  }
  chain.plugin('define').tap((args) => {
    args[0]['process.env'] = Object.assign({}, args[0]['process.env'], { DEV_CHANNEL: JSON.stringify('stable') });

    return args;
  });
  if (process.env.RELEASE_FAST_BUILD === '1') {
    for (const name of ['webpack-bundle-analyzer', 'fork-ts-checker']) {
      if (chain.plugins.has(name)) {
        chain.plugins.delete(name);
      }
    }
  }
};

const shellConfigure = config.configureWebpack;

config.configureWebpack = (webpackConfig) => {
  const answer = typeof shellConfigure === 'function' ? shellConfigure(webpackConfig) : shellConfigure;

  if (process.env.RELEASE_FAST_BUILD === '1' && process.env.RELEASE_WEBPACK_CACHE) {
    webpackConfig.cache = { type: 'filesystem', cacheDirectory: process.env.RELEASE_WEBPACK_CACHE };
    webpackConfig.performance = Object.assign({}, webpackConfig.performance, { hints: false });
  }

  return answer;
};

module.exports = config;
