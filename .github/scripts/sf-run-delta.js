"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

/**
 * Parse CLI arguments: --mode <validate|deploy> --plan <path> [--report-out <path>] [--org <alias>] [--wait <min>] [--dry-run]
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const opts = {
    mode: "validate",
    plan: "",
    reportOut: "",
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
    } else if (
      (arg === "--report-out" || arg === "--out") &&
      i + 1 < argv.length
    ) {
      opts.reportOut = argv[++i];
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
 * Invoke `sf` synchronously (cross-platform).
 * @param {string[]} args
 * @param {import("node:child_process").SpawnSyncOptions} options
 */
function runSfSync(args, options = {}) {
  return spawnSync("sf", args, {
    shell: process.platform === "win32",
    encoding: "utf8",
    ...options
  });
}

/**
 * Stream `sf` output live to the console while capturing stdout+stderr for parsing Deploy ID.
 * @param {string[]} args
 * @returns {Promise<{ status: number, output: string }>}
 */
function runSfStreaming(args) {
  return new Promise((resolve) => {
    const child = spawn("sf", args, {
      shell: process.platform === "win32",
      stdio: ["inherit", "pipe", "pipe"]
    });

    let output = "";
    child.stdout.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      output += text;
      process.stdout.write(text);
    });
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      output += text;
      process.stderr.write(text);
    });
    child.on("close", (code) => {
      resolve({ status: code ?? 1, output });
    });
    child.on("error", (err) => {
      console.error(err.message);
      resolve({ status: 1, output });
    });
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
 * Generate destructiveChangesPost.xml (and an empty package.xml when there are no targetSpecs)
 * by temporarily checking out the base commit in a detached worktree.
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

    const genRes = runSfSync(genArgs);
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
  const hasTargets =
    (plan.targetSpecs && plan.targetSpecs.length > 0) ||
    (plan.sourceDirs && plan.sourceDirs.length > 0);
  if (destructivePath && !hasTargets) {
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

/**
 * Extract the Salesforce Deploy ID (0Af...) from human-readable `sf` CLI output.
 * @param {string} text
 * @returns {string}
 */
function extractDeployId(text) {
  const match =
    text.match(/Deploy ID:\s*(0Af[A-Za-z0-9]+)/i) ||
    text.match(
      /Successfully validated the deployment\s*\((0Af[A-Za-z0-9]+)\)/i
    );
  return match ? match[1] : "";
}

async function main() {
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

  const targetSpecs = Array.isArray(plan.targetSpecs) ? plan.targetSpecs : [];
  const isDeploy = opts.mode === "deploy";

  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sf-delta-"));
  try {
    const { manifestPath, destructivePath } = buildDestructiveManifests(
      plan,
      workRoot
    );

    let sfArgs;
    if (targetSpecs.length > 0) {
      // Standard project command: `sf validate <targets...>` / `sf deploy <targets...>`
      sfArgs = [
        isDeploy ? "deploy" : "validate",
        ...targetSpecs,
        "--target-org",
        opts.org,
        "--wait",
        opts.wait
      ];
      if (destructivePath) {
        sfArgs.push("--post-destructive-changes", destructivePath);
      }
    } else {
      // Deletions-only fallback (no added/modified targets)
      sfArgs = [
        "project",
        "deploy",
        isDeploy ? "start" : "validate",
        "--target-org",
        opts.org,
        "--wait",
        opts.wait
      ];
      if (manifestPath) {
        sfArgs.push("--manifest", manifestPath);
      }
      if (destructivePath) {
        sfArgs.push("--post-destructive-changes", destructivePath);
      }
      if (!isDeploy && plan.testClasses && plan.testClasses.length > 0) {
        sfArgs.push("--test-level", "RunSpecifiedTests");
        for (const cls of plan.testClasses) {
          sfArgs.push("--tests", cls);
        }
      }
    }

    if (opts.dryRun) {
      console.log(`DRY RUN: sf ${sfArgs.join(" ")}`);
      process.exit(0);
    }

    console.log(`> sf ${sfArgs.join(" ")}`);
    const { status, output } = await runSfStreaming(sfArgs);

    const deployId = extractDeployId(output);
    if (opts.reportOut) {
      fs.mkdirSync(path.dirname(path.resolve(opts.reportOut)), {
        recursive: true
      });
      if (deployId) {
        const covDir = path.join(workRoot, "cov-results");
        const reportArgs = [
          "project",
          "deploy",
          "report",
          "--job-id",
          deployId,
          "--target-org",
          opts.org,
          "--json"
        ];
        if (!isDeploy) {
          reportArgs.push(
            "--coverage-formatters",
            "json-summary",
            "--results-dir",
            covDir
          );
        }
        const reportRes = runSfSync(reportArgs);
        if (reportRes.stdout) {
          let reportPayload = reportRes.stdout;
          const covFile = path.join(
            covDir,
            "coverage",
            "coverage-summary.json"
          );
          if (!isDeploy && fs.existsSync(covFile)) {
            try {
              const parsed = JSON.parse(reportRes.stdout);
              parsed._coverageSummary = JSON.parse(
                fs.readFileSync(covFile, "utf8")
              );
              reportPayload = JSON.stringify(parsed);
            } catch {
              // Keep raw reportRes.stdout
            }
          }
          fs.writeFileSync(opts.reportOut, reportPayload, "utf8");
        }
      } else {
        fs.writeFileSync(
          opts.reportOut,
          JSON.stringify({
            status: status === 0 ? 0 : 1,
            message: status === 0 ? "" : "Salesforce CLI command failed.",
            result: {
              id: "",
              status: status === 0 ? "Succeeded" : "Failed",
              success: status === 0
            }
          }),
          "utf8"
        );
      }
    }

    process.exit(status);
  } finally {
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
}

main();
