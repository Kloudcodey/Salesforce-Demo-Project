'use strict';

const { Command, findRepoTestClasses, findUpFile, getDefaultSourceRoot, runSfSubcommand } = require('../utils.js');

const SCOPE_FLAGS = ['-d', '--source-dir', '-m', '--metadata', '-x', '--manifest', '--metadata-dir'];
const TEST_FLAGS = ['-l', '--test-level', '-t', '--tests'];

function hasAnyFlag(args, flags) {
  return args.some((arg) => flags.some((flag) => arg === flag || arg.startsWith(`${flag}=`)));
}

class Validate extends Command {
  static id = 'validate';
  static summary = 'Validate force-app/main/default against the target org using only repo Apex tests.';
  static description =
    'Runs "sf project deploy validate" scoped to the project source folder (force-app/main/default) and its @isTest classes (RunSpecifiedTests), forwarding all flags.';
  static strict = false;
  static examples = [
    '<%= config.bin %> validate',
    '<%= config.bin %> validate -o DemoProduction',
    '<%= config.bin %> validate -l RunSpecifiedTests -t ContactServiceTest',
    '<%= config.bin %> validate -m ApexClass:ContactService'
  ];

  async run() {
    const projectFile = findUpFile(process.cwd(), 'sfdx-project.json');
    if (!projectFile) {
      this.error(
        'No sfdx-project.json found in the current directory or parent directories. Run from inside a Salesforce DX project.',
        { exit: 1 }
      );
    }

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

    const sourceRoot = getDefaultSourceRoot(projectFile);
    const sfArgs = ['project', 'deploy', 'validate'];

    if (!hasAnyFlag(this.argv, SCOPE_FLAGS)) {
      sfArgs.push('--source-dir', sourceRoot);
    }

    if (!hasAnyFlag(this.argv, TEST_FLAGS)) {
      const testClasses = findRepoTestClasses(sourceRoot);
      if (testClasses.length > 0) {
        sfArgs.push('--test-level', 'RunSpecifiedTests');
        for (const testName of testClasses) {
          sfArgs.push('--tests', testName);
        }
      }
    }

    sfArgs.push(...mappedArgs);

    const status = runSfSubcommand(sfArgs);
    if (status !== 0) {
      process.exitCode = status;
    }
  }
}

module.exports = Validate;
