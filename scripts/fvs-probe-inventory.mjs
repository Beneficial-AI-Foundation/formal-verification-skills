#!/usr/bin/env node
'use strict';

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import {
  contains, decodeLinuxTarXz, planLinuxSandbox, removeStage, runLinuxSandbox, runLinuxStagedExtract,
  selectProbeToolPaths, validateLinuxToolPaths,
} from './fvs-probe-linux.mjs';

const MINIMUM_VERSION = [0, 19, 0];
const VERIFICATION_STATUSES = [
  'unverified',
  'failed',
  'verified',
  'transitively-verified',
  'trusted',
];
const SCOPE_PREDICATE =
  'language=rust && kind=exec && is-relevant=true && untracked=false';
const START_MARKER = '<!-- fvs:probe-inventory:start -->';
const END_MARKER = '<!-- fvs:probe-inventory:end -->';

function fatal(message) {
  throw new Error(message);
}

function usage() {
  process.stdout.write([
    'Usage: node fvs-probe-inventory.mjs EXTRACT.json',
    '  [--project-root DIR] [--target PATH_OR_NAME]',
    '  [--public-api-exact]',
    '  [--format json|markdown|count] [--update-codemap CODEMAP.md]',
    '  [--check-codemap CODEMAP.md]',
    '',
    'Projects probe-aeneas >= 0.19.0 Schema 3.0 output into the canonical',
    'in-scope Rust function inventory used by FVS.',
    '',
    '       node fvs-probe-inventory.mjs resolve --project-root DIR',
    '  [--probe ABS_PATH] [--platform TARGET] [--format json|status|text]',
    '       node fvs-probe-inventory.mjs run --project-root DIR --output FILE',
    '  [--probe ABS_PATH] [--with-public-api] [--unverified]',
    '       node fvs-probe-inventory.mjs install --project-root DIR',
    '  [--manifest | --manual | --consent interactive|policy] [--archive FILE]',
    '       node fvs-probe-inventory.mjs coverage EXTRACT.json --translation TRANSLATION.json',
    '  [--scope CRATE|RUST_PATH|DIR[,...]] [--format json|markdown]',
    '  [--run-receipt RUN.json] [--unverified] [--degraded-reason TEXT]...',
    '       node fvs-probe-inventory.mjs skip-line --project-root DIR [--reason-file LOG]',
    '',
    'resolve classifies verified-probe readiness without writing anything.',
    'run executes the verified probe-aeneas by absolute path under an',
    'FVS-generated sandbox. install places the pinned official release in an',
    'FVS-owned versioned directory after explicit consent. The FVS tool',
    'directory is $FVS_TOOLS_HOME, default ~/.fvs/tools.',
    '',
    'run --unverified (or --allow-unverified) is an explicit opt-in for a newer',
    'installed toolchain. It relaxes only the tested-tuple, pinned-digest and',
    'pinned-version match; the sandbox, the Schema 3.0 check and the atomic write',
    'stay, and the result is always labelled unverified. run warns when the probe',
    'log shows a failed cargo metadata. The probe log goes to stderr; the last',
    'stdout line is one JSON result, the receipt of the run. The output must be a new',
    'file outside the project: run refuses an existing one and leaves it unchanged.',
    '',
    'coverage joins an extract with the Aeneas translation.json and counts the',
    'in-scope and public functions that are transparent, opaque (assumed, not',
    'proved), missing from the extraction, macro-generated, specified and proved.',
    'It reads the files and changes nothing. The table is labelled unverified unless',
    '--run-receipt names the saved JSON result of a verified run of this same extract.',
    '',
    'skip-line prints the line that a pull request body carries when there is no table.',
    'The reason is the recorded one, or the last line of LOG, the saved stderr of a',
    'refused or failed run, with links, mentions, HTML and issue references disabled.',
  ].join('\n') + '\n');
}

function parseArgs(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    usage();
    process.exit(0);
  }
  const args = {
    input: null,
    projectRoot: null,
    target: null,
    format: 'json',
    codemap: null,
    updateCodemap: null,
    publicApiExact: false,
  };
  const rest = [...argv];
  if (rest[0] && !rest[0].startsWith('--')) args.input = rest.shift();
  while (rest.length > 0) {
    const flag = rest.shift();
    if (flag === '--public-api-exact') {
      args.publicApiExact = true;
      continue;
    }
    const value = rest.shift();
    if (!value || value.startsWith('--')) fatal(`${flag} requires a value`);
    if (flag === '--project-root') args.projectRoot = value;
    else if (flag === '--target') args.target = value;
    else if (flag === '--format') args.format = value;
    else if (flag === '--update-codemap') args.updateCodemap = value;
    else if (flag === '--check-codemap') args.codemap = value;
    else fatal(`unknown argument ${JSON.stringify(flag)}`);
  }
  if (!args.input) fatal('an extract JSON path is required');
  if (!['json', 'markdown', 'count'].includes(args.format)) {
    fatal('--format must be json, markdown, or count');
  }
  return args;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    fatal(`cannot read ${file}: ${error.message}`);
  }
}

// null for text that is no semantic version. A pre-release comes before its own release; build metadata changes nothing.
function parseVersion(raw) {
  const match = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(raw);
  return match && { numbers: match.slice(1, 4).map(Number), prerelease: match[4] !== undefined };
}

function semanticVersion(raw) {
  if (typeof raw !== 'string') fatal('tool.version must be a semantic version string');
  return parseVersion(raw) ?? fatal(`tool.version is not numeric semantic versioning: ${raw}`);
}

function versionAtLeast({ numbers, prerelease }, minimum) {
  for (let index = 0; index < minimum.length; index += 1) {
    if (numbers[index] !== minimum[index]) return numbers[index] > minimum[index];
  }
  return !prerelease;
}

function validateEnvelope(envelope) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    fatal('extract envelope must be a JSON object');
  }
  if (envelope.schema !== 'probe-aeneas/extract') {
    fatal('schema must be probe-aeneas/extract');
  }
  if (envelope['schema-version'] !== '3.0') fatal('schema-version must be 3.0');
  if (envelope.tool?.name !== 'probe-aeneas' || envelope.tool?.command !== 'extract') {
    fatal('tool must identify the probe-aeneas extract command');
  }
  if (!versionAtLeast(semanticVersion(envelope.tool.version), MINIMUM_VERSION)) {
    fatal(`probe-aeneas >= ${MINIMUM_VERSION.join('.')} is required; got ${envelope.tool.version}`);
  }
  if (!envelope.data || typeof envelope.data !== 'object' || Array.isArray(envelope.data)) {
    fatal('data must be an object-valued atom map');
  }
  for (const [id, atom] of Object.entries(envelope.data)) {
    if (!atom || typeof atom !== 'object' || Array.isArray(atom)) fatal(`atom ${id} must be an object`);
    if (atom.language === 'rust' && atom.kind === 'exec') {
      for (const field of ['is-relevant', 'untracked']) {
        if (typeof atom[field] !== 'boolean') fatal(`Rust exec ${id} has missing/non-boolean ${field}`);
      }
      if (atom['is-public-api'] !== undefined && typeof atom['is-public-api'] !== 'boolean') {
        fatal(`Rust exec ${id} has non-boolean is-public-api`);
      }
      if (![undefined, null].includes(atom['is-public']) && typeof atom['is-public'] !== 'boolean') {
        fatal(`Rust exec ${id} has non-boolean is-public`);
      }
      if (![undefined, null].includes(atom['charon-def-id']) && !Number.isInteger(atom['charon-def-id'])) {
        fatal(`Rust exec ${id} has non-integer charon-def-id`);
      }
      if (atom['verification-status'] !== undefined &&
          !VERIFICATION_STATUSES.includes(atom['verification-status'])) {
        fatal(`Rust exec ${id} has invalid verification-status`);
      }
    }
  }
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
}

function optionalString(value, label) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') fatal(`${label} must be a string when present`);
  return value;
}

function requiredString(value, label) {
  if (typeof value !== 'string') fatal(`${label} must be a string`);
  return value;
}

function stringArray(value, label) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    fatal(`${label} must be an array of strings`);
  }
  return [...value].sort();
}

function span(value, label) {
  if (value === undefined || value === null) return null;
  if (!value || typeof value !== 'object' ||
      !Number.isInteger(value['lines-start']) || !Number.isInteger(value['lines-end'])) {
    fatal(`${label} must contain integer lines-start and lines-end`);
  }
  return { linesStart: value['lines-start'], linesEnd: value['lines-end'] };
}

function fqn(id) {
  return typeof id === 'string' ? id.replace(/^probe:/, '') : null;
}

function progress(functions) {
  const verification = Object.fromEntries(VERIFICATION_STATUSES.map((status) => [status, 0]));
  let specified = 0;
  for (const item of functions) {
    if (item.primarySpecId !== null) specified += 1;
    verification[item.verificationStatus] += 1;
  }
  verification.proved = verification.verified + verification['transitively-verified'];
  return {
    total: functions.length,
    specification: { specified, unspecified: functions.length - specified },
    verification,
  };
}

// SCOPE_PREDICATE as code.
const inCanonicalScope = (atom) => atom.language === 'rust' && atom.kind === 'exec' &&
  atom['is-relevant'] === true && atom.untracked === false;

function project(envelope, publicApiExact) {
  const entries = Object.entries(envelope.data)
    .filter(([, atom]) => inCanonicalScope(atom))
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  if (entries.length === 0) fatal('canonical inventory is empty');
  const ids = new Set(entries.map(([id]) => id));
  const baseFunctions = entries.map(([id, atom]) => {
    const displayName = requiredString(atom['display-name'], `${id}.display-name`);
    const rustPath = requiredString(atom['code-path'], `${id}.code-path`);
    const dependencies = stringArray(atom.dependencies, `${id}.dependencies`);
    const leanId = optionalString(atom['translation-name'], `${id}.translation-name`);
    const lean = leanId ? envelope.data[leanId] : null;
    const primarySpecId = optionalString(lean?.['primary-spec'], `${leanId}.primary-spec`);
    const primarySpec = primarySpecId ? envelope.data[primarySpecId] : null;
    return {
      id,
      displayName,
      rustFqn: optionalString(atom['rust-qualified-name'], `${id}.rust-qualified-name`) ?? displayName,
      rustPath,
      rustSpan: span(atom['code-text'], `${id}.code-text`),
      leanId,
      leanFqn: fqn(leanId),
      leanPath: optionalString(atom['translation-path'] ?? lean?.['code-path'], `${id}.Lean path`),
      leanSpan: span(atom['translation-text'] ?? lean?.['code-text'], `${id}.Lean span`),
      primarySpecId,
      primarySpecFqn: fqn(primarySpecId),
      primarySpecPath: optionalString(primarySpec?.['code-path'], `${primarySpecId}.code-path`),
      primarySpecSpan: span(primarySpec?.['code-text'], `${primarySpecId}.code-text`),
      dependencies,
      inScopeDependencies: dependencies.filter((dependency) => ids.has(dependency)),
      verificationStatus: optionalString(atom['verification-status'], `${id}.verification-status`) ?? 'unverified',
    };
  });
  const dependentSets = new Map(baseFunctions.map((item) => [item.id, new Set()]));
  for (const item of baseFunctions) {
    for (const dependency of item.inScopeDependencies) dependentSets.get(dependency).add(item.id);
  }
  const functions = baseFunctions.map((item) => ({
    ...item,
    outsideTargetDependencies: [],
    dependents: [...dependentSets.get(item.id)].sort(),
  }));
  const topLevelFunctions = functions
    .filter((item) => item.dependents.length === 0)
    .map((item) => item.id);
  const entryPointFunctions = functions
    .filter((item) => item.inScopeDependencies.length === 0)
    .map((item) => item.id);
  const publicApiComplete = publicApiExact &&
    entries.every(([, atom]) => typeof atom['is-public-api'] === 'boolean');
  return {
    schema: 'fvs/probe-inventory',
    schemaVersion: 1,
    source: {
      schema: envelope.schema,
      schemaVersion: envelope['schema-version'],
      tool: envelope.tool.name,
      version: envelope.tool.version,
      command: envelope.tool.command,
      timestamp: optionalString(envelope.timestamp, 'timestamp'),
      inputs: stable(envelope.inputs ?? []),
    },
    scopePredicate: SCOPE_PREDICATE,
    count: functions.length,
    topLevelFunctions,
    entryPointFunctions,
    publicTopLevelFunctions: publicApiComplete
      ? topLevelFunctions.filter((id) => envelope.data[id]['is-public-api'])
      : null,
    progress: progress(functions),
    functions,
  };
}

function slash(value) {
  return value.split(path.sep).join('/').replace(/^\.\//, '').replace(/\/+$/, '');
}

function targetSelector(rawTarget, rawRoot) {
  const looksLikePath = path.isAbsolute(rawTarget) || /[\\/]/.test(rawTarget) ||
    /\.(?:lean|rs|toml|json)$/i.test(rawTarget);
  if (!looksLikePath) return { kind: 'name', value: rawTarget.replace(/^probe:/, '') };
  if (!rawRoot) fatal('--project-root is required for a path target');
  const root = path.resolve(rawRoot);
  let stat;
  try {
    stat = fs.statSync(root);
  } catch {
    stat = null;
  }
  if (!stat?.isDirectory()) fatal(`project root is not a directory: ${root}`);
  const resolved = path.resolve(root, rawTarget);
  const relative = path.relative(root, resolved);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    fatal(`target resolves outside the project root: ${rawTarget}`);
  }
  return { kind: 'path', value: slash(relative) };
}

function boundaryMatch(candidate, target, separators) {
  if (typeof candidate !== 'string') return false;
  const normalized = candidate.replace(/^probe:/, '');
  return normalized === target || separators.some((separator) => normalized.startsWith(`${target}${separator}`));
}

function selectTarget(inventory, rawTarget, rawRoot) {
  if (!rawTarget) return inventory;
  const selector = targetSelector(rawTarget, rawRoot);
  const functions = inventory.functions.filter((item) => {
    if (selector.kind === 'path') {
      return [item.rustPath, item.leanPath, item.primarySpecPath]
        .some((candidate) => boundaryMatch(candidate, selector.value, ['/']));
    }
    return [item.id, item.rustFqn, item.displayName, item.leanId, item.leanFqn,
      item.primarySpecId, item.primarySpecFqn]
      .some((candidate) => boundaryMatch(candidate, selector.value, ['::', '.', '#', '/']));
  });
  if (functions.length === 0) fatal(`target matched no canonical functions: ${rawTarget}`);
  const selectedIds = new Set(functions.map((item) => item.id));
  const selectedFunctions = functions.map((item) => ({
    ...item,
    inScopeDependencies: item.inScopeDependencies.filter((id) => selectedIds.has(id)),
    outsideTargetDependencies: item.inScopeDependencies.filter((id) => !selectedIds.has(id)),
  }));
  return {
    ...inventory,
    count: selectedFunctions.length,
    target: rawTarget,
    topLevelFunctions: inventory.topLevelFunctions.filter((id) => selectedIds.has(id)),
    entryPointFunctions: inventory.entryPointFunctions.filter((id) => selectedIds.has(id)),
    publicTopLevelFunctions: inventory.publicTopLevelFunctions === null
      ? null
      : inventory.publicTopLevelFunctions.filter((id) => selectedIds.has(id)),
    progress: progress(selectedFunctions),
    functions: selectedFunctions,
  };
}

function escapeTable(value) {
  return String(value ?? '—').replace(/\\/g, '\\\\').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
}

function formattedProgress(count, total) {
  return `${count}/${total} (${((count / total) * 100).toFixed(1)}%)`;
}

function appendEndpointRows(lines, label, ids) {
  if (ids.length === 0) {
    lines.push(`| ${label} | — |`);
    return;
  }
  for (const id of ids) lines.push(`| ${label} | ${escapeTable(id)} |`);
}

function renderMarkdown(inventory) {
  const lines = [
    START_MARKER,
    '## Canonical Function Inventory',
    '',
    `- Source: probe-aeneas ${escapeTable(inventory.source.version)}`,
    `- Schema: ${escapeTable(inventory.source.schema)} ${escapeTable(inventory.source.schemaVersion)}`,
    `- Scope predicate: \`${SCOPE_PREDICATE}\``,
    `- Function count: **${inventory.count}**`,
  ];
  if (inventory.target) lines.push(`- Target: ${escapeTable(inventory.target)}`);
  lines.push(
    '',
    '### Graph Endpoints',
    '',
    'Endpoint membership is computed against the full canonical project graph.',
    '',
    '| Endpoint set | Atom ID |',
    '|---|---|',
  );
  appendEndpointRows(lines, 'Top-level (no project-wide dependents)', inventory.topLevelFunctions);
  appendEndpointRows(
    lines,
    'Entry point (no project-wide in-scope dependencies)',
    inventory.entryPointFunctions,
  );
  if (inventory.publicTopLevelFunctions === null) {
    lines.push('', '- Public top-level functions: unavailable (extract with `--with-public-api`).');
  } else {
    appendEndpointRows(lines, 'Public top-level', inventory.publicTopLevelFunctions);
  }
  const { total, specification, verification } = inventory.progress;
  lines.push(
    '',
    '### Progress',
    '',
    '| Axis | State | Progress |',
    '|---|---|---|',
    `| Specification | Specified | ${formattedProgress(specification.specified, total)} |`,
    `| Specification | Unspecified | ${formattedProgress(specification.unspecified, total)} |`,
    `| Verification | Unverified | ${formattedProgress(verification.unverified, total)} |`,
    `| Verification | Failed | ${formattedProgress(verification.failed, total)} |`,
    `| Verification | Verified | ${formattedProgress(verification.verified, total)} |`,
    `| Verification | Transitively verified | ${formattedProgress(verification['transitively-verified'], total)} |`,
    `| Verification | Trusted | ${formattedProgress(verification.trusted, total)} |`,
    `| Verification | Proved (verified + transitively-verified) | ${formattedProgress(verification.proved, total)} |`,
    '',
    '| Atom ID | Rust function | Lean FQN | Primary spec | Source | Selected deps | Outside-target deps | Dependents | Status |',
    '|---|---|---|---|---|---|---|---|---|',
  );
  for (const item of inventory.functions) {
    const source = `${item.rustPath}:${item.rustSpan?.linesStart ?? '?'}`;
    lines.push('| ' + [
      item.id,
      item.displayName,
      item.leanFqn,
      item.primarySpecFqn,
      source,
      item.inScopeDependencies.join(', '),
      item.outsideTargetDependencies.join(', '),
      item.dependents.join(', '),
      item.verificationStatus,
    ].map(escapeTable).join(' | ') + ' |');
  }
  lines.push(END_MARKER);
  return lines.join('\n');
}

function occurrences(content, needle) {
  return content.split(needle).length - 1;
}

function readCodemap(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    fatal(`cannot read CODEMAP ${file}: ${error.message}`);
  }
}

function managedRegion(content) {
  if (occurrences(content, START_MARKER) !== 1 || occurrences(content, END_MARKER) !== 1) {
    fatal('CODEMAP must contain exactly one canonical inventory marker pair');
  }
  const start = content.indexOf(START_MARKER);
  const endMarker = content.indexOf(END_MARKER, start + START_MARKER.length);
  if (endMarker < 0) fatal('CODEMAP canonical inventory markers are out of order');
  return { start, end: endMarker + END_MARKER.length };
}

function checkCodemap(file, expected) {
  const content = readCodemap(file);
  const { start, end } = managedRegion(content);
  if (content.slice(start, end) !== expected) fatal('CODEMAP canonical inventory block differs from probe output');
}

function updateCodemap(file, expected) {
  const content = readCodemap(file);
  const { start, end } = managedRegion(content);
  const updated = `${content.slice(0, start)}${expected}${content.slice(end)}`;
  try {
    if (updated !== content) fs.writeFileSync(file, updated);
  } catch (error) {
    fatal(`cannot update CODEMAP ${file}: ${error.message}`);
  }
}

function projectCli(argv) {
  const args = parseArgs(argv);
  const envelope = readJson(args.input);
  validateEnvelope(envelope);
  const inventory = selectTarget(project(envelope, args.publicApiExact), args.target, args.projectRoot);
  const markdown = renderMarkdown(inventory);
  if (args.updateCodemap) updateCodemap(args.updateCodemap, markdown);
  if (args.codemap) checkCodemap(args.codemap, markdown);
  if (args.format === 'count') process.stdout.write(`${inventory.count}\n`);
  else if (args.format === 'markdown') process.stdout.write(`${markdown}\n`);
  else process.stdout.write(`${JSON.stringify(inventory, null, 2)}\n`);
}

// ---------------------------------------------------------------------------
// Verified probe-aeneas setup: read-only resolution, confined invocation and a
// consented installer.
//
// probe-aeneas v0.20.0 always passes --auto-install to probe-rust and runs
// `rustup component add rust-analyzer`, and probe-rust/probe-lean download
// helpers when they are absent. Checking PATH is therefore not a guarantee.
// Verified extraction only runs under an OS sandbox that denies all network
// and every write outside the project's build directories, the output
// directory and a private temporary directory.
// ---------------------------------------------------------------------------

// Official probe-aeneas release assets. Every archive digest is pinned so the
// asset is recognized, but a target is installable only after a confined
// end-to-end run on that platform has succeeded against a tested tuple and a
// missing-helper run has been denied.
export const PROBE_RELEASE = {
  tool: 'probe-aeneas',
  tag: 'v0.20.0',
  version: '0.20.0',
  tagCommit: '70cbb9b4675d1639721fa60d1e0f2cd2df80cb54',
  releaseId: 386091646,
  baseUrl: 'https://github.com/Beneficial-AI-Foundation/probe-aeneas/releases/download/v0.20.0/',
  assets: {
    'aarch64-apple-darwin': {
      asset: 'probe-aeneas-aarch64-apple-darwin.tar.xz',
      assetId: 554534252,
      archiveSha256: 'e5d3dc19335fe5739280c924b7cf10681a5d3a12d9381306dadd0d638f554f1a',
      archiveBytes: 819584,
      members: [
        'probe-aeneas-aarch64-apple-darwin/',
        'probe-aeneas-aarch64-apple-darwin/README.md',
        'probe-aeneas-aarch64-apple-darwin/probe-aeneas',
        'probe-aeneas-aarch64-apple-darwin/CHANGELOG.md',
      ],
      executable: 'probe-aeneas-aarch64-apple-darwin/probe-aeneas',
      executableSha256: '119873d191ea898274b664f2f45ea2e4b6f5e60bf6517f47fe689f38859968e9',
      supported: true,
    },
    'x86_64-apple-darwin': {
      asset: 'probe-aeneas-x86_64-apple-darwin.tar.xz',
      archiveSha256: '0dbb17060eb6fdde0c75c99fadd2aa41b09d5588362b850703e1ccfe84b9fa7e',
      supported: false,
      reason: 'probe-lean publishes no Lean v4.31.0 asset for macOS x64',
    },
    'aarch64-unknown-linux-gnu': {
      asset: 'probe-aeneas-aarch64-unknown-linux-gnu.tar.xz',
      archiveSha256: '9e6c67e567d740911f35fde6f406c481d80b618eb6e1f2303fe387e79ee2367a',
      supported: false,
      reason: 'Linux support is tracked in Beneficial-AI-Foundation/formal-verification-skills#77',
    },
    'x86_64-unknown-linux-gnu': {
      asset: 'probe-aeneas-x86_64-unknown-linux-gnu.tar.xz',
      assetId: 554534287,
      archiveSha256: '988ce6e1d2596e31a2464c8e612dc03f9fff47c957e7c1975ab502212582bd0f',
      archiveBytes: 1013924,
      members: [
        'probe-aeneas-x86_64-unknown-linux-gnu/',
        'probe-aeneas-x86_64-unknown-linux-gnu/README.md',
        'probe-aeneas-x86_64-unknown-linux-gnu/CHANGELOG.md',
        'probe-aeneas-x86_64-unknown-linux-gnu/probe-aeneas',
      ],
      executable: 'probe-aeneas-x86_64-unknown-linux-gnu/probe-aeneas',
      executableSha256: '3b7f2998db8e2105c221e946c4942cf45046a0073e520d7b71ff808bee8ff150',
      supported: true,
    },
    'x86_64-pc-windows-msvc': {
      asset: 'probe-aeneas-x86_64-pc-windows-msvc.zip',
      archiveSha256: '91ebd551073d0f705fdf905185e8d82224c53909f22ef774c231aa411000a2dc',
      supported: false,
      reason: 'scip and probe-lean publish no Windows binaries, and there is no confinement equivalent',
    },
  },
};

// The probe-lean interface the Lean graph step accepts: probe-lean 0.14.0
// `extract` (Lean 4.31.0 build), Schema 3.0. probe-lean 0.24.0 is accepted only
// beside a version 2 constants record, which is then the dependency authority;
// its own dependency arrays match 0.14.0's on the qualification fixtures.
// Setup readiness asks the same question of the installed probe-lean.
export const PROBE_LEAN_INTERFACE = { schema: 'probe-lean/extract', schemaVersion: '3.0', tool: 'probe-lean', version: '0.14.0' };
export function acceptedProbeLeanVersions({ constantsVersion2 = false } = {}) {
  return constantsVersion2 ? [PROBE_LEAN_INTERFACE.version, '0.24.0'] : [PROBE_LEAN_INTERFACE.version];
}

// Consumer provenance tuples with a passing confined extraction. A project is
// verified only when its generated translation.json, its Aeneas lock pin and
// its Lean toolchain all match one tuple exactly.
export const TESTED_TUPLES = [
  {
    id: 'aeneas-6e167c9b-charon-0.1.225-lean-v4.31.0',
    aeneasRev: '6e167c9b63a4dafd66d0e0edd9d94669f957ff7b',
    charonVersion: '0.1.225',
    leanToolchain: 'leanprover/lean4:v4.31.0',
    probeAeneasVersion: '0.20.0',
    testedWith: 'Beneficial-AI-Foundation/curve25519-dalek-lean-verify@0a22c281a9a14b6465a5473c200c7d3f1ac92df8',
    platforms: {
      'x86_64-unknown-linux-gnu': {
        isolation: 'bubblewrap',
        helpers: {
          'probe-rust': {
            version: 'probe-rust 0.11.0',
          },
          scip: {
            version: 'scip version v0.10.0',
          },
          'probe-lean': {
            version: '0.14.0',
          },
          'rust-analyzer': {
            version: 'rust-analyzer 1.98.1 (48a229c 2026-09-01)',
            components: ['rust-analyzer', 'rust-src'],
          },
        },
      },
      'aarch64-apple-darwin': {
        isolation: 'sandbox-exec',
        helpers: {
          'probe-rust': { version: 'probe-rust 0.11.0' },
          scip: { version: 'scip version v0.10.0' },
          'probe-lean': { version: '0.14.0' },
          'rust-analyzer': {
            version: 'rust-analyzer 1.98.1 (48a229ce 2026-09-01)',
            components: ['rust-analyzer', 'rust-src'],
          },
        },
      },
    },
  },
];

// Manual setup for each helper at the tested version. FVS never installs a
// helper; it only prints these steps.
const HELPER_SETUP = {
  'x86_64-unknown-linux-gnu': {
    'probe-rust': 'cargo install --locked --git https://github.com/Beneficial-AI-Foundation/probe-rust --rev 1d2a7c5d0e5a5dd95e55c8d6a51cddae0b3d7572',
    scip: 'download https://github.com/scip-code/scip/releases/download/v0.10.0/scip-linux-amd64.tar.gz (sha256 eeb28ebbff443c01609fb1691809958f3f0c7a8651af689a5bc8560061cd8ab0) and place its scip executable on PATH or at ~/.probe-rust/tools/scip',
    'probe-lean': 'download https://github.com/Beneficial-AI-Foundation/probe-lean/releases/download/v0.14.0/probe-lean-v4.31.0-linux-x86_64.tar.gz (sha256 41416f5c3e2eca5ce676c9bc42ce58fc93a2dbb5e6e47e36ab400ec14f24669d); install bin/probe-lean as ~/.local/bin/probe-lean-v4.31.0 and lib/ as ~/.local/lib/probe-lean-v4.31.0',
    'rust-analyzer': 'rustup toolchain install 1.98.1 --profile minimal --component rust-analyzer --component rust-src, then make it the active toolchain for this project (rustup override set 1.98.1)',
  },
  'aarch64-apple-darwin': {
    'probe-rust': 'cargo install --locked --git https://github.com/Beneficial-AI-Foundation/probe-rust --rev 1d2a7c5d0e5a5dd95e55c8d6a51cddae0b3d7572',
    scip: 'download https://github.com/scip-code/scip/releases/download/v0.10.0/scip-darwin-arm64.tar.gz (sha256 7ea200390e0790b3da8999b7b1cd4e3597700dcb3d354911872523bfe0090779) and place its scip executable on PATH or at ~/.probe-rust/tools/scip',
    'probe-lean': 'download https://github.com/Beneficial-AI-Foundation/probe-lean/releases/download/v0.14.0/probe-lean-v4.31.0-darwin-arm64.tar.gz (sha256 54af80f3c13261e6a193a691cda9bf02af6801438e797a087986173b88af19e5); install bin/probe-lean as ~/.local/bin/probe-lean-v4.31.0 and lib/ as ~/.local/lib/probe-lean-v4.31.0',
    'rust-analyzer': 'rustup toolchain install 1.98.1 --profile minimal --component rust-analyzer --component rust-src, then make it the active toolchain for this project (rustup default 1.98.1 or rustup override set 1.98.1)',
  },
};

const PREREQUISITE_NOTE = 'The confined run has no network: build the Lean project (lake exe cache get, lake build) and fetch Cargo dependencies (cargo fetch) first.';
const LINUX_CONFINEMENT_GUIDANCE = 'Check whether unprivileged user namespaces are permitted, including any AppArmor restrictions. FVS does not change system security policy.';
const MACOS_CONFINEMENT_GUIDANCE = 'macOS could not start the read-only sandbox (sandbox-exec is missing, or it refused to start, which happens when FVS runs inside another sandbox). Run the profile from a normal terminal session. FVS does not change system security policy.';
const confinementGuidance = () => (process.platform === 'darwin' ? MACOS_CONFINEMENT_GUIDANCE : LINUX_CONFINEMENT_GUIDANCE);
const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
export const CONFINEMENT_UNAVAILABLE = 'read-only confinement is unavailable on this host';
const BSDTAR = '/usr/bin/tar';
const CHOICES = ['setup', 'continue-without-graph', 'cancel'];
const MAX_ARCHIVE_BYTES = 32 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const DOWNLOAD_TIMEOUT_MS = 120000;

export function hostTarget() {
  const arch = { arm64: 'aarch64', x64: 'x86_64' }[process.arch];
  const system = { darwin: 'apple-darwin', linux: 'unknown-linux-gnu', win32: 'pc-windows-msvc' }[process.platform];
  return arch && system ? `${arch}-${system}` : `${process.arch}-${process.platform}`;
}

function toolsHome() {
  return path.resolve(process.env.FVS_TOOLS_HOME || path.join(os.homedir(), '.fvs', 'tools'));
}

export function managedProbePath(root = toolsHome(), target = hostTarget(), release = PROBE_RELEASE) {
  return path.join(root, release.tool, `${release.version}-${target}`, release.tool);
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function sha256File(file) {
  return sha256(fs.readFileSync(file));
}

export function executableFile(file) {
  try {
    if (!fs.statSync(file).isFile()) return null;
    fs.accessSync(file, fs.constants.X_OK);
    return file;
  } catch {
    return null;
  }
}

export function which(name) {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const found = executableFile(path.join(dir, name));
    if (found) return found;
  }
  return null;
}

// Realpath of the longest existing ancestor plus the missing tail, so sandbox
// rules name the paths the kernel actually sees (/tmp is /private/tmp). The native call also gives
// the case that the disk records, which the JavaScript one does not.
function realish(file) {
  let head = path.resolve(file);
  const tail = [];
  while (!fs.existsSync(head)) {
    const parent = path.dirname(head);
    if (parent === head) break;
    tail.unshift(path.basename(head));
    head = parent;
  }
  return path.join(fs.realpathSync.native(head), ...tail);
}

// Whether child is parent or lies in it, for two results of realish, to REFUSE a place. On macOS and Windows one
// folder can have several spellings (letter case, Unicode form, the /System/Volumes/Data view), so the text is
// compared without them, and either sign is enough. Use withinForWrite to allow a place.
export function within(parent, child) {
  const fold = ['darwin', 'win32'].includes(process.platform) ? (file) => file.normalize('NFD').toLowerCase() : (file) => file;
  return contains(fold(parent), fold(child)) || hasAncestor(parent, child);
}

// The same question to GRANT write access: the exact text and the file-system objects must both agree, because on
// a case-sensitive volume Project is not project.
export function withinForWrite(parent, child) {
  return contains(parent, child) && hasAncestor(parent, child);
}

// Whether parent is child or one of its existing ancestors, as a file-system object.
function hasAncestor(parent, child) {
  const identity = (file) => {
    try {
      const { dev, ino } = fs.statSync(file, { bigint: true });
      return `${dev}:${ino}`;
    } catch {
      return null; // absent, or unreadable to this user
    }
  };
  const target = identity(parent);
  if (target === null) return false;
  for (let at = child; ; at = path.dirname(at)) {
    if (identity(at) === target) return true;
    if (path.dirname(at) === at) return false;
  }
}

function insideRoot(root, relative) {
  if (typeof relative !== 'string' || relative === '' || path.isAbsolute(relative)) return null;
  const resolved = path.resolve(root, relative);
  const back = path.relative(root, resolved);
  if (back === '..' || back.startsWith(`..${path.sep}`) || path.isAbsolute(back)) return null;
  return resolved;
}

// Reads the three scalar keys probe-aeneas uses from aeneas-config.yml. A key
// that is repeated or not a plain scalar is reported rather than guessed.
// charon.cargo_args is informational: a scalar, an inline list or a block list,
// and never a provenance problem.
function readAeneasConfig(file) {
  const wanted = new Set(['aeneas.commit', 'crate.dir', 'aeneas_args.dest']);
  const values = {};
  const problems = [];
  const unquote = (text) => text.trim().replace(/^(["'])(.*)\1$/, '$2');
  let cargoArgs = null;
  let inCargoArgs = false;
  let section = null;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '');
    if (/^\s*(#|$)/.test(line)) continue;
    const listed = inCargoArgs ? line.match(/^\s+-\s+(.+)$/) : null;
    if (listed) {
      cargoArgs.push(unquote(listed[1]));
      continue;
    }
    inCargoArgs = false;
    const top = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (top) {
      section = top[1];
      continue;
    }
    const child = line.match(/^\s+([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!child || !section) continue;
    const key = `${section}.${child[1]}`;
    if (key === 'charon.cargo_args') {
      const text = child[2].trim();
      const inline = text.match(/^\[(.*)\]$/);
      cargoArgs = inline ? (inline[1].match(/"[^"]*"|'[^']*'|[^,\s][^,]*/g) ?? []).map(unquote) : text ? [unquote(text)] : [];
      inCargoArgs = text === '';
      continue;
    }
    if (!wanted.has(key)) continue;
    const value = child[2].trim().replace(/^(["'])(.*)\1$/, '$2');
    if (key in values) problems.push(`aeneas-config.yml repeats ${key}`);
    else if (!value || /^[[{|>&*!]/.test(value)) problems.push(`aeneas-config.yml ${key} is not a plain scalar`);
    else values[key] = value;
  }
  return { values, problems, cargoArgs };
}

function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Actual provenance of the project's current extraction: the generated
// translation.json, the Aeneas pin in lake-manifest.json and aeneas-config.yml,
// and lean-toolchain. The FVS-vendored Aeneas revision is never substituted.
export function readProvenance(projectRoot) {
  const problems = [];
  const provenance = {
    projectRoot,
    rustProject: projectRoot,
    translationJson: null,
    translationSha256: null,
    aeneasVersion: null,
    charonVersion: null,
    aeneasRev: null,
    aeneasConfigCommit: null,
    leanToolchain: null,
    problems,
  };
  let stat = null;
  try {
    stat = fs.statSync(projectRoot);
  } catch {
    stat = null;
  }
  if (!stat?.isDirectory()) {
    problems.push(`project root is not a directory: ${projectRoot}`);
    return provenance;
  }

  const configFile = path.join(projectRoot, 'aeneas-config.yml');
  let config = { values: {}, problems: [] };
  if (fs.existsSync(configFile)) {
    config = readAeneasConfig(configFile);
    problems.push(...config.problems);
  } else {
    problems.push('aeneas-config.yml is missing (the probe-aeneas project route requires it)');
  }
  provenance.aeneasConfigCommit = config.values['aeneas.commit'] ?? null;
  if (config.cargoArgs) provenance.charonCargoArgs = config.cargoArgs;
  const crateDir = config.values['crate.dir'];
  if (crateDir && crateDir !== '.') {
    const crateRoot = insideRoot(projectRoot, crateDir);
    if (!crateRoot || !withinForWrite(realish(projectRoot), realish(crateRoot))) problems.push(`crate.dir escapes the project root: ${crateDir}`);
    else if (fs.existsSync(path.join(crateRoot, 'Cargo.toml'))) provenance.rustProject = crateRoot;
  }
  const dest = config.values['aeneas_args.dest'];
  const translationDir = dest ? insideRoot(projectRoot, dest) : projectRoot;
  if (!translationDir) problems.push(`aeneas_args.dest escapes the project root: ${dest}`);

  const translationFile = translationDir ? path.join(translationDir, 'translation.json') : null;
  if (translationFile && fs.existsSync(translationFile)) {
    provenance.translationJson = translationFile;
    try {
      const bytes = fs.readFileSync(translationFile);
      provenance.translationSha256 = sha256(bytes);
      const manifest = JSON.parse(bytes.toString('utf8'));
      for (const [field, key] of [['aeneas_version', 'aeneasVersion'], ['charon_version', 'charonVersion']]) {
        if (typeof manifest?.[field] === 'string' && manifest[field]) provenance[key] = manifest[field];
        else problems.push(`translation.json has no ${field}`);
      }
    } catch (error) {
      problems.push(`cannot read translation.json: ${error.message}`);
    }
  } else if (translationDir) {
    problems.push('generated translation.json is missing (regenerate the extraction with Aeneas emitting translation.json)');
  }

  const manifestFile = path.join(projectRoot, 'lake-manifest.json');
  try {
    const packages = readJsonFile(manifestFile).packages;
    const aeneas = Array.isArray(packages)
      ? packages.filter((item) => item?.name === 'aeneas')
      : [];
    if (aeneas.length !== 1) problems.push('lake-manifest.json must pin exactly one aeneas package');
    else if (!/^[0-9a-f]{40}$/.test(aeneas[0].rev ?? '')) problems.push('lake-manifest.json aeneas rev is not a full commit');
    else provenance.aeneasRev = aeneas[0].rev;
  } catch (error) {
    problems.push(`cannot read lake-manifest.json: ${error.message}`);
  }

  try {
    const toolchain = fs.readFileSync(path.join(projectRoot, 'lean-toolchain'), 'utf8').trim();
    if (toolchain) provenance.leanToolchain = toolchain;
    else problems.push('lean-toolchain is empty');
  } catch {
    problems.push('lean-toolchain is missing');
  }

  // Aeneas release builds report their release tag (nightly-YYYY.MM.DD-<short commit>) as aeneas_version;
  // the commit suffix is what has to match the lake-manifest pin.
  const pinMatches = (pin) => {
    const short = /^nightly-\d{4}\.\d{2}\.\d{2}-([0-9a-f]{7,40})$/.exec(pin)?.[1] ?? pin;
    return /^[0-9a-f]{7,40}$/.test(short) && provenance.aeneasRev.startsWith(short);
  };
  if (provenance.aeneasRev && provenance.aeneasVersion && !pinMatches(provenance.aeneasVersion)) {
    problems.push(`conflict: translation.json aeneas_version ${provenance.aeneasVersion} does not match lake-manifest.json aeneas ${provenance.aeneasRev}`);
  }
  if (provenance.aeneasRev && provenance.aeneasConfigCommit && !pinMatches(provenance.aeneasConfigCommit)) {
    problems.push(`conflict: aeneas-config.yml aeneas.commit ${provenance.aeneasConfigCommit} does not match lake-manifest.json aeneas ${provenance.aeneasRev}`);
  }
  return provenance;
}

// Deny-everything profile for version checks, so resolution cannot trigger a
// rustup auto-install or any other write even through a proxy binary.
const READ_ONLY_DEVICES = [
  '(literal "/dev/null")',
  '(literal "/dev/zero")',
  '(literal "/dev/dtracehelper")',
  '(regex #"^/dev/tty")',
  '(regex #"^/dev/fd/")',
];
const READ_ONLY_POLICY = [
  '(version 1)',
  '(allow default)',
  '(deny network*)',
  '(deny file-write*)',
  `(allow file-write* ${READ_ONLY_DEVICES.join(' ')})`,
].join('\n');

// Whether the macOS sandbox wrapper can start at all here, found once per wrapper path by running
// /usr/bin/true under the same policy. A host can ship sandbox-exec and still refuse to
// initialise a sandbox (for example inside another sandbox), and that must not read as
// a failure of the tool being checked.
// Only a passing check is kept: a failure may be transient (no process slot, no file handle), so
// the next call checks again.
const sandboxStarted = new Set();
function sandboxStartError(sandboxExec) {
  if (sandboxStarted.has(sandboxExec)) return null;
  const ready = spawnSync(sandboxExec, ['-p', READ_ONLY_POLICY, '/usr/bin/true'], { encoding: 'utf8', timeout: 60000 });
  if (ready.status === 0 && !ready.error) {
    sandboxStarted.add(sandboxExec);
    return null;
  }
  return `macOS confinement unavailable: ${firstLine(`${ready.stderr ?? ''}${ready.stdout ?? ''}`) || ready.error?.message || `sandbox-exec exited ${ready.status}`}`;
}

// A result with confinementError means the wrapper could not start, so the command was never run.
// A result without it, and ok false, means the command itself ran and failed.
export function readOnlyRun(bin, args, cwd, { projectRoot = null, toolPaths = null, sandboxExec = SANDBOX_EXEC } = {}) {
  if (process.platform === 'linux') {
    const unavailable = (diagnostic) => ({
      ok: false, stdout: '', output: '', confinementError: `Linux confinement unavailable: ${diagnostic}`,
    });
    try {
      const plan = planLinuxSandbox({
        command: bin, commandArgs: args, cwd, sourceEnv: process.env,
        readOnlyPaths: projectRoot ? [projectRoot] : [], toolPaths,
      });
      const ready = runLinuxSandbox({
        ...plan, command: '/usr/bin/true',
        args: [...plan.args.slice(0, -args.length - 1), '/usr/bin/true'],
      });
      if (!ready.ok) return unavailable(ready.stderr.trim() || ready.error);
      const result = bin === '/usr/bin/true' && args.length === 0 ? ready : runLinuxSandbox(plan);
      if (!result.ok && (/^bwrap:/m.test(result.stderr) || ['ENOENT', 'EACCES'].includes(result.spawnError))) {
        return unavailable(result.stderr.trim() || result.error);
      }
      const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
      return { ok: result.ok, stdout: (result.stdout ?? '').trim(), output: output || result.error || '' };
    } catch (error) {
      return unavailable(error.message);
    }
  }
  if (process.platform !== 'darwin' || !fs.existsSync(sandboxExec)) {
    return { ok: false, stdout: '', output: '', confinementError: CONFINEMENT_UNAVAILABLE };
  }
  const startError = sandboxStartError(sandboxExec);
  if (startError) return { ok: false, stdout: '', output: '', confinementError: startError };
  const argv = [sandboxExec, '-p', READ_ONLY_POLICY, bin, ...args];
  const result = spawnSync(argv[0], argv.slice(1), {
    cwd,
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, RUSTUP_AUTO_INSTALL: '0' },
  });
  // A spawn error means the wrapper itself did not run (EAGAIN, ENOENT, EACCES, EMFILE and the like), whatever
  // the exit status says. An error after the child started (a timeout, an overfull output buffer) means the
  // command ran and failed: that is not a confinement failure.
  if (result.error && !(result.pid > 0)) {
    return { ok: false, stdout: '', output: '', confinementError: `macOS confinement unavailable: ${result.error.message}` };
  }
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  return { ok: !result.error && result.status === 0, stdout: (result.stdout ?? '').trim(), output: output || result.error?.message || '' };
}

function firstLine(text) {
  return text.split(/\r?\n/)[0].trim();
}

// Helper verification is by exact `--version` output, resolved the same way
// upstream resolves each helper. Digests are not compared: probe-rust is a
// source build whose binary differs per host, and the official scip,
// probe-lean and rustup builds are identified by their release version; their
// observed digests are recorded as evidence in the test fixture instead.
// Version 0.11.0 of probe-rust cannot distinguish the tested source commit
// from the v0.11.0 tag, so the manual step pins the commit.
function checkHelpers(spec, provenance, selected) {
  const cwd = provenance.rustProject;
  const context = { projectRoot: provenance.projectRoot, toolPaths: selected };
  const results = {};
  for (const [name, expected] of Object.entries(spec)) {
    const bin = selected.helpers[name];
    const entry = { status: 'missing', path: bin, expected: expected.version, found: null };
    if (name === 'probe-lean') entry.libraryPath = selected.libraryPath;
    if (name === 'rust-analyzer') entry.rustupPath = selected.rustupPath;
    results[name] = entry;
    if (!bin) continue;
    const version = readOnlyRun(bin, ['--version'], cwd, context);
    if (version.confinementError) {
      entry.status = 'incompatible';
      entry.confinementError = version.confinementError;
      continue;
    }
    if (!version.ok) {
      entry.found = firstLine(version.output);
      if (name !== 'rust-analyzer') entry.status = 'incompatible';
      continue;
    }
    entry.found = firstLine(version.stdout);
    // No tested version (an unverified run): a helper that answers --version counts as present.
    entry.status = expected.version === null || entry.found === expected.version ? 'ok' : 'incompatible';
    if (entry.status === 'ok' && name === 'probe-lean' &&
        !selected.libraries.includes(selected.libraryPath)) {
      entry.status = 'missing';
      entry.found += ` (library directory ${selected.libraryPath} is missing)`;
    }
    if (entry.status === 'ok' && expected.components) {
      const rustup = selected.rustupPath;
      const listed = rustup ? readOnlyRun(rustup, ['component', 'list', '--installed'], cwd, context) : null;
      if (listed?.confinementError) {
        entry.status = 'incompatible';
        entry.found = null;
        entry.confinementError = listed.confinementError;
        continue;
      }
      const installed = listed?.ok ? listed.stdout.split(/\r?\n/).map((line) => line.trim()) : [];
      const absent = expected.components.filter((component) =>
        !installed.some((line) => line === component || line.startsWith(`${component}-`)));
      if (absent.length > 0) {
        entry.status = 'missing';
        entry.found += ` (missing rustup components: ${absent.join(', ')})`;
      }
    }
  }
  return results;
}

// The probe-aeneas a run would use. The profile asks this too, so both look at the same executable.
export function candidateProbe(explicit, target, allowUnverified) {
  if (explicit) {
    if (!path.isAbsolute(explicit)) return { source: 'explicit', path: explicit, error: '--probe must be an absolute path' };
    return { source: 'explicit', path: explicit };
  }
  const managed = managedProbePath(toolsHome(), target);
  const onPath = which('probe-aeneas');
  // An unverified run is for the user's newer probe, so PATH comes before the pinned release.
  if (allowUnverified && onPath) return { source: 'path', path: onPath };
  if (fs.existsSync(managed)) return { source: 'fvs-managed', path: managed };
  return onPath ? { source: 'path', path: onPath } : null;
}

// null when a `--version` line names a probe-aeneas whose extracts FVS reads, else the reason.
export function probeVersionProblem(line) {
  const found = line.startsWith('probe-aeneas ') ? parseVersion(line.slice('probe-aeneas '.length)) : null;
  return found && versionAtLeast(found, MINIMUM_VERSION)
    ? null : `found "${line}", an unverified run needs probe-aeneas ${MINIMUM_VERSION.join('.')} or newer`;
}

function checkProbe(candidate, asset, cwd, context, allowUnverified) {
  if (!candidate) return { status: 'missing', reason: 'probe-aeneas is not installed' };
  const probe = { ...candidate, status: 'incompatible' };
  if (candidate.error) return { ...probe, reason: candidate.error };
  const bin = executableFile(candidate.path);
  if (!bin) return { ...probe, status: 'missing', reason: `${candidate.path} is not an executable file` };
  probe.path = fs.realpathSync(bin);
  probe.sha256 = sha256File(probe.path);
  probe.official = Boolean(asset?.executableSha256) && probe.sha256 === asset.executableSha256;
  if (!probe.official && !allowUnverified) {
    return { ...probe, reason: 'the probe-aeneas executable does not match the pinned executable digest' };
  }
  const version = readOnlyRun(probe.path, ['--version'], cwd, context);
  if (version.confinementError) return { ...probe, confinementError: version.confinementError, reason: version.confinementError };
  probe.version = firstLine(version.ok ? version.stdout : version.output);
  if (allowUnverified) {
    const problem = version.ok ? probeVersionProblem(probe.version) : `probe-aeneas --version failed: ${probe.version || 'no output'}`;
    return problem ? { ...probe, reason: problem } : { ...probe, status: 'ok' };
  }
  const expected = `probe-aeneas ${PROBE_RELEASE.version}`;
  if (!version.ok || probe.version !== expected) return { ...probe, reason: `found "${probe.version}", the tested release is "${expected}"` };
  return { ...probe, status: 'ok' };
}

function tupleMismatch(provenance) {
  return TESTED_TUPLES.map((tuple) => {
    const differences = [];
    if (provenance.aeneasRev !== tuple.aeneasRev) differences.push(`aeneas ${provenance.aeneasRev} != ${tuple.aeneasRev}`);
    if (provenance.charonVersion !== tuple.charonVersion) differences.push(`charon ${provenance.charonVersion} != ${tuple.charonVersion}`);
    if (provenance.leanToolchain !== tuple.leanToolchain) differences.push(`lean ${provenance.leanToolchain} != ${tuple.leanToolchain}`);
    return `${tuple.id}: ${differences.join('; ')}`;
  });
}

// The helpers an unverified run looks for. No version is tested for it, so none is expected.
const UNPINNED_HELPERS = Object.fromEntries(
  ['probe-rust', 'scip', 'probe-lean', 'rust-analyzer'].map((name) => [name, { version: null }]));

// The results resolveProbe itself ended in 'verified'. Only one of these lets confinedExtract
// label a run verified, so no caller can claim it with a flag or a look-alike object.
const verifiedResolutions = new WeakSet();

// Read-only classification of verified-probe readiness. It never installs,
// downloads or writes; version checks run under a deny-all-writes sandbox.
// allowUnverified is the caller's explicit opt-in: it relaxes only the tuple, digest and
// version match, can only end in 'unverified', and leaves every other refusal in place
// (platform, provenance, confinement, a missing or unusable probe).
export function resolveProbe({ projectRoot, probe = null, platform = hostTarget(), allowUnverified = false }) {
  const root = path.resolve(projectRoot);
  const provenance = readProvenance(root);
  const asset = PROBE_RELEASE.assets[platform];
  const result = {
    schema: 'fvs/probe-resolve',
    schemaVersion: 1,
    status: null,
    reasons: [],
    platform,
    platformSupported: Boolean(asset?.supported),
    provenance,
    tuple: null,
    probe: null,
    helpers: {},
    install: { available: false },
    choices: CHOICES,
    manual: [],
  };
  const finish = (status) => {
    result.status = status;
    if (status === 'verified') {
      result.choices = [];
      verifiedResolutions.add(result);
    }
    return result;
  };
  const unavailable = (diagnostic) => {
    result.confinementError = diagnostic;
    result.reasons.push(diagnostic);
    result.manual.push(confinementGuidance());
    return finish('incompatible');
  };

  if (!asset?.supported) {
    result.reasons.push(asset
      ? `${platform} is not a supported verified-probe platform: ${asset.reason}`
      : `no official probe-aeneas ${PROBE_RELEASE.tag} asset exists for ${platform}`);
    result.manual.push('Verified probe operations are unavailable on this platform. Continue without a graph for exploratory work.');
    return finish('unsupported-platform');
  }
  if (provenance.problems.length > 0) {
    result.reasons.push(...provenance.problems.map((problem) => `unknown provenance: ${problem}`));
    result.manual.push('Regenerate the Aeneas extraction so translation.json, lake-manifest.json and aeneas-config.yml agree, or continue without a graph.');
    return finish('unknown');
  }
  const tuple = TESTED_TUPLES.find((item) =>
    item.aeneasRev === provenance.aeneasRev &&
    item.charonVersion === provenance.charonVersion &&
    item.leanToolchain === provenance.leanToolchain);
  if (!tuple && !allowUnverified) {
    result.reasons.push(`no tested probe-aeneas tuple matches this project (${tupleMismatch(provenance).join(' | ')})`);
    result.manual.push('No probe-aeneas release is known to be compatible with this Aeneas/Charon/Lean combination; FVS will not select one by date. Continue without a graph, or ask the probe-aeneas maintainers for a compatible release.');
    return finish('incompatible');
  }
  const tested = allowUnverified ? { helpers: UNPINNED_HELPERS } : tuple.platforms[platform];
  if (!tested) {
    result.reasons.push(`tuple ${tuple.id} has no confined-run evidence on ${platform}`);
    return finish('unsupported-platform');
  }
  result.tuple = tuple?.id ?? null;

  // --platform is a reporting selector, never permission to run another
  // platform's tools or borrow its confinement/evidence on this host.
  if (platform !== hostTarget()) {
    result.platformSupported = false;
    result.reasons.push(`requested platform ${platform} does not match actual host ${hostTarget()}; cross-platform probe execution is disabled`);
    result.manual.push('Continue without a graph for exploratory work, or use a host with independent evidence for its exact target.');
    return finish('unsupported-platform');
  }

  let selected;
  try {
    selected = selectProbeToolPaths({ leanToolchain: provenance.leanToolchain });
  } catch (error) {
    // A refused path override leaves the probe unchecked; the caller still reports.
    result.reasons.push(`probe helpers not checked: ${error.message}`);
    result.manual.push('Fix or unset the helper path override, then rerun the profile.');
    return finish('not-checked');
  }
  if (process.platform === 'linux') {
    try {
      validateLinuxToolPaths(selected, { projectRoot: root });
    } catch (error) {
      return unavailable(`Linux confinement unavailable: unsupported helper layout: ${error.message}`);
    }
    const ready = readOnlyRun('/usr/bin/true', [], provenance.rustProject,
      { projectRoot: root, toolPaths: selected });
    if (ready.confinementError) return unavailable(ready.confinementError);
  }
  result.probe = checkProbe(candidateProbe(probe, platform, allowUnverified), asset, provenance.rustProject,
    { projectRoot: root, toolPaths: selected }, allowUnverified);
  if (result.probe.confinementError) return unavailable(result.probe.confinementError);
  result.helpers = checkHelpers(tested.helpers, provenance, selected);
  const blockedHelper = Object.values(result.helpers).find((helper) => helper.confinementError);
  if (blockedHelper) return unavailable(blockedHelper.confinementError);
  if (allowUnverified) {
    if (!tuple) result.reasons.push(`unverified run requested: no tested probe-aeneas tuple matches this project (${tupleMismatch(provenance).join(' | ')})`);
    // A helper gap is reported, not refused: the sandbox stops any download, and the probe fails by itself.
    for (const [name, helper] of Object.entries(result.helpers)) {
      if (helper.status !== 'ok') result.reasons.push(`${name} ${helper.status}${helper.found ? `: found "${helper.found}"` : ''}`);
    }
    if (result.probe.status !== 'ok') {
      result.reasons.push(`probe-aeneas ${result.probe.status}: ${result.probe.reason}`);
      result.manual.push(`Install a probe-aeneas release, and a probe-lean built for ${provenance.leanToolchain}, from their official release pages, then rerun. FVS installs neither for an untested tuple.`);
      return finish(result.probe.status);
    }
    return finish('unverified');
  }
  if (result.probe.status !== 'ok') {
    result.reasons.push(`probe-aeneas ${result.probe.status}: ${result.probe.reason}`);
    const destination = managedProbePath(toolsHome(), platform);
    result.install = {
      available: true,
      version: PROBE_RELEASE.version,
      tagCommit: PROBE_RELEASE.tagCommit,
      url: `${PROBE_RELEASE.baseUrl}${asset.asset}`,
      archiveSha256: asset.archiveSha256,
      executableSha256: asset.executableSha256,
      destination,
      pathChanges: 'none; FVS invokes the installed executable by absolute path',
    };
    result.manual.push(`FVS can install the official probe-aeneas ${PROBE_RELEASE.tag} side by side at ${destination} after consent (install --consent interactive). Manually: download ${result.install.url}, check sha256 ${asset.archiveSha256}, unpack it and pass the absolute executable path with --probe.`);
  }
  for (const [name, helper] of Object.entries(result.helpers)) {
    if (helper.status === 'ok') continue;
    result.reasons.push(`${name} ${helper.status}: expected "${helper.expected}", found ${helper.found ? `"${helper.found}"` : 'nothing'}`);
    result.manual.push(`${name}: ${HELPER_SETUP[platform]?.[name] ?? 'install the tested version manually'}`);
  }
  if (result.reasons.length > 0) result.manual.push(PREREQUISITE_NOTE);
  const states = [result.probe.status, ...Object.values(result.helpers).map((helper) => helper.status)];
  if (states.includes('incompatible')) return finish('incompatible');
  if (states.includes('missing')) return finish('missing');
  return finish('verified');
}

function renderResolveText(result) {
  const lines = [
    `FVS >> probe-aeneas: ${result.status}`,
    `Platform: ${result.platform}${result.platformSupported ? '' : ' (not supported for verified probe operations)'}`,
    `Project: ${result.provenance.projectRoot}`,
    `Provenance: aeneas ${result.provenance.aeneasRev ?? 'unknown'}, charon ${result.provenance.charonVersion ?? 'unknown'}, lean ${result.provenance.leanToolchain ?? 'unknown'}`,
  ];
  if (result.tuple) lines.push(`Tested tuple: ${result.tuple}`);
  if (result.probe?.path) lines.push(`Probe: ${result.probe.path} (${result.probe.source}, ${result.probe.version ?? 'version unknown'})`);
  for (const reason of result.reasons) lines.push(`- ${reason}`);
  if (result.choices.length > 0) {
    lines.push(`Choices: ${result.choices.join(' / ')}`);
    for (const step of result.manual) lines.push(`  setup: ${step}`);
  }
  return `${lines.join('\n')}\n`;
}

function sbplString(value) {
  if (/["\\\u0000-\u001f\u007f]/.test(value)) fatal(`path cannot be used in a sandbox profile: ${JSON.stringify(value)}`);
  return `"${value}"`;
}

function sbplRegexPath(value) {
  sbplString(value);
  return value.replace(/[.^$*+?()[\]{}|]/g, '\\$&');
}

// Tool homes and bin directories the confined run must never modify. They
// are denied after the allowances so no project, output or tmp allowance can
// reopen one of them.
export function protectedDirs(probePath = null) {
  const home = os.homedir();
  const dirs = [
    path.join(home, '.cargo'),
    path.join(home, '.rustup'),
    path.join(home, '.elan'),
    path.join(home, '.local'),
    path.join(home, '.probe-rust'),
    process.env.CARGO_HOME,
    process.env.RUSTUP_HOME,
    process.env.ELAN_HOME,
    toolsHome(),
    probePath && path.dirname(probePath),
    ...(process.env.PATH || '').split(path.delimiter).filter((dir) => path.isAbsolute(dir)),
  ].filter(Boolean).map(realish);
  return [...new Set(dirs)].sort();
}

// Refuse a crate, or a build folder that the probe may write to, that is a link to a place outside the project.
// A dangling link counts as one, because a write through it would make its target.
function checkBuildDirs(root, crate) {
  if (!withinForWrite(root, crate)) fatal(`crate.dir escapes the project root: ${crate}`);
  for (const [base, writable] of [[root, /^(?:\.lake|\.verilib|target(?:[a-z0-9]{6})?)$/i], [crate, /^(?:data|index\.scip|target(?:[a-z0-9]{6})?)$/i]]) {
    if (!fs.existsSync(base)) continue;
    for (const name of fs.readdirSync(base)) {
      const file = path.join(base, name);
      if (!writable.test(name) || !fs.lstatSync(file).isSymbolicLink()) continue;
      if (!fs.existsSync(file) || !withinForWrite(root, realish(file))) fatal(`build path is a link that leaves the project root: ${file}`);
    }
  }
}

// Generates the confinement profile for one extraction: deny all network,
// deny writes everywhere except the project build directories probe-aeneas,
// probe-rust, cargo and Lake write, the explicit output directory and a
// private tmp, then deny every tool home and bin directory again.
export function extractionPolicy({ projectRoot, rustProject, outputDir, privateTmp, protect }) {
  const root = realish(projectRoot);
  const crate = realish(rustProject);
  sbplString(root);
  checkBuildDirs(root, crate);
  const allow = [
    `(subpath ${sbplString(path.join(root, '.lake'))})`,
    `(subpath ${sbplString(path.join(root, '.verilib'))})`,
  ];
  for (const base of [...new Set([root, crate])]) {
    allow.push(`(subpath ${sbplString(path.join(base, 'target'))})`);
    allow.push(`(regex #"^${sbplRegexPath(base)}/target${'[A-Za-z0-9]'.repeat(6)}(/.*)?$")`);
  }
  allow.push(
    `(subpath ${sbplString(path.join(crate, 'data'))})`,
    `(literal ${sbplString(path.join(crate, 'index.scip'))})`,
    `(subpath ${sbplString(realish(outputDir))})`,
    `(subpath ${sbplString(realish(privateTmp))})`,
    ...READ_ONLY_DEVICES,
  );
  return [
    '(version 1)',
    ';; FVS confined probe-aeneas extraction. Later rules take precedence.',
    '(allow default)',
    '(deny network*)',
    '(deny file-write*)',
    ';; cargo creates target/ through a temporary sibling target<6 chars>',
    `(allow file-write*\n  ${allow.join('\n  ')})`,
    `(deny file-write*\n  ${protect.map((dir) => `(subpath ${sbplString(dir)})`).join('\n  ')})`,
  ].join('\n') + '\n';
}

// Signs that cargo metadata failed inside the probe. The probe can still exit 0, with most of the
// Rust call graph missing (for example a stable rust-analyzer on a nightly crate rejects --lockfile-path).
// A line counts only when it names one of these subjects and also reports a failure, so an echoed
// command line and a success message do not count. A failure word inside a path or an option does not either.
const FAILURE_WORD = String.raw`(?<![\w/.:-])(?:errors?|failed|failure|fatal|panicked)(?![\w/-])`;
const BAD_EXIT = String.raw`\bexit(?:ed|s)?(?: with)?(?: an?)?(?: exit)?(?: status| code| signal)?[:= ]*-?[1-9]|\breturned(?: an?)?(?: exit)? (?:status(?: code)?|code)[:= ]+-?[1-9]|\b(?:did not|didn't) exit successfully\b|\bnon-?zero\b|\b(?:killed|terminated) by\b`;
const REFUSED = String.raw`\b(?:cannot|could not|couldn't|unable to|unexpected argument|unrecognized|unknown (?:argument|flag|option)|unsupported|not supported|not found|is unstable)\b`;
const DEGRADED_PROBE_LOG = [
  [/\bcargo[ -]metadata\b|--lockfile-path\b|\bload(?:ing)? (?:the )?(?:cargo )?workspace\b/gi, new RegExp(`${FAILURE_WORD}|${BAD_EXIT}|${REFUSED}`, 'gi')],
  [/\bCargo\.(?:lock|toml)\b|\block ?file\b|\bscip\b|\brust-analyzer\b/gi, new RegExp(`${FAILURE_WORD}|${BAD_EXIT}`, 'gi')],
  [/\b(?:scip|rust-analyzer)\b/gi, /\b(?:scip|rust-analyzer)\b[`'"]? (?:binary |executable |command )?(?:is |was )?not (?:found|installed)\b/gi],
];
const NO_FAILURE = /\b(?:without|no|zero|0)(?: any)? (?:errors?|failures?)\b|\b0 failed\b|\b(?:errors?|failed|failures?)\s*[:=]\s*0\b|\b(?:did not|didn't|never|not) fail(?:ed)?\b/gi;
const REASON_CHARS = 300;

const LOG_CHUNK = 1024 * 1024;
const LOG_EDGE = 4096;

const cleanLog = (raw) => raw.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').replace(/[\u0000-\u001f\u007f]+/g, ' ');

// Each piece is a whole line, or one window of a very long line. What a rule found stays until the line ends, so
// its subject and its failure can be in different windows.
function degradedReasonsOf(pieces) {
  const reasons = new Set();
  let found = [];
  for (const { raw, starts, ends } of pieces) {
    if (starts) found = DEGRADED_PROBE_LOG.map(() => ({ subject: false, excerpt: null }));
    const line = starts && ends ? cleanLog(raw).trim() : cleanLog(raw);
    const claims = line.replace(NO_FAILURE, (text) => ' '.repeat(text.length));
    // Two windows share 2 * LOG_EDGE characters. A match near a cut can be half a word or half a "0 errors", so
    // it counts only in the window that shows the text around it. The 64 cover an escape sequence at the limit.
    const from = starts ? 0 : cleanLog(raw.slice(0, LOG_EDGE)).length - 64;
    const to = ends ? Infinity : cleanLog(raw.slice(0, -LOG_EDGE)).length;
    const first = (pattern) => {
      for (const match of claims.matchAll(pattern)) if (match.index >= from && match.index < to) return match;
      return null;
    };
    DEGRADED_PROBE_LOG.forEach(([subject, sign], rule) => {
      const state = found[rule];
      state.subject ||= first(subject) !== null;
      if (state.excerpt !== null || (ends && !state.subject)) return;
      const failure = first(sign);
      if (!failure) return;
      // Only the reported excerpt is cut, around the failure, and never the text that is searched.
      const start = line.length <= REASON_CHARS ? 0 : Math.max(0, Math.min(failure.index - 100, line.length - REASON_CHARS));
      state.excerpt = line.slice(start, start + REASON_CHARS).trim();
    });
    const reported = ends && found.find((state) => state.subject && state.excerpt !== null);
    if (reported) reasons.add(reported.excerpt);
    if (reasons.size === 5) break;
  }
  return [...reasons];
}

// The distinct log lines that say so, cleaned for a report; empty when the log shows no such failure.
export function detectDegradedProbeLog(log) {
  return degradedReasonsOf(String(log ?? '').split(/\r?\n|\r/).map((raw) => ({ raw, starts: true, ends: true })));
}

// The same for log files of any size.
export function detectDegradedProbeFiles(files) {
  return degradedReasonsOf(logPieces(files));
}

function* logChunks(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(LOG_CHUNK);
    for (let size; (size = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0;) yield Buffer.from(buffer.subarray(0, size));
  } finally {
    fs.closeSync(fd);
  }
}

// Every line of the log files, whatever their size. The files are separate texts: the last line of one never
// joins the first line of the next. An endless line is read in overlapping windows.
function* logPieces(files) {
  for (const file of files) {
    const decoder = new StringDecoder('utf8');
    let rest = '';
    let starts = true;
    for (const chunk of logChunks(file)) {
      const lines = (rest + decoder.write(chunk)).split(/\r?\n|\r/);
      rest = lines.pop();
      for (const raw of lines) {
        yield { raw, starts, ends: true };
        starts = true;
      }
      if (rest.length > LOG_CHUNK) {
        yield { raw: rest, starts, ends: false };
        rest = rest.slice(-2 * LOG_EDGE);
        starts = false;
      }
    }
    yield { raw: rest + decoder.end(), starts, ends: true };
  }
}

// The log text a result carries: whole up to 1 MiB for each file, else its start and its end.
function logText(files) {
  return files.map((file) => {
    const { size } = fs.statSync(file);
    if (size <= LOG_CHUNK) return fs.readFileSync(file, 'utf8');
    const half = LOG_CHUNK / 2;
    const fd = fs.openSync(file, 'r');
    try {
      const read = (position) => {
        const buffer = Buffer.alloc(half);
        return buffer.toString('utf8', 0, fs.readSync(fd, buffer, 0, half, position));
      };
      return `${read(0)}\n[FVS left out ${size - 2 * half} bytes of the probe log here]\n${read(size - half)}`;
    } finally {
      fs.closeSync(fd);
    }
  }).filter(Boolean).map((text) => (text.endsWith('\n') ? text : `${text}\n`)).join('');
}

// Both streams go to stderr, so stdout holds the JSON result alone.
function echoLogs(files) {
  for (const file of files) {
    let last = 10;
    for (const chunk of logChunks(file)) {
      process.stderr.write(chunk);
      last = chunk[chunk.length - 1];
    }
    if (last !== 10) process.stderr.write('\n');
  }
}

// Run the probe by absolute path under native confinement, and label the result. A run is verified only
// with `resolution`, the verified result of resolveProbe for this same project and this same executable; every
// other accepted run is unverified. A log with a failed cargo metadata is reported whatever the exit status.
export function confinedExtract({ resolution = null, allowUnverified = false, ...options }) {
  const resolved = !allowUnverified && verifiedResolutions.has(resolution)
    && resolution.provenance.projectRoot === path.resolve(options.projectRoot)
    && resolution.probe.path === options.probePath && resolution.probe.sha256 === sha256File(options.probePath);
  const { degradedReasons = [], ...run } = runConfined({ ...options, allowUnverified });
  const verified = resolved && run.ok;
  if (degradedReasons.length > 0) {
    process.stderr.write([
      'FVS >> WARNING: DEGRADED RUST CALL GRAPH. The probe log shows a failed cargo metadata or code index, so call edges and functions can be missing even when the probe exits 0.',
      ...degradedReasons.map((reason) => `FVS >>   ${reason}`),
      'FVS >> Use a rust-analyzer that matches the Rust toolchain of the crate, then run the probe again.',
    ].join('\n') + '\n');
  }
  return {
    ...run,
    verificationMode: verified ? 'verified' : run.ok || allowUnverified ? 'unverified' : null,
    unverified: !verified,
    degraded: degradedReasons.length > 0,
    degradedReasons,
  };
}

// Schema 3.0 always applies; the exact pinned version applies unless the caller opted into an unverified run.
function checkExtract(envelope, allowUnverified) {
  validateEnvelope(envelope);
  if (!allowUnverified && envelope.tool.version !== PROBE_RELEASE.version) fatal(`extract came from probe-aeneas ${envelope.tool.version}`);
}

const MAX_EXTRACT_BYTES = 256 * 1024 * 1024;

// The candidate the confined probe wrote. The probe owns that directory, so the file is checked through the
// open descriptor: a link, a device or a second name for another file is refused.
function readCandidate(file) {
  const found = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!found) fatal('probe-aeneas exited with 0 and wrote no extract');
  if (!found.isFile()) fatal('probe output must be an independent regular file');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) fatal('probe output must be an independent regular file');
    if (stat.size > MAX_EXTRACT_BYTES) fatal('probe output exceeds size limit');
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

// macOS: the probe works on the project in place, because Seatbelt cannot mount a copy at its path, so the policy
// still opens the build directories of extractionPolicy. Everything else it writes stays in two private folders of the stage.
function runMacStagedExtract({ stage, probePath, projectRoot, rustProject, withPublicApi, logFds }) {
  const [outputDir, privateTmp] = ['output', 'tmp'].map((name) => path.join(stage, name));
  for (const directory of [outputDir, privateTmp]) fs.mkdirSync(directory, { mode: 0o700 });
  const candidate = path.join(outputDir, 'extract.json');
  const policy = extractionPolicy({ projectRoot, rustProject, outputDir, privateTmp, protect: protectedDirs(probePath) });
  const args = ['-p', policy, probePath, 'extract', projectRoot, '-o', candidate];
  if (withPublicApi) args.push('--with-public-api');
  const child = spawnSync(SANDBOX_EXEC, args, {
    cwd: outputDir,
    stdio: ['ignore', ...logFds],
    timeout: 30 * 60 * 1000,
    env: { ...process.env, TMPDIR: `${privateTmp}/` },
  });
  const result = { ok: false, status: child.status, signal: child.signal, policy };
  if (child.error || child.status !== 0) {
    return { ...result, error: child.error?.message ?? `probe-aeneas exited with ${child.status ?? child.signal}` };
  }
  try {
    return { ...result, ok: true, outputText: readCandidate(candidate) };
  } catch (error) {
    return { ...result, error: error.message };
  }
}

// Both platforms: refuse a bad destination before anything runs, let the probe write only to private staging,
// then publish a validated, nonempty graph atomically. An existing destination is never changed.
function runConfined({ probePath, projectRoot, rustProject, output, withPublicApi = false, stdio = 'inherit', toolPaths = null, allowUnverified }) {
  const linux = process.platform === 'linux';
  if (!linux && process.platform !== 'darwin') return { ok: false, error: 'extraction confinement is unavailable on this host' };
  if (!linux && !fs.existsSync(SANDBOX_EXEC)) return { ok: false, error: `${SANDBOX_EXEC} is unavailable` };
  let stage = null;
  let identity = null;
  let logs = {};
  let status = null;
  try {
    const selected = toolPaths ?? (linux ? selectProbeToolPaths({ projectRoot }) : { executables: [], libraries: [] });
    const toolFiles = linux ? validateLinuxToolPaths(selected, { projectRoot }).protectedPaths
      : [...selected.executables, ...selected.libraries].map(realish);
    const root = fs.realpathSync.native(projectRoot);
    const outputDir = fs.realpathSync.native(path.dirname(path.resolve(output)));
    const outputFile = path.join(outputDir, path.basename(output));
    const toolDirectory = [...protectedDirs(probePath), ...toolFiles].find((directory) => within(directory, outputFile));
    if (toolDirectory) return { ok: false, error: `output must not be inside a protected tool directory: ${toolDirectory}` };
    if (within(root, outputFile)) return { ok: false, error: `output must be outside the project: ${outputFile}` };
    // lstat, so a dangling symlink and every special file count as existing too.
    if (fs.lstatSync(outputFile, { throwIfNoEntry: false })) {
      return { ok: false, error: `output already exists; left unchanged: ${outputFile}` };
    }

    // A project-local TMPDIR must not put the stage inside the project.
    const base = [os.tmpdir(), '/tmp'].map((directory) => fs.realpathSync.native(directory)).find((directory) => !within(root, directory));
    if (!base) return { ok: false, error: 'no temporary directory outside the project is available for staging' };
    stage = fs.mkdtempSync(path.join(base, 'fvs-probe-run-'));
    identity = fs.lstatSync(stage);
    // The probe gets the open log files only: the stage folder itself is not writable to it.
    const logFiles = ['stdout.log', 'stderr.log'].map((name) => path.join(stage, name));
    let [outFd, errFd] = [null, null];
    let closeError = null;
    let child;
    try {
      outFd = fs.openSync(logFiles[0], 'ax', 0o600);
      errFd = fs.openSync(logFiles[1], 'ax', 0o600);
      const logFds = [outFd, errFd];
      child = linux
        ? runLinuxStagedExtract({ probePath, projectRoot, rustProject, withPublicApi, toolPaths: selected, logFds })
        : runMacStagedExtract({ stage, probePath, projectRoot, rustProject, withPublicApi, logFds });
    } finally {
      for (const fd of [outFd, errFd]) {
        try {
          if (fd !== null) fs.closeSync(fd);
        } catch (error) {
          closeError ??= error; // the other one is still closed
        }
      }
    }
    if (closeError) throw closeError;
    status = child.status ?? null;
    logs = { log: logText(logFiles), degradedReasons: detectDegradedProbeFiles(logFiles) };
    if (stdio === 'inherit') echoLogs(logFiles);
    removeStage(stage, identity);
    stage = null;
    if (!child.ok || typeof child.outputText !== 'string') {
      return {
        ok: false, status, signal: child.signal ?? null, ...logs,
        error: child.error ?? 'confined probe produced no candidate graph',
        ...(child.cleanupError ? {
          cleanupError: child.cleanupError,
          retainedStage: child.retainedStage,
          primaryError: child.primaryError,
        } : {}),
      };
    }
    const envelope = JSON.parse(child.outputText);
    checkExtract(envelope, allowUnverified);
    project(envelope, withPublicApi); // Reject malformed or empty canonical inventories before publication.
    // The file is written in full beside the destination, because a link cannot cross file systems. The link then
    // fails on an existing output, including one created while the confined probe was running.
    // This folder is the second stage: removed, or reported as retained, by the same rules as the first.
    stage = fs.mkdtempSync(path.join(outputDir, '.fvs-probe-output-'));
    identity = fs.lstatSync(stage);
    const candidate = path.join(stage, 'extract.json');
    fs.writeFileSync(candidate, child.outputText, { mode: 0o600, flag: 'wx' });
    fs.linkSync(candidate, outputFile);
    removeStage(stage, identity);
    stage = null;
    return { ok: true, status, signal: child.signal ?? null, output: outputFile, outputSha256: sha256(child.outputText), policy: child.policy, ...logs };
  } catch (error) {
    try {
      if (stage) removeStage(stage, identity); // never a folder that replaced the stage
      stage = null;
    } catch { /* reported as retained */ }
    return { ok: false, status, ...logs, error: error.message, ...(stage ? { retainedStage: stage } : {}) };
  }
}

function tarString(block, start, length) {
  const end = block.indexOf(0, start);
  return block.toString('utf8', start, end >= 0 && end < start + length ? end : start + length);
}

function tarSize(block) {
  if (block[124] & 0x80) fatal('archive member size uses an unsupported encoding');
  const text = tarString(block, 124, 12).trim();
  if (!/^[0-7]+$/.test(text)) fatal('archive member size is malformed');
  return parseInt(text, 8);
}

function paxRecords(buffer) {
  const records = {};
  let offset = 0;
  while (offset < buffer.length) {
    const space = buffer.indexOf(0x20, offset);
    const length = parseInt(buffer.toString('utf8', offset, space), 10);
    if (space < 0 || !Number.isInteger(length) || length <= 0) fatal('archive pax header is malformed');
    const record = buffer.toString('utf8', space + 1, offset + length - 1);
    const equals = record.indexOf('=');
    if (equals < 0) fatal('archive pax header is malformed');
    records[record.slice(0, equals)] = record.slice(equals + 1);
    offset += length;
  }
  return records;
}

// Strict reader for an uncompressed tar stream. Only regular files and
// directory entries named in `members` are accepted; links, devices, FIFOs,
// duplicates, absolute or traversal names and unexpected names are rejected.
export function inspectTar(buffer, { members, executable }) {
  const seen = new Set();
  let executableBytes = null;
  let pending = {};
  let offset = 0;
  while (offset + 512 <= buffer.length) {
    const block = buffer.subarray(offset, offset + 512);
    if (block.every((byte) => byte === 0)) break;
    const stored = parseInt(tarString(block, 148, 8).trim(), 8);
    let checksum = 0;
    for (let index = 0; index < 512; index += 1) checksum += index >= 148 && index < 156 ? 32 : block[index];
    if (stored !== checksum) fatal('archive header checksum mismatch');
    const type = String.fromCharCode(block[156] || 48);
    const size = tarSize(block);
    const body = buffer.subarray(offset + 512, offset + 512 + size);
    if (body.length !== size) fatal('archive is truncated');
    offset += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      pending = paxRecords(body);
      continue;
    }
    const prefix = tarString(block, 345, 155);
    const headerName = prefix ? `${prefix}/${tarString(block, 0, 100)}` : tarString(block, 0, 100);
    const name = pending.path ?? headerName;
    const linkName = pending.linkpath ?? tarString(block, 157, 100);
    pending = {};
    if (!['0', '5'].includes(type)) fatal(`archive member ${JSON.stringify(name)} is not a regular file or directory (type ${type})`);
    if (linkName) fatal(`archive member ${JSON.stringify(name)} is a link`);
    if (name.startsWith('/') || name.split('/').some((part) => part === '..' || part === '.')) {
      fatal(`archive member ${JSON.stringify(name)} escapes the archive root`);
    }
    if (seen.has(name)) fatal(`archive member ${JSON.stringify(name)} is duplicated`);
    seen.add(name);
    if (!members.includes(name)) fatal(`archive member ${JSON.stringify(name)} is unexpected`);
    if ((type === '5') !== name.endsWith('/')) fatal(`archive member ${JSON.stringify(name)} has the wrong type`);
    if (name === executable) executableBytes = Buffer.from(body);
  }
  if (seen.size === 0) fatal('archive is empty');
  if (!executableBytes) fatal(`archive has no ${executable}`);
  return executableBytes;
}

async function download(url, fetchImpl) {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!current.startsWith('https://')) fatal(`refusing a non-HTTPS download URL: ${current}`);
    const response = await fetchImpl(current, { redirect: 'manual', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) fatal('redirect without a Location header');
      current = new URL(location, current).href;
      continue;
    }
    if (response.status !== 200) fatal(`download failed with HTTP ${response.status}`);
    const declared = Number(response.headers.get('content-length') || 0);
    if (declared > MAX_ARCHIVE_BYTES) fatal('download is larger than the archive size limit');
    const chunks = [];
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > MAX_ARCHIVE_BYTES) fatal('download is larger than the archive size limit');
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  return fatal('too many redirects');
}

function appendAudit(parent, record) {
  fs.appendFileSync(path.join(parent, 'install-audit.jsonl'), `${JSON.stringify(record)}\n`, { mode: 0o600 });
}

// Installs one pinned official release into <toolsRoot>/probe-aeneas/<version>-<target>/.
// The compressed digest is checked before the archive is read, the single
// executable is staged in a private sibling directory and checked by digest
// and `--version`, and only then renamed into place. A preexisting
// destination is never replaced. Every attempt is appended to the audit log.
export async function installProbe({
  toolsRoot = toolsHome(),
  target = hostTarget(),
  release = PROBE_RELEASE,
  archive = null,
  decision,
  provenance = null,
  fetchImpl = globalThis.fetch,
}) {
  const asset = release.assets[target];
  if (!asset?.supported) fatal(`${target} is not installable: ${asset?.reason ?? 'no official asset'}`);
  if (!['interactive', 'policy'].includes(decision)) fatal('install requires an explicit consent decision');
  if (target !== hostTarget()) fatal(`cannot install executable for ${target} on actual host ${hostTarget()}`);
  const parent = path.join(toolsRoot, release.tool);
  const destination = path.join(parent, `${release.version}-${target}`);
  const record = {
    timestamp: new Date().toISOString(),
    tool: release.tool,
    version: release.version,
    tag: release.tag,
    tagCommit: release.tagCommit,
    releaseId: release.releaseId ?? null,
    assetId: asset.assetId ?? null,
    url: `${release.baseUrl}${asset.asset}`,
    source: archive ? `local archive ${path.resolve(archive)}` : 'download',
    platform: target,
    decision,
    provenance,
    expectedArchiveSha256: asset.archiveSha256,
    actualArchiveSha256: null,
    expectedExecutableSha256: asset.executableSha256,
    actualExecutableSha256: null,
    versionOutput: null,
    destination,
    outcome: null,
  };
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const executablePath = path.join(destination, release.tool);
  if (fs.existsSync(destination)) {
    const current = executableFile(executablePath) ? sha256File(executablePath) : null;
    record.actualExecutableSha256 = current;
    record.outcome = current === asset.executableSha256 ? 'already-installed' : 'failed: destination exists with unverified content; left unchanged';
    appendAudit(parent, record);
    if (record.outcome !== 'already-installed') fatal(record.outcome);
    return { ...record, executable: executablePath };
  }
  const staging = fs.mkdtempSync(path.join(parent, '.staging-'));
  try {
    const bytes = archive ? fs.readFileSync(archive) : await download(record.url, fetchImpl);
    if (bytes.length > MAX_ARCHIVE_BYTES) fatal('archive is larger than the size limit');
    record.actualArchiveSha256 = sha256(bytes);
    if (record.actualArchiveSha256 !== asset.archiveSha256) fatal('archive SHA-256 does not match the pinned official digest');
    const archiveFile = path.join(staging, asset.asset);
    fs.writeFileSync(archiveFile, bytes, { mode: 0o600 });
    let tarBytes;
    if (process.platform === 'linux') {
      tarBytes = decodeLinuxTarXz(bytes, asset.archiveSha256);
    } else {
      const tar = spawnSync(BSDTAR, ['-cf', '-', `@${archiveFile}`], { maxBuffer: 256 * 1024 * 1024 });
      if (tar.status !== 0) fatal(`cannot decompress archive: ${String(tar.stderr ?? tar.error?.message).trim()}`);
      tarBytes = tar.stdout;
    }
    const executableBytes = inspectTar(tarBytes, asset);
    fs.rmSync(archiveFile);
    record.actualExecutableSha256 = sha256(executableBytes);
    if (record.actualExecutableSha256 !== asset.executableSha256) fatal('executable SHA-256 does not match the pinned digest');
    const staged = path.join(staging, release.tool);
    fs.writeFileSync(staged, executableBytes, { mode: 0o755 });
    const version = readOnlyRun(staged, ['--version'], staging);
    if (version.confinementError) fatal(`${version.confinementError}. ${confinementGuidance()}`);
    record.versionOutput = firstLine(version.ok ? version.stdout : version.output);
    if (!version.ok || record.versionOutput !== `${release.tool} ${release.version}`) fatal(`staged executable reports "${record.versionOutput}"`);
    record.outcome = 'installed';
    fs.writeFileSync(path.join(staging, 'INSTALL.json'), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(staging, destination);
    appendAudit(parent, record);
    return { ...record, executable: executablePath };
  } catch (error) {
    record.outcome = `failed: ${error.message}`;
    appendAudit(parent, record);
    throw error;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

function parseFlags(argv, booleans, values) {
  if (argv.includes('--help') || argv.includes('-h')) {
    usage();
    process.exit(0);
  }
  const flags = {};
  const rest = [...argv];
  while (rest.length > 0) {
    const flag = rest.shift();
    const key = flag.replace(/^--/, '');
    if (booleans.includes(key)) {
      flags[key] = true;
      continue;
    }
    if (!values.includes(key)) fatal(`unknown argument ${JSON.stringify(flag)}`);
    const value = rest.shift();
    if (!value || value.startsWith('--')) fatal(`${flag} requires a value`);
    flags[key] = value;
  }
  if (!flags['project-root']) fatal('--project-root is required');
  return flags;
}

function resolveCli(argv) {
  const flags = parseFlags(argv, [], ['project-root', 'probe', 'platform', 'format']);
  const format = flags.format ?? 'json';
  if (!['json', 'status', 'text'].includes(format)) fatal('--format must be json, status, or text');
  const result = resolveProbe({ projectRoot: flags['project-root'], probe: flags.probe, platform: flags.platform });
  if (format === 'status') process.stdout.write(`${result.status}\n`);
  else if (format === 'text') process.stdout.write(renderResolveText(result));
  else process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return 0;
}

function runCli(argv) {
  const flags = parseFlags(argv, ['with-public-api', 'unverified', 'allow-unverified'], ['project-root', 'probe', 'output']);
  if (!flags.output) fatal('--output is required');
  if (!fs.existsSync(path.dirname(path.resolve(flags.output)))) fatal('the --output directory must exist');
  const allowUnverified = Boolean(flags.unverified || flags['allow-unverified']);
  const result = resolveProbe({ projectRoot: flags['project-root'], probe: flags.probe, allowUnverified });
  if (result.status !== (allowUnverified ? 'unverified' : 'verified')) {
    process.stderr.write(renderResolveText(result));
    process.stderr.write(allowUnverified
      ? 'FVS >> refusing unverified extraction: --unverified needs working confinement, readable provenance and a usable probe-aeneas\n'
      : 'FVS >> refusing verified extraction: the probe is not verified for this project\n');
    return 3;
  }
  if (allowUnverified) {
    process.stderr.write('FVS >> UNVERIFIED probe run, requested with --unverified: still confined, but no recorded run covers this toolchain\n');
    for (const reason of result.reasons) process.stderr.write(`FVS >>   ${reason}\n`);
  }
  const run = confinedExtract({
    probePath: result.probe.path,
    projectRoot: result.provenance.projectRoot,
    rustProject: result.provenance.rustProject,
    toolPaths: {
      executables: [...Object.values(result.helpers).map((helper) => helper.path), result.helpers['rust-analyzer']?.rustupPath].filter(Boolean),
      libraries: [result.helpers['probe-lean']?.libraryPath].filter((library) => library && fs.existsSync(library)),
    },
    output: flags.output,
    withPublicApi: Boolean(flags['with-public-api']),
    allowUnverified,
    resolution: result,
  });
  if (!run.ok) {
    process.stderr.write(`FVS >> confined probe-aeneas extraction failed; no output was accepted: ${run.error}\n`);
    return 1;
  }
  process.stderr.write(`FVS >> confined ${run.unverified ? 'UNVERIFIED ' : ''}extraction written to ${run.output}\n`);
  // The only stdout line. Saved to a file, it is the receipt that `coverage --run-receipt` reads.
  process.stdout.write(`${JSON.stringify({
    schema: 'fvs/probe-run',
    schemaVersion: 1,
    output: run.output,
    outputSha256: run.outputSha256,
    translationSha256: result.provenance.translationSha256,
    platform: result.platform,
    leanToolchain: result.provenance.leanToolchain,
    verificationMode: run.verificationMode,
    unverified: run.unverified,
    degraded: run.degraded,
    degradedReasons: run.degradedReasons,
    tuple: result.tuple,
    probe: { path: result.probe.path, version: result.probe.version, sha256: result.probe.sha256 },
    helpers: Object.fromEntries(Object.entries(result.helpers).map(([name, helper]) => [name, { status: helper.status, version: helper.found }])),
  })}\n`);
  return 0;
}

const text = (value) => typeof value === 'string' && value !== '';
const definitionId = (value) => Number.isSafeInteger(value) && value >= 0;

// The receipt that `run` printed, refused unless it is well formed and about exactly the bytes of these two files.
function checkReceipt(receipt, extract, translation) {
  if (receipt?.schema !== 'fvs/probe-run' || receipt.schemaVersion !== 1
    || !['verified', 'unverified'].includes(receipt.verificationMode) || typeof receipt.unverified !== 'boolean'
    || typeof receipt.degraded !== 'boolean' || !Array.isArray(receipt.degradedReasons) || !receipt.degradedReasons.every(text)
    || Array.isArray(receipt.probe) || ![receipt.output, receipt.probe?.path, receipt.platform].every((value) => text(value) && value.trim() !== '')) {
    fatal('the run receipt is not the JSON result of a run');
  }
  if (!Buffer.isBuffer(extract) || !Buffer.isBuffer(translation)) fatal('a run receipt can be checked only against the bytes of the extract and of translation.json');
  if (receipt.outputSha256 !== sha256(extract)) fatal('the run receipt is of another extract');
  if (receipt.translationSha256 !== sha256(translation)) fatal('the run receipt is of another translation.json');
}

// Why a receipt of `run` does not make its extract verified, or null when it does. It must repeat what a verified
// run records: the tuple, the pinned executable, the helper versions and the confined platform. A receipt is a
// plain JSON file, so it is a record and not proof against someone who edits it.
function receiptProblem(receipt, tuple) {
  if (!receipt) return 'no receipt of a verified run was given';
  if (receipt.verificationMode !== 'verified' || receipt.unverified !== false) return 'the receipt is of an unverified run';
  const tested = receipt.tuple === tuple.id && receipt.leanToolchain === tuple.leanToolchain ? tuple.platforms[receipt.platform] : null;
  if (!tested) return 'the receipt names no tested tuple, Lean version and platform';
  const { version, sha256: digest } = receipt.probe ?? {};
  if (version !== `probe-aeneas ${tuple.probeAeneasVersion}` || !digest || digest !== PROBE_RELEASE.assets[receipt.platform]?.executableSha256) {
    return 'the receipt names another probe-aeneas executable';
  }
  const drifted = Object.entries(tested.helpers).find(([name, helper]) =>
    receipt.helpers?.[name]?.status !== 'ok' || receipt.helpers[name].version !== helper.version);
  return drifted ? `the receipt has another ${drifted[0]} than the tested one` : null;
}

// The API coverage of one extract, joined with the Aeneas translation.json it was made beside.
// Counting rules: a trusted atom or an opaque translation is opaque/assumed and never proved, whatever
// else is recorded for it; a Rust function without an entry in translation.json is missing and never proved;
// proof credit comes only from the primary spec theorem; a translated local function that no Rust atom covers is
// kept as macro-generated, so no translated function is dropped. Aeneas loop helpers are not Rust functions.
// Each input is the parsed JSON or the bytes of the file. A receipt needs the bytes of both, so that what it
// names is what is counted.
export function coverage(extract, translated, { scope = null, unverified = false, degraded = false, degradedReasons = [], receipt = null } = {}) {
  if (receipt !== null) checkReceipt(receipt, extract, translated);
  const [envelope, translation] = [['extract', extract], ['translation.json', translated]].map(([name, input]) => {
    if (!Buffer.isBuffer(input)) return input;
    try {
      return JSON.parse(input.toString('utf8'));
    } catch (error) {
      return fatal(`cannot read the ${name}: ${error.message}`);
    }
  });
  validateEnvelope(envelope);
  if (!translation || typeof translation !== 'object' || !Array.isArray(translation.functions)) {
    fatal('translation.json must be an object with a "functions" list');
  }
  translation.functions.forEach((entry, at) => {
    const label = `translation.json functions[${at}]`;
    if (![entry?.rust_name, entry?.lean_name].every((name) => text(name) && name.trim() !== '')) fatal(`${label} must have a rust_name and a lean_name`);
    for (const field of ['is_local', 'is_opaque']) {
      if (typeof entry[field] !== 'boolean') fatal(`${label} (${entry.lean_name}) must have a boolean ${field}`);
    }
    if (entry.def_id !== undefined && !definitionId(entry.def_id)) fatal(`${label} (${entry.lean_name}) must have a non-negative integer def_id`);
  });
  const loopHelper = (entry) => (entry.loop ?? null) !== null || (entry.parent_lean_name ?? null) !== null;
  const local = translation.functions.filter((entry) => entry.is_local && !loopHelper(entry));

  const rust = Object.entries(envelope.data).filter(([, atom]) => atom.language === 'rust' && atom.kind === 'exec')
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  // Without one Rust function there is nothing to join, so an unmatched translation says nothing about macros.
  const extractEmpty = rust.length === 0;

  // Same meaning as `fvs-auto.mjs list-items --scope`, and a package name may keep its hyphens.
  const scopes = (scope ?? '').split(',').map((prefix) => prefix.trim()).filter(Boolean).map((prefix) => {
    if (!prefix.startsWith('crate::')) return prefix;
    if (!text(translation.crate)) fatal(`--scope ${prefix} starts with crate::, but translation.json names no crate`);
    return prefix === 'crate::' ? translation.crate : `${translation.crate}::${prefix.slice('crate::'.length)}`;
  });
  if (scope !== null && scopes.length === 0) fatal('--scope names nothing');
  const inScope = (names, files) => scopes.length === 0 || scopes.some((prefix) =>
    names.filter(text).some((name) => boundaryMatch(name.replace(/^::/, ''), prefix.replace(/-/g, '_'), ['::'])) ||
    files.filter(text).some((file) => boundaryMatch(file, prefix.replace(/\/$/, ''), ['/'])));

  // Join order: the Charon definition id, the Lean name, the exact Rust name, then the Rust name
  // without generics, raw-identifier marks and spaces. An ambiguous key joins nothing, and a translation
  // belongs to the first atom, by atom id, that the strongest key gives it to.
  const plain = (name) => {
    let short = name.replace(/^::/, '').replace(/\s+/g, '').replace(/\br#/g, '');
    for (let previous = null; previous !== short;) [previous, short] = [short, short.replace(/(?:::)?<[^<>]*>/g, '')];
    return short;
  };
  const index = (key) => {
    const found = new Map();
    for (const entry of local) {
      const value = key(entry);
      if (![undefined, null, ''].includes(value)) found.set(value, found.has(value) ? null : entry);
    }
    return found;
  };
  const byId = index((entry) => entry.def_id);
  const byLean = index((entry) => fqn(entry.lean_name));
  const byRust = index((entry) => entry.rust_name.replace(/^::/, ''));
  const byPlain = index((entry) => plain(entry.rust_name));
  const charonVersion = [translation.charon_version, translation['charon-version']].find(text) ?? null;
  const crateOf = (name) => (text(name) ? /^(?:::)?([\w-]+)::/.exec(name)?.[1].replace(/-/g, '_') ?? null : null);
  const rustNameOf = (atom) => [atom['rust-qualified-name'], atom['display-name']].find(text) ?? '';
  // The crate of an atom: from its Rust name, else from its id (probe:<package>/<version>/...). Unknown matches nothing.
  const atomCrate = (id, atom) => crateOf(atom['rust-qualified-name']) ?? /^probe:([\w-]+)\/\d/.exec(id)?.[1].replace(/-/g, '_') ?? null;
  const sameCrate = (id, atom, record) => {
    const crate = text(translation.crate) ? translation.crate.replace(/-/g, '_') : crateOf(record.rust_name);
    return crate !== null && atomCrate(id, atom) === crate;
  };
  const strategies = [
    // A definition id is unique only in one crate and one Charon run, so both must be the ones of translation.json.
    (id, atom) => {
      if (!charonVersion || atom['charon-version'] !== charonVersion || !definitionId(atom['charon-def-id'])) return null;
      const same = byId.get(atom['charon-def-id']);
      if (!same || !sameCrate(id, atom, same)) return null;
      const lean = fqn(atom['translation-name']);
      return !lean || lean === fqn(same.lean_name) ? same : null;
    },
    // Two crates can use one Lean name, so the crate must agree here too.
    (id, atom) => {
      const named = byLean.get(fqn(atom['translation-name']));
      return named && sameCrate(id, atom, named) ? named : null;
    },
    // An atom that names its Lean function is not joined to another one by its Rust name.
    (id, atom) => (text(atom['translation-name']) ? null : byRust.get(rustNameOf(atom).replace(/^::/, ''))),
    (id, atom) => (text(atom['translation-name']) ? null : byPlain.get(plain(rustNameOf(atom)))),
  ];
  const records = new Map(); // atom id -> its translation
  // The Lean functions that a row already has. By name and not by entry: two entries can repeat one Lean name, and
  // its one theorem must not count twice.
  const ownedLeanNames = new Set();
  const join = (atoms) => {
    for (const strategy of strategies) {
      for (const [id, atom] of atoms) {
        const record = records.has(id) ? null : strategy(id, atom);
        if (!record || ownedLeanNames.has(fqn(record.lean_name))) continue;
        records.set(id, record);
        ownedLeanNames.add(fqn(record.lean_name));
      }
    }
  };

  // The primary spec theorem of a Lean definition: the one it names, else <lean name>_spec.
  const leanAtom = (name) => [envelope.data[name], envelope.data[`probe:${fqn(name)}`]].find((atom) => atom?.language === 'lean') ?? null;
  const primarySpec = (definition, leanName) => {
    const spec = leanAtom(text(definition['primary-spec']) ? definition['primary-spec'] : `${leanName}_spec`);
    return spec?.kind === 'theorem' ? spec : null;
  };
  const describe = (id, atom, record) => {
    const definition = record ? leanAtom(record.lean_name) : null;
    const spec = definition ? primarySpec(definition, record.lean_name) : null;
    const statuses = [atom?.['verification-status'], definition?.['verification-status']];
    const opaque = statuses.includes('trusted') || record?.is_opaque === true;
    const translated = record !== null;
    return {
      id,
      rustName: record?.rust_name ?? (rustNameOf(atom) || id),
      leanName: record?.lean_name ?? fqn(atom['translation-name']) ?? null,
      source: record?.source?.file ?? (atom?.['code-path'] || null),
      translation: !translated ? 'missing' : opaque ? 'opaque/assumed' : 'transparent',
      macroGenerated: atom === null && !extractEmpty,
      unmatched: atom === null,
      isPublic: atom?.['is-public'] ?? null,
      isPublicApi: atom?.['is-public-api'] ?? null,
      specified: text(definition?.['primary-spec']) || spec !== null,
      // The status of the Rust atom or of the definition can only take the credit away: the theorem gives it.
      proved: translated && !opaque && !statuses.includes('failed')
        && ['verified', 'transitively-verified'].includes(spec?.['verification-status']),
    };
  };
  const functions = [];
  let outOfScope = 0;
  let outsidePredicate = 0;
  const add = (id, atom, record) => {
    // A display name has no crate, so it never answers a scope.
    if (inScope([record?.rust_name, atom?.['rust-qualified-name']], [record?.source?.file, atom?.['code-path']])) {
      functions.push(describe(id, atom, record));
      return true;
    }
    outOfScope += 1;
    return false;
  };
  const canonical = rust.filter(([, atom]) => inCanonicalScope(atom));
  join(canonical);
  for (const [id, atom] of canonical) add(id, atom, records.get(id) ?? null);
  // A translated function whose atom the scope predicate leaves out is still translated, so it counts too.
  const others = rust.filter(([, atom]) => !inCanonicalScope(atom));
  join(others);
  for (const [id, atom] of others) if (records.has(id) && add(id, atom, records.get(id))) outsidePredicate += 1;
  const joined = new Set(records.values());
  let duplicateLeanNames = 0;
  for (const record of local) {
    if (joined.has(record)) continue;
    if (ownedLeanNames.has(fqn(record.lean_name))) duplicateLeanNames += 1;
    else if (add(null, null, record)) ownedLeanNames.add(fqn(record.lean_name));
  }
  functions.sort((a, b) => (a.rustName < b.rustName ? -1 : a.rustName > b.rustName ? 1 : 0));

  const count = (rows) => ({
    total: rows.length,
    transparent: rows.filter((row) => row.translation === 'transparent').length,
    opaqueAssumed: rows.filter((row) => row.translation === 'opaque/assumed').length,
    missingFromExtraction: rows.filter((row) => row.translation === 'missing').length,
    macroGenerated: rows.filter((row) => row.macroGenerated).length,
    specified: rows.filter((row) => row.specified).length,
    proved: rows.filter((row) => row.proved).length,
  });
  // null when the extract records that visibility for no function in scope: unavailable, not zero.
  const visible = (key) => (functions.some((row) => row[key] !== null) ? count(functions.filter((row) => row[key] === true)) : null);
  const { version } = envelope.tool;
  // Matching versions alone prove no confined run: only the receipt of a verified one takes the unverified label away.
  const aeneas = String(translation.aeneas_version ?? '').replace(/^nightly-\d{4}\.\d{2}\.\d{2}-/, '');
  const tested = /^[0-9a-f]{7,40}$/.test(aeneas) && TESTED_TUPLES.find((tuple) => tuple.probeAeneasVersion === version &&
    tuple.charonVersion === charonVersion && tuple.aeneasRev.startsWith(aeneas));
  const problem = unverified ? 'the caller asked for the unverified label'
    : !tested ? 'the files name no tested probe-aeneas, Charon and Aeneas versions'
      : receiptProblem(receipt, tested);
  const reasons = [...new Set([...(receipt?.degradedReasons ?? []), ...degradedReasons])];
  if (reasons.length === 0 && (degraded || receipt?.degraded)) reasons.push('reason not recorded');
  return {
    schema: 'fvs/probe-coverage',
    schemaVersion: 1,
    source: { tool: envelope.tool.name, version, schemaVersion: envelope['schema-version'], aeneasVersion: translation.aeneas_version ?? null, charonVersion },
    scope: scopes.length > 0 ? scopes : null,
    unverified: problem !== null,
    qualification: problem === null ? 'verified' : 'unverified',
    qualificationNote: problem ?? 'the receipt records a verified confined run of these exact files; it is a record and not a proof',
    degraded: reasons.length > 0,
    degradedReasons: reasons,
    extractEmpty,
    trustedMeans: 'opaque/assumed, not proved',
    counts: { inScope: count(functions), pub: visible('isPublic'), publicApi: visible('isPublicApi') },
    visibilityUnknown: { pub: functions.filter((row) => row.isPublic === null).length, publicApi: functions.filter((row) => row.isPublicApi === null).length },
    excluded: {
      notLocal: translation.functions.filter((entry) => !entry.is_local).length,
      loopHelpers: translation.functions.filter((entry) => entry.is_local && loopHelper(entry)).length,
      outOfScope,
      duplicateLeanNames,
    },
    outsideScopePredicate: outsidePredicate,
    functions,
  };
}

// Text from a log, a flag or a data file as one inert code span. The table goes into a pull request body, so
// the text must not link, embed, mention, close an issue or add HTML, even if a reader takes the span apart.
function inert(value) {
  const safe = String(value).replace(/[\p{C}\p{Z}\s]+/gu, ' ').replace(/`/g, "'").replace(/</g, '‹').replace(/>/g, '›').replace(/\|/g, '/')
    .replace(/@/g, '(at)').replace(/#(?=\d)/g, '# ').replace(/\bGH-(?=\d)/gi, 'GH ').replace(/:\/\//g, ': //').replace(/\](?=[([])/g, '] ')
    .trim().slice(0, 300);
  return `\`${safe || '(unreadable text)'}\``;
}

function renderCoverage(result) {
  const { inScope, pub, publicApi } = result.counts;
  const columns = [inScope, pub, publicApi];
  const row = (label, key) => `| ${label} | ${columns.map((column) => (column ? column[key] : 'not recorded')).join(' | ')} |`;
  const lines = ['## API Coverage', ''];
  if (result.unverified) lines.push(`> **UNVERIFIED probe output.** ${result.qualificationNote[0].toUpperCase()}${result.qualificationNote.slice(1)}, so read the counts as a guide and not as evidence.`, '');
  if (result.degraded) {
    lines.push('> **DEGRADED probe run.** `cargo metadata` or the code index failed inside the probe, so functions and call edges can be missing from the counts.',
      ...result.degradedReasons.map((reason) => `> - ${inert(reason)}`), '');
  }
  if (result.extractEmpty) lines.push('> **EMPTY extract.** It has no Rust function, so nothing was joined: the counts come from `translation.json` alone.', '');
  lines.push(
    `Source: probe-aeneas ${result.source.version} joined with the Aeneas \`translation.json\`. Scope: ${result.scope ? result.scope.map(inert).join(', ') : 'every local function'}.`,
    '',
    '| Functions | In scope | `pub` | Public API |',
    '|---|---|---|---|',
    row('Total', 'total'),
    row('Transparent (translated with a body)', 'transparent'),
    row('Opaque/assumed, not proved (`trusted`)', 'opaqueAssumed'),
    row('Missing from extraction', 'missingFromExtraction'),
    row('Macro-generated (only in `translation.json`)', 'macroGenerated'),
    row('Specified', 'specified'),
    row('Proved (`verified` + `transitively-verified`)', 'proved'),
    '',
    '- `trusted` means **opaque/assumed, not proved**. It gives no proof credit and is never in the Proved row.',
    '- Transparent, opaque and missing add up to the total. The other rows overlap them.',
    `- \`pub\` is the \`is-public\` keyword record, which does not show that a caller can reach the item. Public API is \`is-public-api\`, exact only when the extract ran with cargo-public-api. Visibility is not recorded for ${result.visibilityUnknown.pub} (\`pub\`) and ${result.visibilityUnknown.publicApi} (Public API) in-scope functions, the macro-generated ones included.`,
    '- These counts come from the probe. They accept no proof: the FVS build check does.',
  );
  if (inScope.total === 0) lines.push('- **No function matched the scope.** Check the scope name before you read this as full coverage.');
  return lines.join('\n');
}

function coverageCli(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    usage();
    return 0;
  }
  const flags = { format: 'json', scope: null, unverified: false, degradedReasons: [] };
  const rest = [...argv];
  if (rest[0] && !rest[0].startsWith('--')) flags.input = rest.shift();
  while (rest.length > 0) {
    const flag = rest.shift();
    if (flag === '--unverified') {
      flags.unverified = true;
      continue;
    }
    if (!['--translation', '--scope', '--format', '--run-receipt', '--degraded-reason'].includes(flag)) fatal(`unknown argument ${JSON.stringify(flag)}`);
    const value = rest.shift();
    // A degraded reason is log text and may itself start with --, such as --lockfile-path.
    if (!value || (flag !== '--degraded-reason' && value.startsWith('--'))) fatal(`${flag} requires a value`);
    if (flag === '--degraded-reason') flags.degradedReasons.push(value);
    else flags[flag.slice(2)] = value;
  }
  if (!flags.input) fatal('an extract JSON path is required');
  if (!flags.translation) fatal('--translation is required');
  if (!['json', 'markdown'].includes(flags.format)) fatal('--format must be json or markdown');
  // One read for each file, so the receipt is checked against the same bytes that are counted.
  const [extract, translation] = [flags.input, flags.translation].map((file) => {
    try {
      return fs.readFileSync(file);
    } catch (error) {
      return fatal(`cannot read ${file}: ${error.message}`);
    }
  });
  // A file that holds only null is still a given receipt, so it is checked and refused.
  const receipt = flags['run-receipt'] ? readJson(flags['run-receipt']) ?? {} : null;
  const result = coverage(extract, translation, { ...flags, receipt });
  process.stdout.write(`${flags.format === 'markdown' ? renderCoverage(result) : JSON.stringify(result, null, 2)}\n`);
  return 0;
}

// The one line a pull request body carries in place of the table. The reason is owner or log text, so it is inert.
export function formatSkipLine(reason) {
  return `API coverage probe: skipped (${inert(reason ?? 'not recorded')})`;
}

// The reason comes from a file and never from the command line, where a shell would read what a log holds.
function skipLineCli(argv) {
  const flags = parseFlags(argv, [], ['project-root', 'reason-file']);
  let reason;
  if (flags['reason-file']) {
    // The log of a refused or failed run ends with the line that says why.
    const lines = fs.readFileSync(flags['reason-file'], 'utf8').split(/\r?\n|\r/).filter((line) => line.trim() !== '');
    reason = lines.at(-1) ?? 'the run printed no reason';
  } else {
    const file = path.join(flags['project-root'], '.formalising', 'auto-fv', 'state.json');
    const recorded = fs.existsSync(file) ? readJson(file)?.probe : null;
    reason = recorded?.reason ?? (recorded?.mode === 'deferred' ? 'deferred' : null);
  }
  process.stdout.write(`${formatSkipLine(reason)}\n`);
  return 0;
}

async function installCli(argv) {
  const flags = parseFlags(argv, ['manifest', 'manual'], ['project-root', 'consent', 'archive']);
  const result = resolveProbe({ projectRoot: flags['project-root'] });
  if (!result.install.available) {
    process.stderr.write(renderResolveText(result));
    if (result.confinementError) return 3;
    if (result.status === 'verified') {
      process.stderr.write('FVS >> nothing to install: probe-aeneas is already verified for this project\n');
      return 0;
    }
    process.stderr.write(result.probe?.status === 'ok'
      ? 'FVS >> nothing to install: probe-aeneas is ready; set up the missing helpers manually (FVS never installs helpers)\n'
      : 'FVS >> nothing to install: FVS installs probe-aeneas only for a tested tuple on a supported platform\n');
    return 3;
  }
  const manifest = {
    ...result.install,
    platform: result.platform,
    tuple: result.tuple,
    provenance: result.provenance,
    helpersPreinstalled: Object.fromEntries(Object.entries(result.helpers).map(([name, helper]) => [name, helper.status])),
    choices: ['install', 'show-manual-instructions', 'cancel'],
  };
  if (flags.manual) {
    process.stdout.write(`${result.manual.map((step) => `- ${step}`).join('\n')}\n`);
    return 0;
  }
  if (flags.manifest || !flags.consent) {
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
    if (flags.manifest) return 0;
    process.stderr.write('FVS >> install requires --consent interactive (after the user chose Install) or --consent policy\n');
    return 3;
  }
  if (flags.consent === 'policy' && process.env.FVS_PROBE_INSTALL_POLICY !== 'install') {
    fatal('--consent policy requires FVS_PROBE_INSTALL_POLICY=install');
  }
  const installed = await installProbe({
    target: result.platform,
    archive: flags.archive ?? null,
    decision: flags.consent,
    provenance: { ...result.provenance, tuple: result.tuple },
  });
  process.stdout.write(`${JSON.stringify(installed, null, 2)}\n`);
  return 0;
}

const SUBCOMMANDS = { resolve: resolveCli, run: runCli, install: installCli, coverage: coverageCli, 'skip-line': skipLineCli };

async function main(argv) {
  try {
    if (Object.prototype.hasOwnProperty.call(SUBCOMMANDS, argv[0])) {
      process.exitCode = await SUBCOMMANDS[argv[0]](argv.slice(1));
    } else {
      projectCli(argv);
    }
  } catch (error) {
    process.stderr.write(`FVS_PROBE_INVENTORY_ERROR: ${error.message}\n`);
    process.exitCode = 2;
  }
}

function invokedDirectly() {
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) await main(process.argv.slice(2));
