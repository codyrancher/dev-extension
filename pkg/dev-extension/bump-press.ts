/**
 * The presses of a bot's bump in its workspace and in the pull request window, as My Work's row has them
 * (home/run-action.ts): approved and merged after the question, handed to the agent to review, or that review forgotten.
 * Each place asks with its own dialog, which My Work's question would not open over.
 */
import { approveAndMerge, startDependabotReview, closeDependabotReview } from './reviews';
import { mergeWay, mergeQuestion, mergeNotice } from './merge-ways.mjs';
import type { MergeWayId } from './merge-ways';
import { requireSetup } from './setup-status';
import { editedPrompt } from './home/run-action';
import { readBumpReviews } from './home/home-data';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Bump {
  number: number;
  repo: string;
  title?: string;
}

/** What a press came to: `said`, for the place's notice, and `merged`; null when the person said no. It throws what GitHub said. */
export async function pressBump(store: Json, id: string, bump: Bump, ask: (question: Json) => Promise<unknown>, vars: Record<string, string> = {}): Promise<{ said: string; merged: boolean } | null> {
  const n = `#${ bump.number }`;

  if (mergeWay(id)) {
    if (!await requireSetup(['github'], `Merging ${ n } is done on GitHub as you.`) || !await ask(mergeQuestion(id, { number: bump.number, title: bump.title || '' }))) {
      return null;
    }
    const { steps } = await approveAndMerge(bump.number, bump.repo, id as MergeWayId);

    return { said: mergeNotice(id, { number: bump.number, branchKept: steps.some((step) => step.step === 'delete-branch' && !step.ok) }), merged: true };
  }
  if (id === 'bot-forget') {
    await closeDependabotReview(bump.number);
    await readBumpReviews();

    return { said: `The review of ${ n } is forgotten.`, merged: false };
  }
  if (!await requireSetup(['github', 'agent'], `To review the Dependabot bump ${ n }, Workbench starts your coding agent on it.`)) {
    return null;
  }
  const started = await startDependabotReview(store, { number: bump.number }, bump.repo, editedPrompt('bot-review', vars));

  await readBumpReviews();

  return { said: `Reviewing Dependabot's ${ n } in ${ started.workspace }.`, merged: false };
}
