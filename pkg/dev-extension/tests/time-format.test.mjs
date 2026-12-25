import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

import { plural } from '../format.mjs';
import {
  agoCompact,
  agoWords,
  agoFullUnits,
  ageShort,
  agoSpaced,
  formatDuration,
  formatSpacedDuration,
  formatRunDuration,
  formatElapsedMinutes,
} from '../time-format.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

const NOW = Date.parse('2026-12-13T12:00:00Z');
const isoAgo = (ms) => new Date(NOW - ms).toISOString();

test('agoCompact to the second in the first minute, for a tool call\'s start; as ever after it', () => {
  const said = (s) => agoCompact(isoAgo(s * 1000), NOW, { seconds: true });

  assert.deepEqual([0, 1, 44, 59, 60, 300].map(said), ['0s ago', '1s ago', '44s ago', '59s ago', '1m ago', '5m ago']);
  assert.equal(agoCompact(new Date(NOW + 5000).toISOString(), NOW, { seconds: true }), '0s ago', 'a clock ahead of this one');
  assert.equal(agoCompact('', NOW, { seconds: true }), '');
  assert.equal(agoCompact(isoAgo(3000), NOW), 'just now');
});

test('plural() handles 0, 1, many, negative, and custom plural nouns', () => {
  assert.equal(plural(0, 'item'), '0 items');
  assert.equal(plural(1, 'item'), '1 item');
  assert.equal(plural(2, 'item'), '2 items');
  assert.equal(plural(-1, 'item'), '-1 items');
  assert.equal(plural(1, 'reply', 'replies'), '1 reply');
  assert.equal(plural(3, 'reply', 'replies'), '3 replies');
  assert.equal(plural(0, 'person', 'people'), '0 people');
});

test('agoCompact() handles invalid, future, boundaries, floor, and afterDay', () => {
  assert.equal(agoCompact('', NOW), '');
  assert.equal(agoCompact('not-a-date', NOW), '');
  assert.equal(agoCompact(isoAgo(-60_000), NOW), 'just now');
  assert.equal(agoCompact(isoAgo(0), NOW), 'just now');
  assert.equal(agoCompact(isoAgo(44_000), NOW), 'just now');
  assert.equal(agoCompact(isoAgo(45_000), NOW), '1m ago');
  assert.equal(agoCompact(isoAgo(59 * 60_000), NOW), '59m ago');
  assert.equal(agoCompact(isoAgo(60 * 60_000), NOW), '1h ago');
  assert.equal(agoCompact(isoAgo(23 * 3600_000), NOW), '23h ago');
  assert.equal(agoCompact(isoAgo(2 * 86_400_000), NOW), '2d ago');
  assert.equal(agoCompact(isoAgo(60 * 86_400_000), NOW), '2mo ago');

  // floor + afterDay mode (used by StrataBackup)
  assert.equal(agoCompact(isoAgo(59_000), NOW, { floor: true }), 'just now');
  assert.equal(agoCompact(isoAgo(90_000), NOW, { floor: true }), '1m ago');
  assert.equal(agoCompact(isoAgo(90 * 60_000), NOW, { floor: true }), '1h ago');
  assert.equal(
    agoCompact(isoAgo(2 * 86_400_000), NOW, { floor: true, afterDay: (at) => `date:${ at }` }),
    `date:${ NOW - 2 * 86_400_000 }`,
  );
});

test('agoWords() handles invalid, future, singular/plural, and year rollover', () => {
  assert.equal(agoWords('', NOW), '');
  assert.equal(agoWords('invalid', NOW), '');
  assert.equal(agoWords(isoAgo(-30_000), NOW), 'just now');
  assert.equal(agoWords(isoAgo(20_000), NOW), 'just now');
  assert.equal(agoWords(isoAgo(60_000), NOW), 'a minute ago');
  assert.equal(agoWords(isoAgo(5 * 60_000), NOW), '5 minutes ago');
  assert.equal(agoWords(isoAgo(60 * 60_000), NOW), 'an hour ago');
  assert.equal(agoWords(isoAgo(3 * 3600_000), NOW), '3 hours ago');
  assert.equal(agoWords(isoAgo(24 * 3600_000), NOW), 'a day ago');
  assert.equal(agoWords(isoAgo(42 * 86_400_000), NOW), '42 days ago');
  assert.equal(agoWords(isoAgo(61 * 86_400_000), NOW), '2 months ago');
  assert.equal(agoWords(isoAgo(370 * 86_400_000), NOW), 'a year ago');
});

test('agoFullUnits() handles 60m and 90m hour thresholds and afterDay fallback', () => {
  assert.equal(agoFullUnits('', NOW), '');
  assert.equal(agoFullUnits(isoAgo(30_000), NOW), 'just now');
  assert.equal(agoFullUnits(isoAgo(60_000), NOW), '1 minute ago');
  assert.equal(agoFullUnits(isoAgo(5 * 60_000), NOW), '5 minutes ago');
  assert.equal(agoFullUnits(isoAgo(3600_000), NOW), '1 hour ago');
  assert.equal(agoFullUnits(isoAgo(3 * 3600_000), NOW), '3 hours ago');
  assert.equal(agoFullUnits(isoAgo(2 * 86_400_000), NOW, { afterDay: () => 'Dec 11' }), 'Dec 11');

  // 90-minute threshold (releaseUpdatesAgo)
  assert.equal(agoFullUnits(isoAgo(75 * 60_000), NOW, { hourThresholdMin: 90 }), '75 minutes ago');
  assert.equal(agoFullUnits(isoAgo(120 * 60_000), NOW, { hourThresholdMin: 90 }), '2 hours ago');
  assert.equal(agoFullUnits(isoAgo(25 * 3600_000), NOW, { hourThresholdMin: 90, afterDay: () => 'on Dec 12' }), 'on Dec 12');
});

test('ageShort() and agoSpaced() preserve PR, AssistantFeed, FirstSteps, and NextUp contracts', () => {
  assert.equal(ageShort('', NOW), '');
  assert.equal(ageShort(isoAgo(-5000), NOW), 'now');
  assert.equal(ageShort(isoAgo(59_000), NOW), 'now');
  assert.equal(ageShort(isoAgo(5 * 60_000), NOW), '5 min');
  assert.equal(ageShort(isoAgo(3 * 3600_000), NOW), '3 h');
  assert.equal(ageShort(isoAgo(36 * 86_400_000), NOW), '36 d');

  // AssistantFeed style
  assert.equal(agoSpaced(isoAgo(10_000), NOW, { yesterday: true }), 'just now');
  assert.equal(agoSpaced(isoAgo(3 * 60_000), NOW, { yesterday: true }), '3 min ago');
  assert.equal(agoSpaced(isoAgo(2 * 3600_000), NOW, { yesterday: true }), '2 h ago');
  assert.equal(agoSpaced(isoAgo(30 * 3600_000), NOW, { yesterday: true }), 'yesterday');
  assert.equal(agoSpaced(isoAgo(72 * 3600_000), NOW, { yesterday: true }), '3 days ago');

  // FirstSteps style
  assert.equal(agoSpaced('', NOW, { maxUnit: 'hours', emptyOnInvalid: true }), '');
  assert.equal(agoSpaced(isoAgo(30 * 3600_000), NOW, { maxUnit: 'hours', emptyOnInvalid: true }), '30 h ago');

  // NextUp style
  assert.equal(agoSpaced(isoAgo(15 * 60_000), NOW, { suffix: '', dayThresholdHours: 48, dayUnit: 'd' }), '15 min');
  assert.equal(agoSpaced(isoAgo(36 * 3600_000), NOW, { suffix: '', dayThresholdHours: 48, dayUnit: 'd' }), '36 h');
  assert.equal(agoSpaced(isoAgo(72 * 3600_000), NOW, { suffix: '', dayThresholdHours: 48, dayUnit: 'd' }), '3 d');
});

test('duration helpers handle 0, negative, minute/hour boundaries, and run ranges', () => {
  assert.equal(formatDuration(0), '0s');
  assert.equal(formatDuration(-500), '0s');
  assert.equal(formatDuration(45_000), '45s');
  assert.equal(formatDuration(135_000), '2m 15s');
  assert.equal(formatDuration(3840_000), '1h 4m');

  assert.equal(formatSpacedDuration(0), '0 s');
  assert.equal(formatSpacedDuration(-1000), '0 s');
  assert.equal(formatSpacedDuration(48_000), '48 s');
  assert.equal(formatSpacedDuration(72_000), '1 min 12 s');
  assert.equal(formatSpacedDuration(120_000), '2 min');
  assert.equal(formatSpacedDuration(10 * 60_000 + 5_000), '10 min');
  assert.equal(formatSpacedDuration(10 * 60_000 + 5_000, { capMinutes: Infinity }), '10 min 5 s');

  assert.equal(formatRunDuration('', '', NOW), '');
  assert.equal(formatRunDuration(isoAgo(12_000), '', NOW), '12s');
  assert.equal(formatRunDuration(isoAgo(184_000), '', NOW), '3m 4s');
  assert.equal(formatRunDuration(isoAgo(5400_000), '', NOW), '1.5h');
  assert.equal(formatRunDuration(isoAgo(10_000), isoAgo(4_000), NOW), '6s');

  assert.equal(formatElapsedMinutes(-1000), '0m');
  assert.equal(formatElapsedMinutes(4 * 60_000), '4m');
  assert.equal(formatElapsedMinutes(72 * 60_000), '1h 12m');
});

test('automations.ts exports outcomeTone() and EventsTab/EventOutcomes do not duplicate it', async(t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-ext-auto-'));

  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, 'http.mjs'), 'export const devApi = async () => ({});');
  fs.mkdirSync(path.join(dir, 'dev-api'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'dev-api/automation-rules.mjs'), 'export const evaluateEvent = () => ({}); export const conditionScope = () => ({});');
  fs.writeFileSync(path.join(dir, 'time-format.mjs'), read('time-format.mjs'));

  const src = stripTypeScriptTypes(read('automations.ts'))
    .replace("'./http'", "'./http.mjs'")
    .replace("'./dev-api/automation-rules.mjs'", "'./dev-api/automation-rules.mjs'");

  fs.writeFileSync(path.join(dir, 'automations.mjs'), src);

  const { outcomeTone } = await import(pathToFileURL(path.join(dir, 'automations.mjs')).href);

  assert.equal(outcomeTone('run'), 'done');
  assert.equal(outcomeTone('blocked'), 'attention');
  assert.equal(outcomeTone('throttled'), 'attention');
  assert.equal(outcomeTone('error'), 'error');
  assert.equal(outcomeTone('disabled'), 'muted');
  assert.equal(outcomeTone('muted'), 'muted');
  assert.equal(outcomeTone('unknown'), 'muted');

  for (const file of ['components/automations/EventsTab.vue', 'components/automations/EventOutcomes.vue']) {
    const vue = read(file);

    assert.doesNotMatch(vue, /outcomeTone\s*\([^)]*\)\s*\{/, `${ file } should import outcomeTone instead of redefining it`);
  }
});
