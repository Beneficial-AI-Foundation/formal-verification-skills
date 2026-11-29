'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'fvs-auto.mjs');
// Fixture projects and stub tools; none of them is a real extraction.
const FIXTURES = path.join(__dirname, 'fixtures', 'auto-profile');
const BIN = path.join(FIXTURES, 'bin');
const PLATFORM = 'aarch64-apple-darwin';
const temporaryDirectories = [];
// Version checks run only where the resolver can confine them (sandbox-exec
// on macOS, bubblewrap on Linux); elsewhere they are skipped as not checked.
// CONFINED holds for the persistent fixtures; a copied fixture under the
// system temp directory needs confinedAt, because bubblewrap refuses /tmp.
let readOnlyRun = null;
let CONFINEMENT_UNAVAILABLE = null;
let CONFINED = false;

before(async () => {
  ({ readOnlyRun, CONFINEMENT_UNAVAILABLE } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'fvs-probe-inventory.mjs')).href));
  CONFINED = confinedAt(FIXTURES);
});

// Probed under the same fixture environment the profile runs in: the Linux
// sandbox planner validates HOME and PATH, so the inherited ones must not
// decide what a test expects.
function confinedAt(cwd, projectRoot = cwd, bin = BIN) {
  return withStubEnvironment(bin, () => readOnlyRun('/bin/sh', ['-c', 'exit 0'], cwd, { projectRoot }).ok);
}

after(() => {
  for (const directory of temporaryDirectories) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function temporaryDirectory() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-auto-profile-'));
  temporaryDirectories.push(directory);
  return directory;
}

function stubEnvironment(bin = BIN) {
  return {
    HOME: path.join(FIXTURES, 'home'),
    PATH: [bin, '/usr/bin', '/bin'].join(path.delimiter),
    FVS_TOOLS_HOME: path.join(FIXTURES, 'no-fvs-tools'),
  };
}

// Runs fn with the stub tools as the only tools on PATH, then restores the
// caller's environment.
function withStubEnvironment(bin, fn) {
  const environment = stubEnvironment(bin);
  const saved = Object.fromEntries(Object.keys(environment).map((key) => [key, process.env[key]]));
  Object.assign(process.env, environment);
  try {
    return fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// Runs the exported profile in-process under the stub environment, so
// verdicts do not depend on what the test machine has installed.
async function profileOf(projectRoot, { bin, platform = PLATFORM, script = SCRIPT, readOnly, host } = {}) {
  const { profile } = await import(pathToFileURL(script).href);
  return withStubEnvironment(bin, () => profile({ projectRoot, platform, ...(readOnly ? { readOnly } : {}), ...(host ? { host } : {}) }));
}

// A copy of the scripts whose pinned probe-aeneas digest is the stub's, so the
// stub passes the official-binary check, as the probe tests do.
function officialStubScripts() {
  const scripts = path.join(temporaryDirectory(), 'scripts');
  fs.mkdirSync(scripts);
  const evidence = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'probe-compatibility.json'), 'utf8'));
  const pinned = evidence.release.assets[PLATFORM].executableSha256;
  const stub = crypto.createHash('sha256').update(fs.readFileSync(path.join(BIN, 'probe-aeneas'))).digest('hex');
  const resolver = fs.readFileSync(path.join(ROOT, 'scripts', 'fvs-probe-inventory.mjs'), 'utf8');
  assert.ok(resolver.includes(pinned), 'the shipped resolver pins the fixture digest');
  fs.writeFileSync(path.join(scripts, 'fvs-probe-inventory.mjs'), resolver.replace(pinned, stub));
  // Keep the actual local module closure; importing the profile must never run
  // the optional memory/resume/checker programs.
  for (const name of fs.readdirSync(path.join(ROOT, 'scripts')).filter((n) => n.endsWith('.mjs') && n !== 'fvs-probe-inventory.mjs')) {
    fs.copyFileSync(path.join(ROOT, 'scripts', name), path.join(scripts, name));
  }
  return path.join(scripts, 'fvs-auto.mjs');
}

// A stub tool directory with some tools left out.
function binWithout(...absent) {
  const bin = temporaryDirectory();
  for (const name of fs.readdirSync(BIN).filter((entry) => !absent.includes(entry))) {
    fs.symlinkSync(path.join(BIN, name), path.join(bin, name));
  }
  return bin;
}

// A temporary copy of a fixture project, with paths left out or rewritten.
function copyFixture(name, { omit = [], files = {} } = {}) {
  const source = path.join(FIXTURES, name);
  const root = path.join(temporaryDirectory(), name);
  fs.cpSync(source, root, { recursive: true, filter: (entry) => !omit.includes(path.relative(source, entry)) });
  for (const [relative, content] of Object.entries(files)) fs.writeFileSync(path.join(root, relative), content);
  return root;
}

function translation(fields) {
  return JSON.stringify({ note: 'test fixture, not a real extraction', ...fields });
}

// The pilot after an extraction that recorded its own Aeneas and Charon.
function extractedPilot() {
  return copyFixture('pilot', {
    files: {
      'aeneas-config.yml': 'aeneas:\n  commit: "0855ce1b"\n',
      'translation.json': translation({ aeneas_version: '0855ce1b', charon_version: '0.1.274' }),
    },
  });
}

// What a stage reads as when the profile can reach it: ready where the confined lake --version ran,
// ready-unchecked where it could not run for this fixture root and tool directory. Either way the stage advances.
const lakeStage = (root, bin = BIN) => (confinedAt(root, root, bin) ? 'ready' : 'ready-unchecked');
const stageOf = (result, name = 'auto-top-specs') => result.readiness.find((entry) => entry.stage === name);

function item(result, id) {
  const found = result.items.find((entry) => entry.id === id);
  assert.ok(found, `no ${id} item`);
  return found;
}

describe('fvs-auto profile confinement probe', () => {
  it('probes confinement under the fixture environment, not the inherited one', () => {
    const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
    // A Windows-mounted PATH entry and a root HOME, both of which the Linux
    // sandbox planner rejects; the profile itself never sees them.
    process.env.PATH = ['/mnt/c/Windows/System32', saved.PATH].join(path.delimiter);
    process.env.HOME = '/';
    try {
      assert.equal(confinedAt(FIXTURES), CONFINED);
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

describe('fvs-auto profile verdicts', () => {
  it('reports a fresh pre-extraction project as not extracted yet, with nothing missing', async () => {
    const result = await profileOf(path.join(FIXTURES, 'fresh'));
    assert.equal(item(result, 'probe').verdict, 'not-extracted-yet');
    assert.deepEqual(result.items.filter((entry) => entry.verdict === 'missing').map((entry) => entry.id), []);
  });

  it('does not mistake an Aeneas extraction without translation.json for a fresh project', async () => {
    const project = copyFixture('fresh');
    fs.mkdirSync(path.join(project, 'Fresh'));
    fs.writeFileSync(path.join(project, 'Fresh', 'Funs.lean'),
      '-- THIS FILE WAS AUTOMATICALLY GENERATED BY AENEAS\n-- [fresh]: function definitions\nimport Aeneas\n');
    const probe = item(await profileOf(project), 'probe');
    assert.equal(probe.verdict, 'available-but-unverified');
    assert.match(probe.reason, /^provenance unknown: .*generated translation\.json is missing/);
    assert.equal(probe.evidence.generatedLean, path.join('Fresh', 'Funs.lean'));
  });

  it('reports an absent required tool as missing, with the manual step', async () => {
    const result = await profileOf(path.join(FIXTURES, 'fresh'), { bin: binWithout('lake') });
    const lean = item(result, 'lean');
    assert.equal(lean.verdict, 'missing');
    assert.match(lean.reason, /lake is not on PATH/);
    assert.match(lean.nextStep, /Install elan \(https:\/\/github\.com\/leanprover\/elan\)/);
  });

  it('checks no development environment: the same items with and without an ao on PATH', async () => {
    const fresh = path.join(FIXTURES, 'fresh');
    const withAoBin = binWithout();
    const withoutAoBin = binWithout('ao');
    assert.ok(fs.existsSync(path.join(withAoBin, 'ao')) && !fs.existsSync(path.join(withoutAoBin, 'ao')));
    const withAo = await profileOf(fresh, { bin: withAoBin });
    const withoutAo = await profileOf(fresh, { bin: withoutAoBin });
    assert.deepEqual(withAo.items.map((entry) => entry.id), ['host', 'rust', 'lean', 'aeneas', 'probe']);
    // The stub directories differ, so tool paths in the evidence differ; the verdicts and next steps must not.
    const summary = (result) => result.items.map(({ id, verdict, nextStep }) => ({ id, verdict, nextStep }));
    assert.deepEqual(summary(withoutAo), summary(withAo));
    assert.deepEqual(withoutAo.readiness.map(({ stage, status }) => ({ stage, status })), withAo.readiness.map(({ stage, status }) => ({ stage, status })));
    for (const entry of withoutAo.items) assert.doesNotMatch(`${entry.reason} ${entry.nextStep}`, /Agent Orchestrator|\bao\b/, entry.id);
  });

  it('reports the present but untested pilot tuple as available but unverified, naming the tested tuple', async () => {
    const aeneas = item(await profileOf(path.join(FIXTURES, 'pilot')), 'aeneas');
    assert.equal(aeneas.verdict, 'available-but-unverified');
    assert.match(aeneas.reason, /differs from aeneas-6e167c9b-charon-0\.1\.225-lean-v4\.31\.0/);
    assert.match(aeneas.reason, /Aeneas 0855ce1b8ed3958512b6c19de6bf3035b7acb552 vs 6e167c9b/);
    assert.doesNotMatch(aeneas.reason, /Lean /, 'the pilot shares the tested Lean toolchain');
    if (CONFINED) {
      assert.match(aeneas.reason, /Charon 0\.1\.274 vs 0\.1\.225/);
      assert.equal(aeneas.evidence.charon.version, '0.1.274');
    } else {
      assert.match(aeneas.reason, /Charon unknown vs 0\.1\.225/);
      assert.equal(aeneas.evidence.charon.version, null);
      assert.match(aeneas.evidence.charon.output, /^not checked: /);
    }
  });

  it('reports the same pilot tuple as missing, not unverified, when its binaries are absent', async () => {
    const aeneas = item(await profileOf(copyFixture('pilot', { omit: ['.aeneas'] })), 'aeneas');
    assert.equal(aeneas.verdict, 'missing');
    assert.match(aeneas.reason, /aeneas and charon not found/);
    assert.match(aeneas.nextStep, /nightly-2026\.09\.30-0855ce1/);
  });

  it('counts only Aeneas releases built for this host, keeping foreign ones as evidence', async () => {
    const linux = 'x86_64-unknown-linux-gnu';
    const foreignOnly = item(await profileOf(path.join(FIXTURES, 'pilot'), { platform: linux }), 'aeneas');
    assert.equal(foreignOnly.verdict, 'missing', 'darwin-arm64 binaries are not available on Linux');
    assert.match(foreignOnly.reason, /aeneas and charon not found for x86_64-unknown-linux-gnu/);
    assert.match(foreignOnly.reason, /installed releases are for other hosts: nightly-2026\.09\.30-0855ce1\/darwin-arm64/);
    assert.deepEqual(foreignOnly.evidence.releases.map((entry) => [entry.platform, entry.forHost]), [['darwin-arm64', false]]);

    // darwin-arm64 sorts before linux-x64, so selection must not take the first match.
    const project = copyFixture('pilot');
    const local = path.join(project, '.aeneas', 'releases', 'nightly-2026.09.30-0855ce1', 'linux-x64');
    fs.cpSync(path.join(project, '.aeneas', 'releases', 'nightly-2026.09.30-0855ce1', 'darwin-arm64'), local, { recursive: true });
    const mixed = item(await profileOf(project, { platform: linux }), 'aeneas');
    assert.equal(mixed.verdict, 'available-but-unverified');
    assert.equal(mixed.evidence.aeneas, path.join(local, 'aeneas'));
    assert.equal(mixed.evidence.charon.path, path.join(local, 'charon'));
    assert.deepEqual(mixed.evidence.releases.map((entry) => [entry.platform, entry.forHost]),
      [['darwin-arm64', false], ['linux-x64', true]]);
  });

  it('reports provenance that contradicts a tested tuple on a pinned field as incompatible', async () => {
    const project = copyFixture('tested', {
      files: { 'Lean/translation.json': translation({ aeneas_version: '6e167c9b', charon_version: '0.1.226' }) },
    });
    const probe = item(await profileOf(project), 'probe');
    assert.equal(probe.verdict, 'incompatible');
    assert.match(probe.reason,
      /Aeneas 6e167c9b63a4dafd66d0e0edd9d94669f957ff7b was tested with Charon 0\.1\.225 \(aeneas-6e167c9b-charon-0\.1\.225-lean-v4\.31\.0\); this project has Charon 0\.1\.226/);
    assert.equal(probe.evidence.resolver.status, 'incompatible', 'raw resolver evidence is preserved');
  });

  // A provenance conflict is a warning: the run goes on, and a failed recorded build stops it later.
  it('reports disagreeing provenance pins as a warning that never blocks', async () => {
    const project = copyFixture('tested', {
      files: { 'Lean/translation.json': translation({ aeneas_version: 'deadbeef', charon_version: '0.1.225' }) },
    });
    const profile = await profileOf(project);
    const probe = item(profile, 'probe');
    assert.equal(probe.verdict, 'available-but-unverified');
    assert.match(probe.reason,
      /^warning: conflict: translation\.json aeneas_version deadbeef does not match lake-manifest\.json aeneas 6e167c9b.*probe output stays unverified/);
    // This fixture ships no Aeneas binaries: absent binaries are reported first, with the conflict carried along.
    const aeneas = item(profile, 'aeneas');
    assert.equal(aeneas.verdict, 'missing');
    assert.match(aeneas.reason, /aeneas and charon not found.*; conflict: translation\.json aeneas_version deadbeef does not match lake-manifest\.json aeneas 6e167c9b/);
    assert.deepEqual(aeneas.evidence.provenanceConflicts.map((c) => c.slice(0, 50)),
      ['conflict: translation.json aeneas_version deadbeef']);
  });

  // Aeneas release builds report their release tag (nightly-YYYY.MM.DD-<short commit>) as aeneas_version.
  it('accepts a release-tag aeneas_version whose commit suffix matches the lake-manifest pin', async () => {
    const project = copyFixture('tested', {
      files: { 'Lean/translation.json': translation({ aeneas_version: 'nightly-2026.09.30-6e167c9', charon_version: '0.1.225' }) },
    });
    const probe = item(await profileOf(project), 'probe');
    const problems = probe.evidence.resolver.provenance.problems;
    assert.deepEqual(problems.filter((problem) => problem.startsWith('conflict:')), []);
    assert.doesNotMatch(probe.reason, /conflict/);
  });

  it('still reports a release-tag aeneas_version for another commit as a conflict', async () => {
    const project = copyFixture('tested', {
      files: { 'Lean/translation.json': translation({ aeneas_version: 'nightly-2026.09.30-deadbee', charon_version: '0.1.225' }) },
    });
    const probe = item(await profileOf(project), 'probe');
    assert.equal(probe.verdict, 'available-but-unverified');
    assert.match(probe.reason,
      /^warning: conflict: translation\.json aeneas_version nightly-2026\.09\.30-deadbee does not match lake-manifest\.json aeneas 6e167c9b/);
  });

  it('keeps a release-tagged extraction of the untested pilot tuple unverified, without a conflict', async () => {
    const project = copyFixture('pilot', {
      files: {
        'aeneas-config.yml': 'aeneas:\n  commit: "0855ce1b"\n',
        'translation.json': translation({ aeneas_version: 'nightly-2026.09.30-0855ce1', charon_version: '0.1.274' }),
      },
    });
    const probe = item(await profileOf(project), 'probe');
    assert.equal(probe.verdict, 'available-but-unverified', 'a tag never promotes an untested tuple');
    assert.doesNotMatch(probe.reason, /conflict/);
    assert.match(probe.reason, /no tested tuple matches this extraction/);
  });

  it('treats malformed release tags as conflicts even when their suffix matches the pin', async () => {
    for (const tag of ['nightly-2026.9.30-6e167c9', 'nightly-2026.09.30-6E167C9', 'nightly-2026.09.30-6e167c', 'release-2026.09.30-6e167c9', 'nightly-2026.09.30-6e167c9-dirty']) {
      const project = copyFixture('tested', {
        files: { 'Lean/translation.json': translation({ aeneas_version: tag, charon_version: '0.1.225' }) },
      });
      const probe = item(await profileOf(project), 'probe');
      assert.equal(probe.verdict, 'available-but-unverified', tag);
      assert.match(probe.reason, /^warning: conflict: translation\.json aeneas_version /, tag);
    }
  });

  it('reports an extracted but untested pilot tuple as unverified with the qualification route', async () => {
    const probe = item(await profileOf(extractedPilot()), 'probe');
    assert.equal(probe.verdict, 'available-but-unverified');
    assert.match(probe.reason,
      /differs from aeneas-6e167c9b-charon-0\.1\.225-lean-v4\.31\.0 \(Aeneas 0855ce1b8ed3958512b6c19de6bf3035b7acb552 vs 6e167c9b63a4dafd66d0e0edd9d94669f957ff7b, Charon 0\.1\.274 vs 0\.1\.225\)/);
    assert.match(probe.nextStep, /run probe-aeneas v0\.20\.0 confined against this project/);
    assert.match(probe.nextStep, /TESTED_TUPLES/);
    assert.equal(probe.evidence.resolver.status, 'incompatible', 'the resolver verdict is kept as raw evidence');
  });

  it('reports the probe as missing, not unverified, when probe-aeneas is absent', async () => {
    const bin = binWithout('probe-aeneas');
    for (const project of [extractedPilot(), copyFixture('tested', { files: { 'Lean/translation.json': '{ not json' } })]) {
      const probe = item(await profileOf(project, { bin }), 'probe');
      assert.equal(probe.verdict, 'missing');
      assert.match(probe.reason, /^probe-aeneas is not installed, and /);
    }
  });

  it('reports a lakefile Aeneas pin that lake-manifest.json has not resolved as unverified until lake update', async () => {
    const lakefile = fs.readFileSync(path.join(FIXTURES, 'pilot', 'lakefile.toml'), 'utf8')
      .replace('nightly-2026.09.30-0855ce1', 'nightly-2026.10.14-1234abc');
    const stale = /lakefile\.toml requires Aeneas nightly-2026\.10\.14-1234abc but lake-manifest\.json resolved nightly-2026\.09\.30-0855ce1/;
    const aeneas = item(await profileOf(copyFixture('pilot', { files: { 'lakefile.toml': lakefile } })), 'aeneas');
    assert.equal(aeneas.verdict, 'available-but-unverified');
    assert.match(aeneas.reason, stale);
    assert.match(aeneas.nextStep, /lake update/);

    const absent = item(await profileOf(copyFixture('pilot', { omit: ['.aeneas'], files: { 'lakefile.toml': lakefile } })), 'aeneas');
    assert.equal(absent.verdict, 'missing', 'an uncertain pin never hides absent binaries');
    assert.match(absent.reason, /aeneas and charon not found/);
    assert.match(absent.reason, stale);
    assert.match(absent.nextStep, /lake update.*install Aeneas and Charon for nightly-2026\.10\.14-1234abc/);
  });

  it('reads the Rust toolchain pin the crate directory sees', async () => {
    const project = copyFixture('tested', { files: { 'rust/rust-toolchain': '1.98.1\n' } });
    const rust = item(await profileOf(project), 'rust');
    assert.equal(rust.evidence.toolchainFile, path.join('rust', 'rust-toolchain'));
    assert.equal(rust.evidence.toolchainPin, '1.98.1');
    assert.match(rust.reason, /pinned by rust\/rust-toolchain/);
    // rustc -vV runs in the crate directory of this copied project.
    if (confinedAt(path.join(project, 'rust'), project)) {
      assert.equal(rust.evidence.version, 'rustc 1.98.1 (fixture stub)');
    } else {
      assert.equal(rust.evidence.version, null);
      assert.match(rust.reason, /the version was not checked: /);
    }
  });

  it('reports hosts by their recorded probe evidence and every other host as unsupported', async () => {
    const project = path.join(FIXTURES, 'fresh');
    const linux = await profileOf(project, { platform: 'x86_64-unknown-linux-gnu' });
    assert.equal(item(linux, 'host').verdict, 'available-but-unverified');
    assert.match(item(linux, 'host').reason,
      /x86_64-unknown-linux-gnu has recorded confined-run evidence only for the probe-aeneas inventory operation/);
    assert.equal(item(linux, 'probe').verdict, 'not-extracted-yet');
    for (const [platform, reason] of [['aarch64-unknown-linux-gnu', /#77/], ['x86_64-pc-windows-msvc', /no Windows binaries/]]) {
      const host = item(await profileOf(project, { platform }), 'host');
      assert.equal(host.verdict, 'unsupported-platform', platform);
      assert.match(host.reason, reason);
    }
  });

  it('reports an Aeneas requirement without a readable revision as unverified, never inventing one', async () => {
    const lakefile = fs.readFileSync(path.join(FIXTURES, 'fresh', 'lakefile.toml'), 'utf8')
      .replace(/^rev = .*\n/m, '');
    const unread = /lakefile\.toml requires aeneas but no revision was read from it/;
    const aeneas = item(await profileOf(copyFixture('fresh', { files: { 'lakefile.toml': lakefile } })), 'aeneas');
    assert.equal(aeneas.verdict, 'available-but-unverified');
    assert.match(aeneas.reason, unread);
    assert.deepEqual(aeneas.evidence.lakefile, { file: 'lakefile.toml', required: true, rev: null });

    const absent = item(await profileOf(copyFixture('fresh', { omit: ['.aeneas'], files: { 'lakefile.toml': lakefile } })), 'aeneas');
    assert.equal(absent.verdict, 'missing', 'an unread pin never hides absent binaries');
    assert.match(absent.reason, /aeneas and charon not found/);
    assert.match(absent.reason, unread);
    assert.match(absent.nextStep, /^Pin the Aeneas rev in the lakefile, then install Aeneas and Charon for it/);
    assert.equal(absent.evidence.lakefile.rev, null, 'no revision is invented');
  });

  it('reports the exact tested tuple on aarch64-apple-darwin as supported and tested, scoped to the probe inventory', async (t) => {
    // The resolver checks probe and helpers only on the actual host and only
    // under confinement; the stub helpers mirror the macOS tested versions.
    if (process.platform !== 'darwin' || process.arch !== 'arm64' || !CONFINED) {
      t.skip('requires the confined macOS arm64 host');
      return;
    }
    const unofficial = item(await profileOf(path.join(FIXTURES, 'tested')), 'probe');
    assert.equal(unofficial.verdict, 'incompatible', 'a probe-aeneas without the pinned digest is not the tested binary');
    assert.match(unofficial.reason, /does not match the pinned executable digest/);

    const result = await profileOf(path.join(FIXTURES, 'tested'), { script: officialStubScripts() });
    const probe = item(result, 'probe');
    assert.equal(probe.verdict, 'supported-and-tested', probe.reason);
    assert.deepEqual(probe.scope, {
      operation: 'probe-aeneas inventory (confined)',
      tuple: 'aeneas-6e167c9b-charon-0.1.225-lean-v4.31.0',
      platform: 'aarch64-apple-darwin',
    });
    assert.equal(probe.nextStep, null);
    assert.deepEqual(result.items.filter((entry) => entry.verdict === 'supported-and-tested').map((entry) => entry.id),
      ['probe'], 'one tested operation qualifies nothing else');
  });

  it('on a tested tuple, a bad helper path override leaves the probe not checked and init-state still runs', async (t) => {
    // The tuple's evidence is per platform, so the helper lookup is reached only on this host.
    if (process.platform !== 'darwin' || process.arch !== 'arm64') return t.skip('requires the macOS arm64 host');
    const root = copyFixture('tested');
    process.env.FVS_SCIP_PATH = '/nonexistent/scip';
    try {
      const result = await profileOf(root);
      const probe = item(result, 'probe');
      assert.equal(probe.verdict, 'not-checked', probe.reason);
      assert.match(probe.reason, /FVS_SCIP_PATH is not an executable file/);
      assert.equal(probe.evidence.resolver.tuple, 'aeneas-6e167c9b-charon-0.1.225-lean-v4.31.0');
      assert.equal(result.probes.find((entry) => entry.id === 'scip').status, 'not-checked');
      const { initState, Refusal } = await import(pathToFileURL(SCRIPT).href);
      const choices = { source: { revision: 'HEAD', configuration: 'default features' }, scope: 'one module', limits: {} };
      let state;
      try {
        state = withStubEnvironment(undefined, () => initState({ projectRoot: root, choices, platform: PLATFORM }));
      } catch (error) {
        assert.ok(error instanceof Refusal, error.stack);
        assert.doesNotMatch(JSON.stringify(error.details ?? {}), /"id":"probe"/, 'the probe never blocks init-state');
        state = error;
      }
      assert.ok(state, 'init-state returned or refused cleanly');
    } finally {
      delete process.env.FVS_SCIP_PATH;
    }
  });

  it('reports malformed or missing provenance as unknown, with the raw evidence and no invented values', async () => {
    for (const [variant, problem, unknownField] of [
      [{ files: { 'Lean/translation.json': '{ not json' } }, /cannot read translation\.json/, 'charonVersion'],
      [{ files: { 'Lean/translation.json': translation({ aeneas_version: '6e167c9b' }) } },
        /translation\.json has no charon_version/, 'charonVersion'],
      [{ omit: ['lake-manifest.json'] }, /cannot read lake-manifest\.json/, 'aeneasRev'],
      [{ files: { 'aeneas-config.yml': 'crate:\n  dir: "rust"\naeneas_args:\n  dest: "../outside"\n' } },
        /aeneas_args\.dest escapes the project root/, 'translationJson'],
    ]) {
      const probe = item(await profileOf(copyFixture('tested', variant)), 'probe');
      assert.equal(probe.verdict, 'available-but-unverified', problem.source);
      assert.match(probe.reason, /^provenance unknown: /);
      assert.match(probe.reason, problem);
      const { resolver } = probe.evidence;
      assert.equal(resolver.status, 'unknown');
      assert.ok(resolver.provenance.problems.some((entry) => problem.test(entry)), 'the raw problem is kept');
      assert.equal(resolver.provenance[unknownField], null, `${unknownField} stays unknown`);
    }
  });
});

describe('fvs-auto profile output', () => {
  function cli(args) {
    return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, env: stubEnvironment(), encoding: 'utf8' });
  }

  function listing(directory) {
    return fs.readdirSync(directory, { recursive: true }).sort().map((relative) => {
      const stat = fs.statSync(path.join(directory, relative));
      return `${relative} ${stat.size} ${stat.mtimeMs}`;
    });
  }

  it('prints byte-identical JSON across runs and modifies nothing', () => {
    const project = path.join(FIXTURES, 'pilot');
    const before = listing(project);
    const args = ['profile', '--project-root', project, '--format', 'json'];
    const first = cli(args);
    const second = cli(args);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.stdout, second.stdout);
    assert.equal(JSON.parse(first.stdout).schema, 'fvs/auto-profile');
    assert.deepEqual(listing(project), before);
    assert.ok(!fs.existsSync(stubEnvironment().FVS_TOOLS_HOME), 'the FVS tool directory is never created');
  });

  it('prints exactly one next step per non-green item as text', () => {
    const project = path.join(FIXTURES, 'tested');
    const json = cli(['profile', '--project-root', project]);
    assert.equal(json.status, 0, json.stderr);
    const text = cli(['profile', '--project-root', project, '--format', 'text']);
    assert.equal(text.status, 0, text.stderr);
    const nonGreen = JSON.parse(json.stdout).items.filter((entry) => entry.verdict !== 'supported-and-tested');
    assert.ok(nonGreen.length > 0);
    assert.deepEqual(text.stdout.split('\n').filter((line) => line.startsWith('  next: ')),
      nonGreen.map((entry) => `  next: ${entry.nextStep}`));
  });

  it('fails with a readable error for an unusable project root or subcommand', () => {
    const absent = cli(['profile', '--project-root', path.join(FIXTURES, 'no-such-project')]);
    assert.equal(absent.status, 2);
    assert.match(absent.stderr, /^FVS_AUTO_ERROR: project root is not a directory: /);
    const unknown = cli(['roots']);
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /unknown subcommand "roots"; available: profile/);
  });
});

describe('fvs-auto profile: probes are optional', () => {
  it('lists every probe with its status and states what a missing one loses', async () => {
    const root = extractedPilot(), bin = binWithout('probe-aeneas', 'probe-rust');
    const result = await profileOf(root, { bin });
    const probes = Object.fromEntries(result.probes.map((entry) => [entry.id, entry]));
    assert.deepEqual(Object.keys(probes), ['probe-aeneas', 'probe-rust', 'scip', 'rust-analyzer', 'probe-lean']);
    for (const id of ['probe-aeneas', 'probe-rust']) {
      assert.equal(probes[id].status, 'missing', id);
      assert.equal(probes[id].path, null, id);
    }
    assert.match(probes['probe-aeneas'].lost, /declared by Aeneas in translation\.json, never exact/);
    assert.match(probes['probe-rust'].lost, /Rust atom inventory/);
    for (const entry of result.probes) {
      assert.ok(['qualified', 'present-unqualified', 'unverified-blocked', 'missing', 'not-checked'].includes(entry.status), entry.id);
      assert.equal(entry.lost === null, ['qualified', 'present-unqualified'].includes(entry.status), entry.id);
    }
    const probe = item(result, 'probe');
    assert.equal(probe.verdict, 'missing');
    assert.match(probe.nextStep, /^Not needed for setup or extraction: /);
    const stages = Object.fromEntries(result.readiness.map((entry) => [entry.stage, entry]));
    assert.deepEqual(Object.keys(stages), ['auto-top-specs', 'auto-execute']);
    assert.equal(stages['auto-top-specs'].status, lakeStage(root, bin), 'missing probes do not change what a stage can do');
    assert.match(stages['auto-top-specs'].line, stages['auto-top-specs'].status === 'ready'
      ? /^auto-top-specs: ready - lake --version worked here; probes only add evidence$/
      : /^auto-top-specs: ready, not confirmed - the lake --version check was not performed here/);
  });

  it('reports an unsupported host as not needed for setup, pointing to the stage lines', async () => {
    const result = await profileOf(path.join(FIXTURES, 'fresh'), { platform: 'x86_64-pc-windows-msvc' });
    const host = item(result, 'host');
    assert.equal(host.verdict, 'unsupported-platform');
    assert.match(host.nextStep, /^Not needed for setup or extraction: setup and extraction go on here, and the stage lines say/);
    assert.doesNotMatch(host.nextStep, /degraded route/);
    assert.doesNotMatch(host.nextStep, /only exploratory work/);
  });

  it('keeps a tuple contradiction on the aeneas item as a non-blocking warning', async () => {
    const project = copyFixture('tested', { files: { 'lean-toolchain': 'leanprover/lean4:v4.35.0\n' } });
    fs.cpSync(path.join(FIXTURES, 'fresh', '.aeneas', 'releases', 'nightly-2026.09.30-0855ce1', 'darwin-arm64'),
      path.join(project, '.aeneas', 'releases', '6e167c9b63a4dafd66d0e0edd9d94669f957ff7b', 'darwin-arm64'), { recursive: true });
    const result = await profileOf(project);
    const aeneas = item(result, 'aeneas');
    assert.equal(aeneas.verdict, 'available-but-unverified', aeneas.reason);
    assert.match(aeneas.reason, /^warning: Aeneas 6e167c9b/);
    assert.match(aeneas.reason, /was tested with leanprover\/lean4:v4\.31\.0 \([^)]*\); this project pins leanprover\/lean4:v4\.35\.0/);
    assert.match(aeneas.nextStep, /^None required; the tuple is recorded as evidence, not a gate\./);
    const probe = item(result, 'probe');
    assert.equal(probe.verdict, 'incompatible', 'the probe item still shows the contradiction');
    assert.match(probe.nextStep, /^Not needed for setup or extraction: /);
  });

  it('prints the probes and their losses as text, outside the next-step lines', () => {
    const text = spawnSync(process.execPath, [SCRIPT, 'profile', '--project-root', path.join(FIXTURES, 'pilot'), '--format', 'text'],
      { cwd: ROOT, env: stubEnvironment(), encoding: 'utf8' });
    assert.equal(text.status, 0, text.stderr);
    const lines = text.stdout.split('\n');
    const start = lines.indexOf('probes (none is needed for setup or extraction; the stage lines below say what each stage needs):');
    const stages = lines.indexOf('stages:');
    assert.ok(start > 0 && stages > start, text.stdout);
    assert.deepEqual(lines.slice(start + 1, stages).filter(Boolean).map((line) => line.split(':')[0].trim()),
      ['probe-aeneas', 'probe-rust', 'scip', 'rust-analyzer', 'probe-lean']);
    assert.deepEqual(lines.slice(stages + 1).filter(Boolean).map((line) => line.split(':')[0].trim()),
      ['auto-top-specs', 'auto-execute']);
  });
});

describe('fvs-auto readiness: what each stage can do, computed from a profile', () => {
  let readiness;
  before(async () => { ({ readiness } = await import(pathToFileURL(SCRIPT).href)); });

  const ids = ['probe-aeneas', 'probe-rust', 'scip', 'rust-analyzer', 'probe-lean'];
  const profileWith = ({ lean = 'available-but-unverified', lakeCheck = 'ok', probes = {} } = {}) => ({
    items: [
      { id: 'lean', verdict: lean, nextStep: 'Install elan, then rerun the profile.', evidence: { lakeCheck } },
    ],
    probes: ids.map((id) => ({ id, status: 'qualified', ...(probes[id] ?? {}) })),
  });
  const topSpecs = (profile) => readiness(profile).find((entry) => entry.stage === 'auto-top-specs');

  it('is ready whatever the probes say, as long as Lean is usable', () => {
    const states = [{}, { 'probe-lean': { status: 'present-unqualified' } }, { 'probe-aeneas': { status: 'missing' }, 'probe-lean': { status: 'missing' } },
      { scip: { status: 'not-checked', reason: 'FVS_SCIP_PATH is not absolute' } }, { scip: { status: 'usable-somehow' } }, { 'probe-lean': { status: 'unverified-blocked' } }];
    for (const probes of states) {
      for (const lean of ['available-but-unverified', 'ready']) {
        const stages = readiness(profileWith({ lean, probes }));
        assert.deepEqual(stages.map((entry) => entry.stage), ['auto-top-specs', 'auto-execute']);
        for (const entry of stages) {
          assert.equal(entry.status, 'ready', entry.stage);
          assert.equal(entry.firstMissing, null);
          assert.equal(entry.line, `${entry.stage}: ready - lake --version worked here; probes only add evidence`);
        }
      }
    }
  });

  it('reads a profile recorded without probes (an rc1 profile) as ready', () => {
    const { probes, ...rc1 } = profileWith();
    assert.ok(probes.length > 0);
    for (const entry of readiness(rc1)) assert.equal(entry.status, 'ready', entry.stage);
    assert.equal(topSpecs({ items: profileWith().items }).status, 'ready');
  });

  it('does not call Lean usable when the lake --version check was not performed, and says so', () => {
    const stages = readiness(profileWith({ lakeCheck: 'not-performed' }));
    assert.deepEqual(stages.map((entry) => entry.stage), ['auto-top-specs', 'auto-execute']);
    for (const entry of stages) {
      assert.equal(entry.status, 'ready-unchecked', entry.stage);
      assert.equal(entry.firstMissing, null, 'an unperformed check does not stop the stage');
      assert.match(entry.line, /^auto-(?:top-specs|execute): ready, not confirmed - the lake --version check was not performed here, so Lean is not shown to work; run lake --version in the project root$/);
      assert.doesNotMatch(entry.line, /usable|worked/);
    }
    // A profile recorded before the check outcome was kept counts as ok only when it kept the lake version.
    const legacy = profileWith();
    delete legacy.items[0].evidence;
    assert.equal(topSpecs(legacy).status, 'ready-unchecked');
    legacy.items[0].reason = 'lake is on PATH; its version was not checked: no read-only confinement';
    assert.equal(topSpecs(legacy).status, 'ready-unchecked');
    legacy.items[0].evidence = { lakeVersion: 'Lake version 5.0.0' };
    assert.equal(topSpecs(legacy).status, 'ready');
    // A launcher failure recorded before lakeCheck existed is still a failure, not an unperformed check.
    const failedLegacy = profileWith();
    delete failedLegacy.items[0].evidence;
    failedLegacy.items[0].reason = 'lake is on PATH but lake --version failed in the project: error: toolchain not installed';
    assert.equal(topSpecs(failedLegacy).status, 'no-route');
    // A profile recorded when the sandbox wrapper itself was refused never ran lake, so it is not a failure.
    const refusedLegacy = profileWith();
    delete refusedLegacy.items[0].evidence;
    refusedLegacy.items[0].reason = 'lake is on PATH but lake --version failed in the project: sandbox-exec: sandbox_apply: Operation not permitted';
    assert.equal(topSpecs(refusedLegacy).status, 'ready-unchecked');
    assert.match(topSpecs(failedLegacy).line, /not able to run lean: lake --version failed/);
    // A wrapper that ran but could not find lake (execvp) is a launched failure, not a sandbox start refusal.
    const execvpLegacy = profileWith();
    delete execvpLegacy.items[0].evidence;
    execvpLegacy.items[0].reason = "lake is on PATH but lake --version failed in the project: sandbox-exec: execvp() of 'lake' failed: No such file or directory";
    assert.equal(topSpecs(execvpLegacy).status, 'no-route');
  });

  it('has no route when lake --version ran and failed, with the lean item next step', () => {
    const profile = profileWith({ lakeCheck: 'failed' });
    profile.items[0].nextStep = 'Run lake --version in the project root; elan may first need to install leanprover/lean4:v4.36.0.';
    for (const entry of readiness(profile)) {
      assert.equal(entry.status, 'no-route', entry.stage);
      assert.deepEqual(entry.firstMissing, { need: 'lean', supplier: 'owner',
        step: 'run lake --version in the project root; elan may first need to install leanprover/lean4:v4.36.0, then rerun /fvs:auto-init with the recorded choices so the recorded profile is refreshed' });
      assert.match(entry.line, /^auto-(?:top-specs|execute): no route here - not able to run lean: lake --version failed; first, the owner must run lake --version/);
      assert.doesNotMatch(entry.line, /missing lean/);
    }
  });

  // The sandbox wrapper and the tool it runs fail in different places. On macOS the real readOnlyRun is
  // driven with a stub wrapper: one that cannot start (exit 71 for any command) and one that runs the
  // command. Elsewhere a runner returns the same two results, because the Linux wrapper is bubblewrap.
  const wrapperFailsToStart = () => {
    if (process.platform === 'darwin') {
      const wrapper = path.join(temporaryDirectory(), 'sandbox-exec-refuses');
      fs.writeFileSync(wrapper, '#!/bin/sh\necho "sandbox-exec: sandbox_apply: Operation not permitted" >&2\nexit 71\n', { mode: 0o755 });
      return (bin, args, cwd, options) => readOnlyRun(bin, args, cwd, { ...options, sandboxExec: wrapper });
    }
    return () => ({ ok: false, stdout: '', output: '', confinementError: 'Linux confinement unavailable: bwrap: No permissions to create new namespace' });
  };
  const lakeExits = () => {
    if (process.platform === 'darwin') {
      const wrapper = path.join(temporaryDirectory(), 'sandbox-exec-runs');
      fs.writeFileSync(wrapper, '#!/bin/sh\nshift 2\nexec "$@"\n', { mode: 0o755 });
      return (bin, args, cwd, options) => readOnlyRun(bin, args, cwd, { ...options, sandboxExec: wrapper });
    }
    return () => ({ ok: false, stdout: '', output: 'error: toolchain not installed' });
  };
  const failingLake = () => {
    const bin = binWithout('lake');
    fs.writeFileSync(path.join(bin, 'lake'), '#!/bin/sh\necho "error: toolchain not installed" >&2\nexit 1\n', { mode: 0o755 });
    return bin;
  };

  it('a confinement wrapper that cannot start leaves the lake check not performed, and the stage advances', async () => {
    const result = await profileOf(copyFixture('fresh'), { bin: failingLake(), readOnly: wrapperFailsToStart() });
    const lean = item(result, 'lean');
    assert.equal(lean.evidence.lakeCheck, 'not-performed');
    assert.match(lean.reason, /its version was not checked: /);
    assert.doesNotMatch(lean.reason, /lake --version failed/);
    for (const entry of result.readiness) {
      assert.equal(entry.status, 'ready-unchecked', entry.stage);
      assert.equal(entry.firstMissing, null);
    }
  });

  it('a lake that was launched and exited nonzero is a failed check: no route, naming lake --version', async () => {
    const result = await profileOf(copyFixture('fresh'), { bin: failingLake(), readOnly: lakeExits() });
    const lean = item(result, 'lean');
    assert.equal(lean.evidence.lakeCheck, 'failed');
    assert.match(lean.reason, /lake --version failed in the project: .*toolchain not installed/);
    for (const entry of result.readiness) {
      assert.equal(entry.status, 'no-route', entry.stage);
      assert.match(entry.firstMissing.step, /^run lake --version in the project root; elan may first need to install /);
      assert.match(entry.line, /no route here - not able to run lean: lake --version failed; first, the owner must run lake --version/);
    }
  });

  it('the macOS wrapper reports a start failure as confinementError, and a command failure without it', (t) => {
    if (process.platform !== 'darwin') return t.skip('the sandbox-exec wrapper exists only on macOS');
    const wrapperOf = (script) => {
      const wrapper = path.join(temporaryDirectory(), 'sandbox-exec');
      fs.writeFileSync(wrapper, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
      return wrapper;
    };
    const refused = readOnlyRun('/usr/bin/false', [], FIXTURES, { sandboxExec: wrapperOf('echo "sandbox-exec: sandbox_apply: Operation not permitted" >&2\nexit 71') });
    assert.equal(refused.ok, false);
    assert.match(refused.confinementError, /^macOS confinement unavailable: sandbox-exec: sandbox_apply: Operation not permitted$/);
    const ran = readOnlyRun('/usr/bin/false', [], FIXTURES, { sandboxExec: wrapperOf('shift 2\nexec "$@"') });
    assert.equal(ran.ok, false);
    assert.equal(ran.confinementError, undefined, 'a command that ran and failed is not a confinement failure');
    const missing = readOnlyRun('/usr/bin/false', [], FIXTURES, { sandboxExec: path.join(temporaryDirectory(), 'absent') });
    assert.equal(missing.confinementError, CONFINEMENT_UNAVAILABLE);
    assert.equal(missing.output, '');
  });

  it('a launched lake that prints the unavailable text and exits nonzero is a failed check, not a confinement failure', async () => {
    const bin = binWithout('lake');
    fs.writeFileSync(path.join(bin, 'lake'), `#!/bin/sh\necho "${CONFINEMENT_UNAVAILABLE}" >&2\nexit 1\n`, { mode: 0o755 });
    const runs = process.platform === 'darwin' ? lakeExits() : () => ({ ok: false, stdout: '', output: CONFINEMENT_UNAVAILABLE });
    const result = await profileOf(copyFixture('fresh'), { bin, readOnly: runs });
    const lean = item(result, 'lean');
    assert.equal(lean.evidence.lakeCheck, 'failed');
    assert.match(lean.reason, /lake --version failed in the project: read-only confinement is unavailable on this host/);
    for (const entry of result.readiness) assert.equal(entry.status, 'no-route', entry.stage);
  });

  it('a launched lake that overfills the output buffer is a failed check, not a confinement failure', (t) => {
    if (process.platform !== 'darwin') return t.skip('the sandbox-exec wrapper exists only on macOS');
    const bin = binWithout('lake');
    fs.writeFileSync(path.join(bin, 'lake'), '#!/bin/sh\nhead -c 3000000 /dev/zero | tr "\\0" a\n', { mode: 0o755 });
    return profileOf(copyFixture('fresh'), { bin, readOnly: lakeExits() }).then((result) => {
      assert.equal(item(result, 'lean').evidence.lakeCheck, 'failed');
      for (const entry of result.readiness) assert.equal(entry.status, 'no-route', entry.stage);
    });
  });

  it('the macOS wrapper caches only a passing preflight: a refusal is retried, and a later spawn error is a start failure', (t) => {
    if (process.platform !== 'darwin') return t.skip('the sandbox-exec wrapper exists only on macOS');
    const dir = temporaryDirectory();
    const marker = path.join(dir, 'allow');
    const wrapper = path.join(dir, 'sandbox-exec');
    fs.writeFileSync(wrapper, `#!/bin/sh\nif [ -e "${marker}" ]; then shift 2; exec "$@"; fi\necho "sandbox-exec: sandbox_apply: Operation not permitted" >&2\nexit 71\n`, { mode: 0o755 });
    const refused = readOnlyRun('/usr/bin/true', [], FIXTURES, { sandboxExec: wrapper });
    assert.equal(refused.ok, false);
    assert.match(refused.confinementError, /sandbox_apply: Operation not permitted/);
    fs.writeFileSync(marker, '');
    const retried = readOnlyRun('/usr/bin/true', [], FIXTURES, { sandboxExec: wrapper });
    assert.equal(retried.ok, true, 'a failed preflight must not be remembered');
    assert.equal(retried.confinementError, undefined);
    // The preflight now passes and is cached; the wrapper then stops being spawnable.
    fs.chmodSync(wrapper, 0o644);
    const broken = readOnlyRun('/usr/bin/true', [], FIXTURES, { sandboxExec: wrapper });
    assert.equal(broken.ok, false);
    assert.match(broken.confinementError, /^macOS confinement unavailable: .*EACCES/);
    assert.notEqual(broken.confinementError, CONFINEMENT_UNAVAILABLE);
    const runs = (toolBin, args, cwd, options) => readOnlyRun(toolBin, args, cwd, { ...options, sandboxExec: wrapper });
    return profileOf(copyFixture('fresh'), { bin: failingLake(), readOnly: runs }).then((result) => {
      assert.equal(item(result, 'lean').evidence.lakeCheck, 'not-performed');
      for (const entry of result.readiness) assert.equal(entry.status, 'ready-unchecked', entry.stage);
    });
  });

  it('a working lake gives ready with four of five probes absent, and a failing one gives no route, where the check can run', async () => {
    const failing = failingLake();
    const brokenRoot = copyFixture('fresh');
    const broken = await profileOf(brokenRoot, { bin: failing });
    const none = binWithout('probe-aeneas', 'probe-rust', 'scip', 'rust-analyzer');
    const workingRoot = copyFixture('fresh');
    const working = await profileOf(workingRoot, { bin: none });
    // Confinement is probed for each fixture root with its own tool directory, as the profile runs the check.
    for (const [result, root, bin, expected] of [[broken, brokenRoot, failing, 'no-route'], [working, workingRoot, none, 'ready']]) {
      if (confinedAt(root, root, bin)) {
        assert.equal(item(result, 'lean').evidence.lakeCheck, expected === 'ready' ? 'ok' : 'failed');
        for (const entry of result.readiness) assert.equal(entry.status, expected, entry.stage);
      } else {
        assert.equal(item(result, 'lean').evidence.lakeCheck, 'not-performed');
        for (const entry of result.readiness) assert.equal(entry.status, 'ready-unchecked', entry.stage);
      }
    }
    assert.deepEqual(working.probes.map((entry) => [entry.id, entry.status]),
      [['probe-aeneas', 'missing'], ['probe-rust', 'missing'], ['scip', 'missing'], ['rust-analyzer', 'missing'],
        ['probe-lean', confinedAt(workingRoot, workingRoot, none) ? 'present-unqualified' : 'not-checked']], 'the fixture home holds only a probe-lean; the other four are absent');
  });

  it('a refused path override leaves the helpers not checked and keeps the reason', async () => {
    process.env.FVS_SCIP_PATH = 'relative/scip';
    let result;
    const root = extractedPilot();
    try {
      result = await profileOf(root);
    } finally {
      delete process.env.FVS_SCIP_PATH;
    }
    const scip = result.probes.find((entry) => entry.id === 'scip');
    assert.equal(scip.status, 'not-checked');
    assert.match(scip.reason, /FVS_SCIP_PATH/);
    assert.match(scip.lost, /code index probe-rust reads/);
    const stage = result.readiness.find((entry) => entry.stage === 'auto-top-specs');
    assert.equal(stage.status, lakeStage(root), 'a probe that was not checked does not stop a stage');
  });

  it('a present probe-lean that answers --version stays usable whatever its version, and one that fails is unverified-blocked', async () => {
    // Each fixture root is probed for confinement with its own tool directory, as the profile will run it.
    const profileWithProbeLean = async (script) => {
      const stub = path.join(temporaryDirectory(), 'probe-lean');
      fs.writeFileSync(stub, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
      process.env.FVS_PROBE_LEAN_PATH = stub;
      const root = extractedPilot();
      try {
        return { result: await profileOf(root), confined: confinedAt(root) };
      } finally {
        delete process.env.FVS_PROBE_LEAN_PATH;
      }
    };
    const leanOf = (result) => result.probes.find((entry) => entry.id === 'probe-lean');

    for (const version of ['0.99.0', '0.14.0', '0.24.0']) {
      const { result: answered, confined } = await profileWithProbeLean(`echo ${version}`);
      assert.equal(leanOf(answered).status, confined ? 'present-unqualified' : 'not-checked', version);
      assert.equal(leanOf(answered).lost === null, confined, version);
      assert.equal(stageOf(answered).status, confined ? 'ready' : 'ready-unchecked', version);
    }

    const { result: broken, confined } = await profileWithProbeLean('echo "cannot load library" >&2; exit 1');
    assert.equal(leanOf(broken).status, confined ? 'unverified-blocked' : 'not-checked');
    if (confined) assert.match(leanOf(broken).reason, /^probe-lean --version failed: cannot load library$/);
    assert.match(leanOf(broken).lost, /Lean atom list/);
    assert.equal(stageOf(broken).status, confined ? 'ready' : 'ready-unchecked', 'a blocked probe adds no stop');
  });

  it('a rust-analyzer rustup proxy without the component is missing, not blocked', async () => {
    const bin = temporaryDirectory();
    for (const name of fs.readdirSync(BIN)) fs.copyFileSync(path.join(BIN, name), path.join(bin, name));
    fs.writeFileSync(path.join(bin, 'rust-analyzer'),
      "#!/bin/sh\necho \"error: Unknown binary 'rust-analyzer' in official toolchain\" >&2\nexit 1\n", { mode: 0o755 });
    const root = extractedPilot();
    const result = await profileOf(root, { bin });
    const analyzer = result.probes.find((entry) => entry.id === 'rust-analyzer');
    if (confinedAt(root, root, bin)) {
      assert.equal(analyzer.status, 'missing');
      assert.match(analyzer.reason, /^rust-analyzer --version failed: error: Unknown binary/);
    } else {
      assert.equal(analyzer.status, 'not-checked', 'where the version check cannot run, nothing is known about the proxy');
    }
    assert.match(analyzer.lost, /indexer probe-rust uses/);
    assert.equal(stageOf(result).status, lakeStage(root, bin));
  });
});

describe('fvs-auto profile: Aeneas and Charon installed at the top of the working tree', () => {
  const TAG = 'nightly-2026.09.30-0855ce1';
  const PILOT = path.join(FIXTURES, 'pilot');
  const RELEASE = path.join('.aeneas', 'releases', TAG, 'darwin-arm64');

  function gitInit(directory) {
    const env = { ...process.env };
    for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[name];
    assert.equal(spawnSync('git', ['init', '-q', directory], { env }).status, 0);
  }

  // The pilot's Lean project in formal/ of a repository, its install moved to the
  // repository top (under another revision name when tag is given).
  function layout({ init = true, tag = TAG } = {}) {
    const repo = fs.realpathSync(temporaryDirectory());
    fs.cpSync(PILOT, path.join(repo, 'formal'), { recursive: true, filter: (entry) => path.relative(PILOT, entry) !== '.aeneas' });
    fs.cpSync(path.join(PILOT, RELEASE), path.join(repo, '.aeneas', 'releases', tag, 'darwin-arm64'), { recursive: true });
    if (init) gitInit(repo);
    return { repo, formal: path.join(repo, 'formal') };
  }

  it('finds the release at the repository top, under the same pin, host and executable rules', async () => {
    const { repo, formal } = layout();
    const aeneas = item(await profileOf(formal), 'aeneas');
    assert.equal(aeneas.verdict, 'available-but-unverified', aeneas.reason);
    assert.equal(aeneas.evidence.aeneas, path.join(repo, RELEASE, 'aeneas'));
    assert.equal(aeneas.evidence.charon.path, path.join(repo, RELEASE, 'charon'));
    assert.deepEqual(aeneas.evidence.releases.map((entry) => [entry.tag, entry.platform, entry.forHost]), [[TAG, 'darwin-arm64', true]]);

    const wrongPin = layout({ tag: 'nightly-2000.01.01-0000000' });
    const missing = item(await profileOf(wrongPin.formal), 'aeneas');
    assert.equal(missing.verdict, 'missing', 'a release for another revision is not the pinned one');
    assert.match(missing.nextStep, /in the project root or at the top of its git working tree/);

    const foreign = item(await profileOf(layout().formal, { platform: 'x86_64-unknown-linux-gnu' }), 'aeneas');
    assert.equal(foreign.verdict, 'missing', 'a release built for another host is not usable');
    assert.match(foreign.reason, /installed releases are for other hosts: nightly-2026\.09\.30-0855ce1\/darwin-arm64/);
  });

  it('prefers the project root\'s own install over the repository top', async () => {
    const { formal } = layout();
    fs.cpSync(path.join(PILOT, RELEASE), path.join(formal, RELEASE), { recursive: true });
    const aeneas = item(await profileOf(formal), 'aeneas');
    assert.equal(aeneas.evidence.aeneas, path.join(formal, RELEASE, 'aeneas'));
  });

  it('looks nowhere above the root when it is in no git working tree', async () => {
    const { formal } = layout({ init: false });
    const aeneas = item(await profileOf(formal), 'aeneas');
    assert.equal(aeneas.verdict, 'missing');
    assert.deepEqual(aeneas.evidence.releases, []);
  });

  it('ignores a top-level install that is a link out of the working tree or a nested repository', async () => {
    const linked = layout();
    const elsewhere = fs.realpathSync(temporaryDirectory());
    fs.renameSync(path.join(linked.repo, '.aeneas'), path.join(elsewhere, '.aeneas'));
    fs.symlinkSync(path.join(elsewhere, '.aeneas'), path.join(linked.repo, '.aeneas'));
    assert.equal(item(await profileOf(linked.formal), 'aeneas').verdict, 'missing', 'a link out of the working tree');

    const nested = layout();
    gitInit(path.join(nested.repo, '.aeneas'));
    assert.equal(item(await profileOf(nested.formal), 'aeneas').verdict, 'missing', 'a nested repository');
  });
});

describe('fvs-auto profile on native Linux arm64 and other Linux architectures', () => {
  const ARM = { platform: 'linux', arch: 'arm64' };
  const TOOLCHAIN = 'leanprover--lean4---v4.31.0';

  // Stub tools that record how they were run: rustc its automatic-install setting and folder, and the lake shim
  // on PATH that it ran at all (the shim would install a toolchain, so it must never run).
  function recordingTools({ lake = true } = {}) {
    const directory = temporaryDirectory();
    const bin = path.join(directory, 'bin');
    fs.mkdirSync(bin);
    for (const name of fs.readdirSync(BIN).filter((entry) => !['rustc', 'lake'].includes(entry))) fs.symlinkSync(path.join(BIN, name), path.join(bin, name));
    // lake: false leaves no lake on PATH at all.
    const log = path.join(directory, 'calls.txt');
    fs.writeFileSync(path.join(bin, 'rustc'), `#!/bin/sh\necho "rustc auto-install=$RUSTUP_AUTO_INSTALL cwd=$(pwd -P)" >> '${log}'\nprintf "rustc 1.98.1 (stub)\\nhost: aarch64-unknown-linux-gnu\\n"\n`, { mode: 0o755 });
    if (lake) fs.writeFileSync(path.join(bin, 'lake'), `#!/bin/sh\necho "lake shim" >> '${log}'\necho "lake shim would install the toolchain" >&2\nexit 1\n`, { mode: 0o755 });
    return { bin, log, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []) };
  }

  // An elan home holding the pinned toolchain's own lake, or nothing.
  function elanHome(installed = true) {
    const home = temporaryDirectory();
    if (installed) {
      const bin = path.join(home, 'toolchains', TOOLCHAIN, 'bin');
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, 'lake'), '#!/bin/sh\necho "Lake version 5.0.0-src (Lean version 4.31.0)"\n', { mode: 0o755 });
    }
    return home;
  }

  async function onArm(project, { elan = elanHome(), tools = recordingTools(), host = ARM, readOnly } = {}) {
    const saved = process.env.ELAN_HOME;
    process.env.ELAN_HOME = elan;
    try {
      return await profileOf(project, { bin: tools.bin, host, readOnly });
    } finally {
      if (saved === undefined) delete process.env.ELAN_HOME;
      else process.env.ELAN_HOME = saved;
    }
  }

  it('reports the real rustc, lake and Charon versions, without confinement and without a download', async () => {
    const tools = recordingTools();
    const confinedCalls = [];
    const result = await onArm(path.join(FIXTURES, 'pilot'), { tools, readOnly: (...args) => { confinedCalls.push(args[0]); return { ok: false, stdout: '', output: '', confinementError: 'must not be used' }; } });
    const [rust, lean, aeneas] = ['rust', 'lean', 'aeneas'].map((id) => item(result, id));
    assert.match(rust.reason, /^rustc 1\.98\.1 \(stub\) for aarch64-unknown-linux-gnu/);
    assert.equal(rust.evidence.confined, false);
    assert.match(rust.reason, /checked without confinement from the temporary folder, so this is the default toolchain/);
    assert.equal(lean.evidence.lakeVersion, 'Lake version 5.0.0-src (Lean version 4.31.0)');
    assert.equal(lean.evidence.lakeCheck, 'ok');
    assert.equal(lean.evidence.confined, false);
    assert.ok(lean.evidence.lakeBinary.endsWith(path.join('toolchains', TOOLCHAIN, 'bin', 'lake')), lean.evidence.lakeBinary);
    assert.equal(aeneas.evidence.charon.version, '0.1.274');
    assert.equal(aeneas.evidence.charon.confined, false);
    assert.deepEqual(tools.calls().filter((line) => line.startsWith('lake shim')), [], 'the lake shim on PATH is never run');
    assert.deepEqual(confinedCalls, [], 'no version check goes through the confined runner');
    for (const entry of result.items) assert.doesNotMatch(`${entry.reason} ${entry.nextStep}`, /WSL/, entry.id);
  });

  it('runs rustc with automatic toolchain installation off, from the temporary folder, so a pin is not fetched', async () => {
    const tools = recordingTools();
    const project = copyFixture('pilot', { files: { 'rust-toolchain.toml': '[toolchain]\nchannel = "1.50.0"\n' } });
    const rust = item(await onArm(project, { tools }), 'rust');
    assert.deepEqual(tools.calls(), [`rustc auto-install=0 cwd=${fs.realpathSync(os.tmpdir())}`]);
    assert.match(rust.reason, /the toolchain pinned by rust-toolchain\.toml was not run/);
    assert.equal(rust.evidence.toolchainFile, 'rust-toolchain.toml');
  });

  it('keeps a toolchain that is not installed explicit, as not checked rather than failed, and never installs it', async () => {
    const tools = recordingTools();
    const elan = elanHome(false);
    const lean = item(await onArm(path.join(FIXTURES, 'pilot'), { tools, elan }), 'lean');
    assert.equal(lean.verdict, 'available-but-unverified');
    assert.equal(lean.evidence.lakeCheck, 'not-performed');
    assert.equal(lean.evidence.lakeVersion, null);
    assert.match(lean.reason, /its version was not checked: the toolchain leanprover\/lean4:v4\.31\.0 is not installed .*FVS never installs it/);
    assert.doesNotMatch(lean.reason, /lake --version failed/);
    assert.deepEqual(tools.calls().filter((line) => line.startsWith('lake')), []);
    assert.deepEqual(fs.readdirSync(elan), [], 'nothing was installed');
  });

  it('does not resolve a channel name or a path without running elan, and says so', async () => {
    for (const toolchain of ['stable', 'nightly', '/opt/lean']) {
      const project = copyFixture('pilot', { files: { 'lean-toolchain': `${toolchain}\n` } });
      const lean = item(await onArm(project), 'lean');
      assert.equal(lean.evidence.lakeCheck, 'not-performed', toolchain);
      assert.match(lean.reason, /names a channel or a path, which FVS does not resolve without running elan/, toolchain);
    }
  });

  it('records a failure of the installed toolchain\'s lake as a failure, not as not checked', async () => {
    const elan = elanHome();
    fs.writeFileSync(path.join(elan, 'toolchains', TOOLCHAIN, 'bin', 'lake'), '#!/bin/sh\necho "lake: broken install" >&2\nexit 3\n', { mode: 0o755 });
    const lean = item(await onArm(path.join(FIXTURES, 'pilot'), { elan }), 'lean');
    assert.equal(lean.evidence.lakeCheck, 'failed');
    assert.match(lean.reason, /lake --version failed in the project: lake: broken install/);
  });

  it('finds the pinned toolchain\'s lake under ELAN_HOME when PATH has no lake at all', async () => {
    const tools = recordingTools({ lake: false });
    assert.equal(fs.existsSync(path.join(tools.bin, 'lake')), false);
    const result = await onArm(path.join(FIXTURES, 'pilot'), { tools });
    const lean = item(result, 'lean');
    assert.equal(lean.verdict, 'available-but-unverified');
    assert.equal(lean.evidence.lake, null);
    assert.ok(lean.evidence.lakeBinary.endsWith(path.join('toolchains', TOOLCHAIN, 'bin', 'lake')));
    assert.equal(lean.evidence.lakeCheck, 'ok');
    assert.equal(lean.evidence.lakeVersion, 'Lake version 5.0.0-src (Lean version 4.31.0)');
    assert.equal(lean.evidence.confined, false);
    assert.doesNotMatch(lean.reason, /not on PATH/);
    assert.notEqual(stageOf(result).status, 'blocked');
    // With the toolchain not installed either, lake is missing, as before.
    const missing = item(await onArm(path.join(FIXTURES, 'pilot'), { tools, elan: elanHome(false) }), 'lean');
    assert.equal(missing.verdict, 'missing');
    assert.match(missing.reason, /lake is not on PATH/);
  });

  it('keeps the confined runner on Linux architectures other than arm64', async () => {
    const tools = recordingTools();
    const confined = [];
    const readOnly = (bin, ...rest) => { confined.push(path.basename(bin)); return { ok: true, stdout: 'Lake version 9 (Lean version 4.31.0)', output: '', skipped: null }; };
    const result = await onArm(path.join(FIXTURES, 'pilot'), { tools, host: { platform: 'linux', arch: 'riscv64' }, readOnly });
    const [rust, lean] = ['rust', 'lean'].map((id) => item(result, id));
    assert.deepEqual(confined, ['lake'], 'the lake check goes through the confined runner');
    assert.equal(lean.evidence.lakeVersion, 'Lake version 9 (Lean version 4.31.0)');
    for (const entry of [rust, lean, item(result, 'aeneas').evidence.charon]) assert.equal('confined' in (entry.evidence ?? entry), false);
    assert.equal('lakeBinary' in lean.evidence, false, 'no pinned toolchain lookup');
    assert.deepEqual(tools.calls().filter((line) => line.includes('auto-install=0')), [], 'rustc is not run unconfined from the temporary folder');
    // The same host with no lake on PATH is missing: only arm64 looks under ELAN_HOME first.
    const none = item(await onArm(path.join(FIXTURES, 'pilot'), { tools: recordingTools({ lake: false }), host: { platform: 'linux', arch: 'riscv64' }, readOnly }), 'lean');
    assert.equal(none.verdict, 'missing');
  });

  it('leaves the other hosts as they were: no confined flag on macOS or on Linux x64', async () => {
    for (const host of [{ platform: 'darwin', arch: 'arm64' }, { platform: 'linux', arch: 'x64' }]) {
      const result = await onArm(path.join(FIXTURES, 'pilot'), { host });
      for (const id of ['rust', 'lean']) assert.equal('confined' in item(result, id).evidence, false, `${id} on ${host.platform} ${host.arch}`);
      assert.equal('confined' in item(result, 'aeneas').evidence.charon, false);
    }
  });
});
