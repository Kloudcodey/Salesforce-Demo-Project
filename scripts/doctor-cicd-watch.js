"use strict";

/**
 * Health check (and optional auto-fix) for the "Main CI/CD" terminal that
 * should open after `git pull` on main.
 *
 *   node scripts/doctor-cicd-watch.js          -> report only
 *   node scripts/doctor-cicd-watch.js --fix    -> repair what can be repaired
 */

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const FIX = process.argv.includes("--fix");
const ROOT = path.resolve(__dirname, "..");
const PKG = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, "vscode-cicd-watch", "package.json"),
    "utf8"
  )
);
const EXT_ID = `${PKG.publisher}.${PKG.name}`;
const WIN = process.platform === "win32";

let problems = 0;
const ok = (m) => console.log(`  [ OK ] ${m}`);
const bad = (m, hint) => {
  problems++;
  console.log(`  [FAIL] ${m}${hint ? `\n         -> ${hint}` : ""}`);
};
const warn = (m) => console.log(`  [WARN] ${m}`);

function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    windowsHide: true,
    ...opts
  });
}

function runCodeCli(codeExe, args) {
  if (WIN) {
    const quoteArg = (a) => (/[\s"&()^%]/.test(a) ? `"${a}"` : a);
    const cmdLine = [quoteArg(codeExe), ...args.map(quoteArg)].join(" ");
    const comspec = process.env.ComSpec || "cmd.exe";
    return spawnSync(comspec, ["/d", "/s", "/c", `"${cmdLine}"`], {
      cwd: ROOT,
      encoding: "utf8",
      windowsHide: true,
      windowsVerbatimArguments: true
    });
  }
  return run(codeExe, args);
}

console.log("Main CI/CD terminal - health check\n");

// 1. Node
ok(`node ${process.version} is on PATH`);

// 2. Git hooks path
const hp = run("git", ["config", "core.hooksPath"]).stdout.trim();
if (hp === ".githooks" || hp.replace(/\\/g, "/") === ".husky/_") {
  ok(`core.hooksPath = ${hp}`);
} else {
  bad(
    `core.hooksPath is "${hp || "(not set)"}" - git will not run post-merge`,
    "run: git config core.hooksPath .githooks"
  );
  if (FIX) {
    run("git", ["config", "core.hooksPath", ".githooks"]);
    console.log("         fixed: core.hooksPath set to .githooks");
  }
}

// 3. Hook files (executable on macOS/Linux)
for (const f of [".githooks/post-merge", ".githooks/post-rewrite"]) {
  const p = path.join(ROOT, f);
  if (!fs.existsSync(p)) {
    bad(`${f} is missing`);
    continue;
  }
  if (!WIN) {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      ok(`${f} is executable`);
    } catch {
      bad(`${f} is not executable`, `run: chmod +x ${f}`);
      if (FIX) {
        fs.chmodSync(p, 0o755);
        console.log("         fixed: chmod +x applied");
      }
    }
  } else {
    ok(`${f} exists`);
  }
}

// 4. Opt-out switches
if (process.env.SF_DISABLE_PULL_WATCH === "1") {
  bad(
    "SF_DISABLE_PULL_WATCH=1 is set - the watcher is switched off",
    "remove that environment variable"
  );
} else {
  ok("SF_DISABLE_PULL_WATCH is not set");
}

// 5. VS Code CLI + extension
const probe = run(WIN ? "where.exe" : "which", ["code"]);
if (probe.status !== 0 || !probe.stdout.trim()) {
  bad(
    "`code` command not found on PATH - the extension cannot be installed automatically",
    "in VS Code: Ctrl+Shift+P -> 'Shell Command: Install code command in PATH', then re-run with --fix"
  );
} else {
  const codeExe = probe.stdout.trim().split(/\r?\n/)[0].trim();
  const list =
    runCodeCli(codeExe, ["--list-extensions", "--show-versions"]).stdout || "";
  const want = `${EXT_ID}@${PKG.version}`.toLowerCase();
  const installed = list
    .split(/\r?\n/)
    .some((l) => l.trim().toLowerCase() === want);
  if (installed) {
    ok(`VS Code extension ${want} is installed`);
  } else {
    bad(
      `VS Code extension ${want} is NOT installed - the terminal can never open without it`,
      "run: npm run vscode:setup  (then reload VS Code)"
    );
    if (FIX) {
      run(
        process.execPath,
        [path.join(__dirname, "setup-vscode-extension.js"), "--force"],
        { stdio: "inherit" }
      );
      console.log("         attempted install - reload VS Code once");
    }
  }
}

// 6. GitHub CLI (needed only for the detailed view)
const gh = run("gh", ["auth", "status"]);
if (gh.error || gh.status === null) {
  warn(
    "GitHub CLI (gh) not found - terminal opens but shows a basic view only"
  );
} else if (gh.status !== 0) {
  warn(
    "gh is not signed in - run: gh auth login (needed for full metadata/coverage tables)"
  );
} else {
  ok("gh CLI is signed in");
}

console.log(
  problems === 0
    ? "\nAll checks passed. Pull on main with new commits to see the 'Main CI/CD' terminal."
    : `\n${problems} problem(s) found.${FIX ? " Auto-fix attempted; re-run to confirm." : " Re-run with --fix to repair what can be repaired."}`
);
process.exitCode = problems === 0 ? 0 : 1;
