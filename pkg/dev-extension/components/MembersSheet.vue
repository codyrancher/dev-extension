<script>
// Members sheet (multi-user Phase 6, P6.6; design.md §4.1–4.4, §8.1; phase6-plan-design.md §3.2):
// Lists current project members (workbench-collaborator, workbench-viewer) and any legacy stock-role
// bindings (N2.10), allows the owner to add/change/remove members directly through Rancher PRTBs (N2.4)
// followed by POST /members/notify, warns before making someone a collaborator (N2.11), and uses
// no-Cancel confirmation dialogs (N4.1).
import {
  Row, Stack, UiCombobox, UiDialog, UiField, UiInput, UiList, UiListRow, UiModal,
  UiNoticeRow, UiResultLine, UiSkeleton, UiSplitButton, UiStatusLine, UiText,
} from '../ui';
import { NarrowMixin } from '../design/narrow';
import {
  listMembers, searchMembers, notifyMembers, currentUserId,
  createMemberBinding, patchMemberBinding, deleteMemberBinding,
} from '../api';

function firstName(displayName) {
  const s = String(displayName || '').trim();

  return s ? s.split(/\s+/)[0] : 'This person';
}

function stockRoleLabel(kind) {
  if (kind === 'stock-owner') {
    return "Rancher's Owner role";
  }
  if (kind === 'stock-readonly') {
    return "Rancher's Read-only role";
  }

  return "Rancher's Member role";
}

function stockRoleSentence(kind, name) {
  const first = firstName(name);

  if (kind === 'stock-owner') {
    return `Rancher's Owner role gives ${ first } no Workbench access, but full control of your workspace pods.`;
  }
  if (kind === 'stock-readonly') {
    return `Rancher's Read-only role gives ${ first } no Workbench access, but lets ${ first } read your workspace pods.`;
  }

  return `Rancher's Member role gives ${ first } no Workbench access, but a shell in your workspace pods.`;
}

function formatRancherError(err) {
  const msg = String(err?.message || err || '').trim();

  if (!msg || /network|failed to fetch|timeout|econn/i.test(msg)) {
    return 'Could not reach Rancher. Try again.';
  }

  return `Rancher refused: ${ msg.replace(/\.+$/, '') }.`;
}

export default {
  name: 'MembersSheet',

  components: {
    Row,
    Stack,
    UiCombobox,
    UiDialog,
    UiField,
    UiInput,
    UiList,
    UiListRow,
    UiModal,
    UiNoticeRow,
    UiResultLine,
    UiSkeleton,
    UiSplitButton,
    UiStatusLine,
    UiText,
  },

  mixins: [NarrowMixin],

  emits: ['close', 'changed'],

  data() {
    return {
      loading:          true,
      readError:        '',
      projectId:        '',
      backingNamespace: '',
      hasHooks:         false,
      selfUserId:       '',
      members:          [],
      filter:           '',
      query:            '',
      picked:           null,
      options:          [],
      searching:        false,
      searchFailed:     false,
      searchSeq:        0,
      saving:           false,
      addDone:          '',
      addError:         '',
      rowBusy:          '',
      rowDone:          {},
      removedNotice:    null,
      confirmDialog:    null,
      confirmBusy:      false,
    };
  },

  computed: {
    introLineTwo() {
      return this.hasHooks
        ? 'Members see every workspace you have, now and later, but not your hooks. Collaborators also start their own conversations and push as themselves; viewers only read.'
        : 'Members see every workspace you have, now and later. Collaborators also start their own conversations and push as themselves; viewers only read.';
    },

    emptySearchText() {
      const q = this.query.trim();

      if (this.searchFailed) {
        return 'Rancher\'s users could not be searched. Type again to retry.';
      }

      return q.length >= 2 ? `No Rancher user matches “${ q }”.` : '';
    },

    collaboratorWarning() {
      if (!this.picked) {
        return '';
      }

      return `As a collaborator, ${ firstName(this.picked.displayName || this.picked.label) } can change the code your commands run, and through it act with your GitHub and Rancher access.`;
    },

    addFaceLabel() {
      return this.addDone || 'Add as collaborator';
    },

    addAccessibleLabel() {
      if (this.picked) {
        return `Add ${ this.picked.displayName || this.picked.label } as a collaborator`;
      }

      return 'Add as collaborator';
    },

    addOptions() {
      return [
        { id: 'collaborator', label: this.addFaceLabel },
      ];
    },

    addMenu() {
      return [
        {
          id:          'viewer',
          label:       'Add as viewer',
          description: 'Sees your workspaces and reads their conversations',
          disabled:    !this.picked || this.saving,
        },
      ];
    },

    filteredMembers() {
      const q = this.filter.trim().toLowerCase();

      if (!q) {
        return this.members;
      }

      return this.members.filter((m) => {
        const hay = `${ m.displayName || '' } ${ m.username || m.login || '' } ${ m.userId || '' }`.toLowerCase();

        return hay.includes(q);
      });
    },

    showFilter() {
      return this.members.length > 10;
    },

    existingIds() {
      const ids = new Set();

      if (this.selfUserId) {
        ids.add(this.selfUserId);
      }
      for (const m of this.members) {
        if (m.userId) {
          ids.add(String(m.userId));
        }
        if (m.principalId) {
          ids.add(String(m.principalId));
        }
      }

      return ids;
    },
  },

  mounted() {
    this.load();
  },

  methods: {
    async load() {
      this.loading = true;
      this.readError = '';
      try {
        const [data, me] = await Promise.all([
          listMembers(),
          currentUserId().catch(() => ''),
        ]);

        this.projectId = data.projectId || '';
        this.backingNamespace = data.backingNamespace || '';
        this.hasHooks = Boolean(data.hasHooks);
        this.members = Array.isArray(data.members) ? data.members : [];
        this.selfUserId = String(me || '');
      } catch {
        this.readError = 'Could not read your members.';
      } finally {
        this.loading = false;
      }
    },

    async loadAgain() {
      await this.load();
      this.focusFirst(['unread', 'button'], ['search', 'input']);
    },

    /**
     * Focus the first of these that is drawn, each a ref and what to look for in it: a press here takes its own button
     * away, or has it off while Rancher is asked, and either loses the focus.
     */
    async focusFirst(...places) {
      await this.$nextTick();
      places.map(([ref, what]) => this.$refs[ref]?.$el?.querySelector?.(what)).find(Boolean)?.focus();
    },

    /** That person's button in the list, for focusFirst. */
    buttonOf(member) {
      return ['list', `[data-testid="member-row-action-${ member.userId }"]`];
    },

    async runSearch(q) {
      const seq = ++this.searchSeq;
      const trimmed = String(q || '').trim();

      if (!trimmed) {
        this.options = [];
        this.searching = false;

        return;
      }
      this.searching = true;
      this.searchFailed = false;
      try {
        const users = await searchMembers(trimmed);

        if (seq !== this.searchSeq) {
          return;
        }
        const skip = this.existingIds;

        this.options = (users || [])
          .filter((u) => u && !skip.has(String(u.userId || '')) && !skip.has(String(u.principalId || '')))
          .map((u) => {
            const username = u.username || u.login || '';
            const login = username ? `@${ username }` : '';
            const detail = u.hasAccess === false
              ? (login ? `${ login } · no Workbench access yet` : 'no Workbench access yet')
              : login;

            return {
              value:       String(u.principalId || u.userId || u.id || ''),
              label:       String(u.displayName || username || u.userId || ''),
              detail,
              userId:      u.userId || '',
              principalId: u.principalId || '',
              displayName: u.displayName || username || u.userId || '',
              username,
              login:       username,
              hasAccess:   u.hasAccess,
            };
          });
      } catch {
        if (seq === this.searchSeq) {
          this.options = [];
          this.searchFailed = true;
        }
      } finally {
        if (seq === this.searchSeq) {
          this.searching = false;
        }
      }
    },

    onQuery(q) {
      this.picked = null;
      this.addError = '';
      this.runSearch(q);
    },

    onSelect(selected) {
      const opt = typeof selected === 'string'
        ? this.options.find((o) => o.value === selected) || null
        : (selected && typeof selected === 'object' ? selected : null);

      this.picked = opt ? {
        userId:      opt.userId || '',
        principalId: opt.principalId || '',
        displayName: opt.displayName || opt.label || '',
        username:    opt.username || opt.login || '',
        login:       opt.login || opt.username || '',
        label:       opt.label || opt.displayName || '',
        value:       opt.value || '',
      } : null;
      this.query = this.picked?.displayName || this.picked?.label || '';
      this.addError = '';
    },

    onAddPick(actionId) {
      if (!this.picked || this.saving) {
        return;
      }
      const roleTemplateName = actionId === 'viewer' ? 'workbench-viewer' : 'workbench-collaborator';

      this.addMember(this.picked, roleTemplateName);
    },

    async addMember(candidate, roleTemplateName) {
      this.saving = true;
      this.addError = '';
      try {
        await createMemberBinding({
          projectId:   this.projectId,
          userId:      candidate.userId,
          principalId: candidate.principalId,
          roleTemplateName,
        });
        await notifyMembers({ action: 'add', userId: candidate.userId, roleTemplateName }).catch(() => {});
        this.addDone = 'Added';
        this.picked = null;
        this.query = '';
        this.options = [];
        this.removedNotice = null;
        await this.load();
        this.$emit('changed');
        setTimeout(() => {
          this.addDone = '';
        }, 1800);
      } catch (e) {
        this.addError = formatRancherError(e);
      } finally {
        this.saving = false;
      }
    },

    isStockRow(member) {
      return Array.isArray(member.stockRoles) && member.stockRoles.length > 0;
    },

    primaryStockRole(member) {
      return member.stockRoles?.[0] || null;
    },

    rowMeta(member) {
      const handle = member.username || member.login || '';
      const login = handle ? `@${ handle }` : '';

      if (this.isStockRow(member)) {
        const label = stockRoleLabel(this.primaryStockRole(member)?.kind);

        return login ? `${ login } · ${ label }` : label;
      }
      const roleWord = member.role === 'collaborator' ? 'Collaborator' : 'Viewer';
      const parts = [login, roleWord].filter(Boolean);

      if (member.hasWorkbenchAccess === false) {
        parts.push('no Workbench access');
      }

      return parts.join(' · ');
    },

    rowDetail(member) {
      if (!this.isStockRow(member)) {
        return '';
      }

      return stockRoleSentence(this.primaryStockRole(member)?.kind, member.displayName || member.username || member.login);
    },

    rowSplitOptions(member) {
      const done = this.rowDone[member.userId];

      if (done) {
        return [{ id: 'done', label: done }];
      }
      if (this.isStockRow(member)) {
        const isReadonly = this.primaryStockRole(member)?.kind === 'stock-readonly';

        return [isReadonly
          ? { id: 'viewer', label: 'Make viewer' }
          : { id: 'collaborator', label: 'Make collaborator' }];
      }

      return [member.role === 'collaborator'
        ? { id: 'viewer', label: 'Make viewer' }
        : { id: 'collaborator', label: 'Make collaborator' }];
    },

    rowSplitMenu(member) {
      const items = [];

      if (this.isStockRow(member)) {
        const isReadonly = this.primaryStockRole(member)?.kind === 'stock-readonly';

        items.push(isReadonly
          ? { id: 'collaborator', label: 'Make collaborator' }
          : { id: 'viewer', label: 'Make viewer' });
      }
      if (items.length) {
        items.push({ divider: true });
      }
      items.push({ id: 'remove', label: 'Remove from your workspaces', danger: true });

      return items;
    },

    onRowAction(member, actionId) {
      if (actionId === 'done' || this.rowBusy) {
        return;
      }
      const name = member.displayName || member.username || member.login || member.userId;
      const first = firstName(name);
      const count = Number(member.activeConversations || 0);

      if (actionId === 'collaborator') {
        this.confirmDialog = {
          kind:         'collaborator',
          member,
          title:        `Make ${ name } a collaborator?`,
          message:      `${ first } can then change the code your commands run, and through it act with your GitHub and Rancher access. ${ first } also starts their own conversations in your workspaces.`,
          confirmLabel: 'Make collaborator',
          danger:       false,
        };

        return;
      }
      if (actionId === 'viewer') {
        if (count > 0) {
          const msg = count === 1
            ? `${ first }'s conversation in your workspaces ends. ${ first } keeps the transcript.`
            : `${ first }'s ${ count } conversations in your workspaces end. ${ first } keeps the transcripts.`;

          this.confirmDialog = {
            kind:         'viewer',
            member,
            title:        `Make ${ name } a viewer?`,
            message:      msg,
            confirmLabel: 'Make viewer',
            danger:       false,
          };

          return;
        }
        this.changeMemberRole(member, 'workbench-viewer');

        return;
      }
      if (actionId === 'remove') {
        const msg = count > 0
          ? (count === 1
            ? `${ first } stops seeing your workspaces within a minute, and ${ first }'s conversation in them ends. ${ first } keeps the transcript.`
            : `${ first } stops seeing your workspaces within a minute, and ${ first }'s ${ count } conversations in them end. ${ first } keeps the transcripts.`)
          : `${ first } stops seeing your workspaces within a minute.`;

        this.confirmDialog = {
          kind:         'remove',
          member,
          title:        `Remove ${ name }?`,
          message:      msg,
          confirmLabel: 'Remove',
          danger:       true,
        };
      }
    },

    async confirmPendingDialog() {
      const dlg = this.confirmDialog;

      if (!dlg || this.confirmBusy) {
        return;
      }
      this.confirmBusy = true;
      try {
        if (dlg.kind === 'collaborator') {
          await this.changeMemberRole(dlg.member, 'workbench-collaborator');
        } else if (dlg.kind === 'viewer') {
          await this.changeMemberRole(dlg.member, 'workbench-viewer');
        } else if (dlg.kind === 'remove') {
          await this.removeMember(dlg.member);
        }
        this.confirmDialog = null;
      } finally {
        this.confirmBusy = false;
      }
      this.focusFirst(this.buttonOf(dlg.member), ['removed', 'button']);
    },

    async changeMemberRole(member, roleTemplateName) {
      this.rowBusy = member.userId;
      this.addError = '';
      try {
        const bindings = Array.isArray(member.bindings) ? member.bindings : [];

        if (bindings.length > 0 && this.backingNamespace) {
          await patchMemberBinding({
            projectId:        this.projectId,
            backingNamespace: this.backingNamespace,
            bindingName:      bindings[0].name,
            userId:           member.userId,
            principalId:      member.principalId,
            roleTemplateName,
          });
          for (let i = 1; i < bindings.length; i++) {
            await deleteMemberBinding({
              backingNamespace: this.backingNamespace,
              bindingName:      bindings[i].name,
            }).catch(() => {});
          }
        } else {
          await createMemberBinding({
            projectId:   this.projectId,
            userId:      member.userId,
            principalId: member.principalId,
            roleTemplateName,
          });
        }
        await notifyMembers({ action: 'change', userId: member.userId, roleTemplateName }).catch(() => {});
        this.rowDone = { ...this.rowDone, [member.userId]: 'Changed' };
        await this.load();
        this.$emit('changed');
        setTimeout(() => {
          const { [member.userId]: _gone, ...rest } = this.rowDone;

          this.rowDone = rest;
        }, 1800);
      } catch (e) {
        this.addError = formatRancherError(e);
      } finally {
        this.rowBusy = '';
      }
    },

    async removeMember(member) {
      this.rowBusy = member.userId;
      this.addError = '';
      try {
        const bindings = Array.isArray(member.bindings) ? member.bindings : [];

        for (const b of bindings) {
          await deleteMemberBinding({
            backingNamespace: this.backingNamespace,
            bindingName:      b.name,
          });
        }
        await notifyMembers({ action: 'remove', userId: member.userId }).catch(() => {});
        const name = member.displayName || member.username || member.login || member.userId;
        const count = Number(member.activeConversations || 0);
        const roleTemplateName = member.role === 'collaborator' ? 'workbench-collaborator' : 'workbench-viewer';

        const ended = count === 1 ? 'Their conversation in your workspaces ended.' : `Their ${ count } conversations in your workspaces ended.`;

        this.removedNotice = {
          member,
          roleTemplateName,
          message: count > 0 ? `${ name } was removed. ${ ended }` : `${ name } was removed.`,
          // One of Rancher's own roles gave no access to Workbench, so this gives more than they had.
          action:  ['collaborator', 'viewer'].includes(member.role) ? 'Add back' : 'Add back as viewer',
        };
        await this.load();
        this.$emit('changed');
      } catch (e) {
        this.addError = formatRancherError(e);
      } finally {
        this.rowBusy = '';
      }
    },

    async addBackRemoved() {
      if (!this.removedNotice || this.saving) {
        return;
      }
      const { member, roleTemplateName } = this.removedNotice;

      await this.addMember(member, roleTemplateName);
      this.focusFirst(this.buttonOf(member), ['removed', 'button'], ['unread', 'button']);
    },
  },
};
</script>

<template>
  <UiModal
    title="Members"
    width="sm"
    data-testid="members-sheet"
    @close="$emit('close')"
  >
    <Stack gap="4">
      <Stack gap="2">
        <UiText as="p">
          The people who can see your workspaces.
        </UiText>
        <UiText
          as="p"
          tone="muted"
        >
          {{ introLineTwo }}
        </UiText>
      </Stack>

      <UiField label="Add someone">
        <UiCombobox
          ref="search"
          v-model="query"
          :options="options"
          server-search
          :debounce-ms="250"
          :loading="searching"
          :empty="emptySearchText"
          placeholder="Find a Rancher user"
          aria-label="Find a Rancher user"
          input-test-id="members-search"
          list-test-id="members-search-results"
          @update:query="onQuery"
          @select="onSelect"
        />
      </UiField>

      <UiResultLine
        v-if="collaboratorWarning"
        tone="attention"
        data-testid="members-collab-warning"
      >
        {{ collaboratorWarning }}
      </UiResultLine>

      <UiStatusLine
        v-if="saving"
        state="running"
        data-testid="members-pending-grant"
      >
        Giving access…
      </UiStatusLine>

      <UiResultLine
        v-if="addError"
        tone="error"
        data-testid="members-add-error"
      >
        {{ addError }}
      </UiResultLine>

      <UiNoticeRow
        v-if="removedNotice"
        ref="removed"
        as="div"
        icon="icon-info"
        tone="muted"
        wrap
        :message="removedNotice.message"
        :action="removedNotice.action"
        :busy="saving"
        data-testid="members-removed-notice"
        @action="addBackRemoved"
      />

      <UiNoticeRow
        v-if="readError"
        ref="unread"
        as="div"
        icon="icon-warning"
        tone="error"
        wrap
        :message="readError"
        action="Try again"
        data-testid="members-read-error"
        @action="loadAgain"
      />

      <Stack
        v-else-if="loading"
        gap="2"
        data-testid="members-loading"
      >
        <UiSkeleton size="control" />
        <UiSkeleton size="control" />
        <UiSkeleton size="control" />
      </Stack>

      <Stack
        v-else
        gap="3"
      >
        <UiInput
          v-if="showFilter"
          v-model="filter"
          placeholder="Find a member"
          aria-label="Find a member"
          data-testid="members-filter"
        />

        <UiNoticeRow
          v-if="!filteredMembers.length"
          as="div"
          tone="muted"
          wrap
          quiet-message
          :message="members.length ? `No member matches “${ filter.trim() }”.` : 'Nobody else can see your workspaces yet.'"
          data-testid="members-empty"
        />

        <UiList
          v-else
          ref="list"
          data-testid="members-list"
        >
          <UiListRow
            v-for="m in filteredMembers"
            :key="m.userId"
            :state="isStockRow(m) ? 'warn' : ''"
            :data-testid="`member-row-${ m.userId }`"
          >
            <template #title>
              {{ m.displayName || m.username || m.login || m.userId }}
            </template>
            <template #meta>
              {{ rowMeta(m) }}
            </template>
            <template
              v-if="rowDetail(m)"
              #detail
            >
              <UiText tone="muted">
                {{ rowDetail(m) }}
              </UiText>
            </template>
            <template #actions>
              <UiSplitButton
                variant="secondary"
                small
                :options="rowSplitOptions(m)"
                :value="rowSplitOptions(m)[0].id"
                :menu="rowSplitMenu(m)"
                :label="rowSplitOptions(m)[0].label"
                :busy="rowBusy === m.userId"
                :done="Boolean(rowDone[m.userId])"
                :done-label="rowDone[m.userId] || ''"
                :disabled="Boolean(rowBusy) && rowBusy !== m.userId"
                :testid="`member-row-action-${ m.userId }`"
                @pick="onRowAction(m, $event)"
              >
                {{ rowSplitOptions(m)[0].label }}
              </UiSplitButton>
            </template>
          </UiListRow>
        </UiList>
      </Stack>
    </Stack>

    <template #footer>
      <Row
        justify="end"
        fill
      >
        <UiSplitButton
          variant="primary"
          :options="addOptions"
          value="collaborator"
          :menu="addMenu"
          :label="addAccessibleLabel"
          :face-disabled="!picked || saving"
          :busy="saving"
          :done="Boolean(addDone)"
          :done-label="addDone"
          :block="narrow"
          testid="members-add-button"
          @pick="onAddPick($event)"
        >
          {{ addFaceLabel }}
        </UiSplitButton>
      </Row>
    </template>

    <UiDialog
      v-if="confirmDialog"
      :title="confirmDialog.title"
      :message="confirmDialog.message"
      :confirm-label="confirmDialog.confirmLabel"
      :danger="confirmDialog.danger"
      :busy="confirmBusy"
      @confirm="confirmPendingDialog"
      @cancel="confirmDialog = null"
    />
  </UiModal>
</template>
