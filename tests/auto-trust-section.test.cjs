'use strict';

// The pull request trust section is generated from the run records: the build check receipt of a
// commit, externals.json and specs.json. These tests build a small project on disk and check the
// join between axiom lists and records, the labels, the refusals and that nothing is written.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fixtures = require('./helpers/multicrate-fixtures.cjs');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'fvs-auto-bundle.mjs');
const COMMIT = 'a'.repeat(40);
// The spec merge commit the run records, and the one the receipts of these tests were made against.
const MERGE = '9'.repeat(40);
const STANDARD = ['propext', 'Classical.choice', 'Quot.sound'];
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

const record = (id, kind, status, source, model, extra = {}) => ({
  id, kind, source: { symbol: source, commit: 'c'.repeat(40) }, model: { symbol: model, sha256: 'd'.repeat(64) },
  claimedBehaviour: 'behaves as the Rust code does', reason: 'no model at the pin', affectedRoots: [], evidence: ['extraction line 1'], status,
  decision: status === 'open' ? null : { by: 'owner', at: '2026-11-18', evidence: 'ruling' }, ...extra,
});
const EXTERNALS = [
  // The id says "gap" but the source crate is a dependency: the layer follows the source, not the id.
  record('gap-sha2-hacl', 'external', 'assumption-accepted', 'libcrux_sha2::hacl::{h256, h384} (libcrux-sha2 0.0.8)', 'demo.libcrux_sha2.hacl.* (2 axioms)'),
  record('a2-impl', 'external', 'assumption-accepted', 'libcrux_sha2::impl_hacl::{Sha256, Sha384}', 'demo.libcrux_sha2.impl_hacl.{Sha256, Sha384} (2 axioms)'),
  record('std-div', 'external', 'assumption-accepted', 'core::num::{u32}::wrapping_div', 'demo.core.num.U32.wrapping_div (axiom)'),
  record('std-fmt', 'external', 'open', 'core::num::error::{impl Debug for TryFromIntError}::fmt', 'demo.core.num.error.TryFromIntError.Insts.CoreFmtDebug.fmt (axiom)'),
  record('opaque-slices', 'opaque', 'assumption-accepted', 'demo::incremental::hmac_slices', 'demo.incremental.hmac_slices (1 axiom)'),
  record('sp-01', 'semantic-patch', 'assumption-accepted', 'demo::hmac::compute', 'demo.hacl.hmac.compute'),
];
// What a version 2 acceptance carries: the Lean-level comparison of the statements with the merged spec.
const LEAN = { toolchain: { lean: 'Lean (version 4.35.0)', githash: 'a'.repeat(40) }, statements: [{ name: 'f', declaration: 'f', constants: 2, sha256: 'a'.repeat(64) }], bindings: [], dumps: { base: 'b'.repeat(64), head: 'c'.repeat(64) } };
const statement = (name, axioms, extra = {}) => ({ name, line: 1, status: 'built', reason: null, axioms: [...STANDARD, ...axioms],
  beyondStandard: axioms, flags: [], ...extra });
const FILES = {
  'Demo/Specs/Hmac.lean': [
    statement('tag_size_spec', []),
    statement('hmac_spec', ['core.num.U32.wrapping_div', 'core.num.error.TryFromIntError.Insts.CoreFmtDebug.fmt', 'libcrux_sha2.hacl.h256', 'Trusted.div_spec']),
  ],
  'Demo/Specs/Incremental.lean': [
    statement('new_spec', ['libcrux_sha2.impl_hacl.Sha256', 'libcrux_sha2.hacl.h384', 'core.num.U32.wrapping_div']),
  ],
  'Demo/Specs/Other.lean': [statement('other_spec', ['libcrux_sha2.impl_hacl.Sha384'])],
};

// extraction: the Rust names (or raw inventory entries) the project's recorded extraction translated (a state with a succeeded extraction and its
// digest-checked translation.json), or null for a project with no recorded state. A retired record is only retired while the
// recorded extraction shows its symbol gone.
// Every project folder is registered the moment it exists, so a failure while filling it in cannot strand it.
const roots = [];
function makeProject({ files = FILES, externals = EXTERNALS, receipt = {}, specs = true, prs = [], merged = true, verdict = 'pass', extraction = null } = {}) {
  const made = extraction === null ? fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-trust-'))
    : fixtures.extracted((at) => [fixtures.unit(at, 'xtract', extraction.map((entry, index) => (typeof entry === 'string' ? fixtures.fn(entry, 'src/lib.rs', 3 + 5 * index) : entry)))]);
  roots.push(made);
  const root = fs.realpathSync(made);
  const auto = path.join(root, '.formalising', 'auto-fv');
  fs.mkdirSync(path.join(auto, 'build-check'), { recursive: true });
  const specRows = [];
  for (const [file, statements] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), `-- ${file}\n`);
    fs.writeFileSync(path.join(root, 'review.md'), 'review\n');
    specRows.push({ specFile: file, items: ['demo::item'], outOfScope: [], round: 2, verdict, specSha256: sha256(`-- ${file}\n`),
      review: 'review.md', reviewSha256: sha256('review\n'), recordedAt: '2026-11-17T00:00:00.000Z', statements });
  }
  const fileRows = Object.entries(files).map(([file, statements]) => ({ path: file, sha256: 'e'.repeat(64), status: 'built', reason: null, statements }));
  fs.writeFileSync(path.join(auto, 'build-check', `${COMMIT}.json`), JSON.stringify({ schema: 2, kind: 'fvs-build-check', accepted: true, label: 'accepted (build check)',
    commit: COMMIT, tree: 'b'.repeat(40), specFiles: fileRows, flags: [], warnings: [], externals: { records: [] }, integrity: { semantic: LEAN }, specBase: MERGE, ...receipt }));
  if (externals !== null) fs.writeFileSync(path.join(auto, 'externals.json'), JSON.stringify({ schema: 'fvs/auto-externals', schemaVersion: 1, records: externals }));
  if (specs) fs.writeFileSync(path.join(auto, 'specs.json'), JSON.stringify({ schema: 'fvs/auto-specs', schemaVersion: 1, specs: specRows.map(({ statements, ...row }) => row), prs: merged ? [{ kind: 'spec', merged: true, mergeCommit: MERGE }, ...prs] : prs }));
  return root;
}
// Makes the project a git repository with one commit and moves the receipt to that commit, the way a
// real run has it: the receipt names the commit that was built and checked.
function gitify(root, { change } = {}) {
  const git = (...args) => {
    const run = spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout.trim();
  };
  git('init', '-q');
  if (change) fs.appendFileSync(path.join(root, change), '-- changed after the review\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'project');
  const sha = git('rev-parse', 'HEAD');
  const dir = path.join(root, '.formalising', 'auto-fv', 'build-check');
  const receipt = JSON.parse(fs.readFileSync(path.join(dir, `${COMMIT}.json`), 'utf8'));
  fs.rmSync(path.join(dir, `${COMMIT}.json`));
  fs.writeFileSync(path.join(dir, `${sha}.json`), JSON.stringify({ ...receipt, commit: sha }));
  return sha;
}
const writeNotes = (root, notes) => {
  const file = path.join(root, 'notes.json');
  fs.writeFileSync(file, JSON.stringify({ schema: 'fvs/auto-pr-notes', schemaVersion: 1, ...notes }));
  return file;
};
const snapshot = (root) => {
  const rows = [];
  // git may repack its own store in the background after a commit: only the project's files count.
  const walk = (dir) => { for (const name of fs.readdirSync(dir).sort()) { if (name === '.git') continue; const file = path.join(dir, name); fs.statSync(file).isDirectory() ? walk(file) : rows.push(`${file} ${sha256(fs.readFileSync(file))}`); } };
  walk(root);
  return rows;
};

describe('pull request trust section', () => {
  let api, auto;
  const project = (options) => makeProject(options);
  const refuses = (fn, code) => assert.throws(fn, (error) => { assert.equal(error.code, code, error.message); return true; });
  before(async () => {
    api = await import('../scripts/fvs-auto-bundle.mjs');
    auto = await import('../scripts/fvs-auto.mjs');
    fixtures.use(auto);
  });
  after(() => {
    for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
    fixtures.cleanup();
  });

  // The section reads the receipt the way the engine does: a receipt that the engine would not count as an
  // acceptance still gives the axiom lists, but the section never says that the build check accepted it.
  describe('a receipt the engine does not count', () => {
    const build = (receipt, options = {}) => {
      const root = project({ receipt, ...options });
      return api.trustSection({ projectRoot: root, commit: COMMIT });
    };
    const notAccepted = (result, reason) => {
      assert.equal(result.build.accepted, false);
      assert.match(result.build.label, reason);
      assert.match(result.markdown, new RegExp(`Build check: not accepted \\(${reason.source}`));
      assert.doesNotMatch(result.markdown, /accepted \(build check\)/);
      assert.equal(result.checks.statements.total, 4, 'the axiom lists are still there');
    };

    it('counts a current version 2 acceptance and says so', () => {
      const result = build({});
      assert.deepEqual(result.build, { accepted: true, label: 'accepted (build check)' });
      assert.match(result.markdown, /Build check: accepted \(build check\)\./);
    });

    it('does not count an older receipt, or one with no Lean-level comparison', () => {
      notAccepted(build({ schema: 1 }), /it is a version 1 receipt, made before the build check compared the statements with the merged spec in Lean/);
      notAccepted(build({ integrity: undefined }), /it carries no Lean-level comparison of the statements with the merged spec/);
      notAccepted(build({ externals: undefined }), /it does not list the externals records it relied on/);
    });

    it('does not count a receipt whose bound record has no digest, or whose recorded extraction holds other Lean checks', () => {
      notAccepted(build({ integrity: { semantic: { ...LEAN, bindings: [{ axiom: 'Gap.x', record: 'std-div', proposition: 'P' }] } } }), /the Lean-level check bound the axiom Gap\.x to the externals record std-div, but the receipt carries no digest of that record/);
      const root = project({ receipt: { integrity: { semantic: LEAN, stitchChecks: { units: 1, files: 1, items: 2, builtChecked: true, entries: [{ unit: 'demo', relativePath: 'Demo/Ext.lean', fileSha256: 'e'.repeat(64), blockSha256: 'd'.repeat(64) }] } } } });
      notAccepted(api.trustSection({ projectRoot: root, commit: COMMIT }), /the Lean checks that the recorded extraction holds for its stitched files are not the ones the build check was made with/);
    });

    it('does not count a receipt whose externals record changed after the check', () => {
      const relied = EXTERNALS[2];
      const digest = (record) => sha256(JSON.stringify(record, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v)));
      const held = build({ externals: { records: [{ id: relied.id, sha256: digest(relied) }] } });
      assert.equal(held.build.accepted, true, 'the record as it was');
      const changed = EXTERNALS.map((entry) => (entry.id === relied.id ? { ...entry, status: 'open', decision: null } : entry));
      notAccepted(build({ externals: { records: [{ id: relied.id, sha256: digest(relied) }] } }, { externals: changed }), /the externals record std-div it relied on changed after the check/);
    });

    it('does not count a receipt made against another spec base, with none, or when no spec merge is recorded, and the engine says the same', async () => {
      const engine = await import('../scripts/fvs-auto.mjs');
      const other = 'f'.repeat(40);
      for (const [name, receipt, options, reason] of [
        ['a spec base that is not the merge', { specBase: other }, {}, new RegExp(`it was made against the spec base ${other}, not against the recorded spec merge ${MERGE}`)],
        ['no spec base', { specBase: null }, {}, /it was made without a spec base, not against the recorded spec merge/],
        ['a shortened spec merge', { specBase: MERGE.slice(0, 12) }, {}, /it was made against the spec base 9{12}, not against the recorded spec merge/],
        ['no merge recorded', {}, { merged: false }, /no spec merge is recorded, so a receipt cannot count as an acceptance/],
        ['a later merge recorded', {}, { prs: [{ kind: 'spec', merged: true, mergeCommit: other }] }, new RegExp(`it was made against the spec base ${MERGE}, not against the recorded spec merge ${other}`)],
        ['no run state at all', {}, { specs: false }, /no spec merge is recorded/],
      ]) {
        const root = project({ receipt, ...options });
        notAccepted(api.trustSection({ projectRoot: root, commit: COMMIT }), reason);
        const verdict = engine.buildCheckReceipt(root, COMMIT);
        assert.equal(verdict.accepted, false, name);
        assert.match(verdict.stale, reason, name);
        assert.equal(JSON.parse(fs.readFileSync(path.join(root, '.formalising', 'auto-fv', 'build-check', `${COMMIT}.json`), 'utf8')).accepted, true, 'the file still says accepted: the verdict is the one the engine reads');
      }
      const root = project({});
      assert.equal(engine.buildCheckReceipt(root, COMMIT).accepted, true, 'against the recorded merge it counts');
      assert.equal(api.trustSection({ projectRoot: root, commit: COMMIT }).build.accepted, true);
    });

    it('counts a spec pull request as merged only when its record says merged: true and gives a full lowercase commit hash', async () => {
      const engine = await import('../scripts/fvs-auto.mjs');
      const other = 'f'.repeat(40);
      const open = { kind: 'spec', url: 'https://example.test/pr/1', branch: 'spec', head: other, mergeCommit: MERGE };
      const none = /no spec merge is recorded, so a receipt cannot count as an acceptance/;
      for (const [name, pr] of [
        ['a truthy merged that is not true', { ...open, merged: 'yes' }],
        ['a merged of 1', { ...open, merged: 1 }],
        ['an open pull request with a stray commit field', { kind: 'spec', url: open.url, branch: open.branch, head: MERGE, commit: MERGE }],
        ['a shortened merge commit', { kind: 'spec', merged: true, mergeCommit: MERGE.slice(0, 12) }],
        ['an upper-case merge commit', { kind: 'spec', merged: true, mergeCommit: 'A'.repeat(40) }],
      ]) {
        const root = project({ receipt: { specBase: pr.mergeCommit ?? MERGE }, merged: false, prs: [pr] });
        notAccepted(api.trustSection({ projectRoot: root, commit: COMMIT }), none);
        const verdict = engine.buildCheckReceipt(root, COMMIT);
        assert.equal(verdict.accepted, false, name);
        assert.match(verdict.stale, none, name);
      }
      // A later landing that is malformed is the latest landing and is not a merge: the earlier merge does not come back, in the check or in the engine.
      for (const bad of [MERGE.slice(0, 12), 'A'.repeat(40)]) {
        const reverted = project({ receipt: { specBase: MERGE }, prs: [{ kind: 'spec', merged: true, mergeCommit: bad }] });
        notAccepted(api.trustSection({ projectRoot: reverted, commit: COMMIT }), none);
        const verdict = engine.buildCheckReceipt(reverted, COMMIT);
        assert.equal(verdict.accepted, false, bad);
        assert.match(verdict.stale, none, bad);
      }
      // A later pull request that is not merged does not hide the merge that is, and the check and the engine read the same one.
      const later = project({ prs: [{ ...open, merged: 'yes', mergeCommit: other }] });
      assert.equal(engine.buildCheckReceipt(later, COMMIT).accepted, true);
      assert.equal(api.trustSection({ projectRoot: later, commit: COMMIT }).build.accepted, true);
    });

    it('keeps the label of a build check that did not accept the commit', () => {
      const result = build({ accepted: false, label: 'build check failed: a new axiom' });
      assert.deepEqual(result.build, { accepted: false, label: 'build check failed: a new axiom' });
      assert.match(result.markdown, /Build check: build check failed: a new axiom\./);
    });
  });

  it('joins axiom lists to records by glob, brace group and exact name, and keeps the rest visible', () => {
    const root = project();
    const result = api.trustSection({ projectRoot: root, commit: COMMIT });
    // 3 Lean + (wrapping_div, fmt, h256, h384, Sha256, Sha384) named by records + Trusted.div_spec named by none.
    assert.deepEqual(result.checks.axioms, { distinct: 10, leanStandard: 3, namedByRecords: 6, namedByNoRecord: 1 });
    assert.deepEqual(result.unnamedAxioms, ['Trusted.div_spec']);
    const hmac = result.statements.find((s) => s.name === 'hmac_spec');
    assert.deepEqual(hmac.accepted.sort(), ['gap-sha2-hacl', 'std-div']);
    assert.deepEqual(hmac.unresolved, ['std-fmt']);
    assert.deepEqual(hmac.unnamed, ['Trusted.div_spec']);
    const incremental = result.statements.find((s) => s.name === 'new_spec');
    assert.deepEqual(incremental.accepted.sort(), ['a2-impl', 'gap-sha2-hacl', 'std-div']);
    const byId = Object.fromEntries(result.records.map((r) => [r.id, r]));
    assert.equal(byId['gap-sha2-hacl'].statements, 2);
    assert.equal(byId['gap-sha2-hacl'].axioms, 2);
    assert.equal(byId['std-fmt'].statements, 1);
    assert.deepEqual(result.checks.recordsInNoAxiomList, ['opaque-slices'], 'a patch is not an axiom, so it is never listed as unused');
  });

  it('gets a layer from the record kind and source crate, never from its id', () => {
    const result = api.trustSection({ projectRoot: project(), commit: COMMIT, full: true });
    const layer = Object.fromEntries(result.records.map((r) => [r.id, r.layer]));
    assert.deepEqual(layer, { 'gap-sha2-hacl': 'dependency-crate', 'a2-impl': 'dependency-crate', 'std-div': 'standard-library-gap',
      'std-fmt': 'standard-library-gap', 'opaque-slices': 'project-opaque', 'sp-01': 'translation-patch' });
    assert.match(result.markdown, /\| `sp-01` \| accepted translation patch \| accepted assumption \| .* \| no per-statement link \| not an axiom \|/);
  });

  it('counts records by status from the registry and shows an open record next to the pass it qualifies', () => {
    const result = api.trustSection({ projectRoot: project(), commit: COMMIT });
    assert.deepEqual(result.checks.records, { total: 6, accepted: 5, open: 1, blocked: 0, retired: 0 });
    assert.deepEqual(result.checks.openRecordsInAxiomLists, ['std-fmt']);
    assert.match(result.markdown, /externals\.json holds 6 records: 5 accepted assumptions, 1 open, 0 blocked\./);
    const row = result.markdown.split('\n').find((line) => line.startsWith('| Demo/Specs/Hmac.lean'));
    assert.match(row, /PASS, qualified/);
    assert.match(row, /open record `std-fmt`/);
    const other = result.markdown.split('\n').find((line) => line.startsWith('| Demo/Specs/Other.lean'));
    assert.doesNotMatch(other, /std-fmt/, 'an open record is attached only to the files whose statements reach it');
  });

  it('never shows a pass as clean when the caller stated nothing, and shows a stated none as plain', () => {
    const root = project();
    const sha = gitify(root);
    const unstated = api.trustSection({ projectRoot: root, commit: sha }).markdown.split('\n').find((line) => line.startsWith('| Demo/Specs/Other.lean'));
    assert.match(unstated, /PASS, qualifications NOT STATED/);
    const notes = writeNotes(root, { reviews: {
      'Demo/Specs/Other.lean': { ownerQuestions: [], briefChanges: [] },
      'Demo/Specs/Incremental.lean': { ownerQuestions: ['Should the cumulative limit overflow panic?'], briefChanges: ['Round 2 reviewer was told not to fail the file for the open question'] },
    } });
    const lines = api.trustSection({ projectRoot: root, commit: sha, notes }).markdown.split('\n');
    const plain = lines.find((line) => line.startsWith('| Demo/Specs/Other.lean'));
    assert.match(plain, /\| PASS \|/, 'a stated none, a spec file unchanged at the commit and no open record read as a plain PASS');
    assert.match(plain, /\| none \| none \|/);
    const qualified = lines.find((line) => line.startsWith('| Demo/Specs/Incremental.lean'));
    assert.match(qualified, /PASS, qualified/);
    assert.match(qualified, /Should the cumulative limit overflow panic\?/);
    assert.match(qualified, /Round 2 reviewer was told not to fail the file/);
    assert.match(lines.join('\n'), /A pass means that a fresh reviewer found the statement faithful[^\n]* It is not a proof and it is not acceptance\./);
  });

  it('flags a stale spec file, a recorded head that is not the checked commit and a statement that was not built', () => {
    const files = { ...FILES, 'Demo/Specs/Other.lean': [statement('other_spec', ['libcrux_sha2.impl_hacl.Sha384']), statement('failed_spec', ['core.num.U32.wrapping_div'], { status: 'failing', reason: 'sorry' })] };
    const root = project({ files, prs: [{ kind: 'proof', url: 'https://example.test/pr/3', branch: 'proofs', head: 'f'.repeat(40) }] });
    const sha = gitify(root, { change: 'Demo/Specs/Hmac.lean' });
    const result = api.trustSection({ projectRoot: root, commit: sha, full: true });
    assert.match(result.markdown, /Recorded proof pull request head: `f{40}` \(not the commit above/);
    assert.match(result.markdown.split('\n').find((line) => line.startsWith('| Demo/Specs/Hmac.lean')), /CHANGED SINCE REVIEW: the file at this commit differs from the reviewed file/);
    assert.doesNotMatch(result.markdown.split('\n').find((line) => line.startsWith('| Demo/Specs/Incremental.lean')), /CHANGED SINCE REVIEW/);
    assert.deepEqual(result.checks.statements.notBuilt, ['failed_spec']);
    assert.match(result.markdown, /\| failed_spec \| not built \| not built \| not built \|/);
    assert.equal(result.checks.axioms.distinct, 10, 'a statement that was not built adds nothing to the counts');
  });

  it('judges a spec file at the checked commit, not in the checkout, and says when it cannot', () => {
    const root = project();
    const sha = gitify(root);
    fs.appendFileSync(path.join(root, 'Demo/Specs/Hmac.lean'), '-- edited in the checkout after the commit\n');
    const row = api.trustSection({ projectRoot: root, commit: sha }).markdown.split('\n').find((line) => line.startsWith('| Demo/Specs/Hmac.lean'));
    assert.doesNotMatch(row, /CHANGED SINCE REVIEW/, 'a later edit in the checkout does not change what the commit holds');
    const elsewhere = api.trustSection({ projectRoot: project(), commit: COMMIT }).markdown.split('\n').find((line) => line.startsWith('| Demo/Specs/Hmac.lean'));
    assert.match(elsewhere, /not checked against the commit: this checkout does not hold it/);
  });

  it('keeps the recorded head and the merge apart, and flags only a head that differs', () => {
    const prs = [{ kind: 'proof', url: 'https://example.test/pr/3', branch: 'proofs', head: COMMIT },
      { kind: 'proof', merged: true, mergeCommit: '9'.repeat(40), url: 'https://example.test/pr/3', recordedAt: '2026-11-19T00:00:00.000Z' }];
    const md = api.trustSection({ projectRoot: project({ prs }), commit: COMMIT }).markdown;
    assert.match(md, new RegExp(`Recorded proof pull request head: \`${COMMIT}\`\\.\n`));
    assert.match(md, /Recorded merge of the proof pull request: `9{40}`\. A merge commit is not the checked head/);
  });

  it('shows what the owner changed in review next to the pass', () => {
    const prs = [{ kind: 'spec', url: 'https://example.test/pr/2', branch: 'specs', head: 'f'.repeat(40), recordedAt: '2026-11-17T01:00:00.000Z' },
      { kind: 'spec', merged: true, mergeCommit: '9'.repeat(40), recordedAt: '2026-11-18T00:00:00.000Z', ownerChanges: [{ specFile: 'Demo/Specs/Other.lean', change: 'owner-changed' }] }];
    const root = project({ prs });
    const sha = gitify(root);
    const notes = writeNotes(root, { reviews: { 'Demo/Specs/Other.lean': { ownerQuestions: [], briefChanges: [] } } });
    const row = api.trustSection({ projectRoot: root, commit: sha, notes }).markdown.split('\n').find((line) => line.startsWith('| Demo/Specs/Other.lean'));
    assert.match(row, /PASS, qualified; changed by owner in review/);
  });

  it('never lets a namespace glob name every axiom', () => {
    const files = { 'Demo/Specs/Hmac.lean': [statement('s_spec', ['Trusted.div_spec', 'Other.helper', 'libcrux_sha2.hacl.h256'])] };
    const externals = [record('models', 'handwritten-model', 'assumption-accepted', 'demo::models', 'Trusted.* and * (2 axioms)')];
    const result = api.trustSection({ projectRoot: project({ files, externals }), commit: COMMIT });
    assert.deepEqual(result.statements[0].accepted, ['models']);
    assert.deepEqual(result.unnamedAxioms, ['Other.helper', 'libcrux_sha2.hacl.h256'], 'only Trusted. names are covered; the stray star and the shortened form claim nothing');
    assert.equal(result.records[0].axioms, 1);
  });

  it('writes nothing', () => {
    const root = project();
    const before = snapshot(root);
    api.trustSection({ projectRoot: root, commit: COMMIT });
    assert.deepEqual(snapshot(root), before);
  });

  describe('refuses', () => {
    it('a commit that is not full, a missing receipt and a receipt of another commit', () => {
      const root = project();
      refuses(() => api.trustSection({ projectRoot: root, commit: 'abc123' }), 'trust-usage');
      refuses(() => api.trustSection({ projectRoot: root, commit: 'b'.repeat(40) }), 'trust-receipt-missing');
      const other = project({ receipt: { commit: 'b'.repeat(40) } });
      refuses(() => api.trustSection({ projectRoot: other, commit: COMMIT }), 'trust-record-invalid');
    });

    it('a malformed registry, a status it does not know and a registry that is absent while axioms need it', () => {
      refuses(() => api.trustSection({ projectRoot: project({ externals: [{ id: 'x' }] }), commit: COMMIT }), 'trust-record-invalid');
      const proved = [record('p', 'external', 'correspondence-proved', 'core::x', 'demo.x')];
      refuses(() => api.trustSection({ projectRoot: project({ externals: proved }), commit: COMMIT }), 'trust-record-invalid');
      refuses(() => api.trustSection({ projectRoot: project({ externals: null }), commit: COMMIT }), 'trust-externals-missing');
      const standardOnly = { 'Demo/Specs/Hmac.lean': [statement('tag_size_spec', [])] };
      const empty = api.trustSection({ projectRoot: project({ files: standardOnly, externals: null }), commit: COMMIT });
      assert.deepEqual(empty.checks.records, { total: 0, accepted: 0, open: 0, blocked: 0, retired: 0 }, 'no registry is fine when nothing rests on a recorded boundary');
    });

    it('notes that name an unknown spec file or record, or have the wrong shape', () => {
      const root = project();
      const bad = (notes) => refuses(() => api.trustSection({ projectRoot: root, commit: COMMIT, notes: writeNotes(root, notes) }), 'trust-notes-invalid');
      bad({ reviews: { 'Demo/Specs/Missing.lean': { ownerQuestions: [], briefChanges: [] } } });
      bad({ claims: { 'no-such-record': ['a claim'] } });
      refuses(() => api.trustSection({ projectRoot: root, commit: COMMIT, notes: writeNotes(root, { reviews: { 'Demo/Specs/Hmac.lean': { ownerQuestions: [] } } }) }), 'trust-record-invalid');
      refuses(() => api.trustSection({ projectRoot: root, commit: COMMIT, notes: path.join(root, 'absent.json') }), 'trust-notes-invalid');
    });
  });

  describe('ruling list for the spec pull request', () => {
    const OPEN = [
      record('std-fmt', 'external', 'open', 'core::num::error::{impl Debug for TryFromIntError}::fmt', 'demo.core.num.error.TryFromIntError.Insts.CoreFmtDebug.fmt (axiom)',
        { claimedBehaviour: 'Debug formatting only writes to the formatter', reason: 'no model at the pin' }),
      record('dep-sha2', 'external', 'open', 'libcrux_sha2::hacl::h256', 'demo.libcrux_sha2.hacl.h256 (axiom)', { claimedBehaviour: 'h256 computes SHA-256', reason: 'published crate, not extracted' }),
      record('std-div', 'external', 'assumption-accepted', 'core::num::{u32}::wrapping_div', 'demo.core.num.U32.wrapping_div (axiom)'),
      record('sp-01', 'semantic-patch', 'blocked', 'demo::hmac::compute', 'demo.hacl.hmac.compute'),
    ];

    it('lists each open record with what it assumes, why it has no model and the owner\'s choices', () => {
      const result = api.rulingList({ projectRoot: project({ externals: OPEN }), full: true });
      assert.deepEqual(result.open.map((r) => r.id), ['std-fmt', 'dep-sha2']);
      assert.deepEqual(result.decided, { accepted: 1, blocked: 1, retired: 0 });
      const md = result.markdown;
      assert.match(md, /^## Claims that need a model or an accepted assumption\n/);
      assert.match(md, /### `std-fmt`: core::num::error::\{impl Debug for TryFromIntError\}::fmt/);
      assert.match(md, /What the claim assumes: Debug formatting only writes to the formatter/);
      assert.match(md, /Why there is no model: no model at the pin/);
      assert.match(md, /What it is: standard-library function without a model/);
      assert.match(md, /What it is: dependency crate assumed correct/);
      for (const choice of [/1\. Accept it as a named assumption/, /2\. Have it modelled/, /3\. Narrow the claim/, /4\. Block it/]) assert.match(md, choice);
      assert.doesNotMatch(md, /### `std-div`/, 'a record that already has a decision is not asked again');
      assert.match(md, /Nothing here is decided yet/);
    });

    it('shows the claims the caller names for a record and says NOT STATED for one with none', () => {
      const root = project({ externals: OPEN });
      const notes = writeNotes(root, { claims: { 'std-fmt': ['Error values print without side effects', 'Debug output of a failed conversion'] } });
      const md = api.rulingList({ projectRoot: root, notes, full: true }).markdown;
      const section = (id) => md.split('### ').find((part) => part.startsWith('`' + id + '`'));
      assert.match(section('std-fmt'), /Claims that rest on it: Error values print without side effects; Debug output of a failed conversion/);
      assert.match(section('dep-sha2'), /Claims that rest on it: NOT STATED/);
    });

    it('says when the notes hold claims for a record that already has a decision', () => {
      const root = project({ externals: OPEN });
      const notes = writeNotes(root, { claims: { 'std-div': ['wrapping division of a counter'] } });
      const result = api.rulingList({ projectRoot: root, notes });
      assert.deepEqual(result.unlistedClaims, ['std-div']);
      assert.match(result.markdown, /claims for records that already hold a decision, so they are not listed: `std-div`/);
    });

    it('says that nothing is open without claiming the list is complete', () => {
      const md = api.rulingList({ projectRoot: project() , notes: null, full: true }).markdown;
      assert.match(md, /### `std-fmt`/);
      const none = api.rulingList({ projectRoot: project({ externals: [EXTERNALS[2]] }) }).markdown;
      assert.match(none, /No record in externals\.json is open/);
      assert.match(none, /only as complete as the records/);
    });

    it('refuses an absent registry and notes that name a record it does not hold, and writes nothing', () => {
      refuses(() => api.rulingList({ projectRoot: project({ externals: null }) }), 'trust-externals-missing');
      const root = project({ externals: OPEN });
      refuses(() => api.rulingList({ projectRoot: root, notes: writeNotes(root, { claims: { missing: ['a claim'] } }) }), 'trust-notes-invalid');
      const before = snapshot(root);
      api.rulingList({ projectRoot: root });
      assert.deepEqual(snapshot(root), before);
    });

    it('is a command that takes no commit', () => {
      const root = project({ externals: OPEN });
      const run = (...args) => spawnSync(process.execPath, [SCRIPT, 'rulings', ...args], { encoding: 'utf8' });
      const ok = run('--project-root', root);
      assert.equal(ok.status, 0, ok.stderr);
      assert.match(ok.stdout, /^## Claims that need a model or an accepted assumption\n/);
      const extra = run('--project-root', root, '--commit', COMMIT);
      assert.equal(extra.status, 7);
      assert.equal(JSON.parse(extra.stdout).code, 'bundle-usage');
    });
  });

  describe('command line', () => {
    const run = (...args) => spawnSync(process.execPath, [SCRIPT, 'trust', ...args], { encoding: 'utf8' });

    it('prints markdown by default and the record as JSON on request', () => {
      const root = project();
      const markdown = run('--project-root', root, '--commit', COMMIT);
      assert.equal(markdown.status, 0, markdown.stderr);
      assert.match(markdown.stdout, /^## Trust base\n/);
      const json = run('--project-root', root, '--commit', COMMIT, '--format', 'json');
      assert.equal(json.status, 0, json.stderr);
      assert.equal(JSON.parse(json.stdout).schema, 'fvs/auto-pr-trust');
    });

    it('exits 7 with a coded JSON refusal and writes no section', () => {
      const root = project();
      const refused = run('--project-root', root, '--commit', 'b'.repeat(40));
      assert.equal(refused.status, 7);
      assert.equal(JSON.parse(refused.stdout).code, 'trust-receipt-missing');
      const usage = run('--project-root', root, '--commit', COMMIT, '--bogus', 'x');
      assert.equal(usage.status, 7);
      assert.equal(JSON.parse(usage.stdout).code, 'bundle-usage');
    });
  });

  // The matcher joins an axiom to a record by name text. Textual matching is never proof, so it stays narrow:
  // the whole name first, then at most three leading segments removed while two literal segments remain.
  describe('matching a record to an axiom by name', () => {
    const axiomsOf = (models, axioms) => {
      const externals = models.map((model, i) => record('r' + i, 'external', 'assumption-accepted', 'dep::f' + i, model));
      const files = { 'Demo/Specs/Hmac.lean': [statement('s_spec', axioms)] };
      return api.trustSection({ projectRoot: project({ files, externals }), commit: COMMIT });
    };

    it('matches an exact name, and a name with a root of one, two or three segments in front', () => {
      const models = ['R1.lib.hacl.h256', 'R2.a.lib.hacl.h384', 'R3.a.b.lib.hacl.h512', 'exact.name'];
      const result = axiomsOf(models, ['lib.hacl.h256', 'lib.hacl.h384', 'lib.hacl.h512', 'exact.name']);
      assert.deepEqual(result.unnamedAxioms, []);
      assert.deepEqual(result.statements[0].accepted.sort(), ['r0', 'r1', 'r2', 'r3']);
    });

    it('never strips more than three segments', () => {
      assert.deepEqual(axiomsOf(['R4.a.b.c.lib.hacl.h1'], ['lib.hacl.h1']).unnamedAxioms, ['lib.hacl.h1']);
    });

    it('never lets X.new match the bare name new, or a one-segment tail', () => {
      const result = axiomsOf(['demo.X.new', 'X.new'], ['new', 'X.new', 'foo']);
      assert.deepEqual(result.unnamedAxioms, ['foo', 'new']);
      assert.deepEqual(result.statements[0].accepted, ['r1'], 'the exact X.new is taken, the stripped demo.X.new is passed over');
      assert.deepEqual(result.ambiguousAxioms, [{ axiom: 'X.new', records: ['r1'], looserMatches: ['r0'] }]);
      assert.deepEqual(axiomsOf(['demo.new'], ['new']).unnamedAxioms, ['new'], 'a root and one segment is not enough');
    });

    it('never lets A.B.c match Z.B.c, a suffix of an axiom, or a name that starts inside a segment', () => {
      const result = axiomsOf(['A.B.c', 'hacl.h256', 'oo.bar'], ['Z.B.c', 'other.hacl.h256', 'foo.bar']);
      assert.deepEqual(result.unnamedAxioms, ['Z.B.c', 'foo.bar', 'other.hacl.h256']);
      assert.equal(result.statements[0].accepted.length, 0);
    });

    it('never lets a bare star, a star behind one root, or a star with one literal segment name an axiom', () => {
      const result = axiomsOf(['*', 'Root.*', 'demo.Root.*', 'demo.*.x'], ['anything', 'Other.thing', 'a.b.c']);
      assert.deepEqual(result.unnamedAxioms, ['Other.thing', 'a.b.c', 'anything']);
    });

    it('takes the exact name first and lists the axiom as ambiguous when a looser match, or another record, names it too', () => {
      const result = axiomsOf(['lib.hacl.h256', 'demo.lib.hacl.h256', 'lib.other.*', 'lib.other.f', 'dup.same', 'dup.same'], ['lib.hacl.h256', 'lib.other.f', 'dup.same']);
      assert.deepEqual(result.statements[0].accepted.sort(), ['r0', 'r3', 'r4', 'r5'], 'the stripped r1 and the glob r2 are passed over, two identical names tie');
      assert.deepEqual(result.ambiguousAxioms, [
        { axiom: 'dup.same', records: ['r4', 'r5'], looserMatches: [] },
        { axiom: 'lib.hacl.h256', records: ['r0'], looserMatches: ['r1'] },
        { axiom: 'lib.other.f', records: ['r3'], looserMatches: ['r2'] },
      ]);
      assert.match(result.markdown, /Axioms whose record is ambiguous[^\n]*not proof[^\n]*\n- `dup\.same`: named by `r4`, `r5`\n- `lib\.hacl\.h256`: named by `r0`; a looser name match is passed over for `r1`/);
    });

    it('ranks an exact name ahead of a glob at the same depth, and still reaches an open record that only the glob names', () => {
      const externals = [record('exact', 'external', 'assumption-accepted', 'dep::f', 'lib.other.f'), record('glob', 'external', 'open', 'dep::g', 'lib.other.*')];
      const files = { 'Demo/Specs/Hmac.lean': [statement('s_spec', ['lib.other.f', 'lib.other.g'])] };
      const result = api.trustSection({ projectRoot: project({ files, externals }), commit: COMMIT });
      assert.deepEqual(result.statements[0].accepted, ['exact']);
      assert.deepEqual(result.statements[0].unresolved, ['glob'], 'the glob names lib.other.g alone, and is reached through lib.other.f as well');
      assert.deepEqual(result.ambiguousAxioms, [{ axiom: 'lib.other.f', records: ['exact'], looserMatches: ['glob'] }]);
      assert.deepEqual(result.unnamedAxioms, []);
    });

    it('lists a glob record that exact names shadow everywhere among the records no axiom list holds', () => {
      const result = axiomsOf(['lib.other.f', 'lib.other.*'], ['lib.other.f']);
      assert.deepEqual(result.checks.recordsInNoAxiomList, ['r1']);
    });

    it('never strips into a wildcard: A.*.B.c names A.X.B.c, never Z.B.c or B.c', () => {
      for (const model of ['A.*.B.c', 'demo.A.*.B.c']) {
        const result = axiomsOf([model], ['A.X.B.c', 'Z.B.c', 'B.c', 'X.B.c']);
        assert.deepEqual(result.unnamedAxioms, ['B.c', 'X.B.c', 'Z.B.c'], model);
        assert.deepEqual(result.statements[0].accepted, ['r0'], model);
      }
    });
  });

  describe('a closer match to another record', () => {
    it('does not clear an open, blocked or retired record that only a looser name matches', () => {
      for (const status of ['open', 'blocked', 'retired']) {
        const externals = [record('near', 'external', 'assumption-accepted', 'dep::f', 'lib.hacl.h256'), record('far', 'external', status, 'dep::g', 'demo.lib.hacl.h256', status === 'open' ? {} : { decision: { by: 'owner', at: '2026-11-18' } })];
        const files = { 'Demo/Specs/Hmac.lean': [statement('s_spec', ['lib.hacl.h256'])] };
        const result = api.trustSection({ projectRoot: project({ files, externals, extraction: ['demo::kept::f'] }), commit: COMMIT });
        assert.deepEqual(result.statements[0].accepted, ['near'], status);
        assert.deepEqual(result.statements[0].unresolved, ['far'], status);
        assert.deepEqual(result.unnamedAxioms, []);
        assert.equal(result.records.find((r) => r.id === 'far').statements, 1);
      }
    });
  });

  describe('retired records', () => {
    const gone = (id, symbol, model) => record(id, 'external', 'retired', symbol, model, { decision: { evidence: 'symbol is gone' } });
    const base = [EXTERNALS[2], record('keep', 'external', 'open', 'core::kept', 'demo.core.kept (axiom)')];

    it('accepts the status, counts it, and leaves it out of the open rulings and of the records no axiom list holds', () => {
      const root = project({ externals: [...base, gone('old-fn', 'core::gone', 'demo.core.gone (axiom)')], extraction: ['demo::kept::f'] });
      const result = api.trustSection({ projectRoot: root, commit: COMMIT });
      assert.deepEqual(result.checks.records, { total: 3, accepted: 1, open: 1, blocked: 0, retired: 1 });
      assert.deepEqual(result.checks.recordsInNoAxiomList, ['keep']);
      assert.deepEqual(result.checks.retiredRecordsInAxiomLists, []);
      assert.match(result.markdown, /externals\.json holds 3 records: 1 accepted assumptions, 1 open, 0 blocked, 1 retired\./);
      const rulings = api.rulingList({ projectRoot: root });
      assert.deepEqual(rulings.open.map((r) => r.id), ['keep']);
      assert.deepEqual(rulings.decided, { accepted: 1, blocked: 0, retired: 1 });
      assert.match(rulings.markdown, /1 are retired/);
      assert.doesNotMatch(rulings.markdown, /old-fn/);
    });

    it('keeps a retired record unresolved while a built statement still rests on it', () => {
      const externals = [...base, gone('old-div', 'core::num::{u32}::wrapping_div', 'demo.core.num.U32.wrapping_div (axiom)')];
      const result = api.trustSection({ projectRoot: project({ externals, extraction: ['demo::kept::f'] }), commit: COMMIT });
      assert.deepEqual(result.checks.retiredRecordsInAxiomLists, ['old-div']);
      assert.ok(!result.checks.openRecordsInAxiomLists.includes('old-div'));
      assert.ok(result.statements.every((s) => !s.accepted.includes('old-div')));
      assert.ok(result.statements.some((s) => s.unresolved.includes('old-div')));
      const md = result.markdown;
      assert.match(md, /Retired records still in a statement's axiom list \(unresolved\): `old-div`/);
      assert.match(md, /\| `old-div` \| standard-library function without a model \| retired, still in an axiom list: UNRESOLVED \| recorded, no detail \|/);
      assert.match(md.split('\n').find((line) => line.startsWith('| Demo/Specs/Hmac.lean')), /retired record `old-div` still in its axiom list/);
      assert.doesNotMatch(md, /null|undefined/);
    });

    // The retirement is the ruling "this boundary is gone": it stands only while the recorded extraction shows the symbol
    // absent. Where it cannot be shown, read-state counts the record as open, and so must the text of the pull request.
    describe('whose retirement the current extraction does not show', () => {
      const old = record('old-fn', 'external', 'retired', 'demo::gone::helper', 'demo.gone.helper (axiom)', { decision: { by: 'owner', at: '2026-11-18', evidence: 'symbol is gone' } });
      const externals = [...base, old];
      const files = { ...FILES, 'Demo/Specs/Retired.lean': [statement('ret_spec', ['demo.gone.helper'])] };
      const KEPT = ['demo::kept::f'];
      const world = (extraction = KEPT) => project({ files, externals, extraction });
      const translationOf = (root) => JSON.parse(fs.readFileSync(path.join(root, '.formalising', 'auto-fv', 'state.json'), 'utf8')).extraction.run.units[0].translation.projectPath;
      const row = (md, id) => md.split('\n').find((line) => line.startsWith('| `' + id + '` |'));
      const NOTE = /Retired records counted as open, because the current extraction does not show them gone: `old-fn` \(/;

      it('counts a retirement the recorded extraction shows gone as retired, in the text and in read-state', () => {
        const root = world();
        const trust = api.trustSection({ projectRoot: root, commit: COMMIT });
        assert.deepEqual(trust.checks.unverifiedRetired, []);
        assert.deepEqual([trust.checks.records.open, trust.checks.records.retired], [1, 1]);
        assert.doesNotMatch(trust.markdown, /counted as open, because/);
        const rulings = api.rulingList({ projectRoot: root });
        assert.deepEqual([rulings.open.map((r) => r.id), rulings.decided.retired, rulings.unverifiedRetired], [['keep'], 1, []]);
        const read = auto.readState({ projectRoot: root }).externals;
        assert.deepEqual([read.open, read.retired, 'unverifiedRetired' in read], [1, 1, false]);
      });

      for (const [label, damage, why] of [
        ['a lost translation.json', (root) => fs.rmSync(translationOf(root)), /cannot be read/],
        ['a corrupted translation.json', (root) => fs.writeFileSync(translationOf(root), '{ nope'), /is not the translation\.json the extraction recorded/],
        ['a translation.json that is not the recorded one', (root) => fs.writeFileSync(translationOf(root), JSON.stringify({ functions: [] })), /is not the translation\.json the extraction recorded/],
        ['no recorded extraction', (root) => fs.rmSync(path.join(root, '.formalising', 'auto-fv', 'state.json')), /no succeeded extraction is recorded/],
        ['a recorded extraction that holds no inventory', (root) => {
          const file = path.join(root, '.formalising', 'auto-fv', 'state.json');
          const state = JSON.parse(fs.readFileSync(file, 'utf8'));
          state.extraction.status = 'failed';
          state.extraction.reasons = ['the build exited 1'];
          fs.writeFileSync(file, JSON.stringify(state));
        }, /no succeeded extraction is recorded|cannot be read|not valid/],
      ]) {
        it(`counts the record as open in the rulings, the trust text and its compact form, as read-state does, after ${label}`, () => {
          const root = world();
          damage(root);
          const rulings = api.rulingList({ projectRoot: root });
          assert.deepEqual(rulings.open.map((r) => r.id), ['keep', 'old-fn']);
          assert.deepEqual([rulings.decided.retired, rulings.unverifiedRetired.map((x) => x.id)], [0, ['old-fn']]);
          assert.match(rulings.unverifiedRetired[0].why, why);
          for (const full of [false, true]) {
            const md = api.rulingList({ projectRoot: root, full }).markdown;
            assert.match(md, NOTE, `rulings, full ${full}`);
            assert.match(md, full ? /### `old-fn`/ : /\| `old-fn` \|/, `rulings, full ${full}`);
            assert.doesNotMatch(md, /1 are retired/, `rulings, full ${full}`);
          }
          for (const full of [false, true]) {
            const trust = api.trustSection({ projectRoot: root, commit: COMMIT, full });
            assert.deepEqual([trust.checks.records.open, trust.checks.records.retired], [2, 0], `trust, full ${full}`);
            assert.deepEqual(trust.checks.unverifiedRetired.map((x) => x.id), ['old-fn'], `trust, full ${full}`);
            assert.deepEqual(trust.checks.retiredRecordsInAxiomLists, [], `trust, full ${full}`);
            assert.ok(trust.checks.recordsInNoAxiomList.every((id) => id !== 'old-fn'));
            assert.match(trust.markdown, NOTE, `trust, full ${full}`);
            assert.match(trust.markdown, /externals\.json holds 3 records: 1 accepted assumptions, 2 open, 0 blocked\./, `trust, full ${full}`);
            assert.match(row(trust.markdown, 'old-fn'), /open: retired, but the retirement is not verified/, `trust, full ${full}`);
            assert.ok(trust.statements.some((s) => s.unresolved.includes('old-fn')), 'a statement rests on it, so it is an open question');
            assert.match(trust.markdown.split('\n').find((line) => line.startsWith('| Demo/Specs/Retired.lean')), /open record `old-fn`/);
          }
          const read = auto.readState({ projectRoot: root });
          if (read.externals) {
            assert.deepEqual([read.externals.open, read.externals.retired, read.externals.unverifiedRetired], [2, 0, ['old-fn']]);
            assert.ok(read.warnings.some((warning) => warning.startsWith('retired boundary old-fn is counted as open: ')));
          }
        });
      }

      it('counts the record as open when its symbol returns in the recorded extraction, in the rulings and the trust text', () => {
        const root = world([...KEPT, 'demo::gone::helper']);
        const rulings = api.rulingList({ projectRoot: root });
        assert.deepEqual([rulings.open.map((r) => r.id), rulings.decided.retired], [['keep', 'old-fn'], 0]);
        assert.match(rulings.unverifiedRetired[0].why, /its symbol is in the current extraction/);
        const trust = api.trustSection({ projectRoot: root, commit: COMMIT });
        assert.deepEqual([trust.checks.records.open, trust.checks.records.retired, trust.checks.unverifiedRetired.map((x) => x.id)], [2, 0, ['old-fn']]);
        assert.match(trust.markdown, /its symbol is in the current extraction/);
        const read = auto.readState({ projectRoot: root }).externals;
        assert.deepEqual([read.open, read.retired, read.unverifiedRetired], [2, 0, ['old-fn']]);
      });

      it('counts the record as open when the inventory has an entry with no rust_name, and reads the same unverified records as read-state', () => {
        const root = world([...KEPT, { def_id: 90, lean_name: 'demo.hidden', lean_file: 'X.lean' }]);
        const trust = api.trustSection({ projectRoot: root, commit: COMMIT });
        const read = auto.readState({ projectRoot: root }).externals;
        assert.deepEqual(read.unverifiedRetired, ['old-fn']);
        assert.deepEqual(trust.checks.unverifiedRetired.map((x) => x.id), read.unverifiedRetired);
        assert.deepEqual(api.rulingList({ projectRoot: root }).unverifiedRetired.map((x) => x.id), read.unverifiedRetired);
        assert.match(trust.checks.unverifiedRetired[0].why, /functions\[1\] of .* names no Rust item/);
      });
    });
  });

  describe('claims', () => {
    const OPEN2 = [record('a', 'external', 'open', 'core::a', 'demo.a'), record('b', 'external', 'open', 'core::b', 'demo.b')];
    const row = (md, id) => md.split('\n').find((line) => line.startsWith('| `' + id + '` |'));

    it('accepts an empty list and says so, apart from NOT STATED, in the compact and the complete text', () => {
      const root = project({ externals: OPEN2 });
      const notes = writeNotes(root, { claims: { a: [] } });
      const compact = api.rulingList({ projectRoot: root, notes });
      assert.deepEqual(compact.open.find((r) => r.id === 'a').claims, []);
      assert.match(row(compact.markdown, 'a'), /none \(stated by caller\)/);
      assert.doesNotMatch(row(compact.markdown, 'a'), /NOT STATED/);
      assert.match(row(compact.markdown, 'b'), /NOT STATED/);
      const full = api.rulingList({ projectRoot: root, notes, full: true }).markdown;
      assert.match(full, /### `a`: core::a\n\n- What it is: [^\n]*\n- Claims that rest on it: none \(stated by caller\)/);
    });

    it('still refuses a claim entry that is not a list, or a list with an entry that is not text', () => {
      const root = project({ externals: OPEN2 });
      for (const claims of [{ a: 'one claim' }, { a: [1] }, { a: [''] }, { a: null }, { a: { x: 1 } }]) {
        refuses(() => api.rulingList({ projectRoot: root, notes: writeNotes(root, { claims }) }), 'trust-record-invalid');
      }
    });
  });

  describe('text for a pull request body', () => {
    const ZW = String.fromCharCode(0x200b);
    const CLOSING_BEFORE_NUMBER = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s*(?:[\w.-]+\/[\w.-]+#\d|#\d|GH-\d|https?:\/\/github\.com\/\S+\/issues\/\d)/i;
    const MENTION = /(?<![A-Za-z0-9])@[A-Za-z0-9]/;
    const nasty = [
      'Fixes #12', 'closes: #3', 'RESOLVED owner/repo#9', 'fix #1', 'Resolve #2', 'closed #4', 'fixed GH-5', 'Close\n#6', 'fixes https://github.com/o/r/issues/7',
      'ping @user and @org/team now', 'stray ` then @evil', 'mail a@b.example',
    ];
    const OPEN3 = [record('a', 'external', 'open', 'core::a', 'demo.a', { claimedBehaviour: 'works, fixes #99, thanks @owner', reason: 'resolves #98 for @reviewer' })];

    it('neutralises mentions and closing keywords in the notes and in the records, and leaves a Lean attribute alone', () => {
      const root = project({ externals: OPEN3 });
      const notes = writeNotes(root, { claims: { a: nasty } });
      for (const full of [false, true]) {
        const md = api.rulingList({ projectRoot: root, notes, full }).markdown;
        assert.doesNotMatch(md, CLOSING_BEFORE_NUMBER, 'full ' + full);
        assert.doesNotMatch(md, MENTION, 'full ' + full);
        assert.match(md, /a@b\.example/, 'an address is not a mention');
        assert.ok(md.includes('Fixes' + ZW + ' #12'), 'the words stay readable');
      }
      const owner = writeNotes(root, { reviews: { 'Demo/Specs/Hmac.lean': { ownerQuestions: ['Does fixes #7 hold, @owner?'], briefChanges: ['closes #8 @team'] } } });
      for (const full of [false, true]) {
        const md = api.trustSection({ projectRoot: root, commit: COMMIT, notes: owner, full }).markdown;
        assert.doesNotMatch(md, CLOSING_BEFORE_NUMBER);
        assert.doesNotMatch(md, MENTION);
      }
    });

    // A proof pull request recorded without a URL is not valid in the run records yet, so the text is rendered from a
    // model in which the URL, the head and the merge commit are missing.
    // A backslash only escapes a backtick outside a code span, and a longer run of backticks is one delimiter, so a text
    // that has either is not read for code spans at all: GitHub may pair its backticks differently from this tool.
    const TRICKS = ['see \\`ping @owner\\` now', 'note \\`Fixes #42\\` here', '`a\\` @owner `b` `c', '``` @owner `', 'two\nlines `x @owner\ny`', 'thanks _@owner_', 'checked <!-- ` --> @owner <!-- ` -->', '<a title="`"> @owner <a title="`">'];
    const LIVE = /(?<![A-Za-z0-9])@owner/;

    it('neutralises a mention or a closing keyword after an escaped backtick or inside a backtick run, in a list and alone', () => {
      const root = project({ externals: OPEN3 });
      const lists = [TRICKS, ...TRICKS.map((trick) => [trick, 'a fine `@simp` span'])];
      for (const claims of lists) {
        for (const full of [false, true]) {
          const md = api.rulingList({ projectRoot: root, notes: writeNotes(root, { claims: { a: claims } }), full }).markdown;
          assert.doesNotMatch(md, LIVE, claims.join(' | '));
          assert.doesNotMatch(md, CLOSING_BEFORE_NUMBER, claims.join(' | '));
          assert.doesNotMatch(md.replace(/`[^`\n]*`/g, ''), MENTION, 'outside the code spans that are kept');
        }
      }
      for (const questions of lists) {
        const notes = writeNotes(root, { reviews: { 'Demo/Specs/Hmac.lean': { ownerQuestions: questions, briefChanges: questions } } });
        for (const full of [false, true]) {
          const md = api.trustSection({ projectRoot: root, commit: COMMIT, notes, full }).markdown;
          assert.doesNotMatch(md, LIVE, questions.join(' | '));
          assert.doesNotMatch(md, CLOSING_BEFORE_NUMBER, questions.join(' | '));
          assert.doesNotMatch(md.replace(/`[^`\n]*`/g, ''), MENTION, 'outside the code spans that are kept');
        }
      }
      for (const label of TRICKS) {
        const md = api.trustSection({ projectRoot: project({ receipt: { accepted: false, label } }), commit: COMMIT }).markdown;
        assert.doesNotMatch(md, MENTION, label);
        assert.doesNotMatch(md, CLOSING_BEFORE_NUMBER, label);
      }
    });

    it('keeps a code span next to a comparison such as x < y', () => {
      const root = project({ externals: OPEN3 });
      const md = api.rulingList({ projectRoot: root, notes: writeNotes(root, { claims: { a: ['holds when x < y for `@[step]`'] } }) }).markdown;
      assert.ok(md.includes('holds when x < y for `@[step]`'));
    });

    it('keeps a code span after a backslash that is itself escaped', () => {
      const root = project({ externals: OPEN3 });
      const claim = 'keep \\\\`@[step]` and \\\\`@Nat.add`, ping @someone';
      const md = api.rulingList({ projectRoot: root, notes: writeNotes(root, { claims: { a: [claim] } }) }).markdown;
      assert.ok(md.includes('keep \\\\`@[step]` and \\\\`@Nat.add`, ping @' + ZW + 'someone'), md);
      const notes = writeNotes(root, { reviews: { 'Demo/Specs/Hmac.lean': { ownerQuestions: [claim], briefChanges: [] } } });
      assert.ok(api.trustSection({ projectRoot: root, commit: COMMIT, notes }).markdown.includes('keep \\\\`@[step]` and \\\\`@Nat.add`, ping @' + ZW + 'someone'));
    });

    it('leaves a Lean attribute or an explicit application in a closed code span alone', () => {
      const root = project({ externals: OPEN3 });
      const notes = writeNotes(root, { claims: { a: ['uses `@[step]` and `@Nat.add`, and @someone', '`@[simp]` lemma'] } });
      for (const full of [false, true]) {
        const md = api.rulingList({ projectRoot: root, notes, full }).markdown;
        assert.ok(md.includes('`@[step]` and `@Nat.add`, and @' + ZW + 'someone; `@[simp]` lemma'), md);
      }
    });

    it('trusts no code span in a text with an unpaired backtick, alone or in a list', () => {
      const root = project({ externals: OPEN3 });
      const alone = writeNotes(root, { claims: { a: ['one ` then @someone and `x`'] } });
      assert.doesNotMatch(api.rulingList({ projectRoot: root, notes: alone }).markdown, MENTION);
    });

    it('trusts no code span in a list of texts when one text has an unpaired backtick', () => {
      const root = project({ externals: OPEN3 });
      const notes = writeNotes(root, { claims: { a: ['one ` alone', 'then `@simp` and @someone'] } });
      const md = api.rulingList({ projectRoot: root, notes }).markdown;
      assert.doesNotMatch(md, MENTION);
    });

    it('says "no URL recorded" for a proof pull request without a URL, and never prints null or undefined', () => {
      const retired = record('gone', 'external', 'retired', 'core::gone', 'demo.core.gone', { decision: { evidence: 'x' }, reason: undefined, claimedBehaviour: undefined });
      const result = api.trustSection({ projectRoot: project({ externals: [...EXTERNALS, retired], extraction: ['demo::kept::f'] }), commit: COMMIT });
      for (const full of [false, true]) {
        const md = api.renderTrust({ ...result, recordedProofPr: { head: COMMIT, url: null, branch: 'proofs' }, mergedProofPr: { mergeCommit: null } }, { full });
        assert.match(md, /Recorded proof pull request: no URL recorded \(branch `proofs`\)\./);
        assert.match(md, /Recorded merge of the proof pull request: no merge commit recorded\./);
        assert.doesNotMatch(md, /null|undefined/);
        const bare = api.renderTrust({ ...result, recordedProofPr: { head: null, url: null, branch: null } }, { full });
        assert.match(bare, /Recorded proof pull request: no URL recorded\.\nRecorded proof pull request head: no head recorded\./);
        assert.doesNotMatch(bare, /null|undefined/);
        assert.doesNotMatch(result.markdown, /null|undefined/);
      }
      const open = record('open-one', 'external', 'open', 'core::o', 'demo.o', { claimedBehaviour: undefined, reason: undefined });
      for (const full of [false, true]) assert.doesNotMatch(api.rulingList({ projectRoot: project({ externals: [open] }), full }).markdown, /null|undefined/);
    });

    it('renders a proof PR recorded by the engine with no URL as "no URL recorded", without refusing the record', () => {
      const root = project();
      const sha = gitify(root);
      const engine = (...args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'fvs-auto.mjs'), ...args], { encoding: 'utf8' });
      const recorded = engine('record-pr', '--project-root', root, '--kind', 'proof', '--branch', 'proofs', '--head', sha);
      assert.equal(recorded.status, 0, recorded.stdout + recorded.stderr);
      assert.equal('url' in JSON.parse(fs.readFileSync(path.join(root, '.formalising', 'auto-fv', 'specs.json'), 'utf8')).prs.at(-1), false, 'the record holds no URL key');
      const trust = spawnSync(process.execPath, [SCRIPT, 'trust', '--project-root', root, '--commit', sha], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      assert.equal(trust.status, 0, trust.stdout + trust.stderr);
      assert.doesNotMatch(trust.stdout + trust.stderr, /trust-record-invalid/);
      assert.match(trust.stdout, /Recorded proof pull request: no URL recorded \(branch \`proofs\`\)\./);
      assert.doesNotMatch(trust.stdout, /null|undefined/);
    });

    it('shows the flags the build check raised as a whole', () => {
      const md = api.trustSection({ projectRoot: project({ receipt: { flags: ['a_spec uses native_decide'] } }), commit: COMMIT }).markdown;
      assert.match(md, /Flags the build check raised: a_spec uses native_decide\./);
    });
  });

  // The default text stays within 45,000 bytes, measured on what the command prints. What the owner must see is
  // never cut, and the complete text is one flag away.
  describe('size of the default text', () => {
    const LIMIT = 45000;
    const cli = (command, ...args) => spawnSync(process.execPath, [SCRIPT, command, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const outDir = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-trust-out-')); roots.push(dir); return dir; };
    const ruled = (n, extra = () => ({})) => Array.from({ length: n }, (_, i) => record('ext-' + i, 'external', 'open', 'libcrux_dep::module' + (i % 7) + '::function_' + i, 'demo.dep.function_' + i + ' (axiom)',
      { claimedBehaviour: 'function_' + i + ' returns the digest of its input without reading other state and never panics below the size limit', reason: 'published crate, not extracted at the pin', ...extra(i) }));
    const BAD = String.fromCharCode(0xfffd);

    it('keeps 120 open records within the limit, prints the choices once, and shows every record', (t) => {
      const externals = ruled(120);
      const root = project({ externals: [...externals, record('blk', 'external', 'blocked', 'core::b', 'demo.b'), record('old', 'external', 'retired', 'core::r', 'demo.r', { decision: { by: 'owner', at: '2026-11-18' } })], extraction: ['demo::kept::f'] });
      const notes = writeNotes(root, { claims: Object.fromEntries(externals.filter((_, i) => i % 2 === 0).map((r) => [r.id, ['claim about ' + r.id, 'a second claim']])) });
      const run = cli('rulings', '--project-root', root, '--notes', notes);
      assert.equal(run.status, 0, run.stderr);
      assert.ok(Buffer.byteLength(run.stdout) <= LIMIT, String(Buffer.byteLength(run.stdout)));
      t.diagnostic('120 open records: compact ' + Buffer.byteLength(run.stdout) + ' bytes');
      for (const r of externals) assert.ok(run.stdout.includes('| `' + r.id + '` |'), r.id);
      assert.equal(run.stdout.split('Accept it as a named assumption').length - 1, 1);
      assert.equal(run.stdout.split('NOT STATED').length - 1, 60);
      assert.match(run.stdout, /Blocked records, on which the run stops until you decide: `blk`\./);
      assert.match(run.stdout, /1 are retired/);
      const full = cli('rulings', '--project-root', root, '--notes', notes, '--full');
      assert.equal(full.status, 0, full.stderr);
      assert.equal(full.stdout.split('Accept it as a named assumption').length - 1, 120, 'the complete text keeps the choices under each record');
      t.diagnostic('120 open records: complete ' + Buffer.byteLength(full.stdout) + ' bytes');
      assert.ok(full.stdout.includes('### `ext-119`'));
    });

    it('shortens long text between characters, says how much, and keeps every record id', () => {
      const long = ' é字🙂'.repeat(500);
      const externals = ruled(120, () => ({ claimedBehaviour: long, reason: long }));
      const run = cli('rulings', '--project-root', project({ externals }));
      assert.equal(run.status, 0, run.stderr);
      assert.ok(Buffer.byteLength(run.stdout) <= LIMIT);
      assert.equal(Buffer.from(run.stdout, 'utf8').toString('utf8'), run.stdout);
      assert.ok(!run.stdout.includes(BAD));
      for (const r of externals) assert.ok(run.stdout.includes('| `' + r.id + '` |'));
      assert.match(run.stdout, /\d+ texts in this table are shortened; run the command again with --full/);
    });

    it('fails when the records alone are over the limit, and with --full-out prints a notice with the counts instead', () => {
      const externals = ruled(200).map((r, i) => ({ ...r, id: 'ext-' + String(i).padStart(3, '0') + '-' + 'x'.repeat(250) }));
      const root = project({ externals });
      const refused = cli('rulings', '--project-root', root);
      assert.equal(refused.status, 7);
      assert.equal(JSON.parse(refused.stdout).code, 'bundle-too-large');
      assert.match(JSON.parse(refused.stdout).message, /--full-out FILE/);
      const target = path.join(outDir(), 'rulings.md');
      const notice = cli('rulings', '--project-root', root, '--full-out', target);
      assert.equal(notice.status, 0, notice.stderr);
      assert.match(notice.stdout, /INCOMPLETE: do not paste this text/);
      assert.match(notice.stdout, /200 claims are open/);
      assert.ok(Buffer.byteLength(notice.stdout) <= LIMIT);
      const written = fs.readFileSync(target, 'utf8');
      for (const r of externals) assert.ok(written.includes('### `' + r.id + '`'));
    });

    // 266 statements in 38 spec files and 60 records, with one of every part that must never be cut.
    const bigTrust = ({ question = null } = {}) => {
      const externals = Array.from({ length: 60 }, (_, i) => record('rec-' + i, 'external', i === 0 ? 'open' : i === 1 ? 'blocked' : i === 2 ? 'retired' : 'assumption-accepted',
        'libcrux_dep::m' + (i % 5) + '::fn_' + i, 'demo.dep.m' + (i % 5) + '.fn_' + i + ' (axiom)'));
      const files = {};
      for (let i = 0; i < 38; i++) {
        files['Demo/Specs/F' + i + '.lean'] = Array.from({ length: 7 }, (_, j) => {
          const k = (i * 7 + j) % 60, name = 's_' + i + '_' + j;
          const axioms = ['dep.m' + (k % 5) + '.fn_' + k, 'dep.m' + ((k + 1) % 5) + '.fn_' + ((k + 1) % 60)];
          if (i === 1 && j === 0) return statement(name, axioms, { flags: ['native_decide'] });
          if (i === 2 && j === 0) return statement(name, axioms, { status: 'failing', reason: 'sorry' });
          if (i === 3 && j === 0) return statement(name, [...axioms, 'Unrecorded.mystery_axiom']);
          return statement(name, axioms);
        });
      }
      const root = project({ files, externals, receipt: { flags: ['s_1_0 uses native_decide'] }, extraction: ['demo::kept::f'] });
      const sha = gitify(root, { change: 'Demo/Specs/F4.lean' });
      const reviews = question === null ? null : Object.fromEntries(Object.keys(files).map((f) => [f, { ownerQuestions: [question, question], briefChanges: [question] }]));
      return { root, sha, notes: reviews && writeNotes(root, { reviews }) };
    };

    it('keeps 266 statements within the limit and shows every part that must not be cut', (t) => {
      const { root, sha } = bigTrust();
      const run = cli('trust', '--project-root', root, '--commit', sha);
      assert.equal(run.status, 0, run.stderr);
      const md = run.stdout;
      assert.ok(Buffer.byteLength(md) <= LIMIT, String(Buffer.byteLength(md)));
      t.diagnostic('266 statements: compact ' + Buffer.byteLength(md) + ' bytes');
      assert.match(md, /Not built: `s_2_0`\./, 'an unbuilt statement');
      assert.match(md, /\| `rec-0` \| [^\n]* \| open \|/, 'an open record');
      assert.match(md, /\| `rec-1` \| [^\n]* \| blocked \|/, 'a blocked record');
      assert.match(md, /\| `rec-2` \| [^\n]* \| retired, still in an axiom list: UNRESOLVED \|/, 'a retired record that is still reached');
      assert.match(md, /### Axioms no record names\n\n`Unrecorded\.mystery_axiom`\./, 'an unnamed axiom');
      assert.match(md, /\| s_1_0 \| Demo\/Specs\/F1\.lean \| native_decide \|/, 'a flagged statement');
      assert.match(md, /Flags the build check raised: s_1_0 uses native_decide\./);
      assert.match(md.split('\n').find((line) => line.startsWith('| Demo/Specs/F4.lean')), /CHANGED SINCE REVIEW/);
      assert.equal(md.split('\n').filter((line) => /^\| Demo\/Specs\/F\d+\.lean \| \d+ \|/.test(line)).length, 38 * 2, 'a row per spec file in the review table and in the per spec file table');
      assert.ok(md.includes('NOT STATED'));
      for (let i = 3; i < 60; i++) assert.ok(md.includes('`rec-' + i + '`'), 'accepted records are listed by id');
      assert.doesNotMatch(md, /### Per statement/);
      const full = cli('trust', '--project-root', root, '--commit', sha, '--full');
      assert.equal(full.status, 0, full.stderr);
      for (let i = 0; i < 38; i++) for (let j = 0; j < 7; j++) assert.ok(full.stdout.includes('| s_' + i + '_' + j + ' |'), 's_' + i + '_' + j);
      t.diagnostic('266 statements: complete ' + Buffer.byteLength(full.stdout) + ' bytes');
      assert.ok(Buffer.byteLength(full.stdout) > Buffer.byteLength(md));
      const json = JSON.parse(cli('trust', '--project-root', root, '--commit', sha, '--format', 'json').stdout);
      assert.equal(json.statements.length, 266, 'the record keeps every statement');
      assert.equal(json.markdown, md);
    });

    it('writes the complete text to a new file with --full-out, never over a file, and nothing else', () => {
      const { root, sha } = bigTrust();
      const before = snapshot(root);
      const target = path.join(outDir(), 'trust.md');
      const run = cli('trust', '--project-root', root, '--commit', sha, '--full-out', target);
      assert.equal(run.status, 0, run.stderr);
      assert.ok(Buffer.byteLength(run.stdout) <= LIMIT);
      assert.deepEqual(snapshot(root), before, 'the project is untouched');
      const written = fs.readFileSync(target, 'utf8');
      assert.equal(written, cli('trust', '--project-root', root, '--commit', sha, '--full').stdout);
      const again = cli('trust', '--project-root', root, '--commit', sha, '--full-out', target);
      assert.equal(again.status, 7);
      assert.equal(JSON.parse(again.stdout).code, 'bundle-usage');
      assert.equal(fs.readFileSync(target, 'utf8'), written, 'the file is as it was');
      assert.equal(cli('trust', '--project-root', root, '--commit', sha, '--full', '--full').status, 7);
      assert.equal(cli('trust', '--project-root', root, '--commit', sha, '--full', 'x').status, 7);
    });

    it('shortens the caller\'s long questions, says how many, and keeps the markers', () => {
      const { root, sha, notes } = bigTrust({ question: 'Should the cumulative limit overflow panic? ' + 'é字🙂 '.repeat(120) });
      const run = cli('trust', '--project-root', root, '--commit', sha, '--notes', notes);
      assert.equal(run.status, 0, run.stderr);
      assert.ok(Buffer.byteLength(run.stdout) <= LIMIT, String(Buffer.byteLength(run.stdout)));
      assert.match(run.stdout, /\d+ items in this text are shortened or not listed; the complete text holds them\./);
      assert.match(run.stdout, /CHANGED SINCE REVIEW/);
      assert.match(run.stdout, /\| `rec-0` \|/);
      assert.equal(Buffer.from(run.stdout, 'utf8').toString('utf8'), run.stdout);
      assert.ok(!run.stdout.includes(BAD));
      const full = cli('trust', '--project-root', root, '--commit', sha, '--notes', notes, '--full');
      assert.ok(full.stdout.includes('é字🙂 '.repeat(120).trim()), 'the complete text keeps the whole question');
    });

    it('fails when the parts that must not be cut are over the limit, and with --full-out prints a notice with the counts', () => {
      const unnamed = Array.from({ length: 3000 }, (_, i) => 'Unrecorded.axiom_' + i);
      const files = { 'Demo/Specs/Hmac.lean': [statement('big_spec', unnamed), statement('bad_spec', ['x.y'], { status: 'failing', reason: 'sorry' })] };
      const root = project({ files, externals: [record('free-one', 'external', 'open', 'core::free', 'demo.core.free')] });
      const refused = cli('trust', '--project-root', root, '--commit', COMMIT);
      assert.equal(refused.status, 7);
      assert.equal(JSON.parse(refused.stdout).code, 'bundle-too-large');
      const target = path.join(outDir(), 'trust.md');
      const notice = cli('trust', '--project-root', root, '--commit', COMMIT, '--full-out', target);
      assert.equal(notice.status, 0, notice.stderr);
      assert.match(notice.stdout, /INCOMPLETE: do not paste this text/);
      assert.match(notice.stdout, /Not shown: 1 open, blocked or reached retired records; 3000 axioms no record names; 1 statements not built; 0 flagged statements; 0 flags the build check raised; 0 ambiguous axioms; 0 spec files changed since their review; 1 spec file rows whose qualifications are NOT STATED\./);
      const json = cli('trust', '--project-root', root, '--commit', COMMIT, '--format', 'json');
      assert.equal(json.status, 0, 'a JSON record is not bounded, so it is not refused');
      assert.ok(JSON.parse(json.stdout).markdown.includes('`Unrecorded.axiom_2999`'));
      assert.ok(Buffer.byteLength(notice.stdout) < 2000);
      assert.ok(fs.readFileSync(target, 'utf8').includes('`Unrecorded.axiom_2999`'));
    });

    it('keeps the notice for 200 blocked records with long ids within the limit', (t) => {
      const externals = ruled(200).map((r, i) => ({ ...r, id: 'blk-' + String(i).padStart(3, '0') + '-' + 'x'.repeat(250), status: 'blocked', decision: { by: 'owner', at: '2026-11-18', evidence: 'ruling' } }));
      const root = project({ externals });
      const refused = cli('rulings', '--project-root', root);
      assert.equal(refused.status, 7);
      assert.equal(JSON.parse(refused.stdout).code, 'bundle-too-large');
      const target = path.join(outDir(), 'blocked.md');
      const notice = cli('rulings', '--project-root', root, '--full-out', target);
      assert.equal(notice.status, 0, notice.stderr);
      t.diagnostic('200 blocked records with long ids: notice ' + Buffer.byteLength(notice.stdout) + ' bytes');
      assert.ok(Buffer.byteLength(notice.stdout) <= LIMIT);
      assert.match(notice.stdout, /0 claims are open \(0 of them with the claims that rest on them NOT STATED\) and 200 records are blocked\./);
      assert.ok(fs.readFileSync(target, 'utf8').includes('blk-199-'));
    });

    it('keeps the notice within the limit when the build check label is huge, and clips the label', (t) => {
      const label = 'é字🙂'.repeat(10000);
      const root = project({ receipt: { accepted: false, label } });
      const refused = cli('trust', '--project-root', root, '--commit', COMMIT);
      assert.equal(refused.status, 7);
      assert.equal(JSON.parse(refused.stdout).code, 'bundle-too-large');
      const target = path.join(outDir(), 'label.md');
      const notice = cli('trust', '--project-root', root, '--commit', COMMIT, '--full-out', target);
      assert.equal(notice.status, 0, notice.stderr);
      t.diagnostic('huge build check label: notice ' + Buffer.byteLength(notice.stdout) + ' bytes');
      assert.ok(Buffer.byteLength(notice.stdout) <= LIMIT);
      assert.ok(Buffer.byteLength(notice.stdout) < 2000);
      assert.match(notice.stdout, /Build check: [é字🙂]+…\./u);
      assert.equal(Buffer.from(notice.stdout, 'utf8').toString('utf8'), notice.stdout);
      assert.ok(fs.readFileSync(target, 'utf8').includes(label));
    });

    it('counts an omitted review row that is not a pass and has NOT STATED lists', () => {
      const files = { 'Demo/Specs/Hmac.lean': [statement('big_spec', Array.from({ length: 3000 }, (_, i) => 'Unrecorded.axiom_' + i))] };
      const root = project({ files, externals: [], verdict: 'changes' });
      const notice = cli('trust', '--project-root', root, '--commit', COMMIT, '--full-out', path.join(outDir(), 'changes.md'));
      assert.equal(notice.status, 0, notice.stderr);
      assert.match(notice.stdout, /3000 axioms no record names;[^\n]*; 1 spec file rows whose qualifications are NOT STATED\./);
    });
  });
});
