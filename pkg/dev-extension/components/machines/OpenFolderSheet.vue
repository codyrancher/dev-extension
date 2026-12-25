<script>
// Create a workspace on a connected machine, picked as VS Code's Open Folder over SSH picks one (the person, 2026-12-24):
// a path to type, the folders in it to go through, and Create workspace, which makes one of the folder and goes to it.
// Opened only when asked for: from the end of Add a machine, the machine's card, and the Workspaces page.
//
// The list is the machine's own, read over the connection it already has (GET /me/machines/{id}/folders). A folder that
// is a workspace already opens that workspace, as VS Code goes back to a window's folder rather than making a second.
import {
  Box, Row, Stack, UiButton, UiField, UiIcon, UiInput, UiModal, UiNavItem, UiResultLine, UiText,
} from '../../ui';
import { NarrowMixin } from '../../design/narrow';
import { machineFolderShown, machineWhere } from '../../machine-words.mjs';
import { machinePathKept } from '../../machine-paths.mjs';
import { folderWorkspaceName } from '../../ssh-command.mjs';
import { addMachineWorkspace, machineWorkspacePath, readMachineFolders } from '../../machines-api';

/** How long typing rests before a folder it names is read. */
const TYPED_MS = 250;

/** dev-api's 409 for a workspace name another tab took first, told from its 409 for a machine that is not connected. */
const TAKEN = /already have a machine workspace/;

let seq = 0;

export default {
  name: 'OpenFolderSheet',

  components: {
    Box, Row, Stack, UiButton, UiField, UiIcon, UiInput, UiModal, UiNavItem, UiResultLine, UiText,
  },

  mixins: [NarrowMixin],

  props: {
    machine: {
      type:     Object,
      required: true,
    },
    /** The person's machines: a workspace's name is one of all of theirs, whichever machine it is on. */
    machines: {
      type:    Array,
      default: () => [],
    },
  },

  /** `changed`: a workspace was made, so the machines are read again. `close`: the header's ×, or once it went to one. */
  emits: ['changed', 'close'],

  data() {
    seq += 1;

    return {
      /** What is typed: a folder and, after its last slash, the start of a name in it. */
      path:   this.machine.os === 'windows' ? '~\\' : '~/',
      /** The folder the list is of: as asked (`~/`), as the machine resolved it, and the folders in it. */
      listed: { asked: '', folder: '', folders: [] },
      busy:   '',
      result: null,
      ids:    { result: `open-folder-result-${ seq }` },
    };
  },

  computed: {
    /** What goes between folders: Windows' own, though either is read. */
    slash() {
      return this.machine.os === 'windows' ? '\\' : '/';
    },

    /** Where the last folder in the path ends: after its last slash. */
    dirEnd() {
      return Math.max(this.path.lastIndexOf('/'), this.path.lastIndexOf(this.slash)) + 1;
    },

    /** The part of the path that is a whole folder; `~` is the home before its slash is typed. */
    dir() {
      return this.path === '~' ? `~${ this.slash }` : this.path.slice(0, this.dirEnd);
    },

    leaf() {
      return this.path === '~' ? '' : this.path.slice(this.dirEnd);
    },

    /** The rows: the listed folder's own while the typed one is read, narrowed by the name begun; hidden ones when asked. */
    rows() {
      const begun = this.dir === this.listed.asked ? this.leaf.toLowerCase() : '';

      return this.listed.folders.filter((name) => (begun.startsWith('.') || !name.startsWith('.')) && name.toLowerCase().includes(begun));
    },

    parent() {
      const { folder } = this.listed;

      return folder && folder !== '/' ? this.shown(folder.slice(0, folder.lastIndexOf('/')) || '/') : '';
    },

    empty() {
      if (!this.listed.folder || this.rows.length) {
        return '';
      }

      return this.leaf && this.dir === this.listed.asked ? 'No folder here matches.' : 'No folders in here.';
    },

    noTmux() {
      const { name, os, tools } = this.machine;

      return tools?.tmux === false ? `${ os === 'windows' ? 'A' : `${ name } has no tmux, so a` } terminal ends if the connection drops.` : '';
    },

    /** The workspace the folder typed is already, or undefined: it is opened, not made again. */
    already() {
      const resolved = this.dir === this.listed.asked && this.listed.folder ? `${ this.listed.folder.replace(/\/$/, '') }${ this.leaf ? `/${ this.leaf }` : '' }` || '/' : '';

      return resolved ? this.own.find((w) => w.folder === resolved) : undefined;
    },

    own() {
      return this.machines.find((m) => m.id === this.machine.id)?.workspaces || this.machine.workspaces || [];
    },

    where() {
      return machineWhere(this.machine);
    },
  },

  watch: {
    path() {
      clearTimeout(this.timer);
      this.result = null;
      if (this.dir && this.dir !== this.listed.asked) {
        this.timer = setTimeout(() => this.list(this.dir), TYPED_MS);
      }
    },
  },

  mounted() {
    this.list(this.dir);
    this.$nextTick(() => this.$refs.path?.focus?.());
  },

  beforeUnmount() {
    clearTimeout(this.timer);
    this.gone = true;
  },

  methods: {
    /** A folder as the field has it: `~` for the home, and a slash after it. */
    shown(folder) {
      return `${ machineFolderShown(folder, this.machine).replace(/[\\/]$/, '') }${ this.slash }`;
    },

    /** Above every folder of a Windows machine are its drives, each kept as a letter (machine-paths.mjs). */
    drives() {
      return this.machine.os === 'windows' && this.listed.folder === '/';
    },

    /** Into the folder of a row. */
    intoRow(row) {
      this.into(this.drives() ? `${ row.toUpperCase() }:\\` : `${ this.listed.asked }${ row }${ this.slash }`);
    },

    /** The folders in `dir`. An answer to a path typed past since is not shown. */
    async list(dir) {
      const turn = this.turn = (this.turn || 0) + 1;
      const wanted = () => turn === this.turn && dir === this.dir && !this.gone;

      this.busy = this.busy || 'list';
      try {
        const said = await readMachineFolders(this.machine.id, dir);

        if (wanted()) {
          this.listed = { asked: dir, folder: said.folder, folders: said.folders || [] };
        }
      } catch (e) {
        if (wanted()) {
          this.listed = { asked: dir, folder: '', folders: [] };
          this.result = { tone: 'error', text: e?.message || String(e) };
        }
      } finally {
        if (this.busy === 'list' && turn === this.turn) {
          this.busy = '';
        }
      }
    },

    /** Into a folder: its path in the field, and read at once. */
    into(dir) {
      this.path = dir;
      this.$nextTick(() => {
        clearTimeout(this.timer);
        this.list(dir);
        this.$refs.path?.focus?.();
      });
    },

    async open() {
      const asked = this.path.length > 1 ? this.path.replace(this.slash === '/' ? /\/+$/ : /[\\/]+$/, '') || '/' : this.path;

      if (this.busy === 'open' || !asked) {
        return;
      }

      if (this.already) {
        return this.goTo(this.already.name);
      }
      clearTimeout(this.timer);
      this.busy = 'open';
      this.result = { tone: 'secondary', text: `Creating a workspace in ${ asked }…` };
      const taken = this.machines.flatMap((m) => (m.workspaces || []).map((w) => w.name));

      try {
        for (;;) {
          const name = folderWorkspaceName(this.slash === '/' ? asked : machinePathKept(asked), this.machine.name, taken);

          try {
            const made = await addMachineWorkspace(this.machine.id, { name, folder: asked });

            this.$emit('changed');

            return this.goTo(made?.name || name);
          } catch (e) {
            // Taken since the list was read: the next name. Each try rules one out, so this ends.
            if (e?.status !== 409 || !TAKEN.test(e?.message || '') || taken.includes(name)) {
              throw e;
            }
            taken.push(name);
          }
        }
      } catch (e) {
        this.busy = '';
        this.result = { tone: 'error', text: e?.message || String(e) };
      }
    },

    goTo(name) {
      this.$emit('close');
      this.$router.push(machineWorkspacePath(name));
    },
  },
};
</script>

<template>
  <UiModal
    :title="`Create a workspace on ${ machine.name }`"
    :subtitle="where"
    width="sm"
    testid="open-folder-sheet"
    @close="$emit('close')"
  >
    <Stack gap="5">
      <UiText as="p">
        Pick its folder. Its terminals and chats work there.
      </UiText>
      <Stack gap="2">
        <UiField label="Folder">
          <UiInput
            ref="path"
            v-model="path"
            :placeholder="`~${ slash }`"
            aria-label="Folder"
            autocomplete="off"
            :disabled="busy === 'open'"
            data-testid="open-folder-path"
            @keydown.enter.prevent="open"
          />
        </UiField>
        <Box
          scroll="y"
          min-height="240px"
          max-height="240px"
          data-testid="open-folder-list"
        >
          <Stack gap="0">
            <UiNavItem
              v-if="parent"
              as="button"
              compact
              aria-label="Up one folder"
              data-testid="open-folder-up"
              @click="into(parent)"
            >
              <template #glyph>
                <UiIcon
                  name="icon-folder"
                  size="sm"
                  tone="muted"
                />
              </template>
              <template #name>
                ..
              </template>
            </UiNavItem>
            <UiNavItem
              v-for="row in rows"
              :key="row"
              as="button"
              compact
              data-testid="open-folder-row"
              @click="intoRow(row)"
            >
              <template #glyph>
                <UiIcon
                  name="icon-folder"
                  size="sm"
                  tone="muted"
                />
              </template>
              <template #name>
                {{ drives() ? `${ row.toUpperCase() }:` : row }}
              </template>
            </UiNavItem>
            <UiText
              v-if="empty"
              size="sm"
              tone="muted"
            >
              {{ empty }}
            </UiText>
          </Stack>
        </Box>
      </Stack>
      <UiText
        v-if="noTmux"
        size="sm"
        tone="muted"
        data-testid="open-folder-no-tmux"
      >
        {{ noTmux }}
      </UiText>
      <UiResultLine
        :id="ids.result"
        :tone="result ? result.tone : 'secondary'"
        :busy="!!busy"
        data-testid="open-folder-result"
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
        <UiButton
          variant="primary"
          :busy="busy === 'open'"
          :disabled="!path.trim()"
          :block="narrow"
          data-testid="open-folder-open"
          @click="open"
        >
          {{ already ? `Open ${ already.name }` : 'Create workspace' }}
        </UiButton>
      </Row>
    </template>
  </UiModal>
</template>
