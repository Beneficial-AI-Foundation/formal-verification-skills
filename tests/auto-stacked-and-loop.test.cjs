'use strict';

// The opt-in snapshot and stacked run modes of the auto track, the spec review-fix loop and the patch audit: what the
// engine records and labels, and what the workflows, commands and starter templates promise.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const fixtures = require('./helpers/multicrate-fixtures.cjs');

const { cli, git, ROOT } = fixtures;
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const flat = (file) => read(file).replace(/\s+/g, ' ');
const URL = 'https://example.invalid/pr/';

let auto, bundle, check;
before(async () => {
  auto = await import('../scripts/fvs-auto.mjs');
  bundle = await import('../scripts/fvs-auto-bundle.mjs');
  check = await import('../scripts/fvs-build-check.mjs');
  fixtures.use(auto);
});
after(fixtures.cleanup);

const extracted = () => fixtures.extracted((at) => [fixtures.unit(at, 'demo', [fixtures.fn('demo::item', 'src/lib.rs', 3)])]);
const commit = (root, message) => { git(root, 'commit', '-q', '--allow-empty', '-m', message); return git(root, 'rev-parse', 'HEAD'); };
const recordPr = (root, kind, ...args) => {
  const run = cli('record-pr', '--project-root', root, '--kind', kind, ...args);
  assert.equal(run.status, 0, run.stdout);
  return run.json;
};
const open = (root, kind, number, head) => recordPr(root, kind, '--url', `${URL}${number}`, '--branch', `fvs/${kind}`, '--head', head);
const state = (root, brief = false) => auto.readState({ projectRoot: root, brief });
const specsFile = (root) => path.join(root, '.formalising/auto-fv/specs.json');

// A passing build check of `head` against `specBase`, as the build check writes it.
function receipt(root, head, specBase, extra = {}) {
  const folder = path.join(root, '.formalising/auto-fv/build-check');
  fs.mkdirSync(folder, { recursive: true });
  const semantic = { toolchain: { lean: 'Lean (version 4.35.0)', githash: 'a'.repeat(40) }, statements: [{ name: 'f', declaration: 'f', constants: 2, sha256: 'a'.repeat(64) }], bindings: [], dumps: { base: 'b'.repeat(64), head: 'c'.repeat(64) } };
  fs.writeFileSync(path.join(folder, `${head}.json`), JSON.stringify({ schema: 2, kind: 'fvs-build-check', accepted: true, label: 'accepted (build check)', commit: head, tree: 'b'.repeat(40),
    specFiles: [{ path: 'Specs/Demo.lean', sha256: 'e'.repeat(64), status: 'built', reason: null, statements: [{ name: 'f', line: 1, status: 'built', reason: null, axioms: ['propext'], beyondStandard: [], flags: [] }] }],
    flags: [], warnings: [], externals: { records: [] }, integrity: { semantic }, specBase, ...extra }));
}

describe('record-pr --kind extract', () => {
  it('keeps the extraction pull request apart from the spec and proof list, and changes no phase', () => {
    const root = extracted();
    const phase = state(root).phase;
    const head = commit(root, 'extraction');
    assert.equal(recordPr(root, 'extract', '--branch', 'fvs/extraction', '--head', 'HEAD').pr.head, head);
    recordPr(root, 'extract', '--url', `${URL}1`, '--branch', 'fvs/extraction', '--head', 'HEAD');
    let file = JSON.parse(fs.readFileSync(specsFile(root), 'utf8'));
    assert.equal(file.prs, undefined);
    assert.deepEqual([file.extractPr.kind, file.extractPr.url, file.extractPr.head], ['extract', `${URL}1`, head], 'the URL completes the record');
    for (const brief of [false, true]) assert.equal(state(root, brief).extractPr.url, `${URL}1`);
    assert.equal(state(root).phase, phase);

    open(root, 'spec', 2, 'HEAD');
    const merge = commit(root, 'landed');
    recordPr(root, 'extract', '--merged', '--merge-commit', merge);
    file = JSON.parse(fs.readFileSync(specsFile(root), 'utf8'));
    assert.deepEqual(file.prs.map((pr) => pr.kind), ['spec']);
    assert.deepEqual([file.extractPr.merged, file.extractPr.mergeCommit], [true, merge]);
    assert.equal(state(root).phase, 'specs', 'the merge of the extraction is not the merge of the specs');
  });

  it('refuses a malformed branch, head or URL, and takes the full hash of a head that is not local', () => {
    const root = extracted();
    const good = { '--branch': 'fvs/extraction', '--head': 'e'.repeat(40), '--url': `${URL}1` };
    const run = (change) => cli('record-pr', '--project-root', root, '--kind', 'extract', ...Object.entries({ ...good, ...change }).flat()).json;
    for (const [flag, values] of Object.entries({
      '--branch': ['two words', ' ', 'a\u00A0b', 'a\u0085b', 'a..b', 'x.lock', '-x', '@{-1}', 'a\tb', 'a:b'],
      '--head': ['abc1234', 'no-such-ref', 'E'.repeat(40), 'e'.repeat(41), 'e'.repeat(64), `${'e'.repeat(40)} `],
      '--url': ['http://example.invalid/pr/1', 'example.invalid/pr/1', 'https://', 'https:///x', 'https://example.invalid/a b', 'javascript:alert(1)', ' '],
    })) for (const value of values) {
      const json = run({ [flag]: value });
      assert.equal(json.code, 'usage', `${flag} ${JSON.stringify(value)}`);
      assert.ok(json.message.includes(flag), json.message);
    }
    assert.equal(fs.existsSync(specsFile(root)), false, 'nothing was recorded');
    assert.deepEqual([run({}).pr.head, run({}).pr.url], [good['--head'], good['--url']]);
  });

  it('reads a file without the field as before, and refuses a malformed one', () => {
    const root = extracted();
    open(root, 'spec', 2, 'HEAD');
    assert.equal('extractPr' in state(root), false);
    const file = JSON.parse(fs.readFileSync(specsFile(root), 'utf8'));
    fs.writeFileSync(specsFile(root), JSON.stringify({ ...file, extractPr: { kind: 'spec', branch: 'b', head: 'h' } }));
    assert.equal(cli('spec-status', '--project-root', root).json.code, 'malformed-specs');
    assert.equal(cli('record-pr', '--project-root', root, '--kind', 'release', '--branch', 'b', '--head', 'HEAD').json.code, 'usage');
  });
});

describe('a build check against an unmerged spec pull request', () => {
  it('is labelled preliminary by read-state and trust, and is accepted only against the real merge', () => {
    const root = extracted();
    const specHead = commit(root, 'specs');
    open(root, 'spec', 2, specHead);
    const proofHead = commit(root, 'proofs');
    open(root, 'proof', 3, proofHead);
    assert.match(state(root).warnings.join('\n'), /has no passing preliminary build check against the unmerged spec PR head/);

    receipt(root, proofHead, specHead);
    const label = `preliminary (checked against unmerged spec PR head ${specHead}; re-verify after spec merge)`;
    const view = state(root);
    assert.equal(view.phase, 'specs', 'an unmerged spec never reaches the proof phase or done');
    assert.ok(view.warnings.some((warning) => warning.endsWith(`is ${label}`)), view.warnings.join('\n'));
    assert.equal(auto.buildCheckReceipt(root, proofHead).accepted, false);
    const trust = bundle.trustSection({ projectRoot: root, commit: proofHead });
    assert.deepEqual([trust.build.accepted, trust.build.preliminary], [false, label]);
    const printed = spawnSync(process.execPath, [path.join(ROOT, 'scripts/fvs-auto-bundle.mjs'), 'trust', '--project-root', root, '--commit', proofHead], { encoding: 'utf8' });
    assert.equal(printed.status, 0, printed.stderr);
    assert.match(printed.stdout, /Build check: not accepted/);
    assert.ok(printed.stdout.includes(`Build check result: ${label}.`), printed.stdout);

    // Only a passing check of that very spec head gets the label.
    for (const [base, extra] of [['f'.repeat(40), {}], [specHead, { accepted: false, label: 'build check failed: a new axiom' }], [specHead, { integrity: {} }], [specHead, { schema: 1 }]]) {
      receipt(root, proofHead, base, extra);
      assert.equal(auto.buildCheckReceipt(root, proofHead).preliminary, undefined, JSON.stringify(extra));
    }

    // The owner merges the specs: the old result is neither preliminary nor accepted, and the open proof PR is restacked.
    receipt(root, proofHead, specHead);
    const merge = commit(root, 'spec merge');
    recordPr(root, 'spec', '--merged', '--merge-commit', merge);
    const restack = state(root);
    assert.equal(restack.phase, 'proofs');
    assert.match(restack.nextAction, new RegExp(`was recorded before this merge: do not open a second one\\. Merge ${merge} into its branch.*--spec-base ${merge}`));
    assert.deepEqual([auto.buildCheckReceipt(root, proofHead).accepted, auto.buildCheckReceipt(root, proofHead).preliminary], [false, undefined]);

    const restacked = commit(root, 'restacked proofs');
    open(root, 'proof', 3, restacked);
    receipt(root, restacked, merge);
    assert.equal(auto.buildCheckReceipt(root, restacked).accepted, true);
    assert.equal(bundle.trustSection({ projectRoot: root, commit: restacked }).build.preliminary, undefined);
  });
});

describe('a preliminary receipt', () => {
  const trust = (root, sha) => {
    const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts/fvs-auto-bundle.mjs'), 'trust', '--project-root', root, '--commit', sha], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  };

  it('does not become the final acceptance when its spec base is recorded as the merge later', () => {
    const root = extracted();
    const specHead = commit(root, 'specs');
    open(root, 'spec', 2, specHead);
    const proofHead = commit(root, 'proofs');
    open(root, 'proof', 3, proofHead);
    receipt(root, proofHead, specHead, { preliminary: true });
    assert.match(trust(root, proofHead), /Build check result: preliminary \(checked against unmerged spec PR head/);

    // The very commit the check used is recorded as the spec merge, and the same proof head again.
    recordPr(root, 'spec', '--merged', '--merge-commit', specHead);
    open(root, 'proof', 3, proofHead);
    for (const preliminary of [true, 'true', null, {}]) {
      receipt(root, proofHead, specHead, { preliminary });
      const view = state(root);
      assert.equal(view.phase, 'proofs', JSON.stringify(preliminary));
      assert.match(view.nextAction, /does not count: it is a preliminary receipt.*Run the build check again/);
      assert.equal(auto.buildCheckReceipt(root, proofHead).accepted, false);
      assert.match(trust(root, proofHead), /Build check: not accepted \(it is a preliminary receipt/);
      assert.doesNotMatch(trust(root, proofHead), /accepted \(build check\)/);
    }

    // A new check after the merge was recorded is final.
    receipt(root, proofHead, specHead, { preliminary: false });
    assert.equal(state(root).phase, 'done');
    assert.match(trust(root, proofHead), /Build check: accepted \(build check\)\./);
  });

  it('never prints what the file holds under preliminary or stale', () => {
    const root = extracted();
    const specHead = commit(root, 'specs');
    open(root, 'spec', 2, specHead);
    const proofHead = commit(root, 'proofs');
    open(root, 'proof', 3, proofHead);
    for (const forged of ['accepted (build check)', 'FORGED', { text: 'FORGED' }]) {
      for (const extra of [
        { schema: 1 },
        { schema: 1, accepted: false, label: 'accepted (build check)' },
        { schema: 1, accepted: false, label: 'build check failed: a new axiom' },
        { accepted: false, label: 'accepted (build check)' },
        { accepted: false, label: 'build check failed: a new axiom' },
      ]) {
        receipt(root, proofHead, specHead, { ...extra, preliminary: forged, stale: 'FORGED' });
        const held = auto.buildCheckReceipt(root, proofHead);
        assert.deepEqual([held.accepted, held.preliminary], [false, undefined]);
        for (const text of [trust(root, proofHead), JSON.stringify(state(root))]) {
          assert.doesNotMatch(text, /FORGED|accepted \(build check\)|\[object Object\]|Build check result/);
        }
        assert.match(state(root).warnings.join('\n'), /has no passing preliminary build check/);
      }
    }
    // Even after the spec PR merges, a rejected version-1 receipt with a forged acceptance label never prints acceptance.
    recordPr(root, 'spec', '--merged', '--merge-commit', specHead);
    open(root, 'proof', 3, proofHead);
    receipt(root, proofHead, specHead, { schema: 1, accepted: false, label: 'accepted (build check)' });
    assert.equal(state(root).phase, 'proofs');
    for (const text of [trust(root, proofHead), JSON.stringify(state(root))]) {
      assert.doesNotMatch(text, /accepted \(build check\)/);
      assert.match(text, /not accepted \(build check failed\)/);
    }
    // A legitimate rejection label mentioning an accepted externals record stays intact.
    const legit = 'build check failed: axiom foo needs an accepted externals record';
    receipt(root, proofHead, specHead, { schema: 2, accepted: false, label: legit });
    for (const text of [trust(root, proofHead), JSON.stringify(state(root))]) {
      assert.ok(text.includes(legit), text);
    }
  });
});

describe('read-state in the stacked run mode', () => {
  it('sends the run on to preliminary proofs, and keeps the phase until the real merge', () => {
    const root = extracted();
    const mode = (value) => assert.equal(cli('record-override', '--project-root', root, '--key', 'run-mode', '--value', value, '--reason', 'owner').status, 0);
    mode('stacked');
    assert.match(state(root).nextAction, /The run mode is stacked: record the spec PR and go on with preliminary proofs/);
    const specHead = commit(root, 'specs');
    open(root, 'spec', 2, specHead);

    let view = state(root);
    assert.equal(view.phase, 'specs');
    assert.match(view.nextAction, new RegExp(`do not wait for its merge.*/fvs:auto-execute.*--spec-base ${specHead}.*Every result is preliminary`));
    for (const value of ['gated', 'snapshot']) {
      mode(value);
      assert.match(state(root).nextAction, /the owner reviews and merges it\. After the merge/);
      assert.doesNotMatch(state(root).nextAction, /preliminary/);
    }
    mode('stacked');

    const proofHead = commit(root, 'proofs');
    open(root, 'proof', 3, proofHead);
    assert.match(state(root).nextAction, new RegExp(`finish the draft proof PR.*--commit ${proofHead} --spec-base ${specHead}`));
    receipt(root, proofHead, specHead, { preliminary: true });
    view = state(root);
    assert.equal(view.phase, 'specs');
    assert.match(view.nextAction, /passed its preliminary build check, so pause once for the owner/);
    recordPr(root, 'spec', '--merged', '--merge-commit', specHead);
    assert.equal(state(root).phase, 'proofs');
  });
});

describe('small build check fixes', () => {
  it('reads the commit it was given, not a replacement object', () => {
    const root = fixtures.project();
    const add = (name) => { fs.writeFileSync(path.join(root, name), '\n'); git(root, 'add', '-A'); return commit(root, name); };
    const [real, other] = [add('Real.lean'), add('Other.lean')];
    git(root, 'replace', real, other);
    assert.equal(check.gitTree(root, real, '').has('Other.lean'), false);
  });

  it('sees a coinductive declaration in a new Trusted file', () => {
    const base = check.memoryTree({});
    const head = check.memoryTree({ 'formal/trusted/New.lean': 'coinductive Stream : Prop\n' });
    assert.ok(check.checkIntegrity({ base, head }).problems.some((problem) => problem.kind === 'trusted-file-extra-code' && problem.detail.includes('`coinductive`')));
  });
});

describe('the workflow contracts', () => {
  const has = (file, ...needed) => { const text = flat(file); for (const part of needed) assert.ok(text.includes(part), `${file}: ${part}`); };

  it('auto-init asks four numbered questions, default first, and saves the answers itself', () => {
    const review = JSON.parse(read('fv-skills/templates/config.json')).spec_review;
    for (const key of ['skill', 'council_skill', 'fallback_reviewer', 'reviewer']) assert.equal(review[key], null, key);
    has('fv-skills/workflows/auto-init.md', '1. The FVS built-in spec reviewer (default).', '1. No council (default)', '1. Standard gated (default, `gated`)', '2. 2-part snapshot (`snapshot`)', '3. 3 stacked pull requests (`stacked`)',
      'never hand the owner a flag, a key name or a command to remember', '--key run-mode --value gated', 'docs/examples/council-skill/SKILL.md', 'so the skill never opens a menu inside a sandbox');
    has('commands/fvs/configure.md', '`council_skill`', '`fallback_reviewer`', '`reviewer` stays a runtime name');
  });

  it('the patch audit uses a council only on a recorded delegation and otherwise halts for the owner', () => {
    has('fv-skills/workflows/aeneas-extract.md', '**Council audit before the halt (optional).**', 'Without both, item 3 applies as written and the owner decides.', '**Halt for the owner**', 'on a tie, when a provider is unavailable');
    has('fv-skills/workflows/auto-extract.md', '### Auditing the translation patches', 'List every patch in the body of the pull request', '--kind extract');
    for (const file of ['fv-skills/references/auto-setup.md', 'docs/examples/council-skill/SKILL.md']) has(file, 'unless the agreement holds the owner\'s `Council delegation:` entry');
  });

  it('the spec loop is bounded, scoped, covers the head and never weakens a statement', () => {
    has('fv-skills/workflows/auto-top-specs.md', '## The spec review-fix loop', '`PASS`, `APPROVE`', '`APPROVE-WITH-EDITS`, `CHANGES`, `REVISE`', '`NO-VERDICT`', '`BLOCKED`', 'only a defect that this pull request adds or makes worse can block', 'at most five fix rounds', 'At the second `MAJOR` of the same kind',
      'PRE_ROUND_SHA', 'git diff --name-only', '--spec-only', 'must cover the exact head commit', 'Never weaken or drop a statement', '`open: F-<n>`', 'Never reword a brief to get past a filter', 'At most three rounds');
    has('fv-skills/references/auto-review-bundle.md', '### Open findings and parked questions');
  });

  it('auto-execute keeps the gated default and restacks with merges', () => {
    has('fv-skills/workflows/auto-execute.md', 'Start only when the owner has merged the spec pull request', 'The standard gated mode is the default', '### Restack after the spec merge', 'no rebase and no forced push', 'git merge --no-ff "$SPEC_MERGE"', '--commit "$NEW_PROOF_HEAD" --spec-base "$SPEC_MERGE"', 'you never record a merge that did not happen', '### Optional: attack the specs after the first snapshot');
  });

  it('the host playbook and every goal template are there, each template below 4,000 characters', () => {
    has('docs/examples/sandbox-setup-skill/SKILL.md', '## 7. Proactive Host Orchestrator Playbook', 'orca orchestration send --on <server>', 'ulimit -n', 'core.hooksPath=/dev/null', 'Never build sandbox code on the host');
    const blocks = [...read('docs/examples/goal-prompt-template.md').matchAll(/^## Template (\d): .*?```text\n([\s\S]*?)```/gms)];
    assert.deepEqual(blocks.map((block) => block[1]), ['1', '2', '3', '4', '5', '6']);
    for (const [, number, text] of blocks) {
      assert.ok(text.startsWith('/goal ') && text.includes('PAUSED:'), number);
      if (Number(number) > 2) assert.ok(text.length < 4000, `template ${number} has ${text.length} characters`);
    }
  });

  it('every build check command of the goal templates names the project root, and templates 2, 4 and 5 write the allowlist first', () => {
    const text = read('docs/examples/goal-prompt-template.md');
    const commands = [...text.matchAll(/`(node [^`]*fvs-build-check\.mjs[^`]*)`|`(fvs-build-check\.mjs [^`]*)`/g)].map((match) => match[1] ?? match[2]).filter((command) => !/^fvs-build-check\.mjs$/.test(command));
    assert.equal(commands.length, 3);
    for (const command of commands) assert.ok(command.includes('--project-root .'), command);
    for (const number of [2, 4, 5]) {
      const block = text.split(`## Template ${number}: `)[1].split('## Template ')[0].replace(/\s+/g, ' ');
      assert.match(block, /allowed-axioms --project-root \. --commit <\w+>.*fvs-build-check\.mjs --project-root \..*--allow-axioms \.formalising\/auto-fv\/allowed-axioms\.json/, String(number));
    }
  });

  it('the stacked mode goes on to preliminary proofs wherever a stop at the spec pull request is described', () => {
    has('fv-skills/workflows/auto-init.md', 'in the `gated` and `snapshot` run modes. In the opt-in `stacked` mode, preliminary proofs start on the unmerged spec head');
    has('fv-skills/workflows/auto-top-specs.md', '**Stop for the owner, unless the run mode is `stacked`.**', 'The phase stays `specs` until the real merge is recorded');
    has('commands/fvs/auto-top-specs.md', 'with the `stacked` run mode they go on to preliminary proofs instead');
  });

  it('the built-in reviewer runs in the loop without a menu, and the loop decides what a verdict leads to', () => {
    has('fv-skills/workflows/auto-top-specs.md', 'a fresh, blind context', 'Do not open the selection menu or the confirmation', 'every `APPROVE-WITH-EDITS`, `CHANGES` or `REVISE`, needs a fresh review of the updated head');
    has('commands/fvs/lean-spec-review.md', 'The unattended review-fix loop of `/fvs:auto-top-specs` does not enter this command');
  });

  it('the success oracle takes a delegated council ratification, and the owner\'s alone without a delegation', () => {
    for (const file of ['fv-skills/workflows/aeneas-extract.md', 'commands/fvs/aeneas-extract.md']) {
      has(file, 'or that of a delegate the owner recorded', 'A council approval counts only under the agreement\'s `Council delegation:` entry', 'With no recorded delegation, or once the council halts for the owner, only a human ratification by the owner counts');
    }
  });

  it('the sandbox guide has one publication rule and does not pin a version without these features', () => {
    has('docs/examples/sandbox-setup-skill/SKILL.md', '**Publish only a confirmed preview.**', 'the owner runs the previewed commands, or explicitly approves the host orchestrator running those same commands', 'either the owner runs those commands, or you run exactly those commands if the owner explicitly approved that');
    assert.doesNotMatch(read('docs/examples/sandbox-setup-skill/SKILL.md'), /fv-skills-baif@3\.0\.0|Only the owner runs[^.]*git push/);
  });

  it('nothing shipped names the removed boundary protocol, freeze scanner or findings ledger', () => {
    const files = ['commands', 'fv-skills', 'docs', 'scripts', 'plugins', 'pi'].flatMap((folder) => fs.readdirSync(path.join(ROOT, folder), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(?:md|mjs|cjs|js|json|lean)$/.test(entry.name)).map((entry) => path.join(entry.parentPath, entry.name)))
      .filter((file) => !/[\\/](?:node_modules|\.lake)[\\/]/.test(file));
    assert.ok(files.length > 100);
    for (const file of files) assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /fvs-auto-boundary|experimental\/v1|verify-freeze|--freeze-base|findings-ledger/, file);
  });
});
