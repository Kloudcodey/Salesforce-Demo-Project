# Technical Excellence Programme — Initiative 2: Engineering Process Improvement

**Repository:** `Salesforce-Demo-Project` (Salesforce DX Project: `DemoProject`)  
**Implementation Document:**  Salesforce CI/CD & Developer Experience Platform  
**Target Platform:** Salesforce DX (API Version `68.0`), GitHub Template Repository, GitHub Actions, Visual Studio Code

---

## 1. Executive Summary

This document defines the end-to-end engineering implementation for **DemoProject (`Salesforce-Demo-Project`)**, a standardized GitHub template repository and Salesforce CI/CD pipeline. It governs how Salesforce code and metadata—such as Apex Classes, Apex Test Classes, Apex Triggers, Lightning Web Components (LWC), Aura Components, Visualforce Pages, Standard/Custom Objects, Custom Fields, Permission Sets, Page Layouts, and Lightning Pages—move from a developer's local workstation to **Salesforce Sandbox** and **Salesforce Production** environments.

> **Document Scope & Convention:** All Salesforce metadata components stored under `force-app/main/default/` are referenced generically by metadata type (for example, *Apex Class*, *Apex Test Class*, *Lightning Web Component*, *Custom Object*, *Permission Set*, *Page Layout*, or *Lightning Page*) so this implementation blueprint remains directly reusable across teams adopting the template repository.

### Core Engineering Principles

1. **Template-First Standardization:** The repository is configured as a GitHub **Template Repository**, allowing new Salesforce teams to bootstrap identical branching, hooks, CLI extensions, and CI/CD workflows in one click.
2. **Git-Before-Org Discipline:** On all Sandbox branches, a custom Salesforce CLI prerun hook enforces that every code/metadata change is committed and pushed to `origin` before deployment to a Sandbox org is permitted.
3. **Branch-Aware Org Switching:** Switching Git branches automatically resolves and sets the matching local Salesforce target org (`main` → Production org; Sandbox branches → Sandbox org) without manual reconfiguration.
4. **Admin-Gated Production Releases:** Direct pushes to `main` are blocked by an active GitHub Ruleset (`Only Admin can Merge`). Changes reach `main` strictly via Pull Requests reviewed and merged by an Organization or Repository Admin.
5. **Delta-Scoped Validation & Deployment:** Production releases validate and deploy **only** the changed or deleted metadata between commits, automatically execute matched Apex Test Classes and LWC Jest/ESLint checks, and recover un-deployed deltas if a previous Production run failed or was cancelled.
6. **Automated Post-Merge Synchronization:** Merging into `main` automatically propagates updates back to all active Sandbox branches and notifies developers pulling `main` with a live CI/CD progress monitor inside VS Code.

---

## 2. End-to-End System Architecture

The platform spans five integrated layers: **Developer Workstation**, **GitHub Source Control & Governance**, **GitHub Actions Automation**, **Salesforce Sandbox**, and **Salesforce Production**.

```mermaid
flowchart TB
    subgraph WS["Developer Workstation"]
        VSC["VS Code & Salesforce Extension Pack"]
        HOOKS["Git Hooks (.githooks / .husky)\npre-commit | post-checkout | post-merge | post-rewrite"]
        SFCLI["Salesforce CLI (sf) + demoproject-sf-plugin\n(sf deploy | sf validate | sf testing | prerun guard)"]
        QUALITY["Local Quality Tools\nESLint | Prettier | lint-staged | sfdx-lwc-jest"]
        WATCHER["VS Code Watcher Extension\n(demoproject-cicd-watch + watch-main-cicd.js)"]
    end

    subgraph GH["GitHub Repository (Salesforce-Demo-Project)"]
        TEMPLATE["Template Repository Configuration"]
        BRANCHES["6-Branch Model\nmain | develop | feature | bugfix | hotfix | release"]
        RULESET["Active Ruleset: Only Admin can Merge\n(Protects main; PR required; Admin bypass)"]
        PRTEMPLATES["PR Templates (.github/pull_request_template.md\n+ branch-specific templates)"]
    end

    subgraph GHA["GitHub Actions CI/CD"]
        PRWF["PR Automation Workflows\nauto-pr-template.yml | pr-branch-checklist.yml"]
        PRODWF["Production Pipeline (validate-and-deploy-main.yml)\nDelta Detection -> Lint/Jest -> SF Validate -> SF Deploy"]
        SYNCWF["Branch Sync Workflow (Sync-Branches-with-Main.yml)\nAuto-merges main into remote Sandbox branches"]
    end

    subgraph SF["Salesforce Orgs"]
        SB["Salesforce Sandbox Org\n(develop, feature, bugfix, hotfix, release)"]
        PROD["Salesforce Production Org\n(main branch only)"]
    end

    VSC --> QUALITY
    QUALITY --> HOOKS
    HOOKS -->|"post-checkout sets target-org"| SFCLI
    WS -->|"commit & push"| BRANCHES
    SFCLI -->|"deploy after commit & push"| SB
    BRANCHES --> PRTEMPLATES
    PRTEMPLATES --> PRWF
    BRANCHES -->|"Pull Request -> Admin Approval -> Merge"| RULESET
    RULESET -->|"merge to main"| PRODWF
    RULESET -->|"merge to main"| SYNCWF
    PRODWF -->|"SF_PROD_AUTH_URL\nValidate & Deploy Delta"| PROD
    SYNCWF -->|"git merge origin/main"| BRANCHES
    WS -->|"git pull origin main (post-merge)"| WATCHER
    WATCHER -.->|"Polls workflow status & logs"| PRODWF
```

### Layer Responsibilities

| Layer | Primary Components | Core Responsibility |
| --- | --- | --- |
| **Developer Workstation** | VS Code, `sf` CLI, `demoproject-sf-plugin`, `.githooks/`, `.husky/`, `scripts/` | Enforces local linting/Jest checks, auto-selects target org per branch, blocks unpushed Sandbox deployments, and streams Production CI/CD progress on pull. |
| **GitHub Governance** | Template Repo settings, 6 branches, `Only Admin can Merge` Ruleset, PR templates | Isolates work streams, enforces pull-request review on `main`, and restricts merges to Organization/Repository Admins. |
| **GitHub Actions** | 4 YAML workflows + 3 Node.js scripts under `.github/scripts/` | Standardizes PR descriptions/checklists, computes metadata deltas, validates and deploys to Production, and keeps Sandbox branches synchronized with `main`. |
| **Salesforce Sandbox** | Non-production org(s) | Receives committed & pushed changes from `develop`, `feature`, `bugfix`, `hotfix`, and `release` branches for integration and QA testing. |
| **Salesforce Production** | Live Production org | Receives delta-validated metadata exclusively from `main` via GitHub Actions using `SF_PROD_AUTH_URL`. |

---

## 3. GitHub Repository & Governance Configuration

### 3.1 Template Repository Setup

The `Salesforce-Demo-Project` repository is enabled as a **GitHub Template Repository** under **Repository Settings → General → Template repository**. This allows engineering teams to click **Use this template** to generate a new repository containing the complete folder structure, CI/CD workflows, PR templates, Git hooks, custom CLI plugin, and VS Code integration.

To activate Production CI/CD in any repository created from the template:
1. Generate a Salesforce SFDX Auth URL locally for the Production org:
   ```sh
   sf org auth show-sfdx-auth-url --target-org <prod-org> --no-prompt --json
   ```
2. Add it as a repository secret named `SF_PROD_AUTH_URL` in **GitHub Settings → Secrets and variables → Actions**.

### 3.2 Branching Strategy & Promotion Flow

The repository maintains **six core branches**, with `main` designated as the default Production branch and the remaining five mapped to Sandbox workflows:

| Branch | Target Org | Purpose | PR Template / Checklist Behavior |
| --- | --- | --- | --- |
| `main` | **Production** | Live Production source of truth | Protected by `Only Admin can Merge` ruleset; triggers Production CI/CD & branch sync on merge. |
| `develop` | **Sandbox** | Shared development integration branch | Uses default PR template (`.github/pull_request_template.md`). |
| `feature` *(or `feature/*`)* | **Sandbox** | New capabilities and enhancements | Auto-applies `feature.md` template + Feature Checklist (`feature/`). |
| `bugfix` *(or `bugfix/*`)* | **Sandbox** | Defect fixes | Auto-applies `bugfix.md` template + Bugfix Checklist (`bugfix/`). |
| `hotfix` *(or `hotfix/*`)* | **Sandbox** | Urgent Production fixes (minimal scope) | Auto-applies `hotfix.md` template + Hotfix Checklist (`hotfix/`). |
| `release` *(or `release/*`)* | **Sandbox** | Release candidate staging and scope verification | Auto-applies `release.md` template (no extra branch checklist). |

```mermaid
flowchart LR
    DEV["Developer Branches\n(develop | feature | bugfix | hotfix | release)"]
    SB["Salesforce Sandbox\n(Commit & Push Required Before Deploy)"]
    PR["Pull Request -> main\n(Auto Template + Branch Checklist)"]
    ADMIN["Admin Review & Merge\n(Ruleset: Only Admin can Merge)"]
    MAIN["main Branch\n(Protected Default Branch)"]
    CICD["GitHub Actions\nValidate & Deploy Delta"]
    PROD["Salesforce Production"]
    SYNC["GitHub Actions\nSync Branches with Main"]

    DEV -->|"sf deploy / sf validate / sf testing"| SB
    DEV -->|"Open PR"| PR
    PR --> ADMIN
    ADMIN -->|"Merge"| MAIN
    MAIN -->|"push event"| CICD
    CICD -->|"Metadata & Apex Tests Pass"| PROD
    MAIN -->|"push event"| SYNC
    SYNC -->|"git merge origin/main"| DEV
```

### 3.3 Branch Protection, Access Control & Approval Workflow

Production integrity on `main` is enforced by combining **Repository Role-Based Access Control (RBAC)** with an active GitHub **Repository Ruleset (`Only Admin can Merge`)** and a structured **Admin Review & Approval Gate**.

#### A. Repository Access Control Model (`Manage access`)

Repository collaborators are assigned explicit roles under **Repository Settings → Collaborators and teams → Manage access**:

| GitHub Role | Assigned Team Function | Sandbox Branches (`develop`, `feature`, `bugfix`, `hotfix`, `release`) | Production Branch (`main`) |
| --- | --- | --- | --- |
| **`write`** *(e.g., Developers)* | Feature, bugfix, hotfix, and release contributors | Full commit, push, and PR creation access | **Blocked** from direct pushes, force pushes, deletions, and merging PRs into `main` (not in ruleset bypass list) |
| **`admin`** *(Repository Admin / Organization Admin)* | Release gatekeepers and approvers | Full repository access | Exempt via the **`Only Admin can Merge`** bypass list; authorized to review, approve, and merge PRs into `main` |

#### B. Branch Protection Ruleset (`Only Admin can Merge`)

Under **Repository Settings → Rules → Rulesets**, an active ruleset named **`Only Admin can Merge`** governs `main`:

| Configuration Category | Setting | Configured Value / State | Enforcement Impact |
| --- | --- | --- | --- |
| **Ruleset Status** | Enforcement status | `Active` | Actively blocks non-compliant operations on `main`. |
| **Target Branches** | Branch targeting criteria | `main` (1 target) | Isolates Production source while keeping Sandbox branches flexible for developers. |
| **Bypass List** | Exempt roles | `Organization admin` (Roles), `Repository admin` (Roles) | Grants merge and branch-update authority strictly to Admins. |
| **Branch Lifecycle** | Restrict updates | **Enabled** | Prevents `write`-role developers from pushing commits or merging updates into `main`. |
| **Branch Lifecycle** | Restrict deletions | **Enabled** | Prevents accidental or unauthorized deletion of `main`. |
| **Branch Lifecycle** | Block force pushes | **Enabled** | Prevents history rewrites (`git push --force`) on `main` so every Production commit and delta base remains auditable. |
| **Peer Review** | Require a pull request before merging | **Enabled** | Requires all changes to originate from a non-target branch and pass through a Pull Request before entering `main`. |
| **Optional Checks** | Linear history, Merge queue, Status checks, Code scanning/coverage, Signed commits | *Disabled in ruleset* | Validation is executed post-merge by `validate-and-deploy-main.yml` and pre-commit locally via Husky/`lint-staged`. |

#### C. Approval & Merge Gate Flow

```mermaid
flowchart TD
    DEV["Developer (Role: write)\nCommits & pushes to Sandbox branch"] --> DIRECT{"Attempts direct push\nor merge to main?"}
    DIRECT -->|Yes| BLOCKED["Blocked by GitHub Ruleset\n'Only Admin can Merge'\n(Restrict updates & PR required)"]
    DIRECT -->|No: Opens Pull Request| PR["Pull Request Opened -> main\n(Auto PR Template + Branch Checklist Applied)"]

    PR --> REVIEW["Admin Review (Role: admin)\nVerifies PR scope, diff, secrets check,\ntest evidence, permissions & deployment notes"]
    REVIEW --> DECISION{"Admin Approval?"}
    DECISION -->|"Changes Requested"| DEV
    DECISION -->|"Approved"| MERGE["Admin Merges PR into main\n(Authorized via Organization/Repository admin bypass)"]
    MERGE --> CASCADES["Triggers Automated Pipelines:\n1. Validate and Deploy to Production\n2. Sync Branches with Main"]
```

#### D. Admin Pre-Merge Approval Checklist

Before approving and merging any Pull Request into `main`, the Repository/Organization Admin verifies:
1. **Scope Isolation:** Changes match the PR purpose with no unrelated files included.
2. **Security & Secrets:** No hardcoded credentials, org URLs, tokens, or environment-specific values are committed (`.gitignore` excludes `.sf/`, `.sfdx/`, `.env`, `node_modules/`).
3. **Testing & Quality:** LWC ESLint/Jest checks pass, Apex Test Classes are added/updated, and Sandbox testing/dry-run validation is confirmed in the PR checklist.
4. **Metadata Completeness:** Dependent metadata (such as Custom Objects, Custom Fields, Permission Sets, Page Layouts, and Lightning Pages) is included alongside Apex Classes or LWCs.
5. **Deployment & Rollback Notes:** Any manual pre/post-deployment steps or hotfix rollback instructions are documented in the PR body.

---

## 4. Developer Workstation & Local Automation

### 4.1 Salesforce DX Project Layout

The project is defined in `sfdx-project.json` as `DemoProject` with `force-app` as the default package directory and `sourceApiVersion` set to `68.0` (`sfdcLoginUrl`: `https://login.salesforce.com`).

```text
Salesforce-Demo-Project/
├── force-app/main/default/     # Salesforce source metadata (Objects, Fields, Permission Sets,
│                               # Apex Classes, Apex Test Classes, Triggers, LWC, Aura,
│                               # Visualforce Pages, Page Layouts, Lightning Pages, etc.)
├── config/
│   ├── orgs.json               # Optional team defaults for production & sandbox usernames
│   └── project-scratch-def.json
├── scripts/
│   ├── sf-plugin/              # Custom Salesforce CLI plugin (demoproject-sf-plugin)
│   ├── vscode-cicd-watch/      # Custom VS Code extension (demoproject-cicd-watch)
│   ├── setup-sf-plugin.js      # Links sf-plugin into local sf CLI
│   ├── setup-vscode-extension.js # Builds & installs VSIX into VS Code
│   ├── watch-main-cicd.js      # Streams Production CI/CD run status & logs
│   └── doctor-cicd-watch.js    # Health-check & auto-repair for CI/CD watcher
├── .github/
│   ├── workflows/              # 4 GitHub Actions workflows
│   ├── scripts/                # Delta detection, runner, and reporting scripts
│   ├── PULL_REQUEST_TEMPLATE/  # feature.md, bugfix.md, hotfix.md, release.md
│   └── pull_request_template.md
├── .githooks/                  # Cross-platform Git hooks & resolve-org.js
├── .husky/                     # Husky shims delegating to .githooks/
├── .vscode/                    # Recommended extensions & workspace settings
├── package.json                # Quality scripts, lint-staged, and prepare bootstrap
├── eslint.config.js            # ESLint rules for Aura, LWC, and Jest mocks
├── jest.config.js              # sfdx-lwc-jest configuration
├── .prettierrc                 # Formatting rules (Apex & XML plugins + LWC HTML parser)
├── .forceignore                # Excludes package.xml, jsconfig.json, __tests__, node_modules
└── sfdx-project.json
```

### 4.2 Onboarding Bootstrap (`npm install`)

Running `npm install` once in the cloned repository executes the `"prepare"` lifecycle script in `package.json`:

1. **`node scripts/setup-sf-plugin.js`**: Checks the local `sf` CLI data directory (`%LOCALAPPDATA%\sf` on Windows, `~/.local/share/sf` on Unix, or `SF_DATA_DIR`) and runs `sf plugins link scripts/sf-plugin --no-install` if `demoproject-sf-plugin` is not yet linked.
2. **`node scripts/setup-vscode-extension.js`**: Skips on CI (`CI=true` / `GITHUB_ACTIONS=true`), packages `scripts/vscode-cicd-watch/` into an uncompressed ZIP `.vsix` buffer in memory, and installs `demoproject.demoproject-cicd-watch` via `code --install-extension`.
3. **`husky || git config core.hooksPath .githooks || true`**: Activates `.husky/` shims (each delegating directly to `.githooks/<hook>`) or falls back to configuring `core.hooksPath` to `.githooks`.

Recommended VS Code extensions in `.vscode/extensions.json`:
- `salesforce.salesforcedx-vscode` (Salesforce Extension Pack)
- `redhat.vscode-xml` (XML support for metadata)
- `dbaeumer.vscode-eslint` (ESLint)
- `esbenp.prettier-vscode` (Prettier)
- `financialforce.lana` (Apex Log Analyzer)

### 4.3 Git Hooks Architecture

All four Git hooks live in `.githooks/` (with thin delegation shims in `.husky/`) and include `extend_gui_path()` so hooks execute reliably from GUI Git clients (VS Code Source Control, GitHub Desktop, Sourcetree, GitKraken) as well as terminals.

#### A. `post-checkout` & Org Auto-Resolution (`.githooks/post-checkout` + `.githooks/resolve-org.js`)

When switching branches (`$3 != 0`), `post-checkout` maps the branch name to an environment (`production` or `sandbox`) and delegates resolution to `resolve-org.js`:

```mermaid
flowchart TD
    START(["git switch / git checkout"]) --> ISFILE{"File checkout?\n($3 == 0)"}
    ISFILE -->|Yes| EXIT0(["Exit 0 (No-op)"])
    ISFILE -->|No| BRANCH{"Match Branch Name"}

    BRANCH -->|"main"| PRODENV["Target Env: production\nOverride keys: SF_PROD_ORG, sf.prod-org"]
    BRANCH -->|"develop, develop/*, feature*,\nbugfix*, hotfix*, release*"| SBXENV["Target Env: sandbox\nOverride keys: SF_SANDBOX_ORG, sf.sandbox-org"]
    BRANCH -->|"Other / Detached HEAD"| NOMAP(["Print 'No org mapping' & Exit 0"])

    PRODENV --> STEP1
    SBXENV --> STEP1

    STEP1{"1. Explicit Override?\n(Env Var -> .env -> git config)"} -->|Found locally| APPLY["Update .sf/config.json (target-org)\n& .sfdx/sfdx-config.json (defaultusername)"]
    STEP1 -->|Override missing from local auth| WARN1(["Warn user to authenticate\nwith sf org login web"])
    STEP1 -->|None set| STEP2

    STEP2{"2. config/orgs.json\nhas healthy auth?"} -->|Yes| APPLY
    STEP2 -->|No| STEP3

    STEP3["3. Universal Auto-Detection\nScan ~/.sf & ~/.sfdx (or sf org list)\nFilter & score by Sandbox/Prod flags,\nalias tokens, counterpart domain pair,\nrepo affinity & health"] --> FOUND{"Match found?"}
    FOUND -->|Yes| APPLY
    FOUND -->|No| WARN2(["Warn user to authorize org\nor set git config override"])

    APPLY --> DONE(["Print: Git: Branch '<branch>' -> default org set to '<target>'"])
```

#### B. `pre-commit` Quality Gate (`.githooks/pre-commit`)

Before a commit is recorded:
- Verifies `npm` and `node_modules/` are present.
- Runs `npm run precommit` (`lint-staged` in `package.json`):
  - `**/{aura,lwc}/**/*.js` → `eslint` (using `@salesforce/eslint-config-lwc/recommended` and `@salesforce/eslint-plugin-aura`).
  - `**/lwc/**` → `sfdx-lwc-jest -- --bail --findRelatedTests --passWithNoTests`.

#### C. `post-merge` & `post-rewrite` Pull Monitor (`.githooks/post-merge`, `.githooks/post-rewrite`, `scripts/watch-main-cicd.js`)

After `git pull` (merge or rebase) updates `main` with commits touching Salesforce metadata, `watch-main-cicd.js` activates automatically to stream the `Validate and Deploy to Production` GitHub Actions run.

---

## 5. Custom Salesforce CLI Plugin (`demoproject-sf-plugin`)

Implemented in `scripts/sf-plugin/` using `@oclif/core` (resolved dynamically from the active `sf` CLI installation so no separate `node_modules` install is needed).

### 5.1 Prerun Commit & Push Guard (`scripts/sf-plugin/src/hooks/prerun.js`)

The `prerun` hook intercepts `deploy`, `project:deploy:start`, and `project:deploy:quick` before any deployment command executes:

```mermaid
flowchart TD
    CMD(["User runs sf deploy /\nsf project deploy start | quick"]) --> HELP{"--help / -h\nor --dry-run / -DryRun?"}
    HELP -->|Yes| ALLOW(["Proceed to command"])
    HELP -->|No| BR{"Current branch matches\n^(develop|hotfix|bugfix|feature|release)(/.*)?$ ?"}
    BR -->|No| ALLOW
    BR -->|Yes| STATUS{"git status --porcelain\nhas uncommitted/untracked files?"}
    STATUS -->|Yes| BLOCK1(["Block with Validation Error:\nCommit and push changes first"])
    STATUS -->|No| UPSTREAM{"Remote branch exists\non origin?"}
    UPSTREAM -->|No| BLOCK2(["Block with Validation Error:\ngit push -u origin <branch>"])
    UPSTREAM -->|Yes| AHEAD{"git rev-list --count\n<compareRef>..HEAD > 0?"}
    AHEAD -->|Yes| BLOCK3(["Block with Validation Error:\nPush unpushed commits first"])
    AHEAD -->|No| ALLOW
```

### 5.2 Plugin Commands Reference

| Command | Implementation | Purpose & Behavior |
| --- | --- | --- |
| `sf deploy [<folder>:<name> ...]` | `scripts/sf-plugin/src/commands/deploy.js` | Deploys `force-app/main/default` when no targets are given, or specific `<folder>:<name>` targets (e.g., `classes:<ApexClassName>`, `lwc:<LwcComponentName>`, `objects:<ObjectApiName>`). When an Apex Class or Trigger is targeted without explicit test flags, automatically resolves and appends its matching Apex Test Class (`*Test`, `*_Test`, `*Tests`, `*_Tests`, `Test*`, `Test_*`) and sets `--test-level RunSpecifiedTests` (falling back to all repo `@isTest` classes if unmatched). Supports `-DryRun` / `--dry-run`. |
| `sf validate [<folder>:<name> ...]` | `scripts/sf-plugin/src/commands/validate.js` | Runs `sf project deploy validate` against `force-app/main/default` or specific `<folder>:<name>` targets. For full-package validation or non-Apex targets, automatically supplies `--test-level RunSpecifiedTests` with all repo `@isTest` classes (since Salesforce validation requires tests). |
| `sf testing [<classes:TestClass[.method]> ...]` | `scripts/sf-plugin/src/commands/testing.js` | Runs `sf apex run test` on the resolved Sandbox org (`SF_SANDBOX_ORG` → `.env` → `git config sf.sandbox-org` → `resolve-org.js` → `config/orgs.json`). Supports running an Apex Test Class, a specific test method (`classes:<ApexTestClassName>.<methodName>`), an Apex Class (automatically mapped to its Apex Test Class), or all `@isTest` classes when omitted. Defaults to human format with `--code-coverage`, `--detailed-coverage`, and `--wait 10`. |

---

## 6. Pull Request & Branch Automation (GitHub Actions)

When a developer opens a Pull Request within the repository (`head.repo.full_name == github.repository`), two GitHub Actions workflows coordinate to standardize the PR description and verification checklist.

```mermaid
sequenceDiagram
    actor Dev as Developer
    participant GH as GitHub PR Event (opened)
    participant TPL as Workflow: Apply pull request template
    participant CHK as Workflow: PR Branch Checklist
    actor Admin as Repository / Org Admin

    Dev->>GH: Open PR from feature/*, bugfix/*, hotfix/*, or release/*
    par Parallel Trigger on pull_request: [opened]
        GH->>TPL: Start apply-template job
        TPL->>TPL: Match ^(feature|bugfix|hotfix|release)(?:/|[-_]|$)
        TPL->>GH: Fetch .github/PULL_REQUEST_TEMPLATE/<kind>.md
        TPL->>GH: Replace PR body if empty or default template\n(preserving any <!-- branch-checklist --> suffix)
    and
        GH->>CHK: Start add-checklist job
        CHK->>CHK: Match ^(feature|bugfix|hotfix)(?:/|[-_]|$)
        opt Body empty or still default template
            CHK->>GH: Poll up to 6 x 2s waiting for branch template
        end
        CHK->>GH: Append <!-- branch-checklist --> + branch checklist
    end
    Admin->>GH: Review PR, verify checklist items, approve & merge to main
```

### 6.1 Pull Request Templates & Branch Checklists

- **Default Template (`.github/pull_request_template.md`)**: Shared baseline with Summary, Change type, Related work, Scope and implementation, Testing and validation, Deployment and configuration, and Review checklist.
- **Branch-Specific Templates (`.github/PULL_REQUEST_TEMPLATE/`)**:
  - `feature.md`: Summary, Related issue, Implementation, Verification, Salesforce notes, Checklist.
  - `bugfix.md`: Bug and impact, Related issue, Root cause and fix, Verification, Salesforce notes, Checklist.
  - `hotfix.md`: Production issue and impact, Related incident/issue, Fix and risk, Verification, Deployment, Checklist.
  - `release.md`: Release version and scope, Related milestone/issues, Deployment plan, Validation, Post-deployment checks, Checklist.
- **Appended Branch Checklists (`pr-branch-checklist.yml`)**:
  - `feature*`: Apex tests pass (75%+ coverage), LWC/Flow tested in sandbox, Permission sets updated, Dry-run deploy OK.
  - `bugfix*`: Root cause described, Regression test added, Tested in sandbox.
  - `hotfix*`: Prod issue linked, Minimal change only, Dry-run deploy to prod OK, Also merge to develop.

---

## 7. Production CI/CD Pipeline (`Validate and Deploy to Production`)

Defined in `.github/workflows/validate-and-deploy-main.yml`, this two-job pipeline validates and deploys merged changes to Salesforce Production.

### 7.1 Triggers, Permissions & Concurrency

- **Automatic Trigger:** `push` to `main`, ignoring non-deployable paths (`*.md`, `**/*.md`, `.githooks/**`, `.husky/**`, `.vscode/**`, `scripts/**`, `config/**`, `.prettierrc`, `.prettierignore`, `eslint.config.js`, `jest.config.js`, PR templates, and the other 3 workflow files).
- **Manual Trigger (`workflow_dispatch`):**
  - `mode`: `validate-and-deploy` (default) or `validate-only`.
  - `base_ref`: Commit/ref for delta diff (default `HEAD~1`).
- **Concurrency:** `group: validate-and-deploy-main` with `cancel-in-progress: false` so concurrent merges queue cleanly without aborting an active Production deployment.
- **Permissions:** Least privilege (`contents: read`, `actions: read`).

### 7.2 Pipeline Architecture & Failed-Run Recovery

```mermaid
flowchart TD
    TRIGGER(["Push to main / Manual workflow_dispatch"]) --> CHECKOUT1["Job 1: validate\nCheckout main (fetch-depth: 0) + Node 22"]
    CHECKOUT1 --> DELTA1["Run .github/scripts/sf-delta.js\nCompare EVENT_BEFORE (or base_ref) -> HEAD"]
    DELTA1 --> RECOVER{"Push touched SF metadata\n& prior push run failed/cancelled?"}
    RECOVER -->|Yes| ROLLBACK["Query GitHub Actions API\nExpand base_sha back to last\ncompleted 'success' ancestor"]
    RECOVER -->|No| PLAN
    ROLLBACK --> PLAN["Generate delta-plan.json\n(sourceDirs, 7-stage plan, deletedPaths, testClasses)"]

    PLAN --> HASCHG{"has_changes == 'true'?"}
    HASCHG -->|No| SKIP(["Skip CLI, Validate & Deploy\nWrite summary & Exit 0"])
    HASCHG -->|Yes| LWCCHECK["Install @salesforce/cli & npm deps\nRun npm run lint (ESLint)\nRun npm run test:unit (sfdx-lwc-jest)"]

    LWCCHECK --> AUTH1["Authenticate Production Org\nParse SF_PROD_AUTH_URL -> umask 077 temp file\nsf org login sfdx-url --alias ProductionOrg"]
    AUTH1 --> VALRUN["Run .github/scripts/sf-run-delta.js --mode validate\nBuild destructiveChangesPost.xml if deletions exist\nResolve Apex Test Level -> sf project deploy validate"]
    VALRUN --> VALREP["Fetch Deploy Report & JSON Coverage\nsfdx deploy report -> sf-deploy-report.js\nPublish Coverage Bars & Step Summary"]

    VALREP --> DEPLOYGATE{"Job 1 succeeded &\nmode != validate-only?"}
    DEPLOYGATE -->|No| STOP(["Stop before Production Deploy"])
    DEPLOYGATE -->|Yes| JOB2["Job 2: deploy\nCheckout main + Setup Node 22 + Install sf CLI"]
    JOB2 --> AUTH2["Authenticate Production Org (SF_PROD_AUTH_URL)"]
    AUTH2 --> DEPRUN["Regenerate delta-plan (base_sha -> head_sha)\nRun sf-run-delta.js --mode deploy\nsf project deploy start --wait 30 --verbose"]
    DEPRUN --> DEPREP["Publish Deployment Summary\nsf-deploy-report.js -> GITHUB_STEP_SUMMARY"]
```

### 7.3 Delta Detection & 7-Stage Metadata Classification (`.github/scripts/sf-delta.js`)

1. Reads package directories from `sfdx-project.json` (defaulting to `force-app/main/default/`).
2. Compiles `.forceignore` glob patterns and excludes ignored paths from `git diff --name-status --no-renames -z`.
3. Resolves bundle directories (`lwc`, `aura`, `experiences`, `digitalExperiences`, `wave`, `bots`, and nested `staticresources` folders) and pairs `-meta.xml` files with their companion primary source files.
4. Handles deleted files carefully: if a sub-file inside an existing bundle was deleted (e.g., a stylesheet inside an LWC), the updated bundle is queued for deployment; if the entire component was deleted, it is added to `deletedPaths` for `destructiveChangesPost.xml` generation via a temporary detached `git worktree` at `baseSha`.
5. Classifies changed targets into a 7-stage dependency order for structured reporting:
   - **Stage 1:** Object and its fields (`objects` — standard objects sorted before custom `*__*`, and `.object-meta.xml` before sub-metadata)
   - **Stage 2:** Permission Set (`permissionsets`)
   - **Stage 3:** Apex classes & triggers (`classes`, `triggers`)
   - **Stage 4:** LWC, VF page, Aura Component (`lwc`, `pages`, `components`, `aura`)
   - **Stage 5:** Page Layout (`layouts`)
   - **Stage 6:** Lightning Page Layout (`flexipages`)
   - **Stage 7:** Others (ordered by dependency: `labels`, `staticresources`, `globalvaluesets`, `standardvaluesets`, `custommetadata`, `tabs`, `quickactions`, `flows`, `flowdefinitions`, `workflows`, `approvalprocesses`, `email`, `reports`, `dashboards`, `applications`, `contentassets`, `custompermissions`, `permissionsetgroups`, `roles`, `groups`, `queues`, `sharingrules`, `profiles`)

### 7.4 Dynamic Apex Test Level Resolution (`.github/scripts/sf-run-delta.js`)

Because Production orgs enforce Apex test execution whenever Apex metadata is modified or deleted—and `sf project deploy validate` requires a test level other than `NoTestRun`—`resolveApexTestArgs()` determines the exact test scope automatically:

| Delta Scenario | Validation (`validate` job) | Deployment (`deploy` job) |
| --- | --- | --- |
| **Apex Class / Trigger modified or added** (all matched to an Apex Test Class) | `--test-level RunSpecifiedTests` with matched Apex Test Classes | `--test-level RunSpecifiedTests` with matched Apex Test Classes |
| **Apex Test Class modified or added** | Included directly in `--test-level RunSpecifiedTests` | Included directly in `--test-level RunSpecifiedTests` |
| **Apex Class / Trigger unmatched** (or **Apex deleted**) | `--test-level RunSpecifiedTests` with all repo `@isTest` classes (or `RunLocalTests` if none) | `--test-level RunSpecifiedTests` with all repo `@isTest` classes (or `RunLocalTests` if none) |
| **Non-Apex metadata only** (Objects, Fields, LWC, Layouts, Permission Sets, etc.) | `--test-level RunSpecifiedTests` with all repo `@isTest` classes (or `RunLocalTests`) | No extra `--test-level` flag passed (standard Production default) |

---

## 8. Post-Merge Branch Synchronization (`Sync Branches with Main`)

Defined in `.github/workflows/Sync-Branches-with-Main.yml`, this workflow ensures all remote Sandbox branches automatically stay aligned with `main` after every PR merge or push to `main`.

```mermaid
flowchart TD
    START(["Push to main or Manual workflow_dispatch\n(ubuntu-latest | macos-latest | windows-latest)"]) --> FETCH["Discover all remote heads\ngit ls-remote --heads origin"]
    FETCH --> LOOP{"For each remote branch"}
    LOOP -->|"main or gh-pages"| EXCLUDE["Skip excluded branch"]
    LOOP -->|Other branch| ANC{"origin/main already\nan ancestor?"}
    ANC -->|Yes| UPTODATE["Record: Already up to date"]
    ANC -->|No| MERGE["git checkout -B <branch> origin/<branch>\ngit merge --no-edit origin/main"]
    MERGE --> CLEAN{"Clean merge?"}
    CLEAN -->|Yes| PUSH["git push origin HEAD:refs/heads/<branch>\n(No --force)"]
    PUSH -->|OK| SYNCED["Record: Synced"]
    PUSH -->|Rejected| PFAIL["Record: Push failed"]
    CLEAN -->|Conflict| ABORT["Log conflicting files\ngit merge --abort & git reset --hard\n(Remote left untouched)"]
    ABORT --> CONF["Record: Merge conflict (skipped)"]

    EXCLUDE & UPTODATE & SYNCED & PFAIL & CONF --> SUMMARY["Write Markdown Table to\nGITHUB_STEP_SUMMARY"]
    SUMMARY --> EXITCHECK{"Any Conflicts or\nPush Failures?"}
    EXITCHECK -->|Yes| FAIL(["Exit 1 (Make drift visible\nfor manual conflict resolution)"])
    EXITCHECK -->|No| PASS(["Exit 0"])
```

---

## 9. Live VS Code Pull Watcher (`Main CI/CD` Terminal)

When a developer pulls `main` locally (either via CLI or VS Code Source Control), the `post-merge` (or `post-rewrite` after rebase) hook executes `scripts/watch-main-cicd.js`.

```mermaid
sequenceDiagram
    actor Dev as Developer
    participant Git as Git (post-merge / post-rewrite)
    participant Script as scripts/watch-main-cicd.js
    participant VSCExt as VS Code Ext: demoproject-cicd-watch
    participant Term as VS Code Terminal: Main CI/CD
    participant GHA as GitHub Actions API / gh CLI

    Dev->>Git: git pull origin main (or VS Code Sync/Pull)
    Git->>Script: Invoke launcherMode()
    Script->>Script: Check branch == 'main' & sf-delta.js\n(hasPulledSalesforceChanges)
    alt Triggered from VS Code Source Control GUI
        Script->>VSCExt: Write .git/main-cicd-watch.json ({ sha, timestamp })
        VSCExt->>Term: Open/Show 'Main CI/CD' terminal
        Term->>Script: Run watch-main-cicd.js --watch --sha <sha>
    else Triggered from Terminal (or SF_PULL_WATCH_MODE=window)
        Script->>Script: Run watchMode() inline or in new window
    end
    loop Poll every 3s until run completed
        Script->>GHA: Fetch workflow run & job steps (gh api / HTTPS)
        Script-->>Dev: Render live progress bar (10% -> 45% -> 85% -> 100%)
    end
    Script->>GHA: Fetch job logs (or local sf project deploy report fallback)
    Script-->>Dev: Display Class Code Coverage bars, Validated/Deployed Metadata,\nTest Summary, or Failure Tail Logs
```

### Watcher Configuration & Diagnostics

- **Manual Execution:** `npm run cicd:watch` (watches the latest `main` workflow run).
- **Separate Window Mode:** Set `SF_PULL_WATCH_MODE=window`.
- **Opt-Out:** Set `SF_DISABLE_PULL_WATCH=1`.
- **Diagnostics & Auto-Repair:** Run `node scripts/doctor-cicd-watch.js` (or `--fix`) to verify Node.js, `core.hooksPath`, executable permissions on `.githooks/post-merge` and `post-rewrite`, `code` CLI availability, `demoproject.demoproject-cicd-watch` installation, and `gh auth status`.

---

## 10. Quality Checks & Verification Matrix

| Verification Layer | Tool / Command | Trigger / Scope | What It Validates |
| --- | --- | --- | --- |
| **LWC / Aura Linting** | `npm run lint` (`eslint`) | Pre-commit (`lint-staged`) & Production `validate` job | Enforces Salesforce LWC (`@salesforce/eslint-config-lwc/recommended`) and Aura Locker/best-practice rules. |
| **LWC Unit Testing** | `npm run test:unit` (`sfdx-lwc-jest`) | Pre-commit (related tests) & Production `validate` job (full suite) | Executes Jest unit tests for Lightning Web Components. |
| **Code Formatting** | `npm run prettier` / `prettier:verify` | On demand | Formats Apex, LWC HTML/JS/CSS, Aura, XML metadata, JSON, YAML, and Markdown. |
| **Apex Unit Tests** | `sf testing` / `sf validate` | On demand (Sandbox) & Production `validate`/`deploy` jobs | Executes `@isTest` Apex Test Classes with code coverage reporting (75%+ Production threshold). |
| **Sandbox Git Gate** | `demoproject-sf-plugin` (`prerun.js`) | Before `sf deploy`, `sf project deploy start/quick` | Ensures clean working tree and all commits pushed to `origin` on Sandbox branches. |

---

## 11. End-to-End Operational Runbook

### Phase 1: Repository & Governance Setup (One-Time Admin Setup)
1. Create the repository from `Salesforce-Demo-Project` using **Use this template**.
2. Create the six standard branches (`main`, `develop`, `feature`, `bugfix`, `hotfix`, `release`).
3. Configure the **`Only Admin can Merge`** ruleset targeting `main` with `Organization admin` and `Repository admin` in the bypass list, enabling **Restrict updates**, **Restrict deletions**, **Block force pushes**, and **Require a pull request before merging**.
4. Add `SF_PROD_AUTH_URL` to **GitHub Settings → Secrets and variables → Actions**.

### Phase 2: Developer Workstation Onboarding (Per Developer)
1. Clone the repository and run `npm install` (links `demoproject-sf-plugin`, installs `demoproject-cicd-watch` VS Code extension, and registers Git hooks).
2. Authorize Sandbox and Production orgs in VS Code (`SFDX: Authorize an Org`) or via `sf org login web`.
3. *(Recommended on multi-org machines)* Pin org aliases in local Git config:
   ```sh
   git config sf.prod-org <your-prod-alias-or-username>
   git config sf.sandbox-org <your-sandbox-alias-or-username>
   ```
4. *(Optional)* Run `gh auth login` and `node scripts/doctor-cicd-watch.js` to verify full log/coverage rendering in the `Main CI/CD` pull watcher.

### Phase 3: Sandbox Development Loop
1. Switch to a Sandbox branch (`git switch feature` / `develop` / `bugfix` / `hotfix` / `release`). The `post-checkout` hook sets the Sandbox org as the default `target-org`.
2. Pull the latest synced changes (`git pull origin <branch>`).
3. Develop code/metadata under `force-app/main/default/`.
4. Stage and commit (`pre-commit` automatically runs ESLint and related LWC Jest tests), then push to `origin`:
   ```sh
   git add force-app/
   git commit -m "Describe change"
   git push origin <branch>
   ```
5. Validate, run Apex tests, and deploy to Sandbox:
   ```sh
   sf validate classes:<ApexClassName>
   sf testing classes:<ApexTestClassName>
   sf deploy classes:<ApexClassName>
   ```

### Phase 4: Production Release Loop
1. Open a Pull Request from the Sandbox branch into `main`.
2. Confirm the auto-applied PR template and branch checklist are filled in and verified.
3. An Admin reviews the diff, confirms all checks pass, approves, and merges the PR into `main`.
4. **Validate and Deploy to Production** runs automatically (delta detection → ESLint + LWC Jest → `sf project deploy validate` → `sf project deploy start`).
5. **Sync Branches with Main** automatically merges `main` back into all remote Sandbox branches.
6. Developers pull `main` locally (`git pull origin main`) and observe the live deployment status and code coverage report in the `Main CI/CD` VS Code terminal.
