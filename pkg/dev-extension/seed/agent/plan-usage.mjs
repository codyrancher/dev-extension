/**
 * How much of the plan's allowance is gone this week, for the sidebar's usage bar.
 *
 * Run in the agent pod by dev-api (`/system/usage`), because the login it needs is here and nowhere
 * else: the shared Claude login the panes use, in the pane home's `.claude/.credentials.json`. The
 * token is read, used for the one request the CLI's own `/usage` makes, and never printed - what
 * comes out is the numbers alone, one JSON line on stdout.
 *
 * It does not renew an expired login. That is the CLI's job and the credentials sync's (see
 * claude-credentials.mjs); a login past its time is reported as such, and dev-api keeps the last
 * numbers it had rather than drawing an empty bar.
 *
 * Google's Antigravity is not here: its quota service answers only the Antigravity app itself,
 * and refuses a request that is not, project or not. Its CLI keeps the numbers in memory and
 * writes none of them down.
 *
 * `usageFrom` has no network and no disk, and tests/plan-usage.test.mjs holds its shapes.
 */
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);

/** What the CLI's own `/usage` reads. The beta header is what lets an OAuth login ask. */
const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
const BETA = 'oauth-2025-04-20';

/** One window: the share of it used, 0-100, and when it starts again. Null for a window not there. */
function windowOf(w) {
  return w && typeof w.utilization === 'number' && Number.isFinite(w.utilization)
    ? { percent: Math.max(0, Math.round(w.utilization)), resetsAt: String(w.resets_at || '') }
    : null;
}

/**
 * The answer, cut down to what a bar draws.
 *
 * `week` is the plan's weekly limit across models - the one `/usage` calls "Current week (all
 * models)" - and the bar is that. The five-hour session and the per-model weekly limits come along
 * for the tooltip, where a plan has them.
 *
 * @param {any} answer what Anthropic said
 * @param {string} plan the login's subscription, e.g. `max`
 */
export function usageFrom(answer, plan = '') {
  return {
    plan:     String(plan || ''),
    week:     windowOf(answer?.seven_day),
    session:  windowOf(answer?.five_hour),
    opus:     windowOf(answer?.seven_day_opus),
    sonnet:   windowOf(answer?.seven_day_sonnet),
  };
}

/**
 * Parse `agy -p "/usage"` TSV output into the same shape `usageFrom` produces (`percent` = % used,
 * converted from agy's "Remaining %" so the sidebar bar reads the same direction as Claude's).
 *
 * Example lines:
 *   Gemini Models\tWeekly Limit Remaining\t96%\t2026-11-28T16:46:19Z
 *   Gemini Models\tFive Hour Limit Remaining\t86%\t2026-11-21T21:46:19Z
 */
export function agyUsageFrom(text) {
  const out = {
    week: null, session: null, claudeWeek: null, claudeSession: null,
  };

  for (const raw of String(text || '').split('\n')) {
    const parts = raw.trim().split('\t');

    if (parts.length < 3) {
      continue;
    }
    const [group, kind, pctRaw, resetsAt = ''] = parts;
    const match = /(\d+(?:\.\d+)?)\s*%/.exec(pctRaw || '');

    if (!match) {
      continue;
    }
    const remaining = Number(match[1]);

    if (!Number.isFinite(remaining)) {
      continue;
    }
    const win = {
      percent:  Math.max(0, Math.min(100, Math.round(100 - remaining))),
      resetsAt: String(resetsAt || '').trim(),
    };
    const isGemini = /gemini/i.test(group);
    const isClaude = /claude|gpt/i.test(group);
    const isWeek = /week/i.test(kind);
    const isFiveHour = /five\s*hour|5\s*h/i.test(kind);

    if (isGemini && isWeek) {
      out.week = win;
    } else if (isGemini && isFiveHour) {
      out.session = win;
    } else if (isClaude && isWeek) {
      out.claudeWeek = win;
    } else if (isClaude && isFiveHour) {
      out.claudeSession = win;
    }
  }
  if (!out.week && out.claudeWeek) {
    out.week = out.claudeWeek;
  }

  return out;
}

async function agy(home) {
  const localBin = `${ home }/.local/bin/agy`;
  const bin = fs.existsSync(localBin) ? localBin : 'agy';

  try {
    const { stdout } = await execFileAsync(bin, ['-p', '/usage', '--print-timeout', '15s'], {
      env:     { ...process.env, HOME: home },
      timeout: 20_000,
    });
    const parsed = agyUsageFrom(stdout);

    return parsed.week ? parsed : { error: 'no quota lines returned' };
  } catch (e) {
    if (e?.code === 'ENOENT') {
      return { error: 'not installed' };
    }

    return { error: `agy usage failed: ${ String(e?.message || e).slice(0, 120) }` };
  }
}

async function claude(home) {
  let login;

  try {
    login = JSON.parse(fs.readFileSync(`${ home }/.claude/.credentials.json`, 'utf8')).claudeAiOauth;
  } catch {
    return { error: 'not signed in' };
  }
  if (!login?.accessToken) {
    return { error: 'not signed in' };
  }
  if (login.expiresAt && login.expiresAt < Date.now()) {
    return { error: 'the login has expired; it is renewed when a conversation next runs' };
  }
  try {
    const answer = await fetch(USAGE_URL, {
      headers: { authorization: `Bearer ${ login.accessToken }`, 'anthropic-beta': BETA },
      signal:  AbortSignal.timeout(15_000),
    });

    if (!answer.ok) {
      return { error: `Anthropic answered ${ answer.status }` };
    }

    return usageFrom(await answer.json(), login.subscriptionType);
  } catch (e) {
    return { error: `Anthropic could not be reached: ${ String(e?.message || e).slice(0, 120) }` };
  }
}

// By real path, as rest-idle.mjs does: /seed is a ConfigMap, so this file is a symlink and
// import.meta.url is where it points. Compared with the path as run, it never matched, and the
// script ran, asked nothing and printed nothing - an empty bar with no error anywhere.
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const home = process.env.HOME || '/workspace/.home';
  const [claudeRes, agyRes] = await Promise.all([claude(home), agy(home)]);

  process.stdout.write(`${ JSON.stringify({ claude: claudeRes, agy: agyRes, at: new Date().toISOString() }) }\n`);
}
