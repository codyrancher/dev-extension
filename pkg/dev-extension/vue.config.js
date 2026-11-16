const config = require('./.shell/pkg/vue.config')(__dirname);

/*
 * The release is the stable channel (docs/live-dev/plan.md §6.3): the entry gate reads
 * process.env.DEV_CHANNEL, which this defines 'stable' for every build-pkg. Only the extension-live
 * tool's config, which wraps this one (live-tool.mjs), defines it 'live', after this has run.
 */
const shellChain = config.chainWebpack;

config.chainWebpack = (chain) => {
  if (typeof shellChain === 'function') {
    shellChain(chain);
  }
  chain.plugin('define').tap((args) => {
    args[0]['process.env'] = Object.assign({}, args[0]['process.env'], { DEV_CHANNEL: JSON.stringify('stable') });

    return args;
  });
};

module.exports = config;
