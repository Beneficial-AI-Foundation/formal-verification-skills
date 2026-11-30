'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const RUNNER = path.resolve(__dirname, '..', 'scripts', 'run-tests.cjs');

// Runs the real test runner on one throwaway test file, with a private temporary directory so that the
// result does not depend on what else is in the machine's own one.
function runGuard(t, testSource, env = {}) {
  const work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'fvs-leak-guard-test-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const privateTmp = path.join(work, 'tmp');
  fs.mkdirSync(privateTmp);
  const file = path.join(work, 'probe.test.cjs');
  fs.writeFileSync(file, testSource);
  const base = { ...process.env, TMPDIR: privateTmp };
  // NODE_TEST_CONTEXT would make the inner node --test think it runs inside this file.
  for (const key of ['FVS_REAL_CHECKER', 'FVS_CHECKER_MUTATIONS', 'FVS_TEST_EVIDENCE_ROOT', 'FVS_TEST_RETAINED_MANIFEST', 'NODE_TEST_CONTEXT']) delete base[key];
  const run = spawnSync(process.execPath, [RUNNER, file], { encoding: 'utf8', env: { ...base, ...(typeof env === 'function' ? env(privateTmp) : env) } });
  return { run, privateTmp, output: run.stdout + run.stderr };
}

const leaving = (prefix, body = `fs.mkdirSync(path.join(os.tmpdir(), '${prefix}simulated'))`) => `
const { test } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
test('leaves a folder', () => { ${body}; });
`;

describe('test runner leak guard', () => {
  it('passes when the tests leave nothing behind', (t) => {
    const { run, output, privateTmp } = runGuard(t, "require('node:test').test('clean', () => {});\n");
    assert.equal(run.status, 0, output);
    assert.doesNotMatch(output, /temporary folder/);
    assert.deepEqual(fs.readdirSync(privateTmp), [], 'the runner removes its own working folder');
  });

  it('reports a new fvs- folder by name and fails', (t) => {
    const { run, output } = runGuard(t, leaving('fvs-leaked-'));
    assert.notEqual(run.status, 0, output);
    assert.match(run.stderr, /Tests left 1 temporary folder\(s\)/);
    assert.match(run.stderr, /fvs-leaked-simulated/);
  });

  it('ignores folders that are not named fvs-', (t) => {
    const { run, output } = runGuard(t, leaving('other-'));
    assert.equal(run.status, 0, output);
  });

  it('keeps the real-checker evidence folder only when its switch is set', (t) => {
    const source = leaving('fvs-checker-real-');
    assert.equal(runGuard(t, source, { FVS_REAL_CHECKER: '1' }).run.status, 0);
    const unset = runGuard(t, source);
    assert.notEqual(unset.run.status, 0, unset.output);
    assert.match(unset.run.stderr, /fvs-checker-real-simulated/);
  });

  it('does not let the retention switch hide an unrelated leak', (t) => {
    const { run } = runGuard(t, leaving('fvs-leaked-'), { FVS_REAL_CHECKER: '1', FVS_CHECKER_MUTATIONS: '1' });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, /fvs-leaked-simulated/);
  });

  it('keeps the folder holding FVS_TEST_EVIDENCE_ROOT, also through a link, and nothing else', (t) => {
    const work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'fvs-leak-guard-test-'));
    t.after(() => fs.rmSync(work, { recursive: true, force: true }));
    const privateTmp = path.join(work, 'tmp');
    fs.mkdirSync(privateTmp);
    const linkedTmp = path.join(work, 'linked-tmp');
    fs.symlinkSync(privateTmp, linkedTmp);
    const file = path.join(work, 'probe.test.cjs');
    fs.writeFileSync(file, leaving('fvs-evidence-', 'fs.mkdirSync(path.join(os.tmpdir(), "fvs-evidence-root", "kept"), { recursive: true })'));
    const env = { ...process.env, TMPDIR: linkedTmp, FVS_TEST_EVIDENCE_ROOT: path.join(privateTmp, 'fvs-evidence-root') };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, [RUNNER, file], { encoding: 'utf8', env });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const other = runGuard(t, leaving('fvs-leaked-'), { FVS_TEST_EVIDENCE_ROOT: path.join(privateTmp, 'fvs-evidence-root') });
    assert.notEqual(other.run.status, 0, other.output);
  });

  describe('with the evidence root set to the temporary directory', () => {
    const evidenceIsTmp = (privateTmp) => ({ FVS_TEST_EVIDENCE_ROOT: privateTmp });
    const registry = path.resolve(__dirname, 'helpers', 'temp-registry.cjs');
    const producing = (prefix) => `require('node:test').test('keeps evidence', () => { require(${JSON.stringify(registry)}).evidenceDirectory('${prefix}'); });\n`;

    it('lets through a folder that a test registered as evidence', (t) => {
      const kept = runGuard(t, producing('fvs-model-external-'), evidenceIsTmp);
      assert.equal(kept.run.status, 0, kept.output);
      assert.ok(fs.readdirSync(kept.privateTmp).some((name) => name.startsWith('fvs-model-external-')), 'the evidence folder is kept');
    });

    it('fails on an unregistered folder with an evidence name', (t) => {
      const leaked = runGuard(t, leaving('fvs-model-external-'), evidenceIsTmp);
      assert.notEqual(leaked.run.status, 0, leaked.output);
      assert.match(leaked.run.stderr, /fvs-model-external-simulated/);
    });

    it('reports only the unregistered folder when both exist', (t) => {
      const both = runGuard(t, `${producing('fvs-model-external-')}${leaving('fvs-model-external-')}`, evidenceIsTmp);
      assert.notEqual(both.run.status, 0, both.output);
      assert.match(both.run.stderr, /Tests left 1 temporary folder/);
      assert.match(both.run.stderr, /fvs-model-external-simulated/);
    });
  });

  it('keeps tracking ordinary folders when the evidence root is the temporary directory', (t) => {
    const work = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'fvs-leak-guard-test-'));
    t.after(() => fs.rmSync(work, { recursive: true, force: true }));
    const registry = path.resolve(__dirname, 'helpers', 'temp-registry.cjs');
    const script = `const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
      const { track, cleanup } = require(${JSON.stringify(registry)});
      const directory = track(fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-ordinary-')));
      cleanup();
      process.stdout.write(String(fs.existsSync(directory)));`;
    const run = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env: { ...process.env, TMPDIR: work, FVS_TEST_EVIDENCE_ROOT: work } });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, 'false');
  });

  it('still reports a leak when the tests fail', (t) => {
    const failing = leaving('fvs-leaked-', "fs.mkdirSync(path.join(os.tmpdir(), 'fvs-leaked-simulated')); throw new Error('fails')");
    const { run, output } = runGuard(t, failing);
    assert.notEqual(run.status, 0);
    assert.match(output, /fail 1/, 'the probe test itself failed');
    assert.match(run.stderr, /fvs-leaked-simulated/);
  });
});
