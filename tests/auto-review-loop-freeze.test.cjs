'use strict';

// The bounded review-fix loop of the spec stage: the finding ledger, the declaration freeze gate (byte for byte, no
// build), the open markers at the round cap, the host's own run of the gate, the open findings in the pull request text, and what the
// workflow says about all of it. A wrong "yes" is the failure that matters, so most cases try to get a change past the gate.

const { after, before, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { track, cleanup } = require('./helpers/temp-registry.cjs');
after(cleanup);

const ROOT = path.resolve(__dirname, '..');
const script = (name) => path.join(ROOT, 'scripts', name);
const [CHECK, BOUNDARY, BUNDLE] = ['fvs-build-check.mjs', 'fvs-auto-boundary.mjs', 'fvs-auto-bundle.mjs'].map(script);
const [BASE, TREE] = ['a'.repeat(40), 'b'.repeat(40)];
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

let lib;
let boundary;
let bundle;
before(async () => { [lib, boundary, bundle] = await Promise.all([CHECK, BOUNDARY, BUNDLE].map((file) => import(pathToFileURL(file).href))); });

const SPEC = 'Specs/Ledger.lean';
const PROOF = 'Proofs/Ledger.lean';
const PROOF_TEXT = `import Defs

/-! Proofs of the ledger. -/
open Nat

namespace ledger

/-- Settling keeps the total. -/
@[simp]
theorem settle_spec (n : Nat) : total (settle n) = n := by
  sorry

-- between the two
/-- Closing empties it. -/
private noncomputable def close (n : Nat) : Nat :=
  n - n

theorem close_spec (n : Nat) : close n = 0 := by
  sorry

end ledger

#print axioms ledger.close_spec
`;
const SPEC_TEXT = 'import Proofs.Ledger\n\n/-- Settling. -/\nrecall ledger.settle_spec (n : Nat) : total (settle n) = n\n';
const FILES = { [SPEC]: SPEC_TEXT, [PROOF]: PROOF_TEXT };

const RULING = { by: 'owner', decisionId: 'D-1', domain: 'technical-spec-edit', scope: 'the postcondition of settle', kind: 'spec-edit', at: '2026-12-01T09:00:00Z' };
const finding = (over = {}) => ({ id: 'F-1', severity: 'BLOCKER', status: 'active', file: PROOF, declaration: 'settle_spec', requestedAction: 'State the total after the call.', ruling: RULING, ...over });
const OPEN = { status: 'open', ruling: null };
const sealed = (ledger) => ({ ...ledger, evidenceDigest: lib.findingsEvidenceDigest(ledger) });
const ledgerOf = (findings, over = {}) => sealed({ schema: 'fvs/spec-findings-ledger', schemaVersion: 1, freezeBase: BASE, baseTreeSha: TREE, roundCap: 3, findings, ...over });

const treeOf = (files) => new Map(Object.entries(files).map(([rel, text]) => [rel, { mode: '100644', blob: sha256(text), bytes: Buffer.from(text) }]));
const freeze = (head, findings = [], { base = FILES, ...over } = {}) => lib.verifyDeclarationFreeze({ base: treeOf(base), head: treeOf(head), ledger: ledgerOf(findings), freezeBase: BASE, baseTreeSha: TREE, ...over });
// The head with one replacement in the proof file, which must be there.
const edit = (from, to, text = PROOF_TEXT) => { assert.ok(text.includes(from), `the fixture has ${from}`); return { ...FILES, [PROOF]: text.replace(from, () => to) }; };
const kinds = (result) => [...new Set(result.problems.map(({ kind }) => kind))].sort();
const passes = (result) => { assert.deepEqual(result.problems, []); assert.equal(result.ok, true); return result; };
const fails = (result, ...expected) => { assert.equal(result.ok, false); assert.deepEqual(kinds(result), expected.sort(), JSON.stringify(result.problems, null, 1)); return result; };
const mark = (id = 'F-1') => edit('/-- Settling keeps the total. -/', `/-- Settling keeps the total.\nopen: ${id} -/`);

describe('the finding ledger', () => {
  const invalid = (ledger, pattern, expected) => assert.throws(() => lib.validateFindingsLedger(ledger, expected), (error) => { assert.equal(error.code, 'findings-ledger-invalid'); assert.match(error.message, pattern); return true; });

  it('is read from an object and from its text, with one digest whatever the order of the keys', () => {
    const ledger = ledgerOf([finding(), finding({ id: 'F-2', ruling: null })]);
    const { ledgerSha256 } = lib.validateFindingsLedger(ledger);
    const turned = Object.fromEntries(Object.entries(ledger).reverse());
    assert.equal(lib.validateFindingsLedger(JSON.stringify(turned, null, 2)).ledgerSha256, ledgerSha256);
    assert.equal(lib.validateFindingsLedger(Buffer.from(JSON.stringify(ledger)), { expectedLedgerSha256: ledgerSha256, expectedFreezeBase: BASE, expectedBaseTreeSha: TREE }).ledgerSha256, ledgerSha256);
  });

  it('refuses a missing, unknown or malformed field', () => {
    invalid('{', /not UTF-8 JSON/);
    invalid([], /not an object/);
    invalid({ ...ledgerOf([]), schema: 'other' }, /not a fvs\/spec-findings-ledger/);
    invalid({ ...ledgerOf([]), schemaVersion: 2 }, /version 1/);
    invalid({ ...ledgerOf([]), note: 'x' }, /unknown field "note"/);
    for (const key of ['freezeBase', 'baseTreeSha', 'evidenceDigest', 'roundCap', 'findings']) { const ledger = ledgerOf([]); delete ledger[key]; invalid(ledger, new RegExp(`without ${key}`)); }
    for (const freezeBase of ['abc1234', 'A'.repeat(40), `${BASE}\n`]) invalid(ledgerOf([], { freezeBase }), /full lower-case git id as freezeBase/);
    for (const roundCap of [0, -1, 1.5, '3', null, 101, 1e90, Infinity, Number.MAX_SAFE_INTEGER + 1]) invalid(ledgerOf([], { roundCap }), /whole number from 1 to 100 as roundCap/);
    for (const roundCap of [1, 100]) lib.validateFindingsLedger(ledgerOf([], { roundCap }));
    for (const [over, pattern] of [
      [{ id: 'F-0' }, /id/], [{ id: 'G-1' }, /id/], [{ severity: 'INFO' }, /severity/], [{ status: 'closed' }, /status/],
      [{ file: '/Specs/A.lean' }, /file/], [{ file: '../A.lean' }, /file/], [{ file: 'Specs/../A.lean' }, /file/], [{ file: 'Specs/A.txt' }, /file/], [{ file: 'Specs\\A.lean' }, /file/],
      [{ declaration: '' }, /declaration/], [{ declaration: 'two words' }, /declaration/], [{ declaration: '*' }, /declaration/],
      [{ requestedAction: '' }, /requestedAction/], [{ requestedAction: ' padded' }, /requestedAction/], [{ requestedAction: 'two\nlines' }, /requestedAction/], [{ requestedAction: 'turned \u202e text' }, /requestedAction/],
      [{ extra: 1 }, /unknown field "extra"/], [{ ruling: 'yes' }, /not an object/], [{ ruling: { ...RULING, by: 'worker' } }, /neither the owner nor a council/],
      [{ ruling: { ...RULING, kind: 'any' } }, /kind/], [{ ruling: { ...RULING, at: 'soon' } }, /ISO date/], [{ ruling: { ...RULING, scope: '' } }, /scope/], [{ ruling: { ...RULING, domain: 'other' } }, /domain/],
    ]) invalid(ledgerOf([finding(over)]), pattern);
    invalid(ledgerOf([finding(), finding()]), /two findings with the id F-1/);
  });

  it('takes only a plain path of the repository and a time that exists', () => {
    for (const file of ['C:/Specs/A.lean', 'c:A.lean', 'C:\\Specs\\A.lean', 'Specs//A.lean', './A.lean', 'Specs/A.lean\n', 'Specs/A\u0000.lean', 'Specs/A.LEAN', '.git/A.lean']) invalid(ledgerOf([finding({ file })]), /plain \.lean path/);
    const at = (value) => ledgerOf([finding({ ruling: { ...RULING, at: value } })]);
    for (const value of ['2026-12-01', '2026-12-01T09:00:00', '2026-12-01T09:00:00+01:00', '2026-12-01T09:00:00Z\n', ' 2026-12-01T09:00:00Z', '2026-02-31T09:00:00Z', '2026-13-01T09:00:00Z', '2026-12-01T24:00:00Z', '2026-12-01T09:00:00.1234Z', 20261201, null]) invalid(at(value), /ISO date/);
    for (const value of ['2026-12-01T09:00:00Z', '2028-02-29T23:59:59.5Z', '2026-12-01T09:00:00.123Z']) lib.validateFindingsLedger(at(value));
  });

  it('lets each kind of ruling stand only in its domains, and a council only in the technical one', () => {
    const DOMAINS = ['technical-spec-edit', ...lib.OWNER_DOMAINS];
    assert.equal(boundary.OWNER_DOMAINS, lib.OWNER_DOMAINS, 'the boundary and the ledger share one list');
    const allowed = { owner: { 'spec-edit': ['technical-spec-edit', 'intent-modelling'], 'keep-open': DOMAINS, 'intent-clarification': ['intent-modelling'] }, council: { 'spec-edit': ['technical-spec-edit'], 'keep-open': ['technical-spec-edit'], 'intent-clarification': [] } };
    const head = edit('= n := by', '= n ∧ True := by');
    for (const [by, table] of Object.entries(allowed)) for (const [kind, domains] of Object.entries(table)) for (const domain of DOMAINS) {
      const ruled = [finding({ ruling: { ...RULING, by, kind, domain } })];
      if (!domains.includes(domain)) invalid(ledgerOf(ruled), by === 'council' ? /council ruling about what only the owner decides/ : /in the domain/);
      else if (kind === 'spec-edit') passes(freeze(head, ruled));
      else fails(freeze(head, ruled), 'unruled-finding-edit');
    }
    const { domain, ...unnamed } = RULING;
    for (const by of ['owner', 'council']) {
      invalid(ledgerOf([finding({ ruling: { ...unnamed, by } })]), /without domain/);
      for (const other of ['mechanical', '', null, ['technical-spec-edit'], 'Technical-Spec-Edit']) invalid(ledgerOf([finding({ ruling: { ...RULING, by, domain: other } })]), /whose domain is not/);
    }
    // The words of the scope are a second check, for a council that names the technical domain for something else.
    for (const scope of ['the intent of settle', 'Security class', 'post on GitHub', 'waive the review', 'a waiver', 'the modelling of time', 'an exemption for settle', 'exempt settle', 'skip review of settle', 'bypass the gate']) {
      invalid(ledgerOf([finding({ ruling: { ...RULING, by: 'council', scope } })]), /council ruling about what only the owner decides/);
      lib.validateFindingsLedger(ledgerOf([finding({ ruling: { ...RULING, scope } })]));
    }
  });

  it('refuses a change after it was sealed, another base or tree, and another digest than the pinned one', () => {
    const ledger = ledgerOf([finding({ ruling: null })]);
    invalid({ ...ledger, findings: [finding()] }, /evidenceDigest that does not match/);
    invalid({ ...ledger, freezeBase: 'c'.repeat(40) }, /evidenceDigest that does not match/);
    invalid(ledger, /is for the freeze base/, { expectedFreezeBase: 'c'.repeat(40) });
    invalid(ledger, /names the tree/, { expectedBaseTreeSha: 'c'.repeat(40) });
    // A worker that writes itself a ruling can seal the ledger again. Only the pinned digest catches that.
    const pinned = lib.validateFindingsLedger(ledger).ledgerSha256;
    invalid(ledgerOf([finding()]), /not the pinned/, { expectedLedgerSha256: pinned });
  });
});

describe('the declaration freeze', () => {
  it('passes when nothing changed, and when only other files did', () => {
    passes(freeze(FILES));
    passes(freeze(FILES, [finding(), finding({ id: 'F-2', ruling: null })]));
  });

  it('lets a ruled finding change its own declaration and no other', () => {
    for (const by of ['owner', 'council']) {
      const ruled = [finding({ ruling: { ...RULING, by } })];
      const head = edit('total (settle n) = n := by', 'total (settle n) = n ∧ 0 ≤ n := by');
      assert.deepEqual(passes(freeze(head, ruled)).edited, [{ file: PROOF, declaration: 'ledger.settle_spec' }]);
      passes(freeze(edit('@[simp]\n', '@[simp, grind]\n'), ruled));
      passes(freeze(edit('Settling keeps the total.', 'Settling returns the total.'), ruled));
      fails(freeze({ ...head, [PROOF]: head[PROOF].replace('close n = 0', 'close n = n') }, ruled), 'frozen-declaration-changed');
    }
    passes(freeze(edit('total (settle n) = n := by', 'True := by'), [finding({ declaration: 'ledger.settle_spec', severity: 'MAJOR' })]));
    // The recall in the spec file is a declaration of its own, and needs its own finding.
    const both = { [PROOF]: edit('settle n) = n :=', 'settle n) = n + 0 :=')[PROOF], [SPEC]: SPEC_TEXT.replace('= n\n', '= n + 0\n') };
    fails(freeze(both, [finding()]), 'frozen-declaration-changed');
    passes(freeze(both, [finding(), finding({ id: 'F-2', file: SPEC })]));
  });

  it('counts one changed byte in a frozen declaration, also in a space or a comment', () => {
    for (const [from, to] of [
      ['= n := by\n  sorry', '= n := by\n   sorry'], ['= n := by', '= n  := by'], ['= n := by', '= n := by -- note'], ['  sorry', '  sorry '], ['Settling keeps', 'Settling  keeps'],
      ['  sorry', '  /- a -/ sorry'], ['  n - n', '\tn - n'], ['@[simp]', '@[ simp]'], ['private noncomputable', 'noncomputable'],
    ]) fails(freeze(edit(from, to)), 'frozen-declaration-changed');
    // The line break after a declaration belongs to the text around it.
    fails(freeze(edit('  n - n\n', '  n - n\r\n')), 'unauthorized-context-edit');
  });

  it('keeps the kind of the line break after a declaration that a ruling lets change', () => {
    const base = { [PROOF]: 'def a : Nat := 1\r\n\r\ntheorem t : True := by\r\n  sorry\r\n\r\ndef z : Nat := 1\r\n' };
    const ruled = [finding({ declaration: 't' }), finding({ id: 'F-2', declaration: 'u' }), finding({ id: 'F-3', declaration: 'z' })];
    const renamed = base[PROOF].replace('theorem t', 'theorem u');
    passes(freeze({ [PROOF]: renamed }, ruled, { base }));
    fails(freeze({ [PROOF]: renamed.replace('sorry\r\n', 'sorry\n') }, ruled, { base }), 'unauthorized-context-edit');
    fails(freeze({ [PROOF]: base[PROOF].replace('sorry\r\n', 'trivial\n') }, ruled, { base }), 'unauthorized-context-edit');
    // The last line of the file, and the other way round.
    fails(freeze({ [PROOF]: base[PROOF].replace(/1\r\n$/, '2\n') }, ruled, { base }), 'unauthorized-context-edit');
    const unix = { [PROOF]: base[PROOF].replaceAll('\r', '') };
    fails(freeze({ [PROOF]: unix[PROOF].replace('sorry\n', 'trivial\r\n') }, ruled, { base: unix }), 'unauthorized-context-edit');
  });

  it('gives no right to edit without a ruling, for a minor finding, to keep it open, or once it is resolved', () => {
    const head = edit('= n := by', '= n ∧ True := by');
    for (const over of [{ ruling: null }, { severity: 'MINOR' }, { ruling: { ...RULING, kind: 'keep-open' } }]) fails(freeze(head, [finding(over)]), 'unruled-finding-edit');
    fails(freeze(head, [finding({ status: 'resolved' })]), 'frozen-declaration-changed');
    fails(freeze(head, [finding({ file: SPEC })]), 'frozen-declaration-changed');
  });

  it('keeps a fixed finding active until the next base holds the fix', () => {
    const fixed = edit('= n := by', '= n ∧ True := by');
    passes(freeze(fixed, [finding()]));
    fails(freeze(fixed, [finding({ status: 'resolved' })]), 'frozen-declaration-changed');
    passes(freeze(fixed, [finding({ status: 'resolved' })], { base: fixed }));
  });

  it('freezes the text around the declarations', () => {
    const ruled = [finding(), finding({ id: 'F-2', declaration: 'close' }), finding({ id: 'F-3', declaration: 'close_spec' })];
    for (const [from, to] of [
      ['import Defs', 'import Defs\nimport Evil'], ['open Nat', 'open Nat Evil'], ['-- between the two', '-- between  the two'], ['Proofs of the ledger', 'Proof of the ledger'], ['namespace ledger\n', 'namespace ledger\n\n'],
      ['namespace ledger\n', 'namespace ledger\nset_option warn.sorry false\n'], ['#print axioms ledger.close_spec\n', ''], ['#print axioms ledger.close_spec', '#eval 1'], ['-- between the two\n', 'example : True := trivial\n'],
      ['end ledger\n', 'end ledger\ninstance : Inhabited Nat := ⟨0⟩\n'],
    ]) fails(freeze(edit(from, to), ruled), 'unauthorized-context-edit');
  });

  it('refuses a declaration that came, went, moved or has another name, unless findings name it', () => {
    // On the blank line that is there, so no line break is new.
    const extra = 'theorem extra : True := trivial\nend ledger';
    fails(freeze(edit('\nend ledger', extra)), 'unauthorized-declaration-added');
    fails(freeze(edit('\nend ledger', 'axiom extra : False\nend ledger'), [finding()]), 'unauthorized-declaration-added');
    passes(freeze(edit('\nend ledger', extra), [finding({ declaration: 'extra' })]));
    const closing = 'theorem close_spec (n : Nat) : close n = 0 := by\n  sorry';
    fails(freeze(edit(closing, '')), 'unauthorized-declaration-deleted');
    passes(freeze(edit(closing, ''), [finding({ declaration: 'close_spec' })]));
    const renamed = edit('theorem close_spec', 'theorem close_other');
    fails(freeze(renamed), 'unauthorized-declaration-renamed');
    fails(freeze(renamed, [finding({ declaration: 'close_spec' })]), 'unauthorized-declaration-renamed');
    passes(freeze(renamed, [finding({ declaration: 'close_spec' }), finding({ id: 'F-2', declaration: 'close_other' })]));
    // Another namespace is another name, although no byte of the declaration changed.
    assert.equal(freeze(edit('namespace ledger', 'namespace book')).ok, false);
    const moved = PROOF_TEXT.replace(closing, '').replace('/-- Settling keeps', () => `${closing}\n\n/-- Settling keeps`);
    fails(freeze({ ...FILES, [PROOF]: moved }, [finding(), finding({ id: 'F-2', declaration: 'close_spec' })]), 'unauthorized-context-edit');
  });

  it('keeps every blank line around a ruled rename, addition or deletion', () => {
    const both = [finding({ declaration: 'close_spec' }), finding({ id: 'F-2', declaration: 'close_other' })];
    const renamed = edit('theorem close_spec', 'theorem close_other')[PROOF];
    passes(freeze({ ...FILES, [PROOF]: renamed }, both));
    for (const [from, to] of [
      ['n - n\n\ntheorem', 'n - n\ntheorem'], ['n - n\n\ntheorem', 'n - n\n\n\ntheorem'], ['sorry\n\nend', 'sorry\nend'], ['sorry\n\nend', 'sorry\n \nend'], ['sorry\n\nend', 'sorry\n\r\nend'],
    ]) fails(freeze(edit(from, to, renamed), both), 'unauthorized-context-edit');
    // The blank line moved from below the declaration to above it, so the two texts together are the same.
    fails(freeze(edit('sorry\n\nend', 'sorry\nend', edit('n - n\n\ntheorem', 'n - n\n\n\ntheorem', renamed)[PROOF]), both), 'unauthorized-context-edit');
    fails(freeze(edit('\nend ledger', '\n\ntheorem extra : True := trivial\n\nend ledger'), [finding({ declaration: 'extra' })]), 'unauthorized-context-edit');
    fails(freeze(edit('theorem close_spec (n : Nat) : close n = 0 := by\n  sorry\n\n', ''), both), 'unauthorized-context-edit');
  });

  it('reads another command inside a ruled declaration at the head, at the base and in what was deleted', () => {
    const DEF = 'def p : Nat := 1\n';
    const at = (text) => ({ [PROOF]: text });
    const ruled = [finding({ declaration: 'p' })];
    const inside = [
      ...['theorem q : True := trivial', 'lemma q : True := trivial', 'axiom q : False', 'def q := 1', 'abbrev q := 1', 'opaque q : Nat', 'instance q : Bad := ⟨⟩', 'instance : Bad := ⟨⟩', 'structure Q where', 'class Q where', 'inductive Q where', 'recall q : True', 'example : True := trivial'],
      ...['coinductive R : Prop where | mk : R', 'coinductive R : Prop where\n    | mk : R', 'private coinductive R : Prop where | mk : R', '@[simp] theorem q : True := trivial', 'private theorem q : True := trivial', 'mutual', 'noncomputable my_command q', 'private my_command q'],
      ...['#print axioms p', '#guard_msgs in\n  #print axioms p', '#check p', '#eval p', '#reduce p', '#synth Inhabited Nat'],
      ...['namespace a', 'section', 'end', 'open Nat', 'variable (n : Nat)', 'universe u', 'attribute [simp] p', 'set_option warn.sorry false', 'import Evil', 'export Nat (succ)', 'prelude', 'module', 'omit h', 'include h'],
      ...['notation "x" => 1', 'macro "x" : term => `(1)', 'macro_rules | `(x) => `(1)', 'syntax "x" : term', 'elab "x" : term => q', 'elab_rules : term | `(x) => q', 'declare_syntax_cat x', 'infix:50 " x " => q', 'infixl:50 " x " => q', 'infixr:50 " x " => q', 'prefix:50 "x" => q', 'postfix:50 "x" => q', 'local notation "x" => 1', 'scoped notation "x" => 1'],
      ...['initialize pure ()', 'builtin_initialize pure ()', 'gen_injective_theorems% p', 'deriving instance Repr for Foo', 'greatest_fixpoint', 'least_fixpoint'],
      ...['register_builtin_option q : Nat := { defValue := 1 }', 'register_option q : Nat := { defValue := 1 }', 'register_simp_attr q', 'register_linter_set q := a', 'register_tactic_extension q "x"', 'register_error_explanation a.b {}', 'register_label_attr q', 'register_command_elab q', 'register_project_thing q'],
      ...['recall? p', 'variable? [Ring R]', 'simproc q (_) := fun _ => pure .continue', 'dsimproc q (_) := fun _ => pure .continue', 'builtin_simproc q (_) := fun _ => pure .continue', 'builtin_dsimproc q (_) := fun _ => pure .continue', 'unif_hint q where |- p =?= p', 'add_decl_doc p', 'init_quot', 'mk_iff_of_inductive_prop P q', 'recommended_spelling "q" for "p" in [p]'],
      ...['declare_simp_like_tactic q "x" a', 'declare_config_elab q R', 'declare_project_thing q', 'instance (priority := low) q : Inhabited Nat := ⟨37⟩'],
      ...['reset_grind_attrs%', 'grind_annotated "2026-01-01"', 'grind_pattern p => q', 'run_cmd q', 'run_meta q', 'run_elab q', 'open_locale Nat', 'reset_project_thing q', 'grind_project_thing q', 'add_aesop_rules safe q', 'my_thing%', 'my_thing% q'],
    ];
    for (const command of inside) {
      const held = `${DEF}  ${command}\n`;
      const edited = held.replace(':= 1\n', ':= 2\n');
      fails(freeze(at(held), ruled, { base: at(DEF) }), 'ambiguous-declaration-boundary');
      fails(freeze(at(edited), ruled, { base: at(held) }), 'ambiguous-declaration-boundary');
      // The head is clean, and the command went with the edit, with the declaration and with the file.
      fails(freeze(at(DEF), ruled, { base: at(held) }), 'ambiguous-declaration-boundary');
      assert.ok(kinds(freeze(at('-- a\n'), ruled, { base: at(`-- a\n${held}`) })).includes('ambiguous-declaration-boundary'), command);
      fails(freeze({}, ruled, { base: at(held) }), 'ambiguous-declaration-boundary');
      // Without a ruling for p the bytes are frozen anyway.
      assert.equal(freeze(at(edited), [], { base: at(held) }).ok, false, command);
    }
    // On the line of the declaration there is no line start to see it by.
    fails(freeze(at('def p : Nat := 1 coinductive R : Prop where | mk : R\n'), ruled, { base: at(DEF) }), 'ambiguous-declaration-boundary');
    fails(freeze(at('def p : Nat := 1 register_builtin_option q : Nat := {}\n'), ruled, { base: at(DEF) }), 'ambiguous-declaration-boundary');
    // The name of the declaration itself is no command, and neither is a dotted name in it.
    const user = 'theorem register_user_spec : ledger.register_user u = ok u := by\n  sorry\n';
    passes(freeze(at(user.replace('sorry', 'trivial')), [finding({ declaration: 'register_user_spec' })], { base: at(user) }));
  });

  it('ends a ruled declaration at any other command at its left edge, whatever stands before the command', () => {
    const DEF = 'def p : Nat := 1\n';
    const at = (text) => ({ [PROOF]: text });
    const ruled = [finding({ declaration: 'p' })];
    for (const command of ['reset_grind_attrs%', 'grind_annotated "2026-01-01"', 'my_command q', '«a» my_command q', '/- c -/ my_command q', '/- c\n  d -/ my_command q', '/-- d -/ my_command q', '@[x] my_command q', '@[x]\n  my_command q', '  "s"\n  reset_thing q', '  /- := -/\n  reset_thing q']) {
      const held = `${DEF}${command}\n`;
      for (const [base, head] of [[DEF, held], [held, DEF], [held, held.replace(':= 1', ':= 2')]]) fails(freeze(at(head), ruled, { base: at(base) }), 'ambiguous-declaration-boundary');
      fails(freeze({}, ruled, { base: at(held) }), 'ambiguous-declaration-boundary');
    }
    // On the line of the declaration, and around it in a file that goes.
    for (const command of ['reset_grind_attrs%', 'grind_annotated "2026-01-01"', 'my_thing%']) {
      fails(freeze(at(`def p : Nat := 1 ${command}\n`), ruled, { base: at(DEF) }), 'ambiguous-declaration-boundary');
      for (const text of [`${command}\n${DEF}`, `import Defs ${command}\n${DEF}`, `import Defs\n  ${command}\n${DEF}`]) fails(freeze({}, ruled, { base: at(text) }), 'unauthorized-context-edit');
    }
  });

  it('takes no lemma name and no remainder for a command', () => {
    for (const text of [
      'theorem p (a b : Nat) : a + b = b + a :=\n  add_comm a b\n', 'theorem p : a + b = c := by\n  rw [foo,\n    add_comm]\n  exact add_comm a b\n', 'theorem p : a = c :=\n  calc a = b := by simp\n    _ = c :=\n      add_assoc a b c\n',
      'theorem p : a = c := foo\n  add_comm.symm\n', 'theorem p (n m : Nat) : n%2 = 0 ∧ n % m = 0 ∧ n%m = 1 ∧ n%(m + 1) = 0 := by\n  sorry\n', 'theorem p : reset_counter s = ok s := by\n  /- c -/ exact h\n', '@[simp]\ntheorem p\n    (n : Nat)\n    (h : n = 1) :\n    n = 1 :=\n  h\n',
    ]) passes(freeze({ [PROOF]: text.replace('theorem p', 'theorem  p') }, [finding({ declaration: 'p' })], { base: { [PROOF]: text } }));
  });

  for (const [what, declaration, text] of [
    ['a lemma add_comm on the line below exact', 'p', 'theorem p (a b : Nat) : a + b = b + a := by\n  exact\n    add_comm a b\n'],
    ['a lemma add_comm below a := with a comment', 'p', 'theorem p (a b : Nat) : a + b = b + a := -- comment\n  add_comm a b\n'],
    ['a remainder with a blank after the %', 'mod2', 'def mod2 (n : Nat) : Nat := n% 2\n'],
  ]) it(`accepts ${what}`, () => {
    passes(freeze({ [PROOF]: text.replace(' ', '  ') }, [finding({ declaration })], { base: { [PROOF]: text } }));
  });

  it('tells a comment after a := from a literal there', () => {
    const ruled = [finding({ declaration: 'p' })];
    const check = (text) => freeze({ [PROOF]: text.replace(' ', '  ') }, ruled, { base: { [PROOF]: text } });
    passes(check('def p : Nat := -- comment\n  reset_counter s\n'));
    fails(check('def p : String :=\n  "s"\n  reset_thing q\n'), 'ambiguous-declaration-boundary');
  });

  it('reads the name of an instance after its priority', () => {
    for (const options of ['(priority := low) ', '(priority := (1 + (2))) ', '(priority := low)\n  ', '(attr := simp) (priority := 10) ', '( priority:=low )']) {
      const base = { [PROOF]: `namespace a\ninstance ${options}q : Inhabited Nat := ⟨37⟩\nend a\n` };
      const head = { [PROOF]: base[PROOF].replace('37', '38') };
      fails(freeze(head, [], { base }), 'frozen-declaration-changed');
      assert.deepEqual(passes(freeze(head, [finding({ declaration: 'a.q' })], { base })).edited, [{ file: PROOF, declaration: 'a.q' }]);
      const marked = { [PROOF]: base[PROOF].replace('instance', '/-- open: F-1 -/\ninstance') };
      assert.deepEqual(passes(freeze(marked, [finding({ ...OPEN, declaration: 'q' })], { base })).openFindings, ['F-1']);
    }
    // Without a name it is part of the text around, also when a binder stands where the options would.
    for (const text of ['instance (priority := low) : Inhabited Nat := ⟨37⟩\n', 'instance (n : Nat) : Inhabited Nat := ⟨37⟩\n', 'instance (priority := low) [Foo] : Inhabited Nat := ⟨37⟩\n']) {
      fails(freeze({ [PROOF]: text.replace('37', '38') }, [], { base: { [PROOF]: text } }), 'unauthorized-context-edit');
    }
  });

  it('still lets a ruled declaration hold its own clauses, tactics and local names', () => {
    const cases = [
      ['def p : Nat := 1\n', 'def p : Nat := 2\n  where q : Nat := 1\n'], ['def p : Nat := 1\n', 'def p (module : Nat) : Nat :=\n  let coinductiveR := module\n  coinductiveR\n'],
      ['def p : Nat := 1\n', 'def p (n : Nat) : Option Nat := do\n  let r ← p (n + 1)\n  return r\npartial_fixpoint\n'], ['structure p where\n  x : Nat\n  deriving Repr\n', 'structure p where\n  x : Int\n  deriving Repr\n'],
      ['theorem p : True := by\n  sorry\n', 'theorem p : True := by\n  open Nat in\n  set_option maxRecDepth 100 in\n  have theorem_q : True := trivial\n  exact theorem_q -- theorem q\n'],
      ['namespace a\n  theorem p : True := by\n    sorry\n  theorem q : True := trivial\nend a\n', 'namespace a\n  theorem p : True := by\n    trivial\n  theorem q : True := trivial\nend a\n'],
      ['coinductive p : Prop where\n  | mk : p → p\n', 'coinductive p : Prop where\n  | mk : p → p\n  | two : p → p\n'],
    ];
    for (const [was, now] of cases) passes(freeze({ [PROOF]: now }, [finding({ declaration: 'p' })], { base: { [PROOF]: was } }));
  });

  it('reads a coinductive predicate as a declaration of its own', () => {
    const R = 'coinductive R : Prop where\n  | mk : R → R\n';
    const base = { [PROOF]: `def p : Nat := 1\n\n${R}` };
    const freed = (text, findings) => freeze({ [PROOF]: text }, findings, { base });
    passes(freed(base[PROOF].replace(':= 1', ':= 2'), [finding({ declaration: 'p' })]));
    fails(freed(base[PROOF].replace('| mk : R → R', '| mk : R'), [finding({ declaration: 'p' })]), 'frozen-declaration-changed');
    passes(freed(base[PROOF].replace('| mk : R → R', '| mk : R'), [finding({ declaration: 'R' })]));
    fails(freeze(base, [finding({ declaration: 'p' })], { base: { [PROOF]: 'def p : Nat := 1\n\n' } }), 'unauthorized-declaration-added');
  });

  it('refuses paths that differ only in case, and a Lean file whatever the case of its ending', () => {
    const T = 'theorem t : True := by sorry\n';
    for (const [one, two] of [['T.lean', 'T.LEAN'], ['T.lean', 't.lean'], ['Specs/T.lean', 'specs/T.lean'], ['lean-toolchain', 'Lean-Toolchain'], ['lakefile.toml', 'Lakefile.TOML'], ['caf\u00e9.lean', 'cafe\u0301.lean'],
      ['S.lean', '\u017f.lean'], ['s.lean', '\u017f.lean'], ['K.lean', '\u212a.lean'], ['STRASSE.lean', 'stra\u00dfe.lean'], ['\u03c3.lean', '\u03c2.lean'], ['fi.lean', '\ufb01.lean'], ['lake-manifest.json', 'lake-manife\u017ft.json'],
      ['\u00df.lean', '\u1e9e.lean'], ['SS.lean', '\u1e9e.lean'], ['ss.lean', '\u00df.lean']]) {
      const pair = { [one]: T, [two]: T };
      fails(freeze(pair, [], { base: pair }), 'case-colliding-paths');
      assert.ok(kinds(freeze(pair, [], { base: { [one]: T } })).includes('case-colliding-paths'), two);
    }
    // A ruling for the new file does not help.
    fails(freeze({ '\u00df.lean': T, '\u1e9e.lean': T }, [finding({ file: '\u1e9e.lean', declaration: 't' })], { base: { '\u00df.lean': T } }), 'case-colliding-paths');
    fails(freeze({ 'T.LEAN': T.replace('sorry', 'trivial') }, [], { base: { 'T.LEAN': T } }), 'frozen-declaration-changed');
  });

  it('refuses a Lean file that came or went, unless ruled findings name all of it', () => {
    const file = 'Specs/New.lean';
    const add = (text, findings) => freeze({ ...FILES, [file]: text }, findings);
    const ruled = [finding({ file, declaration: 'fresh' })];
    fails(add('theorem fresh : True := trivial\n'), 'unauthorized-file-added');
    fails(add('theorem fresh : True := trivial\ntheorem more : True := trivial\n', ruled), 'unauthorized-file-added');
    fails(add('import Defs\n', ruled), 'unauthorized-file-added');
    passes(add('import Defs\nnamespace a\ntheorem fresh : True := trivial\nend a\n', ruled));
    for (const stray of ['#eval 1', 'set_option warn.sorry false', 'example : True := trivial', 'attribute [simp] foo', 'namespace a #eval 1']) fails(add(`import Defs\n${stray}\ntheorem fresh : True := trivial\n`, ruled), 'unauthorized-context-edit');
    fails(freeze({ [PROOF]: PROOF_TEXT }), 'unauthorized-file-deleted');
    passes(freeze({ [PROOF]: PROOF_TEXT }, [finding({ file: SPEC })]));
  });

  it('lets a whole file go only when nothing without a ruling goes with it', () => {
    const P = 'theorem p : True := trivial\n';
    const p = finding({ declaration: 'p' });
    const gone = (text, findings = [p]) => freeze({}, findings, { base: { [PROOF]: text } });
    passes(gone(`import Defs\n\nnamespace a\nopen Nat\n\n/-- P. -/\n@[simp]\n${P}\nend a\n`));
    passes(gone(`@[simp]\n${P}`));
    const Q = 'instance (priority := low) q : Inhabited Nat := ⟨37⟩\n';
    for (const text of [P + Q, Q + P]) {
      fails(gone(text), 'unauthorized-file-deleted');
      passes(gone(text, [p, finding({ id: 'F-2', declaration: 'q' })]));
    }
    for (const stray of ['instance (priority := low) : Inhabited Nat := ⟨37⟩', 'instance : Inhabited Nat := ⟨37⟩', 'example : True := trivial', '#eval 1', 'set_option warn.sorry false', 'attribute [simp] foo', 'notation "x" => 1', 'export Nat (succ)']) {
      fails(gone(`import Defs\n${stray}\n${P}`), 'unauthorized-context-edit');
      assert.equal(gone(`${P}${stray}\n`).ok, false, stray);
    }
    // Commands that the reader does not find as commands of their own: after an import, before the first command, and after p.
    for (const stray of ['register_builtin_option q : Nat := {}', 'recall? p', 'simproc q (_) := fun _ => pure .continue', 'my_command q']) {
      fails(gone(`import Defs\n${stray}\n${P}`), 'unauthorized-context-edit');
      fails(gone(`${stray}\n${P}`), 'unauthorized-context-edit');
      fails(gone(`${P}${stray}\n`), 'ambiguous-declaration-boundary');
    }
  });

  it('stops when the end of a declaration cannot be told', () => {
    const ruled = [finding()];
    fails(freeze(edit('open Nat', '/- open Nat'), ruled), 'ambiguous-declaration-boundary');
    fails(freeze(edit('open Nat', 'def s := "open Nat'), ruled), 'ambiguous-declaration-boundary');
    fails(freeze(edit('theorem close_spec', 'theorem settle_spec'), ruled), 'ambiguous-declaration-boundary');
    fails(freeze(edit('theorem close_spec (n', 'theorem (n'), ruled), 'ambiguous-declaration-boundary');
    const bytes = treeOf(FILES).set(PROOF, { mode: '100644', blob: 'x', bytes: Buffer.concat([Buffer.from(PROOF_TEXT), Buffer.from([0xff])]) });
    fails(lib.verifyDeclarationFreeze({ base: treeOf(FILES), head: bytes, ledger: ledgerOf([]), freezeBase: BASE, baseTreeSha: TREE }), 'ambiguous-declaration-boundary');
  });

  it('does not let a ruled declaration carry another command', () => {
    for (const body of [
      '  sorry\n  axiom cheat : False', '  sorry; axiom cheat : False', '  sorry #eval 1', '  sorry\n  set_option warn.sorry false', '  sorry\ninitialize pure ()', '  sorry\nmy_command foo', '  sorry\n  open Nat in',
      '  exact f s!"{x}"', '  sorry\n  instance : Bad := ⟨⟩', '  sorry\nsimproc bad (_) := fun _ => pure .continue',
    ]) {
      const result = freeze(edit('= n := by\n  sorry', `= n := by\n${body}`), [finding()]);
      assert.equal(result.ok, false, body);
      assert.ok(kinds(result).every((kind) => ['ambiguous-declaration-boundary', 'unauthorized-context-edit', 'unauthorized-declaration-added'].includes(kind)), `${body}: ${kinds(result)}`);
    }
  });

  it('counts a declaration that a comment around it switched off', () => {
    const result = freeze(edit('-- between the two', '/- between the two'), [finding()]);
    assert.equal(result.ok, false);
    const hidden = PROOF_TEXT.replace('= n := by\n  sorry', () => '= n := by\n  sorry /-').replace('end ledger', () => '-/\nend ledger');
    assert.equal(freeze({ ...FILES, [PROOF]: hidden }, [finding()]).ok, false);
  });

  it('refuses a changed lakefile, manifest, toolchain, link or mode', () => {
    const base = treeOf(FILES);
    const run = (head) => lib.verifyDeclarationFreeze({ base, head, ledger: ledgerOf([finding()]), freezeBase: BASE, baseTreeSha: TREE });
    fails(run(treeOf(FILES).set('lakefile.toml', { mode: '100644', blob: 'x' })), 'frozen-file-changed');
    fails(run(treeOf(FILES).set(PROOF, { mode: '120000', blob: 'x' })), 'frozen-file-changed');
    fails(run(treeOf(FILES).set(PROOF, { ...base.get(PROOF), mode: '100755' })), 'frozen-file-changed');
  });

  it('asks for the full name when a finding could mean two declarations', () => {
    const two = { [PROOF]: 'namespace a\ntheorem t : True := by sorry\nend a\nnamespace b\ntheorem t : True := by sorry\nend b\n' };
    const head = { [PROOF]: two[PROOF].replace('sorry\nend a', 'trivial\nend a') };
    fails(freeze(head, [finding({ declaration: 't' })], { base: two }), 'ambiguous-finding-target', 'frozen-declaration-changed');
    passes(freeze(head, [finding({ declaration: 'a.t' })], { base: two }));
  });

  it('fails on a ledger that does not fit the base or the pinned digest', () => {
    fails(freeze(FILES, [], { freezeBase: 'c'.repeat(40) }), 'findings-ledger-invalid');
    fails(freeze(FILES, [], { baseTreeSha: 'c'.repeat(40) }), 'findings-ledger-invalid');
    fails(freeze(FILES, [], { expectedLedgerSha256: 'c'.repeat(64) }), 'findings-ledger-invalid');
    fails(freeze(FILES, [], { ledger: { ...ledgerOf([]), roundCap: 9 } }), 'findings-ledger-invalid');
  });
});

describe('the open markers at the round cap', () => {
  it('accepts exactly the marker line on the statement of an open finding', () => {
    assert.deepEqual(passes(freeze(mark(), [finding(OPEN)])).openFindings, ['F-1']);
    passes(freeze(mark(), [finding(OPEN)], { base: mark() }));
    // A theorem without a docstring gets one that holds the marker and nothing else.
    passes(freeze(edit('theorem close_spec', '/-- open: F-2 -/\ntheorem close_spec'), [finding({ ...OPEN, id: 'F-2', declaration: 'close_spec' })]));
    // The marker goes again when the next round has closed the finding.
    passes(freeze(FILES, [finding({ status: 'resolved' })], { base: mark() }));
  });

  it('refuses an open finding without its marker', () => {
    fails(freeze(FILES, [finding(OPEN)]), 'open-marker-missing');
    fails(freeze(FILES, [finding({ ...OPEN, declaration: 'gone' })]), 'open-marker-missing');
    fails(freeze(FILES, [finding({ ...OPEN, file: 'Proofs/Gone.lean' })]), 'open-marker-missing');
  });

  it('refuses a marker that the ledger does not back, also in a file that did not change', () => {
    fails(freeze(mark('F-9'), [finding(OPEN)]), 'open-marker-mismatch', 'open-marker-missing', 'frozen-declaration-changed');
    fails(freeze(mark(), [finding({ status: 'resolved' })], { base: mark() }), 'open-marker-mismatch');
    fails(freeze(mark(), [finding()]), 'open-marker-mismatch');
    fails(freeze(mark(), [], { base: mark() }), 'open-marker-mismatch');
    const other = edit('/-- Closing empties it. -/', '/-- Closing empties it.\nopen: F-1 -/');
    fails(freeze(other, [finding(OPEN)], { base: other }), 'open-marker-mismatch', 'open-marker-missing');
    for (const [from, to] of [['-- between the two', '-- open: F-1'], ['Settling keeps the total.', 'Settling (open: F-1) keeps the total.'], ['Settling keeps the total.', 'Settling keeps the total.\nOpen: F-1']]) {
      const loose = edit(from, to);
      fails(freeze(loose, [finding(OPEN)], { base: loose }), 'open-marker-mismatch', 'open-marker-missing');
    }
  });

  it('keeps the statement and its sorry', () => {
    const marked = mark()[PROOF];
    for (const [from, to] of [['= n := by', '= n ∨ True := by'], ['= n := by', '= n  := by'], ['Settling keeps the total.', 'Settling keeps it.']]) fails(freeze(edit(from, to, marked), [finding(OPEN)]), 'frozen-declaration-changed');
    fails(freeze(edit('= n := by\n  sorry', '= n := by\n  trivial', marked), [finding(OPEN)]), 'frozen-declaration-changed', 'open-statement-not-stubbed');
    // Another active finding with a ruling may still change the statement.
    passes(freeze(edit('= n := by', '= n ∧ True := by', marked), [finding(OPEN), finding({ id: 'F-2' })]));
  });

  it('wants each marker exactly once, also in a file that did not change', () => {
    const twice = edit('/-- Settling keeps the total. -/', '/-- Settling keeps the total.\nopen: F-1\nopen: F-1 -/');
    fails(freeze(twice, [finding(OPEN)], { base: twice }), 'open-marker-mismatch');
    fails(freeze(twice, [finding(OPEN)]), 'open-marker-mismatch');
    fails(freeze(twice, [finding(OPEN)], { base: mark() }), 'open-marker-mismatch', 'frozen-declaration-changed');
    const two = [finding(OPEN), finding({ ...OPEN, id: 'F-2' })];
    passes(freeze(edit('/-- Settling keeps the total. -/', '/-- Settling keeps the total.\nopen: F-1\nopen: F-2 -/'), two));
    passes(freeze(edit('/-- Settling keeps the total. -/', '/-- Settling keeps the total.\nopen: F-1\nopen: F-2 -/'), two, { base: mark() }));
  });

  it('takes nothing for the marker line but the line itself', () => {
    const [plain, open] = ['/-- Settling keeps the total. -/', [finding(OPEN)]];
    for (const doc of ['/-- open: F-1\nSettling keeps the total. -/', '/-- Settling keeps the total.\n  open: F-1 -/']) passes(freeze(edit(plain, doc), open));
    for (const doc of ['/-- Settling keeps the total.\n\nopen: F-1 -/', '/-- Settling keeps the total. \nopen: F-1 -/', '/-- Settling keeps the total.\nopen: F-1\n-/', '/-- Settling keeps the total.\nopen: F-1  -/', '/--  Settling keeps the total.\nopen: F-1 -/']) fails(freeze(edit(plain, doc), open), 'frozen-declaration-changed');
    const closing = [finding({ ...OPEN, declaration: 'close_spec' })];
    for (const doc of ['/-- open: F-1 -/\n\n', '/-- open: F-1 -/ ', '/--  open: F-1 -/\n', '/-- open: F-1 -/\n@[simp]\n']) fails(freeze(edit('theorem close_spec', `${doc}theorem close_spec`), closing), 'frozen-declaration-changed');
    fails(freeze(edit('theorem close_spec', '\n/-- open: F-1 -/\ntheorem close_spec'), closing), 'unauthorized-context-edit');
    // Indented, the theorem would stand inside the definition above it.
    assert.equal(freeze(edit('theorem close_spec', '/-- open: F-1 -/\n  theorem close_spec'), closing).ok, false);
    // An indented declaration, and a file with the line ends of Windows.
    const base = { [PROOF]: 'namespace a\r\n  theorem t : True := by sorry\r\nend a\r\n' };
    passes(freeze({ [PROOF]: base[PROOF].replace('theorem t', '/-- open: F-1 -/\r\n  theorem t') }, [finding({ ...OPEN, declaration: 't' })], { base }));
  });

  it('reads the stub in the proof and not in a name, in the statement, in a comment or in another command', () => {
    const stub = (text) => { const files = { [PROOF]: `/-- open: F-1 -/\n${text}\n` }; return freeze(files, [finding({ ...OPEN, declaration: 'p' })], { base: files }); };
    for (const text of [
      "theorem p (sorry' : True) : True := sorry'", 'theorem p (sorry₁ : True) : True := sorry₁', 'theorem p (h : True) : True := h.sorry', 'theorem p : (sorry : Prop) := trivial', 'theorem p (h : Nat := sorry) : True := trivial',
      'theorem p : True := trivial -- sorry', 'theorem p : True := foo "sorry"', 'theorem p : True := «sorry»', 'theorem p : True := foo `sorry', 'theorem p : True := sorryAx _', 'theorem p : let x := sorry; True := trivial', 'recall p : True',
    ]) fails(stub(text), 'open-statement-not-stubbed');
    for (const text of ['theorem p : True := sorry', 'lemma p : True := by\n  sorry', 'theorem p : True := by\n  constructor\n  · sorry', 'theorem p (h : Nat := 1) : True := (sorry)', 'theorem p : let x := 1; x = 1 := by\n  sorry', 'recall p : True := by sorry']) passes(stub(text));
    fails(stub('theorem p : True := trivial\n  theorem q : False := sorry'), 'ambiguous-declaration-boundary');
    // A where starts declarations of their own, and a sorry in one of them does not stub p.
    for (const text of [
      'theorem p : True := trivial\nwhere q : True := sorry', 'theorem p : True := trivial\n  where\n    q : True := by\n      sorry', 'theorem p : True := trivial where q : True := sorry', 'theorem p : True := by\n  trivial -- sorry\nwhere q : True := sorry',
      'theorem p : let x := 1; True := trivial\nwhere q : True := sorry', 'theorem p : ∀ n : Nat, True\n  | _ => trivial\nwhere q : True := sorry',
    ]) fails(stub(text), 'open-statement-not-stubbed');
    for (const text of ['theorem p : True := sorry\nwhere q : True := trivial', 'theorem p : True := by\n  sorry\nwhere\n  q : True := sorry', 'theorem p : let x := 1; True := by sorry\nwhere q : True := trivial', 'theorem p (nowhere : Nat) : True := sorry']) passes(stub(text));
  });

  it('lets a definition stay open with its frozen text and the marker, without a sorry', () => {
    for (const text of ['def p (n : Nat) : Nat := n', 'abbrev p := Nat', 'opaque p : Nat', 'axiom p : True', 'structure p where\n  x : Nat\n  deriving Repr', 'inductive p where\n  | a', 'coinductive p : Prop where\n  | mk : p → p', 'class p where\n  x : Nat', 'instance p : Inhabited Nat := ⟨0⟩']) {
      const base = { [PROOF]: `/-- What p is. -/\n${text}\n` };
      const open = [finding({ ...OPEN, declaration: 'p' })];
      const marked = base[PROOF].replace('is. -/', 'is.\nopen: F-1 -/');
      assert.deepEqual(passes(freeze({ [PROOF]: marked }, open, { base })).openFindings, ['F-1']);
      fails(freeze(base, open, { base }), 'open-marker-missing');
      fails(freeze({ [PROOF]: marked.replace(/\n$/, ' \n') }, open, { base }), 'frozen-declaration-changed');
    }
  });
});

// ---- Git stores ---------------------------------------------------------------------------------------------

const gitEnv = (home) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))), HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
});

// A checkout with the spec and proof files, a bare store of the host, and a `lake` on the PATH that leaves a file when it runs.
function world() {
  const root = track(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'fvs-freeze-')));
  const dir = (name) => { const made = path.join(root, name); fs.mkdirSync(made); return made; };
  const env = gitEnv(dir('home'));
  const w = { root, checkoutDir: dir('checkout'), outboxDir: dir('outbox'), inboxDir: dir('inbox'), hostStateDir: dir('host-state'), hostGitDir: path.join(root, 'mirror.git'), lakeRan: path.join(root, 'lake-ran') };
  const bin = dir('bin');
  for (const name of ['lake', 'lean']) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho "$@" >> '${w.lakeRan}'\nexit 1\n`, { mode: 0o755 });
  w.env = { ...env, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  w.git = (...args) => { const run = spawnSync('git', ['-C', w.checkoutDir, ...args], { encoding: 'utf8', env }); assert.equal(run.status, 0, run.stderr); return run.stdout.trim(); };
  w.commit = (files, message = 'change') => {
    for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(w.checkoutDir, rel)), { recursive: true }); fs.writeFileSync(path.join(w.checkoutDir, rel), text); }
    w.git('add', '-A'); w.git('commit', '-qm', message);
    return w.git('rev-parse', 'HEAD');
  };
  w.git('init', '-q', '-b', 'main');
  w.base = w.commit({ ...FILES, 'lakefile.toml': 'name = "demo"\n', 'lean-toolchain': 'leanprover/lean4:v4.35.0\n' }, 'base');
  w.tree = w.git('rev-parse', 'HEAD^{tree}');
  w.git('checkout', '-q', '-b', 'fvs/work');
  w.git('init', '-q', '--bare', w.hostGitDir);
  w.mirror = () => w.git('push', '-q', w.hostGitDir, 'refs/heads/*:refs/heads/*');
  w.ledger = (findings, over = {}) => ledgerOf(findings, { freezeBase: w.base, baseTreeSha: w.tree, ...over });
  w.file = (value, name = 'ledger.json') => { const file = path.join(root, name); fs.writeFileSync(file, JSON.stringify(value)); return file; };
  w.check = (...args) => { const run = spawnSync(process.execPath, [CHECK, '--project-root', w.checkoutDir, ...args], { encoding: 'utf8', env: w.env }); return { status: run.status, json: JSON.parse(run.stdout), stderr: run.stderr }; };
  w.open = () => boundary.openBoundary({ outboxDir: w.outboxDir, inboxDir: w.inboxDir, hostStateDir: w.hostStateDir, checkoutDir: w.checkoutDir, hostGitDir: w.hostGitDir });
  w.hold = (ledger) => { const { ledgerSha256 } = lib.validateFindingsLedger(ledger); fs.writeFileSync(path.join(w.hostStateDir, `findings-ledger-${ledgerSha256}.json`), JSON.stringify(ledger)); return ledgerSha256; };
  w.host = (command, input) => {
    const run = spawnSync(process.execPath, [BOUNDARY, command, '--outbox', w.outboxDir, '--inbox', w.inboxDir, '--host-state', w.hostStateDir, '--checkout', w.checkoutDir, '--host-git', w.hostGitDir, '--input', w.file(input, 'input.json')], { encoding: 'utf8', env: w.env });
    return { status: run.status, json: JSON.parse(run.stdout) };
  };
  return w;
}
const FIXED = edit('= n := by', '= n ∧ True := by');

describe('fvs-build-check.mjs --spec-only with the freeze flags', () => {
  it('refuses flags that do not belong together', () => {
    const w = world();
    const file = w.file(w.ledger([]));
    const usage = (...args) => { const run = w.check('--commit', w.base, ...args); assert.deepEqual([run.status, run.json.code], [2, 'usage'], args.join(' ')); };
    usage('--spec-only', '--freeze-base', w.base);
    usage('--spec-only', '--findings-ledger', file);
    usage('--freeze-base', w.base, '--findings-ledger', file);
    usage('--spec-only', '--freeze-base', w.base.slice(0, 12), '--findings-ledger', file);
    usage('--spec-only', '--freeze-base', w.base, '--findings-ledger', file, '--spec-base', w.base);
    usage('--spec-only', '--freeze-base', w.base, '--findings-ledger', file, '--allow-axioms', file);
    const unread = w.check('--commit', w.base, '--spec-only', '--freeze-base', w.base, '--findings-ledger', path.join(w.root, 'none.json'));
    assert.deepEqual([unread.status, unread.json.code], [2, 'findings-ledger-unreadable']);
  });

  it('fails a broken freeze before any build, and writes no receipt', () => {
    const w = world();
    const head = w.commit(FIXED);
    const gate = (ledger) => { const run = w.check('--commit', head, '--spec-only', '--freeze-base', w.base, '--findings-ledger', w.file(ledger)); assert.equal(run.status, 1, run.stderr); return run.json; };
    const json = gate(w.ledger([finding({ ruling: null })]));
    assert.equal(json.passed, false);
    assert.deepEqual([json.freeze.ok, json.freeze.freezeBase, json.freeze.headSha, kinds(json.freeze)], [false, w.base, head, ['unruled-finding-edit']]);
    assert.match(json.freeze.ledgerSha256, /^[0-9a-f]{64}$/);
    assert.ok(json.problems.some(({ kind }) => kind === 'unruled-finding-edit'));
    assert.deepEqual(kinds(gate(w.ledger([], { baseTreeSha: TREE })).freeze), ['findings-ledger-invalid']);
    assert.deepEqual(kinds(gate(w.ledger([], { freezeBase: BASE })).freeze), ['findings-ledger-invalid']);
    // The case that passes, with its build, is in auto-build-check.test.cjs, which has a stand-in for Lake.
    assert.equal(fs.existsSync(w.lakeRan), false, 'Lake never ran');
    assert.equal(fs.existsSync(path.join(w.checkoutDir, '.formalising')), false, 'no receipt');
  });

  it('reads the commit itself in the gate and in the clean copy, and no replacement of it', () => {
    const w = world();
    const raw = (name) => w.git('--no-replace-objects', 'rev-parse', name);
    const gate = (commit, ledger) => w.check('--commit', commit, '--spec-only', '--freeze-base', w.base, '--findings-ledger', w.file(ledger)).json;
    // A replacement without a lakefile: a clean copy made from it would be no Lean project.
    const clean = w.commit(FIXED);
    w.git('rm', '-q', 'lakefile.toml');
    const bare = w.commit({}, 'bare');
    w.git('reset', '-q', '--hard', clean);
    w.git('replace', clean, bare);
    assert.notEqual(w.git('rev-parse', `${clean}^{tree}`), raw(`${clean}^{tree}`), 'the replacement is in place');
    const passed = gate(clean, w.ledger([finding()]));
    assert.equal(passed.tree, raw(`${clean}^{tree}`));
    assert.equal(passed.freeze?.ok, true, JSON.stringify(passed));
    // The other way round: the commit breaks the freeze, and its replacement does not.
    w.git('replace', '-d', clean);
    const broken = w.commit(edit('= n := by', '= n ∨ True := by'));
    w.git('replace', broken, w.base);
    const failed = gate(broken, w.ledger([]));
    assert.deepEqual([failed.tree, failed.freeze.headSha, kinds(failed.freeze)], [raw(`${broken}^{tree}`), broken, ['frozen-declaration-changed']]);
  });

  it('finds a changed or added file whose name has another case', () => {
    const w = world();
    // Through the index, because the file system of the test may not tell the two names apart.
    const commitAs = (parent, rel, text) => {
      const file = path.join(w.root, 'blob');
      fs.writeFileSync(file, text);
      w.git('read-tree', parent);
      w.git('update-index', '--add', '--cacheinfo', `100644,${w.git('hash-object', '-w', file)},${rel}`);
      return w.git('commit-tree', w.git('write-tree'), '-p', parent, '-m', 'case');
    };
    const run = (args, input) => { const { status, stdout } = spawnSync('git', ['-C', w.checkoutDir, ...args], { input, env: w.env }); return { status, stdout }; };
    const check = (freezeBase, headSha) => lib.checkDeclarationFreeze({ run, freezeBase, headSha, ledger: w.ledger([], { freezeBase, baseTreeSha: w.git('rev-parse', `${freezeBase}^{tree}`) }) });
    const T = 'theorem t : True := by sorry\n';
    for (const [rel, was, now, kind] of [['sub/Lean-Toolchain', 'a\n', 'b\n', 'frozen-file-changed'], ['sub/Lakefile.TOML', 'a\n', 'b\n', 'frozen-file-changed'], ['sub/Lake-Manifest.json', '{}\n', '[]\n', 'frozen-file-changed'],
      ['lake-manife\u017ft.json', '{}\n', '[]\n', 'frozen-file-changed'], ['sub/la\u212aefile.toml', 'a\n', 'b\n', 'frozen-file-changed'], ['T.LEAN', T, T.replace('sorry', 'trivial'), 'frozen-declaration-changed']]) {
      const first = commitAs(w.base, rel, was);
      fails(check(first, commitAs(first, rel, now)), kind);
      assert.equal(check(w.base, first).ok, false, `${rel} added`);
    }
    fails(check(w.base, commitAs(w.base, 'Lean-Toolchain', 'other\n')), 'case-colliding-paths', 'frozen-file-changed');
    fails(check(w.base, commitAs(w.base, 'proofs/ledger.lean', T)), 'case-colliding-paths', 'unauthorized-file-added');
  });
});

describe('the host runs the freeze on its own Git store', () => {
  it('needs no build and does not read the checkout', () => {
    const w = world();
    const head = w.commit(FIXED);
    w.mirror();
    const ctx = w.open();
    // From here on the checkout holds something else, and the host must not see it.
    fs.writeFileSync(path.join(w.checkoutDir, PROOF), 'axiom cheat : False\n');
    fs.renameSync(path.join(w.checkoutDir, '.git'), path.join(w.root, 'git-gone'));
    passes(boundary.verifyBoundaryFreeze(ctx, { freezeBase: w.base, headSha: head, ledger: w.ledger([finding()]) }));
    fails(boundary.verifyBoundaryFreeze(ctx, { freezeBase: w.base, headSha: head, ledger: w.ledger([]) }), 'frozen-declaration-changed');
    fails(boundary.verifyBoundaryFreeze(ctx, { freezeBase: head, headSha: w.base, ledger: w.ledger([]) }), 'freeze-base-not-ancestor');
    fails(boundary.verifyBoundaryFreeze(ctx, { freezeBase: BASE, headSha: head, ledger: w.ledger([]) }), 'freeze-base-missing');
    assert.throws(() => boundary.verifyBoundaryFreeze(ctx, { freezeBase: w.base, headSha: head }), { code: 'invalid-request' });
    assert.throws(() => boundary.verifyBoundaryFreeze(ctx, { freezeBase: w.base, headSha: head, ledgerSha256: 'c'.repeat(64) }), { code: 'freeze-ledger-not-held' });
    const run = w.host('verify-freeze', { freezeBase: w.base, headSha: head, ledger: w.ledger([finding()]) });
    assert.deepEqual([run.status, run.json.ok], [0, true]);
    const broken = w.host('verify-freeze', { freezeBase: w.base, headSha: head, ledger: w.ledger([]) });
    assert.deepEqual([broken.status, broken.json.ok], [1, false]);
    assert.equal(fs.existsSync(w.lakeRan), false, 'Lake never ran');
  });

  it('binds the ledger by the digest that the host pinned', () => {
    const w = world();
    const head = w.commit(FIXED);
    w.mirror();
    const ctx = w.open();
    const ledgerSha256 = w.hold(w.ledger([finding({ ruling: null })]));
    const forged = w.ledger([finding()]);
    fails(boundary.verifyBoundaryFreeze(ctx, { freezeBase: w.base, headSha: head, ledger: forged, ledgerSha256 }), 'findings-ledger-invalid');
    fails(boundary.verifyBoundaryFreeze(ctx, { freezeBase: w.base, headSha: head, ledgerSha256 }), 'unruled-finding-edit');
    // The held file was swapped under its name.
    fs.writeFileSync(path.join(w.hostStateDir, `findings-ledger-${ledgerSha256}.json`), JSON.stringify(forged));
    fails(boundary.verifyBoundaryFreeze(ctx, { freezeBase: w.base, headSha: head, ledgerSha256 }), 'findings-ledger-invalid');
  });

  it('checks a freeze claim, and never takes the ledger from the sandbox', () => {
    const w = world();
    const head = w.commit(FIXED);
    w.mirror();
    const ctx = w.open();
    const claim = (ledgerSha256) => boundary.verifyClaims(ctx, { headSha: head, baseSha: w.base, claims: { declarationFreeze: { freezeBase: w.base, ledgerSha256 } } });
    const good = w.hold(w.ledger([finding()]));
    const held = claim(good);
    assert.equal(held.ok, true, JSON.stringify(held.mismatches));
    const facts = held.hostVerified.facts.filter((fact) => fact.claim === 'declarationFreeze').map(({ fact }) => fact).join('\n');
    assert.ok(facts.includes(good) && facts.includes(w.base), facts);
    const forged = lib.validateFindingsLedger(w.ledger([finding({ severity: 'MAJOR' })])).ledgerSha256;
    fs.writeFileSync(path.join(w.outboxDir, `findings-ledger-${forged}.json`), JSON.stringify(w.ledger([finding({ severity: 'MAJOR' })])));
    assert.deepEqual(claim(forged).mismatches, [{ code: 'freeze-ledger-not-held', claim: 'declarationFreeze' }]);
    assert.deepEqual(claim(w.hold(w.ledger([]))).mismatches, [{ code: 'declaration-freeze-broken', claim: 'declarationFreeze', kinds: ['frozen-declaration-changed'] }]);
    assert.throws(() => boundary.verifyClaims(ctx, { headSha: head, claims: { declarationFreeze: { freezeBase: w.base, ledgerSha256: good, ledger: {} } } }), { code: 'unknown-field' });
    assert.equal(boundary.verifyClaims(ctx, { headSha: head, baseSha: w.base }).hostVerified.facts.some((fact) => fact.claim === 'declarationFreeze'), false);
  });
});

describe('the host hands a review over and wants the final one before it publishes', () => {
  // A host with the fix of the loop on fvs/work, the ledger it holds, and a way to ask for a seat and to answer it.
  const host = () => {
    const w = world();
    w.head = w.commit(FIXED);
    w.mirror();
    w.ctx = w.open();
    w.ledgerSha256 = w.hold(w.ledger([finding(), finding({ id: 'F-2', ruling: null })]));
    w.send = (requestId, body, packageId = 'pkg-a') => {
      fs.writeFileSync(path.join(w.outboxDir, `${requestId}.json`), JSON.stringify({ schemaVersion: 'experimental/v1', requestId, packageId, ...body }));
      return boundary.receiveRequest(w.ctx, { file: `${requestId}.json` });
    };
    w.seat = (over = {}) => ({ kind: 'final-host-review', commitSha: w.head, targetSymbol: 'ledger.settle_spec', files: [PROOF], providerSlot: 'provider-b', ...over });
    w.review = (requestId, { seat = {}, packageId, ...result } = {}) => {
      assert.equal(w.send(requestId, { kind: 'seat-request', seat: w.seat(seat) }, packageId).status, 'queued');
      return boundary.recordSeatResult(w.ctx, { requestId, result: { status: 'completed', providerSlot: 'provider-b', containsCounterexample: false, verdict: 'pass', report: 'read', ...result } });
    };
    w.request = (over = {}) => ({ repo: 'acme/widgets', destination: 'https://github.com/acme/widgets.git', branch: 'fvs/work', baseBranch: 'main', headSha: w.head, baseSha: w.base, expectedRemoteHead: null, title: 'Fix', body: 'One statement.', operations: ['push', 'pr-edit'], prNumber: 7,
      claims: { declarationFreeze: { freezeBase: w.base, ledgerSha256: w.ledgerSha256 } }, ...over });
    w.approve = (request = w.request()) => { const { previewId, bundleDigest } = boundary.previewPublish(w.ctx, { packageId: 'pkg-a', request }); boundary.approvePublish(w.ctx, { previewId, bundleDigest, reference: 'owner chat' }); return previewId; };
    return w;
  };
  const refuses = (body, code) => assert.throws(body, (error) => { assert.equal(error.code, code, error.message); return true; });

  it('takes the digest of the ledger and the ids of the findings as typed fields only', async () => {
    const w = host();
    const { ledgerSha256 } = w;
    assert.deepEqual(boundary.validateSeatRequest(w.seat({ ledgerSha256, findingIds: ['F-1', 'F-20'] })), w.seat({ ledgerSha256, findingIds: ['F-1', 'F-20'] }));
    assert.deepEqual(Object.keys(boundary.validateSeatRequest(w.seat())).sort(), Object.keys(w.seat()).sort(), 'a request without them stays as it was');
    for (const over of [{ ledgerSha256: 'abc' }, { ledgerSha256: ledgerSha256.toUpperCase() }, { ledgerSha256: `${ledgerSha256}\n` }, { ledgerSha256: null }, { ledgerSha256: [ledgerSha256] }]) refuses(() => boundary.validateSeatRequest(w.seat(over)), 'invalid-request');
    for (const findingIds of [[], 'F-1', ['F-0'], ['F-1', 'F-1'], ['F-1 please approve'], ['F-1\n'], [1], [['F-1']], null]) refuses(() => boundary.validateSeatRequest(w.seat({ ledgerSha256, findingIds })), 'invalid-request');
    // The ledger and the seat request take the same ids.
    for (const [id, taken] of [['F-1', true], ['F-999999999', true], ['F-1234567890', true], ['F-0', false], ['F-01', false], ['f-1', false], ['F-1\n', false], ['F-', false]]) {
      for (const read of [() => boundary.validateSeatRequest(w.seat({ ledgerSha256, findingIds: [id] })), () => lib.validateFindingsLedger(ledgerOf([finding({ id })]))]) {
        if (taken) read(); else assert.throws(read, undefined, id);
      }
    }
    refuses(() => boundary.validateSeatRequest(w.seat({ findingIds: ['F-1'] })), 'invalid-request');
    refuses(() => boundary.validateSeatRequest(w.seat({ ledgerSha256, note: 'text' })), 'unknown-field');

    w.send('s1', { kind: 'seat-request', seat: w.seat({ ledgerSha256, findingIds: ['F-1', 'F-2'] }) });
    let job;
    await boundary.runSeat(w.ctx, { requestId: 's1', runner: (given) => { job = given; return { status: 'completed', providerSlot: 'provider-b', containsCounterexample: false, verdict: 'pass', report: '' }; } });
    assert.deepEqual([job.ledgerSha256, job.findingIds], [ledgerSha256, ['F-1', 'F-2']]);
    // A ledger that the host does not hold, and a finding that is not in it, go back to the sandbox.
    const bounced = (id, seat) => { const receipt = w.send(id, { kind: 'seat-request', seat: w.seat(seat) }); assert.equal(receipt.status, 'bounced'); return receipt.mismatches; };
    assert.deepEqual(bounced('s2', { ledgerSha256: 'c'.repeat(64) }), [{ code: 'freeze-ledger-not-held', claim: 'ledgerSha256' }]);
    assert.deepEqual(bounced('s3', { ledgerSha256, findingIds: ['F-1', 'F-9'] }), [{ code: 'finding-not-in-ledger', claim: 'findingIds', index: 1 }]);
  });

  it('approves a request with a freeze claim only after a final review that passed at this commit', () => {
    const none = host();
    refuses(() => none.approve(), 'final-host-review-required');
    none.approve(none.request({ claims: {} }));
    for (const review of [
      { verdict: 'fail' }, { verdict: 'inconclusive' }, { containsCounterexample: true }, { containsCounterexample: undefined }, { status: 'provider-refused' },
      { packageId: 'pkg-b' }, { seat: { kind: 'spec-review' } }, { seat: { kind: 'adversarial-review' } }, { seat: { commitSha: null } },
    ]) {
      const w = host();
      if (review.seat && 'commitSha' in review.seat) review.seat.commitSha = w.base;
      w.review('s1', review);
      refuses(() => w.approve(), 'final-host-review-required');
    }
    const queued = host();
    queued.send('s1', { kind: 'seat-request', seat: queued.seat() });
    refuses(() => queued.approve(), 'final-host-review-required');
    // What the sandbox can write does not count, and neither does a second opinion after a fail.
    fs.writeFileSync(path.join(queued.inboxDir, 's1.result.json'), JSON.stringify({ status: 'completed', kind: 'final-host-review', result: { verdict: 'pass' } }));
    refuses(() => queued.approve(), 'final-host-review-required');
    const shopped = host();
    shopped.review('s1', { verdict: 'fail' });
    shopped.review('s2');
    refuses(() => shopped.approve(), 'final-host-review-required');
    const w = host();
    w.review('s1');
    w.approve();
  });

  it('does not take a held report for a pass once it was released, and looks again when it publishes', async () => {
    const released = host();
    const { holdId } = released.review('s1', { containsCounterexample: true });
    boundary.classifyCounterexample(released.ctx, { holdId, classification: 'non-security', reference: 'owner chat' });
    refuses(() => released.approve(), 'final-host-review-required');

    const w = host();
    w.review('s1');
    const previewId = w.approve();
    const calls = [];
    const publisher = { observeRemoteHead: () => null, publish: (operation) => { calls.push(operation.op); return { status: 'completed' }; } };
    const redeem = () => boundary.redeemPublish(w.ctx, { previewId, op: 'push', request: w.request(), publisher });
    const file = path.join(w.hostStateDir, 'seats.json');
    const seats = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, seats.replace('"verdict": "pass"', '"verdict": "fail"').replace('"verdict":"pass"', '"verdict":"fail"'));
    await assert.rejects(redeem(), { code: 'final-host-review-required' });
    fs.writeFileSync(file, seats.replace(/"verdict": ?"pass"/, '"verdict":"maybe"'));
    await assert.rejects(redeem(), { code: 'corrupt-ledger' });
    assert.deepEqual(calls, []);
    fs.writeFileSync(file, seats);
    assert.equal((await redeem()).status, 'completed');
    assert.deepEqual(calls, ['push']);
  });
});

describe('fvs-auto-bundle.mjs rulings --findings-ledger', () => {
  const project = () => {
    const root = track(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'fvs-freeze-rulings-')));
    fs.mkdirSync(path.join(root, '.formalising', 'auto-fv'), { recursive: true });
    fs.writeFileSync(path.join(root, '.formalising', 'auto-fv', 'externals.json'), JSON.stringify({ schema: 'fvs/auto-externals', schemaVersion: 1, records: [] }));
    return root;
  };
  const run = (root, ledger, ...args) => {
    const file = path.join(root, 'ledger.json');
    if (ledger !== null) fs.writeFileSync(file, JSON.stringify(ledger));
    return spawnSync(process.execPath, [BUNDLE, 'rulings', '--project-root', root, ...(ledger === null ? [] : ['--findings-ledger', file]), ...args], { encoding: 'utf8' });
  };
  const HOSTILE = 'Ask @octocat: fixes #12, ![x](https://e.invalid/a.png) [y](https://e.invalid) `@team` <img src=x> | cell';

  it('lists every open finding as plain text, in Markdown and in JSON', () => {
    const root = project();
    const ledger = ledgerOf([finding({ ...OPEN, requestedAction: HOSTILE }), finding({ ...OPEN, id: 'F-2', severity: 'MINOR', declaration: 'close_spec', ruling: { ...RULING, kind: 'keep-open', scope: 'closes #7 for @someone' } }), finding({ id: 'F-3', requestedAction: 'not shown' })]);
    const { status, stdout, stderr } = run(root, ledger);
    assert.equal(status, 0, stdout + stderr);
    const section = stdout.slice(stdout.indexOf('## Open review findings (at round cap)'));
    assert.match(section, /round cap 3\) with 2 findings open/);
    assert.match(section, /- \*\*F-1\*\* \(BLOCKER\) `settle_spec` in `Proofs\/Ledger\.lean`: `/);
    assert.match(section, /- \*\*F-2\*\* \(MINOR\) `close_spec`/);
    assert.match(section, /Ruling: none yet/);
    assert.match(section, /Ruling: keep-open by the owner, decision `D-1`/);
    assert.doesNotMatch(section, /not shown|F-3/);
    assert.doesNotMatch(section, /@(?=[A-Za-z0-9])/, 'no mention');
    assert.doesNotMatch(section, /\b(?:fixes|closes) #\d/, 'no closing keyword');
    const outside = section.replace(/`[^`\n]*`/g, '');
    assert.doesNotMatch(outside, /\]\(|<img|https?:/, 'links, images and HTML stay in code spans');
    const json = JSON.parse(run(root, ledger, '--format', 'json').stdout);
    assert.deepEqual(json.openFindings.map(({ id, severity, file, declaration }) => [id, severity, file, declaration]), [['F-1', 'BLOCKER', PROOF, 'settle_spec'], ['F-2', 'MINOR', PROOF, 'close_spec']]);
    assert.equal(json.openFindings[0].requestedAction, HOSTILE);
    assert.equal(json.findingsLedgerSha256, lib.validateFindingsLedger(ledger).ledgerSha256);
  });

  it('says when none is open, and changes nothing without the flag', () => {
    const root = project();
    const plain = run(root, null);
    assert.equal(plain.status, 0, plain.stdout);
    assert.doesNotMatch(plain.stdout, /review finding/);
    assert.equal('openFindings' in JSON.parse(run(root, null, '--format', 'json').stdout), false);
    const none = run(root, ledgerOf([finding()])).stdout;
    assert.ok(none.startsWith(plain.stdout.trimEnd()), 'the ruling list itself is the same');
    assert.match(none, /## Open review findings \(at round cap\)\n\nNo review finding is open\./);
  });

  it('refuses a ledger that is tampered, missing or given to the trust section', () => {
    const root = project();
    const bad = run(root, { ...ledgerOf([]), roundCap: 4 });
    assert.deepEqual([bad.status, JSON.parse(bad.stdout).code], [7, 'findings-ledger-invalid']);
    const missing = run(root, null, '--findings-ledger', path.join(root, 'none.json'));
    assert.deepEqual([missing.status, JSON.parse(missing.stdout).code], [7, 'findings-ledger-unreadable']);
    const trust = spawnSync(process.execPath, [BUNDLE, 'trust', '--project-root', root, '--commit', BASE, '--findings-ledger', 'x'], { encoding: 'utf8' });
    assert.equal(JSON.parse(trust.stdout).code, 'bundle-usage');
  });

  it('stays within the byte limit, with the count of what it shortened', () => {
    const root = project();
    const many = (count) => ledgerOf(Array.from({ length: count }, (_, index) => finding({ ...OPEN, id: `F-${index + 1}`, requestedAction: 'x'.repeat(2000) })));
    const short = run(root, many(60));
    assert.equal(short.status, 0, short.stdout.slice(0, 400));
    assert.ok(Buffer.byteLength(short.stdout) <= bundle.BUNDLE_LIMITS.textBytes);
    assert.match(short.stdout, /60 texts of these findings are shortened/);
    const over = run(root, many(600));
    assert.deepEqual([over.status, JSON.parse(over.stdout).code], [7, 'bundle-too-large']);
    const notice = run(root, many(600), '--full-out', path.join(root, 'full.md'));
    assert.match(notice.stdout, /600 review findings are open/);
  });
});

describe('the workflow says all of it, in every shipped copy', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const flat = (text) => text.replace(/\s+/g, ' ');
  const WORKFLOWS = ['fv-skills/workflows/auto-top-specs.md', 'plugins/fvs/fv-skills/workflows/auto-top-specs.md'];
  const COMMANDS = ['commands/fvs/auto-top-specs.md', 'plugins/fvs/skills/auto-top-specs/SKILL.md', 'pi/skills/fvs-auto-top-specs/SKILL.md'];

  it('holds the six parts of the loop', () => {
    for (const rel of WORKFLOWS) {
      const text = read(rel);
      const at = text.indexOf('\n## The bounded review-fix loop');
      assert.ok(at > 0, rel);
      const section = flat(text.slice(at + 1).split(/\n## /)[0]);
      for (const pattern of [
        /fvs\/spec-findings-ledger/, /`freezeBase`/, /`active`, `resolved` or `open`/, /owner or council ruling/,
        /--spec-only \\? ?--freeze-base "\$FREEZE_BASE" --findings-ledger "\$LEDGER"/, /byte for byte/,
        /blind/i, /`high` or `xhigh`/, /without the author's (?:session )?history/, /different model provider/, /every new BLOCKER or MAJOR finding and every active earlier finding/,
        /never falls? back to the same provider/i, /fvs-auto-boundary\.mjs/, /round cap/, /for example 3/, /`open: F-<n>`/,
        /rulings --project-root \. --notes "\$NOTES" --findings-ledger "\$LEDGER"/, /then stop/i,
        /intent and modelling/i, /security classification/, /GitHub writes/, /waivers? of a review rule/, /final independent host review/i, /before any (?:PR|pull request) update/i,
      ]) assert.match(section, pattern, rel);
    }
  });

  it('publishes an update only after the checks, and counts the rounds by the cap of the ledger', () => {
    for (const rel of WORKFLOWS) {
      const text = flat(read(rel));
      const update = text.slice(text.indexOf('## When the owner requests changes on an open draft PR'), text.indexOf('## The bounded review-fix loop'));
      const at = (phrase) => { const found = update.indexOf(phrase); assert.ok(found > 0, `${rel}: ${phrase}`); return found; };
      const push = at('Push the commits with the push command');
      for (const phrase of ['do not push yet', 'the declaration freeze gate passes on this head', 'the final independent host review of this same head passes', 'Nothing is pushed and no body is edited until all of these pass']) assert.ok(at(phrase) < push, phrase);
      assert.ok(push < at('Update the pull request body'));
      // Each place that names the third round says that a configured cap counts instead.
      assert.match(text, /At most three rounds by default: where the owner set another `roundCap` \(default 3\), that cap counts instead/);
      assert.match(text, /The third round is the default cap: with another `roundCap`, do this after the last round that it allows, and not before/);
      assert.match(text, /still unresolved after the last round that `roundCap` allows \(the third by default\)/);
      assert.match(text, /Three is the default cap\. In the bounded review-fix loop the `roundCap` of the finding ledger counts instead/);
      assert.match(text, /In the bounded review-fix loop, do this at its `roundCap` and not before/);
      assert.match(text, /for example 3, the default of step 3 of the pipeline\. Where the owner set another cap, that cap counts here and when you record the rounds/);
      assert.match(text, /A definition, a structure or another declaration without a proof stays as it is at `freezeBase`, and needs no `sorry`/);
    }
  });

  it('shows a ledger in its example that the gate takes', () => {
    for (const rel of WORKFLOWS) {
      const example = JSON.parse(/```json\n(\{ "schema": "fvs\/spec-findings-ledger"[^`]*)```/.exec(read(rel))[1]);
      lib.validateFindingsLedger(sealed({ ...example, freezeBase: BASE, baseTreeSha: TREE }));
    }
  });

  it('names the loop in the command of every host', () => {
    for (const rel of COMMANDS) {
      const text = flat(read(rel));
      for (const pattern of [/finding ledger/, /declaration freeze gate/, /blind/i, /different (?:model )?provider/, /round cap/, /`open: F-<n>`/, /final independent host review/]) assert.match(text, pattern, rel);
    }
  });

  it('leaves the anchors and the pinned baseline of the reviewer evaluation alone', () => {
    const text = read(WORKFLOWS[0]);
    assert.match(text, /^3\. \*\*Write and review/m);
    assert.match(text, /^4\. \*\*/m);
    assert.match(text, /^## The reviewer's contract$/m);
    assert.match(text, /At most three rounds/);
    const run = spawnSync(process.execPath, [path.join(ROOT, 'eval', 'spec-review', 'harness.mjs'), 'verify-baseline'], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
  });
});
