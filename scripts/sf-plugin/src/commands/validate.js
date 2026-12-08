"use strict";

const {
  Command,
  buildTargetArgs,
  findRepoTestClasses,
  findUpFile,
  getDefaultSourceRoot,
  hasAnyFlag,
  mapOrgFlags,
  resolveFolderTarget,
  runSfSubcommand,
  splitTargetsAndFlags
} = require("../utils.js");

const SCOPE_FLAGS = [
  "-d",
  "--source-dir",
  "-m",
  "--metadata",
  "-x",
  "--manifest",
  "--metadata-dir"
];
const TEST_FLAGS = ["-l", "--test-level", "-t", "--tests"];

class Validate extends Command {
  static id = "validate";
  static summary =
    "Validate force-app/main/default or specific <folder>:<file> targets against the target org.";
  static description =
    'Runs "sf project deploy validate" scoped to force-app/main/default (or specific <folder>:<name> targets such as classes:ContactService or lwc:equipmentBooking) and only repo @isTest classes.';
  static strict = false;
  static examples = [
    "<%= config.bin %> validate",
    "<%= config.bin %> validate classes:ContactService",
    "<%= config.bin %> validate lwc:equipmentBooking",
    "<%= config.bin %> validate objects:Booking__c -o <prod-org-username>",
    "<%= config.bin %> validate -l RunSpecifiedTests -t ContactServiceTest"
  ];

  async run() {
    const projectFile = findUpFile(process.cwd(), "sfdx-project.json");
    if (!projectFile) {
      this.error(
        "No sfdx-project.json found in the current directory or parent directories. Run from inside a Salesforce DX project.",
        { exit: 1 }
      );
    }

    const { targetSpecs, flagArgs } = splitTargetsAndFlags(this.argv);
    const mappedFlags = mapOrgFlags(flagArgs);

    const sourceRoot = getDefaultSourceRoot(projectFile);
    const sfArgs = ["project", "deploy", "validate"];

    if (targetSpecs.length > 0) {
      let resolved;
      try {
        resolved = targetSpecs.map((spec) =>
          resolveFolderTarget(sourceRoot, spec)
        );
      } catch (err) {
        this.error(err.message, { exit: 1 });
      }

      const targetArgs = buildTargetArgs(sourceRoot, resolved, mappedFlags, {
        requireTestsForNonApex: true,
        warnMissingTest: false
      });
      sfArgs.push(...targetArgs, ...mappedFlags);
    } else {
      if (!hasAnyFlag(mappedFlags, SCOPE_FLAGS)) {
        sfArgs.push("--source-dir", sourceRoot);
      }

      if (!hasAnyFlag(mappedFlags, TEST_FLAGS)) {
        const testClasses = findRepoTestClasses(sourceRoot);
        if (testClasses.length > 0) {
          sfArgs.push("--test-level", "RunSpecifiedTests");
          for (const testName of testClasses) {
            sfArgs.push("--tests", testName);
          }
        }
      }

      sfArgs.push(...mappedFlags);
    }

    const status = runSfSubcommand(sfArgs);
    if (status !== 0) {
      process.exitCode = status;
    }
  }
}

module.exports = Validate;
