<script>
// The moves the team's bug-triage runbook asks for, as a panel: the ones that write to a
// customer's ticket.
//
// It is one form and not six buttons, because the runbook's steps are not single writes. Review
// is "set Rancher Team, put it on somebody, move it to In Triage and say so in a comment" - four
// edits that the doc is explicit have to go together, and doing them separately is how three of
// four get done. So the panel composes one apply out of whatever is ticked, and dev-api does them
// in the order that is safe (comment, assignee, fields, then the move last, so a failed move
// never leaves a comment promising something that did not happen).
//
// Everything offered here is something Jira will accept: the statuses are that ticket's own legal
// transitions and the versions, teams and resolutions are its `editmeta` allowed values, read
// through `/options`. A free-text box that 400s on submit is not a choice.
import AsyncButton from '@shell/components/AsyncButton';
import LabeledSelect from '@shell/components/form/LabeledSelect';
import {
  Box, Grid, Row, Section, Stack, UiBadge, UiBanner, UiButton, UiField, UiInput, UiLink, UiSpinner, UiText, UiTextarea
} from '../ui';
import Facts from './ui/Facts.vue';
import {
  jiraOptions, jiraProposal, jiraApply, dismissJiraRecommendation, amendJiraRecommendation, jiraEmbed, jiraBase
} from '../jira';
import { devFetch, workspaceMediaListUrl, workspaceMediaFileUrl } from '../api';
import { artifactKind } from '../artifact-kind';
import { putArtifact } from '../workspace-tools';
import CommentAttachments from './pr/CommentAttachments.vue';
import ArtifactThumb from './pr/ArtifactThumb.vue';
import { TRIAGE_MOVES, answeredBy } from '../jira-steps.mjs';
import CommentDiscussion from './pr/CommentDiscussion.vue';
import DiscussButton from './DiscussButton.vue';

/** A blank form: nothing ticked, nothing to send. */
function blank() {
  return {
    toStatus:        '',
    assignee:        null,
    comment:         '',
    team:            '',
    fixVersions:     [],
    affectsVersions: [],
    resolution:      '',
    duplicate:       '',
  };
}

export default {
  name: 'JiraTriage',

  components: {
    AsyncButton, LabeledSelect, Box, Grid, Stack, Row, Section, Facts, CommentDiscussion, DiscussButton, CommentAttachments, ArtifactThumb, UiBadge, UiBanner, UiButton, UiField, UiInput, UiLink, UiSpinner, UiText, UiTextarea,
  },

  props: {
    /** The bug, as `SURE-12345`. */
    bug: {
      type:     String,
      required: true,
    },

    /**
     * A move to open with the form already filled in, by id.
     *
     * The rail offers the runbook's moves as buttons, and pressing one has to land on the form
     * it fills in rather than on an empty one with the same move to find again. Applied once the
     * ticket is read, because a preset's edits are built from what Jira will accept.
     */
    move: {
      type:    String,
      default: '',
    },

    /**
     * The workspace whose conversations a discussion about the conclusion joins.
     *
     * Empty means no discussion is offered, which is honest rather than defensive: the pane
     * reaches the Jira routes through `$CLAUDE_HARNESS_API`, which only exists in a workspace's
     * pod, so a host that cannot name one has nowhere to hold the conversation.
     */
    workspace: {
      type:    String,
      default: '',
    },
  },

  /*
   * `state` is how the dialog's footer knows what to draw.
   *
   * The Apply and Close buttons used to be the last Row of this component, which put them
   * inside the scrolling body, left-aligned, under however many rows the form had - and on the
   * Approve panel beside it that came out as the answer sitting bottom-left under twenty
   * attachments. They belong in DevModal's footer, which is the host's to render, so what the
   * host needs is whether there is anything to apply.
   */
  emits: ['applied', 'close', 'state'],

  data() {
    return {
      /** What the ticket says now, the pending proposal, and the legal moves. */
      proposal: null,
      /** What Jira will accept for each field. */
      options:  null,
      form:     blank(),
      preset:   '',
      loading:  true,
      error:    '',
      done:     '',
      /** The files Apply will put on the ticket. */
      staged:   [],
      /** The workspace's own recordings and screenshots, to stage from. */
      media:    [],
      /** The file being uploaded from this machine, by name. */
      busy:     '',
      /** Whether the conclusion is being corrected, and the draft of it while it is. */
      editing:  false,
      edit:     { reason: '' },
      /*
       * The discussion about the conclusion: the conversation it is held in, the line waiting to
       * go into it, and whether one is being opened.
       *
       * `talking` is the panel showing at all - a discussion that has been opened stays on the
       * page while the form below it is filled in, because the point of it is to get the wording
       * right before pressing Apply.
       */
      talking:  false,
      /** The discussion's conversation once there is one, so closing and reopening reattaches. */
      session:  '',
      /** Whether the conclusion is being read again, after the discussion corrected it. */
      rereading: false,
    };
  },

  computed: {
    status() {
      return this.proposal?.current?.status || '';
    },

    /** The presets this status is for. A move the ticket cannot make is not offered. */
    presets() {
      const legal = new Set((this.proposal?.transitions || []).map((t) => t.name));

      return TRIAGE_MOVES
        .filter((p) => p.when.includes(this.status))
        .filter((p) => {
          const to = p.edits(this.options || { defaults: {} }).toStatus;

          return !to || legal.has(to);
        });
    },

    /** The proposal an agent left, if it is still waiting on somebody. */
    recommendation() {
      return this.proposal?.recommendation || null;
    },

    /**
     * The conclusion, which is the comment.
     *
     * There used to be two pieces of prose: the agent's reasoning, read here, and a separate
     * comment for the reporter underneath it - which said the same thing less well, and was the
     * one of the two nobody read before pressing Apply. So where the agent concluded something,
     * what it concluded is what goes on the ticket, and "Edit it" is where its wording is put
     * right. Without a conclusion there is nothing to post but what a person writes, and the
     * comment box is back for that.
     */
    conclusion() {
      return String(this.recommendation?.reason || '').trim();
    },

    /**
     * What Apply comments, exactly: the conclusion with the staged files named under it, or the
     * comment box.
     *
     * The files are named here rather than written into the conclusion as they are staged,
     * because the conclusion is the agent's proposal and is saved as one - an attach button that
     * edited it would leave Jira markup in the stored reasoning. A name the conclusion already
     * carries in Jira's own markup is not said twice.
     */
    outgoing() {
      if (!this.conclusion) {
        return this.form.comment.trim();
      }
      const marks = this.staged.map((a) => jiraEmbed(a.name, a.kind)).filter((m) => !this.conclusion.includes(m));

      return marks.length ? `${ this.conclusion }\n\n${ marks.join('\n') }` : this.conclusion;
    },

    /**
     * The one move this dialog is for, when it was opened on one.
     *
     * Opened from a move's own button - "Another team", "Duplicate" - the dialog is about that
     * move and nothing else: it shows the fields the move has to ask for (`needs`) and says the
     * rest in a sentence. Opened from "Triage it" there is no move, and it is the whole form,
     * which is the thing to reach for when none of the seven is quite what happened.
     */
    focused() {
      return this.move ? (TRIAGE_MOVES.find((m) => m.id === this.move) || null) : null;
    },

    /**
     * What the focused move does without asking, as rows to read.
     *
     * Everything its `edits` decides that is not in `needs` and is not the comment - the comment
     * is shown in full, being the half a person actually writes. A move that decides nothing by
     * itself ("Ask the reporter" only moves the status) still gets its status row, which is the
     * one thing worth confirming before pressing Apply.
     */
    settled() {
      if (!this.focused) {
        return [];
      }
      const edits = this.focused.edits(this.options || { defaults: {} });
      const names = {
        toStatus: 'Moves it to', team: 'Rancher Team', assignee: 'Assign to', resolution: 'Resolution', fixVersions: 'Fix version', affectsVersions: 'Affects version', duplicate: 'Duplicate of',
      };

      return Object.keys(names)
        .filter((k) => !this.focused.needs.includes(k))
        .map((k) => ({ k: names[k], v: Array.isArray(edits[k]) ? edits[k].join(', ') : String(edits[k] ?? '') }))
        .filter((row) => row.v);
    },

    /**
     * Whether there is anything at all to send. An Apply that writes nothing is not an Apply.
     *
     * Evidence counts only when a PERSON put it there. The agent's own attachments are staged
     * the moment the panel opens - that is what they were gathered for - and if they counted,
     * opening this dialog and pressing Apply would put a video of the customer's cluster on
     * their ticket with not a word of explanation. So they ride along with a real change, and a
     * file chosen here is the deliberate act that makes Apply live on its own.
     */
    hasChange() {
      const f = this.form;

      return !!(f.toStatus || this.outgoing || f.assignee !== null || f.team || f.resolution
        || f.fixVersions.length || f.affectsVersions.length || f.duplicate.trim()
        || this.staged.some((a) => !a.byAgent));
    },

    /** The workspace's recordings and screenshots that are not already staged. */
    unstaged() {
      const on = new Set(this.staged.map((a) => a.path));

      return this.media
        .filter((f) => !on.has(this.artifactPath(f.path)))
        .map((f) => ({
          ...f,
          url:  workspaceMediaFileUrl(this.workspace, f.path),
          type: artifactKind(f.path),
          name: f.path.split('/').pop(),
          at:   new Date(f.mtimeMs || 0).toISOString(),
        }));
    },

    /**
     * The teams to offer: Jira's own, plus whatever is in the form that is not among them.
     *
     * A `<select>` whose model holds a value no `<option>` carries shows the FIRST option
     * instead - here "leave as it is" - so a team the agent named that Jira's editmeta does not
     * list looked exactly like no team at all, and pressing Apply would have changed nothing.
     * Better to show it, marked, and let Jira refuse it on Apply with a reason: a value this
     * panel cannot offer is a thing to see, not a thing to drop.
     */
    teams() {
      const listed = this.options?.teams || [];

      return this.form.team && !listed.includes(this.form.team)
        ? [...listed, this.form.team]
        : listed;
    },

    /** Whether the team in the form is one Jira said it would take. */
    teamUnlisted() {
      return !!this.form.team && !(this.options?.teams || []).includes(this.form.team);
    },

    jiraUrl() {
      return `${ jiraBase() }/browse/${ this.bug }`;
    },
  },

  /*
   * Everything the footer draws, told rather than read.
   *
   * A `$refs` lookup is not reactive in Vue 3, so a host reading `hasChange` off the ref would
   * draw an Apply that never stopped being disabled. `immediate` so the footer is right on the
   * first frame, and `proposal` is in here because until the ticket has been read there is
   * nothing to apply TO - which is the difference between a disabled Apply and no footer at all.
   */
  watch: {
    hasChange: { handler: 'tellHost', immediate: true },
    proposal:  { handler: 'tellHost', immediate: true },
    // By length, not by identity: `staged` is replaced wholesale on every change, and what the
    // footer says about it is a number.
    'staged.length': { handler: 'tellHost' },
  },

  async mounted() {
    await this.load();
    if (this.move) {
      this.choose(this.move);
    }
  },

  methods: {
    /**
     * Talk it through instead of rewriting it - in the same discussion panel a finding has
     * (CommentDiscussion): a conversation in the bug's own workspace, scoped to this conclusion,
     * opened under it. The agent is told what it concluded and given the route that amends it -
     * see conclusionPrompt - so the two halves of "this is nearly right" compose: argue about it
     * here, and the corrected wording is what "Fill the form in with it" then picks up.
     *
     * One per bug, `Discuss <KEY>`: a second press, or coming back to the dialog tomorrow, lands in
     * the thread that was already about it. That title also keeps it out of the stage's tab strip.
     */
    toggleDiscuss() {
      this.talking = !this.talking;
    },

    /**
     * Pick up whatever the discussion has corrected.
     *
     * The agent amends the proposal over the API, which this panel is holding a copy of - so
     * without this the conclusion on screen is the one from before the conversation. Re-read
     * rather than watched: a poll against Jira every few seconds while somebody types is not
     * worth what it would cost, and the person knows when they have settled it.
     */
    async reread(done = () => {}) {
      this.rereading = true;
      try {
        await this.load();
        if (this.preset === 'recommendation') {
          this.preset = '';
          this.choose('recommendation');
        }
        done(true);
      } catch (e) {
        this.error = e?.message || String(e);
        done(false);
      } finally {
        this.rereading = false;
      }
    },

    /** Open the conclusion for correction, on a copy, so Cancel leaves what was filed alone. */
    startEdit() {
      this.edit = { reason: this.recommendation?.reason || '' };
      this.editing = true;
    },

    /**
     * Save the correction against the proposal.
     *
     * The stored recommendation is replaced in memory with what came back, so the form's preset
     * reads the corrected comment rather than the one that was wrong - "Fill the form in with
     * it" after an edit has to mean the edited one or the edit was for nothing.
     */
    async saveEdit(done) {
      try {
        const saved = await amendJiraRecommendation(this.bug, { reason: this.edit.reason });

        if (this.proposal) {
          this.proposal = { ...this.proposal, recommendation: saved };
        }
        if (this.preset === 'recommendation') {
          this.choose('recommendation');
        }
        this.editing = false;
        done(true);
      } catch (e) {
        this.error = e?.message || String(e);
        done(false);
      }
    },

    /**
     * A path as the attach route wants it: relative to the workspace's artifacts.
     *
     * The media listing is already relative to that directory and the recommendation's paths
     * may be absolute, from the checkout, or relative - the route normalises all three
     * (jiraArtifactRel), so this only has to be consistent enough to compare two of them.
     */
    artifactPath(p) {
      return String(p || '').replace(/^\/workspaces\/[^/]+\//, '').replace(/^artifacts\//, '');
    },

    /**
     * Put a file on the list that Apply will upload, and name it in the comment.
     *
     * Nothing is uploaded here. Jira's attachment API writes to the customer's ticket the
     * instant it is called, and this panel's whole promise is that nothing reaches the reporter
     * until Apply - so an attach button that uploaded on the spot would be the one control here
     * that broke it. Apply sends the list and the route uploads before it comments, which also
     * fixes the ordering: a comment carrying `!shot.png|thumbnail!` that lands first shows the
     * markup as text until the file arrives.
     *
     * The embed goes into the comment box, where it can be moved, captioned or deleted like any
     * other line. A file nobody names is still attached - which is the right answer for a HAR
     * nobody wants to read but somebody may need.
     */
    stage(file, byAgent = false) {
      const path = this.artifactPath(file.path);

      if (!path || this.staged.some((a) => a.path === path)) {
        return;
      }
      const name = file.name || path.split('/').pop() || path;
      const kind = file.kind || (/\.(webm|mp4)$/i.test(name) ? 'video' : (/\.(png|jpe?g|gif|webp)$/i.test(name) ? 'image' : 'file'));

      this.staged = [...this.staged, {
        path, name, caption: file.caption || '', kind, url: file.url || null, byAgent,
      }];

      // Named in the comment box only where there is one: under a conclusion, `outgoing` names
      // the staged files at send time instead. And not at all on a move that does not comment,
      // because adding a comment would be this panel writing prose of its own to a customer.
      if (!this.conclusion && this.shows('comment')) {
        const body = this.form.comment;
        const mark = jiraEmbed(name, kind);

        if (!body.includes(mark)) {
          this.form.comment = `${ body }${ !body || body.endsWith('\n') ? '' : '\n\n' }${ mark }\n`;
        }
      }
    },

    /** Off the list again, and out of the comment if that is where its markup still is. */
    unstage(path) {
      const gone = this.staged.find((a) => a.path === path);

      this.staged = this.staged.filter((a) => a.path !== path);
      if (gone) {
        this.form.comment = this.form.comment
          .split('\n')
          .filter((line) => line.trim() !== jiraEmbed(gone.name, gone.kind))
          .join('\n');
      }
    },

    /** Something from this machine: into the workspace's artifacts, then onto the list. */
    async stageUpload(event) {
      const file = event.target?.files?.[0];

      if (!file || !this.workspace) {
        return;
      }
      event.target.value = '';
      this.busy = file.name;
      this.error = '';
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let binary = '';

        for (let i = 0; i < bytes.length; i += 8192) {
          binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        }
        const rel = await putArtifact(this.workspace, file.name, btoa(binary));

        this.stage({ path: rel, name: file.name });
        await this.loadMedia();
      } catch (e) {
        this.error = e?.message || String(e);
      } finally {
        this.busy = '';
      }
    },

    /**
     * The workspace's own recordings and screenshots, newest first.
     *
     * The same filter the approve panel uses: not the thousands of single frames a recording
     * leaves behind while it is being made, and videos before stills because a reproduction is
     * usually the thing being looked for. A failed read leaves whatever is listed alone.
     */
    async loadMedia() {
      if (!this.workspace) {
        return;
      }
      const files = await devFetch(workspaceMediaListUrl(this.workspace))
        .then((d) => (d?.files || [])
          .filter((f) => !/(^|\/)(tmp-frames|frames|\.cache)[^/]*\//.test(f.path) && !/\/f\d+\.(png|jpe?g)$/.test(f.path))
          .sort((a, b) => Number(/video/.test(b.type || '')) - Number(/video/.test(a.type || '')) || (b.mtimeMs || 0) - (a.mtimeMs || 0))
          .slice(0, 20))
        .catch(() => null);

      if (files) {
        this.media = files;
      }
    },

    /** Whether a field is this dialog's business: all of them, or the move's own. */
    shows(field) {
      return !this.focused || this.focused.needs.includes(field);
    },

    /**
     * What the dialog's footer needs: whether the ticket is readable, whether to enable Apply,
     * and how many files Apply would put on the ticket.
     *
     * The count is here rather than only in the section itself because the section is near the
     * bottom of a body that scrolls: with a long conclusion above it you can reach Apply without
     * ever having seen it. The footer is the one place that cannot be missed, being where the
     * button is.
     */
    tellHost() {
      this.$emit('state', { ready: !!this.proposal, hasChange: this.hasChange, attachments: this.staged.length });
    },

    async load() {
      this.loading = true;
      this.error = '';
      try {
        // Both at once: the proposal carries what the ticket says today and the legal moves, the
        // options carry what each field may be set to. Neither is useful without the other.
        const [proposal, options] = await Promise.all([jiraProposal(this.bug), jiraOptions(this.bug)]);

        this.proposal = proposal;
        this.options = options;
        /*
         * The agent's evidence, staged as the panel opens.
         *
         * It was gathered to go on the ticket - the conclusion above says so in as many words
         * ("the 29s video, the search comparison, and a screenshot of the empty search") - and
         * leaving it as prose naming three files meant the one step that put them where the
         * reporter could see them was the one step nobody did. So it is on the list already,
         * listed and removable, rather than something to remember.
         *
         * `byAgent` so it does not make Apply live by itself; see hasChange.
         */
        // Only where the section that lists them is drawn. Staging into a hidden section would
        // put files on a customer's ticket with nothing on screen saying so, which is the one
        // thing this panel must never do - and `workspace` is what the section is gated on.
        if (this.workspace) {
          for (const file of proposal?.recommendation?.attachments || []) {
            this.stage(file, true);
          }
        }
        // Not awaited: it is a third request and the form below does not need it to be drawn.
        this.loadMedia();
      } catch (e) {
        this.error = e.message || String(e);
      } finally {
        this.loading = false;
      }
    },

    /**
     * Fill the form in from a preset, or empty it again.
     *
     * The agent's proposal is a preset too - "what the agent concluded" - and it is the one that
     * comes with a reason attached. Choosing it a second time clears the form, so a preset
     * pressed by mistake is one press to undo rather than a form to re-empty by hand.
     */
    choose(id) {
      if (this.preset === id) {
        this.preset = '';
        this.form = blank();

        return;
      }
      this.preset = id;
      this.form = blank();

      if (id === 'recommendation') {
        const rec = this.recommendation;

        this.form = {
          ...blank(),
          toStatus:        rec.toStatus || '',
          assignee:        rec.assignee || null,
          comment:         rec.comment || '',
          team:            rec.fields?.team || '',
          fixVersions:     rec.fields?.fixVersions || [],
          affectsVersions: rec.fields?.affectsVersions || [],
          resolution:      rec.fields?.resolution || '',
          duplicate:       (rec.fields?.links || []).map((l) => l.key).join(', '),
        };

        return;
      }
      const preset = TRIAGE_MOVES.find((p) => p.id === id);
      const edits = preset ? preset.edits(this.options) : {};

      this.form = {
        ...blank(),
        ...edits,
        duplicate: (edits.links || []).map((l) => l.key).join(', '),
        links:     undefined,
        /*
         * ...and then what the agent already decided, for the fields this move is asking about.
         *
         * A move's edits cannot answer the question the move is FOR: `not-ours` sets `team: ''`
         * so the dialog asks. That is right when nobody has decided and wrong when somebody
         * has - the reproduce pass had concluded "team Collie" and pressing Another team offered
         * "leave as it is", so an Apply straight afterwards commented and left the team alone.
         * See answeredBy, which is also where the rule about `toStatus` is.
         */
        ...answeredBy(preset, this.recommendation),
      };
    },

    /**
     * Write it. One call, which dev-api orders: comment, assignee, fields, then the move.
     *
     * The duplicate is typed as a key and sent as a link, because the link type's name differs
     * between Jira instances and dev-api resolves it against the real list - what a person types
     * here is which bug, not which word Jira calls the relationship.
     */
    async apply(done) {
      this.error = '';
      this.done = '';
      const commented = !!this.outgoing;

      try {
        const keys = this.form.duplicate.split(/[\s,]+/).map((k) => k.trim().toUpperCase()).filter(Boolean);
        const result = await jiraApply(this.bug, {
          toStatus:        this.form.toStatus || null,
          comment:         this.outgoing,
          assignee:        this.form.assignee,
          // Uploaded before anything else is written, which is the route's job rather than this
          // panel's: see jiraApply. The workspace rides along because the files are under its
          // artifacts and a bug's workspace is only derivable for the ones named after it.
          attachments:     this.staged.map((a) => a.path),
          workspace:       this.workspace || undefined,
          team:            this.form.team || undefined,
          fixVersions:     this.form.fixVersions.length ? this.form.fixVersions : undefined,
          affectsVersions: this.form.affectsVersions.length ? this.form.affectsVersions : undefined,
          resolution:      this.form.resolution || undefined,
          links:           keys.length ? keys.map((key) => ({ type: 'Duplicate', key })) : undefined,
          // Only a form filled in from the agent's proposal counts as taking that proposal. A
          // correction made beside it leaves it pending, because it is still waiting on an answer.
          recommendation:  this.preset === 'recommendation',
        });

        this.done = [commented ? 'commented' : '', result.status ? `moved to ${ result.status }` : '', ...(result.details || [])]
          .filter(Boolean).join(', ') || 'nothing to change';
        this.form = blank();
        this.preset = '';
        // On the ticket now, so the list empties: `load` below re-stages whatever the next
        // pending proposal carries, and an applied one carries nothing - it is no longer pending.
        this.staged = [];
        await this.load();
        this.$emit('applied');
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },

    async dismiss(done) {
      this.error = '';
      try {
        await dismissJiraRecommendation(this.bug);
        await this.load();
        done(true);
      } catch (e) {
        this.error = e.message || String(e);
        done(false);
      }
    },

    /** Put it on me, which is the one assignment the runbook asks for by name. */
    assignToMe() {
      const me = this.options?.defaults?.assignee || '';

      this.form.assignee = this.form.assignee === me ? null : me;
    },
  },
};
</script>

<template>
  <Stack gap="5">
    <Row
      v-if="loading"
      gap="2"
      align="center"
    >
      <UiSpinner size="sm" />
      <UiText tone="muted">
        Reading {{ bug }} from Jira&hellip;
      </UiText>
    </Row>

    <UiBanner
      v-if="error"
      color="error"
      :label="error"
      data-testid="jira-triage-error"
    />

    <template v-if="proposal">
      <Stack gap="2">
        <Row
          gap="4"
          align="center"
          wrap
        >
          <UiLink
            :href="jiraUrl"
            external
          >
            {{ bug }}
          </UiLink>
          <UiBadge
            tone="accent"
            data-testid="jira-triage-status"
          >
            {{ status || 'unknown' }}
          </UiBadge>
          <UiText tone="muted">
            {{ proposal.current.assignee || 'nobody' }}
          </UiText>
          <UiText
            v-if="proposal.current.team"
            tone="muted"
          >
            team {{ proposal.current.team }}
          </UiText>
          <UiText
            v-else
            tone="attention"
          >
            no team
          </UiText>
          <UiText
            v-if="proposal.current.affectsVersions.length"
            tone="muted"
          >
            affects {{ proposal.current.affectsVersions.join(', ') }}
          </UiText>
          <UiText
            v-else
            tone="attention"
          >
            no affects version
          </UiText>
        </Row>
      </Stack>

      <Box
        v-if="recommendation"
        pad="4"
        tone="raised"
        bordered
        radius="card"
      >
        <Stack gap="3">
          <Row
            gap="4"
            align="center"
            wrap
          >
            <UiText weight="bold">
              The agent's conclusion
            </UiText>
            <UiText tone="muted">
              {{ recommendation.action }}
            </UiText>
            <UiText
              v-if="conclusion"
              size="sm"
              tone="muted"
            >
              the comment the reporter reads
            </UiText>
            <UiText
              v-if="recommendation.editedAt"
              size="sm"
              tone="muted"
            >
              edited
            </UiText>
          </Row>
          <UiText
            v-if="recommendation.reason && !editing"
            as="p"
          >
            {{ recommendation.reason }}
          </UiText>
          <Row
            v-if="!editing"
            gap="2"
            align="center"
          >
            <UiButton
              size="small"
              @click="startEdit"
            >
              Edit
            </UiButton>
            <DiscussButton
              v-if="workspace"
              :session="session"
              :open="talking"
              data-testid="jira-conclusion-discuss"
              @click="toggleDiscuss"
            />
          </Row>
          <template v-if="editing">
            <UiTextarea
              v-model="edit.reason"
              :rows="8"
              aria-label="The agent's conclusion"
            />
            <Row
              gap="3"
              align="center"
              wrap
            >
              <AsyncButton
                mode="apply"
                action-label="Save the correction"
                waiting-label="Saving"
                success-label="Saved"
                size="sm"
                @click="(done) => saveEdit(done)"
              />
              <UiButton
                variant="primary"
                size="small"
                @click="editing = false"
              >
                Cancel
              </UiButton>
              <UiText
                size="sm"
                tone="muted"
              >
                Saved against the proposal, not the ticket. Nothing reaches the reporter until Apply.
              </UiText>
            </Row>
          </template>

          <CommentDiscussion
            v-if="talking && workspace"
            :workspace="workspace"
            :conclusion="{ bug, recommendation }"
            :session="session"
            @session="session = $event"
            @close="talking = false"
          >
            <template #actions>
              <UiButton
                size="xs"
                variant="tertiary"
                :disabled="rereading"
                title="Read the conclusion again, with whatever the discussion corrected"
                @click="reread()"
              >
                {{ rereading ? 'Reading…' : 'Re-read it' }}
              </UiButton>
            </template>
          </CommentDiscussion>

          <Row
            gap="3"
            align="center"
            wrap
          >
            <UiButton
              size="small"
              :variant="preset === 'recommendation' ? 'primary' : 'secondary'"
              @click="choose('recommendation')"
            >
              {{ preset === 'recommendation' ? 'Filled in below' : 'Fill the form in with it' }}
            </UiButton>
            <UiLink
              v-if="recommendation.github && recommendation.github.url"
              :href="recommendation.github.url"
              external
            >
              File the GitHub issue it drafted
            </UiLink>
            <UiLink
              v-else-if="recommendation.github && recommendation.github.existingUrl"
              :href="recommendation.github.existingUrl"
              external
            >
              The issue that already covers it
            </UiLink>
            <AsyncButton
              mode="apply"
              action-label="Put it aside"
              waiting-label="Dismissing"
              success-label="Aside"
              size="sm"
              @click="(done) => dismiss(done)"
            />
          </Row>
        </Stack>
      </Box>

      <Section
        v-if="presets.length && !focused"
        variant="label"
        level="4"
        title="What this bug needs"
        gap="3"
      >
        <Row
          gap="3"
          wrap
        >
          <UiButton
            v-for="p in presets"
            :key="p.id"
            size="small"
            :variant="preset === p.id ? 'primary' : 'secondary'"
            :title="p.about"
            @click="choose(p.id)"
          >
            {{ p.label }}
          </UiButton>
        </Row>
        <UiText
          v-if="preset && preset !== 'recommendation'"
          as="p"
          size="sm"
          tone="muted"
        >
          {{ (presets.find((p) => p.id === preset) || {}).about }}
        </UiText>
      </Section>

      <Section
        variant="label"
        level="4"
        :title="focused ? focused.label : 'The change'"
        gap="4"
      >
        <template v-if="focused">
          <UiText
            as="p"
            size="sm"
            tone="muted"
          >
            {{ focused.about }}
          </UiText>
          <Facts
            v-if="settled.length"
            :rows="settled"
          />
        </template>

        <Row
          v-if="shows('toStatus') || shows('assignee')"
          gap="4"
          align="center"
          wrap
        >
          <LabeledSelect
            v-if="shows('toStatus')"
            v-model:value="form.toStatus"
            label="Move to"
            :options="[{ label: 'leave where it is', value: '' }, ...proposal.transitions.map((t) => ({ label: t.name, value: t.name }))]"
            :clearable="false"
          />

          <LabeledSelect
            v-if="shows('assignee')"
            v-model:value="form.assignee"
            label="Assign to"
            :options="[{ label: 'leave as it is', value: null }, { label: 'nobody', value: '' }, ...options.assignees.map((u) => ({ label: u.label, value: u.name }))]"
            :clearable="false"
          />
          <UiButton
            variant="primary"
            v-if="shows('assignee')"
            size="small"
            @click="assignToMe"
          >
            {{ options.defaults.assigneeLabel }}
          </UiButton>
        </Row>

        <Row
          v-if="shows('team') || shows('resolution')"
          gap="4"
          align="center"
          wrap
        >
          <LabeledSelect
            v-if="shows('team')"
            v-model:value="form.team"
            label="Rancher Team"
            :options="[{ label: 'leave as it is', value: '' }, ...teams.map((team) => ({ label: `${ team }${ team === form.team && teamUnlisted ? ' — not one Jira listed' : '' }`, value: team }))]"
            :clearable="false"
          />
          <UiText
            v-if="shows('team') && teamUnlisted"
            size="sm"
            tone="muted"
          >
            Jira did not list that team for this ticket. Apply will send it and say what Jira answers.
          </UiText>

          <LabeledSelect
            v-if="shows('resolution')"
            v-model:value="form.resolution"
            label="Resolution"
            :options="[{ label: 'none', value: '' }, ...options.resolutions.map((r) => ({ label: r, value: r }))]"
            :clearable="false"
          />
        </Row>

        <Row
          v-if="shows('affectsVersions') || shows('fixVersions')"
          gap="4"
          align="center"
          wrap
        >
          <LabeledSelect
            v-if="shows('affectsVersions')"
            v-model:value="form.affectsVersions"
            label="Affects version"
            :options="options.affectsVersions"
            :multiple="true"
          />

          <LabeledSelect
            v-if="shows('fixVersions')"
            v-model:value="form.fixVersions"
            label="Fix version"
            :options="options.fixVersions"
            :multiple="true"
          />
        </Row>

        <UiField
          v-if="shows('duplicate')"
          label="Duplicate of"
        >
          <UiInput
            v-model="form.duplicate"
            type="text"
            placeholder="SURE-11000"
          />
        </UiField>

        <UiField
          v-if="!conclusion && shows('comment')"
          label="Comment - the reporter reads this"
        >
          <UiTextarea
            v-model="form.comment"
            :rows="6"
            placeholder="Nothing is commented unless this has something in it."
          />
        </UiField>

        <Section
          v-if="workspace && shows('comment')"
          variant="label"
          level="4"
          title="Attach to the ticket"
          gap="3"
        >
          <template #badges>
            <UiText
              v-if="staged.length"
              size="sm"
              tone="muted"
            >
              {{ staged.length }} going on with Apply
            </UiText>
          </template>

          <CommentAttachments
            v-if="staged.length"
            :attachments="staged"
            removable
            hint="uploaded on Apply"
            @remove="unstage"
          />

          <Row
            gap="3"
            align="center"
            wrap
          >
            <UiButton
              variant="primary"
              size="small"
              :disabled="!!busy"
              @click="$refs.file?.click()"
            >
              <UiSpinner
                v-if="busy"
                size="sm"
              />
              From this machine&hellip;
            </UiButton>
            <UiInput
              ref="file"
              type="file"
              hidden
              @change="stageUpload"
            />
            <UiText
              size="sm"
              tone="muted"
            >
              The reporter sees everything attached here. A recording of your own cluster is the thing to think twice about.
            </UiText>
          </Row>

          <Grid
            v-if="unstaged.length"
            min-col-width="140px"
            gap="3"
          >
            <Stack
              v-for="f in unstaged"
              :key="f.path"
              gap="1"
            >
              <UiButton
                variant="tertiary"
                size="small"
                :title="`Attach ${ f.path }`"
                @click="stage(f)"
              >
                <ArtifactThumb
                  :url="f.url"
                  :name="f.path"
                  :type="f.type"
                  :size="f.size || 0"
                  :stamp="f.at"
                />
                <UiText
                  size="xs"
                  aria-hidden="true"
                >
                  + Attach
                </UiText>
              </UiButton>
              <UiText
                size="xs"
                tone="muted"
                truncate
                :title="f.path"
              >
                {{ f.path }}
              </UiText>
            </Stack>
          </Grid>
        </Section>
      </Section>

      <!-- What Apply did, in place: the Apply button (the rail's) says it is done itself (the notification rules). -->
      <UiText
        v-if="done"
        size="sm"
        role="status"
      >
        {{ bug }}: {{ done }}
      </UiText>
    </template>
  </Stack>
</template>

