# Dev

Dev is a Rancher extension for fixing issues and reviewing pull requests in isolated workspaces with coding agents, alongside shared developer tools such as on-demand Rancher and Kubernetes instances, browser previews, and notes. Once you install the extension from Rancher's **Extensions** page, Dev checks your cluster, sets up its own services, and guides you through your first issue fix and code review inside the UI.

## See it in action

### 1. Install Dev on a fresh Rancher

Adding the extension repository in Rancher, installing Dev, and running the one-click cluster setup to reach **My Work**.

https://github.com/user-attachments/assets/21dda42d-e2ca-41df-a96e-3e0766bc528f

### 2. Fix your first issue

Picking an issue from **First steps** on **My Work**, having the coding agent reproduce and fix it in an isolated workspace, reviewing the diff and verification report, and opening a draft pull request.

https://github.com/user-attachments/assets/b7099563-40e2-49af-ac62-a53427de2f4e

### 3. Review your first pull request

Starting a pull request review from **My Work**, inspecting the agent's draft findings and evidence, keeping or editing the ones you agree with, and posting the review to GitHub.

https://github.com/user-attachments/assets/b0c10d93-5ef3-4557-bfe5-e84458f621a6

## Install

### Prerequisites

- **Cluster:** A **single-node Rancher v2.10 or newer** (for example, Rancher in Docker or a one-node K3s or RKE2 cluster) where you are signed in with a **Rancher administrator** account. Multi-node Rancher clusters are not supported and setup will refuse them with an explanation.
- **Node size:** A minimum floor of **2 CPUs, 8 GiB of memory, and 30 GiB of free disk** (**4 CPUs, 16 GiB of memory, and 60 GiB of free disk** recommended when running multiple workspaces).
- **Network:** Outbound HTTPS from the Rancher node to the extension chart site, Docker Hub (`docker.io`), and `lscr.io` to pull container images (about 1.5 GB on a cold node).

### Install steps in Rancher

1. **Complete Rancher's first login (brand-new Rancher only):** If your Rancher instance is brand new, sign in with the bootstrap password and complete Rancher's first-login **Server URL** and **EULA** page before opening **Extensions**.
2. **Add the extension repository:** In Rancher's side menu, open **Extensions**, open the three-dots menu at the top right, and choose **Manage Repositories** (**Extensions -> Manage Repositories**). Click **Add Repository** on Rancher v2.15+ (or **Create** on Rancher v2.10-v2.14), enter any name (such as `dev`), keep the target as a Helm HTTP(S) index URL with Authentication set to **None**, paste the chart repository Index URL, and save. Wait a few seconds for the row to show **Active**.
3. **Install Dev:** Return to **Extensions -> Available**, find **Dev**, and click **Install**. Rancher's confirmation dialog notes that the extension is loaded before authentication (`noAuth`): Dev loads on the login page only to fit Rancher's login screen to a phone, and creates nothing before an administrator starts setup. Confirm **Install**.
4. **Reload Rancher when prompted:** When Rancher shows its yellow **"Extensions changed - reload required"** banner at the top of the page after clicking **Install**, click **Reload** so the browser loads the Dev extension.
5. **Finish setup in Dev:** Click **Open Dev** on the **"Dev is installed."** notice (or open **Dev** from Rancher's side menu). Dev runs read-only checks on the node, shows what it will create, and sets up its services when you click **Set up Dev**.

## First run and credentials

### One credential to start, the rest only when needed

- **Immediate tools:** Opening Dev for the first time lands on **My Work** without popping up a modal. **Tools** and **Notes** work right away before any token or credential is entered.
- **GitHub first:** First run only asks you to click **Connect GitHub** on **My Work** to load your pull requests and issues. The prompt opens GitHub's token page with the needed permissions pre-filled, checks the token live, and saves it to your own user storage on the Rancher.
- **Requested in place on demand:** Every other credential is requested in place only at the moment you first use a feature that needs it:
  - **Coding-agent sign-in** (Claude Code by default) when you start your first issue fix, pull request review, or agent chat.
  - **Commit author, fork, and agent attribution confirmation** on a single confirmation sheet right before your first issue fix starts.
  - **Optional integrations** (Jira, Confluence, Figma, AWS for cloud Ranchers and clusters, VPN, SUSE registry for Prime images, and GitHub backup for Notes) only when you trigger an action that uses them.
- **Manage anytime:** You can check, replace, or remove any saved credential at any time in **Settings -> Connections**.

### Guided first issue fix and first code review

- Once GitHub is connected, **First steps** at the top of **My Work** walks you through fixing your first issue, reviewing your first pull request, and asking Dev's agent in the side panel via **Ask Dev** in the top bar.
- Both flows stop for your inspection before anything is sent to GitHub:
  - **First issue fix:** Stops on **The fix is ready for you** so you can inspect the agent's verification report and diff before clicking **Open draft pull request**.
  - **First pull request review:** Drafts review findings and evidence for you to keep, edit, or delete before you pick a verdict and post the review to GitHub.

## Updates, rollback, and removal

### Updating and going back

- **Release notifications and summaries:** Administrators are notified in Dev's inbox bell and in **Settings -> Dev version** when a newer release is available in the chart repository, alongside a plain-English summary of what changed and whether the update restarts the coding agent.
- **Automatic 10-minute verification and rollback:** Clicking **Update** installs the release and rolls Dev's services one at a time. After the page reloads, Dev verifies that all services start cleanly within 10 minutes; if a service fails to start, Dev automatically rolls back to the previous version and pauses automatic updates.
- **Manual rollback:** Administrators can also roll back manually at any time in **Settings -> Dev version** by clicking **Go back** (for example, **Go back to `<version>`**), or browse past release summaries in **Version history**.

### Recovery when a broken UI bundle cannot load

If a newly installed extension UI bundle ever fails to load in the browser before Dev's own pages can draw, open Rancher's **Extensions** page, select **Dev**, and install the previous version from the version dropdown (or uninstall the extension plugin there).

### Removing Dev cleanly

To remove Dev and all of its in-cluster services, workspaces, and node files, use **Settings -> Remove Dev** inside Dev before uninstalling the extension plugin. Clicking Rancher's **Uninstall** button on the **Extensions** page alone removes only the UI plugin while leaving Dev's background services running (reinstalling the plugin lets you adopt or remove them cleanly).
