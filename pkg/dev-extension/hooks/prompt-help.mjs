// Copy and agent prompts for Live Hooks `(i)` prompt-help popovers.
// Pure module (zero DOM/Node deps) so every hook placement shares one source of truth and unit tests can import it directly.

export const HOOK_PROMPT_KINDS = Object.freeze(['hook', 'nav', 'page', 'widget', 'chat', 'tool', 'module']);

/**
 * Clickable example prompts shown on `/hooks` (`HooksPage.vue`).
 * Each opens the global conversation via `promptAgentWith(prompt, tag, ...)`.
 */
export const HOOK_EXAMPLE_PROMPTS = Object.freeze([
  Object.freeze({
    id:      'mock-review',
    kind:    'chat',
    icon:    'icon-comment',
    hue:     'teal',
    title:   'Mock review & annotate',
    summary: 'Review UI mock images in chat, draw notes on a canvas, and send annotated PNGs back.',
    prompt:  'Create a mock-review chat block hook with its starter skill so I can review mock images in chat, draw annotations on them, and send feedback back to my agent.',
    tag:     'hooks-mock-review',
  }),
  Object.freeze({
    id:      'page',
    kind:    'page',
    icon:    'icon-code',
    hue:     'blue',
    title:   'A page of your own',
    summary: 'Replace My Work or add a new page at an address you choose, with an entry in your bar.',
    prompt:  'Create a page hook at /standup showing my open pull requests and recent workspaces, and add it to my bar.',
    tag:     'hooks-page',
  }),
  Object.freeze({
    id:      'widget',
    kind:    'widget',
    icon:    'icon-dashboard',
    hue:     'cyan',
    title:   'A My Work widget',
    summary: 'Add a custom card to My Work with live counts and collapse support.',
    prompt:  'Create a My Work widget hook called status-feed that lists recent hook events with a live count badge, and add it to my My Work layout.',
    tag:     'hooks-widget',
  }),
  Object.freeze({
    id:      'nav',
    kind:    'nav',
    icon:    'icon-menu',
    hue:     'violet',
    title:   'Your bar and menu',
    summary: 'Rename, hide, reorder, or add entries in your top bar and Workbench menu.',
    prompt:  'Update my navigation hook to put Tools first in the bar and add a quick link to my custom pages.',
    tag:     'hooks-nav',
  }),
  Object.freeze({
    id:      'chat',
    kind:    'chat',
    icon:    'icon-list-flat',
    hue:     'green',
    title:   'A chat block',
    summary: 'Turn a structured workbench:<name> block from your agent into interactive UI in chat.',
    prompt:  'Create a chat block hook called diff-summary that renders a card of changed files with an Approve button, plus an agent prompt and skill.',
    tag:     'hooks-chat',
  }),
  Object.freeze({
    id:                  'tool',
    kind:                'tool',
    icon:                'icon-extension',
    hue:                 'orange',
    title:               'A tool',
    summary:             'A container your agents can start for one of your workspaces.',
    prompt:              'Create a tool hook called docs using docker.io/library/nginx:alpine on port 80 that serves workspace files, with agent instructions.',
    tag:                 'hooks-tool',
    requiresToolsAccess: true,
  }),
  Object.freeze({
    id:      'module',
    kind:    'module',
    icon:    'icon-file',
    hue:     'slate',
    title:   'Shared code',
    summary: 'Share helper functions and components across your other hooks.',
    prompt:  'Create a shared code hook called formatters that formats dates and badge labels for my pages.',
    tag:     'hooks-module',
  }),
]);

const CREATE_SPECS = Object.freeze({
  hook: Object.freeze({
    what:   'hook',
    label:  'Ask an agent to create a hook',
    intro:  'To create a new hook you can try',
    prompt: 'Create a hook that adds a release notes page at /notes and puts it in the bar',
    tag:    'new-hook',
  }),
  nav: Object.freeze({
    what:   'navigation hook',
    label:  'Ask an agent about navigation',
    intro:  'To change your bar and menu you can try',
    prompt: 'Update my navigation hook to put Tools first in the bar and hide Dependabot',
    tag:    'hook-nav',
  }),
  page: Object.freeze({
    what:   'page hook',
    label:  'Ask an agent to create a page hook',
    intro:  'To create a new page hook you can try',
    prompt: 'Create a page hook at /standup showing my open pull requests and recent workspaces',
    tag:    'new-hook-page',
  }),
  widget: Object.freeze({
    what:   'My Work widget hook',
    label:  'Ask an agent to create a widget hook',
    intro:  'To create a new My Work widget you can try',
    prompt: 'Create a My Work widget hook called status-feed that lists recent hook events with a live count badge, and add it to my My Work layout',
    tag:    'new-hook-widget',
  }),
  chat: Object.freeze({
    what:   'chat block hook',
    label:  'Ask an agent to create a chat block',
    intro:  'To create a new chat block you can try',
    prompt: 'Create a chat block called diff-summary that renders a card of changed files with an Approve button',
    tag:    'new-hook-chat',
  }),
  tool: Object.freeze({
    what:   'tool hook',
    label:  'Ask an agent to create a tool hook',
    intro:  'To create a new tool hook you can try',
    prompt: 'Create a tool hook called docs using docker.io/library/nginx:alpine on port 80 that serves workspace files',
    tag:    'new-hook-tool',
  }),
  module: Object.freeze({
    what:   'shared code hook',
    label:  'Ask an agent to create shared code',
    intro:  'To create shared code for your hooks you can try',
    prompt: 'Create a shared code hook called formatters that formats dates and badge labels for my pages',
    tag:    'new-hook-module',
  }),
});

const EDIT_SPECS = Object.freeze({
  nav: Object.freeze({
    what:   'navigation hook',
    label:  'Ask an agent to edit this navigation hook',
    intro:  'To edit this navigation hook you can try',
    action: 'to rename or reorder entries in the bar',
  }),
  page: Object.freeze({
    what:   'page hook',
    label:  'Ask an agent to edit this page hook',
    intro:  'To edit this page hook you can try',
    action: 'to add a filter bar and refresh button',
  }),
  widget: Object.freeze({
    what:   'My Work widget hook',
    label:  'Ask an agent to edit this widget hook',
    intro:  'To edit this widget hook you can try',
    action: 'to update its items, filters, or badge count',
  }),
  chat: Object.freeze({
    what:   'chat block hook',
    label:  'Ask an agent to edit this chat block',
    intro:  'To edit this chat block you can try',
    action: 'to update its card layout or actions',
  }),
  tool: Object.freeze({
    what:   'tool hook',
    label:  'Ask an agent to edit this tool hook',
    intro:  'To edit this tool hook you can try',
    action: 'to update its image or port settings',
  }),
  module: Object.freeze({
    what:   'shared code hook',
    label:  'Ask an agent to edit this shared code hook',
    intro:  'To edit this shared code hook you can try',
    action: 'to add a helper function',
  }),
  hook: Object.freeze({
    what:   'hook',
    label:  'Ask an agent to edit this hook',
    intro:  'To edit this hook you can try',
    action: 'to update its behavior',
  }),
});

/**
 * Return the popover copy, accessible label, example prompt, and agent conversation tag
 * for a Live Hooks `(i)` prompt-help trigger.
 */
export function hookPromptHelp({ kind = 'hook', mode = 'create', hookId = '' } = {}) {
  const k = String(kind || 'hook');

  if (mode === 'edit') {
    const base = EDIT_SPECS[k] || EDIT_SPECS.hook;
    const rawId = String(hookId || '').trim();
    const id = rawId || 'this-hook';
    const prompt = rawId
      ? `Edit my ${ base.what } ${ id } ${ base.action }`
      : `Edit this hook ${ base.action }`;
    const tag = rawId ? `edit-hook-${ id }` : 'edit-hook';

    return {
      what:  base.what,
      intro: base.intro,
      prompt,
      label: base.label,
      tag,
    };
  }

  const spec = CREATE_SPECS[k] || CREATE_SPECS.hook;

  return { ...spec };
}
