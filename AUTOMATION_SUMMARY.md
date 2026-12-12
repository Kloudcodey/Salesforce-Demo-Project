# Simple Summary of Project Automation

*(GitHub Actions, Git Hooks, and Scripts in Plain Words)*

This document explains all the automatic tools in this project in simple words:
- **GitHub Actions** are automatic tasks that run on GitHub's computers when code is merged or a pull request is opened.
- **Git Hooks** are automatic checks and actions that run on your own computer when you save work, switch branches, or pull updates.
- **Shell and Helper Scripts** are the instruction files that run those checks, connect tools, and display progress updates.

---

## Quick Overview

| Type | What It Does | Folder | Count |
| :--- | :--- | :--- | :--- |
| **GitHub Actions** | Runs automatic tasks on GitHub | `.github/workflows/` | 4 workflows (+ 3 helper scripts in `.github/scripts/`) |
| **Git Hooks** | Runs automatic tasks on your computer during Git actions | `.githooks/` & `.husky/` | 4 hooks (+ 1 org-finder script, plus 1 Salesforce CLI guard) |
| **Shell & Automation Scripts** | Runs setup, monitoring, and command-line tasks | `.githooks/`, `.husky/`, `.github/`, `scripts/` | Shell scripts (`sh`/`bash`) + Node.js scripts |

---

## 1. GitHub Actions

GitHub Actions run automatically on GitHub's servers. There are **4 workflows** in `.github/workflows/`:

### 1.1 Validate and Deploy to Production
- **File:** `.github/workflows/validate-and-deploy-main.yml`
- **When it runs:** Automatically when changes are merged or pushed to the `main` branch (skipped if only markdown docs, hooks, or tool config files changed). It can also be started manually from GitHub to either validate only or validate and deploy.
- **What it does:**
  1. Finds only the Salesforce files that were added, changed, or deleted since the last successful deployment. If an earlier deployment failed or was cancelled, it includes those missed changes too.
  2. Runs code style checks (`eslint`) and component tests (`sfdx-lwc-jest`).
  3. Logs into the live Production Salesforce org using the saved `SF_PROD_AUTH_URL` secret.
  4. Runs a test validation on Production along with Apex tests to verify nothing fails.
  5. If validation succeeds, deploys the changes to Production and posts a summary report with test results and code coverage.

### 1.2 Sync Branches with Main
- **File:** `.github/workflows/Sync-Branches-with-Main.yml`
- **When it runs:** Automatically whenever `main` receives new updates, or manually when triggered on Linux, macOS, or Windows.
- **What it does:**
  - Checks all other remote branches on GitHub (excluding `main` and `gh-pages`) and merges the latest `main` updates into each branch so every branch stays current.
  - If a branch has conflicting changes, it stops the merge on that branch safely, leaves it untouched, and lists it in the summary report.

### 1.3 Apply Pull Request Template
- **File:** `.github/workflows/auto-pr-template.yml`
- **When it runs:** Automatically when a new Pull Request is opened.
- **What it does:**
  - Checks the source branch name (`feature`, `bugfix`, `hotfix`, or `release`) and fills the Pull Request description with the matching template from `.github/PULL_REQUEST_TEMPLATE/`.
  - Leaves the description untouched if the author already wrote custom text.

### 1.4 PR Branch Checklist
- **File:** `.github/workflows/pr-branch-checklist.yml`
- **When it runs:** Automatically when a new Pull Request is opened from a `feature`, `bugfix`, or `hotfix` branch.
- **What it does:**
  - Adds a branch-specific checklist (covering Apex tests, Sandbox testing, permission sets, or dry-run checks) to the bottom of the Pull Request description so reviewers and developers can track required steps before merging.

### Helper Scripts Used by GitHub Actions (`.github/scripts/`)
- **`sf-delta.js`:** Compares commits to find only the changed or deleted Salesforce files and arranges them into 7 ordered deployment stages (Objects and Fields, Permission Sets, Apex Classes, UI Components, Page Layouts, Lightning Pages, and Others).
- **`sf-run-delta.js`:** Runs the Salesforce `validate` or `deploy` command for those changed files, prepares deletion manifests for removed files, and chooses the matching Apex test classes to run.
- **`sf-deploy-report.js`:** Reads the Salesforce command result and creates a clean summary table and code coverage breakdown on GitHub.

---

## 2. Git Hooks

Git Hooks run automatically on your computer when you use Git. The main hook files live in **`.githooks/`**, and **`.husky/`** contains short forwarding files (`pre-commit`, `post-checkout`, `post-merge`, `post-rewrite`) that point to `.githooks/`.

### 2.1 `pre-commit`
- **Files:** `.githooks/pre-commit` (and `.husky/pre-commit`)
- **When it runs:** Right before a `git commit` is saved.
- **What it does:** Finds Node.js and `npm` on your computer and runs `npm run precommit` (`lint-staged`), which checks changed JavaScript files in Aura and Lightning Web Components with `eslint` and runs related LWC unit tests before allowing the commit.

### 2.2 `post-checkout`
- **Files:** `.githooks/post-checkout` (and `.husky/post-checkout`), using `.githooks/resolve-org.js`
- **When it runs:** Whenever you switch Git branches.
- **What it does:**
  - Automatically sets your default Salesforce org based on the branch you switched to:
    - `main` sets the **Production** org.
    - `develop`, `feature`, `bugfix`, `hotfix`, and `release` branches set the **Sandbox** org.
  - Uses `.githooks/resolve-org.js` to locate the right authenticated org on your computer (checking environment variables, `.env`, local `git config`, `config/orgs.json`, or auto-detecting from your logged-in Salesforce orgs).
  - Also links the project's local Salesforce CLI plugin if it is not linked yet.

### 2.3 `post-merge`
- **Files:** `.githooks/post-merge` (and `.husky/post-merge`)
- **When it runs:** Right after you pull or merge new updates onto the `main` branch.
- **What it does:** Starts `scripts/watch-main-cicd.js` so you can see live progress of the Production validation and deployment running on GitHub Actions. It skips itself on GitHub Actions servers or if `SF_DISABLE_PULL_WATCH=1` is set.

### 2.4 `post-rewrite`
- **Files:** `.githooks/post-rewrite` (and `.husky/post-rewrite`)
- **When it runs:** After a `git rebase`.
- **What it does:** Calls `.githooks/post-merge` so the live CI/CD progress monitor still runs after pulling updates with rebase.

### Related Salesforce CLI Hook (`prerun.js`)
- **File:** `scripts/sf-plugin/src/hooks/prerun.js`
- **When it runs:** Right before running `sf deploy`, `sf project deploy start`, or `sf project deploy quick`.
- **What it does:** On Sandbox branches (`develop`, `feature`, `bugfix`, `hotfix`, `release`), it stops the deployment if you have uncommitted files or unpushed commits, reminding you to commit and push to GitHub before deploying to Sandbox.

---

## 3. Shell Scripts & Automation Scripts

There are **no standalone `.sh` files** in the `scripts/` folder. Instead, the project uses POSIX shell scripts in the hook folders, Bash scripts inside GitHub Actions, and Node.js helper scripts in `scripts/`.

### 3.1 Shell Scripts in `.githooks/` and `.husky/` (`#!/bin/sh`)
- **Files:** `pre-commit`, `post-checkout`, `post-merge`, and `post-rewrite` inside both `.githooks/` and `.husky/`.
- **What they do:** They locate `node`, `npm`, and `sf` across Windows, macOS, and Linux paths (including when Git is triggered from visual editors) and run the corresponding hook script.

### 3.2 Bash Scripts Inside GitHub Actions (`.github/workflows/`)
- **Where:** Inside `Sync-Branches-with-Main.yml` and `validate-and-deploy-main.yml`.
- **What they do:**
  - In `Sync-Branches-with-Main.yml`, the Bash script discovers all remote branches, merges `main` into each branch, aborts cleanly on conflicts, and prints the sync table.
  - In `validate-and-deploy-main.yml`, the Bash scripts calculate which commits to compare, install dependencies, decode and load the `SF_PROD_AUTH_URL` credential, and invoke the validation and deployment scripts.

### 3.3 Setup, Monitoring, and CLI Scripts (`scripts/`)
- **`scripts/setup-sf-plugin.js`:** Runs during `npm install` (or `npm run sf:setup`) to register the project's custom `sf` commands (`sf deploy`, `sf validate`, `sf testing`) on your computer.
- **`scripts/setup-vscode-extension.js`:** Runs during `npm install` (or `npm run vscode:setup`) to build and install the project's VS Code extension.
- **`scripts/vscode-cicd-watch/extension.js`:** A small VS Code extension that watches for `.git/main-cicd-watch.json` and opens a `Main CI/CD` terminal tab automatically when you pull `main` from VS Code.
- **`scripts/watch-main-cicd.js`:** Polls GitHub Actions after pulling `main` (or when running `npm run cicd:watch`) and displays a live progress bar, deployed/validated metadata tables, Apex test summaries, and code coverage results.
- **`scripts/doctor-cicd-watch.js`:** Checks whether Node.js, Git `core.hooksPath`, hook files, VS Code CLI, the watcher extension, and GitHub CLI login are working properly, and repairs common issues when run with `--fix`.
- **`scripts/sf-plugin/src/commands/` (`deploy.js`, `validate.js`, `testing.js`, `utils.js`):** Adds `sf deploy`, `sf validate`, and `sf testing` commands to simplify deploying, validating, and running Apex tests on specific folders or files.
- **`package.json` scripts:** Provides short commands for linting (`npm run lint`), running LWC unit tests (`npm run test`), formatting code (`npm run prettier`), configuring hooks (`npm run hooks:setup`), and watching Production CI/CD (`npm run cicd:watch`).
