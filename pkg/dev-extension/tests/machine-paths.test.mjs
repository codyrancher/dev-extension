/** machine-paths.mjs: a Windows path as Workbench keeps it, and as Windows writes it. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { isWindowsPath, machinePathKept, windowsPath } from '../machine-paths.mjs';

test('a Windows path is kept as POSIX has it, and any other path is kept as it is', () => {
  for (const [typed, kept] of [
    ['C:\\Users\\dev\\site', '/c/Users/dev/site'], ['c:/Users/dev/', '/c/Users/dev'], ['D:', '/d'], ['D:\\', '/d'], ['~\\site\\', '~/site'], ['\\', '/'],
    ['~/a\\b', '~/a\\b'], ['/srv/a:b', '/srv/a:b'], ['~', '~'], ['', ''], ['C:relative', 'C:relative'],
  ]) {
    assert.equal(machinePathKept(typed), kept, typed);
  }
  assert.deepEqual(['C:\\x', 'C:', '~\\', '\\', '/c/x', '~/x', 'Cx:\\'].map(isWindowsPath), [true, true, true, true, false, false, false]);
});

test('a kept path is written as Windows has it, and comes back the same', () => {
  for (const [kept, shown] of [['/c/Users/dev/site', 'C:\\Users\\dev\\site'], ['/d', 'D:\\'], ['~/site', '~\\site'], ['/', '\\'], ['~', '~']]) {
    assert.equal(windowsPath(kept), shown, kept);
    assert.equal(machinePathKept(shown), kept, shown);
  }
});
