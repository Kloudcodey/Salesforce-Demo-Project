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

/**
 * Resolve `node` binary path, searching common GUI-Git install locations if needed.
 */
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

/**
 * Parse owner/repo from git origin URL (HTTPS or SSH).
 */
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

/**
 * Sleep asynchronously for ms milliseconds.
 * @param {number} ms
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Open a new visible terminal window running `--watch --sha <sha>`.
 */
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
      {
        cwd: repoRoot
      }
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

  // Linux desktop terminals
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

/**
 * Fetch workflow runs via `gh` CLI (preferred, handles private repos + redirects).
 */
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

/**
 * Fetch workflow runs via GitHub REST API (works for public repos even without `gh`).
 */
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

function printJobsTable(jobs) {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    return;
  }
  console.log("\nJobs:");
  for (const job of jobs) {
    const state =
      job.status === "completed"
        ? (job.conclusion || "completed").toUpperCase()
        : job.status.toUpperCase();
    console.log(`  - [${state}] ${job.name}`);
  }
}

/**
 * Extract clean `sf validate` / `sf deploy` output from a GitHub Actions job log.
 * @param {string} rawLog
 * @returns {string}
 */
function extractSfOutputFromJobLog(rawLog) {
  const lines = (rawLog || "").split(/\r?\n/);
  const captured = [];
  let capturing = false;

  for (const rawLine of lines) {
    const line = rawLine.replace(
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s?/,
      ""
    );

    if (!capturing) {
      if (
        /^>\s*sf\s+(validate|deploy|project)\b/.test(line) ||
        /^Validating Deployment of\b/.test(line) ||
        /^Deploying\s+v\d+\.\d+\s+metadata\b/.test(line) ||
        /^Running Quick Deploy\b/.test(line)
      ) {
        capturing = true;
        captured.push(line);
      }
      continue;
    }

    if (
      line.startsWith("##[group]Post ") ||
      line.startsWith("##[group]Complete job") ||
      line.startsWith("Post job cleanup.")
    ) {
      break;
    }

    if (line.startsWith("##[")) {
      continue;
    }
    captured.push(line);
  }

  return captured.join("\n").trim();
}

function printJobSfLogs(ghExe, repoSlug, jobs) {
  if (!ghExe || !isGhAuthenticated(ghExe) || !Array.isArray(jobs)) {
    return;
  }
  for (const job of jobs) {
    const res = runCmd(
      ghExe,
      ["api", `repos/${repoSlug}/actions/jobs/${job.id}/logs`],
      { maxBuffer: 20 * 1024 * 1024 }
    );
    if (res.status !== 0 || !res.stdout) {
      continue;
    }
    const sfOutput = extractSfOutputFromJobLog(res.stdout);
    if (sfOutput) {
      console.log(`\n=== ${job.name} ===`);
      console.log(sfOutput);
    }
  }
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

async function watchMode(repoRoot, targetSha) {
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
  console.log(` Main Branch CI/CD Monitor — ${WORKFLOW_NAME}`);
  console.log(
    "======================================================================"
  );
  console.log(`Repository : ${repoSlug || "Unknown"}`);
  console.log(`Commit     : ${commitMsg || targetSha}`);
  console.log(
    `Mode       : ${ghAuthed ? "GitHub CLI (gh)" : "GitHub REST API (read-only)"}`
  );
  console.log("");

  if (!repoSlug) {
    console.error(
      'Could not determine GitHub repository from git remote "origin".'
    );
    process.exit(1);
  }

  if (!ghExe) {
    console.log(
      'Tip: Install GitHub CLI (https://cli.github.com/) and run "gh auth login" for full live streaming.'
    );
  } else if (!ghAuthed) {
    console.log(
      'Tip: Run "gh auth login" once for full live log streaming (using public API fallback for now).'
    );
  }

  console.log("Looking up GitHub Actions run for the pulled commit...");

  let matchedRun = null;
  let latestRun = null;

  for (let attempt = 1; attempt <= DEFAULT_POLL_ATTEMPTS; attempt++) {
    const runs = ghAuthed
      ? fetchRunsWithGh(ghExe, repoSlug)
      : await fetchRunsWithHttp(repoSlug);
    if (Array.isArray(runs) && runs.length > 0) {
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

  const run = matchedRun || latestRun;
  if (!run) {
    console.log(`\nNo "${WORKFLOW_NAME}" run found yet for ${repoSlug}.`);
    console.log(
      `Check manually: https://github.com/${repoSlug}/actions/workflows/${WORKFLOW_FILE}`
    );
    return;
  }

  if (!matchedRun) {
    console.log(
      `\nNo run matched exact commit ${targetSha.slice(0, 8)}; showing the latest main run instead.`
    );
  }

  console.log(`Run ID     : ${run.id}`);
  console.log(`Title      : ${run.display_title || run.name}`);
  console.log(`URL        : ${run.html_url}`);

  let finalExitCode = 0;

  if (run.status !== "completed") {
    console.log(
      `\nRun is currently "${run.status}". Streaming live progress...\n`
    );
    if (ghAuthed) {
      const watchRes = spawnSync(
        ghExe,
        ["run", "watch", String(run.id), "-R", repoSlug, "--exit-status"],
        {
          stdio: "inherit"
        }
      );
      finalExitCode = watchRes.status ?? 1;
    } else {
      // Poll REST API until completion
      let current = run;
      while (current && current.status !== "completed") {
        await sleep(5000);
        const details = await fetchRunDetails(null, repoSlug, run.id);
        if (!details) {
          break;
        }
        current = details.run;
        const jobSummary = details.jobs
          .map(
            (j) =>
              `${j.name}: ${j.status === "completed" ? j.conclusion : j.status}`
          )
          .join(" | ");
        console.log(
          `[${new Date().toLocaleTimeString()}] ${current.status}${jobSummary ? ` — ${jobSummary}` : ""}`
        );
      }
      finalExitCode = current && current.conclusion === "success" ? 0 : 1;
    }
  } else {
    finalExitCode = run.conclusion === "success" ? 0 : 1;
  }

  const finalDetails = await fetchRunDetails(ghExe, repoSlug, run.id);
  if (finalDetails) {
    const r = finalDetails.run;
    console.log(
      "\n----------------------------------------------------------------------"
    );
    console.log(
      `Final Status : ${(r.conclusion || r.status || "unknown").toUpperCase()}`
    );
    printJobsTable(finalDetails.jobs);
    printJobSfLogs(ghExe, repoSlug, finalDetails.jobs);
    console.log(`\nDetails URL  : ${r.html_url}`);

    if (r.conclusion && r.conclusion !== "success" && ghAuthed) {
      console.log("\nFailed Step Logs:");
      spawnSync(
        ghExe,
        ["run", "view", String(run.id), "-R", repoSlug, "--log-failed"],
        {
          stdio: "inherit"
        }
      );
    }
  }

  process.exitCode = finalExitCode;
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

  if (process.env.SF_PULL_WATCH_MODE === "window") {
    const launched = launchWatcherTerminal(repoRoot, headSha);
    if (launched) {
      console.log("Git: Pulled 'main' -> opened CI/CD monitor terminal.");
      return;
    }
  }

  // VS Code's Source Control GUI runs git in a hidden pipe; avoid hanging its spinner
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

  await watchMode(repoRoot, headSha);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--watch")) {
    const top = runCmd("git", ["rev-parse", "--show-toplevel"]);
    const repoRoot =
      top.status === 0 && top.stdout ? top.stdout : process.cwd();
    const shaIdx = args.indexOf("--sha");
    let targetSha =
      shaIdx >= 0 && shaIdx + 1 < args.length ? args[shaIdx + 1] : "";
    if (!targetSha) {
      targetSha = runCmd("git", ["rev-parse", "HEAD"], {
        cwd: repoRoot
      }).stdout;
    }
    await watchMode(repoRoot, targetSha);
    return;
  }

  await launcherMode();
}

main().catch((err) => {
  console.error(err && err.message ? err.message : String(err));
  process.exit(1);
});
