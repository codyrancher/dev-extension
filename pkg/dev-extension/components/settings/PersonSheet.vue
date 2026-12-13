<script>
// A person's sheet (multi-user Phase 5, design.md §6.3, N1.3, N1.4, N1.5, M5; Live Hooks Phase 4, design.md §8.2, S-6, S-12):
// shows one person's footprint on this Rancher (workspaces, conversations, 30-day cost, disk, project, access, last
// active, Hooks metadata disclosure, plus Old copies for the adopted person) and lets an administrator stop their agent,
// turn off/on their hooks with a required reason, or remove access. Zero hook source or error text is ever fetched or drawn.
import {
  Row, Stack, UiActionSheet, UiButton, UiDialog, UiDisclosure, UiDot, UiFacts, UiList, UiListRow, UiModal,
  UiResultLine, UiSkeleton, UiSplitButton, UiStat, UiStatGroup, UiText,
} from '../../ui';
import ask from '../ask';
import { NarrowMixin } from '../../design/narrow';
import {
  stopPersonAgent, removePersonAccess, removeOldCopy,
  getPersonHooks, adminSetPersonHookEnabled, adminSetPersonAllHooksEnabled,
} from '../../api';
import { adminStopUserTool } from '../../tools';

function formatShortDate(iso) {
  if (!iso) {
    return '';
  }
  const d = new Date(iso);

  if (Number.isNaN(d.getTime())) {
    return '';
  }

  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function hookKindLabel(kind) {
  if (kind === 'chat') {
    return 'Chat block';
  }
  if (kind === 'nav') {
    return 'Bar and menu';
  }
  if (kind === 'tool') {
    return 'Tool';
  }
  if (kind === 'module') {
    return 'Shared code';
  }

  return 'Page';
}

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
    Row, Stack, UiActionSheet, UiButton, UiDialog, UiDisclosure, UiDot, UiFacts, UiList, UiListRow, UiModal,
    UiResultLine, UiSkeleton, UiSplitButton, UiStat, UiStatGroup, UiText,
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
      hooksLoading:  true,
      hooksError:    false,
      hooksData:     null,
      hooksOpen:     false,
      hookBusyId:    '',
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
        { k: 'Hooks', v: '', slot: 'hooks' },
      ];

      return rows;
    },

    hasHooks() {
      return Boolean(this.hooksData && Number(this.hooksData.total || 0) > 0);
    },

    hooksSummaryText() {
      if (!this.hooksData) {
        return 'None';
      }
      const total = Number(this.hooksData.total || 0);

      if (total <= 0) {
        return 'None';
      }
      const countWord = total === 1 ? '1 hook' : `${ total } hooks`;

      if (this.hooksData.allDisabled) {
        const by = this.hooksData.allDisabledBy || 'an administrator';
        const onDate = formatShortDate(this.hooksData.allDisabledAt);

        return `${ countWord }, all turned off by ${ by }${ onDate ? ` on ${ onDate }` : '' }`;
      }
      const parts = [countWord];
      const failing = Number(this.hooksData.failing || 0);
      const adminOff = Number(this.hooksData.adminDisabledCount || 0);

      if (failing > 0) {
        parts.push(`${ failing } failing`);
      }
      if (adminOff > 0) {
        parts.push(`${ adminOff } turned off by an administrator`);
      }

      return parts.join(' · ');
    },

    sortedPersonHooks() {
      const list = Array.isArray(this.hooksData?.hooks) ? this.hooksData.hooks : [];

      return [...list].sort((a, b) => {
        const fa = a.state === 'failing' ? 0 : 1;
        const fb = b.state === 'failing' ? 0 : 1;

        if (fa !== fb) {
          return fa - fb;
        }

        return String(a.title || a.id || '').localeCompare(String(b.title || b.id || ''));
      });
    },

    hooksAllAction() {
      if (!this.hasHooks) {
        return null;
      }

      return this.hooksData.allDisabled
        ? { id: 'enable-all-hooks', label: `Turn ${ this.firstName }'s hooks back on…`, variant: 'secondary' }
        : { id: 'disable-all-hooks', label: `Turn all of ${ this.firstName }'s hooks off…`, variant: 'secondary' };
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
      if (this.hooksAllAction) {
        return this.hooksAllAction;
      }

      return null;
    },

    footerMenu() {
      const items = [];

      if (this.canRemove && this.footerFace?.id !== 'remove-access') {
        items.push({ id: 'remove-access', label: 'Remove access…', danger: true });
      }
      if (this.hooksAllAction && this.footerFace?.id !== this.hooksAllAction.id) {
        items.push({ id: this.hooksAllAction.id, label: this.hooksAllAction.label });
      }
      if (this.person.projectId && this.footerFace?.id !== 'open-project') {
        items.push({ id: 'open-project', label: `Open ${ this.firstName }'s project in Rancher` });
      }

      return items;
    },
  },

  watch: {
    'person.userId': {
      immediate: true,
      handler(id) {
        if (id) {
          void this.loadHooks();
        }
      },
    },
  },

  methods: {
    async loadHooks() {
      if (!this.person?.userId) {
        this.hooksLoading = false;
        this.hooksData = null;

        return;
      }
      this.hooksLoading = true;
      this.hooksError = false;
      try {
        this.hooksData = await getPersonHooks(this.person.userId);
      } catch {
        this.hooksError = true;
      } finally {
        this.hooksLoading = false;
      }
    },

    hookRowState(hook) {
      if (hook.state === 'failing') {
        return 'error';
      }
      if (hook.state === 'on') {
        return 'done';
      }

      return 'idle';
    },

    hookRowMeta(hook) {
      const kind = hookKindLabel(hook.kind);
      const sigilChip = hook.kind === 'chat' && hook.sigil ? ` · workbench:${ hook.sigil }` : '';
      const prefix = `${ kind }${ sigilChip }`;

      if (hook.state === 'failing') {
        return `${ prefix } · Failing`;
      }
      if (hook.state === 'on') {
        const running = hook.kind === 'tool' && Array.isArray(hook.runningInstances)
          ? hook.runningInstances.map((r) => String(r?.workspace || '')).filter(Boolean)
          : [];

        if (running.length > 0) {
          return `${ prefix } · On · running for ${ running.join(', ') }`;
        }

        return `${ prefix } · On`;
      }
      if (hook.adminDisabled) {
        const by = hook.adminDisabledBy || 'an administrator';
        const onDate = formatShortDate(hook.adminDisabledAt);

        return `${ prefix } · Off, turned off by ${ by }${ onDate ? ` on ${ onDate }` : '' }`;
      }

      return `${ prefix } · Off`;
    },

    hookRowStopMenu(hook) {
      if (hook?.kind !== 'tool' || !Array.isArray(hook.runningInstances)) {
        return [];
      }

      return hook.runningInstances
        .map((r) => String(r?.workspace || '').trim())
        .filter(Boolean)
        .map((ws) => ({ id: `stop-tool:${ ws }`, label: `Stop it in ${ ws }…` }));
    },

    onHookRowPick(hook, actionId) {
      if (String(actionId || '').startsWith('stop-tool:')) {
        const ws = String(actionId).slice('stop-tool:'.length);

        void this.askStopTool(hook, ws);

        return;
      }
      void this.askSetOneHook(hook, false);
    },

    async askStopTool(hook, workspace) {
      const label = String(hook?.title || hook?.id || 'tool');
      const toolKind = String(hook?.toolKind || (hook?.id ? `u-${ hook.id }` : ''));

      if (!toolKind || !workspace) {
        return;
      }
      try {
        const res = await this.askText({
          title:        `Stop ${ this.personName }'s ${ label }?`,
          message:      `The one running for ${ workspace } stops now, and ${ this.firstName } can start it again. ${ this.firstName } sees that you stopped it, and why.`,
          input:        true,
          inputLabel:   'Why',
          placeholder:  `${ this.firstName } sees this`,
          confirmLabel: 'Stop it',
          danger:       true,
          work:         async(reason) => {
            this.hookBusyId = hook.id;
            try {
              await adminStopUserTool(workspace, toolKind, reason);
              await this.loadHooks();
            } finally {
              this.hookBusyId = '';
            }
          },
        });

        if (res !== null) {
          this.$emit('changed');
        }
      } catch (e) {
        this.error = `Could not stop ${ this.firstName }'s ${ label }: ${ e?.message || e }.`;
      }
    },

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
      } else if (id === 'disable-all-hooks') {
        await this.askSetAllHooks(false);
      } else if (id === 'enable-all-hooks') {
        await this.askSetAllHooks(true);
      }
    },

    async askSetOneHook(hook, enable) {
      this.error = '';
      const title = String(hook.title || hook.id || '');

      try {
        const res = await this.askText({
          title:        enable
            ? `Turn ${ this.personName }'s hook ${ title } back on?`
            : `Turn off ${ this.personName }'s hook ${ title }?`,
          message:      enable
            ? `It runs again in ${ this.firstName }'s tabs. ${ this.firstName } sees that you turned it on, and why.`
            : `It stops running in all of ${ this.firstName }'s tabs, and Workbench's own takes its place. ${ this.firstName } sees that you turned it off, and why. Only an administrator can turn it back on; ${ this.firstName } can still edit it.`,
          input:        true,
          inputLabel:   'Why',
          placeholder:  `${ this.firstName } sees this`,
          confirmLabel: enable ? 'Turn it on' : 'Turn it off',
          work:         async(reason) => {
            this.hookBusyId = hook.id;
            try {
              await adminSetPersonHookEnabled(this.person.userId, hook.id, enable, reason);
              await this.loadHooks();
            } finally {
              this.hookBusyId = '';
            }
          },
        });

        if (res !== null) {
          this.$emit('changed');
        }
      } catch (e) {
        this.error = `Could not update ${ this.firstName }'s hook: ${ e?.message || e }.`;
      }
    },

    async askSetAllHooks(enable) {
      this.error = '';
      const total = Number(this.hooksData?.total || 0);
      const countText = total === 1
        ? `${ this.firstName }'s 1 hook stops running in all of ${ this.firstName }'s tabs, and Workbench's own takes its place. ${ this.firstName } sees that you turned it off, and why. Only an administrator can turn it back on; ${ this.firstName } can still edit it.`
        : `${ this.firstName }'s ${ total } hooks stop running in all of ${ this.firstName }'s tabs, and Workbench's own takes their place. ${ this.firstName } sees that you turned them off, and why. Only an administrator can turn them back on; ${ this.firstName } can still edit them.`;

      try {
        const res = await this.askText({
          title:        enable
            ? `Turn ${ this.personName }'s hooks back on?`
            : `Turn off all of ${ this.personName }'s hooks?`,
          message:      enable
            ? `${ this.firstName }'s hooks run again in ${ this.firstName }'s tabs, apart from any turned off one by one. ${ this.firstName } sees that you turned them on, and why.`
            : countText,
          input:        true,
          inputLabel:   'Why',
          placeholder:  `${ this.firstName } sees this`,
          confirmLabel: enable ? 'Turn them on' : 'Turn them off',
          work:         async(reason) => {
            this.busy = true;
            try {
              await adminSetPersonAllHooksEnabled(this.person.userId, enable, reason);
              await this.loadHooks();
            } finally {
              this.busy = false;
            }
          },
        });

        if (res !== null) {
          this.$emit('changed');
        }
      } catch (e) {
        this.error = `Could not update ${ this.firstName }'s hooks: ${ e?.message || e }.`;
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
        <template #value:Agent="{ row }">
          <Row
            gap="2"
            align="center"
          >
            <UiDot
              :tone="row.dot"
              size="sm"
            />
            <UiText>{{ row.v }}</UiText>
          </Row>
        </template>
        <template #value:hooks>
          <UiSkeleton
            v-if="hooksLoading"
            width="8em"
            data-testid="person-hooks-loading"
          />
          <Row
            v-else-if="hooksError"
            gap="2"
            align="center"
            data-testid="person-hooks-error"
          >
            <UiText tone="muted">
              Could not read.
            </UiText>
            <UiButton
              variant="ghost"
              small
              @click="loadHooks"
            >
              Try again
            </UiButton>
          </Row>
          <UiText
            v-else-if="!hasHooks"
            data-testid="person-hooks-none"
          >
            None
          </UiText>
          <UiDisclosure
            v-else
            v-model:open="hooksOpen"
            flush
            data-testid="person-hooks-disclosure"
          >
            <template #summary>
              <UiText>{{ hooksSummaryText }}</UiText>
            </template>
            <UiList
              label="Person's hooks"
              data-testid="person-hooks-list"
            >
              <UiListRow
                v-for="hook in sortedPersonHooks"
                :key="hook.id"
                :state="hookRowState(hook)"
                :data-testid="`person-hook-row-${ hook.id }`"
              >
                <template #title>
                  <UiText>{{ hook.title || hook.id }}</UiText>
                </template>
                <template #meta>
                  <UiText
                    size="sm"
                    tone="muted"
                  >
                    {{ hookRowMeta(hook) }}
                  </UiText>
                </template>
                <template
                  v-if="hook.state === 'on' || hook.state === 'failing' || (hook.state === 'off' && hook.adminDisabled)"
                  #actions
                >
                  <UiSplitButton
                    v-if="hook.state === 'on' || hook.state === 'failing'"
                    variant="secondary"
                    small
                    :options="[{ id: 'disable', label: 'Turn off…' }]"
                    value="disable"
                    :menu="hookRowStopMenu(hook)"
                    :block="narrow"
                    :busy="hookBusyId === hook.id"
                    :label="`Turn off ${ hook.title || hook.id }`"
                    :testid="`person-hook-action-${ hook.id }`"
                    @pick="(id) => onHookRowPick(hook, id)"
                  >
                    Turn off…
                  </UiSplitButton>
                  <UiSplitButton
                    v-else-if="hook.state === 'off' && hook.adminDisabled"
                    variant="secondary"
                    small
                    :options="[{ id: 'enable', label: 'Turn back on…' }]"
                    value="enable"
                    :menu="[]"
                    :block="narrow"
                    :busy="hookBusyId === hook.id"
                    :label="`Turn ${ hook.title || hook.id } back on`"
                    :testid="`person-hook-action-${ hook.id }`"
                    @pick="askSetOneHook(hook, true)"
                  >
                    Turn back on…
                  </UiSplitButton>
                </template>
              </UiListRow>
            </UiList>
          </UiDisclosure>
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
