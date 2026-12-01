# Dev

Dev is a Rancher extension that makes it easy to develop for Rancher using Rancher and coding agents. It pairs isolated issue and pull request workspaces with on-demand Rancher and browser instances, progressive onboarding, and event-driven automations.

## Daily tasks

### Fix an issue

Pick an issue on **My Work**, watch the agent reproduce, root-cause, fix, and verify the change in an isolated workspace, inspect the diff, open a draft pull request, and assign a reviewer.

https://github.com/user-attachments/assets/8711eb43-fddf-4986-ba9f-e30889cf7d55

### Review a pull request

Start a multi-pass agent review from **My Work**, step through the drafted findings to approve, delete, or ask the agent to rewrite a comment in place, then submit the review to GitHub.

https://github.com/user-attachments/assets/00bb21ad-9e21-4a78-8048-d1690a541abe

### Automations

Dev watches GitHub, workspace stages, and Kubernetes resources so you can trigger workflows off events such as `issue.assigned`, `pr.review-requested`, `pr.pushed`, `pr.reviewed`, `stage.changed`, and `workspace.cost-update`. In daily use, automations already trigger initial issue fixes when assigned, initial pull request reviews, re-reviews when new commits are pushed, responses to review feedback, and per-workspace agent cost tracking.

https://github.com/user-attachments/assets/cb9b8499-a772-4ec3-91fa-59246950f265

### Edit Dev live and ship to stable

Ask an agent to edit **My Work** or any page in Dev. The top-left **Dev** button pulses when **Dev Live** has changes not yet in stable; switch to **Dev Live** to iterate on changes in place, then tell the agent `"ship it"` to publish and verify the new stable release.

https://github.com/user-attachments/assets/29fad406-f538-4e9e-87a0-42131f2b4a56

## Quick start install

Installing Dev from the extension repository in Rancher and running the one-click cluster setup.

https://github.com/user-attachments/assets/78ab4e20-4a1a-437c-ace6-b57f157d69bf

- **Requirement:** A single-node Rancher v2.10+ cluster (2+ CPUs, 8+ GiB memory, 30+ GiB free disk) with administrator access.
- **Who it is for:** Dev is meant for a Rancher that one person uses, and that person must be a Rancher administrator.

1. Open **Extensions -> Manage Repositories** and click **Add Repository** (or **Create** on Rancher v2.10-v2.14).
2. Copy these repository values and click **Create**:

```text
Name:      dev
Index URL: https://<owner>.github.io/dev-extension
```

3. Open **Extensions -> Available**, find **Dev**, and click **Install**.
4. Click **Reload** on the yellow banner at the top of the page.
5. Open **Dev** in the side menu and click **Set up Dev**.

## Progressive onboarding

Dev avoids an upfront setup wizard by asking for credentials in place only when a task needs them:

- **Immediate access:** **Tools** and **Notes** work right away before any credential is entered.
- **GitHub first:** **My Work** asks only for a GitHub token to load your issues and pull requests.
- **On-demand prompts:** Coding-agent sign-in (Claude Code), commit author and fork confirmation, and optional integrations (Jira, Confluence, Figma, AWS, VPN, SUSE registry) are requested in place the first time an action uses them, and can be updated anytime in **Settings -> Connections**.

## Agent tools

Workspaces and coding agents can attach or share on-demand tools from **Tools** or directly from the workspace terminal:

- **Dev server:** Live dashboard served from the workspace checkout.
- **Browser:** Shared Chromium with an isolated context per workspace and your GitHub session copied in.
- **Firefox:** Dedicated Firefox desktop instance driven over WebDriver BiDi.
- **Storybook:** Component gallery built from the workspace checkout.
- **Rancher:** Isolated Rancher instance running on an embedded k3s cluster.
- **E2E tests:** Cypress browser container for running end-to-end specs against the checkout.
- **Rancher (master):** Shared upstream `rancher/dashboard` master build updated on every push.
- **Workspace CLI:** Preinstalled `git`, `gh`, `jq`, `ripgrep`, `ffmpeg`, `imagemagick`, and `node` / `yarn` toolchains inside every workspace pod.
