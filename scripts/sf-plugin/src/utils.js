"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const { spawnSync } = require("node:child_process");

/**
 * Resolve the actual file path of the running Salesforce CLI entrypoint (handling
 * extensionless Windows invocations like `...\bin\run` -> `...\bin\run.js`).
 * @returns {string}
 */
function resolveCliEntry() {
  const arg1 = process.argv[1];
  if (arg1) {
    for (const candidate of [
      arg1,
      `${arg1}.js`,
      `${arg1}.mjs`,
      `${arg1}.cjs`
    ]) {
      if (fs.existsSync(candidate)) {
        return fs.realpathSync(candidate);
      }
    }
  }
  return __filename;
}

/**
 * Load @oclif/core from the running Salesforce CLI installation so the plugin
 * requires no separate node_modules install.
 */
function loadOclifCore() {
  const req = createRequire(resolveCliEntry());
  return req("@oclif/core");
}

const { Command } = loadOclifCore();

/**
 * Walk up from startDir to find a file by name.
 * @param {string} startDir
 * @param {string} fileName
 * @returns {string|null}
 */
function findUpFile(startDir, fileName) {
  let dir = path.resolve(startDir);
  while (true) {
    const candidate = path.join(dir, fileName);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

/**
 * Read all package source folders (`<pkg>/main/default` when present,
 * otherwise `<pkg>`) from sfdx-project.json, with the default package first.
 * @param {string} projectFile
 * @returns {string[]}
 */
function getSourceRoots(projectFile) {
  const projectRoot = path.dirname(projectFile);
  const dirs = [];
  try {
    const proj = JSON.parse(fs.readFileSync(projectFile, "utf8"));
    const pkgDirs = Array.isArray(proj.packageDirectories)
      ? proj.packageDirectories
      : [];
    const sorted = [
      ...pkgDirs.filter((d) => d && d.default),
      ...pkgDirs.filter((d) => d && !d.default)
    ];
    for (const pkg of sorted) {
      if (!pkg || typeof pkg.path !== "string" || !pkg.path.trim()) continue;
      const pkgDir = path.resolve(projectRoot, pkg.path.trim());
      const mainDefault = path.join(pkgDir, "main", "default");
      const chosen = fs.existsSync(mainDefault) ? mainDefault : pkgDir;
      if (!dirs.includes(chosen)) {
        dirs.push(chosen);
      }
    }
  } catch {
    // Fall back to default 'force-app' if sfdx-project.json cannot be parsed.
  }
  if (dirs.length > 0) {
    return dirs;
  }
  const fallbackPkg = path.resolve(projectRoot, "force-app");
  const fallbackMain = path.join(fallbackPkg, "main", "default");
  return [fs.existsSync(fallbackMain) ? fallbackMain : fallbackPkg];
}

/**
 * Read the default package source folder (`<pkg>/main/default` when present,
 * otherwise `<pkg>`) from sfdx-project.json.
 * @param {string} projectFile
 * @returns {string}
 */
function getDefaultSourceRoot(projectFile) {
  return getSourceRoots(projectFile)[0];
}

/**
 * Find Apex test classes (@isTest) inside `<sourceRoot>/classes` across one or more roots.
 * @param {string|string[]} sourceRoots
 * @returns {string[]}
 */
function findRepoTestClasses(sourceRoots) {
  const roots = Array.isArray(sourceRoots) ? sourceRoots : [sourceRoots];
  const testClasses = new Set();
  for (const sourceRoot of roots) {
    const classesDir = path.join(sourceRoot, "classes");
    if (!fs.existsSync(classesDir)) {
      continue;
    }
    for (const entry of fs.readdirSync(classesDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".cls")) {
        continue;
      }
      const content = fs.readFileSync(path.join(classesDir, entry.name), "utf8");
      if (/@isTest\b/i.test(content)) {
        testClasses.add(entry.name.slice(0, -4));
      }
    }
  }
  return Array.from(testClasses).sort();
}

/**
 * Find the matching test class for an Apex class or trigger by common naming conventions.
 * @param {string} name
 * @param {string[]} testNames
 * @returns {string|null}
 */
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

const FLAGS_WITH_VALUE = new Set([
  "-o",
  "--target-org",
  "-u",
  "--username",
  "-Username",
  "-l",
  "--test-level",
  "-t",
  "--tests",
  "-n",
  "--class-names",
  "-s",
  "--suite-names",
  "-r",
  "--result-format",
  "-i",
  "--poll-interval",
  "-d",
  "--source-dir",
  "--output-dir",
  "-m",
  "--metadata",
  "-x",
  "--manifest",
  "--metadata-dir",
  "-w",
  "--wait",
  "-a",
  "--api-version",
  "--flags-dir",
  "--results-dir",
  "--coverage-formatters",
  "--pre-destructive-changes",
  "--post-destructive-changes"
]);

/**
 * Strip Salesforce metadata suffixes to get a component's base name.
 * @param {string} fileName
 * @returns {string}
 */
function getMetadataBaseName(fileName) {
  const withoutMeta = fileName.replace(/-meta\.xml$/i, "");
  const dotIdx = withoutMeta.lastIndexOf(".");
  return dotIdx > 0 ? withoutMeta.slice(0, dotIdx) : withoutMeta;
}

/**
 * Find an entry in a directory by exact or case-insensitive name.
 * @param {string} dirPath
 * @param {string} targetName
 * @param {'dir'|'file'|'any'} kind
 * @returns {fs.Dirent|null}
 */
function findDirEntry(dirPath, targetName, kind) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const matchesKind = (e) =>
    kind === "any" || (kind === "dir" ? e.isDirectory() : e.isFile());
  const exact = entries.find((e) => matchesKind(e) && e.name === targetName);
  if (exact) {
    return exact;
  }
  const lower = targetName.toLowerCase();
  return (
    entries.find((e) => matchesKind(e) && e.name.toLowerCase() === lower) ||
    null
  );
}

/**
 * Resolve a `<folder>:<name>` target inside `sourceRoot`.
 * @param {string} sourceRoot
 * @param {string} spec
 * @returns {{ sourcePath: string, folderName: string, componentName: string, isApex: boolean, isTestClass: boolean }}
 */
function resolveFolderTarget(sourceRoot, spec) {
  const colonIdx = spec.indexOf(":");
  const folderInput = spec.slice(0, colonIdx).trim();
  const nameInput = spec.slice(colonIdx + 1).trim();

  if (!folderInput || !nameInput) {
    throw new Error(
      `Invalid target '${spec}'. Expected format: <folder>:<fileOrComponentName>.`
    );
  }

  const folderEntry = findDirEntry(sourceRoot, folderInput, "dir");
  if (!folderEntry) {
    throw new Error(`Folder '${folderInput}' not found under '${sourceRoot}'.`);
  }
  const folderPath = path.join(sourceRoot, folderEntry.name);
  const folderLower = folderEntry.name.toLowerCase();
  const isApex = folderLower === "classes" || folderLower === "triggers";

  // Support nested sub-paths such as objects:Booking__c/fields/Status__c
  if (nameInput.includes("/") || nameInput.includes("\\")) {
    const parts = nameInput.split(/[\\/]+/).filter(Boolean);
    let current = folderPath;
    for (let i = 0; i < parts.length - 1; i++) {
      const subDir = findDirEntry(current, parts[i], "dir");
      if (!subDir) {
        throw new Error(`Subfolder '${parts[i]}' not found in '${current}'.`);
      }
      current = path.join(current, subDir.name);
    }
    const leaf = parts[parts.length - 1];
    return resolveLeafInDir(current, folderEntry.name, leaf, isApex);
  }

  return resolveLeafInDir(folderPath, folderEntry.name, nameInput, isApex);
}

/**
 * Resolve a component/file name inside `dirPath`.
 * @param {string} dirPath
 * @param {string} folderName
 * @param {string} nameInput
 * @param {boolean} isApex
 */
function resolveLeafInDir(dirPath, folderName, nameInput, isApex) {
  const dirEntry = findDirEntry(dirPath, nameInput, "dir");
  if (dirEntry) {
    return {
      sourcePath: path.join(dirPath, dirEntry.name),
      folderName,
      componentName: dirEntry.name,
      isApex: false,
      isTestClass: false
    };
  }

  const exactFile = findDirEntry(dirPath, nameInput, "file");
  let chosenFile = exactFile ? exactFile.name : null;

  if (!chosenFile) {
    const entries = fs
      .readdirSync(dirPath, { withFileTypes: true })
      .filter((e) => e.isFile());
    const targetLower = nameInput.toLowerCase();
    const matching = entries.filter(
      (e) => getMetadataBaseName(e.name).toLowerCase() === targetLower
    );
    if (matching.length > 0) {
      // Prefer the primary source file (.cls, .trigger, .page, etc.) over -meta.xml when both exist.
      const primary =
        matching.find((e) => !/-meta\.xml$/i.test(e.name)) || matching[0];
      chosenFile = primary.name;
    }
  }

  if (!chosenFile) {
    throw new Error(
      `No file or folder matching '${nameInput}' found in '${dirPath}'.`
    );
  }

  const fullPath = path.join(dirPath, chosenFile);
  const componentName = getMetadataBaseName(chosenFile);
  let isTestClass = false;
  if (
    folderName.toLowerCase() === "classes" &&
    chosenFile.toLowerCase().endsWith(".cls")
  ) {
    const content = fs.readFileSync(fullPath, "utf8");
    isTestClass = /@isTest\b/i.test(content);
  }

  return {
    sourcePath: fullPath,
    folderName,
    componentName,
    isApex,
    isTestClass
  };
}

/**
 * Partition argv into `<folder>:<name>` target specs and remaining CLI flags/args.
 * @param {string[]} argv
 * @returns {{ targetSpecs: string[], flagArgs: string[] }}
 */
function splitTargetsAndFlags(argv) {
  const targetSpecs = [];
  const flagArgs = [];
  let expectValue = false;

  for (const arg of argv) {
    if (expectValue) {
      flagArgs.push(arg);
      expectValue = false;
      continue;
    }

    if (arg.startsWith("-")) {
      flagArgs.push(arg);
      if (!arg.includes("=") && FLAGS_WITH_VALUE.has(arg)) {
        expectValue = true;
      }
      continue;
    }

    // Match `<folder>:<name>` while ignoring Windows drive paths like `C:\...`
    if (!/^[A-Za-z]:[\\/]/.test(arg) && /^[^:\\/]+:.+/.test(arg)) {
      targetSpecs.push(arg);
    } else {
      flagArgs.push(arg);
    }
  }

  return { targetSpecs, flagArgs };
}

function hasAnyFlag(args, flags) {
  return args.some((arg) =>
    flags.some((flag) => arg === flag || arg.startsWith(`${flag}=`))
  );
}

/**
 * Normalize `-Username` / `-u` / `--username` flags into `--target-org`.
 * @param {string[]} args
 * @returns {string[]}
 */
function mapOrgFlags(args) {
  const mapped = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-Username" || arg === "-u" || arg === "--username") {
      mapped.push("--target-org");
      if (i + 1 < args.length) {
        mapped.push(args[++i]);
      }
    } else if (arg.startsWith("-Username:")) {
      mapped.push("--target-org", arg.slice("-Username:".length));
    } else if (arg.startsWith("--username=")) {
      mapped.push("--target-org", arg.slice("--username=".length));
    } else {
      mapped.push(arg);
    }
  }
  return mapped;
}

/**
 * Read a default org username (`production` or `sandbox`) from config/orgs.json.
 * @param {string} repoRoot
 * @param {'production'|'sandbox'} envKey
 * @returns {string}
 */
function readOrgFromConfig(repoRoot, envKey) {
  const cfgPath = path.join(repoRoot, "config", "orgs.json");
  if (!fs.existsSync(cfgPath)) {
    return "";
  }
  try {
    const data = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    const val = data && data[envKey];
    return typeof val === "string" ? val.trim() : "";
  } catch {
    return "";
  }
}

/**
 * Resolve an org USERNAME for the current contributor, using the same precedence
 * as .githooks/post-checkout: env var -> .env -> git config -> config/orgs.json.
 * @param {string} repoRoot
 * @param {{envVar: string, gitKey: string, configKey: 'production'|'sandbox', label: string}} cfg
 * @returns {string}
 */
function resolveOrgUsername(repoRoot, cfg) {
  const { envVar, gitKey, configKey, label } = cfg;
  let override = "";
  if (process.env[envVar] && process.env[envVar].trim()) {
    override = process.env[envVar].trim();
  }

  if (!override) {
    const envPath = path.join(repoRoot, ".env");
    if (fs.existsSync(envPath)) {
      const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
      const re = new RegExp(`^\\s*(?:export\\s+)?${envVar}\\s*=\\s*(.+?)\\s*$`);
      for (let i = lines.length - 1; i >= 0; i--) {
        const m = lines[i].match(re);
        if (m) {
          const val = m[1].replace(/^["']|["']$/g, "").trim();
          if (val) {
            override = val;
            break;
          }
        }
      }
    }
  }

  if (!override) {
    const gitCfg = runGit(["config", "--get", gitKey], repoRoot);
    if (gitCfg.status === 0 && gitCfg.stdout.trim()) {
      override = gitCfg.stdout.trim();
    }
  }

  try {
    const resolverPath = path.join(repoRoot, ".githooks", "resolve-org.js");
    if (fs.existsSync(resolverPath)) {
      const { resolveOrg } = require(resolverPath);
      const resolved = resolveOrg({
        env: configKey,
        repo: repoRoot,
        override
      });
      if (resolved && resolved.ok && resolved.target) {
        return resolved.target;
      }
    }
  } catch {
    // Fall back to explicit override or config/orgs.json below.
  }

  if (override) {
    return override;
  }

  const fromConfig = readOrgFromConfig(repoRoot, configKey);
  if (fromConfig) {
    return fromConfig;
  }

  throw new Error(
    `No ${label} org username configured. Authenticate an org with 'sf org login web', ` +
      `run 'git config ${gitKey} <your-org-username>', or set ${envVar} in .env.`
  );
}

/**
 * Resolve the Sandbox org username (SF_SANDBOX_ORG env -> .env -> git config sf.sandbox-org -> config/orgs.json).
 * @param {string} repoRoot
 * @returns {string}
 */
function resolveSandboxOrg(repoRoot) {
  return resolveOrgUsername(repoRoot, {
    envVar: "SF_SANDBOX_ORG",
    gitKey: "sf.sandbox-org",
    configKey: "sandbox",
    label: "Sandbox"
  });
}

/**
 * Resolve the Production org username (SF_PROD_ORG env -> .env -> git config sf.prod-org -> config/orgs.json).
 * @param {string} repoRoot
 * @returns {string}
 */
function resolveProdOrg(repoRoot) {
  return resolveOrgUsername(repoRoot, {
    envVar: "SF_PROD_ORG",
    gitKey: "sf.prod-org",
    configKey: "production",
    label: "Production"
  });
}

/**
 * Resolve a `<folder>:<name>` target across one or more package source roots.
 * @param {string|string[]} sourceRoots
 * @param {string} spec
 * @returns {{ sourcePath: string, sourceRoot: string, folderName: string, componentName: string, isApex: boolean, isTestClass: boolean }}
 */
function resolveFolderTargetAcrossRoots(sourceRoots, spec) {
  const roots = Array.isArray(sourceRoots) ? sourceRoots : [sourceRoots];
  let lastErr = null;
  for (const root of roots) {
    try {
      return { ...resolveFolderTarget(root, spec), sourceRoot: root };
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`Target '${spec}' not found.`);
}

/**
 * Build `--source-dir` and Apex `--test-level` / `--tests` arguments for resolved targets.
 * @param {string|string[]} sourceRoots
 * @param {Array<ReturnType<typeof resolveFolderTarget> & { sourceRoot?: string }>} resolvedTargets
 * @param {string[]} flagArgs
 * @param {{ requireTestsForNonApex: boolean, warnMissingTest: boolean }} options
 * @returns {string[]}
 */
function buildTargetArgs(sourceRoots, resolvedTargets, flagArgs, options) {
  const roots = Array.isArray(sourceRoots) ? sourceRoots : [sourceRoots];
  const args = [];
  const sourceDirs = new Set();
  const testsToRun = new Set();
  const hasTestFlags = hasAnyFlag(flagArgs, [
    "-l",
    "--test-level",
    "-t",
    "--tests"
  ]);

  const repoTestClasses = findRepoTestClasses(roots);
  const apexTargets = resolvedTargets.filter((t) => t.isApex);
  let hasUnmatchedApex = false;

  for (const target of resolvedTargets) {
    sourceDirs.add(target.sourcePath);
    if (target.isApex && !hasTestFlags) {
      if (target.isTestClass) {
        testsToRun.add(target.componentName);
      } else {
        const matched = findMatchingTestClass(
          target.componentName,
          repoTestClasses
        );
        if (matched) {
          testsToRun.add(matched);
          const candidateRoots = target.sourceRoot
            ? [target.sourceRoot, ...roots.filter((r) => r !== target.sourceRoot)]
            : roots;
          for (const root of candidateRoots) {
            const matchedPath = path.join(root, "classes", `${matched}.cls`);
            if (fs.existsSync(matchedPath)) {
              sourceDirs.add(matchedPath);
              break;
            }
          }
        } else {
          hasUnmatchedApex = true;
          if (options.warnMissingTest) {
            console.warn(
              `WARNING: no test class found for ${target.componentName}`
            );
          }
        }
      }
    }
  }

  for (const dir of sourceDirs) {
    args.push("--source-dir", dir);
  }

  if (!hasTestFlags) {
    if (hasUnmatchedApex && repoTestClasses.length > 0) {
      args.push("--test-level", "RunSpecifiedTests");
      for (const t of repoTestClasses) {
        args.push("--tests", t);
      }
    } else if (testsToRun.size > 0) {
      args.push("--test-level", "RunSpecifiedTests");
      for (const t of testsToRun) {
        args.push("--tests", t);
      }
    } else if (
      (apexTargets.length > 0 || options.requireTestsForNonApex) &&
      repoTestClasses.length > 0
    ) {
      args.push("--test-level", "RunSpecifiedTests");
      for (const t of repoTestClasses) {
        args.push("--tests", t);
      }
    }
  }

  return args;
}

/**
 * Run another Salesforce CLI subcommand using the currently running sf binary.
 * @param {string[]} args
 * @returns {number}
 */
function runSfSubcommand(args) {
  const cliEntry = resolveCliEntry();
  const res = spawnSync(process.execPath, [cliEntry, ...args], {
    stdio: "inherit"
  });
  return res.status ?? 1;
}

const SANDBOX_BRANCH_RE = /^(develop|hotfix|bugfix|feature|release)(?:\/|[-_]|$)/i;

/**
 * Run a git command synchronously and return trimmed stdout.
 * @param {string[]} args
 * @param {string} cwd
 * @returns {{ status: number, stdout: string }}
 */
function runGit(args, cwd) {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true
  });
  return {
    status: res.status ?? 1,
    stdout: (res.stdout || "").trimEnd()
  };
}

/**
 * On Sandbox branches (develop, hotfix, bugfix, feature, release), ensure all
 * created/modified files are committed and pushed to origin before deploying.
 * Returns null if valid, or a multi-line Validation Error message if invalid.
 * @param {string} cwd
 * @returns {string|null}
 */
function checkSandboxBranchCommitAndPush(cwd) {
  const top = runGit(["rev-parse", "--show-toplevel"], cwd);
  if (top.status !== 0 || !top.stdout) {
    return null;
  }
  const repoRoot = top.stdout.trim();

  if (!fs.existsSync(path.join(repoRoot, "scripts", "sf-plugin"))) {
    return null;
  }

  const branchRes = runGit(["rev-parse", "--abbrev-ref", "HEAD"], repoRoot);
  if (branchRes.status !== 0 || !branchRes.stdout) {
    return null;
  }
  const branch = branchRes.stdout.trim();
  if (branch === "HEAD" || !SANDBOX_BRANCH_RE.test(branch)) {
    return null;
  }

  const statusRes = runGit(["status", "--porcelain"], repoRoot);
  if (statusRes.status === 0 && statusRes.stdout.trim().length > 0) {
    const lines = statusRes.stdout.split(/\r?\n/).filter(Boolean);
    const preview = lines
      .slice(0, 10)
      .map((l) => `  ${l}`)
      .join("\n");
    const more =
      lines.length > 10 ? `\n  ... and ${lines.length - 10} more` : "";
    return [
      `Validation Error: Uncommitted or untracked changes detected on Sandbox branch '${branch}'.`,
      `All created or modified files on Sandbox branches (develop, feature, bugfix, hotfix, release) must be committed and pushed before deploying to Sandbox.`,
      "",
      "Changed files:",
      `${preview}${more}`,
      "",
      "Commit and push your changes first:",
      "  git add .",
      '  git commit -m "<message>"',
      `  git push origin ${branch}`
    ].join("\n");
  }

  const upstreamRes = runGit(
    ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    repoRoot
  );
  let compareRef =
    upstreamRes.status === 0 && upstreamRes.stdout.trim()
      ? upstreamRes.stdout.trim()
      : null;

  if (!compareRef) {
    const originRef = `refs/remotes/origin/${branch}`;
    const hasOriginBranch = runGit(
      ["rev-parse", "--verify", "--quiet", originRef],
      repoRoot
    );
    if (hasOriginBranch.status === 0) {
      compareRef = originRef;
    } else {
      return [
        `Validation Error: Sandbox branch '${branch}' has not been pushed to origin yet.`,
        `On Sandbox branches (develop, feature, bugfix, hotfix, release), changes must be committed and pushed before deploying to Sandbox.`,
        "",
        "Push your branch first:",
        `  git push -u origin ${branch}`
      ].join("\n");
    }
  }

  const aheadRes = runGit(
    ["rev-list", "--count", `${compareRef}..HEAD`],
    repoRoot
  );
  const aheadCount =
    aheadRes.status === 0 ? parseInt(aheadRes.stdout.trim(), 10) : 0;
  if (Number.isFinite(aheadCount) && aheadCount > 0) {
    return [
      `Validation Error: Sandbox branch '${branch}' has ${aheadCount} unpushed commit(s) ahead of '${compareRef}'.`,
      `All commits must be pushed to origin before deploying to Sandbox.`,
      "",
      "Push your commits first:",
      `  git push origin ${branch}`
    ].join("\n");
  }

  return null;
}

module.exports = {
  Command,
  buildTargetArgs,
  checkSandboxBranchCommitAndPush,
  findMatchingTestClass,
  findRepoTestClasses,
  findUpFile,
  getDefaultSourceRoot,
  getSourceRoots,
  hasAnyFlag,
  mapOrgFlags,
  resolveFolderTarget,
  resolveFolderTargetAcrossRoots,
  resolveProdOrg,
  resolveSandboxOrg,
  runSfSubcommand,
  splitTargetsAndFlags
};
