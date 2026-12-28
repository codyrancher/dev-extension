// What sets an automation off, in a sentence: "When your review is requested or new commits are pushed in owner/app".
// The event ids themselves are the editor's, where a constraint is written against them. And a run that waits in line for
// room on this Rancher (designs/capacity), in the same few words wherever a run is drawn.
import { RUN_LIVE_STATES, runStateTone, runStateWord } from './automation-run-state.mjs';
import { ROOM_RUN, ROOM_RUN_TAKEN_OUT, roomRunWords } from './room-words.mjs';

const ITEMS = { issue: 'an issue', pr: 'a pull request' };

/** What happens, by the name's own word; `#` is the issue or the pull request. */
const HAPPENS = {
  assigned:             '# is assigned to you',
  unassigned:           '# is no longer assigned to you',
  commented:            'someone comments on #',
  'comment-edited':     'a comment on # is edited',
  closed:               '# is closed',
  reopened:             '# is reopened',
  'title-edited':       '# gets a new title',
  'body-edited':        '# gets a new description',
  labeled:              '# gets a label',
  unlabeled:            '# loses a label',
  'review-requested':   'your review is requested',
  opened:               'you open #',
  reviewed:             '# is reviewed',
  'review-commented':   'someone comments on the code of #',
  pushed:               'new commits are pushed',
  'checks-passed':      'checks pass',
  'checks-failed':      'checks fail',
  merged:               '# is merged',
  'ready-for-review':   'a draft is ready for review',
  'converted-to-draft': '# goes back to draft',
  '*':                  'anything happens on #',
};

const OTHERS = {
  'stage.changed':         'a workspace changes stage',
  'workspace.cost-update': 'the cost of a workspace changes',
};

const WHERE = { github: ' on GitHub', workspace: ' in a workspace', kubernetes: ' in the cluster' };

/** How many events a sentence names before it counts the rest. */
const NAMED = 3;

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function aThing(word) {
  return `${ /^[aeiou]/i.test(word) ? 'an' : 'a' } ${ word }`;
}

/** One event name, or a pattern of them, as something that happens. */
export function eventHappens(name) {
  const [kind, ...rest] = String(name || '').split('.');
  const what = rest.join('.');

  if (OTHERS[name]) {
    return OTHERS[name];
  }
  if (ITEMS[kind] && HAPPENS[what]) {
    return HAPPENS[what].replace('#', ITEMS[kind]);
  }
  const change = /^(.+)\.(created|updated|deleted)$/.exec(name);

  return change ? `${ aThing(change[1]) } is ${ change[2] }` : `${ name } happens`;
}

/** A cron schedule in words where they are plain, else the schedule itself. `09:00` is in the automation's own zone. */
export function cronWords(cron) {
  const text = String(cron || '').trim();
  const [minute, hour, day, month, weekday, more] = text.split(/\s+/);
  const plain = more === undefined && day === '*' && month === '*';
  const number = /^\d{1,2}$/;

  if (plain && weekday === '*' && hour === '*') {
    const every = /^\*\/(\d{1,2})$/.exec(minute);

    if (every || minute === '*') {
      return !every || every[1] === '1' ? 'Every minute' : `Every ${ every[1] } minutes`;
    }
    if (number.test(minute)) {
      return minute === '0' ? 'Every hour' : `Every hour at :${ minute.padStart(2, '0') }`;
    }
  }
  if (plain && number.test(minute) && number.test(hour)) {
    const at = `at ${ hour.padStart(2, '0') }:${ minute.padStart(2, '0') }`;
    const days = { '*': 'Every day', '1-5': 'Weekdays' }[weekday] || (/^[0-7]$/.test(weekday) ? `Every ${ DAYS[weekday] }` : '');

    if (days) {
      return `${ days } ${ at }`;
    }
  }

  return `On the schedule ${ text }`;
}

function either(list) {
  return list.length < 2 ? list.join('') : `${ list.slice(0, -1).join(', ') } or ${ list[list.length - 1] }`;
}

function onEvents(event = {}) {
  const names = event.names?.length ? event.names : ['*'];
  const said = [...new Set(names.map((name) => (name === '*' ? `anything happens${ WHERE[event.source] || '' }` : eventHappens(name))))];
  const shown = said.length > NAMED + 1 ? [...said.slice(0, NAMED), `${ said.length - NAMED } other things happen`] : said;
  const repos = event.repos?.length ? ` in ${ either(event.repos) }` : '';
  const authors = event.authors?.length ? ` on work by ${ either(event.authors.map((a) => `@${ String(a).replace(/^@/, '') }`)) }` : '';

  return `When ${ either(shown) }${ repos }${ authors }`;
}

/** Each of a definition's triggers as a sentence. By hand is always there, so it is said only when it is all there is. */
export function triggerWords(triggers, tz = '') {
  const words = [];

  for (const t of triggers || []) {
    if (t.type === 'cron') {
      words.push(`${ cronWords(t.cron) } (${ tz || 'UTC' })`);
    } else if (t.type === 'api') {
      words.push('When its address is called');
    } else if (t.type === 'resource') {
      const how = t.resource?.event;

      words.push(`When ${ aThing(t.resource?.type || 'resource') } is ${ !how || how === 'any' ? 'changed' : how }`);
    } else if (t.type === 'event') {
      words.push(onEvents(t.event));
    }
  }

  return words.length ? words : ['By hand only'];
}

/** What a run waits in line as, or null: the reading's entry (`capacity`, null while there is none), else the run's own. */
export function runLine(run, capacity = null) {
  if (!run || !RUN_LIVE_STATES.includes(run.state)) {
    return null;
  }
  if ((capacity?.ended || []).some((entry) => entry.id === run.line?.id)) {
    return null;
  }

  return (capacity?.line || []).find((line) => line.kind === 'run' && line.run === run.id) || run.line || null;
}

/** A run's word and tone in a list: "Waiting for room" while it is in line, else its state's own. */
export function runSaid(run, line = null) {
  return line ? { word: ROOM_RUN, tone: 'waiting' } : { word: runStateWord(run?.state), tone: runStateTone(run?.state) };
}

/** The note dev-api leaves on a run its person took out of line. */
const RUN_TAKEN_OUT = 'Taken out of line.';

/** What a run says of itself beside its state: its place in line, or its note, which is dev-api's for the log. */
export function runNote(run, line = null) {
  if (line) {
    return roomRunWords(line);
  }

  return run?.state === 'skipped' && run.note === RUN_TAKEN_OUT ? ROOM_RUN_TAKEN_OUT : String(run?.note || '');
}
