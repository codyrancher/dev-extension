// Phase 6 Wave 1 (Builder B):
//   - P6.2: lte.ts workspace SA hardening (S31: automountServiceAccountToken: false, zero ClusterRole/edit
//           RoleBinding) and shared-PVC group permissions (S20: fsGroup: 1000, fsGroupChangePolicy: OnRootMismatch,
//           tree-owner g+rwX + setgid, umask 002).
//   - P6.5: UI primitives G1 (per-tab pulse in UiTabBar, UiTabSwitcher, UiActionSheet with reduced-motion fallback)
//           and G2 (badge / badgeTone in components/SplitButton.vue, re-exported as UiSplitButton).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  appsFromSource, renderApp, podOf, RELEASED,
} from './multiuser-p1-templates.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.join(here, '..');
const read = (file) => fs.readFileSync(path.join(PKG, file), 'utf8');
const APPS = appsFromSource();

// ── P6.2: lte.ts pod security (S31 & S20) ───────────────────────────────────────────────────────

test('P6.2 S31: lteWorkspaceApp emits automountServiceAccountToken: false and zero ClusterRole/edit RoleBinding', () => {
  for (const image of [RELEASED, '']) {
    const app = APPS.lteWorkspaceApp(image, { projectId: 'local:p-alice' });
    const rbacYaml = app.spec.templates.find((t) => t.name === 'rbac.yaml').content;
    const depYaml = app.spec.templates.find((t) => t.name === 'deployment.yaml').content;

    // rbac.yaml keeps only the ServiceAccount with automountServiceAccountToken: false and no RoleBinding/edit.
    assert.match(rbacYaml, /kind: ServiceAccount/);
    assert.match(rbacYaml, /name: dev-workspace/);
    assert.match(rbacYaml, /automountServiceAccountToken: false/);
    assert.doesNotMatch(rbacYaml, /kind: RoleBinding/, 'S31: no RoleBinding in lteWorkspaceApp rbac.yaml');
    assert.doesNotMatch(rbacYaml, /kind: ClusterRole/, 'S31: no ClusterRole reference in lteWorkspaceApp rbac.yaml');
    assert.doesNotMatch(rbacYaml, /name: edit/, 'S31: no edit role in lteWorkspaceApp rbac.yaml');

    // Deployment pod spec sets automountServiceAccountToken: false.
    assert.match(depYaml, /automountServiceAccountToken: false/);
    const rendered = renderApp(app);
    const pod = podOf(rendered);

    assert.equal(pod.automountServiceAccountToken, false, `image=${ image || 'legacy' }: pod automountServiceAccountToken`);
    assert.equal(rendered.some((o) => o.kind === 'RoleBinding'), false, 'S31: rendered app emits zero RoleBindings');
  }
});

test('P6.2 S20: lteWorkspaceApp sets fsGroup 1000 (OnRootMismatch), tree-owner group-writable + setgid, and umask 002', () => {
  const rendered = renderApp(APPS.lteWorkspaceApp(RELEASED, { projectId: 'local:p-alice' }));
  const pod = podOf(rendered);

  assert.deepEqual(pod.securityContext, {
    fsGroup:             1000,
    fsGroupChangePolicy: 'OnRootMismatch',
  });

  const initScript = pod.initContainers.find((c) => c.name === 'tree-owner').command[2];
  const mainScript = pod.containers.find((c) => c.name === 'workspace').command[2];

  // tree-owner makes workspace dirs group-writable + setgid as uid 1000 (no CAP_FOWNER needed) and uses umask 002.
  assert.match(initScript, /setpriv --reuid=1000 --regid=1000 --clear-groups chmod g\+rwXs \$WS/);
  assert.match(initScript, /chmod -R g\+rwX "\$1" && find "\$1" -xdev -type d -exec chmod g\+s \{\} \+/);
  assert.match(initScript, /umask 002/);
  assert.equal(spawnSync('sh', ['-n', '-c', initScript]).status, 0, 'tree-owner script parses with sh -n');

  // Workspace container boot sets umask 002 so owner writes stay group-writable for collaborators.
  assert.match(mainScript, /umask 002/);
  assert.equal(spawnSync('sh', ['-n', '-c', mainScript]).status, 0, 'workspace script parses with sh -n');
});

// ── P6.5: UI primitives G1 & G2 ─────────────────────────────────────────────────────────────────

test('P6.5 G1: UiTabBar, UiTabSwitcher, and UiActionSheet support per-tab pulse with reduced-motion fallback inside ui/', () => {
  const tabBar = read('ui/base/UiTabBar.vue');
  const switcher = read('ui/base/UiTabSwitcher.vue');
  const sheet = read('ui/base/UiActionSheet.vue');

  // UiTabBar: pulses unselected tab with dev-unseen, clears when selected, still tint + 1px accent edge under reduced motion.
  assert.match(tabBar, /'ui-tab-bar__tab--pulse': !!tab\.pulse && tab\.id !== modelValue/);
  assert.match(tabBar, /&--pulse\s*\{[\s\S]*?animation:\s*dev-unseen/);
  assert.match(tabBar, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.ui-tab-bar__tab--pulse[\s\S]*?animation:\s*none[\s\S]*?inset 0 0 0 1px var\(--dev-accent\)/);

  // UiTabSwitcher: pulses face when a non-current tab pulses and sheet is closed; passes pulse to UiActionSheet items.
  assert.match(switcher, /hasPulse\(\)\s*\{[\s\S]*?this\.tabs\.some\(\(t\) => !!t\.pulse && t\.id !== this\.modelValue\)/);
  assert.match(switcher, /pulse:\s*!!t\.pulse && t\.id !== this\.modelValue/);
  assert.match(switcher, /'ui-tab-switcher__button--pulse': hasPulse && !open/);
  assert.match(switcher, /\.ui-tab-switcher__button--pulse\s*\{[\s\S]*?animation:\s*dev-unseen/);
  assert.match(switcher, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.ui-tab-switcher__button--pulse[\s\S]*?animation:\s*none[\s\S]*?inset 0 0 0 1px var\(--dev-accent\)/);

  // UiActionSheet: pulses non-current row with dev-unseen and reduced-motion fallback.
  assert.match(sheet, /'ui-action-sheet__row--pulse': !!row\.pulse && row\.id !== current/);
  assert.match(sheet, /\.ui-action-sheet__row--pulse\s*\{[\s\S]*?animation:\s*dev-unseen/);
  assert.match(sheet, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.ui-action-sheet__row--pulse[\s\S]*?animation:\s*none[\s\S]*?inset 0 0 0 1px var\(--dev-accent\)/);
});

test('P6.5 G2: SplitButton (re-exported as UiSplitButton) supports badge and badgeTone props', () => {
  const split = read('components/SplitButton.vue');
  const baseIndex = read('ui/base/index.ts');

  assert.match(baseIndex, /export \{ default as UiSplitButton \} from '\.\.\/\.\.\/components\/SplitButton\.vue';/);

  // Props: badge and badgeTone with the four tones.
  assert.match(split, /badge:\s*\{[\s\S]*?type:\s*\[String, Number\]/);
  assert.match(split, /badgeTone:\s*\{[\s\S]*?default:\s*'neutral'[\s\S]*?\['neutral', 'accent', 'attention', 'danger'\]\.includes\(v\)/);

  // Computed hasBadge excludes empty/null/undefined/0.
  assert.match(split, /hasBadge\(\)\s*\{[\s\S]*?this\.badge !== '' && this\.badge !== null && this\.badge !== undefined && this\.badge !== 0/);

  // Rendered after split-btn__text, hidden while spinning/done, aria-hidden="true".
  const textIdx = split.indexOf('class="split-btn__text"');
  const badgeIdx = split.indexOf('class="split-btn__badge"');

  assert.ok(textIdx > 0 && badgeIdx > textIdx, 'badge renders after face label text');
  assert.match(split, /v-if="hasBadge && !spinning && !done"[\s\S]*?class="split-btn__badge"[\s\S]*?:class="`split-btn__badge--\$\{ badgeTone \}`"[\s\S]*?aria-hidden="true"/);

  // Styles for all four tones using design tokens (--status-input for attention, --status-error for danger).
  assert.match(split, /&--neutral\s*\{/);
  assert.match(split, /&--accent\s*\{[\s\S]*?--dev-accent/);
  assert.match(split, /&--attention\s*\{[\s\S]*?--status-input/);
  assert.match(split, /&--danger\s*\{[\s\S]*?--status-error/);
});
