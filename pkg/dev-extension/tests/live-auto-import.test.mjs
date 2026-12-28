// The live build's list of models, lists, detail and edit pages follows the checkout (LB1). The shell makes it once, as
// webpack starts: 0.3.1070 deleted two models, and every live build after it failed on them for two and a half hours. The
// configuration is the one the pod runs, over the shell's own, with a real webpack watching a small package.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { liveConfigFiles } from '../live-tool.mjs';

const PKG = path.join(import.meta.dirname, '..');
const REPO = path.join(PKG, '..', '..');
const SHELL = path.join(REPO, 'node_modules', '@rancher', 'shell');

test('a model deleted, one added and a folder that is new are each in the next live build, without a new start', { skip: !fs.existsSync(path.join(SHELL, 'pkg', 'auto-import.js')) && 'no node_modules here' }, async(t) => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'live-auto-import-'));
  const pkg = path.join(top, 'pkg', 'dev-extension');
  const cfg = path.join(top, 'live-config');
  const cwd = process.cwd();
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(pkg, file)), { recursive: true });
    fs.writeFileSync(path.join(pkg, file), text);
  };

  const index = 'import { importTypes } from \'@rancher/auto-import\';\nimportTypes({ register(kind, type, load) { load(); } });\n';

  write('index.js', index);
  write('models/first.js', 'export default \'the first model\';\n');
  write('models/second.js', 'export default \'the second model\';\n');
  fs.copyFileSync(path.join(PKG, 'vue.config.js'), path.join(pkg, 'vue.config.js'));
  fs.symlinkSync(fs.realpathSync(SHELL), path.join(pkg, '.shell'));
  fs.mkdirSync(cfg);
  Object.entries(liveConfigFiles()).forEach(([name, text]) => fs.writeFileSync(path.join(cfg, name), text));

  const config = {
    mode: 'production', context: pkg, entry: './index.js', output: { path: path.join(top, 'out') }, resolve: { alias: {} }, plugins: [], module: { rules: [] }, optimization: {},
  };

  process.chdir(pkg);
  t.after(() => {
    process.chdir(cwd);
    fs.rmSync(top, { recursive: true, force: true });
  });
  createRequire(path.join(cfg, 'x.js'))('./vue.config.js').configureWebpack(config);
  // The list's own plugins, and none that writes statuses, checks entries or takes seconds to load.
  config.plugins = config.plugins.filter((p) => p.getModuleList || !['LiveDonePlugin', 'NodePolyfillPlugin', 'NormalModuleReplacementPlugin'].includes(p.constructor.name));
  const compiler = createRequire(path.join(REPO, 'package.json'))('webpack')(config);
  const builds = [];
  let heard = () => {};
  const watching = compiler.watch({ ...config.watchOptions, aggregateTimeout: 50 }, (e, stats) => {
    const out = path.join(top, 'out');
    const errors = e ? [String(e)] : stats.compilation.errors.map((x) => x.message.split('\n')[0]);

    builds.push({ errors, text: errors.length ? '' : stats.compilation.getAssets().map((a) => fs.readFileSync(path.join(out, a.name), 'utf8')).join('\n') });
    heard();
  });

  t.after(() => new Promise((resolve) => watching.close(resolve)));
  /** The first build with every one of `has` in it and none of `hasNot`; a build that failed on the way fails here. */
  const built = async(what, has, hasNot) => {
    const until = Date.now() + 30_000;

    for (;;) {
      const last = builds.at(-1);

      assert.deepEqual(last?.errors || [], [], what);
      if (last && has.every((s) => last.text.includes(s)) && !hasNot.some((s) => last.text.includes(s))) {
        return;
      }
      assert.ok(Date.now() < until, `${ what }: no build has it; ${ builds.length } finished`);
      await new Promise((resolve) => {
        heard = resolve;
        setTimeout(resolve, 1000);
      });
    }
  };

  await built('the first build', ['the first model', 'the second model'], []);
  fs.rmSync(path.join(pkg, 'models/first.js'));
  // With an edit beside it, as in a commit: webpack alone can miss a deletion in the instant a build ends.
  write('index.js', `${ index }console.log('edited');\n`);
  await built('a model deleted', ['the second model'], ['the first model']);
  write('models/third.js', 'export default \'the third model\';\n');
  await built('a model added', ['the second model', 'the third model'], []);
  write('list/fourth.js', 'export default \'the fourth, a list\';\n');
  await built('a folder that was not there', ['the third model', 'the fourth, a list'], []);
  const settled = builds.length;

  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(builds.length, settled, 'a list made again does not set off another build');
});
