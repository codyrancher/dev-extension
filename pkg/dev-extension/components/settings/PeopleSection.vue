<script>
// Settings → People (multi-user Phase 5, design.md §6.2, N1.1–N1.5): administrators see who uses Workbench, give
// access to people or one Rancher group, stop an agent or remove access (each with a required reason), and manage
// people who no longer have access. Hooks column is omitted until Hooks ships.
import {
  Box, Row, Section, Stack, UiDialog, UiDisclosure, UiDot, UiInput, UiNoticeRow, UiRowTable, UiSkeleton,
  UiSplitButton, UiText,
} from '../../ui';
import ask from '../ask';
import { NarrowMixin } from '../../design/narrow';
import {
  listPeople, stopPersonAgent, removePersonAccess, restorePersonAccess, removePersonData, clearAccessGroup, meNow,
} from '../../api';
import { agoWords } from '../../time-format.mjs';
import {
  SHARING_LOST, askThen, personAgent, personCanLoseAccess, personIsAdmin, personName, removeAccessQuestion, stopAgentQuestion, workspacesCount,
} from './person-access.mjs';
import PersonSheet from './PersonSheet.vue';
import GiveAccessSheet from './GiveAccessSheet.vue';
import GroupAccessSheet from './GroupAccessSheet.vue';

export default {
  name: 'PeopleSection',

  components: {
    Box, Row, Section, Stack, UiDialog, UiDisclosure, UiDot, UiInput, UiNoticeRow, UiRowTable, UiSkeleton,
    UiSplitButton, UiText, PersonSheet, GiveAccessSheet, GroupAccessSheet,
  },

  mixins: [ask, askThen, NarrowMixin],

  props: {
    /** Optional initial data for previews/tests. */
    initialData: { type: Object, default: null },
  },

  data() {
    return {
      open:         true,
      loading:      !this.initialData,
      /** The last read of the people failed; whoever was read before it stays on screen. */
      unread:       false,
      /** What a press could not do. */
      error:        '',
      people:       this.initialData?.people || [],
      group:        this.initialData?.group || null,
      search:       '',
      removedOpen:  false,
      selectedUser: null,
      giveOpen:     false,
      groupOpen:    false,
      busyId:       '',
    };
  },

  computed: {
    myUserId() {
      return String(meNow.record?.userId || meNow.record?.owner || '');
    },

    activePeople() {
      return this.people.filter((p) => p && p.state !== 'removed');
    },

    removedPeople() {
      return this.people.filter((p) => p && p.state === 'removed');
    },

    filteredActive() {
      const q = this.search.trim().toLowerCase();
      const rows = this.activePeople.filter((p) => !q ||
        String(p.name || p.displayName || '').toLowerCase().includes(q) ||
        String(p.username || '').toLowerCase().includes(q));

      return rows.map((p) => this.buildRow(p));
    },

    removedRows() {
      return this.removedPeople.map((p) => ({
        key:    String(p.userId || p.username || ''),
        person: p,
        name:   personName(p),
        handle: p.username ? `@${ p.username }` : '',
        summary: `${ p.removedBy ? `Removed by ${ p.removedBy } ${ agoWords(p.removedOn) }`.trim() : 'Access removed' } · ${ workspacesCount(p) }`,
      }));
    },

    runningAgents() {
      return this.activePeople.filter((p) => p.agentState === 'running').length;
    },

    sectionMeta() {
      if (this.loading || !this.people.length) {
        return '';
      }
      const n = this.activePeople.length;
      const peoplePart = n === 1 ? '1 person uses Workbench' : `${ n } people use Workbench`;
      const groupPart = this.group?.name ? `, and anyone in ${ this.group.name }` : '';
      const agentsPart = `${ this.runningAgents } ${ this.runningAgents === 1 ? 'agent' : 'agents' } running`;

      return `${ peoplePart }${ groupPart } · ${ agentsPart }`;
    },

    headerMenu() {
      if (this.group?.name) {
        return [
          { id: 'change-group', label: 'Change the group' },
          { id: 'stop-group', label: 'Stop using the group…', danger: true },
        ];
      }

      return [{ id: 'give-group', label: 'Give a group access' }];
    },

    /** On a phone each row is one cell, with everything in it one under the other. */
    columns() {
      return this.narrow ? ['minmax(0, 1fr)'] : ['minmax(0, 3fr)', '140px', '110px', 'auto'];
    },

    head() {
      return this.narrow ? [] : ['Person', 'Agent', 'Workspaces', ''];
    },

    removedColumns() {
      return this.narrow ? ['minmax(0, 1fr)'] : ['minmax(0, 2fr)', 'minmax(0, 4fr)', 'auto'];
    },

    placeholders() {
      return [1, 2, 3, 4].map((n) => ({ key: `people-skel-${ n }` }));
    },

    existingIds() {
      return this.activePeople.map((p) => String(p.userId || '')).filter(Boolean);
    },
  },

  mounted() {
    if (!this.initialData) {
      this.load();
    }
  },

  methods: {
    async load() {
      this.loading = !this.people.length;
      this.unread = false;
      try {
        const res = await listPeople();

        this.people = Array.isArray(res?.people) ? res.people : [];
        this.group = res?.group || null;
        if (this.selectedUser) {
          this.selectedUser = this.people.find((p) => p.userId === this.selectedUser.userId) || null;
        }
      } catch {
        this.unread = true;
      } finally {
        this.loading = false;
      }
    },

    workspacesCount,

    isMe(p) {
      return Boolean(this.myUserId && (p.userId === this.myUserId || p.username === this.myUserId));
    },

    buildRow(p) {
      const isMe = this.isMe(p);
      const menu = [];

      if (p.agentState === 'running' && !isMe) {
        menu.push({ id: 'stop-agent', label: 'Stop their agent…' });
      }
      if (personCanLoseAccess(p, isMe)) {
        if (menu.length) {
          menu.push({ id: 'div', divider: true });
        }
        menu.push({ id: 'remove-access', label: 'Remove access…', danger: true });
      }

      return {
        key:    String(p.userId || p.username || ''),
        person: p,
        name:   personName(p),
        meta:   [
          p.username ? `@${ p.username }` : '',
          isMe ? 'you' : '',
          personIsAdmin(p) ? 'administrator' : '',
          p.access === 'group' && p.groupName ? `through ${ p.groupName }` : '',
        ].filter(Boolean).join(' · '),
        agent:      personAgent(p),
        workspaces: p.workspacesCount ?? 0,
        menu,
      };
    },

    openPerson(row) {
      this.selectedUser = row.person;
    },

    pickHeader(id) {
      if (id === 'give') {
        this.giveOpen = true;
      } else if (id === 'give-group' || id === 'change-group') {
        this.groupOpen = true;
      } else if (id === 'stop-group') {
        this.askStopGroup();
      }
    },

    async pickRow({ person }, id) {
      if (id === 'open') {
        this.selectedUser = person;
      } else if (await this.askThen(id === 'stop-agent' ? stopAgentQuestion(person, stopPersonAgent) : removeAccessQuestion(person, removePersonAccess))) {
        await this.load();
      }
    },

    async pickRemoved(row, id) {
      if (id === 'remove-data') {
        await this.askRemoveData(row.person);

        return;
      }
      this.busyId = row.key;
      this.error = '';
      try {
        await restorePersonAccess(row.person.userId);
        await this.load();
      } catch (e) {
        this.error = `Could not give ${ row.name } access again: ${ e?.message || e }.`;
      } finally {
        this.busyId = '';
      }
    },

    async askRemoveData(person) {
      const name = personName(person);

      if (await this.askThen({
        title:        `Remove everything ${ name } kept here?`,
        message:      `${ workspacesCount(person) }, and every conversation, note and setting they kept. This can't be undone.`,
        input:        true,
        inputLabel:   'Why',
        placeholder:  'Kept with the record',
        confirmLabel: 'Remove',
        danger:       true,
        failed:       (e) => `Could not remove ${ name }'s data: ${ e?.message || e }.`,
        work:         (reason) => removePersonData(person.userId, reason),
      })) {
        await this.load();
      }
    },

    async askStopGroup() {
      const groupName = this.group?.name || 'this group';
      const groupOnlyCount = this.activePeople.filter((p) => p.access === 'group').length;

      if (await this.askThen({
        title:        `Stop using ${ groupName }?`,
        message:      `The ${ groupOnlyCount } ${ groupOnlyCount === 1 ? 'person who has access only through it loses it, and their agent' : 'people who have access only through it lose it, and their agents' } and workspaces stop. The workspaces, conversations and notes are kept. ${ SHARING_LOST }.`,
        confirmLabel: 'Stop using it',
        danger:       true,
        failed:       (e) => `Could not stop using ${ groupName }: ${ e?.message || e }.`,
        work:         () => clearAccessGroup(),
      })) {
        await this.load();
      }
    },
  },
};
</script>

<template>
  <Section
    id="people"
    v-model:open="open"
    boxed
    collapsible
    title="People"
    icon="icon-user"
    :meta="sectionMeta"
    phone-actions="foot"
    data-testid="settings-people"
    head-testid="settings-people-toggle"
  >
    <template #actions>
      <UiSplitButton
        variant="secondary"
        :options="[{ id: 'give', label: 'Give access' }]"
        value="give"
        :menu="headerMenu"
        label="Give access"
        more-label="Group access options"
        :block="narrow"
        testid="people-give-access"
        @pick="pickHeader"
      >
        Give access
      </UiSplitButton>
    </template>

    <Stack gap="4">
      <UiNoticeRow
        v-if="unread || error"
        as="div"
        tone="muted"
        :message="error || 'Could not read who uses Workbench.'"
        :action="error ? '' : 'Try again'"
        data-testid="people-error"
        @action="load"
      />

      <UiRowTable
        v-if="loading"
        :columns="columns"
        :head="head"
        :rows="placeholders"
        label="People, loading"
        data-testid="people-loading"
      >
        <template #cell="{ col }">
          <UiSkeleton
            v-if="col === 0"
            width="60%"
          />
          <UiSkeleton
            v-else
            size="meta"
            width="64px"
          />
        </template>
      </UiRowTable>

      <template v-else-if="people.length">
        <Box
          v-if="activePeople.length > 10"
          max-width="360px"
        >
          <UiInput
            v-model="search"
            type="search"
            icon="icon-search"
            clearable
            placeholder="Find a person"
            aria-label="Find a person"
            data-testid="people-search"
          />
        </Box>

        <UiRowTable
          :columns="columns"
          :head="head"
          :rows="filteredActive"
          label="People with Workbench access"
          press
          data-testid="people-table"
          @press="openPerson"
        >
          <template #cell="{ row, col }">
            <Stack
              gap="3"
              :fill="narrow"
            >
              <Stack
                v-if="col === 0"
                gap="1"
              >
                <UiText weight="medium">
                  {{ row.name }}
                </UiText>
                <UiText
                  v-if="row.meta"
                  size="xs"
                  tone="muted"
                >
                  {{ row.meta }}
                </UiText>
              </Stack>
              <Row
                v-if="narrow || col === 1"
                gap="2"
                align="center"
              >
                <UiDot
                  :tone="row.agent.tone"
                  :pulse="!!row.agent.pulse"
                  size="sm"
                />
                <UiText>{{ narrow ? `${ row.agent.label } · ${ workspacesCount(row.person) }` : row.agent.label }}</UiText>
              </Row>
              <UiText
                v-if="col === 2"
                tabular
              >
                {{ row.workspaces }}
              </UiText>
              <UiSplitButton
                v-if="narrow || col === 3"
                variant="secondary"
                small
                :block="narrow"
                :options="[{ id: 'open', label: 'Open' }]"
                value="open"
                :menu="row.menu"
                :label="`Open ${ row.name }`"
                :more-label="`More for ${ row.name }`"
                :testid="`people-row-action-${ row.key }`"
                @pick="(id) => pickRow(row, id)"
              >
                Open
              </UiSplitButton>
            </Stack>
          </template>
        </UiRowTable>

        <UiNoticeRow
          v-if="activePeople.length <= 1"
          as="div"
          tone="muted"
          quiet-message
          wrap
          message="Only you use Workbench here. Give access to someone to share this Rancher."
          data-testid="people-only-you"
        />

        <UiDisclosure
          v-if="removedRows.length"
          v-model:open="removedOpen"
          row
          data-testid="people-removed-disclosure"
        >
          <template #summary>
            <UiText
              size="sm"
              tone="muted"
            >
              No longer have access ({{ removedRows.length }})
            </UiText>
          </template>
          <UiRowTable
            :columns="removedColumns"
            :rows="removedRows"
            label="People who no longer have access"
            data-testid="people-removed-table"
          >
            <template #cell="{ row, col }">
              <Stack
                gap="3"
                :fill="narrow"
              >
                <Stack
                  v-if="col === 0"
                  gap="1"
                >
                  <UiText weight="medium">
                    {{ row.name }}
                  </UiText>
                  <UiText
                    v-if="row.handle"
                    size="xs"
                    tone="muted"
                  >
                    {{ row.handle }}
                  </UiText>
                </Stack>
                <UiText
                  v-if="narrow || col === 1"
                  size="sm"
                  tone="muted"
                >
                  {{ row.summary }}
                </UiText>
                <UiSplitButton
                  v-if="narrow || col === 2"
                  variant="secondary"
                  small
                  :block="narrow"
                  :options="[{ id: 'restore', label: 'Give access again' }]"
                  value="restore"
                  :menu="[{ id: 'remove-data', label: 'Remove their data…', danger: true }]"
                  :label="`Give ${ row.name } access again`"
                  :more-label="`More for ${ row.name }`"
                  :busy="busyId === row.key"
                  :testid="`people-removed-action-${ row.key }`"
                  @pick="(id) => pickRemoved(row, id)"
                >
                  Give access again
                </UiSplitButton>
              </Stack>
            </template>
          </UiRowTable>
        </UiDisclosure>
      </template>
    </Stack>

    <PersonSheet
      v-if="selectedUser"
      :person="selectedUser"
      :is-me="isMe(selectedUser)"
      @close="selectedUser = null"
      @changed="load"
    />

    <GiveAccessSheet
      v-if="giveOpen"
      :existing-ids="existingIds"
      @close="giveOpen = false"
      @given="load"
    />

    <GroupAccessSheet
      v-if="groupOpen"
      :current-group="group?.name || ''"
      @close="groupOpen = false"
      @saved="load"
    />

    <UiDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="(t) => asking.answer(true, t)"
      @cancel="asking.answer(false)"
    />
  </Section>
</template>
