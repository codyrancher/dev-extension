<script>
// Add a machine (designs/machines/screens-s1.md, section 5): ConnectSheet's shape, in three steps and a done.
//
// 1. Where it is: the first Next makes the machine (state `new`) and asks it for its host key.
// 2. Is this your machine?: the person compares the key; "It matches" pins it, and nothing signs in before (M3).
// 3. Sign in: the key line to add, or the password; Check signs in once.
//
// A sheet closed after the first step leaves the machine in the list as `Not set up`, and its card's Finish adding
// opens this again (`machine`) at the step it stopped at: before the pin, the key; after it, the sign-in.
import {
  Row, Stack, UiActionSheet, UiCode, UiFacts, UiField, UiInput, UiModal, UiRadioGroup, UiResultLine, UiSecretInput,
  UiSplitButton, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import { promptAgentWith } from '../../overlay';
import { makePrompt } from '../../make-prompts.mjs';
import {
  machineKeyKind, machinePrompt, machineToolRows, machineUnreachableSentence,
} from '../../machine-words.mjs';
import {
  addMachine, checkMachine, pinMachine, removeMachine, scanMachine, setMachinePassword,
} from '../../machines-api';

/** A name dev-api takes (dev-api/machines.mjs, MACHINES_NAME). */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

const STEPS = ['where', 'key', 'sign-in'];

let seq = 0;

export default {
  name: 'AddMachineSheet',

  components: {
    Row, Stack, UiActionSheet, UiCode, UiFacts, UiField, UiInput, UiModal, UiRadioGroup, UiResultLine, UiSecretInput,
    UiSplitButton, UiText,
  },

  mixins: [NarrowMixin],

  props: {
    /** A machine made already and not set up: the sheet opens at the step it stopped at. */
    machine: {
      type:    Object,
      default: null,
    },
    /** The person's machines, so a name of theirs is refused before it is sent. */
    machines: {
      type:    Array,
      default: () => [],
    },
  },

  /** `changed`: a machine was made, pinned or checked, so the list is read again. `close`: the × or the last face. */
  emits: ['changed', 'close'],

  data() {
    seq += 1;
    const made = this.machine;

    return {
      step:     made ? (made.pinned ? 'sign-in' : 'key') : 'where',
      values:   {
        name: made?.name || '', host: made?.host || '', user: made?.user || '', port: String(made?.port || 22), signIn: made?.signIn || 'key',
      },
      errors:   {},
      /** The machine as made (POST /me/machines), then as checked. */
      made,
      /** The host key it offered, `{ type, fingerprint }`. */
      offered:  made?.pinned ? { type: made.pinned.type, fingerprint: made.pinned.fingerprint } : null,
      password: '',
      busy:     '',
      result:   null,
      /** A sign-in was refused once: the face says Check again. */
      refused:  false,
      tools:    null,
      moreSheet: false,
      ids:      { result: `add-machine-result-${ seq }`, password: `add-machine-password-${ seq }` },
    };
  },

  computed: {
    subtitle() {
      const at = STEPS.indexOf(this.step);

      return at >= 0 ? `Step ${ at + 1 } of 3` : '';
    },

    name() {
      return this.made?.name || this.values.name.trim();
    },

    host() {
      return this.made?.host || this.values.host.trim();
    },

    user() {
      return this.made?.user || this.values.user.trim();
    },

    signIn() {
      return this.made?.signIn || this.values.signIn;
    },

    signInChoices() {
      return [
        { value: 'key', label: 'A key Workbench makes', description: 'You add one line to the machine\'s authorized_keys.' },
        { value: 'password', label: 'A password', description: 'You type the password for this user.' },
      ];
    },

    kind() {
      return machineKeyKind(this.offered?.type);
    },

    toolRows() {
      return machineToolRows(this.tools, { explainTmux: true });
    },

    face() {
      switch (this.step) {
      case 'where':
        return { id: 'next', label: 'Next' };
      case 'key':
        return { id: 'pin', label: 'It matches' };
      case 'sign-in':
        return { id: 'check', label: this.refused ? 'Check again' : 'Check' };
      default:
        return { id: 'new-workspace', label: `New workspace on ${ this.name }` };
      }
    },

    caret() {
      if (this.step === 'key') {
        return [{ id: 'back', label: 'Back' }, { id: 'rescan', label: 'Ask for the key again' }];
      }

      return this.step === 'sign-in' ? [{ id: 'back', label: 'Back' }] : [];
    },

    faceDisabled() {
      return (this.step === 'key' && !this.offered) || (this.step === 'sign-in' && this.signIn === 'password' && !this.password);
    },
  },

  // Finish adding on a machine never pinned: the key it offers now, for step 2 to show; the one it offered when the
  // sheet was closed was never kept.
  mounted() {
    if (this.step === 'key' && !this.offered) {
      this.scan();
    }
  },

  methods: {
    async pick(id) {
      this.moreSheet = false;
      if (this.busy) {
        return;
      }
      if (id === 'back') {
        this.result = null;
        this.step = STEPS[Math.max(0, STEPS.indexOf(this.step) - 1)];

        return;
      }
      const run = {
        next: this.next, pin: this.pin, rescan: this.scan, check: this.check, 'new-workspace': this.newWorkspace,
      }[id];

      if (run) {
        await run();
      }
    },

    /** Step 1's fields, each with what is wrong with it in the sheet's words. */
    checked() {
      const v = this.values;
      const name = v.name.trim();
      const port = Number(v.port);
      const errors = {};

      if (!name) {
        errors.name = 'Give it a name.';
      } else if (!NAME.test(name)) {
        errors.name = 'Use letters, digits and dashes.';
      } else if (this.machines.some((m) => m.name === name && m.id !== this.made?.id)) {
        errors.name = `You already have a machine called ${ name }.`;
      }
      if (!v.host.trim()) {
        errors.host = 'Add its address.';
      }
      if (!v.user.trim()) {
        errors.user = 'Add the user to sign in as.';
      }
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        errors.port = 'Use a port from 1 to 65535.';
      }

      return errors;
    },

    /** Step 1's Next: the machine is made, once (again only if what it was made with changed), then its key asked. */
    async next() {
      this.errors = this.checked();
      if (Object.keys(this.errors).length) {
        return;
      }
      const asked = {
        name: this.values.name.trim(), host: this.values.host.trim(), user: this.values.user.trim(), port: Number(this.values.port), signIn: this.values.signIn,
      };

      this.busy = 'next';
      this.result = { tone: 'secondary', text: `Asking ${ asked.host } for its host key…` };
      try {
        const same = this.made && ['name', 'host', 'user', 'port', 'signIn'].every((k) => String(this.made[k]) === String(asked[k]));

        if (this.made && !same) {
          // Made with what the person has since corrected: that one was never set up, and goes.
          await removeMachine(this.made.id);
          this.made = null;
        }
        if (!this.made) {
          this.made = await addMachine(asked);
          this.$emit('changed');
        }
      } catch (e) {
        this.busy = '';
        this.result = null;
        if (e?.status === 409) {
          this.errors = { name: e.message };
        } else {
          this.result = { tone: 'error', text: e?.message || String(e) };
        }

        return;
      }
      this.busy = '';
      await this.scan();
    },

    /** The key the machine offers now; on no answer, why, and the step stays. */
    async scan() {
      this.busy = 'scan';
      this.result = { tone: 'secondary', text: `Asking ${ this.host } for its host key…` };
      try {
        this.offered = await scanMachine(this.made.id);
        this.result = null;
        this.step = 'key';
      } catch (e) {
        this.result = { tone: 'error', text: this.unreachable(e) };
      } finally {
        this.busy = '';
      }
    },

    /** "It matches": pinned only if the machine still offers what the person compared (M4). */
    async pin() {
      if (!this.offered) {
        return;
      }
      this.busy = 'pin';
      this.result = null;
      try {
        this.made = await pinMachine(this.made.id, this.offered.fingerprint) || this.made;
        this.$emit('changed');
        this.step = 'sign-in';
      } catch (e) {
        if (e?.status === 409) {
          try {
            this.offered = await scanMachine(this.made.id);
            this.result = { tone: 'error', text: `${ this.host } offered a different key just now. Compare this one.` };
          } catch (again) {
            this.result = { tone: 'error', text: this.unreachable(again) };
          }
        } else {
          this.result = { tone: 'error', text: e?.message || String(e) };
        }
      } finally {
        this.busy = '';
      }
    },

    /** Check: the password handed over first on a password machine, then one sign-in, said in the step's words. */
    async check() {
      if (this.faceDisabled) {
        return;
      }
      this.busy = 'check';
      this.result = { tone: 'secondary', text: `Signing in to ${ this.name } as ${ this.user }…` };
      try {
        if (this.signIn === 'password') {
          await setMachinePassword(this.made.id, this.password);
        }
        const answer = await checkMachine(this.made.id);

        this.$emit('changed');
        this.said(answer);
      } catch (e) {
        this.result = { tone: 'error', text: e?.message || String(e) };
      } finally {
        this.busy = '';
      }
    },

    /** What a check came to. */
    said(answer) {
      const machine = { ...this.made, state: answer?.state, detail: answer?.detail || {} };

      if (answer?.state === 'connected') {
        this.tools = answer.tools || null;
        this.result = { tone: 'done', text: `Connected to ${ this.name }.` };
        this.step = 'done';

        return;
      }
      this.refused = true;
      if (answer?.state === 'key-refused') {
        this.result = { tone: 'error', text: `${ this.name } refused the key. Add the line above, then check again.` };
      } else if (answer?.state === 'password-refused' && machinePrompt(machine)) {
        this.result = { tone: 'error', text: `${ this.name } asked "${ machinePrompt(machine) }", which is not a password. Workbench can sign in with a password or a key only.` };
      } else if (answer?.state === 'password-refused') {
        this.result = { tone: 'error', text: `${ this.name } refused the password.` };
        this.password = '';
        this.$nextTick(() => this.$refs.password?.focus?.());
      } else if (answer?.state === 'unreachable') {
        this.result = { tone: 'error', text: `${ machineUnreachableSentence(machine) } Workbench keeps trying.` };
      } else {
        this.result = { tone: 'error', text: `${ this.name } did not sign in.` };
      }
    },

    /** No host key: what dev-api said, which is section 1's sentence when the agent pod could not reach it (its 502). */
    unreachable(e) {
      return e?.message || String(e);
    },

    async newWorkspace() {
      this.$emit('close');
      await promptAgentWith(makePrompt('machine', { machine: { name: this.name } }).prompt, 'new-machine', 'Prompting an agent starts your coding agent.', { typing: true }).catch(() => undefined);
    },
  },
};
</script>

<template>
  <UiModal
    title="Add a machine"
    :subtitle="subtitle"
    width="sm"
    testid="add-machine-sheet"
    @close="$emit('close')"
  >
    <Stack
      gap="5"
      :data-step="step"
    >
      <Stack gap="1">
        <UiText as="p">
          A computer you reach over SSH, such as a server or a VM.
        </UiText>
        <UiText as="p">
          Each of its folders can be a workspace, with terminals and chats that run on it.
        </UiText>
      </Stack>

      <Stack
        v-if="step === 'where'"
        gap="3"
        data-testid="add-machine-where"
      >
        <UiField
          label="Name"
          :error="errors.name || ''"
        >
          <UiInput
            v-model="values.name"
            placeholder="home"
            aria-label="Name"
            autocomplete="off"
            :disabled="!!busy"
            data-testid="add-machine-name"
            @keydown.enter.prevent="pick('next')"
          />
        </UiField>
        <Row
          gap="3"
          wrap
        >
          <UiField
            label="Address"
            :error="errors.host || ''"
          >
            <UiInput
              v-model="values.host"
              placeholder="home.lan or 10.0.0.5"
              aria-label="Address"
              autocomplete="off"
              :disabled="!!busy"
              data-testid="add-machine-host"
              @keydown.enter.prevent="pick('next')"
            />
          </UiField>
          <UiField
            label="User"
            :error="errors.user || ''"
          >
            <UiInput
              v-model="values.user"
              placeholder="dev"
              aria-label="User"
              autocomplete="off"
              :disabled="!!busy"
              data-testid="add-machine-user"
              @keydown.enter.prevent="pick('next')"
            />
          </UiField>
          <UiField
            label="Port"
            :error="errors.port || ''"
          >
            <UiInput
              v-model="values.port"
              type="number"
              aria-label="Port"
              autocomplete="off"
              :disabled="!!busy"
              data-testid="add-machine-port"
              @keydown.enter.prevent="pick('next')"
            />
          </UiField>
        </Row>
        <UiField label="Sign in with">
          <UiRadioGroup
            v-model="values.signIn"
            :options="signInChoices"
            data-testid="add-machine-sign-in"
          />
        </UiField>
      </Stack>

      <Stack
        v-else-if="step === 'key'"
        gap="2"
        data-testid="add-machine-key"
      >
        <UiText>{{ host }} says its host key is:</UiText>
        <UiCode
          block
          wrap
          data-testid="add-machine-fingerprint"
        >
          {{ kind.shown }}  {{ offered && offered.fingerprint }}
        </UiCode>
        <UiText>
          To check, run <UiCode>ssh-keygen -lf /etc/ssh/ssh_host_{{ kind.file }}_key.pub</UiCode> on <UiText nowrap>{{ name }}</UiText> and compare.
        </UiText>
        <UiText>If it ever changes, Workbench stops and asks you.</UiText>
      </Stack>

      <Stack
        v-else-if="step === 'sign-in'"
        gap="2"
        data-testid="add-machine-sign-in-step"
      >
        <template v-if="signIn === 'key'">
          <UiText>
            Add this line to ~/.ssh/authorized_keys for <UiText nowrap>{{ user }}</UiText> on <UiText nowrap>{{ name }}</UiText>:
          </UiText>
          <UiCode
            block
            wrap
            :copy="(made && made.publicKey) || ''"
            copy-label="Copy the line"
            data-testid="add-machine-key-line"
          >
            {{ made && made.publicKey }}
          </UiCode>
        </template>
        <UiField
          v-else
          :label="`Password for ${ user }`"
        >
          <UiSecretInput
            :id="ids.password"
            ref="password"
            v-model="password"
            connection="MACHINE_PASSWORD"
            :aria-label="`Password for ${ user }`"
            :describedby="ids.result"
            :readonly="!!busy"
            @enter="pick('check')"
          />
        </UiField>
      </Stack>

      <Stack
        v-else
        gap="2"
        data-testid="add-machine-done"
      >
        <UiFacts
          v-if="toolRows.length"
          :rows="toolRows"
          data-testid="add-machine-tools"
        />
        <UiText>Next, make a workspace for one of its folders.</UiText>
      </Stack>

      <UiResultLine
        :id="ids.result"
        :tone="result ? result.tone : 'secondary'"
        :busy="!!busy"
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
          :busy="!!busy"
          :face-disabled="faceDisabled"
          :block="narrow"
          :more-sheet="narrow && caret.length > 0"
          more-label="More for Add a machine"
          testid="add-machine-face"
          @pick="pick"
          @more="moreSheet = true"
        >
          {{ face.label }}
        </UiSplitButton>
      </Row>
    </template>

    <UiActionSheet
      v-if="moreSheet && caret.length"
      title="Add a machine"
      :items="caret"
      @pick="pick"
      @close="moreSheet = false"
    />
  </UiModal>
</template>
