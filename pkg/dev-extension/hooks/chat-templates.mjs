// Starter templates for `kind: 'chat'` conversation hooks (conversation-hooks/plan.md §3, design.md §4).
//
// Pure ES module with zero Vue/DOM runtime dependencies so it can be imported by both
// browser authoring UI and Node tests.

function svgDataUri(svg) {
  return `data:image/svg+xml;charset=utf-8,${ encodeURIComponent(svg.trim()) }`;
}

const SAMPLE_MOCK_A = svgDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
  <rect width="640" height="360" fill="#f8fafc"/>
  <rect x="24" y="24" width="592" height="56" rx="10" fill="#ffffff" stroke="#cbd5e1" stroke-width="2"/>
  <text x="44" y="58" font-family="system-ui, sans-serif" font-size="18" font-weight="600" fill="#0f172a">Settings</text>
  <rect x="132" y="40" width="76" height="24" rx="12" fill="#dcfce7"/>
  <text x="148" y="56" font-family="system-ui, sans-serif" font-size="12" font-weight="600" fill="#166534">Synced</text>
  <rect x="496" y="38" width="104" height="28" rx="6" fill="#2563eb"/>
  <text x="526" y="57" font-family="system-ui, sans-serif" font-size="13" font-weight="600" fill="#ffffff">Save</text>
  <rect x="24" y="100" width="592" height="236" rx="10" fill="#ffffff" stroke="#e2e8f0" stroke-width="2"/>
  <rect x="44" y="124" width="220" height="16" rx="4" fill="#cbd5e1"/>
  <rect x="44" y="156" width="552" height="44" rx="6" fill="#f1f5f9"/>
  <rect x="44" y="216" width="180" height="16" rx="4" fill="#cbd5e1"/>
  <rect x="44" y="248" width="552" height="44" rx="6" fill="#f1f5f9"/>
</svg>
`);

const SAMPLE_MOCK_B = svgDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
  <rect width="640" height="360" fill="#f8fafc"/>
  <rect x="24" y="24" width="592" height="84" rx="10" fill="#ffffff" stroke="#cbd5e1" stroke-width="2"/>
  <text x="44" y="56" font-family="system-ui, sans-serif" font-size="20" font-weight="600" fill="#0f172a">Settings</text>
  <text x="44" y="82" font-family="system-ui, sans-serif" font-size="13" fill="#64748b">Manage cluster defaults, hooks, and connected accounts.</text>
  <rect x="412" y="42" width="84" height="28" rx="6" fill="#f1f5f9" stroke="#cbd5e1"/>
  <text x="434" y="61" font-family="system-ui, sans-serif" font-size="13" fill="#334155">Reset</text>
  <rect x="508" y="42" width="92" height="28" rx="6" fill="#2563eb"/>
  <text x="536" y="61" font-family="system-ui, sans-serif" font-size="13" font-weight="600" fill="#ffffff">Save</text>
  <rect x="24" y="128" width="284" height="208" rx="10" fill="#ffffff" stroke="#e2e8f0" stroke-width="2"/>
  <rect x="332" y="128" width="284" height="208" rx="10" fill="#ffffff" stroke="#e2e8f0" stroke-width="2"/>
  <rect x="44" y="152" width="140" height="16" rx="4" fill="#cbd5e1"/>
  <rect x="44" y="184" width="244" height="120" rx="6" fill="#f1f5f9"/>
  <rect x="352" y="152" width="160" height="16" rx="4" fill="#cbd5e1"/>
  <rect x="352" y="184" width="244" height="120" rx="6" fill="#f1f5f9"/>
</svg>
`);

const BASIC_CARD_SOURCE = `<template>
  <Card>
    <Stack gap="3">
      <Row gap="2" align="center">
        <UiHeading :level="3">{{ args && args.title ? args.title : 'Summary' }}</UiHeading>
        <Spacer />
        <UiBadge v-if="args && args.badge" tone="idle">{{ args.badge }}</UiBadge>
      </Row>

      <UiText v-if="args && args.summary" size="sm">{{ args.summary }}</UiText>

      <Stack v-if="items.length > 0" gap="1">
        <Row v-for="(item, idx) in items" :key="idx" gap="2" align="center">
          <UiText size="xs" tone="muted">{{ item.label }}</UiText>
          <Spacer />
          <UiText size="xs" weight="semibold">{{ item.value }}</UiText>
        </Row>
      </Stack>

      <UiStatusLine v-if="errorMsg" state="error">{{ errorMsg }}</UiStatusLine>

      <Row v-if="replyLabel" justify="end">
        <UiButton
          variant="secondary"
          size="small"
          :busy="sending"
          :disabled="sending || Boolean(conversation && conversation.busy)"
          @click="sendReply"
        >
          {{ sending ? 'Sending…' : replyLabel }}
        </UiButton>
      </Row>
    </Stack>
  </Card>
</template>

<script>
export default {
  name: 'BasicChatCard',

  props: {
    args:         { type: Object, default: () => ({}) },
    raw:          { type: String, default: '' },
    streaming:    { type: Boolean, default: false },
    turn:         { type: Object, default: () => ({ key: '', at: '', latest: true }) },
    conversation: { type: Object, default: null },
    api:          { type: Object, default: null },
  },

  data() {
    return {
      sending:  false,
      errorMsg: '',
    };
  },

  computed: {
    items() {
      return Array.isArray(this.args && this.args.items) ? this.args.items : [];
    },
    replyLabel() {
      return String((this.args && this.args.replyLabel) || '').trim();
    },
  },

  methods: {
    async sendReply() {
      if (!this.conversation || this.sending) {
        return;
      }
      this.sending = true;
      this.errorMsg = '';
      try {
        const text = String((this.args && this.args.replyText) || this.replyLabel || 'Looks good.');
        await this.conversation.send(text);
      } catch (err) {
        this.errorMsg = (err && err.message) || String(err);
      } finally {
        this.sending = false;
      }
    },
  },
};
</script>
`;

const BASIC_CARD_CONTEXT = `Emit a \`\`\`workbench:status-card fenced JSON block when you want to present a compact structured summary with an optional quick-reply button.

Schema:
\`\`\`workbench:status-card
{
  "title": "Short heading",
  "badge": "Optional status label",
  "summary": "One or two sentences of context.",
  "items": [
    { "label": "Key", "value": "Value" }
  ],
  "replyLabel": "Optional quick reply button label",
  "replyText": "Optional message sent when clicked"
}
\`\`\`
`;

const MOCK_REVIEW_SOURCE = `<template>
  <Card>
    <Stack gap="3">
      <Row gap="2" align="center">
        <UiHeading :level="3">{{ title }}</UiHeading>
        <Spacer />
        <UiBadge tone="idle">{{ countLabel }}</UiBadge>
      </Row>

      <UiText v-if="mocks.length === 0" size="sm" tone="muted">
        No mocks were included in this block.
      </UiText>

      <Grid v-else :cols="mocks.length === 1 ? 1 : 2" gap="3">
        <Box
          v-for="mock in mocks"
          :key="mock.id"
          pad="3"
          bordered
          radius="card"
        >
          <Stack gap="2">
            <div class="mr-thumb" @click="openAnnotate(mock)">
              <UiImage
                v-if="resolvedUrls[mock.id]"
                :src="resolvedUrls[mock.id]"
                :alt="mock.label"
                height="180px"
                fit="contain"
                radius="xs"
              />
              <UiStatusLine v-else-if="failedUrls[mock.id]" state="error">
                Could not load image.
              </UiStatusLine>
              <UiSkeleton v-else height="180px" />
            </div>

            <UiText weight="semibold" size="sm">{{ mock.label }}</UiText>
            <UiText v-if="mock.notes" size="xs" tone="muted">{{ mock.notes }}</UiText>

            <Row justify="end">
              <UiSplitButton
                variant="secondary"
                small
                fit
                :options="actionsFor(mock)"
                :busy="sendingId === mock.id"
                :disabled="sendingId === mock.id"
                @pick="(actionId) => onCardAction(actionId, mock)"
              />
            </Row>
          </Stack>
        </Box>
      </Grid>

      <UiStatusLine v-if="errorMsg" state="error">{{ errorMsg }}</UiStatusLine>
    </Stack>
  </Card>
</template>

<script>
import { h } from 'vue';

const PEN_COLORS = [
  { id: '#e11d48', label: 'Red' },
  { id: '#2563eb', label: 'Blue' },
  { id: '#eab308', label: 'Yellow' },
  { id: '#16a34a', label: 'Green' },
];

const AnnotateModal = {
  name: 'MockAnnotateModal',

  props: {
    mock:         { type: Object, required: true },
    imageUrl:     { type: String, default: '' },
    conversation: { type: Object, default: null },
    api:          { type: Object, default: null },
    close:        { type: Function, default: () => {} },
  },

  data() {
    return {
      color:    PEN_COLORS[0].id,
      strokes:  [],
      active:   null,
      drawing:  false,
      comment:  '',
      sending:  false,
      errorMsg: '',
      imgEl:    null,
      canvasW:  640,
      canvasH:  360,
    };
  },

  mounted() {
    this.loadImage();
  },

  methods: {
    loadImage() {
      if (!this.imageUrl || typeof Image === 'undefined') {
        this.redraw();
        return;
      }
      const img = new Image();
      if (/^https?:/i.test(this.imageUrl)) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = () => {
        const natW = img.naturalWidth || 640;
        const natH = img.naturalHeight || 360;
        const scale = Math.min(1, 960 / Math.max(natW, 1));
        this.canvasW = Math.max(160, Math.round(natW * scale));
        this.canvasH = Math.max(120, Math.round(natH * scale));
        this.imgEl = img;
        this.$nextTick(() => this.redraw());
      };
      img.onerror = () => {
        this.imgEl = null;
        this.redraw();
      };
      img.src = this.imageUrl;
    },

    pointOf(event) {
      const canvas = this.$refs.canvas;
      if (!canvas) {
        return { x: 0, y: 0 };
      }
      const rect = canvas.getBoundingClientRect();
      const sx = rect.width ? (canvas.width / rect.width) : 1;
      const sy = rect.height ? (canvas.height / rect.height) : 1;
      return {
        x: (event.clientX - rect.left) * sx,
        y: (event.clientY - rect.top) * sy,
      };
    },

    onPointerDown(event) {
      const canvas = this.$refs.canvas;
      if (!canvas) {
        return;
      }
      try {
        canvas.setPointerCapture(event.pointerId);
      } catch {
        // Ignore if synthetic event lacks pointer capture support.
      }
      this.drawing = true;
      const pt = this.pointOf(event);
      this.active = { color: this.color, width: 4, points: [pt] };
      this.strokes = [...this.strokes, this.active];
      this.redraw();
    },

    onPointerMove(event) {
      if (!this.drawing || !this.active) {
        return;
      }
      this.active.points.push(this.pointOf(event));
      this.redraw();
    },

    onPointerUp() {
      this.drawing = false;
      this.active = null;
    },

    undo() {
      if (this.strokes.length === 0) {
        return;
      }
      this.strokes = this.strokes.slice(0, -1);
      this.redraw();
    },

    clear() {
      this.strokes = [];
      this.redraw();
    },

    redraw() {
      const canvas = this.$refs.canvas;
      if (!canvas || typeof canvas.getContext !== 'function') {
        return;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return;
      }
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (this.imgEl) {
        ctx.drawImage(this.imgEl, 0, 0, canvas.width, canvas.height);
      } else {
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const stroke of this.strokes) {
        if (!stroke.points || stroke.points.length === 0) {
          continue;
        }
        ctx.strokeStyle = stroke.color;
        ctx.lineWidth = stroke.width || 4;
        ctx.beginPath();
        ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
        for (let i = 1; i < stroke.points.length; i++) {
          ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
        }
        if (stroke.points.length === 1) {
          ctx.lineTo(stroke.points[0].x + 0.5, stroke.points[0].y + 0.5);
        }
        ctx.stroke();
      }
    },

    canvasToBlob() {
      return new Promise((resolve) => {
        const canvas = this.$refs.canvas;
        if (!canvas || typeof canvas.toBlob !== 'function') {
          resolve(null);
          return;
        }
        try {
          canvas.toBlob((blob) => resolve(blob || null), 'image/png');
        } catch {
          resolve(null);
        }
      });
    },

    async sendFeedback() {
      if (!this.conversation || this.sending) {
        return;
      }
      const note = String(this.comment || '').trim();
      if (!note && this.strokes.length === 0) {
        return;
      }
      this.sending = true;
      this.errorMsg = '';
      try {
        const blob = await this.canvasToBlob();
        const id = String(this.mock.id || 'mock').replace(/[^a-z0-9_-]/gi, '-');
        const label = String(this.mock.label || this.mock.id || 'Mock');
        const body = note
          ? \`Feedback on **\${ label }** (\${ this.mock.id }):\\n\${ note }\`
          : \`Annotated **\${ label }** (\${ this.mock.id }).\`;
        const opts = blob
          ? { attachments: [{ blob, filename: \`annotated-\${ id }.png\` }] }
          : undefined;
        await this.conversation.send(body, opts);
        this.close({ sent: true, id: this.mock.id });
      } catch (err) {
        this.errorMsg = (err && err.message) || String(err);
      } finally {
        this.sending = false;
      }
    },
  },

  render() {
    const ui = (this.api && this.api.ui) || {};
    const Stack = ui.Stack || 'div';
    const Row = ui.Row || 'div';
    const Spacer = ui.Spacer || 'span';
    const Box = ui.Box || 'div';
    const UiText = ui.UiText || 'p';
    const UiSegmented = ui.UiSegmented || 'div';
    const UiButton = ui.UiButton || 'button';
    const UiField = ui.UiField || 'div';
    const UiTextarea = ui.UiTextarea || 'textarea';
    const UiStatusLine = ui.UiStatusLine || 'p';

    const busy = Boolean(this.conversation && this.conversation.busy);
    const canSend = !this.sending && !busy && (Boolean(this.comment.trim()) || this.strokes.length > 0);

    return h(Stack, { gap: '3' }, {
      default: () => [
        h(UiText, { size: 'sm', tone: 'muted' }, {
          default: () => 'Draw on the mock and add a note. Your annotated image and note go straight back to your agent.',
        }),
        h(Row, { gap: '2', align: 'center', wrap: true }, {
          default: () => [
            h(UiSegmented, {
              modelValue:             this.color,
              options:                PEN_COLORS,
              label:                  'Pen color',
              'onUpdate:modelValue': (v) => {
                this.color = v;
              },
            }),
            h(Spacer),
            h(UiButton, {
              variant:  'secondary',
              size:     'small',
              disabled: this.strokes.length === 0,
              onClick:  this.undo,
            }, { default: () => 'Undo' }),
            h(UiButton, {
              variant:  'secondary',
              size:     'small',
              disabled: this.strokes.length === 0,
              onClick:  this.clear,
            }, { default: () => 'Clear' }),
          ],
        }),
        h(Box, { bordered: true, radius: 'card', pad: '2' }, {
          default: () => h('canvas', {
            ref:             'canvas',
            class:           'mr-canvas',
            width:           this.canvasW,
            height:          this.canvasH,
            onPointerdown:   this.onPointerDown,
            onPointermove:   this.onPointerMove,
            onPointerup:     this.onPointerUp,
            onPointercancel: this.onPointerUp,
          }),
        }),
        h(UiField, {
          label: 'Feedback',
          hint:  'Describe what to change or keep.',
        }, {
          default: () => h(UiTextarea, {
            modelValue:             this.comment,
            rows:                   3,
            placeholder:            'Move the status badge to the left of the title…',
            'onUpdate:modelValue': (v) => {
              this.comment = v;
            },
          }),
        }),
        this.errorMsg
          ? h(UiStatusLine, { state: 'error' }, { default: () => this.errorMsg })
          : null,
        h(Row, { justify: 'end' }, {
          default: () => h(UiButton, {
            variant:  'primary',
            busy:     this.sending,
            disabled: !canSend,
            onClick:  this.sendFeedback,
          }, { default: () => (this.sending ? 'Sending…' : 'Send feedback') }),
        }),
      ],
    });
  },
};

export default {
  name: 'MockReviewBlock',

  props: {
    args:         { type: Object, default: () => ({}) },
    raw:          { type: String, default: '' },
    streaming:    { type: Boolean, default: false },
    turn:         { type: Object, default: () => ({ key: '', at: '', latest: true }) },
    conversation: { type: Object, default: null },
    api:          { type: Object, default: null },
  },

  data() {
    return {
      resolvedUrls: {},
      failedUrls:   {},
      sendingId:    '',
      errorMsg:     '',
    };
  },

  computed: {
    title() {
      return String((this.args && this.args.title) || 'Mock review');
    },

    mocks() {
      const rawList = Array.isArray(this.args && this.args.mocks) ? this.args.mocks : [];
      return rawList
        .filter((item) => item && typeof item === 'object')
        .map((item, idx) => ({
          id:    String(item.id || \`mock-\${ idx + 1 }\`),
          label: String(item.label || item.id || \`Option \${ idx + 1 }\`),
          src:   String(item.src || item.path || ''),
          notes: String(item.notes || ''),
        }));
    },

    countLabel() {
      const n = this.mocks.length;
      return n === 1 ? '1 option' : \`\${ n } options\`;
    },
  },

  watch: {
    mocks: {
      immediate: true,
      handler(list) {
        this.resolveAll(list);
      },
    },
  },

  methods: {
    async resolveAll(list) {
      for (const mock of list) {
        if (!mock.src) {
          this.failedUrls = { ...this.failedUrls, [mock.id]: true };
          continue;
        }
        if (/^(?:data:|https?:|blob:)/i.test(mock.src)) {
          this.resolvedUrls = { ...this.resolvedUrls, [mock.id]: mock.src };
          continue;
        }
        if (!this.conversation || typeof this.conversation.readFileUrl !== 'function') {
          this.failedUrls = { ...this.failedUrls, [mock.id]: true };
          continue;
        }
        try {
          const url = await this.conversation.readFileUrl(mock.src);
          if (url) {
            this.resolvedUrls = { ...this.resolvedUrls, [mock.id]: url };
          } else {
            this.failedUrls = { ...this.failedUrls, [mock.id]: true };
          }
        } catch {
          this.failedUrls = { ...this.failedUrls, [mock.id]: true };
        }
      }
    },

    actionsFor() {
      const busy = Boolean(this.conversation && this.conversation.busy);
      return [
        { id: 'annotate', label: 'Annotate' },
        { id: 'approve', label: 'Approve this option', disabled: busy },
      ];
    },

    onCardAction(actionId, mock) {
      if (actionId === 'approve') {
        this.approveMock(mock);
      } else {
        this.openAnnotate(mock);
      }
    },

    async openAnnotate(mock) {
      if (!this.conversation || typeof this.conversation.openModal !== 'function') {
        return;
      }
      this.errorMsg = '';
      await this.conversation.openModal({
        title:     \`Annotate: \${ mock.label }\`,
        size:      'lg',
        component: AnnotateModal,
        props:     {
          mock,
          imageUrl: this.resolvedUrls[mock.id] || '',
        },
      });
    },

    async approveMock(mock) {
      if (!this.conversation || this.sendingId) {
        return;
      }
      this.sendingId = mock.id;
      this.errorMsg = '';
      try {
        await this.conversation.send(\`Approved **\${ mock.label }** (\${ mock.id }).\`);
      } catch (err) {
        this.errorMsg = (err && err.message) || String(err);
      } finally {
        this.sendingId = '';
      }
    },
  },
};
</script>

<style>
.mr-thumb {
  cursor: pointer;
}
.mr-canvas {
  display: block;
  width: 100%;
  max-width: 100%;
  height: auto;
  touch-action: none;
  cursor: crosshair;
}
</style>
`;

const MOCK_REVIEW_CONTEXT = `When presenting visual UI mocks or screenshots for the user to compare, annotate, or approve, emit a \`\`\`workbench:mock-review fenced JSON block pointing to workspace image paths (for example \`/workspace/artifacts/mock-a.png\`).

Schema:
\`\`\`workbench:mock-review
{
  "title": "Settings header options",
  "mocks": [
    {
      "id": "compact",
      "label": "Option A: Compact bar",
      "src": "/workspace/artifacts/mock-a.png",
      "notes": "Single-row header with inline status badge."
    },
    {
      "id": "split",
      "label": "Option B: Split header",
      "src": "/workspace/artifacts/mock-b.png",
      "notes": "Two-row header with subtitle and two-column body."
    }
  ]
}
\`\`\`

Each mock entry takes \`id\`, \`label\`, \`src\` (workspace image path), and optional \`notes\`. The user can click Annotate to draw feedback on the image and send the annotated PNG back to you, or choose Approve this option.
`;

const MOCK_REVIEW_SKILL = `Use this skill when presenting UI mocks, wireframes, or screenshots for review in a Workbench conversation.

## Preparing mocks
1. Save each option as a PNG or SVG under \`/workspace/artifacts/\` (for example \`/workspace/artifacts/mock-a.png\`).
2. Give every option a short, stable \`id\`, a clear \`label\`, its workspace image path in \`src\`, and concise \`notes\` explaining the key trade-off.

## Presenting options
Emit a \`\`\`workbench:mock-review fenced JSON block with \`title\` and \`mocks\`:

\`\`\`workbench:mock-review
{
  "title": "Short review title",
  "mocks": [
    {
      "id": "option-a",
      "label": "Option A: Compact",
      "src": "/workspace/artifacts/mock-a.png",
      "notes": "Single-row header with inline status badge."
    }
  ]
}
\`\`\`

## Handling replies
- **Annotated feedback:** When the user replies with an attached \`annotated-<id>.png\` image and a note, inspect the attached PNG to see what they circled or drew, combine it with their written feedback, and produce an updated mock or apply the requested code changes.
- **Approval:** When the user replies \`Approved **<label>** (<id>).\`, treat that option as the chosen direction and proceed with implementation.
`;

export const CHAT_HOOK_TEMPLATES = Object.freeze([
  Object.freeze({
    id:                 'basic-card',
    label:              'Blank chat block',
    description:        'A starter card with structured fields and a quick-reply button.',
    defaultSigil:       'status-card',
    defaultTitle:       'Status card',
    defaultDescription: 'Show a structured summary card with quick-reply actions.',
    defaultContext:     BASIC_CARD_CONTEXT,
    defaultSkill:       '',
    sampleArgs:         Object.freeze({
      title:      'Release check',
      badge:      'Ready',
      summary:    'All checks passed and the build is ready to review.',
      items:      [
        { label: 'Branch', value: 'feat/conv-hooks' },
        { label: 'Tests', value: '42 passed' },
      ],
      replyLabel: 'Looks good, proceed',
    }),
    source:             BASIC_CARD_SOURCE,
  }),
  Object.freeze({
    id:                 'mock-review',
    label:              'Mock review & annotate',
    description:        'Review image mocks, draw notes on a canvas, and send feedback back.',
    defaultSigil:       'mock-review',
    defaultTitle:       'Mock review & annotate',
    defaultDescription: 'Review image mocks, draw notes, and send feedback back.',
    defaultContext:     MOCK_REVIEW_CONTEXT,
    defaultSkill:       MOCK_REVIEW_SKILL,
    sampleArgs:         Object.freeze({
      title: 'Settings header options',
      mocks: [
        {
          id:    'compact',
          label: 'Option A: Compact bar',
          src:   SAMPLE_MOCK_A,
          notes: 'Single-row header with inline status badge.',
        },
        {
          id:    'split',
          label: 'Option B: Split header',
          src:   SAMPLE_MOCK_B,
          notes: 'Two-row header with subtitle and two-column body.',
        },
      ],
    }),
    source:             MOCK_REVIEW_SOURCE,
  }),
]);

/** Look up a `kind: 'chat'` starter template by id (`'mock-review'`, `'basic-card'`, or alias `'blank'`). */
export function getChatHookTemplate(id) {
  const key = String(id || '').trim().toLowerCase();

  if (key === 'mock-review') {
    return CHAT_HOOK_TEMPLATES[1];
  }

  return CHAT_HOOK_TEMPLATES.find((t) => t.id === key) || CHAT_HOOK_TEMPLATES[0];
}

function sanitizePreviewFilename(raw, idx = 0) {
  const base = String(raw || `attachment-${ idx + 1 }.png`)
    .replace(/^.*[\\/]/, '')
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .slice(0, 80);

  return base || `attachment-${ idx + 1 }.png`;
}

function previewPlaceholderSvg(filePath) {
  const label = String(filePath || 'image')
    .replace(/^.*[\\/]/, '')
    .replace(/[<>&"']/g, '')
    .slice(0, 48);

  return svgDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
  <rect width="640" height="360" fill="#f1f5f9"/>
  <rect x="20" y="20" width="600" height="320" rx="12" fill="#ffffff" stroke="#cbd5e1" stroke-width="2" stroke-dasharray="8 6"/>
  <text x="320" y="172" text-anchor="middle" font-family="system-ui, sans-serif" font-size="16" font-weight="600" fill="#334155">Preview image</text>
  <text x="320" y="200" text-anchor="middle" font-family="ui-monospace, monospace" font-size="13" fill="#64748b">${ label }</text>
</svg>
`);
}

/**
 * Create a preview-safe `HookConversationContext` for `HookEditPage.vue`.
 * Never posts to a real conversation or uploads to a pod; captures `send()` and `uploadAttachment()`
 * calls into `onPreviewAction` and delegates `openModal()` to `onPreviewModal`.
 */
export function createPreviewConversation(opts = {}) {
  const ctx = Object.freeze({
    id:        'preview',
    workspace: String(opts.workspace || ''),
    cli:       'claude',
    busy:      false,

    async send(text, sendOpts) {
      const list = Array.isArray(sendOpts?.attachments) ? sendOpts.attachments : [];
      const attachments = list.map((item, idx) => {
        const filename = sanitizePreviewFilename(item?.filename, idx);
        const blob = item?.blob;

        return {
          filename,
          size: Number(blob?.size) || 0,
          type: String(blob?.type || 'application/octet-stream'),
          path: `/workspace/.images/preview/${ filename }`,
        };
      });
      const paths = attachments.map((a) => a.path);

      opts.onPreviewAction?.({
        kind:      'send',
        text:      String(text ?? ''),
        draftOnly: Boolean(sendOpts?.draftOnly),
        attachments,
        at:        new Date().toISOString(),
      });

      return { ok: true, paths };
    },

    async uploadAttachment(blob, filename) {
      const safeName = sanitizePreviewFilename(filename, 0);
      const previewPath = `/workspace/.images/preview/${ safeName }`;
      let url = '';

      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && blob) {
        try {
          url = URL.createObjectURL(blob);
        } catch {
          url = '';
        }
      }
      opts.onPreviewAction?.({
        kind:        'upload',
        attachments: [{
          filename: safeName,
          size:     Number(blob?.size) || 0,
          type:     String(blob?.type || 'application/octet-stream'),
          path:     previewPath,
        }],
        at: new Date().toISOString(),
      });

      return { path: previewPath, url };
    },

    async readFileUrl(filePath) {
      const p = String(filePath || '').trim();

      if (!p) {
        return '';
      }
      if (/^(?:data:|https?:|blob:)/i.test(p)) {
        return p;
      }

      return previewPlaceholderSvg(p);
    },

    async openModal(modalOpts) {
      if (typeof opts.onPreviewModal !== 'function') {
        return undefined;
      }

      return opts.onPreviewModal({
        ...modalOpts,
        hookId:       opts.hookId || 'preview',
        hookTitle:    opts.hookTitle || opts.hookId || 'Preview',
        api:          opts.api,
        conversation: ctx,
      });
    },
  });

  return ctx;
}
