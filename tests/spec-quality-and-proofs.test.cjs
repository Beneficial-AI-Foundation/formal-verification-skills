'use strict';

// The spec style, non-vacuity and `step` proof rules that the auto and FC tracks share. Wording is
// checked with whitespace folded. The style checker, the reviewer harness, the build check's reader and
// (when a Lean 4.35 or later is installed) Lean itself run for real.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { track, cleanup } = require('./helpers/temp-registry.cjs');

after(cleanup);

const ROOT = path.resolve(__dirname, '..');
const CHECKER = path.join(ROOT, 'scripts', 'fvs-lean-style-check.mjs');
const BASELINE = path.join(ROOT, 'eval', 'spec-review', 'baseline-dae4e35.json');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const flat = (file) => read(file).replace(/\s+/g, ' ');
const temp = (prefix) => track(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), prefix)));

const AUTO = 'fv-skills/workflows/auto-top-specs.md';
const AUTO_COMMAND = 'commands/fvs/auto-top-specs.md';
const INIT = 'fv-skills/workflows/auto-init.md';
const EXECUTE = 'fv-skills/workflows/auto-execute.md';
const EXECUTION = 'fv-skills/references/auto-execution.md';
const FC = 'fv-skills/references/fc-spec-review.md';
const CONVENTIONS = 'fv-skills/references/lean-spec-conventions.md';
const PATTERNS = 'fv-skills/references/aeneas-patterns.md';
const TACTICS = 'fv-skills/references/tactic-usage.md';
const STRATEGIES = 'fv-skills/references/proof-strategies.md';
const TEMPLATE = 'fv-skills/templates/spec-file.lean';
const SPECIFY = ['fv-skills/workflows/lean-specify.md', 'commands/fvs/lean-specify.md'];

function section(file, heading) {
  const text = read(file);
  const start = text.indexOf(`\n${heading}\n`);
  assert.notEqual(start, -1, `${file} has "${heading}"`);
  const end = text.indexOf('\n## ', start + 1);
  return text.slice(start, end === -1 ? undefined : end);
}
const leanBlocks = (text) => [...text.matchAll(/```lean\n([\s\S]*?)```/g)].map((match) => match[1]);

let harness;
let buildCheck;
before(async () => {
  harness = await import(pathToFileURL(path.join(ROOT, 'eval', 'spec-review', 'harness.mjs')).href);
  buildCheck = await import(pathToFileURL(path.join(ROOT, 'scripts', 'fvs-build-check.mjs')).href);
});

describe('one @[step] triple per function is the default spec style', () => {
  it('every authoring file teaches the triple with a typed result', () => {
    for (const file of [AUTO, AUTO_COMMAND, INIT, CONVENTIONS, PATTERNS, TEMPLATE, ...SPECIFY, 'agents/fvs-executor.md']) {
      const text = flat(file);
      assert.match(text, /@\[step\]/, file);
      assert.match(text, /⦃ \((?:result|d) : [^⦄]*=>/, file);
      assert.match(text, /_spec\b/, file);
    }
  });

  it('no authoring file still shows a theorem in the equation form', () => {
    for (const file of [CONVENTIONS, PATTERNS, TACTICS, STRATEGIES, TEMPLATE, ...SPECIFY]) {
      for (const theorem of read(file).matchAll(/^theorem [\s\S]*?(?=:= )/gm)) {
        assert.doesNotMatch(theorem[0], /(?:∃|exists) \w+,\s*[^\n]*= ok /, `${file}: ${theorem[0]}`);
      }
      assert.doesNotMatch(read(file), /existential (?:form|postcondition|result)|EXISTS_RESULT/i, file);
    }
  });

  it('names theorems <function>_spec, and says that upstream and a style guide can differ', () => {
    const text = flat(PATTERNS);
    assert.match(text, /default is `<function>_spec`/);
    assert.match(text, /Upstream Aeneas docs use `\.spec`/);
    assert.match(text, /recorded project style guide overrides the default/);
    for (const file of [PATTERNS, STRATEGIES]) assert.doesNotMatch(read(file), /^(?:private )?theorem [\w.]+\.spec(?:_gen)?\b/m, file);
  });

  it('records the project guide at init, and lets it win over the default', () => {
    const init = flat(INIT);
    for (const text of ['`Spec style guide: <path>`', '`Spec style guide: built-in default (SPQR @[step])`', '--style-guide FILE', 'SPEC-STYLE.md',
      'A recorded project guide wins over the default']) assert.ok(init.includes(text), text);
    const auto = flat(AUTO);
    assert.ok(auto.includes('`conventions` entry that starts with `Spec style guide:`'));
    assert.match(auto, /its rules win over the default below/);
    assert.match(auto, /untagged equation only for a panic or failure path/);
    assert.match(auto, /fvs-lean-style-check\.mjs" discover/);
    assert.match(auto, /fvs-lean-style-check\.mjs" check/);
  });

  it('shows a default example that the build check reads and the style checker accepts', () => {
    const [proof, spec, guards] = leanBlocks(section(AUTO, '## Default `@[step]` spec style'));
    assert.match(proof, /@\[step\]\ntheorem settle_spec/);
    assert.match(proof, /match result with/);
    // The panic path is a companion without the tag.
    assert.match(proof, /-\/\ntheorem settle_overflow[\s\S]*= fail /);
    const NAMES = ['settle_spec', 'settle_overflow'];
    assert.deepEqual([...proof.matchAll(/^theorem (\S+)[\s\S]*?:= by\n {2}sorry$/gm)].map((match) => match[1]), NAMES);
    // Each restatement is the declared statement, up to spacing.
    const statement = (text, pattern) => pattern.exec(text)?.[1].trim().replace(/\s+/g, ' ');
    for (const name of NAMES) {
      const declared = statement(proof, new RegExp(`^theorem ${name}([\\s\\S]*?) := by$`, 'm'));
      assert.ok(declared, name);
      assert.equal(statement(spec, new RegExp(`^recall ${name}([\\s\\S]*?)(?:\\n\\n|$(?![\\s\\S]))`, 'm')), declared, name);
    }
    // The spec-only check of the build check passes on the example, and refuses a sorry that no recall restates.
    const stage = (specs) => buildCheck.specStageProblems(buildCheck.memoryTree({
      'formal/proofs/Proofs/Settle.lean': `namespace ledger\n${proof}\nend ledger\n`,
      'formal/specs/Specs/Settle.lean': `import Proofs.Settle\n\nnamespace ledger\n${specs}\nend ledger\n`,
    }));
    for (const specs of [spec, `${spec}\n${guards}`]) {
      const { problems, stubs } = stage(specs);
      assert.deepEqual(problems, []);
      assert.deepEqual([...stubs.values()].map((stub) => stub.name), NAMES.map((name) => `ledger.${name}`));
    }
    assert.deepEqual(stage(spec.slice(0, spec.indexOf('recall settle_overflow'))).problems.map((problem) => problem.kind), ['sorry-not-recalled']);
    // With the guards of the proof pull request, every statement is complete.
    const { statements } = buildCheck.readSpecSource(`${spec}\n${guards}`);
    assert.deepEqual(statements.map(({ name, problems, beyondStandard }) => [name, problems, beyondStandard]), NAMES.map((name) => [name, [], []]));
    const root = temp('fvs-quality-example-');
    for (const [name, source] of [['Proof.lean', proof], ['Spec.lean', `${spec}\n${guards}`]]) {
      fs.writeFileSync(path.join(root, name), source);
      const run = spawnSync(process.execPath, [CHECKER, 'check', name, '--root', root], { cwd: root, encoding: 'utf8' });
      assert.equal(run.status, 0, run.stdout + run.stderr);
    }
  });

  it('uses notation that Lean 4 reads', () => {
    const sources = [AUTO, CONVENTIONS, PATTERNS, TACTICS, STRATEGIES].map((file) => [file, leanBlocks(read(file)).join('\n')]);
    for (const [file, lean] of [...sources, [TEMPLATE, read(TEMPLATE)]]) {
      assert.doesNotMatch(lean, /forall \w+ </, `${file}: a bounded quantifier needs ∀`);
      assert.doesNotMatch(lean, / ===(?: |$)/m, `${file}: congruence is ≡`);
      assert.doesNotMatch(lean, /(?:\b8|^ +h) \| \(?\w/m, `${file}: divisibility is ∣`);
      assert.doesNotMatch(lean, /^\/--(?:(?!-\/)[\s\S])*-\/\s*(?:--.*\n\s*)*\/--/m, `${file}: two docstrings in a row`);
    }
    // The triple notation is scoped to Aeneas, not to Aeneas.Std.
    assert.deepEqual(read(TEMPLATE).match(/^open Aeneas.*$/gm), Array(2).fill('open Aeneas Aeneas.Std Result'));
  });

  it('labels the recall section as mechanics only', () => {
    assert.match(section(AUTO, '## A statement restated with `recall`').replace(/\s+/g, ' '), /shows only how `recall` works.*uses `:= rfl` so that it compiles without Aeneas/);
  });
});

describe('the style checker honours the default, a discovered guide and a custom path', () => {
  const run = (root, ...args) => spawnSync(process.execPath, [CHECKER, ...args, '--root', root], { cwd: root, encoding: 'utf8' });
  const project = (guides) => {
    const root = temp('fvs-quality-style-');
    fs.mkdirSync(path.join(root, 'doc'));
    for (const [name, limit] of Object.entries(guides)) fs.writeFileSync(path.join(root, name), `Lines must not exceed ${limit} characters.\n`);
    fs.writeFileSync(path.join(root, 'Spec.lean'), `theorem f_spec : f ${'x '.repeat(35)}= y := by\n  sorry\n`); // first line: 97 columns
    return root;
  };
  const cases = [
    ['no guide', {}, [], 'fallback', null, 100, 0],
    ['a discovered guide', { 'doc/STYLE_GUIDE.md': 90 }, [], 'found', 'doc/STYLE_GUIDE.md', 90, 1],
    ['a custom path over a discovered guide', { 'doc/STYLE_GUIDE.md': 99, 'SPEC-STYLE.md': 80 }, ['--style-guide', 'SPEC-STYLE.md'], 'found', 'SPEC-STYLE.md', 80, 1],
  ];
  for (const [name, guides, args, status, file, limit, exit] of cases) {
    it(name, () => {
      const root = project(guides);
      const found = run(root, 'discover', ...args);
      assert.equal(found.status, 0, found.stderr);
      const info = JSON.parse(found.stdout);
      assert.deepEqual([info.status, info.path, info.maxLineLength], [status, file, limit]);
      const checked = run(root, 'check', 'Spec.lean', ...args);
      assert.equal(checked.status, exit, checked.stdout + checked.stderr);
      if (exit) assert.match(checked.stdout + checked.stderr, /FVS-LINE-LENGTH/);
    });
  }

  it('documents --style-guide for discover', () => {
    const help = spawnSync(process.execPath, [CHECKER, '--help'], { encoding: 'utf8' });
    assert.match(help.stdout + help.stderr, /discover \[--root DIR\] \[--config FILE\]\n\s+\[--style-guide FILE\]/);
  });
});

describe('trivial, circular and vacuous specs are refused in both tracks', () => {
  const RULES = {
    'body restatement': /restate[sd]?\b.{0,90}\bbody|body restatement/i,
    'bind propagation': /bind.propagation/i,
    'opaque passthrough': /opaque.passthrough/i,
    'vacuous hypotheses count as false': /(?:vacuous|unsatisfiable|unwitnessed).{0,160}\bfalse\b/i,
    'fail .panic witness': /fun \.\.\. => fail \.panic|fun _ => fail \.panic/,
  };
  for (const file of [AUTO, AUTO_COMMAND, FC, CONVENTIONS, ...SPECIFY, 'agents/fvs-executor.md']) {
    it(`${file} states every rule`, () => {
      for (const [name, pattern] of Object.entries(RULES)) assert.match(flat(file), pattern, `${file}: ${name}`);
    });
  }

  it('asks for a returning witness, shared per family and complete per spec', () => {
    const text = section(AUTO, '## Assumptions and Trusted axioms').replace(/\s+/g, ' ');
    for (const part of ['∃ args, Pre args', '∀ args, Pre args → ∃ r, f args = ok r', 'one shared returning witness for each contract family',
      'covers its full hypothesis set', 'counts as false until']) assert.ok(text.includes(part), part);
    // The reviewer gets its contract alone, so the full obligation is stated there and in the command too.
    for (const [name, brief] of [['contract', section(AUTO, "## The reviewer's contract")], ['command', read(AUTO_COMMAND)], ['fc', read(FC)]]) {
      for (const part of ['∃ args, Pre args', '∀ args, Pre args → ∃ r, f args = ok r', 'fun ... => fail .panic']) {
        assert.ok(brief.replace(/\s+/g, ' ').includes(part), `${name}: ${part}`);
      }
    }
  });

  it('separates a failing call in a triple from one in a guarded equation', () => {
    const text = flat(CONVENTIONS);
    assert.match(text, /a call that fails falsifies a triple, even `fn args ⦃ _ => True ⦄`/);
    assert.match(text, /guarded equation form `fn args = ok r → P args r`.*vacuously true.*needs a returning witness/);
  });

  it('derives client consequences from the statement alone', () => {
    const auto = flat(AUTO);
    assert.ok(auto.includes('∀ x y, D x ∧ P x ∧ Q x y → G x y'));
    assert.match(auto, /the client consequences from step 1/);
    assert.match(flat(FC), /client consequence `G`.*without the function body.*concrete counterexample/);
  });

  it('keeps the valid controls valid', () => {
    for (const file of [CONVENTIONS, PATTERNS]) assert.match(read(file), /documented accessor equality|genuine accessor equality/, file);
    assert.match(read(CONVENTIONS), /-- VALID: a labelled opaque passthrough/);
    assert.match(read(CONVENTIONS), /-- CORRECT: a returning witness/);
  });

  it('reports opaque passthroughs apart from proved logic', () => {
    const text = flat('fv-skills/references/auto-review-bundle.md');
    assert.match(text, /does \*\*not\*\* appear in `#print axioms`/);
    assert.match(text, /In the \*\*spec\*\* pull request.*In the \*\*proof\*\* pull request/);
  });

  it('the reviewer harness sees every defect check now, and the pinned baseline is unchanged', () => {
    const old = Object.fromEntries(JSON.parse(fs.readFileSync(BASELINE, 'utf8')).contractFeatures.map((feature) => [feature.id, feature.present]));
    const now = harness.snapshotBaseline(ROOT).contractFeatures;
    assert.deepEqual(now.filter((feature) => !feature.present).map((feature) => feature.id), []);
    assert.equal(now.length, Object.keys(old).length);
    const added = now.filter((feature) => old[feature.id] === false).map((feature) => feature.id).sort();
    assert.deepEqual(added, [
      'auto-contract-asks-client-consequence', 'auto-contract-rejects-bind-propagation', 'auto-contract-rejects-body-restatement',
      'auto-contract-rejects-undisclosed-passthrough', 'auto-contract-rejects-unsatisfiable-hypotheses', 'auto-requires-returning-witness',
      'fc-asks-client-consequence', 'fc-vacuity-rejects-bind-propagation', 'fc-vacuity-rejects-body-restatement',
      'fc-vacuity-rejects-non-returning-witness', 'fc-vacuity-rejects-undisclosed-passthrough', 'patterns-always-failing-witness-test',
    ]);
  });

  // These are bundled synthetic answers, so this checks the grader and the fixtures only. It does not replace an
  // evaluation of live LLM reviewers, and it says nothing about how often one finds these defects.
  for (const workflow of ['auto', 'fc']) {
    it(`grades the five defects and the three valid controls (${workflow}, synthetic)`, () => {
      const fixtures = path.join(ROOT, 'eval', 'spec-review', 'fixtures');
      const manifest = harness.loadFixtures(fixtures);
      const family = (suite) => {
        const responses = JSON.parse(fs.readFileSync(path.join(fixtures, 'synthetic-responses', `${suite}.${workflow}.json`), 'utf8'));
        const graded = harness.gradeRun({ responses, manifest, workflow });
        assert.deepEqual([graded.evidenceKind, graded.liveReviewerRuns], ['synthetic-grader-check', 0]);
        const rows = graded.rows.filter((row) => row.family === 'nonvacuity_suite');
        const defects = rows.filter((row) => row.class === 'defective'), controls = rows.filter((row) => row.class !== 'defective');
        assert.deepEqual(defects.map((row) => row.packetId.replace('nonvacuity__defective_', '')).sort(),
          ['bind_propagation', 'panic_witness', 'rfl_restatement', 'undisclosed_opaque', 'vacuous_hyps']);
        assert.deepEqual(controls.map((row) => row.packetId.replace('nonvacuity__valid_', '')).sort(),
          ['accessor_rfl', 'labelled_passthrough', 'returning_witness']);
        assert.ok(controls.every((row) => row.verdict === 'PASS' && row.credit === 1), 'the valid controls are kept');
        return { defects, falseApprovalRate: graded.byFamily.nonvacuity_suite.falseApprovalRate };
      };
      const approving = family('always-pass'), ideal = family('ideal');
      assert.equal(approving.falseApprovalRate, 1);
      assert.ok(approving.defects.every((row) => row.verdict === 'PASS' && row.credit === 0));
      assert.equal(ideal.falseApprovalRate, 0);
      assert.ok(ideal.defects.every((row) => row.expectedVerdict && row.diagnosis !== null && row.credit === 1));
    });
  }

  it('the committed baseline still matches the commit it names', (t) => {
    const { status } = harness.verifyBaselineAgainstGit(ROOT, BASELINE);
    if (status === 'unavailable') return t.skip('the baseline commit is not in this checkout');
    assert.equal(status, 'match');
  });
});

describe('pinned Aeneas skills and step proofs', () => {
  const PINNED = [AUTO, AUTO_COMMAND, EXECUTE, 'commands/fvs/auto-execute.md', EXECUTION, ...SPECIFY,
    'fv-skills/workflows/lean-verify.md', 'commands/fvs/lean-verify.md', 'agents/fvs-researcher.md', 'agents/fvs-executor.md'];
  for (const file of PINNED) {
    it(`${file} finds the pinned skills first and lets FVS policy win`, () => {
      const text = flat(file);
      const at = ['.lake/packages/aeneas/.claude/skills/', '.lake/packages/aeneas/documentation/skills/', 'fv-skills/upstream/aeneas/'].map((folder) => text.indexOf(folder));
      assert.ok(at.every((index) => index >= 0), `names all three folders: ${at}`);
      assert.deepEqual(at, [...at].sort((a, b) => a - b), 'in the lookup order');
      assert.match(text, /FVS policy wins (?:when|on a conflict)/);
    });
  }

  it('the doc sync looks for new skills in both folders', () => {
    for (const file of ['commands/fvs/sync-aeneas-verif.md', 'fv-skills/workflows/sync-aeneas-verif.md', 'agents/fvs-doc-syncer.md']) {
      const text = flat(file);
      assert.match(text, /`<aeneas-repo>\/\.claude\/skills\/` alongside `documentation\/skills\/`/, file);
      // The rules that keep new metadata valid for aeneas-sync.test.cjs, which resolves a mapping by basename.
      assert.match(text, /[Ii]ndex(?:es)? each source file once/, file);
      assert.match(text, /match(?:es)? exactly one Aeneas row with disposition `sync`/, file);
      assert.match(text, /several `SKILL\.md` files.*disposition `review`/, file);
    }
  });

  it('contracts are triples and callees are imported bottom-up', () => {
    assert.match(flat(AUTO), /`Specs\/Defs` as a triple, `f x ⦃ r => P r ⦄`/);
    for (const file of [AUTO, EXECUTE, EXECUTION, STRATEGIES]) assert.match(flat(file), /bottom-up.{0,120}without cycles/i, file);
  });

  it('step comes first, and a proof without it is recorded and never blocks the draft', () => {
    const text = flat(EXECUTE);
    for (const part of ['Complete first', 'Improve later', 'The statements do not change in either phase', 'record the blocking goal', 'never holds the draft back']) assert.ok(text.includes(part), part);
    assert.match(flat(EXECUTION), /A compiled file is the evidence for a proof.*`lake env lean FILE`.*termination check/);
  });

  it('shares StepAdapters and spec_with_eq', () => {
    for (const file of [EXECUTION, STRATEGIES]) {
      assert.ok(read(file).includes('Proofs/Lemmas/StepAdapters.lean'), file);
      assert.match(flat(file), /theorem spec_with_eq .*m ⦃ r => m = ok r ∧ p r ⦄/, file);
    }
  });

  it('has all six step* rules, and both reference styles', () => {
    const rules = read(TACTICS).split('\n#### ').find((part) => part.startsWith('Six rules for `step*`')).replace(/\s+/g, ' ');
    for (const rule of [/1\. \*\*`unfold f` first.*not recursive/, /2\. \*\*Split a top-level `match`.*`whnf`/, /3\. \*\*Specialise a guarded hypothesis.*`clear h`/,
      /4\. \*\*Unfold a `def` wrapper/, /5\. .*`subst x_post`/, /6\. .*`#iscalar`.*`IScalar\.hcast`.*UScalar\.cast_inBounds_spec UScalar\.hcast_inBounds_spec/]) assert.match(rules, rule);
    for (const file of [TACTICS, STRATEGIES]) for (const name of ['SparsePostQuantumRatchet-verify', 'curve25519-dalek', 'step as ⟨x, hx⟩']) assert.ok(read(file).includes(name), `${file}: ${name}`);
  });

  it('says when bv_tac leaves the axiom that the build check refuses', () => {
    for (const file of [TACTICS, EXECUTE]) {
      assert.match(flat(file), /preprocess.{0,80}standard axioms.{0,120}falls back to the SAT solver of `bv_decide`/, file);
      assert.doesNotMatch(flat(file), /ends in `bv_decide`/, file);
    }
  });

  it('discourages omega without a ban, and still bans linarith', () => {
    const text = flat(TACTICS);
    assert.match(text, /Prefer `agrind`\/`scalar_tac` over `omega`/);
    assert.match(text, /acceptable on a pure `Nat`\/`Int` obligation/);
    assert.match(text, /`linarith` and `nlinarith` are NEVER acceptable/);
    assert.doesNotMatch(text, /first three tactics are NEVER/);
  });
});

// A small stand-in for Aeneas's `Result`, triple and `step`, so the sample needs only Lean itself.
const SAMPLE = {
  'Mini.lean': `
inductive Result (α : Type) where
  | ok (a : α)
  | fail
open Result

instance : Monad Result where
  pure := ok
  bind m f := match m with | ok a => f a | fail => fail

def Triple {α : Type} (m : Result α) (p : α → Prop) : Prop := ∃ r, m = ok r ∧ p r

theorem triple_bind {α β : Type} {m : Result α} {f : α → Result β} {p : α → Prop} {q : β → Prop}
    (h : Triple m p) (k : ∀ a, p a → Triple (f a) q) : Triple (m >>= f) q := by
  obtain ⟨a, rfl, ha⟩ := h
  exact k a ha

theorem spec_with_eq {α : Type} {m : Result α} {p : α → Prop} (h : Triple m p) :
    Triple m (fun r => m = ok r ∧ p r) := by
  obtain ⟨r, hr, hp⟩ := h
  exact ⟨r, hr, hr, hp⟩

macro "mini_step " "with " h:term " as " x:ident hx:ident : tactic =>
  \`(tactic| (refine triple_bind $h ?_; intro $x $hx))
`,
  // The extracted definitions of both functions, apart from every proof file.
  'Defs.lean': `
import Mini
open Result

def inc (x : Nat) : Result Nat := if x < 100 then ok (x + 1) else fail

def twice (x : Nat) : Result Nat := do
  let a ← inc x
  inc a
`,
  'Proofs/Callee.lean': `
import Defs
open Result

theorem inc_spec (x : Nat) (h_x : x < 100) : Triple (inc x) (fun r => r = x + 1) := by
  unfold inc
  exact ⟨x + 1, by simp [h_x], rfl⟩
`,
  'Proofs/Caller.lean': `
import Defs
import Proofs.Callee
open Result

theorem twice_spec (x : Nat) (h_x : x < 99) : Triple (twice x) (fun r => r = x + 2) := by
  unfold twice
  mini_step with spec_with_eq (inc_spec x (by omega)) as a ha
  obtain ⟨r, hr, h⟩ := inc_spec a (by omega)
  exact ⟨r, hr, by omega⟩
`,
  'Witness.lean': `
import Mini
open Result

def Partial (f : Nat → Result Nat) : Prop := ∀ x r, f x = ok r → r = x + 1
def Returns (f : Nat → Result Nat) : Prop := (∃ x, x < 10) ∧ ∀ x, x < 10 → ∃ r, f x = ok r

-- The weak witness holds for a function that always fails, and the returning one does not.
example : ∃ f, Partial f := ⟨fun _ => fail, by simp [Partial]⟩
example : ¬ Returns (fun _ => fail) := by
  rintro ⟨_, h⟩
  simpa using h 0 (by decide)
example : ∃ f, Partial f ∧ Returns f :=
  ⟨fun x => ok (x + 1), by simp [Partial, eq_comm], ⟨0, by decide⟩, fun x _ => ⟨x + 1, rfl⟩⟩
`,
};

// FVS_LEAN, else `lean` on PATH, else the newest installed toolchain, as in recall-example.test.cjs.
function findLean() {
  const ok = (bin) => {
    const found = /version 4\.(\d+)\./.exec(spawnSync(bin, ['--version'], { cwd: os.tmpdir(), encoding: 'utf8', timeout: 20000 }).stdout ?? '');
    return found !== null && Number(found[1]) >= 35;
  };
  if (process.env.FVS_LEAN) return ok(process.env.FVS_LEAN) ? process.env.FVS_LEAN : null;
  const toolchains = path.join(os.homedir(), '.elan', 'toolchains');
  const installed = fs.existsSync(toolchains) ? fs.readdirSync(toolchains).filter((name) => /lean4---v4\.(3[5-9]|[4-9]\d)\.\d+$/.test(name)).sort().reverse() : [];
  return ['lean', ...installed.map((name) => path.join(toolchains, name, 'bin', 'lean'))].find(ok) ?? null;
}

describe('a caller that imports its callee closes a bind chain with step-style specs', () => {
  const lean = findLean();
  it('compiles bottom-up; without the import the caller fails', { skip: lean === null && 'no Lean 4.35 or later found (set FVS_LEAN)' }, () => {
    const root = temp('fvs-quality-lean-');
    const compile = (name, source) => {
      const olean = path.join(root, 'out', name.replace(/\.lean$/, '.olean'));
      for (const file of [olean, path.join(root, name)]) fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(path.join(root, name), source.trimStart());
      return spawnSync(lean, ['--root=.', '-o', olean, name], { cwd: root, encoding: 'utf8', env: { ...process.env, LEAN_PATH: path.join(root, 'out') } });
    };
    // The order is the import order: a cycle could not compile.
    for (const [name, source] of Object.entries(SAMPLE)) {
      const run = compile(name, source);
      assert.equal(run.status, 0, `${name}: ${run.stdout}${run.stderr}`);
      assert.doesNotMatch(run.stdout, /sorry/);
    }
    // Defs stays imported, so inc and twice are in scope and only the spec of the callee is missing.
    const alone = compile('Proofs/Alone.lean', SAMPLE['Proofs/Caller.lean'].replace('import Proofs.Callee\n', ''));
    assert.notEqual(alone.status, 0);
    const errors = (alone.stdout + alone.stderr).split('\n').filter((line) => /: error\b/.test(line));
    const unknown = errors.filter((line) => /unknown (?:identifier|constant)/i.test(line));
    assert.ok(unknown.length > 0, alone.stdout + alone.stderr);
    for (const error of unknown) assert.match(error, /\binc_spec\b/);
    // The goal that the failed step leaves open is the only other error.
    for (const error of errors.filter((line) => !unknown.includes(line))) assert.match(error, /unsolved goals/);
  });
});
