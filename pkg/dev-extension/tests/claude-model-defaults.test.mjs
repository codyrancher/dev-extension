// The models claude's aliases run (seed/claude-defaults.mjs, CLAUDE_MODELS): written into a pod's settings.json where
// nobody set them, and given to a machine's claude in its process env (machine-transport.mjs, machineArgv), whose
// settings Workbench does not write; and the chat's model pill names what ran.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CLAUDE_MODELS } from '../seed/claude-defaults.mjs';
import { machineArgv } from '../seed/agent/machine-transport.mjs';
import { modelFamily, modelName } from '../chat-model.mjs';

const PKG = path.resolve(import.meta.dirname, '..');
const NEWEST = { ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5-6', ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-5-6' };

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-models-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  return dir;
}

/** claude-defaults.mjs run as the pods run it, on a home of its own, with no claude to ask its version of. */
function defaults(home, ...node) {
  const env = { HOME: home, PATH: path.dirname(process.execPath), TRUST_DIRS: home };
  const run = spawnSync(process.execPath, [...node, ...(node.length ? [] : [path.join(PKG, 'seed/claude-defaults.mjs')])], { env, encoding: 'utf8', cwd: PKG });

  assert.equal(run.status, 0, run.stderr);

  return run.stdout.trim();
}
const settingsOf = (home) => JSON.parse(fs.readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'));

test('the newest opus and sonnet, from the one constant', () => {
  assert.deepEqual(CLAUDE_MODELS, NEWEST);
});

test('claude-defaults sets both where nobody has, keeps what somebody set, and writes nothing the next time', (t) => {
  const fresh = scratch(t);

  assert.equal(defaults(fresh), '[claude] defaults written');
  assert.deepEqual(settingsOf(fresh).env, NEWEST);
  assert.equal(defaults(fresh), '[claude] defaults already set');

  const own = scratch(t);

  fs.mkdirSync(path.join(own, '.claude'));
  fs.writeFileSync(path.join(own, '.claude', 'settings.json'), JSON.stringify({ model: 'sonnet', env: { ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5-5', FAKE_OWN: '1' } }));
  defaults(own);
  assert.deepEqual(settingsOf(own).env, { ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5-5', FAKE_OWN: '1', ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-5-6' });
  assert.equal(settingsOf(own).model, 'sonnet');
});

test('claude-defaults puts a whole file in place of the old one, through a link too: a tab reading meanwhile never has half of it', (t) => {
  const home = scratch(t);
  const kept = path.join(home, 'dotfiles.json');
  const config = path.join(home, '.claude.json');

  fs.mkdirSync(path.join(home, '.claude'));
  fs.writeFileSync(kept, JSON.stringify({ FAKE_OWN: 1 }));
  fs.symlinkSync(kept, path.join(home, '.claude', 'settings.json'));
  fs.writeFileSync(config, JSON.stringify({ mcpServers: { FAKE_OWN: {} } }));
  // What a tab that opened each before the write goes on reading.
  const open = [kept, config].map((file) => fs.openSync(file, 'r'));

  defaults(home);
  assert.deepEqual(open.map((fd) => JSON.parse(fs.readFileSync(fd, 'utf8'))), [{ FAKE_OWN: 1 }, { mcpServers: { FAKE_OWN: {} } }]);
  assert.deepEqual([settingsOf(home).FAKE_OWN, JSON.parse(fs.readFileSync(config, 'utf8')).mcpServers], [1, { FAKE_OWN: {} }]);
  assert.equal(fs.lstatSync(path.join(home, '.claude', 'settings.json')).isSymbolicLink(), true);
  assert.deepEqual(fs.readdirSync(home).sort(), ['.claude', '.claude.json', 'dotfiles.json'], 'and nothing left beside them');
});

test('claude-defaults imported, as agents-api does for the constant, writes nothing', (t) => {
  const home = scratch(t);
  const url = new URL('../seed/claude-defaults.mjs', import.meta.url).href;

  assert.equal(defaults(home, '--input-type=module', '-e', `const m = await import(${ JSON.stringify(url) }); console.log(m.CLAUDE_MODELS.ANTHROPIC_DEFAULT_OPUS_MODEL)`), NEWEST.ANTHROPIC_DEFAULT_OPUS_MODEL);
  assert.deepEqual(fs.readdirSync(home), []);
});

test('a machine\'s claude is given both in its env unless the machine\'s env names one; agy is given neither', (t) => {
  const bin = scratch(t);

  for (const cli of ['claude', 'agy']) {
    fs.writeFileSync(path.join(bin, cli), '#!/bin/sh\nenv | grep -E "^(ANTHROPIC_DEFAULT|CLAUDE_AFK|AGY_CLI)" | sort\nfor a; do echo "arg:$a"; done\n', { mode: 0o755 });
  }
  const run = (cli, env = {}) => {
    const argv = machineArgv(cli, ['--model', 'opus', 'a b', '$HOME "q"'], CLAUDE_MODELS);
    const got = spawnSync(argv[0], argv.slice(1), { env: { PATH: `${ bin }:/usr/bin:/bin`, ...env }, encoding: 'utf8' });

    assert.equal(got.status, 0, got.stderr);

    return got.stdout.trim().split('\n');
  };
  const args = ['arg:--model', 'arg:opus', 'arg:a b', 'arg:$HOME "q"'];

  assert.deepEqual(run('claude'), ['ANTHROPIC_DEFAULT_OPUS_MODEL=claude-opus-5-6', 'ANTHROPIC_DEFAULT_SONNET_MODEL=claude-sonnet-5-6', 'CLAUDE_AFK_TIMEOUT_MS=86400000', ...args]);
  assert.deepEqual(run('claude', { ANTHROPIC_DEFAULT_OPUS_MODEL: 'machine-own' }), ['ANTHROPIC_DEFAULT_OPUS_MODEL=machine-own', 'ANTHROPIC_DEFAULT_SONNET_MODEL=claude-sonnet-5-6', 'CLAUDE_AFK_TIMEOUT_MS=86400000', ...args]);
  assert.deepEqual(run('agy'), ['AGY_CLI_HIDE_ACCOUNT_INFO=1', ...args]);
});

test('the chat names what ran: claude-opus-5-6 is "Opus 5.6" under opus, sonnet\'s likewise', () => {
  assert.deepEqual([modelName('claude-opus-5-6'), modelFamily('claude-opus-5-6')], ['Opus 5.6', 'opus']);
  assert.deepEqual([modelName('claude-sonnet-5-6[1m]'), modelFamily('claude-sonnet-5-6[1m]')], ['Sonnet 5.6', 'sonnet']);
});
