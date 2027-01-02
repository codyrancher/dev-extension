/**
 * How much of the plan's allowance is gone this week, for the sidebar's usage bar.
 *
 * Run in an agent pod by dev-api, because the login it needs is there and nowhere else: the Claude
 * login that pod's panes use, in the pane home's `.claude/.credentials.json`. Since multi-user phase
 * 3 each person's pod has its own (plan 2.6), so a reading is the person's whose pod dev-api ran it in.
 * The token is read, used for the one request the CLI's own `/usage` makes, and never printed - what
 * comes out is the numbers alone, one JSON line on stdout.
 *
 * It does not renew an expired login. That is the CLI's job and the credentials sync's (see
 * claude-credentials.mjs); a login past its time is reported as such, and dev-api keeps the last
 * numbers it had rather than drawing an empty bar.
 *
 * Google's Antigravity is asked through its own CLI (`agy -p /usage`, agyUsageFrom), run as the
 * pane home's owner (agyRunAs): its quota service answers only the Antigravity app itself.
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

/**
 * Who agy runs as: the owner of the home it is given, when this runs as root.
 *
 * dev-api runs this script by exec into the agent pod, which is root, and agy run as root wrote its
 * files there as root and 0600 - `cache/onboarding.json` above all, every five minutes - and the agy
 * every pane runs as node could no longer read them ("failed to load onboarding status: permission
 * denied", 2026-11-26), while agy itself, as root, could not use the login either ("You are not
 * logged into Antigravity"), so the bar it was asked for was never drawn.
 *
 * @param {string} home
 * @param {() => number} [uid] this process's uid
 * @returns {{ uid?: number, gid?: number }}
 */
export function agyRunAs(home, uid = () => process.getuid?.() ?? -1) {
  if (uid() !== 0) {
    return {};
  }
  try {
    const st = fs.statSync(home);

    return st.uid === 0 ? {} : { uid: st.uid, gid: st.gid };
  } catch {
    return {};
  }
}

async function agy(home) {
  const localBin = `${ home }/.local/bin/agy`;
  const bin = fs.existsSync(localBin) ? localBin : 'agy';

  try {
    const { stdout } = await execFileAsync(bin, ['-p', '/usage', '--print-timeout', '15s'], {
      env:     { ...process.env, HOME: home },
      timeout: 20_000,
      ...agyRunAs(home),
    });
    const parsed = agyUsageFrom(stdout);

    return parsed.week ? parsed : { error: 'no quota lines returned' };
  } catch (e) {
    if (e?.code === 'ENOENT') {
      return { error: 'not installed' };
    }
    // agy's own words for it, cut off below before the part that says so, in the ones /system/health and the bars read.
    if (/authentication required|not (?:signed|logged) in/i.test(`${ e?.message || '' }\n${ e?.stderr || '' }`)) {
      // A sign-in Google took back leaves its file, and that person has used it: not one who never did.
      return { error: fs.existsSync(`${ home }/.gemini/antigravity-cli/antigravity-oauth-token`) ? 'login has expired' : 'not signed in' };
    }

    return { error: `agy usage failed: ${ String(e?.message || e).slice(0, 120) }` };
  }
}

/**
 * Whose Claude account this pod's login is, as the CLI recorded it at sign-in (`oauthAccount` in
 * ~/.claude.json), so the setup page can say whose login the pod's conversations run on; '' unknown.
 */
function claudeAccount(home) {
  try {
    const account = JSON.parse(fs.readFileSync(`${ home }/.claude.json`, 'utf8')).oauthAccount;

    return String(account?.emailAddress || account?.displayName || '').slice(0, 200);
  } catch {
    return '';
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

    const account = claudeAccount(home);

    return { ...usageFrom(await answer.json(), login.subscriptionType), ...(account ? { account } : {}) };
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
