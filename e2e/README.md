# Dev Extension Standard-Mode E2E & Fresh-Install Validation

Zero-dependency Node 24 + CDP end-to-end validation suite for the Dev extension's **standard mode**,
plus a clean-Rancher fresh-install validator and optional presentation video recorder.

## 1. Validate Standard-Mode Features (Live or Installed)

Uses the cluster's shared Chromium in an isolated browser context, through dev-api's proof-checked relay
(`$DEV_PROOF_API/browser/cdp`, which a command run with `dev-shell` has), or any Chrome named in `E2E_CDP`
(for example one started with `--remote-debugging-port=9222`). The shared browser itself admits only dev-api.

```bash
# Against this cluster's Rancher using your live token (~/.rancher/env)
node e2e/run.mjs --channel live

# Run a single feature spec
node e2e/run.mjs --channel live --spec 05-notes

# Record presentation videos (MP4) + screenshots of every feature
node e2e/run.mjs --channel live --record --out e2e/artifacts/demo

# Also validate mobile layout (390x844)
node e2e/run.mjs --channel live --mobile

# Visual parity (desktop 1440x900 + mobile 390x844, stable vs live) + DOM invariants
node e2e/visual-parity.mjs --route my-work,conversations
```

### Specs Included

| Spec | What it validates |
| --- | --- |
| `01-shell-nav` | Top bar Dev menu, sidebar nav (My Work, Tools, Automations, Notes, Settings), mobile drawer, Conversations speech-bubble icon, no lowercase header title |
| `02-my-work` | My Work tabs, desktop single primary action, mobile card layout + SplitButton, unified Pager |
| `03-workspaces` | Workspaces list, Workspace detail view (stage steps, chat pane, cost footer), create-workspace modal |
| `04-automations` | Automations/Events/Runs tabs, New automation button across tabs, editor templates & triggers |
| `05-notes` | Notes page (title, search, labels, backup status) + scratch note create/edit/reload/delete round-trip |
| `06-tools` | Tools catalog, shared browser contexts, Rancher instances |
| `07-skills` | Skills loaded from `ai-skills-priv`, filter/search, open skill & view `SKILL.md` |
| `08-settings` | Credentials status, team list, CLI defaults, comment style |

## 2. Validate Fresh Install on a Clean Rancher

```bash
# Option A: Validate against an existing clean Rancher instance
node e2e/fresh-install.mjs \
  --url https://<clean-rancher-host> \
  --password <admin-password> \
  --kubeconfig /path/to/clean.kubeconfig \
  --version 0.3.853

# Option B: Provision a brand-new EC2 Rancher via rancher-ec2.mjs, install, validate, and tear down
RANCHER_EC2_CREDENTIAL=cc-xxxxx node e2e/fresh-install.mjs \
  --ec2 fresh-check-1 \
  --version 0.3.853 \
  --record

# Option C: Spin up a local Docker rancher/rancher container (on a workstation/CI with Docker)
node e2e/fresh-install.mjs --docker --version 0.3.853
```

Pass `--keep` with `--ec2` or `--docker` to leave the clean Rancher running after the check.
