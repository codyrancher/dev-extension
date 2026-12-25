<script>
// One of the person's machines, as the footer's card off its row (`mode="card"`, a cascading HoverCard to the list's
// left) or as the machine sheet (`mode="sheet"`, a UiModal), designs/machines/screens-s1.md sections 3 and 4: the same
// parts in both, so a phone, which has no footer, reaches every fix from a machine workspace page's sheet.
//
// Nothing is typed in the card: it closes when the pointer leaves, which would lose a half-typed password, so a fix that
// needs typing opens the sheet. What the card runs itself is what needs no question: Check again, Copy the key line, and in
// the sheet the new password. Creating a workspace (OpenFolderSheet.vue) is the page's too. A fix that asks first (remove, trust a changed key, use a key) or opens
// a sheet is emitted as `act`, for the page that draws the card to answer outside the list, which a dialog would close.
import {
  Box, Row, Stack, UiActionSheet, UiCode, UiFacts, UiField, UiIconButton, UiModal, UiNavItem, UiResultLine, UiSecretInput,
  UiSpinner, UiSplitButton, UiText,
} from '../../ui';
import HoverCard from '../HoverCard.vue';
import { NarrowMixin } from '../../design/narrow';
import {
  MACHINE_KEY_NOT_READ, machineActions, machineFingerprintShort, machineFolderShown, machinePrompt, machineSignInWords, machineStateLines,
  machineKeyPlace, machineToolRows, machineWhere,
} from '../../machine-words.mjs';
import { checkMachine, setMachinePassword, machineWorkspacePath } from '../../machines-api';

/** How long the sheet shows `Connected to home.` before it closes, as ConnectSheet's saved state does. */
const SAVED_HOLD_MS = 1000;

/** How long `Copied the key line.` stays. */
const COPIED_MS = 2000;

let seq = 0;

export default {
  name: 'MachineCard',

  components: {
    Box, HoverCard, Row, Stack, UiActionSheet, UiCode, UiFacts, UiField, UiIconButton, UiModal, UiNavItem, UiResultLine, UiSecretInput,
    UiSpinner, UiSplitButton, UiText,
  },

  mixins: [NarrowMixin],

  props: {
    /** GET /me/machines's machine (machines-api.ts, Machine). */
    machine: {
      type:     Object,
      required: true,
    },
    mode: {
      type:      String,
      default:   'card',
      validator: (v) => ['card', 'sheet'].includes(v),
    },
    /**
     * What the page that draws this is running on the machine, for the state line and a spinning face: `use-key` while
     * "Use a key instead" adds the key and tries it (RemoveMachine.vue).
     */
    working: {
      type:    String,
      default: '',
    },
    /** A result the page has for it, `{ tone, text }`: "Use a key instead"'s, which outlives the dialog that ran it. */
    said: {
      type:    Object,
      default: null,
    },
  },

  /**
   * `act`: a fix for the page to run, by its id (machine-words.mjs, machineActions): `finish`, `password`, `compare`,
   * `trust`, `use-key`, `open-folder`, `remove`, or `remove-workspace` with the workspace. `changed`: something was written, so the page reads the machines again. `chose`: the card
   * opened somewhere else (a workspace), so the list it came from goes. `close`: the sheet's ×, or its done.
   */
  emits: ['act', 'changed', 'chose', 'close'],

  data() {
    seq += 1;

    return {
      /** What this runs now: `check` or `save`, or ''. */
      busy:      '',
      /** This card's own result line, `{ tone, text }`, over the page's `said`. */
      result:    null,
      password:  '',
      moreSheet: false,
      ids:       { result: `machine-result-${ seq }`, why: `machine-why-${ seq }`, password: `machine-password-${ seq }` },
    };
  },

  computed: {
    sheet() {
      return this.mode === 'sheet';
    },

    /** The frame the parts are drawn in, and the slots they go to in it. */
    frame() {
      return this.sheet ? UiModal : HoverCard;
    },

    frameProps() {
      return this.sheet
        ? { title: this.machine.name, width: 'sm', testid: 'machine-sheet' }
        : { hover: 'cascade', card: { title: this.machine.name, label: this.machine.name, side: 'left' } };
    },

    partsSlot() {
      return this.sheet ? 'default' : 'body';
    },

    footSlot() {
      return this.sheet ? 'footer' : 'foot';
    },

    /** The state line: while something runs, what it is doing; else the state's own sentences. */
    stateLine() {
      const { name, user } = this.machine;

      if (this.busy) {
        return { tone: 'secondary', lines: [`Signing in to ${ name } as ${ user }…`], spinner: true };
      }
      if (this.working === 'use-key') {
        return { tone: 'secondary', lines: [`Adding the key to ${ name }…`], spinner: true };
      }

      return machineStateLines(this.machine);
    },

    keyPlace() {
      return machineKeyPlace(this.machine);
    },

    /** Its line to add to authorized_keys, when it refused the key. */
    keyLine() {
      return this.machine.state === 'key-refused' ? String(this.machine.publicKey || '') : '';
    },

    /**
     * The two fingerprints, when its host key changed: cut in the card, whole in the sheet, to compare by character.
     * A new key not read yet is said to be so, in the words the card and the sheet both use.
     */
    changedKeys() {
      if (this.machine.state !== 'host-key-changed') {
        return null;
      }
      const was = this.machine.pinned?.fingerprint || '';
      const now = String(this.machine.detail?.offered || '');

      return {
        was, now, unread: now ? '' : MACHINE_KEY_NOT_READ, rows: [{ k: 'Was', v: machineFingerprintShort(was) }, { k: 'Now', v: now ? machineFingerprintShort(now) : MACHINE_KEY_NOT_READ }],
      };
    },

    where() {
      return machineWhere(this.machine);
    },

    /** How it signs in, and its host key: none while the key changed, where Was says it. */
    signInRows() {
      const pinned = this.changedKeys ? '' : this.machine.pinned?.fingerprint;

      return [
        { k: 'Signs in with', v: machineSignInWords(this.machine) },
        ...(pinned ? [{ k: 'Host key', v: machineFingerprintShort(pinned), slot: 'host-key' }] : []),
      ];
    },

    toolRows() {
      return machineToolRows(this.machine.tools, { os: this.machine.os });
    },

    workspaces() {
      return (this.machine.workspaces || []).map((w) => ({
        ...w, shown: machineFolderShown(w.folder, this.machine), to: machineWorkspacePath(w.name),
      }));
    },

    /** The field the sheet takes a new password in: a password refused, not a prompt that was something else. */
    asksPassword() {
      return this.sheet && this.machine.state === 'password-refused' && !machinePrompt(this.machine);
    },

    actions() {
      return machineActions(this.machine, { sheet: this.sheet });
    },

    faceDisabled() {
      return !!this.actions.faceDisabled || (this.actions.face.id === 'save' && !this.password);
    },

    shownResult() {
      return this.result || this.said;
    },
  },

  watch: {
    // Another state replaces what the last check said of the one before.
    'machine.state'() {
      if (this.result?.tone !== 'done') {
        this.result = null;
      }
    },
  },

  beforeUnmount() {
    clearTimeout(this.timer);
  },

  methods: {
    async pick(id) {
      this.moreSheet = false;
      if (id === 'check') {
        return this.check();
      }
      if (id === 'save') {
        return this.save();
      }
      if (id === 'copy-key') {
        return this.copyKey();
      }
      this.$emit('act', id);
    },

    /** One check; its answer is the machine's state, read again by the page. */
    async check() {
      if (this.busy) {
        return;
      }
      this.busy = 'check';
      this.result = null;
      try {
        const answer = await checkMachine(this.machine.id);

        this.$emit('changed');
        this.connectedSay(answer?.state);
      } catch (e) {
        this.result = { tone: 'error', text: e?.message || String(e) };
      } finally {
        this.busy = '';
      }
    },

    /** The sheet's new password: handed to the agent pod, then one check with it. */
    async save() {
      if (this.busy || !this.password) {
        return;
      }
      this.busy = 'save';
      this.result = null;
      try {
        await setMachinePassword(this.machine.id, this.password);
        const answer = await checkMachine(this.machine.id);

        this.$emit('changed');
        if (answer?.state === 'password-refused') {
          this.result = { tone: 'error', text: `${ this.machine.name } refused that password too.` };
          this.password = '';
          this.$nextTick(() => this.$refs.password?.focus?.());
        } else {
          this.connectedSay(answer?.state);
        }
      } catch (e) {
        this.result = { tone: 'error', text: e?.message || String(e) };
      } finally {
        this.busy = '';
      }
    },

    /** Connected now: said in the sheet, which then closes, as ConnectSheet's saved state does. */
    connectedSay(state) {
      if (state !== 'connected' || !this.sheet) {
        return;
      }
      this.result = { tone: 'done', text: `Connected to ${ this.machine.name }.` };
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.$emit('close'), SAVED_HOLD_MS);
    },

    async copyKey() {
      try {
        await navigator.clipboard.writeText(String(this.machine.publicKey || ''));
        this.result = { tone: 'done', text: 'Copied the key line.' };
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          this.result = null;
        }, COPIED_MS);
      } catch (e) {
        this.result = { tone: 'error', text: e?.message || String(e) };
      }
    },
  },
};
</script>

<template>
  <component
    :is="frame"
    v-bind="frameProps"
    @close="$emit('close')"
  >
    <template
      v-if="!sheet"
      #trigger="{ attrs }"
    >
      <slot
        name="trigger"
        :attrs="attrs"
      />
    </template>
    <template #[partsSlot]>
      <Stack
        :gap="sheet ? 5 : 2"
        :data-testid="sheet ? 'machine-sheet-body' : 'machine-card'"
        :data-state="machine.state"
      >
        <Stack
          v-if="sheet"
          gap="1"
        >
          <UiText
            :id="ids.why"
            as="p"
          >
            A machine Workbench signs in to over SSH.
          </UiText>
          <UiText as="p">
            Its workspaces' terminals and chats work on it.
          </UiText>
        </Stack>
        <Stack gap="2">
          <!-- What is wrong, in the state's own token; nothing when it is connected. -->
          <Row
            v-if="stateLine.lines.length"
            gap="2"
            align="start"
            data-testid="machine-state-line"
          >
            <UiSpinner
              v-if="stateLine.spinner"
              size="sm"
            />
            <Stack gap="1">
              <UiText
                v-for="(line, i) in stateLine.lines"
                :key="i"
                size="sm"
                :tone="stateLine.tone"
              >
                {{ line }}
              </UiText>
            </Stack>
          </Row>
          <Stack
            v-if="keyLine"
            gap="1"
          >
            <UiText size="sm">
              On <UiText
                size="sm"
                nowrap
              >{{ machine.name }}</UiText>, for <UiText
                size="sm"
                nowrap
              >{{ machine.user }}</UiText>, add this line to {{ keyPlace }}:
            </UiText>
            <UiCode
              block
              wrap
              :copy="keyLine"
              copy-label="Copy the line"
              data-testid="machine-key-line"
            >
              {{ keyLine }}
            </UiCode>
          </Stack>
          <template v-if="changedKeys">
            <Stack
              v-if="sheet"
              gap="1"
              data-testid="machine-changed-keys"
            >
              <UiText
                size="sm"
                tone="muted"
              >
                Was
              </UiText>
              <UiCode
                block
                wrap
                balance
              >
                {{ changedKeys.was }}
              </UiCode>
              <UiText
                size="sm"
                tone="muted"
              >
                Now
              </UiText>
              <UiCode
                v-if="changedKeys.now"
                block
                wrap
                balance
              >
                {{ changedKeys.now }}
              </UiCode>
              <UiText
                v-else
                size="sm"
                tone="muted"
                data-testid="machine-key-not-read"
              >
                {{ changedKeys.unread }}
              </UiText>
            </Stack>
            <UiFacts
              v-else
              :rows="changedKeys.rows"
              data-testid="machine-changed-keys"
            />
          </template>
          <UiField
            v-if="asksPassword"
            :label="`Password for ${ machine.user }`"
          >
            <UiSecretInput
              :id="ids.password"
              ref="password"
              v-model="password"
              connection="MACHINE_PASSWORD"
              :aria-label="`Password for ${ machine.user }`"
              :describedby="ids.result"
              :readonly="!!busy"
              @enter="pick(actions.face.id)"
            />
          </UiField>
          <UiText
            size="sm"
            tone="muted"
            mono
            data-testid="machine-where"
          >
            {{ where }}
          </UiText>
          <UiFacts
            layout="strip"
            :rows="signInRows"
            data-testid="machine-sign-in"
          >
            <template #value:host-key="{ row }">
              <UiText
                size="sm"
                :title="machine.pinned && machine.pinned.fingerprint"
              >
                {{ row.v }}
              </UiText>
            </template>
          </UiFacts>
          <UiFacts
            v-if="toolRows.length"
            layout="strip"
            :rows="toolRows"
            data-testid="machine-tools"
          />
          <Stack gap="1">
            <Row
              gap="2"
              align="baseline"
            >
              <UiText
                size="sm"
                tone="muted"
              >
                Workspaces
              </UiText>
              <UiText
                size="sm"
                tone="muted"
                tabular
              >
                {{ workspaces.length }}
              </UiText>
              <UiText
                v-if="!workspaces.length"
                size="sm"
                tone="muted"
              >
                No workspaces yet.
              </UiText>
            </Row>
            <!-- Each goes by itself: its machine stays. -->
            <Row
              v-for="w in workspaces"
              :key="w.name"
              gap="1"
              align="center"
            >
              <Box fill>
                <UiNavItem
                  as="router-link"
                  :to="w.to"
                  compact
                  :data-testid="`machine-workspace-${ w.name }`"
                  @click="$emit('chose')"
                >
                  <template #name>
                    {{ w.name }}
                  </template>
                  <template #detail>
                    {{ w.shown }}
                  </template>
                </UiNavItem>
              </Box>
              <UiIconButton
                icon="icon-delete"
                :aria-label="`Remove the workspace ${ w.name }`"
                tone="error"
                size="sm"
                :data-testid="`machine-remove-workspace-${ w.name }`"
                @click="$emit('act', 'remove-workspace', w)"
              />
            </Row>
          </Stack>
          <UiResultLine
            v-if="shownResult || sheet"
            :id="ids.result"
            :tone="shownResult ? shownResult.tone : 'secondary'"
            data-testid="machine-result"
          >
            <template v-if="shownResult">
              {{ shownResult.text }}
            </template>
          </UiResultLine>
        </Stack>
      </Stack>
      <UiActionSheet
        v-if="sheet && moreSheet"
        :title="machine.name"
        :items="actions.caret"
        @pick="pick"
        @close="moreSheet = false"
      />
    </template>
    <template #[footSlot]>
      <Row
        justify="end"
        fill
      >
        <UiSplitButton
          :variant="sheet ? 'primary' : 'secondary'"
          :small="!sheet"
          :options="[actions.face]"
          :value="actions.face.id"
          :menu="actions.caret"
          :label="actions.face.label"
          :title="actions.faceTitle || ''"
          :face-disabled="faceDisabled"
          :busy="!!busy || working === 'use-key'"
          :block="sheet && narrow"
          :more-sheet="sheet && narrow"
          :more-label="`More for ${ machine.name }`"
          :testid="sheet ? 'machine-sheet-face' : 'machine-card-face'"
          @pick="pick"
          @more="moreSheet = true"
        >
          {{ actions.face.label }}
        </UiSplitButton>
      </Row>
    </template>
  </component>
</template>
