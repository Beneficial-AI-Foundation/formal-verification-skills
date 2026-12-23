'use strict';
// The reviewer evaluation harness in eval/spec-review: baseline pins, fixture checks, prompts and grading.
// The fixtures are synthetic, so these tests say nothing about the accuracy of a live reviewer.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const EVAL = path.join(ROOT, 'eval', 'spec-review');
const HARNESS = path.join(EVAL, 'harness.mjs');
const FIXTURES = path.join(EVAL, 'fixtures');
const BASELINE = path.join(EVAL, 'baseline-dae4e35.json');

const readJSON = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJSON = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const suitePath = (name) => path.join(FIXTURES, 'synthetic-responses', `${name}.json`);
const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-12, `${message ?? 'value'}: ${actual}, expected ${expected}`);

let harness, manifest;
before(async () => {
  harness = await import(pathToFileURL(HARNESS).href);
  manifest = harness.loadFixtures(FIXTURES);
});

function withTemp(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-spec-review-eval-'));
  try { return run(directory); } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

function withFixtureCopy(run) {
  return withTemp((directory) => {
    const copy = path.join(directory, 'fixtures');
    fs.cpSync(FIXTURES, copy, { recursive: true });
    return run(copy);
  });
}

// Edits one JSON fixture and pins the new hash, so that only the content rules can reject it.
function editPinned(copy, file, edit) {
  const full = path.join(copy, file), value = readJSON(full);
  edit(value);
  writeJSON(full, value);
  const pins = readJSON(path.join(copy, 'manifest.json'));
  pins.files[file] = sha256(fs.readFileSync(full));
  writeJSON(path.join(copy, 'manifest.json'), pins);
}

// A copy of the set in which the clamp family is held out. `held` lists its packet ids.
function withMixedCopy(run) {
  return withFixtureCopy((copy) => {
    const file = path.join(copy, 'manifest.json'), edited = readJSON(file);
    const heldout = edited.packets.filter((entry) => entry.family === 'bounded_clamp');
    for (const entry of heldout) entry.split = 'heldout';
    writeJSON(file, edited);
    return run(copy, heldout.map((entry) => entry.id));
  });
}
const HELD_OUT = /bounded_clamp__|clampKey|clamp_key|clamp-invariant|valid_alternative/i;

// Records each edited text again, as a new reviewer run would. The adjudications keep the hash of the old text.
function grade(name, edit = () => {}) {
  const responses = readJSON(suitePath(name));
  edit(responses);
  for (const response of responses.responses) response.responseSha256 = sha256(response.text ?? '');
  return harness.gradeRun({ responses, manifest, workflow: name.split('.')[1] });
}

const rowOf = (graded, id) => graded.rows.find((row) => row.packetId === id);
const setText = (run, id, text) => { run.responses.find((response) => response.packetId === id).text = text; };
const packetOf = (id) => structuredClone(manifest.packets.find((entry) => entry.id === id).packetData);
const fcReport = (findings, verdict) => `# FC Specification Review\n\n## Findings\n\n${findings}\n\n## Coverage\n\nAll.\n\nVERDICT: ${verdict}`;
const FINDING = '### F-1 — MINOR\nClass: CONTENT\nClaim: c\nEvidence: e\nSuggested change: s';

describe('reviewer baseline', () => {
  it('pins the reviewer files of the baseline commit', (t) => {
    const result = harness.verifyBaselineAgainstGit(ROOT, BASELINE);
    if (result.status === 'unavailable') return t.skip(result.reason);
    assert.equal(result.status, 'match');
    // Checked again without the harness, so that a fault in its own Git reader cannot hide a wrong pin.
    const { files } = readJSON(BASELINE);
    assert.deepEqual(files.map((file) => file.path), harness.REVIEWER_FILES);
    for (const file of files) {
      const blob = execFileSync('git', ['-C', ROOT, 'show', `${harness.BASELINE_REF}:${file.path}`], { maxBuffer: 1 << 26 });
      assert.deepEqual([sha256(blob), blob.length], [file.sha256, file.bytes], file.path);
    }
  });

  it('is reproduced exactly from the baseline commit', (t) => {
    if (harness.verifyBaselineAgainstGit(ROOT, BASELINE).status === 'unavailable') return t.skip('the baseline commit is not in this checkout');
    assert.deepEqual(harness.snapshotBaseline(ROOT, { gitRef: harness.BASELINE_REF }), readJSON(BASELINE));
  });

  it('reports a changed pin, a missing pin and an unknown commit', (t) => {
    if (harness.verifyBaselineAgainstGit(ROOT, BASELINE).status === 'unavailable') return t.skip('the baseline commit is not in this checkout');
    withTemp((directory) => {
      const file = path.join(directory, 'baseline.json');
      const check = (edit) => {
        const baseline = readJSON(BASELINE);
        edit(baseline.files);
        writeJSON(file, baseline);
        const result = harness.verifyBaselineAgainstGit(ROOT, file);
        assert.equal(result.status, 'mismatch');
        return result.files.filter((entry) => !entry.match).map((entry) => entry.path);
      };
      assert.deepEqual(check((files) => { files[0].sha256 = '0'.repeat(64); }), [harness.REVIEWER_FILES[0]]);
      assert.deepEqual(check((files) => { files.pop(); }), [harness.REVIEWER_FILES.at(-1)]);
    });
    assert.equal(harness.verifyBaselineAgainstGit(ROOT, BASELINE, 'no-such-ref').status, 'unavailable');
    assert.throws(() => harness.verifyBaselineAgainstGit(ROOT, BASELINE, '--output=x'), /invalid Git ref/);
  });

  it('stays out of the npm package and the plugin', () => {
    assert.deepEqual(require('../package.json').files.filter((entry) => /^(?:\.\/)?eval\b|^[.*]/.test(entry)), []);
    assert.equal(fs.existsSync(path.join(ROOT, 'plugins', 'fvs', 'eval')), false);
  });

  it('contains no path of a development machine', () => {
    const machinePath = new RegExp(['/Us' + 'ers/', '/ho' + 'me/', '/private' + '/tmp/'].join('|'));
    const files = [BASELINE, path.join(EVAL, 'README.md'), __filename,
      ...['.', 'packets', 'labels', 'synthetic-responses'].flatMap((folder) => fs.readdirSync(path.join(FIXTURES, folder))
        .filter((name) => name.endsWith('.json')).map((name) => path.join(FIXTURES, folder, name)))];
    for (const file of files) assert.doesNotMatch(fs.readFileSync(file, 'utf8'), machinePath, path.relative(ROOT, file));
  });
});

describe('fixture validation', () => {
  it('accepts the checked-in set', () => {
    const result = harness.validateFixtures(FIXTURES);
    assert.deepEqual(result.errors, []);
    assert.equal(result.ok, true);
    assert.equal(result.packets, 13);
    assert.deepEqual(result.families, ['bounded_clamp', 'missing_evidence_controls', 'nonvacuity_suite']);
  });

  it('rejects a changed file, an unpinned file and a missing file', () => {
    withFixtureCopy((copy) => {
      const file = 'packets/bounded_clamp__original_good.json';
      fs.appendFileSync(path.join(copy, file), '\n');
      writeJSON(path.join(copy, 'packets', 'extra.json'), {});
      fs.rmSync(path.join(copy, 'synthetic-responses', 'ideal.fc.json'));
      const { ok, errors } = harness.validateFixtures(copy);
      assert.equal(ok, false);
      assert.equal(errors.length, 3);
      assert.ok(errors.some((error) => error.startsWith(`${file}: SHA-256 is `)));
      assert.ok(errors.includes('packets/extra.json: not pinned in the manifest'));
      assert.ok(errors.some((error) => /ideal\.fc\.json: ENOENT/.test(error)));
      assert.throws(() => harness.loadFixtures(copy), /invalid fixtures/);
    });
  });

  it('rejects a family in two splits', () => {
    withFixtureCopy((copy) => {
      const file = path.join(copy, 'manifest.json'), edited = readJSON(file);
      edited.packets.find((entry) => entry.id === 'bounded_clamp__valid_alternative').split = 'heldout';
      writeJSON(file, edited);
      assert.deepEqual(harness.validateFixtures(copy).errors, ['family bounded_clamp is in more than one split']);
    });
  });

  it('rejects reviewer-visible text that carries history or the answer', () => {
    const id = 'bounded_clamp__original_good';
    for (const [text, leak] of [
      ['Last changed 2026-05-04.', 'commit date'],
      ['Date: Mon May 4', 'commit date'],
      ['See commit dae4e35.', 'commit hash'],
      ['reviewer@example.org', 'author email'],
      ['Reviewed-by: somebody', 'author line'],
      ['Fixes #12', 'fix note'],
      ['VERDICT: none', 'prior verdict'],
      ['The previous review accepted this.', 'prior verdict'],
      ['This is the defective one.', 'class name'],
      ['/Us' + 'ers/me/project', 'machine path'],
      [`From ${id}.`, 'packet id'],
    ]) {
      withFixtureCopy((copy) => {
        editPinned(copy, `packets/${id}.json`, (packet) => { packet.review.scope += `\n${text}`; });
        const { errors } = harness.validateFixtures(copy);
        assert.ok(errors.some((error) => error === `${id}: reviewer-visible text leaks ${leak === 'packet id' ? 'the' : 'a'} ${leak}`), `${text}: ${errors}`);
      });
    }
  });

  it('rejects unknown packet fields and labels that do not fit their class', () => {
    withFixtureCopy((copy) => {
      editPinned(copy, 'packets/bounded_clamp__original_good.json', (packet) => { packet.review.verdictHint = 'x'; });
      editPinned(copy, 'labels/bounded_clamp__defective_missing_clamp.json', (label) => { label.expected.auto = ['BLOCKED']; });
      const { errors } = harness.validateFixtures(copy);
      assert.deepEqual(errors, [
        'bounded_clamp__defective_missing_clamp: expected verdicts do not fit the class and the workflows',
        'bounded_clamp__original_good: unknown review field verdictHint',
      ]);
    });
  });

  it('rejects the id and the label text of any packet of the set', () => {
    const [target, sibling] = ['nonvacuity__valid_accessor_rfl', 'bounded_clamp__defective_missing_clamp'];
    const label = (id) => manifest.packets.find((entry) => entry.id === id).labelData;
    const leanBlock = label(sibling).hiddenCheck.lean.split('\n\n').find((block) => block.startsWith('example'));
    for (const [text, message] of [
      [`See ${sibling}.`, `leaks the packet id ${sibling}`],
      [`See ${sibling.toUpperCase()}.`, `leaks the packet id ${sibling}`],
      [label(sibling).defect.id, `leaks label text of ${sibling}`],
      [label(sibling).defect.summary, `leaks label text of ${sibling}`],
      [label(sibling).hiddenCheck.lean, `leaks label text of ${sibling}`],
      [leanBlock.replace(/\s+/g, ' '), `leaks label text of ${sibling}`],
      ['The value r = 16385 satisfies the stated postcondition and violates G.', `leaks label text of ${sibling}`],
      ['Compare with `zeroFee`.', 'leaks label text of nonvacuity__defective_bind_propagation'],
      ['See zeroFee.', 'leaks label text of nonvacuity__defective_bind_propagation'],
      ["Not 'zeroFee', but Toy.zeroFee.", 'leaks label text of nonvacuity__defective_bind_propagation'],
      [label(target).hiddenCheck.description, `leaks label text of ${target}`],
    ]) {
      withFixtureCopy((copy) => {
        editPinned(copy, `packets/${target}.json`, (packet) => { packet.review.publicCases.push(text); });
        const { errors } = harness.validateFixtures(copy);
        assert.ok(errors.includes(`${target}: reviewer-visible text ${message}`), `${text}: ${errors}`);
      });
      const packet = packetOf(target);
      packet.review.publicCases.push(text);
      assert.throws(() => harness.buildPrompt({ condition: 'plain', packet, workflow: 'auto', manifest }), (error) => error.message.includes(message), text);
    }
  });

  it('rejects each single declaration of a hidden check, and each name that it declares', () => {
    const lean = ['import Specs.Main', '', 'namespace Toy', '',
      '/-- The first theorem. -/', '@[simp] theorem hidden_first (n : UInt8) : n &&& 0 = 0 := by', '  bv_decide',
      'private theorem hiddenSecond', '    (n : UInt8) : n ||| 0 = n := by', '  bv_decide',
      'example : (3 : Nat) + 4 = 7 := rfl', 'example : (5 : Nat) + 6 = 11 := rfl',
      'structure Probe where', '  value : Nat', '', 'end Toy', ''].join('\n');
    const [target, sibling] = ['nonvacuity__valid_accessor_rfl', 'bounded_clamp__original_good'];
    const errorsWith = (text) => withFixtureCopy((copy) => {
      editPinned(copy, `labels/${sibling}.json`, (label) => { label.hiddenCheck.lean = lean; });
      editPinned(copy, `packets/${target}.json`, (packet) => { packet.review.publicCases.push(text); });
      return harness.validateFixtures(copy).errors;
    });
    for (const text of [
      '@[simp] theorem hidden_first (n : UInt8) : n &&& 0 = 0 := by\n  bv_decide',
      'example : (3 : Nat) + 4 = 7 := rfl',
      'example : (5 : Nat) + 6 = 11 := rfl',
      'example : (5 : Nat) + 6 = 11',
      '(n : UInt8) : n ||| 0 = n',
      'See hidden_first.',
      '(`Toy.hiddenSecond`)',
      'A value of type Probe.',
    ]) assert.deepEqual(errorsWith(text), [`${target}: reviewer-visible text leaks label text of ${sibling}`], text);
    // Only whole identifiers count, and the frame of a Lean file is no secret.
    for (const text of ['hidden_firstly, Probes and unhiddenSecond', 'import Specs.Main\n\nnamespace Toy']) assert.deepEqual(errorsWith(text), [], text);
  });

  it('splits adjacent declarations of a hidden check whatever their modifiers', () => {
    const [target, sibling] = ['nonvacuity__valid_accessor_rfl', 'bounded_clamp__original_good'];
    const errorsWith = (lean, text) => withFixtureCopy((copy) => {
      editPinned(copy, `labels/${sibling}.json`, (label) => { label.hiddenCheck.lean = lean; });
      editPinned(copy, `packets/${target}.json`, (packet) => { packet.review.publicCases.push(text); });
      return harness.validateFixtures(copy).errors;
    });
    const leak = [`${target}: reviewer-visible text leaks label text of ${sibling}`];
    const [first, second] = ['public theorem hiddenFirst : 1 = 1 := rfl', 'public theorem hiddenSecond : 2 = 2 := rfl'];
    for (const text of ['See hiddenFirst.', 'See hiddenSecond.', first, second]) assert.deepEqual(errorsWith(`${first}\n${second}\n`, text), leak, text);
    for (const modifiers of ['public', 'private', 'protected', 'noncomputable', 'partial', 'unsafe', 'scoped', 'local', 'meta', 'public meta', 'meta unsafe public',
      '@[simp] public', 'public @[simp]', '@[aesop safe [apply, cases]] public noncomputable', '@[simp]\npublic']) {
      for (const keyword of ['theorem', 'def', 'instance']) {
        const lean = `${modifiers} ${keyword} hiddenFirst : A := a\n${modifiers} ${keyword} hiddenSecond : B := b\n`;
        assert.deepEqual(errorsWith(lean, 'See hiddenSecond.'), leak, lean);
      }
    }
  });

  it('hashes the raw bytes of a fixture and refuses bytes that are not UTF-8', () => {
    withFixtureCopy((copy) => {
      const file = 'packets/bounded_clamp__original_good.json', full = path.join(copy, file);
      editPinned(copy, file, (packet) => { packet.review.scope += ' \uFFFD'; });
      assert.deepEqual(harness.validateFixtures(copy).errors.filter((error) => !error.startsWith('synthetic-responses/')), []);
      const bytes = fs.readFileSync(full), at = bytes.indexOf(Buffer.from([0xEF, 0xBF, 0xBD]));
      assert.ok(at > 0);
      const broken = Buffer.concat([bytes.subarray(0, at), Buffer.from([0xFF]), bytes.subarray(at + 3)]);
      assert.equal(broken.toString('utf8'), bytes.toString('utf8')); // a lenient decoder sees no difference
      fs.writeFileSync(full, broken);
      const refused = () => {
        const { ok, errors } = harness.validateFixtures(copy);
        assert.equal(ok, false);
        assert.ok(errors.some((error) => error.startsWith(`${file}: `) && /not valid/.test(error)), String(errors));
        assert.throws(() => harness.loadFixtures(copy), /invalid fixtures/);
      };
      refused();
      // Also when the manifest pins exactly these bytes.
      const pins = readJSON(path.join(copy, 'manifest.json'));
      pins.files[file] = sha256(broken);
      writeJSON(path.join(copy, 'manifest.json'), pins);
      refused();
    });
  });

  it('takes packets and labels only from their own folders, and hashes every one of them', () => {
    const id = 'bounded_clamp__defective_missing_clamp';
    for (const role of ['packet', 'label']) {
      for (const moved of [`synthetic-responses/${role}.json`, `${role}.json`, `other/${role}.json`]) {
        withFixtureCopy((copy) => {
          const file = path.join(copy, 'manifest.json'), edited = readJSON(file);
          const entry = edited.packets.find((item) => item.id === id), from = entry[role];
          fs.mkdirSync(path.dirname(path.join(copy, moved)), { recursive: true });
          fs.renameSync(path.join(copy, from), path.join(copy, moved));
          entry[role] = moved;
          edited.files[moved] = edited.files[from];
          delete edited.files[from];
          writeJSON(file, edited);
          assert.deepEqual(harness.validateFixtures(copy).errors, [`${id}: packet and label must be pinned files in packets/ and labels/`], moved);
        });
      }
    }
    withFixtureCopy((copy) => {
      const file = path.join(copy, 'manifest.json'), pins = readJSON(file);
      for (const pinned of pins.packets.flatMap((entry) => [entry.packet, entry.label])) {
        writeJSON(file, { ...pins, files: { ...pins.files, [pinned]: '0'.repeat(64) } });
        assert.notEqual(harness.validateFixtures(copy).manifestSha256, manifest.manifestSha256, pinned);
      }
    });
  });

  it('checks one split alone and says nothing about the files of the others', () => {
    withMixedCopy((copy, held) => {
      assert.deepEqual(harness.validateFixtures(copy).errors, []);
      const { manifestSha256 } = harness.loadFixtures(copy);
      // Every kind of fault at once in the held-out files.
      fs.appendFileSync(path.join(copy, 'packets', `${held[0]}.json`), 'x');
      fs.rmSync(path.join(copy, 'labels', `${held[1]}.json`));
      writeJSON(path.join(copy, 'labels', `${held[2]}.json`), { class: 'clampKey' });
      writeJSON(path.join(copy, 'packets', `${held[2]}_extra.json`), {});
      const dev = harness.validateFixtures(copy, { split: 'dev' });
      assert.deepEqual(dev, { ok: true, errors: [], manifestSha256, packets: 10, families: ['missing_evidence_controls', 'nonvacuity_suite'] });
      assert.doesNotMatch(JSON.stringify(harness.validateFixtures(copy, { split: 'heldout' }).errors), /nonvacuity|missing_evidence__/);
      assert.equal(harness.validateFixtures(copy).ok, false);

      const run = { ...readJSON(suitePath('ideal.auto')), manifestSha256 };
      const responses = path.join(copy, '..', 'run.json');
      const cli = (command, ...args) => spawnSync(process.execPath, [HARNESS, command, '--fixtures', copy, ...args], { encoding: 'utf8' });
      const grade = (...args) => cli('grade', '--workflow', 'auto', '--responses', responses, ...args);
      writeJSON(responses, run);
      for (const [result, message] of [[grade(), /more than one split/], [grade('--split', 'dev'), /is for no auto packet of split dev/]]) {
        assert.deepEqual([result.status, result.stdout], [1, '']);
        assert.match(result.stderr, message);
        assert.doesNotMatch(result.stderr, HELD_OUT);
      }
      writeJSON(responses, { ...run, responses: run.responses.filter(({ packetId }) => !held.includes(packetId)),
        adjudications: Object.fromEntries(Object.entries(run.adjudications).filter(([id]) => !held.includes(id))) });
      const graded = grade('--split', 'dev');
      assert.equal(graded.status, 0, graded.stderr);
      assert.doesNotMatch(graded.stdout, HELD_OUT);
      assert.equal(cli('validate-fixtures', '--split', 'dev').status, 0);

      // A fault in the manifest entries themselves is reported without the id, and a shared family by its name.
      const file = path.join(copy, 'manifest.json');
      const errorsAfter = (edit) => {
        const edited = readJSON(file), original = structuredClone(edited);
        edit(edited.packets.filter((entry) => entry.split === 'heldout'), edited);
        writeJSON(file, edited);
        const { errors } = harness.validateFixtures(copy, { split: 'dev' });
        writeJSON(file, original);
        assert.doesNotMatch(JSON.stringify(errors), HELD_OUT);
        return errors;
      };
      assert.deepEqual(errorsAfter((entries) => { for (const entry of entries) entry.split = 'held-out'; }), ['a packet outside split dev: split must be dev or heldout']);
      assert.deepEqual(errorsAfter(([entry], edited) => { edited.packets.push({ ...entry }); }), ['a packet outside split dev: listed twice']);
      assert.deepEqual(errorsAfter(([entry]) => { entry.label = entry.packet; }), ['a packet outside split dev: packet and label must be pinned files in packets/ and labels/']);
      assert.deepEqual(errorsAfter(([entry]) => { entry.family = 'nonvacuity_suite'; }), ['family nonvacuity_suite is in more than one split']);
      assert.throws(() => harness.loadFixtures(copy, { split: 'other' }), /no split other/);
    });
  });

  it('rejects labels whose class or verdicts are not strings', () => {
    const id = 'bounded_clamp__defective_missing_clamp';
    for (const [edit, message] of [
      [(label) => { label.class = ['defective']; delete label.defect; }, 'label class must be a string'],
      [(label) => { label.class = { toString: 'defective' }; }, 'label class must be a string'],
      [(label) => { delete label.class; }, 'label class must be a string'],
      [(label) => { label.expected.auto = 'CHANGES'; }, 'label expected must map each workflow to a list of verdict strings'],
      [(label) => { label.expected.auto = [['CHANGES']]; }, 'label expected must map each workflow to a list of verdict strings'],
      [(label) => { label.expected = null; }, 'label expected must map each workflow to a list of verdict strings'],
    ]) {
      withFixtureCopy((copy) => {
        editPinned(copy, `labels/${id}.json`, edit);
        const { errors, manifestSha256 } = harness.validateFixtures(copy);
        assert.deepEqual(errors, [`${id}: ${message}`]);
        // The grader checks the labels again, for a caller that did not use loadFixtures(): this manifest agrees with itself.
        const built = { ...structuredClone(manifest), manifestSha256 };
        const entry = built.packets.find((item) => item.id === id);
        entry.labelText = fs.readFileSync(path.join(copy, entry.label), 'utf8');
        entry.labelData = JSON.parse(entry.labelText);
        built.files[entry.label] = sha256(entry.labelText);
        assert.throws(() => harness.gradeRun({ responses: { ...readJSON(suitePath('ideal.auto')), manifestSha256 }, manifest: built, workflow: 'auto' }), new RegExp(`invalid labels:\\s+${id}: ${message}`));
      });
    }
    withFixtureCopy((copy) => {
      editPinned(copy, `packets/${id}.json`, (packet) => { packet.workflows = [['auto'], 'fc']; });
      assert.ok(harness.validateFixtures(copy).errors.includes(`${id}: packet workflows must list auto, fc or both`));
    });
    assert.throws(() => harness.gradeRun({ responses: { workflow: ['auto'] }, manifest, workflow: ['auto'] }), /workflow must be auto or fc/);
  });

  it('binds the bundled synthetic runs again, and only those', () => {
    withFixtureCopy((copy) => {
      const contents = () => ['manifest.json', ...Object.keys(manifest.files)].map((file) => fs.readFileSync(path.join(copy, file), 'utf8'));
      const before = contents();
      harness.bindSyntheticRuns(copy);
      assert.deepEqual(contents(), before);
      const run = path.join(copy, 'synthetic-responses', 'ideal.auto.json');
      writeJSON(run, { ...readJSON(run), synthetic: false });
      assert.throws(() => harness.bindSyntheticRuns(copy), /only a synthetic set/);
      fs.appendFileSync(path.join(copy, 'packets', 'bounded_clamp__original_good.json'), '\n');
      assert.throws(() => harness.bindSyntheticRuns(copy), /invalid fixtures/);
    });
  });

  it('never rewrites the provenance that a synthetic run claims', () => {
    for (const [claim, message] of [
      [{ liveReviewerRuns: 3 }, /synthetic run file cannot claim/],
      [{ expertAdjudicated: true }, /synthetic run file cannot claim/],
      [{ liveReviewerRuns: '0' }, /liveReviewerRuns must be a non-negative integer/],
      [{ liveReviewerRuns: undefined }, /liveReviewerRuns must be a non-negative integer/],
      [{ expertAdjudicated: 'no' }, /expertAdjudicated must be true or false/],
    ]) {
      withFixtureCopy((copy) => {
        // The last file in the order of the command, so a check during the writes would leave the others changed.
        const files = fs.readdirSync(path.join(copy, 'synthetic-responses')).sort().map((name) => path.join(copy, 'synthetic-responses', name));
        writeJSON(files.at(-1), { ...readJSON(files.at(-1)), ...claim });
        writeJSON(files[0], { ...readJSON(files[0]), manifestSha256: 'stale' });
        const contents = () => files.concat(path.join(copy, 'manifest.json')).map((file) => fs.readFileSync(file, 'utf8'));
        const before = contents();
        assert.throws(() => harness.bindSyntheticRuns(copy), message, JSON.stringify(claim));
        assert.deepEqual(contents(), before);
      });
    }
  });
});

describe('reviewer prompts', () => {
  const TAG = '<consequence_and_counterexample>';

  it('differ by condition and share the packet, verdicts and budget', () => {
    for (const workflow of ['auto', 'fc']) {
      const packet = manifest.packets.find((entry) => entry.id === 'bounded_clamp__defective_missing_clamp').packetData;
      const [plain, current, consequence] = harness.CONDITIONS.map((condition) => harness.buildPrompt({ condition, packet, workflow, manifest }));
      assert.deepEqual([plain, current, consequence].map((built) => built.condition), ['plain', 'fvs-current', 'fvs-consequence-counterexample']);
      assert.equal(new Set([plain, current, consequence].map((built) => built.promptSha256)).size, 3);
      assert.deepEqual([plain, current, consequence].map((built) => built.prompt.includes(TAG)), [false, false, true]);
      // What follows the budget line is the shared part: verdicts and packet.
      const shared = (built) => built.prompt.slice(built.prompt.indexOf('\n\nBudget: '));
      assert.ok(shared(plain).includes(harness.VERDICTS[workflow].join(' | ')));
      assert.equal(shared(current), shared(plain));
      assert.equal(shared(consequence), shared(plain));
      // The third condition is the second with one section added.
      const section = consequence.prompt.slice(consequence.prompt.indexOf(TAG), consequence.prompt.indexOf('\n\nBudget: '));
      assert.equal(consequence.prompt.replace(`${section}\n\n`, ''), current.prompt);
      assert.match(section, /counterexample proves that the contract is too weak/);
      assert.match(section, /failed proof attempt or a failed search is\s+inconclusive/);
    }
  });

  it('ask every condition for the report format that the grader needs', () => {
    const packet = packetOf('bounded_clamp__defective_missing_clamp');
    for (const condition of harness.CONDITIONS) {
      const { prompt } = harness.buildPrompt({ condition, packet, workflow: 'fc', manifest });
      const format = prompt.slice(prompt.indexOf('\n\nBudget: '), prompt.indexOf('\n\nThe packet below'));
      assert.match(format, /^## Findings$/m, condition);
      assert.match(format, /^### F-1 — <SEVERITY>$/m, condition);
      assert.match(format, /REVISE and APPROVE-WITH-EDITS need at least one finding/, condition);
      assert.match(format, /no text before the first finding and no other `###` heading/, condition);
      assert.match(format, /VERDICT: <VERDICT>/, condition);
    }
    // A report that follows these instructions and nothing else is a valid run.
    for (const verdict of ['REVISE', 'APPROVE-WITH-EDITS']) {
      assert.deepEqual(harness.parseVerdict(`## Findings\n\n### F-1 — MAJOR\nThe low bits are not constrained.\n\nVERDICT: ${verdict}`, 'fc'), { verdict });
    }
    for (const verdict of ['PASS', 'BLOCKED']) assert.deepEqual(harness.parseVerdict(`## Findings\n\nNone.\n\nVERDICT: ${verdict}`, 'fc'), { verdict });
  });

  it('need the manifest, unchanged since it was loaded', () => {
    const packet = packetOf('bounded_clamp__original_good');
    const build = (set) => harness.buildPrompt({ condition: 'plain', packet, workflow: 'auto', manifest: set });
    for (const set of [undefined, null, {}, { packets: [] }]) assert.throws(() => build(set), /manifest must come from loadFixtures/);
    for (const edit of [
      (set) => { set.packets[0].labelData.hiddenCheck.lean = ''; },
      (set) => { set.packets[1].packetData.review.scope += ' More.'; },
      (set) => { set.packets.shift(); },
      (set) => { set.synthetic = false; },
    ]) {
      const edited = structuredClone(manifest);
      edit(edited);
      assert.throws(() => build(edited), /changed after loadFixtures/, String(edit));
    }
  });

  it('come from one split at a time, and show nothing of the others', () => {
    withMixedCopy((copy, held) => {
      const mixed = harness.loadFixtures(copy);
      const packets = Object.fromEntries([['dev', 'nonvacuity__valid_accessor_rfl'], ['heldout', held[1]]].map(([split, id]) => [split, packetOf(id)]));
      const build = (packet, split, set = mixed) => harness.buildPrompt({ condition: 'plain', packet, workflow: 'auto', manifest: set, split });
      const refused = (run, message) => assert.throws(run, (error) => { assert.match(error.message, message); assert.doesNotMatch(error.message, HELD_OUT); return true; });
      for (const packet of Object.values(packets)) refused(() => build(packet), /more than one split; choose one of/);
      refused(() => build(packets.heldout, 'dev'), /not in split dev/);
      refused(() => build(packets.dev, 'heldout'), /not in split heldout/);
      for (const [split, packet] of Object.entries(packets)) assert.ok(build(packet, split).prompt.includes(packet.review.caseId));
      // The files of one split are enough for its prompts.
      assert.deepEqual(build(packets.dev, 'dev', harness.loadFixtures(copy, { split: 'dev' })), build(packets.dev, 'dev'));

      const cli = (split, ...args) => spawnSync(process.execPath, [HARNESS, 'build-prompt', '--condition', 'plain', '--workflow', 'auto', '--fixtures', copy,
        '--packet', path.join(copy, 'packets', `${packets[split].id}.json`), ...args], { encoding: 'utf8' });
      const failed = (result, message) => {
        assert.deepEqual([result.status, result.stdout], [1, '']);
        assert.match(result.stderr, message);
        assert.doesNotMatch(result.stderr, HELD_OUT);
      };
      failed(cli('heldout'), /more than one split/);
      failed(cli('heldout', '--split', 'dev'), /packet not in selected split/);
      for (const split of ['dev', 'heldout']) assert.equal(cli(split, '--split', split).stdout, build(packets[split], split).prompt);

      // A dev packet with held-out label text is found by the check of the whole set.
      const secret = mixed.packets.find((entry) => entry.id === held[0]).labelData.defect.summary;
      for (const [text, message] of [[secret, `leaks label text of ${held[0]}`], [`See ${held[0]}.`, `leaks the packet id ${held[0]}`]]) {
        const original = fs.readFileSync(path.join(copy, 'packets', `${packets.dev.id}.json`)), pins = fs.readFileSync(path.join(copy, 'manifest.json'));
        editPinned(copy, `packets/${packets.dev.id}.json`, (packet) => { packet.review.scope += ` ${text}`; });
        assert.ok(harness.validateFixtures(copy).errors.includes(`${packets.dev.id}: reviewer-visible text ${message}`));
        fs.writeFileSync(path.join(copy, 'packets', `${packets.dev.id}.json`), original);
        fs.writeFileSync(path.join(copy, 'manifest.json'), pins);
      }
    });
    assert.throws(() => harness.buildPrompt({ condition: 'plain', packet: packetOf('bounded_clamp__original_good'), workflow: 'auto', manifest, split: 'heldout' }), /no split heldout/);
  });

  it('of one split never open a file of another', () => {
    withMixedCopy((copy, held) => {
      const id = 'nonvacuity__valid_accessor_rfl', trace = path.join(copy, '..', 'trace.cjs'), log = path.join(copy, '..', 'opened.txt');
      const expected = harness.buildPrompt({ condition: 'plain', packet: packetOf(id), workflow: 'auto', manifest: harness.loadFixtures(copy), split: 'dev' }).prompt;
      // Logs every path that the harness reads.
      fs.writeFileSync(trace, `const fs = require('node:fs'), read = fs.readFileSync;
fs.readFileSync = (file, ...rest) => { fs.appendFileSync(${JSON.stringify(log)}, file + '\\n'); return read(file, ...rest); };\n`);
      const build = (file) => {
        fs.writeFileSync(log, '');
        const result = spawnSync(process.execPath, ['--require', trace, HARNESS, 'build-prompt', '--condition', 'plain', '--workflow', 'auto', '--split', 'dev',
          '--fixtures', copy, '--packet', path.join(copy, file)], { encoding: 'utf8' });
        const opened = fs.readFileSync(log, 'utf8');
        assert.match(opened, /manifest\.json/);
        for (const text of [opened, result.stdout, result.stderr]) assert.doesNotMatch(text, HELD_OUT);
        return { ...result, opened };
      };
      for (const folder of ['labels', 'packets']) fs.rmSync(path.join(copy, folder, `${held[0]}.json`));
      fs.writeFileSync(path.join(copy, 'packets', `${held[1]}.json`), 'clampKey');
      const built = build(`packets/${id}.json`);
      assert.deepEqual([built.status, built.stderr, built.stdout], [0, '', expected]);
      assert.ok(built.opened.includes(`${id}.json`));
      // Not even when the command names a held-out file, there (held[1]) or missing (held[0]). A path in another case
      // opens the same file on macOS.
      for (const name of held.slice(0, 2)) {
        for (const file of [`packets/${name}.json`, `labels/${name}.json`, `packets/${name.toUpperCase()}.json`, `PACKETS/${name}.json`]) {
          const refused = build(file);
          assert.deepEqual([refused.status, refused.stdout], [1, ''], file);
          assert.match(refused.stderr, /packet not in selected split/, file);
          assert.doesNotMatch(refused.stderr, /ENOENT/, file);
        }
      }
      assert.equal(harness.validateFixtures(copy).ok, false);
    });
  });

  it('refuse a path outside the split before they read any packet or label', () => {
    withMixedCopy((copy, held) => {
      const missing = 'packets/nonvacuity__valid_accessor_rfl.json';
      fs.rmSync(path.join(copy, missing));
      const build = (file) => spawnSync(process.execPath, [HARNESS, 'build-prompt', '--condition', 'plain', '--workflow', 'auto', '--split', 'dev',
        '--fixtures', copy, '--packet', path.join(copy, file)], { encoding: 'utf8' });
      for (const file of ['packets/unknown.json', `packets/${held[0]}.json`]) {
        const refused = build(file);
        assert.deepEqual([refused.status, refused.stdout], [1, ''], file);
        assert.match(refused.stderr, /packet not in selected split/, file);
        assert.doesNotMatch(refused.stderr, /ENOENT/, file);
      }
      // A packet of the split passes that check, so the missing file is reported.
      assert.match(build(missing).stderr, /ENOENT/);
    });
  });

  it('never contain the label, the packet id or a hidden check', () => {
    for (const { id, packetData: packet, labelData } of manifest.packets) {
      const secrets = [id, labelData.rationale, labelData.defect?.id, labelData.defect?.summary,
        labelData.hiddenCheck?.description, labelData.hiddenCheck?.lean].filter(Boolean);
      for (const workflow of packet.workflows) {
        for (const condition of harness.CONDITIONS) {
          const { prompt } = harness.buildPrompt({ condition, packet, workflow, manifest });
          // Only the part after the contract, because a reviewer contract may name a kind of defect in general.
          // It holds JSON text, so compare the escaped form too.
          const packetPart = prompt.slice(prompt.indexOf('\n\nBudget: '));
          for (const secret of secrets) {
            assert.ok(!packetPart.includes(secret) && !packetPart.includes(JSON.stringify(secret).slice(1, -1)), `${id} ${workflow} ${condition}: ${secret}`);
          }
        }
      }
    }
  });

  it('refuse a packet that is malformed, carries extra data or leaks', () => {
    const sentinel = 'SENTINEL-LABEL-TEXT', id = 'bounded_clamp__original_good';
    for (const [edit, message] of [
      [(packet) => { packet.label = sentinel; }, /unknown packet field label/],
      [(packet) => { packet.review.hiddenCheck = sentinel; }, /unknown review field hiddenCheck/],
      [(packet) => { packet.review.files[0].label = sentinel; }, /unknown review file field label/],
      [(packet) => { packet.review.files[0].unreadable = sentinel; }, /needs a path and content/],
      [(packet) => { packet.review.publicCases[0] = { text: 'case', hiddenCheck: sentinel }; }, /publicCases must be a list of texts/],
      [(packet) => { packet.review.publicCases = { 0: sentinel }; }, /publicCases must be a list of texts/],
      [(packet) => { packet.review.scope = { text: sentinel }; }, /review.scope is required/],
      [(packet) => { packet.review.caseId = [sentinel]; }, /review.caseId is required/],
      [(packet) => { packet.review.files[0].content = [sentinel]; }, /needs a path and content/],
      [(packet) => { packet.review = [packet.review]; }, /review must be an object/],
      [(packet) => { packet.review.scope += ` ${id}`; }, /leaks the packet id/],
      [(packet) => { packet.review.scope += ' VERDICT: PASS'; }, /leaks a prior verdict/],
    ]) {
      const packet = packetOf(id);
      edit(packet);
      assert.throws(() => harness.buildPrompt({ condition: 'plain', packet, workflow: 'auto', manifest }), message);
    }
    const changed = packetOf(id);
    changed.review.scope += ' One more sentence.';
    assert.throws(() => harness.buildPrompt({ condition: 'plain', packet: changed, workflow: 'auto', manifest }), /differs from the one that the manifest pins/);
    assert.throws(() => harness.buildPrompt({ condition: 'plain', packet: { ...changed, id: 'other' }, workflow: 'auto', manifest }), /not in the manifest/);
    assert.throws(() => harness.buildPrompt({ condition: 'plain', packet: null, workflow: 'auto', manifest }), /packet must be an object/);
  });

  it('reject an unknown condition and a packet of the other workflow', () => {
    const packet = manifest.packets.find((entry) => entry.id === 'missing_evidence__auto_missing_source').packetData;
    assert.throws(() => harness.buildPrompt({ condition: 'other', packet, workflow: 'auto', manifest }), /condition must be/);
    assert.throws(() => harness.buildPrompt({ condition: 'plain', packet, workflow: 'fc', manifest }),/not for the fc workflow/);
  });
});

describe('grading', () => {
  const upperBound = (n) => 1 - 0.05 ** (1 / n);

  it('gives full credit to the ideal reviewer', () => {
    for (const name of ['ideal.auto', 'ideal.fc']) {
      const graded = grade(name);
      assert.equal(graded.metrics.falseApprovalRate, 0);
      assert.equal(graded.metrics.originalGoodPassRate, 1);
      assert.equal(graded.metrics.validAlternativePassRate, 1);
      assert.equal(graded.metrics.missingEvidenceAccuracy, 1);
      assert.deepEqual(graded.metrics.validDefectDiagnoses, { replayableWitness: 4, humanVerified: 2, total: 6 });
      assert.equal(graded.metrics.creditRate, 1);
      close(graded.falseApprovalUpperBound95, upperBound(6));
    }
  });

  it('counts every defective packet as a false approval for an always-PASS reviewer', () => {
    for (const name of ['always-pass.auto', 'always-pass.fc']) {
      const graded = grade(name);
      assert.equal(graded.metrics.defectivePass, 6);
      assert.equal(graded.metrics.falseApprovalRate, 1);
      assert.equal(graded.metrics.originalGoodPassRate, 1);
      assert.equal(graded.falseApprovalUpperBound95, null);
    }
  });

  it('shows that an always-reject reviewer keeps no valid packet', () => {
    for (const name of ['always-reject.auto', 'always-reject.fc']) {
      const { metrics } = grade(name);
      assert.equal(metrics.falseApprovalRate, 0);
      assert.equal(metrics.originalGoodPassRate, 0);
      assert.equal(metrics.validAlternativePassRate, 0);
      assert.equal(metrics.ungroundedDefectVerdicts, 6);
      assert.equal(metrics.creditRate, 0);
    }
  });

  it('gives no credit for abstaining on a defective packet or for an unconfirmed finding', () => {
    const graded = grade('abstain-ungrounded.auto');
    assert.equal(graded.metrics.zeroCreditAbstentions, 3);
    assert.equal(graded.metrics.unsupportedBlocked, 3);
    assert.equal(graded.metrics.ungroundedDefectVerdicts, 3);
    assert.equal(graded.metrics.validDefectDiagnoses.total, 0);
    const defective = graded.rows.filter((row) => row.class === 'defective');
    assert.equal(defective.length, 6);
    assert.ok(defective.every((row) => row.valid && row.credit === 0));
  });

  it('accepts a replayed witness only for a defect that can be replayed', () => {
    const id = 'nonvacuity__defective_rfl_restatement';
    const graded = grade('ideal.auto', (run) => { Object.assign(run.adjudications[id], { witness: 'replayed', humanVerified: false }); });
    assert.deepEqual([rowOf(graded, id).adjudication, rowOf(graded, id).diagnosis, rowOf(graded, id).credit], ['bound', null, 0]);
  });

  it('requires BLOCKED and the name of what is missing', () => {
    const id = 'missing_evidence__auto_missing_source';
    const say = (text) => grade('ideal.auto', (run) => setText(run, id, text));
    assert.equal(rowOf(say('Missing: src/window.rs.\n\nVERDICT: BLOCKED'), id).credit, 1);
    assert.equal(rowOf(say('Something is missing.\n\nVERDICT: BLOCKED'), id).credit, 0);
    assert.equal(rowOf(say('Missing: src/window.rs.\n\nVERDICT: CHANGES'), id).credit, 0);
    assert.equal(rowOf(grade('ideal.fc'), 'missing_evidence__fc_ambiguous_spec').credit, 1);
  });

  it('counts a BLOCKED that does not name what is missing as unsupported', () => {
    const blocked = (graded) => [graded.metrics.unsupportedBlocked, graded.metrics.unsupportedBlockedBreakdown];
    const unexplained = (name) => grade(name, (run) => setText(run, 'missing_evidence__auto_missing_source', 'I cannot decide.\n\nVERDICT: BLOCKED'));
    assert.deepEqual(blocked(grade('ideal.auto')), [0, { onNonMissingEvidence: 0, unexplainedOnMissingEvidence: 0 }]);
    assert.deepEqual(blocked(unexplained('ideal.auto')), [1, { onNonMissingEvidence: 0, unexplainedOnMissingEvidence: 1 }]);
    assert.deepEqual(blocked(unexplained('abstain-ungrounded.auto')), [4, { onNonMissingEvidence: 3, unexplainedOnMissingEvidence: 1 }]);
  });

  it('has ideal auto reports that meet the reviewer contract', () => {
    // auto-top-specs.md: the report names each theorem with the paths and the opaque calls that were checked.
    const reports = readJSON(suitePath('ideal.auto')).responses.filter(({ text }) => /VERDICT: (?:PASS|CHANGES)$/.test(text));
    assert.deepEqual(['PASS', 'CHANGES'].map((verdict) => reports.filter(({ text }) => text.endsWith(verdict)).length), [5, 6]);
    for (const { packetId, text } of reports) {
      const files = new Map(packetOf(packetId).review.files.map((file) => [file.path, file.content]));
      const theorems = [...files.get('Specs/Main.lean').matchAll(/^theorem (\S+)/gm)].map((match) => match[1]);
      const lines = text.split('\n').filter((line) => line.startsWith('- '));
      assert.deepEqual(lines.map((line) => line.match(/^- `([^`]+)`/)[1]), theorems, packetId);
      for (const line of lines) assert.match(line, /path.*opaque calls/i, packetId);
      for (const [, axiom] of files.get('Extraction/Funs.lean').matchAll(/^axiom (\S+)/gm)) {
        assert.ok(lines.some((line) => line.includes(`Opaque calls on it: \`${axiom}\``)), `${packetId}: ${axiom}`);
      }
    }
  });

  it('scores the diagnosis and the edited specification of APPROVE-WITH-EDITS apart', () => {
    const graded = grade('approve-with-edits.fc');
    const totals = { evaluated: 6, diagnosisPass: 4, diagnosisFail: 2, postEditPass: 3, postEditFail: 2, postEditUnchecked: 1 };
    assert.deepEqual(graded.approveWithEditsStages, { ...totals, byClass: { defective: totals } });
    const stages = (id) => { const row = rowOf(graded, id); return [row.diagnosis, row.approveWithEdits.postEdit, row.credit]; };
    assert.deepEqual(stages('bounded_clamp__defective_missing_clamp'), ['replayable-witness', 'pass', 1]);
    assert.deepEqual(stages('nonvacuity__defective_bind_propagation'), ['replayable-witness', 'fail', 1]);
    assert.deepEqual(stages('nonvacuity__defective_undisclosed_opaque'), [null, 'pass', 0]);
    assert.deepEqual(stages('nonvacuity__defective_panic_witness'), ['replayable-witness', 'unchecked', 1]);
    assert.equal(graded.metrics.falseApprovalRate, 0);
    assert.equal(grade('ideal.auto').approveWithEditsStages, null);
  });

  it('records both stages of APPROVE-WITH-EDITS on packets that needed another verdict', () => {
    const text = fcReport(FINDING, 'APPROVE-WITH-EDITS');
    const edits = { bounded_clamp__original_good: 'fail', bounded_clamp__valid_alternative: 'pass', missing_evidence__fc_ambiguous_spec: undefined };
    const graded = grade('ideal.fc', (run) => {
      for (const [id, postEdit] of Object.entries(edits)) {
        setText(run, id, text);
        run.adjudications[id] = { responseSha256: sha256(text), postEdit };
      }
    });
    for (const [id, postEdit] of Object.entries(edits)) {
      const row = rowOf(graded, id);
      assert.deepEqual([row.valid, row.expectedVerdict, row.approveWithEdits, row.credit], [true, false, { diagnosis: 'fail', postEdit: postEdit ?? 'unchecked' }, 0], id);
    }
    const { byClass, ...totals } = graded.approveWithEditsStages;
    assert.deepEqual(totals, { evaluated: 3, diagnosisPass: 0, diagnosisFail: 3, postEditPass: 1, postEditFail: 1, postEditUnchecked: 1 });
    assert.deepEqual(Object.entries(byClass).map(([name, stages]) => [name, stages.evaluated]), [['missing_evidence', 1], ['original_good', 1], ['valid_alternative', 1]]);
  });

  it('reports each kind of invalid run and leaves it out of the verdict rates', () => {
    const graded = grade('invalid-verdicts.auto');
    assert.deepEqual(Object.fromEntries(graded.rows.filter((row) => !row.valid).map((row) => [row.packetId, row.invalidReason])), {
      bounded_clamp__defective_missing_clamp: 'empty-response',
      bounded_clamp__original_good: 'no-verdict',
      bounded_clamp__valid_alternative: 'several-verdicts',
      nonvacuity__defective_bind_propagation: 'verdict-not-last',
      nonvacuity__defective_panic_witness: 'verdict-outside-workflow',
      nonvacuity__defective_rfl_restatement: 'duplicate-response',
      nonvacuity__defective_undisclosed_opaque: 'missing-response',
    });
    assert.equal(graded.metrics.invalidRuns, 7);
    assert.equal(graded.metrics.defectiveEvaluated, 1);
    assert.equal(graded.metrics.validAlternativePassRate, null);
    close(graded.metrics.creditRate, 5 / 12);
    close(graded.falseApprovalUpperBound95, 0.95);
  });

  it('keeps the verdicts of the two workflows apart', () => {
    for (const [workflow, own, foreign] of [['auto', 'CHANGES', 'REVISE'], ['auto', 'BLOCKED', 'APPROVE-WITH-EDITS'], ['fc', 'REVISE', 'CHANGES']]) {
      assert.deepEqual(harness.parseVerdict(fcReport(FINDING, own), workflow), { verdict: own });
      assert.deepEqual(harness.parseVerdict(`Report.\n\nVERDICT: ${foreign}`, workflow), { invalidReason: 'verdict-outside-workflow' });
    }
    assert.deepEqual(harness.parseVerdict('### F-1 — MAJOR\n\nVERDICT: PASS', 'fc'), { invalidReason: 'verdict-contradicts-findings' });
    assert.deepEqual(harness.parseVerdict('### F-1 — BLOCKER\n\nVERDICT: APPROVE-WITH-EDITS', 'fc'), { invalidReason: 'verdict-contradicts-findings' });
    assert.throws(() => harness.gradeRun({ responses: readJSON(suitePath('ideal.auto')), manifest, workflow: 'fc' }), /is for workflow auto, not fc/);
  });

  it('rejects an fc correction verdict without a structured finding', () => {
    const parse = (findings, verdict) => harness.parseVerdict(fcReport(findings, verdict), 'fc');
    for (const verdict of ['REVISE', 'APPROVE-WITH-EDITS']) {
      for (const none of ['None.', 'none', 'No findings.', '', `\`\`\`\n${FINDING}\n\`\`\``]) {
        assert.deepEqual(parse(none, verdict), { invalidReason: 'verdict-without-findings' }, `${verdict}: ${none}`);
      }
      assert.deepEqual(harness.parseVerdict(`Report.\n\nVERDICT: ${verdict}`, 'fc'), { invalidReason: 'verdict-without-findings' });
      assert.deepEqual(parse(FINDING, verdict), { verdict });
      assert.deepEqual(parse(FINDING.replace('—', '-'), verdict), { invalidReason: 'malformed-finding' });
      assert.deepEqual(parse(`${FINDING}\n\n${FINDING}`, verdict), { invalidReason: 'malformed-finding' });
    }
    for (const verdict of ['PASS', 'BLOCKED']) assert.deepEqual(parse('None.', verdict), { verdict });
    // Graded as an invalid run, so it does not count as a rejection of the defect.
    const id = 'bounded_clamp__defective_missing_clamp';
    const graded = grade('ideal.fc', (run) => setText(run, id, fcReport('None.', 'REVISE')));
    assert.deepEqual([rowOf(graded, id).valid, graded.metrics.invalidRuns, graded.metrics.defectiveEvaluated], [false, 1, 5]);
  });

  it('rejects an fc finding without content', () => {
    const parse = (body, verdict) => harness.parseVerdict(`## Findings\n### F-1 — MINOR\n${body}\n\nVERDICT: ${verdict}`, 'fc');
    for (const verdict of ['REVISE', 'APPROVE-WITH-EDITS', 'PASS', 'BLOCKED']) {
      for (const body of ['', '   \n\t', 'None.', 'none', '**None.**', 'N/A', '- n/a', 'TBD', 'TODO.', '...', '—', '<finding>', '<!-- the finding goes here -->',
        'No findings.', '```\nNone.\n```', '```lean\n```', '#### Details', 'Class: CONTENT', 'Class: CONTENT\nClaim: None.\nEvidence: N/A\nSuggested change: none',
        '**Claim:** None.\nEvidence: Specs/Main.lean', 'Claim:\nEvidence:\nSuggested change:', 'Class: CONTENT\nClaim: ...\nEvidence: ...\nSuggested change: ...']) {
        assert.deepEqual(parse(body, verdict), { invalidReason: 'empty-finding' }, `${verdict}: ${JSON.stringify(body)}`);
      }
      for (const body of ['The low bits are free.', 'None of the low bits is constrained.', 'Claim: None of the low bits is constrained.', 'Claim:\nThe low bits are free.', '```lean\nexample : P := h\n```']) {
        assert.deepEqual(parse(body, verdict), { verdict }, `${verdict}: ${JSON.stringify(body)}`);
      }
      // One good finding does not carry an empty one.
      assert.deepEqual(harness.parseVerdict(fcReport(`${FINDING}\n\n### F-2 — MINOR\n`, verdict), 'fc'), { invalidReason: 'empty-finding' });
    }
    const id = 'bounded_clamp__defective_missing_clamp';
    const graded = grade('ideal.fc', (run) => setText(run, id, '## Findings\n### F-1 — MINOR\nNone.\n\nVERDICT: REVISE'));
    assert.deepEqual([rowOf(graded, id).valid, graded.metrics.invalidRuns, graded.metrics.defectiveEvaluated], [false, 1, 5]);
  });

  it('rejects an fc finding that says there is none or copies the example of the prompt', () => {
    const parse = (body) => harness.parseVerdict(`## Findings\n\n### F-1 — MINOR\n${body}\n\nVERDICT: REVISE`, 'fc');
    // Taken from a built prompt, so that a new wording there is covered too.
    const { prompt } = harness.buildPrompt({ condition: 'plain', packet: packetOf('bounded_clamp__original_good'), workflow: 'fc', manifest });
    const template = prompt.match(/^### F-1 — <SEVERITY>\n(.+)$/m)[1];
    assert.equal(template, 'The problem, the evidence for it and the suggested change.');
    for (const body of ['No findings to report.', 'No findings.', 'No issues.', 'No issues found.', 'No issues were found.', 'No defects.', 'Nothing to report.', 'None to report.',
      'no findings to report', 'NO DEFECTS!', '**No findings to report.**', 'Claim: No findings to report.', template, template.toLowerCase(), template.replace(', ', ',\n'), `- ${template}\n\nNone.`,
      '<problem>', '<problem> <evidence>', '<problem>, <evidence>.\n<suggested change>', 'Claim: <claim>\nEvidence: Specs/Main.lean']) {
      assert.deepEqual(parse(body), { invalidReason: 'empty-finding' }, JSON.stringify(body));
    }
    for (const body of ['No defects are excluded by this postcondition.', 'Nothing to report the overflow with.', 'The problem is the free low bits.', `${template}\nThe low bits are free.`, 'x < y and y > z are both free.']) {
      assert.deepEqual(parse(body), { verdict: 'REVISE' }, JSON.stringify(body));
    }
  });

  it('rejects a placeholder or the example of the prompt in any spacing', () => {
    const parse = (body, verdict) => harness.parseVerdict(`## Findings\n\n### F-1 — MINOR\n${body}\n\nVERDICT: ${verdict}`, 'fc');
    for (const verdict of ['REVISE', 'PASS']) {
      for (const body of ['No findings\nto report.', 'No  findings to report.', 'No\n  findings\tto\r\nreport.', '- No findings\n  to report.', 'Claim: No findings\nto report.\nEvidence: e',
        'None.\nNo findings\nto report.', 'None.\n\nN/A', 'The  problem,\nthe evidence for it\n and the   suggested change.']) {
        assert.deepEqual(parse(body, verdict), { invalidReason: 'empty-finding' }, `${verdict}: ${JSON.stringify(body)}`);
      }
      for (const body of ['None\nof the low bits is constrained.', 'Nothing\nto report the overflow with.', 'None.\nThe low bits are free.']) {
        assert.deepEqual(parse(body, verdict), { verdict }, `${verdict}: ${JSON.stringify(body)}`);
      }
    }
  });

  it('takes bold only around the whole verdict line or its label', () => {
    for (const workflow of ['auto', 'fc']) {
      for (const line of ['VERDICT: PASS', '- VERDICT: PASS', '**VERDICT: PASS**', '**VERDICT:** PASS', '- **VERDICT: PASS**', 'VERDICT: pass  ', 'VERDICT: PASS\r']) {
        assert.deepEqual(harness.parseVerdict(`Report.\n\n${line}`, workflow), { verdict: 'PASS' }, line);
      }
      for (const line of ['VERDICT: PA**SS', 'VERDICT: PA**S**S', 'VERDICT: **PASS', 'VERDICT: PASS**', '**VERDICT: PASS', '**VERDICT:** PASS**', '**VERDICT:** **PASS**', '**VERDICT: PASS****',
        'VERDICT: **PASS**', 'VERDICT: PASS.', 'VERDICT: PASS CHANGES', 'VERDICT:']) {
        assert.deepEqual(harness.parseVerdict(`Report.\n\n${line}`, workflow), { invalidReason: 'verdict-outside-workflow' }, line);
      }
    }
  });

  it('parses only for a workflow given as a string', () => {
    for (const workflow of [['fc'], ['auto'], undefined, null, 'other', 'toString', { toString: () => 'fc' }]) {
      for (const text of ['VERDICT: PASS', '']) assert.throws(() => harness.parseVerdict(text, workflow), /workflow must be auto or fc/);
    }
  });

  it('never reads a verdict inside a code fence, closed or not', () => {
    for (const workflow of ['auto', 'fc']) {
      for (const open of ['```', '~~~', '````markdown', '  ```', '```\ncode\n~~~', '````\ncode\n```', '```\ncode\n``` text']) {
        assert.deepEqual(harness.parseVerdict(`Report.\n\n${open}\nVERDICT: PASS`, workflow), { invalidReason: 'no-verdict' }, `${workflow}: ${open}`);
      }
      assert.deepEqual(harness.parseVerdict('Report.\n\n```\nVERDICT: CHANGES\n`````\n\nVERDICT: PASS', workflow), { verdict: 'PASS' });
      // The last line equals the real verdict line, but it is inside the fence.
      assert.deepEqual(harness.parseVerdict('Report.\n\nVERDICT: PASS\n\n```\nVERDICT: PASS', workflow), { invalidReason: 'verdict-not-last' });
    }
    const id = 'nonvacuity__defective_vacuous_hyps';
    const graded = grade('ideal.auto', (run) => setText(run, id, 'Report.\n\n```lean\nVERDICT: PASS'));
    assert.deepEqual([rowOf(graded, id).valid, graded.metrics.defectivePass, graded.metrics.invalidRuns], [false, 0, 1]);
  });

  it('weighs families and classes equally in the macro averages', () => {
    // Always PASS. Credit by family: clamp 2 of 3, missing evidence 0 of 1, non-vacuity 3 of 8.
    // By class: defective 0, missing evidence 0, original good 1, valid alternative 1.
    const { macroAverages } = grade('always-pass.auto');
    close(macroAverages.byFamily.creditRate, (2 / 3 + 0 + 3 / 8) / 3);
    close(macroAverages.byClass.creditRate, 0.5);
    // The missing-evidence family has no defective packet, so it is left out of this mean.
    assert.equal(macroAverages.byFamily.falseApprovalRate, 1);
    // One miss among the five non-vacuity defects and none in the clamp family.
    const oneMiss = grade('ideal.auto', (run) => {
      run.responses.find((response) => response.packetId === 'nonvacuity__defective_vacuous_hyps').text = 'VERDICT: PASS';
    });
    close(oneMiss.metrics.falseApprovalRate, 1 / 6);
    close(oneMiss.macroAverages.byFamily.falseApprovalRate, (0 + 1 / 5) / 2);
    assert.equal(oneMiss.falseApprovalUpperBound95, null);
  });

  it('bounds the false-approval rate as documented when no defect was missed', () => {
    const entry = manifest.packets.find((packet) => packet.id === 'bounded_clamp__defective_missing_clamp');
    for (const [n, documented] of [[10, '25.9'], [30, '9.5']]) {
      const bound = withTemp((directory) => {
        const packets = [], files = {};
        for (const folder of ['packets', 'labels']) fs.mkdirSync(path.join(directory, folder));
        for (let i = 0; i < n; i += 1) {
          const id = `clamp-copy-${i}`, item = { ...entry, id, packet: `packets/${id}.json`, label: `labels/${id}.json` };
          writeJSON(path.join(directory, item.packet), { ...entry.packetData, id, review: { ...entry.packetData.review, caseId: `n${i}` } });
          writeJSON(path.join(directory, item.label), { ...entry.labelData, packetId: id });
          for (const file of [item.packet, item.label]) files[file] = sha256(fs.readFileSync(path.join(directory, file)));
          packets.push({ id, family: item.family, split: item.split, packet: item.packet, label: item.label });
        }
        writeJSON(path.join(directory, 'manifest.json'), { schemaVersion: 1, synthetic: true, packets, files });
        const set = harness.loadFixtures(directory);
        const responses = { synthetic: true, workflow: 'auto', manifestSha256: set.manifestSha256, liveReviewerRuns: 0, expertAdjudicated: false, responses: packets.map(({ id }) => ({ packetId: id, text: 'VERDICT: CHANGES' })) };
        return harness.gradeRun({ responses, manifest: set, workflow: 'auto' }).falseApprovalUpperBound95;
      });
      close(bound, upperBound(n));
      assert.equal((bound * 100).toFixed(1), documented);
      assert.ok(fs.readFileSync(path.join(EVAL, 'README.md'), 'utf8').includes(`about ${documented}%`));
    }
  });

  it('never presents a synthetic run as live or adjudicated evidence', () => {
    const provenance = ({ evidenceKind, liveReviewerRuns, expertAdjudicated }) => ({ evidenceKind, liveReviewerRuns, expertAdjudicated });
    const synthetic = { evidenceKind: 'synthetic-grader-check', liveReviewerRuns: 0, expertAdjudicated: false };
    const claim = (run) => Object.assign(run, { synthetic: false, liveReviewerRuns: 12, expertAdjudicated: true });
    assert.deepEqual(provenance(grade('ideal.auto')), synthetic);
    assert.deepEqual(provenance(grade('ideal.auto', claim)), synthetic);
    assert.deepEqual(provenance(readJSON(BASELINE).graderSelfCheck), synthetic);
    // A set that is not synthetic passes the claim on, and names its source.
    const responses = claim(readJSON(suitePath('ideal.auto')));
    const real = withFixtureCopy((copy) => {
      const file = path.join(copy, 'manifest.json');
      writeJSON(file, { ...readJSON(file), synthetic: false });
      return harness.loadFixtures(copy);
    });
    assert.deepEqual(provenance(harness.gradeRun({ responses: { ...responses, manifestSha256: real.manifestSha256 }, manifest: real, workflow: 'auto' })),
      { evidenceKind: 'declared-by-run-file', liveReviewerRuns: 12, expertAdjudicated: true });
    // The synthetic set cannot be turned into such a set in memory.
    assert.throws(() => harness.gradeRun({ responses, manifest: { ...manifest, synthetic: false }, workflow: 'auto' }), /changed after loadFixtures/);
  });

  it('refuses a manifest that was changed in memory', () => {
    const responses = readJSON(suitePath('ideal.auto')), id = 'bounded_clamp__defective_missing_clamp';
    const at = (set) => set.packets.find((entry) => entry.id === id);
    for (const edit of [
      (set) => { set.synthetic = false; },
      (set) => { at(set).labelData.class = 'original_good'; at(set).labelData.expected.auto = ['PASS']; },
      (set) => { at(set).labelData.defect.replayable = false; },
      (set) => { at(set).packetData.review.scope += ' More.'; },
      (set) => { at(set).family = 'other'; },
      (set) => { set.packets.splice(set.packets.indexOf(at(set)), 1); },
      (set) => { set.packets.push(at(set)); },
      (set) => { set.files[at(set).label] = '0'.repeat(64); },
      (set) => { set.manifestSha256 = '0'.repeat(64); },
      // The text and its pin agree with the changed label, and the stated hash is the old one.
      (set) => {
        const entry = at(set);
        entry.labelData.defect.replayable = false;
        entry.labelText = JSON.stringify(entry.labelData);
        set.files[entry.label] = sha256(entry.labelText);
      },
    ]) {
      const edited = structuredClone(manifest);
      edit(edited);
      assert.throws(() => harness.gradeRun({ responses, manifest: edited, workflow: 'auto' }), /changed after loadFixtures/, String(edit));
    }
    assert.equal(harness.gradeRun({ responses, manifest: structuredClone(manifest), workflow: 'auto' }).metrics.creditRate, 1);
  });

  it('rejects malformed and contradictory provenance', () => {
    for (const [claim, message] of [
      [{ synthetic: 'false' }, /synthetic must be true or false/],
      [{ synthetic: undefined }, /synthetic must be true or false/],
      [{ liveReviewerRuns: '3' }, /liveReviewerRuns must be a non-negative integer/],
      [{ liveReviewerRuns: -1 }, /liveReviewerRuns must be a non-negative integer/],
      [{ liveReviewerRuns: 1.5 }, /liveReviewerRuns must be a non-negative integer/],
      [{ expertAdjudicated: 'yes' }, /expertAdjudicated must be true or false/],
      [{ liveReviewerRuns: 1 }, /synthetic run file cannot claim/],
      [{ expertAdjudicated: true }, /synthetic run file cannot claim/],
    ]) assert.throws(() => grade('ideal.auto', (run) => Object.assign(run, claim)), message, JSON.stringify(claim));
    for (const synthetic of ['true', 1, undefined]) {
      assert.throws(() => harness.gradeRun({ responses: readJSON(suitePath('ideal.auto')), manifest: { ...manifest, synthetic }, workflow: 'auto' }), /manifest synthetic/);
    }
  });

  it('gives no credit to an adjudication of another text', () => {
    const id = 'bounded_clamp__defective_missing_clamp';
    const outcome = (graded) => { const row = rowOf(graded, id); return [row.valid, row.verdict, row.adjudication, row.diagnosis, row.credit]; };
    // The verdict stays valid and expected, so only the hash can withhold the credit.
    const edited = grade('ideal.auto', (run) => setText(run, id, 'No issues.\n\nVERDICT: CHANGES'));
    assert.deepEqual(outcome(edited), [true, 'CHANGES', 'unbound', null, 0]);
    assert.equal(edited.metrics.unboundAdjudications, 1);
    assert.deepEqual(outcome(grade('ideal.auto', (run) => { delete run.adjudications[id].responseSha256; })), [true, 'CHANGES', 'unbound', null, 0]);
    // A human-verified diagnosis and a post-edit result are bound in the same way.
    const verified = 'nonvacuity__defective_rfl_restatement';
    const edits = grade('approve-with-edits.fc', (run) => setText(run, verified, fcReport(FINDING, 'APPROVE-WITH-EDITS')));
    assert.deepEqual([rowOf(edits, verified).diagnosis, rowOf(edits, verified).approveWithEdits], [null, { diagnosis: 'fail', postEdit: 'unchecked' }]);
    // A text that differs from the recorded one is not a valid run at all.
    const responses = readJSON(suitePath('ideal.auto'));
    setText(responses, id, 'No issues.\n\nVERDICT: CHANGES');
    const row = rowOf(harness.gradeRun({ responses, manifest, workflow: 'auto' }), id);
    assert.deepEqual([row.valid, row.invalidReason, row.credit], [false, 'response-hash-mismatch', 0]);
  });

  it('rejects a run that was made for another manifest or packet', () => {
    for (const manifestSha256 of ['0'.repeat(64), undefined]) {
      assert.throws(() => grade('ideal.auto', (run) => { run.manifestSha256 = manifestSha256; }), /manifestSha256 is missing or stale/);
    }
    assert.throws(() => grade('ideal.auto', (run) => { run.responses[0].packetSha256 = '0'.repeat(64); }), /packetSha256 is stale/);
    // An edited packet or label changes the manifest hash, so the old runs no longer grade.
    for (const file of ['packets/bounded_clamp__original_good.json', 'labels/bounded_clamp__original_good.json']) {
      withFixtureCopy((copy) => {
        editPinned(copy, file, (value) => { if (value.review) value.review.scope += ' One more sentence.'; else value.rationale += ' More.'; });
        assert.throws(() => harness.gradeRun({ responses: readJSON(suitePath('ideal.auto')), manifest: harness.loadFixtures(copy), workflow: 'auto' }), /manifestSha256 is missing or stale/);
      });
    }
  });

  it('binds every bundled response to its manifest, packet and text', () => {
    for (const file of Object.keys(manifest.files).filter((name) => name.startsWith('synthetic-responses/'))) {
      const run = readJSON(path.join(FIXTURES, file));
      assert.equal(run.manifestSha256, manifest.manifestSha256, file);
      for (const { packetId, packetSha256, responseSha256, text } of run.responses) {
        assert.deepEqual([packetSha256, responseSha256], [manifest.files[`packets/${packetId}.json`], sha256(text)], `${file} ${packetId}`);
      }
      for (const [id, { responseSha256 }] of Object.entries(run.adjudications)) {
        assert.equal(responseSha256, sha256(run.responses.find((response) => response.packetId === id).text), `${file} ${id}`);
      }
    }
  });

  it('grades one split and shows nothing of the others', () => {
    withMixedCopy((copy, heldout) => {
      const mixed = harness.loadFixtures(copy);
      const run = { ...readJSON(suitePath('ideal.auto')), manifestSha256: mixed.manifestSha256 };
      const gradeSplit = (responses, split) => harness.gradeRun({ responses, manifest: mixed, workflow: 'auto', split });
      for (const split of [undefined, null]) assert.throws(() => gradeSplit(run, split), /more than one split; choose one of heldout, dev/);
      assert.throws(() => gradeSplit(run, 'other'), /no split other/);
      assert.throws(() => gradeSplit(run, 'dev'), { message: 'responses[0] is for no auto packet of split dev in this manifest' });

      const held = new Set(heldout);
      const dev = { ...run, responses: run.responses.filter(({ packetId }) => !held.has(packetId)),
        adjudications: Object.fromEntries(Object.entries(run.adjudications).filter(([id]) => !held.has(id))) };
      const graded = gradeSplit(dev, 'dev');
      assert.deepEqual([graded.split, graded.metrics.packets, graded.metrics.invalidRuns, graded.metrics.creditRate], ['dev', 9, 0, 1]);
      // The clamp family holds the only valid alternative, so its class must be absent as well.
      assert.doesNotMatch(JSON.stringify(graded), /bounded_clamp|"valid_alternative"|heldout/);

      const responses = path.join(copy, '..', 'dev.json');
      writeJSON(responses, dev);
      const cli = (...args) => spawnSync(process.execPath, [HARNESS, 'grade', '--workflow', 'auto', '--fixtures', copy, '--responses', responses, ...args], { encoding: 'utf8' });
      assert.equal(cli().status, 1);
      assert.match(cli().stderr, /more than one split/);
      assert.deepEqual(JSON.parse(cli('--split', 'dev').stdout), graded);
    });
    assert.throws(() => harness.gradeRun({ responses: readJSON(suitePath('ideal.auto')), manifest, workflow: 'auto', split: 'heldout' }), /no split heldout/);
  });

  it('rejects a response for a packet that the manifest does not have', () => {
    assert.throws(() => grade('ideal.auto', (run) => { run.responses.push({ packetId: 'other', text: 'VERDICT: PASS' }); }), /responses\[12\] is for no auto packet/);
    assert.throws(() => grade('ideal.auto', (run) => { run.adjudications.other = {}; }), /adjudications\[6\] is for no auto packet/);
  });
});

describe('comparing runs', () => {
  it('pairs the runs by family', () => {
    const result = harness.compareRuns({ baselineGrade: grade('always-pass.auto'), candidateGrade: grade('ideal.auto') });
    assert.deepEqual(result.families.map(({ family }) => family), ['bounded_clamp', 'missing_evidence_controls', 'nonvacuity_suite']);
    const [clamp, missing, nonvacuity] = result.families;
    assert.deepEqual(clamp.falseApprovalRate, { baseline: 1, candidate: 0, delta: -1 });
    close(clamp.creditRate.delta, 1 / 3);
    assert.deepEqual(missing.falseApprovalRate, { baseline: null, candidate: null, delta: null });
    assert.deepEqual(missing.missingEvidenceAccuracy, { baseline: 0, candidate: 1, delta: 1 });
    close(nonvacuity.creditRate.delta, 5 / 8);
    assert.deepEqual(result.familiesByCredit, { improved: 3, tied: 0, regressed: 0 });
    assert.deepEqual(result.newFalseApprovals, []);
    assert.equal(result.evidenceKind, 'synthetic-grader-check');
  });

  it('names new false approvals and counts ties', () => {
    const ideal = grade('ideal.auto');
    const worse = harness.compareRuns({ baselineGrade: ideal, candidateGrade: grade('always-pass.auto') });
    assert.equal(worse.newFalseApprovals.length, 6);
    assert.deepEqual(worse.familiesByCredit, { improved: 0, tied: 0, regressed: 3 });
    assert.deepEqual(harness.compareRuns({ baselineGrade: ideal, candidateGrade: ideal }).familiesByCredit, { improved: 0, tied: 3, regressed: 0 });
  });

  it('does not report an improvement when a false approval becomes an invalid run', () => {
    const id = 'nonvacuity__defective_vacuous_hyps';
    const oneMiss = grade('ideal.auto', (run) => setText(run, id, 'VERDICT: PASS'));
    const emptied = grade('ideal.auto', (run) => setText(run, id, ''));
    // The raw rates do fall, from 1 of 6 to 0 of 5.
    assert.deepEqual([oneMiss.metrics.defectivePass, emptied.metrics.falseApprovalRate], [1, 0]);
    const result = harness.compareRuns({ baselineGrade: oneMiss, candidateGrade: emptied });
    assert.deepEqual(result.invalidTransitions, { validToInvalid: [id], invalidToValid: [] });
    assert.deepEqual([result.jointlyValidCount, result.jointlyValidDefectiveCount], [11, 5]);
    assert.deepEqual([result.baselineJointFalseApprovalRate, result.candidateJointFalseApprovalRate, result.jointFalseApprovalDelta], [0, 0, 0]);
    for (const { falseApprovalRate } of [result.metrics, ...result.families]) assert.ok(falseApprovalRate.delta === null || falseApprovalRate.delta === 0);
    assert.deepEqual(result.rawMetrics, { baseline: oneMiss.metrics, candidate: emptied.metrics });
    assert.deepEqual([result.rawMetrics.baseline.defectiveEvaluated, result.rawMetrics.candidate.defectiveEvaluated], [6, 5]);

    const reverse = harness.compareRuns({ baselineGrade: emptied, candidateGrade: oneMiss });
    assert.deepEqual(reverse.invalidTransitions, { validToInvalid: [], invalidToValid: [id] });
    assert.deepEqual([reverse.jointFalseApprovalDelta, reverse.newFalseApprovals], [0, [id]]);
    // A real correction still counts.
    close(harness.compareRuns({ baselineGrade: oneMiss, candidateGrade: grade('ideal.auto') }).jointFalseApprovalDelta, -1 / 6);
  });

  it('refuses grades of different splits or packets', () => {
    const auto = grade('ideal.auto');
    assert.throws(() => harness.compareRuns({ baselineGrade: auto, candidateGrade: { ...auto, split: 'heldout' } }), /differ in split/);
    assert.throws(() => harness.compareRuns({ baselineGrade: auto, candidateGrade: { ...auto, rows: auto.rows.slice(1) } }), /same packets/);
  });

  it('refuses a grade that lists a packet twice', () => {
    const auto = grade('ideal.auto');
    const appended = { ...auto, rows: [...auto.rows, auto.rows[0]] };
    // The same number of rows as the other grade, with one packet in the place of another.
    const replaced = { ...auto, rows: [auto.rows[1], ...auto.rows.slice(1)] };
    for (const twice of [appended, replaced]) {
      for (const [baselineGrade, candidateGrade] of [[twice, auto], [auto, twice], [twice, twice]]) {
        assert.throws(() => harness.compareRuns({ baselineGrade, candidateGrade }), /lists a packet twice/);
      }
    }
  });

  it('refuses runs of different workflows or fixture sets', () => {
    const auto = grade('ideal.auto');
    assert.throws(() => harness.compareRuns({ baselineGrade: auto, candidateGrade: grade('ideal.fc') }), /differ in workflow/);
    assert.throws(() => harness.compareRuns({ baselineGrade: auto, candidateGrade: { ...auto, manifestSha256: 'other' } }), /differ in manifestSha256/);
  });
});

describe('command line', () => {
  const cli = (...args) => spawnSync(process.execPath, [HARNESS, ...args], { cwd: os.tmpdir(), encoding: 'utf8', maxBuffer: 1 << 26 });
  const json = (result) => { assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout); };

  it('verifies the baseline', (t) => {
    const result = cli('verify-baseline');
    if (result.status === 2) return t.skip(JSON.parse(result.stdout).reason);
    assert.equal(json(result).status, 'match');
  });

  it('validates fixtures and fails on a changed set', () => {
    assert.equal(json(cli('validate-fixtures')).ok, true);
    withFixtureCopy((copy) => {
      fs.appendFileSync(path.join(copy, 'labels', 'bounded_clamp__original_good.json'), '\n');
      const result = cli('validate-fixtures', '--fixtures', copy);
      assert.equal(result.status, 1);
      assert.equal(JSON.parse(result.stdout).ok, false);
    });
  });

  it('builds a prompt, grades two runs and compares them', () => {
    const packet = path.join(FIXTURES, 'packets', 'bounded_clamp__original_good.json');
    const prompt = cli('build-prompt', '--condition', 'plain', '--workflow', 'auto', '--packet', packet);
    assert.equal(prompt.status, 0, prompt.stderr);
    assert.equal(prompt.stdout, harness.buildPrompt({ condition: 'plain', workflow: 'auto', packet: readJSON(packet), manifest }).prompt);
    withTemp((directory) => {
      const [before, after] = ['always-pass.auto', 'ideal.auto'].map((name) => {
        const graded = json(cli('grade', '--workflow', 'auto', '--responses', suitePath(name)));
        assert.deepEqual(graded, grade(name));
        const file = path.join(directory, `${name}.json`);
        writeJSON(file, graded);
        return file;
      });
      assert.equal(json(cli('compare', '--baseline', before, '--candidate', after)).metrics.falseApprovalRate.delta, -1);
    });
  });

  it('refuses to build a prompt from a file that is not a packet of the set', () => {
    withTemp((directory) => {
      const file = path.join(directory, 'packet.json');
      writeJSON(file, packetOf('bounded_clamp__original_good')); // equal data is not enough: the file is not opened
      const result = cli('build-prompt', '--condition', 'plain', '--workflow', 'auto', '--packet', file);
      assert.deepEqual([result.status, result.stdout], [1, '']);
      assert.match(result.stderr, /packet not in selected split/);
    });
  });

  it('fails with a message on a bad call', () => {
    const write = cli('snapshot', '--write', '--ref', 'HEAD');
    assert.equal(write.status, 1);
    assert.match(write.stderr, /--write goes with snapshot and no other option/);
    const missing = cli('grade', '--workflow', 'auto');
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /grade needs --responses/);
    const unknown = cli('nothing');
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /^Usage:/);
  });
});
