'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { Command, findUpFile, getPowerShellExe } = require('../utils.js');

/**
 * Map CLI-style flags to deploy-all.ps1 PowerShell parameters.
 * @param {string[]} args
 * @returns {string[]}
 */
function mapDeployArgs(args) {
  const mapped = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--dry-run') {
      mapped.push('-DryRun');
    } else if (arg === '--stop-on-error') {
      mapped.push('-StopOnError');
    } else if (arg === '--target-org' || arg === '--username' || arg === '-o' || arg === '-u') {
      mapped.push('-Username');
      if (i + 1 < args.length) {
        mapped.push(args[++i]);
      }
    } else if (arg.startsWith('--target-org=')) {
      mapped.push('-Username', arg.slice('--target-org='.length));
    } else if (arg.startsWith('--username=')) {
      mapped.push('-Username', arg.slice('--username='.length));
    } else {
      mapped.push(arg);
    }
  }
  return mapped;
}

class Deploy extends Command {
  static id = 'deploy';
  static summary = 'Run deploy-all.ps1 for the current Salesforce DX project.';
  static description =
    'Locates deploy-all.ps1 in the current directory or nearest parent folder and executes it with ExecutionPolicy Bypass on Windows.';
  static strict = false;
  static examples = [
    '<%= config.bin %> deploy',
    '<%= config.bin %> deploy -DryRun',
    '<%= config.bin %> deploy -StopOnError',
    '<%= config.bin %> deploy --target-org DemoProduction',
  ];

  async run() {
    const deployScript = findUpFile(process.cwd(), 'deploy-all.ps1');
    if (!deployScript) {
      this.error(
        'No deploy-all.ps1 found in the current directory or parent directories. Use "sf project deploy start" instead.',
        { exit: 1 }
      );
    }

    const psExe = getPowerShellExe();
    if (!psExe) {
      this.error(
        'PowerShell ("pwsh") is required to run deploy-all.ps1 on this OS. Install PowerShell and retry.',
        { exit: 1 }
      );
    }

    const psArgs = ['-NoProfile'];
    if (process.platform === 'win32') {
      psArgs.push('-ExecutionPolicy', 'Bypass');
    }
    psArgs.push('-File', deployScript, ...mapDeployArgs(this.argv));

    const result = spawnSync(psExe, psArgs, {
      cwd: path.dirname(deployScript),
      stdio: 'inherit',
    });

    if (result.error) {
      this.error(`Failed to launch ${psExe}: ${result.error.message}`, { exit: 1 });
    }
    if ((result.status ?? 1) !== 0) {
      process.exitCode = result.status ?? 1;
    }
  }
}

module.exports = Deploy;
