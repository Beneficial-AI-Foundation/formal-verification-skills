'use strict';

// The spec-stage check against a real Lean and Lake, on a project with no dependencies, so nothing is
// downloaded. Explicit, like the other real-Lean tests: FVS_REAL_BUILD_CHECK=1 LEAN_NUM_THREADS=2 node --test <this file>.

const { after, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'fvs-build-check.mjs');
const SCRIPT_URL = require('node:url').pathToFileURL(SCRIPT).href;
// Lean is started only when the test is asked for: a default run must not start elan, which can download a toolchain.
const SKIP = (() => {
  if (process.env.FVS_REAL_BUILD_CHECK !== '1') return 'set FVS_REAL_BUILD_CHECK=1 to run Lean';
  const version = /version (\d+)\.(\d+)/.exec(spawnSync('lean', ['--version'], { encoding: 'utf8' }).stdout ?? '');
  return version !== null && (Number(version[1]) > 4 || Number(version[2]) >= 35) ? false : 'needs Lean 4.35 or later (recall is part of Lean there)';
})();

const made = [];
after(() => { for (const folder of made) fs.rmSync(folder, { recursive: true, force: true }); });

const clean = () => { const env = { ...process.env, LEAN_NUM_THREADS: '2' }; for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]; return env; };
const run = (cwd, file, args, env = {}) => spawnSync(file, args, { cwd, encoding: 'utf8', env: { ...clean(), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', ...env } });
const git = (cwd, ...args) => { const result = run(cwd, 'git', args); assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`); return result.stdout.trim(); };
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

const LAKEFILE = (specGlobs) => `name = "fixture"\ndefaultTargets = ["Specs", "Proofs"]\n\n[[lean_lib]]\nname = "Specs"\nglobs = [${specGlobs}]\n\n[[lean_lib]]\nname = "Proofs"\nglobs = ["Proofs.+"]\n`;
const FILES = {
  'Proofs/P.lean': 'theorem foo : True := by\n  sorry\n',
  'Specs/A.lean': 'import Proofs.P\n\nrecall foo : True\n',
  'Specs/Defs/D.lean': 'def d : Nat := 1\n',
};

const LAKEFILE_LEAN = 'import Lake\nopen Lake DSL\n\npackage fixture\n\n@[default_target] lean_lib Specs where\n  globs := #[.submodules `Specs]\n\n@[default_target] lean_lib Proofs where\n  globs := #[.submodules `Proofs]\n';

function project(files = {}, globs = '"Specs.+"', dsl = false) {
  const baseMade = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-bcreal-'));
  made.push(baseMade);
  const base = fs.realpathSync(baseMade);
  const repo = path.join(base, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  write(path.join(repo, '.gitignore'), '.lake/\n');
  if (dsl) write(path.join(repo, 'lakefile.lean'), LAKEFILE_LEAN);
  else write(path.join(repo, 'lakefile.toml'), LAKEFILE(globs));
  write(path.join(repo, 'lake-manifest.json'), JSON.stringify({ version: '1.1.0', packagesDir: '.lake/packages', packages: [], name: 'fixture', lakeDir: '.lake' }));
  for (const [name, text] of Object.entries({ ...FILES, ...files })) write(path.join(repo, name), text);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'project');
  return { base, repo, commit: git(repo, 'rev-parse', 'HEAD'), receipts: path.join(base, 'receipts'), work: path.join(base, 'work') };
}

function specOnly(fx) {
  const result = run(fx.base, process.execPath, [SCRIPT, '--project-root', fx.repo, '--commit', fx.commit, '--spec-only', '--receipt-dir', fx.receipts, '--workdir', fx.work], { TMPDIR: fx.base });
  let json = null;
  try { json = JSON.parse(result.stdout); } catch { /* reported by the assertions */ }
  return { status: result.status, json, stderr: result.stderr };
}

describe('--spec-only on a real Lean project', { skip: SKIP }, () => {
  test('passes a theorem proved by sorry in Proofs that a file in Specs restates, and writes nothing to the receipt folder', () => {
    const fx = project();
    const prior = path.join(fx.receipts, `${fx.commit}.json`);
    write(prior, '{"kind":"fvs-build-check","accepted":true}\n');
    const kept = fs.readFileSync(prior);
    const result = specOnly(fx);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.json.passed, true);
    assert.deepEqual(result.json.recalled, ['foo']);
    assert.deepEqual(result.json.stubs.map((stub) => `${stub.file}:${stub.line}:${stub.column}`), ['Proofs/P.lean:1:8'], "Lean's sorry warning is at the name of the theorem");
    assert.ok(!result.json.build.argv.includes('--wfail'));
    assert.deepEqual(fs.readdirSync(fx.receipts), [`${fx.commit}.json`], 'nothing was added');
    assert.deepEqual(fs.readFileSync(prior), kept, 'and the receipt that was there is as it was');
    assert.deepEqual(fs.readdirSync(fx.work), []);
  });

  test('fails a warning that is not a sorry, next to a valid stub', () => {
    const result = specOnly(project({ 'Proofs/P.lean': 'theorem foo : True := by\n  sorry\n\ntheorem bar (x : Nat) : True := trivial\n' }));
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(result.json.problems.map((problem) => problem.kind), ['lean-warning']);
    assert.match(result.json.problems[0].detail, /^warning: .*\bx\b/, 'Lean says which variable (the wording differs between versions)');
    assert.equal(result.json.problems[0].file, 'Proofs/P.lean');
    assert.equal(result.json.problems[0].line, 4);
  });

  test('fails a sorry in a statement, in a def and in a theorem no spec file restates', () => {
    for (const [proof, kind] of [
      ['theorem foo : (sorry : True) := by\n  trivial\n', 'sorry-in-statement'],
      ['def helper : Nat := sorry\n\ntheorem foo : True := by\n  sorry\n', 'sorry-outside-theorem'],
      ['theorem foo : True := by\n  sorry\n\ntheorem other : True := by\n  sorry\n', 'sorry-not-recalled'],
    ]) {
      const result = specOnly(project({ 'Proofs/P.lean': proof }));
      assert.equal(result.status, 1, result.stderr);
      assert.ok(result.json.problems.some((problem) => problem.kind === kind), JSON.stringify(result.json.problems));
    }
  });

  test('fails a sorry inside a let of the result type of a theorem, which Lean reports at the name of the theorem like the sorry of a stub', () => {
    const fx = project({ 'Proofs/P.lean': 'theorem foo : let x : Nat := sorry; True := by\n  trivial\n', 'Specs/A.lean': 'import Proofs.P\n' });
    const built = run(fx.repo, 'lake', ['build']);
    assert.equal(built.status, 0, built.stdout + built.stderr);
    assert.match(built.stdout + built.stderr, /warning: Proofs\/P\.lean:1:8: declaration uses [`']sorry[`']/, 'Lean gives no sign that the sorry is in the statement: only the text of the commit does');
    const result = specOnly(fx);
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(result.json.problems.map((problem) => [problem.kind, problem.file, problem.line]), [['sorry-in-statement', 'Proofs/P.lean', 1]]);
    assert.ok(!Object.hasOwn(result.json, 'lake') || result.json.build === undefined, 'no build was run for it');
  });

  test('fails a sorry inside a tactic block in the result type of a theorem, a header that Lean accepts and that has a := of its own', () => {
    const fx = project({ 'Proofs/P.lean': 'theorem foo : by obtain h := (sorry : True); exact True := by\n  trivial\n', 'Specs/A.lean': 'import Proofs.P\n' });
    const built = run(fx.repo, 'lake', ['build']);
    assert.equal(built.status, 0, 'Lean accepts the header: ' + built.stdout + built.stderr);
    const result = specOnly(fx);
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(result.json.problems.map((problem) => problem.kind), ['sorry-in-statement']);
  });

  test('a recall resolves to one theorem by its full name, in a namespace and through open, and a theorem of the same last name elsewhere is not restated', () => {
    const body = (inB) => 'namespace A\ntheorem foo : True := by\n  sorry\nend A\n\nnamespace B\ntheorem foo : True := ' + (inB ? 'by\n  sorry\n' : 'trivial\n') + 'end B\n';
    for (const spec of ['import Proofs.P\n\nnamespace A\nrecall foo : True\nend A\n', 'import Proofs.P\n\nopen A\nrecall foo : True\n', 'import Proofs.P\n\nrecall A.foo : True\n']) {
      const passed = specOnly(project({ 'Proofs/P.lean': body(false), 'Specs/A.lean': spec }));
      assert.equal(passed.status, 0, spec + passed.stderr);
      assert.deepEqual(passed.json.stubs.map((stub) => [stub.name, stub.file, stub.line, stub.column]), [['A.foo', 'Proofs/P.lean', 2, 8]], spec);
      const rejected = specOnly(project({ 'Proofs/P.lean': body(true), 'Specs/A.lean': spec }));
      assert.equal(rejected.status, 1, spec);
      assert.deepEqual(rejected.json.problems.map((problem) => [problem.kind, problem.line]), [['sorry-not-recalled', 8]], spec);
    }
  });

  test('reads the column of a theorem after a docstring on its line, in characters, as Lean reports it', () => {
    const documented = '/-- A docstring with a wide character \u{1F600}. -/ theorem foo : True := by\n  sorry\n';
    const result = specOnly(project({ 'Proofs/P.lean': documented }));
    assert.equal(result.status, 0, result.stderr + JSON.stringify(result.json.problems));
    assert.deepEqual(result.json.stubs.map((stub) => [stub.line, stub.column]), [[1, [...'/-- A docstring with a wide character \u{1F600}. -/ theorem '].length]]);
  });

  test('fails a Specs/Defs module that no lean_lib glob reaches', () => {
    const result = specOnly(project({}, '"Specs.A"'));
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(result.json.problems.map((problem) => [problem.kind, problem.file]), [['not-covered-by-lean-lib', 'Specs/Defs/D.lean']]);
  });

  test('fails an error that Lean prints, and a recall that does not match its theorem', () => {
    const mismatched = specOnly(project({ 'Specs/A.lean': 'import Proofs.P\n\nrecall foo : False\n' }));
    assert.equal(mismatched.status, 1, mismatched.stderr);
    assert.ok(mismatched.json.problems.some((problem) => problem.kind === 'lean-error' || problem.kind === 'build-failed'), JSON.stringify(mismatched.json.problems));
  });

  test('does not take a theorem for the one a recall restates when Lean resolves the recall to an imported constant of the same last name', () => {
    // "open A hiding trivial" leaves out A.trivial, so the recall names Lean's own trivial; the text alone cannot tell.
    const files = { 'Proofs/P.lean': 'namespace A\ntheorem trivial : True := by\n  sorry\nend A\n', 'Specs/A.lean': 'import Proofs.P\n\nopen A hiding trivial\nrecall trivial : True\n' };
    const result = specOnly(project(files));
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.json.problems.some((problem) => problem.kind === 'recall-not-confirmed' && problem.file === 'Proofs/P.lean'), JSON.stringify(result.json.problems));
    assert.deepEqual(result.json.stubs, []);
    // The same theorem is accepted when the recall does resolve to it.
    const resolved = specOnly(project({ ...files, 'Specs/A.lean': 'import Proofs.P\n\nrecall A.trivial : True\n' }));
    assert.equal(resolved.status, 0, resolved.stderr + JSON.stringify(resolved.json.problems));
    assert.deepEqual(resolved.json.stubs.map((stub) => stub.name), ['A.trivial']);
  });

  test('fails a sorry in the type of a theorem whose quoted name contains := and a sorry', () => {
    const quoted = 'theorem foo : ∀ «a := b» : Nat, (sorry : Nat) = «a := b» := by\n  intro x\n  sorry\n';
    const result = specOnly(project({ 'Proofs/P.lean': quoted, 'Specs/A.lean': 'import Proofs.P\n\nrecall foo : ∀ «a := b» : Nat, (sorry : Nat) = «a := b»\n' }));
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.json.problems.some((problem) => problem.kind === 'sorry-in-statement' && problem.file === 'Proofs/P.lean'), JSON.stringify(result.json.problems));
    assert.deepEqual(result.json.stubs, []);
  });

  test('says from Lean whether the type of a theorem rests on sorry: in the type, in a proof inside it, under a quoted name, and not in its own proof', async () => {
    const { STATEMENT_SOURCE } = await import(SCRIPT_URL);
    const proofs = ['theorem ok : True := by\n  sorry', 'theorem direct : (sorry : Nat) = 0 := by\n  sorry',
      'theorem viaProof (h : (by sorry : (1 : Nat) = 1) = (by sorry : (1 : Nat) = 1)) : True := by\n  trivial',
      'theorem «a := b» : ∀ «c := d» : Nat, (sorry : Nat) = «c := d» := by\n  sorry', 'theorem clean : (∀ x : Nat, x = x) := by\n  intro x\n  rfl', ''].join('\n');
    const fx = project({ 'Proofs/P.lean': proofs, 'Specs/A.lean': 'import Proofs.P\n' });
    const env = { ...clean(), TMPDIR: fx.base };
    const built = spawnSync('lake', ['build', '--no-ansi'], { cwd: fx.repo, encoding: 'utf8', env });
    assert.equal(built.status, 0, built.stdout + built.stderr);
    write(path.join(fx.base, 'Statement.lean'), STATEMENT_SOURCE);
    write(path.join(fx.base, 'args.json'), JSON.stringify({ modules: ['Proofs.P'], names: ['ok', 'direct', 'viaProof', '«a := b»', 'clean', 'missing'] }));
    const answered = spawnSync('lake', ['env', 'lean', '--run', path.join(fx.base, 'Statement.lean'), path.join(fx.base, 'args.json')], { cwd: fx.repo, encoding: 'utf8', env });
    assert.equal(answered.status, 0, answered.stderr);
    assert.deepEqual(answered.stdout.trim().split('\n').map((line) => JSON.parse(line)).map((answer) => [answer.n, answer.sorry]),
      [['ok', false], ['direct', true], ['viaProof', true], ['«a := b»', true], ['clean', false], ['missing', null]]);
  });

  test('does not take a theorem for the one a recall restates when Lean resolves the recall to a constant of the same name and position in another module', () => {
    // Lean names the private theorem of Proofs/P.lean apart; the recall resolves to the def of Proofs/Q.lean, which stands at the same line and column.
    const result = specOnly(project({ 'Proofs/P.lean': 'private theorem foo : True := by\n  sorry\n', 'Proofs/Q.lean': '            def foo : True := trivial\n', 'Specs/A.lean': 'import Proofs.Q\n\nrecall foo : True\n' }));
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.json.problems.some((problem) => problem.kind === 'recall-not-confirmed'), JSON.stringify(result.json.problems));
    assert.deepEqual(result.json.stubs, []);
  });

  test('binds a file to the module Lake builds from it when two source folders give modules whose names end alike', () => {
    const lakefile = 'name = "fixture"\ndefaultTargets = ["Specs", "Proofs", "L1", "L2"]\n\n[[lean_lib]]\nname = "Specs"\nglobs = ["Specs.+"]\n\n[[lean_lib]]\nname = "Proofs"\nglobs = ["Proofs.+"]\n\n[[lean_lib]]\nname = "L1"\nsrcDir = "x/sub"\nroots = ["Foo"]\n\n[[lean_lib]]\nname = "L2"\nsrcDir = "y"\nroots = ["sub.Foo"]\n';
    // x/sub/Foo.lean is the module Foo and y/sub/Foo.lean is the module sub.Foo: the path of the first ends with the name of the second.
    const files = (specImport, xFile) => ({ 'lakefile.toml': lakefile, 'Proofs/P.lean': 'def p := 1\n', 'x/sub/Foo.lean': xFile, 'y/sub/Foo.lean': '          opaque a : True\n', 'Specs/A.lean': 'import Proofs.P\nimport ' + specImport + '\n\nrecall a : True\n' });
    // A recall that Lean resolves to the def of sub.Foo, at the same line and column as the private theorem of Foo whose sorry the text credits to it.
    const wrong = specOnly(project(files('sub.Foo', 'private theorem a : True := by\n  sorry\n')));
    assert.equal(wrong.status, 1, wrong.stderr);
    assert.ok(wrong.json.problems.some((problem) => problem.kind === 'recall-not-confirmed' && problem.file === 'x/sub/Foo.lean'), JSON.stringify(wrong.json.problems));
    assert.deepEqual(wrong.json.stubs, []);
    // The same layout passes when the recall resolves to the theorem of the module Foo itself.
    const right = specOnly(project(files('Foo', 'theorem a : True := by\n  sorry\n')));
    assert.equal(right.status, 0, right.stderr + JSON.stringify(right.json.problems));
    assert.deepEqual(right.json.stubs.map((stub) => [stub.name, stub.file]), [['a', 'x/sub/Foo.lean']]);
  });

  test('with a lakefile.lean the modules the preflight leaves to build are the project\'s own because Lake places their sources inside the project', () => {
    const fx = project({}, '', true);
    assert.ok(fs.existsSync(path.join(fx.repo, 'lakefile.lean')) && !fs.existsSync(path.join(fx.repo, 'lakefile.toml')));
    const result = specOnly(fx);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.json.passed, true, JSON.stringify(result.json.problems));
    assert.deepEqual(result.json.recalled, ['foo']);
  });
});
