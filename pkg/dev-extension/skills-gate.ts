// The page's half of skills-gate.mjs: read the skills (held a minute, so a row of presses reads once) and say why a
// press would start nothing. Never throws. A failed read is held only a few seconds: right after Connect GitHub it can
// be Workbench's services not having the token yet (2026-12-01b, N1), and a press a moment later must read again.
import { listSkills } from './skills';
import { devSettings } from './dev-settings.mjs';
import { skillsGateRefusal, SKILLS_GATE_NEEDS } from './skills-gate.mjs';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

let held: { at: number; answer: Json; failure: Json } | null = null;

/** Why press `id` on work in `workRepo` would start nothing (S1 to S5), or '' when it may start. */
export async function skillsGateCheck(id: string, workRepo = ''): Promise<string> {
  if (!(SKILLS_GATE_NEEDS as Record<string, unknown>)[id]) {
    return '';
  }
  if (!held || Date.now() - held.at > (held.failure ? 5_000 : 60_000)) {
    try {
      held = { at: Date.now(), answer: await listSkills(), failure: null };
    } catch (e) {
      held = { at: Date.now(), answer: null, failure: { status: Number((e as Json)?.status) || 0, message: String((e as Json)?.message || e) } };
    }
  }

  return skillsGateRefusal(id, { ...held, repo: held.answer?.repo || devSettings().skillsRepo || '', workRepo });
}
