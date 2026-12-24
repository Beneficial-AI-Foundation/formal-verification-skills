'use strict';

// The optional probe-aeneas API coverage of the auto track (#140) and the container study (#141).
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { track, cleanup } = require('./helpers/temp-registry.cjs');

const ROOT = path.resolve(__dirname, '..');
const INVENTORY = path.join(ROOT, 'scripts', 'fvs-probe-inventory.mjs');
const AUTO = path.join(ROOT, 'scripts', 'fvs-auto.mjs');
const PROFILE_FIXTURES = path.join(__dirname, 'fixtures', 'auto-profile');
const LEAN = 'leanprover/lean4:v4.35.0';
const AENEAS_REV = '6e167c9b63a4dafd66d0e0edd9d94669f957ff7b';
const CHARON = '0.1.225';

let inventory;
let auto;
let confined = false;

after(cleanup);
before(async () => {
  inventory = await import(pathToFileURL(INVENTORY).href);
  auto = await import(pathToFileURL(AUTO).href);
  // Asked of the host itself: a nested sandbox has sandbox-exec and still refuses to start it.
  confined = process.platform === 'darwin' && process.arch === 'arm64'
    && inventory.readOnlyRun('/usr/bin/true', [], ROOT).ok;
});

const temporaryDirectory = () => track(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'fvs-probe-coverage-')));
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const flat = (text) => text.replace(/\s+/g, ' ');
const node = (script, args, env = process.env) => spawnSync(process.execPath, [script, ...args], { cwd: ROOT, env, encoding: 'utf8' });

function writeJson(directory, name, value) {
  const file = path.join(directory, name);
  fs.writeFileSync(file, JSON.stringify(value));
  return file;
}

function rust(name, overrides = {}) {
  return {
    language: 'rust', kind: 'exec', 'display-name': name, 'rust-qualified-name': name, 'code-path': 'crate/src/lib.rs',
    dependencies: [], 'is-relevant': true, untracked: false, ...overrides,
  };
}

const lean = (overrides = {}) => ({ language: 'lean', kind: 'def', 'display-name': 'f', dependencies: [], ...overrides });
const theorem = (status) => lean({ kind: 'theorem', ...(status ? { 'verification-status': status } : {}) });

function envelope(data, version = '0.20.0') {
  return { schema: 'probe-aeneas/extract', 'schema-version': '3.0', tool: { name: 'probe-aeneas', version, command: 'extract' }, data };
}

// One function of each class. Each atom reaches its translation by another join key.
function extractData() {
  return {
    'probe:rust/proved()': rust('my_crate::proved', {
      'charon-def-id': 1, 'charon-version': CHARON, 'translation-name': 'probe:Crate.proved', 'verification-status': 'verified', 'is-public': true, 'is-public-api': true,
    }),
    'probe:rust/trusted()': rust('my_crate::trusted', {
      'translation-name': 'probe:Crate.trusted', 'verification-status': 'trusted', 'is-public': true, 'is-public-api': false,
    }),
    // An opaque translation gets no proof credit, whatever status the probe gave it.
    'probe:rust/opaque()': rust('my_crate::opaque', { 'verification-status': 'verified' }),
    'probe:rust/gone()': rust('my_crate::gone', { 'is-public': true }),
    'probe:rust/d()': rust('my_crate::other::d', { 'code-path': 'crate/src/other.rs', 'is-public': false }),
    'probe:Crate.proved': lean({ 'primary-spec': 'probe:Crate.proved_spec' }),
    'probe:Crate.proved_spec': theorem('verified'),
    'probe:Crate.trusted': lean(),
  };
}

function translation(overrides = {}) {
  const entry = (def_id, rust_name, lean_name, more = {}) => ({
    def_id, rust_name, lean_name, is_local: true, is_opaque: false, source: { file: 'crate/src/lib.rs' }, ...more,
  });
  return {
    crate: 'my_crate',
    aeneas_version: AENEAS_REV.slice(0, 8),
    charon_version: CHARON,
    functions: [
      entry(1, 'my_crate::proved', 'Crate.proved'),
      entry(2, 'my_crate::trusted', 'Crate.trusted'),
      entry(3, 'my_crate::opaque', 'Crate.opaque', { is_opaque: true }),
      entry(4, 'my_crate::other::d<T>', 'Crate.other.d', { source: { file: 'crate/src/other.rs' } }),
      entry(5, 'my_crate::from_macro', 'Crate.from_macro'),
      entry(6, 'core::option::unwrap', 'core.option.unwrap', { is_local: false }),
    ],
    ...overrides,
  };
}

// receipt: changes to the receipt that a verified run of these exact files would print.
function coverageCli(args = [], { data = envelope(extractData()), translated = translation(), receipt = null } = {}) {
  const directory = temporaryDirectory();
  const files = [writeJson(directory, 'extract.json', data), writeJson(directory, 'translation.json', translated)];
  const saved = receipt === null ? [] : ['--run-receipt', writeJson(directory, 'run.json', { ...verifiedReceipt(...files), ...receipt })];
  return node(INVENTORY, ['coverage', files[0], '--translation', files[1], ...saved, ...args]);
}

function verifiedReceipt(extract, translated) {
  const [tuple] = inventory.TESTED_TUPLES;
  const platform = 'aarch64-apple-darwin';
  const digest = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  return {
    schema: 'fvs/probe-run', schemaVersion: 1, output: extract, outputSha256: digest(extract), translationSha256: digest(translated),
    platform, leanToolchain: tuple.leanToolchain, verificationMode: 'verified', unverified: false, degraded: false, degradedReasons: [], tuple: tuple.id,
    probe: { path: '/opt/probe-aeneas', version: 'probe-aeneas 0.20.0', sha256: inventory.PROBE_RELEASE.assets[platform].executableSha256 },
    helpers: Object.fromEntries(Object.entries(tuple.platforms[platform].helpers).map(([name, { version }]) => [name, { status: 'ok', version }])),
  };
}

function coverageJson(args, options) {
  const result = coverageCli(args, options);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

describe('fvs-probe-inventory.mjs coverage', () => {
  it('joins an extract with translation.json and gives opaque functions no proof credit', () => {
    const result = coverageJson();
    assert.equal(result.schema, 'fvs/probe-coverage');
    assert.equal(result.trustedMeans, 'opaque/assumed, not proved');
    assert.deepEqual(result.counts.inScope, {
      total: 6, transparent: 3, opaqueAssumed: 2, missingFromExtraction: 1, macroGenerated: 1, specified: 1, proved: 1,
    });
    const rows = Object.fromEntries(result.functions.map((row) => [row.rustName, row]));
    assert.equal(rows['my_crate::proved'].proved, true);
    for (const name of ['my_crate::trusted', 'my_crate::opaque']) {
      assert.equal(rows[name].translation, 'opaque/assumed', name);
      assert.equal(rows[name].proved, false, name);
    }
    assert.equal(rows['my_crate::gone'].translation, 'missing');
    assert.equal(rows['my_crate::other::d<T>'].leanName, 'Crate.other.d', 'joined by the name without generics');
    assert.deepEqual([rows['my_crate::from_macro'].macroGenerated, rows['my_crate::from_macro'].translation], [true, 'transparent'],
      'a translated function without a Rust atom is kept');
    assert.equal(result.excluded.notLocal, 1);
  });

  it('keeps the pub keyword apart from the public API, and says when a visibility is not recorded', () => {
    const { counts, visibilityUnknown } = coverageJson();
    assert.deepEqual([counts.pub.total, counts.pub.opaqueAssumed, counts.pub.missingFromExtraction], [3, 1, 1]);
    assert.deepEqual([counts.publicApi.total, counts.publicApi.proved], [1, 1]);
    assert.deepEqual(visibilityUnknown, { pub: 2, publicApi: 4 });

    const data = extractData();
    for (const atom of Object.values(data)) delete atom['is-public-api'];
    assert.equal(coverageJson([], { data: envelope(data) }).counts.publicApi, null, 'unavailable is not zero');
    assert.match(coverageCli(['--format', 'markdown'], { data: envelope(data) }).stdout, /\| Total \| 6 \| 3 \| not recorded \|/);
  });

  it('narrows by crate, Rust path, crate:: path and source folder', () => {
    const names = (scope) => coverageJson(['--scope', scope]).functions.map((row) => row.leanName);
    assert.equal(names('my-crate').length, 6);
    for (const scope of ['my_crate::other', 'crate::other', 'crate/src/other.rs']) assert.deepEqual(names(scope), ['Crate.other.d'], scope);
    assert.deepEqual(names('my_crate::oth'), [], 'a scope matches whole path parts');
    assert.match(coverageCli(['--scope', 'nowhere', '--format', 'markdown']).stdout, /No function matched the scope/);
  });

  it('prints a Markdown table, with banners only when they apply', () => {
    const plain = coverageCli(['--format', 'markdown'], { receipt: {} }).stdout;
    assert.match(plain, /^## API Coverage\n/);
    assert.match(plain, /\| Opaque\/assumed, not proved \(`trusted`\) \| 2 \| 1 \| 0 \|/);
    assert.match(plain, /\| Missing from extraction \| 1 \| 1 \| 0 \|/);
    assert.match(plain, /\| Macro-generated \(only in `translation\.json`\) \| 1 \| 0 \| 0 \|/);
    assert.match(plain, /`trusted` means \*\*opaque\/assumed, not proved\*\*/);
    assert.doesNotMatch(plain, /UNVERIFIED|DEGRADED|EMPTY/, 'a receipted verified run gets no banner');

    const labelled = coverageCli(['--format', 'markdown', '--unverified',
      '--degraded-reason', '--lockfile-path is <unstable> | `x`', '--degraded-reason', 'cargo metadata failed']).stdout;
    assert.match(labelled, /\*\*UNVERIFIED probe output\.\*\*/);
    assert.match(labelled, /\*\*DEGRADED probe run\.\*\*/);
    assert.match(labelled, /> - `--lockfile-path is ‹unstable› \/ 'x'`\n> - `cargo metadata failed`\n/, 'log text cannot inject markup');
  });

  it('defangs links, images, mentions, closing keywords, HTML and backticks in reasons and scopes', () => {
    const hostile = '`![x](https://evil.example/p.png) [y](http://evil.example) @someone Fixes #12 closes GH-34\n\n<img src=x> <!-- c --> \u202e\u0007| ``` owner/repo#56';
    const text = coverageCli(['--format', 'markdown', '--degraded-reason', hostile, '--scope', `my_crate,${hostile}`]).stdout;
    const lines = text.split('\n').filter((line) => line.includes('evil.example'));
    assert.equal(lines.length, 2, 'the reason and the scope stay on one line each');
    for (const line of lines) {
      assert.doesNotMatch(line, /\]\(|:\/\/|@|#\d|GH-\d|<|\u202e|\u0007|```/);
      assert.equal(line.split('`').length % 2, 1, 'every code span is closed');
    }
    assert.match(lines[0], /^> - `[^`]+`$/);

    // The crate name comes from translation.json through a crate:: scope; a symbol name never reaches the Markdown.
    const evil = 'x`](http://evil.example)@someone';
    const translated = translation({ crate: evil });
    translated.functions[0].rust_name = `${evil}::symbol`;
    const named = coverageCli(['--format', 'markdown', '--scope', 'crate::'], { translated });
    assert.equal(named.status, 0, named.stderr);
    assert.match(named.stdout, /Scope: `x'\] \(http: \/\/evil\.example\)\(at\)someone`/);
    assert.doesNotMatch(named.stdout, /symbol|@someone|http:\/\/evil/);
  });

  it('takes the unverified label away only for the receipt of a verified run of these files', () => {
    const plain = coverageJson();
    assert.deepEqual([plain.unverified, plain.qualification], [true, 'unverified'], 'matching version strings are no run');
    assert.match(plain.qualificationNote, /no receipt of a verified run/);
    const good = coverageJson([], { receipt: {} });
    assert.deepEqual([good.unverified, good.qualification], [false, 'verified']);
    assert.match(good.qualificationNote, /a record and not a proof/);

    assert.equal(coverageJson(['--unverified'], { receipt: {} }).unverified, true);
    assert.equal(coverageJson([], { receipt: {}, data: envelope(extractData(), '0.22.1') }).unverified, true);
    assert.equal(coverageJson([], { receipt: {}, translated: translation({ charon_version: '9.9.9' }) }).unverified, true);
    for (const receipt of [{ verificationMode: 'unverified', unverified: true }, { tuple: null }, { leanToolchain: LEAN }, { platform: 'aarch64-unknown-linux-gnu' },
      { probe: { path: '/opt/probe-aeneas', version: 'probe-aeneas 0.20.0', sha256: '0'.repeat(64) } }, { helpers: {} }]) {
      assert.equal(coverageJson([], { receipt }).qualification, 'unverified', JSON.stringify(receipt));
    }
    const degraded = coverageJson(['--degraded-reason', METADATA_ERROR], { receipt: { degraded: true, degradedReasons: [METADATA_ERROR] } });
    assert.deepEqual([degraded.degraded, degraded.degradedReasons], [true, [METADATA_ERROR]], 'the receipt carries the degradation');
    for (const receipt of [{ outputSha256: '0'.repeat(64) }, { translationSha256: '0'.repeat(64) }, { schema: 'other' }, { degradedReasons: 'none' }]) {
      const result = coverageCli([], { receipt });
      assert.equal(result.status, 2, JSON.stringify(receipt));
      assert.match(result.stderr, /the run receipt is (?:of another|not the JSON result)/);
    }
  });

  it('checks a receipt in the exported function as in the command, against the bytes that are counted', () => {
    const directory = temporaryDirectory();
    const files = [writeJson(directory, 'extract.json', envelope(extractData())), writeJson(directory, 'translation.json', translation())];
    const bytes = files.map((file) => fs.readFileSync(file));
    const receipt = verifiedReceipt(...files);
    assert.equal(inventory.coverage(...bytes, { receipt }).qualification, 'verified');
    const digest = receipt.outputSha256;
    for (const [change, message] of [
      [{ schema: undefined }, /not the JSON result/], [{ schema: 'other' }, /not the JSON result/], [{ schemaVersion: 2 }, /not the JSON result/],
      [{ verificationMode: 'yes' }, /not the JSON result/], [{ unverified: undefined }, /not the JSON result/], [{ unverified: 'false' }, /not the JSON result/],
      [{ degraded: undefined }, /not the JSON result/], [{ degraded: 'no' }, /not the JSON result/], [{ degradedReasons: undefined }, /not the JSON result/], [{ degradedReasons: [''] }, /not the JSON result/],
      [{ outputSha256: undefined }, /another extract/], [{ outputSha256: null }, /another extract/], [{ outputSha256: digest.slice(0, 12) }, /another extract/], [{ outputSha256: digest.toUpperCase() }, /another extract/],
      [{ translationSha256: undefined }, /another translation/], [{ translationSha256: null }, /another translation/], [{ translationSha256: digest }, /another translation/],
    ]) assert.throws(() => inventory.coverage(...bytes, { receipt: { ...receipt, ...change } }), message, JSON.stringify(change));
    for (const malformed of [{}, [], 'verified', true]) assert.throws(() => inventory.coverage(...bytes, { receipt: malformed }), /not the JSON result/);
    // Parsed values have no bytes to compare, so a receipt cannot vouch for them.
    assert.throws(() => inventory.coverage(envelope(extractData()), translation(), { receipt }), /only against the bytes/);
    assert.throws(() => inventory.coverage(bytes[0], translation(), { receipt }), /only against the bytes/);
    const empty = node(INVENTORY, ['coverage', files[0], '--translation', files[1], '--run-receipt', writeJson(directory, 'null.json', null)]);
    assert.equal(empty.status, 2);
    assert.match(empty.stderr, /not the JSON result/);
  });

  it('refuses a receipt without an output, a probe path or a platform, in the command and in the exported function', () => {
    const directory = temporaryDirectory();
    const files = [writeJson(directory, 'extract.json', envelope(extractData())), writeJson(directory, 'translation.json', translation())];
    const bytes = files.map((file) => fs.readFileSync(file));
    const receipt = verifiedReceipt(...files);
    const { path: _path, ...pathless } = receipt.probe;
    for (const change of [
      { output: undefined }, { output: '' }, { output: ' ' }, { output: ['/w/extract.json'] },
      { probe: undefined }, { probe: null }, { probe: [receipt.probe] }, { probe: pathless }, { probe: { ...receipt.probe, path: '\t' } }, { probe: { ...receipt.probe, path: 3 } },
      { platform: undefined }, { platform: ' ' }, { platform: [receipt.platform] }, { platform: ['darwin-arm64'] },
    ]) {
      assert.throws(() => inventory.coverage(...bytes, { receipt: { ...receipt, ...change } }), /not the JSON result/, JSON.stringify(change));
      const result = coverageCli([], { receipt: change });
      assert.equal(result.status, 2, JSON.stringify(change));
      assert.match(result.stderr, /not the JSON result/);
    }
    // An array can carry the fields of an object only in the exported function.
    assert.throws(() => inventory.coverage(...bytes, { receipt: { ...receipt, probe: Object.assign([], receipt.probe) } }), /not the JSON result/);
  });

  it('never prints a clean table for a degraded run that recorded no reason', () => {
    const receipt = { degraded: true, degradedReasons: [] };
    const result = coverageJson([], { receipt });
    assert.deepEqual([result.degraded, result.degradedReasons], [true, ['reason not recorded']]);
    assert.match(coverageCli(['--format', 'markdown'], { receipt }).stdout, /\*\*DEGRADED probe run\.\*\*.*\n> - `reason not recorded`\n/);
    const called = inventory.coverage(envelope(extractData()), translation(), { degraded: true });
    assert.deepEqual([called.degraded, called.degradedReasons], [true, ['reason not recorded']], 'the caller can say so too');
    assert.equal(inventory.coverage(envelope(extractData()), translation()).degraded, false);
  });

  it('counts one verified theorem once when two translation entries repeat its Lean name', () => {
    const entry = (def_id, name, more = {}) => ({ def_id, rust_name: `app::${name}`, lean_name: 'app.f', is_local: true, is_opaque: false, ...more });
    const atom = (name, id) => ({ [`probe:rust/${name}()`]: rust(`app::${name}`, { 'charon-def-id': id, 'charon-version': CHARON }) });
    const proof = { 'probe:app.f': lean(), 'probe:app.f_spec': theorem('verified') };
    const count = (atoms, functions, options) => {
      const result = inventory.coverage(envelope({ ...atoms, ...proof }), { crate: 'app', charon_version: CHARON, functions }, options);
      const { total, specified, proved } = result.counts.inScope;
      return { total, specified, proved, duplicates: result.excluded.duplicateLeanNames };
    };
    const once = { specified: 1, proved: 1 };
    const twice = [entry(1, 'a'), entry(2, 'b')];
    assert.deepEqual(count({ ...atom('a', 1), ...atom('b', 2) }, twice), { total: 2, ...once, duplicates: 1 }, 'two Rust atoms');
    assert.deepEqual(count(atom('a', 1), twice), { total: 1, ...once, duplicates: 1 }, 'one atom and one entry left over');
    assert.deepEqual(count(atom('g', 9), twice), { total: 2, ...once, duplicates: 1 }, 'two entries left over');
    assert.deepEqual(count(atom('a', 1), [entry(1, 'a'), entry(2, 'b', { lean_name: 'probe:app.f' })]), { total: 1, ...once, duplicates: 1 }, 'the prefix is no other name');
    assert.deepEqual(count(atom('g', 9), twice, { scope: 'app::b' }), { total: 1, ...once, duplicates: 0 }, 'an entry out of scope takes nothing');
  });

  it('joins by a Lean name only within the crate of translation.json', () => {
    const joined = (atom, { id = 'probe:rust/f()', crate = 'my-app' } = {}) => inventory.coverage(
      envelope({ [id]: rust('x', { 'translation-name': 'probe:Shared.f', ...atom }), 'probe:Shared.f': lean(), 'probe:Shared.f_spec': theorem('verified') }),
      { crate, charon_version: CHARON, functions: [{ rust_name: 'my_app::T::f', lean_name: 'Shared.f', is_local: true, is_opaque: false }] },
    ).functions.find((row) => row.id === id);
    const own = { 'rust-qualified-name': 'my_app::f' };
    assert.deepEqual([joined(own).translation, joined(own).proved], ['transparent', true]);
    assert.equal(joined(own, { crate: undefined }).proved, true, 'the crate can come from the Rust name of the entry');
    assert.equal(joined({ 'rust-qualified-name': undefined }, { id: 'probe:my-app/1.0.0/f()' }).proved, true, 'or from the id of the atom');
    for (const [label, args] of Object.entries({
      'another crate': [{ 'rust-qualified-name': 'other::f' }],
      'another crate, with the crate read from the entry': [{ 'rust-qualified-name': 'other::f' }, { crate: undefined }],
      'a crate that only starts the same': [{ 'rust-qualified-name': 'my_app2::f' }],
      'another crate in the id': [{ 'rust-qualified-name': undefined }, { id: 'probe:other/1.0.0/f()' }],
      'an unknown crate': [{ 'rust-qualified-name': undefined }],
    })) assert.deepEqual([joined(...args).translation, joined(...args).proved], ['missing', false], label);
  });

  // One Rust function whose names say nothing about its translation, so only the definition id can join it.
  const idOnly = ({ atom = {}, translated = {}, record = {} } = {}) => inventory.coverage(
    envelope({ 'probe:rust/run()': rust('app::Runner::run', { 'charon-def-id': 7, 'charon-version': CHARON, ...atom }) }),
    { crate: 'app', charon_version: CHARON, functions: [{ def_id: 7, rust_name: 'app::{impl#0}::run', lean_name: 'app.Impl0.run', is_local: true, is_opaque: false, ...record }], ...translated },
  ).functions;

  it('joins by the Charon definition id, and only within one crate and one Charon version', () => {
    const joined = idOnly();
    assert.deepEqual(joined.map((row) => [row.id, row.leanName, row.translation]), [['probe:rust/run()', 'app.Impl0.run', 'transparent']],
      'without the id join this is a missing and a macro-generated function');
    assert.equal(idOnly({ translated: { crate: undefined } }).length, 1, 'the crate can come from the Rust name');
    assert.equal(idOnly({ translated: { charon_version: undefined, 'charon-version': CHARON } }).length, 1);
    for (const [label, options] of Object.entries({
      'no manifest version': { translated: { charon_version: undefined } },
      'empty versions': { translated: { charon_version: '' }, atom: { 'charon-version': '' } },
      'no atom version': { atom: { 'charon-version': undefined } },
      'another atom version': { atom: { 'charon-version': '0.1.1' } },
      'another crate': { atom: { 'rust-qualified-name': 'other::Runner::run' } },
      'a crate that only starts the same': { atom: { 'rust-qualified-name': 'app2::Runner::run' } },
      'a negative id': { atom: { 'charon-def-id': -7 } },
      'another Lean name': { atom: { 'translation-name': 'probe:app.else' } },
    })) assert.deepEqual(idOnly(options).map((row) => row.translation).sort(), ['missing', 'transparent'], label);
  });

  it('gives one translation to one atom only, whatever the order of the atoms is', () => {
    const atoms = [['probe:a', rust('app::a', { 'charon-def-id': 7, 'charon-version': CHARON })], ['probe:b', rust('app::b', { 'charon-def-id': 7, 'charon-version': CHARON })]];
    const translated = { crate: 'app', charon_version: CHARON, functions: [{ def_id: 7, rust_name: 'app::x', lean_name: 'app.x', is_local: true, is_opaque: false }] };
    for (const order of [atoms, [...atoms].reverse()]) {
      const rows = inventory.coverage(envelope(Object.fromEntries(order)), translated).functions;
      assert.deepEqual(Object.fromEntries(rows.map((row) => [row.id, row.translation])), { 'probe:a': 'transparent', 'probe:b': 'missing' });
    }
  });

  // One translated function with these Lean atoms; the Rust atom says verified unless changed.
  const credit = ({ atom = {}, atoms = {}, record = {}, rustAtom = true, functions } = {}) => inventory.coverage(
    envelope({
      ...(rustAtom ? { 'probe:rust/f()': rust('app::f', { 'translation-name': 'probe:app.f', 'verification-status': 'verified', ...atom }) } : { 'probe:rust/g()': rust('app::g') }),
      ...atoms,
    }),
    { crate: 'app', charon_version: CHARON, functions: functions ?? [{ rust_name: 'app::f', lean_name: 'app.f', is_local: true, is_opaque: false, ...record }] },
  ).functions.find((row) => row.leanName === 'app.f');

  it('credits a proof only to a verified primary spec theorem of a translated, transparent function', () => {
    const named = { 'probe:app.f': lean({ 'primary-spec': 'probe:app.main_thm' }) };
    const fallback = { 'probe:app.f': lean() };
    for (const status of ['verified', 'transitively-verified']) {
      assert.equal(credit({ atoms: { ...named, 'probe:app.main_thm': theorem(status) } }).proved, true, `named, ${status}`);
      assert.equal(credit({ atoms: { ...fallback, 'probe:app.f_spec': theorem(status) } }).proved, true, `fallback, ${status}`);
      assert.equal(credit({ atoms: { 'probe:app.f': lean({ 'primary-spec': 'app.main_thm' }), 'probe:app.main_thm': theorem(status) } }).proved, true, 'no probe: prefix');
    }
    const proof = { 'probe:app.f_spec': theorem('verified') };
    for (const [label, options] of Object.entries({
      'only the definition is verified': { atoms: { 'probe:app.f': lean({ 'verification-status': 'verified' }) } },
      'the primary spec is unverified': { atoms: { ...named, 'probe:app.main_thm': theorem('unverified') } },
      'the primary spec failed': { atoms: { ...named, 'probe:app.main_thm': theorem('failed') } },
      'the primary spec is trusted': { atoms: { ...named, 'probe:app.main_thm': theorem('trusted') } },
      'the primary spec has no status': { atoms: { ...named, 'probe:app.main_thm': theorem() } },
      'the named primary spec is absent': { atoms: { ...named, ...proof } },
      'the spec is no theorem': { atoms: { ...fallback, 'probe:app.f_spec': lean({ 'verification-status': 'verified' }) } },
      'the definition failed': { atoms: { 'probe:app.f': lean({ 'verification-status': 'failed' }), ...proof } },
      'the definition is trusted': { atoms: { 'probe:app.f': lean({ 'verification-status': 'trusted' }), ...proof } },
      'the Rust function is trusted': { atom: { 'verification-status': 'trusted' }, atoms: { ...fallback, ...proof } },
      'the translation is opaque': { record: { is_opaque: true }, atoms: { ...fallback, ...proof } },
      'the function is missing': { functions: [], atoms: { ...fallback, ...proof } },
    })) assert.equal(credit(options).proved, false, label);
    assert.equal(credit({ functions: [], atoms: { ...fallback, ...proof } }).translation, 'missing', 'a recorded Lean name is no translation');
    assert.equal(credit({ atoms: { 'probe:app.f': lean({ 'verification-status': 'trusted' }), ...proof } }).translation, 'opaque/assumed');
    const macro = credit({ rustAtom: false, atoms: { ...fallback, ...proof } });
    assert.deepEqual([macro.macroGenerated, macro.proved], [true, true], 'the same rule for a function without a Rust atom');
    assert.equal(credit({ rustAtom: false, atoms: { 'probe:app.f': lean({ 'verification-status': 'verified' }) } }).proved, false);
  });

  it('counts a function and its Aeneas loop helpers as one function', () => {
    const entry = (more = {}) => ({ def_id: 1, rust_name: 'app::sum', lean_name: 'app.sum', is_local: true, is_opaque: false, loop: null, parent_lean_name: null, ...more });
    const result = inventory.coverage(envelope({ 'probe:rust/sum()': rust('app::sum', { 'charon-def-id': 1, 'charon-version': CHARON }) }), {
      crate: 'app', charon_version: CHARON,
      functions: [entry({ lean_name: 'app.sum_loop', loop: { id: 0, pos: [0], is_body: false }, parent_lean_name: 'app.sum' }), entry(),
        entry({ lean_name: 'app.sum_loop.body', parent_lean_name: 'app.sum_loop' })],
    });
    const { total, transparent, macroGenerated } = result.counts.inScope;
    assert.deepEqual({ total, transparent, macroGenerated }, { total: 1, transparent: 1, macroGenerated: 0 });
    assert.equal(result.functions[0].leanName, 'app.sum');
    assert.equal(result.excluded.loopHelpers, 2);
  });

  it('does not call every translation macro-generated when the extract has no Rust function', () => {
    const data = envelope({ 'probe:Crate.proved': lean() });
    const result = coverageJson([], { data });
    assert.equal(result.extractEmpty, true);
    assert.equal(result.counts.inScope.macroGenerated, 0);
    assert.ok(result.functions.length === 5 && result.functions.every((row) => row.unmatched && !row.macroGenerated));
    assert.match(coverageCli(['--format', 'markdown'], { data }).stdout, /\*\*EMPTY extract\.\*\*/);
  });

  it('keeps an unqualified display name out of a scope, and refuses an empty scope', () => {
    const data = envelope({
      'probe:rust/app()': rust('other::app', { 'display-name': 'app', 'code-path': 'other/src/lib.rs' }),
      'probe:rust/run()': rust('app::run', { 'display-name': 'run', 'code-path': 'src/lib.rs' }),
    });
    const { functions, excluded } = coverageJson(['--scope', 'app'], { data, translated: translation({ crate: 'app', functions: [] }) });
    assert.deepEqual(functions.map((row) => row.rustName), ['app::run']);
    assert.equal(excluded.outOfScope, 1);
    for (const scope of ['', ' ', ',']) {
      const refused = coverageCli(['--scope', scope]);
      assert.equal(refused.status, 2, JSON.stringify(scope));
      assert.match(refused.stderr, /--scope (?:requires a value|names nothing)/);
    }
    assert.throws(() => inventory.coverage(data, translation(), { scope: '' }), /--scope names nothing/);
  });

  it('refuses a translation entry with a missing or loose field, local or not', () => {
    const base = { rust_name: 'app::f', lean_name: 'app.f', is_local: true, is_opaque: false };
    for (const [change, message] of [
      [{ rust_name: '' }, /must have a rust_name and a lean_name/], [{ lean_name: 3 }, /must have a rust_name and a lean_name/],
      [{ is_local: undefined }, /boolean is_local/], [{ is_local: 'true' }, /boolean is_local/],
      [{ is_opaque: undefined }, /boolean is_opaque/], [{ is_opaque: 'true' }, /boolean is_opaque/], [{ is_opaque: undefined, is_local: false }, /boolean is_opaque/],
      [{ rust_name: ' ' }, /must have a rust_name and a lean_name/], [{ lean_name: '\t\n ' }, /must have a rust_name and a lean_name/],
      [{ def_id: '1' }, /integer def_id/], [{ def_id: -1 }, /integer def_id/], [{ def_id: 1.5 }, /integer def_id/], [{ def_id: null }, /integer def_id/],
    ]) {
      assert.throws(() => inventory.coverage(envelope(extractData()), { functions: [base, { ...base, ...change }] }),
        (error) => message.test(error.message) && error.message.includes('functions[1]'), JSON.stringify(change));
    }
    for (const def_id of [undefined, 0]) assert.doesNotThrow(() => inventory.coverage(envelope(extractData()), { functions: [{ ...base, def_id }] }));
  });

  it('refuses another schema, a malformed visibility and a malformed translation', () => {
    const badVisibility = extractData();
    badVisibility['probe:rust/gone()']['is-public'] = 'yes';
    for (const [options, message] of [
      [{ data: { ...envelope(extractData()), 'schema-version': '2.0' } }, /schema-version must be 3\.0/],
      [{ data: envelope(badVisibility) }, /non-boolean is-public/],
      [{ translated: { functions: [{ rust_name: 'a' }] } }, /must have a rust_name and a lean_name/],
      [{ translated: {} }, /"functions" list/],
    ]) {
      const result = coverageCli([], options);
      assert.equal(result.status, 2);
      assert.match(result.stderr, message);
      assert.equal(result.stdout, '');
    }
  });

  it('puts a pre-release of the minimum version below the minimum', () => {
    for (const [version, accepted] of Object.entries({
      '0.18.9': false, '0.19.0-rc.1': false, '0.19.0-0': false, '0.19.0-rc.1+build.5': false,
      '0.19.0': true, '0.19.0+build.5': true, '0.19.1': true, '0.19.1-rc.1': true, '0.22.1': true, '0.22.1-rc.1': true, '1.0.0-alpha': true,
    })) {
      assert.equal(inventory.probeVersionProblem(`probe-aeneas ${version}`) === null, accepted, version);
      const count = () => inventory.coverage(envelope(extractData(), version), translation());
      if (accepted) assert.doesNotThrow(count, version);
      else assert.throws(count, /probe-aeneas >= 0\.19\.0 is required/, version);
    }
    for (const line of ['probe-aeneas 0.22', 'probe-rust 0.22.1', 'probe-aeneas 0.22.1 extra', '']) assert.match(inventory.probeVersionProblem(line), /or newer/, line);
  });

  it('writes the skip line of a pull request with an inert reason, recorded or from a log', () => {
    const hostile = '`![x](https://evil.example/p.png) [y](http://evil.example) @someone Fixes #12 closes GH-34 <img src=x> $(touch pwned) owner/repo#56';
    const root = temporaryDirectory();
    const line = (...flags) => {
      const result = node(INVENTORY, ['skip-line', '--project-root', root, ...flags]);
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };
    const safe = (text) => {
      assert.match(text, /^API coverage probe: skipped \(`[^`\n]{1,300}`\)\n$/);
      assert.match(text, /evil\.example/);
      assert.doesNotMatch(text, /\]\(|:\/\/|@|#\d|GH-\d|</);
    };
    assert.equal(line(), 'API coverage probe: skipped (`not recorded`)\n');
    fs.mkdirSync(path.join(root, '.formalising', 'auto-fv'), { recursive: true });
    const record = (probe) => writeJson(path.join(root, '.formalising', 'auto-fv'), 'state.json', { probe });
    record({ mode: 'skipped', reason: hostile });
    safe(line());
    record({ mode: 'deferred', reason: null });
    assert.equal(line(), 'API coverage probe: skipped (`deferred`)\n');
    const log = path.join(root, 'run.log');
    fs.writeFileSync(log, `first line\n${hostile} ${'x'.repeat(5000)}\n\n`);
    safe(line('--reason-file', log));
    fs.writeFileSync(log, '');
    assert.match(line('--reason-file', log), /the run printed no reason/);
    safe(`${inventory.formatSkipLine(`two\nlines ${hostile}`)}\n`);
  });
});

const METADATA_ERROR = "error: unexpected argument '--lockfile-path' found while running cargo metadata";

function executable(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}

// An extracted project on the untested Lean v4.35.0, stub helpers and a stub probe-aeneas. The probe
// tries forbidden writes, and exits 0 even when its log holds a cargo metadata failure. more: extra shell lines
// after the extract is written.
function probeRun({ log = null, version = '0.22.1', data = envelope(extractData(), version), more = [] } = {}) {
  const directory = temporaryDirectory();
  const project = path.join(directory, 'project');
  const home = path.join(directory, 'home');
  const bin = path.join(directory, 'bin');
  const out = path.join(directory, 'out');
  for (const folder of [path.join(project, 'crate'), path.join(project, 'Crate'), out,
    path.join(home, '.cargo', 'bin'), path.join(home, '.local', 'lib', 'probe-lean-v4.35.0')]) fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(project, 'crate', 'Cargo.toml'), '[package]\nname = "my_crate"\n');
  fs.writeFileSync(path.join(project, 'lean-toolchain'), `${LEAN}\n`);
  fs.writeFileSync(path.join(project, 'aeneas-config.yml'), `aeneas:\n  commit: "${AENEAS_REV}"\ncrate:\n  dir: "crate"\n`
    + 'charon:\n  cargo_args: ["--features", "a,b"]\naeneas_args:\n  dest: "Crate"\n');
  writeJson(project, 'lake-manifest.json', { packages: [{ name: 'aeneas', rev: AENEAS_REV }] });
  writeJson(path.join(project, 'Crate'), 'translation.json', translation());
  executable(path.join(bin, 'probe-rust'), 'echo "probe-rust 0.11.0"');
  executable(path.join(bin, 'scip'), 'echo "scip version v0.10.0"');
  executable(path.join(bin, 'rust-analyzer'), 'echo "rust-analyzer 1.100.0-nightly"');
  executable(path.join(home, '.local', 'bin', 'probe-lean-v4.35.0'), 'echo "0.25.0"');
  const answer = writeJson(directory, 'answer.json', data);
  const probe = executable(path.join(directory, 'probe', 'probe-aeneas'), [
    `if [ "$1" = --version ]; then echo "probe-aeneas ${version}"; exit 0; fi`,
    'root="$2"; out="$4"',
    'mkdir -p "$root/.verilib"; echo "$out" > "$root/.verilib/invoked"',
    `touch "$root/forbidden.txt" "$HOME/.cargo/bin/injected" "${out}/beside" 2>/dev/null`,
    ...(log ? [`echo "${log}" >&2`] : []),
    `cat "${answer}" > "$out"`,
    ...more,
  ].join('\n'));
  const env = { HOME: home, PATH: [bin, '/usr/bin', '/bin'].join(':'), FVS_TOOLS_HOME: path.join(directory, 'fvs-tools') };
  const output = path.join(out, 'extract.json');
  return {
    project, home, probe, output, out, invoked: path.join(project, '.verilib', 'invoked'),
    direct: (options = {}) => inventory.confinedExtract({
      probePath: probe, projectRoot: project, rustProject: path.join(project, 'crate'), output, stdio: 'pipe', allowUnverified: true, ...options,
    }),
    run: (...flags) => node(INVENTORY, ['run', '--project-root', project, '--probe', probe, '--output', output, ...flags], env),
  };
}

const lastLine = (result) => JSON.parse(result.stdout.trim().split('\n').at(-1));

describe('degraded probe logs', () => {
  it('finds a failed cargo metadata and nothing else', () => {
    const { detectDegradedProbeLog } = inventory;
    for (const line of [METADATA_ERROR, 'Failed to run `cargo metadata`', 'cargo metadata exited with status 101', 'failed to load workspace']) {
      assert.deepEqual(detectDegradedProbeLog(`start\n${line}\nend`), [line]);
    }
    assert.deepEqual(detectDegradedProbeLog(`\u001b[31m${METADATA_ERROR}\u001b[0m\n${METADATA_ERROR}`), [METADATA_ERROR], 'cleaned and distinct');
    for (const log of [null, '', 'running cargo metadata\nerror: no spec found']) assert.deepEqual(detectDegradedProbeLog(log), []);
  });

  it('confinedExtract flags a run that exits 0 with a cargo metadata error, and only that run', (t) => {
    if (!confined) return t.skip('needs macOS arm64 with a working sandbox-exec');
    for (const log of [METADATA_ERROR, null]) {
      const result = probeRun({ log, version: '0.20.0' }).direct({ allowUnverified: false });
      assert.equal(result.ok, true, result.error);
      assert.equal(result.degraded, log !== null);
      assert.deepEqual(result.degradedReasons, log ? [log] : []);
    }
  });

  it('takes a success, a zero status and a plain mention of the flag for no failure', () => {
    const { detectDegradedProbeLog } = inventory;
    for (const line of ['cargo metadata exited with status 0', 'cargo metadata succeeded without error', 'cargo metadata finished: 0 errors',
      'running cargo metadata --lockfile-path /w/Cargo.lock', 'rust-analyzer: exit code 0']) {
      assert.deepEqual(detectDegradedProbeLog(line), [], line);
    }
  });

  it('finds a non-zero returned status and an unsuccessful exit, in a text and in a file', () => {
    const file = path.join(temporaryDirectory(), 'probe.log');
    const both = (line) => {
      fs.writeFileSync(file, `start\n${line}\nend\n`);
      return [inventory.detectDegradedProbeLog(`start\n${line}\nend`), inventory.detectDegradedProbeFiles([file])];
    };
    for (const line of ['cargo metadata did not exit successfully', "process didn't exit successfully: `cargo metadata`", 'cargo metadata returned status 1',
      'cargo metadata returned code 101', 'cargo metadata returned exit code 2', 'cargo metadata returned status code 10', 'rust-analyzer returned status 1']) {
      assert.deepEqual(both(line), [[line], [line]], line);
    }
    for (const line of ['cargo metadata returned status 0', 'cargo metadata returned exit code 0', 'cargo metadata returned status code 0',
      'cargo metadata exited with status 0', 'cargo metadata succeeded without error', 'cargo metadata returned 12 packages']) {
      assert.deepEqual(both(line), [[], []], line);
    }
  });

  it('finds an error after character 300 of a line, and cuts only the excerpt', () => {
    const line = `cargo metadata ${'--feature x '.repeat(60)}exited with status 101`;
    const [reason, ...others] = inventory.detectDegradedProbeLog(`fine\n${line}`);
    assert.deepEqual(others, []);
    assert.ok(reason.endsWith('exited with status 101') && reason.length <= 300, reason);
  });

  it('keeps more than 32 MiB of log, scans all of it, and separates stdout from stderr', (t) => {
    if (!confined) return t.skip('needs macOS arm64 with a working sandbox-exec');
    const flood = 'yes "indexing one more file" | head -c 20000000; echo';
    const result = probeRun({ more: [flood, `echo "${METADATA_ERROR}"`, flood, 'printf "last stdout"', 'printf "first stderr" >&2'] }).direct();
    assert.equal(result.ok, true, result.error);
    assert.deepEqual(result.degradedReasons, [METADATA_ERROR], 'an error in the middle of the log counts');
    assert.match(result.log, /last stdout\n(?:.*\n)*?first stderr/);
  });

  it('joins the subject and the failure of one line of any length, and of one line only', () => {
    const directory = temporaryDirectory();
    const reasons = (...texts) => inventory.detectDegradedProbeFiles(texts.map((text, index) => {
      const file = path.join(directory, `${index}.log`);
      fs.writeFileSync(file, text);
      return file;
    }));
    const MIB = 1024 * 1024;
    const filler = (length) => 'x '.repeat(length / 2);
    for (const [label, text] of Object.entries({
      'subject first': `cargo metadata ${filler(3 * MIB)}failed\n`,
      'failure first': `failed ${filler(3 * MIB)}cargo metadata\n`,
      'subject in a middle window': `${filler(2.5 * MIB)}cargo metadata ${filler(2.5 * MIB)}failed`,
      'code index': `rust-analyzer ${filler(3 * MIB)}panicked\n`,
    })) {
      const found = reasons(`fine\n${text}`);
      assert.equal(found.length, 1, label);
      assert.ok(found[0].length <= 300, label);
    }
    assert.match(reasons(`cargo metadata ${filler(3 * MIB)}failed\n`)[0], /failed$/, 'the excerpt shows the failure');
    assert.deepEqual(reasons(`cargo metadata ${filler(3 * MIB)}fine\nfailed\n`), [], 'the subject ends with its line');
    assert.deepEqual(reasons(`cargo metadata ${filler(3 * MIB)}`, 'failed\n'), [], 'and with its file');
    // Wherever a window ends, half of a harmless text is no failure, and a failure is seen.
    for (let shift = 0; shift < 24; shift += 1) {
      const at = (start, text) => `cargo metadata ${'x'.repeat(start - 15 - 12 + shift)} ${text} ${filler(MIB)}`;
      // The first cut is after two chunks. The text is put at that cut and at both ends of the shared part.
      for (const start of [2 * MIB, 2 * MIB - 4096, 2 * MIB - 8192]) {
        assert.deepEqual(reasons(at(start, '0 errors')), [], `${start}+${shift}`);
        assert.equal(reasons(at(start, 'failed')).length, 1, `${start}+${shift}`);
      }
    }
  });

  it('flags a run whose log has one line of 3 MB that starts with the subject and ends with the failure', (t) => {
    if (!confined) return t.skip('needs macOS arm64 with a working sandbox-exec');
    const long = (end) => [`{ printf 'cargo metadata '; yes 'x' | head -c 3000000 | tr '\\n' ' '; echo '${end}'; } >&2`];
    const bad = probeRun({ more: long('failed') }).direct();
    assert.equal(bad.ok, true, bad.error);
    assert.deepEqual([bad.degraded, bad.degradedReasons.length], [true, 1]);
    assert.match(bad.degradedReasons[0], /failed$/);
    const good = probeRun({ more: long('0 failed') }).direct();
    assert.deepEqual([good.ok, good.degraded], [true, false], good.error);
  });

  it('prints the JSON result on a line of its own after a log without a final newline', (t) => {
    if (!confined) return t.skip('needs macOS arm64 with a working sandbox-exec');
    const result = probeRun({ more: ['printf "last stdout"', 'printf "first stderr" >&2'] }).run('--unverified');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trimEnd().split('\n').length, 1);
    assert.equal(JSON.parse(result.stdout).schema, 'fvs/probe-run');
    assert.ok(result.stderr.split('\n').includes('last stdout') && result.stderr.split('\n').includes('first stderr'));
  });
});

describe('the confined run on macOS', () => {
  const macOnly = (t) => (confined ? false : (t.skip('needs macOS arm64 with a working sandbox-exec'), true));

  it('publishes from private staging, opens nothing beside the output, and removes the staging', (t) => {
    if (macOnly(t)) return;
    const fixture = probeRun();
    const result = fixture.direct();
    assert.equal(result.ok, true, result.error);
    assert.deepEqual(fs.readdirSync(fixture.out), ['extract.json'], 'the probe could not write beside the output, and nothing is left there');
    assert.equal(result.outputSha256, crypto.createHash('sha256').update(fs.readFileSync(fixture.output)).digest('hex'));
    const staged = path.dirname(fs.readFileSync(fixture.invoked, 'utf8').trim());
    assert.ok(!staged.startsWith(fixture.out) && !staged.startsWith(fixture.project) && !fs.existsSync(staged), staged);
  });

  it('refuses an existing output, a link, a folder and a path in the project before the probe starts', (t) => {
    if (macOnly(t)) return;
    const fixture = probeRun();
    const at = (name) => path.join(fixture.out, name);
    fs.writeFileSync(at('file.json'), 'keep me');
    fs.symlinkSync(at('nowhere'), at('dangling.json'));
    fs.symlinkSync(at('file.json'), at('link.json'));
    fs.mkdirSync(at('folder.json'));
    const before = fs.readdirSync(fixture.out);
    for (const name of before) assert.match(fixture.direct({ output: at(name) }).error, /output already exists; left unchanged/, name);
    assert.match(fixture.direct({ output: path.join(fixture.project, 'extract.json') }).error, /outside the project/);
    assert.match(fixture.direct({ output: path.join(path.dirname(fixture.probe), 'extract.json') }).error, /protected tool directory/);
    assert.equal(fs.readFileSync(at('file.json'), 'utf8'), 'keep me');
    assert.deepEqual(fs.readdirSync(fixture.out), before);
    assert.ok(!fs.existsSync(fixture.invoked));
  });

  // These refusals come before the sandbox starts, so they need macOS and no working sandbox.
  const darwinOnly = { skip: process.platform !== 'darwin' && 'needs macOS' };

  it('refuses another spelling of the project or of a tool folder as the destination', darwinOnly, (t) => {
    const fixture = probeRun();
    const upper = (file) => path.join(path.dirname(file), path.basename(file).toUpperCase());
    if (!fs.existsSync(upper(fixture.project))) return t.skip('needs a file system that ignores letter case');
    const tools = path.dirname(fixture.probe);
    const project = /outside the project/;
    const tool = /protected tool directory/;
    const cases = [[path.join(upper(fixture.project), 'extract.json'), project], [path.join(upper(tools), 'extract.json'), tool],
      [path.join(upper(path.join(fixture.project, 'crate')), 'extract.json'), project]];
    // The same folders through the data volume, which no realpath call turns into the usual path.
    const volume = (file) => path.join('/System/Volumes/Data', file);
    if (fs.existsSync(volume(fixture.project))) cases.push([path.join(volume(fixture.project), 'extract.json'), project], [path.join(volume(tools), 'extract.json'), tool]);
    const link = path.join(fixture.out, 'link');
    fs.symlinkSync(upper(fixture.project), link);
    cases.push([path.join(link, 'extract.json'), project]);
    for (const [output, message] of cases) {
      const result = fixture.direct({ output });
      assert.equal(result.ok, false, output);
      assert.match(result.error, message, output);
      assert.ok(!fs.existsSync(output), output);
    }
    assert.match(fixture.direct({ projectRoot: upper(fixture.project), output: path.join(fixture.project, 'extract.json') }).error, project, 'the root can be the odd one');
    assert.ok(!fs.existsSync(fixture.invoked));
    assert.equal(inventory.within(fixture.project, fixture.out), false, 'a sibling stays outside');
    assert.equal(inventory.within(fixture.project, `${fixture.project}-2`), false);
  });

  it('refuses a crate or a build folder that is a link out of the project, before the probe starts', darwinOnly, () => {
    const outside = temporaryDirectory();
    fs.writeFileSync(path.join(outside, 'Cargo.toml'), '[package]\nname = "my_crate"\n');
    const swap = (file, target) => {
      fs.rmSync(file, { recursive: true, force: true });
      fs.symlinkSync(target, file);
    };
    const linked = probeRun();
    swap(path.join(linked.project, 'crate'), outside);
    assert.match(linked.direct().error, /crate\.dir escapes the project root/);
    assert.ok(inventory.readProvenance(linked.project).problems.some((problem) => /crate\.dir escapes the project root/.test(problem)), 'resolve refuses it too');
    assert.equal(linked.run('--unverified').status, 3);
    assert.ok(!fs.existsSync(linked.invoked) && !fs.existsSync(linked.output));

    for (const name of ['.lake', '.verilib', 'target', 'targetAbC123', 'crate/target', 'crate/data', 'crate/index.scip']) {
      for (const target of [outside, path.join(outside, 'not-made')]) {
        const fixture = probeRun();
        swap(path.join(fixture.project, name), target);
        assert.match(fixture.direct().error, /build path is a link that leaves the project root/, `${name} -> ${target}`);
        assert.ok(!fs.existsSync(fixture.output));
      }
    }
    assert.deepEqual(fs.readdirSync(outside), ['Cargo.toml'], 'nothing was written there');

    const inside = probeRun();
    fs.mkdirSync(path.join(inside.project, 'real'));
    fs.symlinkSync(path.join(inside.project, 'real'), path.join(inside.project, 'crate', 'target'));
    fs.symlinkSync(outside, path.join(inside.project, 'notes'));
    assert.doesNotMatch(inside.direct().error ?? '', /leaves the project|escapes/, 'other links are allowed');
  });

  it('never removes a folder that replaced the private staging', darwinOnly, () => {
    const fixture = probeRun();
    const aside = path.join(temporaryDirectory(), 'stage');
    const { openSync } = fs;
    let stage = null;
    let result;
    // The stage is swapped at its first use, and that use fails: the run then goes to its last cleanup.
    fs.openSync = (file, ...rest) => {
      if (stage !== null || path.basename(String(file)) !== 'stdout.log') return openSync(file, ...rest);
      stage = track(path.dirname(file));
      fs.renameSync(stage, aside);
      fs.mkdirSync(stage);
      fs.writeFileSync(path.join(stage, 'keep.txt'), 'keep me');
      throw new Error('swapped');
    };
    try {
      result = fixture.direct();
    } finally {
      fs.openSync = openSync;
    }
    assert.deepEqual([result.ok, result.error, result.retainedStage], [false, 'swapped', stage]);
    assert.equal(fs.readFileSync(path.join(stage, 'keep.txt'), 'utf8'), 'keep me');
  });

  // Puts another folder, with one file in it, in the place of this one.
  const replaceFolder = (folder) => {
    fs.renameSync(folder, path.join(temporaryDirectory(), 'aside'));
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'keep.txt'), 'keep me');
  };
  const denied = () => Object.assign(new Error('injected denial'), { code: 'EACCES' });

  it('checks the identity of a staging folder again before the repair and before the second removal', async () => {
    const { removeStage } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'fvs-probe-linux.mjs')).href);
    const { rmSync, chmodSync, readdirSync } = fs;
    for (const swapAt of ['first removal', 'repair', null]) {
      const stage = temporaryDirectory();
      const inner = path.join(stage, 'inner');
      fs.mkdirSync(inner);
      const identity = fs.lstatSync(stage);
      const repaired = [];
      let removals = 0;
      let error = null;
      fs.rmSync = (file, options) => {
        removals += 1;
        if (removals > 1) return rmSync(file, options);
        if (swapAt === 'first removal') replaceFolder(stage);
        throw denied();
      };
      fs.chmodSync = (file, mode) => {
        repaired.push(file);
        chmodSync(file, mode);
      };
      // The last step of the repair, so only the check before the second removal can see this swap.
      fs.readdirSync = (file, ...rest) => {
        const entries = readdirSync(file, ...rest);
        if (swapAt === 'repair' && file === inner) replaceFolder(stage);
        return entries;
      };
      try {
        removeStage(stage, identity);
      } catch (caught) {
        error = caught;
      } finally {
        Object.assign(fs, { rmSync, chmodSync, readdirSync });
      }
      if (swapAt === null) {
        assert.deepEqual([error, fs.existsSync(stage)], [null, false], 'the folder itself is still repaired and removed');
        continue;
      }
      assert.equal(error?.code, 'ESTALE', swapAt);
      assert.equal(removals, 1, swapAt);
      assert.deepEqual(repaired, swapAt === 'repair' ? [stage, inner] : [], swapAt);
      assert.equal(fs.readFileSync(path.join(stage, 'keep.txt'), 'utf8'), 'keep me', swapAt);
    }
  });

  it('never removes a folder that replaced the publication folder', (t) => {
    if (macOnly(t)) return;
    const { rmSync } = fs;
    const fixture = probeRun();
    let publication = null;
    let result;
    fs.rmSync = (file, options) => {
      if (publication !== null || !path.basename(String(file)).startsWith('.fvs-probe-output-')) return rmSync(file, options);
      publication = file;
      replaceFolder(file);
      throw denied();
    };
    try {
      result = fixture.direct();
    } finally {
      fs.rmSync = rmSync;
    }
    assert.deepEqual([result.ok, result.retainedStage], [false, publication]);
    assert.match(result.error, /directory was replaced/);
    assert.equal(fs.readFileSync(path.join(publication, 'keep.txt'), 'utf8'), 'keep me');
  });

  it('closes each log file, also when the second cannot be opened or the first fails to close', darwinOnly, () => {
    const { openSync, closeSync } = fs;
    for (const failing of ['open', 'close']) {
      const fixture = probeRun();
      const opened = {};
      const closed = [];
      let result;
      fs.openSync = (file, ...rest) => {
        const name = path.basename(String(file));
        if (failing === 'open' && name === 'stderr.log') throw Object.assign(new Error('injected EMFILE'), { code: 'EMFILE' });
        const fd = openSync(file, ...rest);
        // The log files are opened a second time to be read, so only the first descriptor counts.
        if (['stdout.log', 'stderr.log'].includes(name)) opened[name] ??= fd;
        return fd;
      };
      fs.closeSync = (fd) => {
        closeSync(fd);
        closed.push(fd);
        if (failing === 'close' && closed.length === 1) throw new Error('injected close failure');
      };
      try {
        result = fixture.direct();
      } finally {
        Object.assign(fs, { openSync, closeSync });
      }
      assert.equal(result.ok, false, failing);
      assert.match(result.error, failing === 'open' ? /injected EMFILE/ : /injected close failure/);
      const expected = failing === 'open' ? [opened['stdout.log']] : [opened['stdout.log'], opened['stderr.log']];
      assert.ok(expected.every((fd) => Number.isInteger(fd) && closed.includes(fd)), `${failing}: ${closed}`);
    }
  });

  it('gives no write access to a sibling whose name differs only by letter case', () => {
    const directory = temporaryDirectory();
    const project = path.join(directory, 'project');
    const crate = path.join(project, 'crate');
    const link = path.join(project, 'linked');
    const sibling = path.join(directory, 'Project');
    // The real folder behind the simulated case-sensitive sibling, with its own device and inode.
    const other = path.join(directory, 'other');
    for (const folder of [crate, path.join(other, 'crate')]) fs.mkdirSync(folder, { recursive: true });
    fs.symlinkSync(path.join(other, 'crate'), link);
    fs.writeFileSync(path.join(project, 'aeneas-config.yml'), 'crate:\n  dir: "linked"\n');
    const { statSync, realpathSync } = fs;
    const { native } = realpathSync;
    const policy = (rustProject) => inventory.extractionPolicy({ projectRoot: project, rustProject, outputDir: path.join(directory, 'out'), privateTmp: path.join(directory, 'tmp'), protect: [] });
    const moved = (file, from, to) => (file === from || String(file).startsWith(`${from}/`) ? to + String(file).slice(from.length) : file);
    fs.statSync = (file, options) => statSync(moved(file, sibling, other), options);
    realpathSync.native = (file, options) => moved(native(file, options), other, sibling);
    try {
      assert.equal(fs.realpathSync.native(link), path.join(sibling, 'crate'));
      assert.throws(() => policy(link), /crate\.dir escapes the project root/);
      assert.ok(inventory.readProvenance(project).problems.some((problem) => /crate\.dir escapes the project root/.test(problem)));
      fs.symlinkSync(path.join(other, 'crate'), path.join(crate, 'target'));
      assert.throws(() => policy(crate), /build path is a link that leaves the project root/);
      fs.unlinkSync(path.join(crate, 'target'));
      assert.match(policy(crate), /crate\/data/, 'the real crate keeps its access');
      if (process.platform === 'darwin') assert.equal(inventory.within(project, sibling), true, 'a refusal still ignores letter case');
      // The text alone is not enough either: here the root is another folder than the ancestor with its name.
      let first = true;
      fs.statSync = (file, options) => {
        const at = first ? other : file;
        first = false;
        return statSync(at, options);
      };
      assert.equal(inventory.withinForWrite(project, crate), false);
    } finally {
      fs.statSync = statSync;
      realpathSync.native = native;
    }
  });

  it('publishes nothing for a failed probe, an empty or malformed graph, a link, or an output made meanwhile', (t) => {
    if (macOnly(t)) return;
    const empty = envelope({ 'probe:Crate.proved': lean() }, '0.22.1');
    for (const [options, message] of [
      [{ more: ['exit 7'] }, /exited with 7/],
      [{ data: empty }, /inventory is empty/],
      [{ more: ['echo "{" > "$out"'] }, /JSON/],
      [{ more: [': > "$out"'] }, /JSON/],
      [{ more: ['rm "$out"'] }, /wrote no extract/],
      [{ more: ['mv "$out" "$out.real"; ln -s "$out.real" "$out"'] }, /independent regular file/],
      [{ more: ['ln "$out" "$out.second"'] }, /independent regular file/],
    ]) {
      const fixture = probeRun(options);
      const result = fixture.direct();
      assert.equal(result.ok, false, String(message));
      assert.match(result.error, message);
      assert.deepEqual(fs.readdirSync(fixture.out), [], String(message));
    }
  });

  it('labels a direct run unverified, whatever the caller passes for the resolution', (t) => {
    if (macOnly(t)) return;
    for (const resolution of [undefined, { status: 'verified' }]) {
      const fixture = probeRun({ version: '0.20.0' });
      const claimed = resolution && { ...resolution, provenance: { projectRoot: fixture.project }, probe: { path: fixture.probe } };
      const result = fixture.direct({ allowUnverified: false, resolution: claimed });
      assert.equal(result.ok, true, result.error);
      assert.deepEqual([result.verificationMode, result.unverified], ['unverified', true]);
    }
  });
});

describe('the opt-in --unverified run', () => {
  it('refuses the untested Lean v4.35.0 without the flag, and never starts the probe', () => {
    const fixture = probeRun();
    const refused = fixture.run();
    assert.equal(refused.status, 3, refused.stderr);
    assert.match(refused.stderr, /refusing verified extraction/);
    assert.ok(!fs.existsSync(fixture.invoked) && !fs.existsSync(fixture.output));
  });

  it('runs confined with the flag, is stamped unverified, and checks the log of an inherited run', (t) => {
    if (!confined) return t.skip('needs macOS arm64 with a working sandbox-exec');
    const fixture = probeRun({ log: METADATA_ERROR });
    const result = fixture.run('--unverified'); // the command always runs the probe with stdio "inherit"
    assert.equal(result.status, 0, result.stderr);
    const summary = lastLine(result);
    assert.deepEqual([summary.verificationMode, summary.unverified, summary.tuple], ['unverified', true, null]);
    assert.equal(summary.probe.version, 'probe-aeneas 0.22.1');
    assert.equal(summary.helpers['probe-lean'].version, '0.25.0');
    assert.deepEqual([summary.degraded, summary.degradedReasons], [true, [METADATA_ERROR]]);
    assert.match(result.stderr, /UNVERIFIED probe run/);
    assert.match(result.stderr, /WARNING: DEGRADED RUST CALL GRAPH/);
    assert.ok(result.stderr.split('\n').includes(METADATA_ERROR), 'the probe log is still echoed');
    assert.doesNotMatch(result.stdout, /"verified"/);

    assert.ok(fs.existsSync(fixture.invoked));
    assert.ok(!fs.existsSync(path.join(fixture.project, 'forbidden.txt')), 'the sandbox stays');
    assert.ok(!fs.existsSync(path.join(fixture.home, '.cargo', 'bin', 'injected')), 'tool homes stay protected');
    assert.equal(node(INVENTORY, [fixture.output, '--format', 'count']).stdout.trim(), '5');
  });

  it('still refuses output that is not Schema 3.0, and a probe older than the minimum', (t) => {
    if (!confined) return t.skip('needs macOS arm64 with a working sandbox-exec');
    const wrong = probeRun({ data: { ...envelope(extractData(), '0.22.1'), 'schema-version': '2.0' } });
    const invalid = wrong.run('--unverified');
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /no output was accepted: schema-version must be 3\.0/);
    assert.ok(!fs.existsSync(wrong.output));

    const old = probeRun({ version: '0.18.0' });
    assert.equal(old.run('--allow-unverified').status, 3);
    assert.ok(!fs.existsSync(old.invoked));
  });

  it('reads charon.cargo_args without making it a provenance problem', () => {
    const provenance = inventory.readProvenance(probeRun().project);
    assert.deepEqual(provenance.charonCargoArgs, ['--features', 'a,b']);
    assert.deepEqual(provenance.problems, []);
  });
});

describe('fvs-auto.mjs record-probe and the profile flags', () => {
  const CHOICES = { source: { revision: 'HEAD', configuration: 'fixture' }, scope: 'one selected fixture', limits: { workers: 3 } };
  const LEGACY = { ...CHOICES, limits: { nodeHours: 2, workers: 3, wallClockHours: 40 } };
  const stateFile = (root) => path.join(root, '.formalising', 'auto-fv', 'state.json');
  const stateOf = (root) => JSON.parse(fs.readFileSync(stateFile(root), 'utf8'));

  // Only the stub tools of the profile fixtures are on PATH, without the ones named in absent.
  function withStubs(absent, fn) {
    const all = path.join(PROFILE_FIXTURES, 'bin');
    // The profile records tool paths, so an unchanged rerun needs the same folder.
    const bin = absent.length === 0 ? all : temporaryDirectory();
    if (bin !== all) {
      for (const name of fs.readdirSync(all)) if (!absent.includes(name)) fs.symlinkSync(path.join(all, name), path.join(bin, name));
    }
    const values = { HOME: path.join(PROFILE_FIXTURES, 'home'), PATH: `${bin}:/usr/bin:/bin`, FVS_TOOLS_HOME: path.join(PROFILE_FIXTURES, 'no-fvs-tools') };
    const saved = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
    Object.assign(process.env, values);
    try {
      return fn();
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  function project() {
    const root = temporaryDirectory();
    fs.cpSync(path.join(__dirname, 'fixtures', 'extract-patches', 'crate'), root, { recursive: true });
    fs.cpSync(path.join(PROFILE_FIXTURES, 'fresh'), root, { recursive: true });
    for (const args of [['init', '-q'], ['add', '-A'],
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture']]) {
      assert.equal(spawnSync('git', ['-C', root, ...args]).status, 0);
    }
    return root;
  }

  const init = (root, choices = CHOICES, { absent = [], ...options } = {}) =>
    withStubs(absent, () => auto.initState({ projectRoot: root, choices, platform: 'aarch64-apple-darwin', ...options }));

  function recordAgreement(root) {
    const { schemaVersion, choicesGeneration = 0, choices } = stateOf(root);
    const agreement = {
      schema: 'fvs/auto-agreement', schemaVersion, mode: 'nonpublic-intent',
      payload: { choicesGeneration, choices, contextVersion: 1, boundaries: [], conventions: [], layout: 'single-crate', claims: ['fixture only'],
        trust: ['kernel'], acceptance: ['independent checker'], ownerReserved: ['final PR'], execution: null, draftPr: null },
      ownerEvidence: { reference: 'fixture:owner', response: 'fixture agreement' },
    };
    agreement.approvedPayloadSha256 = auto.agreementPayloadSha256(agreement);
    fs.writeFileSync(path.join(root, '.formalising', 'auto-fv', 'ROADMAP.md'),
      `# Fixture\n\n## Decisions\n\`\`\`fvs-auto-agreement\n${JSON.stringify(agreement)}\n\`\`\`\n`);
    auto.recordAgreement({ projectRoot: root, agreement });
  }

  it('records the answer from the command line and leaves the generation and the agreement alone', () => {
    const root = project();
    init(root);
    recordAgreement(root);
    const before = stateOf(root);
    const skipped = node(AUTO, ['record-probe', '--project-root', root, '--mode', 'skipped', '--reason', 'no tested tuple']);
    assert.equal(skipped.status, 0, skipped.stderr + skipped.stdout);
    const { recordedAt, ...answer } = stateOf(root).probe;
    assert.deepEqual(answer, { mode: 'skipped', reason: 'no tested tuple', allowUnverified: false });
    assert.ok(recordedAt);

    const bytes = fs.readFileSync(stateFile(root));
    assert.equal(auto.recordProbe({ projectRoot: root, mode: 'skipped', reason: 'no tested tuple' }).code, 'unchanged');
    assert.deepEqual(fs.readFileSync(stateFile(root)), bytes);

    assert.equal(node(AUTO, ['record-probe', '--project-root', root, '--mode', 'enabled', '--allow-unverified']).status, 0);
    const { probe, ...rest } = stateOf(root);
    assert.deepEqual([probe.mode, probe.reason, probe.allowUnverified], ['enabled', null, true]);
    assert.deepEqual(rest, before, 'nothing but the probe record changed');
    assert.equal(auto.readState({ projectRoot: root, requireAgreement: true }).agreement.status, 'stored-context-current');
  });

  it('survives an unchanged rerun, a profile refresh and a confirmed choice change', () => {
    const root = project();
    init(root);
    auto.recordProbe({ projectRoot: root, mode: 'enabled', allowUnverified: true });
    const { probe } = stateOf(root);
    assert.equal(init(root).code, 'unchanged');
    assert.equal(init(root, CHOICES, { absent: ['probe-aeneas'] }).code, 'profile-refreshed');
    assert.deepEqual(stateOf(root).probe, probe);
    assert.equal(init(root, { ...CHOICES, scope: 'another scope' }, { confirmOverwrite: true }).code, 'updated');
    assert.equal(stateOf(root).choices.scope, 'another scope');
    assert.deepEqual(stateOf(root).probe, probe);
  });

  it('keeps v1 and v2 states without a probe record valid, and takes a record in both', () => {
    for (const [choices, version] of [[LEGACY, 1], [CHOICES, 2]]) {
      const root = project();
      init(root, choices);
      assert.equal(stateOf(root).schemaVersion, version);
      assert.ok(!('probe' in stateOf(root)));
      assert.equal(auto.readState({ projectRoot: root }).code, 'ok');
      auto.recordProbe({ projectRoot: root, mode: 'skipped' });
      assert.equal(auto.readState({ projectRoot: root }).state.probe.mode, 'skipped');
      assert.equal(stateOf(root).schemaVersion, version);
    }
  });

  it('refuses a malformed answer and a project without a state, and writes nothing', () => {
    const root = project();
    assert.throws(() => auto.recordProbe({ projectRoot: root, mode: 'skipped' }), auto.Refusal);
    init(root);
    const before = fs.readFileSync(stateFile(root));
    for (const answer of [{ mode: 'later' }, { mode: 'skipped', allowUnverified: true }, { mode: 'deferred', allowUnverified: true }, { mode: 'skipped', reason: 'two\nlines' }]) {
      assert.throws(() => auto.recordProbe({ projectRoot: root, ...answer }), (error) => error.code === 'invalid-input');
    }
    assert.deepEqual(fs.readFileSync(stateFile(root)), before);
  });

  it('the profile says when auto-init may offer an unverified run, and when only the host can', () => {
    const extracted = path.join(temporaryDirectory(), 'pilot');
    fs.cpSync(path.join(PROFILE_FIXTURES, 'pilot'), extracted, { recursive: true });
    fs.writeFileSync(path.join(extracted, 'aeneas-config.yml'), 'aeneas:\n  commit: "0855ce1b"\n');
    writeJson(extracted, 'translation.json', { aeneas_version: '0855ce1b', charon_version: '0.1.274' });
    const flags = (root, { absent = [], readOnly } = {}) => withStubs(absent, () => {
      const result = auto.profile({ projectRoot: root, platform: 'aarch64-apple-darwin', ...(readOnly ? { readOnly } : {}) });
      const { confinementUnavailable, unverifiedModeAvailable } = result.items.find((entry) => entry.id === 'probe').evidence;
      return { confinementUnavailable, unverifiedModeAvailable };
    });
    const refused = () => ({ ok: false, stdout: '', output: '', confinementError: 'sandbox refused to start' });
    assert.deepEqual(flags(extracted, { readOnly: refused }), { confinementUnavailable: true, unverifiedModeAvailable: false });
    const works = withStubs([], () => inventory.readOnlyRun('/bin/sh', ['-c', 'exit 0'], extracted, { projectRoot: extracted }).ok);
    assert.deepEqual(flags(extracted), { confinementUnavailable: !works, unverifiedModeAvailable: works });
    assert.equal(flags(extracted, { absent: ['probe-aeneas'] }).unverifiedModeAvailable, false, 'nothing to run');
    assert.equal(flags(path.join(PROFILE_FIXTURES, 'fresh')).unverifiedModeAvailable, false, 'nothing extracted yet');
  });

  it('keeps a deferred answer until the extraction gives the tuple, then takes the settled one', () => {
    const root = project();
    init(root);
    const deferred = node(AUTO, ['record-probe', '--project-root', root, '--mode', 'deferred', '--reason', 'nothing extracted yet']);
    assert.equal(deferred.status, 0, deferred.stderr + deferred.stdout);
    assert.equal(init(root).code, 'unchanged');
    assert.deepEqual([stateOf(root).probe.mode, stateOf(root).probe.allowUnverified], ['deferred', false]);
    auto.recordProbe({ projectRoot: root, mode: 'enabled', allowUnverified: true });
    assert.deepEqual([stateOf(root).probe.mode, stateOf(root).probe.allowUnverified], ['enabled', true]);
  });

  it('the profile looks at the executable a run would use, and refuses one older than the minimum', (t) => {
    if (!confined) return t.skip('needs macOS arm64 with a working sandbox-exec');
    const platform = 'aarch64-apple-darwin';
    const root = path.join(temporaryDirectory(), 'pilot');
    fs.cpSync(path.join(PROFILE_FIXTURES, 'pilot'), root, { recursive: true });
    fs.writeFileSync(path.join(root, 'aeneas-config.yml'), 'aeneas:\n  commit: "0855ce1b"\n');
    writeJson(root, 'translation.json', { aeneas_version: '0855ce1b', charon_version: '0.1.274' });
    const look = (onPath, managed) => withStubs(['probe-aeneas'], () => {
      const home = temporaryDirectory();
      process.env.FVS_TOOLS_HOME = home;
      const paths = { path: path.join(home, 'path-bin', 'probe-aeneas'), managed: inventory.managedProbePath(undefined, platform) };
      if (onPath) executable(paths.path, `echo "probe-aeneas ${onPath}"`);
      if (managed) executable(paths.managed, `echo "probe-aeneas ${managed}"`);
      process.env.PATH = `${path.dirname(paths.path)}:${process.env.PATH}`;
      const result = auto.profile({ projectRoot: root, platform });
      const { status, path: found, reason } = result.probes.find((entry) => entry.id === 'probe-aeneas');
      assert.equal(found, inventory.candidateProbe(null, platform, true).path);
      return { status, reason, from: Object.keys(paths).find((key) => paths[key] === found),
        available: result.items.find((entry) => entry.id === 'probe').evidence.unverifiedModeAvailable };
    });
    assert.deepEqual(look('0.22.1', '0.20.0'), { status: 'present-unqualified', reason: undefined, from: 'path', available: true });
    assert.deepEqual(look(null, '0.20.0'), { status: 'present-unqualified', reason: undefined, from: 'managed', available: true });
    assert.equal(look('0.19.0', null).available, true, 'the minimum itself');
    const old = look('0.18.9', '0.20.0');
    assert.deepEqual([old.status, old.from, old.available], ['unverified-blocked', 'path', false]);
    assert.match(old.reason, /needs probe-aeneas 0\.19\.0 or newer/);
    assert.equal(look('0.19.0-rc.1', null).available, false, 'a pre-release of the minimum');

    // Every helper path that the run would refuse takes the offer away.
    const names = ['FVS_SCIP_PATH', 'FVS_PROBE_RUST_PATH', 'FVS_PROBE_LEAN_PATH', 'FVS_PROBE_LEAN_LIBRARY_PATH'];
    const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    try {
      for (const name of names) delete process.env[name];
      for (const name of names) {
        for (const value of [path.join(root, 'absent'), 'relative/tool']) {
          process.env[name] = value;
          assert.equal(look('0.22.1', null).available, false, `${name}=${value}`);
          assert.equal(withStubs([], () => inventory.resolveProbe({ projectRoot: root, platform, allowUnverified: true })).status, 'not-checked', name);
        }
        delete process.env[name];
      }
      process.env.FVS_SCIP_PATH = path.join(PROFILE_FIXTURES, 'bin', 'scip');
      assert.equal(look('0.22.1', null).available, true, 'a usable override changes nothing');
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it('the profile reports no confinement on an unsupported host, with every probe absent', () => {
    const root = path.join(PROFILE_FIXTURES, 'fresh');
    const every = ['probe-aeneas', 'probe-rust', 'scip', 'rust-analyzer'];
    for (const [platform, host] of [['aarch64-unknown-linux-gnu', { platform: 'linux', arch: 'arm64' }], ['x86_64-pc-windows-msvc', { platform: 'win32', arch: 'x64' }]]) {
      const result = withStubs(every, () => auto.profile({ projectRoot: root, platform, host }));
      const { confinementUnavailable, unverifiedModeAvailable } = result.items.find((entry) => entry.id === 'probe').evidence;
      assert.deepEqual([confinementUnavailable, unverifiedModeAvailable], [true, false], platform);
    }
  });

  it('stops no stage, whatever the probe and the answer are', () => {
    const root = project();
    assert.equal(init(root, CHOICES, { absent: ['probe-aeneas', 'probe-rust', 'scip', 'rust-analyzer'] }).code, 'created');
    const view = () => {
      const { phase, nextAction, readiness } = auto.readState({ projectRoot: root });
      return { phase, nextAction, readiness };
    };
    const expected = view();
    assert.equal(expected.phase, 'extract');
    for (const verdict of ['missing', 'incompatible', 'unsupported-platform']) {
      const state = stateOf(root);
      state.profile.items.find((entry) => entry.id === 'probe').verdict = verdict;
      fs.writeFileSync(stateFile(root), JSON.stringify(state));
      for (const mode of ['enabled', 'deferred', 'skipped']) {
        auto.recordProbe({ projectRoot: root, mode, reason: verdict });
        assert.deepEqual(view(), expected, `${verdict}, ${mode}`);
      }
    }
  });
});

// The text of one section: from its heading to the next heading of the same or a higher level.
function section(file, heading) {
  const lines = read(file).split('\n');
  const start = lines.indexOf(heading);
  assert.ok(start >= 0, `${file} has "${heading}"`);
  const level = heading.match(/^#+/)[0].length;
  let fenced = false;
  const length = lines.slice(start + 1).findIndex((line) => {
    if (/^\s*```/.test(line)) fenced = !fenced;
    return !fenced && (line.match(/^(#+) /)?.[1].length ?? 9) <= level;
  });
  return lines.slice(start, length < 0 ? undefined : start + 1 + length).join('\n');
}

describe('workflow and doc contracts of the optional probe', () => {
  it('auto-init offers three choices, defaults to a skip on a mismatch and never installs inside sbx', () => {
    const text = flat(section('fv-skills/workflows/auto-init.md', '### The optional API coverage probe'));
    assert.match(text, /1\. \*\*Let the agent install the pinned `probe-aeneas`\.\*\*.*only after an explicit yes.*2\. \*\*Install by hand\*\*.*3\. \*\*Skip `probe-aeneas`\*\*/);
    assert.match(text, /FVS never installs a helper/);
    assert.match(text, /matches no tested tuple\*\*, for example Lean `v4\.35\.0`.*The default is \*\*skip and continue\*\*/);
    assert.match(text, /labelled `unverified`, never `verified`/);
    assert.match(text, /inside a sandbox\*\* \(for example `sbx`\).*Do not try to install.*offer \*\*skip and continue\*\* as the default/);
    assert.match(text, /record-probe --project-root \. --mode skipped --reason/);
    assert.match(text, /blocks a stage/);
  });

  it('auto-init tells the four outcomes apart, settles a deferred one, and asks a resumed project once', () => {
    const file = 'fv-skills/workflows/auto-init.md';
    const text = flat(section(file, '### The optional API coverage probe'));
    for (const [outcome, record] of [['Installed and qualified', '`--mode enabled`'], ['Unqualified, and the owner opted in', '`--mode enabled --allow-unverified`'],
      ['Deferred', '`--mode deferred`'], ['Skipped', '`--mode skipped --reason "..."`']]) assert.ok(text.includes(`| ${outcome} | ${record} |`), outcome);
    assert.match(text, /Never record `enabled` without `--allow-unverified` for a tuple that the resolver did not call `verified`/);
    assert.match(text, /Before the extraction, record the answer as `deferred`/);
    assert.match(text, /not tested, as with a fresh project on Lean `v4\.35\.0`: the pinned installer cannot help.*for a tested tuple only.*explicitly approve `--unverified` runs.*Or record `skipped`/);
    assert.match(text, /asks once when there is no record, also for a project that already has an agreement/);
    const resume = flat(section(file, '## Step 2: Inspect existing state and evidence before asking anything'));
    assert.match(resume, /after the one probe question when `state\.probe` is absent/);
    const command = flat(read('commands/fvs/auto-init.md'));
    assert.match(command, /`enabled` for a qualified installation, `enabled` with `--allow-unverified`.*`deferred`.*or `skipped`/);
    assert.match(command, /A resumed project with an agreement and no `state\.probe` still gets the question once/);
    assert.match(flat(read('fv-skills/workflows/auto-extract.md')), /When `state\.probe\.mode` is `deferred`, settle it now/);
  });

  it('the spec pull request gets a table made at its own head commit, not the early one', () => {
    const file = 'fv-skills/workflows/auto-top-specs.md';
    const pipeline = flat(section(file, '## Pipeline'));
    assert.match(pipeline, /This early table is for finding them only/);
    assert.match(pipeline, /regenerate the \*\*API Coverage\*\* table against the head commit of this draft pull request before you paste it/);
    assert.match(pipeline, /Never paste the early table/);
    assert.match(flat(read('commands/fvs/auto-top-specs.md')), /regenerate the table at the head commit of the draft pull request/);
    assert.match(flat(read('fv-skills/workflows/auto-execute.md')), /run the probe again on the commit of this pull request/);
  });

  it('the pages say that both systems refuse an existing output, and pass the receipt', () => {
    const text = flat(section('fv-skills/workflows/auto-top-specs.md', '## API coverage'));
    assert.match(text, /On Linux and on macOS the run refuses a file that exists and leaves it unchanged/);
    assert.doesNotMatch(text, /replaces it/);
    assert.match(text, /--output "\$EXTRACT" > "\$RECEIPT".*--run-receipt "\$RECEIPT"/);
  });

  it('auto-setup has the steps for a newer toolchain, apart from the tested matrix', () => {
    const file = 'fv-skills/references/auto-setup.md';
    const text = section(file, '### Unverified runs on a newer toolchain');
    for (const part of ['`v4.35.0`', '| `probe-aeneas` | 0.22.1', '| `probe-lean` | 0.25.0', '| `probe-rust` | 0.11.0', '| `scip` |', '`rust-analyzer` with `rust-src`', 'nightly', '--unverified']) {
      assert.ok(text.includes(part), part);
    }
    assert.match(flat(text), /\*\*The versions below are not a tested tuple\*\*/);
    const matrix = section(file, '## Tested matrix');
    assert.doesNotMatch(matrix, /0\.22\.1|--unverified/);
    assert.ok(!matrix.includes('### Unverified runs'));
  });

  it('the extraction pages name cargo_args and defaultTargets', () => {
    for (const file of ['fv-skills/workflows/auto-extract.md', 'fv-skills/references/auto-setup.md']) {
      const text = read(file);
      assert.match(text, /charon:\n {2}cargo_args: \[/, file);
      assert.match(flat(text), /`?defaultTargets`? in `lakefile\.toml`/, file);
    }
  });

  it('both pull requests carry the API Coverage table or the one skip line', () => {
    const skip = 'API coverage probe: skipped (<reason>)';
    for (const file of ['fv-skills/workflows/auto-top-specs.md', 'fv-skills/workflows/auto-execute.md', 'fv-skills/references/auto-review-bundle.md']) {
      const text = flat(read(file));
      assert.ok(text.includes(skip), file);
      assert.match(text, /\*\*API Coverage\*\* table/, file);
      assert.match(text, /`trusted`[^.]*\*\*opaque\/assumed, not proved\*\*/, file);
    }
    const coverage = flat(section('fv-skills/workflows/auto-top-specs.md', '## API coverage'));
    assert.match(coverage, /never stops the pipeline/);
    assert.match(coverage, /only when `state\.probe\.allowUnverified` is `true`/);
    assert.match(coverage, /`--degraded-reason TEXT`/);
  });

  it('no page has an agent paste a raw reason or a raw log line', () => {
    for (const [file, command] of [['fv-skills/references/auto-review-bundle.md', /fvs-probe-inventory\.mjs skip-line --project-root DIR \[--reason-file LOG\]/],
      ['fv-skills/workflows/auto-top-specs.md', /skip-line --project-root \. --reason-file "\$LOG"/],
      ['fv-skills/workflows/auto-execute.md', /fvs-probe-inventory\.mjs" skip-line --project-root \.` prints it, with `--reason-file "\$LOG"`/]]) {
      const text = flat(read(file));
      assert.match(text, command, file);
      assert.match(text, /Never paste a recorded reason or a line of/, file);
      assert.match(text, /untrusted text/, file);
      assert.doesNotMatch(text, /or what the refused or failed run printed|or the line that `run` printed/, file);
    }
    assert.match(flat(section('fv-skills/workflows/auto-top-specs.md', '## API coverage')), /> "\$RECEIPT" 2> "\$LOG"/);
    assert.match(flat(read('commands/fvs/auto-top-specs.md')), /skip-line` writes it: never paste a reason or a log line yourself/);
  });

  it('the final report of auto-init names every probe outcome', () => {
    const line = section('fv-skills/workflows/auto-init.md', '## Step 7: Report').split('\n').find((text) => text.startsWith('API coverage:'));
    for (const outcome of ['enabled', 'enabled (unverified)', 'deferred', 'skipped (<reason>)']) assert.ok(line.match(/\{(.*)\}/)[1].split(' | ').includes(outcome), outcome);
  });

  it('the command pages say the same', () => {
    assert.match(flat(read('commands/fvs/auto-init.md')), /`probe-aeneas`\) is optional and never blocks a stage.*`fvs-auto\.mjs record-probe`/);
    const specs = flat(read('commands/fvs/auto-top-specs.md'));
    assert.match(specs, /`trusted` there means opaque\/assumed, not proved.*`API coverage probe: skipped \(<reason>\)`/);
  });

  it('the sandbox example prepares the tools on the host and offers the skip', () => {
    const text = flat(read('docs/examples/sandbox-setup-skill/SKILL.md'));
    assert.match(text, /Do not install `probe-aeneas`, `probe-lean`, `probe-rust`, `scip` or `rust-analyzer` from inside the sandbox/);
    assert.match(text, /Install the five tools on the host.*never on `\.sbx\/`.*`\$PRIMARY\/\.sbx\/handoffs\/` after the symlink check/);
    assert.match(text, /choose \*\*skip and continue\*\*/);
  });
});

describe('docs/rfcs/probe-aeneas-container.md', () => {
  const FILE = 'docs/rfcs/probe-aeneas-container.md';

  it('says before anything else that no container was built or run', () => {
    const text = flat(section(FILE, '## What was and was not done'));
    assert.match(text, /Empirical offline container execution is blocked in this environment/);
    assert.match(text, /Zero container builds and zero container runs were performed/);
    assert.match(text, /daemon is stopped.*`probe-aeneas` 0\.22\.1 is not installed.*no approved Aeneas consumer checkout on Lean `v4\.35\.0`/);
    assert.match(read(FILE).split('\n## ')[1], /^What was and was not done/);
  });

  it('answers all seven questions and names the missing measurement of each', () => {
    const questions = section(FILE, '## The seven open questions').split('\n### ').slice(1);
    assert.deepEqual(questions.map((text) => text.slice(0, 3)), ['Q1.', 'Q2.', 'Q3.', 'Q4.', 'Q5.', 'Q6.', 'Q7.']);
    const topics = [/\.olean/, /proc-macros.*cfg/s, /`:ro`.*cargo vendor/s, /linux\/arm64/, /matrix/, /without Docker-in-Docker/, /PROBE_IMAGES/];
    questions.forEach((text, index) => {
      assert.match(text, topics[index]);
      assert.match(text, /\*\*Verified/, `Q${index + 1}`);
      assert.match(text, /\*\*Analysis:\*\*/, `Q${index + 1}`);
      assert.match(text, /\*\*MISSING EMPIRICAL MEASUREMENT:\*\*/, `Q${index + 1}`);
    });
  });

  it('records the release assets, with no linux/arm64 probe-lean', () => {
    const table = section(FILE, '### Upstream release assets');
    const cells = (tool) => table.split('\n').find((line) => line.startsWith(`| \`${tool}\``)).split('|').map((cell) => cell.trim());
    for (const tool of ['Beneficial-AI-Foundation/probe-aeneas', 'Beneficial-AI-Foundation/probe-rust', 'sourcegraph/scip']) assert.match(cells(tool)[2], /^yes/, tool);
    const probeLean = cells('Beneficial-AI-Foundation/probe-lean');
    assert.match(probeLean[1], /`v0\.25\.0`/);
    assert.equal(probeLean[2], '**no**');
    assert.match(flat(read(FILE)), /Compile `probe-lean` from source for `linux\/arm64`.*Or use a `linux\/amd64` image under emulation/);
  });

  it('labels the Dockerfile as an unbuilt sketch and pins no invented digest', () => {
    const sketch = section(FILE, '## UNBUILT PROTOTYPE SKETCH — NOT TESTED');
    assert.match(sketch, /```dockerfile\n# UNBUILT PROTOTYPE SKETCH — NOT TESTED/);
    assert.doesNotMatch(read(FILE), /[0-9a-f]{40}/, 'no digest or commit is claimed');
  });

  it('builds probe-lean with the steps of its release workflow and states the real pin of the tag', () => {
    const sketch = section(FILE, '## UNBUILT PROTOTYPE SKETCH — NOT TESTED');
    const steps = ['= "leanprover/lean4:v4.28.0-rc1"', '> lean-toolchain', 'rm -rf .lake', 'tools/resolve-cli-rev.sh "$LEAN_TARGET"', '/lean4-cli/',
      'lake --keep-toolchain update Cli', 'lake build ', 'lake build tests', '.lake/build/bin/tests'];
    const found = steps.map((step) => sketch.indexOf(step));
    assert.ok(found.every((at, index) => at > (found[index - 1] ?? -1)), JSON.stringify(found));
    assert.doesNotMatch(sketch, /test "\$\(cat lean-toolchain\)" = "leanprover\/lean4:v4\.35\.0"/);
    assert.match(flat(read(FILE)), /`lean-toolchain` file on the tag `v0\.25\.0` says `leanprover\/lean4:v4\.28\.0-rc1`, not `v4\.35\.0`/);
  });

  it('mounts the checkout read-only, gives each run its own folders and never mounts the reference', () => {
    const protocol = section(FILE, '## Reproduction and native-vs-container parity protocol');
    const mounts = protocol.match(/type=bind,[^"]+/g);
    assert.deepEqual(mounts.filter((mount) => !mount.endsWith(',readonly')), ['type=bind,src=$RUN/work,dst=$PROJECT', 'type=bind,src=$RUN/out,dst=/out']);
    assert.ok(mounts.includes('type=bind,src=$TREE,dst=/src,readonly'));
    assert.ok(mounts.every((mount) => !mount.includes('$RESULTS')));
    assert.match(protocol, /RUN="\$EXPERIMENTS\/\$NAME"\n\s*mkdir "\$RUN" && mkdir "\$RUN\/work" "\$RUN\/out" && docker run/);
    const blocks = protocol.match(/```bash\n[\s\S]*?```/g);
    assert.equal(blocks.length, 6);
    for (const block of blocks) assert.match(block, /^```bash\n\s*set -euo pipefail\n/);
  });

  it('starts no container when the name of an experiment was used before, and keeps its log', { skip: process.platform === 'win32' && 'needs bash' }, () => {
    const protocol = section(FILE, '## Reproduction and native-vs-container parity protocol');
    const block = protocol.match(/```bash\n([\s\S]*?)```/g).find((text) => text.includes('docker run')).replace(/```(?:bash)?/g, '');
    const directory = temporaryDirectory();
    const at = (name) => path.join(directory, name);
    for (const name of ['experiments', 'results', 'tree']) fs.mkdirSync(at(name));
    // A stand-in for docker that only notes its call: no container is started here.
    executable(at('bin/docker'), `echo call >> "${at('calls')}"\necho "log of the run"`);
    const run = (NAME) => spawnSync('bash', ['-c', block], { encoding: 'utf8', env: {
      PATH: `${at('bin')}:/usr/bin:/bin`, HOME: directory, EXPERIMENTS: at('experiments'), RESULTS: at('results'), TREE: at('tree'), PROJECT: at('project'), IMAGE_ID: 'none', NAME,
    } });
    const calls = () => fs.readFileSync(at('calls'), 'utf8').split('\n').length - 1;
    const log = path.join(at('results'), 'first.log');
    const first = run('first');
    assert.equal(first.status, 0, first.stderr);
    assert.deepEqual([calls(), fs.readFileSync(log, 'utf8')], [1, 'log of the run\n']);
    fs.writeFileSync(log, 'the first log');
    assert.notEqual(run('first').status, 0, 'the folder exists');
    fs.rmSync(path.join(at('experiments'), 'first'), { recursive: true });
    assert.notEqual(run('first').status, 0, 'only the log exists');
    assert.deepEqual([calls(), fs.readFileSync(log, 'utf8')], [1, 'the first log']);
  });

  it('gives the installed Lean library the layout of the release archive', () => {
    const sketch = section(FILE, '## UNBUILT PROTOTYPE SKETCH — NOT TESTED');
    assert.match(sketch, /\nRUN mkdir -p \/out\/lib && cp -r \.lake\/build\/lib\/lean\/ProbeLean\* \/out\/lib\/\n/);
    assert.match(sketch, /\nCOPY --from=probe-lean-src \/out\/lib\/ \/opt\/probe-home\/\.local\/lib\/probe-lean-v4\.35\.0\/\n/);
    assert.doesNotMatch(sketch, /COPY[^\n]*\.lake\/build\/lib/, 'no lean/ level, and no COPY of a folder by wildcard');
  });

  it('has a parity protocol and the fallback of today', () => {
    const protocol = section(FILE, '## Reproduction and native-vs-container parity protocol');
    for (const step of [/--network none/, /--format count/, /Schema 3\.0 validation/, /coverage "\$RESULTS\/\$side\.json"/, /translation-name/]) assert.match(protocol, step);
    const fallback = flat(section(FILE, '## What to use today'));
    assert.match(fallback, /outside `sbx` \(#140\).*`--unverified`.*labelled `unverified`/);
    assert.match(fallback, /Clean skip.*`translation\.json`.*API coverage probe: skipped \(<reason>\)/);
  });

  it('carries no machine path, removed framework or model name (no other sweep reads docs/)', () => {
    assert.doesNotMatch(read(FILE), /\/Users\/|\/private\/tmp\/|\/home\//);
    // Built from parts: the sweeps for these words read tests/ too.
    assert.doesNotMatch(read(FILE), new RegExp('ver' + 'us', 'i'));
    const models = ['son|net', 'hai|ku', 'op|us', 'fa|ble', 'as|tra', 's|ol', 'lu|na', 'ter|ra', 'ar|gon'].map((name) => name.replace('|', ''));
    assert.doesNotMatch(read(FILE), new RegExp(`${'gp' + 't'}-[0-9]|\\b(?:${models.join('|')})\\b`, 'i'));
  });
});
