#!/usr/bin/env bash
# Validate (dry-run) Apex, check coverage, then offer to quick deploy.
# Everything is resolved at runtime: org, classes, tests, job ID.
# Usage: bash scripts/validate-and-deploy.sh [orgAlias]   (org is optional)

MIN_COVERAGE="${MIN_COVERAGE:-75}"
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

# 2. Changed Apex classes (vs upstream + untracked); fall back to all classes
mapfile -t CHANGED < <( { git diff --name-only "@{upstream}" -- "$CLASSES_DIR" 2>/dev/null; \
                          git ls-files --others --exclude-standard -- "$CLASSES_DIR"; } \
                        | grep '\.cls$' | sort -u )
EXISTING=()
for f in "${CHANGED[@]}"; do [ -f "$f" ] && EXISTING+=("$f"); done
if [ ${#EXISTING[@]} -eq 0 ]; then
  echo "No changed Apex classes detected; using all classes in $CLASSES_DIR"
  mapfile -t EXISTING < <(find "$CLASSES_DIR" -name '*.cls')
fi

# 3. Test classes (anything containing @isTest)
mapfile -t TEST_FILES < <(grep -rliE '@isTest' "$CLASSES_DIR" --include='*.cls')
if [ ${#TEST_FILES[@]} -eq 0 ]; then
  echo "No test classes (@isTest) found in $CLASSES_DIR"
  exit 1
fi

# 4. Build: --metadata ApexClass:Name ... --tests TestName ...
mapfile -t ALL_FILES < <(printf '%s\n' "${EXISTING[@]}" "${TEST_FILES[@]}" | sort -u)
ARGS=()
for f in "${ALL_FILES[@]}"; do ARGS+=(--metadata "ApexClass:$(basename "$f" .cls)"); done
for t in "${TEST_FILES[@]}"; do ARGS+=(--tests "$(basename "$t" .cls)"); done

echo "Org:     $ORG"
echo "Deploy:  $(printf '%s ' "${ALL_FILES[@]##*/}")"
echo "Tests:   $(printf '%s ' "${TEST_FILES[@]##*/}")"
echo ""
echo "Running: sf project deploy start --dry-run ${ARGS[*]} --test-level RunSpecifiedTests --target-org $ORG --verbose"
echo "Validating, please wait ..."
sf project deploy start --dry-run "${ARGS[@]}" \
  --test-level RunSpecifiedTests \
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
echo "Status: $STATUS | Overall coverage: $PCT% (required: $MIN_COVERAGE%)"

if [ "$STATUS" != "Succeeded" ]; then
  echo "Validation failed. Details are in $OUT"
  exit 1
fi

if awk "BEGIN { exit !($PCT >= $MIN_COVERAGE) }"; then
  read -r -p "Coverage is OK. Deploy to $ORG now? (y/N) " ANSWER < /dev/tty
  if [[ "$ANSWER" =~ ^[Yy]$ ]]; then
    sf project deploy quick --job-id "$JOBID" --target-org "$ORG"
  else
    echo "Deployment skipped. Deploy later (within 10 days) with:"
    echo "  sf project deploy quick --job-id $JOBID --target-org $ORG"
  fi
else
  echo "Coverage is below $MIN_COVERAGE%. Add or improve tests, then run again."
  exit 1
fi