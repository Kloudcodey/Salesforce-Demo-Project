'use strict';

const { checkSandboxBranchCommitAndPush } = require('../utils.js');

const DEPLOY_COMMAND_IDS = new Set(['deploy', 'project:deploy:start', 'project:deploy:quick']);

module.exports = async function prerun({ Command, argv }) {
  if (!Command || !DEPLOY_COMMAND_IDS.has(Command.id)) {
    return;
  }

  const args = Array.isArray(argv) ? argv : [];
  if (args.includes('--help') || args.includes('-h')) {
    return;
  }
  if (
    (Command.id === 'deploy' || Command.id === 'project:deploy:start') &&
    (args.includes('--dry-run') || args.includes('-DryRun'))
  ) {
    return;
  }

  const validationError = checkSandboxBranchCommitAndPush(process.cwd());
  if (validationError) {
    this.error(validationError, { exit: 1 });
  }
};
