"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const WORKFLOW_NAME = "Validate and Deploy to Production";
const WORKFLOW_FILE = "validate-and-deploy-main.yml";
const DEFAULT_POLL_ATTEMPTS = 12;
const DEFAULT_POLL_INTERVAL_MS = 3000;

/**
 * Run a command synchronously and return status + trimmed stdout/stderr.
 * @param {string} cmd
 * @param {string[]} args
 * @param {import('node:child_process').SpawnSyncOptions} [opts]
 */
function runCmd(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    encoding: "utf8",
    windowsHide: true,
    ...opts
  });
  return {
    status: res.status ?? 1,
    stdout: (res.stdout || "").trim(),
    stderr: (res.stderr || "").trim()
  };
}

function resolveExecutable(name, extraCandidates = []) {
  const probeCmd = process.platform === "win32" ? "where.exe" : "which";
  const probe = runCmd(probeCmd, [name]);
  if (probe.status === 0 && probe.stdout) {
    return probe.stdout.split(/\r?\n/)[0].trim();
  }
  for (const candidate of extraCandidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function findGhExe() {
  const candidates =
    process.platform === "win32"
      ? [
          path.join(
            process.env.ProgramFiles || "C:\\Program Files",
            "GitHub CLI",
            "gh.exe"
          ),
          path.join(
            process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
            "GitHub CLI",
            "gh.exe"
          ),
          path.join(
            process.env.LOCALAPPDATA || "",
            "Programs",
            "GitHub CLI",
            "gh.exe"
          )
        ]
      : ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh"];
  return resolveExecutable("gh", candidates);
}

function getRepoSlugFromGit(repoRoot) {
  const remoteRes = runCmd("git", ["remote", "get-url", "origin"], {
    cwd: repoRoot
  });
  if (remoteRes.status !== 0 || !remoteRes.stdout) {
    return null;
  }
  const url = remoteRes.stdout.trim();
  const match = url.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/i);
  return match ? match[1] : null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function launchWatcherTerminal(repoRoot, headSha) {
  const scriptPath = path.resolve(__filename);
  const nodeExe = process.execPath;

  if (process.platform === "win32") {
    const psExe =
      resolveExecutable("pwsh", [
        path.join(
          process.env.ProgramFiles || "C:\\Program Files",
          "PowerShell",
          "7",
          "pwsh.exe"
        )
      ]) || "powershell.exe";

    const quotePs = (s) => `'${String(s).replace(/'/g, "''")}'`;
    const innerCmd = `& ${quotePs(nodeExe)} ${quotePs(scriptPath)} --watch --sha ${quotePs(headSha)}`;
    const launchScript = [
      `$argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-NoExit', '-Command', ${quotePs(innerCmd)})`,
      `Start-Process -FilePath ${quotePs(psExe)} -WorkingDirectory ${quotePs(repoRoot)} -ArgumentList $argList`
    ].join("; ");

    const res = runCmd(
      psExe,
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", launchScript],
      { cwd: repoRoot }
    );
    return res.status === 0;
  }

  if (process.platform === "darwin") {
    const shellCmd = `cd ${JSON.stringify(repoRoot)} && ${JSON.stringify(nodeExe)} ${JSON.stringify(scriptPath)} --watch --sha ${JSON.stringify(headSha)}; printf '\\nPress Enter to close...'; read -r _`;
    const appleScript = `tell application "Terminal"\n  do script ${JSON.stringify(shellCmd)}\n  activate\nend tell`;
    const child = spawn("osascript", ["-e", appleScript], {
      cwd: repoRoot,
      detached: true,
      stdio: "ignore"
    });
    child.unref();
    return true;
  }

  if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
    const bashCmd = `cd ${JSON.stringify(repoRoot)} && ${JSON.stringify(nodeExe)} ${JSON.stringify(scriptPath)} --watch --sha ${JSON.stringify(headSha)}; printf '\\nPress Enter to close...'; read -r _`;
    const candidates = [
      ["x-terminal-emulator", ["-e", "bash", "-lc", bashCmd]],
      ["gnome-terminal", ["--", "bash", "-lc", bashCmd]],
      ["konsole", ["-e", "bash", "-lc", bashCmd]],
      ["xfce4-terminal", ["-e", `bash -lc ${JSON.stringify(bashCmd)}`]],
      ["xterm", ["-e", "bash", "-lc", bashCmd]]
    ];
    for (const [bin, args] of candidates) {
      if (resolveExecutable(bin)) {
        const child = spawn(bin, args, {
          cwd: repoRoot,
          detached: true,
          stdio: "ignore"
        });
        child.unref();
        return true;
      }
    }
  }

  return false;
}

function fetchRunsWithGh(ghExe, repoSlug) {
  const args = [
    "api",
    `repos/${repoSlug}/actions/workflows/${WORKFLOW_FILE}/runs?branch=main&per_page=10`
  ];
  const res = runCmd(ghExe, args);
  if (res.status !== 0 || !res.stdout) {
    return null;
  }
  try {
    const data = JSON.parse(res.stdout);
    return Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
  } catch {
    return null;
  }
}

async function fetchRunsWithHttp(repoSlug) {
  try {
    const res = await fetch(
      `https://api.github.com/repos/${repoSlug}/actions/workflows/${WORKFLOW_FILE}/runs?branch=main&per_page=10`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "DemoProject-GitHook"
        }
      }
    );
    if (!res.ok) {
      return null;
    }
    const data = await res.json();
    return Array.isArray(data.workflow_runs) ? data.workflow_runs : [];
  } catch {
    return null;
  }
}

function resolveCanonicalRepo(ghExe, fallbackSlug) {
  if (!ghExe || !fallbackSlug) {
    return fallbackSlug;
  }
  const res = runCmd(ghExe, [
    "repo",
    "view",
    fallbackSlug,
    "--json",
    "nameWithOwner"
  ]);
  if (res.status === 0 && res.stdout) {
    try {
      const parsed = JSON.parse(res.stdout);
      if (parsed && parsed.nameWithOwner) {
        return parsed.nameWithOwner;
      }
    } catch {
      // Keep fallbackSlug
    }
  }
  return fallbackSlug;
}

function isGhAuthenticated(ghExe) {
  if (!ghExe) {
    return false;
  }
  return runCmd(ghExe, ["auth", "status"]).status === 0;
}

async function fetchRunDetails(ghExe, repoSlug, runId) {
  if (ghExe && isGhAuthenticated(ghExe)) {
    const runRes = runCmd(ghExe, [
      "api",
      `repos/${repoSlug}/actions/runs/${runId}`
    ]);
    const jobsRes = runCmd(ghExe, [
      "api",
      `repos/${repoSlug}/actions/runs/${runId}/jobs`
    ]);
    if (runRes.status !== 0 || !runRes.stdout) {
      return null;
    }
    try {
      const parsedRun = JSON.parse(runRes.stdout);
      if (!parsedRun || !parsedRun.id) {
        return null;
      }
      const parsedJobs =
        jobsRes.status === 0 && jobsRes.stdout
          ? JSON.parse(jobsRes.stdout)
          : {};
      return {
        run: parsedRun,
        jobs: Array.isArray(parsedJobs.jobs) ? parsedJobs.jobs : []
      };
    } catch {
      return null;
    }
  }

  try {
    const [runHttp, jobsHttp] = await Promise.all([
      fetch(`https://api.github.com/repos/${repoSlug}/actions/runs/${runId}`, {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "DemoProject-GitHook"
        }
      }),
      fetch(
        `https://api.github.com/repos/${repoSlug}/actions/runs/${runId}/jobs`,
        {
          headers: {
            Accept: "application/vnd.github+json",
            "User-Agent": "DemoProject-GitHook"
          }
        }
      )
    ]);
    if (!runHttp.ok) {
      return null;
    }
    const run = await runHttp.json();
    const jobsData = jobsHttp.ok ? await jobsHttp.json() : { jobs: [] };
    return { run, jobs: jobsData.jobs || [] };
  } catch {
    return null;
  }
}

/**
 * Strip ANSI escape sequences and GitHub log timestamps.
 * @param {string} rawLine
 */
function cleanLogLine(rawLine) {
  return rawLine
    .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
    .replace(/\r/g, "")
    .replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s?/, "");
}

/**
 * Fetch plain-text logs for a GitHub Actions job (requires --allow-escape-sequences).
 */
function fetchJobLog(ghExe, repoSlug, jobId) {
  if (!ghExe || !isGhAuthenticated(ghExe)) {
    return "";
  }
  const res = runCmd(
    ghExe,
    [
      "api",
      "--allow-escape-sequences",
      `repos/${repoSlug}/actions/jobs/${jobId}/logs`
    ],
    { maxBuffer: 20 * 1024 * 1024 }
  );
  return res.status === 0 ? res.stdout : "";
}

/**
 * Parse Salesforce metadata tables, coverage bars, test summary, and errors from a job log.
 * @param {string} rawLog
 */
function parseJobSalesforceSummary(rawLog) {
  const lines = (rawLog || "").split(/\n/).map(cleanLogLine);
  const metadataRows = [];
  const coverageLines = [];
  const testSummary = [];
  const deltaTargets = [];
  const stages = [];
  let currentStage = null;
  let deployId = "";
  let statusLine = "";
  let elapsed = "";
  let noChangesMsg = "";

  const ensureStage = (title = "") => {
    if (!currentStage) {
      currentStage = {
        title,
        deployId: "",
        metadataRows: [],
        testSummary: []
      };
      stages.push(currentStage);
    }
    return currentStage;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^No deployable Salesforce metadata changes/i.test(trimmed)) {
      noChangesMsg = trimmed;
    }

    const stageMatch = trimmed.match(/^===\s*(Stage\s+\d+:\s*[^=]+?)\s*===$/i);
    if (stageMatch) {
      currentStage = {
        title: stageMatch[1].trim(),
        deployId: "",
        metadataRows: [],
        testSummary: []
      };
      stages.push(currentStage);
      continue;
    }

    if (/^Changed Metadata Targets\s*\(/i.test(trimmed)) {
      for (let j = i + 1; j < lines.length; j++) {
        const t = lines[j].trim();
        if (t.startsWith("+ ") || t.startsWith("Stage ")) {
          if (t.startsWith("+ ")) {
            deltaTargets.push(t.slice(2).trim());
          }
        } else {
          break;
        }
      }
    }

    const deployIdMatch = trimmed.match(/^Deploy ID:\s*(0Af[A-Za-z0-9]+)/i);
    if (deployIdMatch) {
      deployId = deployIdMatch[1];
      if (currentStage) {
        currentStage.deployId = deployIdMatch[1];
      }
    }
    if (/^Status:\s*/i.test(trimmed)) {
      statusLine = trimmed.replace(/^Status:\s*/i, "");
    }
    if (/^Elapsed Time:\s*/i.test(trimmed)) {
      elapsed = trimmed.replace(/^Elapsed Time:\s*/i, "");
    }

    // Capture Validated Source / Deployed Source table
    if (/^(Validated Source|Deployed Source)$/i.test(trimmed)) {
      const stageRef = currentStage ? ensureStage(currentStage.title) : null;
      let j = i + 1;
      while (j < lines.length) {
        const tblLine = lines[j];
        if (!tblLine.trim()) {
          break;
        }
        metadataRows.push(tblLine);
        if (stageRef) {
          stageRef.metadataRows.push(tblLine);
        }
        j++;
      }
    }

    // Capture Test Results Summary
    if (/^Test Results Summary$/i.test(trimmed)) {
      const stageRef = currentStage ? ensureStage(currentStage.title) : null;
      for (let j = i + 1; j < lines.length; j++) {
        const sLine = lines[j].trim();
        if (!sLine) {
          break;
        }
        testSummary.push(sLine);
        if (stageRef) {
          stageRef.testSummary.push(sLine);
        }
      }
    }

    // Capture Code Coverage section emitted by sf-deploy-report.js
    if (/^=== Code Coverage ===$/i.test(trimmed)) {
      for (let j = i + 1; j < lines.length; j++) {
        const cLine = lines[j];
        const cTrim = cLine.trim();
        if (
          !cTrim ||
          cTrim.startsWith("===") ||
          cTrim.startsWith("##[") ||
          /^Post job cleanup\.?$/i.test(cTrim) ||
          /^Cleaning up orphan processes/i.test(cTrim) ||
          /^\[command\]/i.test(cTrim) ||
          !/\[[█░]+\]/.test(cTrim)
        ) {
          break;
        }
        coverageLines.push(cLine);
      }
    }
  }

  return {
    deployId,
    statusLine,
    elapsed,
    metadataRows,
    testSummary,
    coverageLines,
    deltaTargets,
    stages,
    noChangesMsg
  };
}

function renderProgressBar(pct, width = 24) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const filled = Math.round((clamped / 100) * width);
  return `[${"█".repeat(filled)}${"░".repeat(width - filled)}] ${String(clamped).padStart(3)}%`;
}

/**
 * Derive current pipeline progress % and label from GitHub Actions jobs.
 */
function computePipelineProgress(run, jobs) {
  if (run.status === "completed") {
    return {
      pct: 100,
      label:
        run.conclusion === "success"
          ? "Validate & Deploy completed successfully"
          : `Pipeline finished (${run.conclusion || "completed"})`
    };
  }

  const validateJob = jobs.find((j) => /validate/i.test(j.name));
  const deployJob = jobs.find((j) => /deploy/i.test(j.name));

  if (!validateJob || validateJob.status === "queued") {
    return { pct: 10, label: "Starting validation runner..." };
  }
  if (validateJob.status === "in_progress") {
    const activeStep = (validateJob.steps || []).find(
      (s) => s.status === "in_progress"
    );
    const stepName = activeStep ? activeStep.name : "";
    if (/validate delta/i.test(stepName)) {
      return {
        pct: 45,
        label: "Validating changed metadata & running Apex tests..."
      };
    }
    if (/lint|lwc/i.test(stepName)) {
      return { pct: 35, label: "Running LWC ESLint & Jest unit tests..." };
    }
    return { pct: 25, label: "Preparing Salesforce validation..." };
  }

  if (validateJob.status === "completed") {
    if (validateJob.conclusion !== "success") {
      return { pct: 100, label: "Validation failed (deployment skipped)" };
    }
    if (!deployJob || deployJob.status === "queued") {
      return {
        pct: 60,
        label: "Validation passed. Starting Production deployment..."
      };
    }
    if (deployJob.status === "in_progress") {
      const activeStep = (deployJob.steps || []).find(
        (s) => s.status === "in_progress"
      );
      const stepName = activeStep ? activeStep.name : "";
      if (/deploy/i.test(stepName)) {
        return {
          pct: 85,
          label: "Deploying validated metadata to Production..."
        };
      }
      return { pct: 70, label: "Preparing Production deployment..." };
    }
  }

  return { pct: 95, label: "Finalizing..." };
}

/**
 * Resolve the Production org alias/username:
 * SF_PROD_ORG env -> .env -> git config sf.prod-org -> config/orgs.json (if authenticated) -> auto-detect.
 * Returns "" when not configured or not authenticated (sf then falls back to the default target-org).
 */
function resolveProdOrgUsername(repoRoot) {
  let override = "";
  if (process.env.SF_PROD_ORG && process.env.SF_PROD_ORG.trim()) {
    override = process.env.SF_PROD_ORG.trim();
  }
  if (!override) {
    try {
      const envPath = path.join(repoRoot, ".env");
      if (fs.existsSync(envPath)) {
        const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
        for (let i = lines.length - 1; i >= 0; i--) {
          const m = lines[i].match(
            /^\s*(?:export\s+)?SF_PROD_ORG\s*=\s*(.+?)\s*$/
          );
          if (m) {
            const val = m[1].replace(/^["']|["']$/g, "").trim();
            if (val) {
              override = val;
              break;
            }
          }
        }
      }
    } catch {
      // Ignore unreadable .env.
    }
  }
  if (!override) {
    const res = spawnSync("git", ["config", "--get", "sf.prod-org"], {
      cwd: repoRoot,
      encoding: "utf8"
    });
    if (res.status === 0 && String(res.stdout || "").trim()) {
      override = String(res.stdout).trim();
    }
  }

  try {
    const resolverPath = path.join(repoRoot, ".githooks", "resolve-org.js");
    if (fs.existsSync(resolverPath)) {
      const { resolveOrg } = require(resolverPath);
      const resolved = resolveOrg({
        env: "production",
        repo: repoRoot,
        override
      });
      if (resolved && resolved.ok && resolved.target) {
        return resolved.target;
      }
    }
  } catch {
    // Fall back to explicit override if resolver fails.
  }

  return override || "";
}

/**
 * Fallback: query local `sf project deploy report` for class coverage if job log didn't include it.
 */
function fetchLocalCoverageFallback(repoRoot, deployId) {
  if (!deployId) {
    return [];
  }
  const os = require("node:os");
  const covDir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-cov-watch-"));
  const prodOrg = resolveProdOrgUsername(repoRoot);
  try {
    const sfArgs = [
      "project",
      "deploy",
      "report",
      "--job-id",
      deployId,
      ...(prodOrg ? ["--target-org", prodOrg] : []),
      "--coverage-formatters",
      "json-summary",
      "--results-dir",
      covDir,
      "--json"
    ];
    const res =
      process.platform === "win32"
        ? spawnSync(
            process.env.ComSpec || "cmd.exe",
            [
              "/d",
              "/s",
              "/c",
              `"sf ${sfArgs.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ")}"`
            ],
            {
              cwd: repoRoot,
              encoding: "utf8",
              windowsHide: true,
              windowsVerbatimArguments: true
            }
          )
        : spawnSync("sf", sfArgs, {
            cwd: repoRoot,
            encoding: "utf8"
          });
    const covFile = path.join(covDir, "coverage", "coverage-summary.json");
    if (res.status !== 0 && !fs.existsSync(covFile)) {
      return [];
    }
    if (!fs.existsSync(covFile)) {
      return [];
    }
    const summary = JSON.parse(fs.readFileSync(covFile, "utf8"));
    const rows = [];
    for (const [key, val] of Object.entries(summary)) {
      if (key === "total" || !val || typeof val !== "object") {
        continue;
      }
      const lines = val.lines || {};
      const total = Number(lines.total ?? 0);
      const covered = Number(lines.covered ?? 0);
      const pct =
        typeof lines.pct === "number"
          ? lines.pct
          : total > 0
            ? Math.round((covered / total) * 100)
            : 0;
      rows.push({
        name: key.replace(/^no-map[\\/]/i, ""),
        pct,
        covered,
        total
      });
    }
    if (rows.length === 0) {
      return [];
    }
    const maxLen = Math.max(...rows.map((r) => r.name.length), 18);
    return rows
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((c) => {
        const pctStr = `${String(Math.round(c.pct)).padStart(3)}%`;
        return `  ${c.name.padEnd(maxLen)}  ${renderProgressBar(c.pct, 20).replace(/\s+\d+%$/, "")} ${pctStr} (${c.covered}/${c.total} lines)`;
      });
  } catch {
    return [];
  } finally {
    fs.rmSync(covDir, { recursive: true, force: true });
  }
}

function printSection(title, lines) {
  if (!lines || lines.length === 0) {
    return;
  }
  console.log(`\n${title}`);
  for (const line of lines) {
    console.log(line);
  }
}

function renderSalesforceDetails(repoRoot, ghExe, ghAuthed, repoSlug, jobs) {
  const validateJob = jobs.find((j) => /validate/i.test(j.name));
  const deployJob = jobs.find((j) => /deploy/i.test(j.name));

  const validateSummary =
    validateJob && ghAuthed
      ? parseJobSalesforceSummary(fetchJobLog(ghExe, repoSlug, validateJob.id))
      : null;
  const deploySummary =
    deployJob && deployJob.conclusion !== "skipped" && ghAuthed
      ? parseJobSalesforceSummary(fetchJobLog(ghExe, repoSlug, deployJob.id))
      : null;

  const noChanges =
    Boolean(validateSummary && validateSummary.noChangesMsg) ||
    Boolean(
      validateJob &&
      validateJob.conclusion === "success" &&
      deployJob &&
      deployJob.conclusion === "skipped" &&
      validateSummary &&
      validateSummary.metadataRows.length === 0 &&
      validateSummary.deltaTargets.length === 0
    );

  if (noChanges) {
    return { rendered: false, noChanges: true };
  }

  let coverageLines = validateSummary ? validateSummary.coverageLines : [];
  if (
    coverageLines.length === 0 &&
    validateSummary &&
    validateSummary.deployId
  ) {
    coverageLines = fetchLocalCoverageFallback(
      repoRoot,
      validateSummary.deployId
    );
  }

  printSection("Code Coverage (Classes)", coverageLines);

  if (validateSummary) {
    if (validateSummary.stages && validateSummary.stages.length > 0) {
      for (const st of validateSummary.stages) {
        if (st.metadataRows.length > 0) {
          printSection(
            `Validated Metadata — ${st.title} (Deploy ID: ${st.deployId || "N/A"})`,
            st.metadataRows
          );
        }
        if (st.testSummary.length > 0) {
          printSection(
            `Test Results Summary — ${st.title}`,
            st.testSummary.map((t) => `  ${t}`)
          );
        }
      }
    } else {
      if (validateSummary.metadataRows.length > 0) {
        printSection(
          `Validated Metadata (Deploy ID: ${validateSummary.deployId || "N/A"})`,
          validateSummary.metadataRows
        );
      } else if (validateSummary.deltaTargets.length > 0) {
        printSection(
          "Validated Metadata",
          validateSummary.deltaTargets.map((d) => `  - ${d}`)
        );
      }
      printSection(
        "Test Results Summary",
        validateSummary.testSummary.map((t) => `  ${t}`)
      );
    }
  }

  if (deploySummary) {
    if (deploySummary.stages && deploySummary.stages.length > 0) {
      for (const st of deploySummary.stages) {
        if (st.metadataRows.length > 0) {
          printSection(
            `Deployed Metadata — ${st.title} (Deploy ID: ${st.deployId || "N/A"})`,
            st.metadataRows
          );
        }
      }
    } else if (deploySummary.metadataRows.length > 0) {
      printSection(
        `Deployed Metadata (Deploy ID: ${deploySummary.deployId || "N/A"})`,
        deploySummary.metadataRows
      );
    } else if (deploySummary.deltaTargets.length > 0) {
      printSection(
        "Deployed Metadata",
        deploySummary.deltaTargets.map((d) => `  - ${d}`)
      );
    }
  }

  return { rendered: true, noChanges: false };
}

async function watchMode(repoRoot, targetSha, allowLatestFallback = true) {
  const commitMsg = runCmd(
    "git",
    ["log", "-1", "--pretty=%h %s", targetSha || "HEAD"],
    { cwd: repoRoot }
  ).stdout;
  const ghExe = findGhExe();
  const ghAuthed = isGhAuthenticated(ghExe);
  const rawSlug = getRepoSlugFromGit(repoRoot);
  const repoSlug = ghAuthed ? resolveCanonicalRepo(ghExe, rawSlug) : rawSlug;

  console.log(
    "======================================================================"
  );
  console.log(" Salesforce Production CI/CD (Validate & Deploy)");
  console.log(
    "======================================================================"
  );
  console.log(`Repository : ${repoSlug || "Unknown"}`);
  console.log(`Commit     : ${commitMsg || targetSha}`);

  if (!repoSlug) {
    console.error(
      'Could not determine GitHub repository from git remote "origin".'
    );
    process.exit(1);
  }

  let matchedRun = null;
  let latestRun = null;
  let recentRuns = [];

  for (let attempt = 1; attempt <= DEFAULT_POLL_ATTEMPTS; attempt++) {
    const runs = ghAuthed
      ? fetchRunsWithGh(ghExe, repoSlug)
      : await fetchRunsWithHttp(repoSlug);
    if (Array.isArray(runs) && runs.length > 0) {
      recentRuns = runs;
      latestRun = runs[0];
      matchedRun =
        runs.find((r) => targetSha && r.head_sha === targetSha) || null;
      if (matchedRun) {
        break;
      }
    }
    if (attempt < DEFAULT_POLL_ATTEMPTS) {
      await sleep(DEFAULT_POLL_INTERVAL_MS);
    }
  }

  const initialRun = matchedRun || (allowLatestFallback ? latestRun : null);
  if (!initialRun) {
    if (targetSha && !allowLatestFallback) {
      console.log(
        `\nNo "${WORKFLOW_NAME}" run was triggered for commit ${targetSha.slice(0, 7)}.`
      );
    } else {
      console.log(`\nNo "${WORKFLOW_NAME}" run found yet for ${repoSlug}.`);
    }
    console.log(
      `Check: https://github.com/${repoSlug}/actions/workflows/${WORKFLOW_FILE}`
    );
    return;
  }

  console.log(`Run URL    : ${initialRun.html_url}\n`);

  // Live loading bar loop (no noisy gh run watch boilerplate)
  let currentRun = initialRun;
  let currentJobs = [];
  let lastPrintedLine = "";

  if (currentRun.status !== "completed") {
    while (currentRun && currentRun.status !== "completed") {
      const details = await fetchRunDetails(ghExe, repoSlug, initialRun.id);
      if (details) {
        currentRun = details.run;
        currentJobs = details.jobs;
      }
      const { pct, label } = computePipelineProgress(currentRun, currentJobs);
      const barLine = `${renderProgressBar(pct)}  ${label}`;
      if (process.stdout.isTTY) {
        process.stdout.write(`\r\x1b[2K${barLine}`);
      } else if (barLine !== lastPrintedLine) {
        console.log(barLine);
        lastPrintedLine = barLine;
      }
      if (currentRun.status === "completed") {
        break;
      }
      await sleep(3000);
    }
    if (process.stdout.isTTY) {
      process.stdout.write("\n");
    }
  } else {
    const details = await fetchRunDetails(ghExe, repoSlug, initialRun.id);
    if (details) {
      currentRun = details.run;
      currentJobs = details.jobs;
    }
    const { pct, label } = computePipelineProgress(currentRun, currentJobs);
    console.log(`${renderProgressBar(pct)}  ${label}`);
  }

  const outcome = renderSalesforceDetails(
    repoRoot,
    ghExe,
    ghAuthed,
    repoSlug,
    currentJobs
  );

  if (outcome.noChanges) {
    console.log(
      `\nNo Salesforce metadata changes in commit ${String(initialRun.head_sha || targetSha).slice(0, 7)} (deployment skipped for this commit).`
    );

    if (ghAuthed && Array.isArray(recentRuns)) {
      const cancelledRun = recentRuns.find(
        (r) => r.id !== initialRun.id && r.conclusion === "cancelled"
      );
      if (cancelledRun) {
        console.log(
          `Note: Earlier run ${cancelledRun.id} (${cancelledRun.display_title}) was cancelled in queue.`
        );
      }

      for (const prev of recentRuns) {
        if (
          prev.id === initialRun.id ||
          prev.status !== "completed" ||
          prev.conclusion === "cancelled"
        ) {
          continue;
        }
        const prevDetails = await fetchRunDetails(ghExe, repoSlug, prev.id);
        if (!prevDetails) {
          continue;
        }
        const prevDeployJob = prevDetails.jobs.find((j) =>
          /deploy/i.test(j.name)
        );
        if (prevDeployJob && prevDeployJob.conclusion !== "skipped") {
          console.log(
            `\nLatest Salesforce Validate & Deploy (Run ${prev.id} — ${prev.display_title}):`
          );
          renderSalesforceDetails(
            repoRoot,
            ghExe,
            ghAuthed,
            repoSlug,
            prevDetails.jobs
          );
          break;
        }
      }
    }
  }

  console.log(
    "\n----------------------------------------------------------------------"
  );
  console.log(
    `Final Status : ${(currentRun.conclusion || currentRun.status || "unknown").toUpperCase()}`
  );
  if (!ghAuthed) {
    console.log(
      "Tip: Install and sign in with GitHub CLI ('gh auth login') to display full metadata & coverage tables."
    );
  }

  if (currentRun.conclusion !== "success" && ghAuthed) {
    console.log("\nFailure Details:");
    const failedJobs = currentJobs.filter(
      (j) =>
        j.conclusion && j.conclusion !== "success" && j.conclusion !== "skipped"
    );
    for (const fj of failedJobs) {
      const logLines = fetchJobLog(ghExe, repoSlug, fj.id)
        .split(/\n/)
        .map(cleanLogLine)
        .filter((l) => {
          const t = l.trim();
          return (
            t &&
            !t.startsWith("##[") &&
            !/^Post job cleanup\.?$/i.test(t) &&
            !/^\[command\]/i.test(t) &&
            !/^Cleaning up orphan processes/i.test(t) &&
            !/^Terminate orphan process/i.test(t) &&
            !/^Evaluate and set job outputs/i.test(t) &&
            !/^Set output /i.test(t)
          );
        });
      const tail = logLines.slice(-25);
      if (tail.length > 0) {
        console.log(`  [${fj.name}]`);
        for (const l of tail) {
          console.log(`  ${l}`);
        }
      }
    }
  }

  process.exitCode = currentRun.conclusion === "success" ? 0 : 1;
}

function hasPulledSalesforceChanges(repoRoot, origSha, headSha) {
  const deltaScript = path.join(repoRoot, ".github", "scripts", "sf-delta.js");
  if (!origSha || !fs.existsSync(deltaScript)) {
    return true;
  }
  const os = require("node:os");
  const tmpPlan = path.join(
    os.tmpdir(),
    `sf-pull-delta-${process.pid}-${Date.now()}.json`
  );
  try {
    const res = runCmd(
      process.execPath,
      [deltaScript, "--base", origSha, "--head", headSha, "--out", tmpPlan],
      { cwd: repoRoot }
    );
    if (res.status !== 0 || !fs.existsSync(tmpPlan)) {
      return true;
    }
    const plan = JSON.parse(fs.readFileSync(tmpPlan, "utf8"));
    return Boolean(plan && plan.hasSalesforceChanges);
  } catch {
    return true;
  } finally {
    try {
      fs.rmSync(tmpPlan, { force: true });
    } catch {
      // Ignore cleanup errors.
    }
  }
}

async function launcherMode() {
  if (process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true") {
    return;
  }
  if (process.env.SF_DISABLE_PULL_WATCH === "1") {
    return;
  }

  const top = runCmd("git", ["rev-parse", "--show-toplevel"]);
  if (top.status !== 0 || !top.stdout) {
    return;
  }
  const repoRoot = top.stdout;

  const branchRes = runCmd("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
    cwd: repoRoot
  });
  if (branchRes.status !== 0 || branchRes.stdout !== "main") {
    return;
  }

  const headRes = runCmd("git", ["rev-parse", "HEAD"], { cwd: repoRoot });
  if (headRes.status !== 0 || !headRes.stdout) {
    return;
  }
  const headSha = headRes.stdout;

  const origRes = runCmd(
    "git",
    ["rev-parse", "--verify", "--quiet", "ORIG_HEAD"],
    { cwd: repoRoot }
  );
  if (origRes.status === 0 && origRes.stdout === headSha) {
    return;
  }

  if (
    origRes.status === 0 &&
    origRes.stdout &&
    !hasPulledSalesforceChanges(repoRoot, origRes.stdout, headSha)
  ) {
    return;
  }

  if (process.env.SF_PULL_WATCH_MODE === "window") {
    const launched = launchWatcherTerminal(repoRoot, headSha);
    if (launched) {
      console.log("Git: Pulled 'main' -> opened CI/CD monitor terminal.");
      return;
    }
  }

  const isVsCodeGuiGit =
    Boolean(process.env.VSCODE_GIT_IPC_HANDLE) &&
    !process.stdout.isTTY &&
    !process.stderr.isTTY &&
    !process.env.TERM_PROGRAM;

  if (isVsCodeGuiGit) {
    const gitDirRes = runCmd("git", ["rev-parse", "--git-dir"], {
      cwd: repoRoot
    });
    if (gitDirRes.status === 0 && gitDirRes.stdout) {
      const gitDir = path.isAbsolute(gitDirRes.stdout)
        ? gitDirRes.stdout
        : path.resolve(repoRoot, gitDirRes.stdout);
      const triggerPath = path.join(gitDir, "main-cicd-watch.json");
      fs.writeFileSync(
        triggerPath,
        JSON.stringify({ sha: headSha, timestamp: Date.now() }),
        "utf8"
      );
    }
    console.log(
      "Git: Pulled 'main' -> signaled VS Code 'Main CI/CD' terminal."
    );
    return;
  }

  await watchMode(repoRoot, headSha, false);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--watch")) {
    const top = runCmd("git", ["rev-parse", "--show-toplevel"]);
    const repoRoot =
      top.status === 0 && top.stdout ? top.stdout : process.cwd();
    const shaIdx = args.indexOf("--sha");
    const hasExplicitSha = shaIdx >= 0 && shaIdx + 1 < args.length;
    let targetSha = hasExplicitSha ? args[shaIdx + 1] : "";
    if (!targetSha) {
      targetSha = runCmd("git", ["rev-parse", "HEAD"], {
        cwd: repoRoot
      }).stdout;
    }
    await watchMode(repoRoot, targetSha, !hasExplicitSha);
    return;
  }

  await launcherMode();
}

main().catch((err) => {
  console.error(err && err.message ? err.message : String(err));
  process.exit(1);
});
