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

/**
 * Rancher's own roles in a project, the strongest first, and what each does to the owner's workspace pods: `alone`, `also`
 * beside a role of Workbench's, and `lost` once it is taken away.
 */
const STOCK_ROLES = [
  { kind: 'stock-owner', label: "Rancher's Owner role", alone: () => 'full control of', also: (first) => `gives ${ first } full control of`, lost: 'full control of' },
  { kind: 'stock-member', label: "Rancher's Member role", alone: () => 'a shell in', also: (first) => `gives ${ first } a shell in`, lost: 'shell in' },
  { kind: 'stock-readonly', label: "Rancher's Read-only role", alone: (first) => `lets ${ first } read`, also: (first) => `lets ${ first } read`, lost: 'view of' },
];

/** How long a question waits for the members as they are now, before it says what was read last. */
const ASK_READ_MS = 4000;

/** The strongest of Rancher's own roles that somebody has, undefined for none. */
function stockRoleOf(member) {
  return STOCK_ROLES.find((role) => member.stockRoles?.some((one) => one.kind === role.kind));
}

/** Whether they have a role of Workbench's, so that they see the workspaces. */
function isMember(member) {
  return ['collaborator', 'viewer'].includes(member.role);
}

function nameOf(member) {
  return member.displayName || member.username || member.login || member.userId;
}

/** A shell they had open in a workspace outlives the role, and whether they have one can't be known from here. */
function openShell(member) {
  return member.role === 'collaborator' ? ` If ${ firstName(nameOf(member)) } may still have a shell open from Rancher, pause the workspace and start it again.` : '';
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
      /** What a change to somebody's access came to, said over the list: `{ member, message }`, with `action` and `roleTemplateName` where it can be taken back. */
      accessNotice:     null,
      confirmDialog:    null,
      confirmBusy:      false,
    };
  },

  computed: {
    introLineTwo() {
      return this.hasHooks
        ? 'Viewers follow every workspace you have, now and later: its stage, issue and pull request, but not your hooks. Collaborators also work in them, with their own agent, and push as themselves.'
        : 'Viewers follow every workspace you have, now and later: its stage, issue and pull request. Collaborators also work in them, with their own agent, and push as themselves.';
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
          description: 'Follows each workspace: its stage, issue and pull request',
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
        this.accessNotice = null;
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

    rowMeta(member) {
      const handle = member.username || member.login || '';
      const login = handle ? `@${ handle }` : '';

      if (!isMember(member)) {
        return [login, stockRoleOf(member)?.label].filter(Boolean).join(' · ');
      }
      const roleWord = member.role === 'collaborator' ? 'Collaborator' : 'Viewer';

      return [login, roleWord, member.hasWorkbenchAccess === false ? 'no Workbench access' : ''].filter(Boolean).join(' · ');
    },

    /** What one of Rancher's own roles does, '' for somebody without one. */
    rowDetail(member) {
      const role = stockRoleOf(member);
      const first = firstName(nameOf(member));

      if (!role) {
        return '';
      }

      return isMember(member) ? `${ role.label } also ${ role.also(first) } your workspace pods.` : `${ role.label } gives ${ first } no Workbench access, but ${ role.alone(first) } your workspace pods.`;
    },

    /** What a row does, the likeliest first: Rancher's own role goes from beside one of Workbench's, else a role is given. */
    rowActions(member) {
      const viewer = { id: 'viewer', label: 'Make viewer' };
      const collaborator = { id: 'collaborator', label: 'Make collaborator' };
      const role = stockRoleOf(member);

      if (isMember(member)) {
        return [...(role ? [{ id: 'remove-stock', label: 'Remove Rancher\'s role' }] : []), member.role === 'collaborator' ? viewer : collaborator];
      }

      return role?.kind === 'stock-readonly' ? [viewer, collaborator] : [collaborator, viewer];
    },

    rowSplitOptions(member) {
      const done = this.rowDone[member.userId];

      return [done ? { id: 'done', label: done } : this.rowActions(member)[0]];
    },

    rowSplitMenu(member) {
      const more = this.rowActions(member).slice(1);

      return [...more, ...(more.length ? [{ divider: true }] : []), { id: 'remove', label: 'Remove from your workspaces', danger: true }];
    },

    /**
     * Somebody's row as it is now, undefined once they have gone: a question about them says what ends with it, and the
     * sheet may have stood open since before that began.
     */
    async readAgain(member) {
      let timer = null;

      this.rowBusy = member.userId;
      try {
        const data = await Promise.race([listMembers(), new Promise((resolve) => {
          timer = setTimeout(resolve, ASK_READ_MS);
        })]);

        this.members = Array.isArray(data?.members) ? data.members : this.members;
      } catch { /* What was read last is what there is to say. */ } finally {
        clearTimeout(timer);
        this.rowBusy = '';
      }

      return this.members.find((m) => m.userId === member.userId);
    },

    async onRowAction(member, actionId) {
      if (actionId === 'done' || this.rowBusy) {
        return;
      }
      const name = nameOf(member);
      const first = firstName(name);

      if (actionId === 'remove-stock') {
        this.removeStockRoles(member);

        return;
      }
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
      // To somebody with only Rancher's own role it gives something, and ends nothing.
      if (actionId === 'viewer' && member.role !== 'collaborator') {
        await this.changeMemberRole(member, 'workbench-viewer');
        this.focusFirst(this.buttonOf(member), ['unread', 'button']);

        return;
      }
      if (actionId === 'viewer' || actionId === 'remove') {
        const now = await this.readAgain(member);

        if (now && (actionId === 'remove' || now.role === 'collaborator')) {
          this.askWhatEnds(now, actionId);
        } else {
          this.focusFirst(this.buttonOf(member), ['search', 'input']);
        }
      }
    },

    /** Before a collaborator becomes a viewer, and before anybody is removed: what of theirs ends with it. */
    askWhatEnds(member, actionId) {
      const name = nameOf(member);
      const first = firstName(name);
      const count = Number(member.activeConversations || 0);
      const stock = stockRoleOf(member);
      // The owner's checkouts are taken out of that agent's pod, which is a new pod then.
      const restarts = member.role === 'collaborator' ? ` ${ first }'s agent restarts if it is running, so anything it is doing elsewhere stops.` : '';

      if (actionId === 'viewer') {
        const ends = count > 0
          ? (count === 1
            ? `${ first }'s conversation in your workspaces ends, and ${ first } keeps the transcript.`
            : `${ first }'s ${ count } conversations in your workspaces end, and ${ first } keeps the transcripts.`)
          : `${ first } still sees your workspaces but can't work in them anymore.`;

        this.confirmDialog = {
          kind:         'viewer',
          member,
          title:        `Make ${ name } a viewer?`,
          message:      `${ ends }${ restarts }`,
          confirmLabel: 'Make viewer',
          danger:       false,
        };
      } else {
        const sees = count > 0
          ? (count === 1
            ? `${ first } stops seeing your workspaces within a minute, and ${ first }'s conversation in them ends. ${ first } keeps the transcript.`
            : `${ first } stops seeing your workspaces within a minute, and ${ first }'s ${ count } conversations in them end. ${ first } keeps the transcripts.`)
          : `${ first } stops seeing your workspaces within a minute.`;
        // Somebody with Rancher's role alone never saw them in Workbench: what they lose is what that role gave.
        const msg = isMember(member)
          ? `${ sees }${ stock ? ` ${ stock.label } goes too.` : '' }${ restarts }`
          : `This takes away ${ stock.label }, and with it ${ first }'s ${ stock.lost } your workspace pods.`;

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

    /** Not after all: back to the button that asked, which was off while the members were read. */
    cancelPendingDialog() {
      const { member } = this.confirmDialog;

      this.confirmDialog = null;
      this.focusFirst(this.buttonOf(member));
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

    /** Rancher's own roles go and nothing else: what they are in Workbench stays, so nobody is told. */
    async removeStockRoles(member) {
      await this.writeRow(member, 'Removed', async() => {
        for (const { bindingName } of member.stockRoles) {
          await deleteMemberBinding({ backingNamespace: this.backingNamespace, bindingName });
        }
        // With nobody named, dev-api reads the project again and writes no notice.
        await notifyMembers().catch(() => {});
      });
      this.focusFirst(this.buttonOf(member), ['unread', 'button']);
    },

    /** One change to a row's person, on that row's button: busy, then `done` for a moment. A refusal is said over the list. */
    async writeRow(member, done, write) {
      this.rowBusy = member.userId;
      this.addError = '';
      try {
        await write();
        this.rowDone = { ...this.rowDone, [member.userId]: done };
        await this.load();
        this.$emit('changed');
        setTimeout(() => {
          const { [member.userId]: _gone, ...rest } = this.rowDone;

          this.rowDone = rest;
        }, 1800);
      } catch (e) {
        this.addError = formatRancherError(e);
        // Part of it may be written by now, and the next press starts from what is there.
        await this.load();
      } finally {
        this.rowBusy = '';
      }
    },

    async changeMemberRole(member, roleTemplateName) {
      await this.writeRow(member, 'Changed', async() => {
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
            });
          }
        } else {
          await createMemberBinding({
            projectId:   this.projectId,
            userId:      member.userId,
            principalId: member.principalId,
            roleTemplateName,
          });
        }
        // Rancher's own role showed them no workspace, so these are new to them.
        await notifyMembers({ action: isMember(member) ? 'change' : 'add', userId: member.userId, roleTemplateName }).catch(() => {});
        if (roleTemplateName === 'workbench-viewer' && openShell(member)) {
          this.accessNotice = { member, message: `${ nameOf(member) } is a viewer now.${ openShell(member) }` };
        } else if (this.accessNotice?.member.userId === member.userId) {
          this.accessNotice = null;
        }
      });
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
        // Somebody who never saw the workspaces is not told that they were removed from them.
        await notifyMembers(isMember(member) ? { action: 'remove', userId: member.userId } : {}).catch(() => {});
        const name = nameOf(member);
        const count = Number(member.activeConversations || 0);
        const roleTemplateName = member.role === 'collaborator' ? 'workbench-collaborator' : 'workbench-viewer';

        const ended = count === 1 ? 'Their conversation in your workspaces ended.' : `Their ${ count } conversations in your workspaces ended.`;

        this.accessNotice = {
          member,
          roleTemplateName,
          message: `${ name } was removed.${ count > 0 ? ` ${ ended }` : '' }${ openShell(member) }`,
          // One of Rancher's own roles gave no access to Workbench, so this gives more than they had.
          action:  isMember(member) ? 'Add back' : 'Add back as viewer',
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
      if (!this.accessNotice || this.saving) {
        return;
      }
      const { member, roleTemplateName } = this.accessNotice;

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
        v-if="accessNotice"
        ref="removed"
        as="div"
        icon="icon-info"
        tone="muted"
        wrap
        :message="accessNotice.message"
        :action="accessNotice.action"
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
            :state="rowDetail(m) ? 'warn' : ''"
            :data-testid="`member-row-${ m.userId }`"
          >
            <template #title>
              {{ m.displayName || m.username || m.login || m.userId }}
            </template>
            <template #meta>
              <Stack gap="1">
                <UiText
                  size="sm"
                  tone="muted"
                >
                  {{ rowMeta(m) }}
                </UiText>
                <UiText
                  v-if="rowDetail(m)"
                  tone="muted"
                >
                  {{ rowDetail(m) }}
                </UiText>
              </Stack>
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
      @cancel="cancelPendingDialog"
    />
  </UiModal>
</template>
