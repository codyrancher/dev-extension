<script>
// The skills the agents run on: read here and edited here. A save reaches every running
// workspace at once and, when asked, the repository the skills are kept in. See skills.ts.
//
// A skill is a directory, not a file. A third of them carry something beside the prose - a
// `share.sh`, an `a11y-probe.mjs`, a manifest - that the SKILL.md tells the agent to run, and
// editing the prose while the script it names stays as it was is editing half the skill. So the
// editor is a file picker over the skill's directory, and every file in it saves and commits the
// same way.
//
// The list is the same row and the same hover card the navigation uses (NavRow, HoverCard), so
// a list of skills reads like a list of workspaces rather than like a different product.
//
// There is no agent on this page. Asking an agent to improve a skill used to be a panel at the
// bottom with a conversation picker of its own, which is a second way to start a conversation on
// a page whose subject is a file - and the product already has one that is always to hand.
import {
  Box, Stack, Row, SplitLayout, PageHeader, UiLoading, UiBanner, UiDialog, UiInput, UiField, UiSplitButton, UiTextarea, UiText, UiDot, UiBadge, UiChip, UiEmptyState
} from '../ui';
import { skillsRowReason, skillsRowSource } from '../skills-row.mjs';
import NavRow from '../components/NavRow.vue';
import NavHead from '../components/NavHead.vue';
import HoverCard from '../components/HoverCard.vue';
import hoverCard from '../components/hover-card';
import ask from '../components/ask';
import {
  listSkills, readSkill, saveSkill, resetSkill, seedRolledOut
} from '../skills';
import { installState } from '../install-state';
import { meNow, readMe } from '../api';

/** What the save button says for two seconds once each of its actions is done. */
const DONE = { commit: 'Saved and committed', save: 'Saved', reset: 'Back to shipped' };

/** The prose, which every skill has and which is what the page opens on. */
const PROSE = 'SKILL.md';

/** How a rollout went, in a clause: dev-api prepares the workspaces, and a save waits to say so. */
function spread(outcome) {
  if (!outcome) {
    return 'every running workspace is still being updated';
  }
  const n = outcome.done.length;
  const failed = outcome.failed.length ? `, ${ outcome.failed.length } could not be (${ outcome.failed.map((f) => f.name).join(', ') })` : '';

  return `${ n } workspace${ n === 1 ? '' : 's' } updated${ failed }`;
}

export default {
  name: 'DevSkills',

  components: {
    Box, Stack, Row, SplitLayout, PageHeader, UiLoading, UiBanner, UiDialog, UiInput, UiField, UiSplitButton, UiTextarea, UiText, UiDot, UiBadge, UiChip, UiEmptyState, NavRow, NavHead, HoverCard
  },

  mixins: [hoverCard, ask],

  async fetch() {
    await this.load();
  },

  data() {
    return {
      skills:        [],
      version:       '',
      filter:        '',
      selected:      '',
      skill:         null,
      /** Which file of the skill is open, by path. Always a file the skill has. */
      path:          PROSE,
      draft:         '',
      loadingSkill:  false,
      busy:          '',
      error:         '',
      origin:        '',
      notice:        '',
      /** Which button just finished (`save`, `commit`, `reset`): it says so on itself for two seconds. */
      doneWhat:      '',
      commitMessage: '',
      DONE,
      install:       installState,
      me:            meNow,
    };
  },

  computed: {
    shown() {
      const f = this.filter.trim().toLowerCase();

      return f ? this.skills.filter((s) => s.name.includes(f) || s.description.toLowerCase().includes(f)) : this.skills;
    },

    /** Every file of the open skill, its prose first. */
    files() {
      if (!this.skill) {
        return [];
      }

      return [
        {
          path: PROSE, content: this.skill.content, baked: this.skill.baked, overridden: this.skill.overridden,
        },
        ...(this.skill.files || []),
      ];
    },

    /** The file being edited. */
    file() {
      return this.files.find((f) => f.path === this.path) || this.files[0] || null;
    },

    dirty() {
      return !!this.file && this.draft !== this.file.content;
    },

    /** What else can be done to the open file, in the caret of Save and commit. */
    more() {
      return [
        {
          id: 'save', label: 'Save to all workspaces', icon: 'icon-checkmark', disabled: !this.dirty
        },
        ...(this.file?.overridden ? [{ divider: true }, {
          id: 'reset', label: 'Back to shipped', icon: 'icon-history', danger: true
        }] : []),
      ];
    },

    /** Cluster skill editing is for administrators and workbench-defaults-editor (F30.1, F40.4). */
    canEdit() {
      return this.install.admin === true || this.me.record?.canEditDefaults === true || this.me.record?.defaultsEditor === true;
    },

    /** How many are edited here, counting a skill once however many of its files differ. */
    edited() {
      return this.skills.filter((s) => s.overridden).length;
    },
  },

  watch: {
    '$route.query.skill': {
      immediate: true,
      handler(name) {
        if (name && name !== this.selected) {
          this.open(name);
        }
      },
    },
  },

  methods: {
    async load() {
      try {
        const [{ skills, version, repo, source }] = await Promise.all([listSkills(), readMe().catch(() => null)]);

        this.skills = skills;
        this.version = version;
        // Where they come from (onboarding P4): the repository and "The default for Dev" or "Chosen on this Rancher".
        this.origin = repo ? `${ repo } · ${ skillsRowSource(source) }` : '';
      } catch (e) {
        // Never the setting's name: the row's own sentence, and Settings → Skills to choose one (design 7.1).
        this.error = skillsRowReason({ status: e?.status, message: e?.message || String(e) });
      }
      if (!this.selected && this.skills.length && !this.$route.query.skill) {
        this.open(this.skills[0].name);
      }
    },

    async open(name) {
      if (this.dirty && !await this.askQuestion({
        title: 'Drop the unsaved change to this file?', confirmLabel: 'Drop it', danger: true
      })) {
        return;
      }
      this.selected = name;
      this.loadingSkill = true;
      this.error = '';
      this.notice = '';
      try {
        const skill = await readSkill(name);

        // Another was opened meanwhile. What is on screen is what Save writes, under the selected name.
        if (this.selected !== name) {
          return;
        }
        this.skill = skill;
        this.show(PROSE, true);
        if (this.$route.query.skill !== name) {
          this.$router.replace({ query: { ...this.$route.query, skill: name } }).catch(() => {});
        }
      } catch (e) {
        if (this.selected === name) {
          this.skill = null;
          this.error = e?.message || String(e);
        }
      } finally {
        if (this.selected === name) {
          this.loadingSkill = false;
        }
      }
    },

    /** The open skill again, after a write; nothing once another is open. */
    async reread(name) {
      const skill = await readSkill(name);

      if (this.selected === name) {
        this.skill = skill;
      }
    },

    /**
     * Open one file of the skill. The draft follows it; an unsaved one is asked about first.
     *
     * `force` is for arriving at a skill rather than moving within one: the question was asked
     * when the skill was opened, and asking it again - against a draft that belongs to a file
     * of the skill being left - is asking about something that is no longer on screen.
     */
    async show(path, force = false) {
      // `&&` short-circuits before the await, so the forced call from `open` still runs
      // through to the end synchronously, as it did when the question was a blocking one.
      if (!force && path !== this.path && this.dirty && !await this.askQuestion({
        title: 'Drop the unsaved change to this file?', confirmLabel: 'Drop it', danger: true
      })) {
        return;
      }
      this.path = path;
      const file = this.files.find((f) => f.path === path) || this.files[0];

      this.draft = file?.content || '';
      this.commitMessage = `Skill ${ this.selected }: `;
    },

    /** What a row's card says: the whole description, and what the skill carries. */
    showSkill(skill, event) {
      const lines = [skill.description].filter(Boolean);

      if (skill.files) {
        lines.push(`${ skill.files } file${ skill.files === 1 ? '' : 's' } beside SKILL.md`);
      }
      if (skill.overridden) {
        lines.push('Edited here; differs from what shipped.');
      }
      this.openCard(skill, event, { title: skill.name, lines, links: [] });
    },

    async run(what, action) {
      if (this.busy) {
        return;
      }
      this.busy = what;
      this.error = '';
      this.notice = '';
      this.doneWhat = '';
      try {
        await action();
        this.doneWhat = what;
        setTimeout(() => {
          if (this.doneWhat === what) {
            this.doneWhat = '';
          }
        }, 2000);
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.busy = '';
      }
    },

    /** Save the open file for every workspace; the commit to the repository when asked. */
    save(commit) {
      return this.run(commit ? 'commit' : 'save', async() => {
        const { path, selected } = this;
        const result = await saveSkill(selected, this.draft, commit, this.commitMessage.trim(), path);

        await this.reread(selected);
        this.version = result.version;
        await this.load();
        const outcome = await seedRolledOut(result.version, (note) => {
          this.notice = note;
        });
        const committed = result.commit ? (result.commit.committed ? `committed (${ result.commit.url })` : 'already in the repository') : 'not committed';

        this.notice = `Saved ${ path }: ${ spread(outcome) }; ${ committed }.`;
      });
    },

    pick(id) {
      return id === 'reset' ? this.reset() : this.save(id === 'commit');
    },

    async reset() {
      if (!await this.askQuestion({
        title: `Drop the edit and go back to the shipped ${ this.path }?`, confirmLabel: 'Back to shipped', danger: true
      })) {
        return;
      }

      return this.run('reset', async() => {
        const { path, selected } = this;
        const { version } = await resetSkill(selected, path);

        await this.reread(selected);
        if (this.selected === selected) {
          this.show(path, true);
        }
        await this.load();
        const outcome = await seedRolledOut(version, (note) => {
          this.notice = note;
        });

        this.notice = `${ path } is back to what shipped: ${ spread(outcome) }.`;
      });
    },
  },
};
</script>

<template>
  <UiLoading v-if="$fetchState.pending" />
  <Box
    v-else
    inset
    fill
  >
    <Stack
      gap="3"
      fill
    >
      <UiBanner
        v-if="error"
        color="error"
        :label="error"
      />
      <UiText
        v-if="origin"
        size="sm"
        tone="muted"
        data-testid="skills-origin"
      >
        {{ origin }}
      </UiText>
      <!-- What the save reached, in place under its buttons' header rather than as a banner: the button says it is done. -->
      <UiText
        v-if="notice"
        size="sm"
        tone="muted"
        role="status"
      >
        {{ notice }}
      </UiText>
      <SplitLayout
        side-width="280px"
        gap="5"
        fill
      >
        <template #side>
          <Stack
            gap="2"
            fill
          >
            <NavHead
              label="Skills"
              icon="icon-file"
            />
            <Stack gap="1">
              <UiInput
                v-model="filter"
                placeholder="Filter skills"
                icon="icon-search"
                clearable
              />
              <UiText
                as="p"
                size="xs"
                tone="muted"
              >
                {{ shown.length }} of {{ skills.length }}<template v-if="edited"> · {{ edited }} edited here</template>
              </UiText>
            </Stack>

            <Box
              fill
              scroll="y"
            >
              <Stack gap="1">
                <NavRow
                  v-for="s in shown"
                  :key="s.name"
                  tag="button"
                  tall
                  :current="s.name === selected"
                  @click="open(s.name)"
                  @mouseenter="showSkill(s, $event)"
                  @mouseleave="hideCard"
                >
                  <template #glyph>
                    <UiDot
                      size="sm"
                      :tone="s.overridden ? 'attention' : 'muted'"
                    />
                  </template>
                  <template #name>
                    {{ s.name }}
                  </template>
                  <template #detail>
                    <UiText
                      size="xs"
                      tone="muted"
                      truncate
                    >
                      {{ s.description }}
                    </UiText>
                    <UiBadge
                      v-if="s.files"
                      size="xs"
                      tone="muted"
                      :title="`${ s.files } file${ s.files === 1 ? '' : 's' } beside SKILL.md`"
                    >
                      +{{ s.files }}
                    </UiBadge>
                  </template>
                </NavRow>
                <UiText
                  v-if="!shown.length"
                  as="p"
                  size="xs"
                  tone="muted"
                >
                  Nothing matches that.
                </UiText>
              </Stack>
            </Box>
          </Stack>
        </template>

        <Stack
          v-if="skill"
          gap="3"
          fill
        >
          <PageHeader :title="skill.name">
            <template #lede>
              <Row gap="2">
                <UiText
                  size="sm"
                  tone="muted"
                >
                  {{ file && file.overridden ? 'Edited here - every workspace has this version.' : 'As shipped.' }}
                </UiText>
                <UiBadge
                  v-if="canEdit && dirty"
                  tone="attention"
                  size="xs"
                >
                  Unsaved changes
                </UiBadge>
              </Row>
            </template>
            <template
              v-if="canEdit"
              #actions
            >
              <UiSplitButton
                variant="primary"
                :options="[{ id: 'commit', label: 'Save and commit' }]"
                :menu="more"
                :disabled="!dirty && !(file && file.overridden)"
                :busy="!!busy"
                :done="!!doneWhat"
                :done-label="DONE[doneWhat]"
                more-label="Other ways to save"
                testid="skill-save"
                @pick="pick"
              >
                Save and commit
              </UiSplitButton>
            </template>
          </PageHeader>

          <Row
            v-if="files.length > 1"
            gap="2"
            wrap
          >
            <UiChip
              v-for="f in files"
              :key="f.path"
              :selected="f.path === path"
              :tone="f.overridden ? 'attention' : 'default'"
              :title="f.overridden ? `${ f.path } - edited here` : f.path"
              @click="show(f.path)"
            >
              {{ f.path }}
            </UiChip>
          </Row>

          <UiField
            v-if="canEdit"
            label="Commit message"
          >
            <UiInput v-model="commitMessage" />
          </UiField>

          <UiTextarea
            v-model="draft"
            mono
            fill
            :readonly="!canEdit"
            :spellcheck="false"
            aria-label="Skill content"
          />
        </Stack>
        <UiEmptyState
          v-else
          :title="loadingSkill ? 'Reading…' : 'Pick a skill.'"
        />
      </SplitLayout>

      <HoverCard
        v-if="card"
        :card="card"
        @keep="keepCard"
        @hide="hideCard"
        @drop="dropCard"
      />
      <UiDialog
        v-if="asking"
        v-bind="asking.question"
        @confirm="asking.answer(true, $event)"
        @cancel="asking.answer(false)"
      />
    </Stack>
  </Box>
</template>

