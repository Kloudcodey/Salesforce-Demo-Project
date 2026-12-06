"use strict";

const fs = require("node:fs");

/**
 * Normalize a field that Salesforce Metadata API may return as an object, array, or undefined.
 * @param {unknown} value
 * @returns {Array<Record<string, unknown>>}
 */
function toArray(value) {
  if (!value) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}

/**
 * Parse CLI arguments: --file <path> [--title <label>] [--quiet]
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const opts = { file: "", title: "Salesforce Deployment", quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--file" && i + 1 < argv.length) {
      opts.file = argv[++i];
    } else if (arg === "--title" && i + 1 < argv.length) {
      opts.title = argv[++i];
    } else if (arg === "--quiet") {
      opts.quiet = true;
    }
  }
  return opts;
}

function parseSfJson(raw) {
  const trimmed = (raw || "").trim();
  if (!trimmed) {
    throw new Error("Salesforce CLI produced empty output.");
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error(
      `Unable to parse Salesforce CLI JSON output:\n${trimmed.slice(0, 500)}`
    );
  }
}

function writeGithubOutputs(outputs) {
  const outPath = process.env.GITHUB_OUTPUT;
  if (!outPath) {
    return;
  }
  const lines = Object.entries(outputs).map(([k, v]) => {
    const clean = String(v ?? "")
      .replace(/[\r\n]+/g, " ")
      .trim();
    return `${k}=${clean}`;
  });
  fs.appendFileSync(outPath, `${lines.join("\n")}\n`, "utf8");
}

function writeStepSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) {
    return;
  }
  fs.appendFileSync(summaryPath, `${markdown}\n`, "utf8");
}

function renderBar(pct, width = 20) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const filled = Math.round((clamped / 100) * width);
  return `[${"█".repeat(filled)}${"░".repeat(width - filled)}]`;
}

function extractClassCoverage(summary) {
  if (!summary || typeof summary !== "object") {
    return [];
  }
  const rows = [];
  for (const [key, val] of Object.entries(summary)) {
    if (key === "total" || !val || typeof val !== "object") {
      continue;
    }
    const lines = val.lines && typeof val.lines === "object" ? val.lines : {};
    const total = Number(lines.total ?? 0);
    const covered = Number(lines.covered ?? 0);
    const pct =
      typeof lines.pct === "number"
        ? lines.pct
        : total > 0
          ? Math.round((covered / total) * 100)
          : 0;
    const cleanName = key.replace(/^no-map[\\/]/i, "");
    rows.push({ name: cleanName, pct, covered, total });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

function mergeCoverageRows(existingMap, rows) {
  for (const r of rows) {
    const prev = existingMap.get(r.name);
    if (!prev || r.pct > prev.pct || r.covered > prev.covered) {
      existingMap.set(r.name, r);
    }
  }
}

function printCoverageSection(classCoverage) {
  if (!classCoverage || classCoverage.length === 0) {
    return;
  }
  console.log("\n=== Code Coverage ===");
  const maxLen = Math.max(...classCoverage.map((c) => c.name.length), 18);
  for (const c of classCoverage) {
    const pctStr = `${String(Math.round(c.pct)).padStart(3)}%`;
    console.log(
      `  ${c.name.padEnd(maxLen)}  ${renderBar(c.pct)} ${pctStr} (${c.covered}/${c.total} lines)`
    );
  }
  console.log("=== End Code Coverage ===");
}

function handleMultiStageReport(payload, title, quiet) {
  const stages = Array.isArray(payload.stages) ? payload.stages : [];
  const allSucceeded =
    payload.status === 0 && stages.every((s) => Boolean(s.success));
  const lastWithId = [...stages].reverse().find((s) => s.deployId);
  const lastDeployId = lastWithId ? String(lastWithId.deployId) : "";

  const covMap = new Map();
  let totalComps = 0;
  let totalCompErrors = 0;
  let totalTests = 0;
  let totalTestErrors = 0;

  const summaryStageRows = [];
  for (const st of stages) {
    const rep = st.report && st.report.result ? st.report.result : {};
    const runTest =
      rep.details && rep.details.runTestResult ? rep.details.runTestResult : {};
    const compDeployed = rep.numberComponentsDeployed ?? 0;
    const compTotal = rep.numberComponentsTotal ?? 0;
    const compErrors = rep.numberComponentErrors ?? 0;
    const testsDone = rep.numberTestsCompleted ?? runTest.numTestsRun ?? 0;
    const testsAll = rep.numberTestsTotal ?? runTest.numTestsRun ?? 0;
    const testErr = rep.numberTestErrors ?? runTest.numFailures ?? 0;

    totalComps += Number(compDeployed) || 0;
    totalCompErrors += Number(compErrors) || 0;
    totalTests += Number(testsDone) || 0;
    totalTestErrors += Number(testErr) || 0;

    if (st.report && st.report._coverageSummary) {
      mergeCoverageRows(
        covMap,
        extractClassCoverage(st.report._coverageSummary)
      );
    }

    const idCell = st.deployId
      ? rep.deployUrl
        ? `[\`${st.deployId}\`](${rep.deployUrl})`
        : `\`${st.deployId}\``
      : "N/A";
    summaryStageRows.push(
      `| ${st.stage}. ${st.name} | ${st.success ? "Succeeded" : "Failed"} | ${idCell} | ${compDeployed}/${compTotal} | ${testsDone}/${testsAll} |`
    );
  }

  const classCoverage = Array.from(covMap.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  );

  writeGithubOutputs({
    job_id: lastDeployId,
    status: allSucceeded ? "Succeeded" : "Failed",
    success: String(allSucceeded),
    error_message: ""
  });

  printCoverageSection(classCoverage);

  if (!quiet) {
    console.log(`=== ${title} ===`);
    console.log(`Status     : ${allSucceeded ? "Succeeded" : "Failed"}`);
    console.log(`Stages     : ${stages.length}`);
    console.log(`Components : ${totalComps} (errors: ${totalCompErrors})`);
    console.log(`Apex Tests : ${totalTests} (failures: ${totalTestErrors})`);
  }

  const md = [
    `## ${title}`,
    "",
    "| Stage | Result | Deploy ID | Components | Apex Tests |",
    "| --- | --- | --- | --- | --- |",
    ...summaryStageRows
  ];
  if (classCoverage.length > 0) {
    md.push(
      "",
      "### Apex Code Coverage",
      "",
      "| Class | Coverage | Lines |",
      "| --- | --- | --- |",
      ...classCoverage.map(
        (c) => `| \`${c.name}\` | ${c.pct}% | ${c.covered}/${c.total} |`
      )
    );
  }
  writeStepSummary(md.join("\n"));

  if (!allSucceeded) {
    process.exit(1);
  }
}

function main() {
  const { file, title, quiet } = parseArgs(process.argv.slice(2));
  if (!file || !fs.existsSync(file)) {
    console.error(`Result file not found: ${file}`);
    process.exit(1);
  }

  const raw = fs.readFileSync(file, "utf8");
  let payload;
  try {
    payload = parseSfJson(raw);
  } catch (err) {
    console.error(err.message);
    writeStepSummary(`## ${title}\n\n- **Status:** Failed to parse CLI output`);
    process.exit(1);
  }

  if (payload && payload.multiStage === true) {
    handleMultiStageReport(payload, title, quiet);
    return;
  }

  const topStatus = typeof payload.status === "number" ? payload.status : 1;
  const result =
    payload.result && typeof payload.result === "object" ? payload.result : {};
  const details =
    result.details && typeof result.details === "object" ? result.details : {};
  const runTest =
    details.runTestResult && typeof details.runTestResult === "object"
      ? details.runTestResult
      : {};

  const jobId = String(result.id || "");
  const deployStatus = String(
    result.status || (topStatus === 0 ? "Succeeded" : "Failed")
  );
  const succeeded =
    topStatus === 0 &&
    (result.success === undefined ? true : Boolean(result.success));

  const compDeployed = result.numberComponentsDeployed ?? 0;
  const compTotal = result.numberComponentsTotal ?? 0;
  const compErrors = result.numberComponentErrors ?? 0;
  const testsCompleted =
    result.numberTestsCompleted ?? runTest.numTestsRun ?? 0;
  const testsTotal = result.numberTestsTotal ?? runTest.numTestsRun ?? 0;
  const testErrors = result.numberTestErrors ?? runTest.numFailures ?? 0;
  const deployUrl = result.deployUrl ? String(result.deployUrl) : "";
  const cliMessage = payload.message ? String(payload.message) : "";
  const classCoverage = extractClassCoverage(payload._coverageSummary);

  writeGithubOutputs({
    job_id: jobId,
    status: deployStatus,
    success: String(succeeded),
    error_message: cliMessage
  });

  printCoverageSection(classCoverage);

  if (!quiet) {
    console.log(`=== ${title} ===`);
    console.log(`Status     : ${deployStatus} (success=${succeeded})`);
    if (jobId) {
      console.log(`Deploy ID  : ${jobId}`);
    }
    console.log(
      `Components : ${compDeployed}/${compTotal} (errors: ${compErrors})`
    );
    console.log(
      `Apex Tests : ${testsCompleted}/${testsTotal} (failures: ${testErrors})`
    );
    if (deployUrl) {
      console.log(`Deploy URL : ${deployUrl}`);
    }
    if (cliMessage && !succeeded) {
      console.error(`Error      : ${cliMessage}`);
    }

    const componentFailures = toArray(details.componentFailures);
    if (componentFailures.length > 0) {
      console.error("\nComponent Failures:");
      for (const f of componentFailures) {
        const loc = f.lineNumber
          ? ` (line ${f.lineNumber}, col ${f.columnNumber || 0})`
          : "";
        console.error(
          `  - [${f.componentType || "Metadata"}] ${f.fullName || f.fileName || "Unknown"}${loc}: ${f.problem}`
        );
      }
    }

    const testFailures = toArray(runTest.failures);
    if (testFailures.length > 0) {
      console.error("\nApex Test Failures:");
      for (const t of testFailures) {
        console.error(`  - ${t.name}.${t.methodName}: ${t.message}`);
        if (t.stackTrace) {
          console.error(`    ${t.stackTrace}`);
        }
      }
    }

    const coverageWarnings = toArray(runTest.codeCoverageWarnings);
    if (coverageWarnings.length > 0) {
      console.warn("\nCode Coverage Warnings:");
      for (const w of coverageWarnings) {
        console.warn(`  - ${w.name || "Org"}: ${w.message}`);
      }
    }
  }

  const summaryRows = [
    `## ${title}`,
    "",
    `| Metric | Value |`,
    `| --- | --- |`,
    `| **Result** | ${succeeded ? "Succeeded" : "Failed"} (${deployStatus}) |`,
    `| **Deploy ID** | ${jobId ? `\`${jobId}\`` : "N/A"} |`,
    `| **Components** | ${compDeployed} / ${compTotal} (Errors: ${compErrors}) |`,
    `| **Apex Tests** | ${testsCompleted} / ${testsTotal} (Failures: ${testErrors}) |`
  ];
  if (deployUrl) {
    summaryRows.push(
      `| **Salesforce Deploy Status** | [Open in Salesforce](${deployUrl}) |`
    );
  }
  if (classCoverage.length > 0) {
    summaryRows.push(
      "",
      "### Apex Code Coverage",
      "",
      "| Class | Coverage | Lines |",
      "| --- | --- | --- |",
      ...classCoverage.map(
        (c) => `| \`${c.name}\` | ${c.pct}% | ${c.covered}/${c.total} |`
      )
    );
  }
  if (cliMessage && !succeeded) {
    summaryRows.push("", `> **Error:** ${cliMessage}`);
  }

  writeStepSummary(summaryRows.join("\n"));

  if (!succeeded) {
    process.exit(1);
  }
}

main();
