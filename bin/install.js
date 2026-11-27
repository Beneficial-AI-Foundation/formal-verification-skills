#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const readline = require('readline');
const { spawnSync } = require('child_process');

// Colors
const orange = '\x1b[38;5;208m';
const green = '\x1b[32m';
const yellow = '\x1b[33m';
const dim = '\x1b[2m';
const reset = '\x1b[0m';

// Codex config.toml constants
const FVS_CODEX_MARKER = '# FVS Agent Configuration \u2014 managed by fv-skills-baif installer';
const FVS_CODEX_CONCURRENCY_COMMENT = '# FVS-owned Codex concurrency default';
const CODEX_AGENT_CONCURRENCY_KEY = 'max_concurrent_threads_per_session';
const CODEX_AGENT_CONCURRENCY_DEFAULT = 4;

// Codex hooks feature flag. Current Codex CLI reads feature flags under the
// `[features]` table; a root-level `hooks = true` is parsed as the hooks config
// object itself and is rejected. Emit `[features].hooks`, and treat the legacy
// alias as equivalent so a reinstall over an older config migrates forward
// instead of leaving a duplicate.
const CODEX_HOOKS_FEATURE_KEY = 'hooks';
const CODEX_HOOKS_FEATURE_LEGACY_KEYS = ['codex_hooks'];
const CODEX_HOOKS_FEATURE_ALL_KEYS = [CODEX_HOOKS_FEATURE_KEY, ...CODEX_HOOKS_FEATURE_LEGACY_KEYS];
const CODEX_FEATURES_TABLE = 'features';
const FVS_CODEX_HOOKS_FEATURE_COMMENT = '# FVS-owned Codex hooks feature flag';

function isCodexHooksFeatureKey(key) {
  return CODEX_HOOKS_FEATURE_ALL_KEYS.includes(key);
}

// The only FVS hook script with a Codex event target is the update checker,
// wired as a SessionStart hook. The statusline has no Codex renderer surface and
// stays Claude-only. Both the .js and its Windows .cmd shim are treated as
// FVS-managed so a reinstall can replace a stale node-runner command with the
// shim (and vice-versa across platforms) without clobbering foreign entries.
const FVS_CODEX_MANAGED_HOOK_BASENAMES = new Set([
  'fvs-check-update.js',
  'fvs-check-update.cmd',
]);

const CODEX_AGENT_SANDBOX = {
  'fvs-executor': 'workspace-write',
  'fvs-lean-refactorer': 'workspace-write',
  'fvs-explainer': 'read-only',
  'fvs-researcher': 'read-only',
  // Extraction loop + doc-sync workers. Read-only roles (the classifier reduces a
  // failed run to a signature; the equivalence assessor judges a change without
  // authoring it) get read-only; the workers that edit source, the workspace, or
  // references get workspace-write.
  'fvs-extract-classifier': 'read-only',
  'fvs-equivalence-assessor': 'read-only',
  'fvs-extract-applier': 'workspace-write',
  'fvs-extract-bisector': 'workspace-write',
  'fvs-draft-investigator': 'workspace-write',
  'fvs-doc-syncer': 'workspace-write',
  // Crypto loop + trust audit. The thinker authors plans/evals/followups by
  // return (the command body persists the artifacts) and the auditor only
  // introspects and returns a table -- both are read-only.
  'fvs-crypto-thinker': 'read-only',
  // The crypto executor owns the deliverable file -- it writes the new spec and
  // completes proofs, so it declares workspace-write. Codex role layers do not
  // apply sandbox_mode (children run in the parent session's sandbox), so these
  // values record the intended access rather than enforce it.
  'fvs-crypto-executor': 'workspace-write',
  // External modeling owns exact hand-written model/specification targets inside
  // a parent-managed reversible transaction.
  'fvs-external-modeler': 'workspace-write',
  'fvs-axiom-auditor': 'read-only',
};

// Codex agent TOMLs cannot express FVS's stage-aware quality matrix: shared
// agents serve authority, work, and scout stages. These are safe installation
// fallbacks only. The command-level selection manifest is authoritative and
// passes a stage effort dynamically when spawn_agent supports it; otherwise it
// must surface the limitation instead of claiming the requested stage setting.
// Codex accepts minimal|low|medium|high|xhigh in agent TOML; any unmapped agent
// defaults to high at the lookup site.
const FVS_CODEX_AGENT_EFFORT = {
  'fvs-executor': 'xhigh',
  'fvs-lean-refactorer': 'xhigh',
  'fvs-explainer': 'high',
  'fvs-researcher': 'high',
  // Extraction fallbacks follow the confirmed work/scout split.
  'fvs-equivalence-assessor': 'high',
  'fvs-extract-bisector': 'xhigh',
  'fvs-extract-classifier': 'high',
  'fvs-extract-applier': 'xhigh',
  'fvs-draft-investigator': 'high',
  'fvs-doc-syncer': 'high',
  // The thinker spans authority plan/follow-up and scout eval stages, so xhigh
  // is the strongest safe static fallback; the manifest supplies max/high when
  // dynamic effort is available. The executor is a work stage.
  'fvs-crypto-thinker': 'xhigh',
  'fvs-crypto-executor': 'xhigh',
  'fvs-external-modeler': 'xhigh',
  'fvs-axiom-auditor': 'high',
};

// Get version from package.json
const pkg = require('../package.json');

const PI_PACKAGE_NAME = 'fv-skills-baif';
const ALL_RUNTIMES = ['pi', 'claude', 'opencode', 'antigravity', 'codex'];
const FVS_PLUGIN_DESCRIPTION =
  'Formal verification workflows for Lean 4, including Rust extraction through Aeneas and paper or cryptography formalisation.';

function buildPiPackageSource(version = 'latest') {
  if (version === 'latest') return `npm:${PI_PACKAGE_NAME}`;
  const number = '(?:0|[1-9][0-9]*)';
  const identifier = '(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)';
  const exact = new RegExp(`^${number}\\.${number}\\.${number}(?:-${identifier}(?:\\.${identifier})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`);
  if (typeof version !== 'string' || version !== version.trim() || !exact.test(version)) {
    throw new Error('--pi-version must be latest or X.Y.Z (optional SemVer prerelease/build metadata)');
  }
  return `npm:${PI_PACKAGE_NAME}@${version}`;
}

function buildPiCommand(action, version = 'latest', isGlobal = true) {
  if (!['install', 'remove'].includes(action)) throw new Error('Pi action must be install or remove');
  const source = action === 'install' ? buildPiPackageSource(version) : `npm:${PI_PACKAGE_NAME}`;
  return [action, source, ...(isGlobal ? [] : ['--local'])];
}

function piPackageSource(entry) {
  if (typeof entry === 'string') return entry;
  if (!entry || typeof entry !== 'object') return null;
  return entry.source ?? entry.package ?? entry.spec ?? null;
}

function isFvsPiSource(source) {
  return typeof source === 'string' &&
    new RegExp(`^npm:${PI_PACKAGE_NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:@[^\\s]+)?$`).test(source);
}

function readPiPackageSources(file) {
  if (!fs.existsSync(file)) return [];
  let settings;
  try {
    settings = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot inspect Pi settings ${file}: ${error.message}`);
  }
  if (settings.packages !== undefined && !Array.isArray(settings.packages)) {
    throw new Error(`Cannot inspect Pi settings ${file}: packages must be an array`);
  }
  return (settings.packages ?? []).map(piPackageSource).filter(isFvsPiSource);
}

function detectPiPackageScopes({ home = os.homedir(), cwd = process.cwd() } = {}) {
  return {
    user: readPiPackageSources(path.join(home, '.pi', 'agent', 'settings.json')),
    project: readPiPackageSources(path.join(cwd, '.pi', 'settings.json')),
  };
}

function createPiAdapter({ runner = spawnSync, home = os.homedir(), cwd = process.cwd(),
  env = process.env } = {}) {
  const invoke = (argv, options = {}) => {
    const result = runner('pi', argv, { cwd, env, encoding: 'utf8', ...options });
    if (result.error?.code === 'ENOENT') {
      throw new Error('Pi executable is unavailable. Install or upgrade Pi, then retry.');
    }
    if (result.error || result.status !== 0) {
      const detail = result.error?.message || result.stderr?.trim() ||
        `exit ${result.status ?? 'unknown'}${result.signal ? ` (${result.signal})` : ''}`;
      throw new Error(`Pi ${argv.join(' ')} failed: ${detail}`);
    }
    return result;
  };
  return {
    preflight({ isGlobal = true } = {}) {
      invoke(['--version']);
      for (const action of ['install', 'remove']) {
        const result = invoke([action, '--help']);
        if (!isGlobal && !/--local\b/.test(`${result.stdout ?? ''}\n${result.stderr ?? ''}`)) {
          throw new Error(`Pi ${action} does not support --local. Upgrade Pi, then retry.`);
        }
      }
    },
    scopes() {
      return detectPiPackageScopes({ home, cwd });
    },
    run(argv) {
      return invoke(argv, { stdio: 'inherit', encoding: undefined });
    },
  };
}

function optionValue(inputArgs, name) {
  const matches = [];
  for (let i = 0; i < inputArgs.length; i += 1) {
    if (inputArgs[i] === name) {
      if (!inputArgs[i + 1] || inputArgs[i + 1].startsWith('-')) {
        throw new Error(`${name} requires a value`);
      }
      matches.push(inputArgs[i + 1]);
      i += 1;
    } else if (inputArgs[i].startsWith(`${name}=`)) {
      matches.push(inputArgs[i].slice(name.length + 1));
    }
  }
  if (matches.length > 1) throw new Error(`${name} may be specified only once`);
  return matches[0] ?? null;
}

function parsePiOptions(inputArgs) {
  const version = optionValue(inputArgs, '--pi-version');
  if (version !== null) buildPiPackageSource(version);
  const conflict = optionValue(inputArgs, '--pi-conflict');
  if (conflict !== null && !['keep', 'move'].includes(conflict)) {
    throw new Error('--pi-conflict must be keep or move');
  }
  return { version, conflict };
}

// Parse args
const args = process.argv.slice(2);
const hasGlobal = args.includes('--global') || args.includes('-g');
const hasLocal = args.includes('--local') || args.includes('-l');
const hasOpencode = args.includes('--opencode');
const hasClaude = args.includes('--claude');
const hasAntigravity = args.includes('--antigravity') || args.includes('--agy');
const hasCodex = args.includes('--codex');
const hasPi = args.includes('--pi');
const hasAll = args.includes('--all');
const hasUninstall = args.includes('--uninstall') || args.includes('-u');

// Runtime selection - can be set by flags or interactive prompt
let selectedRuntimes = [];
if (hasAll) {
  selectedRuntimes = [...ALL_RUNTIMES];
} else {
  if (hasPi) selectedRuntimes.push('pi');
  if (hasOpencode) selectedRuntimes.push('opencode');
  if (hasClaude) selectedRuntimes.push('claude');
  if (hasAntigravity) selectedRuntimes.push('antigravity');
  if (hasCodex) selectedRuntimes.push('codex');
}

// Keep copied helpers, local-patch ownership and uninstall on the same narrow payload.
function isInstalledScript(name) {
  return name.startsWith('fvs-') || name === 'FvsKernelAudit.lean';
}

// Helper to get directory name for a runtime (used for local/project installs)
function getDirName(runtime) {
  if (runtime === 'pi') return '.pi';
  if (runtime === 'opencode') return '.opencode';
  if (runtime === 'antigravity') return '.agents/plugins/fvs';
  if (runtime === 'codex') return '.codex';
  return '.claude';
}

/**
 * Convert an installed resource prefix to an absolute shell path, optionally in
 * $HOME-relative form for replacing $HOME/.claude/ references in bash code blocks.
 * Callers use these references inside double quotes. Local resources must not
 * depend on the later shell cwd; escape literal shell characters in the suffix.
 * Insert computed prefixes with a replace callback: directory names may contain
 * JavaScript replacement tokens such as $& or $'.
 */
function toHomePrefix(pathPrefix) {
  const home = os.homedir().replace(/\\/g, '/');
  const normalized = path.resolve(pathPrefix).replace(/\\/g, '/') + '/';
  const underHome = normalized.startsWith(home + '/');
  const literal = underHome ? normalized.slice(home.length) : normalized;
  const escaped = literal.replace(/[\\"$`]/g, '\\$&');
  return (underHome ? '$HOME' : '') + escaped;
}

/**
 * Get the config directory path relative to home directory for a runtime
 * Used for templating hooks that use path.join(homeDir, '<configDir>', ...)
 * @param {string} runtime - 'claude', 'opencode', 'antigravity', or 'codex'
 * @param {boolean} isGlobal - Whether this is a global install
 */
function getConfigDirFromHome(runtime, isGlobal) {
  if (!isGlobal) {
    // Local installs use the same dir name pattern
    return `'${getDirName(runtime)}'`;
  }
  // Global installs - OpenCode uses XDG path structure
  if (runtime === 'opencode') {
    // OpenCode: ~/.config/opencode -> '.config', 'opencode'
    // Return as comma-separated for path.join() replacement
    return "'.config', 'opencode'";
  }
  if (runtime === 'antigravity') return "'.gemini/config/plugins/fvs'";
  if (runtime === 'codex') return "'.codex'";
  return "'.claude'";
}

/**
 * Get the global config directory for OpenCode
 * OpenCode follows XDG Base Directory spec and uses ~/.config/opencode/
 * Priority: OPENCODE_CONFIG_DIR > dirname(OPENCODE_CONFIG) > XDG_CONFIG_HOME/opencode > ~/.config/opencode
 */
function getOpencodeGlobalDir() {
  // 1. Explicit OPENCODE_CONFIG_DIR env var
  if (process.env.OPENCODE_CONFIG_DIR) {
    return expandTilde(process.env.OPENCODE_CONFIG_DIR);
  }

  // 2. OPENCODE_CONFIG env var (use its directory)
  if (process.env.OPENCODE_CONFIG) {
    return path.dirname(expandTilde(process.env.OPENCODE_CONFIG));
  }

  // 3. XDG_CONFIG_HOME/opencode
  if (process.env.XDG_CONFIG_HOME) {
    return path.join(expandTilde(process.env.XDG_CONFIG_HOME), 'opencode');
  }

  // 4. Default: ~/.config/opencode (XDG default)
  return path.join(os.homedir(), '.config', 'opencode');
}

/**
 * Get the global config directory for a runtime
 * @param {string} runtime - 'claude', 'opencode', 'antigravity', or 'codex'
 * @param {string|null} explicitDir - Explicit directory from --config-dir flag
 */
function getGlobalDir(runtime, explicitDir = null) {
  if (runtime === 'pi') {
    // Pi owns this path; --config-dir never redirects its package settings.
    return path.join(os.homedir(), '.pi', 'agent');
  }

  if (runtime === 'codex') {
    // Codex: --config-dir > CODEX_HOME > ~/.codex
    if (explicitDir) {
      return expandTilde(explicitDir);
    }
    if (process.env.CODEX_HOME) {
      return expandTilde(process.env.CODEX_HOME);
    }
    return path.join(os.homedir(), '.codex');
  }

  if (runtime === 'opencode') {
    // For OpenCode, --config-dir overrides env vars
    if (explicitDir) {
      return expandTilde(explicitDir);
    }
    return getOpencodeGlobalDir();
  }

  if (runtime === 'antigravity') {
    // Antigravity: --config-dir names agy's config root (default ~/.gemini/config);
    // FVS is one native plugin inside it.
    const root = explicitDir ? expandTilde(explicitDir) : path.join(os.homedir(), '.gemini', 'config');
    return path.join(root, 'plugins', 'fvs');
  }

  // Claude Code: --config-dir > CLAUDE_CONFIG_DIR > ~/.claude
  if (explicitDir) {
    return expandTilde(explicitDir);
  }
  if (process.env.CLAUDE_CONFIG_DIR) {
    return expandTilde(process.env.CLAUDE_CONFIG_DIR);
  }
  return path.join(os.homedir(), '.claude');
}

const banner = '\n' +
  orange + '  ███████╗██╗   ██╗███████╗\n' +
  '  ██╔════╝██║   ██║██╔════╝\n' +
  '  █████╗  ██║   ██║███████╗\n' +
  '  ██╔══╝  ╚██╗ ██╔╝╚════██║\n' +
  '  ██║      ╚████╔╝ ███████║\n' +
  '  ╚═╝       ╚═══╝  ╚══════╝' + reset + '\n' +
  '\n' +
  '  Formal Verification Skills ' + dim + 'v' + pkg.version + reset + '\n' +
  '  Code your Rust in Peace\n';

// Parse --config-dir argument
function parseConfigDirArg() {
  const configDirIndex = args.findIndex(arg => arg === '--config-dir' || arg === '-c');
  if (configDirIndex !== -1) {
    const nextArg = args[configDirIndex + 1];
    // Error if --config-dir is provided without a value or next arg is another flag
    if (!nextArg || nextArg.startsWith('-')) {
      console.error(`  ${yellow}--config-dir requires a path argument${reset}`);
      process.exit(1);
    }
    return nextArg;
  }
  // Also handle --config-dir=value format
  const configDirArg = args.find(arg => arg.startsWith('--config-dir=') || arg.startsWith('-c='));
  if (configDirArg) {
    const value = configDirArg.split('=')[1];
    if (!value) {
      console.error(`  ${yellow}--config-dir requires a non-empty path${reset}`);
      process.exit(1);
    }
    return value;
  }
  return null;
}
const explicitConfigDir = parseConfigDirArg();
const hasHelp = args.includes('--help') || args.includes('-h');
const forceStatusline = args.includes('--force-statusline');
const allowDowngrade = args.includes('--allow-downgrade');

// SemVer 2.0.0 precedence of a against b: 1, 0 or -1, or null when either is not a valid version. A prerelease
// sorts below its release and above every lower version; numbers compare exactly. Same comparison as
// hooks/fvs-check-update.js and the update command.
function semverCompare(a, b) {
  const id = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
  const re = new RegExp("^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-(" + id + "(?:\\." + id + ")*))?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$");
  const parse = (v) => { const m = re.exec(String(v).trim()); return m && [BigInt(m[1]), BigInt(m[2]), BigInt(m[3]), m[4] ? m[4].split(".") : []]; };
  const x = parse(a), y = parse(b);
  if (!x || !y) return null;
  const cmp = (s, t) => (s > t) - (s < t);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return cmp(x[i], y[i]);
  const p = x[3], q = y[3];
  if (!p.length || !q.length) return cmp(!p.length, !q.length);
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    if (p[i] === undefined || q[i] === undefined) return p[i] === undefined ? -1 : 1;
    if (p[i] === q[i]) continue;
    const pn = /^\d+$/.test(p[i]), qn = /^\d+$/.test(q[i]);
    return pn && qn ? cmp(BigInt(p[i]), BigInt(q[i])) : pn !== qn ? (pn ? -1 : 1) : cmp(p[i], q[i]);
  }
  return 0;
}

// Refuse, before anything is written, to replace an installed FVS that is newer than this installer, or one whose
// version metadata exists but cannot be read as a valid version. VERSION is read first; without it, the file
// manifest's version. Only when neither file exists is it a fresh install.
function refuseDowngrade(runtime, isGlobal) {
  if (allowDowngrade) return;
  const target = isGlobal ? getGlobalDir(runtime, explicitConfigDir) : path.join(process.cwd(), getDirName(runtime));
  let file = path.join(target, 'fv-skills', 'VERSION'), installed = null;
  try { installed = fs.readFileSync(file, 'utf8').trim(); } catch (error) {
    if (error.code === 'ENOENT') {
      file = path.join(target, MANIFEST_NAME);
      try { installed = JSON.parse(fs.readFileSync(file, 'utf8')).version ?? null; } catch (manifestError) {
        if (manifestError.code === 'ENOENT') return;
      }
    }
  }
  const order = typeof installed === 'string' ? semverCompare(installed, pkg.version) : null;
  if (order === null) {
    throw new Error(`Cannot read a valid installed FVS version from ${file}. Nothing was changed. ` +
      'Check that install, or pass --allow-downgrade to replace it anyway.');
  }
  if (order === 1) {
    throw new Error(`Installed FVS ${installed} is newer than this installer (${pkg.version}) at ${target}. Nothing was changed. ` +
      `Use npx fv-skills-baif@${installed} to keep it, or pass --allow-downgrade to replace it.`);
  }
}

// Refuse, before any Pi install or removal, to replace a pinned Pi FVS with a lower or unverified version. Pi
// records the source of each package; a floating source already tracks npm latest, while a prerelease install is
// pinned to its exact version. With --pi-conflict move, the opposite-scope pin is checked too.
function refusePiDowngrade(adapter, plan) {
  if (allowDowngrade) return;
  const scopes = adapter.scopes(), floating = `npm:${PI_PACKAGE_NAME}`;
  const target = plan.isGlobal ? 'user' : 'project', other = plan.isGlobal ? 'project' : 'user';
  for (const source of [...scopes[target], ...(plan.conflict === 'move' ? scopes[other] : [])]) {
    if (source === floating) continue;
    const installed = source.slice(floating.length + 1);
    if (semverCompare(installed, installed) === null) {
      throw new Error(`Pi has FVS pinned as ${source}, which cannot be compared with the requested version. Nothing was changed. ` +
        'Pass --allow-downgrade to replace it anyway.');
    }
    if (plan.version === 'latest') {
      throw new Error(`Pi has FVS pinned at ${installed}; the floating npm latest is not verified to be newer. Nothing was changed. ` +
        'Pass --pi-version with an exact newer version, or --allow-downgrade.');
    }
    if (semverCompare(installed, plan.version) === 1) {
      throw new Error(`Pi FVS ${installed} is newer than the requested ${plan.version}. Nothing was changed. ` +
        'Pass --allow-downgrade to replace it.');
    }
  }
}

if (require.main === module) {
  console.log(banner);
}

// Show help if requested
if (require.main === module && hasHelp) {
  console.log(`  ${yellow}Usage:${reset} npx fv-skills-baif [options]\n\n  ${yellow}Options:${reset}\n    ${orange}-g, --global${reset}              Install globally (to config directory)\n    ${orange}-l, --local${reset}               Install locally (to current directory)\n    ${orange}--claude${reset}                  Install for Claude Code only\n    ${orange}--opencode${reset}                Install for OpenCode only\n    ${orange}--antigravity, --agy${reset}      Install for Antigravity (agy) as a native plugin\n    ${orange}--codex${reset}                   Install for Codex only\n    ${orange}--pi${reset}                      Install as a native Pi package only\n    ${orange}--all${reset}                     Install for all runtimes, including Pi\n    ${orange}--pi-version <latest|X.Y.Z>${reset}  Select updateable or pinned Pi package\n    ${orange}--pi-conflict <keep|move>${reset} Resolve an opposite-scope Pi install noninteractively\n    ${orange}-u, --uninstall${reset}           Uninstall FVS (remove all FVS files)\n    ${orange}-c, --config-dir <path>${reset}   Specify custom config directory\n    ${orange}-h, --help${reset}                Show this help message\n    ${orange}--force-statusline${reset}        Replace existing statusline config\n    ${orange}--allow-downgrade${reset}         Replace an installed FVS newer than this installer\n\n  ${yellow}Examples:${reset}\n    ${dim}# Interactive install (prompts for runtime and location)${reset}\n    npx fv-skills-baif\n\n    ${dim}# Install for Claude Code globally${reset}\n    npx fv-skills-baif --claude --global\n\n    ${dim}# Install for Codex globally${reset}\n    npx fv-skills-baif --codex --global\n\n    ${dim}# Install the updateable Pi package globally${reset}\n    npx fv-skills-baif --pi --global\n\n    ${dim}# Pin an exact Pi package in this project${reset}\n    npx fv-skills-baif --pi --local --pi-version ${pkg.version}\n\n    ${dim}# Install for Antigravity globally${reset}\n    npx fv-skills-baif --antigravity --global\n\n    ${dim}# Install for all runtimes globally${reset}\n    npx fv-skills-baif --all --global\n\n    ${dim}# Install to custom config directory${reset}\n    npx fv-skills-baif --claude --global --config-dir ~/.claude-bc\n\n    ${dim}# Install to current project only${reset}\n    npx fv-skills-baif --claude --local\n\n    ${dim}# Uninstall FVS from Claude Code globally${reset}\n    npx fv-skills-baif --claude --global --uninstall\n\n  ${yellow}Notes:${reset}\n    Exact versions must be available in the registry; source version is not publication evidence.\n    The --config-dir option is useful when you have multiple configurations.\n    It takes priority over CLAUDE_CONFIG_DIR / CODEX_HOME environment variables.\n    For Antigravity, --config-dir names agy's config root (default ~/.gemini/config); FVS installs into its plugins/fvs/.\n    Pi uses native fixed user/project settings, so --config-dir is reported and ignored for Pi.\n`);
  process.exit(0);
}

/**
 * Expand ~ to home directory (shell doesn't expand in env vars passed to node)
 */
function expandTilde(filePath) {
  if (filePath && filePath.startsWith('~/')) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

/**
 * Build a hook command path using forward slashes for cross-platform compatibility.
 * On Windows, $HOME is not expanded by cmd.exe/PowerShell, so we use the actual path.
 */
function buildHookCommand(configDir, hookName) {
  // Use forward slashes for Node.js compatibility on all platforms
  const hooksPath = configDir.replace(/\\/g, '/') + '/hooks/' + hookName;
  return `node "${hooksPath}"`;
}

/**
 * Read and parse settings.json, returning empty object if it doesn't exist
 */
function readSettings(settingsPath) {
  if (fs.existsSync(settingsPath)) {
    try {
      return JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    } catch (e) {
      return {};
    }
  }
  return {};
}

/**
 * Write settings.json with proper formatting
 */
function writeSettings(settingsPath, settings) {
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
}

/**
 * Convert Claude Code frontmatter to opencode format
 * - Converts 'allowed-tools:' array to 'permission:' object
 * @param {string} content - Markdown file content with YAML frontmatter
 * @returns {string} - Content with converted frontmatter
 */
// Color name to hex mapping for opencode compatibility
const colorNameToHex = {
  cyan: '#00FFFF',
  red: '#FF0000',
  green: '#00FF00',
  blue: '#0000FF',
  yellow: '#FFFF00',
  magenta: '#FF00FF',
  orange: '#FFA500',
  purple: '#800080',
  pink: '#FFC0CB',
  white: '#FFFFFF',
  black: '#000000',
  gray: '#808080',
  grey: '#808080',
};

// Tool name mapping from Claude Code to OpenCode
// OpenCode uses lowercase tool names; special mappings for renamed tools
const claudeToOpencodeTools = {
  // OpenCode 1.18.31: sanitized server + '_' + sanitized tool; permissions still apply.
  'mcp__lean-lsp__lean_diagnostic_messages': 'lean-lsp_lean_diagnostic_messages',
  'mcp__lean-lsp__lean_goal': 'lean-lsp_lean_goal',
  mcp__ide__getDiagnostics: 'ide_getDiagnostics',
  AskUserQuestion: 'question',
  SlashCommand: 'skill',
  TodoWrite: 'todowrite',
  WebFetch: 'webfetch',
  WebSearch: 'websearch',  // Plugin/MCP - keep for compatibility
};

/**
 * Convert a Claude Code tool name to OpenCode format
 * - Applies special mappings (AskUserQuestion -> question, etc.)
 * - Translates the narrow diagnostic selectors; unrelated MCP tools keep existing spelling
 */
function convertToolName(claudeTool) {
  // Check for special mapping first
  if (claudeToOpencodeTools[claudeTool]) {
    return claudeToOpencodeTools[claudeTool];
  }
  // MCP tools (mcp__*) keep their format
  if (claudeTool.startsWith('mcp__')) {
    return claudeTool;
  }
  // Default: convert to lowercase
  return claudeTool.toLowerCase();
}

/**
 * Convert a Claude Code agent to an Antigravity (agy) plugin agent.
 * agy skips any agent whose `tools:` field is a string, so the comma list becomes
 * a YAML list. The Claude tool names are kept: agy's validator does not check
 * them, and how agy maps them at runtime is unverified. The rest of the role
 * file stays byte-identical.
 */
function convertClaudeToAntigravityAgent(content) {
  if (!content.startsWith('---')) return content;
  const end = content.indexOf('---', 3);
  if (end === -1) return content;
  const frontmatter = content.slice(0, end).replace(/^tools:[ \t]*(\S.*)$/m, (_, list) =>
    'tools:' + list.split(',').map(t => t.trim()).filter(Boolean).map(t => `\n  - ${t}`).join(''));
  return frontmatter + content.slice(end);
}

function convertClaudeToOpencodeFrontmatter(content) {
  // Replace tool name references in content (applies to all files)
  let convertedContent = content;
  convertedContent = convertedContent.replace(/\bAskUserQuestion\b/g, 'question');
  convertedContent = convertedContent.replace(/\bSlashCommand\b/g, 'skill');
  convertedContent = convertedContent.replace(/\bTodoWrite\b/g, 'todowrite');
  // Replace /fvs:command with /fvs-command for opencode (flat command structure)
  convertedContent = convertedContent.replace(/\/fvs:/g, '/fvs-');
  // Replace ~/.claude and $HOME/.claude with OpenCode's config location
  convertedContent = convertedContent.replace(/~\/\.claude\b/g, '~/.config/opencode');
  convertedContent = convertedContent.replace(/\$HOME\/\.claude\b/g, '$HOME/.config/opencode');

  // Check if content has frontmatter
  if (!convertedContent.startsWith('---')) {
    return convertedContent;
  }

  // Find the end of frontmatter
  const endIndex = convertedContent.indexOf('---', 3);
  if (endIndex === -1) {
    return convertedContent;
  }

  const frontmatter = convertedContent.substring(3, endIndex).trim();
  const body = convertedContent.substring(endIndex + 3);

  // Parse frontmatter line by line (simple YAML parsing)
  const lines = frontmatter.split('\n');
  const newLines = [];
  let inAllowedTools = false;
  const allowedTools = [];

  for (const line of lines) {
    const trimmed = line.trim();

    // Detect start of allowed-tools array
    if (trimmed.startsWith('allowed-tools:')) {
      inAllowedTools = true;
      continue;
    }

    // Detect inline tools: field (comma-separated string)
    if (trimmed.startsWith('tools:')) {
      const toolsValue = trimmed.substring(6).trim();
      if (toolsValue) {
        // Parse comma-separated tools
        const tools = toolsValue.split(',').map(t => t.trim()).filter(t => t);
        allowedTools.push(...tools);
      }
      continue;
    }

    // Remove name: field - opencode uses filename for command name
    if (trimmed.startsWith('name:')) {
      continue;
    }

    // Convert color names to hex for opencode
    if (trimmed.startsWith('color:')) {
      const colorValue = trimmed.substring(6).trim().toLowerCase();
      const hexColor = colorNameToHex[colorValue];
      if (hexColor) {
        newLines.push(`color: "${hexColor}"`);
      } else if (colorValue.startsWith('#')) {
        // Validate hex color format (#RGB or #RRGGBB)
        if (/^#[0-9a-f]{3}$|^#[0-9a-f]{6}$/i.test(colorValue)) {
          // Already hex and valid, keep as is
          newLines.push(line);
        }
        // Skip invalid hex colors
      }
      // Skip unknown color names
      continue;
    }

    // Collect allowed-tools items
    if (inAllowedTools) {
      if (trimmed.startsWith('- ')) {
        allowedTools.push(trimmed.substring(2).trim());
        continue;
      } else if (trimmed && !trimmed.startsWith('-')) {
        // End of array, new field started
        inAllowedTools = false;
      }
    }

    // Keep other fields
    if (!inAllowedTools) {
      newLines.push(line);
    }
  }

  // Add tools object if we had allowed-tools or tools
  if (allowedTools.length > 0) {
    newLines.push('tools:');
    for (const tool of allowedTools) {
      newLines.push(`  ${convertToolName(tool)}: true`);
    }
  }

  // Rebuild frontmatter (body already has tool names converted)
  const newFrontmatter = newLines.join('\n').trim();
  return `---\n${newFrontmatter}\n---${body}`;
}

// ── Codex conversion functions ──────────────────────────────────────────────

/**
 * Extract frontmatter and body from markdown content
 */
function extractFrontmatterAndBody(content) {
  if (!content.startsWith('---')) {
    return { frontmatter: null, body: content };
  }

  const endIndex = content.indexOf('---', 3);
  if (endIndex === -1) {
    return { frontmatter: null, body: content };
  }

  return {
    frontmatter: content.substring(3, endIndex).trim(),
    body: content.substring(endIndex + 3),
  };
}

/**
 * Extract a single field value from frontmatter string
 */
function extractFrontmatterField(frontmatter, fieldName) {
  const regex = new RegExp(`^${fieldName}:\\s*(.+)$`, 'm');
  const match = frontmatter.match(regex);
  if (!match) return null;
  return match[1].trim().replace(/^['"]|['"]$/g, '');
}

/**
 * Collapse multi-line text to a single line
 */
function toSingleLine(value) {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * Quote a value for YAML output
 */
function yamlQuote(value) {
  return JSON.stringify(value);
}

/**
 * Convert /fvs:command references to $fvs-command for Codex skill mentions
 */
function convertSlashCommandsToCodexSkillMentions(content) {
  let converted = content.replace(/\/fvs:([a-z0-9-]+)/gi, (_, commandName) => {
    return `$fvs-${String(commandName).toLowerCase()}`;
  });
  converted = converted.replace(/\/fvs-help\b/g, '$fvs-help');
  return converted;
}

/**
 * Convert Claude Code markdown to Codex-compatible markdown.
 *
 * Rewrites the invocation surface only: slash-command mentions become skill
 * mentions and $ARGUMENTS becomes the {{FVS_ARGS}} token. The body's tool calls
 * (AskUserQuestion, Task(...)) are deliberately left intact — the skill adapter
 * header is the contract that instructs the runtime how to translate them, so a
 * blanket word-replace would corrupt prose that mentions those names and strip
 * the surrounding semantics the adapter relies on.
 */
function convertClaudeToCodexMarkdown(content) {
  let converted = convertSlashCommandsToCodexSkillMentions(content);
  converted = converted.replace(/\$ARGUMENTS\b/g, '{{FVS_ARGS}}');
  return converted;
}

/**
 * Generate the Codex skill adapter header for a command-turned-skill.
 *
 * The header is the translation contract the Codex runtime follows when it runs
 * a converted FVS skill: how the skill is invoked, how Claude's AskUserQuestion
 * maps to request_user_input (including multi-select and a fail-closed execute
 * mode), and how Task() maps to spawn_agent. Execute mode is fail-closed by
 * design: when interactive prompting is unavailable, the runtime surfaces the
 * questions and waits rather than silently picking a default and writing
 * artifacts.
 */
function getCodexSkillAdapterHeader(skillName, options = {}) {
  const pluginName = options.pluginName || null;
  const invocation = pluginName ? `$${pluginName}:${skillName}` : `$${skillName}`;
  const dispatchExamples = skillName === 'model-external'
    ? '`fvs-external-modeler`'
    : /(?:^|-)crypto-/.test(skillName)
      ? '`fvs-crypto-thinker`, `fvs-crypto-executor`'
      : '`fvs-researcher`, `fvs-executor`';
  const pluginCompatibility = pluginName
    ? `\n## D. Shared Plugin Syntax\n- This file is shared with Claude Code. On Codex, interpret \`/${pluginName}:<name>\` references as \`$${pluginName}:<name>\`.\n- Treat \`$ARGUMENTS\` in the shared body as \`{{FVS_ARGS}}\`.\n- \`\${CLAUDE_PLUGIN_ROOT}\` is the installed plugin root. If a host leaves that token unexpanded, resolve the plugin root as two directories above this SKILL.md.\n`
    : '';
  const typedDispatchQualification = pluginName
    ? `\n**Requested specialist gate (at dispatch only):** When a workflow requests a named FVS specialist, check BOTH the visible \`spawn_agent\` schema and whether the exact requested \`agent_type\` is advertised there or in a confirmed runtime registry. An \`agent_type\` field alone is not evidence that this role is registered; bundled \`agents/*.md\` are instructions, not registered Codex specialists. If the exact role is registered and \`agent_type\` is available, use typed mapping below WITHOUT a missing-role warning. Otherwise, even if \`agent_type\` is present, warn the user in plain language: Requested FVS specialist <agent-name> is not registered in this Codex session; the bundled Markdown cannot supply typed identity. Do not warn merely for opening help, installing, or mentioning a skill without requesting specialist dispatch. Apply the settings gate below before considering the generic-agent workaround. Never run an installer on the user's behalf.\n`
    : '';
  const typedModelNote = pluginName
    ? 'The marketplace plugin does not install Codex agent TOML; use typed mapping only for an independently registered exact role.'
    : 'Installed agent TOML pins its own effort, which overrides a per-call value; check the pinned effort against the confirmed selection.';
  const fallbackSteps = pluginName
    ? `1. Read \`\${CLAUDE_PLUGIN_ROOT}/agents/<agent-name>.md\` and extract its instructions. If the token is still literal, resolve the path from this SKILL.md as described above.\n2. Only when the settings gate permits generic execution, spawn a generic/default child with those instructions as a role preamble before the task prompt. Do not pass an unregistered \`agent_type\`.\n3. Label output \"generic-agent workaround\". This is NOT equivalent to a registered specialist: the preamble does not assure typed identity, sandbox, model, or reasoning effort.\n4. If required guarantees cannot be honored, stop before dispatch or artifact writes; explain which guarantee is missing. Typed FVS roles currently require the direct Codex installation, a separate complete FVS install: point the user to "Codex specialist roles" in the FVS README and never suggest keeping both channels. Even after switching, confirm exact registration and settings in the runtime.`
    : `1. Resolve your active Codex config root (the directory containing your \`config.toml\`), then read \`agents/<agent-name>.toml\` relative to that root to extract the agent's instructions.\n2. Inject those instructions as a role-preamble into a generic \`spawn_agent(message=...)\` call.\n3. Label results clearly as \"generic-agent workaround\" so the user knows typed guarantees are not in effect.\n4. Where typed dispatch is mandatory for correctness, fail closed and report the schema limitation rather than silently degrading.`;
  return `<codex_skill_adapter>
This block applies only when this shared skill runs in Codex. Claude Code must ignore it and use the
shared workflow body with its native slash-command, question, and subagent semantics.

## A. Skill Invocation
- This skill is invoked by mentioning \`${invocation}\`.
- Treat all user text after \`${invocation}\` as \`{{FVS_ARGS}}\`.
- If no arguments are present, treat \`{{FVS_ARGS}}\` as empty.

## B. AskUserQuestion -> request_user_input Mapping
FVS workflows use \`AskUserQuestion\` (Claude Code syntax). Translate to Codex \`request_user_input\`:

Parameter mapping:
- \`header\` -> \`header\`
- \`question\` -> \`question\`
- Options formatted as \`"Label" -- description\` -> \`{label: "Label", description: "description"}\`
- Generate \`id\` from header: lowercase, replace spaces with underscores

Batched calls:
- \`AskUserQuestion([q1, q2])\` -> single \`request_user_input\` with multiple entries in \`questions[]\`

Multi-select workaround:
- Codex has no \`multiSelect\`. When a question allows multiple selections, do NOT collapse it to a single choice. Use sequential single-selects, or present a numbered freeform list asking the user to enter comma-separated numbers, then collect every selection before proceeding.

Execute mode fallback:
- When \`request_user_input\` is rejected or unavailable (Execute mode), present every \`AskUserQuestion\` call as a plain-text numbered list, then stop and wait for the user's reply. Do NOT pick a default and continue.
- You may proceed without a user answer only when one of these is true:
  (a) the invocation included an explicit non-interactive flag (\`--auto\` or \`--all\`),
  (b) the user has explicitly approved a specific default for this question, or
  (c) the workflow's documented contract says defaults are safe (e.g. autonomous lifecycle paths).
- Do NOT write workflow artifacts (handoff files, spec files, plan files, checkpoint files) until the user has answered the plain-text questions or one of (a)-(c) above applies. Surfacing the questions and waiting is the correct response — silently defaulting and writing artifacts is the failure mode this header exists to prevent.

## C. Task() -> spawn_agent Mapping
FVS workflows use \`Task(...)\` (Claude Code syntax). Translate to Codex collaboration tools:

**Delegation authorization:** Invoking this skill is the user's explicit request for the sub-agent delegation this workflow specifies. Each \`Task(...)\` dispatch in the workflow body, including every pass of a loop, is a skill instruction to spawn a sub-agent with \`spawn_agent\` when the workflow reaches that step; do not wait for the user to ask for sub-agents again, and do not perform a delegated role inline in this session. If \`spawn_agent\` is not visible, discover it with \`tool_search\` first. If sub-agents remain unavailable or disabled, stop before that dispatch, tell the user why, and offer only the workflow's documented alternatives (such as a documented \`--codex\` runner).

**Schema detection (required first step):** Inspect the visible \`spawn_agent\` schema. It may have \`agent_type\` or be generic (no \`agent_type\`); inspect \`model\` and \`reasoning_effort\` fields independently rather than assuming either exists. An available \`agent_type\` field does not establish that a particular FVS role is registered.

Before spawning, inspect the \`spawn_agent\` tool's visible parameter schema to determine which form is active.${typedDispatchQualification}

Selection-capability gate (before manifest confirmation, child dispatch, or artifact writes):
- Check required specialist identity and sandbox against the exact registered role and effective child settings. A generic role preamble cannot meet a mandatory typed identity or sandbox requirement; stop and explain the unavailable guarantee before dispatch or artifact writes.
- On Codex a registered role does not set the child's sandbox: Codex applies a role's model, effort and instructions, never its \`sandbox_mode\`, so the child runs in the parent session's sandbox. Report that sandbox as the child's, never the role file's value, and never call a child read-only when the parent session can write.
- If \`model\` is exposed for this child, pass the requested model. Otherwise compare it with the exact active/inherited Codex model; a different or unconfirmed model is unresolved. Rebuild the manifest around confirmed settings and ask explicitly, choose a capable external runner, or fail before dispatch in noninteractive mode.
- If \`reasoning_effort\` is exposed for this child, pass the requested effort. Otherwise compare it with the confirmed effective installed/runtime default; a different or unconfirmed effort is unresolved and follows the same rebuild/ask-or-fail rule.
- Model and effort are separate values: pass an exact catalog model id and an effort that model lists. A registered role that pins \`model\` or \`reasoning_effort\` (its role description says the setting is locked, or its TOML sets it) overrides the per-call value, so the pinned value is the effective one; if it differs from the confirmed selection it is unresolved.
- Never confirm a requested specialist setting and then omit it with a warning. ${typedModelNote}

Typed mapping (only when the exact requested FVS role is registered AND agent_type is exposed):
- \`Task(subagent_type="X", prompt="Y")\` -> \`spawn_agent(agent_type="X", message="Y")\`
- \`Task(model="...")\` -> pass \`model\` if available for this child; otherwise omit only after the selection-capability gate proves it equals the active/inherited model.
- \`Task(reasoning_effort="...")\` -> pass \`reasoning_effort\` if available for this child and the role does not pin it; otherwise omit only after the gate proves the effective (pinned or default) effort equals the confirmed effort.

Generic-agent workaround (missing exact registered role OR no agent_type field):
If the requested FVS type (${dispatchExamples}, etc.) is not registered, typed dispatch is NOT possible even with an \`agent_type\` field. If the field is absent, typed dispatch is also unavailable. Fallback:
${fallbackSteps}

**Fresh context (typed and generic dispatch):** FVS children start without the parent conversation; put every input the child needs in its message (FVS workflow prompts already inline them). If the schema exposes \`fork_turns\`, pass \`fork_turns: "none"\` (omitting it or passing \`"all"\` forks the full history, which also refuses \`model\` and \`reasoning_effort\` overrides); if it exposes only \`fork_context\`, pass \`fork_context: false\`. If neither is exposed, fresh context is unconfirmed: say so before dispatch, and stop where the workflow requires a fresh child.

Parallel fan-out:
- Spawn multiple agents -> collect agent IDs -> call \`wait_agent(timeout_ms=...)\` (or the runtime's visible wait equivalent) until each completes

Result parsing:
- Look for structured markers in agent output: \`CHECKPOINT\`, \`PLAN COMPLETE\`, \`SUMMARY\`, etc.
- If the runtime exposes an agent cleanup or close tool, use it after collecting each result
${pluginCompatibility}
</codex_skill_adapter>`;
}

/**
 * Convert a Claude Code command to a Codex skill
 * Adds skill adapter header and reformats frontmatter
 */
function convertClaudeCommandToCodexSkill(content, skillName) {
  const converted = convertClaudeToCodexMarkdown(content);
  const { frontmatter, body } = extractFrontmatterAndBody(converted);
  let description = `Run FVS workflow ${skillName}.`;
  if (frontmatter) {
    const maybeDescription = extractFrontmatterField(frontmatter, 'description');
    if (maybeDescription) {
      description = maybeDescription;
    }
  }
  description = toSingleLine(description);
  const shortDescription = description.length > 180 ? `${description.slice(0, 177)}...` : description;
  const adapter = getCodexSkillAdapterHeader(skillName);

  return `---\nname: ${yamlQuote(skillName)}\ndescription: ${yamlQuote(description)}\nmetadata:\n  short-description: ${yamlQuote(shortDescription)}\n---\n\n${adapter}\n\n${body.trimStart()}`;
}

/**
 * Convert Claude Code agent markdown to Codex agent format.
 * Applies base markdown conversions, then adds a <codex_agent_role> header
 * and cleans up frontmatter (removes tools/color fields).
 */
function convertClaudeAgentToCodexAgent(content) {
  let converted = convertClaudeToCodexMarkdown(content);

  const { frontmatter, body } = extractFrontmatterAndBody(converted);
  if (!frontmatter) return converted;

  const name = extractFrontmatterField(frontmatter, 'name') || 'unknown';
  const description = extractFrontmatterField(frontmatter, 'description') || '';
  const tools = extractFrontmatterField(frontmatter, 'tools') || '';

  const roleHeader = `<codex_agent_role>
role: ${name}
tools: ${tools}
purpose: ${toSingleLine(description)}
</codex_agent_role>`;

  const cleanFrontmatter = `---\nname: ${yamlQuote(name)}\ndescription: ${yamlQuote(toSingleLine(description))}\n---`;

  return `${cleanFrontmatter}\n\n${roleHeader}\n${body}`;
}

/**
 * Generate a per-agent .toml config file for Codex.
 *
 * Emits the agent name, description, sandbox_mode, and reasoning effort, then
 * the agent body as developer_instructions. The declared sandbox defaults to
 * read-only for any unmapped name (Codex does not apply a role's sandbox_mode;
 * the child keeps the parent session's sandbox) and the effort defaults to high. No `model`
 * line is emitted: Codex agents inherit the user's selected model, so FVS sets
 * only the reasoning-effort budget.
 */
function generateCodexAgentToml(agentName, agentContent) {
  const { frontmatter, body } = extractFrontmatterAndBody(agentContent);
  const frontmatterText = frontmatter || '';
  const name = extractFrontmatterField(frontmatterText, 'name') || agentName;
  const description = toSingleLine(
    extractFrontmatterField(frontmatterText, 'description') || `FVS agent ${name}`
  );
  const sandboxMode = CODEX_AGENT_SANDBOX[name] || CODEX_AGENT_SANDBOX[agentName] || 'read-only';
  let effort = FVS_CODEX_AGENT_EFFORT[name] || FVS_CODEX_AGENT_EFFORT[agentName] || 'high';
  // Codex accepts minimal|low|medium|high|xhigh; defensively clamp a 'max'
  // value to xhigh should it ever appear (no shipped agent uses 'max').
  if (effort === 'max') effort = 'xhigh';
  const instructions = body.trim();

  const lines = [
    `name = ${JSON.stringify(name)}`,
    `description = ${JSON.stringify(description)}`,
    `sandbox_mode = ${JSON.stringify(sandboxMode)}`,
    `model_reasoning_effort = ${JSON.stringify(effort)}`,
  ];

  if (instructions.includes("'''")) {
    // TOML literal multiline strings have no escape mechanism, so a body that
    // itself contains ''' would terminate the literal early and corrupt the
    // file. Fall back to a basic ("""...""") multiline string with backslash
    // and triple-double-quote escaping. This path loses the raw-backslash
    // benefit, but it keeps the emitted TOML valid and parseable.
    const escaped = instructions
      .replace(/\\/g, '\\\\')
      .replace(/"""/g, '\\"\\"\\"');
    lines.push('developer_instructions = """', escaped, '"""');
  } else {
    // Agent prompts contain raw backslashes in regexes and shell snippets.
    // TOML literal multiline strings preserve them without escape parsing.
    lines.push("developer_instructions = '''", instructions, "'''");
  }
  return lines.join('\n') + '\n';
}

/**
 * Generate the FVS config block for Codex config.toml.
 *
 * Emits only FVS-owned global agent settings. Codex auto-discovers standalone
 * `agents/fvs-*.toml` files, so config.toml must never repeat role declarations
 * or include clone-specific config_file paths.
 *
 * @param {Array<{name: string, description: string}>} agents
 * @param {string} [targetDir] absolute Codex config directory (e.g. ~/.codex)
 */
function generateCodexConfigBlock(agents, targetDir) {
  for (const { name } of agents) {
    // A bare TOML key only accepts [A-Za-z0-9_-]; a name carrying ']', '"',
    // '.', or whitespace would corrupt the table header or the quoted path.
    // Fail closed rather than emit a config Codex will reject.
    if (!/^[A-Za-z0-9_-]+$/.test(name)) {
      throw new Error(`Refusing to emit Codex agent config for unsafe name: ${JSON.stringify(name)}`);
    }
  }
  return [
    FVS_CODEX_MARKER,
    '[agents]',
    FVS_CODEX_CONCURRENCY_COMMENT,
    `${CODEX_AGENT_CONCURRENCY_KEY} = ${CODEX_AGENT_CONCURRENCY_DEFAULT}`,
  ].join('\n');
}

// ── TOML section parsing ─────────────────────────────────────────────────────
//
// A small, multiline-string-aware TOML scanner used to identify table sections
// so the Codex config strip removes only FVS-owned tables and never absorbs an
// adjacent user-authored or GSD-authored table. Quoted keys and `'''`/`"""`
// multiline string bodies are skipped so a `[bracket]`-looking line inside a
// string is not mistaken for a table header.

function splitTomlLines(content) {
  const lines = [];
  let start = 0;
  while (start < content.length) {
    const newlineIndex = content.indexOf('\n', start);
    if (newlineIndex === -1) {
      lines.push({ start, end: content.length, text: content.slice(start), eol: '' });
      break;
    }
    const hasCr = newlineIndex > start && content[newlineIndex - 1] === '\r';
    const end = hasCr ? newlineIndex - 1 : newlineIndex;
    lines.push({ start, end, text: content.slice(start, end), eol: hasCr ? '\r\n' : '\n' });
    start = newlineIndex + 1;
  }
  return lines;
}

function parseTomlBracketHeader(line, array) {
  let i = 0;
  while (i < line.length && /\s/.test(line[i])) i += 1;

  const open = array ? '[[' : '[';
  const close = array ? ']]' : ']';
  if (!line.startsWith(open, i)) return null;

  i += open.length;
  const start = i;

  while (i < line.length) {
    if (line[i] === '\'' || line[i] === '"') {
      const quote = line[i];
      i += 1;
      while (i < line.length) {
        if (quote === '"' && line[i] === '\\') { i += 2; continue; }
        if (line[i] === quote) { i += 1; break; }
        i += 1;
      }
      continue;
    }
    if (line.startsWith(close, i)) {
      const rawPath = line.slice(start, i).trim();
      if (!rawPath) return null;
      return { path: rawPath, array };
    }
    if (line[i] === '#' || line[i] === '\r' || line[i] === '\n') return null;
    i += 1;
  }
  return null;
}

function parseTomlTableHeader(line) {
  return parseTomlBracketHeader(line, true) || parseTomlBracketHeader(line, false);
}

// Track whether a line opens or closes a `'''` / `"""` multiline string so that
// a bracketed line inside such a string is never treated as a table header.
function advanceTomlMultilineStringState(line, state) {
  let i = 0;
  while (i < line.length) {
    if (state === 'literal') {
      const close = line.indexOf('\'\'\'', i);
      if (close === -1) return state;
      i = close + 3;
      state = null;
      continue;
    }
    if (state === 'basic') {
      const close = line.indexOf('"""', i);
      if (close === -1) return state;
      i = close + 3;
      state = null;
      continue;
    }
    const ch = line[i];
    if (ch === '#') return state;
    if (ch === '\'') {
      if (line.startsWith('\'\'\'', i)) { state = 'literal'; i += 3; continue; }
      const close = line.indexOf('\'', i + 1);
      if (close === -1) return state;
      i = close + 1;
      continue;
    }
    if (ch === '"') {
      if (line.startsWith('"""', i)) { state = 'basic'; i += 3; continue; }
      i += 1;
      while (i < line.length) {
        if (line[i] === '\\') { i += 2; continue; }
        if (line[i] === '"') { i += 1; break; }
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return state;
}

/**
 * Split TOML content into ordered table sections.
 *
 * Each section runs from its `[header]` / `[[header]]` line to the next header
 * or EOF, with `array` distinguishing array-of-tables (`[[x]]`) from struct
 * tables (`[x]`). Headers that appear inside a multiline string are ignored.
 */
function getTomlTableSections(content) {
  const lines = splitTomlLines(content);
  const headers = [];
  let multilineState = null;

  for (const line of lines) {
    if (multilineState === null) {
      const header = parseTomlTableHeader(line.text);
      if (header) {
        headers.push({
          path: header.path,
          array: header.array,
          start: line.start,
          headerEnd: line.end + line.eol.length,
        });
      }
    }
    multilineState = advanceTomlMultilineStringState(line.text, multilineState);
  }

  return headers.map((header, index) => ({
    ...header,
    end: index + 1 < headers.length ? headers[index + 1].start : content.length,
  }));
}

function removeContentRanges(content, ranges) {
  const sorted = ranges
    .filter((r) => r && r.start < r.end)
    .sort((a, b) => a.start - b.start);
  if (sorted.length === 0) return content;

  let cleaned = '';
  let cursor = 0;
  for (const range of sorted) {
    if (range.start < cursor) continue;
    cleaned += content.slice(cursor, range.start);
    cursor = range.end;
  }
  cleaned += content.slice(cursor);
  return cleaned;
}

function isCodexAgentConcurrencyAssignment(lineText) {
  return new RegExp(`^\\s*${CODEX_AGENT_CONCURRENCY_KEY}\\s*=\\s*\\d+\\s*(?:#.*)?$`).test(lineText);
}

function stripFvsManagedCodexAgentSettings(content) {
  const agentsSection = getTomlTableSections(content)
    .find((section) => !section.array && section.path === 'agents');
  if (!agentsSection) return content;

  const lines = splitTomlLines(content.slice(agentsSection.headerEnd, agentsSection.end));
  const kept = [];
  let removed = false;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].text.trim() === FVS_CODEX_CONCURRENCY_COMMENT) {
      const next = lines[i + 1];
      if (next && isCodexAgentConcurrencyAssignment(next.text)) {
        removed = true;
        i += 1;
        continue;
      }
    }
    kept.push(lines[i]);
  }
  if (!removed) return content;

  const remaining = joinTomlLines(kept);
  if (!remaining.split(/\r?\n/).some((line) => line.trim() !== '')) {
    return content.slice(0, agentsSection.start) + content.slice(agentsSection.end);
  }
  return content.slice(0, agentsSection.headerEnd) + remaining + content.slice(agentsSection.end);
}

function reconcileFvsCodexAgentSettings(content) {
  const eol = detectLineEnding(content);
  const agentsSection = getTomlTableSections(content)
    .find((section) => !section.array && section.path === 'agents');
  const marker = `${FVS_CODEX_MARKER}${eol}`;

  if (!agentsSection) {
    const base = content.trimEnd();
    const gap = base ? eol + eol : '';
    return `${base}${gap}${marker}[agents]${eol}${FVS_CODEX_CONCURRENCY_COMMENT}${eol}${CODEX_AGENT_CONCURRENCY_KEY} = ${CODEX_AGENT_CONCURRENCY_DEFAULT}${eol}`;
  }

  const body = content.slice(agentsSection.headerEnd, agentsSection.end);
  const hasConcurrency = splitTomlLines(body)
    .some((line) => isCodexAgentConcurrencyAssignment(line.text));
  const before = content.slice(0, agentsSection.start);
  const markerGap = before && !before.endsWith(eol + eol) ? eol : '';
  const withMarker = before + markerGap + marker + content.slice(agentsSection.start);
  if (hasConcurrency) return withMarker;

  const shiftedHeaderEnd = agentsSection.headerEnd + markerGap.length + marker.length;
  const ownedSetting = `${FVS_CODEX_CONCURRENCY_COMMENT}${eol}${CODEX_AGENT_CONCURRENCY_KEY} = ${CODEX_AGENT_CONCURRENCY_DEFAULT}${eol}`;
  return withMarker.slice(0, shiftedHeaderEnd) + ownedSetting + withMarker.slice(shiftedHeaderEnd);
}

function joinTomlLines(lines) {
  return lines.map((line) => line.text + line.eol).join('');
}

function parseCodexHooksFeatureAssignment(lineText) {
  const m = lineText.match(/^\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_]+))\s*=\s*(true|false)(\s*(?:#.*)?)?$/);
  if (!m) return null;
  const key = m[1] || m[2] || m[3];
  if (!isCodexHooksFeatureKey(key)) return null;
  return { key, value: m[4], suffix: m[5] || '' };
}

function parseRootDottedCodexHooksFeatureAssignment(lineText) {
  const m = lineText.match(/^\s*features\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_]+))\s*=\s*(true|false)(\s*(?:#.*)?)?$/);
  if (!m) return null;
  const key = m[1] || m[2] || m[3];
  if (!isCodexHooksFeatureKey(key)) return null;
  return { key, value: m[4], suffix: m[5] || '' };
}

function renderCodexHooksFeatureAssignment(lineText) {
  const indent = (lineText.match(/^\s*/) || [''])[0];
  const parsed = parseCodexHooksFeatureAssignment(lineText);
  return `${indent}${CODEX_HOOKS_FEATURE_KEY} = true${parsed ? parsed.suffix : ''}`;
}

function renderRootDottedCodexHooksFeatureAssignment(lineText) {
  const indent = (lineText.match(/^\s*/) || [''])[0];
  const parsed = parseRootDottedCodexHooksFeatureAssignment(lineText);
  return `${indent}features.${CODEX_HOOKS_FEATURE_KEY} = true${parsed ? parsed.suffix : ''}`;
}

function removeRootCodexHooksFeatureFlags(content) {
  const lines = splitTomlLines(content);
  const firstHeaderIdx = lines.findIndex((line) => parseTomlTableHeader(line.text));
  let changed = false;
  const kept = lines.filter((line, index) => {
    if (firstHeaderIdx !== -1 && index >= firstHeaderIdx) return true;
    if (!parseCodexHooksFeatureAssignment(line.text)) return true;
    changed = true;
    return false;
  });
  return { content: changed ? joinTomlLines(kept) : content, changed };
}

function getCodexFeaturesSection(content) {
  return getTomlTableSections(content)
    .find((section) => !section.array && section.path === CODEX_FEATURES_TABLE);
}

function rewriteRootDottedCodexHooksFeature(content) {
  const lines = splitTomlLines(content);
  const firstHeaderIdx = lines.findIndex((line) => parseTomlTableHeader(line.text));
  let found = false;
  let changed = false;
  const kept = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (firstHeaderIdx !== -1 && i >= firstHeaderIdx) {
      kept.push(line);
      continue;
    }

    if (!parseRootDottedCodexHooksFeatureAssignment(line.text)) {
      kept.push(line);
      continue;
    }

    if (!found) {
      found = true;
      const rendered = renderRootDottedCodexHooksFeatureAssignment(line.text);
      if (rendered !== line.text) changed = true;
      kept.push({ ...line, text: rendered });
    } else {
      changed = true;
    }
  }

  return { content: changed ? joinTomlLines(kept) : content, found, changed };
}

function stripFvsManagedCodexHooksFeature(content) {
  // Self-heal v2.0.1 installs, which wrote the now-invalid root `hooks = true`.
  let cleaned = removeRootCodexHooksFeatureFlags(content).content;
  const featuresSection = getCodexFeaturesSection(cleaned);
  if (!featuresSection) return cleaned;

  const body = cleaned.slice(featuresSection.headerEnd, featuresSection.end);
  const lines = splitTomlLines(body);
  const kept = [];
  let removed = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.text.trim() === FVS_CODEX_HOOKS_FEATURE_COMMENT) {
      removed = true;
      const next = lines[i + 1];
      if (next && parseCodexHooksFeatureAssignment(next.text)) {
        i += 1;
      }
      continue;
    }
    kept.push(line);
  }

  if (!removed) return cleaned;

  const nextBody = joinTomlLines(kept);
  const hasRemainingContent = nextBody.split(/\r?\n/).some((line) => line.trim() !== '');
  if (!hasRemainingContent) {
    return cleaned.slice(0, featuresSection.start) + cleaned.slice(featuresSection.end);
  }

  return cleaned.slice(0, featuresSection.headerEnd) + nextBody + cleaned.slice(featuresSection.end);
}

/**
 * Strip FVS sections from Codex config.toml content.
 *
 * Removes only what FVS owns so a reinstall/uninstall returns the file to its
 * pre-FVS shape: the FVS marker block, FVS-owned global concurrency default,
 * current `[agents.fvs-*]` struct tables, and legacy `[[agents]]` array entries
 * whose `name = "fvs-*"`. User-authored tables and GSD-authored
 * `[agents.gsd-*]` tables are preserved verbatim via a TOML-section parse rather
 * than a regex that could absorb adjacent tables.
 *
 * Returns cleaned content, or null if the file would be empty.
 */
function stripFvsFromCodexConfig(content, { preserveHooksFeature = false } = {}) {
  const eol = detectLineEnding(content);
  const sections = getTomlTableSections(content);

  const removalRanges = sections
    .filter((section) => {
      // Current struct-form tables, e.g. [agents.fvs-executor].
      if (!section.array && /^agents\.fvs-/.test(section.path)) {
        return true;
      }
      // Legacy [[agents]] array-of-tables whose name = "fvs-...". Preserve any
      // user-authored or gsd- entries.
      if (section.array && section.path === 'agents') {
        const body = content.slice(section.headerEnd, section.end);
        const nameMatch = body.match(/^[ \t]*name[ \t]*=[ \t]*["']([^"']+)["']/m);
        return Boolean(nameMatch && /^fvs-/.test(nameMatch[1]));
      }
      return false;
    })
    .map(({ start, end }) => ({ start, end }));

  let cleaned = removeContentRanges(content, removalRanges);

  // Remove the FVS marker line itself plus the blank line that followed it in
  // the FVS-emitted block.
  const hadFvsMarker = cleaned.includes(FVS_CODEX_MARKER);
  if (hadFvsMarker) {
    cleaned = stripFvsManagedCodexAgentSettings(cleaned);
    const markerIndex = cleaned.indexOf(FVS_CODEX_MARKER);
    const before = cleaned.slice(0, markerIndex);
    const after = cleaned
      .slice(markerIndex + FVS_CODEX_MARKER.length)
      .replace(/^[^\n]*\r?\n/, '');
    cleaned = before + after;
  }

  // Remove the FVS-owned hooks feature gate. v2.0.1 emitted an invalid root
  // `hooks = true`; current installs mark their `[features].hooks` insertion so
  // uninstall can remove only the FVS-owned line and preserve user/GSD flags.
  if (hadFvsMarker && !preserveHooksFeature) {
    cleaned = stripFvsManagedCodexHooksFeature(cleaned);
  }

  // Collapse runs of blank lines the removals may have left behind, then
  // re-apply the original file's line ending so a CRLF config is not rewritten
  // with mixed endings. Normalize to LF first, collapse, then map back to the
  // detected EOL for both the blank-line target and the trailing terminator.
  cleaned = cleaned
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!cleaned) return null;
  if (eol === '\r\n') cleaned = cleaned.replace(/\n/g, '\r\n');
  return cleaned + eol;
}

/**
 * Merge FVS config block into an existing or new config.toml.
 *
 * On reinstall this first strips any previously-emitted FVS role declarations
 * and owned defaults via the TOML-aware strip, then reconciles the global
 * `[agents]` setting without overwriting a user-supplied value. The hook feature
 * gate is handled separately by ensureCodexHooksFeature so it can coexist with
 * user/GSD `[features]` settings.
 */
function mergeCodexConfig(configPath, fvsBlock) {
  // Case 1: No config.toml -- create fresh.
  if (!fs.existsSync(configPath)) {
    fs.writeFileSync(configPath, fvsBlock + '\n');
    return;
  }

  const existing = fs.readFileSync(configPath, 'utf8');

  // Strip any prior FVS-owned tables (struct + legacy array) and marker, leaving
  // foreign tables untouched. A null result means the file was FVS-only.
  // Keep the separately-managed hooks feature in place during a reinstall so
  // repeated runs do not churn a user/GSD config's table ordering. Uninstall
  // uses the default stripping mode and removes it when FVS owns the flag.
  const stripped = stripFvsFromCodexConfig(existing, { preserveHooksFeature: true });
  const preserved = stripped === null ? '' : stripped.trimEnd();

  const merged = reconcileFvsCodexAgentSettings(preserved) || fvsBlock + '\n';
  const eol = detectLineEnding(existing);

  fs.writeFileSync(configPath, merged.endsWith(eol) ? merged : merged + eol);
}

// ── Codex hooks subsystem ────────────────────────────────────────────────────
//
// Current Codex CLI dispatches lifecycle events (e.g. SessionStart) from a
// `hooks.json` file in the config dir, gated by a boolean feature flag in
// config.toml. FVS registers a single SessionStart hook that runs the update
// checker. The reconcile preserves any foreign (user- or GSD-authored) entries:
// it removes only FVS-managed entries (matched by hook-script basename) before
// appending exactly one fresh FVS entry, and it writes back into whichever
// hooks.json shape the file already uses.

function detectLineEnding(content) {
  return /\r\n/.test(content) ? '\r\n' : '\n';
}

// Write through a sibling temp file then rename, so a mid-write failure cannot
// truncate an existing config the user depends on to launch their session.
function atomicWriteFileSync(targetPath, data, encoding = 'utf8') {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(targetPath)}.tmp-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, data, encoding);
  fs.renameSync(tmp, targetPath);
}

function tomlEscapeDoubleQuoted(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

// Resolve a stable absolute path to the Node executable, normalizing the
// Homebrew Cellar symlink form to its stable bin/ alias so a node upgrade does
// not orphan the hook command. Returns a JSON-quoted, forward-slashed token, or
// null when process.execPath is unavailable.
function resolveCodexNodeRunner() {
  const execPath = typeof process.execPath === 'string' ? process.execPath : '';
  if (!execPath) return null;
  let stable = execPath;
  if (/^\/usr\/local\/Cellar\/node(@\d+)?\/[^/]+\/bin\/node(\.exe)?$/.test(execPath)) {
    stable = '/usr/local/bin/node';
  } else if (/^\/opt\/homebrew\/Cellar\/node(@\d+)?\/[^/]+\/bin\/node(\.exe)?$/.test(execPath)) {
    stable = '/opt/homebrew/bin/node';
  }
  return JSON.stringify(stable.replace(/\\/g, '/'));
}

function isFvsManagedCodexHookCommand(commandText, configDir) {
  if (typeof commandText !== 'string') return false;
  const normalized = commandText.replace(/\\/g, '/');
  // A mutating caller MUST supply configDir so the directory-containment guard
  // applies; basename-only matching would let a foreign command whose path
  // merely ends in fvs-check-update.js be treated as FVS-managed. Read-only
  // callers may omit it.
  if (typeof configDir === 'string' && configDir.length > 0) {
    const hooksDir = `${path.join(configDir, 'hooks').replace(/\\/g, '/')}/`;
    if (!normalized.includes(hooksDir)) return false;
  }
  for (const basename of FVS_CODEX_MANAGED_HOOK_BASENAMES) {
    const escaped = basename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp('(^|[\\\\/\\s"\'`])' + escaped + '(?=$|[\\s"\'`])');
    if (pattern.test(normalized)) return true;
  }
  return false;
}

// Read hooks.json, drop any prior FVS-managed entries for `eventName`, then
// append exactly one fresh managed entry (unless managedCommand is null, which
// means remove-only). Foreign entries are preserved and the file is ALWAYS
// written back in the nested `{ "hooks": { "<Event>": [...] } }` shape that
// current Codex (0.142.x) requires — the older flat `{ "<Event>": [...] }` shape
// is silently ignored by Codex. A flat top-level table is treated as a legacy
// read source and migrated to nested: the sanitized event table plus any foreign
// top-level event keys (e.g. Stop, PostToolUse, SubagentStart) are rehomed under
// `hooks`, so the written object is exactly `{ hooks: { ...all events... } }`
// (foreign non-event top-level content is preserved at the top level).
// Returns { changed, wrote, path }.
function reconcileCodexHooksJsonEvent(targetDir, eventName, opts = {}) {
  const hooksJsonPath = path.join(targetDir, 'hooks.json');
  const managedCommand = typeof opts.managedCommand === 'string' ? opts.managedCommand : null;
  const commandWindows = typeof opts.commandWindows === 'string' ? opts.commandWindows : null;

  let parsed = {};
  let currentContent = null;
  if (fs.existsSync(hooksJsonPath)) {
    const raw = fs.readFileSync(hooksJsonPath, 'utf8');
    currentContent = raw;
    if (raw.trim()) {
      try {
        parsed = JSON.parse(raw);
      } catch (err) {
        throw new Error(`hooks.json parse failed: ${err && err.message ? err.message : String(err)}`);
      }
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) parsed = {};

  const usesNestedHooksObject =
    parsed.hooks && typeof parsed.hooks === 'object' && !Array.isArray(parsed.hooks);

  // Build the normalized nested event table. Seed it from any existing nested
  // `parsed.hooks` events, then rehome any foreign top-level event keys — a
  // legacy flat table stores events directly at the top level, so migrate them
  // (an already-nested key wins over a same-named flat one).
  const nestedTable = {};
  if (usesNestedHooksObject) {
    for (const [key, value] of Object.entries(parsed.hooks)) nestedTable[key] = value;
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (key === 'hooks') continue;
    if (Array.isArray(value) && !(key in nestedTable)) nestedTable[key] = value;
  }

  const eventEntries = Array.isArray(nestedTable[eventName]) ? nestedTable[eventName] : [];

  let removedManaged = false;
  const sanitizedEntries = [];
  for (const entry of eventEntries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const originalHooks = Array.isArray(entry.hooks) ? entry.hooks : [];
    if (originalHooks.length === 0) {
      sanitizedEntries.push(entry);
      continue;
    }
    const keptHooks = originalHooks.filter((hook) => {
      const cmd = hook && typeof hook === 'object' ? hook.command : null;
      const managed = isFvsManagedCodexHookCommand(cmd, targetDir);
      if (managed) removedManaged = true;
      return !managed;
    });
    if (keptHooks.length === 0) continue;
    sanitizedEntries.push({ ...entry, hooks: keptHooks });
  }

  if (managedCommand) {
    const hookEntry = { type: 'command', command: managedCommand };
    if (commandWindows) hookEntry.commandWindows = commandWindows;
    sanitizedEntries.push({ hooks: [hookEntry] });
  }

  if (sanitizedEntries.length > 0) {
    nestedTable[eventName] = sanitizedEntries;
  } else {
    delete nestedTable[eventName];
  }

  // Assemble the always-nested output. Preserve foreign non-event top-level keys
  // (anything other than `hooks` whose value is not an array) so unrelated
  // user-authored content survives; the event keys themselves live under `hooks`.
  const output = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key === 'hooks') continue;
    if (Array.isArray(value)) continue;
    output[key] = value;
  }
  if (Object.keys(nestedTable).length > 0) {
    output.hooks = nestedTable;
  }

  // When the reconcile empties the whole normalized object (no events, no foreign
  // top-level content) and a file existed on disk, delete it rather than leaving
  // an orphaned `{}` the user never authored. Foreign content keeps at least one
  // key, so this only fires for an FVS-only file. A non-existent file with
  // nothing to write is a no-op.
  if (Object.keys(output).length === 0) {
    if (currentContent !== null) {
      const removed = removedManaged || currentContent.trim() !== '{}';
      fs.unlinkSync(hooksJsonPath);
      return { changed: true, wrote: removed, path: hooksJsonPath, deleted: true };
    }
    return { changed: removedManaged, wrote: false, path: hooksJsonPath };
  }

  const nextContent = `${JSON.stringify(output, null, 2)}\n`;
  const changed = currentContent !== nextContent;
  const shouldWrite = changed && (currentContent !== null || Object.keys(output).length > 0);
  if (shouldWrite) {
    atomicWriteFileSync(hooksJsonPath, nextContent, 'utf8');
  }
  return { changed: changed || removedManaged, wrote: shouldWrite, path: hooksJsonPath };
}

function reconcileCodexHooksJsonSessionStart(targetDir, opts = {}) {
  return reconcileCodexHooksJsonEvent(targetDir, 'SessionStart', opts);
}

// Build the Windows `.cmd` shim that wraps the Node invocation. A bare
// `node.exe <script>` command fails when Codex dispatches hooks through
// Git-Bash's POSIX exec; a `.cmd` shim launched with passthrough args avoids
// that. Returns the shim file path, its rendered body, and the hooks.json
// command token, or null when no runner is available.
function buildCodexHookWindowsShimIR(scriptAbsPath, absoluteRunnerToken) {
  if (!absoluteRunnerToken) return null;
  let interpreter;
  try {
    interpreter = JSON.parse(absoluteRunnerToken);
  } catch {
    interpreter = absoluteRunnerToken;
  }
  const targetAbs = scriptAbsPath.replace(/\\/g, '/');
  const scriptQuoted = JSON.stringify(targetAbs);
  const cmdPath = scriptAbsPath.replace(/\.js$/, '.cmd');
  const hookCommand = JSON.stringify(cmdPath.replace(/\\/g, '/'));
  const runnerQuoted = JSON.stringify(interpreter);
  return {
    cmdPath,
    hookCommand,
    render: () => `@ECHO OFF\r\n@SETLOCAL\r\n@${runnerQuoted} ${scriptQuoted} %*\r\n`,
  };
}

// Rewrite a legacy bare-`node <script>` hook command in a config.toml `[hooks]`
// block to an absolute-node command, so a hook authored under a full-PATH shell
// still launches under Codex's minimal-PATH GUI launch. Only touches commands
// whose script path is FVS-managed and resolves under the config dir's hooks/
// directory; configDir is required so the containment guard applies and no
// foreign command is rewritten by basename alone.
function rewriteLegacyCodexHookBlock(content, absoluteRunnerToken, configDir) {
  if (!content || !absoluteRunnerToken) return { content, changed: false };
  let interpreter;
  try {
    interpreter = JSON.parse(absoluteRunnerToken);
  } catch {
    interpreter = absoluteRunnerToken;
  }
  let changed = false;
  const updated = content.replace(
    /^(command\s*=\s*")node\s+((?:\\"[^"]+\\"|\S+))("\s*)$/gm,
    (full, prefix, scriptToken, suffix) => {
      const quoted = scriptToken.match(/^\\"([\s\S]+)\\"$/);
      const scriptPath = quoted ? quoted[1] : scriptToken;
      if (!isFvsManagedCodexHookCommand(scriptPath, configDir)) return full;
      const desired = tomlEscapeDoubleQuoted(`${interpreter} ${JSON.stringify(scriptPath)}`);
      const current = `${scriptToken}`;
      const next = `${prefix}${desired}${suffix}`;
      if (`${prefix}node ${current}${suffix}` === next) return full;
      changed = true;
      return next;
    },
  );
  return { content: updated, changed: changed || updated !== content };
}

// Migrate older Codex `[hooks]` representations to the two-level nested
// array-of-tables form (`[[hooks.<Event>]]` + `[[hooks.<Event>.hooks]]`) that
// current Codex CLI requires. Handles: a bare `[hooks]` map / single-level
// `[hooks.<Event>]` table, flat `[[hooks]]` array entries (event taken from an
// `event` key), and a single-block `[[hooks.<Event>]]` carrying handler fields
// directly with no `[[hooks.<Event>.hooks]]` sub-table. Returns content
// unchanged when nothing matches.
function migrateCodexHooksMapFormat(content) {
  if (!content) return content;
  const sections = getTomlTableSections(content);
  const segLen = (p) => {
    // Count parsed key segments, ignoring dots inside quoted names.
    let inStr = false; let quote = '';
    let count = p.length ? 1 : 0;
    for (let i = 0; i < p.length; i += 1) {
      const ch = p[i];
      if (inStr) { if (ch === quote) inStr = false; continue; }
      if (ch === '"' || ch === '\'') { inStr = true; quote = ch; continue; }
      if (ch === '.') count += 1;
    }
    return count;
  };

  const legacyMapSections = sections.filter(
    (s) => !s.array && (
      s.path === 'hooks' ||
      (s.path.startsWith('hooks.') && segLen(s.path) === 2 &&
        s.path !== 'hooks.state' && !s.path.startsWith('hooks.state.'))
    ),
  );
  const flatAotSections = sections.filter((s) => s.array && s.path === 'hooks');
  const STALE_HANDLER = /^\s*(?:command|type|timeout|statusMessage)\s*=/m;
  const staleNamespaced = sections.filter((s) => {
    if (!s.array || !s.path.startsWith('hooks.') || segLen(s.path) !== 2) return false;
    const body = content.slice(s.headerEnd, s.end);
    if (!STALE_HANDLER.test(body)) return false;
    const subPath = `${s.path}.hooks`;
    return !sections.some((x) => x.array && x.path === subPath);
  });

  if (legacyMapSections.length === 0 && flatAotSections.length === 0 && staleNamespaced.length === 0) {
    return content;
  }

  const eol = detectLineEnding(content);
  const quoteEvent = (name) => (/^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name));
  const readKeyValueLines = (body, skip = new Set()) => {
    const out = { event: [], handler: [], type: null };
    for (const rawLine of body.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('[')) continue;
      const m = trimmed.match(/^("(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_-]+)\s*=/);
      if (!m) continue;
      let key = m[1];
      if (/^["']/.test(key)) { try { key = JSON.parse(key.replace(/^'/, '"').replace(/'$/, '"')); } catch { key = key.slice(1, -1); } }
      if (skip.has(key)) continue;
      if (key === 'event') { out.type = trimmed.replace(/^[^=]*=\s*/, '').replace(/^["']|["']$/g, ''); continue; }
      if (key === 'matcher') out.event.push(trimmed);
      else out.handler.push(trimmed);
    }
    return out;
  };

  const renderEvent = (eventName, eventLines, handlerLines) => {
    let block = `${eol}[[hooks.${quoteEvent(eventName)}]]${eol}`;
    for (const line of eventLines) block += `${line}${eol}`;
    block += `${eol}[[hooks.${quoteEvent(eventName)}.hooks]]${eol}`;
    const hasType = handlerLines.some((l) => /^type\s*=/.test(l));
    if (!hasType) block += `type = "command"${eol}`;
    for (const line of handlerLines) block += `${line}${eol}`;
    return block;
  };

  const ranges = [];
  let rebuilt = '';

  for (const s of legacyMapSections) {
    ranges.push({ start: s.start, end: s.end });
    const eventName = s.path === 'hooks' ? null : s.path.slice('hooks.'.length);
    const { event, handler } = readKeyValueLines(content.slice(s.headerEnd, s.end));
    if (eventName && (event.length || handler.length)) {
      rebuilt += renderEvent(eventName, event, handler);
    }
  }
  for (const s of flatAotSections) {
    ranges.push({ start: s.start, end: s.end });
    const { event, handler, type } = readKeyValueLines(content.slice(s.headerEnd, s.end), new Set(['event']));
    if (type) rebuilt += renderEvent(type, event, handler);
  }
  for (const s of staleNamespaced) {
    ranges.push({ start: s.start, end: s.end });
    const eventName = s.path.slice('hooks.'.length);
    const { event, handler } = readKeyValueLines(content.slice(s.headerEnd, s.end));
    rebuilt += renderEvent(eventName, event, handler);
  }

  const stripped = removeContentRanges(content, ranges).trimEnd();
  return `${stripped}${rebuilt}${eol}`;
}

// Ensure the FVS SessionStart hook is registered in hooks.json, resolving the
// managed command from the absolute Node runner plus the resolved script path.
// On win32 a `.cmd` shim is written and emitted as commandWindows. Returns the
// reconcile result, or a no-op result when no runner is available.
function ensureCodexHooksJsonSessionStart(targetDir, opts = {}) {
  const platform = opts.platform || process.platform;
  const absoluteRunner = opts.absoluteRunner || null;
  const hooksJsonPath = path.join(targetDir, 'hooks.json');
  if (!absoluteRunner) return { changed: false, wrote: false, path: hooksJsonPath };

  const scriptPath = path.resolve(targetDir, 'hooks', 'fvs-check-update.js').replace(/\\/g, '/');

  let managedCommand;
  let commandWindows;
  if (platform === 'win32') {
    const shimIR = buildCodexHookWindowsShimIR(scriptPath, absoluteRunner);
    if (!shimIR) return { changed: false, wrote: false, path: hooksJsonPath };
    try {
      atomicWriteFileSync(shimIR.cmdPath, shimIR.render(), 'utf8');
    } catch (shimErr) {
      const reason = shimErr && shimErr.message ? shimErr.message : String(shimErr);
      console.warn(
        `  ${yellow}⚠${reset}  Codex Windows hook NOT installed — .cmd shim write failed: ${reason}. ` +
        `Fix the write error and re-run the installer.`,
      );
      return { changed: false, wrote: false, path: hooksJsonPath };
    }
    managedCommand = shimIR.hookCommand;
    commandWindows = shimIR.hookCommand;
  } else {
    managedCommand = `${absoluteRunner} ${JSON.stringify(scriptPath)}`;
  }

  if (!managedCommand) return { changed: false, wrote: false, path: hooksJsonPath };
  return reconcileCodexHooksJsonSessionStart(targetDir, { managedCommand, commandWindows });
}

function removeCodexHooksJsonSessionStart(targetDir) {
  return reconcileCodexHooksJsonSessionStart(targetDir, { managedCommand: null });
}

// Ensure the Codex hooks feature flag is present as `[features].hooks = true`.
// Older FVS versions wrote root-level `hooks = true`, which current Codex parses
// as the hooks config table and rejects; remove that stale shape while inserting
// the valid feature flag.
function ensureCodexHooksFeature(configContent) {
  const original = typeof configContent === 'string' ? configContent : '';
  const rootStripped = removeRootCodexHooksFeatureFlags(original);
  let content = rootStripped.content;
  const eol = content ? detectLineEnding(content) : '\n';

  const featuresSection = getCodexFeaturesSection(content);
  if (featuresSection) {
    const body = content.slice(featuresSection.headerEnd, featuresSection.end);
    const lines = splitTomlLines(body);
    let found = false;
    let changed = rootStripped.changed;
    const kept = [];

    for (const line of lines) {
      const parsed = parseCodexHooksFeatureAssignment(line.text);
      if (!parsed) {
        kept.push(line);
        continue;
      }

      if (!found) {
        found = true;
        const rendered = renderCodexHooksFeatureAssignment(line.text);
        if (rendered !== line.text) changed = true;
        kept.push({ ...line, text: rendered });
      } else {
        changed = true;
      }
    }

    if (found) {
      const next = content.slice(0, featuresSection.headerEnd) +
        joinTomlLines(kept) +
        content.slice(featuresSection.end);
      return { content: next, changed: changed || next !== original };
    }

    const needsLineBreak = featuresSection.end > 0 &&
      !content.slice(0, featuresSection.end).endsWith('\n') &&
      !content.slice(0, featuresSection.end).endsWith('\r\n');
    const insertText = `${needsLineBreak ? eol : ''}${FVS_CODEX_HOOKS_FEATURE_COMMENT}${eol}${CODEX_HOOKS_FEATURE_KEY} = true${eol}`;
    const next = content.slice(0, featuresSection.end) + insertText + content.slice(featuresSection.end);
    return { content: next, changed: true };
  }

  const dotted = rewriteRootDottedCodexHooksFeature(content);
  if (dotted.found) {
    return { content: dotted.content, changed: rootStripped.changed || dotted.changed || dotted.content !== original };
  }

  const featuresBlock = [
    `[${CODEX_FEATURES_TABLE}]`,
    FVS_CODEX_HOOKS_FEATURE_COMMENT,
    `${CODEX_HOOKS_FEATURE_KEY} = true`,
    '',
  ].join(eol);

  if (!content) return { content: featuresBlock, changed: true };

  const firstTable = getTomlTableSections(content)[0];
  if (firstTable) {
    const before = content.slice(0, firstTable.start);
    const after = content.slice(firstTable.start);
    const needsGap = before.length > 0 && !before.endsWith(eol + eol);
    const next = before + (needsGap ? eol : '') + featuresBlock + eol + after;
    return { content: next, changed: true };
  }

  const base = content.trimEnd();
  const needsGap = base.length > 0;
  const next = `${base}${needsGap ? eol + eol : ''}${featuresBlock}`;
  return { content: next, changed: true };
}

function hasEnabledCodexHooksFeature(configContent) {
  if (typeof configContent !== 'string') return false;
  const featuresSection = getCodexFeaturesSection(configContent);
  if (featuresSection) {
    const body = configContent.slice(featuresSection.headerEnd, featuresSection.end);
    for (const line of splitTomlLines(body)) {
      const parsed = parseCodexHooksFeatureAssignment(line.text);
      if (parsed && parsed.value === 'true') return true;
    }
  }

  const lines = splitTomlLines(configContent);
  const firstHeaderIdx = lines.findIndex((line) => parseTomlTableHeader(line.text));
  return lines.some((line, index) => {
    if (firstHeaderIdx !== -1 && index >= firstHeaderIdx) return false;
    const parsed = parseRootDottedCodexHooksFeatureAssignment(line.text);
    return Boolean(parsed && parsed.value === 'true');
  });
}

/**
 * Generate config.toml and per-agent .toml files for Codex.
 * Reads agent .md files from source, extracts metadata, writes .toml configs.
 */
function installCodexConfig(targetDir, agentsSrc) {
  const configPath = path.join(targetDir, 'config.toml');
  const agentsTomlDir = path.join(targetDir, 'agents');
  fs.mkdirSync(agentsTomlDir, { recursive: true });

  const agentEntries = fs.readdirSync(agentsSrc).filter(f => f.startsWith('fvs-') && f.endsWith('.md'));
  const agents = [];

  // Compute the Codex pathPrefix for replacing .claude paths
  const codexPathPrefix = `${targetDir.replace(/\\/g, '/')}/`;

  // Track the .toml files this install owns so stale per-agent configs for
  // agents no longer shipped can be pruned afterward.
  const currentTomlFiles = new Set();

  for (const file of agentEntries) {
    let content = fs.readFileSync(path.join(agentsSrc, file), 'utf8');
    // Replace .claude paths before generating TOML (source files use ~/.claude and $HOME/.claude)
    content = content.replace(/~\/\.claude\//g, () => codexPathPrefix);
    content = content.replace(/\$HOME\/\.claude\//g, () => toHomePrefix(codexPathPrefix));
    const { frontmatter } = extractFrontmatterAndBody(content);
    const name = extractFrontmatterField(frontmatter, 'name') || file.replace('.md', '');
    const description = extractFrontmatterField(frontmatter, 'description') || '';

    agents.push({ name, description: toSingleLine(description) });

    const tomlContent = generateCodexAgentToml(name, content);
    const tomlFile = `${name}.toml`;
    currentTomlFiles.add(tomlFile);
    fs.writeFileSync(path.join(agentsTomlDir, tomlFile), tomlContent);
  }

  // Prune orphan per-agent configs: any fvs-*.toml left from a prior install
  // whose agent is no longer shipped is removed so reinstall regenerates
  // exactly the current set.
  for (const existing of fs.readdirSync(agentsTomlDir)) {
    if (existing.startsWith('fvs-') && existing.endsWith('.toml') && !currentTomlFiles.has(existing)) {
      fs.unlinkSync(path.join(agentsTomlDir, existing));
    }
  }

  const fvsBlock = generateCodexConfigBlock(agents, targetDir);
  mergeCodexConfig(configPath, fvsBlock);

  // Enable the Codex hooks feature flag (canonical key, legacy alias migrated
  // forward) so the SessionStart hook in hooks.json is dispatched. Migrate any
  // legacy `[hooks]` representation to the nested AoT shape first.
  if (fs.existsSync(configPath)) {
    let configContent = fs.readFileSync(configPath, 'utf8');
    const migrated = migrateCodexHooksMapFormat(configContent);
    const migratedChanged = migrated !== configContent;
    if (migratedChanged) configContent = migrated;

    // Rewrite any legacy bare-`node <script>` FVS hook command in a config.toml
    // [hooks] block to the absolute-node form so it still launches under
    // Codex's minimal-PATH GUI launch. Scoped to FVS-managed commands under
    // this config dir's hooks/ directory.
    const runnerToken = resolveCodexNodeRunner();
    const rewritten = rewriteLegacyCodexHookBlock(configContent, runnerToken, targetDir);
    const rewriteChanged = rewritten.changed;
    if (rewriteChanged) configContent = rewritten.content;

    const feature = ensureCodexHooksFeature(configContent);
    if (feature.changed || migratedChanged || rewriteChanged) {
      fs.writeFileSync(configPath, feature.content);
    }
  }

  return agents.length;
}

/**
 * List Codex skill directory names matching a prefix
 */
function listCodexSkillNames(skillsDir, prefix = 'fvs-') {
  if (!fs.existsSync(skillsDir)) return [];
  const entries = fs.readdirSync(skillsDir, { withFileTypes: true });
  return entries
    .filter(entry => entry.isDirectory() && entry.name.startsWith(prefix))
    .filter(entry => fs.existsSync(path.join(skillsDir, entry.name, 'SKILL.md')))
    .map(entry => entry.name)
    .sort();
}

/**
 * Copy commands as Codex skills (skills/fvs-help/SKILL.md structure)
 */
function copyCommandsAsCodexSkills(srcDir, skillsDir, prefix, pathPrefix, runtime) {
  if (!fs.existsSync(srcDir)) {
    return;
  }

  fs.mkdirSync(skillsDir, { recursive: true });

  // Remove previous FVS Codex skills to avoid stale command skills
  const existing = fs.readdirSync(skillsDir, { withFileTypes: true });
  for (const entry of existing) {
    if (entry.isDirectory() && entry.name.startsWith(`${prefix}-`)) {
      fs.rmSync(path.join(skillsDir, entry.name), { recursive: true });
    }
  }

  function recurse(currentSrcDir, currentPrefix) {
    const entries = fs.readdirSync(currentSrcDir, { withFileTypes: true });

    for (const entry of entries) {
      const srcPath = path.join(currentSrcDir, entry.name);
      if (entry.isDirectory()) {
        recurse(srcPath, `${currentPrefix}-${entry.name}`);
        continue;
      }

      if (!entry.name.endsWith('.md')) {
        continue;
      }

      const baseName = entry.name.replace('.md', '');
      const skillName = `${currentPrefix}-${baseName}`;
      const skillDir = path.join(skillsDir, skillName);
      fs.mkdirSync(skillDir, { recursive: true });

      let content = fs.readFileSync(srcPath, 'utf8');
      const globalClaudeRegex = /~\/\.claude\//g;
      const globalClaudeHomeRegex = /\$HOME\/\.claude\//g;
      const localClaudeRegex = /\.\/\.claude\//g;
      const codexDirRegex = /~\/\.codex\//g;
      content = content.replace(globalClaudeRegex, () => pathPrefix);
      content = content.replace(globalClaudeHomeRegex, () => toHomePrefix(pathPrefix));
      content = content.replace(localClaudeRegex, `./${getDirName(runtime)}/`);
      content = content.replace(codexDirRegex, () => pathPrefix);

      content = convertClaudeCommandToCodexSkill(content, skillName);

      fs.writeFileSync(path.join(skillDir, 'SKILL.md'), content);
    }
  }

  recurse(srcDir, prefix);
}

/**
 * Copy commands as Antigravity plugin skills (skills/<command>/SKILL.md).
 * agy loads only the first 24000 bytes of a skill body and several commands are
 * longer, so each SKILL.md is a short stub that points at the full converted
 * command text in skills/<command>/references/<command>.md.
 */
function copyCommandsAsAntigravitySkills(srcDir, skillsDir, pathPrefix) {
  // skillsDir lies inside the FVS-owned plugin root, so it is replaced whole.
  fs.rmSync(skillsDir, { recursive: true, force: true });
  for (const file of fs.readdirSync(srcDir).filter(name => name.endsWith('.md'))) {
    const command = file.slice(0, -'.md'.length);
    const skillDir = path.join(skillsDir, command);
    fs.mkdirSync(path.join(skillDir, 'references'), { recursive: true });
    const content = fs.readFileSync(path.join(srcDir, file), 'utf8')
      .replace(/~\/\.claude\//g, () => pathPrefix)
      .replace(/\$HOME\/\.claude\//g, () => toHomePrefix(pathPrefix))
      .replace(/\.\/\.claude\//g, `./${getDirName('antigravity')}/`);
    fs.writeFileSync(path.join(skillDir, 'references', `${command}.md`), content);
    const { frontmatter } = extractFrontmatterAndBody(content);
    const description = toSingleLine(
      (frontmatter && extractFrontmatterField(frontmatter, 'description')) || `Run FVS workflow ${command}.`);
    const reference = `${pathPrefix}skills/${command}/references/${command}.md`;
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), `---
name: ${command}
description: ${yamlQuote(description)}
---

This is the FVS \`/fvs:${command}\` workflow for Antigravity. Its complete instructions are in a separate file because agy loads only the first 24000 bytes of a skill body.

1. Read \`${reference}\` in full before acting, and follow it as the instructions for this invocation.
2. Treat \`$ARGUMENTS\` in that file as the text the user gave with this invocation, or as empty if none was given.
3. \`AskUserQuestion\` means: ask the user with agy's question tool, or in plain text, and wait for the answer.
4. \`Task(subagent_type="fvs-…")\` means: run that agent from this plugin's \`agents/\` folder as a subagent. If agy cannot apply a requested model or effort for it, say so before dispatch instead of claiming the setting.
`);
  }
}

/**
 * Copy commands to a flat structure for OpenCode
 * OpenCode expects: command/fvs-help.md (invoked as /fvs-help)
 * Source structure: commands/fvs/help.md
 *
 * @param {string} srcDir - Source directory (e.g., commands/fvs/)
 * @param {string} destDir - Destination directory (e.g., command/)
 * @param {string} prefix - Prefix for filenames (e.g., 'fvs')
 * @param {string} pathPrefix - Path prefix for file references
 * @param {string} runtime - Target runtime ('claude' or 'opencode')
 */
function copyFlattenedCommands(srcDir, destDir, prefix, pathPrefix, runtime) {
  if (!fs.existsSync(srcDir)) {
    return;
  }

  // Remove old fvs-*.md files before copying new ones
  if (fs.existsSync(destDir)) {
    for (const file of fs.readdirSync(destDir)) {
      if (file.startsWith(`${prefix}-`) && file.endsWith('.md')) {
        fs.unlinkSync(path.join(destDir, file));
      }
    }
  } else {
    fs.mkdirSync(destDir, { recursive: true });
  }

  const entries = fs.readdirSync(srcDir, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);

    if (entry.isDirectory()) {
      // Recurse into subdirectories, adding to prefix
      // e.g., commands/fvs/debug/start.md -> command/fvs-debug-start.md
      copyFlattenedCommands(srcPath, destDir, `${prefix}-${entry.name}`, pathPrefix, runtime);
    } else if (entry.name.endsWith('.md')) {
      // Flatten: help.md -> fvs-help.md
      const baseName = entry.name.replace('.md', '');
      const destName = `${prefix}-${baseName}.md`;
      const destPath = path.join(destDir, destName);

      let content = fs.readFileSync(srcPath, 'utf8');
      const globalClaudeRegex = /~\/\.claude\//g;
      const globalClaudeHomeRegex = /\$HOME\/\.claude\//g;
      const localClaudeRegex = /\.\/\.claude\//g;
      const opencodeDirRegex = /~\/\.opencode\//g;
      content = content.replace(globalClaudeRegex, () => pathPrefix);
      content = content.replace(globalClaudeHomeRegex, () => toHomePrefix(pathPrefix));
      content = content.replace(localClaudeRegex, `./${getDirName(runtime)}/`);
      content = content.replace(opencodeDirRegex, () => pathPrefix);

      content = convertClaudeToOpencodeFrontmatter(content);

      fs.writeFileSync(destPath, content);
    }
  }
}

/**
 * Recursively copy directory, replacing paths in .md files
 * Deletes existing destDir first to remove orphaned files from previous versions
 * @param {string} srcDir - Source directory
 * @param {string} destDir - Destination directory
 * @param {string} pathPrefix - Path prefix for file references
 * @param {string} runtime - Target runtime ('claude', 'opencode', 'antigravity', 'codex')
 */
function copyWithPathReplacement(srcDir, destDir, pathPrefix, runtime) {
  const isOpencode = runtime === 'opencode';
  const isCodex = runtime === 'codex';
  const dirName = getDirName(runtime);

  // Clean install: remove existing destination to prevent orphaned files
  if (fs.existsSync(destDir)) {
    fs.rmSync(destDir, { recursive: true });
  }
  fs.mkdirSync(destDir, { recursive: true });

  const entries = fs.readdirSync(srcDir, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);

    if (entry.isDirectory()) {
      copyWithPathReplacement(srcPath, destPath, pathPrefix, runtime);
    } else if (entry.name.endsWith('.md')) {
      // Replace ~/.claude/ and $HOME/.claude/ and ./.claude/ with runtime-appropriate paths
      let content = fs.readFileSync(srcPath, 'utf8');
      const globalClaudeRegex = /~\/\.claude\//g;
      const globalClaudeHomeRegex = /\$HOME\/\.claude\//g;
      const localClaudeRegex = /\.\/\.claude\//g;
      content = content.replace(globalClaudeRegex, () => pathPrefix);
      content = content.replace(globalClaudeHomeRegex, () => toHomePrefix(pathPrefix));
      content = content.replace(localClaudeRegex, `./${dirName}/`);

      // Convert frontmatter for opencode compatibility
      if (isOpencode) {
        content = convertClaudeToOpencodeFrontmatter(content);
        fs.writeFileSync(destPath, content);
      } else if (isCodex) {
        content = convertClaudeToCodexMarkdown(content);
        fs.writeFileSync(destPath, content);
      } else {
        fs.writeFileSync(destPath, content);
      }
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

/**
 * Uninstall FVS from the specified directory for a specific runtime
 * Removes only FVS-specific files/directories, preserves user content
 * @param {boolean} isGlobal - Whether to uninstall from global or local
 * @param {string} runtime - Target runtime ('claude', 'opencode', 'antigravity', 'codex')
 */
function uninstall(isGlobal, runtime = 'claude') {
  const dirName = getDirName(runtime);

  // Get the target directory based on runtime and install type
  const targetDir = isGlobal
    ? getGlobalDir(runtime, explicitConfigDir)
    : path.join(process.cwd(), dirName);

  const locationLabel = isGlobal
    ? targetDir.replace(os.homedir(), '~')
    : targetDir.replace(process.cwd(), '.');

  let runtimeLabel = 'Claude Code';
  if (runtime === 'opencode') runtimeLabel = 'OpenCode';
  if (runtime === 'antigravity') runtimeLabel = 'Antigravity';
  if (runtime === 'codex') runtimeLabel = 'Codex';

  console.log(`  Uninstalling FVS from ${orange}${runtimeLabel}${reset} at ${orange}${locationLabel}${reset}\n`);

  const legacyRemoved = runtime === 'antigravity' ? removeLegacyGeminiInstall(isGlobal) : 0;

  // Check if target directory exists
  if (!fs.existsSync(targetDir)) {
    if (legacyRemoved === 0) {
      console.log(`  ${yellow}⚠${reset} Directory does not exist: ${locationLabel}`);
      console.log(`  Nothing to uninstall.\n`);
      return;
    }
  } else if (removeFvsFiles(targetDir, runtime) + legacyRemoved === 0) {
    console.log(`  ${yellow}⚠${reset} No FVS files found to remove.`);
  }

  console.log(`
  ${green}Done!${reset} FVS has been uninstalled from ${runtimeLabel}.
  Your other files and settings have been preserved.
`);
}

/**
 * Remove FVS's own files from an old Gemini CLI install (~/.gemini or
 * <project>/.gemini). Only the fixed FVS names removeFvsFiles handles are
 * touched, so agy's config/ and antigravity* trees under the same root are
 * never read or written.
 */
function removeLegacyGeminiInstall(isGlobal) {
  const root = path.join(isGlobal ? os.homedir() : process.cwd(), '.gemini');
  if (!fs.existsSync(root)) return 0;
  const removed = removeFvsFiles(root, 'legacy-gemini');
  if (removed > 0) {
    console.log(`  ${green}✓${reset} Removed FVS files left by an old Gemini install at ${root.replace(os.homedir(), '~')}\n`);
  }
  return removed;
}

/**
 * Remove FVS-owned files from one config directory and return how many groups
 * were removed. 'legacy-gemini' is an old Gemini CLI install (commands/fvs and
 * settings.json, like Claude Code).
 */
function removeFvsFiles(targetDir, runtime) {
  const isOpencode = runtime === 'opencode';
  const isCodex = runtime === 'codex';
  const isAntigravity = runtime === 'antigravity';
  let removedCount = 0;

  // 1. Remove FVS commands/skills directory
  if (isCodex) {
    // Codex: remove skills/fvs-*/SKILL.md skill directories
    const skillsDir = path.join(targetDir, 'skills');
    if (fs.existsSync(skillsDir)) {
      let skillCount = 0;
      const entries = fs.readdirSync(skillsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() && entry.name.startsWith('fvs-')) {
          fs.rmSync(path.join(skillsDir, entry.name), { recursive: true });
          skillCount++;
        }
      }
      if (skillCount > 0) {
        removedCount++;
        console.log(`  ${green}✓${reset} Removed ${skillCount} Codex skills`);
      }
    }

    // Codex: also remove commands/fvs/ (slash commands)
    const fvsCommandsDir = path.join(targetDir, 'commands', 'fvs');
    if (fs.existsSync(fvsCommandsDir)) {
      fs.rmSync(fvsCommandsDir, { recursive: true });
      removedCount++;
      console.log(`  ${green}✓${reset} Removed commands/fvs/`);
    }

    // Codex: remove FVS agent .toml config files
    const codexAgentsDir = path.join(targetDir, 'agents');
    if (fs.existsSync(codexAgentsDir)) {
      const tomlFiles = fs.readdirSync(codexAgentsDir);
      let tomlCount = 0;
      for (const file of tomlFiles) {
        if (file.startsWith('fvs-') && file.endsWith('.toml')) {
          fs.unlinkSync(path.join(codexAgentsDir, file));
          tomlCount++;
        }
      }
      if (tomlCount > 0) {
        removedCount++;
        console.log(`  ${green}✓${reset} Removed ${tomlCount} agent .toml configs`);
      }
    }

    // Codex: clean FVS sections from config.toml
    const configPath = path.join(targetDir, 'config.toml');
    if (fs.existsSync(configPath)) {
      const content = fs.readFileSync(configPath, 'utf8');
      const cleaned = stripFvsFromCodexConfig(content);
      if (cleaned === null) {
        // File is empty after stripping -- delete it
        fs.unlinkSync(configPath);
        removedCount++;
        console.log(`  ${green}✓${reset} Removed config.toml (was FVS-only)`);
      } else if (cleaned !== content) {
        fs.writeFileSync(configPath, cleaned);
        removedCount++;
        console.log(`  ${green}✓${reset} Cleaned FVS sections from config.toml`);
      }
    }
  } else if (isOpencode) {
    // OpenCode: remove command/fvs-*.md files
    const commandDir = path.join(targetDir, 'command');
    if (fs.existsSync(commandDir)) {
      const files = fs.readdirSync(commandDir);
      for (const file of files) {
        if (file.startsWith('fvs-') && file.endsWith('.md')) {
          fs.unlinkSync(path.join(commandDir, file));
          removedCount++;
        }
      }
      console.log(`  ${green}✓${reset} Removed FVS commands from command/`);
    }
  } else if (isAntigravity) {
    // Antigravity: the plugin's skills/, plugin.json and hooks.json are FVS-owned
    for (const name of ['skills', 'plugin.json', 'hooks.json']) {
      const file = path.join(targetDir, name);
      if (fs.existsSync(file)) {
        fs.rmSync(file, { recursive: true });
        removedCount++;
        console.log(`  ${green}✓${reset} Removed ${name}`);
      }
    }
  } else {
    // Claude Code & an old Gemini install: remove commands/fvs/ directory
    const fvsCommandsDir = path.join(targetDir, 'commands', 'fvs');
    if (fs.existsSync(fvsCommandsDir)) {
      fs.rmSync(fvsCommandsDir, { recursive: true });
      removedCount++;
      console.log(`  ${green}✓${reset} Removed commands/fvs/`);
    }
  }

  // 2. Remove fv-skills directory
  const fvSkillsDir = path.join(targetDir, 'fv-skills');
  if (fs.existsSync(fvSkillsDir)) {
    fs.rmSync(fvSkillsDir, { recursive: true });
    removedCount++;
    console.log(`  ${green}✓${reset} Removed fv-skills/`);
  }

  // 3. Remove FVS agents (fvs-*.md files only)
  const agentsDir = path.join(targetDir, 'agents');
  if (fs.existsSync(agentsDir)) {
    const files = fs.readdirSync(agentsDir);
    let agentCount = 0;
    for (const file of files) {
      if (file.startsWith('fvs-') && file.endsWith('.md')) {
        fs.unlinkSync(path.join(agentsDir, file));
        agentCount++;
      }
    }
    if (agentCount > 0) {
      removedCount++;
      console.log(`  ${green}✓${reset} Removed ${agentCount} FVS agents`);
    }
  }

  // 4. Remove FVS hooks. Codex carries only the update-check hook (wired as
  // SessionStart in hooks.json), plus its Windows .cmd shim; the statusline is
  // Claude-only. Other runtimes carry both hook scripts in settings.json.
  if (isCodex) {
    // Remove the FVS SessionStart entry from hooks.json, preserving any
    // foreign (user/GSD) entries.
    const hooksJsonPath = path.join(targetDir, 'hooks.json');
    if (fs.existsSync(hooksJsonPath)) {
      try {
        const result = removeCodexHooksJsonSessionStart(targetDir);
        if (result.wrote) {
          removedCount++;
          console.log(`  ${green}✓${reset} Removed FVS SessionStart hook from hooks.json`);
        }
      } catch (e) {
        // A malformed hooks.json is the user's to fix; do not abort uninstall.
      }
    }

    const hooksDir = path.join(targetDir, 'hooks');
    if (fs.existsSync(hooksDir)) {
      const codexHookFiles = ['fvs-check-update.js', 'fvs-check-update.cmd'];
      let hookCount = 0;
      for (const hook of codexHookFiles) {
        const hookPath = path.join(hooksDir, hook);
        if (fs.existsSync(hookPath)) {
          fs.unlinkSync(hookPath);
          hookCount++;
        }
      }
      if (hookCount > 0) {
        removedCount++;
        console.log(`  ${green}✓${reset} Removed ${hookCount} FVS Codex hook file(s)`);
      }
    }
  } else {
    const hooksDir = path.join(targetDir, 'hooks');
    if (fs.existsSync(hooksDir)) {
      const fvsHooks = ['fvs-statusline.js', 'fvs-check-update.js'];
      let hookCount = 0;
      for (const hook of fvsHooks) {
        const hookPath = path.join(hooksDir, hook);
        if (fs.existsSync(hookPath)) {
          fs.unlinkSync(hookPath);
          hookCount++;
        }
      }
      if (hookCount > 0) {
        removedCount++;
        console.log(`  ${green}✓${reset} Removed ${hookCount} FVS hooks`);
      }
    }
  }

  // 5. Remove the installed FVS script/helper payload
  const scriptsUninstallDir = path.join(targetDir, 'scripts');
  if (fs.existsSync(scriptsUninstallDir)) {
    const scriptFiles = fs.readdirSync(scriptsUninstallDir);
    let scriptCount = 0;
    for (const file of scriptFiles) {
      if (isInstalledScript(file)) {
        fs.unlinkSync(path.join(scriptsUninstallDir, file));
        scriptCount++;
      }
    }
    // Remove dir if empty
    if (fs.readdirSync(scriptsUninstallDir).length === 0) {
      fs.rmdirSync(scriptsUninstallDir);
    }
    if (scriptCount > 0) {
      removedCount++;
      console.log(`  ${green}✓${reset} Removed ${scriptCount} FVS scripts`);
    }
  }

  // 6. Remove FVS package.json (CommonJS mode marker) -- skip for Codex
  if (!isCodex) {
    const pkgJsonPath = path.join(targetDir, 'package.json');
    if (fs.existsSync(pkgJsonPath)) {
      try {
        const content = fs.readFileSync(pkgJsonPath, 'utf8').trim();
        // Only remove if it's our minimal CommonJS marker
        if (content === '{"type":"commonjs"}') {
          fs.unlinkSync(pkgJsonPath);
          removedCount++;
          console.log(`  ${green}✓${reset} Removed FVS package.json`);
        }
      } catch (e) {
        // Ignore read errors
      }
    }
  }

  // 7. Clean up settings.json (remove FVS hooks and statusline). Codex and
  // Antigravity have no FVS settings.json surface — their hooks live in hooks.json.
  if (!isCodex && !isAntigravity) {
    const settingsPath = path.join(targetDir, 'settings.json');
    if (fs.existsSync(settingsPath)) {
      let settings = readSettings(settingsPath);
      let settingsModified = false;

      // Remove FVS statusline if it references our hook
      if (settings.statusLine && settings.statusLine.command &&
          settings.statusLine.command.includes('fvs-statusline')) {
        delete settings.statusLine;
        settingsModified = true;
        console.log(`  ${green}✓${reset} Removed FVS statusline from settings`);
      }

      // Remove FVS hooks from SessionStart
      if (settings.hooks && settings.hooks.SessionStart) {
        const before = settings.hooks.SessionStart.length;
        settings.hooks.SessionStart = settings.hooks.SessionStart.filter(entry => {
          if (entry.hooks && Array.isArray(entry.hooks)) {
            // Filter out FVS hooks
            const hasFvsHook = entry.hooks.some(h =>
              h.command && (h.command.includes('fvs-check-update') || h.command.includes('fvs-statusline'))
            );
            return !hasFvsHook;
          }
          return true;
        });
        if (settings.hooks.SessionStart.length < before) {
          settingsModified = true;
          console.log(`  ${green}✓${reset} Removed FVS hooks from settings`);
        }
        // Clean up empty array
        if (settings.hooks.SessionStart.length === 0) {
          delete settings.hooks.SessionStart;
        }
        // Clean up empty hooks object
        if (Object.keys(settings.hooks).length === 0) {
          delete settings.hooks;
        }
      }

      // An old Gemini install enabled experimental agents for FVS's sub-agents
      if (runtime === 'legacy-gemini' && settings.experimental?.enableAgents === true) {
        delete settings.experimental.enableAgents;
        if (Object.keys(settings.experimental).length === 0) delete settings.experimental;
        settingsModified = true;
        console.log(`  ${green}✓${reset} Removed experimental.enableAgents from settings`);
      }

      if (settingsModified) {
        writeSettings(settingsPath, settings);
        removedCount++;
      }
    }
  }

  // 8. For OpenCode, clean up permissions from opencode.json
  if (isOpencode) {
    const opencodeConfigDir = getOpencodeGlobalDir();
    const configPath = path.join(opencodeConfigDir, 'opencode.json');
    if (fs.existsSync(configPath)) {
      try {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        let modified = false;

        // Remove FVS permission entries
        if (config.permission) {
          for (const permType of ['read', 'external_directory']) {
            if (config.permission[permType]) {
              const keys = Object.keys(config.permission[permType]);
              for (const key of keys) {
                if (key.includes('fv-skills')) {
                  delete config.permission[permType][key];
                  modified = true;
                }
              }
              // Clean up empty objects
              if (Object.keys(config.permission[permType]).length === 0) {
                delete config.permission[permType];
              }
            }
          }
          if (Object.keys(config.permission).length === 0) {
            delete config.permission;
          }
        }

        if (modified) {
          fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
          removedCount++;
          console.log(`  ${green}✓${reset} Removed FVS permissions from opencode.json`);
        }
      } catch (e) {
        // Ignore JSON parse errors
      }
    }
  }

  // 9. Antigravity: drop the manifest and update cache, then the emptied plugin
  // directory. Local patches are never removed.
  if (isAntigravity) {
    for (const rel of [MANIFEST_NAME, 'cache/fvs-update-check.json']) {
      const file = path.join(targetDir, rel);
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    for (const rel of ['agents', 'hooks', 'cache', '.']) {
      const directory = path.join(targetDir, rel);
      if (fs.existsSync(directory) && fs.readdirSync(directory).length === 0) fs.rmdirSync(directory);
    }
    const patchesDir = path.join(targetDir, PATCHES_DIR_NAME);
    if (fs.existsSync(patchesDir)) {
      console.log(`  ${yellow}ℹ${reset} Kept local patches at ${patchesDir.replace(os.homedir(), '~')}`);
    }
  }

  return removedCount;
}

/**
 * Parse JSONC (JSON with Comments) by stripping comments and trailing commas.
 * OpenCode supports JSONC format via jsonc-parser, so users may have comments.
 * This is a lightweight inline parser to avoid adding dependencies.
 */
function parseJsonc(content) {
  // Strip BOM if present
  if (content.charCodeAt(0) === 0xFEFF) {
    content = content.slice(1);
  }

  // Remove single-line and block comments while preserving strings
  let result = '';
  let inString = false;
  let i = 0;
  while (i < content.length) {
    const char = content[i];
    const next = content[i + 1];

    if (inString) {
      result += char;
      // Handle escape sequences
      if (char === '\\' && i + 1 < content.length) {
        result += next;
        i += 2;
        continue;
      }
      if (char === '"') {
        inString = false;
      }
      i++;
    } else {
      if (char === '"') {
        inString = true;
        result += char;
        i++;
      } else if (char === '/' && next === '/') {
        // Skip single-line comment until end of line
        while (i < content.length && content[i] !== '\n') {
          i++;
        }
      } else if (char === '/' && next === '*') {
        // Skip block comment
        i += 2;
        while (i < content.length - 1 && !(content[i] === '*' && content[i + 1] === '/')) {
          i++;
        }
        i += 2; // Skip closing */
      } else {
        result += char;
        i++;
      }
    }
  }

  // Remove trailing commas before } or ]
  result = result.replace(/,(\s*[}\]])/g, '$1');

  return JSON.parse(result);
}

/**
 * Configure OpenCode permissions to allow reading FVS reference docs
 * This prevents permission prompts when FVS accesses the fv-skills directory
 * @param {boolean} isGlobal - Whether this is a global or local install
 */
function configureOpencodePermissions(isGlobal = true) {
  // For local installs, use ./.opencode/opencode.json
  // For global installs, use ~/.config/opencode/opencode.json
  const opencodeConfigDir = isGlobal
    ? getOpencodeGlobalDir()
    : path.join(process.cwd(), '.opencode');
  const configPath = path.join(opencodeConfigDir, 'opencode.json');

  // Ensure config directory exists
  fs.mkdirSync(opencodeConfigDir, { recursive: true });

  // Read existing config or create empty object
  let config = {};
  if (fs.existsSync(configPath)) {
    try {
      const content = fs.readFileSync(configPath, 'utf8');
      config = parseJsonc(content);
    } catch (e) {
      // Cannot parse - DO NOT overwrite user's config
      console.log(`  ${yellow}⚠${reset} Could not parse opencode.json - skipping permission config`);
      console.log(`    ${dim}Reason: ${e.message}${reset}`);
      console.log(`    ${dim}Your config was NOT modified. Fix the syntax manually if needed.${reset}`);
      return;
    }
  }

  // Ensure permission structure exists
  if (!config.permission) {
    config.permission = {};
  }

  // Build the FVS path using the actual config directory
  // Use ~ shorthand if it's in the default location, otherwise use full path
  const defaultConfigDir = path.join(os.homedir(), '.config', 'opencode');
  const fvsPath = opencodeConfigDir === defaultConfigDir
    ? '~/.config/opencode/fv-skills/*'
    : `${opencodeConfigDir.replace(/\\/g, '/')}/fv-skills/*`;

  let modified = false;

  // Configure read permission
  if (!config.permission.read || typeof config.permission.read !== 'object') {
    config.permission.read = {};
  }
  if (config.permission.read[fvsPath] !== 'allow') {
    config.permission.read[fvsPath] = 'allow';
    modified = true;
  }

  // Configure external_directory permission (the safety guard for paths outside project)
  if (!config.permission.external_directory || typeof config.permission.external_directory !== 'object') {
    config.permission.external_directory = {};
  }
  if (config.permission.external_directory[fvsPath] !== 'allow') {
    config.permission.external_directory[fvsPath] = 'allow';
    modified = true;
  }

  if (!modified) {
    return; // Already configured
  }

  // Write config back
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
  console.log(`  ${green}✓${reset} Configured read permission for FVS docs`);
}

/**
 * Verify a directory exists and contains files
 */
function verifyInstalled(dirPath, description) {
  if (!fs.existsSync(dirPath)) {
    console.error(`  ${yellow}✗${reset} Failed to install ${description}: directory not created`);
    return false;
  }
  try {
    const entries = fs.readdirSync(dirPath);
    if (entries.length === 0) {
      console.error(`  ${yellow}✗${reset} Failed to install ${description}: directory is empty`);
      return false;
    }
  } catch (e) {
    console.error(`  ${yellow}✗${reset} Failed to install ${description}: ${e.message}`);
    return false;
  }
  return true;
}

/**
 * Verify a file exists
 */
function verifyFileInstalled(filePath, description) {
  if (!fs.existsSync(filePath)) {
    console.error(`  ${yellow}✗${reset} Failed to install ${description}: file not created`);
    return false;
  }
  return true;
}

// ──────────────────────────────────────────────────────
// Local Patch Persistence
// ──────────────────────────────────────────────────────

const PATCHES_DIR_NAME = 'fvs-local-patches';
const MANIFEST_NAME = 'fvs-file-manifest.json';

/**
 * Compute SHA256 hash of file contents
 */
function contentHash(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function fileHash(filePath) {
  return contentHash(fs.readFileSync(filePath));
}

/**
 * Recursively collect all files in dir with their hashes
 */
function generateManifest(dir, baseDir) {
  if (!baseDir) baseDir = dir;
  const manifest = {};
  if (!fs.existsSync(dir)) return manifest;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Cannot safely preserve symlink: ${fullPath}`);
    const relPath = path.relative(baseDir, fullPath).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      Object.assign(manifest, generateManifest(fullPath, baseDir));
    } else if (entry.isFile()) {
      manifest[relPath] = fileHash(fullPath);
    } else throw new Error(`Unsupported local patch file: ${fullPath}`);
  }
  return manifest;
}

// Inventory the same namespaces that installation removes or replaces, including
// added skill directories without SKILL.md and generated Codex agent mirrors.
function ownedFileHashes(configDir, runtime) {
  const files = {};
  const collect = rel => {
    const file = path.join(configDir, rel);
    let parent = file;
    while (parent !== configDir) {
      if (fs.lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`Cannot safely preserve symlink: ${parent}`);
      parent = path.dirname(parent);
    }
    if (!fs.existsSync(file)) return;
    if (fs.statSync(file).isDirectory()) {
      for (const [name, digest] of Object.entries(generateManifest(file))) files[`${rel}/${name}`] = digest;
    } else files[rel] = fileHash(file);
  };
  collect('fv-skills');
  if (runtime === 'claude') collect('commands/fvs');
  if (runtime === 'antigravity') for (const rel of ['skills', 'plugin.json', 'hooks.json']) collect(rel);
  for (const [dir, match] of [
    ['skills', name => runtime === 'codex' && name.startsWith('fvs-')],
    ['command', name => runtime === 'opencode' && /^fvs-.*\.md$/.test(name)],
    ['agents', name => /^fvs-.*\.(md|toml)$/.test(name)],
    ['hooks', name => /^fvs-.*\.js$/.test(name)],
    ['scripts', isInstalledScript],
  ]) {
    const directory = path.join(configDir, dir);
    if (fs.existsSync(directory)) {
      if (fs.lstatSync(directory).isSymbolicLink()) throw new Error(`Cannot safely preserve symlink: ${directory}`);
      for (const name of fs.readdirSync(directory)) if (match(name)) collect(`${dir}/${name}`);
    }
  }
  if (runtime !== 'codex') collect('package.json');
  return files;
}

/**
 * Write file manifest after installation for future modification detection
 */
function writeManifest(configDir, runtime = 'claude') {
  const manifest = { version: pkg.version, runtime, timestamp: new Date().toISOString(),
    files: ownedFileHashes(configDir, runtime) };
  fs.writeFileSync(path.join(configDir, MANIFEST_NAME), JSON.stringify(manifest, null, 2));
  return manifest;
}

function matchesGeneratedCodexAgentToml(configDir, rel, digest) {
  if (!/^agents\/fvs-.*\.toml$/.test(rel)) return false;
  const markdownPath = path.join(configDir, rel.replace(/\.toml$/, '.md'));
  if (!fs.existsSync(markdownPath)) return false;
  const converted = fs.readFileSync(markdownPath, 'utf8');
  const { frontmatter, body } = extractFrontmatterAndBody(converted);
  if (!frontmatter || !/<codex_agent_role>/.test(body)) return false;
  const originalBody = body.replace(/^\s*<codex_agent_role>[\s\S]*?<\/codex_agent_role>\s*/, '');
  const reconstructed = `---\n${frontmatter}\n---\n\n${originalBody}`;
  const agentName = path.basename(rel, '.toml');
  return contentHash(generateCodexAgentToml(agentName, reconstructed)) === digest;
}

/**
 * Detect user-modified FVS files by comparing against install manifest.
 * Backs up modified files to fvs-local-patches/ for reapply after update.
 */
function saveLocalPatches(configDir, runtime = 'claude') {
  fs.mkdirSync(configDir, { recursive: true });
  configDir = fs.realpathSync(configDir);
  const manifestPath = path.join(configDir, MANIFEST_NAME);
  // An unreadable baseline must stop the update before any destructive copy.
  const manifest = fs.existsSync(manifestPath)
    ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : { version: 'unknown', files: {} };
  if (!manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
    throw new Error('Invalid FVS manifest; repair it before updating. Existing files were preserved.');
  }
  const current = ownedFileHashes(configDir, runtime);
  const modified = Object.keys(current).filter(rel => {
    if (current[rel] === manifest.files[rel]) return false;
    if (!Object.prototype.hasOwnProperty.call(manifest.files, rel) && runtime === 'codex' &&
        matchesGeneratedCodexAgentToml(configDir, rel, current[rel])) return false;
    return true;
  });
  const patchesDir = path.join(configDir, PATCHES_DIR_NAME);
  if (fs.lstatSync(patchesDir, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error('Local patch directory is a symlink; refusing to update');
  }
  const metaPath = path.join(patchesDir, 'backup-meta.json');
  const prior = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : null;
  const sources = new Map();
  const addBundle = (directory, meta) => {
    const hashes = generateManifest(directory);
    delete hashes['backup-meta.json'];
    const listed = new Set(meta?.files ?? []);
    const pending = new Set(meta?.pending ?? meta?.files ?? Object.keys(hashes));
    for (const rel of listed) {
      if (!Object.prototype.hasOwnProperty.call(hashes, rel)) throw new Error(`Missing backed-up patch: ${rel}; refusing to update`);
      if (meta.hashes?.[rel] && meta.hashes[rel] !== hashes[rel]) {
        throw new Error(`Backed-up patch changed: ${rel}; inspect it before updating`);
      }
    }
    for (const rel of Object.keys(hashes)) {
      if (meta && !listed.has(rel)) {
        console.warn(`  Unlisted local patch recovered: ${rel}`);
        pending.add(rel);
      }
      if (pending.has(rel)) {
        sources.set(rel, { file: path.join(directory, rel), kind: meta?.kinds?.[rel] ?? 'legacy' });
      }
    }
  };
  if (prior?.bundle) {
    if (!/^bundles\/bundle-[a-zA-Z0-9-]+$/.test(prior.bundle)) throw new Error('Invalid local patch bundle path');
    const directory = path.join(patchesDir, prior.bundle);
    if (fs.realpathSync(directory) !== directory) throw new Error('Local patch bundle is redirected');
    addBundle(directory, prior);
  } else if (fs.existsSync(patchesDir)) {
    // Old flat bundles may have files omitted by overwritten backup-meta.json.
    for (const entry of fs.readdirSync(patchesDir, { withFileTypes: true })) {
      if (['backup-meta.json', 'bundles'].includes(entry.name)) continue;
      const source = path.join(patchesDir, entry.name);
      if (entry.isSymbolicLink()) throw new Error(`Cannot safely preserve symlink: ${source}`);
      const hashes = entry.isDirectory() ? generateManifest(source) : { '': fileHash(source) };
      for (const name of Object.keys(hashes)) {
        const rel = name ? `${entry.name}/${name}` : entry.name;
        if (!prior?.files?.includes(rel)) console.warn(`  Unlisted local patch recovered: ${rel}`);
        sources.set(rel, { file: path.join(patchesDir, rel), kind: 'legacy' });
      }
    }
    for (const rel of prior?.files ?? []) {
      if (!sources.has(rel)) throw new Error(`Missing backed-up patch: ${rel}; refusing to update`);
    }
  }
  for (const rel of modified) sources.set(rel, { file: path.join(configDir, rel),
    kind: Object.prototype.hasOwnProperty.call(manifest.files, rel) ? 'modified' : 'added' });
  if (!sources.size) return [];
  const bundles = path.join(patchesDir, 'bundles');
  if (fs.lstatSync(bundles, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Patch bundles directory is redirected');
  fs.mkdirSync(bundles, { recursive: true });
  const staging = fs.mkdtempSync(path.join(bundles, '.pending-'));
  const bundle = `bundles/bundle-${path.basename(staging).slice(9)}`;
  const meta = { version: 3, bundle, backed_up_at: new Date().toISOString(),
    from_version: manifest.version, files: [...sources.keys()].sort(), pending: [], hashes: {}, kinds: {} };
  meta.pending = [...meta.files];
  for (const rel of meta.files) {
    const dest = path.join(staging, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(sources.get(rel).file, dest);
    meta.hashes[rel] = fileHash(sources.get(rel).file);
    meta.kinds[rel] = sources.get(rel).kind;
    if (fileHash(dest) !== meta.hashes[rel]) throw new Error(`Patch copy verification failed: ${rel}`);
  }
  const json = JSON.stringify(meta, null, 2);
  fs.writeFileSync(path.join(staging, 'backup-meta.json'), json, { flag: 'wx' });
  fs.renameSync(staging, path.join(patchesDir, bundle));
  const pointer = path.join(patchesDir, `.backup-meta-${crypto.randomUUID()}.json`);
  fs.writeFileSync(pointer, json, { flag: 'wx' });
  fs.renameSync(pointer, metaPath);
  console.log(`  Preserved ${meta.files.length} local FVS patches in ${PATCHES_DIR_NAME}/${bundle}`);
  return modified;
}

/**
 * After install, report backed-up patches for user to reapply.
 */
function reportLocalPatches(configDir, runtime = 'claude') {
  const patchesDir = path.join(configDir, PATCHES_DIR_NAME);
  const metaPath = path.join(patchesDir, 'backup-meta.json');
  if (!fs.existsSync(metaPath)) return [];

  let meta;
  try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { return []; }

  const pending = meta.pending ?? meta.files ?? [];
  if (pending.length > 0) {
    const reapplyCommand = runtime === 'opencode'
      ? '/fvs-reapply-patches'
      : runtime === 'codex'
        ? '$fvs-reapply-patches'
        : '/fvs:reapply-patches';
    console.log('');
    console.log('  ' + yellow + 'Local patches detected' + reset + ' (from v' + meta.from_version + '):');
    for (const f of pending) {
      console.log('     ' + orange + f + reset);
    }
    console.log('');
    console.log('  Your modifications are saved in ' + orange + PATCHES_DIR_NAME + '/' + reset);
    console.log('  Run ' + orange + reapplyCommand + reset + ' to merge them into the new version.');
    console.log('  Or manually compare and merge the files.');
    console.log('');
  }
  return pending;
}

/**
 * Read the version field from the prior install manifest (if any).
 * Guarded the same way saveLocalPatches reads the manifest: existsSync gate
 * plus a try/return around JSON.parse, so a missing, old, or malformed/foreign
 * manifest can never throw and abort the install. Returns the prior
 * version string, or null when there is no prior install or the manifest is
 * unreadable.
 */
function readPriorManifestVersion(configDir) {
  const manifestPath = path.join(configDir, MANIFEST_NAME);
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return manifest.version || null;
  } catch {
    return null;
  }
}

/**
 * One-time v1.3.x -> v2.0 migration notice. Fires ONLY when a prior
 * install manifest existed AND its version started with "1.3" — never on a
 * fresh install (no prior manifest) and never on a v2.x reinstall (version
 * does not start with "1.3"). Must be called with the version captured BEFORE
 * writeManifest() overwrites the manifest with the current version.
 *
 * Names the /fvs:plan -> /fvs:fc-plan rename, the removed lean-spec-port /
 * lean-proof-port commands, and the 4 removed legacy v1.0 agents. Deleted and
 * renamed commands/agents self-heal via the existing wipe-recopy and the
 * fvs-*.md pre-copy unlink — this helper adds no deletion surface.
 */
function reportV2Migration(priorVersion) {
  if (!priorVersion || !priorVersion.startsWith('1.3')) return false;
  console.log('');
  console.log('  ' + yellow + 'Upgrading FVS v' + priorVersion + ' -> v2.0' + reset + ' — what changed:');
  console.log('     ' + orange + '/fvs:plan' + reset + ' renamed to ' + orange + '/fvs:fc-plan' + reset + ' (clean break, no alias)');
  console.log('     Removed the cross-language port commands ' + dim + 'lean-spec-port' + reset + ' and ' + dim + 'lean-proof-port' + reset);
  console.log('     Removed 4 legacy v1.0 agents ' + dim + '(fvs-dependency-analyzer, fvs-code-reader,' + reset);
  console.log('     ' + dim + 'fvs-lean-spec-generator, fvs-lean-prover)' + reset);
  console.log('     New bundle routers: ' + dim + '/fvs:aeneas /fvs:fc /fvs:formalise /fvs:context /fvs:manage' + reset);
  console.log('     ' + dim + 'If you locally edited plan.md, it is backed up under its old name in' + reset);
  console.log('     ' + dim + PATCHES_DIR_NAME + '/ — merge it into fc-plan.md manually (no automatic rename).' + reset);
  console.log('');
  return true;
}

/**
 * Install to the specified directory for a specific runtime
 * @param {boolean} isGlobal - Whether to install globally or locally
 * @param {string} runtime - Target runtime ('claude', 'opencode', 'antigravity', 'codex')
 */
function install(isGlobal, runtime = 'claude') {
  const isOpencode = runtime === 'opencode';
  const isAntigravity = runtime === 'antigravity';
  const isCodex = runtime === 'codex';
  const dirName = getDirName(runtime);
  const src = path.join(__dirname, '..');

  // Get the target directory based on runtime and install type
  const targetDir = isGlobal
    ? getGlobalDir(runtime, explicitConfigDir)
    : path.join(process.cwd(), dirName);

  const locationLabel = isGlobal
    ? targetDir.replace(os.homedir(), '~')
    : targetDir.replace(process.cwd(), '.');

  // Path prefix for file references in markdown content
  // For global installs: use full path
  // For local installs: use relative
  const pathPrefix = isGlobal
    ? `${targetDir}/`
    : `./${dirName}/`;

  let runtimeLabel = 'Claude Code';
  if (isOpencode) runtimeLabel = 'OpenCode';
  if (isAntigravity) runtimeLabel = 'Antigravity';
  if (isCodex) runtimeLabel = 'Codex';

  console.log(`  Installing for ${orange}${runtimeLabel}${reset} to ${orange}${locationLabel}${reset}\n`);

  if (isAntigravity) removeLegacyGeminiInstall(isGlobal);

  // Inform user about existing install of the other type (local overrides global)
  if (isGlobal) {
    const localVersionPath = path.join(process.cwd(), dirName, 'fv-skills', 'VERSION');
    if (fs.existsSync(localVersionPath)) {
      const localVer = fs.readFileSync(localVersionPath, 'utf8').trim();
      console.log(`  ${yellow}ℹ${reset} Local FVS install detected (v${localVer}) at ./${dirName}`);
      console.log(`    ${dim}Local install takes priority when running in this project${reset}\n`);
    }
  } else {
    const globalDir = getGlobalDir(runtime, explicitConfigDir);
    const globalVersionPath = path.join(globalDir, 'fv-skills', 'VERSION');
    if (fs.existsSync(globalVersionPath)) {
      const globalVer = fs.readFileSync(globalVersionPath, 'utf8').trim();
      console.log(`  ${yellow}ℹ${reset} Global FVS install detected (v${globalVer}) at ${globalDir.replace(os.homedir(), '~')}`);
      console.log(`    ${dim}This local install takes priority in this project${reset}\n`);
    }
  }

  // Track installation failures
  const failures = [];

  // Capture the prior install's manifest version BEFORE any wipe/recopy or
  // writeManifest() overwrites it — used for the one-time v1.3 -> v2.0 notice.
  const priorManifestVersion = readPriorManifestVersion(targetDir);

  // Save any locally modified FVS files before they get wiped
  saveLocalPatches(targetDir, runtime);

  // OpenCode uses 'command/' (singular) with flat structure
  // Codex uses 'skills/' with skill directories
  // Antigravity uses plugin skills/<command>/SKILL.md stubs
  // Claude Code uses 'commands/' (plural) with nested structure
  if (isAntigravity) {
    const skillsDir = path.join(targetDir, 'skills');
    const fvsSrc = path.join(src, 'commands', 'fvs');
    copyCommandsAsAntigravitySkills(fvsSrc, skillsDir, pathPrefix);
    const expected = fs.readdirSync(fvsSrc).filter(name => name.endsWith('.md')).length;
    const installed = fs.readdirSync(skillsDir)
      .filter(name => fs.existsSync(path.join(skillsDir, name, 'SKILL.md'))).length;
    if (installed === expected) {
      console.log(`  ${green}✓${reset} Installed ${installed} skills to skills/`);
    } else {
      failures.push('skills/*/SKILL.md');
    }
  } else if (isCodex) {
    // Codex: skill directories in skills/ (skills/fvs-help/SKILL.md)
    const skillsDir = path.join(targetDir, 'skills');
    const fvsSrc = path.join(src, 'commands', 'fvs');
    copyCommandsAsCodexSkills(fvsSrc, skillsDir, 'fvs', pathPrefix, runtime);
    const installedSkillNames = listCodexSkillNames(skillsDir);
    if (installedSkillNames.length > 0) {
      console.log(`  ${green}✓${reset} Installed ${installedSkillNames.length} skills to skills/`);
    } else {
      failures.push('skills/fvs-*');
    }

  } else if (isOpencode) {
    // OpenCode: flat structure in command/ directory
    const commandDir = path.join(targetDir, 'command');
    fs.mkdirSync(commandDir, { recursive: true });

    // Copy commands/fvs/*.md as command/fvs-*.md (flatten structure)
    const fvsSrc = path.join(src, 'commands', 'fvs');
    copyFlattenedCommands(fvsSrc, commandDir, 'fvs', pathPrefix, runtime);
    if (verifyInstalled(commandDir, 'command/fvs-*')) {
      const count = fs.readdirSync(commandDir).filter(f => f.startsWith('fvs-')).length;
      console.log(`  ${green}✓${reset} Installed ${count} commands to command/`);
    } else {
      failures.push('command/fvs-*');
    }
  } else {
    // Claude Code: nested structure in commands/ directory
    const commandsDir = path.join(targetDir, 'commands');
    fs.mkdirSync(commandsDir, { recursive: true });

    const fvsSrc = path.join(src, 'commands', 'fvs');
    const fvsDest = path.join(commandsDir, 'fvs');
    copyWithPathReplacement(fvsSrc, fvsDest, pathPrefix, runtime);
    if (verifyInstalled(fvsDest, 'commands/fvs')) {
      console.log(`  ${green}✓${reset} Installed commands/fvs`);
    } else {
      failures.push('commands/fvs');
    }
  }

  // Copy fv-skills content with path replacement
  // This recursively copies all subdirectories including:
  //   - references/, templates/, workflows/ (core FVS content)
  //   - upstream/aeneas/ (pinned upstream documentation snapshot + _sync-meta.json)
  // Scripts (scripts/) are copied separately (no path replacement needed)
  const skillSrc = path.join(src, 'fv-skills');
  const skillDest = path.join(targetDir, 'fv-skills');
  copyWithPathReplacement(skillSrc, skillDest, pathPrefix, runtime);
  if (verifyInstalled(skillDest, 'fv-skills')) {
    console.log(`  ${green}✓${reset} Installed fv-skills`);
  } else {
    failures.push('fv-skills');
  }

  // The Aeneas sync command cannot operate without its mapping metadata. A
  // recursive directory copy can otherwise look successful even when a
  // packaging omission drops this single non-Markdown file, so verify both
  // presence and the minimum schema explicitly (#29).
  const syncMetaDest = path.join(skillDest, 'upstream', 'aeneas', '_sync-meta.json');
  if (!verifyFileInstalled(syncMetaDest, 'Aeneas sync metadata')) {
    failures.push('fv-skills/upstream/aeneas/_sync-meta.json');
  } else {
    try {
      const syncMeta = JSON.parse(fs.readFileSync(syncMetaDest, 'utf8'));
      if (
        typeof syncMeta.upstream_source !== 'string' ||
        !Array.isArray(syncMeta.mapping) ||
        syncMeta.mapping.length === 0 ||
        !syncMeta.tactic_renames ||
        typeof syncMeta.tactic_renames !== 'object'
      ) {
        throw new Error('missing upstream_source, mapping entries, or tactic_renames');
      }
      console.log(`  ${green}✓${reset} Verified Aeneas sync metadata`);
    } catch (e) {
      console.error(`  ${yellow}✗${reset} Invalid Aeneas sync metadata: ${e.message}`);
      failures.push('fv-skills/upstream/aeneas/_sync-meta.json (invalid)');
    }
  }

  // Copy agents to agents directory
  const agentsSrc = path.join(src, 'agents');
  if (fs.existsSync(agentsSrc)) {
    const agentsDest = path.join(targetDir, 'agents');
    fs.mkdirSync(agentsDest, { recursive: true });

    // Remove old FVS agents (fvs-*.md) before copying new ones
    for (const file of fs.readdirSync(agentsDest)) {
      if (file.startsWith('fvs-') && file.endsWith('.md')) {
        fs.unlinkSync(path.join(agentsDest, file));
      }
    }

    // Copy new agents
    const agentEntries = fs.readdirSync(agentsSrc, { withFileTypes: true });
    for (const entry of agentEntries) {
      if (entry.isFile() && entry.name.endsWith('.md')) {
        let content = fs.readFileSync(path.join(agentsSrc, entry.name), 'utf8');
        // Replace ~/.claude/ and $HOME/.claude/ with runtime-appropriate paths
        content = content.replace(/~\/\.claude\//g, () => pathPrefix);
        content = content.replace(/\$HOME\/\.claude\//g, () => toHomePrefix(pathPrefix));
        // Convert frontmatter for runtime compatibility
        if (isOpencode) {
          content = convertClaudeToOpencodeFrontmatter(content);
        } else if (isCodex) {
          content = convertClaudeAgentToCodexAgent(content);
        } else if (isAntigravity) {
          content = convertClaudeToAntigravityAgent(content);
        }
        fs.writeFileSync(path.join(agentsDest, entry.name), content);
      }
    }
    if (verifyInstalled(agentsDest, 'agents')) {
      console.log(`  ${green}✓${reset} Installed agents`);
    } else {
      failures.push('agents');
    }
  }

  // Copy scripts (Python tools like fvs-kb-query.py)
  const scriptsSrc = path.join(src, 'scripts');
  if (fs.existsSync(scriptsSrc)) {
    const scriptsDest = path.join(targetDir, 'scripts');
    fs.mkdirSync(scriptsDest, { recursive: true });

    const scriptEntries = fs.readdirSync(scriptsSrc, { withFileTypes: true });
    // saveLocalPatches has already backed up edited files, so retired FVS scripts can go now.
    // Other files in the folder are not FVS payload and stay.
    const shipped = new Set(scriptEntries.filter(entry => entry.isFile() && isInstalledScript(entry.name)).map(entry => entry.name));
    for (const entry of fs.readdirSync(scriptsDest, { withFileTypes: true })) {
      if (!entry.isDirectory() && isInstalledScript(entry.name) && !shipped.has(entry.name)) {
        fs.unlinkSync(path.join(scriptsDest, entry.name));
      }
    }
    for (const entry of scriptEntries) {
      if (entry.isFile() && isInstalledScript(entry.name)) {
        fs.copyFileSync(path.join(scriptsSrc, entry.name), path.join(scriptsDest, entry.name));
      }
    }
    if (verifyInstalled(scriptsDest, 'scripts')) {
      console.log(`  ${green}✓${reset} Installed scripts`);
    } else {
      failures.push('scripts');
    }
  }

  // Write VERSION file
  const versionDest = path.join(targetDir, 'fv-skills', 'VERSION');
  fs.writeFileSync(versionDest, pkg.version);
  if (verifyFileInstalled(versionDest, 'VERSION')) {
    console.log(`  ${green}✓${reset} Wrote VERSION (${pkg.version})`);
  } else {
    failures.push('VERSION');
  }

  if (!isCodex) {
    // Write package.json to force CommonJS mode for FVS scripts
    // Prevents "require is not defined" errors when project has "type": "module"
    // Node.js walks up looking for package.json - this stops inheritance from project
    const pkgJsonDest = path.join(targetDir, 'package.json');
    fs.writeFileSync(pkgJsonDest, '{"type":"commonjs"}\n');
    console.log(`  ${green}✓${reset} Wrote package.json (CommonJS mode)`);

    // Copy hooks from dist/ (bundled with dependencies)
    // Template paths for the target runtime (replaces '.claude' with correct config dir)
    const hooksSrc = path.join(src, 'hooks', 'dist');
    if (fs.existsSync(hooksSrc)) {
      const hooksDest = path.join(targetDir, 'hooks');
      fs.mkdirSync(hooksDest, { recursive: true });
      const hookEntries = fs.readdirSync(hooksSrc);
      const configDirReplacement = getConfigDirFromHome(runtime, isGlobal);
      for (const entry of hookEntries) {
        const srcFile = path.join(hooksSrc, entry);
        if (fs.statSync(srcFile).isFile()) {
          const destFile = path.join(hooksDest, entry);
          // Template .js files to replace '.claude' with runtime-specific config dir
          if (entry.endsWith('.js')) {
            let content = fs.readFileSync(srcFile, 'utf8');
            content = content.replace(/'\.claude'/g, configDirReplacement);
            fs.writeFileSync(destFile, content);
          } else {
            fs.copyFileSync(srcFile, destFile);
          }
        }
      }
      if (verifyInstalled(hooksDest, 'hooks')) {
        console.log(`  ${green}✓${reset} Installed hooks (bundled)`);
      } else {
        failures.push('hooks');
      }
    }
  }

  if (failures.length > 0) {
    console.error(`\n  ${yellow}Installation incomplete!${reset} Failed: ${failures.join(', ')}`);
    process.exit(1);
  }

  // Report any backed-up local patches
  reportLocalPatches(targetDir, runtime);

  // One-time v1.3.x -> v2.0 migration notice (fires only on that transition)
  reportV2Migration(priorManifestVersion);

  // Codex: generate config.toml and per-agent .toml files, register the
  // SessionStart hook in hooks.json, then return early.
  if (isCodex) {
    const agentCount = installCodexConfig(targetDir, agentsSrc);
    console.log(`  ${green}✓${reset} Generated config.toml with ${agentCount} agent roles`);
    console.log(`  ${green}✓${reset} Generated ${agentCount} agent .toml config files`);

    // Copy the update-check hook script (the only FVS hook with a Codex event
    // target) and register it as a SessionStart hook in hooks.json. The
    // statusline has no Codex surface and is not installed here.
    const codexHooksSrc = path.join(src, 'hooks', 'dist');
    const checkUpdateSrc = path.join(codexHooksSrc, 'fvs-check-update.js');
    if (fs.existsSync(checkUpdateSrc)) {
      const hooksDest = path.join(targetDir, 'hooks');
      fs.mkdirSync(hooksDest, { recursive: true });
      const configDirReplacement = getConfigDirFromHome(runtime, isGlobal);
      let hookContent = fs.readFileSync(checkUpdateSrc, 'utf8');
      hookContent = hookContent.replace(/'\.claude'/g, configDirReplacement);
      fs.writeFileSync(path.join(hooksDest, 'fvs-check-update.js'), hookContent);

      const codexNodeRunner = resolveCodexNodeRunner();
      if (!codexNodeRunner) {
        console.warn(`  ${yellow}⚠${reset}  Skipped Codex SessionStart hook — Node executable path unavailable.`);
      } else {
        const hookWrite = ensureCodexHooksJsonSessionStart(targetDir, {
          absoluteRunner: codexNodeRunner,
          platform: process.platform,
        });
        if (hookWrite.wrote) {
          console.log(`  ${green}✓${reset} Configured Codex SessionStart hook (hooks.json)`);
        } else {
          console.log(`  ${green}✓${reset} Verified Codex SessionStart hook (hooks.json)`);
        }
      }
    }

    writeManifest(targetDir, runtime);
    return { settingsPath: null, settings: null, statuslineCommand: null, runtime };
  }

  // Antigravity: write the plugin manifest and the plugin's own hooks.json, then
  // return early; agy's settings.json is never read or written.
  if (isAntigravity) {
    const manifest = { name: 'fvs', description: FVS_PLUGIN_DESCRIPTION, version: pkg.version, displayName: 'FVS' };
    fs.writeFileSync(path.join(targetDir, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n');
    console.log(`  ${green}✓${reset} Wrote plugin.json`);
    if (fs.existsSync(path.join(targetDir, 'hooks', 'fvs-check-update.js'))) {
      // agy runs hook commands from the folder holding hooks.json: the plugin root.
      const hooks = { 'fvs-check-update': { SessionStart: [{ type: 'command', command: 'node hooks/fvs-check-update.js' }] } };
      fs.writeFileSync(path.join(targetDir, 'hooks.json'), JSON.stringify(hooks, null, 2) + '\n');
      console.log(`  ${green}✓${reset} Configured SessionStart update check (hooks.json)`);
    }
    writeManifest(targetDir, runtime);
    return { settingsPath: null, settings: null, statuslineCommand: null, runtime };
  }

  // Configure statusline and hooks in settings.json
  const settingsPath = path.join(targetDir, 'settings.json');
  const settings = readSettings(settingsPath);
  const statuslineCommand = isGlobal
    ? buildHookCommand(targetDir, 'fvs-statusline.js')
    : 'node ' + dirName + '/hooks/fvs-statusline.js';
  const updateCheckCommand = isGlobal
    ? buildHookCommand(targetDir, 'fvs-check-update.js')
    : 'node ' + dirName + '/hooks/fvs-check-update.js';

  // Configure SessionStart hook for update checking (skip for opencode)
  if (!isOpencode) {
    if (!settings.hooks) {
      settings.hooks = {};
    }
    if (!settings.hooks.SessionStart) {
      settings.hooks.SessionStart = [];
    }

    const hasFvsUpdateHook = settings.hooks.SessionStart.some(entry =>
      entry.hooks && entry.hooks.some(h => h.command && h.command.includes('fvs-check-update'))
    );

    if (!hasFvsUpdateHook) {
      settings.hooks.SessionStart.push({
        hooks: [
          {
            type: 'command',
            command: updateCheckCommand
          }
        ]
      });
      console.log(`  ${green}✓${reset} Configured update check hook`);
    }
  }

  writeManifest(targetDir, runtime);
  return { settingsPath, settings, statuslineCommand, runtime };
}

/**
 * Apply statusline config, then print completion message
 */
function finishInstall(settingsPath, settings, statuslineCommand, shouldInstallStatusline, runtime = 'claude', isGlobal = true) {
  const isOpencode = runtime === 'opencode';
  const isCodex = runtime === 'codex';

  if (shouldInstallStatusline && settingsPath && !isOpencode) {
    settings.statusLine = {
      type: 'command',
      command: statuslineCommand
    };
    console.log(`  ${green}✓${reset} Configured statusline`);
  }

  // Write settings when runtime supports settings.json
  if (settingsPath) {
    writeSettings(settingsPath, settings);
  }

  // Configure OpenCode permissions
  if (isOpencode) {
    configureOpencodePermissions(isGlobal);
  }

  let program = 'Claude Code';
  if (runtime === 'opencode') program = 'OpenCode';
  if (runtime === 'antigravity') program = 'Antigravity';
  if (runtime === 'codex') program = 'Codex';

  let command = '/fvs:help';
  if (isOpencode) command = '/fvs-help';
  if (isCodex) command = '$fvs-help';

  console.log(`
  ${green}Done!${reset} Launch ${program} and run ${orange}${command}${reset}.
`);
}

/**
 * Handle statusline configuration with optional prompt
 */
function handleStatusline(settings, isGlobal, isInteractive, callback) {
  const hasExisting = settings.statusLine != null;

  if (!hasExisting) {
    callback(true);
    return;
  }

  // Detect GSD statusline
  const isGsdStatusline = settings.statusLine.command &&
    settings.statusLine.command.includes('gsd-statusline');
  if (isGsdStatusline) {
    if (isGlobal) {
      // Global: keep GSD's statusline to avoid overhead in non-FVS repos
      console.log(`  ${green}✓${reset} GSD statusline detected, keeping it.`);
      callback(false);
    } else {
      // Local: install FVS statusline (it delegates to GSD internally, appends FVS state)
      console.log(`  ${green}✓${reset} GSD statusline detected, FVS will wrap it locally.`);
      callback(true);
    }
    return;
  }

  if (forceStatusline) {
    callback(true);
    return;
  }

  if (!isInteractive) {
    console.log(`  ${yellow}⚠${reset} Skipping statusline (already configured)`);
    console.log(`    Use ${orange}--force-statusline${reset} to replace\n`);
    callback(false);
    return;
  }

  const existingCmd = settings.statusLine.command || settings.statusLine.url || '(custom)';

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });

  console.log(`
  ${yellow}⚠${reset} Existing statusline detected\n
  Your current statusline:
    ${dim}command: ${existingCmd}${reset}

  FVS includes a statusline showing:
    • Model name
    • Current task (from todo list)
    • Context window usage (color-coded)

  ${orange}1${reset}) Keep existing
  ${orange}2${reset}) Replace with FVS statusline
`);

  rl.question(`  Choice ${dim}[1]${reset}: `, (answer) => {
    rl.close();
    const choice = answer.trim() || '1';
    callback(choice === '2');
  });
}

function existingAncestor(target) {
  let current = path.resolve(target);
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return current;
}

function preflightNonPiRuntime(runtime, isGlobal) {
  if (!['claude', 'opencode', 'antigravity', 'codex'].includes(runtime)) {
    throw new Error(`Unsupported runtime: ${runtime}`);
  }
  for (const source of ['commands/fvs', 'agents', 'fv-skills']) {
    if (!fs.existsSync(path.join(__dirname, '..', source))) {
      throw new Error(`Installer payload is missing ${source}`);
    }
  }
  const target = isGlobal ? getGlobalDir(runtime, explicitConfigDir) : path.join(process.cwd(), getDirName(runtime));
  if (runtime === 'antigravity' && fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`Refusing to modify a symlinked Antigravity plugin directory: ${target}`);
  }
  if (fs.existsSync(target) && !fs.statSync(target).isDirectory()) {
    throw new Error(`Installer target is not a directory: ${target}`);
  }
  const ancestor = existingAncestor(target);
  if (!fs.statSync(ancestor).isDirectory()) {
    throw new Error(`Installer target parent is not a directory: ${ancestor}`);
  }
  fs.accessSync(ancestor, fs.constants.W_OK);
}

function cliFailure(message) {
  console.error(`  ${yellow}${message}${reset}`);
  process.exitCode = 1;
}

function validatePiFlagUse(runtimes, options, isUninstall = false) {
  if (!runtimes.includes('pi') && (options.version !== null || options.conflict !== null)) {
    throw new Error('--pi-version and --pi-conflict require --pi or --all');
  }
  if (isUninstall && options.version !== null) {
    throw new Error('--pi-version applies only to Pi installation');
  }
  if (isUninstall && options.conflict !== null) {
    throw new Error('--pi-conflict applies only to Pi installation');
  }
}

function validateConfigDirForRuntimes(runtimes, isGlobal) {
  if (explicitConfigDir && !isGlobal && runtimes.some(runtime => runtime !== 'pi')) {
    throw new Error('Cannot use --config-dir with --local for non-Pi runtimes');
  }
}

function promptSkipUnavailablePi(error, callback) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log(`  ${yellow}Pi preflight failed:${reset} ${error.message}\n\n` +
    `  ${orange}1${reset}) Cancel ${dim}(default)${reset}\n` +
    `  ${orange}2${reset}) Continue without Pi\n`);
  rl.question(`  Choice ${dim}[1]${reset}: `, answer => {
    rl.close();
    callback(answer.trim() === '2');
  });
}

function resolvePiVersionChoice(choice, exactVersion = '') {
  if (choice.trim() !== '2') return 'latest';
  buildPiPackageSource(exactVersion.trim());
  return exactVersion.trim();
}

function resolvePiConflictChoice(choice) {
  const selected = choice.trim() || '1';
  return selected === '2' ? 'move' : selected === '3' ? 'cancel' : 'keep';
}

function resolveRuntimeChoice(choice) {
  return choice === '6' ? [...ALL_RUNTIMES]
    : choice === '5' ? ['pi']
      : choice === '4' ? ['codex']
        : choice === '3' ? ['antigravity']
          : choice === '2' ? ['opencode']
            : ['claude'];
}

function promptPiVersion(callback) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log(`  ${yellow}Which Pi package version should be installed?${reset}\n\n` +
    `  ${orange}1${reset}) Latest ${dim}(updateable npm source)${reset}\n` +
    `  ${orange}2${reset}) Exact version ${dim}(pinned; skipped by Pi package updates)${reset}\n`);
  rl.question(`  Choice ${dim}[1]${reset}: `, answer => {
    if (answer.trim() !== '2') {
      rl.close();
      callback(resolvePiVersionChoice(answer));
      return;
    }
    rl.question('  Exact version (X.Y.Z, for example 3.0.0-rc1): ', version => {
      rl.close();
      try {
        callback(resolvePiVersionChoice(answer, version));
      } catch (error) {
        cliFailure(error.message);
      }
    });
  });
}

function promptPiConflict(oppositeScope, callback) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log(`  ${yellow}FVS is already installed in Pi's ${oppositeScope} scope.${reset}\n\n` +
    `  ${orange}1${reset}) Keep both ${dim}(project scope wins when both remain)${reset}\n` +
    `  ${orange}2${reset}) Move to the requested scope\n` +
    `  ${orange}3${reset}) Cancel\n`);
  rl.question(`  Choice ${dim}[1]${reset}: `, answer => {
    rl.close();
    callback(resolvePiConflictChoice(answer));
  });
}

function printPiManifest({ action, isGlobal, version = 'latest', conflict = null }) {
  const source = action === 'install' ? buildPiPackageSource(version) : `npm:${PI_PACKAGE_NAME}`;
  console.log(`  ${yellow}Pi package plan${reset}\n` +
    `    Action: ${action}\n` +
    `    Scope: ${isGlobal ? 'user/global' : 'project/local'}\n` +
    `    Source: ${source}\n` +
    `    Opposite-scope policy: ${conflict ?? 'not needed'}\n` +
    `    --config-dir: ${explicitConfigDir ? 'ignored for Pi' : 'not set'}\n`);
}

function installPi(adapter, plan) {
  refusePiDowngrade(adapter, plan);
  printPiManifest({ action: 'install', ...plan });
  adapter.run(buildPiCommand('install', plan.version, plan.isGlobal));
  if (plan.conflict === 'move') {
    adapter.run(buildPiCommand('remove', 'latest', !plan.isGlobal));
  }
}

function uninstallPi(adapter, isGlobal) {
  printPiManifest({ action: 'remove', isGlobal });
  adapter.run(buildPiCommand('remove', 'latest', isGlobal));
}

/**
 * Prompt for runtime selection
 */
function promptRuntime(callback) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });

  let answered = false;

  rl.on('close', () => {
    if (!answered) {
      answered = true;
      console.log(`\n  ${yellow}Installation cancelled${reset}\n`);
      process.exit(0);
    }
  });

  console.log(`  ${yellow}Which runtime(s) would you like to install for?${reset}\n\n  ${orange}1${reset}) Claude Code ${dim}(~/.claude)${reset}
  ${orange}2${reset}) OpenCode    ${dim}(~/.config/opencode)${reset} - open source, free models
  ${orange}3${reset}) Antigravity ${dim}(~/.gemini/config/plugins/fvs)${reset}
  ${orange}4${reset}) Codex       ${dim}(~/.codex)${reset}
  ${orange}5${reset}) Pi          ${dim}(native package manager)${reset}
  ${orange}6${reset}) All
`);

  rl.question(`  Choice ${dim}[1]${reset}: `, (answer) => {
    answered = true;
    rl.close();
    callback(resolveRuntimeChoice(answer.trim() || '1'));
  });
}

/**
 * Prompt for install location
 */
function promptLocation(runtimes) {
  if (!process.stdin.isTTY) {
    console.log(`  ${yellow}Non-interactive terminal detected, defaulting to global install${reset}\n`);
    startInstall(runtimes, true, false);
    return;
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });

  let answered = false;

  rl.on('close', () => {
    if (!answered) {
      answered = true;
      console.log(`\n  ${yellow}Installation cancelled${reset}\n`);
      process.exit(0);
    }
  });

  const pathExamples = runtimes.map(r => {
    const globalPath = getGlobalDir(r, explicitConfigDir);
    return globalPath.replace(os.homedir(), '~');
  }).join(', ');

  const localExamples = runtimes.map(r => `./${getDirName(r)}`).join(', ');

  console.log(`  ${yellow}Where would you like to install?${reset}\n\n  ${orange}1${reset}) Global ${dim}(${pathExamples})${reset} - available in all projects
  ${orange}2${reset}) Local  ${dim}(${localExamples})${reset} - this project only
`);

  rl.question(`  Choice ${dim}[1]${reset}: `, (answer) => {
    answered = true;
    rl.close();
    const choice = answer.trim() || '1';
    const isGlobal = choice !== '2';
    startInstall(runtimes, isGlobal, true);
  });
}

function startInstall(runtimes, isGlobal, isInteractive) {
  let options;
  try {
    options = parsePiOptions(args);
    validatePiFlagUse(runtimes, options);
    validateConfigDirForRuntimes(runtimes, isGlobal);
  } catch (error) {
    cliFailure(error.message);
    return;
  }

  const nonPi = runtimes.filter(runtime => runtime !== 'pi');
  const preflightNonPi = () => {
    for (const runtime of nonPi) preflightNonPiRuntime(runtime, isGlobal);
    for (const runtime of nonPi) refuseDowngrade(runtime, isGlobal);
  };
  if (!runtimes.includes('pi')) {
    try {
      preflightNonPi();
      installAllRuntimes(runtimes, isGlobal, isInteractive, null);
    } catch (error) {
      cliFailure(error.message);
    }
    return;
  }

  const adapter = createPiAdapter();
  try {
    adapter.preflight({ isGlobal });
  } catch (error) {
    const isAllSelection = runtimes.length === ALL_RUNTIMES.length &&
      ALL_RUNTIMES.every(runtime => runtimes.includes(runtime));
    if (isAllSelection && process.stdin.isTTY) {
      promptSkipUnavailablePi(error, shouldSkip => {
        if (!shouldSkip) {
          console.log(`\n  ${yellow}Installation cancelled${reset}\n`);
          return;
        }
        try {
          preflightNonPi();
          installAllRuntimes(nonPi, isGlobal, isInteractive, null);
        } catch (preflightError) {
          cliFailure(preflightError.message);
        }
      });
    } else {
      cliFailure(error.message);
    }
    return;
  }

  try {
    preflightNonPi();
  } catch (error) {
    cliFailure(error.message);
    return;
  }

  const continueWithVersion = version => {
    let scopes;
    try {
      scopes = adapter.scopes();
    } catch (error) {
      cliFailure(error.message);
      return;
    }
    const oppositeScope = isGlobal ? 'project' : 'user';
    const hasConflict = scopes[oppositeScope].length > 0;
    const execute = conflict => {
      if (conflict === 'cancel') {
        console.log(`\n  ${yellow}Installation cancelled${reset}\n`);
        return;
      }
      try {
        installAllRuntimes(runtimes, isGlobal, isInteractive, {
          adapter, isGlobal, version, conflict: hasConflict ? conflict : null,
        });
      } catch (error) {
        cliFailure(error.message);
      }
    };
    if (!hasConflict) {
      execute(null);
    } else if (options.conflict) {
      execute(options.conflict);
    } else if (process.stdin.isTTY) {
      promptPiConflict(oppositeScope, execute);
    } else {
      cliFailure('Opposite-scope Pi install exists; pass --pi-conflict keep|move');
    }
  };

  if (options.version) {
    continueWithVersion(options.version);
  } else if (process.stdin.isTTY) {
    promptPiVersion(continueWithVersion);
  } else {
    continueWithVersion('latest');
  }
}

/**
 * Install FVS for all selected runtimes
 */
function installAllRuntimes(runtimes, isGlobal, isInteractive, piPlan = null) {
  const results = [];

  if (piPlan) installPi(piPlan.adapter, piPlan);

  for (const runtime of runtimes.filter(runtime => runtime !== 'pi')) {
    const result = install(isGlobal, runtime);
    results.push(result);
  }

  if (results.length === 0) {
    console.log(`  ${green}Done!${reset} Start a new Pi session and run ${orange}/skill:fvs-help${reset}.\n`);
    return;
  }

  // Only Claude Code carries the FVS statusline; every other runtime finishes without it
  const finishOthers = () => {
    for (const result of results.filter(r => r.runtime !== 'claude')) {
      finishInstall(result.settingsPath, result.settings, result.statuslineCommand, false, result.runtime, isGlobal);
    }
  };
  const claudeResult = results.find(r => r.runtime === 'claude');
  if (claudeResult) {
    handleStatusline(claudeResult.settings, isGlobal, isInteractive, (shouldInstallStatusline) => {
      finishInstall(claudeResult.settingsPath, claudeResult.settings, claudeResult.statuslineCommand, shouldInstallStatusline, 'claude', isGlobal);
      finishOthers();
    });
  } else {
    finishOthers();
  }
}

function startUninstall(runtimes, isGlobal) {
  let options;
  try {
    options = parsePiOptions(args);
    validatePiFlagUse(runtimes, options, true);
    validateConfigDirForRuntimes(runtimes, isGlobal);
    const adapter = runtimes.includes('pi') ? createPiAdapter() : null;
    if (adapter) adapter.preflight({ isGlobal });
    for (const runtime of runtimes.filter(runtime => runtime !== 'pi')) {
      preflightNonPiRuntime(runtime, isGlobal);
    }
    if (adapter) uninstallPi(adapter, isGlobal);
    for (const runtime of runtimes.filter(runtime => runtime !== 'pi')) uninstall(isGlobal, runtime);
  } catch (error) {
    cliFailure(error.message);
  }
}

// Main logic
if (require.main === module) {
if (args.includes('--gemini')) {
  cliFailure('--gemini was removed with the retired Gemini CLI: use --antigravity (alias --agy), which also removes an old FVS Gemini install.');
} else if (hasGlobal && hasLocal) {
  console.error(`  ${yellow}Cannot specify both --global and --local${reset}`);
  process.exit(1);
} else if (hasUninstall) {
  if (!hasGlobal && !hasLocal) {
    console.error(`  ${yellow}--uninstall requires --global or --local${reset}`);
    process.exit(1);
  }
  const runtimes = selectedRuntimes.length > 0 ? selectedRuntimes : ['claude'];
  startUninstall(runtimes, hasGlobal);
} else if (selectedRuntimes.length > 0) {
  if (!hasGlobal && !hasLocal) {
    promptLocation(selectedRuntimes);
  } else {
    startInstall(selectedRuntimes, hasGlobal, false);
  }
} else if (hasGlobal || hasLocal) {
  // No runtime specified but location is — prompt for runtime
  if (!process.stdin.isTTY) {
    console.log(`  ${yellow}Non-interactive terminal detected, defaulting to Claude Code${reset}\n`);
    startInstall(['claude'], hasGlobal, false);
  } else {
    promptRuntime((runtimes) => {
      startInstall(runtimes, hasGlobal, true);
    });
  }
} else {
  // Interactive
  if (!process.stdin.isTTY) {
    console.log(`  ${yellow}Non-interactive terminal detected, defaulting to Claude Code global install${reset}\n`);
    startInstall(['claude'], true, false);
  } else {
    promptRuntime((runtimes) => {
      promptLocation(runtimes);
    });
  }
}
}

module.exports = {
  semverCompare,
  saveLocalPatches,
  writeManifest,
  generateCodexConfigBlock,
  generateCodexAgentToml,
  getCodexSkillAdapterHeader,
  convertClaudeToCodexMarkdown,
  convertClaudeToAntigravityAgent,
  convertClaudeToOpencodeFrontmatter,
  convertClaudeCommandToCodexSkill,
  convertClaudeAgentToCodexAgent,
  convertSlashCommandsToCodexSkillMentions,
  stripFvsFromCodexConfig,
  mergeCodexConfig,
  installCodexConfig,
  extractFrontmatterAndBody,
  extractFrontmatterField,
  toSingleLine,
  reconcileCodexHooksJsonEvent,
  reconcileCodexHooksJsonSessionStart,
  ensureCodexHooksJsonSessionStart,
  removeCodexHooksJsonSessionStart,
  buildCodexHookWindowsShimIR,
  rewriteLegacyCodexHookBlock,
  migrateCodexHooksMapFormat,
  ensureCodexHooksFeature,
  hasEnabledCodexHooksFeature,
  resolveCodexNodeRunner,
  FVS_CODEX_MARKER,
  CODEX_AGENT_SANDBOX,
  FVS_CODEX_AGENT_EFFORT,
  PI_PACKAGE_NAME,
  ALL_RUNTIMES,
  FVS_PLUGIN_DESCRIPTION,
  buildPiPackageSource,
  buildPiCommand,
  detectPiPackageScopes,
  createPiAdapter,
  parsePiOptions,
  resolvePiVersionChoice,
  resolvePiConflictChoice,
  resolveRuntimeChoice,
  CODEX_HOOKS_FEATURE_KEY,
  CODEX_HOOKS_FEATURE_LEGACY_KEYS,
};
