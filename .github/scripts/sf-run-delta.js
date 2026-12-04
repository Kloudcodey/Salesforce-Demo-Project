"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

/**
 * Parse CLI arguments: --mode <validate|deploy> --plan <path> --out <path> [--org <alias>] [--wait <min>] [--dry-run]
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const opts = {
    mode: "validate",
    plan: "",
    out: "",
    org: "DemoProduction",
    wait: "30",
    dryRun: false
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--mode" && i + 1 < argv.length) {
      opts.mode = argv[++i];
    } else if (arg === "--plan" && i + 1 < argv.length) {
      opts.plan = argv[++i];
    } else if (arg === "--out" && i + 1 < argv.length) {
      opts.out = argv[++i];
    } else if (arg === "--org" && i + 1 < argv.length) {
      opts.org = argv[++i];
    } else if (arg === "--wait" && i + 1 < argv.length) {
      opts.wait = argv[++i];
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    }
  }
  return opts;
}

/**
 * Invoke `sf` cross-platform (Windows uses shell for sf.cmd).
 * @param {string[]} args
 * @param {import("node:child_process").SpawnSyncOptions} options
 */
function runSf(args, options = {}) {
  return spawnSync("sf", args, {
    shell: process.platform === "win32",
    encoding: "utf8",
    ...options
  });
}

/**
 * Read sourceApiVersion from sfdx-project.json, defaulting to 68.0.
 * @returns {string}
 */
function getApiVersion() {
  try {
    const proj = JSON.parse(fs.readFileSync("sfdx-project.json", "utf8"));
    return String(proj.sourceApiVersion || "68.0");
  } catch {
    return "68.0";
  }
}

/**
 * Generate destructiveChangesPost.xml (and an empty package.xml when there are no sourceDirs)
 * by temporarily checking out the base commit in a detached worktree.
 * @param {{ baseSha: string | null, deletedPaths: string[], sourceDirs: string[] }} plan
 * @param {string} workRoot
 * @returns {{ manifestPath: string | null, destructivePath: string | null }}
 */
function buildDestructiveManifests(plan, workRoot) {
  if (!plan.deletedPaths || plan.deletedPaths.length === 0 || !plan.baseSha) {
    return { manifestPath: null, destructivePath: null };
  }

  const baseTree = path.join(workRoot, "base-tree");
  const manifestDir = path.join(workRoot, "delta-manifest");
  fs.mkdirSync(manifestDir, { recursive: true });

  const wtAdd = spawnSync(
    "git",
    ["worktree", "add", "--detach", baseTree, plan.baseSha],
    { encoding: "utf8" }
  );
  if (wtAdd.status !== 0) {
    throw new Error(`git worktree add failed: ${wtAdd.stderr}`);
  }

  try {
    const genArgs = [
      "project",
      "generate",
      "manifest",
      "--type",
      "post",
      "--output-dir",
      manifestDir
    ];
    for (const delPath of plan.deletedPaths) {
      const fullDelPath = path.join(baseTree, delPath);
      if (fs.existsSync(fullDelPath)) {
        genArgs.push("--source-dir", fullDelPath);
      }
    }

    const genRes = runSf(genArgs);
    if (genRes.status !== 0) {
      throw new Error(
        `sf project generate manifest failed: ${genRes.stderr || genRes.stdout}`
      );
    }
  } finally {
    spawnSync("git", ["worktree", "remove", "--force", baseTree], {
      stdio: "ignore"
    });
  }

  const destructiveFile = path.join(manifestDir, "destructiveChangesPost.xml");
  const destructivePath = fs.existsSync(destructiveFile)
    ? destructiveFile
    : null;

  let manifestPath = null;
  if (destructivePath && (!plan.sourceDirs || plan.sourceDirs.length === 0)) {
    const emptyPkg = path.join(manifestDir, "package.xml");
    fs.writeFileSync(
      emptyPkg,
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<Package xmlns="http://soap.sforce.com/2006/04/metadata">',
        `    <version>${getApiVersion()}</version>`,
        "</Package>",
        ""
      ].join("\n"),
      "utf8"
    );
    manifestPath = emptyPkg;
  }

  return { manifestPath, destructivePath };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.plan || !fs.existsSync(opts.plan)) {
    console.error(`Delta plan file not found: ${opts.plan}`);
    process.exit(1);
  }

  const plan = JSON.parse(fs.readFileSync(opts.plan, "utf8"));
  if (!plan.hasSalesforceChanges) {
    console.log("No deployable Salesforce metadata changes in delta plan.");
    process.exit(0);
  }

  const subcommand = opts.mode === "deploy" ? "start" : "validate";
  const sfArgs = [
    "project",
    "deploy",
    subcommand,
    "--target-org",
    opts.org,
    "--wait",
    opts.wait,
    "--json"
  ];

  for (const dir of plan.sourceDirs || []) {
    sfArgs.push("--source-dir", dir);
  }

  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sf-delta-"));
  try {
    const { manifestPath, destructivePath } = buildDestructiveManifests(
      plan,
      workRoot
    );
    if (manifestPath) {
      sfArgs.push("--manifest", manifestPath);
    }
    if (destructivePath) {
      sfArgs.push("--post-destructive-changes", destructivePath);
    }

    if (plan.testClasses && plan.testClasses.length > 0) {
      sfArgs.push("--test-level", "RunSpecifiedTests");
      for (const cls of plan.testClasses) {
        sfArgs.push("--tests", cls);
      }
    }

    if (opts.dryRun) {
      console.log(`DRY RUN: sf ${sfArgs.join(" ")}`);
      process.exit(0);
    }

    const res = runSf(sfArgs, { maxBuffer: 50 * 1024 * 1024 });
    const output = res.stdout || res.stderr || "";
    if (opts.out) {
      fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
      fs.writeFileSync(opts.out, output, "utf8");
    } else {
      process.stdout.write(output);
    }

    process.exit(res.status ?? 1);
  } finally {
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
}

main();
