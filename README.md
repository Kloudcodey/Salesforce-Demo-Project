# DemoProject (`Salesforce-Demo-Project`)

**Technical Excellence Programme — Initiative 2: Engineering Process Improvement**

This guide explains how **DemoProject** (GitHub repository `Salesforce-Demo-Project`) moves Salesforce code and metadata changes from a developer's VS Code workstation to a **Salesforce Sandbox** and to **Salesforce Production**. It is intended for Salesforce administrators and developers.

> **Scope Note:** The repository has six branches: `main`, `develop`, `feature`, `bugfix`, `hotfix`, and `release`. The `main` branch is for **Production**; all other branches are for **Sandbox**. Everything documented here reflects the project configuration (`.github/`, `.githooks/`, `.husky/`, `.vscode/`, and `deploy-all.ps1`).

---

## Contents

1. [CI/CD Concepts and Architecture](#1-cicd-concepts-and-architecture)
2. [Developer Workstation: VS Code and Salesforce CLI](#2-developer-workstation-vs-code-and-salesforce-cli)
3. [GitHub Repository and Source Control](#3-github-repository-and-source-control)
4. [Branching, Pull Requests, and Code Review](#4-branching-pull-requests-and-code-review)
5. [GitHub Actions: Automation](#5-github-actions-automation)
6. [Salesforce Environments: Sandbox and Production](#6-salesforce-environments-sandbox-and-production)
7. [Production Deployment with `deploy-all.ps1`](#7-production-deployment-with-deploy-allps1)
8. [Testing and Local Quality Checks](#8-testing-and-local-quality-checks)
9. [Implementation Checklist](#9-implementation-checklist)
10. [Glossary](#10-glossary)
11. [Official Documentation and References](#11-official-documentation-and-references)

---

## 1. CI/CD Concepts and Architecture

**CI/CD** stands for **Continuous Integration** and **Continuous Delivery/Deployment**. In DemoProject, every change is tracked in Git, reviewed through pull requests, and deployed to Salesforce either from VS Code (Sandbox) or via the `deploy-all.ps1` script (Production). GitHub Actions automates the pull request template, the PR branch checklist, and the synchronization of branches with `main`.

### End-to-End Architecture

```mermaid
flowchart TD
    WS["Developer Workstation\n(VS Code • Salesforce CLI • Git hooks: Husky, post-checkout)"]
    GH["GitHub Repository\n(main • develop • feature • bugfix • hotfix • release)"]
    GHA["GitHub Actions\n(PR template • PR checklist • Sync branches with main)"]
    SB["Salesforce Sandbox\n(develop • feature • bugfix • hotfix • release)"]
    PROD["Salesforce Production\n(main branch)"]

    WS -->|"commit & push"| GH
    WS -->|"deploy from VS Code (after commit & push)"| SB
    GH --> GHA
    GH -->|"PR -> Admin approval -> merge -> deploy-all.ps1"| PROD
```

### Component Responsibilities

| Component                 | Main Responsibility                                                                                              | Typical Output                      |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| **Developer workstation** | Create and edit Salesforce code and metadata in VS Code; commit and push with Source Control; deploy to Sandbox. | Committed source code               |
| **GitHub repository**     | Version history, the six branches, pull requests, and review.                                                    | Reviewed source on `main`           |
| **GitHub Actions**        | Applies the PR template, adds the branch checklist, and syncs branches with `main`.                              | PR descriptions and synced branches |
| **Sandbox**               | Receives deployments from `develop`, `feature`, `bugfix`, `hotfix`, and `release`.                               | Working build for testing           |
| **Production**            | Live Salesforce org; receives the `main` branch through `deploy-all.ps1`.                                        | Approved release                    |

### How a Change Travels

1. A developer works on a Sandbox branch (`develop`, `feature`, `bugfix`, `hotfix`, or `release`) in VS Code.
2. Changes are committed and pushed to GitHub using VS Code **Source Control**.
3. After the push, the changes are deployed to the Sandbox org.
4. To go to Production, the developer creates a **pull request (PR)** into `main`.
5. An **Admin** reviews the PR and approves the changes.
6. The Admin merges the PR into the `main` branch.
7. After the merge, `sf deploy` (which runs `deploy-all.ps1`) is run to start the deployment to Production.
8. The **Sync Branches with Main** workflow merges `main` into the other remote branches.

> **Key Principle:** Changes reach Production only through a pull request, Admin approval, a merge into `main`, and the `deploy-all.ps1` script.

---

## 2. Developer Workstation: VS Code and Salesforce CLI

### 2.1 VS Code

Visual Studio Code is the editor used to work with DemoProject. The repository recommends these extensions in `.vscode/extensions.json`:

- **Salesforce Extension Pack** (`salesforce.salesforcedx-vscode`) — Apex, LWC, and org support.
- **XML** (`redhat.vscode-xml`), **ESLint** (`dbaeumer.vscode-eslint`), and **Prettier** (`esbenp.prettier-vscode`).
- **Apex Log Analyzer** (`financialforce.lana`).

Daily workflow in VS Code:

- Edit Apex classes, Lightning Web Components, and objects (code and metadata) under `force-app/`.
- Use the integrated terminal for Git and Salesforce CLI commands.
- Use the **Source Control** view to inspect diffs, stage, commit, and push changes.

### 2.2 Salesforce CLI

The Salesforce CLI (`sf`) is used by `deploy-all.ps1` and by the `.githooks/post-checkout` Git hook.

| Example Command                                                                                                                                                    | What It Does                                                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `sf org list`                                                                                                                                                      | Shows the authorized orgs.                                                                                                                    |
| `sf org display --target-org <username>`                                                                                                                           | Checks that the org can be reached (`deploy-all.ps1` runs this first).                                                                        |
| `sf config set target-org <username>`                                                                                                                              | Sets the default org (the `post-checkout` hook runs this when switching branches).                                                            |
| `sf validate`                                                                                                                                                      | Validates `force-app/main/default` against the target org without deploying, running only the repo's `@isTest` classes (`RunSpecifiedTests`). |
| `sf validate <folder>:<name>`                                                                                                                                      | Validates specific files/components (e.g. `sf validate classes:ContactService` or `sf validate lwc:equipmentBooking`).                        |
| `sf testing classes:<TestClass>`                                                                                                                                   | Runs the specified Apex test class (or all repo test classes when omitted) with code coverage on the Sandbox org (`DemoSandbox`).             |
| `sf deploy`                                                                                                                                                        | Runs `deploy-all.ps1` with `-ExecutionPolicy Bypass` on Windows to deploy the project in order.                                               |
| `sf deploy <folder>:<name>`                                                                                                                                        | Deploys specific files/components (e.g. `sf deploy classes:ContactService` or `sf deploy lwc:equipmentBooking`).                              |
| `sf project deploy start --metadata ApexClass:ContactService --target-org <username>`                                                                              | Deploys one named component.                                                                                                                  |
| `sf project deploy start --source-dir <path> --target-org <username>`                                                                                              | Deploys a folder or file (for example, an object or a layout).                                                                                |
| `sf project deploy start --metadata ApexClass:<Class> --metadata ApexClass:<Class>Test --test-level RunSpecifiedTests --tests <Class>Test --target-org <username>` | Deploys a class with its test class and runs only that test class.                                                                            |

> **Command Note:** CLI flags and command behavior can change by CLI release. Check the current Salesforce CLI reference before relying on a command.

### 2.3 Project Structure

```text
DemoProject/
├── force-app/main/default/
│   ├── classes/
│   ├── lwc/
│   └── objects/
├── config/
├── scripts/
├── .github/
├── .githooks/
├── .husky/
├── .vscode/
├── deploy-all.ps1
├── package.json
├── sfdx-project.json
├── .forceignore
├── .gitignore
└── README.md
```

- `force-app/` contains the source-format code and metadata (including `classes/`, `lwc/`, `objects/`, `layouts/`, `flexipages/`, `permissionsets/`, `tabs/`, `applications/`, `aura/`, `contentassets/`, and `staticresources/`).
- `sfdx-project.json` sets `force-app` as the default package directory with `sourceApiVersion` set to `68.0`.
- `.forceignore` lists files excluded from Salesforce deployment (for example, `package.xml`, `**/jsconfig.json`, `**/.eslintrc.json`, `**/__tests__/**`, and `node_modules/`).

---

## 3. GitHub Repository and Source Control

GitHub hosts the repository and provides pull requests and GitHub Actions. Git is the version-control system used locally.

### 3.1 Repository Details

| Item                   | Value                                                                         |
| ---------------------- | ----------------------------------------------------------------------------- |
| **Repository**         | `Salesforce-Demo-Project`                                                     |
| **Remote**             | `origin` — `https://github.com/tauheedkloudcodey/Salesforce-Demo-Project.git` |
| **Branches**           | `main`, `develop`, `feature`, `bugfix`, `hotfix`, `release`                   |
| **Production branch**  | `main`                                                                        |
| **Sandbox branches**   | `develop`, `feature`, `bugfix`, `hotfix`, `release`                           |
| **Salesforce project** | `DemoProject` — package directory `force-app`, source API version `68.0`      |

### 3.2 Essential Git Commands

| Command                                | Purpose                                                               |
| -------------------------------------- | --------------------------------------------------------------------- |
| `git status`                           | Shows changed, staged, and untracked files.                           |
| `git switch <branch>`                  | Switches branch (the `post-checkout` hook then sets the default org). |
| `git pull origin <branch>`             | Updates the current branch from the remote branch.                    |
| `git add .`                            | Stages changes (always review what is being staged).                  |
| `git commit -m "message"`              | Records a local snapshot (the `pre-commit` hook runs first).          |
| `git push origin <branch>`             | Publishes the branch to GitHub.                                       |
| `git log --oneline --graph --decorate` | Shows commit history.                                                 |

### 3.3 Git Hooks

| Hook                                                                                                                         | Runs When                                  | What It Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `post-checkout` (`.githooks/post-checkout` & `.husky/post-checkout`)                                                         | You switch branches                        | Sets the default target org for the branch:<br>• `main` → Production org (`SF_PROD_ORG`, `git config sf.prod-org`, `DemoProduction` alias, or default user)<br>• `develop`, `feature*`, `bugfix*`, `hotfix*`, `release*` → Sandbox org (`SF_SANDBOX_ORG`, `git config sf.sandbox-org`, `DemoSandbox` alias, or default user)<br>• Any other branch → no org mapping (prints `No org mapping for '<branch>'`)                                                                                |
| `post-merge` & `post-rewrite` (`.githooks/post-merge`, `.githooks/post-rewrite`, `.husky/post-merge`, `.husky/post-rewrite`) | You `git pull` (merge or rebase) on `main` | Streams the **Validate and Deploy to Production** GitHub Actions run inside your VS Code terminal (inline when pulling from the terminal, or automatically opening the `Main CI/CD` VS Code terminal via the `demoproject-cicd-watch` helper extension installed by `npm install` / `npm run vscode:setup` when pulling from VS Code Source Control). Run `npm run cicd:watch` anytime, set `SF_PULL_WATCH_MODE=window` for a separate window, or set `SF_DISABLE_PULL_WATCH=1` to opt out. |
| `pre-commit` (`.githooks/pre-commit` & `.husky/pre-commit`)                                                                  | You commit                                 | Runs `npm run precommit` (`lint-staged`) when `node_modules` is installed: Prettier formatting, ESLint for Aura and LWC JavaScript, and related LWC Jest tests (`sfdx-lwc-jest -- --bail --findRelatedTests --passWithNoTests`).                                                                                                                                                                                                                                                            |

> **Important:** Do not commit credentials, tokens, or local-only files. `.gitignore` already excludes `.sf/`, `.sfdx/`, `.env`, `logs`, `node_modules/`, and `.sf-validate.json`.

---

## 4. Branching, Pull Requests, and Code Review

A branch isolates work so several developers can collaborate without directly modifying Production source. A **pull request (PR)** is the review and merge mechanism.

| Branch    | Environment | Purpose                                                                                 |
| --------- | ----------- | --------------------------------------------------------------------------------------- |
| `main`    | Production  | Production source. Changes reach `main` only through an approved PR merged by an Admin. |
| `develop` | Sandbox     | Shared development integration.                                                         |
| `feature` | Sandbox     | New capabilities and enhancements (`feature` PR template).                              |
| `bugfix`  | Sandbox     | Defect fixes (`bugfix` PR template).                                                    |
| `hotfix`  | Sandbox     | Urgent production issues with a minimal change (`hotfix` PR template).                  |
| `release` | Sandbox     | Release version and scope (`release` PR template).                                      |

### 4.1 Sandbox Workflow

Whenever there is a change, it must be **committed and pushed** before it is deployed to the Salesforce Sandbox org. Use VS Code **Source Control** (or Git CLI) to commit and push:

1. Switch to the Sandbox branch you are working on and pull the latest changes.
2. Make and test your changes in VS Code.
3. In Source Control, stage the changes, write a commit message, commit, and push.
4. After the push, deploy the changes to the Sandbox org.

```bash
git switch feature
git pull origin feature

# Make and test changes
git status
git add force-app/
git commit -m "Update equipment booking component"
git push origin feature
```

### 4.2 Production Workflow

1. Create a **pull request** from your working branch into `main`.
2. The PR template and branch checklist are added automatically (see [Section 5](#5-github-actions-automation)). Complete them.
3. An **Admin** reviews the PR and approves the changes.
4. The Admin merges the PR into the `main` branch.
5. Check out `main` and pull the merged changes.
6. Run the deployment from the project root:

```powershell
sf deploy
```

(`sf deploy` runs `deploy-all.ps1` via the project's Salesforce CLI plugin registered by `npm install` / `npm run sf:setup`; you can also run `powershell -ExecutionPolicy Bypass -File deploy-all.ps1` directly.)

The script starts deploying to Production (see [Section 7](#7-production-deployment-with-deploy-allps1)).

### 4.3 Pull Request Templates

| Template                                   | Used For                                                                                | Main Sections and Checks                                                                                                                                   |
| ------------------------------------------ | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.github/pull_request_template.md`         | Default; shared by `feature`, `bugfix`, `hotfix`, `release`, `develop`, and `main` work | Summary, change type, related work, scope and implementation, testing and validation, deployment and configuration, review checklist.                      |
| `.github/PULL_REQUEST_TEMPLATE/feature.md` | `feature` PRs                                                                           | Summary, related issue, implementation; tests added/passing and manually verified; Salesforce notes; checklist.                                            |
| `.github/PULL_REQUEST_TEMPLATE/bugfix.md`  | `bugfix` PRs                                                                            | Bug and impact, related issue, root cause and fix; regression test added, tests pass, original failure fixed; Salesforce notes; checklist.                 |
| `.github/PULL_REQUEST_TEMPLATE/hotfix.md`  | `hotfix` PRs                                                                            | Production issue and impact, related incident/issue, fix and risk; focused tests, fix verified, rollback plan; deployment details; reviewers notified.     |
| `.github/PULL_REQUEST_TEMPLATE/release.md` | `release` PRs                                                                           | Release version and scope, related milestone/issues, deployment plan; full test suite, contents and steps reviewed, rollback plan; post-deployment checks. |

### 4.4 Review Checklist for the Admin

- The change is scoped to the purpose of the PR and no unrelated files are included.
- No secrets, credentials, or unnecessary environment-specific values are included.
- Tests were added or updated where needed and the relevant tests pass.
- Required dependencies, configuration, and permissions are included.
- Manual deployment or post-deployment steps are documented in the deployment notes.
- Documentation is updated, screenshots are attached for UI changes, and breaking changes are called out.

---

## 5. GitHub Actions: Automation

GitHub Actions runs workflows defined as YAML files under `.github/workflows/`. A workflow contains events, jobs, and steps. Jobs execute on runners; steps run actions or shell commands.

| Term                | Meaning                                                               |
| ------------------- | --------------------------------------------------------------------- |
| **Workflow**        | The complete automation definition, stored in a YAML file.            |
| **Trigger / event** | The event that starts the workflow, such as `pull_request` or `push`. |
| **Job**             | A group of steps executed on a runner.                                |
| **Runner**          | The hosted machine that runs the job.                                 |
| **Step**            | An action or command executed in sequence.                            |

### 5.1 Workflows in DemoProject

| Workflow                                                                      | Trigger                                                              | What It Does                                                                                                                                                                                                                                                                                                                            |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Apply pull request template** (`.github/workflows/auto-pr-template.yml`)    | PR opened (`pull_request_target`)                                    | Reads the source branch name. If it starts with `feature`, `bugfix`, `hotfix`, or `release`, copies the matching file from `.github/PULL_REQUEST_TEMPLATE/` into the PR description. An already-filled description is left unchanged. Runs on `windows-latest`.                                                                         |
| **PR Branch Checklist** (`.github/workflows/pr-branch-checklist.yml`)         | PR opened (`pull_request`)                                           | Appends a checklist to the PR description for source branches starting with `feature/`, `bugfix/`, or `hotfix/`. Added only once (tracked via `<!-- branch-checklist -->`). Runs on `windows-latest`.                                                                                                                                   |
| **Sync Branches with Main** (`.github/workflows/Sync-Branches-with-Main.yml`) | Push to `main` (including a merged PR) or manual `workflow_dispatch` | Merges `main` into every other remote branch except `main` and `gh-pages`. Up-to-date branches are skipped; branches with merge conflicts are skipped without modifying the remote. Writes a summary table at the end. Runs on `ubuntu-latest` by default; manual runs can choose `ubuntu-latest`, `macos-latest`, or `windows-latest`. |

### 5.2 Checklists Added to Pull Requests

| Branch Type              | Checklist Items                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Feature** (`feature/`) | - [ ] Apex tests pass (75%+ coverage)<br>- [ ] LWC/Flow tested in sandbox<br>- [ ] Permission sets updated<br>- [ ] Dry-run deploy OK |
| **Bugfix** (`bugfix/`)   | - [ ] Root cause described<br>- [ ] Regression test added<br>- [ ] Tested in sandbox                                                  |
| **Hotfix** (`hotfix/`)   | - [ ] Prod issue linked<br>- [ ] Minimal change only<br>- [ ] Dry-run deploy to prod OK<br>- [ ] Also merge to develop                |

> **Note:** The checklist workflow matches branch names that start with `feature/`, `bugfix/`, or `hotfix/` (for example, `feature/invoice`). The template workflow also matches names without a slash, such as `feature`. `release` PRs receive the release template but no extra checklist.

### 5.3 Keeping Branches in Sync

After a PR is merged into `main`, **Sync Branches with Main** merges `main` into the other remote branches so Sandbox branches stay current. If a branch is reported as a merge conflict in the run summary, merge `main` into that branch manually and resolve the conflicts.

---

## 6. Salesforce Environments: Sandbox and Production

| Environment    | Branches                                            | How Changes Get There                                                                |
| -------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------ |
| **Sandbox**    | `develop`, `feature`, `bugfix`, `hotfix`, `release` | Commit and push, then deploy to the Sandbox org.                                     |
| **Production** | `main`                                              | Pull request → Admin review and approval → merge into `main` → run `deploy-all.ps1`. |

### 6.1 Sandbox

- Whenever there is a change, **commit and push** before deploying to the Salesforce org.
- Commit and push using VS Code **Source Control**; deploy to the Sandbox org only after the push.
- The project's Salesforce CLI plugin enforces this rule on Sandbox branches (`develop`, `feature`, `bugfix`, `hotfix`, `release`): running `sf deploy` or `sf project deploy start`/`quick` fails with a `Validation Error` if there are uncommitted, untracked, or unpushed changes.
- Keep source changes in Git; do not treat a Sandbox as the only copy.

### 6.2 Production

- Production is deployed from the `main` branch only.
- Create a PR; an **Admin** reviews it, approves the changes, and merges it into `main`.
- After the merge, run `sf deploy` (or `powershell -ExecutionPolicy Bypass -File deploy-all.ps1`) to start the deployment.

### 6.3 Default Org per Branch

When you switch branches, the `post-checkout` hook sets the default target org automatically: `main` uses the Production org and the five Sandbox branches use the Sandbox org. On a new laptop, run `npm install` (which registers Husky hooks automatically) or `git config core.hooksPath .githooks`, and authorize orgs with aliases `DemoProduction` and `DemoSandbox` (or set `git config sf.prod-org <org>` / `git config sf.sandbox-org <org>`, or `SF_PROD_ORG` / `SF_SANDBOX_ORG` in `.env`). The hook prints `Git: Branch 'main' -> default org set to '...'`. Run `sf org list` to confirm which orgs are authorized.

---

## 7. Production Deployment with `deploy-all.ps1`

`deploy-all.ps1` deploys the entire Salesforce DX project in a fixed dependency order. Run it from the project root (the folder containing `sfdx-project.json`) after the PR has been approved and merged into `main`, and `main` is checked out and pulled.

```powershell
sf deploy

# Optional switches or targeted deploy/validate by <folder>:<name>
sf deploy -DryRun
sf deploy -StopOnError
sf deploy --target-org "<org-username>"
sf deploy classes:ContactService
sf validate
sf validate lwc:equipmentBooking
```

> **Setup for `sf deploy` and `sf validate`:** Running `npm install` (or `npm run sf:setup`) automatically links `scripts/sf-plugin` into your Salesforce CLI (`sf`) so `sf deploy` and `sf validate` work across PowerShell, Command Prompt, Git Bash, and macOS/Linux terminals.

| Parameter      | Meaning                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------- |
| `-Username`    | Username of the org to deploy to (the script has a default Production username set inside it). |
| `-DryRun`      | Only prints the commands; nothing is deployed.                                                 |
| `-StopOnError` | Stops at the first failure instead of continuing.                                              |

### 7.1 Deployment Order

| Step  | Code and Metadata                           | How It Is Deployed                                                                                                                                                    |
| ----- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | Objects                                     | One object at a time; standard objects first, then custom objects (`*__*`).                                                                                           |
| **2** | Apex classes, triggers, and test classes    | Helper test classes are deployed first; then each class or trigger is deployed together with its paired test class running only that test (`RunSpecifiedTests`).      |
| **3** | LWC, Visualforce pages and components, Aura | One component/page at a time.                                                                                                                                         |
| **4** | Page layouts                                | One layout file at a time (deployed by file path).                                                                                                                    |
| **5** | Lightning pages (FlexiPages)                | One page at a time.                                                                                                                                                   |
| **6** | All other code and metadata                 | Folder by folder in dependency order (for example, `labels`, `staticresources`, `tabs`, `flows`, `permissionsets`, `profiles`). Empty or missing folders are skipped. |

### 7.2 What the Script Does

- **Pre-check:** Runs `sf org display --target-org <username>` and exits if the org cannot be reached (skipped during `-DryRun`).
- **Test classes:** Classes containing `@isTest` are treated as test classes and paired with classes/triggers by naming convention (for example, `ContactService` and `ContactServiceTest`, or `EquipmentBookingController` and `EquipmentBookingControllerTest`).
- **Missing test class:** Prints a warning and lists the class/trigger in the summary, because Production rejects Apex without test coverage.
- **Retry:** Items that fail in a step are retried once, resolving failures caused by dependencies deployed later in the same step.
- **Summary:** Prints counts of succeeded and failed items (plus any Apex without test classes) and exits with code `1` if anything failed.

> **Before You Run It:** Confirm the PR is approved and merged, you are on `main` with the latest changes pulled, and the default org is the Production org.

---

## 8. Testing and Local Quality Checks

| Check               | Tool or Command                                                   | When It Runs                                                                                                                                               |
| ------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Apex unit tests** | `ContactServiceTest`, `EquipmentBookingControllerTest`            | During `deploy-all.ps1`, per class (`RunSpecifiedTests`).                                                                                                  |
| **LWC Jest tests**  | `npm run test:unit` (`sfdx-lwc-jest`); `equipmentBooking.test.js` | On demand and for related files at commit.                                                                                                                 |
| **ESLint**          | `npm run lint`                                                    | Pre-commit, for Aura and LWC JavaScript (`**/{aura,lwc}/**/*.js`).                                                                                         |
| **Prettier**        | `npm run prettier` / `npm run prettier:verify`                    | Pre-commit, for supported file types (`.cls`, `.cmp`, `.component`, `.css`, `.html`, `.js`, `.json`, `.md`, `.page`, `.trigger`, `.xml`, `.yaml`, `.yml`). |
| **PR checklists**   | Testing sections of PR templates and branch checklist             | When a PR is opened.                                                                                                                                       |

Run `npm install` once in the project root so Git hooks (`post-checkout` and `pre-commit`), the project Salesforce CLI plugin (`sf deploy` and `sf validate`), `lint-staged`, ESLint, Prettier, and `sfdx-lwc-jest` tools are registered and available. (If you do not use `npm install`, run `git config core.hooksPath .githooks` for Git hooks and `sf plugins link scripts/sf-plugin --no-install` to register `sf deploy` and `sf validate`.)

---

## 9. Implementation Checklist

### Developer Tools

- [ ] VS Code and the Salesforce Extension Pack installed
- [ ] Salesforce CLI installed and verified
- [ ] Sandbox and Production orgs authorized (`sf org list`)
- [ ] `npm install` completed

### Source Control

- [ ] Repository cloned and all six branches available
- [ ] Git hooks working (`post-checkout` sets the org; `pre-commit` runs)
- [ ] Correct branch checked out before making changes

### Sandbox Deployment

- [ ] Changes committed and pushed with VS Code Source Control
- [ ] Changes deployed to the Sandbox org after the push

### Production Release

- [ ] PR created into `main` with the template and checklist completed
- [ ] Admin reviewed and approved the PR
- [ ] Admin merged the PR into `main`
- [ ] `main` checked out and up to date
- [ ] `deploy-all.ps1` run and the summary shows no failures
- [ ] Branches synchronized by the **Sync Branches with Main** workflow

---

## 10. Glossary

| Term                  | Explanation                                                                                                                         |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **CI**                | Continuous Integration: automatically check changes as they are proposed or committed.                                              |
| **CD**                | Continuous Delivery/Deployment: prepare and promote tested changes through controlled release stages.                               |
| **Code and metadata** | Salesforce code (Apex, Lightning Web Components) and configuration (objects, fields, layouts) stored in Git and deployed to an org. |
| **Sandbox**           | A non-production Salesforce environment. In this project: `develop`, `feature`, `bugfix`, `hotfix`, and `release`.                  |
| **Production**        | The live Salesforce org. In this project: the `main` branch.                                                                        |
| **Git**               | Distributed version-control system.                                                                                                 |
| **Repository**        | Project files and their version history.                                                                                            |
| **Branch**            | Independent line of work in Git.                                                                                                    |
| **Commit**            | Recorded set of source changes.                                                                                                     |
| **Source Control**    | The VS Code view used to stage, commit, and push changes.                                                                           |
| **Pull Request (PR)** | Proposal to merge changes, with discussion and review.                                                                              |
| **Admin**             | The person who reviews and approves a PR and merges it into `main`.                                                                 |
| **Runner**            | Machine that executes GitHub Actions jobs.                                                                                          |
| **Git hook**          | Script that Git runs automatically, such as `post-checkout` or `pre-commit`.                                                        |
| **`deploy-all.ps1`**  | PowerShell script that deploys the project to Production in a fixed order.                                                          |

---

## 11. Official Documentation and References

- **Salesforce CLI Command Reference:** https://developer.salesforce.com/docs/platform/salesforce-cli-reference/
- **Salesforce VS Code Extensions Guide:** https://developer.salesforce.com/docs/platform/sfvscode-extensions/guide
- **Salesforce DX Developer Guide:** https://developer.salesforce.com/docs/atlas.en-us.sfdx_dev.meta/sfdx_dev/
- **Salesforce Metadata API:** https://developer.salesforce.com/docs/atlas.en-us.api_meta.meta/api_meta/
- **GitHub Actions Documentation:** https://docs.github.com/en/actions
