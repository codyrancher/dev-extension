<script>
// Add a machine, as VS Code's Remote Explorer connects to a new SSH host (the person, 2026-12-24): one line saying how
// they connect, then only what the connection turns out to need, each asked when it is needed.
//
// 1. Where: the ssh command they already use. Connect makes the machine (state `new`) and asks it for its host key.
// 2. Its fingerprint: Continue pins it, and nothing signs in before (M3). The key is then tried, as ssh does first, and
//    the refusal names what the machine does take.
// 3. The password, when it takes one; else one command that adds Workbench's key. Either can be changed for the other.
//    A Windows machine, which its SSH server says it is, is given PowerShell's.
//
// 4. Connected, and that is all a machine needs: a workspace on it is offered, never made or asked for (the person,
//    2026-12-24: workspaces come and go while the machine stays).
//
// A sheet closed after the first step leaves the machine in the list as `Not set up`, and its card's Finish adding opens
// this again (`machine`): before the pin, at the key; after it, at the sign-in.
import {
  Box, Row, Stack, UiCode, UiField, UiIconButton, UiInput, UiModal, UiResultLine, UiSecretInput, UiSplitButton, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import {
  machineHostKeyFile, machineKeyKind, machinePrompt, machineUnreachableSentence, machineWhere,
} from '../../machine-words.mjs';
import {
  machineNameFrom, sshAddKeyCommand, sshCommand, sshCommandFor, sshTakesPassword, SSH_COMMAND_EXAMPLE, windowsAddKeyCommand,
} from '../../ssh-command.mjs';
import {
  addMachine, checkMachine, pinMachine, removeMachine, scanMachine, setMachinePassword,
} from '../../machines-api';

/** A name dev-api takes (dev-api/machines.mjs, MACHINES_NAME). */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

let seq = 0;

export default {
  name: 'AddMachineSheet',

  components: {
    Box, Row, Stack, UiCode, UiField, UiIconButton, UiInput, UiModal, UiResultLine, UiSecretInput, UiSplitButton, UiText,
  },

  mixins: [NarrowMixin],

  props: {
    /** A machine made already and not set up: the sheet opens at the step it stopped at. */
    machine: {
      type:    Object,
      default: null,
    },
    /** The person's machines, so a name or an address of theirs is refused before it is sent. */
    machines: {
      type:    Array,
      default: () => [],
    },
  },

  /**
   * `changed`: a machine was made, pinned or checked, so the list is read again. `connected`: it signed in; a page about
   * this machine already closes this. `create`: a workspace on it was asked for, with the machine as it is now, so the
   * page closes this and opens OpenFolderSheet.vue. `close`: the header's ×, or Done.
   */
  emits: ['changed', 'connected', 'create', 'close'],

  data() {
    seq += 1;
    const made = this.machine;

    return {
      step:    made ? (made.pinned ? 'sign-in' : 'key') : 'where',
      command: made ? sshCommandFor(made) : '',
      name:    made?.name || '',
      /** The person typed a name, so the command no longer changes it. */
      named:   !!made,
      errors:  {},
      /** The machine as made (POST /me/machines), then as pinned. */
      made,
      /** The host key it offered, `{ type, fingerprint }`. */
      offered: null,
      /** What it takes, as its refusal said (`publickey,password`), and which of the two is asked for. */
      methods: String(made?.detail?.methods || ''),
      using:   made && (made.signIn === 'password' || sshTakesPassword(made.detail?.methods)) ? 'password' : 'key',
      password: '',
      busy:    false,
      /** The key is being tried by itself: a password can be typed meanwhile. */
      trying:  false,
      result:  null,
      example: SSH_COMMAND_EXAMPLE,
      ids:     { result: `add-machine-result-${ seq }`, password: `add-machine-password-${ seq }` },
    };
  },

  computed: {
    asked() {
      return sshCommand(this.command);
    },

    title() {
      if (this.step === 'connected') {
        return `${ this.made.name } is connected`;
      }

      return this.step === 'where' ? 'Add a machine' : `Connect to ${ this.made.name }`;
    },

    subtitle() {
      return this.step === 'where' ? '' : machineWhere(this.made);
    },

    kind() {
      return machineKeyKind(this.offered?.type);
    },

    windows() {
      return (this.offered?.os || this.made?.os) === 'windows';
    },

    hostKeyFile() {
      return machineHostKeyFile(this.kind.file, this.windows ? 'windows' : '');
    },

    /** What adds the key, run where the person signs in to it from already: with their own command, options and all. */
    addKey() {
      return this.windows ? windowsAddKeyCommand(this.made.publicKey || '') : sshAddKeyCommand(this.asked.command || sshCommandFor(this.made), this.made.publicKey || '');
    },

    face() {
      if (this.step === 'connected') {
        return { id: 'done', label: 'Done' };
      }

      return this.step === 'key' ? { id: 'pin', label: 'Continue' } : { id: this.step === 'where' ? 'next' : 'check', label: 'Connect' };
    },

    caret() {
      if (this.step === 'connected') {
        return [{ id: 'create', label: 'Create workspace' }];
      }
      if (this.step !== 'sign-in') {
        return [];
      }
      if (this.using === 'password') {
        return [{ id: 'use-key', label: 'Use a key instead' }];
      }

      return [
        ...(sshTakesPassword(this.methods) ? [{ id: 'use-password', label: 'Use a password instead' }] : []),
        { id: 'copy-key', label: 'Copy only the key line' },
      ];
    },

    /** Back is in the header, beside the title: it is not another way to do what the face does. */
    goesBack() {
      return ['key', 'sign-in'].includes(this.step);
    },

    faceDisabled() {
      return (this.step === 'key' && !this.offered) || (this.step === 'sign-in' && this.using === 'password' && !this.password);
    },
  },

  watch: {
    /** The name follows the address until the person types one. */
    command() {
      this.errors = { ...this.errors, command: '' };
      if (!this.named) {
        this.name = machineNameFrom(this.asked.host, this.machines.map((m) => m.name));
      }
    },

    name() {
      this.errors = { ...this.errors, name: '' };
    },
  },

  mounted() {
    // Finish adding on a machine never pinned: the key it offers now; the one it offered before was never kept.
    if (this.step === 'key') {
      this.scan();
    } else if (this.step === 'sign-in' && this.made.signIn === 'key') {
      // The key first here too: the person may have added its line since, and then there is nothing to ask.
      this.signIn({ first: true });
    }
    this.focusField();
  },

  methods: {
    /** The step's field, ready to type in. The fingerprint has none: Enter there must never be a leftover press. */
    focusField() {
      this.$nextTick(() => (this.$refs.password || this.$refs.command)?.focus?.());
    },

    go(step) {
      this.step = step;
      this.focusField();
    },

    async pick(id) {
      if (this.busy) {
        return;
      }
      if (id === 'done' || id === 'create') {
        this.$emit(id === 'done' ? 'close' : 'create', this.made);

        return;
      }
      if (id === 'use-key' || id === 'use-password') {
        this.using = id === 'use-key' ? 'key' : 'password';
        this.result = null;
        this.password = '';
        this.focusField();

        return;
      }
      if (id === 'back') {
        this.result = null;
        this.password = '';
        this.go('where');

        return;
      }
      await {
        next: this.next, pin: this.pin, check: this.check, 'copy-key': this.copyKey,
      }[id]?.();
    },

    typeName(name) {
      this.name = name;
      this.named = !!name;
    },

    /** What is wrong with the first step, in the sheet's words. */
    checked() {
      const {
        host, user, port, error,
      } = this.asked;
      const name = this.name.trim();
      const others = this.machines.filter((m) => m.id !== this.made?.id);
      const same = !error && others.find((m) => m.host === host && m.user === user && Number(m.port) === port);
      const errors = {};

      if (error) {
        errors.command = error;
      } else if (same) {
        errors.command = `You already have this machine: it is ${ same.name }.`;
      }
      if (!name) {
        // With no command yet, the one error says what to do; the name follows it.
        if (!errors.command) {
          errors.name = 'Give it a name.';
        }
      } else if (!NAME.test(name)) {
        errors.name = 'Use letters, digits and dashes.';
      } else if (!same && others.some((m) => m.name === name)) {
        errors.name = `You already have a machine called ${ name }.`;
      }

      return errors;
    },

    /** Connect: the machine is made, once (again only if what it was made with changed), then its host key asked. */
    async next() {
      this.errors = this.checked();
      if (Object.keys(this.errors).length) {
        return;
      }
      const { host, user, port } = this.asked;
      const asked = {
        name: this.name.trim(), host, user, port,
      };

      this.busy = true;
      this.result = { tone: 'secondary', text: `Connecting to ${ host }…` };
      try {
        if (this.made && !Object.keys(asked).every((k) => String(this.made[k]) === String(asked[k]))) {
          // Made with what the person has since corrected: that one was never set up, and goes.
          await removeMachine(this.made.id);
          this.made = null;
        }
        if (!this.made) {
          this.made = await addMachine({ ...asked, signIn: 'key' });
          this.methods = '';
          this.$emit('changed');
        }
      } catch (e) {
        this.busy = false;
        this.result = null;
        if (e?.status === 409) {
          this.errors = { name: e.message };
        } else {
          this.result = { tone: 'error', text: e?.message || String(e) };
        }

        return;
      }
      if (this.made.pinned) {
        this.busy = false;
        this.result = null;
        this.go('sign-in');

        return;
      }
      await this.scan();
    },

    /** The key the machine offers now; on no answer, why, and the step stays. */
    async scan() {
      this.busy = true;
      this.result = { tone: 'secondary', text: `Connecting to ${ this.made.host }…` };
      try {
        this.offered = await scanMachine(this.made.id);
        this.result = null;
        this.go('key');
      } catch (e) {
        // What dev-api said, which is section 1's sentence when the agent pod could not reach it (its 502).
        this.result = { tone: 'error', text: e?.message || String(e) };
      } finally {
        this.busy = false;
      }
    },

    /** Continue: pinned only if the machine still offers what the person saw (M4), then signed in to. */
    async pin() {
      if (!this.offered) {
        return;
      }
      this.busy = true;
      this.result = { tone: 'secondary', text: `Connecting to ${ this.made.host }…` };
      try {
        this.made = await pinMachine(this.made.id, this.offered.fingerprint) || this.made;
        this.$emit('changed');
      } catch (e) {
        this.busy = false;
        if (e?.status === 409) {
          await this.scan();
          if (!this.result) {
            this.result = { tone: 'error', text: `${ this.made.host } offered a different key just now. Compare this one.` };
          }
        } else {
          this.result = { tone: 'error', text: e?.message || String(e) };
        }

        return;
      }
      await this.signIn({ first: true });
    },

    /** Connect on the sign-in: the password handed over first when it is one, then one sign-in. */
    async check() {
      if (!this.faceDisabled) {
        await this.signIn();
      }
    },

    /** One sign-in. The `first` is Workbench's own, with a key the machine has not seen: a refusal asks for what it takes. */
    async signIn({ first = false } = {}) {
      this.busy = true;
      this.trying = first;
      this.result = { tone: 'secondary', text: `Connecting to ${ this.made.name }…` };
      let answer = null;

      try {
        if (!first && this.using === 'password') {
          await setMachinePassword(this.made.id, this.password);
          this.made = { ...this.made, signIn: 'password' };
        }
        // Back to the key from a password it was given before: dev-api is told, since the machine's record says password.
        const back = this.using === 'key' && this.made.signIn === 'password';

        answer = await checkMachine(this.made.id, back ? 'key' : '');
        if (back) {
          this.made = { ...this.made, signIn: 'key' };
        }
        this.$emit('changed');
      } catch (e) {
        this.result = { tone: 'error', text: e?.message || String(e) };
      }
      this.busy = false;
      this.trying = false;
      if (answer) {
        this.said(answer, first);
      } else if (first) {
        this.go('sign-in');
      }
    },

    /** What a sign-in came to. */
    said(answer, first) {
      const machine = { ...this.made, state: answer.state, detail: answer.detail || {} };
      const { name } = machine;
      const error = (text) => {
        this.result = { tone: 'error', text };
      };

      if (answer.state === 'connected') {
        this.made = { ...machine, tools: answer.tools || null };
        this.result = null;
        this.password = '';
        this.go('connected');
        this.$emit('connected');

        return;
      }
      if (machine.detail.methods) {
        this.methods = String(machine.detail.methods);
      }
      if (first && answer.state === 'key-refused') {
        this.result = null;
        this.using = sshTakesPassword(this.methods) ? 'password' : 'key';
      } else if (answer.state === 'key-refused') {
        error(`${ name } refused the key. Run the command above, then connect again.`);
      } else if (machinePrompt(machine)) {
        error(`${ name } asked "${ machinePrompt(machine) }", which is not a password. Use a key instead.`);
      } else if (answer.state === 'password-refused') {
        error(sshTakesPassword(this.methods) ? `${ name } refused the password.` : `${ name } does not take passwords. Use a key instead.`);
        this.password = '';
      } else if (answer.state === 'unreachable') {
        // Nothing was learned of how it signs in, so the step stays, its Connect or Continue to try again.
        return error(machineUnreachableSentence(machine));
      } else {
        error(`${ name } did not sign in.`);
      }
      this.go('sign-in');
    },

    async copyKey() {
      try {
        await navigator.clipboard.writeText(String(this.made.publicKey || ''));
        this.result = { tone: 'done', text: `Copied. Add it to ${ this.windows ? '' : '~/.ssh/' }authorized_keys there.` };
      } catch (e) {
        this.result = { tone: 'error', text: e?.message || String(e) };
      }
    },
  },
};
</script>

<template>
  <UiModal
    :title="title"
    :subtitle="narrow ? '' : subtitle"
    width="sm"
    testid="add-machine-sheet"
    @close="$emit('close')"
  >
    <template #title>
      <UiIconButton
        v-if="goesBack"
        icon="icon-chevron-left"
        aria-label="Back"
        :disabled="busy"
        data-testid="add-machine-back"
        @click="pick('back')"
      />
      <Box
        min-width="0"
        fill
      >
        <Stack gap="0">
          <UiText
            size="lg"
            weight="bold"
            truncate
          >
            {{ title }}
          </UiText>
          <!-- On a phone the address has no room beside the title. -->
          <UiText
            v-if="narrow && subtitle"
            size="sm"
            tone="muted"
            truncate
            data-testid="add-machine-address"
          >
            {{ subtitle }}
          </UiText>
        </Stack>
      </Box>
    </template>
    <Stack
      gap="5"
      :data-step="step"
    >
      <template v-if="step === 'where'">
        <Stack gap="1">
          <UiText as="p">
            A computer you reach over SSH, such as a server, a VM or a Windows PC.
          </UiText>
          <UiText as="p">
            Each of its folders can be a workspace, with terminals and chats that work on it.
          </UiText>
        </Stack>
        <Stack
          gap="4"
          data-testid="add-machine-where"
        >
          <UiField
            label="SSH command"
            :error="errors.command || ''"
          >
            <UiInput
              ref="command"
              v-model="command"
              :placeholder="example"
              aria-label="SSH command"
              autocomplete="off"
              :disabled="busy"
              data-testid="add-machine-command"
              @keydown.enter.prevent="pick('next')"
            />
          </UiField>
          <UiField
            label="Name"
            :error="errors.name || ''"
          >
            <UiInput
              :model-value="name"
              placeholder="home-server"
              aria-label="Name"
              autocomplete="off"
              :disabled="busy"
              data-testid="add-machine-name"
              @update:model-value="typeName"
              @keydown.enter.prevent="pick('next')"
            />
          </UiField>
        </Stack>
      </template>

      <Stack
        v-else-if="step === 'key'"
        gap="2"
        data-testid="add-machine-key"
      >
        <template v-if="offered">
          <UiText>{{ made.host }} has this fingerprint:</UiText>
          <UiCode
            block
            wrap
            data-testid="add-machine-fingerprint"
          >
            {{ kind.shown }}  {{ offered.fingerprint }}
          </UiCode>
          <UiText>Are you sure you want to continue?</UiText>
          <UiText
            size="sm"
            tone="muted"
          >
            To check it, run <UiCode>ssh-keygen -lf {{ hostKeyFile }}</UiCode> on <UiText
              size="sm"
              tone="muted"
              nowrap
            >{{ made.name }}</UiText> and compare.
          </UiText>
        </template>
      </Stack>

      <UiText
        v-else-if="step === 'connected'"
        as="p"
        data-testid="add-machine-connected"
      >
        You can create a workspace on it now, or whenever you want one.
      </UiText>

      <Stack
        v-else
        gap="2"
        data-testid="add-machine-sign-in-step"
      >
        <UiField
          v-if="using === 'password'"
          :label="`Password for ${ made.user }`"
        >
          <UiSecretInput
            :id="ids.password"
            ref="password"
            v-model="password"
            connection="MACHINE_PASSWORD"
            :aria-label="`Password for ${ made.user }`"
            :describedby="ids.result"
            :readonly="busy && !trying"
            @enter="pick('check')"
          />
        </UiField>
        <template v-else>
          <UiText v-if="windows">
            Run this on <UiText nowrap>{{ made.name }}</UiText> in PowerShell as an administrator, then connect. It adds Workbench's key.
          </UiText>
          <UiText v-else>
            Run this where you already sign in to <UiText nowrap>{{ made.name }}</UiText>, then connect. It adds Workbench's key.
          </UiText>
          <UiCode
            block
            wrap
            :copy="addKey"
            copy-label="Copy the command"
            data-testid="add-machine-key-command"
          >
            {{ addKey }}
          </UiCode>
          <UiText
            v-if="windows"
            size="sm"
            tone="muted"
          >
            If {{ made.user }} is not an administrator there, add only the key line, to .ssh\authorized_keys in their home.
          </UiText>
        </template>
      </Stack>

      <UiResultLine
        v-if="step !== 'connected'"
        :id="ids.result"
        :tone="result ? result.tone : 'secondary'"
        :busy="busy"
        data-testid="add-machine-result"
      >
        <template v-if="result">
          {{ result.text }}
        </template>
      </UiResultLine>
    </Stack>

    <template #footer>
      <Row
        justify="end"
        fill
      >
        <UiSplitButton
          variant="primary"
          :options="[face]"
          :value="face.id"
          :menu="caret"
          :label="face.label"
          :busy="busy"
          :face-disabled="faceDisabled"
          :block="narrow"
          :more-label="`More for ${ title }`"
          :menu-title="title"
          testid="add-machine-face"
          @pick="pick"
        >
          {{ face.label }}
        </UiSplitButton>
      </Row>
    </template>
  </UiModal>
</template>
