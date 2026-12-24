<script>
// The machines' confirmations (designs/machines/screens-s1.md, section 6): removing a machine (M9) or one machine
// workspace (W6), trusting a machine's changed host key, and "Use a key instead". Each asks first, then runs its work
// with the dialog up and spinning (components/ask.ts), so a remove that takes a few seconds is seen happening where it
// was asked for.
//
// Drawn by the page, never inside a machine's card: a dialog opened in the card would go with it when the pointer
// left for the dialog. The page holds this by a ref and calls the one it needs; each answers whether it was done, and
// "Use a key instead" what came of it, for the card's result line.
import { UiDialog } from '../../ui';
import ask from '../ask';
import {
  machineKeyUnreadSaid, machineNotRemovedSaid, machineRemoveQuestion, machineTrustQuestion, machineUseKeyQuestion, machineUseKeyResult, machineWorkspaceRemoveQuestion,
} from '../../machine-words.mjs';
import {
  checkMachine, pinMachine, removeMachine, removeMachineWorkspace, useKeyOnMachine,
} from '../../machines-api';
import { showMachineNotice } from '../../machine-notice.mjs';
import { devApiSaid } from '../../api';

/** dev-api's own 404 to a remove: it went in another tab, or in a try whose answer was lost. That is what was asked for. */
function goneAlready(e) {
  if (devApiSaid(e, 404)) {
    return null;
  }
  throw e;
}

export default {
  name: 'RemoveMachine',

  components: { UiDialog },

  mixins: [ask],

  /** `changed`: something was written, so whoever lists the machines reads them again. */
  emits: ['changed'],

  methods: {
    /**
     * Remove a machine and its workspaces: true once it is gone, false when the person kept it. Chats it could not end
     * go to the shell's notice, which outlives this page.
     */
    async removeMachine(machine) {
      let answer = null;
      const gone = await this.askQuestion({
        ...machineRemoveQuestion(machine),
        work: async() => {
          answer = await removeMachine(machine.id).catch(goneAlready);
        },
        failed: (e) => machineNotRemovedSaid(machine.name, e),
      });

      if (gone) {
        showMachineNotice(answer);
        this.$emit('changed');
      }

      return gone;
    },

    /** Remove one machine workspace: its terminals and chats stop, its folder stays. Chats left go to the notice. */
    async removeWorkspace(workspace, machine) {
      let answer = null;
      const gone = await this.askQuestion({
        ...machineWorkspaceRemoveQuestion(workspace, machine),
        work: async() => {
          answer = await removeMachineWorkspace(workspace.name).catch(goneAlready);
        },
        failed: (e) => machineNotRemovedSaid(workspace.name, e),
      });

      if (gone) {
        showMachineNotice(answer);
        this.$emit('changed');
      }

      return gone;
    },

    /**
     * Trust the key the machine offers now. The machine sheet, the only way here, shows it whole, so it is the one
     * pinned: dev-api scans again and refuses the pin (409) if the machine has moved on to another since. Then one
     * check, so the state is the new key's. A key the sheet could not show is never asked about: nothing named it.
     */
    async trust(machine) {
      const offered = String(machine.detail?.offered || '');

      if (!offered) {
        throw new Error(machineKeyUnreadSaid(machine));
      }
      const trusted = await this.askQuestion({
        ...machineTrustQuestion(machine),
        work: async() => {
          await pinMachine(machine.id, offered);
          await checkMachine(machine.id);
        },
      });

      if (trusted) {
        this.$emit('changed');
      }

      return trusted;
    },

    /**
     * "Use a key instead", on a password machine: the line goes into authorized_keys and the key is tried alone.
     * Answers the result line (`{ tone, text }`), or null when the person did not go on.
     */
    async useKey(machine) {
      let tried = null;
      const went = await this.askQuestion({
        ...machineUseKeyQuestion(machine),
        work: async() => {
          tried = await useKeyOnMachine(machine.id);
        },
      });

      if (!went) {
        return null;
      }
      this.$emit('changed');

      return machineUseKeyResult({ ...machine, publicKey: tried?.publicKey || machine.publicKey }, tried?.accepted === true);
    },
  },
};
</script>

<template>
  <UiDialog
    v-if="asking"
    v-bind="asking.question"
    data-testid="machine-dialog"
    @confirm="asking.answer(true, $event)"
    @cancel="asking.answer(false)"
  />
</template>
