<script>
// A person's sheet (multi-user Phase 5, design.md §6.3, N1.3, N1.4, N1.5, M5): shows one person's footprint on this
// Rancher (workspaces, conversations, 30-day cost, disk, project, access, last active, plus Old copies for the adopted
// person) and lets an administrator stop their agent or remove access with a required reason. Hooks section is omitted
// until Hooks ships.
import {
  Row, Stack, UiActionSheet, UiDialog, UiDisclosure, UiDot, UiFacts, UiList, UiListRow, UiModal, UiResultLine,
  UiSplitButton, UiStat, UiStatGroup, UiText,
} from '../../ui';
import ask from '../ask';
import { NarrowMixin } from '../../design/narrow';
import { stopPersonAgent, removePersonAccess, removeOldCopy } from '../../api';

function formatBytes(bytes) {
  const n = Number(bytes);

  if (!Number.isFinite(n) || n <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let v = n;

  while (v >= 1024 && idx < units.length - 1) {
    v /= 1024;
    idx += 1;
  }

  return `${ v >= 10 || idx === 0 ? Math.round(v) : v.toFixed(1) } ${ units[idx] }`;
}

export default {
  name: 'PersonSheet',

  components: {
    Row, Stack, UiActionSheet, UiDialog, UiDisclosure, UiDot, UiFacts, UiList, UiListRow, UiModal, UiResultLine,
    UiSplitButton, UiStat, UiStatGroup, UiText,
  },

  mixins: [ask, NarrowMixin],

  props: {
    person: { type: Object, required: true },
    isMe:   { type: Boolean, default: false },
  },

  emits: ['close', 'changed'],

  data() {
    return {
      oldCopiesOpen: false,
      busy:          false,
      error:         '',
      moreOpen:      false,
    };
  },

  computed: {
    personName() {
      return String(this.person.name || this.person.displayName || this.person.username || this.person.userId || '');
    },

    firstName() {
      return this.personName.split(/\s+/)[0] || this.personName;
    },

    subtitle() {
      return this.person.username ? `@${ this.person.username }` : '';
    },

    isAdmin() {
      return Boolean(this.person.admin || this.person.access === 'admin');
    },

    isGroupOnly() {
      return this.person.access === 'group';
    },

    /** Administrators and group-only members cannot have access removed here (N1.3, N1.5). */
    canRemove() {
      return !this.isAdmin && !this.isGroupOnly && this.person.state !== 'removed' && !this.isMe;
    },

    agentRunning() {
      return this.person.agentState === 'running';
    },

    agentLabel() {
      const map = {
        running:      'Running',
        stopped:      'Stopped',
        starting:     'Starting',
        'setting-up': 'Setting up',
        failing:      'Failing',
        never:        'Never started',
      };

      return map[this.person.agentState] || 'Stopped';
    },

    agentTone() {
      if (this.person.agentState === 'running') {
        return 'done';
      }
      if (this.person.agentState === 'starting' || this.person.agentState === 'setting-up') {
        return 'working';
      }
      if (this.person.agentState === 'failing') {
        return 'error';
      }

      return 'muted';
    },

    accessLine() {
      if (this.isAdmin) {
        return 'Administrator';
      }
      if (this.isGroupOnly) {
        return `Through the group ${ this.person.groupName || '' }`.trim();
      }
      if (this.person.givenBy) {
        return `Given by ${ this.person.givenBy }${ this.person.givenOn ? ` on ${ this.person.givenOn }` : '' }`;
      }

      return 'Given access';
    },

    costText() {
      const c = Number(this.person.cost30d);

      return Number.isFinite(c) ? `$${ c.toFixed(2) }` : 'n/a';
    },

    diskText() {
      return this.person.diskBytes === null || this.person.diskBytes === undefined ? 'n/a' : formatBytes(this.person.diskBytes);
    },

    facts() {
      const rows = [
        { k: 'Agent', v: this.agentLabel, dot: this.agentTone },
        ...(this.person.projectName || this.person.projectId ? [{ k: 'Project', v: this.person.projectName || `Workbench: ${ this.personName }` }] : []),
        { k: 'Access', v: this.accessLine },
        { k: 'Last active', v: this.person.lastActive || 'Never' },
      ];

      return rows;
    },

    /** Adopted person's M5 old copies disclosure (absent for everyone else). */
    oldCopies() {
      return Array.isArray(this.person.oldCopies) ? this.person.oldCopies : [];
    },

    footerFace() {
      if (this.agentRunning) {
        return { id: 'stop-agent', label: 'Stop their agent…', variant: 'secondary' };
      }
      if (this.canRemove) {
        return { id: 'remove-access', label: 'Remove access…', variant: 'danger' };
      }
      if (this.person.projectId) {
        return { id: 'open-project', label: `Open ${ this.firstName }'s project in Rancher`, variant: 'secondary' };
      }

      return null;
    },

    footerMenu() {
      const items = [];

      if (this.canRemove && this.footerFace?.id !== 'remove-access') {
        items.push({ id: 'remove-access', label: 'Remove access…', danger: true });
      }
      if (this.person.projectId && this.footerFace?.id !== 'open-project') {
        items.push({ id: 'open-project', label: `Open ${ this.firstName }'s project in Rancher` });
      }

      return items;
    },
  },

  methods: {
    async pickFooter(id) {
      this.moreOpen = false;
      this.error = '';
      if (id === 'open-project' && this.person.projectId) {
        window.open(`/dashboard/c/local/explorer/projectsnamespaces`, '_blank', 'noopener');

        return;
      }
      if (id === 'stop-agent') {
        await this.askStopAgent();
      } else if (id === 'remove-access') {
        await this.askRemoveAccess();
      }
    },

    async askStopAgent() {
      try {
        const res = await this.askText({
          title:        `Stop ${ this.personName }'s agent?`,
          message:      `${ this.firstName }'s conversations stop and are kept; they wake when ${ this.firstName } opens them. ${ this.firstName } sees that you stopped it, and why.`,
          input:        true,
          inputLabel:   'Why',
          placeholder:  `${ this.firstName } sees this`,
          confirmLabel: 'Stop it',
          work:         (reason) => stopPersonAgent(this.person.userId, reason),
        });

        if (res !== null) {
          this.$emit('changed');
        }
      } catch (e) {
        this.error = `Could not stop ${ this.firstName }'s agent: ${ e?.message || e }.`;
      }
    },

    async askRemoveAccess() {
      try {
        const res = await this.askText({
          title:        `Remove ${ this.personName }'s access?`,
          message:      `${ this.firstName }'s agent stops and ${ this.firstName } can no longer open Workbench. ${ this.firstName }'s workspaces, conversations and notes are kept.`,
          input:        true,
          inputLabel:   'Why',
          placeholder:  `${ this.firstName } sees this`,
          confirmLabel: 'Remove access',
          danger:       true,
          work:         (reason) => removePersonAccess(this.person.userId, reason),
        });

        if (res !== null) {
          this.$emit('changed');
          this.$emit('close');
        }
      } catch (e) {
        this.error = `Could not remove ${ this.firstName }'s access: ${ e?.message || e }.`;
      }
    },

    async askRemoveOldCopy(item) {
      this.error = '';
      try {
        const ok = await this.askQuestion({
          title:        `Remove the old ${ item.label }?`,
          message:      `Workbench has read the new copy since ${ item.copiedOn || 'the update' }. The old one is removed for good.`,
          confirmLabel: 'Remove',
          danger:       true,
          work:         () => removeOldCopy(this.person.userId, item.kind),
        });

        if (ok) {
          this.$emit('changed');
        }
      } catch (e) {
        this.error = `Could not remove the old ${ item.label }: ${ e?.message || e }.`;
      }
    },
  },
};
</script>

<template>
  <UiModal
    :title="personName"
    :subtitle="subtitle"
    width="md"
    data-testid="person-sheet"
    @close="$emit('close')"
  >
    <Stack gap="4">
      <Stack gap="2">
        <UiText as="p">
          What {{ firstName }} has on this Rancher.
        </UiText>
        <UiText
          as="p"
          tone="muted"
        >
          Use it to see what {{ firstName }} runs here, and to stop what causes trouble or take {{ firstName }}'s access away.
        </UiText>
      </Stack>

      <UiStatGroup
        :max="4"
        :phone-cols="2"
        :label="`${ personName }'s usage`"
      >
        <UiStat
          :value="person.workspacesCount ?? 0"
          label="workspaces"
          tone="default"
        />
        <UiStat
          :value="person.conversationsCount ?? 0"
          label="conversations"
          tone="default"
        />
        <UiStat
          :value="costText"
          label="cost, 30 days"
          tone="default"
        />
        <UiStat
          :value="diskText"
          label="on disk"
          tone="default"
        />
      </UiStatGroup>

      <UiFacts
        layout="aside"
        :rows="facts"
      >
        <template #value="{ row }">
          <Row
            v-if="row.dot"
            gap="2"
            align="center"
          >
            <UiDot
              :tone="row.dot"
              size="sm"
            />
            <UiText>{{ row.v }}</UiText>
          </Row>
          <UiText v-else>
            {{ row.v }}
          </UiText>
        </template>
      </UiFacts>

      <!-- M5: Old copies disclosure for the adopted person only. -->
      <UiDisclosure
        v-if="oldCopies.length"
        v-model:open="oldCopiesOpen"
        boxed
        data-testid="person-old-copies"
      >
        <template #summary>
          <UiText weight="semibold">
            Old copies ({{ oldCopies.length }})
          </UiText>
        </template>
        <Stack gap="3">
          <UiText
            size="sm"
            tone="muted"
          >
            Workbench copied these into your own space and reads the new copies. Remove each old one when you are sure.
          </UiText>
          <UiList label="Old copies">
            <UiListRow
              v-for="item in oldCopies"
              :key="item.kind"
            >
              <template #title>
                <UiText>
                  {{ item.title || `${ item.label } from before ${ item.copiedOn || 'the update' }` }}
                </UiText>
              </template>
              <template #actions>
                <UiSplitButton
                  variant="danger"
                  small
                  :options="[{ id: 'remove', label: 'Remove…' }]"
                  value="remove"
                  :menu="[]"
                  :label="`Remove old ${ item.label }`"
                  :testid="`person-old-copy-${ item.kind }`"
                  @pick="askRemoveOldCopy(item)"
                >
                  Remove…
                </UiSplitButton>
              </template>
            </UiListRow>
          </UiList>
        </Stack>
      </UiDisclosure>

      <UiResultLine
        v-if="error"
        tone="error"
        data-testid="person-sheet-error"
      >
        {{ error }}
      </UiResultLine>
    </Stack>

    <template
      v-if="footerFace"
      #footer
    >
      <Row
        justify="end"
        fill
      >
        <UiSplitButton
          :variant="footerFace.variant"
          :options="[{ id: footerFace.id, label: footerFace.label }]"
          :value="footerFace.id"
          :menu="footerMenu"
          :label="footerFace.label"
          :more-label="`More actions for ${ personName }`"
          :more-sheet="narrow"
          :block="narrow"
          :busy="busy"
          testid="person-sheet-action"
          @pick="pickFooter"
          @more="moreOpen = true"
        >
          {{ footerFace.label }}
        </UiSplitButton>
      </Row>
    </template>

    <UiActionSheet
      v-if="narrow && moreOpen"
      :title="personName"
      :items="footerMenu"
      @pick="pickFooter"
      @close="moreOpen = false"
    />

    <UiDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="(t) => asking.answer(true, t)"
      @cancel="asking.answer(false)"
    />
  </UiModal>
</template>
