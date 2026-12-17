'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SKIP_AUTH_FILES = new Set([
  'alias.json',
  'config.json',
  'deploy-cache.json',
  'key.json',
  'package.json',
  'scratch-create-cache.json',
  'sfdx-config.json',
  'stash.json',
  'tokens.json',
  'yarn.lock'
]);

const SANDBOX_TOKEN_RE = /(?:^|[^a-z0-9])(sandbox|sbx|demobox|devbox|dev|uat|qa|staging|test)(?:[^a-z0-9]|$)/i;
const STRICT_SANDBOX_TOKEN_RE = /(?:^|[^a-z0-9])(sandbox|sbx|demobox|devbox)(?:[^a-z0-9]|$)/i;
const PROD_TOKEN_RE = /(?:^|[^a-z0-9])(prod|production|live)(?:[^a-z0-9]|$)/i;

function parseArgs(argv) {
  const opts = {
    env: '',
    repo: process.cwd(),
    override: '',
    branch: '',
    apply: false,
    json: false,
    porcelain: false
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--env' && i + 1 < argv.length) {
      opts.env = argv[++i].trim().toLowerCase();
    } else if (arg === '--repo' && i + 1 < argv.length) {
      opts.repo = argv[++i];
    } else if (arg === '--override' && i + 1 < argv.length) {
      opts.override = argv[++i].trim();
    } else if (arg === '--branch' && i + 1 < argv.length) {
      opts.branch = argv[++i].trim();
    } else if (arg === '--apply') {
      opts.apply = true;
    } else if (arg === '--clear-if-prod') {
      opts.clearIfProd = true;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--porcelain') {
      opts.porcelain = true;
    }
  }
  return opts;
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function getStateDirs() {
  const dirs = [];
  const seen = new Set();
  const addDir = (d) => {
    if (!d) return;
    const resolved = path.resolve(d);
    if (!seen.has(resolved) && fs.existsSync(resolved)) {
      seen.add(resolved);
      dirs.push(resolved);
    }
  };

  if (process.env.SFDX_STATE_FOLDER) addDir(process.env.SFDX_STATE_FOLDER);
  if (process.env.SF_STATE_FOLDER) addDir(process.env.SF_STATE_FOLDER);
  if (process.env.SF_DATA_DIR) addDir(process.env.SF_DATA_DIR);

  const homes = [os.homedir(), process.env.USERPROFILE, process.env.HOME].filter(Boolean);
  for (const home of homes) {
    addDir(path.join(home, '.sfdx'));
    addDir(path.join(home, '.sf'));
  }

  return dirs;
}

function loadAliases(stateDirs) {
  const rawAliases = new Map();
  for (const dir of stateDirs) {
    const data = readJsonSafe(path.join(dir, 'alias.json'));
    const orgs = data && typeof data.orgs === 'object' && data.orgs ? data.orgs : null;
    if (!orgs) continue;
    for (const [alias, target] of Object.entries(orgs)) {
      if (typeof alias === 'string' && typeof target === 'string' && alias.trim() && target.trim()) {
        rawAliases.set(alias.trim(), target.trim());
      }
    }
  }

  const resolveChain = (start) => {
    let current = start;
    const visited = new Set([current.toLowerCase()]);
    while (true) {
      let next = rawAliases.get(current);
      if (!next) {
        for (const [k, v] of rawAliases.entries()) {
          if (k.toLowerCase() === current.toLowerCase()) {
            next = v;
            break;
          }
        }
      }
      if (!next || visited.has(next.toLowerCase())) break;
      visited.add(next.toLowerCase());
      current = next;
    }
    return current;
  };

  const aliasToUsername = new Map();
  const aliasesByUsername = new Map();

  for (const alias of rawAliases.keys()) {
    const username = resolveChain(alias);
    aliasToUsername.set(alias.toLowerCase(), { alias, username });
    const key = username.toLowerCase();
    if (!aliasesByUsername.has(key)) {
      aliasesByUsername.set(key, []);
    }
    const list = aliasesByUsername.get(key);
    if (!list.includes(alias)) {
      list.push(alias);
    }
  }

  return { aliasToUsername, aliasesByUsername };
}

function parseTimestampMs(val, fallbackMs) {
  if (typeof val === 'string' && val.trim()) {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallbackMs || 0;
}

function loadLocalOrgs(stateDirs, aliasesByUsername) {
  const byUsername = new Map();

  for (const dir of stateDirs) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      if (SKIP_AUTH_FILES.has(entry.name.toLowerCase())) continue;

      const fullPath = path.join(dir, entry.name);
      const data = readJsonSafe(fullPath);
      if (!data || typeof data !== 'object') continue;
      if (typeof data.username !== 'string' || !data.username.trim()) continue;
      if (!data.orgId && !data.instanceUrl && !data.loginUrl) continue;

      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(fullPath).mtimeMs || 0;
      } catch {
        // Ignore stat failures.
      }

      const username = data.username.trim();
      const instanceUrl = String(data.instanceUrl || '');
      const loginUrl = String(data.loginUrl || '');
      const inferredSandbox =
        typeof data.isSandbox === 'boolean'
          ? data.isSandbox
          : /\.sandbox\.my\.salesforce\.com/i.test(instanceUrl) ||
            /test\.salesforce\.com/i.test(loginUrl);
      const key = username.toLowerCase();
      const record = {
        username,
        orgId: String(data.orgId || ''),
        isSandbox: inferredSandbox,
        isScratch: Boolean(data.isScratch),
        isDevHub: Boolean(data.isDevHub),
        orgEdition: String(data.orgEdition || ''),
        instanceUrl,
        loginUrl,
        name: String(data.name || ''),
        hasRefreshToken: Boolean(data.refreshToken),
        hasClientId: Boolean(data.clientId),
        hasAccessToken: Boolean(data.accessToken),
        isDefaultUsername: false,
        connectedStatus: '',
        lastRetrievedMs: parseTimestampMs(data.instanceApiVersionLastRetrieved, mtimeMs),
        aliases: aliasesByUsername.get(key) || [],
        fromLocalStore: true
      };

      const prev = byUsername.get(key);
      if (
        !prev ||
        (record.hasRefreshToken && !prev.hasRefreshToken) ||
        record.lastRetrievedMs > prev.lastRetrievedMs
      ) {
        byUsername.set(key, record);
      }
    }
  }

  return Array.from(byUsername.values());
}

function loadOrgsFromSfCli(aliasesByUsername) {
  const sfCmd = process.platform === 'win32' ? 'sf.cmd' : 'sf';
  const res = spawnSync(sfCmd, ['org', 'list', '--skip-connection-status', '--json'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    windowsHide: true,
    timeout: 25000
  });
  if (res.status !== 0 || !res.stdout) return [];

  let parsed;
  try {
    const raw = res.stdout;
    const start = raw.indexOf('{');
    parsed = JSON.parse(start >= 0 ? raw.slice(start) : raw);
  } catch {
    return [];
  }

  const result = parsed && parsed.result ? parsed.result : {};
  const buckets = [
    ...(Array.isArray(result.nonScratchOrgs) ? result.nonScratchOrgs : []),
    ...(Array.isArray(result.sandboxes) ? result.sandboxes : []),
    ...(Array.isArray(result.other) ? result.other : []),
    ...(Array.isArray(result.devHubs) ? result.devHubs : []),
    ...(Array.isArray(result.scratchOrgs) ? result.scratchOrgs : [])
  ];

  const byUsername = new Map();
  for (const item of buckets) {
    if (!item || typeof item.username !== 'string' || !item.username.trim()) continue;
    const username = item.username.trim();
    const key = username.toLowerCase();
    const aliasList = [...(aliasesByUsername.get(key) || [])];
    if (typeof item.alias === 'string' && item.alias.trim() && !aliasList.includes(item.alias.trim())) {
      aliasList.unshift(item.alias.trim());
    }
    byUsername.set(key, {
      username,
      orgId: String(item.orgId || ''),
      isSandbox: Boolean(item.isSandbox),
      isScratch: Boolean(item.isScratch),
      isDevHub: Boolean(item.isDevHub),
      orgEdition: String(item.orgEdition || ''),
      instanceUrl: String(item.instanceUrl || ''),
      loginUrl: String(item.loginUrl || ''),
      name: String(item.name || ''),
      hasRefreshToken: true,
      hasClientId: Boolean(item.clientId),
      hasAccessToken: true,
      isDefaultUsername: Boolean(item.isDefaultUsername),
      connectedStatus: String(item.connectedStatus || ''),
      lastRetrievedMs: parseTimestampMs(item.lastUsed || item.instanceApiVersionLastRetrieved, 0),
      aliases: aliasList,
      fromLocalStore: false
    });
  }
  return Array.from(byUsername.values());
}

function findOrgMatch(target, orgs, aliasToUsername) {
  if (!target) return null;
  const trimmed = target.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();

  const direct = orgs.find((o) => o.username.toLowerCase() === lower);
  if (direct) return { org: direct, identifier: direct.username };

  const mapped = aliasToUsername.get(lower);
  if (mapped) {
    const byAlias = orgs.find((o) => o.username.toLowerCase() === mapped.username.toLowerCase());
    if (byAlias) return { org: byAlias, identifier: mapped.alias };
  }

  const byOrgAlias = orgs.find((o) => o.aliases.some((a) => a.toLowerCase() === lower));
  if (byOrgAlias) {
    const exactAlias = byOrgAlias.aliases.find((a) => a.toLowerCase() === lower) || trimmed;
    return { org: byOrgAlias, identifier: exactAlias };
  }

  return null;
}

function extractDomainRoot(instanceUrl) {
  if (!instanceUrl) return '';
  try {
    const host = new URL(instanceUrl).hostname.toLowerCase();
    const firstLabel = host.split('.')[0] || '';
    if (!firstLabel || firstLabel.startsWith('orgfarm-')) return '';
    return firstLabel.split('--')[0];
  } catch {
    return '';
  }
}

function getPairScore(orgA, orgB) {
  if (!orgA || !orgB || orgA.username.toLowerCase() === orgB.username.toLowerCase()) return 0;
  const uA = orgA.username.toLowerCase();
  const uB = orgB.username.toLowerCase();
  if (uB.startsWith(`${uA}.`) || uA.startsWith(`${uB}.`)) return 500;

  const domA = extractDomainRoot(orgA.instanceUrl);
  const domB = extractDomainRoot(orgB.instanceUrl);
  if (domA && domB && domA === domB) return 400;

  if (orgA.name && orgB.name && orgA.name.toLowerCase() === orgB.name.toLowerCase()) {
    return 100;
  }
  return 0;
}

function splitCamelTokens(text) {
  return String(text || '').replace(/([a-z])([A-Z])/g, '$1 $2');
}

function hasToken(org, re) {
  const values = [...org.aliases, org.username];
  return values.some((v) => re.test(splitCamelTokens(v)));
}

function isLikelyHealthy(org) {
  if (org.connectedStatus && /expired|invalid|error|notfound/i.test(org.connectedStatus)) {
    return false;
  }
  if (!org.hasRefreshToken && !org.hasClientId) {
    return false;
  }
  return true;
}

function readGitConfig(repoRoot, key) {
  const res = spawnSync('git', ['config', '--get', key], {
    cwd: repoRoot,
    encoding: 'utf8',
    windowsHide: true
  });
  if (res.status !== 0) return '';
  return (res.stdout || '').replace(/\r/g, '').trim();
}

function readDotEnv(repoRoot, key) {
  const envPath = path.join(repoRoot, '.env');
  if (!fs.existsSync(envPath)) return '';
  try {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    const re = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=\\s*(.+?)\\s*$`);
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = lines[i].match(re);
      if (m) {
        const val = m[1].replace(/^["']|["']$/g, '').trim();
        if (val) return val;
      }
    }
  } catch {
    // Ignore unreadable .env.
  }
  return '';
}

function getCurrentRepoOrgName(repoRoot) {
  const sfCfg = readJsonSafe(path.join(repoRoot, '.sf', 'config.json'));
  if (sfCfg && typeof sfCfg['target-org'] === 'string' && sfCfg['target-org'].trim()) {
    return sfCfg['target-org'].trim();
  }
  const sfdxCfg = readJsonSafe(path.join(repoRoot, '.sfdx', 'sfdx-config.json'));
  if (sfdxCfg && typeof sfdxCfg.defaultusername === 'string' && sfdxCfg.defaultusername.trim()) {
    return sfdxCfg.defaultusername.trim();
  }
  return '';
}

function choosePreferredIdentifier(org, targetEnv) {
  if (!org.aliases || org.aliases.length === 0) {
    return org.username;
  }

  const envRe = targetEnv === 'production' ? PROD_TOKEN_RE : SANDBOX_TOKEN_RE;
  const envAlias = org.aliases.find((a) => envRe.test(splitCamelTokens(a)));
  if (envAlias) return envAlias;

  return org.aliases[0];
}

function resolveCounterpartOrg(targetEnv, repoRoot, orgs, aliasToUsername) {
  const oppositeVar = targetEnv === 'production' ? 'SF_SANDBOX_ORG' : 'SF_PROD_ORG';
  const oppositeGitKey = targetEnv === 'production' ? 'sf.sandbox-org' : 'sf.prod-org';

  const candidates = [
    process.env[oppositeVar] || '',
    readDotEnv(repoRoot, oppositeVar),
    readGitConfig(repoRoot, oppositeGitKey),
    getCurrentRepoOrgName(repoRoot)
  ].filter(Boolean);

  for (const c of candidates) {
    const hit = findOrgMatch(c, orgs, aliasToUsername);
    if (!hit) continue;
    if (targetEnv === 'production' && (hit.org.isSandbox || hasToken(hit.org, STRICT_SANDBOX_TOKEN_RE))) {
      return hit.org;
    }
    if (targetEnv === 'sandbox' && !hit.org.isSandbox && !hit.org.isScratch) {
      return hit.org;
    }
  }
  return null;
}

const GENERIC_REPO_WORDS = new Set([
  'salesforce',
  'sfdx',
  'demo',
  'project',
  'template',
  'universal',
  'org',
  'orgs',
  'prod',
  'production',
  'sandbox',
  'sbx',
  'crm',
  'app',
  'repo',
  'devops',
  'main'
]);

function getRepoKeywords(repoRoot) {
  const tokens = new Set();
  const collect = (text) => {
    for (const part of String(text || '').toLowerCase().split(/[^a-z0-9]+/)) {
      if (part.length >= 3 && !GENERIC_REPO_WORDS.has(part)) {
        tokens.add(part);
      }
    }
  };
  collect(path.basename(repoRoot));
  const remoteRes = spawnSync('git', ['remote', 'get-url', 'origin'], {
    cwd: repoRoot,
    encoding: 'utf8',
    windowsHide: true
  });
  if (remoteRes.status === 0 && remoteRes.stdout) {
    const cleanUrl = remoteRes.stdout.trim().replace(/\.git$/i, '');
    const slug = cleanUrl.split(/[/:]/).pop() || '';
    collect(slug);
  }
  return Array.from(tokens);
}

function getRepoAffinityScore(org, repoKeywords) {
  if (!repoKeywords || repoKeywords.length === 0) return 0;
  const haystack = [
    ...org.aliases,
    org.name,
    extractDomainRoot(org.instanceUrl),
    org.username
  ]
    .join(' ')
    .toLowerCase();
  return repoKeywords.some((kw) => haystack.includes(kw)) ? 80 : 0;
}

function autoSelectOrg(targetEnv, repoRoot, orgs, aliasToUsername) {
  if (orgs.length === 0) return null;

  const currentRepoOrg = getCurrentRepoOrgName(repoRoot);
  const currentMatch = findOrgMatch(currentRepoOrg, orgs, aliasToUsername);
  const counterpart = resolveCounterpartOrg(targetEnv, repoRoot, orgs, aliasToUsername);
  const repoKeywords = getRepoKeywords(repoRoot);

  const realSandboxes = orgs.filter((o) => o.isSandbox && !o.isScratch);
  const realNonSandboxes = orgs.filter((o) => !o.isSandbox && !o.isScratch);

  let pool = [];
  if (targetEnv === 'sandbox') {
    if (realSandboxes.length > 0) {
      pool = realSandboxes;
    } else {
      // Fallback for contributors using Developer/Scratch orgs labeled as sandbox/dev/uat/qa/test
      pool = orgs.filter(
        (o) =>
          o.isScratch ||
          (hasToken(o, SANDBOX_TOKEN_RE) && !hasToken(o, PROD_TOKEN_RE))
      );
    }
  } else if (targetEnv === 'production') {
    if (realNonSandboxes.length > 0) {
      const nonSandboxNamed = realNonSandboxes.filter(
        (o) => !hasToken(o, STRICT_SANDBOX_TOKEN_RE) || hasToken(o, PROD_TOKEN_RE)
      );
      pool = nonSandboxNamed;
    }
  }

  if (pool.length === 0) return null;

  const healthyPool = pool.filter(isLikelyHealthy);
  const activePool = healthyPool.length > 0 ? healthyPool : pool;

  const oppositePool = targetEnv === 'sandbox' ? realNonSandboxes : realSandboxes;
  const maxTs = Math.max(...activePool.map((o) => o.lastRetrievedMs || 0), 1);

  const scored = activePool.map((org) => {
    let score = 0;

    if (isLikelyHealthy(org)) score += 120;
    else score -= 200;

    if (targetEnv === 'production') {
      if (org.orgEdition && !/developer/i.test(org.orgEdition)) score += 200;
      if (hasToken(org, PROD_TOKEN_RE) && !hasToken(org, SANDBOX_TOKEN_RE)) score += 80;
      if (hasToken(org, SANDBOX_TOKEN_RE) && !hasToken(org, PROD_TOKEN_RE)) score -= 250;
      if (!org.isDevHub) score += 20;
    } else {
      if (org.isSandbox) score += 200;
      if (hasToken(org, STRICT_SANDBOX_TOKEN_RE)) score += 100;
      else if (hasToken(org, SANDBOX_TOKEN_RE)) score += 60;
    }

    if (counterpart) {
      score += getPairScore(org, counterpart);
    } else if (oppositePool.length > 0) {
      const bestPair = Math.max(...oppositePool.map((other) => getPairScore(org, other)));
      score += bestPair;
    }

    if (currentMatch && currentMatch.org.username.toLowerCase() === org.username.toLowerCase()) {
      score += 40;
    }
    score += getRepoAffinityScore(org, repoKeywords);
    if (org.isDefaultUsername) score += 25;
    if (maxTs > 0 && org.lastRetrievedMs > 0) {
      score += Math.round((org.lastRetrievedMs / maxTs) * 15);
    }

    return { org, score };
  });

  scored.sort((a, b) => b.score - a.score || a.org.username.localeCompare(b.org.username));
  const best = scored[0].org;
  return {
    org: best,
    identifier: choosePreferredIdentifier(best, targetEnv),
    source: 'auto-detect'
  };
}

function applyLocalTargetOrg(repoRoot, identifier) {
  const sfDir = path.join(repoRoot, '.sf');
  const sfCfgPath = path.join(sfDir, 'config.json');
  const sfCfg = readJsonSafe(sfCfgPath) || {};
  sfCfg['target-org'] = identifier;
  fs.mkdirSync(sfDir, { recursive: true });
  fs.writeFileSync(sfCfgPath, `${JSON.stringify(sfCfg, null, 2)}\n`, 'utf8');

  const sfdxDir = path.join(repoRoot, '.sfdx');
  const sfdxCfgPath = path.join(sfdxDir, 'sfdx-config.json');
  const sfdxCfg = readJsonSafe(sfdxCfgPath) || {};
  sfdxCfg.defaultusername = identifier;
  fs.mkdirSync(sfdxDir, { recursive: true });
  fs.writeFileSync(sfdxCfgPath, `${JSON.stringify(sfdxCfg, null, 2)}\n`, 'utf8');
}

function clearLocalTargetOrg(repoRoot) {
  const sfCfgPath = path.join(repoRoot, '.sf', 'config.json');
  const sfCfg = readJsonSafe(sfCfgPath);
  if (sfCfg && Object.prototype.hasOwnProperty.call(sfCfg, 'target-org')) {
    delete sfCfg['target-org'];
    fs.writeFileSync(sfCfgPath, `${JSON.stringify(sfCfg, null, 2)}\n`, 'utf8');
  }

  const sfdxCfgPath = path.join(repoRoot, '.sfdx', 'sfdx-config.json');
  const sfdxCfg = readJsonSafe(sfdxCfgPath);
  if (sfdxCfg && Object.prototype.hasOwnProperty.call(sfdxCfg, 'defaultusername')) {
    delete sfdxCfg.defaultusername;
    fs.writeFileSync(sfdxCfgPath, `${JSON.stringify(sfdxCfg, null, 2)}\n`, 'utf8');
  }
}

function clearIfProductionTarget(repoRoot) {
  const current = getCurrentRepoOrgName(repoRoot);
  if (!current) return '';

  const stateDirs = getStateDirs();
  const { aliasToUsername, aliasesByUsername } = loadAliases(stateDirs);
  let orgs = loadLocalOrgs(stateDirs, aliasesByUsername);
  if (orgs.length === 0) {
    orgs = loadOrgsFromSfCli(aliasesByUsername);
  }

  const match = findOrgMatch(current, orgs, aliasToUsername);
  const configuredProd = [
    process.env.SF_PROD_ORG || '',
    readDotEnv(repoRoot, 'SF_PROD_ORG'),
    readGitConfig(repoRoot, 'sf.prod-org'),
    (readJsonSafe(path.join(repoRoot, 'config', 'orgs.json')) || {}).production || ''
  ]
    .filter(Boolean)
    .map((v) => v.toLowerCase());

  const isProdTarget = match
    ? !match.org.isSandbox && !match.org.isScratch
    : configuredProd.includes(current.toLowerCase()) ||
      (PROD_TOKEN_RE.test(splitCamelTokens(current)) && !SANDBOX_TOKEN_RE.test(splitCamelTokens(current)));

  if (isProdTarget) {
    clearLocalTargetOrg(repoRoot);
    return current;
  }
  return '';
}

function resolveOrg(opts) {
  const repoRoot = path.resolve(opts.repo || process.cwd());
  const stateDirs = getStateDirs();
  const { aliasToUsername, aliasesByUsername } = loadAliases(stateDirs);
  let orgs = loadLocalOrgs(stateDirs, aliasesByUsername);

  if (orgs.length === 0) {
    orgs = loadOrgsFromSfCli(aliasesByUsername);
  }

  // 1. Explicit override (env var / .env / git config)
  if (opts.override) {
    const match = findOrgMatch(opts.override, orgs, aliasToUsername);
    if (match) {
      return {
        ok: true,
        target: match.identifier,
        username: match.org.username,
        fromLocalStore: match.org.fromLocalStore,
        source: 'override'
      };
    }
    return {
      ok: false,
      reason: 'override_not_found',
      target: opts.override
    };
  }

  // 2. Repo config/orgs.json fallback (used if that org is authenticated and healthy on this laptop)
  const repoOrgCfg = readJsonSafe(path.join(repoRoot, 'config', 'orgs.json'));
  const configuredDefault =
    repoOrgCfg && typeof repoOrgCfg[opts.env] === 'string' ? repoOrgCfg[opts.env].trim() : '';
  if (configuredDefault) {
    const match = findOrgMatch(configuredDefault, orgs, aliasToUsername);
    if (match && isLikelyHealthy(match.org)) {
      return {
        ok: true,
        target: choosePreferredIdentifier(match.org, opts.env),
        username: match.org.username,
        fromLocalStore: match.org.fromLocalStore,
        source: 'config/orgs.json'
      };
    }
  }

  // 3. Universal auto-detection across all authenticated orgs on this user's laptop/system
  let picked = autoSelectOrg(opts.env, repoRoot, orgs, aliasToUsername);
  if (!picked && orgs.some((o) => o.fromLocalStore)) {
    const cliOrgs = loadOrgsFromSfCli(aliasesByUsername);
    if (cliOrgs.length > orgs.length) {
      picked = autoSelectOrg(opts.env, repoRoot, cliOrgs, aliasToUsername);
    }
  }

  if (picked) {
    return {
      ok: true,
      target: picked.identifier,
      username: picked.org.username,
      fromLocalStore: picked.org.fromLocalStore,
      source: picked.source
    };
  }

  return {
    ok: false,
    reason: 'not_found',
    expectedDefault: configuredDefault
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.clearIfProd) {
    const cleared = clearIfProductionTarget(path.resolve(opts.repo || process.cwd()));
    if (opts.porcelain) {
      process.stdout.write(`${cleared ? 'CLEARED' : 'KEPT'}\t${cleared}\n`);
    } else if (cleared) {
      process.stdout.write(`${cleared}\n`);
    }
    return;
  }

  if (opts.env !== 'production' && opts.env !== 'sandbox') {
    process.exit(2);
  }

  const res = resolveOrg(opts);
  if (res.ok && opts.apply && res.fromLocalStore) {
    applyLocalTargetOrg(path.resolve(opts.repo || process.cwd()), res.target);
    res.applied = true;
  }

  if (opts.porcelain) {
    const status = res.ok
      ? res.applied
        ? 'APPLIED'
        : 'FOUND'
      : res.reason === 'override_not_found'
        ? 'OVERRIDE_MISSING'
        : 'NOT_FOUND';
    process.stdout.write(`${[status, res.target || '', res.source || ''].join('\t')}\n`);
    return;
  }

  if (opts.json) {
    process.stdout.write(`${JSON.stringify(res)}\n`);
    return;
  }

  if (res.ok) {
    process.stdout.write(`${res.target}\n`);
    return;
  }

  process.exit(1);
}

if (require.main === module) {
  main();
}

module.exports = {
  autoSelectOrg,
  applyLocalTargetOrg,
  clearIfProductionTarget,
  clearLocalTargetOrg,
  extractDomainRoot,
  findOrgMatch,
  getPairScore,
  loadAliases,
  loadLocalOrgs,
  resolveOrg
};
