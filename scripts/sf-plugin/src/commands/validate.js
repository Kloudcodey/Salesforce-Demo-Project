"use strict";

const {
  Command,
  buildTargetArgs,
  findRepoTestClasses,
  findUpFile,
  getSourceRoots,
  hasAnyFlag,
  mapOrgFlags,
  resolveFolderTargetAcrossRoots,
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
    "Validate configured package directories or specific <folder>:<file> targets against the target org.";
  static description =
    'Runs "sf project deploy validate" scoped to configured package directories (or specific <folder>:<name> targets such as classes:MyService or lwc:myComponent) and repo @isTest classes.';
  static strict = false;
  static examples = [
    "<%= config.bin %> validate",
    "<%= config.bin %> validate classes:MyService",
    "<%= config.bin %> validate lwc:myComponent",
    "<%= config.bin %> validate objects:MyObject__c -o <prod-org-username>",
    "<%= config.bin %> validate -l RunSpecifiedTests -t MyServiceTest"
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

    const sourceRoots = getSourceRoots(projectFile);
    const sfArgs = ["project", "deploy", "validate"];

    if (targetSpecs.length > 0) {
      let resolved;
      try {
        resolved = targetSpecs.map((spec) =>
          resolveFolderTargetAcrossRoots(sourceRoots, spec)
        );
      } catch (err) {
        this.error(err.message, { exit: 1 });
      }

      const targetArgs = buildTargetArgs(sourceRoots, resolved, mappedFlags, {
        requireTestsForNonApex: true,
        warnMissingTest: false
      });
      sfArgs.push(...targetArgs, ...mappedFlags);
    } else {
      if (!hasAnyFlag(mappedFlags, SCOPE_FLAGS)) {
        for (const root of sourceRoots) {
          sfArgs.push("--source-dir", root);
        }
      }

      if (!hasAnyFlag(mappedFlags, TEST_FLAGS)) {
        const testClasses = findRepoTestClasses(sourceRoots);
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
