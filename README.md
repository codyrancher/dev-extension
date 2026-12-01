# Workbench

Workbench is a Rancher extension that makes it easy to develop for Rancher using Rancher and coding agents. It pairs isolated issue and pull request workspaces with on-demand Rancher and browser instances, progressive onboarding, and event-driven automations.

## Daily tasks

### Fix an issue

Pick an issue on **My Work**, watch the agent reproduce, root-cause, fix, and verify the change in an isolated workspace, inspect the diff, open a draft pull request, and assign a reviewer.

https://github.com/user-attachments/assets/8711eb43-fddf-4986-ba9f-e30889cf7d55

### Review a pull request

Start a multi-pass agent review from **My Work**, step through the drafted findings to approve, delete, or ask the agent to rewrite a comment in place, then submit the review to GitHub.

https://github.com/user-attachments/assets/00bb21ad-9e21-4a78-8048-d1690a541abe

### Automations

Workbench watches GitHub, workspace stages, and Kubernetes resources so you can trigger workflows off events such as `issue.assigned`, `pr.review-requested`, `pr.pushed`, `pr.reviewed`, `stage.changed`, and `workspace.cost-update`. In daily use, automations already trigger initial issue fixes when assigned, initial pull request reviews, re-reviews when new commits are pushed, responses to review feedback, and per-workspace agent cost tracking.

https://github.com/user-attachments/assets/cb9b8499-a772-4ec3-91fa-59246950f265

### Edit Workbench live and ship to stable

Ask an agent to edit **My Work** or any page in Workbench. The top-left **Workbench** menu pulses when **Workbench Live** has changes not yet in stable; switch to **Workbench Live** to iterate on changes in place, then tell the agent `"ship it"` to publish and verify the new stable release.

https://github.com/user-attachments/assets/29fad406-f538-4e9e-87a0-42131f2b4a56

## Quick start install

Installing Workbench from its GitHub repository in Rancher and running the one-click cluster setup.

https://github.com/user-attachments/assets/78ab4e20-4a1a-437c-ace6-b57f157d69bf

- **Requirement:** A single-node Rancher v2.10+ cluster (2+ CPUs, 8+ GiB memory, 30+ GiB free disk) with administrator access.
- **Who it is for:** Workbench is meant for a Rancher that one person uses, and that person must be a Rancher administrator.
- **Public certificate:** On a Rancher with a public certificate (for example Let's Encrypt), set the global setting `agent-tls-mode` to **System Store**. Workbench's setup checks it and can set it for you.

1. Open **Extensions**, then the three-dot menu at the top right, then **Manage Repositories**, and click **Add Repository** (**Create** on Rancher v2.10 to v2.14).
2. For **Target**, choose **Git Repository** (on v2.10 to v2.13, *Git repository containing Helm chart or cluster template definitions*), copy these values and click **Add Repository** (**Create** on v2.10 to v2.14):

```text
Name:          workbench
Git Repo URL:  https://github.com/codyrancher/dev-extension
Git Branch:    charts
```

3. Wait until the repository is **Active** (it shows a red *Downloading* for up to three minutes first), then open **Extensions -> Available**, find **Workbench**, and click **Install**.
4. Click the **Reload** button at the top of the Extensions page (*Extensions changed - reload required*).
5. Open **Workbench** in the side menu and click **Set up Workbench**.

- **Why Rancher says it loads before authentication:** the chart sets `noAuth` so that Workbench can lay out Rancher's login page for phones; everything that talks to Rancher waits until you have signed in.
- **Skills:** Agents follow the skills in the public `codyrancher/ai-skills` repository by default; **Settings -> Skills** can point them at another.
- **Apps Plus:** Setup adds **Apps Plus** to Rancher's side menu: the templates Workbench makes workspaces, tools and test Ranchers from, which you can read or change there. Its **App builder** makes a template from resources you pick.

## Progressive onboarding

Workbench avoids an upfront setup wizard by asking for credentials in place only when a task needs them:

- **Immediate access:** **Tools** and **Notes** work right away before any credential is entered.
- **GitHub first:** **My Work** asks only for a GitHub token to load your issues and pull requests.
- **On-demand prompts:** Coding-agent sign-in (Claude Code), commit author and fork confirmation, and optional integrations (Figma, AWS) are requested in place the first time an action uses them, and can be updated anytime in **Settings -> Connections**.
- **SUSE lab connections:** Jira, Confluence, VPN and the SUSE registry are for SUSE's lab, and stay hidden unless **Show SUSE lab connections** is turned on in **Settings**.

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
