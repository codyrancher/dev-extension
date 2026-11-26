/**
 * Antigravity's model, effort and mode, for the chat's pill and picker (2026-11-20).
 *
 * agy records none of them in its transcript, so the chat read nothing and offered nothing: the pill
 * and the model menu were Claude's alone. agy draws all three in its footer (`plan · Gemini 4 Neon ·
 * medium`), lists its models with `agy models` (`<id>\t<Name> (<Effort>)`), and takes `/model <id>`,
 * `/effort <level>` and Shift+Tab for the mode. So the chat reads the footer, offers the list, and
 * types those same commands.
 */

/** agy's modes in the order Shift+Tab steps through them; `default` is the one its footer names nothing for. */
export const AGY_MODES = ['auto', 'plan', 'default', 'accept-edits'];


/**
 * The footer's mode, model and effort, from the bottom of the pane's screen; null when it is not drawn.
 * It ends the last line, after `? for shortcuts` or alone, and has no mode in `default`.
 *
 * What may follow it (2026-11-26): ` · 1 task(s) · /tasks` while background work runs and
 * ` · 1 subagent(s)` while a subagent does, and a model with one effort (`GPT-OSS 120B`) draws no
 * effort at all. Anchored on the effort at the very end, the pill went blank for as long as a task ran.
 */
const AGY_FOOTER_COUNTS = /(?:\s+·\s+\d+\s+(?:task|subagent|agent)\(s\)(?:\s+·\s+\/tasks)?)+\s*$/;
const AGY_FOOTER_MODES = '(auto|plan|accept-edits)';

export function agyFooter(screen) {
  const lines = String(screen || '').split('\n').map((line) => line.replace(/\s+$/, '')).filter(Boolean);

  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 3); i--) {
    const line = lines[i].replace(AGY_FOOTER_COUNTS, '');
    const m = new RegExp(`(?:^|\\s{2,})(?:${ AGY_FOOTER_MODES } · )?([A-Za-z][\\w .()-]{0,60}?) · (low|medium|high|xhigh|max)$`).exec(line)
      // No effort: only a name that is a model's, so a hint line ending in words is not read as one.
      || new RegExp(`(?:^|\\s{2,})(?:${ AGY_FOOTER_MODES } · )?((?:Gemini|Claude|GPT|Gemma|Orchestrator)\\b[\\w .()-]{0,60}?)()$`).exec(line);

    if (m) {
      return { mode: m[1] || 'default', model: m[2].trim(), effort: m[3] || '' };
    }
  }

  return null;
}

/**
 * The same three from agy's own status (`<pane>.agy.json`, agy-state.mjs's agyStatusOf), for when the
 * footer is not on screen - a panel over it, a dialog, a pane not read yet. Null when it says nothing.
 * The status names a mode only when it is not `default`, and an effort only for a model with several.
 */
export function agyStatusFooter(status) {
  const name = String(status?.model?.name || '').replace(/\s*\((?:Low|Medium|High|XHigh|Max)\)$/i, '');

  return name ? { mode: status.mode || 'default', model: name, effort: String(status.model.effort || '') } : null;
}

/** `agy models` as families, and a family's id at an effort: launch-options.mjs's, which dev-api shares. */
export { agyFamilies as agyModels, agyFamilyId as agyModelId } from './launch-options.mjs';

/** The Shift+Tabs from one mode to another; none when either is not one of agy's. */
export function agyModeKeys(from, to) {
  const a = AGY_MODES.indexOf(from);
  const b = AGY_MODES.indexOf(to);

  return a < 0 || b < 0 ? [] : Array((b - a + AGY_MODES.length) % AGY_MODES.length).fill('BTab');
}

/**
 * What the pill and the menu draw for an agy pane, in the shape chat-model.mjs's modelInfo answers for
 * claude. `picked` is a choice sent and not yet in the footer, marked `~` until it is.
 *
 * @param {{ footer?: any, picked?: any, families?: any[] }} input
 */
export function agyModelInfo({ footer = null, picked = {}, families = [] } = {}) {
  const p = picked || {};
  const model = p.model || footer?.model || '';
  const effort = p.effort || footer?.effort || '';
  const mode = p.mode || footer?.mode || '';
  const modelText = model && p.model ? `~${ model }` : model;
  const effortText = effort && p.effort ? `~${ effort }` : effort;
  const label = [modelText, effortText].filter(Boolean).join(' · ');
  const pending = !!(p.model || p.effort || p.mode);
  const spelled = model ? `${ [model, effort].filter(Boolean).join(' · ') }${ pending ? ' (switching)' : '' }` : '';
  const status = !model ? '' : pending ? `Switching to ${ [model, effort].filter(Boolean).join(' · ') }${ p.mode ? `, ${ p.mode } mode` : '' }.` : `On ${ model }${ mode ? `, ${ mode } mode` : '' }, as Antigravity's footer shows.`;
  const family = families.find((f) => f.name === model);

  return {
    known:        !!model,
    id:           model,
    running:      footer?.model || '',
    family:       model,
    effort,
    mode,
    efforts:      family?.efforts || [],
    source:       p.model ? 'pending' : 'running',
    effortSource: p.effort ? 'pending' : 'running',
    modelText,
    effortText,
    label,
    spelled,
    spoken:       model ? `Model: ${ spelled }. ${ status }` : '',
    status,
    effortNote:   p.effort ? 'from the next reply' : '',
    notes:        [],
    title:        status,
  };
}
