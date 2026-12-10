"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

function getSourcePrefixes() {
  const prefixes = [];
  try {
    if (fs.existsSync("sfdx-project.json")) {
      const proj = JSON.parse(fs.readFileSync("sfdx-project.json", "utf8"));
      const dirs = Array.isArray(proj.packageDirectories)
        ? proj.packageDirectories
        : [];
      for (const pkg of dirs) {
        if (!pkg || typeof pkg.path !== "string" || !pkg.path.trim()) continue;
        const clean = pkg.path
          .trim()
          .replace(/\\/g, "/")
          .replace(/^\.\//, "")
          .replace(/\/+$/, "");
        if (!clean) continue;
        const mainDefault = `${clean}/main/default`;
        const chosen = fs.existsSync(mainDefault) ? `${mainDefault}/` : `${clean}/`;
        if (!prefixes.includes(chosen)) {
          prefixes.push(chosen);
        }
      }
    }
  } catch {
    // Fall back to default force-app/main/default/
  }
  return prefixes.length > 0 ? prefixes : ["force-app/main/default/"];
}

const SOURCE_PREFIXES = getSourcePrefixes();
const SOURCE_PREFIX = SOURCE_PREFIXES[0];

function stripSourcePrefix(relPath) {
  const normalized = String(relPath || "").replace(/\\/g, "/");
  for (const prefix of SOURCE_PREFIXES) {
    if (normalized.startsWith(prefix)) {
      return { prefix, sub: normalized.slice(prefix.length) };
    }
  }
  return { prefix: "", sub: normalized };
}

const BUNDLE_FOLDERS = new Set([
  "lwc",
  "aura",
  "experiences",
  "digitalExperiences",
  "wave",
  "bots"
]);

/**
 * Parse CLI arguments: --base <sha> --head <sha> --out <path> [--summary]
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const opts = { base: "", head: "HEAD", out: "", summary: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--base" && i + 1 < argv.length) {
      opts.base = argv[++i];
    } else if (arg === "--head" && i + 1 < argv.length) {
      opts.head = argv[++i];
    } else if (arg === "--out" && i + 1 < argv.length) {
      opts.out = argv[++i];
    } else if (arg === "--summary") {
      opts.summary = true;
    }
  }
  return opts;
}

/**
 * Run a git command synchronously and return stdout/status.
 * @param {string[]} args
 * @returns {{ status: number, stdout: string, stderr: string }}
 */
function runGit(args) {
  const res = spawnSync("git", args, { encoding: "utf8" });
  return {
    status: res.status ?? 1,
    stdout: res.stdout || "",
    stderr: res.stderr || ""
  };
}

/**
 * Resolve base commit SHA for diffing against head.
 * Falls back to HEAD~1 if base is empty, all-zeros, or unreachable.
 * @param {string} baseArg
 * @param {string} headArg
 * @returns {{ baseSha: string | null, headSha: string }}
 */
function resolveCommits(baseArg, headArg) {
  const headRes = runGit(["rev-parse", "--verify", headArg || "HEAD"]);
  if (headRes.status !== 0) {
    throw new Error(
      `Unable to resolve head commit '${headArg}': ${headRes.stderr}`
    );
  }
  const headSha = headRes.stdout.trim();

  const isZero = !baseArg || /^0+$/.test(baseArg);
  if (!isZero) {
    const baseRes = runGit(["rev-parse", "--verify", `${baseArg}^{commit}`]);
    if (baseRes.status === 0) {
      return { baseSha: baseRes.stdout.trim(), headSha };
    }
  }

  const parentRes = runGit(["rev-parse", "--verify", `${headSha}~1`]);
  if (parentRes.status === 0) {
    return { baseSha: parentRes.stdout.trim(), headSha };
  }

  return { baseSha: null, headSha };
}

/**
 * Load .forceignore patterns and compile single-pass glob matchers.
 * @param {string} filePath
 * @returns {Array<(relPath: string) => boolean>}
 */
function loadForceIgnoreMatchers(filePath = ".forceignore") {
  if (!fs.existsSync(filePath)) {
    return [];
  }
  const lines = fs
    .readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && !l.startsWith("!"));

  return lines.map((pattern) => {
    const clean = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
    const trimmed = clean.endsWith("/") ? clean.slice(0, -1) : clean;
    const regexBody = trimmed.replace(
      /\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g,
      (tok) => {
        if (tok === "**/") return "(?:.*/)?";
        if (tok === "**") return ".*";
        if (tok === "*") return "[^/]*";
        if (tok === "?") return "[^/]";
        return `\\${tok}`;
      }
    );

    const re = trimmed.includes("/")
      ? new RegExp(`^${regexBody}(?:/.*)?$`)
      : new RegExp(`(?:^|/)${regexBody}(?:/.*)?$`);

    return (relPath) => {
      const normalized = relPath.replace(/\\/g, "/");
      const { sub: relFromDefault } = stripSourcePrefix(normalized);
      return re.test(normalized) || re.test(relFromDefault);
    };
  });
}

/**
 * Find all @isTest class names across configured package directories.
 * @returns {string[]}
 */
function findRepoTestClasses() {
  const tests = new Set();
  for (const prefix of SOURCE_PREFIXES) {
    const classesDir = path.join(prefix, "classes");
    if (!fs.existsSync(classesDir)) {
      continue;
    }
    for (const entry of fs.readdirSync(classesDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".cls")) {
        continue;
      }
      const content = fs.readFileSync(path.join(classesDir, entry.name), "utf8");
      if (/@isTest\b/i.test(content)) {
        tests.add(entry.name.slice(0, -4));
      }
    }
  }
  return Array.from(tests).sort();
}

/**
 * Resolve a changed file under a configured package directory to its deployable bundle or file path.
 * @param {string} repoRelPath
 * @returns {string}
 */
function resolveDeployTarget(repoRelPath) {
  const normalized = repoRelPath.replace(/\\/g, "/");
  const { prefix, sub } = stripSourcePrefix(normalized);
  const parts = sub.split("/");
  const folder = parts[0];

  if (BUNDLE_FOLDERS.has(folder) && parts.length >= 2) {
    return `${prefix}${folder}/${parts[1]}`;
  }

  if (folder === "staticresources" && parts.length >= 3) {
    return `${prefix}staticresources/${parts[1]}`;
  }

  if (normalized.endsWith("-meta.xml")) {
    const companion = normalized.slice(0, -"-meta.xml".length);
    if (fs.existsSync(companion)) {
      return companion;
    }
  }

  return normalized;
}

/**
 * Convert a deployable path under a package directory to a `<folder>:<name>`
 * target spec understood by `sf validate` and `sf deploy`.
 * @param {string} targetPath
 * @returns {string}
 */
function toTargetSpec(targetPath) {
  const normalized = targetPath.replace(/\\/g, "/");
  const { sub } = stripSourcePrefix(normalized);
  const slashIdx = sub.indexOf("/");
  if (slashIdx <= 0) {
    return sub;
  }
  const folder = sub.slice(0, slashIdx);
  let rest = sub.slice(slashIdx + 1);

  if (!BUNDLE_FOLDERS.has(folder) && !rest.includes(".")) {
    return `${folder}:${rest}`;
  }

  if (rest.endsWith("-meta.xml")) {
    rest = rest.slice(0, -"-meta.xml".length);
    const lastSlash = rest.lastIndexOf("/");
    const lastDot = rest.lastIndexOf(".");
    if (lastDot > lastSlash) {
      rest = rest.slice(0, lastDot);
    }
  } else if (
    /\.(cls|trigger|page|component|email|resource|asset|labels)$/i.test(rest)
  ) {
    rest = rest.replace(/\.[^.]+$/, "");
  }

  return `${folder}:${rest}`;
}

const STAGE_DEFINITIONS = [
  { stage: 1, name: "Object and its fields" },
  { stage: 2, name: "Permission Set" },
  { stage: 3, name: "Apex classes" },
  { stage: 4, name: "LWC, VF page, Aura Component" },
  { stage: 5, name: "Page Layout" },
  { stage: 6, name: "Lightning Page Layout" },
  { stage: 7, name: "Others" }
];

const OTHERS_FOLDER_ORDER = [
  "labels",
  "staticresources",
  "globalvaluesets",
  "standardvaluesets",
  "custommetadata",
  "tabs",
  "quickactions",
  "flows",
  "flowdefinitions",
  "workflows",
  "approvalprocesses",
  "email",
  "reports",
  "dashboards",
  "applications",
  "contentassets",
  "custompermissions",
  "permissionsetgroups",
  "roles",
  "groups",
  "queues",
  "sharingrules",
  "profiles"
];

/**
 * Determine which of the 7 sequential pipeline stages a source path belongs to.
 * @param {string} targetPath
 * @returns {{ stage: number, folder: string }}
 */
function classifyStage(targetPath) {
  const { sub } = stripSourcePrefix(targetPath);
  const folder = (sub.split("/")[0] || "").toLowerCase();

  if (folder === "objects") return { stage: 1, folder };
  if (folder === "permissionsets") return { stage: 2, folder };
  if (folder === "classes" || folder === "triggers") {
    return { stage: 3, folder };
  }
  if (
    folder === "lwc" ||
    folder === "pages" ||
    folder === "components" ||
    folder === "aura"
  ) {
    return { stage: 4, folder };
  }
  if (folder === "layouts") return { stage: 5, folder };
  if (folder === "flexipages") return { stage: 6, folder };
  return { stage: 7, folder };
}

/**
 * Group sourceDirs and targetSpecs into the ordered 7-stage pipeline.
 * @param {string[]} sourceDirs
 */
function buildStages(sourceDirs) {
  const buckets = new Map(
    STAGE_DEFINITIONS.map((def) => [
      def.stage,
      { stage: def.stage, name: def.name, items: [] }
    ])
  );

  for (const dir of sourceDirs) {
    const { stage, folder } = classifyStage(dir);
    buckets.get(stage).items.push({
      sourceDir: dir,
      targetSpec: toTargetSpec(dir),
      folder
    });
  }

  // Stage 1: standard objects before custom (*__*), .object-meta.xml before sub-metadata
  const stage1 = buckets.get(1).items;
  stage1.sort((a, b) => {
    const aObj = stripSourcePrefix(a.sourceDir).sub.split("/")[1] || "";
    const bObj = stripSourcePrefix(b.sourceDir).sub.split("/")[1] || "";
    const aCustom = aObj.includes("__") ? 1 : 0;
    const bCustom = bObj.includes("__") ? 1 : 0;
    if (aCustom !== bCustom) return aCustom - bCustom;
    if (aObj !== bObj) return aObj.localeCompare(bObj);
    const aMeta = a.sourceDir.endsWith(".object-meta.xml") ? 0 : 1;
    const bMeta = b.sourceDir.endsWith(".object-meta.xml") ? 0 : 1;
    if (aMeta !== bMeta) return aMeta - bMeta;
    return a.sourceDir.localeCompare(b.sourceDir);
  });

  // Stage 7: dependency folder order
  const stage7 = buckets.get(7).items;
  stage7.sort((a, b) => {
    const ai = OTHERS_FOLDER_ORDER.indexOf(a.folder);
    const bi = OTHERS_FOLDER_ORDER.indexOf(b.folder);
    const aRank = ai >= 0 ? ai : OTHERS_FOLDER_ORDER.length;
    const bRank = bi >= 0 ? bi : OTHERS_FOLDER_ORDER.length;
    if (aRank !== bRank) return aRank - bRank;
    return a.sourceDir.localeCompare(b.sourceDir);
  });

  return STAGE_DEFINITIONS.map((def) => {
    const entry = buckets.get(def.stage);
    return {
      stage: entry.stage,
      name: entry.name,
      sourceDirs: entry.items.map((x) => x.sourceDir),
      targetSpecs: entry.items.map((x) => x.targetSpec)
    };
  });
}

/**
 * Parse `git diff --name-status --no-renames -z` output into status/path entries.
 * @param {string | null} baseSha
 * @param {string} headSha
 * @returns {Array<{ status: string, path: string }>}
 */
function getChangedEntries(baseSha, headSha) {
  if (!baseSha) {
    const lsRes = runGit(["ls-files", "-z", "--", ...SOURCE_PREFIXES]);
    if (lsRes.status !== 0) {
      throw new Error(`git ls-files failed: ${lsRes.stderr}`);
    }
    return lsRes.stdout
      .split("\0")
      .filter(Boolean)
      .map((p) => ({ status: "A", path: p.replace(/\\/g, "/") }));
  }

  const diffRes = runGit([
    "diff",
    "--name-status",
    "--no-renames",
    "-z",
    baseSha,
    headSha,
    "--",
    ...SOURCE_PREFIXES
  ]);
  if (diffRes.status !== 0) {
    throw new Error(`git diff failed: ${diffRes.stderr}`);
  }

  const tokens = diffRes.stdout.split("\0").filter((t) => t.length > 0);
  const entries = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    entries.push({
      status: tokens[i].trim(),
      path: tokens[i + 1].replace(/\\/g, "/")
    });
  }
  return entries;
}

function appendOutputs(outputs) {
  const outPath = process.env.GITHUB_OUTPUT;
  if (!outPath) {
    return;
  }
  const lines = Object.entries(outputs).map(([k, v]) => `${k}=${v}`);
  fs.appendFileSync(outPath, `${lines.join("\n")}\n`, "utf8");
}

function appendSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) {
    return;
  }
  fs.appendFileSync(summaryPath, `${markdown}\n`, "utf8");
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { baseSha, headSha } = resolveCommits(opts.base, opts.head);
  const ignoreMatchers = loadForceIgnoreMatchers(".forceignore");
  const isIgnored = (p) => ignoreMatchers.some((fn) => fn(p));

  const rawEntries = getChangedEntries(baseSha, headSha);
  const deployableEntries = rawEntries.filter((e) => !isIgnored(e.path));

  const sourceDirs = new Set();
  const deletedPaths = new Set();

  for (const entry of deployableEntries) {
    const target = resolveDeployTarget(entry.path);
    if (entry.status.startsWith("D")) {
      // If a subfile inside an existing bundle (e.g. LWC CSS) was deleted, deploy the updated bundle instead.
      if (fs.existsSync(target)) {
        sourceDirs.add(target);
      } else {
        deletedPaths.add(entry.path);
      }
    } else if (fs.existsSync(target)) {
      sourceDirs.add(target);
    }
  }

  const sortedSourceDirs = Array.from(sourceDirs).sort();
  const stages = buildStages(sortedSourceDirs);
  const plan = {
    baseSha,
    headSha,
    sourceDirs: sortedSourceDirs,
    targetSpecs: sortedSourceDirs.map(toTargetSpec),
    stages,
    deletedPaths: Array.from(deletedPaths).sort(),
    testClasses: findRepoTestClasses(),
    changedFiles: deployableEntries
  };
  plan.hasSalesforceChanges =
    plan.sourceDirs.length > 0 || plan.deletedPaths.length > 0;

  if (opts.out) {
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, JSON.stringify(plan, null, 2), "utf8");
  }

  appendOutputs({
    has_changes: String(plan.hasSalesforceChanges),
    base_sha: baseSha || "",
    head_sha: headSha,
    source_count: String(plan.sourceDirs.length),
    delete_count: String(plan.deletedPaths.length)
  });

  console.log("=== Delta Change Detection ===");
  console.log(`Base Commit : ${baseSha || "(initial commit)"}`);
  console.log(`Head Commit : ${headSha}`);
  console.log(`Changed Metadata Targets (${plan.sourceDirs.length}):`);
  for (const st of plan.stages) {
    if (st.targetSpecs.length > 0) {
      console.log(`  Stage ${st.stage} (${st.name}):`);
      for (const d of st.sourceDirs) {
        console.log(`    + ${d}`);
      }
    }
  }
  console.log(`Deleted Metadata Files (${plan.deletedPaths.length}):`);
  for (const d of plan.deletedPaths) {
    console.log(`  - ${d}`);
  }
  if (!plan.hasSalesforceChanges) {
    console.log(
      `No deployable Salesforce metadata changes under ${SOURCE_PREFIXES.join(", ")} in this merge.`
    );
  }

  if (opts.summary) {
    const lines = [
      "## Delta Scope (Merged Changes Only)",
      "",
      `- **Compare:** \`${baseSha ? baseSha.slice(0, 8) : "initial"}\` -> \`${headSha.slice(0, 8)}\``,
      `- **Updated/Added Targets:** ${plan.sourceDirs.length}`,
      `- **Deleted Files:** ${plan.deletedPaths.length}`
    ];
    if (plan.sourceDirs.length > 0) {
      lines.push(
        "",
        "**Targets to Validate & Deploy:**",
        ...plan.sourceDirs.map((d) => `- \`${d}\``)
      );
    }
    if (plan.deletedPaths.length > 0) {
      lines.push(
        "",
        "**Deleted Paths (`destructiveChangesPost.xml`):**",
        ...plan.deletedPaths.map((d) => `- \`${d}\``)
      );
    }
    if (!plan.hasSalesforceChanges) {
      lines.push(
        "",
        `> No deployable Salesforce metadata changes under \`${SOURCE_PREFIXES.join("`, `")}\` in this merge. Skipping org validation and deployment.`
      );
    }
    appendSummary(lines.join("\n"));
  }
}

main();
