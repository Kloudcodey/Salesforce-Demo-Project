'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  Command,
  buildTargetArgs,
  findUpFile,
  getDefaultSourceRoot,
  getPowerShellExe,
  resolveFolderTarget,
  runSfSubcommand,
  splitTargetsAndFlags
} = require('../utils.js');

/**
 * Map CLI-style flags to deploy-all.ps1 PowerShell parameters.
 * @param {string[]} args
 * @returns {string[]}
 */
function mapDeployAllArgs(args) {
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

/**
 * Map PowerShell-style flags to `sf project deploy start` flags when deploying specific targets.
 * @param {string[]} args
 * @returns {{ sfFlags: string[], dryRun: boolean }}
 */
function mapTargetedDeployFlags(args) {
  const sfFlags = [];
  let dryRun = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-DryRun' || arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '-StopOnError' || arg === '--stop-on-error') {
      // Single deployment already stops on error.
    } else if (arg === '-Username' || arg === '--username' || arg === '-u') {
      sfFlags.push('--target-org');
      if (i + 1 < args.length) {
        sfFlags.push(args[++i]);
      }
    } else if (arg.startsWith('-Username:')) {
      sfFlags.push('--target-org', arg.slice('-Username:'.length));
    } else if (arg.startsWith('--username=')) {
      sfFlags.push('--target-org', arg.slice('--username='.length));
    } else {
      sfFlags.push(arg);
    }
  }
  return { sfFlags, dryRun };
}

class Deploy extends Command {
  static id = 'deploy';
  static summary = 'Deploy the full project (via deploy-all.ps1) or specific <folder>:<file> targets.';
  static description =
    'With no target arguments, runs deploy-all.ps1 for the full project. With one or more <folder>:<name> arguments (for example classes:ContactService or lwc:equipmentBooking), deploys only those files/components.';
  static strict = false;
  static examples = [
    '<%= config.bin %> deploy',
    '<%= config.bin %> deploy classes:ContactService',
    '<%= config.bin %> deploy lwc:equipmentBooking',
    '<%= config.bin %> deploy objects:Booking__c -o DemoSandbox',
    '<%= config.bin %> deploy -DryRun'
  ];

  async run() {
    const { targetSpecs, flagArgs } = splitTargetsAndFlags(this.argv);

    if (targetSpecs.length > 0) {
      const projectFile = findUpFile(process.cwd(), 'sfdx-project.json');
      if (!projectFile) {
        this.error(
          'No sfdx-project.json found in the current directory or parent directories. Run from inside a Salesforce DX project.',
          { exit: 1 }
        );
      }

      const sourceRoot = getDefaultSourceRoot(projectFile);
      let resolved;
      try {
        resolved = targetSpecs.map((spec) => resolveFolderTarget(sourceRoot, spec));
      } catch (err) {
        this.error(err.message, { exit: 1 });
      }

      const { sfFlags, dryRun } = mapTargetedDeployFlags(flagArgs);
      const targetArgs = buildTargetArgs(sourceRoot, resolved, sfFlags, {
        requireTestsForNonApex: false,
        warnMissingTest: true
      });
      const sfArgs = ['project', 'deploy', 'start', ...targetArgs, ...sfFlags];

      if (dryRun) {
        console.log('DRY RUN - command is printed, nothing is deployed:');
        console.log(`sf ${sfArgs.join(' ')}`);
        return;
      }

      const status = runSfSubcommand(sfArgs);
      if (status !== 0) {
        process.exitCode = status;
      }
      return;
    }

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
    psArgs.push('-File', deployScript, ...mapDeployAllArgs(flagArgs));

    const result = spawnSync(psExe, psArgs, {
      cwd: path.dirname(deployScript),
      stdio: 'inherit'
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
