// What Settings → People and one person's sheet both say of a person, and what each asks before acting on them.

/** What an agent is doing. A state that is absent could not be read, which is not the same as stopped. */
const AGENTS = {
  running:  { label: 'Running', tone: 'done' },
  starting: { label: 'Starting', tone: 'working', pulse: true },
  failing:  { label: 'Failing', tone: 'error' },
  stopped:  { label: 'Stopped', tone: 'muted' },
  never:    { label: 'Never started', tone: 'muted' },
};

export function personAgent(person) {
  return AGENTS[person.agentState] || { label: 'n/a', tone: 'muted' };
}

export function personName(person) {
  return String(person.name || person.displayName || person.username || person.userId || '');
}

export function personFirstName(person) {
  return personName(person).split(/\s+/)[0];
}

export function personIsAdmin(person) {
  return Boolean(person.admin || person.access === 'admin');
}

/** An administrator's access, and access that comes from the group, are not taken away one by one (N1.3, N1.5). */
export function personCanLoseAccess(person, isMe) {
  return !personIsAdmin(person) && person.access !== 'group' && person.state !== 'removed' && !isMe;
}

export function workspacesCount(person) {
  const n = Number(person.workspacesCount || 0);

  return `${ n } workspace${ n === 1 ? '' : 's' }`;
}

/** What losing access costs that nothing brings back: dev-api takes a person's roles away with it (accessPeopleRevokeWorkloads). */
export const SHARING_LOST = 'The sharing isn\'t, and giving access again doesn\'t bring it back';

/** Both of these need a reason, which the person sees. */
function askedWhy(person, question) {
  return {
    input: true, inputLabel: 'Why', placeholder: `${ personFirstName(person) } sees this`, ...question,
  };
}

export function stopAgentQuestion(person, stop) {
  const first = personFirstName(person);

  return askedWhy(person, {
    title:        `Stop ${ personName(person) }'s agent?`,
    message:      `${ first }'s conversations stop and are kept; they wake when ${ first } opens them. ${ first } sees that you stopped it, and why.`,
    confirmLabel: 'Stop it',
    failed:       (e) => `Could not stop ${ first }'s agent: ${ e?.message || e }.`,
    work:         (reason) => stop(person.userId, reason),
  });
}

export function removeAccessQuestion(person, remove) {
  const first = personFirstName(person);

  return askedWhy(person, {
    title:        `Remove ${ personName(person) }'s access?`,
    message:      `${ first } can no longer open Workbench, and ${ first }'s agent and workspaces stop. The workspaces, conversations and notes are kept. ${ SHARING_LOST }: ${ first } leaves other people's workspaces, and collaborators in ${ first }'s become viewers.`,
    confirmLabel: 'Remove access',
    danger:       true,
    failed:       (e) => `Could not remove ${ first }'s access: ${ e?.message || e }.`,
    work:         (reason) => remove(person.userId, reason),
  });
}

/** For a component with ask.ts's mixin and an `error` of its own. */
export const askThen = {
  methods: {
    /** Ask, then do it: whether it was done. What fails is said in the dialog, or in `error` once the dialog was closed. */
    async askThen(question) {
      this.error = '';
      try {
        return await this.askText(question) !== null;
      } catch (e) {
        this.error = question.failed(e);

        return false;
      }
    },
  },
};
