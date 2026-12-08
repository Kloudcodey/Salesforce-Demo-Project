"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const STAGE_NAMES = {
  1: "Object and its fields",
  2: "Permission Set",
  3: "Apex classes",
  4: "LWC, VF page, Aura Component",
  5: "Page Layout",
  6: "Lightning Page Layout",
  7: "Others"
};

/**
 * Parse CLI arguments: --mode <validate|deploy> --plan <path> [--report-out <path>] [--org <username>] [--wait <min>] [--dry-run]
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

function runSfSync(args, options = {}) {
  return spawnSync("sf", args, {
    shell: process.platform === "win32",
    encoding: "utf8",
    ...options
  });
}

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
    );
  return match ? match[1] : "";
}

function buildStageArgs(
  targets,
  isDeploy,
  opts,
  destructivePath,
  manifestPath,
  testClasses
) {
  if (targets.length > 0) {
    const args = [
      isDeploy ? "deploy" : "validate",
      ...targets,
      "--target-org",
      opts.org,
      "--wait",
      opts.wait
    ];
    if (destructivePath) {
      args.push("--post-destructive-changes", destructivePath);
    }
    return args;
  }

  const args = [
    "project",
    "deploy",
    isDeploy ? "start" : "validate",
    "--target-org",
    opts.org,
    "--wait",
    opts.wait
  ];
  if (manifestPath) {
    args.push("--manifest", manifestPath);
  }
  if (destructivePath) {
    args.push("--post-destructive-changes", destructivePath);
  }
  if (!isDeploy && Array.isArray(testClasses) && testClasses.length > 0) {
    args.push("--test-level", "RunSpecifiedTests");
    for (const cls of testClasses) {
      args.push("--tests", cls);
    }
  }
  return args;
}

function fetchStageReport(deployId, opts, isDeploy, covDir) {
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
  if (!isDeploy) {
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
    const parsed = JSON.parse(res.stdout);
    const covFile = path.join(covDir, "coverage", "coverage-summary.json");
    if (!isDeploy && fs.existsSync(covFile)) {
      parsed._coverageSummary = JSON.parse(fs.readFileSync(covFile, "utf8"));
    }
    return parsed;
  } catch {
    return null;
  }
}

function normalizeStages(plan) {
  if (Array.isArray(plan.stages) && plan.stages.length > 0) {
    return plan.stages;
  }
  const fallbackTargets = Array.isArray(plan.targetSpecs)
    ? plan.targetSpecs
    : [];
  return Object.entries(STAGE_NAMES).map(([num, name]) => ({
    stage: Number(num),
    name,
    sourceDirs: Number(num) === 7 ? plan.sourceDirs || [] : [],
    targetSpecs: Number(num) === 7 ? fallbackTargets : []
  }));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.org) {
    console.error(
      "Missing org username: pass --org <username> or set SF_PROD_USERNAME."
    );
    process.exit(1);
  }
  if (!opts.plan || !fs.existsSync(opts.plan)) {
    console.error(`Delta plan file not found: ${opts.plan}`);
    process.exit(1);
  }

  const plan = JSON.parse(fs.readFileSync(opts.plan, "utf8"));
  if (!plan.hasSalesforceChanges) {
    console.log("No deployable Salesforce metadata changes in delta plan.");
    process.exit(0);
  }

  const isDeploy = opts.mode === "deploy";
  const stages = normalizeStages(plan);
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sf-delta-"));
  const stageReports = [];
  const priorTargets = [];
  let overallExit = 0;

  try {
    const { manifestPath, destructivePath } = buildDestructiveManifests(
      plan,
      workRoot
    );

    for (const st of stages) {
      const stageTargets = Array.isArray(st.targetSpecs) ? st.targetSpecs : [];
      const attachDestructive = st.stage === 7 && Boolean(destructivePath);

      if (stageTargets.length === 0 && !attachDestructive) {
        console.log(`--- Stage ${st.stage}: ${st.name} (skipped) ---`);
        continue;
      }

      console.log(`\n=== Stage ${st.stage}: ${st.name} ===`);
      const sfArgs = buildStageArgs(
        stageTargets,
        isDeploy,
        opts,
        attachDestructive ? destructivePath : null,
        stageTargets.length === 0 ? manifestPath : null,
        plan.testClasses
      );

      if (opts.dryRun) {
        console.log(`DRY RUN: sf ${sfArgs.join(" ")}`);
        priorTargets.push(...stageTargets);
        continue;
      }

      console.log(`> sf ${sfArgs.join(" ")}`);
      let { status, output } = await runSfStreaming(sfArgs);

      // During check-only validation, if a later stage fails because it references a component
      // added/modified in an earlier stage of this same merge, validate cumulative stages 1..k together.
      if (
        !isDeploy &&
        status !== 0 &&
        priorTargets.length > 0 &&
        stageTargets.length > 0
      ) {
        const cumulativeTargets = [...priorTargets, ...stageTargets];
        console.log(
          `\nStage ${st.stage} standalone validation failed; retrying check-only validation with Stages 1..${st.stage} together...`
        );
        const retryArgs = buildStageArgs(
          cumulativeTargets,
          false,
          opts,
          attachDestructive ? destructivePath : null,
          null,
          plan.testClasses
        );
        console.log(`> sf ${retryArgs.join(" ")}`);
        const retryRes = await runSfStreaming(retryArgs);
        status = retryRes.status;
        output = retryRes.output;
      }

      const deployId = extractDeployId(output);
      const covDir = path.join(workRoot, `cov-stage-${st.stage}`);
      const report = fetchStageReport(deployId, opts, isDeploy, covDir);

      stageReports.push({
        stage: st.stage,
        name: st.name,
        targets: stageTargets,
        deployId,
        status: status === 0 ? "Succeeded" : "Failed",
        success: status === 0,
        report
      });

      priorTargets.push(...stageTargets);

      if (status !== 0) {
        overallExit = status;
        console.error(`\nStage ${st.stage} (${st.name}) failed. Stopping.`);
        break;
      }
    }

    if (opts.reportOut && !opts.dryRun) {
      fs.mkdirSync(path.dirname(path.resolve(opts.reportOut)), {
        recursive: true
      });
      fs.writeFileSync(
        opts.reportOut,
        JSON.stringify(
          {
            multiStage: true,
            mode: opts.mode,
            status: overallExit === 0 ? 0 : 1,
            stages: stageReports
          },
          null,
          2
        ),
        "utf8"
      );
    }

    process.exit(overallExit);
  } finally {
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
}

main();
