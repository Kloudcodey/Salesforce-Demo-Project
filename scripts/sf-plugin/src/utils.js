'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');

/**
 * Resolve the actual file path of the running Salesforce CLI entrypoint (handling
 * extensionless Windows invocations like `...\bin\run` -> `...\bin\run.js`).
 * @returns {string}
 */
function resolveCliEntry() {
  const arg1 = process.argv[1];
  if (arg1) {
    for (const candidate of [arg1, `${arg1}.js`, `${arg1}.mjs`, `${arg1}.cjs`]) {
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
  return req('@oclif/core');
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
 * Read the default package directory from sfdx-project.json (falling back to 'force-app').
 * @param {string} projectFile
 * @returns {string}
 */
function getDefaultPackageDir(projectFile) {
  const projectRoot = path.dirname(projectFile);
  let relPath = 'force-app';
  try {
    const proj = JSON.parse(fs.readFileSync(projectFile, 'utf8'));
    const dirs = Array.isArray(proj.packageDirectories) ? proj.packageDirectories : [];
    const pkg = dirs.find((d) => d && d.default) || dirs[0];
    if (pkg && typeof pkg.path === 'string' && pkg.path.trim()) {
      relPath = pkg.path.trim();
    }
  } catch {
    // Fall back to default 'force-app' if sfdx-project.json cannot be parsed.
  }
  return path.resolve(projectRoot, relPath);
}

/**
 * Resolve PowerShell executable across Windows, macOS, and Linux.
 * @returns {string|null}
 */
function getPowerShellExe() {
  const probe = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], {
    stdio: 'ignore',
    windowsHide: true,
  });
  if (probe.status === 0) {
    return 'pwsh';
  }
  if (process.platform === 'win32') {
    return 'powershell';
  }
  return null;
}

/**
 * Run another Salesforce CLI subcommand using the currently running sf binary.
 * @param {string[]} args
 * @returns {number}
 */
function runSfSubcommand(args) {
  const cliEntry = resolveCliEntry();
  const res = spawnSync(process.execPath, [cliEntry, ...args], {
    stdio: 'inherit',
  });
  return res.status ?? 1;
}

module.exports = {
  Command,
  findUpFile,
  getDefaultPackageDir,
  getPowerShellExe,
  runSfSubcommand,
};
