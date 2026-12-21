<script>
// A terminal tab on a machine (designs/machines/screens-s1.md, section 10): PodTerminal on the tab's own socket, which
// dev-api passes to agents-api's `/machines/terminal` (machines-api.ts, machineTerminalUrl), with the box at its bottom
// right worded for the machine (machine-workspace-page.mjs, machineTerminalBox). Reconnecting is the terminal's own; a
// fix the machine needs (its key line, a new password, its changed host key) is the page's to open, as `fix`.
import PodTerminal from '../PodTerminal.vue';
import { machineTerminalUrl } from '../../machines-api';
import { machineTerminalBox } from '../../machine-workspace-page.mjs';

export default {
  name: 'MachineTerminal',

  components: { PodTerminal },

  props: {
    /** The machine workspace's name. */
    workspace: {
      type:     String,
      required: true,
    },
    /** The tab's id in the workspace's record (its tmux session is `wb-<machine id>-<tab>`). */
    tab: {
      type:     String,
      required: true,
    },
    /** The machine as `GET /me/machine-workspaces/{name}` answers it: its name, state, detail and tools. */
    machine: {
      type:    Object,
      default: null,
    },
  },

  /**
   * `fix`: the box's button asks the page for one of the machine's fixes, by machinePageActions' ids (`key`,
   * `password`, `compare`, `check`, `open`). `refused`: agents-api refused the terminal for the machine's sake (409), so
   * the machine the page holds is out of date: the page reads it again, and the box then says why.
   */
  emits: ['fix', 'refused'],

  data() {
    return {
      report: null,
      typed:  false,
    };
  },

  computed: {
    box() {
      return machineTerminalBox({
        machine: this.machine, report: this.report, tmux: this.machine?.tools?.tmux ?? null, typed: this.typed,
      });
    },
  },

  watch: {
    /**
     * Refused for the machine's sake, the terminal waits for the fix rather than asking again; once the machine is
     * signed in again (the card's fix, then its check), it is asked for once more, by itself.
     */
    'machine.state'(state) {
      if (state === 'connected' && Number(this.report?.status?.code) === 409 && this.report?.state === 'closed') {
        this.$refs.terminal?.reconnect();
      }
    },
  },

  methods: {
    socketUrl(size, road) {
      return machineTerminalUrl(this.workspace, this.tab, size, road);
    },

    onReport(report) {
      const before = this.report;

      if (report?.state === 'open' && before?.state !== 'open') {
        this.typed = false;
      }
      this.report = report;
      if (report?.status && report.status !== before?.status && Number(report.status.code) === 409) {
        this.$emit('refused');
      }
    },

    onBoxAction() {
      const action = this.box?.action;

      if (action === 'reconnect') {
        this.$refs.terminal?.reconnect();
      } else if (action) {
        this.$emit('fix', action);
      }
    },
  },
};
</script>

<template>
  <PodTerminal
    ref="terminal"
    :session="`machine:${ workspace }:${ tab }`"
    mode="shell"
    label="the machine"
    :socket-url="socketUrl"
    :box="box"
    @report="onReport"
    @typed="typed = true"
    @box-action="onBoxAction"
  />
</template>
