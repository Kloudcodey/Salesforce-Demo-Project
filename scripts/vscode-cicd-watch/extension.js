"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vscode = require("vscode");

const TRIGGER_FILENAME = "main-cicd-watch.json";
const TERMINAL_NAME = "Main CI/CD";
const MAX_TRIGGER_AGE_MS = 60 * 1000;

/**
 * Resolve the actual .git directory (handles both standard repos and worktrees).
 * @param {string} repoRoot
 * @returns {string | null}
 */
function resolveGitDir(repoRoot) {
  const dotGit = path.join(repoRoot, ".git");
  if (!fs.existsSync(dotGit)) {
    return null;
  }
  const stat = fs.statSync(dotGit);
  if (stat.isDirectory()) {
    return dotGit;
  }
  if (stat.isFile()) {
    const content = fs.readFileSync(dotGit, "utf8");
    const match = content.match(/^gitdir:\s*(.+)$/m);
    if (match) {
      return path.resolve(repoRoot, match[1].trim());
    }
  }
  return null;
}

/**
 * Find or create the dedicated VS Code integrated terminal for Main CI/CD.
 * @param {string} repoRoot
 * @returns {vscode.Terminal}
 */
function getOrCreateTerminal(repoRoot) {
  const existing = vscode.window.terminals.find(
    (t) => t.name === TERMINAL_NAME
  );
  if (existing) {
    return existing;
  }
  return vscode.window.createTerminal({
    name: TERMINAL_NAME,
    cwd: repoRoot
  });
}

/**
 * Watch a workspace folder's .git directory for pull-watch trigger events.
 * @param {vscode.WorkspaceFolder} folder
 * @param {vscode.ExtensionContext} context
 */
function watchWorkspaceFolder(folder, context) {
  const repoRoot = folder.uri.fsPath;
  const watchScript = path.join(repoRoot, "scripts", "watch-main-cicd.js");
  if (!fs.existsSync(watchScript)) {
    return;
  }

  const gitDir = resolveGitDir(repoRoot);
  if (!gitDir) {
    return;
  }

  const triggerPath = path.join(gitDir, TRIGGER_FILENAME);
  let lastHandledKey = "";
  let debounceTimer = null;

  const handleTriggerFile = () => {
    if (!fs.existsSync(triggerPath)) {
      return;
    }

    let payload;
    try {
      payload = JSON.parse(fs.readFileSync(triggerPath, "utf8"));
    } catch {
      return;
    }

    const sha = typeof payload.sha === "string" ? payload.sha.trim() : "";
    const ts = typeof payload.timestamp === "number" ? payload.timestamp : 0;
    if (!sha || !ts || Date.now() - ts > MAX_TRIGGER_AGE_MS) {
      return;
    }

    const key = `${sha}:${ts}`;
    if (key === lastHandledKey) {
      return;
    }
    lastHandledKey = key;

    const terminal = getOrCreateTerminal(repoRoot);
    terminal.show(false);
    terminal.sendText(
      `node scripts/watch-main-cicd.js --watch --sha ${sha}`,
      true
    );
  };

  try {
    const watcher = fs.watch(gitDir, (_eventType, filename) => {
      if (filename && String(filename) !== TRIGGER_FILENAME) {
        return;
      }
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(handleTriggerFile, 120);
    });

    context.subscriptions.push({
      dispose: () => {
        if (debounceTimer) {
          clearTimeout(debounceTimer);
        }
        watcher.close();
      }
    });
  } catch {
    // Ignore watcher errors on unsupported filesystems
  }
}

/**
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
  const folders = vscode.workspace.workspaceFolders || [];
  for (const folder of folders) {
    watchWorkspaceFolder(folder, context);
  }
}

function deactivate() {}

module.exports = {
  activate,
  deactivate
};
