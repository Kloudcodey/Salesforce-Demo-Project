'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PLUGIN_NAME = 'demoproject-sf-plugin';

/**
 * Resolve the Salesforce CLI data directory where linked plugins are recorded.
 * @returns {string}
 */
function getSfDataDir() {
  if (process.env.SF_DATA_DIR) {
    return process.env.SF_DATA_DIR;
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'sf');
  }
  const xdgData = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(xdgData, 'sf');
}

/**
 * Read the currently linked entry for demoproject-sf-plugin if present.
 * @returns {{ name: string, root?: string, type?: string }|null}
 */
function getLinkedPluginEntry() {
  const pkgPath = path.join(getSfDataDir(), 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return null;
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const plugins = pkg && pkg.oclif && Array.isArray(pkg.oclif.plugins) ? pkg.oclif.plugins : [];
    return plugins.find((p) => p && p.name === PLUGIN_NAME) || null;
  } catch {
    return null;
  }
}

/**
 * Check whether the Salesforce CLI (`sf`) is available on PATH.
 * @returns {boolean}
 */
function hasSfCli() {
  if (process.platform === 'win32') {
    const res = spawnSync('where.exe', ['sf'], { stdio: 'ignore', windowsHide: true });
    return res.status === 0;
  }
  const res = spawnSync('sh', ['-c', 'command -v sf >/dev/null 2>&1'], { stdio: 'ignore' });
  return res.status === 0;
}

function main() {
  const force = process.argv.includes('--force');
  if (!force && (process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true')) {
    return;
  }

  const ifMissingOnly = process.argv.includes('--if-missing');
  const pluginDir = path.resolve(__dirname, 'sf-plugin');
  const existing = getLinkedPluginEntry();

  if (existing && existing.root && fs.existsSync(existing.root)) {
    if (ifMissingOnly || path.resolve(existing.root) === pluginDir) {
      return;
    }
  }

  if (!hasSfCli()) {
    return;
  }

  let res;
  if (process.platform === 'win32') {
    const comspec = process.env.ComSpec || 'cmd.exe';
    res = spawnSync(comspec, ['/d', '/s', '/c', `"sf plugins link "${pluginDir}" --no-install"`], {
      stdio: 'inherit',
      windowsVerbatimArguments: true
    });
  } else {
    res = spawnSync('sf', ['plugins', 'link', pluginDir, '--no-install'], {
      stdio: 'inherit'
    });
  }

  if (res.status !== 0) {
    console.warn('Warning: Could not link demoproject-sf-plugin into Salesforce CLI.');
  }
}

main();
