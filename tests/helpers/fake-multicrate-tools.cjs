'use strict';

// Fake Charon, Aeneas, rustc and cargo for tests of multi-crate extraction. Unlike
// fake-extraction-tools, Charon here reads `--package` and the manifests of the copy
// it runs in, and writes the LLBC the real tool writes for a workspace: the main
// crate's sources with their contents, and the sources of every crate it reaches by
// a path dependency labelled with that crate and with null contents. Behaviour is
// steered per crate by behaviour.json next to the tools:
//   { "<crate>": { charonExit, charonLog, hasErrors, errorItems, relabelForeign, alterForeign,
//                  alterMain, aeneasExit, lean } }

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ENGINE = path.resolve(__dirname, '..', '..', 'scripts', 'fvs-extract-patches.mjs');
const RELEASE = '.aeneas/releases/r1/darwin-arm64';
const BEHAVIOUR = "const b = JSON.parse(fs.readFileSync(path.join(path.dirname(process.argv[1]), 'behaviour.json'), 'utf8')); const args = process.argv.slice(2);";

function script(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `#!${process.execPath}\n'use strict';\nconst fs = require('fs'); const path = require('path');\n${body}\n`, { mode: 0o755 });
}

// Spans as real Charon writes them, kept from real output: the wrapped form of Charon 0.1.274 and the
// plain form of 0.1.193, with the file table entries they point at (contents left out).
const REAL_SPANS = {
  untagged: { Untagged: { data: { file_id: 2, beg: { line: 667, col: 4 }, end: { line: 667, col: 40 } }, generated_from_span: null } },
  flat: { data: { file_id: 0, beg: { line: 1, col: 0 }, end: { line: 3, col: 1 } }, generated_from_span: null },
};
const REAL_FILES = [
  { id: 0, name: { Local: 'rust/debug/src/lib.rs' }, crate_name: 'libsignal_debug' },
  { id: 1, name: { Local: '/rustc/library/core/src/lib.rs' }, crate_name: 'core' },
  { id: 2, name: { Local: '/rustc/library/core/src/array/mod.rs' }, crate_name: 'core' },
];

const CHARON = `const REAL_SPANS = ${JSON.stringify(REAL_SPANS)};
${BEHAVIOUR}
if (args[0] === 'version') { console.log('0.1.315 (fake)'); process.exit(0); }
const cwd = fs.realpathSync(process.cwd());
const dest = args[args.indexOf('--dest-file') + 1];
const cargoArgs = args.includes('--') ? args.slice(args.indexOf('--') + 1) : [];
const pkg = cargoArgs[cargoArgs.indexOf('--package') + 1];
const crateOf = (name) => name.replace(/-/g, '_');
const info = {};
(function walk(dir) {
  for (const name of fs.readdirSync(dir)) {
    if (name === 'target') continue;
    const file = path.join(dir, name);
    if (fs.statSync(file).isDirectory()) walk(file);
    else if (name === 'Cargo.toml') {
      const text = fs.readFileSync(file, 'utf8');
      const crate = /^name\\s*=\\s*"([^"]+)"/m.exec(text)?.[1];
      if (!crate) continue;
      const deps = [...text.matchAll(/^(\\S+)\\s*=\\s*\\{[^}]*path\\s*=\\s*"([^"]+)"/gm)].map((m) => path.resolve(path.dirname(file), m[2]));
      info[crate] = { dir: path.dirname(file), deps };
    }
  }
})(cwd);
const me = info[pkg];
const mine = b[crateOf(pkg)] ?? {};
fs.writeFileSync(path.join(path.dirname(process.argv[1]), 'seen-charon-' + crateOf(pkg) + '.json'), JSON.stringify({ args, cwd }));
const rel = (file) => path.relative(cwd, file).split(path.sep).join('/');
const sourcesOf = (dir) => fs.readdirSync(path.join(dir, 'src')).filter((name) => name.endsWith('.rs')).sort().map((name) => path.join(dir, 'src', name));
const files = [];
sourcesOf(me.dir).forEach((file) => files.push({ id: files.length, name: { Local: rel(file) }, crate_name: crateOf(pkg), contents: fs.readFileSync(file, 'utf8') + (mine.alterMain ? '// altered\\n' : '') }));
for (const dep of me.deps) {
  const owner = Object.keys(info).find((name) => info[name].dir === dep);
  sourcesOf(dep).forEach((file) => files.push({ id: files.length, name: { Local: rel(file) }, crate_name: mine.relabelForeign ?? crateOf(owner), contents: mine.alterForeign ? fs.readFileSync(file, 'utf8') + '// altered\\n' : null }));
}
files.push({ id: files.length, name: { Local: '/rustc/library/core/src/lib.rs' }, crate_name: 'core', contents: null });
const extraFirst = files.length;
for (const extra of mine.extraFiles ?? []) files.push({ id: files.length, contents: null, ...extra, name: extra.treeFile ? { Local: path.join(cwd, extra.treeFile) } : extra.name });
const decl = (name, errors) => ({ def_id: 0, item_meta: { name: [{ Ident: [crateOf(pkg), 0] }, { Ident: [name, 0] }], has_errors: errors } });
const decls = [{ ...decl('one', false), def_id: 0 }];
(mine.errorItems ?? []).forEach((name, index) => decls.push({ ...decl(name, true), def_id: index + 1 }));
for (const dep of me.deps) {
  const owner = Object.keys(info).find((name) => info[name].dir === dep);
  decls.push({ def_id: decls.length, item_meta: { name: [{ Ident: [crateOf(owner), 0] }, { Ident: ['one', 0] }], has_errors: false } });
}
decls.push({ def_id: decls.length, item_meta: { name: [{ Ident: ['core', 0] }, { Ident: ['mem', 0] }], has_errors: false } });
// An extra crate is a label, or { crate, file } to say which of the extra files (by index) its item was translated from.
(mine.extraCrates ?? []).forEach((extra) => {
  const { crate, file, form = 'untagged' } = typeof extra === 'string' ? { crate: extra } : extra;
  // The span is a copy of a real one with its file id replaced; form picks the pinned shape (untagged,
  // flat) or an invented one (unknown: another wrapper key, extra: a second key beside Untagged).
  const shaped = JSON.parse(JSON.stringify(REAL_SPANS[form === 'flat' ? 'flat' : 'untagged']));
  (shaped.Untagged ?? shaped).data.file_id = extraFirst + file;
  const span = file === undefined ? {} : { span: form === 'unknown' ? { Tagged: shaped.Untagged } : form === 'extra' ? { ...shaped, Other: 1 } : form === 'flat-extra' ? { ...JSON.parse(JSON.stringify(REAL_SPANS.flat)), other: 1, data: shaped.data ?? shaped.Untagged.data } : shaped };
  decls.push({ def_id: decls.length, item_meta: { name: [{ Ident: [crate, 0] }, { Ident: ['f', 0] }], has_errors: false, ...span } });
});
const llbc = { charon_version: '0.1.315', has_errors: mine.hasErrors === true,
  translated: { crate_name: mine.llbcCrate ?? crateOf(pkg), options: { dest_file: dest, args }, files, fun_decls: decls, type_decls: [], global_decls: [], trait_decls: [], trait_impls: [] } };
if (mine.charonLog) process.stderr.write(mine.charonLog);
if (mine.charonExit === undefined || mine.charonExit === 0) fs.writeFileSync(dest, JSON.stringify(llbc));
process.exit(mine.charonExit ?? 0);`;

const AENEAS = `${BEHAVIOUR}
if (args[0] === '-version') { console.log('aeneas fake'); process.exit(0); }
const dest = args[args.indexOf('-dest') + 1];
const llbc = args[args.length - 1];
const stem = path.basename(llbc).replace(/\\.llbc$/, '');
const camel = stem.split('_').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('');
const mine = b[stem] ?? {};
fs.writeFileSync(path.join(path.dirname(process.argv[1]), 'seen-aeneas-' + stem + '.json'), JSON.stringify({ args }));
fs.writeFileSync(path.join(dest, 'translation.json'), JSON.stringify({ crate: stem, functions: [{ def_id: 0, lean_file: camel + '.lean', is_local: true }] }));
fs.writeFileSync(path.join(dest, camel + '.lean'), mine.lean ?? ('def ' + stem + '_one := 1\\n'));
process.exit(mine.aeneasExit ?? 0);`;

// `cargo generate-lockfile` (writes a Cargo.lock in the working directory) and `cargo update` (appends
// to it unless lock-current.txt sits next to the script); both fail with the text of lock-failure.txt
// when it exists. Also `cargo metadata --no-deps` for the toy manifests: one package per Cargo.toml with a
// name, a library target when src/lib.rs exists, and its path dependencies (those after
// [dev-dependencies] are marked dev). A metadata-failure.txt next to the script makes it
// fail the way cargo does, with that text on stderr, and the directory names in metadata-hide.txt
// are left out of the packages (not workspace members).
const CARGO = `const args = process.argv.slice(2);
if (args[0] === 'generate-lockfile' || args[0] === 'update') {
  const refused = path.join(path.dirname(process.argv[1]), 'lock-failure.txt');
  if (fs.existsSync(refused)) { process.stderr.write(fs.readFileSync(refused, 'utf8')); process.exit(101); }
  if (args[0] === 'generate-lockfile') fs.writeFileSync('Cargo.lock', 'version = 3\\n# generated by the fake cargo\\n');
  else if (!fs.existsSync(path.join(path.dirname(process.argv[1]), 'lock-current.txt'))) fs.appendFileSync('Cargo.lock', '# updated by the fake cargo\\n');
  process.exit(0);
}
if (args[0] !== 'metadata') { console.log('cargo 1.100.0-nightly (fake)'); process.exit(0); }
const failure = path.join(path.dirname(process.argv[1]), 'metadata-failure.txt');
if (fs.existsSync(failure)) { process.stderr.write(fs.readFileSync(failure, 'utf8')); process.exit(101); }
const cwd = fs.realpathSync(process.cwd());
const only = args.includes('--manifest-path') ? fs.realpathSync(args[args.indexOf('--manifest-path') + 1]) : null;
const packages = [];
(function walk(dir) {
  for (const name of fs.readdirSync(dir)) {
    if (name === 'target') continue;
    const file = path.join(dir, name);
    if (fs.statSync(file).isDirectory()) walk(file);
    else if (name === 'Cargo.toml') {
      const text = fs.readFileSync(file, 'utf8');
      const crate = /^name\\s*=\\s*"([^"]+)"/m.exec(text)?.[1];
      if (!crate) continue;
      const [normal, dev = ''] = text.split('[dev-dependencies]');
      const dependencies = [[normal, null], [dev, 'dev']].flatMap(([part, kind]) => [...part.matchAll(/^(\\S+)\\s*=\\s*\\{[^}]*path\\s*=\\s*"([^"]+)"/gm)].map((m) => ({ name: m[1], kind, path: path.resolve(path.dirname(file), m[2]) })));
      const targets = fs.existsSync(path.join(path.dirname(file), 'src', 'lib.rs')) ? [{ name: crate.replace(/-/g, '_'), kind: ['lib'], src_path: path.join(path.dirname(file), 'src', 'lib.rs') }] : [{ name: crate, kind: ['bin'], src_path: path.join(path.dirname(file), 'src', 'main.rs') }];
      if (fs.existsSync(path.join(path.dirname(file), 'build.rs'))) targets.push({ name: 'build-script-build', kind: ['custom-build'], src_path: path.join(path.dirname(file), 'build.rs') });
      const hidden = path.join(path.dirname(process.argv[1]), 'metadata-hide.txt');
      if (only === null && fs.existsSync(hidden) && fs.readFileSync(hidden, 'utf8').split('\\n').includes(path.basename(path.dirname(file)))) continue;
      if (only !== null && fs.realpathSync(file) !== only) continue;
      packages.push({ name: crate, manifest_path: file, targets, dependencies });
    }
  }
})(cwd);
console.log(JSON.stringify({ packages, workspace_root: cwd }));`;

const RUSTC_PROXY = `const a = process.argv.slice(2);
if (a[0] === '--print' && a[1] === 'sysroot') {
  const file = path.join(path.dirname(process.argv[1]), 'sysroot.txt');
  if (!fs.existsSync(file)) process.exit(1);
  console.log(fs.readFileSync(file, 'utf8').trim());
  process.exit(0);
}
console.log('rustc 1.100.0-nightly (fake)'); console.log('host: aarch64-apple-darwin');`;

// A toolchain sysroot under SCRATCH that the rustc proxy of the fake cargo home points to: its own rustc
// (the same identity unless `rustc` says otherwise) and, unless `lock` is null, the library Cargo.lock
// that the rust-src component installs.
function fakeSysroot(tools, { lock = null, rustc = RUSTC_PROXY } = {}) {
  const sysroot = path.join(tools.scratch, 'sysroot');
  script(path.join(sysroot, 'bin', 'rustc'), rustc);
  if (lock !== null) {
    fs.mkdirSync(path.join(sysroot, 'lib', 'rustlib', 'src', 'rust', 'library'), { recursive: true });
    fs.writeFileSync(path.join(sysroot, 'lib', 'rustlib', 'src', 'rust', 'library', 'Cargo.lock'), lock);
  }
  fs.writeFileSync(path.join(tools.cargoHome, 'bin', 'sysroot.txt'), `${sysroot}\n`);
  return sysroot;
}

// Installs a fake release under PROJECT/.aeneas/releases/... and a fake cargo home
// under SCRATCH; returns their paths and a setter for the behaviour.
function fakeMultiTools(project, scratch, behaviour = {}) {
  const release = path.join(project, RELEASE);
  fs.mkdirSync(release, { recursive: true });
  const setBehaviour = (next) => fs.writeFileSync(path.join(release, 'behaviour.json'), JSON.stringify(next));
  setBehaviour(behaviour);
  fs.writeFileSync(path.join(release, 'rust-toolchain'), '[toolchain]\nchannel = "nightly-2026-09-17"\n');
  script(path.join(release, 'charon'), CHARON);
  script(path.join(release, 'charon-driver'), 'process.exit(0);');
  script(path.join(release, 'aeneas'), AENEAS);
  const cargoHome = path.join(scratch, 'cargo-home');
  // The proxy answers `--print sysroot` with the path in sysroot.txt next to it, and fails when there is none.
  script(path.join(cargoHome, 'bin', 'rustc'), RUSTC_PROXY);
  script(path.join(cargoHome, 'bin', 'cargo'), CARGO);
  return { release, cargoHome, scratch, setBehaviour };
}

// Runs the engine with a minimal caller environment plus EXTRA.
function engine(tools, args, extra = {}) {
  const env = { HOME: path.join(tools.scratch, 'home'), RUSTUP_HOME: path.join(tools.scratch, 'rustup'), CARGO_HOME: tools.cargoHome, PATH: '/usr/bin:/bin', ...extra };
  const run = spawnSync(process.execPath, [ENGINE, ...args], { env, encoding: 'utf8' });
  let result;
  try {
    result = JSON.parse(run.stdout);
  } catch {
    result = { code: 'unparsed', stdout: run.stdout, stderr: run.stderr };
  }
  return { status: run.status, result, stdout: run.stdout, stderr: run.stderr };
}

// A toy workspace: an app crate that depends on a library crate by path, both
// inside the repository, with a workspace manifest at the root.
function toyWorkspace(root) {
  const project = path.join(root, 'project');
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    fs.writeFileSync(path.join(project, file), text);
  };
  write('Cargo.toml', '[workspace]\nmembers = ["app", "lib"]\nresolver = "2"\n\n[workspace.package]\nversion = "0.1.0"\nedition = "2021"\n');
  write('Cargo.lock', 'version = 3\n');
  write('lib/Cargo.toml', '[package]\nname = "toy-lib"\nversion.workspace = true\nedition.workspace = true\n');
  write('lib/src/lib.rs', 'pub fn one() -> u32 { 1 }\n');
  write('lib/src/more.rs', 'pub fn two() -> u32 { 2 }\n');
  write('app/Cargo.toml', '[package]\nname = "toy-app"\nversion.workspace = true\nedition.workspace = true\n\n[dependencies]\ntoy-lib = { path = "../lib" }\n');
  write('app/src/lib.rs', 'pub fn three() -> u32 { toy_lib::one() + 2 }\n');
  write('.formalising/fvs-config.json', JSON.stringify({ extraction: { inputs: ['Cargo.toml', 'Cargo.lock', 'app', 'lib'] } }));
  return project;
}

const toySpec = (fields = {}) => ({
  release: RELEASE,
  cargoArgs: ['--locked'],
  main: 'toy_app',
  crates: [
    { crate: 'toy_lib', package: 'toy-lib', dir: 'lib', publishDir: 'Lean/Lib', moduleRoot: 'Toy.Lib' },
    { crate: 'toy_app', package: 'toy-app', dir: 'app', publishDir: 'Lean/App', moduleRoot: 'Toy.App', stitch: [{ crate: 'toy_lib' }] },
  ],
  ...fields,
});


// Lifecycle helpers shared by the multi-crate test files: a toy workspace with fake
// tools, a prepared copy, a recorded attempt and the stages of every crate.
const TMP = fs.realpathSync(os.tmpdir());
const temporaryDirectories = [];
let counter = 0;

function cleanup() {
  for (const directory of temporaryDirectories) fs.rmSync(directory, { recursive: true, force: true });
}

function workspace(behaviour = {}) {
  const root = fs.mkdtempSync(path.join(TMP, 'fvs-multicrate-'));
  temporaryDirectories.push(root);
  const project = toyWorkspace(root);
  const tools = fakeMultiTools(project, root, behaviour);
  fs.mkdirSync(path.join(root, 'copies'));
  return { root, project, tools, behaviour: tools.setBehaviour, release: tools.release };
}

const run = (ws, args) => engine(ws.tools, args);

function prepared(ws) {
  const out = path.join(ws.root, 'copies', `out-${(counter += 1)}`);
  const prep = run(ws, ['prepare', '--project-root', ws.project, '--out', out, '--release', RELEASE]);
  if (prep.status !== 0) throw new Error(prep.stdout);
  return out;
}

function specFile(ws, spec) {
  const file = path.join(ws.root, `spec-${(counter += 1)}.json`);
  fs.writeFileSync(file, JSON.stringify(spec));
  return file;
}

function attempted(ws, spec = toySpec()) {
  const out = prepared(ws);
  return { out, recorded: run(ws, ['attempt', '--out', out, '--spec', specFile(ws, spec)]) };
}

const step = (ws, out, name, crate) => run(ws, ['run', '--out', out, '--step', name, ...(crate ? ['--crate', crate] : [])]);

function completeUnit(ws, out, crate) {
  for (const name of ['charon', 'aeneas', 'publish']) {
    const done = step(ws, out, name, crate);
    if (done.status !== 0) throw new Error(`${crate} ${name}: ${done.stdout}`);
  }
}

// Runs the chain of every crate in dependency order (the order of the attempt record).
function complete(ws, spec) {
  const { out, recorded } = attempted(ws, spec);
  if (recorded.status !== 0) throw new Error(recorded.stdout);
  for (const crate of recorded.result.attempt.order) completeUnit(ws, out, crate);
  return out;
}

module.exports = { ENGINE, RELEASE, REAL_SPANS, REAL_FILES, fakeMultiTools, fakeSysroot, engine, toyWorkspace, toySpec, cleanup, workspace, run, prepared, specFile, attempted, step, completeUnit, complete };
