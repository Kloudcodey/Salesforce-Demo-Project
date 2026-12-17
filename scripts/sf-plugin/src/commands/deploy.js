"use strict";

const {
  Command,
  buildTargetArgs,
  findUpFile,
  getSourceRoots,
  hasAnyFlag,
  resolveFolderTargetAcrossRoots,
  runSfSubcommand,
  splitTargetsAndFlags
} = require("../utils.js");

/**
 * Map plugin-specific flags to `sf project deploy start` flags.
 * @param {string[]} args
 * @returns {{ sfFlags: string[], dryRun: boolean }}
 */
function mapDeployFlags(args) {
  const sfFlags = [];
  let dryRun = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-DryRun" || arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "-StopOnError" || arg === "--stop-on-error") {
      // A single Salesforce CLI deployment already stops when it fails.
    } else if (arg === "-Username" || arg === "--username" || arg === "-u") {
      sfFlags.push("--target-org");
      if (i + 1 < args.length) {
        sfFlags.push(args[++i]);
      }
    } else if (arg.startsWith("-Username:")) {
      sfFlags.push("--target-org", arg.slice("-Username:".length));
    } else if (arg.startsWith("--username=")) {
      sfFlags.push("--target-org", arg.slice("--username=".length));
    } else {
      sfFlags.push(arg);
    }
  }
  return { sfFlags, dryRun };
}

class Deploy extends Command {
  static id = "deploy";
  static summary =
    "Deploy the full project or specific <folder>:<file> targets.";
  static description =
    "With no target arguments, deploys all configured package directories. With one or more <folder>:<name> arguments (for example classes:MyService or lwc:myComponent), deploys only those files/components.";
  static strict = false;
  static examples = [
    "<%= config.bin %> deploy",
    "<%= config.bin %> deploy classes:MyService",
    "<%= config.bin %> deploy lwc:myComponent",
    "<%= config.bin %> deploy objects:MyObject__c -o <sandbox-org-username>",
    "<%= config.bin %> deploy -DryRun"
  ];

  async run() {
    const { targetSpecs, flagArgs } = splitTargetsAndFlags(this.argv);
    const projectFile = findUpFile(process.cwd(), "sfdx-project.json");
    if (!projectFile) {
      this.error(
        "No sfdx-project.json found in the current directory or parent directories. Run from inside a Salesforce DX project.",
        { exit: 1 }
      );
    }

    const sourceRoots = getSourceRoots(projectFile);
    const { sfFlags, dryRun } = mapDeployFlags(flagArgs);
    const sfArgs = ["project", "deploy", "start"];
    if (targetSpecs.length > 0) {
      let resolved;
      try {
        resolved = targetSpecs.map((spec) =>
          resolveFolderTargetAcrossRoots(sourceRoots, spec)
        );
      } catch (err) {
        this.error(err.message, { exit: 1 });
      }

      const targetArgs = buildTargetArgs(sourceRoots, resolved, sfFlags, {
        requireTestsForNonApex: false,
        warnMissingTest: true
      });
      sfArgs.push(...targetArgs);
    } else if (
      !hasAnyFlag(sfFlags, [
        "-d",
        "--source-dir",
        "-m",
        "--metadata",
        "-x",
        "--manifest",
        "--metadata-dir"
      ])
    ) {
      for (const root of sourceRoots) {
        sfArgs.push("--source-dir", root);
      }
    }

    sfArgs.push(...sfFlags);
    if (dryRun) {
      console.log("DRY RUN - command is printed, nothing is deployed:");
      console.log(`sf ${sfArgs.join(" ")}`);
      return;
    }

    const status = runSfSubcommand(sfArgs);
    if (status !== 0) {
      process.exitCode = status;
    }
  }
}

module.exports = Deploy;
