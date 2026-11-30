<#
.SYNOPSIS
  Deploys a Salesforce DX project in a fixed order:
    1. Objects (one by one)
    2. Apex classes + their test classes (and triggers)
    3. LWC, Visualforce pages/components, Aura components
    4. Page layouts
    5. Lightning pages (FlexiPages)
    6. Everything else (labels, tabs, flows, permission sets, profiles, ...)

.EXAMPLE
  .\deploy-all.ps1
  .\deploy-all.ps1 -Username "tauheed.ansari_ctvxbo4s9upoqn@kloudcodey.com.demobox"
  .\deploy-all.ps1 -DryRun        # only prints the commands
  .\deploy-all.ps1 -StopOnError   # stop at the first failure
#>
param(
    [string]$Username = "tauheed.ansari_ctvxbo4s9upoqn@kloudcodey.com",
    [switch]$DryRun,
    [switch]$StopOnError
)

$ErrorActionPreference = "Continue"

# ---------------------------------------------------------------
# Locate the source folder (reads sfdx-project.json)
# ---------------------------------------------------------------
$sourceRoot = $null
if (Test-Path "sfdx-project.json") {
    $proj = Get-Content "sfdx-project.json" -Raw | ConvertFrom-Json
    $pkg = $proj.packageDirectories | Where-Object { $_.default -eq $true } | Select-Object -First 1
    if (-not $pkg) { $pkg = $proj.packageDirectories | Select-Object -First 1 }
    $sourceRoot = Join-Path $pkg.path "main/default"
}
if (-not $sourceRoot -or -not (Test-Path $sourceRoot)) { $sourceRoot = "force-app/main/default" }
if (-not (Test-Path $sourceRoot)) {
    Write-Host "Source folder not found. Run this script from your project root (the folder with sfdx-project.json)." -ForegroundColor Red
    exit 1
}
$sourceRoot = (Resolve-Path $sourceRoot).Path

# ---------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------
$script:Succeeded = New-Object System.Collections.ArrayList
$script:Failed    = New-Object System.Collections.ArrayList
$script:NoTest    = New-Object System.Collections.ArrayList

function New-Job {
    param([string]$Label, [string[]]$Cmd)
    return @{ Label = $Label; Cmd = $Cmd }
}

function Get-DeployArgs {
    param([string[]]$Extra)
    return @("project", "deploy", "start") + $Extra + @("--target-org", $Username)
}

function Show-Summary {
    Write-Host ""
    Write-Host ("=" * 70) -ForegroundColor Yellow
    Write-Host " SUMMARY  (user: $Username)" -ForegroundColor Yellow
    Write-Host ("=" * 70) -ForegroundColor Yellow
    Write-Host " Succeeded : $($script:Succeeded.Count)" -ForegroundColor Green
    Write-Host " Failed    : $($script:Failed.Count)" -ForegroundColor $(if ($script:Failed.Count -gt 0) { "Red" } else { "Green" })
    foreach ($f in $script:Failed) { Write-Host "   - $f" -ForegroundColor Red }
    if ($script:NoTest.Count -gt 0) {
        Write-Host " Apex without a matching test class (production will reject these):" -ForegroundColor DarkYellow
        foreach ($n in $script:NoTest) { Write-Host "   - $n" -ForegroundColor DarkYellow }
    }
}

function Invoke-Deploy {
    param([string]$Label, [string[]]$Cmd)
    Write-Host ""
    Write-Host ">> $Label" -ForegroundColor Cyan
    Write-Host ("   sf " + ($Cmd -join " ")) -ForegroundColor DarkGray
    if ($DryRun) { return $true }
    & sf @Cmd | Out-Host
    return ($LASTEXITCODE -eq 0)
}

function Invoke-Step {
    param([string]$Title, [array]$Jobs)

    Write-Host ""
    Write-Host ("=" * 70) -ForegroundColor Yellow
    Write-Host " $Title" -ForegroundColor Yellow
    Write-Host ("=" * 70) -ForegroundColor Yellow

    if (-not $Jobs -or $Jobs.Count -eq 0) {
        Write-Host "   Nothing to deploy in this step." -ForegroundColor DarkGray
        return
    }

    $failedJobs = @()
    foreach ($job in $Jobs) {
        if (Invoke-Deploy $job.Label $job.Cmd) {
            [void]$script:Succeeded.Add($job.Label)
        }
        else {
            if ($StopOnError) {
                [void]$script:Failed.Add($job.Label)
                Show-Summary
                exit 1
            }
            $failedJobs += $job
        }
    }

    # One retry pass: fixes items that failed only because something they
    # depend on (e.g. another object or class in the same step) came later.
    if ($failedJobs.Count -gt 0) {
        Write-Host ""
        Write-Host "   Retrying $($failedJobs.Count) failed item(s) once..." -ForegroundColor DarkYellow
        foreach ($job in $failedJobs) {
            if (Invoke-Deploy ("$($job.Label) (retry)") $job.Cmd) {
                [void]$script:Succeeded.Add($job.Label)
            }
            else {
                [void]$script:Failed.Add($job.Label)
            }
        }
    }
}

# Finds the test class for an Apex class/trigger by naming convention
function Find-TestClass {
    param([string]$Name, [string[]]$TestNames)
    $bases = @($Name, ($Name -replace "Trigger$", "")) | Select-Object -Unique
    foreach ($b in $bases) {
        foreach ($c in @("${b}Test", "${b}_Test", "${b}Tests", "${b}_Tests", "Test${b}", "Test_${b}")) {
            $hit = $TestNames | Where-Object { $_ -ieq $c } | Select-Object -First 1
            if ($hit) { return $hit }
        }
    }
    return $null
}

# ---------------------------------------------------------------
# Pre-check
# ---------------------------------------------------------------
Write-Host "Project source : $sourceRoot"
Write-Host "Target user    : $Username"
if ($DryRun) { Write-Host "DRY RUN - commands are printed, nothing is deployed." -ForegroundColor Magenta }

if (-not $DryRun) {
    sf org display --target-org $Username *> $null
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Cannot reach org for user '$Username'. Check logged-in orgs with: sf org list" -ForegroundColor Red
        exit 1
    }
}

# ---------------------------------------------------------------
# STEP 1: Objects, one by one (standard first, then custom)
# ---------------------------------------------------------------
$jobs = @()
$dir = Join-Path $sourceRoot "objects"
if (Test-Path $dir) {
    $objects = Get-ChildItem $dir -Directory | Sort-Object @{ Expression = { $_.Name -like "*__*" } }, Name
    foreach ($o in $objects) {
        $jobs += New-Job "Object: $($o.Name)" (Get-DeployArgs @("--source-dir", $o.FullName))
    }
}
Invoke-Step "STEP 1: Objects" $jobs

# ---------------------------------------------------------------
# STEP 2: Apex classes + test classes (exact command per class)
# ---------------------------------------------------------------
$jobs = @()
$clsDir = Join-Path $sourceRoot "classes"
$trgDir = Join-Path $sourceRoot "triggers"

$mainClasses = @()
$testClasses = @()
if (Test-Path $clsDir) {
    foreach ($f in (Get-ChildItem $clsDir -Filter "*.cls" -File | Sort-Object Name)) {
        $name = $f.BaseName
        if (Select-String -Path $f.FullName -Pattern '@isTest\b' -Quiet) { $testClasses += $name }
        else { $mainClasses += $name }
    }
}

$triggers = @()
if (Test-Path $trgDir) {
    $triggers = @(Get-ChildItem $trgDir -Filter "*.trigger" -File | Sort-Object Name | ForEach-Object { $_.BaseName })
}

$usedTests = @()
$pairs = @()
foreach ($n in $mainClasses) {
    $t = Find-TestClass $n $testClasses
    if ($t) { $usedTests += $t }
    $pairs += @{ Name = $n; Test = $t; Type = "ApexClass" }
}
foreach ($n in $triggers) {
    $t = Find-TestClass $n $testClasses
    if ($t) { $usedTests += $t }
    $pairs += @{ Name = $n; Test = $t; Type = "ApexTrigger" }
}

# Helper test classes (e.g. TestDataFactory) go first because other tests use them
foreach ($t in ($testClasses | Where-Object { $usedTests -notcontains $_ })) {
    $jobs += New-Job "Apex helper test class: $t" (Get-DeployArgs @("--metadata", "ApexClass:$t"))
}

foreach ($p in $pairs) {
    if ($p.Test) {
        $cmd = Get-DeployArgs @(
            "--metadata", "$($p.Type):$($p.Name)",
            "--metadata", "ApexClass:$($p.Test)",
            "--test-level", "RunSpecifiedTests",
            "--tests", $p.Test
        )
        $jobs += New-Job "$($p.Type): $($p.Name) + $($p.Test)" $cmd
    }
    else {
        [void]$script:NoTest.Add("$($p.Type): $($p.Name)")
        Write-Host "   WARNING: no test class found for $($p.Name)" -ForegroundColor DarkYellow
        $jobs += New-Job "$($p.Type): $($p.Name) (no test class)" (Get-DeployArgs @("--metadata", "$($p.Type):$($p.Name)"))
    }
}
Invoke-Step "STEP 2: Apex classes, triggers and test classes" $jobs

# ---------------------------------------------------------------
# STEP 3: LWC, Visualforce (pages + components), Aura
# ---------------------------------------------------------------
$jobs = @()

$dir = Join-Path $sourceRoot "lwc"
if (Test-Path $dir) {
    foreach ($d in (Get-ChildItem $dir -Directory | Sort-Object Name)) {
        $jobs += New-Job "LWC: $($d.Name)" (Get-DeployArgs @("--metadata", "LightningComponentBundle:$($d.Name)"))
    }
}

$dir = Join-Path $sourceRoot "pages"
if (Test-Path $dir) {
    foreach ($f in (Get-ChildItem $dir -Filter "*.page" -File | Sort-Object Name)) {
        $jobs += New-Job "VF Page: $($f.BaseName)" (Get-DeployArgs @("--metadata", "ApexPage:$($f.BaseName)"))
    }
}

$dir = Join-Path $sourceRoot "components"
if (Test-Path $dir) {
    foreach ($f in (Get-ChildItem $dir -Filter "*.component" -File | Sort-Object Name)) {
        $jobs += New-Job "VF Component: $($f.BaseName)" (Get-DeployArgs @("--metadata", "ApexComponent:$($f.BaseName)"))
    }
}

$dir = Join-Path $sourceRoot "aura"
if (Test-Path $dir) {
    foreach ($d in (Get-ChildItem $dir -Directory | Sort-Object Name)) {
        $jobs += New-Job "Aura: $($d.Name)" (Get-DeployArgs @("--metadata", "AuraDefinitionBundle:$($d.Name)"))
    }
}
Invoke-Step "STEP 3: LWC, Visualforce and Aura" $jobs

# ---------------------------------------------------------------
# STEP 4: Page layouts (deployed by file path: layout names contain
#         spaces and encoded characters)
# ---------------------------------------------------------------
$jobs = @()
$dir = Join-Path $sourceRoot "layouts"
if (Test-Path $dir) {
    foreach ($f in (Get-ChildItem $dir -Filter "*.layout-meta.xml" -File | Sort-Object Name)) {
        $label = $f.Name -replace "\.layout-meta\.xml$", ""
        $jobs += New-Job "Layout: $label" (Get-DeployArgs @("--source-dir", $f.FullName))
    }
}
Invoke-Step "STEP 4: Page layouts" $jobs

# ---------------------------------------------------------------
# STEP 5: Lightning pages (FlexiPages)
# ---------------------------------------------------------------
$jobs = @()
$dir = Join-Path $sourceRoot "flexipages"
if (Test-Path $dir) {
    foreach ($f in (Get-ChildItem $dir -Filter "*.flexipage-meta.xml" -File | Sort-Object Name)) {
        $name = $f.Name -replace "\.flexipage-meta\.xml$", ""
        $jobs += New-Job "Lightning Page: $name" (Get-DeployArgs @("--metadata", "FlexiPage:$name"))
    }
}
Invoke-Step "STEP 5: Lightning pages" $jobs

# ---------------------------------------------------------------
# STEP 6: Everything else, folder by folder in a sensible order
# ---------------------------------------------------------------
$handled = @("objects", "classes", "triggers", "lwc", "pages", "components", "aura", "layouts", "flexipages")

$preferredOrder = @(
    "labels", "staticresources", "globalValueSets", "standardValueSets", "customMetadata",
    "tabs", "quickActions", "flows", "flowDefinitions", "workflows", "approvalProcesses",
    "email", "reports", "dashboards", "applications", "contentassets", "customPermissions",
    "permissionsets", "permissionsetgroups", "roles", "groups", "queues",
    "sharingRules", "profiles"
)

$existing = @(Get-ChildItem $sourceRoot -Directory | ForEach-Object { $_.Name } | Where-Object { $handled -notcontains $_ })
$ordered  = @($preferredOrder | Where-Object { $existing -contains $_ })
$ordered += @($existing | Where-Object { $preferredOrder -notcontains $_ } | Sort-Object)

$jobs = @()
foreach ($folder in $ordered) {
    $path = Join-Path $sourceRoot $folder
    if (Get-ChildItem $path -Recurse -File -ErrorAction SilentlyContinue | Select-Object -First 1) {
        $jobs += New-Job "Other: $folder" (Get-DeployArgs @("--source-dir", $path))
    }
}
Invoke-Step "STEP 6: All other metadata" $jobs

# ---------------------------------------------------------------
Show-Summary
if ($script:Failed.Count -gt 0) { exit 1 }