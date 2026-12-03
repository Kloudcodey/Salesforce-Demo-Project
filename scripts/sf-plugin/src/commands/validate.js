'use strict';

const { Command, findUpFile, getDefaultPackageDir, runSfSubcommand } = require('../utils.js');

const SCOPE_FLAGS = ['-d', '--source-dir', '-m', '--metadata', '-x', '--manifest', '--metadata-dir'];

class Validate extends Command {
  static id = 'validate';
  static summary = 'Validate the full Salesforce DX project against the target org without deploying.';
  static description =
    'Runs "sf project deploy validate" for the default package directory in sfdx-project.json (force-app), forwarding all flags.';
  static strict = false;
  static examples = [
    '<%= config.bin %> validate',
    '<%= config.bin %> validate -o DemoProduction',
    '<%= config.bin %> validate -l RunSpecifiedTests -t ContactServiceTest',
    '<%= config.bin %> validate -m ApexClass:ContactService',
  ];

  async run() {
    const projectFile = findUpFile(process.cwd(), 'sfdx-project.json');
    if (!projectFile) {
      this.error(
        'No sfdx-project.json found in the current directory or parent directories. Run from inside a Salesforce DX project.',
        { exit: 1 }
      );
    }

    const hasExplicitScope = this.argv.some((arg) =>
      SCOPE_FLAGS.some((flag) => arg === flag || arg.startsWith(`${flag}=`))
    );

    const mappedArgs = [];
    for (let i = 0; i < this.argv.length; i++) {
      const arg = this.argv[i];
      if (arg === '-Username') {
        mappedArgs.push('--target-org');
        if (i + 1 < this.argv.length) {
          mappedArgs.push(this.argv[++i]);
        }
      } else if (arg.startsWith('-Username:')) {
        mappedArgs.push('--target-org', arg.slice('-Username:'.length));
      } else {
        mappedArgs.push(arg);
      }
    }

    const sfArgs = ['project', 'deploy', 'validate'];
    if (!hasExplicitScope) {
      sfArgs.push('--source-dir', getDefaultPackageDir(projectFile));
    }
    sfArgs.push(...mappedArgs);

    const status = runSfSubcommand(sfArgs);
    if (status !== 0) {
      process.exitCode = status;
    }
  }
}

module.exports = Validate;
