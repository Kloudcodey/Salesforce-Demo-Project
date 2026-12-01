#!/usr/bin/env bash
# Validate (dry-run) changed metadata, check Apex coverage, then offer to quick deploy.
# Everything is resolved at runtime: org, changed files, tests, job ID.
# Usage: bash scripts/validate-and-deploy.sh [orgAlias]   (org is optional)

MIN_COVERAGE="${MIN_COVERAGE:-75}"
SRC_DIR="force-app"
CLASSES_DIR="force-app/main/default/classes"
OUT=".sf-validate.json"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is required to parse the validation result."
  exit 1
fi

# 1. Target org: argument > default target-org from sf config
ORG="${1:-}"
if [ -z "$ORG" ]; then
  ORG=$(sf config get target-org --json 2>/dev/null | node -e '
let s = "";
process.stdin.on("data", d => s += d).on("end", () => {
  try { const r = JSON.parse(s).result; console.log((r && r[0] && r[0].value) || ""); }
  catch (e) { console.log(""); }
});')
fi
if [ -z "$ORG" ]; then
  echo "No target org found. Pass one, or run: sf config set target-org <alias>"
  exit 1
fi

# 2. Changed files under force-app (vs upstream + untracked), deleted files excluded.
#    Files directly inside lwc/ or aura/ (jsconfig.json, .eslintrc.json) are not components.
mapfile -t CHANGED < <( { git diff --name-only --diff-filter=ACMR "@{upstream}" -- "$SRC_DIR" 2>/dev/null; \
                          git ls-files --others --exclude-standard -- "$SRC_DIR"; } \
                        | grep -vE '/(lwc|aura)/[^/]+$' | sort -u )

# 3. Map each file to what gets deployed: LWC/Aura -> whole bundle folder, others -> the file
PATHS=()
for f in "${CHANGED[@]}"; do
  [ -z "$f" ] && continue
  if [[ "$f" =~ ^(.*/(lwc|aura)/[^/]+)/ ]]; then
    PATHS+=("${BASH_REMATCH[1]}")
  elif [ -f "$f" ]; then
    PATHS+=("$f")
  fi
done

if [ ${#PATHS[@]} -eq 0 ]; then
  echo "No changed metadata detected; using all of $SRC_DIR"
  PATHS=("$SRC_DIR")
fi

# 4. Test classes (anything containing @isTest) - always included and run
mapfile -t TEST_FILES < <(grep -rliE '@isTest' "$CLASSES_DIR" --include='*.cls' 2>/dev/null)

mapfile -t ALL_PATHS < <(printf '%s\n' "${PATHS[@]}" "${TEST_FILES[@]}" | grep -v '^$' | sort -u)

# Does this deployment contain Apex?
HAS_APEX=0
for p in "${ALL_PATHS[@]}"; do
  if [[ "$p" == "$SRC_DIR" || "$p" == *"/classes/"* || "$p" == *"/triggers/"* ]]; then HAS_APEX=1; fi
done

ARGS=()
for p in "${ALL_PATHS[@]}"; do ARGS+=(--source-dir "$p"); done

if [ "$HAS_APEX" -eq 1 ]; then
  if [ ${#TEST_FILES[@]} -eq 0 ]; then
    echo "Apex is being deployed but no test classes (@isTest) were found in $CLASSES_DIR"
    exit 1
  fi
  TEST_ARGS=(--test-level RunSpecifiedTests)
  for t in "${TEST_FILES[@]}"; do TEST_ARGS+=(--tests "$(basename "$t" .cls)"); done
else
  TEST_ARGS=(--test-level NoTestRun)
fi

echo "Org:     $ORG"
echo "Deploy:"
printf '  %s\n' "${ALL_PATHS[@]}"
if [ "$HAS_APEX" -eq 1 ]; then
  echo "Tests:   $(printf '%s ' "${TEST_FILES[@]##*/}")"
else
  echo "Tests:   none (no Apex in this deployment)"
fi
echo ""
echo "Validating, please wait ..."
sf project deploy start --dry-run "${ARGS[@]}" "${TEST_ARGS[@]}" \
  --target-org "$ORG" --verbose --json > "$OUT"

echo ""
echo "Coverage per class:"
RESULT=$(node -e '
const fs = require("fs");
let j;
try { j = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); }
catch (e) { console.error("Could not read sf output"); console.log("Error - 0"); process.exit(0); }
const arr = x => x ? (Array.isArray(x) ? x : [x]) : [];
const r = j.result || {};
const d = r.details || {};
const rt = d.runTestResult || {};
const cov = arr(rt.codeCoverage);
let total = 0, uncovered = 0;
cov.forEach(c => {
  const n = +c.numLocations, nc = +c.numLocationsNotCovered;
  total += n; uncovered += nc;
  console.error("  " + c.name + ": " + (n ? ((n - nc) / n * 100).toFixed(1) : "0.0") + "%");
});
if (!cov.length) console.error("  (no coverage data returned)");
const cf = arr(d.componentFailures), tf = arr(rt.failures);
if (cf.length || tf.length || (!r.status && j.message)) console.error("\nProblems:");
cf.forEach(f => console.error("  [deploy] " + f.fullName + ": " + f.problem));
tf.forEach(f => console.error("  [test]   " + f.name + "." + f.methodName + ": " + f.message));
if (!r.status && j.message) console.error("  " + j.message);
const pct = total ? ((total - uncovered) / total * 100).toFixed(2) : "0";
console.log((r.status || "Failed") + " " + (r.id || "-") + " " + pct);
' "$OUT")

# 5. Job ID and coverage come from the dry-run result
read -r STATUS JOBID PCT <<< "$RESULT"
echo ""

if [ "$STATUS" != "Succeeded" ]; then
  echo "Status: $STATUS"
  echo "Validation failed. Details are in $OUT"
  exit 1
fi

if [ "$HAS_APEX" -eq 1 ]; then
  echo "Status: $STATUS | Overall coverage: $PCT% (required: $MIN_COVERAGE%)"
  if ! awk "BEGIN { exit !($PCT >= $MIN_COVERAGE) }"; then
    echo "Coverage is below $MIN_COVERAGE%. Add or improve tests, then run again."
    exit 1
  fi
else
  echo "Status: $STATUS | No Apex in this deployment, coverage check skipped"
fi

read -r -p "Validation OK. Deploy to $ORG now? (y/N) " ANSWER < /dev/tty
if [[ "$ANSWER" =~ ^[Yy]$ ]]; then
  if sf project deploy quick --job-id "$JOBID" --target-org "$ORG"; then
    echo "Quick deploy succeeded."
  else
    echo "Quick deploy failed. Push cancelled."
    exit 1
  fi
else
  echo "Deployment skipped. Deploy later (within 10 days) with:"
  echo "  sf project deploy quick --job-id $JOBID --target-org $ORG"
fi
exit 0
