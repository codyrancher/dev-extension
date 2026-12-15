<script>
// Settings → People (multi-user Phase 5, design.md §6.2, N1.1–N1.5): administrators see who uses Workbench, give
// access to people or one Rancher group, stop an agent or remove access (each with a required reason), and manage
// people who no longer have access. Hooks column is omitted until Hooks ships.
import {
  Box, Row, Section, Stack, UiActionSheet, UiDialog, UiDisclosure, UiDot, UiInput, UiNoticeRow, UiRowTable, UiSkeleton,
  UiSplitButton, UiStatusLine, UiText,
} from '../../ui';
import ask from '../ask';
import { NarrowMixin } from '../../design/narrow';
import {
  listPeople, stopPersonAgent, removePersonAccess, restorePersonAccess, removePersonData, clearAccessGroup, meNow,
} from '../../api';
import PersonSheet from './PersonSheet.vue';
import GiveAccessSheet from './GiveAccessSheet.vue';
import GroupAccessSheet from './GroupAccessSheet.vue';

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
  name: 'PeopleSection',

  components: {
    Box, Row, Section, Stack, UiActionSheet, UiDialog, UiDisclosure, UiDot, UiInput, UiNoticeRow, UiRowTable, UiSkeleton,
    UiSplitButton, UiStatusLine, UiText, PersonSheet, GiveAccessSheet, GroupAccessSheet,
  },

  mixins: [ask, NarrowMixin],

  props: {
    /** Optional initial data for previews/tests. */
    initialData: { type: Object, default: null },
  },

  data() {
    return {
      open:         true,
      loading:      !this.initialData,
      error:        '',
      people:       this.initialData?.people || [],
      group:        this.initialData?.group || null,
      search:       '',
      removedOpen:  false,
      selectedUser: null,
      giveOpen:     false,
      groupOpen:    false,
      sheetRow:     null,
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
        name:   String(p.name || p.displayName || p.username || p.userId || ''),
        handle: p.username ? `@${ p.username }` : '',
        summary: [
          p.removedBy ? `Removed by ${ p.removedBy }${ p.removedOn ? ` on ${ p.removedOn }` : '' }` : 'Access removed',
          `${ p.workspacesCount ?? 0 } workspace${ p.workspacesCount === 1 ? '' : 's' }`,
          `${ formatBytes(p.diskBytes) } kept`,
        ].join(' · '),
      }));
    },

    runningAgents() {
      return this.activePeople.filter((p) => p.agentState === 'running').length;
    },

    sectionMeta() {
      if (this.loading) {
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

    columns() {
      return this.narrow ? ['minmax(0, 1fr)'] : ['minmax(0, 3fr)', '120px', '96px', '108px', '84px', '104px', 'auto'];
    },

    /** Hooks column is omitted until Hooks ships (phase5-plan-design.md §1.4). */
    head() {
      return this.narrow ? [] : ['Person', 'Agent', 'Workspaces', 'Cost, 30 days', 'Disk', 'Last active', ''];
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
      this.loading = true;
      this.error = '';
      try {
        const res = await listPeople();

        this.people = Array.isArray(res?.people) ? res.people : [];
        this.group = res?.group || null;
        if (this.selectedUser) {
          this.selectedUser = this.people.find((p) => p.userId === this.selectedUser.userId) || null;
        }
      } catch {
        this.error = 'Could not read who uses Workbench.';
      } finally {
        this.loading = false;
      }
    },

    buildRow(p) {
      const name = String(p.name || p.displayName || p.username || p.userId || '');
      const isMe = Boolean(this.myUserId && (p.userId === this.myUserId || p.username === this.myUserId));
      const isAdmin = Boolean(p.admin || p.access === 'admin');
      const isGroupOnly = p.access === 'group';
      const metaParts = [
        p.username ? `@${ p.username }` : '',
        isMe ? 'you' : '',
        isAdmin ? 'administrator' : '',
        isGroupOnly && p.groupName ? `through ${ p.groupName }` : '',
      ].filter(Boolean);
      const stateMap = {
        running:      { label: 'Running', tone: 'done', pulse: false },
        stopped:      { label: 'Stopped', tone: 'muted', pulse: false },
        starting:     { label: 'Starting', tone: 'working', pulse: true },
        'setting-up': { label: 'Setting up', tone: 'working', pulse: true },
        failing:      { label: 'Failing', tone: 'error', pulse: false },
        never:        { label: 'Never started', tone: 'muted', pulse: false },
      };
      const st = stateMap[p.agentState] || stateMap.stopped;
      const menu = [];

      if (p.agentState === 'running' && !isMe) {
        menu.push({ id: 'stop-agent', label: 'Stop their agent…' });
      }
      if (!isAdmin && !isGroupOnly && !isMe && p.agentState !== 'setting-up') {
        if (menu.length) {
          menu.push({ id: 'div', divider: true });
        }
        menu.push({ id: 'remove-access', label: 'Remove access…', danger: true });
      }

      return {
        key:        String(p.userId || p.username || name),
        person:     p,
        name,
        isMe,
        meta:       metaParts.join(' · '),
        agentLabel: st.label,
        agentTone:  st.tone,
        agentPulse: st.pulse,
        workspaces: p.agentState === 'setting-up' ? 'n/a' : String(p.workspacesCount ?? 0),
        cost:       p.agentState === 'setting-up' || p.cost30d === null || p.cost30d === undefined ? 'n/a' : `$${ Number(p.cost30d).toFixed(2) }`,
        disk:       p.agentState === 'setting-up' || p.diskBytes === null || p.diskBytes === undefined ? 'n/a' : formatBytes(p.diskBytes),
        lastActive: p.agentState === 'setting-up' ? 'n/a' : (p.lastActive || 'n/a'),
        setupError: p.setupError || '',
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

    pickRow(row, id) {
      this.sheetRow = null;
      if (id === 'open') {
        this.openPerson(row);
      } else if (id === 'stop-agent') {
        this.askStopAgent(row.person);
      } else if (id === 'remove-access') {
        this.askRemoveAccess(row.person);
      }
    },

    async pickRemoved(row, id) {
      if (id === 'restore') {
        this.busyId = row.key;
        try {
          await restorePersonAccess(row.person.userId);
          await this.load();
        } finally {
          this.busyId = '';
        }
      } else if (id === 'remove-data') {
        this.askRemoveData(row.person);
      }
    },

    async askStopAgent(person) {
      const name = String(person.name || person.username || person.userId);
      const first = name.split(/\s+/)[0] || name;

      try {
        const res = await this.askText({
          title:        `Stop ${ name }'s agent?`,
          message:      `${ first }'s conversations stop and are kept; they wake when ${ first } opens them. ${ first } sees that you stopped it, and why.`,
          input:        true,
          inputLabel:   'Why',
          placeholder:  `${ first } sees this`,
          confirmLabel: 'Stop it',
          work:         (reason) => stopPersonAgent(person.userId, reason),
        });

        if (res !== null) {
          await this.load();
        }
      } catch (e) {
        this.error = `Could not stop ${ first }'s agent: ${ e?.message || e }.`;
      }
    },

    async askRemoveAccess(person) {
      const name = String(person.name || person.username || person.userId);
      const first = name.split(/\s+/)[0] || name;

      try {
        const res = await this.askText({
          title:        `Remove ${ name }'s access?`,
          message:      `${ first }'s agent stops and ${ first } can no longer open Workbench. ${ first }'s workspaces, conversations and notes are kept.`,
          input:        true,
          inputLabel:   'Why',
          placeholder:  `${ first } sees this`,
          confirmLabel: 'Remove access',
          danger:       true,
          work:         (reason) => removePersonAccess(person.userId, reason),
        });

        if (res !== null) {
          await this.load();
        }
      } catch (e) {
        this.error = `Could not remove ${ first }'s access: ${ e?.message || e }.`;
      }
    },

    async askRemoveData(person) {
      const name = String(person.name || person.username || person.userId);
      const ws = person.workspacesCount ?? 0;
      const conv = person.conversationsCount ?? 0;
      const notes = person.notesCount ?? 0;

      try {
        const res = await this.askText({
          title:        `Remove everything ${ name } kept here?`,
          message:      `${ ws } workspaces, ${ conv } conversations and ${ notes } notes, ${ formatBytes(person.diskBytes) }. This can't be undone.`,
          input:        true,
          inputLabel:   'Why',
          placeholder:  'Kept with the record',
          confirmLabel: 'Remove',
          danger:       true,
          work:         (reason) => removePersonData(person.userId, reason),
        });

        if (res !== null) {
          await this.load();
        }
      } catch (e) {
        this.error = `Could not remove ${ name }'s data: ${ e?.message || e }.`;
      }
    },

    async askStopGroup() {
      const groupName = this.group?.name || 'this group';
      const groupOnlyCount = this.activePeople.filter((p) => p.access === 'group').length;

      try {
        const ok = await this.askQuestion({
          title:        `Stop using ${ groupName }?`,
          message:      `The ${ groupOnlyCount } ${ groupOnlyCount === 1 ? 'person who has' : 'people who have' } access only through it lose it. Their workspaces, conversations and notes are kept.`,
          confirmLabel: 'Stop using it',
          danger:       true,
          work:         () => clearAccessGroup(),
        });

        if (ok) {
          await this.load();
        }
      } catch (e) {
        this.error = `Could not stop using ${ groupName }: ${ e?.message || e }.`;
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
        v-if="error"
        as="div"
        tone="muted"
        :message="error"
        action-label="Try again"
        data-testid="people-error"
        @action="load"
      />

      <UiRowTable
        v-else-if="loading"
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

      <template v-else>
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
              v-if="col === 0"
              gap="1"
              fill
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
              <UiStatusLine
                v-if="row.setupError"
                state="error"
              >
                Could not set up {{ row.name }}: {{ row.setupError }}.
              </UiStatusLine>
              <Row
                v-if="narrow"
                gap="2"
                align="center"
                justify="between"
              >
                <Row
                  gap="1"
                  align="center"
                  wrap
                >
                  <UiDot
                    :tone="row.agentTone"
                    :pulse="row.agentPulse"
                    size="sm"
                  />
                  <UiText
                    size="xs"
                    tone="muted"
                  >
                    {{ row.agentLabel }} · {{ row.workspaces }} workspaces · {{ row.cost }} · {{ row.disk }} · {{ row.lastActive }}
                  </UiText>
                </Row>
                <UiSplitButton
                  variant="secondary"
                  small
                  fit
                  more-sheet
                  :options="[{ id: 'open', label: 'Open' }]"
                  value="open"
                  :menu="row.menu"
                  :label="`Open ${ row.name }`"
                  :more-label="`More for ${ row.name }`"
                  :testid="`people-row-action-${ row.key }`"
                  @pick="(id) => pickRow(row, id)"
                  @more="sheetRow = row"
                >
                  Open
                </UiSplitButton>
              </Row>
            </Stack>

            <Row
              v-else-if="col === 1"
              gap="2"
              align="center"
            >
              <UiDot
                :tone="row.agentTone"
                :pulse="row.agentPulse"
                size="sm"
              />
              <UiText>{{ row.agentLabel }}</UiText>
            </Row>

            <UiText
              v-else-if="col === 2"
              tabular
            >
              {{ row.workspaces }}
            </UiText>

            <UiText
              v-else-if="col === 3"
              tabular
            >
              {{ row.cost }}
            </UiText>

            <UiText
              v-else-if="col === 4"
              tabular
            >
              {{ row.disk }}
            </UiText>

            <UiText
              v-else-if="col === 5"
              tone="muted"
            >
              {{ row.lastActive }}
            </UiText>

            <UiSplitButton
              v-else
              variant="secondary"
              small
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
                v-else-if="col === 1"
                size="sm"
                tone="muted"
              >
                {{ row.summary }}
              </UiText>
              <UiSplitButton
                v-else
                variant="secondary"
                small
                :options="[{ id: 'restore', label: 'Give access again' }]"
                value="restore"
                :menu="[{ id: 'remove-data', label: 'Remove their data…', danger: true }]"
                :label="`Give ${ row.name } access again`"
                :busy="busyId === row.key"
                :testid="`people-removed-action-${ row.key }`"
                @pick="(id) => pickRemoved(row, id)"
              >
                Give access again
              </UiSplitButton>
            </template>
          </UiRowTable>
        </UiDisclosure>
      </template>
    </Stack>

    <PersonSheet
      v-if="selectedUser"
      :person="selectedUser"
      :is-me="Boolean(myUserId && (selectedUser.userId === myUserId || selectedUser.username === myUserId))"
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

    <UiActionSheet
      v-if="narrow && sheetRow"
      :title="sheetRow.name"
      :items="sheetRow.menu"
      @pick="(id) => pickRow(sheetRow, id)"
      @close="sheetRow = null"
    />

    <UiDialog
      v-if="asking"
      v-bind="asking.question"
      @confirm="(t) => asking.answer(true, t)"
      @cancel="asking.answer(false)"
    />
  </Section>
</template>
