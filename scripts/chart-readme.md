# Workbench

Fix issues and review pull requests in workspaces with coding agents, inside your own Rancher. Workbench pairs isolated issue and pull request workspaces with on-demand Rancher and browser instances, and asks for each credential only when a task first needs it.

## Install

1. Open **Extensions**, then the three-dot menu at the top right, then **Manage Repositories**, and click **Add Repository** (**Create** on Rancher v2.10 to v2.14).
__REPOSITORY_STEP__

3. Wait until the repository is **Active**, which takes a few seconds, then open **Extensions -> Available**, find **Workbench** and click **Install** (on v2.15 and later it is in the card's three-dot menu).
4. Click **Reload** at the top of the Extensions page, then open **Workbench** in the side menu and click **Set up Workbench**. If **Workbench** is not in the side menu after the reload, wait a few seconds and reload the page again.

## Requirements

- A single-node Rancher v2.10 or later (2+ CPUs, 8+ GiB memory, 30+ GiB free disk), used by one person who is a Rancher administrator.
- On a Rancher with a public certificate (for example Let's Encrypt), the global setting `agent-tls-mode` set to **System Store**. Workbench's setup checks it and can set it for you.

Rancher's install dialog says this extension loads before authentication. The chart sets `noAuth` so that Workbench can lay out Rancher's login page for phones; everything that talks to Rancher waits until you have signed in.
