"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

/**
 * Parse CLI arguments: --mode <validate|deploy> --plan <path> [--report-out <path>] [--org <aliasOrUsername>] [--wait <min>] [--dry-run]
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const opts = {
    mode: "validate",
    plan: "",
    reportOut: "",
    org: process.env.SF_PROD_USERNAME || "",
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

function buildWinSfCommand(args) {
  const quoteArg = (a) => (/\s|"/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : a);
  return `"sf ${args.map(quoteArg).join(" ")}"`;
}

function runSfSync(args, options = {}) {
  if (process.platform === "win32") {
    const comspec = process.env.ComSpec || "cmd.exe";
    return spawnSync(comspec, ["/d", "/s", "/c", buildWinSfCommand(args)], {
      encoding: "utf8",
      windowsHide: true,
      windowsVerbatimArguments: true,
      ...options
    });
  }
  return spawnSync("sf", args, {
    encoding: "utf8",
    ...options
  });
}

function runSfStreaming(args) {
  return new Promise((resolve) => {
    const child =
      process.platform === "win32"
        ? spawn(
            process.env.ComSpec || "cmd.exe",
            ["/d", "/s", "/c", buildWinSfCommand(args)],
            {
              stdio: ["inherit", "pipe", "pipe"],
              windowsVerbatimArguments: true
            }
          )
        : spawn("sf", args, {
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

function getApiVersion() {
  try {
    const proj = JSON.parse(fs.readFileSync("sfdx-project.json", "utf8"));
    return String(proj.sourceApiVersion || "68.0");
  } catch {
    return "68.0";
  }
}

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
    let addedSourceDir = false;
    for (const delPath of plan.deletedPaths) {
      const fullDelPath = path.join(baseTree, delPath);
      if (fs.existsSync(fullDelPath)) {
        genArgs.push("--source-dir", fullDelPath);
        addedSourceDir = true;
      }
    }

    if (!addedSourceDir) {
      return { manifestPath: null, destructivePath: null };
    }

    const genRes = runSfSync(genArgs, { cwd: baseTree });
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

  return { manifestPath: emptyPkg, destructivePath };
}

function extractDeployId(text) {
  const match =
    text.match(/Deploy ID:\s*(0Af[A-Za-z0-9]+)/i) ||
    text.match(
      /Successfully validated the deployment\s*\((0Af[A-Za-z0-9]+)\)/i
    ) ||
    text.match(/\bID:\s*(0Af[A-Za-z0-9]+)/i);
  return match ? match[1] : "";
}

function isApexSourcePath(relPath) {
  const normalized = String(relPath || "")
    .replace(/\\/g, "/")
    .toLowerCase();
  return /(?:^|\/)(?:classes|triggers)\/[^/]+$/i.test(normalized);
}

function findMatchingTestClass(name, testNames) {
  const withoutTrigger = name.replace(/Trigger$/i, "");
  const bases = withoutTrigger !== name ? [name, withoutTrigger] : [name];
  for (const b of bases) {
    const candidates = [
      `${b}Test`,
      `${b}_Test`,
      `${b}Tests`,
      `${b}_Tests`,
      `Test${b}`,
      `Test_${b}`
    ];
    for (const c of candidates) {
      const hit = testNames.find((t) => t.toLowerCase() === c.toLowerCase());
      if (hit) {
        return hit;
      }
    }
  }
  return null;
}

/**
 * Determine Apex test flags only when the delta contains or deletes Apex classes or triggers.
 * Production orgs reject NoTestRun whenever Apex metadata is included or deleted.
 * @param {string[]} sourceDirs
 * @param {string[]} repoTestClasses
 * @param {string[]} deletedPaths
 * @returns {string[] | null}
 */
function resolveApexTestArgs(sourceDirs, repoTestClasses, deletedPaths = []) {
  const apexPaths = sourceDirs.filter(isApexSourcePath);
  const hasDeletedApex = (Array.isArray(deletedPaths) ? deletedPaths : []).some(
    isApexSourcePath
  );
  if (apexPaths.length === 0 && !hasDeletedApex) {
    return null;
  }

  const allTests = Array.isArray(repoTestClasses) ? repoTestClasses : [];
  if (apexPaths.length === 0 && hasDeletedApex) {
    if (allTests.length > 0) {
      const args = ["--test-level", "RunSpecifiedTests"];
      for (const cls of allTests) {
        args.push("--tests", cls);
      }
      return args;
    }
    return ["--test-level", "RunLocalTests"];
  }
  const selectedTests = new Set();
  let hasUnmatchedApex = false;

  for (const apexPath of apexPaths) {
    const baseName = path
      .basename(apexPath)
      .replace(/-meta\.xml$/i, "")
      .replace(/\.(cls|trigger)$/i, "");
    let isTestClass = false;
    if (apexPath.toLowerCase().endsWith(".cls") && fs.existsSync(apexPath)) {
      const content = fs.readFileSync(apexPath, "utf8");
      isTestClass = /@isTest\b/i.test(content);
    }

    if (isTestClass) {
      selectedTests.add(baseName);
    } else {
      const matched = findMatchingTestClass(baseName, allTests);
      if (matched) {
        selectedTests.add(matched);
      } else {
        hasUnmatchedApex = true;
      }
    }
  }

  const testsToRun =
    hasUnmatchedApex && allTests.length > 0
      ? allTests
      : Array.from(selectedTests);

  if (testsToRun.length > 0) {
    const args = ["--test-level", "RunSpecifiedTests"];
    for (const cls of testsToRun) {
      args.push("--tests", cls);
    }
    return args;
  }

  return ["--test-level", "RunLocalTests"];
}

/**
 * Build `sf project deploy validate` or `sf project deploy start` arguments
 * scoped strictly to the changed/deleted metadata in `main`.
 * @param {string[]} sourceDirs
 * @param {boolean} isDeploy
 * @param {{ org: string, wait: string }} opts
 * @param {string | null} destructivePath
 * @param {string | null} manifestPath
 * @param {string[]} testClasses
 */
function buildDeltaCommandArgs(
  sourceDirs,
  isDeploy,
  opts,
  destructivePath,
  manifestPath,
  testClasses,
  deletedPaths = []
) {
  const args = ["project", "deploy", isDeploy ? "start" : "validate"];

  if (sourceDirs.length > 0) {
    for (const dir of sourceDirs) {
      args.push("--source-dir", dir);
    }
  } else if (manifestPath) {
    args.push("--manifest", manifestPath);
  }

  if (destructivePath) {
    args.push("--post-destructive-changes", destructivePath);
  }

  const apexTestArgs = resolveApexTestArgs(sourceDirs, testClasses, deletedPaths);
  if (apexTestArgs) {
    args.push(...apexTestArgs);
  } else if (!isDeploy) {
    // `sf project deploy validate` does not support `--test-level NoTestRun`.
    const allTests = Array.isArray(testClasses) ? testClasses : [];
    if (allTests.length > 0) {
      args.push("--test-level", "RunSpecifiedTests");
      for (const cls of allTests) {
        args.push("--tests", cls);
      }
    } else {
      args.push("--test-level", "RunLocalTests");
    }
  }

  args.push("--target-org", opts.org, "--wait", opts.wait, "--verbose");
  return args;
}

function fetchDeployReport(deployId, opts, includeCoverage, covDir) {
  if (!deployId) {
    return null;
  }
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
  if (includeCoverage) {
    reportArgs.push(
      "--coverage-formatters",
      "json-summary",
      "--results-dir",
      covDir
    );
  }
  const res = runSfSync(reportArgs);
  if (!res.stdout) {
    return null;
  }
  try {
    const raw = res.stdout.trim();
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      const start = raw.indexOf("{");
      const end = raw.lastIndexOf("}");
      if (start < 0 || end <= start) {
        return null;
      }
      parsed = JSON.parse(raw.slice(start, end + 1));
    }
    const covFile = path.join(covDir, "coverage", "coverage-summary.json");
    if (includeCoverage && fs.existsSync(covFile)) {
      parsed._coverageSummary = JSON.parse(fs.readFileSync(covFile, "utf8"));
    }
    return parsed;
  } catch {
    return null;
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.mode !== "validate" && opts.mode !== "deploy") {
    console.error(
      `Invalid --mode '${opts.mode}'. Expected 'validate' or 'deploy'.`
    );
    process.exit(1);
  }
  if (!opts.org) {
    console.error(
      "Missing org alias/username: pass --org <aliasOrUsername> or set SF_PROD_USERNAME."
    );
    process.exit(1);
  }
  if (!opts.plan || !fs.existsSync(opts.plan)) {
    console.error(`Delta plan file not found: ${opts.plan}`);
    process.exit(1);
  }

  const plan = JSON.parse(fs.readFileSync(opts.plan, "utf8"));
  const sourceDirs = Array.isArray(plan.sourceDirs)
    ? plan.sourceDirs.filter((d) => fs.existsSync(d))
    : [];
  const hasDeletions =
    Array.isArray(plan.deletedPaths) && plan.deletedPaths.length > 0;

  if (
    !plan.hasSalesforceChanges ||
    (sourceDirs.length === 0 && !hasDeletions)
  ) {
    console.log("No deployable Salesforce metadata changes in delta plan.");
    process.exit(0);
  }

  const isDeploy = opts.mode === "deploy";
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sf-delta-"));

  try {
    const { manifestPath, destructivePath } = buildDestructiveManifests(
      plan,
      workRoot
    );

    if (sourceDirs.length === 0 && !destructivePath) {
      console.log("No deployable or destructive Salesforce metadata changes in delta plan.");
      process.exit(0);
    }

    const sfArgs = buildDeltaCommandArgs(
      sourceDirs,
      isDeploy,
      opts,
      destructivePath,
      sourceDirs.length === 0 ? manifestPath : null,
      plan.testClasses,
      plan.deletedPaths
    );

    if (opts.dryRun) {
      console.log(`DRY RUN: sf ${sfArgs.join(" ")}`);
      process.exit(0);
    }

    console.log(`> sf ${sfArgs.join(" ")}`);
    const { status, output } = await runSfStreaming(sfArgs);

    const deployId = extractDeployId(output);
    const includeCoverage = !isDeploy;
    const covDir = path.join(workRoot, "cov-report");
    const report = fetchDeployReport(
      deployId,
      opts,
      includeCoverage,
      covDir
    );

    if (opts.reportOut) {
      fs.mkdirSync(path.dirname(path.resolve(opts.reportOut)), {
        recursive: true
      });
      const payload = report || {
        status: status === 0 ? 0 : 1,
        message:
          status === 0
            ? ""
            : "Salesforce CLI failed before returning a deploy report.",
        result: {
          id: deployId,
          status: status === 0 ? "Succeeded" : "Failed",
          success: status === 0
        }
      };
      fs.writeFileSync(
        opts.reportOut,
        JSON.stringify(payload, null, 2),
        "utf8"
      );
    }

    process.exit(status);
  } finally {
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
}

main();
