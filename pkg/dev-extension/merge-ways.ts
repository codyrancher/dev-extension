/**
 * Which ways of merging a repository allows (GitHub's `allow_squash_merge` and `allow_merge_commit`), read once per
 * repository on the first button that offers a merge there, and kept until the page is loaded again. Reactive: a button
 * offers both ways until the answer is in, and also when it can't be read, where GitHub's refusal is what says so
 * (merge-ways.mjs mergeRefused) and takes the refused way off the buttons.
 */
import { reactive } from 'vue';
import { githubReadNow } from './github';

/** A merge by its action's id (merge-ways.mjs): the way it is sent, and whether it approves first. */
export type MergeWayId = 'merge' | 'merge-commit' | 'bot-merge' | 'bot-merge-commit';

export interface AllowedMerges { squash?: boolean; merge?: boolean }

const held = reactive<Record<string, AllowedMerges>>({});
const asked = new Set<string>();

/** What `repo` allows, as far as it is known now; the first call for a repository starts its one read. */
export function allowedMerges(repo: string): AllowedMerges {
  if (repo && !asked.has(repo)) {
    asked.add(repo);
    githubReadNow(`/repos/${ repo }`).then((answer) => {
      // GitHub says neither to somebody who can't push there. A way refused meanwhile stays off.
      held[repo] = {
        ...(typeof answer?.allow_squash_merge === 'boolean' ? { squash: answer.allow_squash_merge } : {}),
        ...(typeof answer?.allow_merge_commit === 'boolean' ? { merge: answer.allow_merge_commit } : {}),
        ...held[repo],
      };
    }).catch(() => {
      // Both stay offered: a repository that can't be read is no reason to hide the merge.
    });
  }

  return held[repo] || {};
}

/** GitHub refused this way for `repo`: it is no longer offered there. */
export function noteRefusedMerge(repo: string, method: 'squash' | 'merge') {
  held[repo] = { ...held[repo], [method]: false };
}
