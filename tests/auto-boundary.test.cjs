'use strict';

// Conformance kit for the experimental sandbox-to-host boundary (scripts/fvs-auto-boundary.mjs). The sandbox is a
// fake: a work repository, an outbox and an inbox in temporary folders. The host side is real: a bare mirror read with
// git, host-only records on disk, and a publisher that only writes down what it was asked to do. A wrong "yes" is the
// failure that matters, so most rows try to get something past the host and check that nothing changed.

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

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'fvs-auto-boundary.mjs');
const SCHEMA = 'experimental/v1';
const PROSE = 'SECRET-PROSE nonce reuse breaks the tag at counter 7';
const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');
const E1 = sha('evidence one');
const E2 = sha('evidence two');

let lib;
before(async () => { lib = await import(pathToFileURL(SCRIPT).href); });

const gitEnv = (home) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))), HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
});

// One fake sandbox with its host side. `head` adds one line to F.lean on fvs/work; `base` is main.
function world(options = {}) {
  const root = track(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'fvs-boundary-')));
  const dir = (name) => { const made = path.join(root, name); fs.mkdirSync(made); return made; };
  const env = gitEnv(dir('home'));
  const w = { root, checkoutDir: dir('checkout'), outboxDir: dir('outbox'), inboxDir: dir('inbox'), hostStateDir: dir('host-state'), hostGitDir: path.join(root, 'mirror.git'), clock: Date.parse('2026-01-05T10:00:00Z') };
  w.git = (...args) => {
    const run = spawnSync('git', ['-C', w.checkoutDir, ...args], { encoding: 'utf8', env });
    assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`);
    return run.stdout.trim();
  };
  w.commit = (file, text, message = 'change') => { fs.writeFileSync(path.join(w.checkoutDir, file), text); w.git('add', '-A'); w.git('commit', '-qm', message); return w.git('rev-parse', 'HEAD'); };
  w.mirror = () => w.git('push', '-q', '--force', w.hostGitDir, 'refs/heads/*:refs/heads/*');
  w.git('init', '-q', '-b', 'main');
  w.base = w.commit('F.lean', 'theorem old : True := trivial\n', 'base');
  w.git('checkout', '-q', '-b', 'fvs/work');
  w.head = w.commit('F.lean', 'theorem old : True := trivial\ntheorem added : True := trivial\n', 'head');
  w.git('init', '-q', '--bare', w.hostGitDir);
  w.mirror();
  w.options = { outboxDir: w.outboxDir, inboxDir: w.inboxDir, hostStateDir: w.hostStateDir, checkoutDir: w.checkoutDir, hostGitDir: w.hostGitDir, now: () => new Date(w.clock), ...options };
  w.ctx = lib.openBoundary(w.options);
  w.put = (requestId, body, file = `${requestId}.json`) => { fs.writeFileSync(path.join(w.outboxDir, file), JSON.stringify({ schemaVersion: SCHEMA, requestId, packageId: 'pkg-a', ...body })); return file; };
  w.send = (requestId, body) => lib.receiveRequest(w.ctx, { file: w.put(requestId, body) });
  w.inbox = (name) => JSON.parse(fs.readFileSync(path.join(w.inboxDir, name), 'utf8'));
  w.inboxText = () => fs.readdirSync(w.inboxDir).map((name) => fs.readFileSync(path.join(w.inboxDir, name), 'utf8')).join('\n');
  w.state = () => Object.fromEntries(fs.readdirSync(w.hostStateDir).filter((name) => name.endsWith('.json')).map((name) => [name, fs.readFileSync(path.join(w.hostStateDir, name), 'utf8')]));
  w.pause = (extra = {}) => ({ kind: 'pause', headSha: w.head, baseSha: w.base, stopCode: 'ready-for-resume', ...extra });
  w.pr = (extra = {}) => ({
    repo: 'acme/widgets', destination: 'https://github.com/acme/widgets.git', branch: 'fvs/work', baseBranch: 'main', headSha: w.head, baseSha: w.base,
    expectedRemoteHead: null, title: 'Prove added', body: 'One theorem.', operations: ['push', 'pr-edit'], prNumber: 7, ...extra,
  });
  w.seat = (extra = {}) => ({ kind: 'spec-review', commitSha: w.head, targetSymbol: 'Demo.added', files: ['F.lean'], providerSlot: 'provider-a', ...extra });
  w.records = (ledger) => JSON.parse(fs.readFileSync(path.join(w.hostStateDir, `${ledger}.json`), 'utf8')).entries;
  // Changes a host record behind the script's back.
  w.tamper = (ledger, change) => { const entries = w.records(ledger); change(entries); fs.writeFileSync(path.join(w.hostStateDir, `${ledger}.json`), JSON.stringify({ schemaVersion: SCHEMA, entries })); };
  // The owner's answer to the question as it stands now.
  w.answer = (decisionId, ruling, extra = {}) => { const { questionDigest, domain } = w.records('decisions')[decisionId]; return lib.answerDecision(w.ctx, { decisionId, ruling, questionDigest, domain, reference: 'chat', ...extra }); };
  w.approve = (preview) => { lib.approvePublish(w.ctx, { previewId: preview.previewId, bundleDigest: preview.bundleDigest, reference: 'owner chat' }); return preview.previewId; };
  w.preview = (request = w.pr(), packageId = 'pkg-a') => lib.previewPublish(w.ctx, { packageId, request });
  return w;
}

const code = (expected) => (error) => { assert.equal(error.code, expected, `${error.code}: ${error.message}`); return true; };
const refuses = (body, expected) => assert.throws(body, code(expected));
const decision = (extra = {}) => ({ decisionId: 'q1', domain: 'intent-modelling', packageId: 'pkg-a', scope: 'Demo.added', evidenceDigest: E1, question: PROSE, ...extra });

// Stands in for the remote and for GitHub. `failing` names the operations that report a failure.
function publisher(remoteHead = null, failing = new Set()) {
  const fake = {
    calls: [], remoteHead, failing,
    observeRemoteHead: () => fake.remoteHead,
    publish(operation) {
      fake.calls.push(operation);
      if (fake.failing.has(operation.op)) return { status: 'failed', error: 'refused by https://user:hunter2@github.com/acme/widgets.git' };
      if (operation.op === 'push') fake.remoteHead = operation.headSha;
      return { status: 'completed' };
    },
  };
  return fake;
}

describe('1. requests are idempotent and tamper-evident', () => {
  it('returns the first receipt for the same bytes and changes nothing', () => {
    const w = world();
    const first = w.send('r1', w.pause());
    assert.equal(first.status, 'accepted');
    assert.equal(first.idempotent, false);
    assert.equal(w.inbox('r1.receipt.json').sha256, first.sha256);
    const before = w.state();
    w.clock += 1000;
    const again = lib.receiveRequest(w.ctx, { file: 'r1.json' });
    assert.equal(again.idempotent, true);
    assert.equal(again.wakeOwner, false);
    assert.equal(again.sha256, first.sha256);
    assert.deepEqual(w.state(), before);
  });

  it('fails closed on other bytes under a known id, also from another file name', () => {
    const w = world();
    w.send('r1', w.pause());
    const [state, inbox] = [w.state(), w.inboxText()];
    w.put('r1', w.pause({ summary: 'changed' }));
    refuses(() => lib.receiveRequest(w.ctx, { file: 'r1.json' }), 'tampered-request-id');
    w.put('r1', w.pause({ stopCode: 'awaiting-owner-ruling' }), 'other.json');
    refuses(() => lib.receiveRequest(w.ctx, { file: 'other.json' }), 'tampered-request-id');
    assert.deepEqual(w.state(), state);
    assert.equal(w.inboxText(), inbox);
  });

  it('lets one command run at a time and stops on a record it cannot read', () => {
    const w = world();
    fs.writeFileSync(path.join(w.hostStateDir, 'host-state.lock'), '1\n');
    refuses(() => w.send('r1', w.pause()), 'host-state-locked');
    fs.rmSync(path.join(w.hostStateDir, 'host-state.lock'));
    fs.writeFileSync(path.join(w.hostStateDir, 'receipts.json'), '{');
    refuses(() => w.send('r1', w.pause()), 'host-state-corrupt');
    assert.equal(fs.existsSync(path.join(w.hostStateDir, 'host-state.lock')), false, 'a refusal releases the lock');
  });

  it('removes only its own lock, and only in the directory where it made it', async () => {
    for (const [kind, expected] of [['folder', 'boundary-replaced'], ['link', 'symlink-rejected'], ['lock', null]]) {
      const w = world();
      const lock = path.join(w.hostStateDir, 'host-state.lock');
      const previewId = w.approve(w.preview());
      const fake = publisher();
      // While the remote is asked, the directory or the lock file is replaced.
      fake.observeRemoteHead = () => {
        if (kind === 'lock') { fs.rmSync(lock); fs.writeFileSync(lock, 'another command\n'); return null; }
        fs.renameSync(w.hostStateDir, `${w.hostStateDir}-old`);
        if (kind === 'link') fs.symlinkSync(`${w.hostStateDir}-old`, w.hostStateDir); else fs.cpSync(`${w.hostStateDir}-old`, w.hostStateDir, { recursive: true });
        return null;
      };
      const redeem = lib.redeemPublish(w.ctx, { previewId, op: 'push', request: w.pr(), publisher: fake });
      if (expected) { await assert.rejects(redeem, code(expected)); assert.deepEqual(fake.calls, []); } else assert.equal((await redeem).status, 'completed');
      assert.equal(fs.existsSync(lock), true, `${kind}: a lock that this command did not make stays`);
    }
  });
});

describe('1b. a request that was cut off is finished once', () => {
  // A folder where the answer should go makes the last step fail, after the request was handled.
  const blocked = (w, id) => { const at = path.join(w.inboxDir, `${id}.receipt.json`); fs.mkdirSync(path.join(at, 'x'), { recursive: true }); return () => fs.rmSync(at, { recursive: true }); };

  it('repeats only the answer when the answer could not be written, and refuses other bytes meanwhile', () => {
    const w = world();
    const wrong = w.pause({ claims: { markers: [{ file: 'F.lean', pattern: 'not there' }] } });
    for (const [id, body, status] of [['r1', w.pause(), 'accepted'], ['r2', wrong, 'bounced'], ['r3', { kind: 'pr-request', ...w.pr() }, 'preview-ready'], ['r4', { kind: 'seat-request', seat: w.seat() }, 'queued']]) {
      const unblock = blocked(w, id);
      assert.throws(() => w.send(id, body), (error) => ['EISDIR', 'ENOTEMPTY', 'EEXIST', 'EPERM'].includes(error.code));
      const before = w.state();
      w.put(id, { ...body, packageId: 'pkg-z' }, 'swapped.json');
      refuses(() => lib.receiveRequest(w.ctx, { file: 'swapped.json' }), 'tampered-request-id');
      fs.rmSync(path.join(w.outboxDir, 'swapped.json'));
      unblock();
      const again = lib.receiveRequest(w.ctx, { file: `${id}.json` });
      assert.deepEqual([again.status, again.idempotent, w.inbox(`${id}.receipt.json`).status], [status, true, status]);
      assert.deepEqual(w.state(), before, `${id}: nothing was done twice`);
    }
    assert.equal(w.records('packages')['pkg-a'].mismatches, 0, 'the one false claim was counted once, and a true one cleared it');
  });

  it('reserves the id before it does anything, and finishes a journal that a crash left', () => {
    const w = world();
    // The records that the handler needs cannot be read, so the request stops half way.
    fs.writeFileSync(path.join(w.hostStateDir, 'packages.json'), '{');
    refuses(() => w.send('r1', w.pause()), 'host-state-corrupt');
    assert.deepEqual([w.records('receipts').r1.status, w.records('receipts').r1.receipt], ['reserved', undefined]);
    w.put('r1', w.pause({ summary: 'changed' }));
    refuses(() => lib.receiveRequest(w.ctx, { file: 'r1.json' }), 'tampered-request-id');
    fs.rmSync(path.join(w.hostStateDir, 'packages.json'));
    assert.equal(w.send('r1', w.pause()).status, 'accepted');
    assert.equal(lib.planResume(w.ctx, { packageId: 'pkg-a' }).allowResume, true, 'the retry is not taken for repeated evidence');

    const packages = w.records('packages');
    const next = structuredClone(packages);
    next['pkg-a'].mismatches = 2;
    fs.writeFileSync(path.join(w.hostStateDir, 'journal.json'), JSON.stringify({ schemaVersion: SCHEMA, entries: { packages: next } }));
    lib.checkDeadline(w.ctx, { decisionId: lib.openDecision(w.ctx, decision({ packageId: 'pkg-b' })).decisionId });
    assert.equal(w.records('packages')['pkg-a'].mismatches, 2);
    assert.equal(fs.existsSync(path.join(w.hostStateDir, 'journal.json')), false);
  });

  it('records a refused request as finished and tells the sandbox the code', () => {
    const w = world();
    refuses(() => w.send('r1', w.pause({ stopCode: 'completed' })), 'invalid-request');
    assert.deepEqual([w.inbox('r1.receipt.json').status, w.inbox('r1.receipt.json').code], ['rejected', 'invalid-request']);
    assert.equal(lib.receiveRequest(w.ctx, { file: 'r1.json' }).status, 'rejected');
    refuses(() => w.send('r1', w.pause()), 'tampered-request-id');
  });
});

describe('1c. a record that was changed or damaged stops the command', () => {
  // One world with an entry in every record.
  const full = async () => {
    const w = world();
    w.send('r1', w.pause());
    w.approve(w.preview());
    const [previewId] = Object.keys(w.records('previews'));
    await lib.redeemPublish(w.ctx, { previewId, op: 'push', request: w.pr(), publisher: publisher() });
    w.send('s1', { kind: 'seat-request', seat: w.seat() });
    const { holdId } = lib.recordSeatResult(w.ctx, { requestId: 's1', result: { status: 'completed', providerSlot: 'provider-a', containsCounterexample: true, verdict: 'fail', report: PROSE } });
    lib.openDecision(w.ctx, decision());
    w.answer('q1', 'yes');
    assert.deepEqual(lib.doctor(w.options).checks.filter((item) => !item.ok), []);
    return { w, previewId, holdId };
  };

  it('checks every entry of every record, in doctor and before use', async () => {
    const { w, previewId, holdId } = await full();
    const cases = [
      ['receipts', (all) => { all.r1 = null; }], ['receipts', (all) => { all.r1.receipt = null; }], ['receipts', (all) => { all.r1.sha256 = 'x'; }], ['receipts', (all) => { all.r1.requestId = ''; }], ['receipts', (all) => { all.r1.status = 'done'; }],
      ['receipts', (all) => { all.r1.status = 'reserved'; }],
      ...[{ schema: 'other' }, { schema: undefined }, { schemaVersion: 'experimental/v0' }, { schemaVersion: undefined }, { kind: 'approval' }, { kind: undefined }, { kind: ['pause'] }].map((change) => ['receipts', (all) => { Object.assign(all.r1.receipt, change); }]),
      ...['HEAD', 'a'.repeat(39), null, undefined].flatMap((headSha) => ['r1', 's1'].map((id) => ['receipts', (all) => { all[id].headSha = headSha; }])),
      ['previews', (all) => { all[previewId].untrusted.build.claim = { status: 'passed' }; }], ['previews', (all) => { all[previewId].untrusted.build.verification = 'host-verified'; }], ['previews', (all) => { delete all[previewId].untrusted; }],
      ['previews', (all) => { all[previewId].hostVerified.facts.push({ fact: 'the build passed' }); }], ['previews', (all) => { all[previewId].request.claims.buildClaim = { status: 'passed' }; }],
      ['holds', (all) => { all[holdId].commitSha = 'HEAD'; }],
      ['packages', (all) => { all['pkg-a'].stop.stopCode = 'fine'; }], ['packages', (all) => { all['pkg-a'].resumes = null; }], ['packages', (all) => { all['pkg-a'].mismatches = -1; }],
      ['decisions', (all) => { all.q1.domain = 'mechanical'; }], ['decisions', (all) => { all.q1.question = 'other'; }], ['decisions', (all) => { all.q1.status = 'approved'; }], ['decisions', (all) => { delete all.q1.answer; }],
      ['seats', (all) => { all.s1.status = 'ok'; }], ['seats', (all) => { all.s1.seat.command = 'x'; }],
      ['holds', (all) => { all[holdId].status = 'free'; }], ['holds', (all) => { all[holdId].seatRequestId = 's2'; }], ['holds', (all) => { all[holdId].reportSha256 = E1; }],
      ['previews', (all) => { all[previewId].operations.shift(); }], ['previews', (all) => { all[previewId].request.title = 'x'; }], ['previews', (all) => { all[previewId].status = 'ok'; }],
      ['approvals', (all) => { all[previewId].operations.shift(); }], ['approvals', (all) => { all[previewId].bundleDigest = E1; }],
      ['publish-ledger', (all) => { all[`${previewId}:push`].status = 'started'; }], ['publish-ledger', (all) => { all[`${previewId}:push`].status = null; }], ['publish-ledger', (all) => { all[`${previewId}:push`].digest = 'x'; }],
    ];
    for (const [ledger, change] of cases) {
      const file = path.join(w.hostStateDir, `${ledger}.json`);
      const good = fs.readFileSync(file, 'utf8');
      w.tamper(ledger, change);
      assert.deepEqual(lib.doctor(w.options).checks.filter((item) => !item.ok).map((item) => [item.id, item.code]), [['host-state', 'corrupt-ledger']], `${ledger}: ${change}`);
      fs.writeFileSync(file, good);
    }
    w.tamper('receipts', (all) => { all.r1.receipt = null; });
    refuses(() => lib.receiveRequest(w.ctx, { file: 'r1.json' }), 'corrupt-ledger');
    refuses(() => lib.timerTick(w.ctx), 'corrupt-ledger');
  });

  it('refuses a receipt without its schema and a preview that shows another build claim, before use', () => {
    const w = world();
    w.send('r1', w.pause());
    for (const change of [{ receipt: { schema: 'other' } }, { receipt: { schemaVersion: 'v0' } }, { receipt: { kind: 'approval' } }, { headSha: 'HEAD' }]) {
      const good = w.state()['receipts.json'];
      w.tamper('receipts', (all) => { Object.assign(all.r1, change, { receipt: { ...all.r1.receipt, ...change.receipt } }); });
      refuses(() => lib.receiveRequest(w.ctx, { file: 'r1.json' }), 'corrupt-ledger');
      fs.writeFileSync(path.join(w.hostStateDir, 'receipts.json'), good);
    }
    const { previewId, bundleDigest } = w.preview(w.pr({ claims: { buildClaim: { status: 'failed' } } }));
    w.tamper('previews', (all) => { all[previewId].untrusted.build.claim.status = 'passed'; });
    refuses(() => lib.approvePublish(w.ctx, { previewId, bundleDigest, reference: 'chat' }), 'corrupt-ledger');
  });

  it('keeps its records valid when a request names no real commit id', () => {
    const w = world({ limits: { maxClaimRetries: 0 } });
    for (const [index, headSha] of ['HEAD', { a: 1 }, 7].entries()) refuses(() => w.send(`bad-${index}`, w.pause({ headSha })), 'invalid-request');
    refuses(() => w.send('bad-seat', { kind: 'seat-request', seat: w.seat({ commitSha: 'HEAD' }) }), 'invalid-request');
    assert.equal(w.send('false-claim', w.pause({ headSha: 'a'.repeat(40) })).stopCode, 'claim-mismatch-cap');
    assert.equal(w.send('parked', w.pause({ headSha: 'HEAD' })).status, 'parked', 'a parked package answers before it looks at the commit');
    assert.equal(lib.doctor(w.options).ok, true);
    assert.equal(w.send('other', w.pause({ packageId: 'pkg-b' })).status, 'accepted');
  });

  it('stops everything when a seat points to a held report that is not recorded', async () => {
    const { w, previewId, holdId } = await full();
    const file = path.join(w.hostStateDir, 'holds.json');
    const good = fs.readFileSync(file, 'utf8');
    const fake = publisher(w.head);
    const redeem = () => lib.redeemPublish(w.ctx, { previewId, op: 'pr-edit', request: w.pr(), publisher: fake });
    const change = (changed) => () => w.tamper('holds', (all) => { Object.assign(all[holdId], changed); });
    for (const lose of [() => fs.rmSync(file), () => w.tamper('holds', (all) => { delete all[holdId]; }), change({ packageId: 'pkg-b' }), change({ commitSha: w.base }), change({ seatRequestId: 's2' })]) {
      lose();
      assert.deepEqual(lib.doctor(w.options).checks.filter((item) => !item.ok).map((item) => [item.id, item.code]), [['host-state', 'corrupt-ledger']], String(lose));
      for (const body of [() => lib.planResume(w.ctx, { packageId: 'pkg-a' }), () => lib.scheduleEligiblePackages(w.ctx, { packages: [{ packageId: 'pkg-a', authorized: true }] }), () => lib.buildNotification(w.ctx)]) refuses(body, 'corrupt-ledger');
      await assert.rejects(redeem(), code('corrupt-ledger'));
      fs.writeFileSync(file, good);
    }
    await assert.rejects(redeem(), code('package-blocked-by-held-counterexample'));
    assert.deepEqual(fake.calls, []);

    // A refused seat is not "held", but the report that came with the refusal is.
    const other = world();
    other.send('s1', { kind: 'seat-request', seat: other.seat() });
    lib.recordSeatResult(other.ctx, { requestId: 's1', result: { status: 'provider-refused', providerSlot: 'provider-a', containsCounterexample: true, report: PROSE } });
    fs.rmSync(path.join(other.hostStateDir, 'holds.json'));
    refuses(() => lib.planResume(other.ctx, { packageId: 'pkg-a' }), 'corrupt-ledger');
  });

  it('publishes nothing when the shown operations or a recorded outcome were changed', async () => {
    for (const [ledger, change] of [['previews', (all) => { Object.values(all)[0].operations.shift(); }], ['approvals', (all) => { Object.values(all)[0].operations.shift(); }], ['publish-ledger', (all) => { Object.values(all)[0].status = 'nearly'; }]]) {
      const { w, previewId, holdId } = await full();
      lib.classifyCounterexample(w.ctx, { holdId, classification: 'non-security', reference: 'chat' });
      w.tamper(ledger, change);
      const fake = publisher(w.head);
      await assert.rejects(lib.redeemPublish(w.ctx, { previewId, op: 'pr-edit', request: w.pr(), publisher: fake }), code('corrupt-ledger'));
      assert.deepEqual(fake.calls, []);
    }
  });

  // Each entry here is well formed, so only a comparison with the preview, or with the stored report, can find the change.
  it('compares every approval and every recorded operation with its preview', async () => {
    const { w, previewId, holdId } = await full();
    lib.classifyCounterexample(w.ctx, { holdId, classification: 'non-security', reference: 'chat' });
    const push = `${previewId}:push`;
    const cases = [
      ...[{ digest: E1 }, { headSha: w.base }, { baseSha: w.head }, { baseSha: null }, { repo: 'acme/other' }, { branch: 'fvs/other' }, { packageId: 'pkg-b' }].map((change) => ['publish-ledger', (all) => { Object.assign(all[push], change); }]),
      ['publish-ledger', (all) => { all['preview-none:push'] = { ...all[push], previewId: 'preview-none' }; delete all[push]; }],
      ['publish-ledger', (all) => { all[`${previewId}:pr-create`] = { ...all[push], op: 'pr-create' }; }],
      ...[{ headSha: w.base }, { previewId: 'preview-none' }, { bundleDigest: E1 }, { packageId: 'pkg-b' }].map((change) => ['approvals', (all) => { Object.assign(all[previewId], change); }]),
      ['approvals', (all) => { all[previewId].operations[0].digest = E1; }], ['approvals', (all) => { all[previewId].operations.reverse(); }],
      ['approvals', (all) => { all['preview-none'] = { ...all[previewId], previewId: 'preview-none' }; }],
    ];
    const fake = publisher(w.head);
    const redeem = () => lib.redeemPublish(w.ctx, { previewId, op: 'pr-edit', request: w.pr(), publisher: fake });
    for (const [ledger, change] of cases) {
      const file = path.join(w.hostStateDir, `${ledger}.json`);
      const good = fs.readFileSync(file, 'utf8');
      w.tamper(ledger, change);
      const seen = JSON.stringify(w.records(ledger));
      assert.deepEqual(lib.doctor(w.options).checks.filter((item) => !item.ok).map((item) => [item.id, item.code]), [['host-state', 'corrupt-ledger']], `${ledger}: ${seen}`);
      await assert.rejects(redeem(), code('corrupt-ledger'), `${ledger}: ${seen}`);
      fs.writeFileSync(file, good);
    }
    assert.deepEqual(fake.calls, []);
    assert.equal((await redeem()).status, 'completed', 'the untouched records are accepted');
  });

  it('takes a held report for released only with a full non-security classification of the stored report', async () => {
    const { w, previewId, holdId } = await full();
    const fake = publisher(w.head);
    const stopped = async (what) => {
      assert.deepEqual(lib.doctor(w.options).checks.filter((item) => !item.ok).map((item) => [item.id, item.code]), [['host-state', 'corrupt-ledger']], what);
      refuses(() => lib.scheduleEligiblePackages(w.ctx, { packages: [{ packageId: 'pkg-a', authorized: true }] }), 'corrupt-ledger');
      await assert.rejects(lib.redeemPublish(w.ctx, { previewId, op: 'pr-edit', request: w.pr(), publisher: fake }), code('corrupt-ledger'), what);
    };
    const full3 = { classification: 'non-security', classifiedAt: '2026-01-05T10:00:00.000Z', classifiedBy: 'owner', reference: 'chat' };
    const file = path.join(w.hostStateDir, 'holds.json');
    const good = fs.readFileSync(file, 'utf8');
    for (const change of [
      { status: 'released' }, { ...full3, status: 'released', classification: 'security-sensitive' }, { ...full3, status: 'released', classification: undefined }, { ...full3, status: 'released', classifiedAt: undefined },
      { ...full3, status: 'released', classifiedAt: '' }, { ...full3, status: 'released', classifiedBy: undefined }, { ...full3, status: 'released', classifiedBy: '' },
      { ...full3, status: 'released' }, // complete, but the seat still waits for exactly this report
      { status: 'held-security-sensitive' }, { ...full3, status: 'held-security-sensitive' }, { ...full3 },
    ]) {
      w.tamper('holds', (all) => { Object.assign(all[holdId], change); });
      await stopped(JSON.stringify(change));
      fs.writeFileSync(file, good);
    }
    lib.classifyCounterexample(w.ctx, { holdId, classification: 'security-sensitive', reference: 'chat' });
    assert.equal(lib.doctor(w.options).ok, true);
    await assert.rejects(lib.redeemPublish(w.ctx, { previewId, op: 'pr-edit', request: w.pr(), publisher: fake }), code('package-blocked-by-held-counterexample'));
    w.tamper('holds', (all) => { all[holdId].status = 'released'; });
    await stopped('released with a security-sensitive classification');
    w.tamper('holds', (all) => { all[holdId].status = 'held-security-sensitive'; });

    lib.classifyCounterexample(w.ctx, { holdId, classification: 'non-security', reference: 'chat' });
    assert.equal(lib.doctor(w.options).ok, true);
    for (const classifiedBy of ['not-owner', 'sandbox', 'agent', 'Owner', ['owner']]) {
      w.tamper('holds', (all) => { all[holdId].classifiedBy = classifiedBy; });
      await stopped(`classified by ${classifiedBy}`);
    }
    w.tamper('holds', (all) => { all[holdId].classifiedBy = 'owner'; });
    const report = path.join(w.hostStateDir, 'held-counterexamples', `${holdId}.json`);
    const stored = JSON.parse(fs.readFileSync(report, 'utf8'));
    fs.writeFileSync(report, JSON.stringify({ ...stored, report: { ...stored.report, report: 'harmless' } }));
    await stopped('another report');
    fs.rmSync(report);
    await stopped('no report');
    assert.deepEqual(fake.calls, []);
    fs.writeFileSync(report, JSON.stringify(stored));
    assert.equal((await lib.redeemPublish(w.ctx, { previewId, op: 'pr-edit', request: w.pr(), publisher: fake })).status, 'completed');
  });

  it('releases only the report that was stored for the seat', async () => {
    const { w, holdId } = await full();
    w.send('s2', { kind: 'seat-request', packageId: 'pkg-b', seat: w.seat() });
    const second = lib.recordSeatResult(w.ctx, { requestId: 's2', result: { status: 'completed', providerSlot: 'provider-a', containsCounterexample: true, verdict: 'fail', report: 'harmless' } }).holdId;
    const at = (id) => path.join(w.hostStateDir, 'held-counterexamples', `${id}.json`);
    const classify = () => lib.classifyCounterexample(w.ctx, { holdId: second, classification: 'non-security', reference: 'chat' });
    const good = fs.readFileSync(at(second), 'utf8');
    const secret = JSON.parse(fs.readFileSync(at(holdId), 'utf8'));
    // The whole other file, the other text under the right ids, and one changed word.
    for (const stored of [secret, { ...JSON.parse(good), report: secret.report }, { ...JSON.parse(good), seatRequestId: 's1' }]) {
      fs.writeFileSync(at(second), JSON.stringify(stored));
      refuses(classify, 'corrupt-ledger');
      assert.equal(lib.doctor(w.options).ok, false);
    }
    fs.writeFileSync(at(second), good);
    w.tamper('holds', (all) => { Object.assign(all[second], { seatRequestId: 's1', packageId: 'pkg-a' }); });
    refuses(classify, 'corrupt-ledger');
    assert.doesNotMatch(w.inboxText(), /SECRET-PROSE/);
  });

  it('binds the kind of the seat to its held report', async () => {
    const { w, holdId } = await full();
    const seat = () => w.tamper('seats', (all) => { all.s1.seat.kind = 'final-host-review'; });
    const hold = () => w.tamper('holds', (all) => { all[holdId].kind = 'final-host-review'; });
    const good = w.state();
    const restore = () => { for (const name of ['seats.json', 'holds.json']) fs.writeFileSync(path.join(w.hostStateDir, name), good[name]); };
    const release = () => lib.classifyCounterexample(w.ctx, { holdId, classification: 'non-security', reference: 'chat' });
    // Changed on one side any command sees it. Changed on both sides the stored report still says what it was.
    for (const [changes, loads] of [[[seat], true], [[hold], true], [[seat, hold], false]]) {
      for (const change of changes) change();
      assert.deepEqual(lib.doctor(w.options).checks.filter((item) => !item.ok).map((item) => [item.id, item.code]), [['host-state', 'corrupt-ledger']]);
      if (loads) refuses(() => lib.planResume(w.ctx, { packageId: 'pkg-a' }), 'corrupt-ledger');
      refuses(release, 'corrupt-ledger');
      restore();
    }
    // The digest covers the kind also when the stored file was changed along with both records.
    seat();
    hold();
    const file = path.join(w.hostStateDir, 'held-counterexamples', `${holdId}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), kind: 'final-host-review' }));
    refuses(release, 'corrupt-ledger');
    assert.doesNotMatch(w.inboxText(), /SECRET-PROSE/);
  });

  it('compares the receipt of a pull request with its preview', async () => {
    const w = world();
    const { previewId } = w.send('r1', { kind: 'pr-request', ...w.pr() });
    w.approve({ previewId, ...w.records('previews')[previewId] });
    const fake = publisher();
    const redeem = () => lib.redeemPublish(w.ctx, { previewId, op: 'push', file: 'r1.json', publisher: fake });
    const good = w.state()['receipts.json'];
    // Each of these is a well-formed receipt on its own.
    for (const change of [(r) => { r.receipt.kind = 'seat-request'; }, (r) => { r.headSha = w.base; }, (r) => { r.sha256 = E1; r.receipt.sha256 = E1; }, (r) => { r.receipt.packageId = 'pkg-b'; }, (r) => { r.receipt.previewId = 'preview-none'; }]) {
      w.tamper('receipts', (all) => change(all.r1));
      assert.deepEqual(lib.doctor(w.options).checks.filter((item) => !item.ok).map((item) => [item.id, item.code]), [['host-state', 'corrupt-ledger']], String(change));
      refuses(() => lib.receiveRequest(w.ctx, { file: 'r1.json' }), 'corrupt-ledger');
      await assert.rejects(redeem(), code('corrupt-ledger'), String(change));
      fs.writeFileSync(path.join(w.hostStateDir, 'receipts.json'), good);
    }
    fs.rmSync(path.join(w.hostStateDir, 'receipts.json'));
    await assert.rejects(redeem(), code('corrupt-ledger'), 'a lost receipt');
    fs.writeFileSync(path.join(w.hostStateDir, 'receipts.json'), good);
    assert.deepEqual(fake.calls, []);
    assert.equal(lib.receiveRequest(w.ctx, { file: 'r1.json' }).idempotent, true);
    assert.equal((await redeem()).status, 'completed');
  });
});

describe('2. claims are checked against the host object store', () => {
  const added = (line) => ({ claims: { addedLines: [{ file: 'F.lean', line }] } });

  it('accepts true claims and labels a build result as claimed by the sandbox only', () => {
    const w = world();
    const result = lib.verifyClaims(w.ctx, {
      headSha: w.head, baseSha: w.base, expectedBranchRef: 'refs/heads/fvs/work',
      claims: { addedLines: [{ file: 'F.lean', line: 'theorem added : True := trivial' }], markers: [{ file: 'F.lean', pattern: 'added : True' }], buildClaim: { status: 'passed', detail: 'host-verified' } },
    });
    assert.equal(result.ok, true, JSON.stringify(result.mismatches));
    assert.equal(result.hostVerified.label, 'Host-Verified Fact');
    assert.equal(result.untrusted.label, 'Untrusted Sandbox Claim');
    assert.equal(result.untrusted.build.verification, 'sandbox-claimed');
    assert.doesNotMatch(JSON.stringify(result.hostVerified), /passed|build/);
  });

  it('rejects an absent head, a stale head, a missing line, a line of the base, a missing marker and an unrelated base', () => {
    const w = world();
    const codes = (extra) => lib.verifyClaims(w.ctx, { headSha: w.head, baseSha: w.base, ...extra }).mismatches.map((item) => item.code);
    assert.deepEqual(codes({ headSha: 'a'.repeat(40) }), ['head-absent']);
    assert.deepEqual(codes({ headSha: w.base, expectedBranchRef: 'refs/heads/fvs/work' }), ['stale-head']);
    assert.deepEqual(codes(added('theorem missing : True := trivial')), ['added-line-missing']);
    assert.deepEqual(codes(added('theorem old : True := trivial')), ['line-already-at-base']);
    assert.deepEqual(codes({ claims: { addedLines: [{ file: 'None.lean', line: 'x' }] } }), ['added-line-missing']);
    assert.deepEqual(codes({ claims: { markers: [{ file: 'F.lean', pattern: 'theorem .*' }] } }), ['marker-missing'], 'a marker is literal text');
    assert.deepEqual(codes({ headSha: w.base, baseSha: w.head }), ['base-not-ancestor']);
    // A commit that exists only in the sandbox's checkout is not in the host store.
    assert.deepEqual(codes({ headSha: w.commit('F.lean', 'x\n') }), ['head-absent']);
  });

  it('refuses arguments and paths in place of ids, and a file that is a link in the commit', () => {
    const w = world();
    for (const headSha of ['HEAD', '--all', w.head.slice(0, 12), w.head.toUpperCase()]) refuses(() => lib.verifyClaims(w.ctx, { headSha }), 'invalid-request');
    for (const file of ['../F.lean', '/F.lean', 'a//b', '-x', '.git/config', 'a\\b', ':(top)F.lean']) refuses(() => lib.verifyClaims(w.ctx, { headSha: w.head, claims: { markers: [{ file, pattern: 'x' }] } }), 'unsafe-path');
    fs.symlinkSync('F.lean', path.join(w.checkoutDir, 'Link.lean'));
    const head = w.commit('G.lean', 'x\n');
    w.mirror();
    assert.equal(lib.verifyClaims(w.ctx, { headSha: head, claims: { markers: [{ file: 'Link.lean', pattern: 'F.lean' }] } }).ok, false);
  });

  it('runs no code of the checkout or of the calling environment, and reads no replacement object', () => {
    const w = world();
    const unmirrored = w.commit('G.lean', 'x\n');
    const sentinel = path.join(w.root, 'ran');
    const trap = path.join(w.root, 'trap.sh');
    fs.writeFileSync(trap, `#!/bin/sh\ntouch "${sentinel}"\n`, { mode: 0o755 });
    w.git('config', 'core.fsmonitor', trap);
    w.git('config', 'diff.external', trap);
    const saved = { ...process.env };
    try {
      const objects = path.join(w.checkoutDir, '.git', 'objects');
      Object.assign(process.env, { GIT_DIR: path.join(w.checkoutDir, '.git'), GIT_WORK_TREE: w.checkoutDir, GIT_ALTERNATE_OBJECT_DIRECTORIES: objects, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: trap, GIT_EXTERNAL_DIFF: trap });
      assert.equal(lib.verifyClaims(w.ctx, { headSha: w.head, baseSha: w.base, ...added('theorem added : True := trivial') }).ok, true);
      // With that variable a plain git finds the sandbox's own commit through the mirror, and the host check still does not.
      const plain = spawnSync('git', ['--git-dir', w.hostGitDir, 'cat-file', '-t', unmirrored], { encoding: 'utf8' });
      assert.equal(plain.stdout.trim(), 'commit');
      assert.equal(lib.verifyClaims(w.ctx, { headSha: unmirrored }).mismatches[0].code, 'head-absent');
    } finally { for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name]; }
    assert.equal(fs.existsSync(sentinel), false);
    // A replacement ref in the mirror would show the head's content under the base's id.
    const replaced = spawnSync('git', ['--git-dir', w.hostGitDir, 'update-ref', `refs/replace/${w.head}`, w.base], { encoding: 'utf8' });
    assert.equal(replaced.status, 0, replaced.stderr);
    assert.equal(lib.verifyClaims(w.ctx, { headSha: w.head, baseSha: w.base, ...added('theorem added : True := trivial') }).ok, true);
  });

  it('bounces a false claim to the inbox without waking the owner, and parks the package after the retries', () => {
    const w = world();
    const wrong = (id, line) => w.send(id, w.pause(added(line)));
    const first = wrong('r1', 'no 1');
    assert.deepEqual([first.status, first.retriesLeft, first.wakeOwner], ['bounced', 1, false]);
    assert.deepEqual(w.inbox('r1.receipt.json').mismatches, [{ code: 'added-line-missing', claim: 'addedLines', index: 0, file: 'F.lean' }]);
    lib.receiveRequest(w.ctx, { file: 'r1.json' });
    assert.equal(wrong('r2', 'theorem old : True := trivial').retriesLeft, 0, 'a repeated file did not use up a retry');
    const third = wrong('r3', 'no 3');
    assert.deepEqual([third.status, third.stopCode, third.wakeOwner], ['parked', 'claim-mismatch-cap', true]);
    assert.equal(w.send('r4', w.pause()).stopCode, 'claim-mismatch-cap', 'a parked package stays parked, also with a true claim');
    assert.equal(lib.planResume(w.ctx, { packageId: 'pkg-a' }).stopCode, 'claim-mismatch-cap');
    assert.equal(lib.releasePackage(w.ctx, { packageId: 'pkg-a', reference: 'owner chat' }).stopCode, 'ready-for-resume');
    assert.equal(w.send('r5', w.pause()).status, 'accepted');
  });

  it('needs a bare store of its own objects outside the mounts', () => {
    const w = world();
    refuses(() => lib.openBoundary({ ...w.options, hostGitDir: path.join(w.checkoutDir, '.git') }), 'host-git-inside-mount');
    fs.writeFileSync(path.join(w.hostGitDir, 'objects', 'info', 'alternates'), `${path.join(w.checkoutDir, '.git', 'objects')}\n`);
    refuses(() => lib.verifyClaims(w.ctx, { headSha: w.head }), 'host-git-alternates');
    refuses(() => lib.verifyClaims(lib.openBoundary({ ...w.options, hostGitDir: undefined }), { headSha: w.head }), 'host-git-missing');
  });

  it('refuses a store that contains a mount, holds a link or points somewhere else', () => {
    const w = world();
    const failed = (options = {}) => lib.doctor({ ...w.options, ...options }).checks.filter((item) => !item.ok).map((item) => item.code);
    for (const name of ['outboxDir', 'inboxDir', 'hostStateDir']) {
      const inside = path.join(w.hostGitDir, 'objects', name);
      fs.mkdirSync(inside);
      refuses(() => lib.openBoundary({ ...w.options, [name]: inside }), 'boundary-overlap');
      assert.ok(failed({ [name]: inside }).includes('boundary-overlap'));
      fs.rmdirSync(inside);
    }
    refuses(() => lib.openBoundary({ ...w.options, hostGitDir: w.hostStateDir }), 'boundary-overlap');
    const verify = () => lib.verifyClaims(w.ctx, { headSha: w.head });
    const both = (expected) => { refuses(verify, expected); assert.deepEqual(failed(), [expected]); };
    for (const name of ['objects', 'refs', 'HEAD', 'config', 'objects/info', 'objects/pack', 'objects/ab', 'refs/heads/linked']) {
      const at = path.join(w.hostGitDir, name);
      const had = fs.existsSync(at);
      if (had) fs.renameSync(at, path.join(w.root, 'aside'));
      fs.symlinkSync(had ? path.join(w.root, 'aside') : w.outboxDir, at);
      both('host-git-linked');
      fs.unlinkSync(at);
      if (had) fs.renameSync(path.join(w.root, 'aside'), at);
    }
    const config = path.join(w.hostGitDir, 'config');
    const good = fs.readFileSync(config, 'utf8');
    for (const extra of [`[core]\n\tworktree = ${w.checkoutDir}\n`, `[core]\n\thooksPath = ${w.outboxDir}\n`, `[include]\n\tpath = ${w.outboxDir}/x\n`, '[extensions]\n\tobjectFormat = sha1\n']) {
      fs.writeFileSync(config, good + extra);
      assert.throws(verify, (error) => ['host-git-config', 'host-git-unreadable'].includes(error.code), extra);
      assert.equal(failed().length, 1, extra);
    }
    fs.writeFileSync(config, good);
    fs.writeFileSync(path.join(w.hostGitDir, 'commondir'), `${path.join(w.checkoutDir, '.git')}\n`);
    both('host-git-alternates');
    fs.rmSync(path.join(w.hostGitDir, 'commondir'));
    assert.equal(verify().ok, true);
  });

  it('takes a missing object for damage and not for a new file', () => {
    const w = world();
    const claim = { headSha: w.head, baseSha: w.base, ...added('theorem added : True := trivial') };
    const blob = w.git('rev-parse', `${w.base}:F.lean`);
    fs.rmSync(path.join(w.hostGitDir, 'objects', blob.slice(0, 2), blob.slice(2)));
    // The line of the base is the one that would now look like an added line.
    for (const extra of [{}, added('theorem old : True := trivial')]) refuses(() => lib.verifyClaims(w.ctx, { ...claim, ...extra }), 'corrupt-git-object');
    w.put('r1', w.pause(added('theorem old : True := trivial')));
    const [result] = lib.timerTick(w.ctx).results;
    assert.deepEqual([result.status, result.code, result.wakeOwner], ['failed', 'corrupt-git-object', true]);
    assert.equal(w.records('receipts').r1.status, 'reserved', 'the request is tried again once the mirror is repaired');

    const fresh = world();
    const head = fresh.commit('New.lean', 'theorem new : True := trivial\n');
    fresh.mirror();
    assert.equal(lib.verifyClaims(fresh.ctx, { headSha: head, baseSha: fresh.base, claims: { addedLines: [{ file: 'New.lean', line: 'theorem new : True := trivial' }] } }).ok, true, 'a file that the base does not have is new');
  });

  it('counts a link or a submodule at the base as no file to compare with', () => {
    for (const mode of ['link', 'submodule']) {
      const w = world();
      if (mode === 'link') { fs.symlinkSync('F.lean', path.join(w.checkoutDir, 'G.lean')); w.git('add', 'G.lean'); } else w.git('update-index', '--add', '--cacheinfo', `160000,${w.base},G.lean`);
      w.git('commit', '-qm', mode);
      const base = w.git('rev-parse', 'HEAD');
      w.git('rm', '-q', '--cached', 'G.lean');
      fs.rmSync(path.join(w.checkoutDir, 'G.lean'), { force: true, recursive: true });
      const head = w.commit('G.lean', 'theorem old : True := trivial\n');
      w.mirror();
      const result = lib.verifyClaims(w.ctx, { headSha: head, baseSha: base, claims: { addedLines: [{ file: 'G.lean', line: 'theorem old : True := trivial' }] } });
      assert.deepEqual(result.mismatches.map((item) => item.code), ['not-a-regular-file'], mode);
    }
  });
});

describe('3. questions for the owner wait for the owner', () => {
  it('never answers one at a deadline, in any domain, and lets an unrelated package go on', () => {
    const w = world();
    lib.DECISION_DOMAINS.forEach((domain, index) => lib.openDecision(w.ctx, decision({ decisionId: `q${index}`, domain })));
    w.clock += 400 * 24 * 3600 * 1000;
    for (let index = 0; index < lib.DECISION_DOMAINS.length; index += 1) {
      const late = lib.checkDeadline(w.ctx, { decisionId: `q${index}` });
      assert.deepEqual([late.status, late.overdue, late.autoApproved], ['pending', true, false]);
      assert.equal(lib.evaluateDecision(w.ctx, { decisionId: `q${index}`, evidenceDigest: E1 }).requiresOwner, true);
    }
    assert.equal(lib.timerTick(w.ctx).reminders, 5);
    assert.equal(lib.timerTick(w.ctx).reminders, 0, 'a reminder is not repeated at once');
    const plan = lib.scheduleEligiblePackages(w.ctx, { packages: [
      { packageId: 'pkg-a', authorized: true }, { packageId: 'pkg-b', authorized: true, dependsOn: ['pkg-a'] }, { packageId: 'pkg-c', authorized: true },
      { packageId: 'pkg-d' }, { packageId: 'pkg-e', authorized: true, decisionIds: ['q0'] },
    ] });
    assert.deepEqual(plan.eligible, ['pkg-c']);
    assert.deepEqual(plan.parked, [{ packageId: 'pkg-a', reason: 'awaiting-owner-ruling' }, { packageId: 'pkg-b', reason: 'unresolved-dependency' },
      { packageId: 'pkg-d', reason: 'not-authorized' }, { packageId: 'pkg-e', reason: 'awaiting-owner-ruling' }]);
  });

  it('returns a ruling to the sandbox, and reopens it when the evidence or the question changes', () => {
    const w = world();
    const ask = (id, extra = {}) => { const { packageId, ...asked } = decision(extra); return w.send(id, { kind: 'decision-request', decision: asked }); };
    assert.deepEqual([ask('r1').status, w.inbox('r1.receipt.json').stopCode], ['pending', 'awaiting-owner-ruling']);
    refuses(() => w.answer('q1', 'yes', { questionDigest: E2 }), 'question-mismatch');
    refuses(() => w.answer('q1', 'yes', { domain: 'mechanical' }), 'question-mismatch');
    w.answer('q1', 'use the wrapping model');
    assert.equal(w.inbox('r1.result.json').ruling, 'use the wrapping model');
    assert.equal(ask('r2').ruling, 'use the wrapping model');
    assert.equal(lib.scheduleEligiblePackages(w.ctx, { packages: [{ packageId: 'pkg-a', authorized: true }] }).eligible.length, 1);
    assert.deepEqual(lib.evaluateDecision(w.ctx, { decisionId: 'q1', evidenceDigest: E2 }), { decisionId: 'q1', status: 'stale-reopened', requiresOwner: true });
    assert.equal(lib.evaluateDecision(w.ctx, { decisionId: 'q1', evidenceDigest: E1 }).status, 'stale-reopened', 'the old evidence does not bring the old ruling back');
    const stale = w.records('decisions').q1.questionDigest;
    w.answer('q1', 'again');
    assert.equal(ask('r3', { question: 'another question under the same evidence' }).status, 'stale-reopened');
    assert.equal(w.inbox('r3.receipt.json').ruling, undefined, 'the ruling on the earlier wording is not sent for the new one');
    refuses(() => w.answer('q1', 'yes', { questionDigest: stale }), 'question-mismatch');
    const { revisions } = w.records('decisions').q1;
    assert.deepEqual(revisions.map((old) => [old.evidenceDigest, old.answer?.ruling]), [[E1, 'use the wrapping model'], [E2, undefined], [E1, 'again']]);
    refuses(() => lib.openDecision(w.ctx, decision({ packageId: 'pkg-b' })), 'decision-id-conflict');
    assert.equal(lib.doctor(w.options).ok, true);
  });

  it('never moves a question to another domain, and never reuses the id of a security classification', () => {
    const w = world();
    const ask = (id, extra) => { const { packageId, ...asked } = decision(extra); return w.send(id, { kind: 'decision-request', decision: asked }); };
    const secret = { domain: 'security-classification' };
    ask('r1', secret);
    // Before the answer: the owner must not end up answering a question that is no longer a security question.
    refuses(() => ask('r2', { domain: 'intent-modelling' }), 'decision-domain-conflict');
    w.answer('q1', PROSE);
    refuses(() => ask('r3', { domain: 'intent-modelling' }), 'decision-domain-conflict');
    refuses(() => ask('r4', { domain: 'mechanical', scope: 'other', evidenceDigest: E2 }), 'decision-domain-conflict');
    for (const [id, change] of [['r5', { scope: 'other' }], ['r6', { question: 'other' }], ['r7', { evidenceDigest: E2 }]]) refuses(() => ask(id, { ...secret, ...change }), 'decision-id-conflict');
    refuses(() => w.send('r8', { kind: 'decision-request', packageId: 'pkg-b', decision: (({ packageId, ...asked }) => asked)(decision(secret)) }), 'decision-id-conflict');
    assert.equal(ask('r9', secret).status, 'answered', 'the same question says only that it was answered');
    assert.equal(w.records('decisions').q1.answer.ruling, PROSE, 'the record is as it was');
    // A host-side change of the evidence reopens it, and the next ruling stays private as well.
    lib.evaluateDecision(w.ctx, { decisionId: 'q1', evidenceDigest: E2 });
    w.answer('q1', PROSE);
    ask('r10', { ...secret, evidenceDigest: E2 });
    assert.doesNotMatch(w.inboxText(), /SECRET-PROSE/);
  });
});

describe('4. a stopped package does not loop', () => {
  const pauseWith = (w, evidenceDigest) => lib.recordStop(w.ctx, { packageId: 'pkg-a', stopCode: 'ready-for-resume', evidenceDigest });

  it('stays parked when it pauses again with evidence it already showed', () => {
    const w = world();
    assert.equal(lib.planResume(w.ctx, { packageId: 'pkg-a' }).reason, 'no-stop-recorded');
    pauseWith(w, E1);
    const plan = lib.planResume(w.ctx, { packageId: 'pkg-a' });
    assert.deepEqual([plan.allowResume, plan.resumeMode], [true, 'owner-checkpoint']);
    assert.equal(lib.planResume(w.ctx, { packageId: 'pkg-a' }).reason, 'already-resumed');
    pauseWith(w, E2);
    assert.equal(lib.planResume(w.ctx, { packageId: 'pkg-a' }).allowResume, true);
    for (const seen of [E1, E2, E2]) {
      assert.equal(pauseWith(w, seen).status, 'parked');
      const parked = lib.planResume(w.ctx, { packageId: 'pkg-a' });
      assert.deepEqual([parked.allowResume, parked.stopCode], [false, 'unchanged-evidence-parked']);
    }
  });

  it('treats new prose about the same commit as unchanged evidence', () => {
    const w = world();
    assert.equal(w.send('r1', w.pause({ summary: 'first words' })).wakeOwner, true);
    const again = w.send('r2', w.pause({ summary: 'other words' }));
    assert.deepEqual([again.status, again.stopCode, again.wakeOwner], ['parked', 'unchanged-evidence-parked', false]);
    // Nothing that the sandbox can word or choose at the same commit counts as new.
    const build = (detail, status = 'passed') => ({ claims: { buildClaim: { status, detail } } });
    for (const [index, extra] of [build('one'), build('two'), build('two', 'failed'), { claims: { markers: [{ file: 'F.lean', pattern: 'added' }] } }, { branch: 'fvs/work' }].entries()) {
      assert.equal(w.send(`more-${index}`, w.pause(extra)).stopCode, 'unchanged-evidence-parked', JSON.stringify(extra));
    }
    assert.equal(w.records('packages')['pkg-a'].evidenceSeen.length, 1);
    const head = w.commit('F.lean', 'theorem next : True := trivial\n');
    w.mirror();
    // The park is a stop of its own, so a new commit does not lift it. Only the owner does.
    const stored = () => w.records('packages')['pkg-a'].stop.stopCode;
    const resume = () => { const { allowResume, stopCode } = lib.planResume(w.ctx, { packageId: 'pkg-a' }); return [allowResume, stopCode]; };
    assert.equal(stored(), 'unchanged-evidence-parked');
    const next = w.send('next', w.pause({ headSha: head }));
    assert.deepEqual([next.status, next.stopCode, stored(), resume()], ['parked', 'unchanged-evidence-parked', 'unchanged-evidence-parked', [false, 'unchanged-evidence-parked']]);
    lib.releasePackage(w.ctx, { packageId: 'pkg-a', reference: 'chat' });
    assert.equal(w.send('released', w.pause({ headSha: head })).status, 'accepted');
    assert.deepEqual(resume(), [true, 'ready-for-resume']);
    assert.equal(w.send('other-code', w.pause({ headSha: head, stopCode: 'awaiting-owner-ruling' })).stopCode, 'unchanged-evidence-parked', 'another stop code is not new evidence');
    assert.equal(stored(), 'unchanged-evidence-parked');
  });

  it('does not take a revised preview, or a completion that the host records, for a repeated pause', () => {
    const w = world();
    w.preview();
    // After this the package no longer waits, so the next preview records a stop of its own at the same commit.
    lib.recordStop(w.ctx, { packageId: 'pkg-a', stopCode: 'completed', evidenceDigest: E1 });
    w.approve(w.preview(w.pr({ title: 'Better title' })));
    assert.equal(lib.planResume(w.ctx, { packageId: 'pkg-a' }).allowResume, true, 'the approval settles the stop');
    for (const stopCode of ['ready-for-resume', 'completed']) lib.recordStop(w.ctx, { packageId: 'pkg-b', stopCode, evidenceDigest: E1 });
    assert.deepEqual(lib.scheduleEligiblePackages(w.ctx, { packages: [{ packageId: 'pkg-b', authorized: true }] }).completed, ['pkg-b']);
  });

  it('keeps a stop that waits for the owner when the sandbox pauses again, also at a new commit', () => {
    const w = world();
    const heads = ['one', 'two'].map((name) => w.commit('F.lean', `theorem ${name} : True := trivial\n`));
    w.git('checkout', '-q', '-b', 'fvs/first', heads[0]);
    w.mirror();
    const resume = (packageId) => { const { allowResume, stopCode } = lib.planResume(w.ctx, { packageId }); return [allowResume, stopCode]; };
    for (const stopCode of ['awaiting-owner-ruling', 'awaiting-publish-approval', 'claim-mismatch-cap', 'provider-refused', 'counterexample-held', 'loop-cap', 'unchanged-evidence-parked']) {
      const packageId = `pkg-${stopCode}`;
      lib.recordStop(w.ctx, { packageId, stopCode, evidenceDigest: E1 });
      const { stop } = w.records('packages')[packageId];
      for (const [index, extra] of [{ headSha: heads[0] }, { headSha: heads[1] }, { headSha: heads[1], stopCode: 'awaiting-owner-ruling' }, { headSha: heads[1], stopCode: 'awaiting-publish-approval' }].entries()) {
        const again = w.send(`${stopCode}-${index}`, w.pause({ packageId, ...extra }));
        assert.deepEqual([again.status, again.stopCode, again.wakeOwner], ['parked', stopCode, false]);
        assert.deepEqual(resume(packageId), [false, stopCode]);
      }
      lib.recordStop(w.ctx, { packageId, stopCode: 'ready-for-resume', evidenceDigest: E2 });
      assert.deepEqual(w.records('packages')[packageId].stop, stop, `${stopCode}: the stop is as it was`);
      lib.releasePackage(w.ctx, { packageId, reference: 'chat' });
      assert.equal(resume(packageId)[0], true, stopCode);
    }
    // An answer settles the stop that waited for one. An approval settles no other stop.
    w.send('asks', w.pause({ stopCode: 'awaiting-owner-ruling', headSha: heads[1] }));
    w.send('goes-on', w.pause({ headSha: heads[0] }));
    lib.openDecision(w.ctx, decision());
    w.answer('q1', 'yes');
    assert.equal(resume('pkg-a')[0], true);
    for (const stopCode of ['loop-cap', 'claim-mismatch-cap']) {
      const packageId = `pr-${stopCode}`;
      lib.recordStop(w.ctx, { packageId, stopCode, evidenceDigest: E1 });
      w.approve(w.preview(w.pr({ headSha: heads[1] }), packageId));
      assert.deepEqual(resume(packageId), [false, stopCode]);
    }
  });

  it('does not resume on a stop that waits for someone until that is settled', () => {
    for (const stopCode of ['awaiting-owner-ruling', 'awaiting-publish-approval', 'counterexample-held', 'claim-mismatch-cap', 'provider-refused', 'loop-cap', 'unchanged-evidence-parked']) {
      const w = world();
      lib.recordStop(w.ctx, { packageId: 'pkg-a', stopCode, evidenceDigest: E1 });
      const plan = lib.planResume(w.ctx, { packageId: 'pkg-a' });
      assert.deepEqual([plan.allowResume, plan.stopCode], [false, stopCode]);
      assert.equal(lib.scheduleEligiblePackages(w.ctx, { packages: [{ packageId: 'pkg-a', authorized: true }] }).parked[0].reason, stopCode);
      lib.releasePackage(w.ctx, { packageId: 'pkg-a', reference: 'chat' });
      assert.equal(lib.planResume(w.ctx, { packageId: 'pkg-a' }).allowResume, true, stopCode);
    }
    // What the stop waited for settles it too: an answer, an approval, a classification.
    const w = world();
    const resumes = () => lib.planResume(w.ctx, { packageId: 'pkg-a' }).allowResume;
    w.send('r1', w.pause({ stopCode: 'awaiting-owner-ruling' }));
    assert.equal(resumes(), false);
    lib.openDecision(w.ctx, decision());
    w.answer('q1', 'yes');
    assert.equal(resumes(), true);
    const preview = w.preview();
    assert.equal(resumes(), false);
    w.approve(preview);
    assert.equal(resumes(), true);
  });

  it('does not count a dependency as met while a question or a held report about it is open', () => {
    const w = world();
    const eligible = () => lib.scheduleEligiblePackages(w.ctx, { packages: [{ packageId: 'pkg-b', authorized: true, dependsOn: ['pkg-a'] }] }).eligible;
    lib.openDecision(w.ctx, decision());
    w.answer('q1', 'yes');
    w.send('s1', { kind: 'seat-request', seat: w.seat() });
    lib.recordStop(w.ctx, { packageId: 'pkg-a', stopCode: 'completed', evidenceDigest: E1 });
    assert.deepEqual(eligible(), ['pkg-b']);
    lib.evaluateDecision(w.ctx, { decisionId: 'q1', evidenceDigest: E2 });
    assert.deepEqual(eligible(), []);
    w.answer('q1', 'yes');
    assert.deepEqual(eligible(), ['pkg-b']);
    const { holdId } = lib.recordSeatResult(w.ctx, { requestId: 's1', result: { status: 'completed', providerSlot: 'provider-a', containsCounterexample: true, verdict: 'fail', report: PROSE } });
    assert.deepEqual(eligible(), []);
    lib.classifyCounterexample(w.ctx, { holdId, classification: 'non-security', reference: 'chat' });
    assert.deepEqual(eligible(), ['pkg-b']);
  });

  it('halts at the daily limit until the next UTC day, and at the package limit until the owner releases it', () => {
    const w = world({ limits: { maxResumesPerPacket: 3, maxResumesPerDay: 2 } });
    const round = (n) => { pauseWith(w, sha(`round ${n}`)); return lib.planResume(w.ctx, { packageId: 'pkg-a' }); };
    assert.deepEqual([1, 2, 3].map((n) => round(n).allowResume), [true, true, false]);
    assert.equal(round(4).stopCode, 'loop-cap');
    w.clock += 24 * 3600 * 1000;
    assert.equal(round(5).allowResume, true);
    w.clock += 24 * 3600 * 1000;
    assert.equal(round(6).stopCode, 'loop-cap');
    lib.releasePackage(w.ctx, { packageId: 'pkg-a', reference: 'owner chat' });
    assert.equal(lib.planResume(w.ctx, { packageId: 'pkg-a' }).allowResume, true);
  });

  it('knows the stop codes, and does not take "completed" from a sandbox', () => {
    const w = world();
    refuses(() => lib.recordStop(w.ctx, { packageId: 'pkg-a', stopCode: 'done', evidenceDigest: E1 }), 'invalid-request');
    refuses(() => w.send('r1', w.pause({ stopCode: 'completed' })), 'invalid-request');
    lib.recordStop(w.ctx, { packageId: 'pkg-a', stopCode: 'completed', evidenceDigest: E1 });
    assert.equal(lib.planResume(w.ctx, { packageId: 'pkg-a' }).allowResume, false);
    assert.deepEqual(lib.scheduleEligiblePackages(w.ctx, { packages: [{ packageId: 'pkg-a', authorized: true }, { packageId: 'pkg-b', authorized: true, dependsOn: ['pkg-a'] }] }), { eligible: ['pkg-b'], parked: [], completed: ['pkg-a'] });
  });
});

describe('5. only what the owner approved is published', () => {
  const approved = (w, request = w.pr()) => {
    const preview = lib.previewPublish(w.ctx, { packageId: 'pkg-a', request });
    lib.approvePublish(w.ctx, { previewId: preview.previewId, bundleDigest: preview.bundleDigest, reference: 'owner chat' });
    return preview.previewId;
  };

  it('previews without publishing, with the checked facts apart from the claims', () => {
    const w = world();
    const preview = lib.previewPublish(w.ctx, { packageId: 'pkg-a', request: w.pr({ claims: { buildClaim: { status: 'passed' } } }) });
    assert.deepEqual(preview.operations.map((item) => item.op), ['push', 'pr-edit']);
    const text = lib.renderPreview(preview);
    assert.match(text, /nothing was published[\s\S]*Host-Verified Fact:[\s\S]*Untrusted Sandbox Claim:\n {2}- build: passed \(sandbox-claimed\)[\s\S]*\| Prove added/);
    refuses(() => lib.previewPublish(w.ctx, { packageId: 'pkg-a', request: w.pr({ claims: { addedLines: [{ file: 'F.lean', line: 'theorem old : True := trivial' }] } }) }), 'claim-mismatch');
  });

  it('hard-rejects comments, reviews and merges, and requests that hide or miss their target', async () => {
    const w = world();
    const previewId = approved(w);
    const preview = (extra) => () => lib.previewPublish(w.ctx, { packageId: 'pkg-a', request: w.pr(extra) });
    for (const op of ['pr-comment', 'pr-review', 'pr-merge']) {
      refuses(preview({ operations: ['push', op] }), 'operation-forbidden');
      await assert.rejects(lib.redeemPublish(w.ctx, { previewId, op, request: w.pr(), publisher: publisher() }), code('operation-forbidden'));
    }
    refuses(preview({ operations: ['pr-ready'] }), 'operation-unsupported');
    for (const destination of ['https://github.com/other/widgets.git', 'https://x:y@github.com/acme/widgets.git', 'ext::sh -c x', '/tmp/acme/widgets']) refuses(preview({ destination }), 'invalid-destination');
    for (const branch of ['main', 'release/1', 'work', 'fvs/../x', '-fvs/x']) refuses(preview({ branch }), 'invalid-request');
    refuses(preview({ prNumber: undefined }), 'invalid-request');
    refuses(preview({ operations: ['pr-edit'] }), 'remote-head-mismatch');
    refuses(preview({ title: 'safe\u202eetihw' }), 'unsafe-text');
  });

  it('publishes the approved operations once, in order', async () => {
    const w = world();
    const previewId = approved(w);
    const fake = publisher();
    const redeem = (op) => lib.redeemPublish(w.ctx, { previewId, op, request: w.pr(), publisher: fake });
    await assert.rejects(redeem('pr-edit'), code('push-not-completed'));
    await assert.rejects(redeem('pr-create'), code('operation-not-approved'));
    assert.equal((await redeem('push')).status, 'completed');
    assert.equal((await redeem('pr-edit')).status, 'completed');
    for (const op of ['push', 'pr-edit']) await assert.rejects(redeem(op), code('operation-already-completed'));
    assert.deepEqual(fake.calls.map((call) => [call.op, call.headSha, call.prNumber]), [['push', w.head, undefined], ['pr-edit', w.head, 7]]);
  });

  it('blocks every operation when the head, title, body, base, target, claims or remote head changed', async () => {
    const w = world();
    const previewId = approved(w);
    const fake = publisher();
    const other = w.commit('F.lean', 'theorem other : True := trivial\n');
    const blocked = async (request, expected, head = null) => { fake.remoteHead = head; await assert.rejects(lib.redeemPublish(w.ctx, { previewId, op: 'push', request, publisher: fake }), code(expected)); };
    for (const extra of [{ headSha: other }, { title: 'x' }, { body: 'x' }, { baseSha: w.head }, { baseBranch: 'dev2' }, { prNumber: 8 }, { branch: 'fvs/other' }, { expectedRemoteHead: w.base }, { operations: ['push'] },
      { destination: 'https://example.com/acme/widgets.git' }, { claims: { buildClaim: { status: 'passed' } } }]) await blocked(w.pr(extra), 'digest-mismatch');
    await blocked(w.pr(), 'remote-head-mismatch', other);
    fake.remoteHead = undefined; // an adapter that cannot tell is not one that says "no branch"
    await assert.rejects(lib.redeemPublish(w.ctx, { previewId, op: 'push', request: w.pr(), publisher: fake }), code('remote-head-mismatch'));
    w.mirror(); // the branch in the host store moves to the new commit
    await blocked(w.pr(), 'claim-mismatch');
    assert.deepEqual(fake.calls, []);
  });

  it('after a push that worked and an edit that failed, retries only that edit', async () => {
    const w = world();
    const previewId = approved(w);
    const fake = publisher(null, new Set(['pr-edit']));
    const redeem = (op, request = w.pr()) => lib.redeemPublish(w.ctx, { previewId, op, request, publisher: fake });
    await redeem('push');
    const failed = await redeem('pr-edit');
    assert.equal(failed.status, 'failed');
    assert.doesNotMatch(failed.error, /hunter2/);
    await assert.rejects(redeem('push'), code('operation-already-completed'));
    const other = w.commit('F.lean', 'theorem other : True := trivial\n');
    await assert.rejects(redeem('push', w.pr({ headSha: other })), code('digest-mismatch'));
    await assert.rejects(redeem('pr-edit', w.pr({ body: 'changed' })), code('digest-mismatch'));
    fake.failing.clear();
    assert.equal((await redeem('pr-edit')).status, 'completed');
    assert.deepEqual(fake.calls.map((call) => call.op), ['push', 'pr-edit', 'pr-edit']);
    // A fresh preview of only the edit is the way to change the body, and the finished push is not in it.
    const next = w.pr({ operations: ['pr-edit'], expectedRemoteHead: w.head, body: 'changed' });
    const second = approved(w, next);
    assert.equal((await lib.redeemPublish(w.ctx, { previewId: second, op: 'pr-edit', request: next, publisher: fake })).status, 'completed');
    await assert.rejects(lib.redeemPublish(w.ctx, { previewId: second, op: 'push', request: next, publisher: fake }), code('operation-not-approved'));
  });

  it('does not repeat a pull request whose creation broke off', async () => {
    const w = world();
    const request = w.pr({ operations: ['push', 'pr-create'], prNumber: undefined });
    const previewId = approved(w, request);
    const fake = publisher();
    await lib.redeemPublish(w.ctx, { previewId, op: 'push', request, publisher: fake });
    const broken = { ...fake, observeRemoteHead: () => w.head, publish: () => { throw new Error('timeout'); } };
    assert.equal((await lib.redeemPublish(w.ctx, { previewId, op: 'pr-create', request, publisher: broken })).status, 'unknown');
    await assert.rejects(lib.redeemPublish(w.ctx, { previewId, op: 'pr-create', request, publisher: fake }), code('uncertain-operation-requires-reconciliation'));
    // A second approval does not get around it, also with another title, base or text.
    const second = w.pr({ operations: ['pr-create'], prNumber: undefined, expectedRemoteHead: w.head, title: 'Another title' });
    const secondId = approved(w, second);
    const again = () => lib.redeemPublish(w.ctx, { previewId: secondId, op: 'pr-create', request: second, publisher: { ...fake, observeRemoteHead: () => w.head } });
    await assert.rejects(again(), code('uncertain-operation-requires-reconciliation'));
    assert.deepEqual(fake.calls.map((call) => call.op), ['push']);
    refuses(() => lib.reconcileOperation(w.ctx, { previewId, op: 'push', outcome: 'failed', reference: 'chat' }), 'nothing-to-reconcile');
    refuses(() => lib.reconcileOperation(w.ctx, { previewId, op: 'pr-create', outcome: 'unknown', reference: 'chat' }), 'invalid-request');
    lib.reconcileOperation(w.ctx, { previewId, op: 'pr-create', outcome: 'completed', reference: 'the owner saw the pull request' });
    await assert.rejects(again(), code('operation-already-completed'));
    w.tamper('publish-ledger', (entries) => { entries[`${previewId}:pr-create`].status = 'unknown'; });
    lib.reconcileOperation(w.ctx, { previewId, op: 'pr-create', outcome: 'failed', reference: 'the owner saw no pull request' });
    assert.equal((await again()).status, 'completed');
    assert.equal(lib.doctor(w.options).ok, true);
  });

  it('keeps a push or an edit with an unknown outcome blocked when only the claims, the text or the address changed', async () => {
    const claim = (status) => ({ claims: { buildClaim: { status } } });
    for (const [op, base, remote] of [['push', { operations: ['push'], prNumber: undefined }, () => null], ['pr-edit', { operations: ['pr-edit'] }, (w) => w.head]]) {
      const w = world();
      const head = remote(w);
      const make = (extra) => { const request = w.pr({ ...base, expectedRemoteHead: head, ...extra }); return { request, previewId: approved(w, request) }; };
      const redeem = ({ request, previewId }, fake) => lib.redeemPublish(w.ctx, { previewId, op, request, publisher: fake });
      const first = make(claim('failed'));
      assert.equal((await redeem(first, { ...publisher(head), publish: () => ({}) })).status, 'unknown');
      const fake = publisher(head);
      const later = [claim('passed'), { ...claim('failed'), destination: 'ssh://git@github.com/acme/widgets.git' }, ...(op === 'pr-edit' ? [{ ...claim('failed'), body: 'changed' }] : [])].map(make);
      const digestOf = ({ previewId }) => w.records('previews')[previewId].operations[0].digest;
      assert.equal(new Set([first, ...later].map(digestOf)).size, later.length + 1, 'each needs an approval of its own');
      for (const next of [first, ...later]) await assert.rejects(redeem(next, fake), code('uncertain-operation-requires-reconciliation'), op);
      assert.deepEqual(fake.calls, []);
      lib.reconcileOperation(w.ctx, { previewId: first.previewId, op, outcome: 'failed', reference: 'the owner looked at the remote' });
      assert.equal((await redeem(later[0], fake)).status, 'completed', op);
      assert.equal(lib.doctor(w.options).ok, true);
    }
  });

  it('holds a request to the tip of its own branch, before and after it asks the remote', async () => {
    const w = world();
    const stale = w.pr({ headSha: w.base, operations: ['push'], prNumber: undefined });
    // The commit exists and is the tip of main, but it is not the tip of the branch that is published.
    for (const expectedBranchRef of [undefined, null]) assert.throws(() => w.preview({ ...stale, expectedBranchRef }), (error) => error.code === 'claim-mismatch' && error.details.mismatches[0].code === 'stale-head');
    refuses(() => w.preview({ ...stale, expectedBranchRef: 'refs/heads/main' }), 'branch-ref-mismatch');
    refuses(() => w.send('r1', { kind: 'pr-request', ...stale, expectedBranchRef: 'refs/heads/main' }), 'branch-ref-mismatch');
    assert.equal(w.send('r2', { kind: 'pr-request', ...stale }).status, 'bounced');
    assert.equal(w.send('r3', w.pause({ headSha: w.base, branch: 'fvs/work' })).mismatches[0].code, 'stale-head');
    refuses(() => w.send('r4', w.pause({ branch: 'fvs/work', expectedBranchRef: 'refs/heads/main' })), 'branch-ref-mismatch');

    const previewId = approved(w);
    const fake = publisher();
    w.commit('F.lean', 'theorem other : True := trivial\n');
    fake.observeRemoteHead = async () => { w.mirror(); return null; };
    await assert.rejects(lib.redeemPublish(w.ctx, { previewId, op: 'push', request: w.pr(), publisher: fake }), code('claim-mismatch'));
    assert.deepEqual(fake.calls, [], 'the branch moved while the remote was asked');
    assert.equal(w.state()['publish-ledger.json'], undefined);
  });

  it('binds a preview to its request file, and reads the file again when it publishes', async () => {
    const w = world();
    const { previewId } = w.send('r1', { kind: 'pr-request', ...w.pr() });
    w.approve({ previewId, ...w.records('previews')[previewId] });
    const { requestId, envelopeSha256, packageId } = w.records('approvals')[previewId];
    assert.deepEqual([requestId, envelopeSha256, packageId], ['r1', w.inbox('r1.receipt.json').sha256, 'pkg-a']);
    const fake = publisher();
    const redeem = (file) => lib.redeemPublish(w.ctx, { previewId, op: 'push', file, publisher: fake });
    w.put('r2', { kind: 'pr-request', ...w.pr() });
    await assert.rejects(redeem('r2.json'), code('envelope-mismatch'));
    w.put('r1', { kind: 'pr-request', ...w.pr(), packageId: 'pkg-b' });
    await assert.rejects(redeem('r1.json'), code('envelope-mismatch'));
    // The same fields in other bytes: only the header check sees it.
    fs.writeFileSync(path.join(w.outboxDir, 'r1.json'), JSON.stringify({ schemaVersion: SCHEMA, requestId: 'r1', packageId: 'pkg-a', kind: 'pr-request', ...w.pr() }, null, 1));
    await assert.rejects(redeem('r1.json'), code('tampered-request-id'));
    assert.deepEqual(fake.calls, []);
    w.put('r1', { kind: 'pr-request', ...w.pr() });
    w.tamper('receipts', (entries) => { entries.r1.sha256 = E1; entries.r1.receipt.sha256 = E1; });
    await assert.rejects(redeem('r1.json'), code('corrupt-ledger'));
    w.tamper('receipts', (entries) => { entries.r1.sha256 = envelopeSha256; entries.r1.receipt.sha256 = envelopeSha256; });
    assert.equal((await redeem('r1.json')).status, 'completed');
    const direct = w.approve(w.preview(w.pr({ title: 'Made on the host' })));
    await assert.rejects(lib.redeemPublish(w.ctx, { previewId: direct, op: 'push', file: 'r1.json', publisher: fake }), code('envelope-mismatch'));
  });

  it('reads the request file again also when the caller hands over a request or names no file', async () => {
    const w = world();
    const { previewId } = w.send('r1', { kind: 'pr-request', ...w.pr() });
    w.approve({ previewId, ...w.records('previews')[previewId] });
    const at = path.join(w.outboxDir, 'r1.json');
    const good = fs.readFileSync(at);
    const fake = publisher();
    const redeem = (extra) => lib.redeemPublish(w.ctx, { previewId, op: 'push', publisher: fake, ...extra });
    const everyWay = async (expected) => { for (const extra of [{}, { request: w.pr() }, { file: 'r1.json' }, { file: 'r1.json', request: w.pr() }]) await assert.rejects(redeem(extra), code(expected)); };
    w.put('r1', { kind: 'pr-request', ...w.pr({ body: 'changed' }) });
    await everyWay('tampered-request-id');
    w.put('r1', { kind: 'pr-request', packageId: 'pkg-b', ...w.pr() });
    await everyWay('envelope-mismatch');
    w.put('r2', { kind: 'pr-request', ...w.pr() }, 'r1.json');
    await everyWay('envelope-mismatch');
    fs.writeFileSync(at, Buffer.alloc(lib.MAX_ENVELOPE_BYTES + 1, 0x20));
    await everyWay('oversized');
    fs.rmSync(at);
    await everyWay('missing-request');
    fs.writeFileSync(path.join(w.root, 'elsewhere.json'), good);
    fs.symlinkSync(path.join(w.root, 'elsewhere.json'), at);
    await everyWay('symlink-rejected');
    fs.rmSync(at);
    fs.writeFileSync(at, good);
    for (const extra of [{}, { file: 'r1.json' }]) await assert.rejects(redeem({ ...extra, request: w.pr({ body: 'changed' }) }), code('envelope-mismatch'));
    // The file changes while the remote is asked.
    fake.observeRemoteHead = async () => { fs.appendFileSync(at, '\n'); return null; };
    await assert.rejects(redeem({ request: w.pr() }), code('tampered-request-id'));
    assert.deepEqual([fake.calls, w.state()['publish-ledger.json']], [[], undefined]);
    fs.writeFileSync(at, good);
    fake.observeRemoteHead = () => fake.remoteHead;
    assert.equal((await redeem({ request: w.pr() })).status, 'completed');
    assert.equal(lib.doctor(w.options).ok, true);
  });

  it('takes only the request file that the preview was made from, and not a copy of it', async () => {
    const w = world();
    const { previewId } = w.send('r1', { kind: 'pr-request', ...w.pr() });
    w.approve({ previewId, ...w.records('previews')[previewId] });
    const [original, copy] = ['r1.json', 'copy.json'].map((name) => path.join(w.outboxDir, name));
    fs.copyFileSync(original, copy);
    const good = fs.readFileSync(original);
    const fake = publisher();
    const redeem = (extra) => lib.redeemPublish(w.ctx, { previewId, op: 'push', publisher: fake, ...extra });
    await assert.rejects(redeem({ file: 'copy.json' }), code('envelope-mismatch'), 'the same bytes under another name');
    w.put('r1', { kind: 'pr-request', ...w.pr({ body: 'changed' }) });
    await assert.rejects(redeem({ file: 'copy.json' }), code('envelope-mismatch'));
    for (const extra of [{}, { file: 'r1.json' }, { request: w.pr() }]) await assert.rejects(redeem(extra), code('tampered-request-id'));
    w.tamper('previews', (all) => { all[previewId].requestFile = 'copy.json'; });
    await assert.rejects(redeem({ file: 'copy.json' }), code('corrupt-ledger'), 'the digest covers the name');
    w.tamper('previews', (all) => { all[previewId].requestFile = 'r1.json'; });
    assert.deepEqual(fake.calls, []);
    fs.writeFileSync(original, good);
    assert.equal((await redeem({ file: 'r1.json' })).status, 'completed');
  });

  it('does not take a branch name for one that differs only in case', () => {
    const w = world();
    // On a volume that ignores case, a loose ref file is found under both spellings.
    for (const branch of ['FVS/WORK', 'fvs/Work', 'Fvs/work']) {
      assert.deepEqual(lib.verifyClaims(w.ctx, { headSha: w.head, branch }).mismatches, [{ code: 'stale-head', ref: `refs/heads/${branch}` }]);
      assert.equal(lib.verifyClaims(w.ctx, { headSha: w.head, expectedBranchRef: `refs/heads/${branch}` }).ok, false);
      refuses(() => w.preview(w.pr({ branch })), 'claim-mismatch');
    }
    assert.equal(w.send('r1', { kind: 'pr-request', ...w.pr({ branch: 'FVS/WORK' }) }).status, 'bounced');
    assert.equal(lib.verifyClaims(w.ctx, { headSha: w.head, branch: 'fvs/work' }).ok, true);
    const packed = spawnSync('git', ['--git-dir', w.hostGitDir, 'pack-refs', '--all'], { encoding: 'utf8' });
    assert.equal(packed.status, 0, packed.stderr);
    assert.deepEqual(['fvs/work', 'FVS/WORK'].map((branch) => lib.verifyClaims(w.ctx, { headSha: w.head, branch }).ok), [true, false]);
  });

  it('changes the digest of every operation when any shown field changes', () => {
    const w = world();
    const digests = (extra) => w.preview(w.pr(extra)).operations.map((item) => item.digest);
    const before = digests();
    assert.equal(new Set(before).size, 2);
    for (const extra of [{ title: 'x' }, { body: 'x' }, { baseSha: w.head }, { expectedRemoteHead: w.base }, { baseBranch: 'dev2' }, { prNumber: 8 }, { destination: 'https://example.com/acme/widgets.git' }]) {
      digests(extra).forEach((digest, index) => assert.notEqual(digest, before[index], `${JSON.stringify(extra)} at ${index}`));
    }
  });

  it('changes the digest of every operation when a shown claim changes', () => {
    const w = world();
    const build = (status, detail) => ({ buildClaim: { status, ...(detail ? { detail } : {}) } });
    const variants = [{}, build('passed'), build('failed'), build('failed', 'one'), build('failed', 'two'), { addedLines: [{ file: 'F.lean', line: 'theorem added : True := trivial' }] }, { markers: [{ file: 'F.lean', pattern: 'added' }] }, { markers: [{ file: 'F.lean', pattern: 'old' }] }];
    for (const operation of [{ operations: ['push', 'pr-edit'] }, { operations: ['push', 'pr-create'], prNumber: undefined }]) {
      const previews = variants.map((claims) => w.preview(w.pr({ ...operation, claims })));
      for (const at of [0, 1]) assert.equal(new Set(previews.map((preview) => preview.operations[at].digest)).size, variants.length, operation.operations[at]);
      assert.equal(new Set(previews.map((preview) => preview.bundleDigest)).size, variants.length);
    }
  });

  it('publishes nothing for a package with an open question or a held report', async () => {
    const w = world();
    const previewId = approved(w);
    const fake = publisher();
    const redeem = (op) => lib.redeemPublish(w.ctx, { previewId, op, request: w.pr(), publisher: fake });
    lib.openDecision(w.ctx, decision());
    await assert.rejects(redeem('push'), code('package-blocked-by-pending-ruling'));
    w.answer('q1', 'yes');
    lib.evaluateDecision(w.ctx, { decisionId: 'q1', evidenceDigest: E2 });
    await assert.rejects(redeem('push'), code('package-blocked-by-pending-ruling'));
    w.answer('q1', 'still yes');
    w.send('s1', { kind: 'seat-request', seat: w.seat() });
    const { holdId } = lib.recordSeatResult(w.ctx, { requestId: 's1', result: { status: 'completed', providerSlot: 'provider-a', containsCounterexample: true, verdict: 'fail', report: PROSE } });
    await assert.rejects(redeem('push'), code('package-blocked-by-held-counterexample'));
    lib.classifyCounterexample(w.ctx, { holdId, classification: 'security-sensitive', reference: 'chat' });
    await assert.rejects(redeem('push'), code('package-blocked-by-held-counterexample'));
    assert.deepEqual(fake.calls, []);
    lib.openDecision(w.ctx, decision({ decisionId: 'other', packageId: 'pkg-b' }));
    lib.classifyCounterexample(w.ctx, { holdId, classification: 'non-security', reference: 'chat' });
    assert.equal((await redeem('push')).status, 'completed', 'the question of another package does not block this one');
  });

  it('a timer previews and never publishes, not even an approved request', () => {
    const w = world();
    w.put('r1', { kind: 'pr-request', ...w.pr() });
    const tick = lib.timerTick(w.ctx);
    assert.equal(tick.results[0].status, 'preview-ready');
    const [previewId] = tick.notification.pendingPreviewIds;
    const preview = JSON.parse(w.state()['previews.json']).entries[previewId];
    lib.approvePublish(w.ctx, { previewId, bundleDigest: preview.bundleDigest, reference: 'owner chat' });
    lib.timerTick(w.ctx);
    assert.equal(lib.timerTick.length, 1, 'it takes no publisher');
    assert.equal(w.state()['publish-ledger.json'], undefined);
  });
});

describe('6. nothing crosses the boundary that should not', () => {
  it('refuses overlapping, linked and case-aliased directories', () => {
    const w = world();
    const open = (extra) => () => lib.openBoundary({ ...w.options, ...extra });
    const inside = path.join(w.checkoutDir, 'box');
    fs.mkdirSync(inside);
    for (const name of ['outboxDir', 'inboxDir', 'hostStateDir']) refuses(open({ [name]: inside }), 'boundary-inside-checkout');
    if (fs.existsSync(path.join(w.root, 'CHECKOUT'))) refuses(open({ hostStateDir: path.join(w.root, 'CHECKOUT', 'BOX') }), 'boundary-inside-checkout');
    for (const parent of [w.outboxDir, w.inboxDir]) {
      const nested = path.join(parent, 'state');
      fs.mkdirSync(nested);
      refuses(open({ hostStateDir: nested }), 'boundary-overlap');
    }
    refuses(open({ inboxDir: w.outboxDir }), 'boundary-overlap');
    refuses(open({ outboxDir: w.root }), 'boundary-overlap');
    const link = path.join(w.root, 'link');
    fs.symlinkSync(w.hostStateDir, link);
    refuses(open({ hostStateDir: link }), 'symlink-rejected');
    refuses(open({ checkoutDir: undefined }), 'missing-directory');
  });

  it('refuses links, folders, pipes, oversized files and names that leave the outbox', () => {
    const w = world();
    const receive = (file) => () => lib.receiveRequest(w.ctx, { file });
    const secret = path.join(w.root, 'secret.json');
    fs.writeFileSync(secret, '{}');
    fs.symlinkSync(secret, path.join(w.outboxDir, 'link.json'));
    refuses(receive('link.json'), 'symlink-rejected');
    fs.mkdirSync(path.join(w.outboxDir, 'folder.json'));
    refuses(receive('folder.json'), 'not-regular-file');
    if (spawnSync('mkfifo', [path.join(w.outboxDir, 'pipe.json')]).status === 0) refuses(receive('pipe.json'), 'not-regular-file');
    fs.writeFileSync(path.join(w.outboxDir, 'big.json'), Buffer.alloc(lib.MAX_ENVELOPE_BYTES + 1, 0x20));
    refuses(receive('big.json'), 'oversized');
    for (const name of ['../secret.json', 'a/b.json', 'a\\b.json', 'a..json', 'a\0.json', '.hidden.json', 'plain.txt', '-x.json']) refuses(receive(name), 'invalid-filename');
    const tick = lib.timerTick(w.ctx);
    assert.ok(tick.results.length >= 3 && tick.results.every((item) => item.status === 'rejected'), 'one bad file does not stop the timer');
  });

  it('refuses a reply through a link that replaced the inbox', () => {
    const w = world();
    fs.renameSync(w.inboxDir, `${w.inboxDir}-old`);
    fs.symlinkSync(w.hostStateDir, w.inboxDir);
    refuses(() => w.send('r1', w.pause()), 'symlink-rejected');
    assert.equal(fs.existsSync(path.join(w.hostStateDir, 'r1.receipt.json')), false);
  });

  it('stops at once when a directory is replaced after it was opened', () => {
    for (const name of ['outboxDir', 'inboxDir', 'hostStateDir', 'hostGitDir', 'checkoutDir']) {
      for (const kind of ['link', 'folder']) {
        const w = world();
        w.put('r1', w.pause());
        lib.openDecision(w.ctx, decision({ packageId: 'pkg-b' }));
        const { questionDigest, domain } = w.records('decisions').q1;
        fs.renameSync(w[name], `${w[name]}-old`);
        if (kind === 'link') fs.symlinkSync(`${w[name]}-old`, w[name]); else fs.cpSync(`${w[name]}-old`, w[name], { recursive: true });
        const expected = kind === 'link' ? 'symlink-rejected' : 'boundary-replaced';
        for (const body of [() => lib.receiveRequest(w.ctx, { file: 'r1.json' }), () => lib.timerTick(w.ctx), () => lib.buildNotification(w.ctx), () => lib.verifyClaims(w.ctx, { headSha: w.head }),
          () => lib.answerDecision(w.ctx, { decisionId: 'q1', ruling: 'yes', questionDigest, domain, reference: 'chat' })]) refuses(body, expected);
        assert.deepEqual(fs.readdirSync(`${w.inboxDir}${name === 'inboxDir' ? '-old' : ''}`), [], `${name} ${kind}`);
      }
    }
  });

  it('reads no host record that has a second name', () => {
    const w = world();
    lib.openDecision(w.ctx, decision());
    fs.linkSync(path.join(w.hostStateDir, 'decisions.json'), path.join(w.outboxDir, 'shared.json'));
    refuses(() => w.answer('q1', 'yes'), 'hard-link-rejected');
  });

  it('never takes an approval, a ruling or a classification from the sandbox', async () => {
    const w = world();
    const preview = lib.previewPublish(w.ctx, { packageId: 'pkg-a', request: w.pr() });
    const forged = { previewId: preview.previewId, bundleDigest: preview.bundleDigest, reference: 'owner' };
    for (const [id, body] of [['f1', { kind: 'approval', ...forged }], ['f2', w.pause({ approval: forged })], ['f3', { kind: 'classification' }], ['f4', w.pause({ ruling: 'yes' })], ['f5', { kind: 'policy' }]]) refuses(() => w.send(id, body), 'mount-forged-approval');
    for (const dir of [w.outboxDir, w.inboxDir]) fs.writeFileSync(path.join(dir, 'approvals.json'), JSON.stringify({ schemaVersion: SCHEMA, entries: { [preview.previewId]: { packageId: 'pkg-a', ...forged } } }));
    const fake = publisher();
    await assert.rejects(lib.redeemPublish(w.ctx, { previewId: preview.previewId, op: 'push', request: w.pr(), publisher: fake }), code('approval-missing'));
    refuses(() => lib.approvePublish(w.ctx, { ...forged, bundleDigest: E1 }), 'digest-mismatch');
    assert.deepEqual(fake.calls, []);
  });

  it('takes only typed seat requests', () => {
    const w = world();
    assert.deepEqual(lib.validateSeatRequest(w.seat()), w.seat());
    for (const field of ['command', 'shell', 'argv', 'args', 'env', 'script', 'Command', 'prompt']) refuses(() => lib.validateSeatRequest(w.seat({ [field]: 'x' })), 'free-form-command-rejected');
    for (const extra of [{ kind: 'chat' }, { targetSymbol: 'x; rm -rf .' }, { targetSymbol: '--help' }, { targetSymbol: undefined }, { assumptionId: 'a1' }, { files: [] }, { providerSlot: '$(id)' }, { commitSha: 'HEAD' }]) refuses(() => lib.validateSeatRequest(w.seat(extra)), 'invalid-request');
    refuses(() => lib.validateSeatRequest(w.seat({ files: ['../x'] })), 'unsafe-path');
    refuses(() => lib.validateSeatRequest(w.seat({ note: 'x' })), 'unknown-field');
    refuses(() => w.send('s1', { kind: 'seat-request', seat: w.seat({ command: 'x' }) }), 'free-form-command-rejected');
    assert.equal(w.send('s2', { kind: 'seat-request', seat: w.seat({ commitSha: 'b'.repeat(40) }) }).status, 'bounced');
  });

  it('records a refusal by a provider as a block, reroutes nothing and lets other packages go on', () => {
    const w = world();
    w.send('s1', { kind: 'seat-request', seat: w.seat() });
    refuses(() => lib.recordSeatResult(w.ctx, { requestId: 's1', result: { status: 'completed', providerSlot: 'provider-b', containsCounterexample: false, verdict: 'pass', report: 'ok' } }), 'silent-reroute-rejected');
    const blocked = lib.recordSeatResult(w.ctx, { requestId: 's1', result: { status: 'provider-refused', providerSlot: 'provider-a', containsCounterexample: false, report: PROSE } });
    assert.deepEqual([blocked.status, blocked.code, blocked.rerouted, blocked.seat], ['blocked', 'provider-refused', false, w.seat()]);
    assert.doesNotMatch(w.inboxText(), /SECRET-PROSE/);
    const packages = [{ packageId: 'pkg-a', authorized: true }, { packageId: 'pkg-b', authorized: true }];
    assert.deepEqual(lib.scheduleEligiblePackages(w.ctx, { packages }), { eligible: ['pkg-b'], parked: [{ packageId: 'pkg-a', reason: 'provider-refused' }], completed: [] });
    refuses(() => lib.releasePackage(w.ctx, { packageId: 'pkg-b', reference: 'chat', waivedSeats: ['s1'] }), 'unknown-seat');
    lib.releasePackage(w.ctx, { packageId: 'pkg-a', reference: 'chat', waivedSeats: ['s1'] });
    assert.deepEqual(lib.scheduleEligiblePackages(w.ctx, { packages }).eligible, ['pkg-a', 'pkg-b']);
  });

  it('names no provider slot in prose and asks for no file that the commit does not have', () => {
    const w = world();
    for (const providerSlot of ['nonce reuse breaks the tag', 'Provider-A', 'a.b', '-a', 'a'.repeat(33), '', 7, ['provider-a']]) refuses(() => lib.validateSeatRequest(w.seat({ providerSlot })), 'invalid-request');
    fs.symlinkSync('F.lean', path.join(w.checkoutDir, 'Link.lean'));
    const commitSha = w.commit('G.lean', 'x\n');
    w.mirror();
    const bounced = w.send('s1', { kind: 'seat-request', seat: w.seat({ commitSha, files: ['F.lean', 'nonce-reuse-breaks-the-tag.lean', 'Link.lean'] }) });
    assert.deepEqual([bounced.status, bounced.mismatches], ['bounced', [{ code: 'file-absent', claim: 'files', index: 1 }, { code: 'file-absent', claim: 'files', index: 2 }]]);
    assert.equal(w.state()['seats.json'], undefined);
  });

  it('runs no seat for a provider slot that the host did not allow', async () => {
    const w = world();
    const unknown = w.seat({ providerSlot: 'never-configured' });
    refuses(() => lib.validateSeatRequest(unknown), 'provider-slot-not-allowed');
    refuses(() => w.send('s1', { kind: 'seat-request', seat: unknown }), 'provider-slot-not-allowed');
    assert.deepEqual([w.inbox('s1.receipt.json').status, w.state()['seats.json']], ['rejected', undefined]);
    const runner = () => assert.fail('it ran');
    w.send('s2', { kind: 'seat-request', seat: w.seat() });
    w.tamper('seats', (all) => { all.s2.seat.providerSlot = 'never-configured'; });
    await assert.rejects(lib.runSeat(w.ctx, { requestId: 's2', runner }), code('provider-slot-not-allowed'));

    const own = { ...w.options, allowedProviderSlots: ['never-configured'] };
    const ran = await lib.runSeat(lib.openBoundary(own), { requestId: 's2', runner: ({ providerSlot }) => ({ status: 'completed', providerSlot, containsCounterexample: false, verdict: 'pass', report: 'ok' }) });
    assert.equal(ran.status, 'completed', 'the list of the host decides');
    // A slot that the host took off its list later: the records stay readable, and nothing new runs.
    assert.equal(lib.doctor(w.options).ok, true);
    w.put('s3', { kind: 'seat-request', seat: w.seat() });
    refuses(() => lib.receiveRequest(lib.openBoundary(own), { file: 's3.json' }), 'provider-slot-not-allowed');
    for (const allowedProviderSlots of [[], 'provider-a', ['Not A Slot'], [7]]) refuses(() => lib.openBoundary({ ...w.options, allowedProviderSlots }), 'invalid-request');
  });

  it('keeps a refused review refused under a new id and for another provider, until the owner waives it', async () => {
    const w = world({ limits: { maxClaimRetries: 9 }, allowedProviderSlots: ['provider-a', 'provider-b', 'provider-c'] });
    const ask = (id, extra = {}) => w.send(id, { kind: 'seat-request', seat: w.seat(extra) });
    ask('s1');
    ask('early', { providerSlot: 'provider-c' });
    lib.recordSeatResult(w.ctx, { requestId: 's1', result: { status: 'provider-refused', providerSlot: 'provider-a', containsCounterexample: false } });
    for (const [id, extra] of [['s2', { providerSlot: 'provider-b' }], ['s3', {}]]) {
      const again = ask(id, extra);
      assert.deepEqual([again.status, again.code], ['blocked', 'provider-refused']);
      assert.equal(w.records('seats')[id], undefined);
    }
    let ran = 0;
    await assert.rejects(lib.runSeat(w.ctx, { requestId: 'early', runner: () => { ran += 1; } }), code('provider-refused'));
    assert.equal(ran, 0, 'one that was queued before the refusal does not run either');
    assert.equal(ask('s4', { targetSymbol: 'Demo.other' }).status, 'queued');
    lib.releasePackage(w.ctx, { packageId: 'pkg-a', reference: 'chat', waivedSeats: ['s1'] });
    assert.equal(ask('s5', { providerSlot: 'provider-b' }).status, 'queued');
  });

  it('keeps a refused review refused for another package and another list of files', async () => {
    const w = world({ limits: { maxClaimRetries: 9 } });
    const commitSha = w.commit('G.lean', 'x\n');
    w.mirror();
    const ask = (id, packageId, extra = {}) => w.send(id, { kind: 'seat-request', packageId, seat: w.seat({ commitSha, files: ['F.lean', 'G.lean'], ...extra }) });
    ask('s1', 'pkg-a');
    ask('early', 'pkg-b', { providerSlot: 'provider-b' });
    lib.recordSeatResult(w.ctx, { requestId: 's1', result: { status: 'provider-refused', providerSlot: 'provider-a', containsCounterexample: false } });
    for (const [index, files] of [['F.lean', 'G.lean'], ['G.lean', 'F.lean'], ['F.lean', 'G.lean', 'G.lean'], ['F.lean']].entries()) {
      const again = ask(`again-${index}`, `pkg-${index}`, { providerSlot: 'provider-b', files });
      assert.deepEqual([again.status, again.code, again.stopCode], ['blocked', 'provider-refused', 'provider-refused']);
      assert.equal(w.records('seats')[`again-${index}`], undefined);
    }
    await assert.rejects(lib.runSeat(w.ctx, { requestId: 'early', runner: () => assert.fail('it ran') }), code('provider-refused'));
    assert.equal(ask('other', 'pkg-b', { kind: 'adversarial-review' }).status, 'queued', 'another review is not held up');
    // Only the waiver of the refused seat itself lifts it.
    refuses(() => lib.releasePackage(w.ctx, { packageId: 'pkg-b', reference: 'chat', waivedSeats: ['s1'] }), 'unknown-seat');
    lib.releasePackage(w.ctx, { packageId: 'pkg-b', reference: 'chat' });
    assert.equal(ask('s2', 'pkg-b', { providerSlot: 'provider-b' }).status, 'blocked');
    lib.releasePackage(w.ctx, { packageId: 'pkg-a', reference: 'chat', waivedSeats: ['s1'] });
    assert.equal(ask('s3', 'pkg-b', { providerSlot: 'provider-b' }).status, 'queued');
  });

  it('runs a queued seat with checked fields only, within its limits', async () => {
    const w = world({ limits: { maxConcurrentSeats: 1, seatTimeoutMs: 100 } });
    const sent = { kind: 'seat-request', seat: w.seat() };
    for (const id of ['nonce-leak', 's2']) w.send(id, sent);
    const good = { status: 'completed', providerSlot: 'provider-a', containsCounterexample: false, verdict: 'pass', report: 'plain review' };
    let seen;
    await assert.rejects(lib.runSeat(w.ctx, { requestId: 'nobody', runner: () => good }), code('unknown-seat'));
    await assert.rejects(lib.runSeat(w.ctx, { requestId: 's2' }), code('runner-missing'));
    const outcome = await lib.runSeat(w.ctx, { requestId: 'nonce-leak', runner: async (job) => {
      seen = job;
      await assert.rejects(lib.runSeat(w.ctx, { requestId: 'nonce-leak', runner: () => good }), code('seat-already-running'));
      await assert.rejects(lib.runSeat(w.ctx, { requestId: 's2', runner: () => good }), code('seat-limit-reached'));
      return good;
    } });
    assert.equal(outcome.status, 'completed');
    assert.equal(w.inbox('nonce-leak.result.json').result.report, 'plain review');
    const { signal, ...fields } = seen;
    assert.ok(signal instanceof AbortSignal);
    assert.deepEqual(fields, { ...w.seat(), files: [{ path: 'F.lean', blob: w.git('rev-parse', `${w.head}:F.lean`) }], hostGitDir: w.hostGitDir });
    await assert.rejects(lib.runSeat(w.ctx, { requestId: 'nonce-leak', runner: () => good }), code('seat-not-queued'));

    let aborted = false;
    await assert.rejects(lib.runSeat(w.ctx, { requestId: 's2', runner: ({ signal: stop }) => new Promise(() => { stop.addEventListener('abort', () => { aborted = true; }); }) }), code('seat-timeout'));
    assert.equal(aborted, true);
    await assert.rejects(lib.runSeat(w.ctx, { requestId: 's2', runner: () => { throw new Error('https://u:hunter2@example.com/x'); } }), (error) => error.code === 'seat-runner-failed' && !/hunter2/.test(error.message));
    assert.deepEqual([w.records('seats').s2.status, w.records('seats').s2.runningUntil], ['queued', undefined]);
    const held = await lib.runSeat(w.ctx, { requestId: 's2', runner: () => ({ ...good, containsCounterexample: true, report: PROSE }) });
    assert.equal(held.status, 'held-pending-classification');
    assert.doesNotMatch(w.inboxText(), /SECRET-PROSE/);
    assert.equal(lib.doctor(w.options).ok, true);
  });

  it('takes a kind only as text', () => {
    const w = world();
    for (const [index, kind] of [['pause'], {}, null, 7, { toString: 1 }, undefined].entries()) refuses(() => w.send(`k${index}`, { ...w.pause(), kind }), 'invalid-request');
    assert.deepEqual(w.state(), {});
  });

  it('a timer gets to a new request behind any number of finished and unreadable files', () => {
    const w = world({ limits: { maxNewRequestsPerTick: 2 } });
    const ask = (id) => { const { packageId, ...asked } = decision({ decisionId: id }); w.put(id, { kind: 'decision-request', decision: asked }); };
    const run = () => lib.timerTick(w.ctx).results;
    for (const id of ['a1', 'a2', 'a3', 'a4', 'a5']) ask(id);
    const handled = [run(), run(), run()].map((results) => results.map((item) => item.requestId));
    assert.deepEqual(handled, [['a1', 'a2'], ['a3', 'a4'], ['a5']]);
    assert.deepEqual(run(), [], 'a finished file is not handled again');
    for (let index = 0; index < 4; index += 1) fs.writeFileSync(path.join(w.outboxDir, `bad-${index}.json`), index % 2 ? '{' : JSON.stringify({ schemaVersion: SCHEMA, requestId: `x${index}`, packageId: 'pkg-a', kind: ['pause'] }));
    ask('z1');
    const last = run();
    assert.deepEqual(last.map((item) => item.status), ['rejected', 'rejected', 'rejected', 'rejected', 'pending']);
    // An answer that cannot be written is the trouble of one file, not of the run.
    fs.mkdirSync(path.join(w.inboxDir, 'z2.receipt.json', 'x'), { recursive: true });
    for (const id of ['z2', 'z3']) ask(id);
    assert.deepEqual(run().slice(4).map((item) => [item.status, item.wakeOwner]), [['failed', true], ['pending', true]]);
  });

  it('accepts mechanical policy rules only', () => {
    const policy = { schemaVersion: SCHEMA, mechanicalRetries: 1, deduplicateRequests: true, dependencySafeContinuation: false, reminderHours: 4 };
    assert.deepEqual(lib.validatePolicy(policy), policy);
    for (const rule of [...lib.OWNER_DOMAINS.map((domain) => ({ [domain]: 'auto' })), ...lib.OWNER_DOMAINS.map((domain) => ({ delegate: [domain] })), { intentModelling: { timeoutDefault: 'approve' } }, { autoApprove: true }, { reminderHours: { onTimeout: 'approve' } }, { pushAfterHours: 4 }, { mechanicalRetries: 'waive review' }]) {
      refuses(() => lib.validatePolicy({ ...policy, ...rule }), 'owner-domain-delegation-rejected');
    }
    refuses(() => lib.validatePolicy({ ...policy, turbo: 1 }), 'policy-rule-unknown');
    refuses(() => lib.validatePolicy({ mechanicalRetries: 1 }), 'policy-invalid');
    refuses(() => lib.validatePolicy({ ...policy, deduplicateRequests: false }), 'policy-invalid');
    const w = world();
    fs.writeFileSync(path.join(w.hostStateDir, 'policy.json'), JSON.stringify(policy));
    const ctx = lib.openBoundary(w.options);
    assert.equal(ctx.limits.maxClaimRetries, 1);
    lib.openDecision(ctx, decision());
    assert.deepEqual(lib.scheduleEligiblePackages(ctx, { packages: [{ packageId: 'pkg-b', authorized: true }] }).eligible, [], 'the policy can only be stricter');
    fs.writeFileSync(path.join(w.hostStateDir, 'policy.json'), JSON.stringify({ ...policy, 'github-write': 'auto' }));
    refuses(() => lib.openBoundary(w.options), 'owner-domain-delegation-rejected');
  });

  it('doctor reports every problem on its own', () => {
    const w = world();
    w.send('r1', w.pause());
    assert.deepEqual(lib.doctor(w.options).checks.map((item) => [item.id, item.ok]), [['directories', true], ['policy', true], ['host-git', true], ['host-state', true], ['lock', true], ['receipts', true]]);
    const failing = (options) => { const result = lib.doctor({ ...w.options, ...options }); assert.equal(result.ok, false); return result.checks.filter((item) => !item.ok).map((item) => item.code); };
    assert.deepEqual(failing({ outboxDir: w.checkoutDir }), ['boundary-inside-checkout']);
    assert.deepEqual(failing({ policy: { schemaVersion: SCHEMA, autoMerge: true }, hostGitDir: w.checkoutDir }), ['owner-domain-delegation-rejected', 'host-git-inside-mount']);
    const empty = path.join(w.root, 'empty.git');
    w.git('init', '-q', '--bare', empty);
    assert.deepEqual(failing({ hostGitDir: empty }), ['stale-receipts']);
    fs.writeFileSync(path.join(w.hostStateDir, 'host-state.lock'), '1\n');
    fs.writeFileSync(path.join(w.hostStateDir, 'seats.json'), '[]');
    assert.deepEqual(failing({}), ['host-state-corrupt', 'host-state-locked']);
  });
});

describe('7. sensitive text stays on the host', () => {
  const result = (extra = {}) => ({ status: 'completed', providerSlot: 'provider-a', containsCounterexample: true, verdict: 'fail', report: PROSE, ...extra });
  const held = (extra, seat = {}) => {
    const w = world();
    w.send('s1', { kind: 'seat-request', seat: w.seat(seat) });
    return { w, outcome: lib.recordSeatResult(w.ctx, { requestId: 's1', result: result(extra) }) };
  };

  it('holds a report with a counterexample and leaves only a stub until the owner classifies it', () => {
    const { w, outcome } = held({});
    const stub = { schema: 'fvs/auto-boundary-held-stub', schemaVersion: SCHEMA, status: 'held-pending-classification', holdId: outcome.holdId, kind: 'spec-review' };
    assert.deepEqual(w.inbox('s1.result.json'), stub);
    assert.doesNotMatch(w.inboxText() + JSON.stringify(outcome), /SECRET-PROSE/);
    assert.match(fs.readFileSync(path.join(w.hostStateDir, 'held-counterexamples', `${outcome.holdId}.json`), 'utf8'), /SECRET-PROSE/);
    assert.equal(lib.scheduleEligiblePackages(w.ctx, { packages: [{ packageId: 'pkg-a', authorized: true }] }).parked[0].reason, 'counterexample-held');
    refuses(() => lib.recordSeatResult(w.ctx, { requestId: 's1', result: result({ containsCounterexample: false, verdict: 'pass' }) }), 'seat-result-already-recorded');
    refuses(() => lib.classifyCounterexample(w.ctx, { holdId: outcome.holdId, classification: 'fine', reference: 'chat' }), 'invalid-request');
    lib.classifyCounterexample(w.ctx, { holdId: outcome.holdId, classification: 'security-sensitive', reference: 'chat' });
    assert.deepEqual(w.inbox('s1.result.json'), stub, 'the sandbox does not learn the classification');
    lib.classifyCounterexample(w.ctx, { holdId: outcome.holdId, classification: 'non-security', reference: 'chat, after disclosure' });
    assert.equal(w.inbox('s1.result.json').result.report, PROSE);
    refuses(() => lib.classifyCounterexample(w.ctx, { holdId: outcome.holdId, classification: 'security-sensitive', reference: 'chat' }), 'already-released');
  });

  it('holds a report that does not plainly say it has none', () => {
    for (const [extra, seat] of [[{ containsCounterexample: undefined }], [{ containsCounterexample: 'false' }], [{ containsCounterexample: null }], [{ containsCounterexample: false, findingClass: 'counterexample' }],
      [{ containsCounterexample: false, verdict: 'maybe' }], [{ containsCounterexample: false }, { kind: 'assumption-falsification', targetSymbol: undefined, assumptionId: 'a1' }]]) {
      const { w, outcome } = held(extra, seat);
      assert.equal(outcome.status, 'held-pending-classification', JSON.stringify(extra));
      assert.doesNotMatch(w.inboxText(), /SECRET-PROSE/);
    }
    const { w, outcome } = held({ containsCounterexample: false, verdict: 'pass', report: 'plain review' });
    assert.equal(outcome.status, 'completed');
    assert.equal(w.inbox('s1.result.json').result.report, 'plain review');
  });

  it('holds what came with a refusal, and keeps the seat refused after the owner released it', () => {
    for (const flag of [true, undefined]) {
      const { w, outcome } = held({ status: 'provider-refused', containsCounterexample: flag });
      assert.deepEqual([outcome.status, outcome.code, outcome.rerouted], ['held-pending-classification', 'provider-refused', false]);
      assert.doesNotMatch(w.inboxText() + JSON.stringify(outcome), /SECRET-PROSE/);
      assert.match(fs.readFileSync(path.join(w.hostStateDir, 'held-counterexamples', `${outcome.holdId}.json`), 'utf8'), /SECRET-PROSE/);
      refuses(() => lib.recordSeatResult(w.ctx, { requestId: 's1', result: result({ containsCounterexample: false, verdict: 'pass' }) }), 'seat-result-already-recorded');
      assert.equal(w.send('s2', { kind: 'seat-request', seat: w.seat({ providerSlot: 'provider-b' }) }).status, 'blocked');
      lib.classifyCounterexample(w.ctx, { holdId: outcome.holdId, classification: 'non-security', reference: 'chat' });
      assert.equal(w.inbox('s1.result.json').status, 'blocked');
      assert.equal(lib.planResume(w.ctx, { packageId: 'pkg-a' }).stopCode, 'provider-refused');
      assert.equal(lib.doctor(w.options).ok, true);
      // The provider answers after all, so the seat now points to a second report. The first one stays validly released.
      lib.recordSeatResult(w.ctx, { requestId: 's1', result: result() });
      assert.equal(lib.scheduleEligiblePackages(w.ctx, { packages: [{ packageId: 'pkg-a', authorized: true }] }).parked[0].reason, 'counterexample-held');
      assert.equal(lib.doctor(w.options).ok, true);
    }
  });

  it('puts only ids, stop codes and counts in a notification', () => {
    const { w } = held({});
    w.put('nonce-leak', { packageId: 'pkg-c', ...w.pause({ stopCode: 'awaiting-owner-ruling' }) });
    lib.openDecision(w.ctx, decision({ decisionId: 'nonce-reuse-breaks-tag', packageId: 'pkg-leaky-name' }));
    w.put('r1', { kind: 'pr-request', packageId: 'pkg-b', ...w.pr({ title: PROSE, body: PROSE }) });
    w.put('bad-nonce-reuse', { kind: 'nonsense' });
    const tick = lib.timerTick(w.ctx);
    const { notification } = tick;
    assert.deepEqual(notification.counts, { pendingDecisions: 1, heldCounterexamples: 1, pendingPreviews: 1, blockedPackages: 4 });
    assert.deepEqual(notification.stopCodes, { 'counterexample-held': 1, 'awaiting-owner-ruling': 2, 'awaiting-publish-approval': 1 });
    assert.ok(tick.results.some((item) => item.requestId === 'nonce-leak'), 'the log of the host names it, which is why a notifier never gets it');
    for (const text of [JSON.stringify(notification), JSON.stringify(lib.checkDeadline(w.ctx, { decisionId: 'nonce-reuse-breaks-tag' }).reminder), JSON.stringify(tick.results.filter((item) => item.file))]) assert.doesNotMatch(text, /nonce|SECRET|leaky|Demo|F\.lean|prose/i);
    for (const id of [...notification.pendingDecisionIds, ...notification.heldCounterexampleIds, ...notification.pendingPreviewIds]) assert.match(id, /^(?:decision|hold|preview)-[0-9a-f]{16}$/);
  });

  it('keeps the ruling of a security classification out of the inbox', () => {
    const w = world();
    const { packageId, ...asked } = decision({ domain: 'security-classification' });
    w.send('r1', { kind: 'decision-request', decision: asked });
    w.answer('q1', PROSE);
    assert.deepEqual(w.inbox('r1.result.json'), { schemaVersion: SCHEMA, status: 'answered', decisionId: 'q1' });
  });
});

describe('the documents say the same', () => {
  const flat = (file) => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8').replace(/\s+/g, ' ');

  it('no document sends the host to build what the sandbox wrote', () => {
    const files = { 'fv-skills/workflows/auto-execute.md': /## Optional sandbox-to-host boundary.*?(?= ## )/, 'fv-skills/references/auto-review-bundle.md': /## Bodies that cross the sandbox boundary.*?(?= ## )/, 'fv-skills/references/auto-seats.md': /## Sandbox-to-host boundary.*?(?= ## )/ };
    for (const [file, pattern] of Object.entries(files)) {
      const [section] = flat(file).match(pattern);
      assert.match(section, /Never run (?:the build check|Lake)[^.]*on the host/, file);
      assert.match(section, /sandbox-claimed/, file);
      assert.match(section, /unverified until the owner accepts it,? or (?:until )?a separate, isolated build environment/, file);
      assert.doesNotMatch(section, /run the build check of step 3 on the host|host's own build-check receipt|build check on the host is still what accepts/, file);
    }
  });

  it('the documented fetch into the mirror drops a branch that the sandbox deleted', () => {
    const text = fs.readFileSync(path.resolve(__dirname, '..', 'docs/examples/sandbox-setup-skill/SKILL.md'), 'utf8');
    const [command] = text.match(/git --git-dir "\$BOUNDARY\/mirror\.git"[^\n]* fetch [^\n]*\\\n[^\n]*/);
    const local = command.replace(/"ssh:[^"]*"/, '"$PRIMARY"');
    assert.notEqual(local, command);
    const w = world();
    w.git('branch', 'fvs/deleted');
    const refs = () => {
      const run = spawnSync('bash', ['-c', local], { encoding: 'utf8', env: { ...gitEnv(path.join(w.root, 'home')), BOUNDARY: w.root, PRIMARY: w.checkoutDir } });
      assert.equal(run.status, 0, run.stderr);
      return spawnSync('git', ['--git-dir', w.hostGitDir, 'for-each-ref', '--format=%(refname)'], { encoding: 'utf8' }).stdout.trim().split('\n');
    };
    assert.ok(refs().includes('refs/heads/fvs/deleted'));
    w.git('branch', '-D', 'fvs/deleted');
    assert.deepEqual(refs(), ['refs/heads/fvs/work', 'refs/heads/main'], 'and leaves refs outside fvs/ alone');
  });

  it('a notifier is told to read the notification and nothing else', () => {
    assert.match(flat('fv-skills/references/auto-seats.md'), /A notifier adapter may read only the `notification` field of `tick`[^.]*\. Never give it `results`/);
  });
});

describe('command line', () => {
  it('runs the owner flow end to end, and takes no input or publisher from a mount', () => {
    const w = world();
    const flags = ['--outbox', w.outboxDir, '--inbox', w.inboxDir, '--host-state', w.hostStateDir, '--checkout', w.checkoutDir, '--host-git', w.hostGitDir];
    const cli = (...args) => { const run = spawnSync(process.execPath, [SCRIPT, args[0], ...flags, ...args.slice(1)], { encoding: 'utf8' }); assert.equal(run.stderr, ''); return { status: run.status, json: JSON.parse(run.stdout) }; };
    const input = (value, dir = w.root) => { const file = path.join(dir, 'input.json'); fs.writeFileSync(file, JSON.stringify(value)); return file; };
    assert.equal(cli('doctor').json.ok, true);
    w.put('r1', { kind: 'pr-request', ...w.pr() });
    const { previewId } = cli('receive', '--file', 'r1.json').json;
    const shown = cli('preview', '--input', input({ previewId })).json;
    assert.match(shown.text, /Operation: push [0-9a-f]{64}/);
    const approval = { previewId, bundleDigest: shown.bundleDigest, reference: 'owner chat' };
    assert.equal(cli('approve', '--input', input(approval, w.inboxDir)).json.code, 'mount-forged-approval');
    // A second name of a file that the sandbox writes is not a file of the host, wherever that name is.
    for (const [make, expected] of [['linkSync', 'hard-link-rejected'], ['symlinkSync', 'symlink-rejected']]) {
      const outside = path.join(w.root, `${make}.json`);
      fs[make](input(approval, w.outboxDir), outside);
      for (const command of ['approve', 'answer', 'classify']) assert.equal(cli(command, '--input', outside).json.code, expected);
    }
    fs.rmSync(path.join(w.outboxDir, 'input.json'));
    assert.equal(cli('approve', '--input', input(approval)).json.status, 'approved');
    const adapter = (dir) => { const file = path.join(dir, 'adapter.mjs'); fs.writeFileSync(file, 'export const observeRemoteHead = () => null;\nexport const publish = () => ({ status: "completed" });\n'); return file; };
    const redeem = (dir) => cli('redeem', '--file', 'r1.json', '--input', input({ previewId, op: 'push' }), '--publisher', adapter(dir));
    assert.equal(redeem(w.checkoutDir).json.code, 'mount-forged-approval');
    fs.copyFileSync(path.join(w.outboxDir, 'r1.json'), path.join(w.outboxDir, 'copy.json'));
    assert.equal(cli('redeem', '--file', 'copy.json', '--input', input({ previewId, op: 'push' }), '--publisher', adapter(w.root)).json.code, 'envelope-mismatch');
    assert.equal(redeem(w.root).json.status, 'completed');
    assert.deepEqual([redeem(w.root).status, redeem(w.root).json.code], [1, 'operation-already-completed']);
    assert.equal(cli('redeem', '--input', input({ previewId, op: 'push' }), '--publisher', adapter(w.root)).json.code, 'usage', 'the request file is read again, so it must be named');
    w.put('s1', { kind: 'seat-request', seat: w.seat() });
    assert.equal(cli('receive', '--file', 's1.json').json.status, 'queued');
    const runner = path.join(w.root, 'runner.mjs');
    fs.writeFileSync(runner, 'export const runner = ({ providerSlot }) => ({ status: "completed", providerSlot, containsCounterexample: false, verdict: "pass", report: "ok" });\n');
    assert.equal(cli('run-seat', '--input', input({ requestId: 's1' }), '--runner', runner).json.verdict, 'pass');
    assert.equal(spawnSync(process.execPath, [SCRIPT, 'nope', ...flags]).status, 2);
  });
});
