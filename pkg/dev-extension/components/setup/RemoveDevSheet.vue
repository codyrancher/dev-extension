<script>
// Remove Dev, reviewed before anything happens (P2's design 2.2, R25, R26, R29): what is removed with counts read from
// the cluster when the sheet opens, the two choices, what stays, and the typed word. Opening it only reads. Pressing
// the face before the word (and, when cloud Ranchers exist, a choice about them) moves focus to what is missing and
// deletes nothing. `reinstall` is "Remove everything first" (1.7): the extension is kept and setup follows.
import {
  Row, Stack, UiButton, UiCheckbox, UiField, UiInput, UiModal, UiRadioGroup, UiRowTable, UiSkeleton, UiStatusLine, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import { readRemovalFacts, readRemovalHolds, startRemoval } from '../../install-remove';
import { plural } from '../../format.mjs';
import { identityTitle } from '../../workspace-identity.mjs';
import { removalGroups, removalStays, removalMissing, REMOVAL_WORD } from '../../install-removal.mjs';

export default {
  name: 'RemoveDevSheet',

  components: {
    Row, Stack, UiButton, UiCheckbox, UiField, UiInput, UiModal, UiRadioGroup, UiRowTable, UiSkeleton, UiStatusLine, UiText,
  },

  mixins: [NarrowMixin],

  props: {
    reinstall: { type: Boolean, default: false },
    /** 'failed': opened from a failed setup's caret, so it removes what that setup created ("Remove what was created…"). */
    from: { type: String, default: '' },
    /** Draw it from these facts instead of reading the cluster (a preview). */
    previewFacts: { type: Object, default: null },
  },

  emits: ['close'],

  data() {
    return {
      facts: this.previewFacts, error: '', deleteFolders: true, cloudsChoice: '', typed: '', attention: false, starting: false, checking: 0, word: REMOVAL_WORD,
    };
  },

  computed: {
    host() {
      return window.location.host;
    },

    /** The face's words, which the sheet's title and its first line repeat. */
    faceLabel() {
      return this.from === 'failed' ? 'Remove what was created' : this.reinstall ? 'Remove everything' : 'Remove Workbench';
    },

    /** What this takes away and for whom, before anything else is asked. */
    what() {
      return this.from === 'failed' ? 'This takes what setup created off this Rancher.' : this.reinstall ? 'This removes everything Workbench made on this Rancher, for everyone who uses it, so you can set it up again.' : 'This takes Workbench off this Rancher, for everyone who uses it.';
    },

    groups() {
      return this.facts ? removalGroups({ ...this.facts, reinstall: this.reinstall }) : [];
    },

    /** Work that may be nowhere else, said at the choice that deletes it, while that is on (the designer's N2, N10). */
    lost() {
      return this.deleteFolders ? this.groups.filter((g) => ['unpushed', 'unchecked'].includes(g.id)) : [];
    },

    /** The rest of what goes. */
    parts() {
      return this.groups.filter((g) => !['unpushed', 'unchecked'].includes(g.id));
    },

    /** Who else loses their Workbench: a row each once there is more than the administrator (design.md §7.5, F2.3). */
    perPersonRows() {
      const list = this.facts?.perPerson || [];

      return list.length < 2 ? [] : list.map((p, i) => ({
        key:  String(i),
        line: [p.name, plural(p.workspaces, 'workspace'), ...(p.machines ? [plural(p.machines, 'machine')] : [])].join(' · '),
      }));
    },

    stays() {
      return this.facts ? removalStays({ ...this.facts, keepFolders: !this.deleteFolders, cloudsChoice: this.cloudsChoice }) : [];
    },

    missing() {
      return removalMissing({ typed: this.typed, clouds: this.facts?.clouds || [], cloudsChoice: this.cloudsChoice });
    },

    cloudLine() {
      const c = this.facts?.clouds || [];

      return c.length ? `${ c.length } ${ c.length === 1 ? 'Rancher' : 'Ranchers' } made from Workbench ${ c.length === 1 ? 'is' : 'are' } running in AWS and cost money: ${ c.map((x) => `${ x.name }${ x.type || x.region ? ` (${ [x.type, x.region].filter(Boolean).join(', ') })` : '' }`).join(' and ') }.` : '';
    },
  },

  async mounted() {
    if (this.facts) {
      return;
    }
    try {
      this.facts = await readRemovalFacts();
    } catch (e) {
      this.error = String(e?.message || e).slice(0, 300);

      return;
    }
    this.checking = this.facts.checkouts.length;
    const { unpushed, unchecked } = await readRemovalHolds(this.facts.checkouts).catch(() => ({ unpushed: [], unchecked: this.facts.checkouts.map((c) => identityTitle(c)) }));

    this.facts = { ...this.facts, unpushed, unchecked };
    this.checking = 0;
  },

  methods: {
    async pick(id) {
      if (this.missing.what) {
        this.attention = true;
        this.$nextTick(() => {
          // The modal is drawn in a layer of its own, so the field is found in the document, not under $el.
          const el = document.querySelector(this.missing.what === 'clouds' ? '[data-testid="remove-dev-clouds"] input' : '[data-testid="remove-dev-word"] input');

          el?.focus?.();
        });

        return;
      }
      if (this.previewFacts || this.starting) {
        return;
      }
      this.starting = true;
      this.$emit('close');
      await startRemoval({
        keepFolders: !this.deleteFolders, cloudsChoice: this.cloudsChoice, reinstall: this.reinstall, from: this.from,
      }, this.facts);
    },
  },
};
</script>

<template>
  <UiModal
    :title="from === 'failed' ? `Remove what setup created on ${ host }` : `${ reinstall ? 'Remove everything from' : 'Remove Workbench from' } ${ host }`"
    width="md"
    data-testid="remove-dev-sheet"
    @close="$emit('close')"
  >
    <Stack gap="4">
      <UiText as="p">
        {{ what }}
      </UiText>
      <UiStatusLine
        v-if="error"
        state="error"
      >
        Workbench couldn't read what is on this Rancher.
        <template #quote>
          {{ error }}
        </template>
        <template #fix>
          Close this and open it again. Removal needs a Rancher administrator.
        </template>
      </UiStatusLine>
      <Stack
        v-else-if="!facts"
        gap="2"
      >
        <UiSkeleton width="70%" />
        <UiSkeleton width="55%" />
        <UiSkeleton width="62%" />
      </Stack>
      <template v-else>
        <Stack
          v-if="perPersonRows.length"
          gap="3"
        >
          <UiText
            as="p"
            weight="medium"
          >
            Removes Workbench for {{ perPersonRows.length }} people.
          </UiText>
          <UiRowTable
            :columns="['minmax(0, 1fr)']"
            :rows="perPersonRows"
            label="What is removed for each person"
            data-testid="remove-dev-per-person"
          >
            <template #cell="{ row }">
              <UiText size="sm">
                {{ row.line }}
              </UiText>
            </template>
          </UiRowTable>
        </Stack>
        <Stack gap="3">
          <UiText
            size="sm"
            weight="semibold"
            tone="muted"
          >
            Your choices
          </UiText>
          <Stack gap="1">
            <UiCheckbox
              v-model="deleteFolders"
              label="Delete everyone's notes, conversations and checkouts"
              data-testid="remove-dev-folders"
            />
            <UiText
              size="sm"
              tone="muted"
            >
              {{ deleteFolders ? 'The shared browser\'s GitHub sign-in goes with them. Turn this off to keep them for a later setup.' : 'They stay for a later setup, with the shared browser\'s GitHub sign-in.' }}
            </UiText>
          </Stack>
          <UiStatusLine
            v-for="g in lost"
            :key="g.id"
            state="warn"
            :data-group="g.id"
          >
            {{ g.title }}
            <template #fix>
              {{ g.text }}
            </template>
          </UiStatusLine>
          <UiStatusLine
            v-if="checking"
            state="running"
            data-testid="remove-dev-checking"
          >
            Checking {{ checking }} {{ checking === 1 ? 'workspace' : 'workspaces' }} for work that isn't on GitHub.
          </UiStatusLine>
          <Stack
            v-if="cloudLine"
            gap="2"
            data-testid="remove-dev-clouds"
          >
            <UiStatusLine state="warn">
              {{ cloudLine }}
            </UiStatusLine>
            <UiRadioGroup
              v-model="cloudsChoice"
              :options="[{ value: 'delete', label: 'Delete them as part of removal' }, { value: 'leave', label: 'Leave them running. I\'ll remove them myself.' }]"
            />
          </Stack>
        </Stack>
        <Stack
          gap="3"
          data-testid="remove-dev-groups"
        >
          <UiText
            size="sm"
            weight="semibold"
            tone="muted"
          >
            What is removed
          </UiText>
          <UiStatusLine
            v-for="g in parts"
            :key="g.id"
            :state="g.warn ? 'warn' : 'info'"
            :spoken="''"
            :strong="!g.warn"
            :data-group="g.id"
          >
            {{ g.title }}
            <template #fix>
              {{ g.text }}
            </template>
          </UiStatusLine>
        </Stack>
        <Stack gap="2">
          <UiText
            size="sm"
            weight="semibold"
            tone="muted"
          >
            What stays
          </UiText>
          <UiText
            v-for="s in stays"
            :key="s"
            size="sm"
            tone="muted"
          >
            {{ s }}
          </UiText>
        </Stack>
        <UiField
          :label="`Type ${ word } to confirm`"
          data-testid="remove-dev-word"
        >
          <UiInput
            v-model="typed"
            autocomplete="off"
            spellcheck="false"
            :aria-label="`Type ${ word } to confirm`"
          />
        </UiField>
        <UiText
          v-if="missing.hint"
          size="sm"
          :tone="attention ? 'attention' : 'muted'"
          data-testid="remove-dev-hint"
        >
          {{ missing.hint }}
        </UiText>
      </template>
    </Stack>
    <!--
      The sheet's one decision, and a destructive one: the error color on the outlined shape (the person's rule,
      2026-11-28: a delete has the destructive color). Closing the sheet (×, Escape) is Keep Dev.
    -->
    <template #footer>
      <Row
        justify="end"
        fill
      >
        <UiButton
          variant="danger"
          :size="narrow ? 'large' : 'medium'"
          :block="narrow"
          :disabled="!facts || !!checking"
          :busy="starting"
          :aria-label="`${ faceLabel } from ${ host }`"
          data-testid="remove-dev-face"
          @click="pick('remove')"
        >
          {{ faceLabel }}
        </UiButton>
      </Row>
    </template>
  </UiModal>
</template>
