"use strict";

const path = require("node:path");
const {
  Command,
  findMatchingTestClass,
  findRepoTestClasses,
  findUpFile,
  getDefaultSourceRoot,
  hasAnyFlag,
  mapOrgFlags,
  resolveFolderTarget,
  resolveSandboxOrg,
  runSfSubcommand,
  splitTargetsAndFlags
} = require("../utils.js");

const ORG_FLAGS = ["-o", "--target-org"];
const TEST_SPEC_FLAGS = [
  "-n",
  "--class-names",
  "-t",
  "--tests",
  "-s",
  "--suite-names",
  "-l",
  "--test-level"
];
const FORMAT_FLAGS = ["-r", "--result-format", "--json"];
const WAIT_FLAGS = ["-w", "--wait", "-y", "--synchronous"];
const COVERAGE_FLAGS = ["-c", "--code-coverage"];
const DETAILED_COVERAGE_FLAGS = ["-v", "--detailed-coverage"];

function isHumanFormat(args) {
  if (args.includes("--json") || args.includes("--concise")) {
    return false;
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-r" || arg === "--result-format") {
      const fmt = args[i + 1];
      return !fmt || fmt.toLowerCase() === "human";
    }
    if (arg.startsWith("--result-format=")) {
      return arg.slice("--result-format=".length).toLowerCase() === "human";
    }
  }
  return true;
}

class Testing extends Command {
  static id = "testing";
  static summary = "Run Apex test classes on the Sandbox org.";
  static description =
    'Runs "sf apex run test" on the Sandbox org (username from SF_SANDBOX_ORG / .env / git config sf.sandbox-org) for the specified classes:<TestClassName> target(s), or all @isTest classes in force-app/main/default/classes when omitted.';
  static strict = false;
  static examples = [
    "<%= config.bin %> testing classes:ContactServiceTest",
    "<%= config.bin %> testing classes:ContactServiceTest classes:AccountServiceTest",
    "<%= config.bin %> testing classes:ContactServiceTest.testGetContactsByAccount",
    "<%= config.bin %> testing classes:ContactServiceTest -c",
    "<%= config.bin %> testing"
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
    const repoRoot = path.dirname(projectFile);
    const repoTestClasses = findRepoTestClasses(sourceRoot);

    const classTests = [];
    const methodTests = [];

    if (targetSpecs.length > 0) {
      for (const spec of targetSpecs) {
        const colonIdx = spec.indexOf(":");
        const folderPart = spec.slice(0, colonIdx).trim();
        const itemPart = spec.slice(colonIdx + 1).trim();

        // Support `classes:TestClass.methodName` (while still supporting `classes:TestClass.cls`).
        let classSpec = spec;
        let methodName = null;
        if (!/\.cls$/i.test(itemPart) && itemPart.includes(".")) {
          const dotIdx = itemPart.indexOf(".");
          const clsName = itemPart.slice(0, dotIdx).trim();
          methodName = itemPart.slice(dotIdx + 1).trim();
          classSpec = `${folderPart}:${clsName}`;
        }

        let resolved;
        try {
          resolved = resolveFolderTarget(sourceRoot, classSpec);
        } catch (err) {
          this.error(err.message, { exit: 1 });
        }

        if (resolved.folderName.toLowerCase() !== "classes") {
          this.error(
            `'sf testing' runs Apex test classes in 'classes', but '${spec}' resolved to folder '${resolved.folderName}'.`,
            { exit: 1 }
          );
        }

        if (methodName) {
          if (!resolved.isTestClass) {
            this.error(`'${resolved.componentName}' is not marked @isTest.`, {
              exit: 1
            });
          }
          methodTests.push(`${resolved.componentName}.${methodName}`);
        } else if (resolved.isTestClass) {
          if (!classTests.includes(resolved.componentName)) {
            classTests.push(resolved.componentName);
          }
        } else {
          const matched = findMatchingTestClass(
            resolved.componentName,
            repoTestClasses
          );
          if (!matched) {
            this.error(
              `No @isTest class found for '${resolved.componentName}'.`,
              { exit: 1 }
            );
          }
          if (!classTests.includes(matched)) {
            classTests.push(matched);
          }
        }
      }
    } else if (!hasAnyFlag(mappedFlags, TEST_SPEC_FLAGS)) {
      if (repoTestClasses.length === 0) {
        this.error(
          `No @isTest classes found in '${path.join(sourceRoot, "classes")}'.`,
          { exit: 1 }
        );
      }
      classTests.push(...repoTestClasses);
    }

    const sfArgs = ["apex", "run", "test"];

    if (methodTests.length > 0) {
      for (const t of [...classTests, ...methodTests]) {
        sfArgs.push("--tests", t);
      }
    } else if (classTests.length > 0) {
      for (const c of classTests) {
        sfArgs.push("--class-names", c);
      }
    }

    if (!hasAnyFlag(mappedFlags, FORMAT_FLAGS)) {
      sfArgs.push("--result-format", "human");
    }
    if (!hasAnyFlag(mappedFlags, COVERAGE_FLAGS)) {
      sfArgs.push("--code-coverage");
    }
    if (
      isHumanFormat(mappedFlags) &&
      !hasAnyFlag(mappedFlags, DETAILED_COVERAGE_FLAGS)
    ) {
      sfArgs.push("--detailed-coverage");
    }
    if (!hasAnyFlag(mappedFlags, WAIT_FLAGS)) {
      sfArgs.push("--wait", "10");
    }
    if (!hasAnyFlag(mappedFlags, ORG_FLAGS)) {
      sfArgs.push("--target-org", resolveSandboxOrg(repoRoot));
    }

    sfArgs.push(...mappedFlags);

    const status = runSfSubcommand(sfArgs);
    if (status !== 0) {
      process.exitCode = status;
    }
  }
}

module.exports = Testing;
