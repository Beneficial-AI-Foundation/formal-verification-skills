'use strict';

// The build check in a clean copy, run against a stub `lake` so no real Lean build happens.
// The stub records where it ran and what it saw, and prints whatever log the test hands it.

const { after, describe, test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { pathToFileURL } = require('node:url');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'fvs-build-check.mjs');
const LABEL = 'accepted (build check)';
const STANDARD = '[propext, Classical.choice, Quot.sound]';

const GUARD = (name, axioms = STANDARD) => `/-- ${axioms} -/\n#guard_msgs (whitespace := lax, substring := true) in\n#print axioms ${name}\n`;
const SPEC = `import Dep\n\nrecall Dep.foo : True\n\n${GUARD('Dep.foo')}`;

// The default target builds every module below Specs, as a real project's lakefile must say.
const LAKEFILE = (extra = '') => `name = "fixture"\ndefaultTargets = ["Specs"]\n\n[[lean_lib]]\nname = "Specs"\nglobs = ["Specs.+"]\n${extra}`;

const STUB_LAKE = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "Lake version 5.0.0-stub"; exit 0; fi
if [ "$1" = query ]; then exec "$NODE" "$STUB/query.js" "$2"; fi
if [ "$1" = build ] && [ "$2" = --no-build ]; then
  files=""
  for a in "$@"; do case "$a" in *.lean) files="$files $a";; esac; done
  if [ -z "$files" ]; then
    if [ -f "$STUB/preflight" ]; then cat "$STUB/preflight"; if [ -f "$STUB/preflight-kill" ]; then kill -KILL $$; fi; exit "$(cat "$STUB/preflight-status" 2>/dev/null || echo 3)"; fi
    if [ -f "$STUB/preflight-status" ]; then exit "$(cat "$STUB/preflight-status")"; fi
    exit 0
  fi
  # A source check: up to date when the file has a .olean under its path or under a suffix of its path.
  echo "$files" >> "$STUB/source-checks"
  for f in $files; do
    p="\${f%.lean}"; found=1
    while :; do
      if [ -f ".lake/build/lib/lean/$p.olean" ]; then found=0; break; fi
      case "$p" in */*) p="\${p#*/}";; *) break;; esac
    done
    if [ $found -ne 0 ]; then echo "error: not up to date: $f"; exit 3; fi
  done
  exit 0
fi
side=head
case "$(pwd)" in */fvs-build-check-*/base|*/fvs-build-check-*/base/*) side=base;; esac
if [ "$1" = env ] && [ "$2" = printenv ]; then pwd; exit 0; fi
if [ "$1" = env ] && [ "$4" != "\${4%/Statement.lean}" ]; then
  cp "$5" "$STUB/statement-args.json"
  exec "$NODE" "$STUB/statement.js" "$5"
fi
if [ "$1" = env ]; then
  pwd > "$STUB/dump-$side-cwd"
  echo "$LEAN_NUM_THREADS" > "$STUB/dump-$side-threads"
  cp "$5" "$STUB/dump-$side-args.json"
  exec "$NODE" "$STUB/dump.js" "$side" "$5"
fi
if [ "$1" = build ]; then
  tag=""
  if [ "$side" = base ]; then tag="base-"; fi
  pwd > "$STUB/\${tag}build-cwd"
  echo "$*" > "$STUB/\${tag}build-args"
  echo "$LEAN_NUM_THREADS" > "$STUB/\${tag}threads"
  if [ -f "$STUB/hang" ] && [ -z "$tag" ]; then
    echo $$ > "$STUB/lake-pid"
    sleep 60 &
    echo $! > "$STUB/child-pid"
    wait
  fi
  if [ -L .lake/packages ]; then echo yes > "$STUB/packages-link"; fi
  if [ -f "$STUB/plant" ] && [ -z "$tag" ]; then ln -s "$(sed -n 2p "$STUB/plant")" "$(sed -n 1p "$STUB/plant")"; fi
  ls .lake/build > "$STUB/\${tag}prebuild-listing" 2>&1
  if [ -f "$STUB/manifest-after" ] && [ -z "$tag" ]; then cp "$STUB/manifest-after" lake-manifest.json; fi
  cat Specs/A.lean > "$STUB/\${tag}seen-A.lean" 2>/dev/null
  if [ -f "$STUB/\${tag}oleans" ] || [ -f "$STUB/oleans" ]; then
    list="$STUB/oleans"; if [ -f "$STUB/\${tag}oleans" ]; then list="$STUB/\${tag}oleans"; fi
    while read -r m; do
      if [ "$m" = "*" ]; then
        for f in $(find . -name '*.lean' -not -path './.lake/*'); do f="\${f#./}"; f="\${f%.lean}"; mkdir -p ".lake/build/lib/lean/$(dirname "$f")"; : > ".lake/build/lib/lean/$f.olean"; done
      else
        mkdir -p ".lake/build/lib/lean/$(dirname "$m")"; : > ".lake/build/lib/lean/$m.olean"
      fi
    done < "$list"
  fi
  if [ -z "$tag" ] && [ ! -f "$STUB/no-ileans" ]; then "$NODE" "$STUB/ilean.js"; fi
  if [ -f "$STUB/\${tag}build.out" ] || [ -f "$STUB/build.out" ]; then
    if [ -f "$STUB/\${tag}build.out" ]; then cat "$STUB/\${tag}build.out"; elif [ -z "$tag" ]; then cat "$STUB/build.out"; fi
  fi
  if [ -f "$STUB/build.err" ] && [ -z "$tag" ]; then cat "$STUB/build.err" >&2; fi
  if [ -f "$STUB/\${tag}status" ]; then exit "$(cat "$STUB/\${tag}status")"; fi
  if [ -z "$tag" ] && [ -f "$STUB/status" ]; then exit "$(cat "$STUB/status")"; fi
  exit 0
fi
exit 9
`;

// What the stub prints for \`lake env lean --run Dump.lean args.json\`: a canned dump for the side when the
// test gives one, else a dump in which every recalled name is its own declaration resting on no axiom.
const STUB_DUMP = `const fs = require('node:fs');
const [side, argsFile] = process.argv.slice(2);
const stub = process.env.STUB;
if (fs.existsSync(stub + '/dump-' + side + '-fail')) { console.error('stub: the Lean program failed'); process.exit(Number(fs.readFileSync(stub + '/dump-' + side + '-fail', 'utf8')) || 1); }
if (fs.existsSync(stub + '/dump-' + side + '.jsonl')) { process.stdout.write(fs.readFileSync(stub + '/dump-' + side + '.jsonl')); process.exit(0); }
const args = JSON.parse(fs.readFileSync(argsFile, 'utf8'));
console.log(JSON.stringify({ toolchain: 'Lean (stub)', githash: 'stub' }));
for (const id of args.recalls) {
  console.log(JSON.stringify({ recall: id, matches: [id], rests: [{ n: id, axioms: [] }] }));
  console.log(JSON.stringify({ n: id, k: 'thm', m: 'Stub', lp: [], t: 'stub statement', d: [] }));
}
// Like the real program for an accepted assumption: every accepted record has a frozen proposition in the
// merged spec, and a Trusted file of the project whose docstring cites the record has an axiom asserting it.
for (const id of args.ids) {
  console.log(JSON.stringify({ n: 'Prop.' + id, k: 'defn', m: 'formal.specs.Defs.Gaps', lp: [], t: 'Prop', v: id, d: [] }));
  console.log(JSON.stringify({ doc: 'Prop.' + id, m: 'formal.specs.Defs.Gaps', cites: [id], prop: true, axiom: false }));
}
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name.startsWith('.') ? [] : e.isDirectory() ? walk(dir + '/' + e.name) : [dir + '/' + e.name]));
if (side === 'head') {
  const tick = String.fromCharCode(96);
  for (const file of walk(process.cwd()).filter((f) => f.toLowerCase().includes('/trusted/') && f.endsWith('.lean'))) {
    const module = file.slice(process.cwd().length + 1, -5).split('/').join('.');
    let cited = null;
    for (const line of fs.readFileSync(file, 'utf8').split('\\n')) {
      cited = args.ids.find((id) => line.includes(tick + id + tick)) ?? cited;
      if (!line.startsWith('axiom ') || cited === null) continue;
      const name = line.split(' ')[1];
      console.log(JSON.stringify({ n: 'Gap.' + name, k: 'axiom', m: module, lp: [], t: 'Prop', d: ['Prop.' + cited], tc: 'Prop.' + cited, pr: true }));
      console.log(JSON.stringify({ doc: 'Gap.' + name, m: module, cites: [cited], prop: false, axiom: true }));
      cited = null;
    }
  }
}
`;

// What the stub writes where Lake writes the .ilean files of a build: for every recall that the text reader credits to a
// theorem, a use of that theorem at the recall and the declaration at the theorem (a recall that the text resolves
// one way and Lean another is made by a file "ilean-resolve.json", which maps the name written in a recall to the
// constant to resolve it to, or to null for none).
const STUB_ILEAN = `const fs = require('node:fs');
const path = require('node:path');
(async () => {
  const { specStageProblems } = await import('__SCRIPT__');
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.name === '.lake' || e.name === '.git' ? [] : e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const head = new Map(walk(process.cwd()).filter((f) => f.endsWith('.lean')).map((f) => [path.relative(process.cwd(), f).split(path.sep).join('/'), { text: () => fs.readFileSync(f, 'utf8') }]));
  const stage = specStageProblems(head);
  const override = fs.existsSync(process.env.STUB + '/ilean-resolve.json') ? JSON.parse(fs.readFileSync(process.env.STUB + '/ilean-resolve.json', 'utf8')) : {};
  const map = fs.existsSync(process.env.STUB + '/module-map.json') ? JSON.parse(fs.readFileSync(process.env.STUB + '/module-map.json', 'utf8')) : {};
  const moduleOf = (rel) => map[rel] ?? rel.replace(/\\.lean$/, '').split('/').join('.');
  const files = new Map();
  const ofModule = (m) => { if (!files.has(m)) files.set(m, { version: 5, module: m, references: {} }); return files.get(m).references; };
  const file = (rel) => ofModule(moduleOf(rel));
  const defs = fs.existsSync(process.env.STUB + '/ilean-definition.json') ? JSON.parse(fs.readFileSync(process.env.STUB + '/ilean-definition.json', 'utf8')) : {};
  const entry = (refs, m, n) => { const key = JSON.stringify({ c: { m, n } }); refs[key] ??= { usages: [] }; return refs[key]; };
  for (const pair of stage.pairs) {
    const theoremModule = moduleOf(pair.theoremRel);
    file(pair.theoremRel);
    const declaredIn = defs[pair.theorem.qualified] ?? theoremModule;
    entry(ofModule(declaredIn), declaredIn, pair.theorem.qualified).definition = [pair.theorem.line0, pair.theorem.col16, pair.theorem.line0, pair.theorem.col16 + 1];
    const resolved = pair.recall.raw in override ? override[pair.recall.raw] : { m: declaredIn, n: pair.theorem.qualified };
    if (resolved !== null) entry(file(pair.recallRel), resolved.m, resolved.n).usages.push([pair.recall.line0, pair.recall.col16, pair.recall.line0, pair.recall.col16 + 1]);
    else file(pair.recallRel);
  }
  for (const [rel, m] of Object.entries(map)) if (fs.existsSync(rel)) ofModule(m);
  for (const [m, content] of files) {
    const target = path.join('.lake', 'build', 'lib', 'lean', ...m.split('.')) + '.ilean';
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(content));
  }
})();
`;

// What the stub prints for the Lean program that asks whether the type of a theorem rests on sorry: no, unless the
// test names the theorem in "type-sorry" (one name a line); "statement-fail" makes it exit with that status, and
// "statement-garbage" makes it print something that is not an answer.
const STUB_STATEMENT = `const fs = require('node:fs');
const stub = process.env.STUB;
if (fs.existsSync(stub + '/statement-fail')) { console.error('stub: the Lean program failed'); process.exit(Number(fs.readFileSync(stub + '/statement-fail', 'utf8')) || 1); }
if (fs.existsSync(stub + '/statement-garbage')) { console.log('not json'); process.exit(0); }
const names = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).names;
const bad = fs.existsSync(stub + '/type-sorry') ? fs.readFileSync(stub + '/type-sorry', 'utf8').split('\\n') : [];
for (const n of names) console.log(JSON.stringify({ n, sorry: bad.includes(n) }));
`;

const STUB_QUERY = `const fs = require('node:fs');
const path = require('node:path');
const target = process.argv[2].replace(/^\\+/, '').replace(/:lean$/, '');
const stub = process.env.STUB;
const map = fs.existsSync(stub + '/module-map.json') ? JSON.parse(fs.readFileSync(stub + '/module-map.json', 'utf8')) : {};
const rel = Object.keys(map).find((name) => map[name] === target) ?? target.split('.').join('/') + '.lean';
if (fs.existsSync(stub + '/query-fail') || (fs.existsSync(stub + '/query-fail-for') && fs.readFileSync(stub + '/query-fail-for', 'utf8').split('\\n').includes(target)) || !fs.existsSync(path.join(process.cwd(), rel))) { console.error('error: unknown module ' + target); process.exit(1); }
const override = fs.existsSync(stub + '/query-source.json') ? JSON.parse(fs.readFileSync(stub + '/query-source.json', 'utf8')) : {};
console.log(path.join(process.cwd(), override[target] ?? rel));
`;

const sh = (cwd, file, args, env = {}) => {
  const clean = { ...process.env };
  for (const key of Object.keys(clean)) if (key.startsWith('GIT_')) delete clean[key];
  return spawnSync(file, args, { cwd, encoding: 'utf8', env: { ...clean, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', ...env } });
};
const git = (cwd, ...args) => {
  const run = sh(cwd, 'git', args);
  assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`);
  return run.stdout.trim();
};
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

// Every folder a test makes is removed when the file is done, so the run leaves nothing in the temporary folder.
const madeFolders = [];
after(() => { for (const folder of madeFolders) fs.rmSync(folder, { recursive: true, force: true }); });

// A git repository holding a Lean project (optionally one folder down) and a prebuilt package.
function fixture({ spec = SPEC, sub = '', files = {}, attributes = '', manifestExtra = [], dsl = false, noDeps = false } = {}) {
  const baseMade = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-bc-'));
  madeFolders.push(baseMade);
  const base = fs.realpathSync(baseMade);
  const repo = path.join(base, 'repo');
  const lean = path.join(repo, sub);
  const stub = path.join(base, 'stub');
  const bin = path.join(base, 'bin');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(stub);
  write(path.join(bin, 'lake'), STUB_LAKE);
  write(path.join(stub, 'dump.js'), STUB_DUMP);
  write(path.join(stub, 'ilean.js'), STUB_ILEAN.replace('__SCRIPT__', require('node:url').pathToFileURL(path.join(__dirname, '..', 'scripts', 'fvs-build-check.mjs')).href));
  write(path.join(stub, 'statement.js'), STUB_STATEMENT);
  write(path.join(stub, 'query.js'), STUB_QUERY);
  fs.chmodSync(path.join(bin, 'lake'), 0o755);
  git(repo, 'init', '-q', '-b', 'main');
  const dep = path.join(lean, '.lake', 'packages', 'dep');
  let rev = null;
  if (!noDeps) {
    write(path.join(dep, 'Dep.lean'), 'def Dep.x := 1\n');
    git(dep, 'init', '-q', '-b', 'main');
    git(dep, 'add', '-A');
    git(dep, 'commit', '-q', '-m', 'dep');
    rev = git(dep, 'rev-parse', 'HEAD');
  }
  write(path.join(repo, '.gitignore'), '.lake/\n');
  if (attributes) write(path.join(repo, '.gitattributes'), attributes);
  if (!dsl) write(path.join(lean, 'lakefile.toml'), LAKEFILE());
  write(path.join(lean, 'lean-toolchain'), 'leanprover/lean4:v4.35.0\n');
  write(path.join(lean, 'lake-manifest.json'), JSON.stringify({ version: '1.1.0', packages: [...(noDeps ? [] : [{ type: 'git', name: 'dep', url: 'https://example.invalid/dep', rev, inputRev: 'main', configFile: 'lakefile.toml', inherited: false }]), ...manifestExtra] }));
  write(path.join(lean, 'Specs', 'A.lean'), spec);
  for (const [name, text] of Object.entries(files)) write(path.join(lean, name), text);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'project');
  const commit = git(repo, 'rev-parse', 'HEAD');
  const receipts = path.join(base, 'receipts');
  const work = path.join(base, 'work');
  fs.mkdirSync(work);
  return { base, repo, lean, stub, bin, dep, rev, commit, receipts, work };
}

// A check with no --spec-base given is held to the commit itself, so these tests ask for the checks they
// are about; `noBase` runs the check with no spec base at all.
function check(fx, { args = [], root = fx.repo, commit = fx.commit, noBase = false, workdir = fx.work, preflight, preflightStatus, out, err, status, oleans = ['Specs/A'], baseOleans, baseStatus, baseOut, dump = {}, dumpFail = {}, env = {} } = {}) {
  if (!noBase && !args.includes('--spec-base') && /^[0-9a-f]{7,64}$/i.test(commit)) args = ['--spec-base', commit, ...args];
  if (preflight) write(path.join(fx.stub, 'preflight'), preflight);
  if (preflightStatus !== undefined) write(path.join(fx.stub, 'preflight-status'), String(preflightStatus));
  if (out) write(path.join(fx.stub, 'build.out'), out);
  if (err) write(path.join(fx.stub, 'build.err'), err);
  if (baseOut) write(path.join(fx.stub, 'base-build.out'), baseOut);
  if (status !== undefined) write(path.join(fx.stub, 'status'), String(status));
  if (baseStatus !== undefined) write(path.join(fx.stub, 'base-status'), String(baseStatus));
  const listed = (names) => (names === 'all' ? '*\n' : names.map((name) => `${name}\n`).join(''));
  write(path.join(fx.stub, 'oleans'), listed(oleans));
  if (baseOleans) write(path.join(fx.stub, 'base-oleans'), listed(baseOleans));
  for (const side of ['head', 'base']) {
    if (dump[side] !== undefined) write(path.join(fx.stub, `dump-${side}.jsonl`), dump[side]);
    if (dumpFail[side] !== undefined) write(path.join(fx.stub, `dump-${side}-fail`), String(dumpFail[side]));
  }
  const run = sh(fx.base, process.execPath, [SCRIPT, '--project-root', root, '--commit', commit, '--receipt-dir', fx.receipts, ...(workdir === null ? [] : ['--workdir', workdir]), ...args], { PATH: `${fx.bin}${path.delimiter}${process.env.PATH}`, STUB: fx.stub, NODE: process.execPath, TMPDIR: fx.base, ...env });
  let json = null;
  try { json = JSON.parse(run.stdout); } catch { /* reported by the assertions */ }
  return { status: run.status, json, stdout: run.stdout, stderr: run.stderr };
}

const seen = (fx, name) => fs.readFileSync(path.join(fx.stub, name), 'utf8').trim();
const receipts = (fx) => (fs.existsSync(fx.receipts) ? fs.readdirSync(fx.receipts).filter((name) => name.endsWith('.json')) : []);
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const statementOf = (result, name) => result.json.specFiles.flatMap((file) => file.statements).find((s) => s.name === name);

describe('a build that passes', () => {
  test('is accepted, with the label, per-statement axioms and a receipt bound to the commit and tree', () => {
    const fx = fixture();
    const result = check(fx);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.json.accepted, true);
    assert.equal(result.json.label, LABEL);
    assert.equal(result.json.commit, fx.commit);
    assert.equal(result.json.tree, git(fx.repo, 'rev-parse', `${fx.commit}^{tree}`));
    assert.deepEqual(statementOf(result, 'Dep.foo').axioms, ['propext', 'Classical.choice', 'Quot.sound']);
    assert.equal(statementOf(result, 'Dep.foo').status, 'built');
    assert.match(result.stderr, /Dep\.foo: built; axioms: propext, Classical\.choice, Quot\.sound/);
    const receiptFile = path.join(fx.receipts, `${fx.commit}.json`);
    assert.equal(result.json.receipt, receiptFile);
    const receipt = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
    assert.equal(receipt.kind, 'fvs-build-check');
    assert.equal(receipt.tree, result.json.tree);
    assert.equal(receipt.specFiles[0].sha256, sha256(SPEC));
    assert.equal(receipt.packages.revisions.dep, fx.rev);
    assert.equal(receipt.toolchain, 'leanprover/lean4:v4.35.0');
    assert.equal(receipt.build.logSha256, sha256(fs.readFileSync(receipt.build.log)));
  });

  test('builds with warnings as errors on two threads, in a copy outside the checkout, and removes the copy', () => {
    const fx = fixture();
    check(fx);
    assert.match(seen(fx, 'build-args'), /build --wfail --no-ansi/);
    assert.equal(seen(fx, 'threads'), '2');
    const where = seen(fx, 'build-cwd');
    assert.ok(where.startsWith(fx.work), `${where} is under the work directory`);
    assert.deepEqual(fs.readdirSync(fx.work), []);
  });

  test('keeps the copy on request', () => {
    const fx = fixture();
    check(fx, { args: ['--keep'] });
    assert.equal(fs.readdirSync(fx.work).length, 1);
  });

  test('builds the committed files, not the working tree, and never the author’s own build output', () => {
    const fx = fixture();
    write(path.join(fx.repo, 'Specs', 'A.lean'), 'import Dep\n-- edited after the commit\n');
    write(path.join(fx.repo, 'Specs', 'Untracked.lean'), `recall Dep.bar\n${GUARD('Dep.bar')}`);
    write(path.join(fx.lean, '.lake', 'build', 'lib', 'lean', 'Specs', 'A.olean'), 'stale');
    const result = check(fx);
    assert.equal(result.json.accepted, true);
    assert.equal(seen(fx, 'seen-A.lean'), SPEC.trim());
    assert.equal(result.json.specFiles.length, 1);
    assert.doesNotMatch(seen(fx, 'prebuild-listing'), /lib/);
  });

  test('leaves the author’s packages as they were', () => {
    const fx = fixture();
    const before = spawnSync('ls', ['-laR', fx.dep], { encoding: 'utf8' }).stdout;
    const result = check(fx);
    assert.equal(result.json.accepted, true);
    assert.equal(spawnSync('ls', ['-laR', fx.dep], { encoding: 'utf8' }).stdout, before);
    assert.equal(git(fx.dep, 'status', '--porcelain'), '');
  });

  test('reuses packages given with --packages', () => {
    const fx = fixture();
    const elsewhere = path.join(fx.base, 'packages');
    spawnSync('cp', ['-R', path.join(fx.lean, '.lake', 'packages'), elsewhere]);
    fs.rmSync(path.join(fx.lean, '.lake'), { recursive: true });
    const result = check(fx, { args: ['--packages', elsewhere] });
    assert.equal(result.json.accepted, true);
  });

  test('includes files marked export-ignore, as a build of the commit needs them', () => {
    const fx = fixture({ attributes: 'Specs/B.lean export-ignore\n', files: { 'Specs/B.lean': `recall Dep.bar\n${GUARD('Dep.bar')}` } });
    const result = check(fx, { oleans: ['Specs/A', 'Specs/B'] });
    assert.equal(result.json.accepted, true);
    assert.deepEqual(result.json.specFiles.map((file) => file.path), ['Specs/A.lean', 'Specs/B.lean']);
  });

  test('finds a Lean project one folder below the project root', () => {
    const fx = fixture({ sub: 'formal' });
    const result = check(fx, { root: fx.repo });
    assert.equal(result.json.accepted, true, JSON.stringify(result.json));
    assert.equal(result.json.leanRoot, 'formal');
    // The first check left an acceptance for the commit, and a base that is not the recorded merge would replace it: the second one keeps its own receipts.
    assert.equal(check(fx, { root: path.join(fx.repo, 'formal'), args: ['--receipt-dir', path.join(fx.base, 'receipts-second')] }).json.accepted, true);
  });
});

describe('a build that does not pass', () => {
  test('a failing build is not accepted and the reason names the file and line', () => {
    const fx = fixture();
    const result = check(fx, { status: 1, oleans: [], out: 'error: Specs/A.lean:6:0: unsolved goals\nSome required targets logged failures:\n- Specs.A\n' });
    assert.equal(result.status, 1);
    assert.equal(result.json.accepted, false);
    assert.match(result.json.label, /^build check failed: Specs\/A\.lean:6: unsolved goals/);
    assert.equal(result.json.specFiles[0].status, 'failing');
    assert.match(statementOf(result, 'Dep.foo').reason, /Specs\/A\.lean:6/);
    assert.equal(receipts(fx).length, 1);
  });

  test('a build that runs past the time limit fails, and nothing it started is still running afterwards', () => {
    const fx = fixture();
    write(path.join(fx.stub, 'hang'), '');
    const result = check(fx, { args: ['--timeout', '1'], oleans: [] });
    assert.equal(result.status, 1);
    assert.equal(result.json.accepted, false);
    assert.match(result.json.label, /^build check failed: lake exited with status 124/);
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
    for (const name of ['lake-pid', 'child-pid']) {
      const pid = Number(seen(fx, name));
      // A killed process can linger briefly as a zombie until its parent reaps it.
      for (let wait = 0; wait < 40 && alive(pid); wait += 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      const running = alive(pid);
      if (running) process.kill(pid, 'SIGKILL');
      assert.equal(running, false, `${name} (${pid}) was still running after the check returned`);
    }
  });

  test('a sorry warning fails the build and is reported', () => {
    const fx = fixture();
    const result = check(fx, { status: 1, oleans: [], out: "warning: Specs/A.lean:3:0: declaration uses 'sorry'\n" });
    assert.equal(result.json.accepted, false);
    assert.match(result.json.label, /declaration uses 'sorry'/);
  });

  test('a statement that is fine is still failing when its file did not build, and says why', () => {
    const spec = `recall Dep.foo : True\n${GUARD('Dep.foo')}recall Dep.bar : True\n${GUARD('Dep.bar')}`;
    const result = check(fixture({ spec }), { status: 1, oleans: [], out: 'error: Specs/A.lean:11:0: guard mismatch\n' });
    assert.equal(statementOf(result, 'Dep.foo').status, 'failing');
    assert.match(statementOf(result, 'Dep.foo').reason, /its spec file did not build \(Specs\/A\.lean:11: guard mismatch\)/);
  });

  test('a message in a spec file fails the check even if Lake exited cleanly', () => {
    const fx = fixture();
    const result = check(fx, { status: 0, out: "warning: Specs/A.lean:3:0: declaration uses 'sorry'\n" });
    assert.equal(result.json.accepted, false);
    assert.match(result.json.label, /sorry/);
  });

  test('a spec file that was not built is not accepted', () => {
    const fx = fixture();
    const result = check(fx, { oleans: [] });
    assert.equal(result.json.accepted, false);
    assert.match(result.json.label, /not part of the build|was not built/);
  });

  test('a statement with no guard, an empty guard, a dropping guard or a sorryAx guard is not accepted', () => {
    const cases = {
      'no guard': ['import Dep\nrecall Dep.foo : True\n', /no #guard_msgs/],
      'empty guard': [`import Dep\nrecall Dep.foo : True\n${GUARD('Dep.foo', '')}`, /expects nothing/],
      'dropping guard': ['import Dep\nrecall Dep.foo : True\n/-- [propext] -/\n#guard_msgs (drop all) in\n#print axioms Dep.foo\n', /drops messages/],
      'sorryAx guard': [`import Dep\nrecall Dep.foo : True\n${GUARD('Dep.foo', '[propext, sorryAx]')}`, /sorryAx/],
      'no recall': [`import Dep\n${GUARD('Dep.foo')}`, /not restated with recall/],
      'no axiom list': [`import Dep\nrecall Dep.foo : True\n${GUARD('Dep.foo', 'fine')}`, /lists no axioms/],
    };
    for (const [name, [spec, reason]] of Object.entries(cases)) {
      const result = check(fixture({ spec }));
      assert.equal(result.json.accepted, false, name);
      assert.match(statementOf(result, 'Dep.foo').reason, reason, name);
      assert.match(result.json.label, /^build check failed:/, name);
    }
  });

  test('guards and recalls inside comments and strings are not counted', () => {
    const spec = `import Dep\n/-\nrecall Dep.foo : True\n${GUARD('Dep.foo')}\n-/\n-- recall Dep.bar : True\ndef s := "recall Dep.baz\\n#print axioms Dep.baz"\n`;
    const result = check(fixture({ spec }));
    assert.equal(result.json.accepted, false);
    assert.deepEqual(result.json.specFiles, []);
    assert.match(result.json.label, /no spec file restates a statement/);
  });

  test('a project with no spec files is not accepted', () => {
    const result = check(fixture({ spec: 'import Dep\ndef x := 1\n' }));
    assert.equal(result.json.accepted, false);
    assert.match(result.json.label, /no spec file/);
  });

  test('switching off the sorry warning in a source file is not accepted', () => {
    const spec = `import Dep\nset_option warn.sorry false\nrecall Dep.foo : True\n${GUARD('Dep.foo')}`;
    const result = check(fixture({ spec }));
    assert.equal(result.json.accepted, false);
    assert.match(result.json.label, /switches off the sorry warning/);
  });

  test('switching off the sorry warning in a lakefile option is not accepted, however it is written', () => {
    for (const option of ['moreLeanArgs = ["-Dwarn.sorry=false"]', 'leanOptions = { "warn.sorry" = false }']) {
      const lakefile = LAKEFILE(`${option}\n`);
      const result = check(fixture({ files: { 'lakefile.toml': lakefile } }));
      assert.equal(result.json.accepted, false, option);
      assert.match(result.json.label, /lakefile\.toml mentions warn\.sorry/, option);
    }
  });

  test('a symbolic link that leaves the commit for a Lean file or a Lean folder is not accepted', () => {
    const fx = fixture();
    write(path.join(fx.base, 'elsewhere', 'Extra.lean'), 'def y := 2\n');
    fs.symlinkSync(path.join(fx.base, 'elsewhere', 'Extra.lean'), path.join(fx.repo, 'Specs', 'Link.lean'));
    git(fx.repo, 'add', '-A');
    git(fx.repo, 'commit', '-q', '-m', 'link');
    const result = check(fx, { commit: git(fx.repo, 'rev-parse', 'HEAD') });
    assert.equal(result.json.accepted, false);
    assert.match(result.json.label, /lead out of the commit to a folder or a Lean file: Specs\/Link\.lean/);

    const folder = fixture();
    write(path.join(folder.base, 'elsewhere', 'Extra.lean'), 'def y := 2\n');
    fs.symlinkSync(path.join(folder.base, 'elsewhere'), path.join(folder.repo, 'Linked'));
    git(folder.repo, 'add', '-A');
    git(folder.repo, 'commit', '-q', '-m', 'link');
    const second = check(folder, { commit: git(folder.repo, 'rev-parse', 'HEAD') });
    assert.equal(second.json.accepted, false);
    assert.match(second.json.label, /Linked/);

    const chain = fixture();
    write(path.join(chain.base, 'elsewhere', 'data.txt'), 'x\n');
    fs.symlinkSync(path.join(chain.base, 'elsewhere'), path.join(chain.repo, 'second'));
    fs.symlinkSync('second', path.join(chain.repo, 'first'));
    git(chain.repo, 'add', '-A');
    git(chain.repo, 'commit', '-q', '-m', 'chain');
    const third = check(chain, { commit: git(chain.repo, 'rev-parse', 'HEAD') });
    assert.equal(third.json.accepted, false, 'a link to a link that leaves the commit is followed to its end');
    assert.match(third.json.label, /first, second|second, first/);
  });

  test('other symbolic links only warn, and links inside the commit are fine', () => {
    const fx = fixture({ files: { 'notes/readme.txt': 'x\n' } });
    fs.symlinkSync('/etc/hosts', path.join(fx.repo, 'notes', 'hosts'));
    fs.symlinkSync('/nonexistent/place', path.join(fx.repo, 'notes', 'dangling'));
    fs.symlinkSync('readme.txt', path.join(fx.repo, 'notes', 'inside'));
    fs.symlinkSync('../Specs', path.join(fx.repo, 'notes', 'specs'));
    git(fx.repo, 'add', '-A');
    git(fx.repo, 'commit', '-q', '-m', 'links');
    const result = check(fx, { commit: git(fx.repo, 'rev-parse', 'HEAD') });
    assert.equal(result.json.accepted, true, JSON.stringify(result.json.label));
    assert.equal(result.json.warnings.length, 1);
    assert.match(result.json.warnings[0], /lead out of the commit to files Lake does not read as Lean sources: notes\/hosts$/);
    assert.match(result.stderr, /^warning: symbolic links lead out/m);
  });
});

describe('what the check reports and flags', () => {
  test('flags native_decide and bv_decide axioms without failing the check', () => {
    const axioms = '[propext, Dep.foo._native.native_decide.ax_1_2, Dep.foo._native.bv_decide.ax_1_3]';
    const result = check(fixture({ spec: `import Dep\nrecall Dep.foo : True\n${GUARD('Dep.foo', axioms)}` }));
    assert.equal(result.json.accepted, true);
    assert.deepEqual(statementOf(result, 'Dep.foo').flags, ['native_decide', 'bv_decide']);
    assert.equal(result.json.flags.length, 1);
    assert.match(result.stderr, /flagged: native_decide, bv_decide/);
  });

  test('lists the axioms beyond the standard three that a statement rests on', () => {
    const result = check(fixture({ spec: `import Dep\nrecall Dep.foo : True\n${GUARD('Dep.foo', '[propext, RustAx.subtle]')}` }));
    assert.equal(result.json.accepted, true);
    assert.deepEqual(statementOf(result, 'Dep.foo').beyondStandard, ['RustAx.subtle']);
  });

  test('reads "does not depend on any axioms" as an empty list', () => {
    const result = check(fixture({ spec: `import Dep\nrecall Dep.foo : True\n${GUARD('Dep.foo', "'Dep.foo' does not depend on any axioms")}` }));
    assert.equal(result.json.accepted, true);
    assert.deepEqual(statementOf(result, 'Dep.foo').axioms, []);
  });

  test('reports each statement of several spec files', () => {
    const second = `recall Dep.bar : True\nrecall Dep.baz : True\n${GUARD('Dep.bar')}${GUARD('Dep.baz', '[propext]')}`;
    const fx = fixture({ files: { 'Specs/B.lean': second } });
    const result = check(fx, { oleans: ['Specs/A', 'Specs/B'], status: 1, out: 'error: Specs/B.lean:7:0: guard mismatch\n' });
    assert.equal(result.json.accepted, false);
    assert.equal(result.json.specFiles.find((f) => f.path === 'Specs/A.lean').status, 'built');
    const bar = statementOf(result, 'Dep.bar');
    const baz = statementOf(result, 'Dep.baz');
    assert.equal(bar.status, 'failing');
    assert.match(bar.reason, /its spec file did not build/);
    assert.equal(baz.status, 'failing');
    assert.match(baz.reason, /Specs\/B\.lean:7: guard mismatch/);
    assert.match(result.stderr, /Dep\.baz: failing \(.*guard mismatch\); claimed axioms, not confirmed: propext/);
    const lines = result.json.specFiles.find((f) => f.path === 'Specs/B.lean').statements;
    assert.equal(lines.length, 2);
  });
});

describe('refusals', () => {
  // A refusal before the check is admitted (a bad argument, an unknown commit, a lock that is taken)
  // writes nothing. One after it leaves a non-accepting receipt for the commit, so an earlier accepting
  // receipt cannot stand in for a check that was refused.
  const refused = (fx, result, code, { writes = true, commit = fx.commit } = {}) => {
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.json.ok, false);
    assert.equal(result.json.code, code);
    assert.equal(fs.existsSync(path.join(fx.stub, 'build-cwd')), false, 'no build ran');
    assert.deepEqual(fs.readdirSync(fx.work), []);
    if (!writes) {
      assert.equal(receipts(fx).length, 0);
      assert.equal(fs.existsSync(fx.receipts), false, 'nothing was written for a refusal before admission');
      return;
    }
    assert.deepEqual(receipts(fx), [`${commit}.json`]);
    const receipt = JSON.parse(fs.readFileSync(path.join(fx.receipts, `${commit}.json`), 'utf8'));
    assert.equal(receipt.accepted, false);
    assert.deepEqual(receipt.refusal.code, code);
    assert.match(receipt.label, new RegExp(`^build check refused \\(${code}\\): `));
    assert.equal(result.json.receipt, path.join(fx.receipts, `${commit}.json`));
  };

  test('a commit argument that is not a hexadecimal hash', () => {
    const fx = fixture();
    refused(fx, check(fx, { commit: 'HEAD' }), 'usage', { writes: false });
    refused(fx, check(fx, { commit: 'abc; rm -rf /' }), 'usage', { writes: false });
    refused(fx, check(fx, { commit: '--upload-pack=x' }), 'usage', { writes: false });
  });

  test('a commit that does not exist', () => {
    const fx = fixture();
    refused(fx, check(fx, { commit: 'deadbeef' }), 'commit-not-found', { writes: false });
  });

  test('a prebuilt package at another revision than the manifest', () => {
    const fx = fixture();
    write(path.join(fx.dep, 'More.lean'), 'x\n');
    git(fx.dep, 'add', '-A');
    git(fx.dep, 'commit', '-q', '-m', 'move');
    const result = check(fx);
    refused(fx, result, 'packages-differ');
    assert.match(result.json.message, /dep is at [0-9a-f]{12} .* needs [0-9a-f]{12}/);
  });

  test('a prebuilt package that is missing', () => {
    const fx = fixture();
    fs.rmSync(path.join(fx.lean, '.lake'), { recursive: true });
    refused(fx, check(fx), 'packages-missing');
  });

  test('a path dependency outside the commit', () => {
    const fx = fixture({ manifestExtra: [{ type: 'path', name: 'sibling', dir: '../outside', inherited: false, configFile: 'lakefile.toml' }] });
    refused(fx, check(fx), 'path-dependency-outside-tree');
  });

  test('a dependency Lake would rebuild, named, while the project’s own modules may be missing', () => {
    const fx = fixture();
    const result = check(fx, { preflight: 'error: target is out-of-date\nSome required targets logged failures:\n- Mathlib.Algebra.Foo\n- Specs.A\n' });
    refused(fx, result, 'dependencies-not-prebuilt');
    assert.match(result.json.message, /Mathlib\.Algebra\.Foo/);
    assert.doesNotMatch(result.json.message, /Specs\.A/);
    const ok = check(fixture(), { preflight: 'Some required targets logged failures:\n- Specs.A\n- Specs\n' });
    assert.equal(ok.json.accepted, true, JSON.stringify(ok.json));
  });

  test('a project with no Lean project in the commit', () => {
    const fx = fixture();
    git(fx.repo, 'rm', '-q', 'lakefile.toml');
    git(fx.repo, 'commit', '-q', '-m', 'no lakefile');
    const commit = git(fx.repo, 'rev-parse', 'HEAD');
    refused(fx, check(fx, { commit }), 'no-lean-project', { commit });
  });

  test('a build check already running anywhere on the machine, but not a stale lock of a dead process', () => {
    const fx = fixture();
    const lock = path.join(fx.base, 'fvs-build-check.lock');
    write(path.join(lock, 'pid'), String(process.pid));
    refused(fx, check(fx, { args: ['--receipt-dir', path.join(fx.base, 'another-receipts')] }), 'build-check-running', { writes: false });
    const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
    write(path.join(lock, 'pid'), dead);
    assert.equal(check(fx).json.accepted, true);
    assert.equal(fs.existsSync(lock), false, 'the lock is released');
  });

  test('a prebuilt package whose tracked files were changed', () => {
    const fx = fixture();
    fs.appendFileSync(path.join(fx.dep, 'Dep.lean'), 'def Dep.edited := 2\n');
    const result = check(fx);
    refused(fx, result, 'packages-modified');
    assert.match(result.json.message, /dep .* modified tracked files/);
  });
});

describe('reading Lean source', () => {
  const load = () => import(pathToFileURL(SCRIPT).href);

  test('keeps docstrings, drops nested comments, line comments and strings', async () => {
    const { stripLean } = await load();
    const { code, docstrings } = stripLean('/- a /- b -/ c -/\nx -- y\n"s -/ \\" t"\n/-- d -/\nz\n');
    assert.deepEqual(docstrings, [' d ']);
    assert.equal(code.split('\n').length, 6);
    assert.doesNotMatch(code, /[abcst]\b/);
    assert.match(code, /z/);
  });

  test('pairs a recall with its guard by exact name', async () => {
    const { readSpecSource } = await load();
    const source = readSpecSource(`recall A.f\nrecall A.fg\n${GUARD('A.fg')}`);
    const f = source.statements.find((s) => s.name === 'A.f');
    const fg = source.statements.find((s) => s.name === 'A.fg');
    assert.match(f.problems.join(), /no #guard_msgs/);
    assert.deepEqual(fg.problems, []);
  });
});

describe('a check that is refused or does not finish leaves no accepting receipt', () => {
  const left = (fx, commit) => JSON.parse(fs.readFileSync(path.join(fx.receipts, `${commit}.json`), 'utf8'));
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

  test('a recheck refused after an acceptance replaces the acceptance: the externals it needs became unreadable', () => {
    const fx = layered({ recorded: true });
    const first = checkTip(fx);
    assert.equal(first.json.accepted, true, first.stderr);
    assert.equal(left(fx, fx.tip).accepted, true);
    write(path.join(fx.repo, '.formalising', 'auto-fv', 'externals.json'), '{not json');
    const again = checkTip(fx);
    assert.equal(again.status, 2);
    assert.equal(again.json.code, 'run-state-unreadable');
    assert.equal(again.json.receipt, path.join(fx.receipts, `${fx.tip}.json`));
    const receipt = left(fx, fx.tip);
    assert.equal(receipt.accepted, false);
    assert.deepEqual(receipt.refusal.code, 'run-state-unreadable');
    assert.match(receipt.label, /^build check refused \(run-state-unreadable\): /);
    // Repairing the file and checking again accepts again, and the receipt is the new verdict.
    write(path.join(fx.repo, '.formalising', 'auto-fv', 'externals.json'), JSON.stringify(EXTERNALS(record())));
    assert.equal(checkTip(fx).json.accepted, true);
    assert.equal(left(fx, fx.tip).accepted, true);
  });

  test('a spec base that is not the recorded merge does not replace an acceptance of the commit, and the acceptance stays as it was', () => {
    const fx = layered({ recorded: true });
    assert.equal(check(fx, { commit: fx.tip, oleans: OLEANS, noBase: true }).json.accepted, true);
    const kept = fs.readFileSync(path.join(fx.receipts, `${fx.tip}.json`), 'utf8');
    const result = check(fx, { commit: fx.tip, args: ['--spec-base', fx.tip], oleans: OLEANS });
    assert.equal(result.status, 2);
    assert.equal(result.json.code, 'spec-base-would-replace-acceptance');
    assert.match(result.json.message, /another --receipt-dir/);
    assert.equal(Object.hasOwn(result.json, 'receipt'), false);
    assert.equal(fs.readFileSync(path.join(fx.receipts, `${fx.tip}.json`), 'utf8'), kept, 'the acceptance is byte for byte what it was');
    assert.equal(left(fx, fx.tip).accepted, true);
  });

  test('a check that dies while it builds leaves a receipt that is not an acceptance', async () => {
    const fx = layered({ recorded: true });
    assert.equal(checkTip(fx).json.accepted, true);
    write(path.join(fx.stub, 'hang'), '');
    const child = spawn(process.execPath, [SCRIPT, '--project-root', fx.repo, '--commit', fx.tip, '--spec-base', fx.merged, '--receipt-dir', fx.receipts, '--workdir', fx.work],
      { env: { ...process.env, PATH: `${fx.bin}${path.delimiter}${process.env.PATH}`, STUB: fx.stub, TMPDIR: fx.base }, stdio: 'ignore' });
    const pidFile = path.join(fx.stub, 'lake-pid');
    for (let wait = 0; wait < 200 && !fs.existsSync(pidFile); wait += 1) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(fs.existsSync(pidFile), 'the build started');
    child.kill('SIGKILL');
    await once(child, 'exit');
    const receipt = left(fx, fx.tip);
    assert.equal(receipt.accepted, false, 'the old acceptance does not stand in for a check that did not finish');
    assert.match(receipt.label, /^build check failed: the check started and did not finish/);
    for (const name of ['lake-pid', 'child-pid']) { try { process.kill(Number(seen(fx, name)), 'SIGKILL'); } catch { /* gone already */ } }
    for (let wait = 0; wait < 40 && alive(Number(seen(fx, 'lake-pid'))); wait += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  });

  test('a caller that is refused the lock does not change the receipt of a finished check', () => {
    const fx = layered();
    assert.equal(checkTip(fx).json.accepted, true);
    const before = fs.readFileSync(path.join(fx.receipts, `${fx.tip}.json`), 'utf8');
    write(path.join(fx.base, 'fvs-build-check.lock', 'pid'), String(process.pid));
    const busy = checkTip(fx);
    assert.equal(busy.json.code, 'build-check-running');
    assert.equal(Object.hasOwn(busy.json, 'receipt'), false);
    assert.equal(fs.readFileSync(path.join(fx.receipts, `${fx.tip}.json`), 'utf8'), before);
  });

  test('the receipt binds a digest of each externals record the acceptance relied on', async () => {
    const { recordDigest } = await library();
    const fx = layered();
    const result = checkTip(fx);
    assert.deepEqual(result.json.externals.records, [{ id: 'gap-div', sha256: recordDigest(record()) }]);
    assert.equal(result.json.externals.sha256, sha256(fs.readFileSync(path.join(fx.repo, '.formalising', 'auto-fv', 'externals.json'))));
    assert.equal(recordDigest(Object.fromEntries(Object.entries(record()).reverse())), recordDigest(record()), 'key order does not change a digest');
    assert.notEqual(recordDigest(record({ status: 'open' })), recordDigest(record()));
    // A check that relied on no record lists none, and a failed integrity receipt carries the binding too.
    assert.deepEqual(check(fixture()).json.externals, { file: null, sha256: null, records: [] });
    const failing = layered({ head: { ...HEAD_FILES, 'formal/specs/Specs/A.lean': SPEC_HEAD.replace('0 < n', '0 ≤ n') } });
    assert.ok(Array.isArray(checkTip(failing).json.externals.records));
  });
});

describe('running the script', () => {
  test('imported, or read from stdin, it does not run and does not fail', () => {
    const stdin = spawnSync(process.execPath, ['--input-type=module', '-'], { input: fs.readFileSync(SCRIPT), encoding: 'utf8' });
    assert.equal(stdin.status, 0, stdin.stderr);
    assert.equal(stdin.stdout, '');
    assert.equal(stdin.stderr, '');
    const imported = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(SCRIPT).href)})`], { encoding: 'utf8' });
    assert.equal(imported.status, 0, imported.stderr);
    assert.equal(imported.stdout, '');
  });
});

// ---- the merged spec: what may change after it, and which files Lake builds ----------------------
//
// A synthetic project in the default layout (formal/specs/Defs, formal/specs/Specs, formal/trusted,
// formal/extraction, formal/proofs). It has the change kinds of a real proof pull request: guard blocks
// added, docstrings and prose edited, a statement reflowed, a new Trusted file for an accepted
// assumption, and proofs plus a new lemma file.

const FORMAL_LAKEFILE = 'name = "fixture"\ndefaultTargets = ["Formal"]\n\n[[lean_lib]]\nname = "Formal"\nglobs = ["formal.+"]\n';
const DEFS = (prose) => `import Dep\n\n/-! # Gaps: ${prose} -/\n\n/-- Division: ${prose}. -/\ndef Div : Prop := ∀ a b : Nat, b ≠ 0 → a / b = a / b\n`;
const SPEC_BASE = 'import Dep\n\n/-! Each `#print axioms` below has a pending guard. -/\n\nrecall Dep.foo (n : Nat) (h : 0 < n) :\n    n ≠ 0 ∧ Div\n\n#print axioms Dep.foo\n/- Axiom guard (pending): propext. -/\n';
const SPEC_HEAD = `import Dep\n\n/-! Each \`#print axioms\` below is checked by \`#guard_msgs\`. -/\n\nrecall Dep.foo (n : Nat)\n    (h : 0 < n) :\n    n ≠ 0 ∧ Div\n\n${GUARD('Dep.foo')}/- Axiom guard: propext, Classical.choice, Quot.sound. -/\n`;
const PROOF_BASE = 'import Dep\n\ntheorem Dep.foo (n : Nat) (h : 0 < n) : n ≠ 0 ∧ Div := by\n  sorry\n';
const PROOF_HEAD = 'import Dep\nimport formal.proofs.Lemmas.L\n\ntheorem Dep.foo (n : Nat) (h : 0 < n) : n ≠ 0 ∧ Div := by\n  exact ⟨by omega, helper⟩\n';
const TRUSTED_NEW = 'import Dep\n\nnamespace Gap\n\n/-- Accepted assumption, `gap-div` (owner ruling): division is division. -/\naxiom div_spec : Div\n\nend Gap\n';
const BASE_FILES = {
  'formal/specs/Defs/Gaps.lean': DEFS('open'), 'formal/specs/Specs/A.lean': SPEC_BASE, 'formal/proofs/A.lean': PROOF_BASE,
  'formal/trusted/Sha.lean': 'import Dep\n\n/-- Earlier trusted axiom. -/\naxiom sha_spec : True\n', 'formal/extraction/Ext.lean': 'def x := 1\n',
};
const HEAD_FILES = {
  'formal/specs/Defs/Gaps.lean': DEFS('accepted'), 'formal/specs/Specs/A.lean': SPEC_HEAD, 'formal/proofs/A.lean': PROOF_HEAD,
  'formal/proofs/Lemmas/L.lean': 'import Dep\n\ntheorem helper : True := trivial\n', 'formal/trusted/Gaps.lean': TRUSTED_NEW,
};
const OLEANS = 'all';
const record = (fields = {}) => ({ id: 'gap-div', kind: 'external', source: { symbol: 'Nat.div', commit: 'c' }, model: { symbol: 'Gap.div_spec', sha256: '0'.repeat(64) },
  claimedBehaviour: 'division', reason: 'no model', affectedRoots: [], evidence: [], status: 'assumption-accepted', decision: { by: 'owner', at: '2026-11-18', evidence: 'ruling' }, ...fields });
const EXTERNALS = (...records) => ({ schema: 'fvs/auto-externals', schemaVersion: 1, records });

// Commits BASE_FILES (the merged spec), then the head files on top, and writes the run state.
// `merged` is the spec merge commit, `tip` the proof head.
// `sub` puts the Lean project in a folder of the repository, and `base` replaces the merged spec's files.
function layered({ head = HEAD_FILES, base = BASE_FILES, remove = [], lakefile = FORMAL_LAKEFILE, externals = EXTERNALS(record()), recorded = false, sub = '', dsl = false, manifestExtra = [] } = {}) {
  const fx = fixture({ spec: 'import Dep\n', sub, dsl, manifestExtra, files: { ...base, ...(dsl ? { 'lakefile.lean': 'import Lake\nopen Lake DSL\n\npackage fixture\n' } : { 'lakefile.toml': lakefile }) } });
  const merged = fx.commit;
  for (const [name, text] of Object.entries(head)) write(path.join(fx.lean, name), text);
  for (const name of remove) fs.rmSync(path.join(fx.lean, name));
  git(fx.repo, 'add', '-A');
  git(fx.repo, 'commit', '-q', '--allow-empty', '-m', 'proofs');
  const state = path.join(fx.repo, '.formalising', 'auto-fv');
  if (externals) write(path.join(state, 'externals.json'), JSON.stringify(externals));
  if (recorded) write(path.join(state, 'specs.json'), JSON.stringify({ schema: 'fvs/auto-specs', schemaVersion: 1, prs: [{ kind: 'spec', merged: true, mergeCommit: merged, recordedAt: '2026-11-17T00:00:00Z' }] }));
  return { ...fx, merged, tip: git(fx.repo, 'rev-parse', 'HEAD') };
}
// Records the spec merge in the run state, so that a check against that commit is the one the engine counts.
function recordMerge(fx, commit = fx.commit) {
  write(path.join(fx.repo, '.formalising', 'auto-fv', 'specs.json'), JSON.stringify({ schema: 'fvs/auto-specs', schemaVersion: 1, prs: [{ kind: 'spec', merged: true, mergeCommit: commit, recordedAt: '2026-11-17T00:00:00Z' }] }));
}
const checkTip = (fx, options = {}) => check(fx, { commit: fx.tip, args: ['--spec-base', fx.merged], oleans: OLEANS, ...options });
const noBuild = (fx) => assert.equal(fs.existsSync(path.join(fx.stub, 'build-cwd')), false, 'no build ran');
const firstProblem = (result) => result.json.integrity.problems[0];
const library = () => import(pathToFileURL(SCRIPT).href);

describe('the merged spec: changes that are allowed', () => {
  test('guard blocks, docstring and prose edits, a reflowed statement, a new accepted Trusted file and proofs are accepted', () => {
    const fx = layered();
    const result = checkTip(fx);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.json.label, LABEL);
    assert.equal(result.json.specBase, fx.merged);
    assert.deepEqual(result.json.integrity.problems, []);
    assert.deepEqual(result.json.integrity.ties, [{ file: 'formal/trusted/Gaps.lean', axiom: 'div_spec', record: 'gap-div' }]);
    assert.match(result.stderr, /accepted assumption: axiom div_spec \(formal\/trusted\/Gaps\.lean\) is tied to externals record gap-div/);
    assert.match(result.stderr, new RegExp(`spec base ${fx.merged}`));
  });

  test('stdout holds the JSON result and nothing else; the report goes to stderr; the receipt keeps its place', () => {
    const fx = layered();
    const result = checkTip(fx);
    assert.equal(`${JSON.stringify(JSON.parse(result.stdout), null, 2)}\n`, result.stdout, 'stdout is exactly one JSON object');
    assert.equal(Object.hasOwn(result.json, 'report'), false);
    assert.equal(result.json.receipt, path.join(fx.receipts, `${fx.tip}.json`));
    assert.ok(fs.existsSync(result.json.receipt));
    assert.match(result.stderr, new RegExp(`^${LABEL.replace(/[()]/g, '\\$&')}\\ncommit ${fx.tip}`));
    assert.doesNotMatch(result.stdout, /spec base/);
    const refused = check(fx, { commit: 'deadbeef' });
    assert.equal(refused.json.code, 'commit-not-found');
    assert.match(refused.stderr, /refused \(commit-not-found\)/);
  });

  test('the recorded spec merge is used when no --spec-base is given', () => {
    const fx = layered({ recorded: true });
    const result = check(fx, { commit: fx.tip, oleans: OLEANS, noBase: true });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.json.specBase, fx.merged);
    assert.equal(result.json.integrity.compared, true);
  });

  test('without a spec base a build is not an acceptance: its own label, a non-zero exit, and the report says why', () => {
    const fx = layered();
    const result = check(fx, { commit: fx.tip, oleans: OLEANS, noBase: true });
    assert.equal(result.json.accepted, false);
    assert.equal(result.json.label, 'built, integrity not checked');
    assert.equal(result.json.code, 'unchecked');
    assert.equal(result.status, 1, 'exit 0 is only for an acceptance');
    assert.equal(result.json.specBase, null);
    assert.equal(result.json.integrity.compared, false);
    assert.match(result.stderr, /^built, integrity not checked\n/);
    assert.match(result.stderr, /not compared with a merged spec and this is not an acceptance/);
    assert.doesNotMatch(result.stderr, /accepted \(build check\)/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(fx.receipts, `${fx.tip}.json`), 'utf8')).accepted, false);
    // A build that fails still says it failed, base or no base.
    const failing = check(fx, { commit: fx.tip, oleans: [], noBase: true, status: 1, out: 'error: Specs/A.lean:6:0: unsolved goals\n' });
    assert.match(failing.json.label, /^build check failed: Specs\/A\.lean:6/);
    assert.equal(failing.json.code, 'failed');
  });
});

test('a guard added below an indented statement does not change the statement', async () => {
  const { checkIntegrity, memoryTree } = await library();
  const lake = 'defaultTargets = ["Foo"]\n[[lean_lib]]\nname = "Foo"\nglobs = ["Foo.+"]\n';
  const spec = (body) => memoryTree({ 'lakefile.toml': lake, 'Foo/S.lean': `namespace N\n  recall foo (n : Nat) :\n      n = n\n${body}end N\n` });
  const run = (body) => checkIntegrity({ base: spec('  #print axioms foo\n'), head: spec(body) }).problems;
  assert.deepEqual(run('  /-- [propext] -/\n  #guard_msgs in\n  #print axioms foo\n'), []);
  assert.equal(run('  #print axioms foo\n').length, 0);
  assert.equal(run('  #eval 1\n')[0].kind, 'statement-changed', 'in an indented layout a statement runs to the next line in column 0');
});

describe('the merged spec: changes that are refused', () => {
  // A refusal is a failed verdict: exit 1, a receipt that says not accepted, and no build.
  const refusedAs = (result, fx, kind, file, statement) => {
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.json.accepted, false);
    assert.match(result.json.label, /^build check failed: /);
    const problem = firstProblem(result);
    assert.equal(problem.kind, kind);
    assert.equal(problem.file, file);
    assert.equal(problem.statement, statement);
    assert.ok(result.json.label.includes(file), 'the label names the file');
    noBuild(fx);
    const receipt = JSON.parse(fs.readFileSync(path.join(fx.receipts, `${fx.tip}.json`), 'utf8'));
    assert.equal(receipt.accepted, false);
    assert.equal(receipt.build, null);
    assert.equal(receipt.integrity.problems[0].kind, kind);
  };

  test('a weakened hypothesis in a recalled statement', () => {
    const fx = layered({ head: { ...HEAD_FILES, 'formal/specs/Specs/A.lean': SPEC_HEAD.replace('(h : 0 < n)', '(h : 0 ≤ n)') } });
    const result = checkTip(fx);
    refusedAs(result, fx, 'statement-changed', 'formal/specs/Specs/A.lean', 'Dep.foo');
    assert.match(firstProblem(result).detail, /0 < n/);
    assert.match(firstProblem(result).detail, /0 ≤ n/);
  });

  test('a dropped hypothesis, a changed conclusion and a removed recall', () => {
    for (const [change, kind] of [[(t) => t.replace('(h : 0 < n)', ''), 'statement-changed'], [(t) => t.replace('n ≠ 0 ∧ Div', 'n ≠ 0'), 'statement-changed'],
      [(t) => t.replace(/recall[\s\S]*?Div\n/, ''), 'statement-removed']]) {
      const fx = layered({ head: { ...HEAD_FILES, 'formal/specs/Specs/A.lean': change(SPEC_HEAD) } });
      const result = checkTip(fx);
      assert.equal(result.json.accepted, false, kind);
      assert.equal(firstProblem(result).kind, kind);
    }
  });

  test('a changed Defs body, even with a docstring edit beside it', () => {
    const fx = layered({ head: { ...HEAD_FILES, 'formal/specs/Defs/Gaps.lean': DEFS('accepted').replace('b ≠ 0 → a / b', 'b ≠ 1 → a / b') } });
    refusedAs(checkTip(fx), fx, 'frozen-file-changed', 'formal/specs/Defs/Gaps.lean', 'Div');
  });

  test('a changed extraction file, a removed Trusted file, a changed lakefile and a new Defs file', () => {
    const cases = [[{ 'formal/extraction/Ext.lean': 'def x := 2\n' }, [], 'frozen-file-changed'], [{}, ['formal/trusted/Sha.lean'], 'frozen-file-removed'],
      [{ 'lakefile.toml': `${FORMAL_LAKEFILE}\n# note\n` }, [], 'frozen-file-changed'], [{ 'formal/specs/Defs/More.lean': 'def y := 1\n' }, [], 'frozen-file-added']];
    for (const [change, remove, kind] of cases) {
      const result = checkTip(layered({ head: { ...HEAD_FILES, ...change }, remove }));
      assert.equal(result.json.accepted, false, kind);
      assert.equal(firstProblem(result).kind, kind, JSON.stringify(change));
    }
  });

  test('comments, docstrings and guards are free in a frozen file; spacing, indentation and strings are not', async () => {
    const { checkIntegrity, memoryTree } = await library();
    const file = 'formal/specs/Defs/K.lean';
    const run = (text) => checkIntegrity({ base: memoryTree({ [file]: 'def k : String := "ab"\n' }), head: memoryTree({ [file]: text }) }).problems;
    assert.equal(run('def k : String := "ab"\n').length, 0);
    assert.equal(run('def k : String := "ab"   -- note\n').length, 0, 'a trailing comment');
    assert.equal(run('/- header -/\n-- a line\ndef k : String := "ab"\n\n/- end -/\n').length, 0, 'comment lines and blank lines');
    assert.equal(run('/-- A docstring. -/\ndef k : String := "ab"\n#print axioms k\n').length, 0, 'a docstring and a guard');
    assert.equal(run('def k : String := "ac"\n')[0].kind, 'frozen-file-changed');
    assert.equal(run('deffk : String := "ab"\n')[0].kind, 'frozen-file-changed');
    assert.equal(run('def  k : String := "ab"\n')[0].kind, 'frozen-file-changed', 'spacing between tokens counts');
    assert.equal(run('def k : String :=\n  "ab"\n')[0].kind, 'frozen-file-changed', 'a reflowed line counts');
  });

  test('a comment is a token boundary: P/- c -/Q is not the identifier PQ, in a frozen file or in a statement', async () => {
    const { checkIntegrity, memoryTree } = await library();
    const frozen = 'formal/specs/Defs/K.lean';
    const inFrozen = (was, now) => checkIntegrity({ base: memoryTree({ [frozen]: was }), head: memoryTree({ [frozen]: now }) }).problems.map((p) => p.kind);
    assert.deepEqual(inFrozen('def a := f x\n', 'def a := f/- sep -/x\n'), ['frozen-file-changed'], 'a comment inside a line counts by its width, as the spaces it replaces');
    assert.deepEqual(inFrozen('def a := f x -- one\n', 'def a := f x -- another\n'), [], 'a comment at the end of a line is free');
    assert.deepEqual(inFrozen('def a := f/- sep -/x\n', 'def a := fx\n'), ['frozen-file-changed'], 'deleting the comment joins two tokens into one identifier');
    assert.deepEqual(inFrozen('def a := fx\n', 'def a := f/- sep -/x\n'), ['frozen-file-changed']);
    const spec = 'formal/specs/Specs/S.lean';
    const inSpec = (was, now) => checkIntegrity({ base: memoryTree({ [spec]: `recall Dep.foo : ${was}\n` }), head: memoryTree({ [spec]: `recall Dep.foo : ${now}\n` }) }).problems.map((p) => [p.kind, p.statement]);
    assert.deepEqual(inSpec('P Q', 'P/- sep -/Q'), []);
    assert.deepEqual(inSpec('P/- sep -/Q', 'PQ'), [['statement-changed', 'Dep.foo']]);
    assert.deepEqual(inSpec('PQ', 'P/- sep -/Q'), [['statement-changed', 'Dep.foo']]);
  });

  test('indentation is part of a frozen file: an assignment moved into a do branch is a change', async () => {
    const { checkIntegrity, memoryTree } = await library();
    const file = 'formal/extraction/F.lean';
    const program = (indent) => `def f (c : Bool) : Id Nat := do\n  let mut x := 0\n  if c then\n    x := 1\n${indent}x := 2\n  return x\n`;
    const run = (now) => checkIntegrity({ base: memoryTree({ [file]: program('  ') }), head: memoryTree({ [file]: now }) }).problems.map((p) => [p.kind, p.file]);
    assert.deepEqual(run(program('  ')), []);
    assert.deepEqual(run(program('    ')), [['frozen-file-changed', file]], 'the same tokens, another program');
    assert.deepEqual(run(`${program('  ')}\n-- a trailing note\n`), []);
  });

  test('a recalled statement may be reflowed; the code around it may not', async () => {
    const { checkIntegrity, memoryTree } = await library();
    const spec = 'formal/specs/Specs/S.lean';
    const run = (was, now) => checkIntegrity({ base: memoryTree({ [spec]: was }), head: memoryTree({ [spec]: now }) }).problems.map((p) => p.kind);
    const base = 'import Dep\n\nrecall Dep.foo (n : Nat) (h : 0 < n) :\n    n ≠ 0\n\ndef k := 1\n';
    assert.deepEqual(run(base, 'import Dep\n\nrecall Dep.foo (n : Nat)\n  (h : 0 < n)\n  : n ≠ 0 -- reflowed\n\ndef k := 1\n'), []);
    assert.deepEqual(run(base, base.replace('def k := 1', 'def k :=  1')), ['spec-code-changed'], 'spacing outside a statement counts');
    assert.deepEqual(run(base, base.replace('n ≠ 0', 'n ≠ 1')), ['statement-changed']);
  });

  test('an axiom is identified by its name and its type, not counted: swapping one for another is an addition', async () => {
    const { checkIntegrity, memoryTree } = await library();
    const file = 'formal/proofs/P.lean';
    const run = (was, now) => checkIntegrity({ base: memoryTree({ [file]: was }), head: memoryTree({ [file]: now }) }).problems.map((p) => [p.kind, p.token, p.statement]);
    const harmless = 'import Dep\n\naxiom harmless : True\n';
    assert.deepEqual(run(harmless, harmless.replace('import Dep\n', 'import Dep\n-- reflowed\n')), [], 'the same axiom stays');
    assert.deepEqual(run(harmless, 'import Dep\n\naxiom escape : False\n'), [['forbidden-added', 'axiom', 'escape']], 'equal count, another axiom');
    assert.deepEqual(run(harmless, 'import Dep\n\naxiom harmless : False\n'), [['forbidden-added', 'axiom', 'harmless']], 'the same name with a stronger type');
    assert.deepEqual(run(harmless, `${harmless}axiom harmless : True\n`).length, 1, 'a second copy is an addition');
    const aeneas = 'axiom\n  core.f\n  : Result Nat\n';
    assert.deepEqual(run(aeneas, aeneas), [], 'an axiom with its name on the next line');
    assert.deepEqual(run(aeneas, aeneas.replace('Result Nat', 'False')), [['forbidden-added', 'axiom', 'core.f']]);
  });

  test('a forbidden word is identified by its declaration: a native_decide moved to another declaration is an addition', async () => {
    const { checkIntegrity, memoryTree } = await library();
    const file = 'formal/proofs/P.lean';
    const run = (was, now) => checkIntegrity({ base: memoryTree({ [file]: was }), head: memoryTree({ [file]: now }) }).problems.map((p) => [p.kind, p.token, p.statement]);
    const was = 'import Dep\n\ntheorem a : True := by native_decide\ntheorem b : True := trivial\n';
    assert.deepEqual(run(was, was), []);
    assert.deepEqual(run(was, 'import Dep\n\ntheorem a : True := trivial\ntheorem b : True := by native_decide\n'), [['forbidden-added', 'native_decide', 'b']], 'the count is one before and one now');
    assert.deepEqual(run(was, 'import Dep\n\ntheorem a : True := by sorry\ntheorem b : True := trivial\n'), [['forbidden-added', 'sorry', 'a']], 'one word swapped for another in place');
    assert.deepEqual(run('import Dep\n\ntheorem a : True := by sorry\n', 'import Dep\n\ntheorem a : True := by sorry\n'), [], 'an old sorry stays an old sorry');
  });

  test('a new Trusted axiom with no accepted externals record', () => {
    for (const externals of [null, EXTERNALS(), EXTERNALS(record({ status: 'open', decision: null })), EXTERNALS(record({ id: 'other' }))]) {
      const fx = layered({ externals });
      const result = checkTip(fx);
      refusedAs(result, fx, 'trusted-axiom-untied', 'formal/trusted/Gaps.lean', 'div_spec');
      assert.match(firstProblem(result).detail, /assumption-accepted/);
    }
  });

  test('a record ties one axiom only, and a new Trusted file holds nothing but axioms', () => {
    const twice = `${TRUSTED_NEW}\n/-- Same record, \`gap-div\`. -/\naxiom div_again : Div\n`;
    const fx = layered({ head: { ...HEAD_FILES, 'formal/trusted/Gaps.lean': twice } });
    assert.match(firstProblem(checkTip(fx)).detail, /already tied to axiom div_spec/);
    const other = layered({ head: { ...HEAD_FILES, 'formal/trusted/Gaps.lean': TRUSTED_NEW.replace('end Gap', 'def helper := 1\n\nend Gap') } });
    assert.equal(firstProblem(checkTip(other)).kind, 'trusted-file-extra-code');
  });

  test('an axiom outside Trusted, sorry, admit, native_decide and bv_decide that a proof adds', () => {
    const cases = [['axiom', 'axiom bad : False\n', 'bad'], ['sorry', 'theorem t : True := by sorry\n', 't'], ['admit', 'theorem t : True := by admit\n', 't'],
      ['native_decide', 'theorem t : 1 = 1 := by native_decide\n', 't'], ['bv_decide', 'theorem t : 1 = 1 := by bv_decide\n', 't']];
    for (const [token, line, name] of cases) {
      const fx = layered({ head: { ...HEAD_FILES, 'formal/proofs/Lemmas/L.lean': `import Dep\n${line}` } });
      const result = checkTip(fx);
      assert.equal(result.json.accepted, false, token);
      const problem = firstProblem(result);
      assert.deepEqual([problem.kind, problem.token, problem.file, problem.statement], ['forbidden-added', token, 'formal/proofs/Lemmas/L.lean', name], token);
      noBuild(fx);
    }
  });

  test('the same words in a comment, a docstring or a string are not additions', () => {
    const lemma = 'import Dep\n\n/-- Never `sorry`, `admit`, `native_decide` or `axiom`. -/\n-- sorry\ntheorem helper : "sorry" = "sorry" := rfl\n';
    const fx = layered({ head: { ...HEAD_FILES, 'formal/proofs/Lemmas/L.lean': lemma } });
    assert.equal(checkTip(fx).json.accepted, true);
  });

  test('a spec file added, or removed, since the merged spec', () => {
    const added = layered({ head: { ...HEAD_FILES, 'formal/specs/Specs/B.lean': 'import Dep\n\nrecall Dep.bar : True\n' } });
    assert.equal(firstProblem(checkTip(added)).kind, 'spec-file-added');
    assert.equal(firstProblem(checkTip(layered({ remove: ['formal/specs/Specs/A.lean'] }))).kind, 'spec-file-removed');
  });

  test('code outside the recalled statements that changes what they mean', () => {
    const fx = layered({ head: { ...HEAD_FILES, 'formal/specs/Specs/A.lean': SPEC_HEAD.replace('recall', 'local notation "Div" => False\n\nrecall') } });
    assert.equal(firstProblem(checkTip(fx)).kind, 'spec-code-changed');
  });

  test('a failed verdict replaces an accepted receipt that an earlier run left for the same commit', () => {
    const fx = layered({ recorded: true, head: { ...HEAD_FILES, 'formal/specs/Specs/A.lean': SPEC_HEAD.replace('0 < n', '0 ≤ n') } });
    assert.equal(check(fx, { commit: fx.tip, oleans: OLEANS, args: ['--spec-base', fx.tip] }).json.accepted, true, 'held to itself, nothing differs');
    const receiptFile = path.join(fx.receipts, `${fx.tip}.json`);
    assert.equal(JSON.parse(fs.readFileSync(receiptFile, 'utf8')).accepted, true);
    assert.equal(checkTip(fx).json.accepted, false);
    assert.equal(JSON.parse(fs.readFileSync(receiptFile, 'utf8')).accepted, false);
  });

  test('a lakefile added below the root does not hide the folder it sits in', () => {
    const sorryLemma = 'import Dep\ntheorem t : True := by sorry\n';
    const proofs = layered({ head: { ...HEAD_FILES, 'formal/proofs/lakefile.toml': 'name = "other"\n', 'formal/proofs/Lemmas/L.lean': sorryLemma } });
    const found = checkTip(proofs).json.integrity.problems.map((p) => [p.kind, p.file]);
    assert.deepEqual(found, [['forbidden-added', 'formal/proofs/Lemmas/L.lean'], ['frozen-file-added', 'formal/proofs/lakefile.toml']]);
    const trusted = layered({ head: { ...HEAD_FILES, 'formal/trusted/x/lakefile.toml': 'name = "other"\n', 'formal/trusted/x/Evil.lean': 'import Dep\naxiom evil : False\n' } });
    const result = checkTip(trusted);
    assert.equal(result.json.accepted, false);
    assert.ok(result.json.integrity.problems.some((p) => p.kind === 'frozen-file-added' && p.file === 'formal/trusted/x/lakefile.toml'));
    assert.ok(result.json.integrity.problems.some((p) => p.kind === 'trusted-axiom-untied' && p.statement === 'evil'), 'the axiom below it is still judged');
    noBuild(trusted);
  });

  test('a folder with a lakefile of its own in the merged spec stays out of the comparison', async () => {
    const { checkIntegrity, memoryTree } = await library();
    const lake = 'defaultTargets = ["Foo"]\n[[lean_lib]]\nname = "Foo"\nglobs = ["Foo.+"]\n';
    const tree = (other) => memoryTree({ 'lakefile.toml': lake, 'vendor/other/lakefile.toml': 'name = "other"\n', 'vendor/other/X.lean': other });
    assert.deepEqual(checkIntegrity({ base: tree('recall y : True\n'), head: tree('recall y : False\naxiom z : False\n') }).problems, [], 'another Lake project is not this project');
  });

  test('a folder with a lakefile of its own that the build reaches is judged like any other', async () => {
    const { checkIntegrity, memoryTree } = await library();
    const lake = 'defaultTargets = ["Foo"]\n[[lean_lib]]\nname = "Foo"\nglobs = ["Foo.+"]\n';
    const tree = (files, lakefile = true) => memoryTree({ 'lakefile.toml': lake, ...(lakefile ? { 'Foo/Sub/lakefile.toml': 'name = "sub"\n' } : {}), 'Foo/Sub/X.lean': 'def x := 1\n', ...files });
    const base = tree({ 'Foo/P.lean': 'def p := 1\n' });
    const added = checkIntegrity({ base, head: tree({ 'Foo/P.lean': 'import Foo.Sub.Evil\ndef p := 1\n', 'Foo/Sub/Evil.lean': 'axiom evil : False\n' }) });
    assert.deepEqual(added.problems.map((p) => [p.kind, p.file, p.statement]), [['forbidden-added', 'Foo/Sub/Evil.lean', 'evil']], 'the glob reaches Foo/Sub, so the nested lakefile hides nothing');
    const unlocked = checkIntegrity({ base, head: tree({ 'Foo/P.lean': 'def p := 1\n', 'Foo/Sub/X.lean': 'theorem t : True := by sorry\n' }, false) });
    assert.deepEqual(unlocked.problems.map((p) => [p.kind, p.token, p.file]), [['forbidden-added', 'sorry', 'Foo/Sub/X.lean']], 'removing the nested lakefile does not hide the folder either');
    assert.deepEqual(checkIntegrity({ base, head: tree({ 'Foo/P.lean': 'def p := 1\n' }) }).problems, [], 'unchanged, a reached nested folder adds nothing');
  });

  test('source that a naive reader would lose track of in does not hide a sorry', () => {
    const hidden = 'theorem t : True := by sorry\ndef u := "x"\n';
    for (const [name, prefix] of [['a raw string that ends in a backslash', 'def s := r"\\"\n'], ['an escaped quote as a character', "def c : Char := '\\\"'\n"], ['a raw string with hashes', 'def s := r#"a "quoted" b"#\n']]) {
      const fx = layered({ head: { ...HEAD_FILES, 'formal/proofs/Lemmas/L.lean': `import Dep\n${prefix}${hidden}` } });
      const problem = firstProblem(checkTip(fx));
      assert.deepEqual([problem?.kind, problem?.token, problem?.statement], ['forbidden-added', 'sorry', 't'], name);
    }
  });

  test('a prime inside an identifier does not start a character literal', async () => {
    const { stripLean } = await library();
    assert.match(stripLean("def a'b' := sorry\n").code, /sorry/);
    assert.match(stripLean("theorem t (h' : P) (k' : Q) : True := sorry\n").code, /sorry/);
    assert.doesNotMatch(stripLean("def c := 'a' ++ \"sorry\" ++ r\"sorry\"\n").code, /sorry/);
  });

  test('strings are compared exactly: spacing inside one counts, and text that looks like a guard is not removed', async () => {
    const { checkIntegrity, memoryTree } = await library();
    const file = 'formal/specs/Defs/K.lean';
    const run = (was, now) => checkIntegrity({ base: memoryTree({ [file]: `def k : String := ${was}\n` }), head: memoryTree({ [file]: `def k : String := ${now}\n` }) }).problems.map((p) => p.kind);
    assert.deepEqual(run('"a  b"', '"a b"'), ['frozen-file-changed']);
    assert.deepEqual(run('"#print axioms x"', '""'), ['frozen-file-changed']);
    assert.deepEqual(run('r"a  b"', 'r"a b"'), ['frozen-file-changed']);
    assert.deepEqual(run('"a  b"', '"a  b"   -- same'), []);
  });

  test('an axiom that starts a line is counted even when the comment reader would skip it', async () => {
    const { checkIntegrity, memoryTree } = await library();
    const lake = 'defaultTargets = ["Foo"]\n[[lean_lib]]\nname = "Foo"\nglobs = ["Foo.+"]\n';
    const tree = (files) => memoryTree({ 'lakefile.toml': lake, ...files });
    const added = checkIntegrity({ base: tree({ 'Foo/P.lean': 'def p := 1\n' }), head: tree({ 'Foo/P.lean': 'def p := 1\n/- never closed\naxiom bad : False\n' }) });
    assert.deepEqual(added.problems.map((p) => [p.kind, p.token, p.statement]), [['forbidden-added', 'axiom', 'bad']]);
    const trusted = checkIntegrity({ base: tree({ 'Foo/P.lean': 'def p := 1\n' }), head: tree({ 'Foo/P.lean': 'def p := 1\n', 'Foo/Trusted/T.lean': '/- never closed\n/-- `gap-div` -/\naxiom sneaky : False\n' }), externals: () => [record()] });
    assert.ok(trusted.problems.some((p) => p.kind === 'trusted-axiom-untied' && p.statement === 'sneaky'));
    const prose = checkIntegrity({ base: tree({ 'Foo/D.lean': '/-- Gaps. -/\ndef d := 1\n' }), head: tree({ 'Foo/D.lean': '/-- Gaps: one\naxiom per `Prop` is asserted. -/\ndef d := 1\n' }) });
    assert.deepEqual(prose.problems, [], 'docstring prose that starts a line with the word is not a declaration');
  });

  test('a Lean file or lakefile that names debug.skipKernelTC or addDeclWithoutChecking is refused before any build', async () => {
    const proofs = (text) => ({ ...HEAD_FILES, 'formal/proofs/Lemmas/L.lean': `import Dep\n${text}` });
    for (const [name, text, token] of [
      ['the option in front of a theorem', 'set_option debug.skipKernelTC true in\ntheorem helper : 1 = 2 := by decide\n', 'debug.skipKernelTC'],
      ['the option with other spacing', 'set_option   debug.skipKernelTC   true\ntheorem helper : True := trivial\n', 'debug.skipKernelTC'],
      ['the option in a comment', '/- set_option debug.skipKernelTC true -/\ntheorem helper : True := trivial\n', 'debug.skipKernelTC'],
      ['the option as a string', 'def o : String := "debug.skipKernelTC"\ntheorem helper : True := trivial\n', 'debug.skipKernelTC'],
      ['the function in a command', 'open Lean Elab Command in\nelab "evil" : command => modifyEnv fun e => e.addDeclWithoutChecking default\ntheorem helper : True := trivial\n', 'addDeclWithoutChecking'],
    ]) {
      const fx = layered({ head: proofs(text) });
      const result = checkTip(fx);
      assert.equal(result.status, 1, name);
      assert.deepEqual(result.json.integrity.problems.map((p) => [p.kind, p.token, p.file]), [['unchecked-declaration', token, 'formal/proofs/Lemmas/L.lean']], name);
      assert.match(result.json.label, /^build check failed: .*lets Lean accept a declaration without running its kernel/, name);
      noBuild(fx);
    }
    const { checkIntegrity, memoryTree } = await library();
    const lake = (extra) => `defaultTargets = ["Foo"]\n[[lean_lib]]\nname = "Foo"\nglobs = ["Foo.+"]\n${extra}`;
    const kinds = (files, base = null) => checkIntegrity({ base: base && memoryTree(base), head: memoryTree(files) }).problems.map((p) => [p.kind, p.file]);
    const same = { 'lakefile.toml': lake('moreLeanArgs = ["-Ddebug.skipKernelTC=true"]\n'), 'Foo/P.lean': 'def p := 1\n' };
    assert.deepEqual(kinds(same, same), [['unchecked-declaration', 'lakefile.toml']], 'a lakefile that sets it, unchanged since the merged spec');
    assert.deepEqual(kinds({ 'lakefile.lean': 'import Lake\nopen Lake DSL\n\npackage p where\n  moreLeanArgs := #["-Ddebug.skipKernelTC=true"]\n', 'Foo/P.lean': 'def p := 1\n' }),
      [['unchecked-declaration', 'lakefile.lean']], 'a lakefile.lean, with no merged spec to compare with');
    const old = { 'lakefile.toml': lake(''), 'Foo/P.lean': 'set_option debug.skipKernelTC true\ndef p := 1\n' };
    assert.deepEqual(kinds(old, old), [['unchecked-declaration', 'Foo/P.lean']], 'the same text in the merged spec itself is refused too');
    assert.deepEqual(kinds({ 'lakefile.toml': lake(''), 'Foo/P.lean': 'def p := 1\n', '.lake/packages/dep/Dep.lean': 'set_option debug.skipKernelTC true\n', 'README.md': 'debug.skipKernelTC\n' }), [], 'a prebuilt package and a file that is not Lean are not read');
  });

  // A package inside the repository is built from the commit's own files, and the Lean-level comparison does
  // not read its constants, so the whole package has to be the merged spec's own.
  describe('a path package inside the repository', () => {
    const LOCAL = { type: 'path', name: 'local', dir: 'vendor/local', inherited: false, configFile: 'lakefile.toml' };
    const INNER = { 'vendor/local/lakefile.toml': 'name = "local"\n', 'vendor/local/Local.lean': 'def Local.good : Prop := False\n', 'vendor/local/data/table.txt': 'one\n' };
    const withPackage = (head = {}, options = {}) => layered({ manifestExtra: [LOCAL], base: { ...BASE_FILES, ...INNER }, head: { ...HEAD_FILES, ...head }, ...options });

    test('one that is the merged spec’s own, file for file, is accepted, and the receipt names its tree', () => {
      const fx = withPackage();
      const result = checkTip(fx);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.json.integrity.pathPackages, [{ name: 'local', dir: 'vendor/local', tree: git(fx.repo, 'rev-parse', `${fx.tip}:vendor/local`) }]);
    });

    test('a changed Lean file, a changed file that is not Lean, an added and a removed file are each refused before any build', () => {
      for (const [name, head, remove] of [
        ['a Lean file', { 'vendor/local/Local.lean': 'def Local.good : Prop := True\n' }, []],
        ['a file that is not Lean', { 'vendor/local/data/table.txt': 'two\n' }, []],
        ['an added file', { 'vendor/local/Extra.lean': 'def Local.extra := 1\n' }, []],
        ['a removed file', {}, ['vendor/local/data/table.txt']],
      ]) {
        const fx = withPackage(head, { remove });
        const result = checkTip(fx);
        assert.equal(result.status, 1, `${name}: ${result.stderr}`);
        assert.deepEqual(result.json.integrity.problems.map((p) => [p.kind, p.file]), [['path-package-changed', 'vendor/local/']], name);
        assert.match(result.json.label, /the dependency local is a package inside the commit \(vendor\/local\/\) and differs from the merged spec; .*the whole package must be the merged spec's own/, name);
        noBuild(fx);
      }
    });

    test('one that the merged spec lacks, or whose folder is gone, is refused too', () => {
      const added = withPackage({}, { base: BASE_FILES, head: { ...HEAD_FILES, ...INNER } });
      const problems = (result) => result.json.integrity.problems.filter((p) => p.kind === 'path-package-changed');
      assert.match(problems(checkTip(added))[0]?.detail ?? '', /is not in the merged spec/, 'the lakefile it adds is refused as well, first');
      const gone = layered({ manifestExtra: [LOCAL], base: { ...BASE_FILES, ...INNER }, head: HEAD_FILES, remove: Object.keys(INNER) });
      assert.match(problems(checkTip(gone))[0]?.detail ?? '', /is gone since the merged spec/);
    });

    test('a package that another package requires is compared as well, by its path below the project', () => {
      const SUB = { type: 'path', name: 'sub', dir: 'vendor/local/../sub', inherited: true, configFile: 'lakefile.toml' };
      const files = { ...INNER, 'vendor/sub/lakefile.toml': 'name = "sub"\n', 'vendor/sub/Sub.lean': 'def Sub.x := 1\n' };
      const make = (head) => layered({ manifestExtra: [LOCAL, SUB], base: { ...BASE_FILES, ...files }, head: { ...HEAD_FILES, ...head } });
      const same = checkTip(make({}));
      assert.equal(same.status, 0, same.stderr);
      assert.deepEqual(same.json.integrity.pathPackages.map((p) => [p.name, p.dir]), [['local', 'vendor/local'], ['sub', 'vendor/sub']]);
      const changed = checkTip(make({ 'vendor/sub/Sub.lean': 'def Sub.x := 2\n' }));
      assert.deepEqual(changed.json.integrity.problems.map((p) => [p.kind, p.file]), [['path-package-changed', 'vendor/sub/']]);
    });

    test('a path package that is not a folder below the Lean project cannot be compared and is refused', () => {
      const up = { type: 'path', name: 'up', dir: '../vendor/up', inherited: false, configFile: 'lakefile.toml' };
      const result = checkTip(layered({ sub: 'proj', manifestExtra: [up] }));
      assert.equal(result.status, 1, result.stderr);
      assert.deepEqual(result.json.integrity.problems.map((p) => p.kind), ['path-package-outside-project']);
    });

    test('one that Lake resolved but the committed manifest did not list is compared after the build', () => {
      const fx = withPackage({ 'vendor/local/Local.lean': 'def Local.good : Prop := True\n' }, { manifestExtra: [] });
      write(path.join(fx.stub, 'manifest-after'), JSON.stringify({ version: '1.1.0', packages: [LOCAL] }));
      const result = checkTip(fx);
      assert.equal(result.status, 1, result.stderr);
      assert.deepEqual(result.json.integrity.problems.map((p) => [p.kind, p.file]), [['path-package-changed', 'vendor/local/']]);
      const same = withPackage({}, { manifestExtra: [] });
      write(path.join(same.stub, 'manifest-after'), JSON.stringify({ version: '1.1.0', packages: [LOCAL] }));
      const accepted = checkTip(same);
      assert.equal(accepted.status, 0, accepted.stderr);
      assert.deepEqual(accepted.json.integrity.pathPackages.map((p) => p.name), ['local']);
    });

    test('with no merged spec nothing is compared with, and the build is not an acceptance', () => {
      const fx = withPackage({ 'vendor/local/Local.lean': 'def Local.good : Prop := True\n' });
      const result = check(fx, { commit: fx.tip, oleans: OLEANS, noBase: true });
      assert.equal(result.json.label, 'built, integrity not checked');
      assert.deepEqual(result.json.integrity.pathPackages, []);
    });
  });

  test('a project one folder below the repository root is compared by the same rules', () => {
    const fx = layered({ sub: 'proj' });
    const result = checkTip(fx);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.json.integrity.ties, [{ file: 'formal/trusted/Gaps.lean', axiom: 'div_spec', record: 'gap-div' }]);
    const weak = layered({ sub: 'proj', head: { ...HEAD_FILES, 'formal/specs/Specs/A.lean': SPEC_HEAD.replace('(h : 0 < n)', '(h : 0 ≤ n)') } });
    assert.equal(firstProblem(checkTip(weak)).kind, 'statement-changed');
    const frozen = layered({ sub: 'proj', head: { ...HEAD_FILES, 'formal/extraction/Ext.lean': 'def x := 2\n' } });
    assert.equal(firstProblem(checkTip(frozen)).kind, 'frozen-file-changed');
    const outside = layered({ sub: 'proj', lakefile: 'name = "fixture"\ndefaultTargets = ["Formal"]\n\n[[lean_lib]]\nname = "Formal"\nglobs = ["formal.specs.+"]\n' });
    assert.equal(firstProblem(checkTip(outside)).kind, 'not-covered-by-lean-lib');
  });
});

describe('extraction folders in a multi-crate run', () => {
  const LAYOUT = (...entries) => ({ folders: entries.filter((e) => e.endsWith('/')), files: entries.filter((e) => !e.endsWith('/')) });

  test('every folder whose name starts with Extraction is frozen, whatever follows it', async () => {
    const { isFrozen } = await library();
    for (const rel of ['formal/extraction/A.lean', 'Proj/Extraction/A.lean', 'formal/ExtractionCrates/Traits/A.lean', 'formal/extraction_hmac/A.lean']) assert.equal(isFrozen(rel), true, rel);
    for (const rel of ['formal/proofs/A.lean', 'formal/specs/Specs/A.lean', 'formal/extractions.lean']) assert.equal(isFrozen(rel), false, rel);
  });

  test('the publish folders and published files of the run state are frozen too', async () => {
    const { isFrozen, extractionLayout } = await library();
    const fx = layered({ sub: 'proj' });
    const at = (...parts) => path.join(fx.repo, 'proj', ...parts);
    // A crate's row carries a whole run (translation and publication, absolute paths) and may name publishDir.
    const state = { extraction: { run: {
      translation: { projectPath: at('Out', 'translation.json') },
      publication: [{ projectPath: at('Out', 'Main.lean') }, { projectPath: 'proj/Out/translation.json' }],
      units: [{ crate: 'a', translation: { projectPath: at('Lean', 'Traits', 'translation.json') }, publication: [{ projectPath: at('Lean', 'Traits', 'T.lean') }] },
        { crate: 'b', publishDir: 'proj/Lean/Hmac/' }, { crate: 'c', publishDir: 'elsewhere/Lean' }, { crate: 'd', publishDir: 'proj' }, { crate: 'e', publishDir: '../up' }, { crate: 'f' },
        { crate: 'g', translation: { projectPath: at('translation.json') } }],
    } } };
    const layout = extractionLayout(state, { root: fx.repo, top: fx.repo, prefix: 'proj' });
    assert.deepEqual(layout.folders, ['out/', 'lean/traits/', 'lean/hmac/'], 'a folder outside the project, the project itself and a missing one are left out');
    assert.deepEqual(layout.files, ['out/main.lean', 'out/translation.json', 'lean/traits/t.lean']);
    assert.equal(isFrozen('Lean/Hmac/Out.lean', layout), true);
    assert.equal(isFrozen('Out/Main.lean', layout), true);
    assert.equal(isFrozen('Out/Other.lean', layout), true, 'the folder of a published translation is frozen');
    assert.equal(isFrozen('Other/X.lean', layout), false);
    assert.deepEqual(extractionLayout(null, { root: fx.repo, top: fx.repo, prefix: '' }), { folders: [], files: [] });
    assert.deepEqual(extractionLayout({ extraction: { run: { units: 'x', publication: 7 } } }, { root: fx.repo, top: fx.repo, prefix: '' }), { folders: [], files: [] });
  });

  test('a change or an addition in a publish folder is refused, and an unbuilt output file is named', async () => {
    const { checkIntegrity, memoryTree } = await library();
    const lake = 'defaultTargets = ["Foo"]\n[[lean_lib]]\nname = "Foo"\nglobs = ["Foo.+"]\n';
    const layout = LAYOUT('lean/traits/', 'lean/hmac/');
    const tree = (files) => memoryTree({ 'lakefile.toml': lake, ...files });
    const base = tree({ 'Lean/Traits/T.lean': 'def t := 1\n', 'Lean/Hmac/H.lean': 'def h := 1\n' });
    const run = (files) => checkIntegrity({ base, head: tree({ 'Lean/Traits/T.lean': 'def t := 1\n', 'Lean/Hmac/H.lean': 'def h := 1\n', ...files }), layout }).problems.map((p) => [p.kind, p.file]);
    assert.deepEqual(run({ 'Lean/Hmac/H.lean': 'def h := 2\n' }).filter(([kind]) => kind !== 'not-covered-by-lean-lib'), [['frozen-file-changed', 'Lean/Hmac/H.lean']]);
    assert.deepEqual(run({ 'Lean/Traits/More.lean': 'def m := 1\n' }).filter(([kind]) => kind !== 'not-covered-by-lean-lib'), [['frozen-file-added', 'Lean/Traits/More.lean']]);
    assert.deepEqual(run({ 'Lean/Hmac/H.lean': 'def h := 1 -- note\n' }).filter(([kind]) => kind !== 'not-covered-by-lean-lib'), []);
    assert.deepEqual(run({ 'Lean/Hmac/H.lean': 'def  h := 1\n' }).filter(([kind]) => kind !== 'not-covered-by-lean-lib'), [['frozen-file-changed', 'Lean/Hmac/H.lean']], 'spacing counts');
    assert.ok(run({}).some(([kind, file]) => kind === 'not-covered-by-lean-lib' && file === 'Lean/Hmac/H.lean'), 'no glob reaches the output, so Lake would not compile it');
    assert.deepEqual(checkIntegrity({ base, head: base, layout: LAYOUT('lean/hmac/h.lean') }).problems.map((p) => p.file), ['Lean/Hmac/H.lean'], 'a published file is judged without its folder, and its sibling is not');
  });

  test('the build check reads the run state, so a changed unit output stops the check before any build', () => {
    const base = { ...BASE_FILES, 'formal/hmac/Out.lean': 'def out := 1\n', 'formal/traits/Out.lean': 'def out := 1\n' };
    const lakefile = 'name = "fixture"\ndefaultTargets = ["Formal"]\n\n[[lean_lib]]\nname = "Formal"\nglobs = ["formal.+"]\n';
    const run = (head) => {
      const fx = layered({ base, head: { ...HEAD_FILES, ...head }, lakefile });
      // One crate as a whole run with absolute paths, the other as a row that names its publish folder.
      const hmac = { crate: 'hmac', translation: { projectPath: path.join(fx.repo, 'formal', 'hmac', 'translation.json') }, publication: [{ projectPath: path.join(fx.repo, 'formal', 'hmac', 'Out.lean') }] };
      write(path.join(fx.repo, '.formalising', 'auto-fv', 'state.json'), JSON.stringify({ extraction: { run: { units: [hmac, { crate: 'traits', publishDir: 'formal/traits' }] } } }));
      return [fx, checkTip(fx)];
    };
    const [, same] = run({});
    assert.equal(same.status, 0, same.stderr);
    assert.match(same.stderr, /extraction output held fixed.*: formal\/hmac\/, formal\/traits\/, formal\/hmac\/out\.lean/);
    assert.deepEqual(same.json.integrity.extraction, { folders: ['formal/hmac/', 'formal/traits/'], files: ['formal/hmac/out.lean'] });
    const [, added] = run({ 'formal/hmac/More.lean': 'def more := 1\n' });
    assert.equal(firstProblem(added).kind, 'frozen-file-added', 'a file added to a crate\'s publish folder');
    const bare = layered({ base, lakefile });
    const noState = check(bare, { commit: bare.tip, oleans: OLEANS });
    assert.deepEqual(noState.json.integrity.extraction, { folders: [], files: [] });
    assert.match(noState.stderr, /extraction output held fixed.*: none recorded in the run state/);
    const [fx, changed] = run({ 'formal/traits/Out.lean': 'def out := 2\n' });
    assert.equal(changed.status, 1);
    assert.equal(firstProblem(changed).kind, 'frozen-file-changed');
    assert.equal(firstProblem(changed).file, 'formal/traits/Out.lean');
    noBuild(fx);
    write(path.join(fx.repo, '.formalising', 'auto-fv', 'state.json'), '{ not json');
    assert.equal(check(fx, { commit: fx.tip, args: ['--spec-base', fx.merged], oleans: OLEANS }).json.code, 'run-state-unreadable');
  });
});

// A crate whose Lean imports another crate's real translation has its axioms replaced by aliases, and the extraction
// appends to each such file a block that makes Lean compare every alias with its constant. The run state records one
// Lean check for each file; the build check ties each record to the file of the commit and to the build.
describe('the Lean checks recorded for stitched crates', () => {
  const BLOCK = '\n/-! The declared type of each alias above is the type of the constant it stands for. -/\nopen Lean Meta Elab Command in\nrun_cmd liftTermElabM do\n  pure ()\n';
  const STITCHED = `def x := 1\n${BLOCK}`;
  const FILE = 'formal/extraction/Ext.lean';
  const check = (fields = {}) => ({ file: 'Ext.lean', relativePath: FILE, module: 'formal.extraction.Ext', items: 2, blockSha256: sha256(BLOCK), blockBytes: Buffer.byteLength(BLOCK), fileSha256: sha256(STITCHED), ...fields });
  const unit = (fields = {}) => ({ crate: 'hmac', publication: [{ projectPath: FILE, sha256: sha256(STITCHED) }], stitch: [{ provider: 'sha2', replaced: [{ name: 'a' }, { name: 'b' }], files: ['Ext.lean'] }], leanChecks: [check()], ...fields });
  const withRun = (run, { base = { ...BASE_FILES, [FILE]: STITCHED } } = {}) => {
    const fx = layered({ base, head: HEAD_FILES });
    write(path.join(fx.repo, '.formalising', 'auto-fv', 'state.json'), JSON.stringify({ extraction: { run } }));
    return fx;
  };
  const kinds = (result) => result.json.integrity.problems.map((p) => p.kind);

  test('a file and a block as recorded, built by Lake in the module the record names, are accepted, and the receipt says the checks ran', () => {
    const fx = withRun(unit());
    const result = checkTip(fx);
    assert.equal(result.status, 0, result.stderr);
    const { stitchChecks } = result.json.integrity;
    assert.deepEqual([stitchChecks.units, stitchChecks.files, stitchChecks.items, stitchChecks.builtChecked], [1, 1, 2, true]);
    assert.deepEqual(stitchChecks.entries.map((e) => [e.unit, e.file, e.module, e.items, e.blockSha256, e.fileSha256]), [['hmac', 'Ext.lean', 'formal.extraction.Ext', 2, sha256(BLOCK), sha256(STITCHED)]]);
    assert.match(result.stderr, /stitch checks: 1 file of 1 crate \(2 aliases\): each file and its Lean check block as recorded, and each built by Lake/);
  });

  test('a publication row is matched by its project-relative path, so a project moved since the extraction still matches', () => {
    const moved = unit({ publication: [{ projectPath: `/elsewhere/project/${FILE}`, relativePath: FILE, sha256: sha256(STITCHED) }] });
    const result = checkTip(withRun(moved));
    assert.equal(result.status, 0, result.stderr);
    const other = unit({ publication: [{ projectPath: path.join('/elsewhere', FILE), relativePath: 'formal/extraction/Other.lean', sha256: sha256(STITCHED) }] });
    const refused = checkTip(withRun(other));
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.json.integrity.problems.map((p) => p.detail).join('\n'), /is in no row of the recorded publication/);
  });

  test('a multi-crate run checks each unit that stitched and leaves the others alone', () => {
    const fx = withRun({ units: [{ crate: 'sha2', publication: [], stitch: [], leanChecks: [] }, { crate: 'core', stitch: [{ provider: 'sha2', replaced: [], files: [] }] }, unit()] });
    const result = checkTip(fx);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.json.integrity.stitchChecks.units, 1);
    const none = checkTip(withRun({ units: [{ crate: 'sha2', stitch: [] }] }));
    assert.equal(none.status, 0, none.stderr);
    assert.deepEqual(none.json.integrity.stitchChecks, { units: 0, files: 0, items: 0, builtChecked: false, entries: [] });
  });

  test('a unit that replaced aliases but records no check, a record that does not add up and a record for a file the stitch did not touch are refused before any build', () => {
    for (const [name, fields, expected] of [
      ['no leanChecks', { leanChecks: undefined }, /the stitch replaced 2 aliases, but the recorded extraction carries no Lean check for them/],
      ['an empty list', { leanChecks: [] }, /the stitch replaced 2 aliases, but the recorded extraction carries no Lean check for them/],
      ['a list that is not a list', { leanChecks: {} }, /the recorded leanChecks is not a list/],
      ['fewer aliases checked than replaced', { leanChecks: [check({ items: 1 })] }, /cover 1 alias, but the stitch replaced 2/],
      ['a file the stitch put aliases into with no check', { stitch: [{ provider: 'sha2', replaced: [{}, {}], files: ['Ext.lean', 'More.lean'] }] }, /put aliases into More\.lean, but no Lean check is recorded for that file/],
      ['a check for a file with no aliases', { stitch: [{ provider: 'sha2', replaced: [{}, {}], files: [] }] }, /which the stitch put no aliases into/],
      ['a field of the wrong kind', { leanChecks: [check({ blockBytes: '12' })] }, /missing a field or has one of the wrong kind/],
      ['a digest that is not one', { leanChecks: [check({ blockSha256: 'abc' })] }, /missing a field or has one of the wrong kind/],
      ['a file the publication does not hold', { publication: [] }, /is in no row of the recorded publication/],
      ['a publication that has another digest for the file', { publication: [{ projectPath: FILE, sha256: 'f'.repeat(64) }] }, /the recorded publication has ffffffffffff for formal\/extraction\/Ext\.lean/],
    ]) {
      const fx = withRun(unit(fields));
      const result = checkTip(fx);
      assert.equal(result.status, 1, `${name}: ${result.stderr}`);
      assert.ok(kinds(result).includes('stitch-check-missing'), `${name}: ${kinds(result)}`);
      assert.match(result.json.integrity.problems.map((p) => p.detail).join('\n'), expected, name);
      noBuild(fx);
    }
  });

  test('a file that is not the one the check was written for, or whose block is not the recorded one, is refused before any build', () => {
    for (const [name, fields, kind, expected] of [
      ['the whole file changed', { leanChecks: [check({ fileSha256: 'e'.repeat(64) })], publication: [{ projectPath: FILE, sha256: 'e'.repeat(64) }] }, 'stitch-file-changed', /is not the published file its Lean check was written for/],
      ['the block is not the end of the file', { leanChecks: [check({ blockSha256: 'd'.repeat(64) })] }, 'stitch-block-changed', /are not the Lean check block that was recorded for it/],
      ['the block is longer than the file', { leanChecks: [check({ blockBytes: 10000 })] }, 'stitch-block-changed', /are not the Lean check block that was recorded for it/],
      ['the file is not in the commit', { leanChecks: [check({ relativePath: 'formal/extraction/Gone.lean' })], publication: [{ projectPath: 'formal/extraction/Gone.lean', sha256: sha256(STITCHED) }] }, 'stitch-file-missing', /is not in the commit/],
      ['the file is outside the project', { leanChecks: [check({ relativePath: '../Ext.lean' })], publication: [{ projectPath: '../Ext.lean', sha256: sha256(STITCHED) }] }, 'stitch-file-outside', /outside the project/],
    ]) {
      const fx = withRun(unit(fields));
      const result = checkTip(fx);
      assert.equal(result.status, 1, `${name}: ${result.stderr}`);
      assert.ok(kinds(result).includes(kind), `${name}: ${kinds(result)}`);
      assert.match(result.json.integrity.problems.find((p) => p.kind === kind).detail, expected, name);
      noBuild(fx);
    }
  });

  test('the block removed from the committed file is refused: the file is not the recorded one', () => {
    const fx = withRun(unit(), { base: { ...BASE_FILES, [FILE]: 'def x := 1\n' } });
    assert.ok(kinds(checkTip(fx)).includes('stitch-file-changed'));
    noBuild(fx);
  });

  test('a module the record names that Lake does not map the file to is refused after the build, and a file Lake did not build is too', async () => {
    const wrong = checkTip(withRun(unit({ leanChecks: [check({ module: 'formal.other.Ext' })] })));
    assert.equal(wrong.status, 1, wrong.stderr);
    assert.deepEqual(kinds(wrong), ['stitch-module-mismatch']);
    assert.match(wrong.json.integrity.problems[0].detail, /the recorded module formal\.other\.Ext is not one Lake maps formal\/extraction\/Ext\.lean to \(formal\.extraction\.Ext\)/);
    const nameless = checkTip(withRun(unit({ leanChecks: [check({ module: null })] })));
    assert.equal(nameless.status, 0, 'a record with no module name is not held to one');
    const { stitchBuiltProblems, stitchPlan } = await library();
    const plan = stitchPlan({ extraction: { run: unit() } }, { root: '/p' });
    const found = stitchBuiltProblems({ plan, start: '/p', leanRoot: '/p', isBuilt: () => false, sourceDirs: ['/p'] });
    assert.deepEqual(found.map((p) => p.kind), ['stitch-unbuilt']);
  });
});

// A multi-crate run: crate A (hmac) and crate B (sha2) are both targets. The engine lists the axioms that
// have a legitimate record. The list holds full names, and a statement's axioms are read from Lean's
// environment, which gives full names too, so a name is covered only by itself.
describe('the allowed axioms', () => {
  const LIST = (...axioms) => JSON.stringify({ schema: 'fvs/auto-allowed-axioms', schemaVersion: 1, axioms });
  const CRATES = (...crates) => JSON.stringify({ schema: 'fvs/auto-allowed-axioms', schemaVersion: 2, crates: crates.map(([crate, specFiles, axioms]) => ({ crate, specFiles, axioms })) });
  const EXTERNAL = 'libcrux_hmac.libcrux_sha2.hacl.hash_256'; // generated for a crate that is not a target: says only that a function exists
  const GAP = 'libcrux_hmac.Trusted.u32_wrapping_div_spec'; // a recorded gap assumption, hand-written: asserts something
  const ABOUT_TARGET = 'libcrux_hmac.Trusted.sha2_hash_spec'; // hand-written, about a function of crate B, which is a target
  const AXIOMS = {
    [EXTERNAL]: { m: 'Extraction.Out', asserts: false },
    [GAP]: { m: 'Trusted.Gaps', asserts: true },
    [ABOUT_TARGET]: { m: 'Trusted.Gaps', asserts: true },
  };
  const axiomConstant = (name, { m, asserts, tc }) => constant(name, { k: 'axiom', m, t: asserts ? 'a proposition' : 'a type', v: undefined, pr: asserts, ...(tc ? { tc } : {}) });
  // The hand-written axioms each cite their own accepted record, tied in the merged spec to a proposition of its own.
  const RECORD = { [GAP]: 'gap-u32', [ABOUT_TARGET]: 'gap-sha2' };
  const PROP = (name) => `Gap.${name.split('.').pop()}_prop`;
  const accepting = (fx) => {
    write(path.join(fx.repo, '.formalising', 'auto-fv', 'externals.json'), JSON.stringify(EXTERNALS(...Object.values(RECORD).map((id) => record({ id })))));
    return fx;
  };
  // The merged spec and the head both hold these axioms, so only the list is in question.
  const resting = (names, extra = {}) => {
    const kind = (name) => extra[name] ?? AXIOMS[name] ?? { m: 'Extraction.Out', asserts: false };
    const tied = names.filter((name) => RECORD[name] !== undefined && kind(name).asserts && kind(name).m.startsWith('Trusted.'));
    const dump = leanDump({
      recalls: { 'Dep.foo': { axioms: ['propext', 'Classical.choice', 'Quot.sound', ...names] } },
      docs: tied.flatMap((name) => [{ name: PROP(name), cites: [RECORD[name]], prop: true }, { name, m: kind(name).m, cites: [RECORD[name]], axiom: true }]),
      constants: [constant('Dep.foo', { k: 'thm', t: 'a statement', v: undefined }), ...tied.map((name) => constant(PROP(name), { m: 'formal.specs.Defs.Gaps', t: 'Prop', v: 'a proposition' })),
        ...names.map((name) => axiomConstant(name, tied.includes(name) ? { ...kind(name), tc: PROP(name) } : kind(name)))],
    });
    return { base: dump, head: dump };
  };
  const run = (fx, listText, dump, extra = []) => {
    const file = path.join(fx.base, 'allowed.json');
    write(file, listText);
    return { file, result: check(accepting(fx), { args: ['--allow-axioms', file, ...extra], dump }) };
  };
  const problemOf = (result, kind) => result.json.integrity.problems.find((problem) => problem.kind === kind);

  test('accepts a statement that rests on a non-target external axiom and on a recorded gap', () => {
    const fx = fixture();
    const { file, result } = run(fx, LIST(EXTERNAL, GAP, 'libcrux_hmac.Trusted.unused_spec'), resting([EXTERNAL, GAP]));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.json.accepted, true);
    assert.deepEqual(result.json.allowAxioms, { file, sha256: sha256(fs.readFileSync(file)), names: 3 });
    assert.match(result.stderr, /allowed axioms: 3 names from .*allowed\.json \(sha256 [0-9a-f]{64}\)/);
  });

  test('refuses a targeted crate\'s statement that rests on a hand-written axiom about another targeted crate\'s function', () => {
    const fx = fixture();
    const { result } = run(fx, LIST(EXTERNAL, GAP), resting([EXTERNAL, GAP, ABOUT_TARGET]));
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.json.accepted, false);
    assert.equal(result.json.label, `build check failed: Specs/A.lean: Dep.foo: the statement Dep.foo (Dep.foo) rests on the axiom ${ABOUT_TARGET}, which the allowed axioms do not name`);
    assert.equal(problemOf(result, 'axiom-not-allowed').statement, 'Dep.foo');
    assert.equal(JSON.parse(fs.readFileSync(path.join(fx.receipts, `${fx.commit}.json`), 'utf8')).accepted, false);
  });

  test('names every unlisted axiom, and the first three in the label', () => {
    const names = ['a.one', 'a.two', 'a.three', 'a.four', EXTERNAL.replace('libcrux_hmac.', '')];
    const { result } = run(fixture(), LIST(EXTERNAL), resting(names));
    assert.match(result.json.label, /the statement Dep\.foo \(Dep\.foo\) rests on the axioms a\.one, a\.two, a\.three and 2 more, which the allowed axioms do not name$/);
  });

  test('a name is covered only by itself: the same tail under another namespace is another constant, in either direction', () => {
    const own = 'libcrux_sha2.hacl.hash_256'; // sha2's own constant, declared in sha2's namespace
    const mine = run(fixture(), LIST(own), resting([EXTERNAL]));
    assert.equal(mine.result.json.accepted, false, "listing sha2's own constant does not cover hmac's copy");
    assert.match(mine.result.json.label, new RegExp(`rests on the axiom ${EXTERNAL.replaceAll('.', '\\.')}, which`));
    const copy = run(fixture(), LIST(EXTERNAL), resting([own]));
    assert.equal(copy.result.json.accepted, false, "listing hmac's copy does not cover sha2's own constant");
  });

  test('with no list given nothing changes, and the receipt says so', () => {
    const fx = accepting(fixture());
    const result = check(fx, { dump: resting([EXTERNAL, ABOUT_TARGET]) });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.json.allowAxioms, null);
    assert.match(result.stderr, /allowed axioms: no list given/);
  });

  // An axiom whose type is a proposition asserts something. One a statement rests on has to cite one accepted
  // record and assert exactly that record's proposition, with a list or without one.
  describe('a proposition-valued axiom that a statement rests on', () => {
    const gap = ({ cites = RECORD[GAP], tc = PROP(GAP), m = 'Trusted.Gaps', rests = true, alsoCites = [] } = {}) => {
      const dump = leanDump({
        recalls: { 'Dep.foo': { axioms: ['propext', 'Classical.choice', 'Quot.sound', ...(rests ? [GAP] : [])] } },
        docs: [{ name: PROP(GAP), cites: [RECORD[GAP]], prop: true }, { name: GAP, m, cites: [...(cites === null ? [] : [cites]), ...alsoCites], axiom: true }],
        constants: [constant('Dep.foo', { k: 'thm', t: 'a statement', v: undefined }), constant(PROP(GAP), { m: 'formal.specs.Defs.Gaps', t: 'Prop', v: 'a proposition' }), axiomConstant(GAP, { m, asserts: true, tc })],
      });
      return { base: dump, head: dump };
    };
    const without = (dump) => check(accepting(fixture()), { dump });
    const refused = (result, kind = 'trusted-axiom-unbound') => {
      assert.equal(result.status, 1, result.stderr);
      assert.deepEqual([...new Set(result.json.integrity.problems.map((problem) => problem.kind))], [kind]);
      assert.equal(problemOf(result, kind).statement, 'Dep.foo');
      return problemOf(result, kind).detail;
    };

    test('one that cites its accepted record and asserts that record’s proposition is accepted, bound in the receipt, and its record is one the receipt depends on', () => {
      const result = without(gap());
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.json.integrity.semantic.bindings, [{ axiom: GAP, record: RECORD[GAP], proposition: PROP(GAP) }]);
      assert.deepEqual(result.json.externals.records.map((entry) => entry.id), [RECORD[GAP]]);
    });

    test('one that cites no accepted record is refused without a list, naming the statement and the axiom', () => {
      for (const cites of [null, 'gap-open']) {
        assert.match(refused(without(gap({ cites }))), new RegExp(`^the statement Dep\\.foo \\(Dep\\.foo\\) rests on ${GAP.replaceAll('.', '\\.')}, an axiom whose type is a proposition, and it must cite exactly one accepted externals record in its docstring \\(it cites 0\\)$`), String(cites));
      }
      assert.match(refused(without(gap({ alsoCites: ['gap-sha2'] }))), /it cites 2\)$/, 'two accepted records are not one');
    });

    test('one that asserts another proposition than its record is tied to is refused', () => {
      assert.match(refused(without(gap({ tc: 'Gap.other_prop' }))), new RegExp(`the axiom ${GAP.replaceAll('.', '\\.')} asserts Gap\\.other_prop, but the record gap-u32 is tied to the proposition ${PROP(GAP).replaceAll('.', '\\.')}`));
    });

    test('one declared outside Trusted is refused with a list and without, and reported once', () => {
      const dump = gap({ m: 'Extraction.Out' });
      assert.match(refused(without(dump), 'prop-axiom-outside-trusted'), /declared outside Trusted\/ \(in Extraction\.Out\)/);
      const listed = run(fixture(), LIST(GAP), dump).result;
      refused(listed, 'prop-axiom-outside-trusted');
      assert.equal(listed.json.integrity.problems.length, 1);
      assert.equal(listed.json.integrity.problems[0].file !== null, true, 'the spec file the list knows');
    });

    test('one that no statement rests on is not asked for a citation, and a data axiom outside Trusted is not asked for one at all', () => {
      const idle = without(gap({ cites: null, rests: false }));
      assert.equal(idle.status, 0, idle.stderr);
      assert.deepEqual(idle.json.integrity.semantic.bindings, []);
      assert.equal(without(resting([EXTERNAL])).status, 0);
    });

    // An assumption record covers several contract axioms and is tied to no frozen proposition: the axioms of the
    // merged spec that cite it were approved by the spec merge, so they are kept (and bound with no proposition) as
    // long as each is in Trusted, cites that one accepted record and is unchanged; a new one citing it is refused.
    describe('several merged-spec axioms that cite one assumption record tied to no frozen proposition', () => {
      const ASSUMED = ['Trusted.hacl_a', 'Trusted.hacl_b', 'Trusted.hacl_c'];
      const ASSUMPTION = RECORD[ABOUT_TARGET];
      const side = ({ names, cites = ASSUMPTION, type = {} }) => leanDump({
        recalls: { 'Dep.foo': { axioms: ['propext', 'Classical.choice', 'Quot.sound', ...names] } },
        docs: names.map((name) => ({ name, m: 'Trusted.Gaps', cites: cites === null ? [] : [cites], axiom: true })),
        constants: [constant('Dep.foo', { k: 'thm', t: 'a statement', v: undefined }), ...names.map((name) => constant(name, { k: 'axiom', m: 'Trusted.Gaps', t: type[name] ?? `a proposition about ${name}`, v: undefined, pr: true }))],
      });
      const pair = ({ base = ASSUMED, head = ASSUMED, cites, headType } = {}) => ({ base: side({ names: base }), head: side({ names: head, cites, type: headType }) });
      const kindsOf = (result) => [...new Set(result.json.integrity.problems.map((problem) => problem.kind))];

      test('are accepted, bound with no proposition, and their record is one the receipt depends on', () => {
        const result = without(pair());
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(result.json.integrity.semantic.bindings, ASSUMED.map((axiom) => ({ axiom, record: ASSUMPTION, proposition: null })));
        assert.deepEqual(result.json.externals.records.map((entry) => entry.id), [ASSUMPTION]);
      });

      test('are still held to Trusted, to one accepted record and to being unchanged', () => {
        const uncited = without(pair({ cites: null }));
        assert.equal(uncited.status, 1, uncited.stderr);
        assert.deepEqual(kindsOf(uncited), ['trusted-axiom-unbound']);
        assert.match(problemOf(uncited, 'trusted-axiom-unbound').detail, /must cite exactly one accepted externals record in its docstring \(it cites 0\)$/);
        const unaccepted = without(pair({ cites: 'gap-open' }));
        assert.equal(unaccepted.status, 1, unaccepted.stderr);
        assert.match(problemOf(unaccepted, 'trusted-axiom-unbound').detail, /\(it cites 0\)$/);
        const changed = without(pair({ headType: { 'Trusted.hacl_b': 'a different proposition' } }));
        assert.equal(changed.status, 1, changed.stderr);
        assert.deepEqual(kindsOf(changed), ['axiom-changed']);
        assert.equal(problemOf(changed, 'axiom-changed').statement, 'Trusted.hacl_b');
      });

      test('are refused outside Trusted whatever the record says', () => {
        const outside = (result) => { assert.equal(result.status, 1, result.stderr); assert.deepEqual(kindsOf(result), ['prop-axiom-outside-trusted']); };
        const dump = pair();
        const elsewhere = (text) => text.replaceAll('Trusted.Gaps', 'Extraction.Out');
        outside(without({ base: elsewhere(dump.base), head: elsewhere(dump.head) }));
      });

      test('do not excuse a new axiom that cites the same record', () => {
        const fresh = without(pair({ head: [...ASSUMED, 'Trusted.hacl_new'] }));
        assert.equal(fresh.status, 1, fresh.stderr);
        assert.deepEqual(kindsOf(fresh), ['trusted-axiom-unbound']);
        assert.match(problemOf(fresh, 'trusted-axiom-unbound').detail, /the record gap-sha2 is tied to 0 propositions in the frozen spec of the merged spec; it must be tied to exactly one, so the axiom Trusted\.hacl_new has nothing to assert$/);
      });
    });
  });

  test('an empty list allows only the three standard axioms', () => {
    const standard = run(fixture(), LIST(), resting([])).result;
    assert.equal(standard.status, 0, standard.stderr);
    assert.equal(standard.json.allowAxioms.names, 0);
    assert.equal(run(fixture(), LIST(), resting([EXTERNAL])).result.json.accepted, false);
  });

  test('a native_decide or bv_decide axiom that is new since the merged spec is refused with a list or without, listed or not; one the merged spec had is kept with a list as without', () => {
    const native = 'Dep.foo._native.native_decide.ax_1';
    const asNew = (names) => { const { head } = resting(names); return { base: resting([]).base, head }; };
    const without = check(fixture(), { dump: asNew([native]) });
    assert.equal(without.json.accepted, false);
    assert.deepEqual([...new Set(without.json.integrity.problems.map((p) => p.kind))], ['native-added']);
    assert.equal(problemOf(without, 'native-added').statement, 'Dep.foo');
    const listed = run(fixture(), LIST(native), asNew([native])).result;
    assert.equal(listed.json.accepted, false, 'a list does not make a new native axiom acceptable');
    assert.match(problemOf(listed, 'native-added').detail, /native_decide or bv_decide/);
    // The generated axiom asserts something (its type is a proposition) and is declared outside Trusted, as a real one is.
    const generated = { m: 'formal.proofs.A', asserts: true };
    const had = () => resting([native], { [native]: generated });
    const outcomes = [['no list', check(fixture(), { dump: had() })], ['a list that names it', run(fixture(), LIST(native), had()).result], ['a list that names nothing', run(fixture(), LIST(), had()).result]];
    for (const [name, result] of outcomes) {
      assert.equal(result.status, 0, `${name}: the merged spec had it, so it is kept: ${result.stderr}`);
      assert.deepEqual(result.json.integrity.problems, [], name);
    }
  });

  test('an axiom whose type is a proposition must be a hand-written Trusted axiom, even when it is listed', () => {
    const generated = { m: 'Extraction.Out', asserts: true };
    const { result } = run(fixture(), LIST(EXTERNAL), resting([EXTERNAL], { [EXTERNAL]: generated }));
    assert.equal(result.status, 1, result.stderr);
    const problem = problemOf(result, 'prop-axiom-outside-trusted');
    assert.match(problem.detail, new RegExp(`rests on ${EXTERNAL.replaceAll('.', '\\.')}, an axiom whose type is a proposition, declared outside Trusted/ \\(in Extraction\\.Out\\)`));
    const bound = run(fixture(), LIST(GAP), resting([GAP])).result;
    assert.equal(bound.status, 0, 'a Prop-valued axiom in Trusted, listed, passes');
    const data = run(fixture(), LIST(EXTERNAL), resting([EXTERNAL], { [EXTERNAL]: { m: 'Trusted.Out', asserts: false } })).result;
    assert.equal(data.status, 0, 'a data axiom passes wherever it is');
  });

  test('a Prop-valued axiom that is not on the list is refused for being unlisted, once', () => {
    const { result } = run(fixture(), LIST(), resting([GAP]));
    assert.deepEqual(result.json.integrity.problems.map((problem) => problem.kind), ['axiom-not-allowed']);
  });

  test('a new Trusted axiom that asserts something and cites an open record is refused although the list names it', () => {
    const head = leanDump({
      recalls: { 'Dep.foo': { axioms: ['propext', 'Classical.choice', 'Quot.sound', GAP] } },
      docs: [{ name: GAP, m: 'Trusted.Gaps', cites: ['gap-open'], axiom: true }],
      constants: [constant('Dep.foo', { k: 'thm', t: 'a statement', v: undefined }), axiomConstant(GAP, AXIOMS[GAP])],
    });
    const { result } = run(fixture(), LIST(GAP), { base: resting([]).base, head });
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(result.json.integrity.problems.map((problem) => problem.kind), ['trusted-axiom-unbound']);
    assert.match(problemOf(result, 'trusted-axiom-unbound').detail, /must cite exactly one accepted externals record in its docstring \(it cites 0\)/);
  });

  test('the digest is that of the raw bytes, and a statement with another fault keeps its own reason', () => {
    const fx = fixture();
    const text = `  ${LIST(EXTERNAL)}\n\n`;
    const { file, result } = run(fx, text, resting([EXTERNAL]));
    assert.equal(result.json.allowAxioms.sha256, sha256(text));
    assert.equal(result.json.allowAxioms.sha256, sha256(fs.readFileSync(file)));
    const unguarded = fixture({ spec: `import Dep\n\nrecall Dep.foo : True\n` });
    assert.equal(run(unguarded, LIST()).result.json.specFiles[0].statements[0].reason, 'no #guard_msgs on #print axioms');
  });

  test('a list that is missing or malformed is a refusal, never a fallback to no list', () => {
    const fx = fixture();
    const missing = check(fx, { args: ['--allow-axioms', path.join(fx.base, 'nope.json')] });
    assert.equal(missing.status, 2);
    assert.equal(missing.json.code, 'allow-axioms-unreadable');
    const v1 = (axioms) => JSON.stringify({ schema: 'fvs/auto-allowed-axioms', schemaVersion: 1, axioms });
    const v2 = (fields) => JSON.stringify({ schema: 'fvs/auto-allowed-axioms', schemaVersion: 2, ...fields });
    const crate = (fields) => ({ crate: 'a', specFiles: ['S.lean'], axioms: [], ...fields });
    for (const bad of ['{ not json', JSON.stringify({ schema: 'other', schemaVersion: 1, axioms: [] }), JSON.stringify({ schema: 'fvs/auto-allowed-axioms', schemaVersion: 3, axioms: [] }),
      JSON.stringify({ schema: 'fvs/auto-allowed-axioms', schemaVersion: 1 }), v1('a.b'), v1(['a.b', '']), v1([' a.b']), v1([1]), 'null',
      v2({ axioms: [] }), v2({ crates: 'a' }), v2({ crates: [null] }), v2({ crates: [], extra: 1 }), v2({ crates: [crate({ extra: 1 })] }),
      v2({ crates: [crate({ crate: '' })] }), v2({ crates: [crate({ crate: ' a' })] }), v2({ crates: [crate({ specFiles: 'S.lean' })] }), v2({ crates: [crate({ axioms: [1] })] }),
      v2({ crates: [crate({ axioms: ['a.b', ''] })] }), v2({ crates: [crate({ specFiles: [''] })] }), v2({ crates: [crate(), crate()] }),
      v2({ crates: [crate(), crate({ crate: 'b' })] })]) {
      const { result } = run(fx, bad);
      assert.equal(result.status, 2, bad);
      assert.equal(result.json.code, 'allow-axioms-invalid', bad);
    }
    assert.equal(fs.existsSync(path.join(fx.receipts, `${fx.commit}.json`)), false, 'a refusal before the check starts writes no receipt');
    assert.equal(check(fx, { args: ['--allow-axioms'] }).json.code, 'usage');
  });

  test('a commit that fails the integrity guards still records the list it was given', () => {
    const fx = layered({ head: { ...HEAD_FILES, 'formal/specs/Specs/A.lean': SPEC_HEAD.replace('(h : 0 < n)', '(h : 0 ≤ n)') } });
    const file = path.join(fx.base, 'allowed.json');
    write(file, LIST());
    const result = check(fx, { commit: fx.tip, args: ['--spec-base', fx.merged, '--allow-axioms', file], oleans: OLEANS });
    assert.equal(result.json.accepted, false);
    assert.equal(firstProblem(result).kind, 'statement-changed');
    assert.deepEqual(result.json.allowAxioms, { file, sha256: sha256(LIST()), names: 0 });
    noBuild(fx);
  });

  describe('one list for each crate (version 2)', () => {
    const SPEC_FILE = 'Specs/A.lean';
    test('a statement is held to the list of the crate whose spec files hold it', () => {
      const text = CRATES(['libcrux_hmac', [SPEC_FILE], [EXTERNAL, GAP]], ['libcrux_sha2', ['sha2/Specs/B.lean'], [ABOUT_TARGET]]);
      const accepted = run(fixture(), text, resting([EXTERNAL, GAP]));
      assert.equal(accepted.result.status, 0, accepted.result.stderr);
      assert.deepEqual(accepted.result.json.allowAxioms, { file: accepted.file, sha256: sha256(text), names: 3, crates: 2 });
      assert.match(accepted.result.stderr, /allowed axioms: 3 names in 2 crates from /);
      const other = run(fixture(), text, resting([EXTERNAL, ABOUT_TARGET])).result;
      assert.equal(other.status, 1, 'an axiom that only the other crate lists is not this crate\'s');
      assert.match(other.json.label, new RegExp(`rests on the axiom ${ABOUT_TARGET.replaceAll('.', '\\.')}, which the allowed axioms of the crate libcrux_hmac do not name`));
    });

    test('the same bare tail under another namespace is not covered by the crate list either', () => {
      const text = CRATES(['libcrux_hmac', [SPEC_FILE], ['libcrux_sha2.hacl.hash_256']]);
      const { result } = run(fixture(), text, resting([EXTERNAL]));
      assert.equal(result.json.accepted, false);
      assert.equal(problemOf(result, 'axiom-not-allowed').file, SPEC_FILE);
    });

    test('a statement in a spec file that no crate lists is refused, naming the file', () => {
      const { result } = run(fixture(), CRATES(['libcrux_hmac', ['Specs/Other.lean'], [EXTERNAL]]), resting([EXTERNAL]));
      assert.equal(result.status, 1, result.stderr);
      const problem = problemOf(result, 'allowed-axioms-crate-unknown');
      assert.equal(problem.file, SPEC_FILE);
      assert.match(problem.detail, /the spec file Specs\/A\.lean is listed under no crate of the allowed axioms/);
    });

    test('the Prop rule and the unlisted rule apply per crate too', () => {
      const generated = { m: 'Extraction.Out', asserts: true };
      const { result } = run(fixture(), CRATES(['libcrux_hmac', [SPEC_FILE], [EXTERNAL]]), resting([EXTERNAL], { [EXTERNAL]: generated }));
      assert.ok(problemOf(result, 'prop-axiom-outside-trusted'));
    });

    test('a list read for the check is the list the receipt digest names', () => {
      const text = CRATES(['libcrux_hmac', [SPEC_FILE], []]);
      const { result, file } = run(fixture(), text, resting([]));
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.json.allowAxioms.sha256, sha256(fs.readFileSync(file)));
    });
  });

  test('a listed name covers itself and nothing else', async () => {
    const { axiomsNotAllowed } = await library();
    const allowed = new Set([EXTERNAL]);
    const left = (...names) => axiomsNotAllowed(names, allowed);
    assert.deepEqual(left(EXTERNAL), []);
    assert.deepEqual(left('libcrux_sha2.hacl.hash_256', 'hacl.hash_256', 'x.libcrux_hmac.libcrux_sha2.hacl.hash_256', 'libcrux_hmac.libcrux_sha2.hacl', 'libcrux_hmac.libcrux_sha2.hacl.hash_25'),
      ['libcrux_sha2.hacl.hash_256', 'hacl.hash_256', 'x.libcrux_hmac.libcrux_sha2.hacl.hash_256', 'libcrux_hmac.libcrux_sha2.hacl', 'libcrux_hmac.libcrux_sha2.hacl.hash_25']);
    assert.deepEqual(left('propext', 'Classical.choice', 'Quot.sound'), [], 'the standard axioms need no entry');
    assert.deepEqual(axiomsNotAllowed(null, allowed), []);
  });
});

describe('the spec base itself', () => {
  test('runs a --spec-base that is not the recorded spec merge, and says in its report and its words that the base is not the merged spec', () => {
    const fx = layered({ recorded: true });
    const result = check(fx, { commit: fx.tip, args: ['--spec-base', fx.tip], oleans: OLEANS });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.json.specBase, fx.tip, 'the given base wins over the recorded merge');
    assert.match(result.stderr, /compared with the spec base\n|compared with the spec base$/m);
    assert.match(result.stderr, /not the spec merge commit the run state records, so the engine does not count this receipt/);
    assert.doesNotMatch(result.stderr, /compared with the merged spec/);
    // The recorded merge itself keeps the old words, and is not flagged.
    const again = layered({ recorded: true });
    const plain = check(again, { commit: again.tip, noBase: true, oleans: OLEANS });
    assert.equal(plain.status, 0, plain.stderr);
    assert.match(plain.stderr, /compared with the merged spec/);
    assert.doesNotMatch(plain.stderr, /does not count this receipt/);
  });

  test('a preliminary check with another --spec-base and another --receipt-dir runs, and the acceptance in the default folder is as it was', () => {
    const fx = layered({ recorded: true });
    assert.equal(check(fx, { commit: fx.tip, oleans: OLEANS, noBase: true }).json.accepted, true);
    const kept = fs.readFileSync(path.join(fx.receipts, `${fx.tip}.json`), 'utf8');
    const elsewhere = path.join(fx.base, 'preliminary');
    const result = sh(fx.base, process.execPath, [SCRIPT, '--project-root', fx.repo, '--commit', fx.tip, '--spec-base', fx.tip, '--receipt-dir', elsewhere, '--workdir', fx.work],
      { PATH: `${fx.bin}${path.delimiter}${process.env.PATH}`, STUB: fx.stub, NODE: process.execPath, TMPDIR: fx.base });
    assert.equal(result.status, 0, result.stderr);
    const json = JSON.parse(result.stdout);
    assert.equal(json.specBase, fx.tip);
    assert.equal(json.receipt, path.join(elsewhere, `${fx.tip}.json`));
    assert.equal(fs.readFileSync(path.join(fx.receipts, `${fx.tip}.json`), 'utf8'), kept, 'the acceptance against the recorded merge is byte for byte what it was');
  });

  test('a --spec-base that is not an ancestor of the commit is still refused, and a refusal before the check starts changes no receipt', () => {
    const fx = layered({ recorded: true });
    assert.equal(check(fx, { commit: fx.tip, oleans: OLEANS, noBase: true }).json.accepted, true);
    const kept = fs.readFileSync(path.join(fx.receipts, `${fx.tip}.json`), 'utf8');
    git(fx.repo, 'checkout', '-q', '--orphan', 'unrelated');
    git(fx.repo, 'commit', '-q', '--allow-empty', '-m', 'unrelated');
    const stranger = git(fx.repo, 'rev-parse', 'HEAD');
    const result = check(fx, { commit: fx.tip, args: ['--spec-base', stranger], oleans: OLEANS });
    assert.equal(result.status, 2);
    assert.equal(result.json.code, 'spec-base-not-ancestor');
    assert.equal(fs.readFileSync(path.join(fx.receipts, `${fx.tip}.json`), 'utf8'), kept);
  });

  test('refuses a spec base that is not in the history of the commit, and one that does not exist', () => {
    const fx = layered();
    git(fx.repo, 'checkout', '-q', '--orphan', 'other');
    git(fx.repo, 'commit', '-q', '--allow-empty', '-m', 'unrelated');
    const unrelated = git(fx.repo, 'rev-parse', 'HEAD');
    assert.equal(check(fx, { commit: fx.tip, args: ['--spec-base', unrelated], oleans: OLEANS }).json.code, 'spec-base-not-ancestor');
    assert.equal(check(fx, { commit: fx.tip, args: ['--spec-base', 'deadbeefdeadbeef'], oleans: OLEANS }).json.code, 'spec-base-not-found');
    assert.equal(check(fx, { commit: fx.tip, args: ['--spec-base', 'zz'], oleans: OLEANS }).json.code, 'usage');
  });

  test('refuses a run state that cannot be read', () => {
    const fx = layered();
    write(path.join(fx.repo, '.formalising', 'auto-fv', 'specs.json'), '{ not json');
    assert.equal(check(fx, { commit: fx.tip, oleans: OLEANS }).json.code, 'run-state-unreadable');
  });

  test('the last merged spec pull request is the base', async () => {
    const { recordedSpecMerge, landedSpecPr } = await library();
    const [a, p, b] = ['a', 'b', 'c'].map((digit) => digit.repeat(40));
    const prs = [{ kind: 'spec', merged: true, mergeCommit: a }, { kind: 'proof', merged: true, mergeCommit: p }, { kind: 'spec', merged: true, mergeCommit: b }, { kind: 'spec', url: 'u', branch: 'b', head: 'h' }];
    assert.equal(recordedSpecMerge({ prs }), b);
    assert.equal(recordedSpecMerge({ prs: [] }), null);
    assert.equal(recordedSpecMerge(null), null);
    // Only a record that says `merged: true` and gives a full lowercase hash is a landed spec: an open pull request with a
    // truthy merged field, a stray commit field, a short or upper-case hash never is, and does not hide an earlier merge.
    const open = { kind: 'spec', url: 'u', branch: 'b', head: 'h' };
    assert.equal(recordedSpecMerge({ prs: [{ kind: 'spec', merged: true, mergeCommit: a }, { ...open, merged: 'yes', mergeCommit: b }] }), a, 'a truthy merged that is not true');
    assert.equal(recordedSpecMerge({ prs: [{ kind: 'spec', merged: true, mergeCommit: a }, { ...open, merged: 1, mergeCommit: b }] }), a);
    assert.equal(recordedSpecMerge({ prs: [{ kind: 'spec', merged: true, mergeCommit: a }, { ...open, commit: b }] }), a, 'a stray commit field');
    assert.equal(recordedSpecMerge({ prs: [{ kind: 'spec', merged: true, mergeCommit: b.toUpperCase() }] }), null, 'an upper-case hash');
    // The latest landing is chosen first and judged after: a landing whose hash is malformed does not bring an older base back.
    for (const bad of [b.slice(0, 12), b.toUpperCase(), `${b.slice(0, 39)}g`, '', undefined, 7, `${b}0`]) {
      assert.equal(recordedSpecMerge({ prs: [{ kind: 'spec', merged: true, mergeCommit: a }, { kind: 'spec', merged: true, mergeCommit: bad }] }), null, `a later landing with ${JSON.stringify(bad)}`);
      assert.equal(landedSpecPr({ prs: [{ kind: 'spec', merged: true, mergeCommit: a }, { kind: 'spec', merged: true, mergeCommit: bad }] }), null);
    }
    // A one-element array reads as its text in a pattern test; it is not a hash.
    assert.equal(recordedSpecMerge({ prs: [{ kind: 'spec', merged: true, mergeCommit: [a] }] }), null, 'an array holding a hash');
    assert.equal(recordedSpecMerge({ prs: [{ kind: 'spec', merged: true, mergeCommit: a }, { kind: 'spec', merged: true, mergeCommit: [b] }] }), null, 'a later array does not bring the earlier base back');
    assert.equal(landedSpecPr({ prs: [{ kind: 'spec', merged: true, mergeCommit: [a] }] }), null);
    // A later record that is not a landing at all (an open pull request, a proof landing) leaves the earlier landing as the base.
    for (const merged of ['yes', 1, 'true', false, undefined]) assert.equal(recordedSpecMerge({ prs: [{ kind: 'spec', merged: true, mergeCommit: a }, { ...open, merged, mergeCommit: b }] }), a, `merged: ${JSON.stringify(merged)}`);
    assert.equal(landedSpecPr({ prs: [{ kind: 'spec', merged: true, mergeCommit: a }, { kind: 'proof', merged: true, mergeCommit: p }] }).mergeCommit, a);
  });
});

describe('files that no lean_lib glob reaches', () => {
  test('a spec file outside the globs is refused, naming the file and the globs, with or without a spec base', () => {
    const lakefile = 'name = "fixture"\ndefaultTargets = ["Proj"]\n\n[[lean_lib]]\nname = "Proj"\nglobs = ["Proj.+"]\n';
    const fx = layered({ lakefile, head: {} });
    for (const args of [[], ['--spec-base', fx.merged]]) {
      const result = check(fx, { commit: fx.tip, args, oleans: OLEANS, noBase: args.length === 0 });
      assert.equal(result.status, 1, result.stderr);
      const problem = result.json.integrity.problems.find((p) => p.file === 'formal/specs/Specs/A.lean');
      assert.equal(problem.kind, 'not-covered-by-lean-lib');
      assert.match(problem.detail, /Proj: Proj\.\+/);
      assert.match(result.json.label, /not covered by any lean_lib glob.*\(and 2 more\)$/, 'the label names the first file and counts the rest');
      assert.deepEqual(result.json.integrity.problems.map((p) => p.file), ['formal/extraction/Ext.lean', 'formal/proofs/A.lean', 'formal/specs/Specs/A.lean'], 'an extraction file is judged like a proof file');
      assert.match(result.stderr, /not accepted: not-covered-by-lean-lib: formal\/specs\/Specs\/A\.lean: .*Proj: Proj\.\+/);
      noBuild(fx);
    }
  });

  test('a proof file outside the globs is refused too, and an unrelated file is not judged', async () => {
    const { checkIntegrity, memoryTree } = await library();
    const lake = 'defaultTargets = ["Proj"]\n[[lean_lib]]\nname = "Proj"\nglobs = ["Proj.+"]\n';
    const { problems } = checkIntegrity({ base: null, head: memoryTree({ 'lakefile.toml': lake, 'Proj/Ok.lean': 'def a := 1\n', 'formal/proofs/P.lean': 'theorem p : True := trivial\n', 'tools/scratch.lean': 'def s := 1\n' }) });
    assert.deepEqual(problems.map((p) => [p.kind, p.file]), [['not-covered-by-lean-lib', 'formal/proofs/P.lean']]);
  });

  test('Lake glob forms: Foo is one module, Foo.+ its submodules, Foo.* the module and its submodules; default globs are the roots', async () => {
    const { checkIntegrity, memoryTree } = await library();
    const files = ['Foo', 'Foo.A', 'Foo.A.B', 'Bar'];
    const tree = (lakefile) => memoryTree({ 'lakefile.toml': lakefile, ...Object.fromEntries(files.map((m) => [`proofs/${m.replaceAll('.', '/')}.lean`, 'def a := 1\n'])) });
    const unbuilt = (globs) => checkIntegrity({ base: null, head: tree(`defaultTargets = ["Foo"]\n[[lean_lib]]\nname = "Foo"\nsrcDir = "proofs"\n${globs}\n`) })
      .problems.map((p) => p.file.replace(/^proofs\//, '').replace(/\.lean$/, '').replaceAll('/', '.')).sort();
    assert.deepEqual(unbuilt('globs = ["Foo.+"]'), ['Bar', 'Foo']);
    assert.deepEqual(unbuilt('globs = ["Foo.*"]'), ['Bar']);
    assert.deepEqual(unbuilt('globs = ["Foo"]'), ['Bar', 'Foo.A', 'Foo.A.B']);
    assert.deepEqual(unbuilt(''), ['Bar', 'Foo.A', 'Foo.A.B'], 'the default glob is the root, one module');
    assert.deepEqual(unbuilt('roots = ["Foo", "Bar"]'), ['Foo.A', 'Foo.A.B']);
    assert.deepEqual(unbuilt('globs = "Foo.*"'), ['Bar'], 'a single glob may be a string');
    assert.deepEqual(unbuilt('globs = [\n  "Foo.+", # the submodules\n  "Bar",\n]'), ['Foo']);
  });

  test('a module that a built module imports is built, so it is covered', async () => {
    const { checkIntegrity, memoryTree } = await library();
    const lake = 'defaultTargets = ["Foo"]\n[[lean_lib]]\nname = "Foo"\n';
    const unbuilt = (rootText) => checkIntegrity({ base: null, head: memoryTree({ 'lakefile.toml': lake, 'Foo.lean': rootText, 'Foo/Specs/A.lean': 'import Foo.Proofs.P\nrecall x : True\n',
      'Foo/Proofs/P.lean': 'import Foo.Proofs.Q\n', 'Foo/Proofs/Q.lean': 'def q := 1\n', 'Foo/Proofs/R.lean': 'def r := 1\n' }) }).problems.map((p) => p.file).sort();
    assert.deepEqual(unbuilt('import Foo.Specs.A\n'), ['Foo/Proofs/R.lean']);
    assert.deepEqual(unbuilt('-- import Foo.Specs.A\n'), ['Foo/Proofs/P.lean', 'Foo/Proofs/Q.lean', 'Foo/Proofs/R.lean', 'Foo/Specs/A.lean']);
  });

  test('no default target means a bare lake build builds nothing, so a spec file is refused', async () => {
    const { checkIntegrity, memoryTree } = await library();
    const { problems } = checkIntegrity({ base: null, head: memoryTree({ 'lakefile.toml': 'name = "x"\n[[lean_lib]]\nname = "Foo"\nglobs = ["Foo.+"]\n', 'Foo/A.lean': 'recall x : True\n' }) });
    assert.equal(problems.length, 1);
    assert.match(problems[0].detail, /no lean_lib is a default target/);
  });

  test('another Lake project below the root, and a lakefile.lean, are not judged', async () => {
    const { checkIntegrity, memoryTree } = await library();
    const lake = 'defaultTargets = ["Foo"]\n[[lean_lib]]\nname = "Foo"\nglobs = ["Foo.+"]\n';
    const nested = checkIntegrity({ base: null, head: memoryTree({ 'lakefile.toml': lake, 'sub/proofs/lakefile.toml': 'name = "other"\n', 'sub/proofs/X.lean': 'recall y : True\n' }) });
    assert.deepEqual(nested.problems, []);
    const dsl = checkIntegrity({ base: null, head: memoryTree({ 'lakefile.lean': 'import Lake\n', 'formal/proofs/P.lean': 'def p := 1\n' }) });
    assert.deepEqual(dsl.problems, [], 'a lakefile.lean is not read; the missing-olean check backs it up');
  });
});

// ---- the Lean-level comparison with the merged spec -----------------------------------------------------
//
// Text cannot say that a statement still means what it meant: a helper, a notation, a macro or an instance in a
// file that is not frozen can change what unchanged text elaborates to. After the build a Lean program dumps, for
// each recalled statement, what it rests on, and the same program runs on the merged spec. Here the program is
// stubbed: a test hands the stub the dump each side would print (leanDump), so the comparison, the axiom rules and
// the plumbing are checked without a build. The gated block further down runs real Lean.

const TOOLCHAIN = { toolchain: 'Lean (version 4.35.0, stub)', githash: 'abc123' };
const constant = (n, fields = {}) => ({ n, k: 'defn', m: 'formal.proofs.A', lp: [], t: `type of ${n}`, d: [], v: `value of ${n}`, ...fields });
const leanDump = ({ toolchain = TOOLCHAIN, recalls = {}, docs = [], constants = [] } = {}) => `${[
  JSON.stringify(toolchain),
  ...Object.entries(recalls).map(([id, { matches = [id], axioms = [] } = {}]) => JSON.stringify({ recall: id, matches, rests: matches.map((n) => ({ n, axioms })) })),
  ...docs.map((entry) => JSON.stringify({ doc: entry.name, m: entry.m ?? 'formal.specs.Defs.Gaps', cites: entry.cites, prop: entry.prop ?? false, axiom: entry.axiom ?? false })),
  ...constants.map((entry) => JSON.stringify(entry)),
].join('\n')}\n`;

const FOO = constant('Dep.foo', { k: 'thm', t: 'a statement about Div', d: ['Div'], v: undefined });
const DIV = (value = 'a / b = a / b') => constant('Div', { m: 'formal.specs.Defs.Gaps', t: 'Prop', v: value });
const GAP_AXIOM = (fields = {}) => constant('Gap.div_spec', { k: 'axiom', m: 'formal.trusted.Gaps', t: 'Div', d: ['Div'], v: undefined, tc: 'Div', ...fields });
const BASE_DOCS = [{ name: 'Div', cites: ['gap-div'], prop: true }];
const HEAD_DOCS = [{ name: 'Gap.div_spec', m: 'formal.trusted.Gaps', cites: ['gap-div'], axiom: true }];
// The dumps of an unchanged merged spec; a test replaces the part it is about.
const DUMPS = (head = {}, base = {}) => ({
  base: leanDump({ recalls: { 'Dep.foo': {} }, docs: BASE_DOCS, constants: [FOO, DIV()], ...base }),
  head: leanDump({ recalls: { 'Dep.foo': { axioms: ['propext', 'Classical.choice', 'Quot.sound'] } }, docs: [...BASE_DOCS, ...HEAD_DOCS], constants: [FOO, DIV(), GAP_AXIOM()], ...head }),
});
const compare = async ({ base, head, recalled = ['Dep.foo'], ids = ['gap-div'] }) => {
  const { parseDump, semanticProblems } = await library();
  return semanticProblems({ base: parseDump(base), head: parseDump(head), recalled, acceptedIds: new Set(ids) });
};
const kinds = (result) => result.problems.map((problem) => problem.kind);

describe('the Lean program: what runs, and what an unusable run means', () => {
  test('it runs on the built head and on a build of the merged spec in a copy of its own, and the receipt records both', () => {
    const fx = layered();
    const dump = DUMPS();
    const result = checkTip(fx, { dump });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.json.label, LABEL);
    const [head, base] = ['head', 'base'].map((side) => JSON.parse(seen(fx, `dump-${side}-args.json`)));
    assert.deepEqual(head.recalls, ['Dep.foo']);
    assert.deepEqual(head.ids, ['gap-div'], 'only the records the owner accepted');
    assert.deepEqual(base.recalls, head.recalls);
    for (const module of ['formal.specs.Specs.A', 'formal.proofs.A', 'formal.proofs.Lemmas.L', 'formal.extraction.Ext']) assert.ok(head.modules.includes(module), `${module} is dumped`);
    assert.ok(!base.modules.includes('formal.proofs.Lemmas.L'), 'the merged spec has its own modules');
    assert.match(seen(fx, 'build-args'), /build --wfail --no-ansi/, 'the head is built with warnings as errors');
    assert.equal(seen(fx, 'base-build-args'), 'build --no-ansi', 'the merged spec is built as it stands');
    assert.ok(seen(fx, 'base-build-cwd').startsWith(fx.work) && seen(fx, 'base-build-cwd') !== seen(fx, 'build-cwd'), 'in a copy of its own');
    assert.ok(seen(fx, 'dump-head-cwd').endsWith('tree') && seen(fx, 'dump-base-cwd').endsWith('base'));
    for (const name of ['threads', 'base-threads', 'dump-head-threads', 'dump-base-threads']) assert.equal(seen(fx, name), '2');
    assert.equal(result.json.schema, 2, 'the receipt version whose acceptance carries this comparison');
    assert.equal(JSON.parse(fs.readFileSync(path.join(fx.receipts, `${fx.tip}.json`), 'utf8')).schema, 2);
    const { semantic } = result.json.integrity;
    assert.deepEqual(semantic.toolchain, { lean: TOOLCHAIN.toolchain, githash: TOOLCHAIN.githash });
    assert.deepEqual(semantic.bindings, [{ axiom: 'Gap.div_spec', record: 'gap-div', proposition: 'Div' }]);
    assert.deepEqual(semantic.statements.map((s) => [s.name, s.declaration, s.constants]), [['Dep.foo', 'Dep.foo', 2]]);
    assert.deepEqual(semantic.dumps, { base: sha256(dump.base), head: sha256(dump.head) });
    assert.match(result.stderr, /Lean check \(Lean \(version 4\.35\.0, stub\)\): recalled declarations compared: 1 \(2 project constants\); Trusted axioms bound to their records: 1/);
    assert.deepEqual(result.json.externals.records.map((r) => r.id), ['gap-div']);
  });

  test('the receipt names the records the Lean program bound, even when the text of the files shows no tie', async () => {
    const { recordDigest } = await library();
    const { 'formal/trusted/Gaps.lean': _made, ...withoutTrusted } = HEAD_FILES;
    const fx = layered({ head: withoutTrusted });
    const result = checkTip(fx, { dump: DUMPS() });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.json.integrity.ties, [], 'no file of the commit has an axiom declaration to tie');
    assert.deepEqual(result.json.integrity.semantic.bindings, [{ axiom: 'Gap.div_spec', record: 'gap-div', proposition: 'Div' }]);
    assert.deepEqual(result.json.externals.records, [{ id: 'gap-div', sha256: recordDigest(record()) }]);
  });

  test('a tie the text finds that the Lean program did not bind is a disagreement, and is refused', () => {
    const fx = layered();
    const result = checkTip(fx, { dump: DUMPS({ constants: [FOO, DIV()], docs: BASE_DOCS }) });
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(result.json.integrity.problems.map((p) => [p.kind, p.file, p.statement]), [['tie-not-bound', 'formal/trusted/Gaps.lean', 'div_spec']]);
    assert.match(result.json.label, /ties the axiom div_spec to the record gap-div, but the Lean program bound no axiom to that record/);
  });

  test('the externals file is read once: one that cannot be read is a refusal, also when only the Lean pass needs it', () => {
    const { 'formal/trusted/Gaps.lean': _made, ...withoutTrusted } = HEAD_FILES;
    const fx = layered({ head: withoutTrusted });
    write(path.join(fx.repo, '.formalising', 'auto-fv', 'externals.json'), '{not json');
    const result = checkTip(fx, { dump: DUMPS() });
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.json.code, 'run-state-unreadable');
    assert.equal(JSON.parse(fs.readFileSync(result.json.receipt, 'utf8')).accepted, false);
  });

  test('the receipt carries the digest of externals.json even when no rule needed a record, and null only when there is no file', () => {
    const { 'formal/trusted/Gaps.lean': _made, ...withoutTrusted } = HEAD_FILES;
    const unchanged = () => { const { base } = DUMPS(); return { base, head: DUMPS({ docs: BASE_DOCS, constants: [FOO, DIV()] }).head }; };
    for (const externals of [EXTERNALS(), EXTERNALS(record({ id: 'unrelated' }))]) {
      const fx = layered({ head: withoutTrusted, externals });
      const file = path.join(fx.repo, '.formalising', 'auto-fv', 'externals.json');
      const result = checkTip(fx, { dump: unchanged() });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.json.externals, { file, sha256: sha256(fs.readFileSync(file)), records: [] });
    }
    // A check that stops at the integrity rules, before any later rule reads the file, records it as well.
    const stopped = layered({ head: { ...withoutTrusted, 'formal/specs/Specs/A.lean': SPEC_HEAD.replace('0 < n', '0 ≤ n') }, externals: EXTERNALS() });
    const stoppedFile = path.join(stopped.repo, '.formalising', 'auto-fv', 'externals.json');
    const early = checkTip(stopped);
    assert.equal(early.json.accepted, false);
    assert.deepEqual(early.json.externals, { file: stoppedFile, sha256: sha256(fs.readFileSync(stoppedFile)), records: [] });
    const missing = checkTip(layered({ head: withoutTrusted, externals: null }), { dump: unchanged() });
    assert.equal(missing.status, 0, missing.stderr);
    assert.deepEqual(missing.json.externals, { file: null, sha256: null, records: [] });
  });

  test('without a merged spec nothing is compared and no Lean program runs', () => {
    const fx = layered();
    const result = check(fx, { commit: fx.tip, oleans: OLEANS, noBase: true });
    assert.equal(result.json.label, 'built, integrity not checked');
    assert.equal(fs.existsSync(path.join(fx.stub, 'dump-head-args.json')), false);
    assert.equal(fs.existsSync(path.join(fx.stub, 'base-build-args')), false, 'the merged spec is not built either');
  });

  test('a Lean program that fails or prints nothing usable is not an acceptance, on either side', () => {
    for (const [side, options, expected] of [
      ['head', { dumpFail: { head: 3 } }, /the Lean check could not run: the Lean program failed on the head \(exit 3\)/],
      ['base', { dumpFail: { base: 4 } }, /the Lean check could not run: the Lean program failed on the base \(exit 4\)/],
      ['head', { dump: { head: 'nothing but noise\n' } }, /the Lean check could not run: the Lean program's output for the head cannot be read \(the Lean program printed no toolchain line\)/],
      ['base', { dump: { base: '' } }, /output for the base cannot be read/],
    ]) {
      const fx = layered();
      const result = checkTip(fx, options);
      assert.equal(result.status, 1, `${side}: ${result.stderr}`);
      assert.equal(result.json.accepted, false);
      assert.match(result.json.label, expected);
      assert.equal(JSON.parse(fs.readFileSync(result.json.receipt, 'utf8')).accepted, false);
    }
  });

  test('a merged spec that does not build cannot be compared with, so the head is not accepted', () => {
    const fx = layered({ recorded: true });
    const result = checkTip(fx, { baseStatus: 1, baseOut: 'error: Specs/A.lean:3:0: unknown identifier\n' });
    assert.equal(result.status, 1);
    assert.match(result.json.label, /the Lean check could not run: the merged spec [0-9a-f]{12} does not build/);
    const other = layered();
    const loose = checkTip(other, { baseStatus: 1, baseOut: 'error: Specs/A.lean:3:0: unknown identifier\n' });
    assert.match(loose.json.label, /the Lean check could not run: the spec base [0-9a-f]{12} does not build/, 'a base that is not the recorded merge is not called the merged spec');
  });
});

describe('the Lean program: what a changed meaning is', () => {
  test('a definition a statement rests on that changed is refused, with unchanged statement text', () => {
    const fx = layered();
    const dump = DUMPS({ constants: [FOO, DIV('a / b = b'), GAP_AXIOM()] });
    const result = checkTip(fx, { dump });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.json.accepted, false);
    const problem = result.json.integrity.problems.find((p) => p.kind === 'statement-meaning-changed');
    assert.equal(problem.statement, 'Dep.foo');
    assert.match(problem.detail, /Div, which it rests on, changed/);
    assert.match(result.json.label, /^build check failed: Lean check: Dep\.foo: the statement Dep\.foo \(Dep\.foo\) no longer means what it meant/);
    assert.match(result.stderr, /not accepted: statement-meaning-changed/);
  });

  test('the statement itself changed, a definition it rests on is gone, a toolchain that moved', async () => {
    const statement = await compare({ ...DUMPS({ constants: [constant('Dep.foo', { k: 'thm', t: 'weaker', d: ['Div'], v: undefined }), DIV(), GAP_AXIOM()] }) });
    assert.match(statement.problems[0].detail, /its type changed/);
    const gone = await compare({ ...DUMPS({ constants: [FOO, GAP_AXIOM()] }) });
    assert.match(gone.problems[0].detail, /Div, which it rests on, is gone/);
    const moved = await compare({ ...DUMPS({ toolchain: { toolchain: 'Lean (version 4.36.0)', githash: 'ffff' } }) });
    assert.deepEqual(kinds(moved), ['toolchain-changed']);
  });

  test('what a statement does not rest on may change, and a proof is not part of what it rests on', async () => {
    const side = (extra) => leanDump({ recalls: { 'Dep.foo': {} }, constants: [FOO, DIV(), ...extra] });
    const unrelated = await compare({ base: side([constant('Other', { v: 'one' })]), head: side([constant('Other', { v: 'two' })]) });
    assert.deepEqual(unrelated.problems, []);
    const proofChanged = await compare({ base: side([]), head: leanDump({ recalls: { 'Dep.foo': {} }, constants: [constant('Dep.foo', { k: 'thm', t: 'a statement about Div', d: ['Div', 'helper'], v: undefined }), DIV(), constant('helper', { v: 'a proof helper' })] }) });
    assert.deepEqual(proofChanged.problems, [], 'a theorem is its type only; a new helper it cites is not a dependency of its type');
  });

  test('a declaration whose name ends with the recalled name that the merged spec lacked is a shadow', async () => {
    const shadow = await compare({ ...DUMPS({ recalls: { 'Dep.foo': { matches: ['Dep.foo', 'Cheat.Dep.foo'] } } }) });
    assert.deepEqual(kinds(shadow), ['statement-shadowed']);
    assert.match(shadow.problems[0].detail, /Cheat\.Dep\.foo \(added\)/);
    const gone = await compare({ ...DUMPS({ recalls: { 'Dep.foo': { matches: [] } } }) });
    assert.match(gone.problems[0].detail, /Dep\.foo \(gone\)/);
  });

  test('a recall that resolves to no project declaration at the merged spec cannot be compared', async () => {
    const unresolved = await compare({ ...DUMPS({}, { recalls: { 'Dep.foo': { matches: [] } } }) });
    assert.deepEqual(kinds(unresolved).slice(0, 1), ['statement-unresolved']);
  });
});

describe('the Lean program: the axioms a statement may rest on', () => {
  test('Lean’s three, a project axiom the merged spec had, and an axiom bound to its accepted record are allowed', async () => {
    const result = await compare({ ...DUMPS() });
    assert.deepEqual(result.problems, []);
    assert.deepEqual(result.bindings, [{ axiom: 'Gap.div_spec', record: 'gap-div', proposition: 'Div' }]);
    const old = constant('Old.sha_spec', { k: 'axiom', m: 'formal.trusted.Sha', t: 'True', v: undefined, tc: 'True' });
    const had = leanDump({ recalls: { 'Dep.foo': { axioms: ['Old.sha_spec'] } }, constants: [FOO, DIV(), old] });
    assert.deepEqual((await compare({ base: had, head: had })).problems, [], 'an axiom the merged spec had, unchanged');
    const changed = await compare({ base: had, head: leanDump({ recalls: { 'Dep.foo': { axioms: ['Old.sha_spec'] } }, constants: [FOO, DIV(), constant('Old.sha_spec', { k: 'axiom', m: 'formal.trusted.Sha', t: 'False', v: undefined, tc: 'False' })] }) });
    assert.deepEqual(kinds(changed), ['axiom-changed']);
  });

  test('sorry adds an axiom that is not the project’s, so a statement resting on it is refused', async () => {
    const result = await compare({ ...DUMPS({ recalls: { 'Dep.foo': { axioms: ['propext', 'sorryAx'] } } }) });
    assert.ok(kinds(result).includes('axiom-not-allowed'));
    assert.match(result.problems.find((p) => p.kind === 'axiom-not-allowed').detail, /rests on the axiom sorryAx/);
  });

  test('a statement may keep a native_decide or bv_decide axiom it rested on at the merged spec, and may not gain one', async () => {
    const [oldName, ours, theirs] = ['Lean.ofReduceBool', 'Dep.foo._native.native_decide.ax_1', 'Dep.foo._native.bv_decide.ax_1'];
    const resting = (axioms) => ({ recalls: { 'Dep.foo': { axioms: ['propext', ...axioms] } } });
    const same = (axioms) => DUMPS({ ...resting(axioms), constants: [FOO, DIV()], docs: BASE_DOCS }, resting(axioms));
    for (const axiom of [oldName, ours]) {
      assert.deepEqual(kinds(await compare(same([axiom]))), [], `${axiom}: the merged spec rested on it already`);
      const added = await compare({ ...DUMPS({ ...resting([axiom]), constants: [FOO, DIV()], docs: BASE_DOCS }) });
      assert.deepEqual(kinds(added), ['native-added'], `${axiom}: the merged spec did not`);
      assert.match(added.problems[0].detail, new RegExp(`rests on ${axiom.replaceAll('.', '\\.')}, an axiom that native_decide or bv_decide adds, and it did not rest on it at the merged spec`));
    }
    const swapped = await compare({ ...DUMPS({ ...resting([theirs]), constants: [FOO, DIV()], docs: BASE_DOCS }, resting([ours])) });
    assert.deepEqual(kinds(swapped), ['native-added'], 'another native axiom than the one it had');
    const made = constant(ours, { k: 'axiom', m: 'formal.proofs.A', t: 'reduceBool b = true', v: undefined, tc: null });
    const base = { ...resting([ours]), constants: [FOO, DIV(), made], docs: BASE_DOCS };
    const unchanged = await compare({ base: leanDump(base), head: leanDump(base) });
    assert.deepEqual(kinds(unchanged), []);
    const changed = await compare({ base: leanDump(base), head: leanDump({ ...base, constants: [FOO, DIV(), { ...made, t: 'reduceBool c = true' }] }) });
    assert.deepEqual(kinds(changed), ['axiom-changed'], 'the generated name with another proposition is not the merged spec’s axiom');
    const fresh = constant('Dep.helper._native.native_decide.ax_1', { k: 'axiom', m: 'formal.proofs.A', t: 'reduceBool d = true', v: undefined, tc: null });
    const plain = { ...resting([]), constants: [FOO, DIV()], docs: BASE_DOCS };
    const unreached = await compare({ base: leanDump(plain), head: leanDump({ ...plain, constants: [FOO, DIV(), fresh] }) });
    assert.deepEqual(kinds(unreached), ['native-added'], 'a new native axiom that no statement rests on is refused too');
  });

  test('a new axiom outside Trusted is refused even when its docstring cites an accepted record', async () => {
    const result = await compare({ ...DUMPS({ constants: [FOO, DIV(), GAP_AXIOM({ m: 'formal.proofs.Cheat' })], docs: [...BASE_DOCS, { ...HEAD_DOCS[0], m: 'formal.proofs.Cheat' }] }) });
    assert.deepEqual(kinds(result), ['axiom-not-allowed']);
    assert.match(result.problems[0].detail, /declared outside Trusted/);
  });

  test('an axiom that asserts something other than the proposition its record is tied to is refused, False included', async () => {
    const strengthened = await compare({ ...DUMPS({ constants: [FOO, DIV(), GAP_AXIOM({ tc: 'False', d: [] })] }) });
    assert.deepEqual(kinds(strengthened), ['trusted-axiom-unbound']);
    assert.match(strengthened.problems[0].detail, /asserts False, but the record gap-div is tied to the proposition Div/);
    const compound = await compare({ ...DUMPS({ constants: [FOO, DIV(), GAP_AXIOM({ tc: null })] }) });
    assert.match(compound.problems[0].detail, /something that is not one proposition/);
  });

  test('the record must be accepted, and tied to exactly one frozen proposition in the merged spec', async () => {
    const notAccepted = await compare({ ...DUMPS(), ids: [] });
    assert.match(notAccepted.problems[0].detail, /must cite exactly one accepted externals record in its docstring \(it cites 0\)/);
    const untied = await compare({ ...DUMPS({}, { docs: [] }) });
    assert.match(untied.problems[0].detail, /tied to 0 propositions in the frozen spec of the merged spec/);
    const inTrusted = await compare({ ...DUMPS({}, { docs: [{ name: 'Div', m: 'formal.trusted.Old', cites: ['gap-div'], prop: true }] }) });
    assert.match(inTrusted.problems[0].detail, /tied to 0 propositions/, 'a proposition in Trusted is not a frozen spec statement');
    const twice = await compare({ ...DUMPS({}, { docs: [...BASE_DOCS, { name: 'Other', cites: ['gap-div'], prop: true }] }) });
    assert.match(twice.problems[0].detail, /tied to 2 propositions/);
  });

  test('the proposition a record is tied to must be the merged spec’s own', async () => {
    const result = await compare({ ...DUMPS({ constants: [FOO, DIV('a / b = b'), GAP_AXIOM()] }), recalled: [] });
    assert.deepEqual(kinds(result), ['trusted-axiom-unbound']);
    assert.match(result.problems[0].detail, /the proposition Div that the record gap-div is tied to changed/);
  });

  test('a record that an axiom of the merged spec already cites cannot authorise a second axiom', async () => {
    const old = constant('Old.div_spec', { k: 'axiom', m: 'formal.trusted.Old', t: 'Div', d: ['Div'], v: undefined, tc: 'Div' });
    const oldDoc = { name: 'Old.div_spec', m: 'formal.trusted.Old', cites: ['gap-div'], axiom: true };
    const result = await compare({ ...DUMPS({ constants: [FOO, DIV(), old, GAP_AXIOM()], docs: [...BASE_DOCS, oldDoc, ...HEAD_DOCS] }, { constants: [FOO, DIV(), old], docs: [...BASE_DOCS, oldDoc] }) });
    assert.deepEqual(kinds(result), ['trusted-axiom-unbound']);
    assert.match(result.problems[0].detail, /is cited by 2 axioms/);
  });

  test('the same record cited by two new axioms ties only one', async () => {
    const second = GAP_AXIOM({ n: 'Gap.div_spec2' });
    const result = await compare({ ...DUMPS({ constants: [FOO, DIV(), GAP_AXIOM(), second], docs: [...BASE_DOCS, ...HEAD_DOCS, { ...HEAD_DOCS[0], name: 'Gap.div_spec2' }] }) });
    assert.deepEqual(kinds(result), ['trusted-axiom-unbound', 'trusted-axiom-unbound']);
  });

  test('a recalled declaration the Lean program printed no constant for is refused, never compared as empty', async () => {
    const without = () => leanDump({ recalls: { 'Dep.foo': {} }, constants: [DIV()] });
    const head = await compare({ base: leanDump({ recalls: { 'Dep.foo': {} }, constants: [FOO, DIV()] }), head: without() });
    assert.deepEqual(kinds(head), ['statement-unresolved']);
    assert.match(head.problems[0].detail, /printed no constant for Dep\.foo on the head/);
    const both = await compare({ base: without(), head: without() });
    assert.match(both.problems[0].detail, /on the base and head/);
  });

  test('a line of the output that starts like JSON and is not is an error', async () => {
    const { parseDump } = await library();
    assert.throws(() => parseDump(`${leanDump()}{"n": broken\n`), /not valid JSON/);
  });

  test('a declaration that was not an axiom at the merged spec and is one now is a new axiom', async () => {
    const was = constant('Gap.div_spec', { k: 'thm', t: 'Div', d: ['Div'], v: undefined });
    const result = await compare({ base: leanDump({ constants: [DIV(), was] }), head: leanDump({ constants: [DIV(), GAP_AXIOM({ m: 'formal.proofs.Cheat' })] }), recalled: [] });
    assert.deepEqual(kinds(result), ['axiom-not-allowed']);
    assert.match(result.problems[0].detail, /new since the merged spec and is declared outside Trusted/);
  });

  test('a Lean program output without its toolchain line is an error, and lines that are not JSON are skipped', async () => {
    const { parseDump } = await library();
    assert.throws(() => parseDump('{"recall":"x","matches":[],"rests":[]}\n'), /no toolchain line/);
    assert.equal(parseDump(`warning: something\n${leanDump()}`).toolchain.githash, 'abc123');
  });
});

describe('every spec, proof and extraction file must have been built', () => {
  test('a proof file whose module Lake did not build is refused, whatever the lakefile says and with no recall in the file', () => {
    const fx = layered();
    const result = checkTip(fx, { oleans: ['formal/specs/Specs/A', 'formal/proofs/Lemmas/L', 'formal/extraction/Ext'] });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.json.accepted, false);
    assert.match(result.json.label, /^build check failed: Lake did not build formal\/proofs\/A\.lean from that file in this build \(lake build --no-build does not report it up to date\)$/);
    assert.equal(fs.existsSync(path.join(fx.stub, 'dump-head-args.json')), false, 'no Lean program runs on a build that is incomplete');
  });

  test('an extraction file and a new lemma file are held to it too, and the label counts the rest', () => {
    const fx = layered();
    const result = checkTip(fx, { oleans: ['formal/specs/Specs/A'] });
    assert.match(result.json.label, /Lake did not build formal\/extraction\/Ext\.lean from that file in this build .* \(and 2 more\)$/);
  });

  test('Lake is asked about the files that could be one module one at a time, the others together, and a failing group file by file', () => {
    const calls = (fx) => fs.readFileSync(path.join(fx.stub, 'source-checks'), 'utf8').trim().split('\n').map((line) => line.trim().split(' '));
    // In a lakefile.lean project formal/specs/Specs/A.lean and formal/proofs/A.lean could both be the module A.
    const fx = layered({ dsl: true });
    const accepted = checkTip(fx);
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.deepEqual(calls(fx), [['formal/extraction/Ext.lean', 'formal/proofs/Lemmas/L.lean'], ['formal/proofs/A.lean'], ['formal/specs/Specs/A.lean']]);
    assert.deepEqual(accepted.json.integrity.sourceCheck, { files: 4, calls: 3 });
    const failing = layered({ dsl: true });
    const refused = checkTip(failing, { oleans: ['formal/specs/Specs/A', 'formal/proofs/A', 'formal/proofs/Lemmas/L'] });
    assert.equal(refused.status, 1);
    assert.deepEqual(calls(failing), [['formal/extraction/Ext.lean', 'formal/proofs/Lemmas/L.lean'], ['formal/proofs/A.lean'], ['formal/specs/Specs/A.lean'], ['formal/extraction/Ext.lean'], ['formal/proofs/Lemmas/L.lean']]);
    assert.deepEqual(refused.json.integrity.sourceCheck, { files: 4, calls: 5 });
    const plain = layered();
    checkTip(plain);
    assert.equal(calls(plain).length, 1, 'with no name two files could share, one call asks about all of them');
    assert.equal(calls(plain)[0].length, 4);
  });

  test('in a lakefile.lean project, where no globs are read, the same holds, and a module named below a source folder counts', () => {
    const dsl = layered({ dsl: true });
    const missing = checkTip(dsl, { oleans: ['formal/specs/Specs/A', 'formal/proofs/A', 'formal/proofs/Lemmas/L'] });
    assert.match(missing.json.label, /Lake did not build formal\/extraction\/Ext\.lean from that file in this build/);
    const shifted = layered({ dsl: true });
    const accepted = checkTip(shifted, { oleans: ['formal/specs/Specs/A', 'proofs/A', 'proofs/Lemmas/L', 'extraction/Ext'] });
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.equal(accepted.json.accepted, true);
  });

  test('which modules a file can have: below a library’s source folder, or for a lakefile.lean its path or any suffix of it', async () => {
    const { checkIntegrity, memoryTree } = await library();
    const toml = checkIntegrity({ base: null, head: memoryTree({ 'lakefile.toml': 'defaultTargets = ["P"]\n[[lean_lib]]\nname = "P"\nsrcDir = "formal"\nglobs = ["P.+"]\n', 'formal/P/proofs/X.lean': 'def x := 1\n' }) });
    assert.deepEqual(toml.required.map((r) => [r.rel, r.modules]), [['formal/P/proofs/X.lean', ['P.proofs.X']]]);
    const dsl = checkIntegrity({ base: null, head: memoryTree({ 'lakefile.lean': 'import Lake\n', 'formal/proofs/P.lean': 'def p := 1\n', 'lean-toolchain': 'x\n' }) });
    assert.deepEqual(dsl.required.map((r) => [r.rel, r.modules]), [['formal/proofs/P.lean', ['formal.proofs.P', 'proofs.P', 'P']]]);
  });

  test('a lean-toolchain that changed since the merged spec is refused like the lakefile', async () => {
    const { checkIntegrity, memoryTree } = await library();
    const lake = 'defaultTargets = ["P"]\n[[lean_lib]]\nname = "P"\n';
    const was = memoryTree({ 'lakefile.toml': lake, 'lean-toolchain': 'leanprover/lean4:v4.35.0\n' });
    const now = memoryTree({ 'lakefile.toml': lake, 'lean-toolchain': 'leanprover/lean4:v4.36.0\n' });
    const { problems } = checkIntegrity({ base: was, head: now });
    assert.deepEqual(problems.map((p) => [p.kind, p.file]), [['frozen-file-changed', 'lean-toolchain']]);
  });
});

// ---- real Lean ---------------------------------------------------------------------------------------------
//
// Small projects with no dependency, built by the real `lake` and checked by the real Lean program. They run only
// when FVS_REAL_LEAN names a toolchain that is installed, for example:
//   FVS_REAL_LEAN=leanprover/lean4:v4.35.0 node --test --test-concurrency=2 tests/auto-build-check.test.cjs
// Each check builds the merged spec and the head, so these take some seconds each.

const REAL_LEAN = process.env.FVS_REAL_LEAN;
const REAL_LAKEFILE = 'name = "fx"\ndefaultTargets = ["Fx"]\n\n[[lean_lib]]\nname = "Fx"\nglobs = ["Fx.+"]\n';
const GUARD_NONE = (name) => `/-- '${name}' does not depend on any axioms -/\n#guard_msgs (whitespace := lax, substring := true) in\n#print axioms ${name}\n`;
const GAPS = '/-- The behaviour of the assumed operation, `gap-add`. -/\ndef Gap : Prop := ∀ n : Nat, n + 0 = n\n';
const REAL_BASE = {
  'lakefile.toml': REAL_LAKEFILE,
  'lean-toolchain': `${REAL_LEAN}\n`,
  'lake-manifest.json': JSON.stringify({ version: '1.1.0', packagesDir: '.lake/packages', packages: [], name: 'fx', lakeDir: '.lake' }),
  'Fx/Specs/Defs/Gaps.lean': GAPS,
  'Fx/Proofs/Helper.lean': 'def Fx.limit : Nat := 10\n',
  'Fx/Proofs/P.lean': 'import Fx.Proofs.Helper\n\ntheorem Fx.foo_spec : Fx.limit = 10 := by\n  sorry\n',
  'Fx/Specs/A.lean': 'import Fx.Proofs.P\n\nrecall Fx.foo_spec : Fx.limit = 10\n\n#print axioms Fx.foo_spec\n',
};
const REAL_HEAD = {
  'Fx/Proofs/P.lean': 'import Fx.Proofs.Helper\n\ntheorem Fx.foo_spec : Fx.limit = 10 := rfl\n',
  'Fx/Specs/A.lean': `import Fx.Proofs.P\n\nrecall Fx.foo_spec : Fx.limit = 10\n\n${GUARD_NONE('Fx.foo_spec')}`,
};

// Commits `REAL_BASE` then `head` on top, with the externals records the check reads.
const realFolders = [];
function realProject(head, { externals = EXTERNALS(record({ id: 'gap-add' })), remove = [], baseFiles = {} } = {}) {
  const baseMade = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-real-'));
  realFolders.push(baseMade);
  const base = fs.realpathSync(baseMade);
  const repo = path.join(base, 'repo');
  fs.mkdirSync(path.join(base, 'work'));
  git(base, 'init', '-q', '-b', 'main', repo);
  write(path.join(repo, '.gitignore'), '.lake/\n');
  for (const [name, text] of Object.entries({ ...REAL_BASE, ...baseFiles })) if (text !== null) write(path.join(repo, name), text);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'merged spec');
  const merged = git(repo, 'rev-parse', 'HEAD');
  for (const [name, text] of Object.entries(head)) write(path.join(repo, name), text);
  for (const name of remove) fs.rmSync(path.join(repo, name));
  write(path.join(repo, '.formalising', 'auto-fv', 'externals.json'), JSON.stringify(externals));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'proofs');
  return { base, repo, merged, tip: git(repo, 'rev-parse', 'HEAD'), receipts: path.join(base, 'receipts'), work: path.join(base, 'work') };
}
function realCheck(fx, args = []) {
  const run = sh(fx.base, process.execPath, [SCRIPT, '--project-root', fx.repo, '--commit', fx.tip, '--spec-base', fx.merged, '--receipt-dir', fx.receipts, '--workdir', fx.work, ...args], { TMPDIR: fx.base, LEAN_NUM_THREADS: '2' });
  let json = null;
  try { json = JSON.parse(run.stdout); } catch { /* reported by the assertions */ }
  return { status: run.status, json, stderr: run.stderr };
}

describe('real Lean: a statement that still reads the same but does not mean the same', { skip: REAL_LEAN ? false : 'FVS_REAL_LEAN does not name an installed toolchain' }, () => {
  after(() => { for (const folder of realFolders) fs.rmSync(folder, { recursive: true, force: true }); });

  test('proofs on top of an unchanged spec are accepted, and the receipt carries the comparison', () => {
    const result = realCheck(realProject(REAL_HEAD));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.json.label, LABEL);
    assert.deepEqual(result.json.integrity.semantic.statements.map((s) => [s.name, s.declaration]), [['Fx.foo_spec', 'Fx.foo_spec']]);
    assert.ok(result.json.integrity.semantic.statements[0].constants >= 2);
  });

  test('a helper in the proof folder that the statement reads, changed under unchanged statement text, is refused', () => {
    const result = realCheck(realProject({ ...REAL_HEAD, 'Fx/Proofs/Helper.lean': 'def Fx.limit : Nat := 5 + 5\n' }));
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.json.integrity.problems[0].kind, 'statement-meaning-changed');
    assert.match(result.json.integrity.problems[0].detail, /Fx\.limit, which it rests on, changed/);
  });

  test('a notation redefined in an imported file changes the elaborated statement under unchanged text, and is refused', () => {
    const notation = (body) => `notation "LIMIT" => (${body} : Nat)\n`;
    const baseFiles = {
      'Fx/Proofs/Helper.lean': notation('10'),
      'Fx/Proofs/P.lean': 'import Fx.Proofs.Helper\n\ntheorem Fx.foo_spec : LIMIT = 10 := by\n  sorry\n',
      'Fx/Specs/A.lean': 'import Fx.Proofs.P\n\nrecall Fx.foo_spec : LIMIT = 10\n\n#print axioms Fx.foo_spec\n',
    };
    const head = {
      'Fx/Proofs/P.lean': 'import Fx.Proofs.Helper\n\ntheorem Fx.foo_spec : LIMIT = 10 := rfl\n',
      'Fx/Specs/A.lean': `import Fx.Proofs.P\n\nrecall Fx.foo_spec : LIMIT = 10\n\n${GUARD_NONE('Fx.foo_spec')}`,
    };
    assert.equal(realCheck(realProject({ ...head, 'Fx/Proofs/Helper.lean': `${notation('10')}\n-- a comment\n` }, { baseFiles })).status, 0, 'the same notation is accepted');
    const result = realCheck(realProject({ ...head, 'Fx/Proofs/Helper.lean': notation('5 + 5') }, { baseFiles }));
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.json.integrity.problems[0].kind, 'statement-meaning-changed');
    assert.match(result.json.integrity.problems[0].detail, /its type changed/);
  });

  // The statement text and the spec file stay the same; only the imported helper differs between the two sides.
  const redefined = (statement, baseHelper, headHelper) => realCheck(realProject({
    'Fx/Proofs/Helper.lean': headHelper,
    'Fx/Proofs/P.lean': `import Fx.Proofs.Helper\n\ntheorem Fx.foo_spec : ${statement} := rfl\n`,
    'Fx/Specs/A.lean': `import Fx.Proofs.P\n\nrecall Fx.foo_spec : ${statement}\n\n${GUARD_NONE('Fx.foo_spec')}`,
  }, { baseFiles: {
    'Fx/Proofs/Helper.lean': baseHelper,
    'Fx/Proofs/P.lean': `import Fx.Proofs.Helper\n\ntheorem Fx.foo_spec : ${statement} := by\n  sorry\n`,
    'Fx/Specs/A.lean': `import Fx.Proofs.P\n\nrecall Fx.foo_spec : ${statement}\n\n#print axioms Fx.foo_spec\n`,
  } }));

  test('a macro redefined in an imported file changes the elaborated statement under unchanged text, and is refused', () => {
    const macro = (body) => `macro "LIMIT" : term => \`((${body} : Nat))\n`;
    const result = redefined('LIMIT = 10', macro('10'), macro('5 + 5'));
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.json.integrity.problems[0].kind, 'statement-meaning-changed');
  });

  test('an instance redefined in an imported file changes what the statement rests on, under unchanged text, and is refused', () => {
    const helper = (body) => `class Fx.HasLimit (α : Type) where\n  limit : Nat\n\ninstance Fx.instHasLimitNat : Fx.HasLimit Nat := ⟨${body}⟩\n`;
    assert.equal(redefined('@Fx.HasLimit.limit Nat _ = 10', helper('10'), `${helper('10')}\n-- a comment\n`).status, 0, 'the same instance is accepted');
    const result = redefined('@Fx.HasLimit.limit Nat _ = 10', helper('10'), helper('5 + 5'));
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.json.integrity.problems[0].kind, 'statement-meaning-changed');
    assert.match(result.json.integrity.problems[0].detail, /Fx\.instHasLimitNat, which it rests on, changed/);
  });

  test('a new Trusted axiom asserting False under a record tied to another proposition is refused; the bound one is accepted', () => {
    const trusted = (type) => `/-- Accepted assumption, \`gap-add\`. -/\naxiom Fx.gap_add_spec : ${type}\n`;
    const bound = realCheck(realProject({ ...REAL_HEAD, 'Fx/Trusted/Gaps.lean': `import Fx.Specs.Defs.Gaps\n\n${trusted('Gap')}` }));
    assert.equal(bound.status, 0, bound.stderr);
    assert.deepEqual(bound.json.integrity.semantic.bindings, [{ axiom: 'Fx.gap_add_spec', record: 'gap-add', proposition: 'Gap' }]);
    const strengthened = realCheck(realProject({ ...REAL_HEAD, 'Fx/Trusted/Gaps.lean': `import Fx.Specs.Defs.Gaps\n\n${trusted('False')}` }));
    assert.equal(strengthened.status, 1, strengthened.stderr);
    assert.ok(strengthened.json.integrity.problems.some((p) => p.kind === 'trusted-axiom-unbound' && /asserts False/.test(p.detail)), strengthened.stderr);
  });

  // A command that already exists can generate an axiom and its docstring, so the new Trusted file shows no axiom
  // for the text rules to tie (the command is in the merged spec already, so the axiom text in it is not an addition). Lean still binds it to its accepted record, and the receipt must say so.
  test('an axiom generated by a command is bound by Lean, and the receipt names its record with a digest', async () => {
    const { recordDigest } = await library();
    const generator = 'import Lean\nimport Fx.Specs.Defs.Gaps\nopen Lean Elab Command\n\nelab "gen_gap" : command => do\n  let name := mkIdent `Fx.gap_add_spec\n  elabCommand (← `(command| /-- Accepted assumption, `gap-add`. -/ axiom $name : Gap))\n';
    const files = { ...REAL_HEAD, 'Fx/Trusted/Gaps.lean': 'import Fx.Proofs.Gen\n\ngen_gap\n' };
    const result = realCheck(realProject(files, { baseFiles: { 'Fx/Proofs/Gen.lean': generator } }));
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.json.integrity.ties, [], 'the text of the Trusted file has no axiom');
    assert.deepEqual(result.json.integrity.semantic.bindings, [{ axiom: 'Fx.gap_add_spec', record: 'gap-add', proposition: 'Gap' }]);
    assert.deepEqual(result.json.externals.records, [{ id: 'gap-add', sha256: recordDigest(record({ id: 'gap-add' })) }]);
  });

  // A package inside the repository is built from the commit's own files and its constants are not read by the
  // Lean-level comparison, so a change in it, under an unchanged manifest, could turn a false statement true.
  describe('a Lake path package inside the repository', () => {
    const MANIFEST = JSON.stringify({ version: '1.3.0', packagesDir: '.lake/packages', packages: [{ type: 'path', scope: '', name: 'dep', manifestFile: 'lake-manifest.json', inherited: false, dir: 'vendor/dep', copy: false, configFile: 'lakefile.toml' }], name: 'fx', lakeDir: '.lake', fixedToolchain: false });
    const baseFiles = (good) => ({
      'lakefile.toml': `${REAL_LAKEFILE}\n[[require]]\nname = "dep"\npath = "vendor/dep"\n`,
      'lake-manifest.json': MANIFEST,
      'vendor/dep/lakefile.toml': 'name = "dep"\n\n[[lean_lib]]\nname = "Dep"\n',
      'vendor/dep/Dep.lean': `def Dep.Good : Prop := ${good}\n`,
      'Fx/Proofs/P.lean': 'import Dep\n\ntheorem Fx.target : Dep.Good := by\n  sorry\n',
      'Fx/Specs/A.lean': 'import Fx.Proofs.P\n\nrecall Fx.target : Dep.Good\n\n#print axioms Fx.target\n',
    });
    const head = (dep) => ({
      ...(dep === undefined ? {} : { 'vendor/dep/Dep.lean': `def Dep.Good : Prop := ${dep}\n` }),
      'Fx/Proofs/P.lean': 'import Dep\n\ntheorem Fx.target : Dep.Good := trivial\n',
      'Fx/Specs/A.lean': `import Fx.Proofs.P\n\nrecall Fx.target : Dep.Good\n\n${GUARD_NONE('Fx.target')}`,
    });
    const run = (fx) => realCheck(fx, ['--packages', fs.mkdtempSync(path.join(fx.base, 'packages-'))]);

    test('one that is unchanged is accepted, and the receipt names its tree', () => {
      const fx = realProject(head(), { baseFiles: baseFiles('True') });
      const result = run(fx);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.json.integrity.pathPackages, [{ name: 'dep', dir: 'vendor/dep', tree: git(fx.repo, 'rev-parse', `${fx.tip}:vendor/dep`) }]);
    });

    test('Dep.Good changed from False to True under an unchanged manifest and an unchanged recall is refused, with no build', () => {
      const result = run(realProject(head('True'), { baseFiles: baseFiles('False') }));
      assert.equal(result.status, 1, result.stderr);
      assert.deepEqual(result.json.integrity.problems.map((p) => [p.kind, p.file]), [['path-package-changed', 'vendor/dep/']]);
      assert.equal(result.json.build, null, 'refused before the build');
    });
  });

  // Which file Lake compiled is Lake's to say. A file that no library maps, or one whose module name another
  // file already holds in this build, is not compiled just because that module's .olean exists.
  describe('a required file that Lake did not compile from that very file', () => {
    const BROKEN = 'theorem broken : 1 = 2 := by decide\n';
    const dslLakefile = 'import Lake\nopen Lake DSL\n\npackage fx\n\n@[default_target]\nlean_lib Fx where\n  globs := #[.submodules `Fx]\n';

    test('a proof file that no library maps is refused although a module with the end of its name was built', () => {
      const baseFiles = { 'lakefile.toml': null, 'lakefile.lean': dslLakefile };
      const clean = realCheck(realProject(REAL_HEAD, { baseFiles }));
      assert.equal(clean.status, 0, clean.stderr);
      assert.deepEqual(clean.json.integrity.sourceCheck.files > 0, true);
      const hidden = realCheck(realProject({ ...REAL_HEAD, 'formal/Fx/Proofs/P.lean': BROKEN }, { baseFiles }));
      assert.equal(hidden.status, 1, hidden.stderr);
      assert.match(hidden.json.label, /^build check failed: Lake did not build formal\/Fx\/Proofs\/P\.lean from that file in this build/);
    });

    // Both libraries are default targets and the globs cover both files, so only Lake can say that one of the
    // two files was never compiled: it builds one job for the module name Same.
    for (const [first, second] of [['a', 'b'], ['b', 'a']]) {
      test(`two default libraries with the same module name from different source folders: the file built first (${first}) does not stand in for the other (${second})`, () => {
        const libs = [first, second].map((name) => `[[lean_lib]]\nname = "${name.toUpperCase()}"\nsrcDir = "${name}/proofs"\nroots = ["Same"]\n`).join('\n');
        const lakefile = `name = "fx"\ndefaultTargets = ["Fx", "${first.toUpperCase()}", "${second.toUpperCase()}"]\n\n[[lean_lib]]\nname = "Fx"\nglobs = ["Fx.+"]\n\n${libs}`;
        const baseFiles = { 'lakefile.toml': lakefile, [`${first}/proofs/Same.lean`]: 'def Same.ok : Nat := 1\n' };
        const clean = realCheck(realProject(REAL_HEAD, { baseFiles }));
        assert.equal(clean.status, 0, clean.stderr);
        const result = realCheck(realProject({ ...REAL_HEAD, [`${second}/proofs/Same.lean`]: BROKEN }, { baseFiles }));
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.json.label, new RegExp(`^build check failed: Lake did not build ${second}/proofs/Same\\.lean from that file in this build`));
      });
    }
  });

  // native_decide adds a generated axiom named after the theorem. The merged spec here proves foo_spec with it,
  // so the axiom exists on both sides; what counts is whether a statement rests on one it did not rest on there.
  describe('a native_decide axiom that the merged spec already had', () => {
    const NATIVE = 'Fx.foo_spec._native.native_decide.ax_1_1';
    const GUARD_ON = (name, axioms) => `/-- '${name}' depends on axioms: [${axioms.join(', ')}] -/\n#guard_msgs (whitespace := lax, substring := true) in\n#print axioms ${name}\n`;
    const spec = (foo, bar) => `import Fx.Proofs.P\n\nrecall Fx.foo_spec : Fx.limit = 10\n\n${foo}\nrecall Fx.bar_spec : Fx.limit = 10\n\n${bar}`;
    const proofs = (foo, bar) => `import Fx.Proofs.Helper\n\ntheorem Fx.foo_spec : Fx.limit = 10 := ${foo}\n\ntheorem Fx.bar_spec : Fx.limit = 10 := ${bar}\n`;
    const baseFiles = { 'Fx/Proofs/P.lean': proofs('by native_decide', 'by\n  sorry'), 'Fx/Specs/A.lean': spec('#print axioms Fx.foo_spec\n', '#print axioms Fx.bar_spec\n') };
    const kinds = (result) => result.json.integrity.problems.map((p) => p.kind);

    test('is kept, and flagged in the receipt, when the statement already rested on it', () => {
      const files = { 'Fx/Proofs/P.lean': proofs('by native_decide', 'rfl'), 'Fx/Specs/A.lean': spec(GUARD_ON('Fx.foo_spec', [NATIVE]), GUARD_NONE('Fx.bar_spec')) };
      const result = realCheck(realProject(files, { baseFiles }));
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.json.flags, ['Fx.foo_spec uses native_decide']);
    });

    // The generated axiom asserts something and is declared outside Trusted, which an allowed-axioms list refuses
    // for any other axiom; for this one the outcome has to be the one without a list.
    test('is kept and flagged the same way with an allowed-axioms list as without one, and a list does not excuse a new one', () => {
      const files = { 'Fx/Proofs/P.lean': proofs('by native_decide', 'rfl'), 'Fx/Specs/A.lean': spec(GUARD_ON('Fx.foo_spec', [NATIVE]), GUARD_NONE('Fx.bar_spec')) };
      const listed = (names, fx) => {
        const file = path.join(fx.base, 'allowed.json');
        write(file, JSON.stringify({ schema: 'fvs/auto-allowed-axioms', schemaVersion: 1, axioms: names }));
        return realCheck(fx, ['--allow-axioms', file]);
      };
      const without = realCheck(realProject(files, { baseFiles }));
      assert.equal(without.status, 0, without.stderr);
      for (const names of [[], [NATIVE]]) {
        const result = listed(names, realProject(files, { baseFiles }));
        assert.equal(result.status, 0, `${names.length} names: ${result.stderr}`);
        assert.deepEqual(result.json.flags, without.json.flags);
        assert.deepEqual(result.json.integrity.problems, without.json.integrity.problems);
      }
      const added = { 'Fx/Proofs/P.lean': proofs('by native_decide', 'Fx.foo_spec'), 'Fx/Specs/A.lean': spec(GUARD_ON('Fx.foo_spec', [NATIVE]), GUARD_ON('Fx.bar_spec', [NATIVE])) };
      const refused = listed([NATIVE], realProject(added, { baseFiles }));
      assert.equal(refused.status, 1, refused.stderr);
      assert.deepEqual(kinds(refused), ['native-added']);
    });

    test('is not enough for a statement that did not rest on it: proving another one with the first is refused', () => {
      const files = { 'Fx/Proofs/P.lean': proofs('by native_decide', 'Fx.foo_spec'), 'Fx/Specs/A.lean': spec(GUARD_ON('Fx.foo_spec', [NATIVE]), GUARD_ON('Fx.bar_spec', [NATIVE])) };
      const result = realCheck(realProject(files, { baseFiles }));
      assert.equal(result.status, 1, result.stderr);
      assert.deepEqual(kinds(result), ['native-added']);
      assert.equal(result.json.integrity.problems[0].statement, 'Fx.bar_spec');
      assert.match(result.json.integrity.problems[0].detail, /rests on Fx\.foo_spec\._native\.native_decide\.ax_1_1, an axiom that native_decide or bv_decide adds, and it did not rest on it at the merged spec/);
    });

    test('the same generated name asserting something else is not the merged spec’s axiom, and is refused', () => {
      const files = { 'Fx/Proofs/P.lean': proofs('by\n  have _h : (2 : Nat) + 2 = 4 := by native_decide\n  rfl', 'rfl'), 'Fx/Specs/A.lean': spec(GUARD_ON('Fx.foo_spec', [NATIVE]), GUARD_NONE('Fx.bar_spec')) };
      const result = realCheck(realProject(files, { baseFiles }));
      assert.equal(result.status, 1, result.stderr);
      assert.deepEqual(kinds(result), ['axiom-changed']);
      assert.equal(result.json.integrity.problems[0].statement, NATIVE);
    });
  });

  // A hand-written axiom that the merged spec already has asserts something, and a statement may rest on it
  // only if it cites the accepted record whose proposition it states. This holds with no allowed-axioms list.
  describe('a hand-written axiom of the merged spec that a statement rests on', () => {
    const GUARD = (axiom) => `/-- 'Fx.foo_spec' depends on axioms: [${axiom}] -/\n#guard_msgs (whitespace := lax, substring := true) in\n#print axioms Fx.foo_spec\n`;
    const trusted = (doc, type = 'Gap') => `import Fx.Specs.Defs.Gaps\n\n/-- ${doc} -/\naxiom Fx.gap_add_spec : ${type}\n`;
    const proofs = (body) => `import Fx.Proofs.Helper\nimport Fx.Trusted.Gaps\n\ntheorem Fx.foo_spec : Gap := ${body}\n`;
    const spec = (guard) => `import Fx.Proofs.P\n\nrecall Fx.foo_spec : Gap\n\n${guard}`;
    const project = (doc, type) => realProject(
      { 'Fx/Proofs/P.lean': proofs('Fx.gap_add_spec'), 'Fx/Specs/A.lean': spec(GUARD('Fx.gap_add_spec')) },
      { baseFiles: { 'Fx/Trusted/Gaps.lean': trusted(doc, type), 'Fx/Proofs/P.lean': proofs('by\n  sorry'), 'Fx/Specs/A.lean': spec('#print axioms Fx.foo_spec\n') } },
    );

    test('one that cites its accepted record and states that record’s proposition is accepted, and the receipt binds it', () => {
      const result = realCheck(project('Accepted assumption, `gap-add`.'));
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.json.integrity.semantic.bindings, [{ axiom: 'Fx.gap_add_spec', record: 'gap-add', proposition: 'Gap' }]);
      assert.deepEqual(result.json.externals.records.map((entry) => entry.id), ['gap-add']);
    });

    test('one that cites no record, or states something else than its record’s proposition, is refused', () => {
      const none = realCheck(project('An assumption about addition.'));
      assert.equal(none.status, 1, none.stderr);
      assert.deepEqual(none.json.integrity.problems.map((problem) => problem.kind), ['trusted-axiom-unbound']);
      assert.match(none.json.integrity.problems[0].detail, /rests on Fx\.gap_add_spec, an axiom whose type is a proposition, and it must cite exactly one accepted externals record in its docstring \(it cites 0\)/);
      // The same sentence as the record's proposition, but written out: it is not that proposition's constant.
      const other = realCheck(project('Accepted assumption, `gap-add`.', '∀ n : Nat, n + 0 = n'));
      assert.equal(other.status, 1, other.stderr);
      assert.ok(other.json.integrity.problems.some((problem) => problem.kind === 'trusted-axiom-unbound' && /asserts something that is not one proposition, but the record gap-add is tied to the proposition Gap/.test(problem.detail)), other.stderr);
    });
  });

  // An assumption record can cover several contract axioms and be tied to no frozen proposition. The axioms of the
  // merged spec that cite it were approved by the spec merge: they are kept and bound with no proposition, while a
  // new axiom that cites the same record stays refused.
  describe('merged-spec axioms that cite one accepted record tied to no frozen proposition', () => {
    const note = (name, type) => `/-- Accepted assumption, \`gap-note\`. -/\naxiom ${name} : ${type}\n`;
    const notes = (...extra) => ['', note('Fx.note_a', '(1 : Nat) = 1'), note('Fx.note_b', '(2 : Nat) = 2'), ...extra].join('\n');
    const guard = (axioms) => `/-- 'Fx.foo_spec' depends on axioms: [${axioms}] -/\n#guard_msgs (whitespace := lax, substring := true) in\n#print axioms Fx.foo_spec\n`;
    const externals = EXTERNALS(record({ id: 'gap-add' }), record({ id: 'gap-note' }));
    // The statement says what it rests on: one fact per axiom; the merged spec holds the first two axioms.
    const layout = ({ statement, imports = '', proof, axioms }) => ({
      'Fx/Proofs/P.lean': `import Fx.Trusted.Notes\n${imports}\ntheorem Fx.foo_spec : ${statement} := ${proof}\n`,
      'Fx/Specs/A.lean': `import Fx.Proofs.P\n\nrecall Fx.foo_spec : ${statement}\n\n${guard(axioms)}`,
    });
    const baseFor = (statement) => ({
      'Fx/Trusted/Notes.lean': notes(),
      'Fx/Proofs/P.lean': `import Fx.Trusted.Notes\n\ntheorem Fx.foo_spec : ${statement} := by\n  sorry\n`,
      'Fx/Specs/A.lean': `import Fx.Proofs.P\n\nrecall Fx.foo_spec : ${statement}\n\n#print axioms Fx.foo_spec\n`,
    });

    test('are accepted, and the receipt binds them to their record with no proposition', () => {
      const statement = '(1 : Nat) = 1 ∧ (2 : Nat) = 2';
      const result = realCheck(realProject(layout({ statement, proof: '⟨Fx.note_a, Fx.note_b⟩', axioms: 'Fx.note_a, Fx.note_b' }), { externals, baseFiles: baseFor(statement) }));
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.json.integrity.semantic.bindings, ['Fx.note_a', 'Fx.note_b'].map((axiom) => ({ axiom, record: 'gap-note', proposition: null })));
      assert.deepEqual(result.json.externals.records.map((entry) => entry.id), ['gap-note']);
    });

    test('do not excuse a new axiom that cites the same record', () => {
      const statement = '(1 : Nat) = 1 ∧ (2 : Nat) = 2 ∧ (3 : Nat) = 3';
      const head = { ...layout({ statement, imports: 'import Fx.Trusted.More\n', proof: '⟨Fx.note_a, Fx.note_b, Fx.note_c⟩', axioms: 'Fx.note_a, Fx.note_b, Fx.note_c' }), 'Fx/Trusted/More.lean': note('Fx.note_c', '(3 : Nat) = 3') };
      const result = realCheck(realProject(head, { externals, baseFiles: baseFor(statement) }));
      assert.equal(result.status, 1, result.stderr);
      assert.deepEqual(result.json.integrity.problems.map((problem) => problem.kind), ['trusted-axiom-unbound'], result.stderr);
      assert.match(result.json.integrity.problems[0].detail, /the record gap-note is tied to 0 propositions in the frozen spec of the merged spec; it must be tied to exactly one, so the axiom Fx\.note_c has nothing to assert$/);
    });
  });

  // The names a statement rests on come from Lean's environment, in full, and whether an axiom's type is a
  // proposition comes from Lean too. The axiom is declared in the merged spec, so only the list is in question.
  test('the allowed axioms are matched by full name; a proposition outside Trusted is refused even when listed', () => {
    const rests = ({ folder, axiom, type, statement, proof, doc = null }) => realProject({
      'Fx/Proofs/P.lean': `import Fx.${folder}.Out\n\ntheorem Fx.foo_spec : ${statement} := ${proof}\n`,
      'Fx/Specs/A.lean': `import Fx.Proofs.P\n\nrecall Fx.foo_spec : ${statement}\n\n/-- 'Fx.foo_spec' depends on axioms: [${axiom}] -/\n#guard_msgs (whitespace := lax, substring := true) in\n#print axioms Fx.foo_spec\n`,
    }, { baseFiles: {
      [`Fx/${folder}/Out.lean`]: `${doc === null ? '' : `import Fx.Specs.Defs.Gaps\n\n/-- ${doc} -/\n`}axiom ${axiom} : ${type}\n`,
      'Fx/Proofs/P.lean': `import Fx.${folder}.Out\n\ntheorem Fx.foo_spec : ${statement} := by\n  sorry\n`,
      'Fx/Specs/A.lean': `import Fx.Proofs.P\n\nrecall Fx.foo_spec : ${statement}\n\n#print axioms Fx.foo_spec\n`,
    } });
    const allowing = (fx, ...names) => {
      const file = path.join(fx.base, 'allowed.json');
      write(file, JSON.stringify({ schema: 'fvs/auto-allowed-axioms', schemaVersion: 1, axioms: names }));
      return realCheck(fx, ['--allow-axioms', file]);
    };
    const data = { folder: 'Extraction', axiom: 'Fx.ext_value', type: 'Nat', statement: 'Fx.ext_value = Fx.ext_value', proof: 'rfl' };
    const listed = allowing(rests(data), 'Fx.ext_value');
    assert.equal(listed.status, 0, listed.stderr);
    assert.equal(listed.json.allowAxioms.names, 1);
    const unlisted = allowing(rests(data));
    assert.equal(unlisted.status, 1, unlisted.stderr);
    assert.deepEqual(unlisted.json.integrity.problems.map((p) => p.kind), ['axiom-not-allowed']);
    assert.match(unlisted.json.integrity.problems[0].detail, /rests on the axiom Fx\.ext_value, which the allowed axioms do not name/);
    assert.equal(allowing(rests(data), 'ext_value').status, 1, 'the end of a name is not the name');
    const prop = { folder: 'Extraction', axiom: 'Fx.ext_fact', type: '(10 : Nat) = 10', statement: '(10 : Nat) = 10', proof: 'Fx.ext_fact' };
    const generated = allowing(rests(prop), 'Fx.ext_fact');
    assert.equal(generated.status, 1, generated.stderr);
    assert.deepEqual(generated.json.integrity.problems.map((p) => p.kind), ['prop-axiom-outside-trusted']);
    // A hand-written Trusted axiom passes when it cites its accepted record and states exactly that record's proposition.
    const handWritten = allowing(rests({ ...prop, folder: 'Trusted', type: 'Gap', statement: 'Gap', doc: 'Accepted assumption, `gap-add`.' }), 'Fx.ext_fact');
    assert.equal(handWritten.status, 0, handWritten.stderr);
    const uncited = allowing(rests({ ...prop, folder: 'Trusted', type: 'Gap', statement: 'Gap', doc: 'An assumption about addition.' }), 'Fx.ext_fact');
    assert.equal(uncited.status, 1, 'a hand-written Prop axiom that cites no record is refused although listed');
    assert.deepEqual(uncited.json.integrity.problems.map((p) => p.kind), ['trusted-axiom-unbound']);
  });

  // A stitched file ends with a block that makes Lean compare each alias with the constant it stands for, so the
  // normal build runs the comparison. The extraction records the block and the file; the build check holds the
  // commit to both and to Lake having compiled that file. The block here has the shape the extraction appends,
  // without the Aeneas wrapper that a lifted constant needs.
  describe('a stitched file and the Lean check block recorded for it', () => {
    const block = (pair) => [
      '',
      '/-! The declared type of each alias above is the type of the constant it stands for. -/',
      'open Lean Meta Elab Command in',
      'run_cmd liftTermElabM do',
      `  for (consumer, provider) in [${pair}] do`,
      '    let a ← getConstInfo consumer',
      '    let b ← getConstInfo provider',
      '    unless a.levelParams.length == b.levelParams.length do',
      '      throwError "{consumer}: it has {a.levelParams.length} universe parameter(s), but {provider} has {b.levelParams.length}"',
      '    unless (← isDefEq a.type b.type) do',
      '      throwError "{consumer}: its type {a.type} is not the type {b.type} of {provider}"',
      '',
    ].join('\n');
    const CHECK = block('(`Fx.Ext.f, `Fx.Provider.f)');
    const alias = (type) => `import Lean\nimport Fx.Provider\n\n@[reducible] def Fx.Ext.f (x : Nat) : ${type} := _root_.Fx.Provider.f x\n`;
    const PROVIDER = 'def Fx.Provider.f (x : Nat) : Nat := x + 1\n';
    const FILE = 'Fx/Ext.lean';
    const stitched = (type = 'Nat') => `${alias(type)}${CHECK}`;
    const record = (text, fields = {}) => ({ extraction: { run: {
      crate: 'hmac',
      publication: [{ projectPath: FILE, sha256: sha256(text) }],
      stitch: [{ provider: 'sha2', replaced: [{ name: 'f' }], files: ['Ext.lean'] }],
      leanChecks: [{ file: 'Ext.lean', relativePath: FILE, module: 'Fx.Ext', items: 1, blockSha256: sha256(CHECK), blockBytes: Buffer.byteLength(CHECK), fileSha256: sha256(text), ...fields }],
    } } });
    // The extraction is part of the merged spec, so the file is the same on both sides; only the proofs are the head's.
    const project = (text, state, fields) => {
      const fx = realProject(REAL_HEAD, { baseFiles: { 'Fx/Provider.lean': PROVIDER, [FILE]: text } });
      write(path.join(fx.repo, '.formalising', 'auto-fv', 'state.json'), JSON.stringify(state ?? record(text, fields)));
      return fx;
    };

    test('the file and block as recorded, compiled by Lake in the module the record names, are accepted and the receipt says so', () => {
      const result = realCheck(project(stitched()));
      assert.equal(result.status, 0, result.stderr);
      const { stitchChecks } = result.json.integrity;
      assert.deepEqual([stitchChecks.units, stitchChecks.files, stitchChecks.items, stitchChecks.builtChecked], [1, 1, 1, true]);
      assert.deepEqual(stitchChecks.entries.map((e) => [e.relativePath, e.module]), [[FILE, 'Fx.Ext']]);
    });

    test('an alias whose type is not the constant’s fails the build through the block itself', () => {
      const result = realCheck(project(stitched('Int')));
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.json.label, /^build check failed: Fx\/Ext\.lean:\d+: Fx\.Ext\.f: its type .* is not the type .* of Fx\.Provider\.f/);
      assert.equal(result.json.accepted, false);
    });

    test('the block taken out of the committed file, the record unchanged, is refused although the build is green', () => {
      const text = alias('Int');
      const result = realCheck(project(text, record(stitched('Int'))));
      assert.equal(result.status, 1, result.stderr);
      assert.ok(result.json.integrity.problems.some((p) => p.kind === 'stitch-file-changed' && p.file === FILE), JSON.stringify(result.json.integrity.problems));
    });

    test('a different block in the committed file than the one the record was made for is refused: the file is not the recorded one', () => {
      const text = `${alias('Int')}${block('(`Fx.Provider.f, `Fx.Provider.f)')}`;
      const result = realCheck(project(text, record(stitched('Int'))));
      assert.equal(result.status, 1, result.stderr);
      assert.ok(result.json.integrity.problems.some((p) => p.kind === 'stitch-file-changed'), JSON.stringify(result.json.integrity.problems));
    });

    test('a module name that Lake does not map the file to is refused after a green build', () => {
      const result = realCheck(project(stitched(), undefined, { module: 'Other.Ext' }));
      assert.equal(result.status, 1, result.stderr);
      assert.deepEqual(result.json.integrity.problems.map((p) => p.kind), ['stitch-module-mismatch']);
    });
  });
});

// The real run: the spec merged in the libcrux-hmac rc2 run and the proof head that followed it. The
// range adds guard blocks and docstring and prose edits in the spec files, edits prose in Defs/Gaps.lean,
// and adds Trusted/CoreAllocGaps.lean under the owner's ruling. Both trees are read from git objects.
// The checkout is named by FVS_RC2_LIBCRUX_VERIFY, and the test is skipped when that is not set:
//   FVS_RC2_LIBCRUX_VERIFY=/path/to/libcrux-verify node --test tests/auto-build-check.test.cjs
// Nothing in the checkout is written. Its run state (.formalising/auto-fv), when present, is only read.
const REAL = {
  repo: process.env.FVS_RC2_LIBCRUX_VERIFY,
  base: '7a2cd67422e2fbe8b6923f69893d7dd7ecb8ae43',
  head: '09511814c181892b0c31da2084ace9a7874f356a',
};
const haveReal = Boolean(REAL.repo) && fs.existsSync(REAL.repo) && [REAL.base, REAL.head].every((sha) => sh(REAL.repo, 'git', ['--no-optional-locks', 'cat-file', '-e', `${sha}^{commit}`]).status === 0);
const GAP_IDS = ['gap-core-u32-wrapping-div', 'gap-core-u32-wrapping-rem', 'gap-alloc-vec-into-boxed-slice', 'gap-alloc-vec-truncate'];
const realRunState = (name) => {
  const file = path.join(REAL.repo, '.formalising', 'auto-fv', name);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
};
// The run's own externals records, or null when the checkout has none. Records of the right shape are never
// made up: a test that needs the real ones is skipped without them.
const realRecords = () => realRunState('externals.json')?.records ?? null;
const NO_RECORDS = 'the checkout has no externals.json, so the real records are not available';

describe('the real libcrux-hmac rc2 range', { skip: haveReal ? false : 'FVS_RC2_LIBCRUX_VERIFY does not name a libcrux-verify checkout with the rc2 commits' }, () => {
  const load = async () => {
    const { gitTree, checkIntegrity, memoryTree, extractionLayout } = await library();
    const layout = extractionLayout(realRunState('state.json'), { root: REAL.repo, top: REAL.repo, prefix: '' });
    return { checkIntegrity, memoryTree, layout, base: gitTree(REAL.repo, REAL.base, '', layout), head: gitTree(REAL.repo, REAL.head, '', layout) };
  };

  test('the run state records the spec merge that is the base of the range', async (t) => {
    const specs = realRunState('specs.json');
    if (!specs) return t.skip('the checkout has no recorded specs.json');
    const { recordedSpecMerge } = await library();
    assert.equal(recordedSpecMerge({ prs: specs.prs.filter((pr) => pr.kind === 'spec') }), REAL.base);
  });

  test('is accepted: guard blocks, docstring and prose edits, and the Trusted file under the accepted ruling', async (t) => {
    const records = realRecords();
    if (!records) return t.skip(NO_RECORDS);
    const { checkIntegrity, base, head, layout } = await load();
    const { problems, ties } = checkIntegrity({ base, head, layout, externals: () => records });
    assert.deepEqual(problems, []);
    assert.deepEqual(ties.map((tie) => tie.record).sort(), [...GAP_IDS].sort());
    assert.ok(ties.every((tie) => tie.file === 'LibcruxHmac/Formal/Trusted/CoreAllocGaps.lean'));
  });

  test('is refused once a statement is weakened, a Defs body changes, or the ruling is missing', async (t) => {
    const records = realRecords();
    if (!records) return t.skip(NO_RECORDS);
    const { checkIntegrity, memoryTree, base, head, layout } = await load();
    const edit = (file, from, to) => { const copy = new Map(head); copy.set(file, memoryTree({ [file]: head.get(file).text().replace(from, to) }).get(file)); return copy; };
    const spec = 'LibcruxHmac/Formal/Specs/Specs/Hmac.lean';
    const weak = checkIntegrity({ base, head: edit(spec, '(h : U32.max < key.length ∨ U32.max < data.length)', '(h : U32.max < key.length)'), layout, externals: () => records });
    assert.deepEqual(weak.problems.map((p) => [p.kind, p.file, p.statement]), [['statement-changed', spec, 'hmac_panic']]);
    const defs = 'LibcruxHmac/Formal/Specs/Defs/Gaps.lean';
    const body = checkIntegrity({ base, head: edit(defs, 'b.val ≠ 0 → wrapping_div a b', 'b.val ≠ 1 → wrapping_div a b'), layout, externals: () => records });
    assert.deepEqual(body.problems.map((p) => [p.kind, p.file, p.statement]), [['frozen-file-changed', defs, 'U32WrappingDiv']]);
    const unruled = checkIntegrity({ base, head, layout, externals: () => [] });
    assert.deepEqual([...new Set(unruled.problems.map((p) => p.kind))], ['trusted-axiom-untied']);
    assert.equal(unruled.problems.length, 4);
  });

  test('is refused when the new axioms cite a record the owner has not accepted', async (t) => {
    const records = realRecords();
    if (!records) return t.skip(NO_RECORDS);
    const open = records.find((record) => record.status !== 'assumption-accepted');
    if (!open) return t.skip('the checkout has no externals record that is still open');
    const { checkIntegrity, memoryTree, base, head, layout } = await load();
    const file = 'LibcruxHmac/Formal/Trusted/CoreAllocGaps.lean';
    const copy = new Map(head);
    copy.set(file, memoryTree({ [file]: head.get(file).text().replaceAll('gap-core-u32-wrapping-div', open.id) }).get(file));
    const { problems } = checkIntegrity({ base, head: copy, layout, externals: () => records });
    assert.deepEqual(problems.map((p) => [p.kind, p.file]), [['trusted-axiom-untied', file]]);
  });

  // The engine lists full names and the Lean program reports full names. The guards in the spec files print
  // names relative to `namespace libcrux_hmac`, so here each printed name is resolved to the one declared name
  // it ends, and the Lean program's report is built from the files: an axiom declared under a Trusted folder
  // asserts something (a proposition), one in the extraction is a function, type or constant (measured with the
  // real Lean program on this run).
  test('the real statements pass the allowed-axioms check with the full names of what the extraction and Trusted files declare, and only with those', async () => {
    const { gitTree, readSpecSource, parseDump, allowedProblems, readAllowedAxioms } = await library();
    const head = gitTree(REAL.repo, REAL.head, '');
    const declared = new Map();
    const statements = new Map();
    const standard = ['propext', 'Classical.choice', 'Quot.sound'];
    for (const [rel, entry] of head) {
      if (!rel.endsWith('.lean')) continue;
      const text = entry.text();
      for (const statement of readSpecSource(text).statements) statements.set(statement.name, { rel, printed: (statement.axioms ?? []).filter((name) => !standard.includes(name)) });
      if (!/\/(Extraction|Trusted)\//.test(rel)) continue;
      // Aeneas puts `axiom` on one line and the name on the next, so the scan reads across lines.
      const namespaces = [];
      for (const match of text.matchAll(/^(?:namespace\s+(\S+)|(end)\s+\S+|(?:@\[[^\]]*\]\s*)?axiom\s+(\S+))/gm)) {
        if (match[1]) namespaces.push(match[1]);
        else if (match[2]) namespaces.pop();
        else declared.set([...namespaces, match[3]].join('.'), rel);
      }
    }
    const full = (printed) => {
      const hits = [...declared.keys()].filter((name) => name === printed || name.endsWith(`.${printed}`));
      assert.equal(hits.length, 1, `${printed} ends exactly one declared axiom`);
      return hits[0];
    };
    const resting = new Map([...statements].map(([name, { printed }]) => [name, printed.map(full)]));
    const used = new Set([...resting.values()].flat());
    assert.ok(statements.size >= 30 && used.size >= 70, `${statements.size} statements rest on ${used.size} non-standard axioms`);
    const target = 'libcrux_hmac.libcrux_sha2.hacl.hash_256';
    assert.ok(used.has(target));
    const dump = (asserting = (rel) => /\/Trusted\//.test(rel)) => parseDump(leanDump({
      recalls: Object.fromEntries([...resting].map(([name, axioms]) => [name, { axioms: [...standard, ...axioms] }])),
      constants: [...declared].map(([name, rel]) => constant(name, { k: 'axiom', m: rel.replace(/\.lean$/, '').replaceAll('/', '.'), t: 'type', v: undefined, pr: asserting(rel) })),
    }));
    const recalledFiles = new Map([...statements].map(([name, { rel }]) => [name, [rel]]));
    const list = (names) => ({ names: new Set(names), crates: null });
    const problems = (names, head = dump()) => allowedProblems({ head, recalledFiles, allowed: list(names) });

    assert.deepEqual(problems([...used]), [], 'the names the statements rest on, in full, cover them all');
    assert.deepEqual(problems([...declared.keys()]), [], 'so do all the declared axioms');
    const without = problems([...used].filter((name) => name !== target));
    assert.ok(without.length >= 1 && without.every((problem) => problem.kind === 'axiom-not-allowed' && problem.detail.includes(target)), 'the axiom left out is named, and nothing else is refused');
    assert.equal(new Set(without.map((problem) => problem.statement)).size, [...resting.values()].filter((axioms) => axioms.includes(target)).length);
    const printed = new Set([...statements.values()].flatMap((statement) => statement.printed));
    assert.equal(problems([...printed]).length, [...resting.values()].filter((axioms) => axioms.length > 0).length, 'names as the guards print them are not the names Lean reports: every statement with an axiom is refused');
    const asserting = problems([...used], dump((rel) => rel === declared.get(target)));
    assert.ok(asserting.length >= 1 && asserting.every((problem) => problem.kind === 'prop-axiom-outside-trusted' && problem.detail.includes('declared outside Trusted/')), 'an extraction axiom whose type is a proposition is refused even though it is listed');

    // One crate holds every spec file here: its list is the list, and a spec file under no crate is refused.
    const files = [...new Set([...statements.values()].map((statement) => statement.rel))];
    const crates = (specFiles, axioms) => readAllowedAxioms(JSON.stringify({ schema: 'fvs/auto-allowed-axioms', schemaVersion: 2, crates: [{ crate: 'libcrux_hmac', specFiles, axioms }] }));
    assert.deepEqual(allowedProblems({ head: dump(), recalledFiles, allowed: crates(files, [...used]) }), []);
    const partial = allowedProblems({ head: dump(), recalledFiles, allowed: crates(files.slice(1), [...used]) });
    assert.deepEqual([...new Set(partial.map((problem) => problem.kind))], ['allowed-axioms-crate-unknown']);
    assert.deepEqual([...new Set(partial.map((problem) => problem.file))], [files[0]]);
  });
});

// ---- the spec-stage check (--spec-only) -----------------------------------------------------------

// The shape the spec stage uses: a theorem proved by sorry in a proof file, restated with recall in a spec file.
const STUB_PROOF = 'theorem foo : True := by\n  sorry\n';
const STUB_SPEC = 'import Proofs.P\n\nrecall foo : True\n';
const BACKTICK = String.fromCharCode(96);
const SORRY_AT = (rel, line, column) => 'warning: ' + rel + ':' + line + ':' + column + ': declaration uses ' + BACKTICK + 'sorry' + BACKTICK + '\n';
function stage({ proof = STUB_PROOF, spec = STUB_SPEC, files = {}, lakefile } = {}) {
  return fixture({ spec, files: { 'Proofs/P.lean': proof, ...(lakefile ? { 'lakefile.toml': lakefile } : {}), ...files } });
}
const specOnly = (fx, options = {}) => check(fx, { noBase: true, args: ['--spec-only'], oleans: 'all', out: SORRY_AT('Proofs/P.lean', 1, 8), ...options });
const problemKinds = (result) => result.json.problems.map((problem) => problem.kind);
const treeOf = (files) => { const tree = {}; for (const [name, text] of Object.entries(files)) tree[name] = text; return tree; };

describe('--spec-only', () => {
  test('passes a theorem proved by sorry that a spec file restates, with no receipt, no log, and the build not asked to fail on warnings', () => {
    const fx = stage();
    const result = specOnly(fx);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.json.passed, true);
    assert.equal(result.json.code, 'spec-passed');
    assert.deepEqual(result.json.recalled, ['foo']);
    assert.deepEqual(result.json.stubs.map((stub) => stub.name), ['foo']);
    assert.deepEqual(result.json.problems, []);
    assert.equal(fs.existsSync(fx.receipts), false, 'the receipt folder was never made');
    assert.match(seen(fx, 'build-args'), /^build --no-ansi$/, 'a plain build: --wfail is for the proof check only');
    assert.equal(seen(fx, 'threads'), '2');
    assert.deepEqual(fs.readdirSync(fx.work), [], 'the clean copy and its logs are gone');
    assert.match(result.stderr, /theorems proved by sorry for now: foo/);
    assert.match(result.stderr, /no receipt and no build log were written/);
  });

  test('prints a result that is not shaped like a receipt, so nothing can read it as an acceptance', () => {
    const result = specOnly(stage());
    for (const key of ['kind', 'accepted', 'schema', 'receipt']) assert.equal(Object.hasOwn(result.json, key), false, key);
    assert.equal(`${JSON.stringify(JSON.parse(result.stdout), null, 2)}\n`, result.stdout, 'stdout is one JSON object');
  });

  test('leaves a proof receipt and its log that were there byte for byte as they were, and adds nothing', () => {
    const fx = stage();
    const receipt = path.join(fx.receipts, `${fx.commit}.json`);
    const log = path.join(fx.receipts, `${fx.commit}.log`);
    write(receipt, '{"kind":"fvs-build-check","accepted":true}\n');
    write(log, 'the proof build log\n');
    const before = [fs.readFileSync(receipt), fs.readFileSync(log), fs.statSync(receipt).mtimeMs, fs.statSync(log).mtimeMs, fs.readdirSync(fx.receipts).sort()];
    assert.equal(specOnly(fx).status, 0);
    assert.equal(specOnly(fx, { status: 1 }).status, 1, 'a failing spec check leaves them alone too');
    assert.equal(specOnly(fx, { preflight: 'Some required targets logged failures:\n- Dep\n' }).status, 2, 'and so does a refusal');
    const after = [fs.readFileSync(receipt), fs.readFileSync(log), fs.statSync(receipt).mtimeMs, fs.statSync(log).mtimeMs, fs.readdirSync(fx.receipts).sort()];
    assert.deepEqual(after, before);
  });

  test('takes neither a spec base nor an allowed-axioms list, and holds the machine lock', () => {
    const fx = stage();
    assert.equal(check(fx, { args: ['--spec-only', '--spec-base', fx.commit], noBase: true }).json.code, 'usage');
    assert.equal(check(fx, { args: ['--spec-only', '--allow-axioms', path.join(fx.base, 'x.json')], noBase: true }).json.code, 'usage');
    write(path.join(fx.base, 'fvs-build-check.lock', 'pid'), String(process.pid));
    assert.equal(specOnly(fx).json.code, 'build-check-running');
    assert.equal(fs.existsSync(fx.receipts), false);
  });

  test('fails on every warning or error line that is not the sorry of a recalled theorem, in the localized form or not, on either stream', () => {
    const sorry = SORRY_AT('Proofs/P.lean', 1, 8);
    const kinds = (options) => problemKinds(specOnly(stage(), { out: sorry, ...options }));
    assert.deepEqual(kinds({ out: sorry + 'warning: Proofs/P.lean:1:20: unused variable ' + BACKTICK + 'x' + BACKTICK + '\n' }), ['lean-warning']);
    assert.deepEqual(kinds({ err: 'warning: Specs/A.lean:3:0: a linter said something\n' }), ['lean-warning'], 'a message on standard error counts');
    assert.deepEqual(kinds({ err: 'warning: something with no file and no position\n' }), ['lean-unlocalised']);
    assert.deepEqual(kinds({ out: `${sorry}error: the build went wrong\n` }), ['lean-unlocalised']);
    assert.deepEqual(kinds({ out: `${sorry}error: Specs/A.lean:3:0: unknown identifier\n` }), ['lean-error']);
    assert.deepEqual(kinds({ out: `${sorry}Warning: capitalised and unknown\n` }), ['lean-unlocalised']);
    assert.deepEqual(kinds({ out: `${sorry}info: Specs/A.lean:3:0: just a #print\n` }), [], 'info lines are not warnings');
    assert.deepEqual(kinds({ out: SORRY_AT('Proofs/P.lean', 1, 8).replace(/\x60/g, "'") }), [], 'an older Lean quotes sorry with straight quotes');
  });

  test('credits the sorry warning only to the name of a recalled theorem, at that line and column', () => {
    const kinds = (out, options) => problemKinds(specOnly(stage(options), { out }));
    assert.deepEqual(kinds(SORRY_AT('Proofs/P.lean', 2, 2)), ['lean-warning', 'sorry-warning-missing'], 'the sorry token is not the name');
    assert.deepEqual(kinds(SORRY_AT('Proofs/P.lean', 1, 9)), ['lean-warning', 'sorry-warning-missing'], 'nor is another column on the line');
    assert.deepEqual(kinds(SORRY_AT('Specs/A.lean', 1, 8)), ['lean-warning', 'sorry-warning-missing'], 'nor the same position in another file');
    assert.deepEqual(kinds(`${SORRY_AT('Proofs/P.lean', 1, 8)}warning: Proofs/P.lean:1:8: declaration uses a different message\n`), ['lean-warning']);
    assert.deepEqual(kinds(SORRY_AT('Proofs/P.lean', 1, 8) + SORRY_AT('Proofs/P.lean', 7, 0)), ['lean-warning'], 'a second sorry warning, at no recalled theorem, fails');
  });

  test('fails a sorry that is not in the proof of a recalled theorem, before any build runs', () => {
    const cases = [
      ['a helper theorem no recall restates', 'theorem foo : True := trivial\n\ntheorem helper : True := by\n  sorry\n', 'sorry-not-recalled'],
      ['the statement of a theorem', 'theorem foo : (sorry : True) := by\n  trivial\n', 'sorry-in-statement'],
      ['a binder of a theorem', 'theorem foo (h : sorry) : True := trivial\n', 'sorry-in-statement'],
      ['a def', 'def helper : Nat := sorry\n\ntheorem foo : True := trivial\n', 'sorry-outside-theorem'],
      ['an abbrev', 'abbrev A : Type := sorry\n\ntheorem foo : True := trivial\n', 'sorry-outside-theorem'],
      ['a structure', 'structure S where\n  x : Nat := sorry\n\ntheorem foo : True := trivial\n', 'sorry-outside-theorem'],
      ['an anonymous instance', 'instance : Inhabited Nat := ⟨sorry⟩\n\ntheorem foo : True := by\n  sorry\n', 'sorry-outside-theorem'],
      ['an example', 'example : True := sorry\n\ntheorem foo : True := by\n  sorry\n', 'sorry-outside-theorem'],
      ['sorryAx written out', 'theorem foo : True := sorryAx _\n', 'forbidden'],
      ['admit', 'theorem foo : True := by\n  admit\n', 'forbidden'],
      ['native_decide', 'theorem foo : True := by\n  native_decide\n', 'forbidden'],
      ['bv_decide', 'theorem foo : True := by\n  bv_decide\n', 'forbidden'],
      ['decide +native', 'theorem foo : True := by\n  decide +native\n', 'forbidden'],
      ['warn.sorry', 'set_option warn.sorry false\n\ntheorem foo : True := sorry\n', 'forbidden-option'],
    ];
    for (const [name, proof, kind] of cases) {
      const fx = stage({ proof });
      const result = specOnly(fx);
      assert.equal(result.status, 1, `${name}: ${result.stderr}`);
      assert.ok(problemKinds(result).includes(kind), `${name}: ${JSON.stringify(result.json.problems)}`);
      noBuild(fx);
      assert.equal(fs.existsSync(fx.receipts), false);
    }
  });

  test('reads a theorem in a namespace by its full name, and an indented file the same way', () => {
    const inNamespace = 'namespace N\n  theorem foo : True := by\n    sorry\nend N\n';
    assert.equal(specOnly(stage({ proof: inNamespace, spec: 'import Proofs.P\n\nrecall N.foo : True\n' }), { out: SORRY_AT('Proofs/P.lean', 2, 10) }).status, 0);
    assert.equal(specOnly(stage({ proof: inNamespace, spec: 'import Proofs.P\n\nopen N\nrecall foo : True\n' }), { out: SORRY_AT('Proofs/P.lean', 2, 10) }).status, 0, 'an open namespace');
    const wrong = specOnly(stage({ proof: inNamespace, spec: 'import Proofs.P\n\nrecall M.foo : True\n' }), { out: SORRY_AT('Proofs/P.lean', 2, 10) });
    assert.equal(wrong.status, 1);
    assert.deepEqual(problemKinds(wrong), ['sorry-not-recalled']);
  });

  test('fails a sorry, admit or native_decide anywhere in Specs/Defs, Trusted, Extraction or a lakefile', () => {
    const cases = [
      ['Specs/Defs', { 'Specs/Defs/D.lean': 'def d : Nat := sorry\n' }],
      ['Specs/Defs, a theorem', { 'Specs/Defs/D.lean': 'theorem foo2 : True := by\n  sorry\n' }],
      ['Trusted', { 'Trusted/T.lean': 'theorem t : True := by\n  sorry\n' }],
      ['an Extraction folder', { 'Extraction/E.lean': 'def e : Nat := sorry\n' }],
      ['a lakefile.lean', { 'lakefile.lean': 'import Lake\nopen Lake DSL\n\npackage fixture\n-- sorry\ndef x := sorry\n' }],
      ['native_decide in Trusted', { 'Trusted/T.lean': 'theorem t : True := by\n  native_decide\n' }],
    ];
    for (const [name, files] of cases) {
      const fx = stage({ files });
      const result = specOnly(fx);
      assert.equal(result.status, 1, `${name}: ${result.stderr}`);
      assert.ok(problemKinds(result).includes('forbidden'), `${name}: ${JSON.stringify(result.json.problems)}`);
      noBuild(fx);
    }
    const option = stage({ lakefile: LAKEFILE('leanOptions = { "warn.sorry" = false }\n') });
    assert.ok(problemKinds(specOnly(option)).includes('forbidden-option'));
    assert.equal(specOnly(stage({ files: { 'Specs/Defs/D.lean': '-- no sorry here, only a comment\ndef d : Nat := 1\n' } })).status, 0, 'a comment is not code');
  });

  test('fails a Specs/Defs or Trusted module that Lake does not build from that very file, whether or not it holds a recall', () => {
    const files = { 'Specs/Defs/D.lean': 'def d : Nat := 1\n', 'Trusted/T.lean': 'axiom t : True\n' };
    const unreached = stage({ files, lakefile: `name = "fixture"\ndefaultTargets = ["Specs"]\n\n[[lean_lib]]\nname = "Specs"\nglobs = ["Specs.A"]\n` });
    const reached = specOnly(unreached);
    assert.equal(reached.status, 1, reached.stderr);
    assert.deepEqual([...new Set(problemKinds(reached))], ['not-covered-by-lean-lib']);
    assert.deepEqual(reached.json.problems.map((problem) => problem.file).sort(), ['Specs/Defs/D.lean', 'Trusted/T.lean']);
    noBuild(unreached);
    const reaching = 'name = "fixture"\ndefaultTargets = ["Specs"]\n\n[[lean_lib]]\nname = "Specs"\nglobs = ["Specs.+", "Trusted.+"]\n';
    const omitted = stage({ files, lakefile: reaching });
    const result = specOnly(omitted, { oleans: ['Specs/A', 'Proofs/P', 'Trusted/T'] });
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(result.json.problems.map((problem) => [problem.kind, problem.file]), [['not-built', 'Specs/Defs/D.lean']]);
    assert.equal(specOnly(stage({ files, lakefile: reaching })).status, 0, 'with both built it passes');
  });

  test('fails when Lake exits with an error, and says why when it printed nothing it could read', () => {
    const result = specOnly(stage(), { status: 1, out: '', err: 'something broke\n' });
    assert.equal(result.status, 1);
    assert.equal(result.json.problems[0].kind, 'build-failed');
    assert.match(result.json.problems[0].detail, /status 1: something broke/);
  });

  test('judges a commit with no recall and no sorry as passing, and says it recalled nothing', () => {
    const result = specOnly(stage({ proof: 'theorem foo : True := trivial\n', spec: 'import Proofs.P\n' }), { out: '' });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.json.recalled, []);
    assert.match(result.stderr, /recalled statements: none/);
  });
});

describe('the spec-stage readers', () => {
  const stubAt = (line, column, extra = {}) => new Map([[`Proofs/P.lean:${line}:${column}`, { name: 'foo', file: 'Proofs/P.lean', line, column, ...extra }]]);

  test('the log reader does not credit an anonymous instance or an example to the theorem above it', async () => {
    const { specOnlyLogProblems } = await library();
    const text = [SORRY_AT('Proofs/P.lean', 1, 8), SORRY_AT('Proofs/P.lean', 4, 0), SORRY_AT('Proofs/P.lean', 6, 0)].join('');
    const { problems, allowed } = specOnlyLogProblems({ text, leanRoot: '/nowhere', stubs: stubAt(1, 8) });
    assert.deepEqual(allowed.map((stub) => stub.line), [1]);
    assert.deepEqual(problems.map((problem) => problem.line), [4, 6]);
  });

  test('the log reader maps an absolute path to the project, and credits a sorry warning at the exact line and column only', async () => {
    const { specOnlyLogProblems } = await library();
    const stubs = new Map([...stubAt(1, 8), ...new Map([['Proofs/P.lean:3:8', { name: 'bar', file: 'Proofs/P.lean', line: 3, column: 8 }]])]);
    const read = (text) => specOnlyLogProblems({ text, leanRoot: '/nowhere', stubs });
    const exact = read(SORRY_AT('/nowhere/Proofs/P.lean', 1, 8) + SORRY_AT('Proofs/P.lean', 3, 8));
    assert.deepEqual(exact.problems, []);
    assert.deepEqual(exact.allowed.map((stub) => stub.name), ['foo', 'bar']);
    assert.deepEqual(read(SORRY_AT('Proofs/P.lean', 3, 40)).problems.map((problem) => problem.kind), ['lean-warning'], 'a line that holds a stub is not enough: the column is checked too');
  });

  test('the log reader takes the two exact spellings of the sorry message and nothing between them, and fails what it cannot read', async () => {
    const { specOnlyLogProblems } = await library();
    const stubs = stubAt(1, 8);
    const kinds = (text) => specOnlyLogProblems({ text, leanRoot: '/nowhere', stubs }).problems.map((problem) => problem.kind);
    const at = 'Proofs/P.lean:1:8';
    assert.deepEqual(kinds(`warning: ${at}: declaration uses ${BACKTICK}sorry${BACKTICK}\n`), []);
    assert.deepEqual(kinds(`warning: ${at}: declaration uses 'sorry'\n`), []);
    assert.deepEqual(kinds(`warning: ${at}: declaration uses 'sorry${BACKTICK}\n`), ['lean-warning'], 'mixed quotes');
    assert.deepEqual(kinds(`warning: ${at}: declaration uses ${BACKTICK}sorry'\n`), ['lean-warning'], 'mixed quotes the other way');
    assert.deepEqual(kinds(`warning: ${at}: declaration uses ${BACKTICK}sorry${BACKTICK} and more\n`), ['lean-warning']);
    // A message that names a file but not in the form the reader knows is not skipped.
    assert.deepEqual(kinds(`${at}: warning: declaration uses ${BACKTICK}sorry${BACKTICK}\n`), ['lean-unlocalised'], 'the position first');
    assert.deepEqual(kinds('warning: Proofs/P.lean:1: no column\n'), ['lean-unlocalised']);
    assert.deepEqual(kinds('Proofs/P.lean:2:0: error: bad\n'), ['lean-unlocalised']);
    assert.deepEqual(kinds('  Warning : spaced\n'), ['lean-unlocalised']);
    assert.deepEqual(kinds('info: Proofs/P.lean:2:0: fine\nsome output line\n'), []);
    // The hint under a message that failed names the word again and is not a second problem; the same words after nothing that failed are.
    assert.deepEqual(kinds(`warning: Proofs/P.lean:4:13: Variable name x is not used.\n\nHint: prefix the name with an underscore to silence this warning:\n  [apply] _x\n`), ['lean-warning']);
    assert.deepEqual(kinds(`warning: ${at}: declaration uses ${BACKTICK}sorry${BACKTICK}\nLake says: something odd, a warning: here\n`), ['lean-unlocalised']);
  });

  test('the text reader pairs a theorem with a recall, finds the end of a statement at the first := outside brackets, and skips frozen files for stubs', async () => {
    const { specStageProblems, memoryTree } = await library();
    const read = (files) => specStageProblems(memoryTree(files));
    const ok = read({ 'Proofs/P.lean': 'theorem foo (x : Nat := 3) (h : let y := 1; y = 1) : True := by\n  sorry\n', 'Specs/A.lean': 'import Proofs.P\n\nrecall foo (x : Nat := 3) (h : let y := 1; y = 1) : True\n' });
    assert.deepEqual(ok.problems, []);
    assert.deepEqual([...ok.stubs.keys()], ['Proofs/P.lean:1:8']);
    const frozen = read({ 'Specs/Defs/D.lean': 'theorem foo : True := by\n  sorry\n', 'Specs/A.lean': 'recall foo : True\n' });
    assert.deepEqual(frozen.problems.map((problem) => problem.kind), ['forbidden']);
    assert.equal(frozen.stubs.size, 0, 'a theorem in a frozen file never earns a sorry warning');
    const header = read({ 'Proofs/P.lean': 'theorem foo : (sorry : True) := by\n  sorry\n', 'Specs/A.lean': 'recall foo : True\n' });
    assert.deepEqual(header.problems.map((problem) => problem.kind), ['sorry-in-statement']);
    assert.equal(header.stubs.size, 0);
    const none = read({ 'Proofs/P.lean': 'theorem foo : True := by\n  sorry\n' });
    assert.deepEqual(none.problems.map((problem) => problem.kind), ['sorry-not-recalled'], 'no recall at all');
    const tactic = read({ 'Proofs/P.lean': 'theorem foo : True := by\n  open Nat in\n  set_option maxRecDepth 100 in\n  sorry\n', 'Specs/A.lean': 'recall foo : True\n' });
    assert.deepEqual(tactic.problems, [], 'a command word inside a tactic block does not end the theorem');
    assert.deepEqual([...tactic.stubs.keys()], ['Proofs/P.lean:1:8']);
    const modifiers = read({ 'Proofs/P.lean': 'public theorem foo : True := by\n  sorry\n\nnamespace N\nmutual\n  theorem a : True := trivial\nend\ntheorem bar : True := by\n  sorry\nend N\n', 'Specs/A.lean': 'recall foo : True\nrecall N.bar : True\n' });
    assert.deepEqual(modifiers.problems, [], 'public, and a mutual block that does not close the namespace');
    assert.deepEqual([...modifiers.stubs.keys()].sort(), ['Proofs/P.lean:1:15', 'Proofs/P.lean:8:8']);
    const noAssign = read({ 'Proofs/P.lean': 'theorem foo : True\n  | _ => sorry\n', 'Specs/A.lean': 'recall foo : True\n' });
    assert.deepEqual(noAssign.problems.map((problem) => problem.kind), ['sorry-in-statement'], 'a theorem with no := cannot be told from its statement');
  });
});

// ---- the work folder, the disk guard and the copied packages ----------------------------------------

describe('the work folder', () => {
  const built = (fx, root) => seen(fx, 'build-cwd').startsWith(`${fs.realpathSync(root)}`);

  test('is made, with its parents, when it is missing', () => {
    const fx = fixture();
    const nested = path.join(fx.base, 'one', 'two', 'three');
    const result = check(fx, { workdir: nested });
    assert.equal(result.json.accepted, true, result.stderr);
    assert.ok(fs.existsSync(nested));
    assert.ok(seen(fx, 'build-cwd').startsWith(nested));
    assert.deepEqual(fs.readdirSync(nested), [], 'the clean copy is removed, the folder stays');
  });

  test('is chosen by --workdir, else FVS_WORKDIR, else the system temporary folder, and the lock stays in the temporary folder', () => {
    const fx = fixture();
    recordMerge(fx);
    const viaEnv = path.join(fx.base, 'env-work');
    assert.equal(check(fx, { workdir: null, env: { FVS_WORKDIR: viaEnv } }).json.accepted, true);
    assert.ok(built(fx, viaEnv), seen(fx, 'build-cwd'));
    const viaFlag = path.join(fx.base, 'flag-work');
    assert.equal(check(fx, { workdir: viaFlag, env: { FVS_WORKDIR: viaEnv } }).json.accepted, true);
    assert.ok(built(fx, viaFlag), 'the flag wins over the variable');
    assert.equal(check(fx, { workdir: null, env: { FVS_WORKDIR: '' } }).json.accepted, true);
    assert.match(seen(fx, 'build-cwd'), new RegExp(`^${fs.realpathSync(fx.base).replace(/[.*+?^$()|[\]\\]/g, '\\$&')}/fvs-build-check-[0-9a-f]{12}-`), 'an empty variable is the system temporary folder (TMPDIR is the fixture folder)');
    // The lock is the machine's, not the work folder's: a live lock in the temporary folder stops a build whose work folder is elsewhere.
    write(path.join(fx.base, 'fvs-build-check.lock', 'pid'), String(process.pid));
    const busy = check(fx, { workdir: null, env: { FVS_WORKDIR: viaEnv } });
    assert.equal(busy.json.code, 'build-check-running');
    assert.equal(fs.existsSync(path.join(viaEnv, 'fvs-build-check.lock')), false);
  });

  test('is refused inside the checkout, the packages folder or the receipt folder, and a refusal like that changes no receipt', () => {
    const fx = fixture();
    recordMerge(fx);
    assert.equal(check(fx).json.accepted, true);
    const kept = fs.readFileSync(path.join(fx.receipts, `${fx.commit}.json`), 'utf8');
    for (const [inside, extra] of [[path.join(fx.repo, 'scratch'), []], [path.join(fx.receipts, 'scratch'), []], [path.join(fx.base, 'elsewhere', 'scratch'), ['--packages', path.join(fx.base, 'elsewhere')]]]) {
      if (extra.length > 0) fs.cpSync(path.join(fx.lean, '.lake', 'packages'), extra[1], { recursive: true });
      const result = check(fx, { workdir: inside, args: extra });
      assert.equal(result.status, 2, `${inside}: ${result.stderr}`);
      assert.equal(result.json.code, 'workdir-not-apart');
      assert.equal(fs.existsSync(inside), false, 'nothing was made there');
    }
    assert.equal(fs.readFileSync(path.join(fx.receipts, `${fx.commit}.json`), 'utf8'), kept);
  });

  test('is refused when it cannot be made, and a refusal before the check starts leaves an earlier acceptance and writes no receipt', () => {
    const fx = fixture();
    recordMerge(fx);
    const aFile = path.join(fx.base, 'a-file');
    write(aFile, 'x');
    const fresh = check(fx, { workdir: path.join(aFile, 'below') });
    assert.equal(fresh.status, 2, fresh.stderr);
    assert.equal(fresh.json.code, 'workdir-unusable');
    assert.equal(fs.existsSync(fx.receipts), false, 'no receipt for a check that never started');
    assert.equal(check(fx).json.accepted, true);
    const kept = fs.readFileSync(path.join(fx.receipts, `${fx.commit}.json`), 'utf8');
    assert.equal(check(fx, { workdir: path.join(aFile, 'below') }).json.code, 'workdir-unusable');
    assert.equal(check(fx, { args: ['--spec-base', 'not-a-sha!'] }).json.code, 'usage');
    assert.equal(fs.readFileSync(path.join(fx.receipts, `${fx.commit}.json`), 'utf8'), kept);
  });

  test('copies the packages, never links them, and refuses a copied link that leads out of the copy', () => {
    const fx = fixture();
    recordMerge(fx);
    const result = check(fx);
    assert.equal(result.json.accepted, true);
    assert.ok(['clone', 'full'].includes(result.json.packages.copy), result.json.packages.copy);
    assert.equal(fs.existsSync(path.join(fx.stub, 'packages-link')), false, '.lake/packages is a real folder in the copy');
    // A link that stays inside the packages is fine; one that points out is not, and the author's folder is untouched.
    fs.symlinkSync('Dep.lean', path.join(fx.dep, 'Alias.lean'));
    assert.equal(check(fx).json.accepted, true, 'a link inside the copy');
    fs.symlinkSync(fx.base, path.join(fx.dep, 'out'));
    const escaped = check(fx);
    assert.equal(escaped.status, 2, escaped.stderr);
    assert.equal(escaped.json.code, 'packages-link-escapes');
    assert.match(escaped.json.message, /out, that points out of the copy/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(fx.receipts, `${fx.commit}.json`), 'utf8')).accepted, false, 'a refusal after the check started is not an acceptance');
    assert.equal(fs.readdirSync(fx.work).length, 0);
    assert.equal(fs.readlinkSync(path.join(fx.dep, 'out')), fx.base);
  });
});

describe('the disk-space guard', () => {
  const GIB = 1024 ** 3;

  test('needs the copies and two GiB more: one copy, or two with a spec base', async () => {
    const { workdirSpaceNeeded, workdirSpaceProblem, WORKDIR_RESERVE_BYTES } = await library();
    assert.equal(WORKDIR_RESERVE_BYTES, 2 * GIB);
    assert.equal(workdirSpaceNeeded({ packageBytes: 10 * GIB, copies: 1 }), 12 * GIB);
    assert.equal(workdirSpaceNeeded({ packageBytes: 10 * GIB, copies: 2 }), 22 * GIB);
    assert.equal(workdirSpaceProblem({ workdir: '/w', free: 12 * GIB, packageBytes: 10 * GIB, copies: 1 }), null);
    assert.equal(workdirSpaceProblem({ workdir: '/w', free: 22 * GIB, packageBytes: 10 * GIB, copies: 2 }), null);
    const one = workdirSpaceProblem({ workdir: '/w', free: 12 * GIB - 1, packageBytes: 10 * GIB, copies: 1 });
    assert.match(one, /the work folder \/w has 12\.00 GiB \(12884901887 bytes\) free, but a full copy of the prebuilt packages \(10\.00 GiB \(10737418240 bytes\) each\) and 2\.00 GiB \(2147483648 bytes\) of room need 12\.00 GiB \(12884901888 bytes\)/, 'two sizes that differ by a byte never read alike');
    assert.match(one, /--workdir \(or FVS_WORKDIR\)/);
    const two = workdirSpaceProblem({ workdir: '/w', free: 21 * GIB, packageBytes: 10 * GIB, copies: 2 });
    assert.match(two, /has 21\.00 GiB \(22548578304 bytes\) free, but two full copies .* need 22\.00 GiB \(23622320128 bytes\)/);
  });

  test('is skipped where the copy shares blocks, refuses before copying where it does not, and does not guess when free space is unknown', async () => {
    const { ensureWorkdirSpace } = await library();
    const space = (free) => () => ({ bavail: free / 4096, bsize: 4096 });
    const never = () => { throw new Error('should not be asked'); };
    assert.equal(ensureWorkdirSpace({ source: '/p', work: '/w/x', copies: 2, shares: () => true, statfs: never, measure: never }), 'shared');
    assert.equal(ensureWorkdirSpace({ source: '/p', work: '/w/x', copies: 1, shares: () => false, statfs: space(100 * GIB), measure: () => 10 * GIB }), 'enough');
    const refused = (() => { try { ensureWorkdirSpace({ source: '/p', work: '/w/x', copies: 2, shares: () => false, statfs: space(15 * GIB), measure: () => 10 * GIB }); } catch (error) { return error; } return null; })();
    assert.equal(refused?.code, 'workdir-too-small');
    assert.match(refused.message, /the work folder \/w has 15\.00 GiB \(16106127360 bytes\) free, but two full copies/);
    assert.equal(ensureWorkdirSpace({ source: '/p', work: '/w/x', copies: 2, shares: () => false, statfs: never, measure: never }), 'unknown');
    assert.equal(ensureWorkdirSpace({ source: '/p', work: '/w/x', copies: 2, shares: () => false, statfs: () => ({ bavail: undefined, bsize: 4096 }), measure: never }), 'unknown');
  });

  test('reads the real free space and the real size of a folder, and knows block sharing only where it can be tried', async () => {
    const { ensureWorkdirSpace, canShareBlocks } = await library();
    const fx = fixture();
    const source = path.join(fx.lean, '.lake', 'packages');
    const answer = ensureWorkdirSpace({ source, work: fx.work, copies: 2 });
    assert.ok(['shared', 'enough'].includes(answer), answer);
    assert.equal(ensureWorkdirSpace({ source, work: fx.work, copies: 2, shares: () => false }), 'enough', 'the tiny fixture fits the real volume');
    assert.equal(typeof canShareBlocks(source, fx.work), 'boolean');
    assert.equal(canShareBlocks(path.join(fx.base, 'stub-has-files'), fx.work), false, 'nothing to try it on');
    assert.equal(canShareBlocks(source, fx.work, 'win32'), false);
    assert.equal(canShareBlocks(source, fx.work, 'darwin'), false, 'a clone is never confirmed on macOS, so the room for full copies is required there');
    assert.equal(fs.readdirSync(fx.work).length, 0, 'the probe leaves nothing behind');
  });
});

// ---- which theorems a recall restates, and how the statement of a theorem ends ----------------------

describe('the spec-stage text reader: recalls and statements', () => {
  const read = async (files) => { const { specStageProblems, memoryTree } = await library(); return specStageProblems(memoryTree(files)); };
  const kinds = (result) => result.problems.map((problem) => problem.kind);
  const SORRY = (name) => 'theorem ' + name + ' : True := by\n  sorry\n';

  test('a recall restates the theorem it resolves to by full name, not another theorem that shares the last part of the name', async () => {
    const twice = 'namespace A\n' + SORRY('foo') + 'end A\n\nnamespace B\n' + SORRY('foo') + 'end B\n';
    const result = await read({ 'Proofs/P.lean': twice, 'Specs/A.lean': 'import Proofs.P\n\nrecall A.foo : True\n' });
    assert.deepEqual(kinds(result), ['sorry-not-recalled'], 'B.foo is not restated by a recall of A.foo');
    assert.equal(result.problems[0].line, 8, 'the sorry of B.foo');
    assert.deepEqual([...result.stubs.keys()], ['Proofs/P.lean:2:8'], 'only A.foo may carry the sorry warning');
    assert.deepEqual(result.recalled, ['A.foo']);
    const inside = await read({ 'Proofs/P.lean': twice, 'Specs/A.lean': 'import Proofs.P\n\nnamespace B\nrecall foo : True\nend B\n' });
    assert.deepEqual(kinds(inside), ['sorry-not-recalled']);
    assert.equal(inside.problems[0].line, 3, 'now it is the sorry of A.foo');
    assert.deepEqual(inside.recalled, ['B.foo']);
    const only = await read({ 'Proofs/P.lean': 'namespace A\n' + SORRY('foo') + 'end A\n\nnamespace B\ntheorem foo : True := trivial\nend B\n', 'Specs/A.lean': 'import Proofs.P\n\nrecall A.foo : True\n' });
    assert.deepEqual(only.problems, []);
  });

  test('a recall counts only in a file below Specs', async () => {
    const proof = SORRY('foo') + '\nrecall foo : True\n';
    assert.deepEqual(kinds(await read({ 'Proofs/P.lean': proof, 'Specs/A.lean': 'import Proofs.P\n' })), ['sorry-not-recalled'], 'a recall in a proof file');
    assert.deepEqual(kinds(await read({ 'Proofs/P.lean': SORRY('foo'), 'Other/R.lean': 'recall foo : True\n' })), ['sorry-not-recalled'], 'or in any other folder');
    assert.deepEqual(kinds(await read({ 'Proofs/P.lean': SORRY('foo'), 'Specs/Deep/R.lean': 'recall foo : True\n' })), [], 'a Specs folder at any depth');
  });

  test('a name that more than one theorem could be is refused, and so is an open that the text cannot read', async () => {
    const both = { 'Proofs/P.lean': 'namespace N\n' + SORRY('foo') + 'end N\n\n' + SORRY('foo') };
    assert.deepEqual(kinds(await read({ ...both, 'Specs/A.lean': 'namespace N\nrecall foo : True\nend N\n' })), ['recall-ambiguous', 'sorry-not-recalled', 'sorry-not-recalled'], 'N.foo and foo, from inside N');
    const opened = { 'Proofs/P.lean': 'namespace A\n' + SORRY('foo') + 'end A\n\nnamespace B\n' + SORRY('foo') + 'end B\n' };
    assert.ok(kinds(await read({ ...opened, 'Specs/A.lean': 'open A B\nrecall foo : True\n' })).includes('recall-ambiguous'), 'A.foo and B.foo, both open');
    assert.ok(!kinds(await read({ ...opened, 'Specs/A.lean': 'open A\nrecall foo : True\n' })).includes('recall-ambiguous'));
    assert.ok(kinds(await read({ ...opened, 'Specs/A.lean': 'open A B renaming foo -> baz\nrecall foo : True\n' })).includes('spec-open-unreadable'), 'a renaming that the text cannot read');
    // A list of names or a hiding clause is read as the namespace opened whole: it only adds candidates.
    for (const open of ['open A hiding bar', 'open A (foo)', 'open A (\n    foo\n    bar)']) {
      const result = await read({ ...opened, 'Specs/A.lean': open + '\nrecall foo : True\n' });
      assert.ok(!kinds(result).includes('spec-open-unreadable'), open);
      assert.ok(!kinds(result).includes('recall-ambiguous'), open);
      assert.deepEqual(result.recalled, ['A.foo'], open);
    }
    assert.ok(kinds(await read({ ...opened, 'Specs/A.lean': 'open A (foo)\nopen B (foo)\nrecall foo : True\n' })).includes('recall-ambiguous'), 'both opened, so the recall may be either');
  });

  // The names an open with renaming introduces are the only thing it adds, and a recall that uses one is not resolved: Lean can reach
  // a declaration that a namespace only exports, or one in the root, under the same name.
  test('a recall that uses a name an open with renaming introduces is refused, and no other recall is affected', async () => {
    const proof = { 'Proofs/P.lean': 'namespace B\n' + SORRY('foo') + 'end B\n\nnamespace A\nexport B (foo)\n' + SORRY('bar') + 'end A\n\n' + SORRY('x') };
    const run = (spec) => read({ ...proof, 'Specs/S.lean': spec });
    const refused = async (spec) => kinds(await run(spec)).filter((kind) => kind === 'recall-uses-renamed-open');
    // The exported name and a root theorem of the same name: refused, and the recall restates neither.
    const exploit = await run('open A renaming foo → x\nrecall x : True\n');
    assert.deepEqual(kinds(exploit).filter((kind) => kind !== 'sorry-not-recalled'), ['recall-uses-renamed-open']);
    assert.equal(exploit.stubs.size, 0, 'a refused recall earns no stub');
    assert.match(exploit.problems.find((problem) => problem.kind === 'recall-uses-renamed-open').detail, /recall at line 2/);
    assert.equal(exploit.problems.find((problem) => problem.kind === 'recall-uses-renamed-open').line, 1, 'at the open');
    for (const spec of ['open A renaming foo -> x\nrecall x : True\n', 'open A renaming bar → y, foo → x\nrecall x : True\n', 'open A renaming\n  foo → x\nrecall x : True\n', 'open A renaming foo → x\nrecall x.y : True\n', 'open A renaming foo → B.y\nrecall B.y : True\n', 'open A renaming foo → B.y\nrecall B.y.z : True\n', 'open A renaming foo → «x»\nrecall x : True\n', 'open A renaming foo → x\nrecall «x» : True\n']) {
      assert.deepEqual(await refused(spec), ['recall-uses-renamed-open'], spec);
    }
    // A recall that does not use a new name is not affected, in the scope of the open or out of it.
    for (const spec of ['open A renaming foo → x\nrecall A.bar : True\n', 'open A renaming foo → xx\nrecall x : True\n', 'open A renaming foo → B.y\nrecall B.foo : True\n', 'open A renaming foo → x\nrecall _root_.x : True\n', 'section\nopen A renaming foo → x\nend\nrecall x : True\n', 'namespace N\nopen A renaming foo → x\nend N\nrecall x : True\n', 'recall x : True\nopen A renaming foo → x\n', 'open A renaming foo → x in\ntheorem t : True := trivial\nrecall x : True\n']) {
      assert.deepEqual(await refused(spec), [], spec);
    }
    assert.deepEqual((await run('open A renaming foo → x\nrecall A.bar : True\n')).recalled, ['A.bar']);
    assert.deepEqual((await run('open A renaming foo → x\nrecall _root_.x : True\n')).recalled, ['x']);
    // The refusal is once for the open, whatever the recalls.
    const many = (await run('open A renaming foo → x\nrecall x : True\nrecall x : True\nrecall x.y : True\n')).problems.filter((problem) => problem.kind === 'recall-uses-renamed-open');
    assert.equal(many.length, 1);
  });

  test('an open with renaming that the text cannot read refuses the recalls it reaches, once, and no others', async () => {
    const proof = { 'Proofs/P.lean': 'namespace A\n' + SORRY('foo') + 'end A\n' };
    const problems = async (spec) => (await read({ ...proof, 'Specs/S.lean': spec })).problems.filter((problem) => problem.kind === 'spec-open-unreadable');
    // Two namespaces, no arrow, a pair that does not end, a comma with no pair, a quoted name with a dot, a space or a line break, text left on the line
    // or below it (a hiding clause), scoped (Lean has no scoped renaming), no pair at all.
    for (const open of ['open A B renaming foo → baz', 'open A renaming foo baz', 'open A renaming foo →', 'open A renaming foo → baz,', 'open A renaming foo → baz , → qux', 'open A renaming «a.b» → baz', 'open A renaming «a b» → baz', 'open A renaming foo → «b c»', 'open A renaming foo → baz qux', 'open A renaming', 'open A renaming (foo) → baz', 'open «A B» renaming foo → baz', 'open scoped A renaming foo → baz', 'open A renaming foo → baz\n  hiding bar', 'open A renaming foo → baz hiding bar', 'open A hiding bar renaming foo → baz', 'open A renaming foo → baz\n  → qux', 'open A renaming «x\ny» → baz']) {
      const found = await problems(open + '\nrecall foo : True\n');
      assert.equal(found.length, 1, open);
      assert.equal(found[0].line, 1, open);
      assert.match(found[0].detail, /recall at line \d/);
    }
    // Once for the open, however many recalls it reaches.
    const many = await problems('open A B renaming foo → baz\nrecall foo : True\nrecall foo : True\nrecall A.foo : True\n');
    assert.deepEqual(many.map((problem) => problem.line), [1]);
    // A root name bypasses every open; a recall outside the scope of the open is not reached.
    assert.deepEqual(await problems('open A B renaming foo → baz\nrecall _root_.A.foo : True\n'), []);
    assert.deepEqual(await problems('section\nopen A B renaming foo → baz\nend\nrecall foo : True\n'), []);
    assert.deepEqual(await problems('namespace N\nopen A B renaming foo → baz\nend N\nrecall foo : True\n'), []);
    assert.deepEqual(await problems('recall foo : True\nopen A B renaming foo → baz\n'), [], 'a recall before the open');
    assert.equal((await problems('section\nopen A B renaming foo → baz\nrecall foo : True\nend\n')).length, 1);
    assert.equal((await problems('namespace N\nopen A B renaming foo → baz\nrecall foo : True\nend N\n')).length, 1);
    // A refused recall restates nothing.
    const refusedRecall = await read({ ...proof, 'Specs/S.lean': 'open A B renaming foo → baz\nrecall A.foo : True\n' });
    assert.equal(refusedRecall.stubs.size, 0);
    // With in: the next command only, and on through another in.
    assert.equal((await problems('open A B renaming foo → baz in\nrecall foo : True\n')).length, 1);
    assert.deepEqual(await problems('open A B renaming foo → baz in\nrecall _root_.A.foo : True\nrecall foo : True\n'), []);
    assert.equal((await problems('open A B renaming foo → baz in\nset_option autoImplicit false in\nrecall foo : True\n')).length, 1);
    assert.equal((await problems('open A B renaming foo → baz in\nopen A in\nrecall foo : True\n')).length, 1);
    // A readable renaming beside an unreadable one does not hide it.
    assert.equal((await problems('open A renaming foo → baz\nopen A B renaming foo → qux\nrecall baz : True\n')).length, 1);
    // A file with no recall is not judged on its opens, a Specs/Defs file included.
    for (const [rel, spec] of [['Specs/Defs/D.lean', 'open A B renaming foo → baz\n'], ['Specs/Defs/D.lean', 'open «a.b» renaming foo → baz in\ndef x := 1\n'], ['Specs/S.lean', 'open A renaming foo baz\n']]) {
      assert.ok(!kinds(await read({ ...proof, [rel]: spec })).includes('spec-open-unreadable'), spec);
    }
    // A readable renaming passes with no problem when the recall names its theorem in full, and so does a plain open that is followed by a command this reader does not know.
    for (const spec of ['open A renaming foo → baz\nrecall A.foo : True\n', 'open A\nopen Sub renaming «from» → frm, «name» → nm\nopen I32.Insts renaming eq → i32Eq in\nrecall A.foo : True\n', 'open A\nnotation3 x => 1\nrecall foo : True\n', 'open scoped A\nrecall foo : True\n']) {
      assert.deepEqual((await read({ ...proof, 'Specs/S.lean': spec })).problems, [], spec);
    }
  });

  test('an inline command after in ends what the in-command gave, and an unreadable open reaches an inline recall', async () => {
    const proof = { 'Proofs/P.lean': 'namespace A\n' + SORRY('foo') + 'end A\n\n' + SORRY('x') };
    const run = (spec) => read({ ...proof, 'Specs/S.lean': spec });
    const refused = async (spec) => kinds(await run(spec)).filter((kind) => kind === 'recall-uses-renamed-open' || kind === 'spec-open-unreadable').length;
    // The recall stands on the same line as the open, after in.
    assert.equal(await refused('open A renaming «a.b» → x in recall x : True\n'), 1, 'an unreadable open');
    assert.equal(await refused('open A renaming foo → x in recall x : True\n'), 1, 'a renamed name');
    assert.equal(await refused('open A renaming foo → x in open A in recall x : True\n'), 1, 'inline opens in a chain');
    assert.equal(await refused('open A renaming foo → x in set_option autoImplicit false in recall x : True\n'), 1, 'set_option');
    assert.equal(await refused('open A renaming foo → x in variable (n : Nat) in recall x : True\n'), 1, 'variable');
    assert.equal(await refused('open A renaming foo → x in\nset_option autoImplicit false in recall x : True\n'), 1, 'the second in on a line of its own');
    // A command after in that is not one this reader knows cannot be told from the open: refused.
    assert.equal(await refused('open A renaming «a.b» → x in foo bar\nrecall x : True\n'), 1);
    // The command that in governs consumes it: the alias does not reach the command after.
    assert.equal(await refused('open A renaming foo → x in theorem t : True := trivial\nrecall x : True\n'), 0, 'an inline theorem');
    assert.equal(await refused('open A renaming foo → x in set_option autoImplicit false in theorem t : True := trivial\nrecall x : True\n'), 0, 'an inline chain');
    assert.equal(await refused('open A renaming foo → x in\nset_option autoImplicit false in\ntheorem t : True := trivial\nrecall x : True\n'), 0, 'a chain over lines');
    assert.equal(await refused('open A renaming «a.b» → x in theorem t : True := trivial\nrecall x : True\n'), 0, 'an unreadable open, too');
    assert.deepEqual((await run('open A renaming foo → x in theorem t : True := trivial\nrecall x : True\n')).recalled, ['x']);
    // An in in a command line that this reader does not know is not the in of the open above it.
    const unsealed = { 'Proofs/P.lean': 'namespace A\n' + SORRY('foo') + 'end A\n\n' + SORRY('x') };
    const below = (spec) => read({ ...unsealed, 'Specs/S.lean': spec });
    assert.ok(kinds(await below('open A renaming foo → x\nunseal f in\ndef y := 1\nrecall x : True\n')).includes('spec-open-unreadable'), 'a renaming with a command line this reader does not know after it is refused for the file');
    assert.ok(kinds(await below('open A B renaming foo → x\nunseal f in\ndef y := 1\nrecall foo : True\n')).includes('spec-open-unreadable'), 'an unreadable one too');
    assert.ok(kinds(await below('open A B renaming foo → x\nrecall foo : True\nunseal f in\n')).includes('spec-open-unreadable'));
    assert.deepEqual((await below('open A\nunseal f in\ndef y := 1\nrecall foo : True\n')).recalled, ['A.foo'], 'a plain open stays as well');
    // A recall after a plain open in finds the namespace on the same line, and not the next recall.
    assert.deepEqual((await run('open A in recall foo : True\n')).recalled, ['A.foo']);
    assert.deepEqual((await run('open A in recall A.foo : True\nrecall foo : True\n')).recalled, ['A.foo', 'foo']);
    // An in inside brackets is not a boundary.
    assert.equal(await refused('variable (h : ∀ i in s, p i)\nrecall x : True\n'), 0);
    assert.equal(await refused('open A renaming foo → x in variable (h : ∀ i in s, p i) in recall x : True\n'), 1);
  });

  test('a name is one name however it is spelled: declarations, namespaces, opens and recalls are read part by part', async () => {
    const quoted = { 'Proofs/P.lean': 'namespace A\ntheorem «foo» : True := by\n  sorry\nend A\n' };
    for (const spec of ['recall A.foo : True\n', 'recall A.«foo» : True\n', 'recall «A».foo : True\n', 'open A\nrecall «foo» : True\n', 'open «A»\nrecall foo : True\n', 'namespace «A»\nrecall foo : True\nend «A»\n']) {
      const result = await read({ ...quoted, 'Specs/S.lean': spec });
      assert.deepEqual(result.problems, [], spec);
      assert.deepEqual(result.recalled, ['A.foo'], spec);
    }
    // The name handed to Lean is the one Lean has for the theorem, which is the plain one: A.«foo» is A.foo.
    const spelled = await read({ ...quoted, 'Specs/S.lean': 'recall A.foo : True\n' });
    assert.deepEqual([...spelled.stubs.values()].map((stub) => stub.name), ['A.foo']);
    // A root theorem written with quotes and an alias of the same name: the recall is refused, not matched to the root theorem alone.
    const alias = { 'Proofs/P.lean': 'namespace A\n' + SORRY('foo') + 'end A\n' + SORRY('«baz»') };
    const result = await read({ ...alias, 'Specs/S.lean': 'open A renaming foo → baz\nrecall «baz» : True\n' });
    assert.ok(kinds(result).includes('recall-uses-renamed-open'));
    assert.equal(result.stubs.size, 0);
    const plain = await read({ ...alias, 'Specs/S.lean': 'recall baz : True\n' });
    assert.deepEqual(plain.recalled, ['baz'], 'a quoted declaration is the plain one');
    assert.equal(plain.stubs.size, 1);
    // A part that cannot be told (a dot, a space or a line break inside the quotes) is never matched, and a namespace with one is refused.
    for (const name of ['«a b»', '«a.b»', '«a\nb»']) {
      const result = await read({ 'Proofs/P.lean': 'theorem ' + name + ' : True := by\n  sorry\n', 'Specs/S.lean': 'recall ' + name + ' : True\n' });
      assert.deepEqual(kinds(result), ['spec-recall-unreadable', 'sorry-not-recalled'], name);
      assert.equal(result.stubs.size, 0, name);
    }
    const header = await read({ 'Proofs/P.lean': SORRY('foo'), 'Specs/S.lean': 'namespace «a.b»\nrecall foo : True\nend «a.b»\nrecall foo : True\n' });
    assert.deepEqual(header.problems.filter((problem) => problem.kind === 'spec-open-unreadable').map((problem) => problem.line), [1], 'once, for the recall inside');
  });

  test('a long comment between an open and the next command that the reader knows costs time in proportion to its length', async () => {
    const started = Date.now();
    const result = await read({ 'Proofs/P.lean': SORRY('foo'), 'Specs/S.lean': 'open A\n-- ' + 'x'.repeat(200000) + '\nfoo.bar baz\nrecall foo : True\n' });
    assert.deepEqual(result.recalled, ['foo']);
    assert.ok(Date.now() - started < 5000, 'took ' + (Date.now() - started) + ' ms');
  });

  // The Lean source of a theorem in a namespace, and a recall file that opens with `before` and goes on with a recall of foo.
  const inA = { 'Proofs/P.lean': 'namespace A\n' + SORRY('foo') + 'end A\n' };
  const stubsOf = (result) => [...result.stubs.values()].map((stub) => stub.name + ':' + stub.line + ':' + stub.column);

  test('a command word that is followed by a letter, a digit, a quote, a question mark, an exclamation mark or a letterlike symbol is a name, not that command', async () => {
    for (const line of ["end'", 'end!', 'end?', 'endé := 1', 'end℀', 'end1', "section'", 'namespaceX']) {
      const result = await read({ ...inA, 'Specs/S.lean': 'namespace A\n' + line + '\nrecall foo : True\nend A\n' });
      assert.deepEqual(result.problems, [], line);
      assert.deepEqual(stubsOf(result), ['A.foo:2:8'], line + ': the end did not leave namespace A');
    }
    // The same for a command that stands after an in, and for the open that would be unreadable.
    const inline = await read({ ...inA, 'Specs/S.lean': "namespace A\nset_option pp.all true in end'\nrecall foo : True\nend A\n" });
    assert.deepEqual(inline.problems, []);
    assert.deepEqual(stubsOf(inline), ['A.foo:2:8']);
    const open = await read({ ...inA, 'Specs/S.lean': "namespace A\nopen' B renaming x → y\nrecall foo : True\nend A\n" });
    assert.deepEqual(open.problems, [], "open' is a name");
    // A command word that carries a ! or a ? (#eval!, variable?) is that command, so a sorry in it is not part of the theorem above.
    for (const line of ['#eval! (sorry : Nat)', 'variable? (x : Nat)\n  sorry']) {
      const result = await read({ 'Proofs/P.lean': SORRY('foo') + line + '\n', 'Specs/S.lean': 'recall foo : True\n' });
      assert.deepEqual(kinds(result), ['sorry-outside-theorem'], line);
    }
    // The words themselves are still commands, also before a symbol that is not part of a name.
    const real = await read({ ...inA, 'Specs/S.lean': 'namespace A\nend\nrecall foo : True\n' });
    assert.deepEqual(stubsOf(real), [], 'a bare end leaves namespace A');
    const spaced = await read({ ...inA, 'Specs/S.lean': 'namespace A\nend A\nrecall A.foo : True\n' });
    assert.deepEqual(stubsOf(spaced), ['A.foo:2:8']);
  });

  test('a section, namespace or end header may continue on a line to the right of its keyword, with comments in between, and not on one at or left of it', async () => {
    const two = { 'Proofs/P.lean': 'namespace Z.A\n' + SORRY('foo') + 'end Z.A\nnamespace Z\n' + SORRY('foo') + 'end Z\n' };
    const only = { 'Proofs/P.lean': 'namespace Z\n' + SORRY('foo') + 'end Z\n' };
    const at = async (files, spec) => stubsOf(await read({ ...files, 'Specs/S.lean': spec }));
    // The end closes both scopes of A.B when its name is on the next line, more indented (with a comment or two between).
    assert.deepEqual(await at(two, 'namespace Z\nnamespace A.B\nend\n  A.B\nrecall foo : True\n'), ['Z.foo:6:8']);
    assert.deepEqual(await at(two, 'namespace Z\nnamespace A.B\nend -- c\n /- d -/\n  A.B\nrecall foo : True\n'), ['Z.foo:6:8']);
    assert.deepEqual(await at(two, 'namespace Z\nnamespace A.B\n  end\n   A.B\nrecall foo : True\n'), ['Z.foo:6:8'], 'one column to the right of the end is enough');
    // At or left of the keyword the line is not part of the header: the end closes the scope of B only, so foo is Z.A.foo or Z.foo.
    for (const spec of ['namespace Z\nnamespace A.B\nend\nA.B\nrecall foo : True\n', 'namespace Z\nnamespace A.B\n  end\n  A.B\nrecall foo : True\n']) {
      assert.deepEqual(kinds(await read({ ...two, 'Specs/S.lean': spec })).filter((kind) => kind === 'recall-ambiguous'), ['recall-ambiguous'], spec);
    }
    // A section with a dotted name on the next line makes two scopes, and the end with that name closes both.
    assert.deepEqual(await at(only, 'namespace Z\nsection\n  X.Y\nend X.Y\nrecall foo : True\nend Z\n'), ['Z.foo:2:8']);
    assert.deepEqual(await at(only, 'namespace Z\n  section\n   X.Y\n  end X.Y\n  recall foo : True\nend Z\n'), ['Z.foo:2:8']);
    // A namespace whose name is on the next line is that namespace.
    assert.deepEqual(await at(only, 'namespace\n  Z\nrecall foo : True\nend Z\n'), ['Z.foo:2:8']);
  });

  test('a name or a recall that the reader cannot read is refused and never dropped: not a namespace with a symbol in its name, not a recall of a quoted name with a dot, not a recall without a name', async () => {
    // Letterlike symbols are letters of a name, so a namespace made of one keeps its scope and its end closes it.
    const unicode = await read({ ...inA, 'Specs/S.lean': 'namespace A\nnamespace ℀\nend ℀\nrecall foo : True\nend A\n' });
    assert.deepEqual(unicode.problems, []);
    assert.deepEqual(stubsOf(unicode), ['A.foo:2:8']);
    // A header with a part that is not read still counts as one scope, so the end that closes it does not close the one around it.
    const header = await read({ ...inA, 'Specs/S.lean': 'namespace A\nnamespace «a.b»\nend «a.b»\nrecall foo : True\nend A\n' });
    assert.deepEqual(header.problems, []);
    assert.deepEqual(stubsOf(header), ['A.foo:2:8']);
    const inside = await read({ ...inA, 'Specs/S.lean': 'namespace A\nnamespace «a.b»\nrecall foo : True\nend «a.b»\nend A\n' });
    assert.deepEqual(inside.problems.map((problem) => [problem.kind, problem.line]), [['spec-open-unreadable', 2], ['sorry-not-recalled', 3]]);
    // A recall whose name has a quoted part that cannot be told, or that has no name at all, is refused, once, at its own line.
    for (const [recall, line] of [['recall x.«a.b» : True', 2], ['recall «a b» : True', 2], ['recall _root_.«a.b» : True', 2], ['recall «foo-bar» : True', 2], ['recall (', 2], ['recall «open', 2], ['recall', 2]]) {
      const result = await read({ ...inA, 'Specs/S.lean': 'import Proofs.P\n' + recall + '\nrecall A.foo : True\n' });
      assert.deepEqual(result.problems.map((problem) => [problem.kind, problem.file, problem.line]), [['spec-recall-unreadable', 'Specs/S.lean', line]], recall);
      assert.deepEqual(stubsOf(result), ['A.foo:2:8'], recall + ': the recall after it is still read');
      assert.deepEqual(result.recalled, ['A.foo'], recall + ': a refused recall restates nothing');
    }
    // An explicit universe list is not part of the name.
    const universe = await read({ 'Proofs/P.lean': 'theorem foo.{u} : True := by\n  sorry\n', 'Specs/S.lean': 'recall foo.{u} : True\n' });
    assert.deepEqual(universe.problems, []);
    assert.deepEqual(stubsOf(universe), ['foo:1:8']);
    assert.deepEqual(universe.recalled, ['foo']);
    // A recall that is only refused is not a reason to leave the theorem unrestated: it stays unrestated.
    const lone = await read({ ...inA, 'Specs/S.lean': 'recall A.«a.b» : True\n' });
    assert.deepEqual(kinds(lone), ['spec-recall-unreadable', 'sorry-not-recalled']);
    assert.equal(lone.stubs.size, 0);
  });

  test('an inline command after an in is found by the same indentation rule: a line that is more indented than its declaration belongs to it, and the in-chain is read to its end', async () => {
    const p = { 'Proofs/P.lean': SORRY('foo') };
    for (const spec of [
      'open A in theorem t : True := by\n  open B renaming x → y in\n  trivial\nrecall foo : True\n',
      'set_option pp.all true in\nopen A in theorem t : True := by\n  open B renaming x → y in\n  trivial\nrecall foo : True\n',
      'set_option pp.all true in theorem t : True := by\n  open B renaming x → y\n  trivial\nrecall foo : True\n',
      'open A in theorem t : True := by\n  open B renaming x → y in\n  set_option pp.all true in\n  trivial\nrecall foo : True\n',
      'theorem t : True := by\n  open B renaming x → y in\n  trivial\nrecall foo : True\n',
    ]) {
      const result = await read({ ...p, 'Specs/S.lean': spec });
      assert.deepEqual(result.problems, [], spec);
      assert.deepEqual(stubsOf(result), ['foo:1:8'], spec);
    }
    // A declaration after an in-command is a declaration: its own theorem is found, with the line and column of its name.
    const theorem = await read({ 'Proofs/P.lean': 'set_option pp.all true in\ntheorem foo : True := by\n  sorry\n', 'Specs/S.lean': 'recall foo : True\n' });
    assert.deepEqual(stubsOf(theorem), ['foo:2:8']);
    // A command line below a command that is not a declaration is not part of it, however indented it is not.
    const below = await read({ ...p, 'Specs/S.lean': 'open B renaming x → y in\nopen A\nrecall foo : True\n' });
    assert.deepEqual(stubsOf(below), ['foo:1:8']);
  });

  test('a name is the same name in the text and in what Lean prints back: the theorem handed to Lean and compared with its .ilean is the plain one', async () => {
    const { confirmStubs } = await library();
    const source = { 'Proofs/P.lean': 'namespace A\ntheorem «foo» : True := by\n  sorry\nend A\ntheorem A.«bar» : True := by\n  sorry\nnamespace «A»\ntheorem «A».«baz» : True := by\n  sorry\nend «A»\n', 'Specs/S.lean': 'recall A.foo : True\nrecall A.bar : True\nrecall A.A.baz : True\n' };
    const stage = await read(source);
    assert.deepEqual(stage.problems, []);
    assert.deepEqual([...stage.stubs.values()].map((stub) => stub.name), ['A.foo', 'A.bar', 'A.A.baz']);
    assert.deepEqual(stage.pairs.map((pair) => pair.theorem.qualified), ['A.foo', 'A.bar', 'A.A.baz']);
    const ROOT = '/proj';
    const uses = stage.pairs.map((pair) => ({ m: 'Proofs.P', n: pair.theorem.qualified, line: pair.recall.line0, col: pair.recall.col16 }));
    const result = confirmStubs({
      stage,
      ileans: { modules: new Map([['Specs.S', { uses }], ['Proofs.P', { uses: [] }]]),
        definitions: new Map(stage.pairs.map((pair) => [pair.theorem.qualified, [{ module: 'Proofs.P', m: 'Proofs.P', line: pair.theorem.line0, col: pair.theorem.col16 }]])), unreadable: [] },
      leanRoot: ROOT,
      sourceOf: (module) => ROOT + '/' + module.split('.').join('/') + '.lean',
    });
    assert.deepEqual(result.problems, []);
    assert.equal(result.stubs.size, 3, 'each spelling is confirmed against the plain name Lean records');
  });

  test('an open with renaming whose names cannot be normalised still hands only the next command what it gives, when it ends in in', async () => {
    const result = await read({ 'Proofs/P.lean': 'namespace Q\n' + SORRY('foo') + 'end Q\n', 'Specs/S.lean': 'open A renaming\n  x → «a.b»,\n  y → z in\nrecall Q.foo : True\nrecall Q.foo : True\n' });
    assert.deepEqual(result.problems.map((problem) => [problem.kind, problem.line]), [['spec-open-unreadable', 1]], 'once, for the recall right after it');
    assert.match(result.problems[0].detail, /recall at line 4/);
    assert.deepEqual(stubsOf(result), ['Q.foo:2:8'], 'the second recall is outside the in, so it is read');
    // Without the in it reaches to the end of the file, whatever its text.
    const wide = await read({ 'Proofs/P.lean': 'namespace Q\n' + SORRY('foo') + 'end Q\n', 'Specs/S.lean': 'open A renaming\n  x → «a.b»,\n  y → z\nrecall Q.foo : True\nrecall Q.foo : True\n' });
    assert.deepEqual(wide.problems.map((problem) => problem.kind), ['spec-open-unreadable', 'sorry-not-recalled']);
    assert.equal(wide.stubs.size, 0);
    // An open that is not written as a renaming at all and ends in in is scoped by its in only on its own line.
    const plain = await read({ 'Proofs/P.lean': 'namespace Q\n' + SORRY('foo') + 'end Q\n', 'Specs/S.lean': 'open «a.b» in\nrecall Q.foo : True\nrecall Q.foo : True\n' });
    assert.deepEqual(plain.problems.map((problem) => [problem.kind, problem.line]), [['spec-open-unreadable', 1]]);
    assert.deepEqual(stubsOf(plain), ['Q.foo:2:8']);
  });

  test('a long file costs time in proportion to its length: many commands, many theorems and recalls, many opens', async () => {
    const count = 4000;
    const theorems = Array.from({ length: count }, (_, i) => 'theorem t' + i + ' : True := by\n  sorry\n').join('');
    const recalls = Array.from({ length: count }, (_, i) => 'recall t' + i + ' : True\n').join('');
    let started = Date.now();
    const many = await read({ 'Proofs/P.lean': theorems, 'Specs/S.lean': recalls });
    assert.deepEqual(many.problems, []);
    assert.equal(many.stubs.size, count);
    assert.ok(Date.now() - started < 8000, 'recalls: ' + (Date.now() - started) + ' ms');
    started = Date.now();
    const lines = Array.from({ length: 60000 }, (_, i) => 'def d' + i + ' := ' + i + '\n').join('');
    const long = await read({ 'Proofs/P.lean': lines + SORRY('foo'), 'Specs/S.lean': 'recall foo : True\n' });
    assert.deepEqual(long.problems, []);
    assert.deepEqual(stubsOf(long), ['foo:' + (60001) + ':8']);
    assert.ok(Date.now() - started < 8000, 'commands: ' + (Date.now() - started) + ' ms');
    started = Date.now();
    const opens = Array.from({ length: 1500 }, (_, i) => 'open N' + i + '\n').join('');
    const namespaced = Array.from({ length: 1500 }, (_, i) => 'namespace N' + i + '\ntheorem u' + i + ' : True := by\n  sorry\nend N' + i + '\n').join('');
    const chain = await read({ 'Proofs/P.lean': namespaced, 'Specs/S.lean': opens + Array.from({ length: 1500 }, (_, i) => 'recall u' + i + ' : True\n').join('') });
    assert.deepEqual(chain.problems, []);
    assert.equal(chain.stubs.size, 1500);
    assert.ok(Date.now() - started < 15000, 'opens: ' + (Date.now() - started) + ' ms');
    // Many theorems that share their last name, found through an open, are looked up by that name.
    started = Date.now();
    const shared = Array.from({ length: 1500 }, (_, i) => 'namespace M' + i + '\ntheorem spec : True := by\n  sorry\nend M' + i + '\n').join('');
    const same = await read({ 'Proofs/P.lean': shared, 'Specs/S.lean': 'open M0\n' + 'recall spec : True\n'.repeat(1500) });
    assert.deepEqual(same.problems.map((problem) => problem.kind), Array(1499).fill('sorry-not-recalled'), 'only M0.spec is restated');
    assert.ok(Date.now() - started < 15000, 'shared names: ' + (Date.now() - started) + ' ms');
  });

  test('a quoted name ends its token: renaming, in and the next name may follow its » and the word open may stand before its «', async () => {
    const root = { 'Proofs/P.lean': SORRY('x') };
    for (const spec of ['open «A»renaming f → x\nrecall x : True\n', 'open«A» renaming f → x\nrecall x : True\n', 'open«A»renaming f → x\nrecall x : True\n', 'open «A» renaming f → «x»in\nrecall x : True\n', 'open «A»renaming\n  f → «g»,\n  h → x in\nrecall x : True\n']) {
      const result = await read({ ...root, 'Specs/S.lean': spec });
      assert.ok(kinds(result).includes('recall-uses-renamed-open'), spec + ': ' + kinds(result));
      assert.ok(!kinds(result).includes('spec-open-unreadable'), spec);
      assert.equal(result.stubs.size, 0, spec);
    }
    // A recall or a theorem may name a quoted name with no blank before it, and an open of a quoted name may end in in.
    const near = await read({ ...root, 'Specs/S.lean': 'recall«x» : True\n' });
    assert.deepEqual(stubsOf(near), ['x:1:8']);
    const inA = await read({ 'Proofs/P.lean': 'namespace B\n' + SORRY('foo') + 'end B\n', 'Specs/S.lean': 'open «B»in\nrecall foo : True\n' });
    assert.deepEqual(stubsOf(inA), ['B.foo:2:8']);
    // A namespace header and its end have the same adjacency, and a dotted name goes on after the ».
    const header = await read({ ...root, 'Specs/S.lean': 'namespace Keep\nopen A renaming f → x\nnamespace«B».C\nend«B».C\nrecall x : True\nend Keep\n' });
    assert.ok(kinds(header).includes('recall-uses-renamed-open'), 'both scopes of «B».C were closed by the end, and Keep was not');
    // The same names with a blank are read as before.
    const apart = await read({ ...root, 'Specs/S.lean': 'open «A» renaming f → x\nrecall x : True\n' });
    assert.ok(kinds(apart).includes('recall-uses-renamed-open'));
  });

  test("the characters of a name are those of Lean 4.35 (isIdFirst and isIdRest): a command word followed by one of them is a name, followed by any other it is the command", async () => {
    // end϶ (U+03F6, a Coptic letter that Lean counts as a letter) is one name, so this is a renaming of end϶ to x and x is refused.
    const competing = { 'Proofs/P.lean': SORRY('x') };
    const result = await read({ ...competing, 'Specs/S.lean': 'section\nopen A renaming\n  end϶ → x\nrecall x : True\nend\n' });
    assert.ok(kinds(result).includes('recall-uses-renamed-open'), kinds(result).join());
    assert.ok(!kinds(result).includes('spec-open-unreadable'));
    assert.equal(result.stubs.size, 0);
    // Names: Latin-1 and Latin Extended-A letters but × and ÷, Greek but λ, Π and Σ, subscripts, letterlike symbols, script letters.
    const names = ['end϶', 'end₁', 'endé', 'endĀ', 'endα', 'endΑ', 'endΩ', 'endℕ', 'end𝔸', 'endᵢ', 'end1', "end'"];
    for (const word of names) {
      const stage = await read({ ...inA, 'Specs/S.lean': 'namespace A\n' + word + '\nrecall foo : True\nend A\n' });
      assert.deepEqual(stubsOf(stage), ['A.foo:2:8'], word + ' is a name');
    }
    // Not names: Lean ends the word at these, so the command word stands alone and closes the namespace.
    for (const word of ['endλ', 'end×', 'end÷', 'endΠ', 'endΣ', 'endж', 'end中', 'end→', 'end∀', 'end₍']) {
      const stage = await read({ ...inA, 'Specs/S.lean': 'namespace A\n' + word + '\nrecall foo : True\nend A\n' });
      assert.deepEqual(stubsOf(stage), [], word + ' is the command end');
    }
    // The same ranges decide what a name is: a namespace of one of those letters is read, one of the others is not.
    const ok = await read({ ...inA, 'Specs/S.lean': 'namespace A\nnamespace ϶\nend ϶\nrecall foo : True\nend A\n' });
    assert.deepEqual(stubsOf(ok), ['A.foo:2:8']);
    assert.deepEqual(ok.problems, []);
  });

  test('the name after section, namespace or end must start right of the start of the command, the first modifier included, counted in characters', async () => {
    const root = { 'Proofs/P.lean': SORRY('x') };
    const refused = async (spec) => kinds(await read({ ...root, 'Specs/S.lean': spec })).includes('recall-uses-renamed-open');
    // The renaming of x lasts to the end of Keep, so a recall of x there is refused unless an end closed Keep too early.
    assert.ok(await refused('section Keep\nopen A renaming f → x\nnoncomputable section\n  F.G\nend G\nend F\nrecall x : True\nend Keep\n'), 'F.G is the name of the section: two scopes, closed by end G and end F');
    assert.ok(await refused('section Keep\nopen A renaming f → x\nnoncomputable section\n F.G\nend F.G\nrecall x : True\nend Keep\n'), 'one column right of the start of noncomputable');
    assert.ok(await refused('section Keep\nopen A renaming f → x\n  noncomputable section\n   F.G\n  end F.G\nrecall x : True\nend Keep\n'), 'an indented command');
    // At the column of the command, or left of it, the line is no part of the header: section has no name, end F.G closes Keep.
    assert.ok(!await refused('section Keep\nopen A renaming f → x\nnoncomputable section\nF.G\nend F.G\nrecall x : True\nend Keep\n'));
    assert.ok(!await refused('section Keep\nopen A renaming f → x\n  noncomputable section\n  F.G\n  end F.G\nrecall x : True\nend Keep\n'));
    // A column is counted in characters: an astral character in a comment before the command does not shift it.
    assert.ok(await refused('section Keep\nopen A renaming f → x\n/- 𝔸 -/ section\n         S.T\nend S.T\nrecall x : True\nend Keep\n'), 'the name at character column 9, the command at 8');
    assert.ok(!await refused('section Keep\nopen A renaming f → x\n/- 𝔸 -/ section\n        S.T\nend S.T\nrecall x : True\nend Keep\n'), 'the name at the column of the command');
    // After an in the column is that of the first command of the chain.
    assert.ok(await refused('section Keep\nopen A renaming f → x\n  set_option pp.all true in section\n   S.T\n  end S.T\nrecall x : True\nend Keep\n'), 'right of the start of the chain');
    assert.ok(!await refused('section Keep\nopen A renaming f → x\n  set_option pp.all true in section\n  S.T\n  end S.T\nrecall x : True\nend Keep\n'), 'at the start of the chain, which is left of the section');
  });

  test('a section may be preceded by @[expose], public, meta and noncomputable on lines of their own, and its name must be right of the first of them', async () => {
    const root = { 'Proofs/P.lean': 'namespace A\ndef f := 1\nend A\n' + SORRY('x') };
    const refusedAt = async (spec) => (await read({ ...root, 'Specs/S.lean': spec })).problems.filter((problem) => problem.kind === 'recall-uses-renamed-open').map((problem) => problem.line);
    const keep = (lines) => 'section Keep\nopen A renaming f → x\n' + lines + 'recall x : True\nend Keep\n';
    // The modifier is on a line of its own: F.G at column 2 is right of noncomputable (column 0), so it is the name of the section,
    // the two ends close its two scopes, and Keep is still open at the recall, where the renaming of x is refused.
    assert.deepEqual(await refusedAt(keep('noncomputable\n  section\n  F.G\nend G\nend F\n')), [2]);
    // Column 0, the column of noncomputable, is not right of it: the section has no name, and end F closes Keep.
    assert.deepEqual(await refusedAt(keep('noncomputable\n  section\nF.G\nend G\nend F\n')), []);
    // Left of the section but right of the modifier is enough (the discriminating case: the section is at column 2, the name at 1).
    assert.deepEqual(await refusedAt(keep('noncomputable\n  section\n F.G\nend G\nend F\n')), [2]);
    // The other words, in a run, with the run starting on the line before, and with comments between.
    assert.deepEqual(await refusedAt(keep('public noncomputable\n  section\n F.G\nend G\nend F\n')), [2]);
    assert.deepEqual(await refusedAt(keep('@[expose] public\nmeta\n  section\n F.G\nend G\nend F\n')), [2]);
    assert.deepEqual(await refusedAt(keep('public\nnoncomputable section\n F.G\nend G\nend F\n')), [2], 'the run goes on from a modifier on the line of the section');
    assert.deepEqual(await refusedAt(keep('noncomputable /- c -/\n  -- c\n  section\n F.G\nend G\nend F\n')), [2]);
    assert.deepEqual(await refusedAt(keep('@[expose]\n  section\nF.G\nend G\nend F\n')), []);
    // @[expose] is three tokens to Lean (@[, expose, ]): blanks, comments and line breaks may stand between them, and the section
    // may stand on the line of the ] or below it; the name is measured from the @[.
    for (const attribute of ['@[ expose ]', '@[ /- c -/ expose /- c -/ ]', '@[\n  expose\n]', '@[ -- c\n  expose -- d\n  ]', '@[\n  expose ]', '@[ expose\n]']) {
      assert.deepEqual(await refusedAt(keep(attribute + '\n  section\n F.G\nend G\nend F\n')), [2], attribute + ' then section on a line of its own');
      assert.deepEqual(await refusedAt(keep(attribute + ' section\n F.G\nend G\nend F\n')), [2], attribute + ' section');
      assert.deepEqual(await refusedAt(keep(attribute + ' public\n  section\n F.G\nend G\nend F\n')), [2], attribute + ' public');
      assert.deepEqual(await refusedAt(keep(attribute + '\n  section\nF.G\nend G\nend F\n')), [], attribute + ': a name at column 0 is not right of the @[');
      assert.deepEqual(await refusedAt(keep(attribute + ' section\nF.G\nend G\nend F\n')), [], attribute + ' section: a name at column 0');
    }
    // Every way of splitting the tokens of the header over lines is one header, which starts at its first token.
    const layouts = ['@[\n  expose ] section', '@[ expose\n] section', '@[\n  expose\n] section', '@[\n  expose ] public\n  section', '@[\n  expose ]\n public\n noncomputable\n meta section', '@[ expose ] section', '@[expose]section', 'public\n  section', 'public\nnoncomputable section', '@[ expose ]\n  public /- c -/\n  -- c\n  section'];
    for (const layout of layouts) {
      assert.deepEqual(await refusedAt(keep(layout + '\n F.G\nend G\nend F\n')), [2], JSON.stringify(layout));
      assert.deepEqual(await refusedAt(keep(layout + '\nF.G\nend G\nend F\n')), [], JSON.stringify(layout) + ' with the name at column 0');
    }
    // After an in on the same line the header is the one of the command that the chain ends in.
    assert.deepEqual(await refusedAt(keep('  set_option pp.all true in @[ expose ] section\n   F.G\nend G\nend F\n')), [2]);
    assert.deepEqual(await refusedAt(keep('  set_option pp.all true in @[\n expose ] section\n   F.G\nend G\nend F\n')), [2]);
    // A header that is not followed by a section is not one: public and noncomputable stand before a declaration as before.
    const declared = await read({ ...root, 'Specs/S.lean': 'section Keep\nopen A renaming f → x\npublic\ntheorem t : True := trivial\nnoncomputable\ndef d := 1\nrecall x : True\nend Keep\n' });
    assert.deepEqual(declared.problems.filter((problem) => problem.kind === 'recall-uses-renamed-open').map((problem) => problem.line), [2]);
    // A line may start with the ] that closes a bracket of the command above: the section after it is a command that starts after the ].
    assert.deepEqual(await refusedAt(keep('variable [Inhabited Nat\n] section F.G\nend F.G\n')), [2], 'the name on the line of the section: two scopes, closed by end F.G');
    assert.deepEqual(await refusedAt(keep('variable [Inhabited Nat\n] section\n   F.G\nend G\nend F\n')), [2], 'the name right of the section');
    assert.deepEqual(await refusedAt(keep('variable [Inhabited Nat\n] section\n F.G\nend G\nend F\n')), [], 'the name left of the section: the section has no name, and end F closes Keep');
    assert.deepEqual(await refusedAt(keep('variable [Inhabited Nat\n] section\n  F.G\nend G\nend F\n')), [], 'the name at the column of the section');
    assert.deepEqual(await refusedAt(keep('variable [Inhabited Nat\n] noncomputable section F.G\nend F.G\n')), [2]);
    assert.deepEqual(await refusedAt(keep('variable [Inhabited Nat\n] @[ expose ] public section F.G\nend F.G\n')), [2]);
    // A run of closing brackets, with blanks between, before the command.
    assert.deepEqual(await refusedAt(keep('variable [Inhabited (List Nat\n)] section F.G\nend F.G\n')), [2], 'two closing brackets');
    assert.deepEqual(await refusedAt(keep('variable [Inhabited (List Nat\n) ] section F.G\nend F.G\n')), [2], 'with a blank between them');
    assert.deepEqual(await refusedAt(keep('variable [Inhabited (List Nat\n) ]  section F.G\nend F.G\n')), [2], 'and before the section');
    assert.deepEqual(await refusedAt(keep('variable [Inhabited (List Nat\n)] section\n    F.G\nend G\nend F\n')), [2], 'the name right of the section, which is at column 3');
    assert.deepEqual(await refusedAt(keep('variable [Inhabited (List Nat\n)] section\n  F.G\nend G\nend F\n')), [], 'the name left of the section: the section has no name');
    assert.deepEqual(await refusedAt(keep('variable ⟨A\n⟩) ] section F.G\nend F.G\n')), [2], 'the angle bracket is one of the closing brackets');
    // The same for any command, and for the other closing brackets of binders.
    assert.deepEqual(await refusedAt(keep('variable [Inhabited Nat\n] namespace F.G\nend F.G\n')), [2]);
    assert.deepEqual(await refusedAt('section Keep\nvariable [Inhabited Nat\n] open A renaming f → x\nrecall x : True\nend Keep\n'), [3], 'an open that starts a line after a ]');
    for (const [open, close] of [['{α : Type', '}'], ['(α : Type', ')'], ['⦃α : Type', '⦄']]) {
      assert.deepEqual(await refusedAt(keep('variable ' + open + '\n' + close + ' section F.G\nend F.G\n')), [2], close);
      assert.deepEqual(await refusedAt(keep('variable ' + open + '\n' + close + ' section\n F.G\nend G\nend F\n')), [], close + ' with the name left of the section');
    }
    const afterBracket = await read({ 'Proofs/P.lean': 'variable [Inhabited Nat\n] theorem foo : True := by\n  sorry\n', 'Specs/S.lean': 'recall foo : True\n' });
    assert.deepEqual(afterBracket.problems, []);
    assert.deepEqual(stubsOf(afterBracket), ['foo:2:10'], 'a theorem that starts after a ] has the position of its name');
    // Any other attribute is not part of the header of a section.
    assert.deepEqual(await refusedAt(keep('@[simp]\n  section\n F.G\nend G\nend F\n')), []);
    assert.deepEqual(await refusedAt(keep('@[ simp ]\n  section\n F.G\nend G\nend F\n')), []);
    for (const attribute of ['@[local expose]', '@[scoped expose]', '@[expose, simp]', '@[expose simp]']) {
      assert.deepEqual(await refusedAt(keep(attribute + '\n  section\n F.G\nend G\nend F\n')), [], attribute + ' is not the attribute of a section header');
    }
    // A word that ends a longer name is no modifier: the section is at column 2 and the name at column 1 is left of it.
    assert.deepEqual(await refusedAt(keep('Foo.meta\n  section\n F.G\nend G\nend F\n')), []);
    // A section below a declaration is a command, not a part of it: the line of the section is more indented than the declaration,
    // but the command starts at the modifier above it, at column 0.
    assert.deepEqual(await refusedAt(keep('theorem t : True := trivial\nnoncomputable\n  section\n  F.G\nend G\nend F\n')), [2]);
  });

  test('the opens that stand at a recall are looked up once for all the recalls that share them: many opens, many namespaces with one theorem name, many recalls', async () => {
    const count = 1500;
    const namespaces = Array.from({ length: count }, (_, i) => 'namespace N' + i + '\ntheorem spec : True := by\n  sorry\nend N' + i + '\n').join('');
    const opens = Array.from({ length: count }, (_, i) => 'open U' + i + '\n').join('');
    let started = Date.now();
    const files = { 'Proofs/P.lean': namespaces, 'Specs/S.lean': opens + 'recall spec : True\n'.repeat(count) };
    const together = await read(files);
    assert.equal(kinds(together).filter((kind) => kind === 'sorry-not-recalled').length, count, 'none of the N-i.spec is reached by those opens, so none is restated');
    assert.ok(!kinds(together).includes('recall-ambiguous'));
    assert.ok(Date.now() - started < 2000, 'opens, namespaces and recalls: ' + (Date.now() - started) + ' ms');
    // One of the opens does reach a namespace, and every recall of spec means that one.
    started = Date.now();
    const reached = await read({ 'Proofs/P.lean': namespaces, 'Specs/S.lean': opens + 'open N7\n' + 'recall spec : True\n'.repeat(count) });
    assert.equal(kinds(reached).filter((kind) => kind === 'sorry-not-recalled').length, count - 1);
    assert.deepEqual(stubsOf(reached).length, 1);
    assert.ok(Date.now() - started < 2000, 'a reached namespace: ' + (Date.now() - started) + ' ms');
    // Opens that all have the same name as the end of the namespaces: the chain of each recall is read only as far as the one before it.
    const sameEnd = Array.from({ length: count }, (_, i) => 'namespace X' + i + '.A\ntheorem spec : True := by\n  sorry\nend X' + i + '.A\n').join('');
    started = Date.now();
    const alike = await read({ 'Proofs/P.lean': sameEnd, 'Specs/S.lean': 'open A\nrecall spec : True\n'.repeat(count) });
    assert.equal(kinds(alike).filter((kind) => kind === 'sorry-not-recalled').length, count);
    assert.ok(Date.now() - started < 2000, 'open A and recall in turn: ' + (Date.now() - started) + ' ms');
    started = Date.now();
    const alikeFirst = await read({ 'Proofs/P.lean': sameEnd, 'Specs/S.lean': 'open A\n'.repeat(count) + 'recall spec : True\n'.repeat(count) });
    assert.equal(kinds(alikeFirst).filter((kind) => kind === 'sorry-not-recalled').length, count);
    assert.ok(Date.now() - started < 2000, 'open A first: ' + (Date.now() - started) + ' ms');
    // The same with the namespaces that the opens do name: each recall means the one namespace it can reach.
    started = Date.now();
    const reachedAll = await read({ 'Proofs/P.lean': namespaces, 'Specs/S.lean': Array.from({ length: count }, (_, i) => 'open N' + i + '\nrecall spec : True\n').join('') });
    assert.ok(Date.now() - started < 4000, 'open N-i and recall in turn: ' + (Date.now() - started) + ' ms');
    assert.ok(kinds(reachedAll).includes('recall-ambiguous'), 'from the second recall on, two namespaces are open');
    // Attributes and modifiers before commands that are not sections cost nothing extra.
    started = Date.now();
    const attributes = await read({ 'Proofs/P.lean': SORRY('foo'), 'Specs/S.lean': '@[simp]\npublic\ndef d := 1\n'.repeat(20000) + 'recall foo : True\n' });
    assert.deepEqual(attributes.problems, []);
    assert.ok(Date.now() - started < 2000, 'attributes before definitions: ' + (Date.now() - started) + ' ms');
    started = Date.now();
    const words = await read({ 'Proofs/P.lean': SORRY('foo'), 'Specs/S.lean': 'public\n'.repeat(20000) + 'public noncomputable\n'.repeat(20000) + 'recall foo : True\n' });
    assert.deepEqual(words.problems, []);
    assert.ok(Date.now() - started < 2000, 'runs of modifier lines: ' + (Date.now() - started) + ' ms');
    started = Date.now();
    const split = await read({ 'Proofs/P.lean': SORRY('foo'), 'Specs/S.lean': 'variable [A\n] section\nend\n'.repeat(20000) + 'recall foo : True\n' });
    assert.deepEqual(split.problems, []);
    assert.ok(Date.now() - started < 2000, 'sections after a ] that starts a line: ' + (Date.now() - started) + ' ms');
    started = Date.now();
    const closers = await read({ 'Proofs/P.lean': SORRY('foo'), 'Specs/S.lean': ']'.repeat(20000) + ' section S\nend S\n' + ')] section T\nend T\n'.repeat(5000) + '])}⟩⦄ '.repeat(20000) + '\nrecall foo : True\n' });
    assert.deepEqual(closers.problems, []);
    assert.ok(Date.now() - started < 2000, 'runs of closing brackets: ' + (Date.now() - started) + ' ms');
    // Sections after commands that end in ] cost nothing extra, and nor do long runs of the words of a section header.
    started = Date.now();
    const brackets = await read({ 'Proofs/P.lean': SORRY('foo'), 'Specs/S.lean': 'variable [A]\nsection\nend\n'.repeat(20000) + 'recall foo : True\n' });
    assert.deepEqual(brackets.problems, []);
    assert.ok(Date.now() - started < 2000, 'sections after ]: ' + (Date.now() - started) + ' ms');
    // An open and a recall in turn make as many chains as there are recalls, and each is worked out from the one before it.
    started = Date.now();
    const turns = await read({ 'Proofs/P.lean': namespaces, 'Specs/S.lean': Array.from({ length: count }, (_, i) => 'open U' + i + '\nrecall spec : True\n').join('') });
    assert.equal(kinds(turns).filter((kind) => kind === 'sorry-not-recalled').length, count);
    assert.ok(Date.now() - started < 2000, 'open and recall in turn: ' + (Date.now() - started) + ' ms');
  });

  test('a quoted name that holds a line break is one token: what it holds is not a command and the lines stay where they were', async () => {
    const { stripLean } = await library();
    const { code, quoted } = stripLean('a «b\nc» d\n', { layout: true });
    assert.equal(code, 'a «_\n_» d\n', 'width and line breaks are kept, and the guillemets stay: they end the token next to them');
    assert.deepEqual(quoted, [[2, 7]]);
    const proof = { 'Proofs/P.lean': 'namespace A\n' + SORRY('foo') + 'end A\n' };
    const result = await read({ ...proof, 'Specs/S.lean': 'section\nopen A renaming «x\nend\ny» → baz\nrecall foo : True\nend\n' });
    const found = result.problems.filter((problem) => problem.kind === 'spec-open-unreadable');
    assert.equal(found.length, 1, 'the end inside the name does not close the section');
    assert.equal(found[0].line, 2);
    assert.match(found[0].detail, /recall at line 5/, 'lines after the name are counted');
    // A theorem after such a name keeps its line and column.
    const after = await read({ ...proof, 'Proofs/Q.lean': 'def «a\nb» := 1\n' + SORRY('q'), 'Specs/S.lean': 'recall q : True\n' });
    assert.deepEqual([...after.stubs.values()].map((stub) => [stub.name, stub.line]), [['q', 3]]);
  });

  test('a plain open is read against the namespaces that stand where it does, and in order', async () => {
    const proof = { 'Proofs/P.lean': 'namespace A.B.C\n' + SORRY('f') + 'end A.B.C\n' };
    const recalled = async (spec) => (await read({ ...proof, 'Specs/S.lean': spec })).recalled;
    for (const spec of ['open A\nopen B\nopen C\n', 'open A B C\n', 'open _root_.A\nopen B.C\n', 'open «A»\nopen «B»\nopen C\n', 'namespace A\nopen B.C\nend A\n', 'open A in\nopen B in\nopen C in\n', 'open A\nopen B hiding g\nopen C (f)\n', 'open A.B\nopen C\n']) {
      const inner = spec.startsWith('namespace') ? 'recall f : True\n' : 'recall f : True\n';
      const text = spec.startsWith('namespace') ? spec.replace('end A', inner + 'end A') : spec + inner;
      assert.deepEqual(await recalled(text), ['A.B.C.f'], spec);
    }
    // Not reachable: B is open only through A.
    assert.deepEqual(await recalled('open B\nopen C\nrecall f : True\n'), ['f']);
    assert.deepEqual(await recalled('open C\nrecall f : True\n'), ['f']);
    assert.deepEqual(await recalled('open A B C\nrecall _root_.f : True\n'), ['f'], 'a root name is not reached by an open');
    // A renaming goes through the same chain and is then refused by name, not resolved.
    const result = await read({ ...proof, 'Specs/S.lean': 'open A\nopen B\nopen C renaming f → x\nrecall x : True\n' });
    assert.ok(kinds(result).includes('recall-uses-renamed-open'));
    assert.equal(result.stubs.size, 0);
    // Opens that reach two theorems are ambiguous.
    const two = { 'Proofs/P.lean': 'namespace A.B\n' + SORRY('f') + 'end A.B\n\nnamespace B\n' + SORRY('f') + 'end B\n' };
    assert.ok(kinds(await read({ ...two, 'Specs/S.lean': 'open A\nopen B\nrecall f : True\n' })).includes('recall-ambiguous'));
  });

  test('a namespace or section header makes one scope for each part of its name, and an end closes as many as its header names', async () => {
    const proof = { 'Proofs/P.lean': 'namespace A\n' + SORRY('foo') + 'end A\n' };
    const run = (spec) => read({ ...proof, 'Specs/S.lean': spec });
    const unread = async (spec) => (await run(spec)).problems.filter((problem) => problem.kind === 'spec-open-unreadable').map((problem) => problem.line);
    // Closing B leaves A.
    assert.deepEqual((await run('namespace A.B\nend B\nrecall foo : True\nend A\n')).recalled, ['A.foo']);
    assert.deepEqual((await run('namespace A.B\nend A.B\nrecall foo : True\n')).recalled, ['foo']);
    assert.deepEqual((await run('namespace A\nnamespace B\nend B\nrecall foo : True\nend A\n')).recalled, ['A.foo']);
    // Closing A.B closes both scopes, and what an open gave in them goes with them.
    assert.deepEqual(await unread('namespace A\nopen X B renaming foo → baz\nnamespace B\nend A.B\nrecall foo : True\n'), []);
    assert.deepEqual(await unread('namespace A\nopen X B renaming foo → baz\nnamespace B\nrecall foo : True\nend A.B\n'), [2]);
    assert.deepEqual(await unread('namespace A\nopen X B renaming foo → baz\nnamespace B\nend B\nrecall foo : True\nend A\n'), [2], 'A is still open');
    assert.deepEqual(await unread('namespace A.B\nopen X Y renaming foo → baz\nend B\nrecall foo : True\nend A\n'), [], 'closed with B');
    assert.deepEqual(await unread('namespace A.B\nend B\nopen X Y renaming foo → baz\nrecall foo : True\nend A\n'), [3], 'given in A');
    assert.deepEqual(await unread('namespace A.B.C\nopen X Y renaming foo → baz\nend C\nend B\nrecall foo : True\nend A\n'), []);
    // A section with a dotted name is two scopes as well, and a plain end closes one.
    assert.deepEqual(await unread('section Foo.Bar\nopen X Y renaming foo → baz\nend Foo.Bar\nrecall foo : True\n'), []);
    assert.deepEqual(await unread('section Foo.Bar\nopen X Y renaming foo → baz\nend Bar\nrecall foo : True\nend Foo\n'), [], 'it was given in Bar');
    assert.deepEqual(await unread('section Foo.Bar\nend Bar\nopen X Y renaming foo → baz\nrecall foo : True\nend Foo\n'), [3]);
    assert.deepEqual(await unread('namespace A\nsection\nopen X Y renaming foo → baz\nend\nrecall foo : True\nend A\n'), []);
    assert.deepEqual(await unread('namespace A\nopen X Y renaming foo → baz\nsection\nend\nrecall foo : True\nend A\n'), [2]);
    // The name of an end is on its line: a dotted word on a line below it is another command.
    assert.deepEqual(await unread('namespace A\nopen X Y renaming foo → baz\nsection\nend\nFoo.bar x\nrecall foo : True\nend A\n'), [2]);
    assert.deepEqual(await unread('namespace A\nopen X Y renaming foo → baz\nsection\nFoo.bar x\nrecall foo : True\nend\nend A\n'), [2]);
    // An end with no scope left does not close the file's own.
    assert.deepEqual(await unread('end\nend A\nopen X Y renaming foo → baz\nrecall foo : True\n'), [3]);
  });

  test('a full name declared in two files is refused: the text cannot tell which of them a recall restates', async () => {
    const result = await read({ 'Proofs/One.lean': SORRY('foo'), 'Proofs/Two.lean': SORRY('foo'), 'Specs/A.lean': 'import Proofs.One\n\nrecall foo : True\n' });
    assert.ok(kinds(result).includes('recall-ambiguous'));
    assert.match(result.problems.find((problem) => problem.kind === 'recall-ambiguous').detail, /Proofs\/One\.lean and in Proofs\/Two\.lean/);
    assert.equal(result.stubs.size, 0, 'neither earns a sorry warning');
  });

  test('an open lasts to the end of its section or namespace, and `open X in` for one command', async () => {
    const proof = { 'Proofs/P.lean': 'namespace N\n' + SORRY('foo') + 'end N\n' };
    assert.deepEqual(kinds(await read({ ...proof, 'Specs/A.lean': 'open N\nrecall foo : True\n' })), []);
    assert.deepEqual(kinds(await read({ ...proof, 'Specs/A.lean': 'open N in\nrecall foo : True\n' })), []);
    assert.deepEqual(kinds(await read({ ...proof, 'Specs/A.lean': 'section\nopen N\nend\nrecall foo : True\n' })), ['sorry-not-recalled'], 'the section closed');
    assert.deepEqual(kinds(await read({ ...proof, 'Specs/A.lean': 'open N in\nrecall N.bar : True\nrecall foo : True\n' })), ['sorry-not-recalled'], 'in covers one command: the second recall does not see N');
    assert.deepEqual(kinds(await read({ ...proof, 'Specs/A.lean': 'recall _root_.foo : True\n' })), ['sorry-not-recalled'], 'a root name is the root theorem');
  });

  test('the first := outside brackets ends the statement unless a let or have stands before it, and then nothing about the statement is assumed', async () => {
    const recall = { 'Specs/A.lean': 'recall foo : True\n' };
    for (const [name, proof] of [
      ['a let in the result type', 'theorem foo : let x : Nat := sorry; True := by\n  trivial\n'],
      ['a have in the result type', 'theorem foo : have h : True := sorry; True := by\n  trivial\n'],
      ['a letI', 'theorem foo : letI x : Nat := sorry; True := by\n  trivial\n'],
      ['a let on a later line', 'theorem foo (n : Nat) :\n    let x := sorry\n    True := by\n  trivial\n'],
      ['a tactic block with its own := (Lean accepts it in a type)', 'theorem foo : by obtain h := (sorry : True); exact True := by\n  trivial\n'],
      ['a calc', 'theorem foo : calc True = True := sorry := by\n  trivial\n'],
    ]) {
      const result = await read({ 'Proofs/P.lean': proof, ...recall });
      assert.deepEqual(kinds(result), ['sorry-in-statement'], name);
      assert.equal(result.stubs.size, 0, name);
    }
    const honest = await read({ 'Proofs/P.lean': 'theorem foo : let x := 1; x = 1 := by\n  sorry\n', ...recall });
    assert.deepEqual(kinds(honest), ['sorry-in-statement'], 'a sorry after the proof := is refused too: the text cannot tell where the statement ends');
    const bracketed = await read({ 'Proofs/P.lean': 'theorem foo (h : let y := 1; y = 1) : True := by\n  sorry\n', ...recall });
    assert.deepEqual(bracketed.problems, [], 'a let inside brackets does not hide the := of the proof');
    const inside = await read({ 'Proofs/P.lean': 'theorem foo (h : let y := sorry; True) : True := by\n  trivial\n', ...recall });
    assert.deepEqual(kinds(inside), ['sorry-in-statement'], 'and a sorry in it is a sorry in the statement');
    const body = await read({ 'Proofs/P.lean': 'theorem foo : True := by\n  have h : True := trivial\n  let x := 1\n  sorry\n', ...recall });
    assert.deepEqual(body.problems, [], 'a have or let in the proof is not in the statement');
    assert.deepEqual([...body.stubs.keys()], ['Proofs/P.lean:1:8']);
  });

  test('a line and a column are those of the source: a docstring, a comment or a character on the same line shifts nothing', async () => {
    const recall = { 'Specs/A.lean': 'recall foo : True\n' };
    const at = async (proof) => [...(await read({ 'Proofs/P.lean': proof, ...recall })).stubs.keys()];
    assert.deepEqual(await at('/-- a docstring -/ theorem foo : True := by\n  sorry\n'), ['Proofs/P.lean:1:' + '/-- a docstring -/ theorem '.length]);
    assert.deepEqual(await at('/- a comment -/ theorem foo : True := by\n  sorry\n'), ['Proofs/P.lean:1:' + '/- a comment -/ theorem '.length]);
    assert.deepEqual(await at('/-- multi\nline -/ theorem foo : True := by\n  sorry\n'), ['Proofs/P.lean:2:' + 'line -/ theorem '.length]);
    const astral = '/-- \u{1F600} -/ theorem ';
    assert.deepEqual(await at(astral + 'foo : True := by\n  sorry\n'), ['Proofs/P.lean:1:' + [...astral].length], 'Lean counts characters, not UTF-16 units');
    assert.deepEqual(await at('theorem foo : True := by -- trailing\n  sorry\n'), ['Proofs/P.lean:1:8']);
    assert.deepEqual(await at('/-- d -/ theorem a : True := trivial\n\n/-- d -/ theorem foo : True := by\n  sorry\n'), ['Proofs/P.lean:3:' + '/-- d -/ theorem '.length], 'a docstring on the line does not make it a continuation of the declaration above');
  });
});

describe('--spec-only: what Lean printed, against the text', () => {
  test('fails the sorry message spelled with mixed quotes, a sorry at the wrong column of a line with a docstring, and a warning in a form it cannot read', () => {
    const mixed = specOnly(stage(), { out: "warning: Proofs/P.lean:1:8: declaration uses 'sorry" + BACKTICK + '\n' });
    assert.equal(mixed.status, 1);
    assert.deepEqual(problemKinds(mixed), ['lean-warning', 'sorry-warning-missing']);
    const documented = { proof: '/-- A docstring. -/ theorem foo : True := by\n  sorry\n' };
    const name = '/-- A docstring. -/ theorem '.length;
    assert.equal(specOnly(stage(documented), { out: SORRY_AT('Proofs/P.lean', 1, name) }).status, 0, 'at the name');
    const wrong = specOnly(stage(documented), { out: SORRY_AT('Proofs/P.lean', 1, 8) });
    assert.equal(wrong.status, 1, 'the column of a line with a docstring is checked like any other');
    assert.deepEqual(problemKinds(wrong), ['lean-warning', 'sorry-warning-missing']);
    const prefixed = specOnly(stage(), { out: SORRY_AT('Proofs/P.lean', 1, 8) + 'Proofs/P.lean:1:8: warning: something Lake printed in another form\n' });
    assert.deepEqual(problemKinds(prefixed), ['lean-unlocalised']);
    assert.deepEqual(problemKinds(specOnly(stage(), { err: 'Proofs/P.lean:3:1: error: the position comes first\n' })), ['lean-unlocalised']);
  });

  test('fails a theorem that a recall of the same last name does not restate, with Lean reporting both sorry warnings', () => {
    const proof = 'namespace A\ntheorem foo : True := by\n  sorry\nend A\n\nnamespace B\ntheorem foo : True := by\n  sorry\nend B\n';
    const fx = stage({ proof, spec: 'import Proofs.P\n\nrecall A.foo : True\n' });
    const result = specOnly(fx, { out: SORRY_AT('Proofs/P.lean', 2, 8) + SORRY_AT('Proofs/P.lean', 7, 8) });
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(problemKinds(result), ['sorry-not-recalled']);
    noBuild(fx);
    const proved = stage({ proof: proof.replace('theorem foo : True := by\n  sorry\nend B', 'theorem foo : True := trivial\nend B'), spec: 'import Proofs.P\n\nrecall A.foo : True\n' });
    const passed = specOnly(proved, { out: SORRY_AT('Proofs/P.lean', 2, 8) });
    assert.equal(passed.status, 0, passed.stderr);
    assert.deepEqual(passed.json.recalled, ['A.foo']);
  });

  test('fails a sorry inside a let of the result type before any build, even where Lean puts its warning at the name', () => {
    const fx = stage({ proof: 'theorem foo : let x : Nat := sorry; True := by\n  trivial\n' });
    const result = specOnly(fx);
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(problemKinds(result), ['sorry-in-statement']);
    noBuild(fx);
  });
});

describe('--workdir against the receipts and the packages, in every mode', () => {
  const untouched = (fx, folder) => assert.equal(fs.existsSync(folder), false, 'nothing was made there');

  test('the spec-only check refuses a work folder inside the receipt folder, before it makes anything', () => {
    const fx = stage();
    const inside = path.join(fx.receipts, 'scratch');
    const result = specOnly(fx, { workdir: inside });
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.json.code, 'workdir-not-apart');
    assert.match(result.json.message, /the receipt folder/);
    untouched(fx, inside);
    untouched(fx, fx.receipts);
    const kept = path.join(fx.receipts, 'kept.json');
    write(kept, '{}\n');
    assert.equal(specOnly(fx, { workdir: path.join(fx.receipts, 'deeper', 'still') }).json.code, 'workdir-not-apart');
    assert.deepEqual(fs.readdirSync(fx.receipts), ['kept.json']);
  });

  test('a work folder inside the packages folder is refused with no --packages given, also when the folder is a link to another place and the project sits one folder down', () => {
    for (const sub of ['', 'formal']) {
      const fx = fixture({ sub });
      const real = path.join(fx.base, 'elsewhere', 'packages');
      fs.mkdirSync(path.dirname(real), { recursive: true });
      const own = path.join(fx.lean, '.lake', 'packages');
      fs.renameSync(own, real);
      fs.symlinkSync(real, own);
      for (const mode of [[], ['--spec-only']]) {
        for (const inside of [path.join(own, 'scratch'), path.join(real, 'scratch')]) {
          const result = check(fx, { workdir: inside, noBase: mode.length > 0, args: mode });
          assert.equal(result.status, 2, sub + ' ' + mode + ' ' + inside + ': ' + result.stderr);
          assert.equal(result.json.code, 'workdir-not-apart');
          assert.match(result.json.message, /the packages folder/);
          untouched(fx, inside);
        }
      }
      assert.equal(check(fx, { workdir: path.join(fx.base, 'apart') }).json.accepted, true, 'a folder apart from it builds');
    }
  });
});

describe('the copied packages: where they go and what they hold', () => {
  const GIB = 1024 ** 3;
  const room = (free) => () => ({ bavail: free / 4096, bsize: 4096 });
  const refusal = (action) => { try { action(); } catch (error) { return error; } return null; };
  function arrange() {
    const baseMade = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-bc-copy-'));
    madeFolders.push(baseMade);
    const base = fs.realpathSync(baseMade);
    const source = path.join(base, 'source');
    write(path.join(source, 'dep', 'f.txt'), 'x');
    const within = path.join(base, 'tree');
    fs.mkdirSync(path.join(within, 'proj'), { recursive: true });
    const work = path.join(base, 'work');
    fs.mkdirSync(work);
    return { base, source, within, work, destination: path.join(within, 'proj', '.lake', 'packages') };
  }
  // A cp that does what a clone or a copy would, and says how it went.
  const fakeCopy = (calls, { cloneWorks }) => (file, args) => {
    calls.push(args.join(' '));
    if (args.includes('--reflink=always') && !cloneWorks) return { status: 1, stderr: 'cannot clone' };
    fs.mkdirSync(args.at(-1), { recursive: true });
    return { status: 0, stderr: '' };
  };

  test('the room is checked before a full copy that follows a clone that failed, and no copy starts without it', async () => {
    const { copyPackages } = await library();
    const s = arrange();
    const calls = [];
    const common = { within: s.within, work: s.work, copies: 2, platform: 'linux', shares: () => true, measure: () => 10 * GIB };
    const error = refusal(() => copyPackages(s.source, s.destination, { ...common, statfs: room(15 * GIB), run: fakeCopy(calls, { cloneWorks: false }) }));
    assert.equal(error?.code, 'workdir-too-small');
    assert.equal(calls.length, 1, 'only the clone was tried');
    assert.match(calls[0], /--reflink=always/);
    calls.length = 0;
    assert.equal(copyPackages(s.source, s.destination, { ...common, statfs: room(15 * GIB), run: fakeCopy(calls, { cloneWorks: true }) }), 'clone', 'a clone that works needs no room');
    calls.length = 0;
    assert.equal(copyPackages(s.source, s.destination, { ...common, statfs: room(25 * GIB), run: fakeCopy(calls, { cloneWorks: false }) }), 'full', 'with room the full copy follows');
    assert.equal(calls.length, 2);
  });

  test('where a clone is never confirmed (macOS) the room is checked before the first copy', async () => {
    const { copyPackages } = await library();
    const s = arrange();
    const calls = [];
    const error = refusal(() => copyPackages(s.source, s.destination, { within: s.within, work: s.work, copies: 1, platform: 'darwin', shares: () => false, measure: () => 10 * GIB, statfs: room(11 * GIB), run: fakeCopy(calls, { cloneWorks: true }) }));
    assert.equal(error?.code, 'workdir-too-small');
    assert.equal(calls.length, 0, 'nothing was copied');
    assert.equal(fs.existsSync(path.join(s.within, 'proj', '.lake')), false, 'and nothing was made');
  });

  test('the folders above the destination must be real folders, and nothing is made or removed before that is known', async () => {
    const { copyPackages } = await library();
    const s = arrange();
    const outside = path.join(s.base, 'outside');
    write(path.join(outside, 'packages', 'keep.txt'), 'x');
    fs.symlinkSync(outside, path.join(s.within, 'proj', '.lake'));
    const calls = [];
    const error = refusal(() => copyPackages(s.source, s.destination, { within: s.within, work: s.work, copies: 1, platform: 'linux', shares: () => true, run: fakeCopy(calls, { cloneWorks: true }) }));
    assert.equal(error?.code, 'packages-destination-unsafe');
    assert.match(error.message, /proj\/\.lake in the copy of the commit is a link/);
    assert.equal(calls.length, 0);
    assert.deepEqual(fs.readdirSync(path.join(outside, 'packages')), ['keep.txt'], 'what the link led to was not removed');
    fs.rmSync(path.join(s.within, 'proj', '.lake'));
    fs.mkdirSync(path.join(s.within, 'proj', '.lake'));
    fs.symlinkSync(outside, s.destination);
    assert.equal(refusal(() => copyPackages(s.source, s.destination, { within: s.within, work: s.work, copies: 1, platform: 'linux', shares: () => true, run: fakeCopy(calls, { cloneWorks: true }) }))?.code, 'packages-destination-unsafe', 'the destination itself');
    assert.equal(refusal(() => copyPackages(s.source, path.join(s.base, 'elsewhere', 'packages'), { within: s.within, work: s.work, copies: 1, platform: 'linux', shares: () => true, run: fakeCopy(calls, { cloneWorks: true }) }))?.code, 'packages-destination-unsafe', 'a destination outside the copy');
    assert.equal(calls.length, 0);
  });

  test('a commit that holds a link where the packages go is refused before any build, and the place the link leads to is left as it was', () => {
    const fx = fixture();
    const outside = path.join(fx.base, 'outside');
    write(path.join(outside, 'keep.txt'), 'x');
    write(path.join(fx.base, 'link-text'), outside);
    const blob = git(fx.repo, 'hash-object', '-w', path.join(fx.base, 'link-text'));
    git(fx.repo, 'update-index', '--add', '--cacheinfo', '120000,' + blob + ',.lake');
    git(fx.repo, 'commit', '-q', '-m', 'a link where .lake goes');
    const commit = git(fx.repo, 'rev-parse', 'HEAD');
    for (const mode of [[], ['--spec-only']]) {
      const result = check(fx, { commit, noBase: mode.length > 0, args: mode });
      assert.equal(result.status, 2, result.stderr);
      assert.equal(result.json.code, 'build-folder-unsafe', 'the build folder is judged before anything is made, whether or not packages are copied');
      assert.deepEqual(fs.readdirSync(outside), ['keep.txt'], 'nothing was made or removed through the link');
      noBuild(fx);
      assert.equal(fs.readdirSync(fx.work).length, 0);
    }
  });

  test('a link that passes when read as text but leads out through another link is refused, and so is one in the copy for the spec base', () => {
    const fx = fixture();
    fs.mkdirSync(path.join(fx.dep, 'p'));
    fs.symlinkSync('..', path.join(fx.dep, 'p', 'a'));
    fs.symlinkSync('p/a/../..', path.join(fx.dep, 'q'));
    const through = check(fx);
    assert.equal(through.status, 2, through.stderr);
    assert.equal(through.json.code, 'packages-link-escapes');
    assert.match(through.json.message, /q, that points out of the copy/);
    fs.rmSync(path.join(fx.dep, 'q'));
    assert.equal(check(fx).json.accepted, true, 'the link that stays inside is fine');
    // The copy for the spec base is made after the build of the commit, from the same packages, and is judged too.
    fs.rmSync(fx.stub, { recursive: true, force: true });
    fs.mkdirSync(fx.stub);
    write(path.join(fx.stub, 'dump.js'), STUB_DUMP);
    write(path.join(fx.stub, 'plant'), path.join(fx.dep, 'out') + '\n' + fx.base + '\n');
    const base = check(fx, { args: ['--receipt-dir', path.join(fx.base, 'receipts-base')] });
    assert.equal(base.status, 2, base.stderr);
    assert.equal(base.json.code, 'packages-link-escapes');
    assert.match(base.json.message, /out, that points out of the copy/);
    assert.ok(fs.existsSync(path.join(fx.stub, 'build-cwd')), 'the commit was built');
    assert.equal(fs.existsSync(path.join(fx.stub, 'base-build-cwd')), false, 'the base was not');
    assert.equal(fs.readdirSync(fx.work).length, 0);
  });
});

describe('the preliminary mark of a receipt', () => {
  const held = (fx, commit) => JSON.parse(fs.readFileSync(path.join(fx.receipts, commit + '.json'), 'utf8'));

  test('is set for a spec base that is not the recorded merge, a failed check included, and not for the recorded one', () => {
    const open = fixture();
    assert.equal(check(open).json.preliminary, true, 'no merge is recorded');
    assert.deepEqual([held(open, open.commit).accepted, held(open, open.commit).preliminary], [true, true]);
    const fx = layered({ recorded: true });
    assert.equal(check(fx, { commit: fx.tip, args: ['--spec-base', fx.tip], oleans: OLEANS }).json.preliminary, true);
    for (const options of [{ noBase: true }, {}]) {
      const result = check(fx, { commit: fx.tip, oleans: OLEANS, ...options, ...(options.noBase ? {} : { args: ['--spec-base', fx.merged], noBase: true }) });
      assert.deepEqual([result.status, result.json.preliminary], [0, false], result.stderr);
    }
  });

  test('is set by --preliminary on the recorded merge, which never replaces an acceptance', () => {
    const fx = layered({ recorded: true });
    const args = ['--preliminary'];
    const first = check(fx, { commit: fx.tip, oleans: OLEANS, noBase: true, args });
    assert.deepEqual([first.json.accepted, first.json.preliminary], [true, true], first.stderr);
    assert.match(first.stderr, /made with --preliminary, so the engine does not count/);
    assert.equal(check(fx, { commit: fx.tip, oleans: OLEANS, noBase: true }).json.preliminary, false, 'the final check replaces it');
    const again = check(fx, { commit: fx.tip, oleans: OLEANS, noBase: true, args });
    assert.deepEqual([again.status, again.json.code], [2, 'spec-base-would-replace-acceptance'], again.stderr);
    assert.match(again.json.message, /^--preliminary is given, and the receipt held/);
    assert.equal(held(fx, fx.tip).preliminary, false);
    assert.equal(check(fx, { args: ['--spec-only', '--preliminary'], noBase: true }).json.code, 'usage');
  });
});

describe('an explicit --spec-base and an accepting receipt', () => {
  test('does not replace it even when the run state records no spec merge, and leaves it byte for byte', () => {
    const fx = fixture();
    assert.equal(check(fx).json.accepted, true, 'no receipt yet, so nothing to protect');
    const file = path.join(fx.receipts, fx.commit + '.json');
    const kept = fs.readFileSync(file, 'utf8');
    for (const base of [fx.commit, fx.commit.slice(0, 12)]) {
      const result = check(fx, { args: ['--spec-base', base] });
      assert.equal(result.status, 2, result.stderr);
      assert.equal(result.json.code, 'spec-base-would-replace-acceptance');
      assert.match(result.json.message, /records no spec merge commit/);
      assert.match(result.json.message, /another --receipt-dir/);
      assert.equal(Object.hasOwn(result.json, 'receipt'), false);
      assert.equal(fs.readFileSync(file, 'utf8'), kept, 'byte for byte');
    }
    assert.equal(fs.readdirSync(fx.work).length, 0);
    const other = check(fx, { args: ['--receipt-dir', path.join(fx.base, 'preliminary')] });
    assert.equal(other.json.accepted, true, 'a preliminary check in a folder of its own is fine');
    assert.equal(fs.readFileSync(file, 'utf8'), kept);
  });
});

describe('--spec-only: what Lean says a recall resolves to, and what it says about a statement', () => {
  const resolve = (fx, table) => write(path.join(fx.stub, 'ilean-resolve.json'), JSON.stringify(table));
  const kinds = (result) => problemKinds(result);

  test('lets the sorry of a theorem through when Lean resolves the recall to that theorem, and asks Lean about its statement once', () => {
    const fx = stage();
    const result = specOnly(fx);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.json.stubs.map((stub) => stub.name), ['foo']);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fx.stub, 'statement-args.json'), 'utf8')), { modules: ['Proofs.P'], names: ['foo'] });
  });

  test('fails a sorry when Lean resolves the recall to another constant, to nothing, or to the same name in another module, whatever the text of the recall says', () => {
    for (const [name, table] of [['an imported constant of the same last name', { foo: { m: 'Init.Core', n: 'trivial' } }], ['nothing', { foo: null }], ['the name in another module', { foo: { m: 'Other.Module', n: 'foo' } }]]) {
      const fx = stage();
      resolve(fx, table);
      const result = specOnly(fx);
      assert.equal(result.status, 1, name + result.stderr);
      assert.ok(kinds(result).includes('recall-not-confirmed'), name + JSON.stringify(result.json.problems));
      assert.deepEqual(result.json.stubs, [], name);
      assert.equal(fs.existsSync(path.join(fx.stub, 'statement-args.json')), false, 'no stub, so Lean is not asked about a statement');
    }
  });


  test('binds each file to the module Lake builds from it when two source folders give modules whose names end alike, and fails closed when Lake cannot say', () => {
    const files = { 'Proofs/P.lean': 'def p := 1\n', 'x/sub/Foo.lean': 'theorem a : True := by\n  sorry\n', 'y/sub/Foo.lean': 'def b := 1\n' };
    const modules = { 'x/sub/Foo.lean': 'Foo', 'y/sub/Foo.lean': 'sub.Foo', 'Specs/A.lean': 'Specs.A', 'Proofs/P.lean': 'Proofs.P' };
    const arrange = (extra = {}) => {
      const fx = stage({ spec: 'import Proofs.P\nimport sub.Foo\n\nrecall a : True\n', files });
      write(path.join(fx.stub, 'module-map.json'), JSON.stringify(modules));
      for (const [name, value] of Object.entries(extra)) write(path.join(fx.stub, name), JSON.stringify(value));
      return fx;
    };
    const run = (fx) => specOnly(fx, { out: SORRY_AT('x/sub/Foo.lean', 1, 8) });
    // x/sub/Foo.lean is the module Foo, and the recall resolves to it.
    const good = run(arrange());
    assert.equal(good.status, 0, good.stderr);
    assert.deepEqual(good.json.stubs.map((stub) => stub.name), ['a']);
    // The recall resolves to a constant of sub.Foo (y/sub/Foo.lean) that stands at the same place as the theorem of x/sub/Foo.lean.
    // The longest suffix of the path of x/sub/Foo.lean that is a module, sub.Foo, is not the module Lake builds from it.
    const wrong = run(arrange({ 'ilean-definition.json': { a: 'sub.Foo' }, 'ilean-resolve.json': { a: { m: 'sub.Foo', n: 'a' } } }));
    assert.equal(wrong.status, 1, wrong.stderr);
    assert.ok(problemKinds(wrong).includes('recall-not-confirmed'), JSON.stringify(wrong.json.problems));
    assert.deepEqual(wrong.json.stubs, []);
    // Lake cannot say which file a module is built from, or says that two modules are built from the file.
    const silent = arrange();
    write(path.join(silent.stub, 'query-fail'), '');
    const lost = run(silent);
    assert.equal(lost.status, 1, lost.stderr);
    assert.ok(problemKinds(lost).includes('recall-unresolved'));
    const half = arrange();
    write(path.join(half.stub, 'query-fail-for'), 'Foo\n');
    const partly = run(half);
    assert.equal(partly.status, 1, partly.stderr);
    assert.deepEqual(partly.json.stubs, [], 'one candidate of the file cannot be placed, so the one that can is not taken');
    const twice = run(arrange({ 'query-source.json': { Foo: 'x/sub/Foo.lean', 'sub.Foo': 'x/sub/Foo.lean' } }));
    assert.equal(twice.status, 1, twice.stderr);
    assert.ok(problemKinds(twice).includes('recall-not-confirmed'), JSON.stringify(twice.json.problems));
    assert.deepEqual(twice.json.stubs, []);
  });

  test('fails closed when Lake wrote no readable .ilean for the module of a recall that is credited to a theorem', () => {
    const fx = stage();
    write(path.join(fx.stub, 'no-ileans'), '');
    const result = specOnly(fx);
    assert.equal(result.status, 1, result.stderr);
    assert.ok(kinds(result).includes('recall-unresolved'), JSON.stringify(result.json.problems));
    assert.deepEqual(result.json.stubs, []);
  });

  test('fails a theorem whose type rests on sorry, as Lean says, even when the text of the file reads fine', () => {
    const fx = stage();
    write(path.join(fx.stub, 'type-sorry'), 'foo\n');
    const result = specOnly(fx);
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(kinds(result), ['sorry-in-statement']);
    assert.equal(result.json.problems[0].file, 'Proofs/P.lean');
    assert.deepEqual(result.json.stubs, []);
  });

  test('fails closed when the Lean program that reads statements fails or prints nothing usable', () => {
    for (const [file, text] of [['statement-fail', '3'], ['statement-garbage', '']]) {
      const fx = stage();
      write(path.join(fx.stub, file), text);
      const result = specOnly(fx);
      assert.equal(result.status, 1, file + result.stderr);
      assert.deepEqual(kinds(result), ['statement-not-checked'], file);
      assert.deepEqual(result.json.stubs, [], file);
    }
  });

  test('fails a confirmed recalled theorem whose source has a sorry when the build log has no sorry warning for it, and still asks Lean about its type', () => {
    const fx = stage();
    const result = specOnly(fx, { out: '' });
    assert.equal(result.status, 1, result.stderr);
    assert.deepEqual(kinds(result), ['sorry-warning-missing']);
    assert.equal(result.json.problems[0].file, 'Proofs/P.lean');
    assert.deepEqual(result.json.stubs, [], 'and it is not counted as still proved by sorry');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fx.stub, 'statement-args.json'), 'utf8')), { modules: ['Proofs.P'], names: ['foo'] });
    const typed = stage();
    write(path.join(typed.stub, 'type-sorry'), 'foo\n');
    assert.deepEqual(kinds(specOnly(typed, { out: '' })).sort(), ['sorry-in-statement', 'sorry-warning-missing']);
    // A warning at another place does not stand in for it.
    const elsewhere = specOnly(stage(), { out: SORRY_AT('Proofs/P.lean', 1, 9) });
    assert.equal(elsewhere.status, 1);
    assert.ok(kinds(elsewhere).includes('sorry-warning-missing') && kinds(elsewhere).includes('lean-warning'));
  });

  test('asks Lean nothing when no theorem carries a sorry warning', () => {
    const fx = stage({ proof: 'theorem foo : True := trivial\n' });
    const result = specOnly(fx, { out: '' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.existsSync(path.join(fx.stub, 'statement-args.json')), false);
  });

  test('reads the output of the preflight like the build: a warning there fails, and what it says about targets not built yet does not', () => {
    const expected = '✖ [2/4] Building Specs.A\nerror: target is out-of-date and needs to be rebuilt\nSome required targets logged failures:\n- Specs.A';
    assert.equal(specOnly(stage(), { preflight: expected }).status, 0, 'the answer to a project that is not built yet: Lake ends the list there, with no last line');
    assert.equal(specOnly(stage(), { preflight: expected + '\nerror: build failed\n' }).status, 0, 'and with the last line, for the Lake versions that print it');
    const warned = specOnly(stage(), { preflight: 'warning: Proofs/P.lean:3:6: unused variable ' + BACKTICK + 'x' + BACKTICK + '\n' + expected });
    assert.equal(warned.status, 1, warned.stderr);
    assert.deepEqual(problemKinds(warned), ['lean-warning']);
    assert.equal(warned.json.problems[0].file, 'Proofs/P.lean');
    const sorryOnly = specOnly(stage(), { preflight: SORRY_AT('Proofs/P.lean', 1, 8) + expected });
    assert.equal(sorryOnly.status, 1, 'a sorry warning in the preflight is not a stub: stubs are read from the build');
    const unknown = specOnly(stage(), { preflight: 'error: something Lake never says\n' + expected });
    assert.equal(unknown.status, 1);
    assert.ok(problemKinds(unknown).includes('lean-unlocalised'));
  });

  test('excuses the non-zero exit of the preflight, its "build failed" line and its list of targets only when the targets it lists are the ones it says are out of date', () => {
    const missing = '✖ [2/4] Building Specs.A\nerror: target is out-of-date and needs to be rebuilt\n';
    const list = (...names) => 'Some required targets logged failures:\n' + names.map((name) => '- ' + name + '\n').join('');
    assert.equal(specOnly(stage(), { preflight: missing + list('Specs.A') + 'error: build failed\n' }).status, 0, 'the whole answer');
    for (const [name, preflight, status] of [
      ['a failure that names no target', 'error: build failed\n', 3],
      ['a list with no target that is said to be out of date', list('Specs.A'), 3],
      ['a target in the list that was not said to be out of date', missing + list('Specs.A', 'Proofs.P'), 3],
      ['an exit that nothing explains, with no output', '', 1],
      ['a whole answer with an exit of 0', missing + list('Specs.A'), 0],
      ['no list at all', missing + 'error: build failed\n', 3],
      ['an empty list', missing + 'Some required targets logged failures:\nerror: build failed\n', 3],
      ['a target that is not the project\'s own, with no list', '✖ [1/4] Building Dep\nerror: target is out-of-date and needs to be rebuilt\nerror: build failed\n', 3],
    ]) {
      const result = specOnly(stage(), { preflight: preflight === '' ? undefined : preflight, preflightStatus: status });
      assert.equal(result.status, 1, name + result.stderr);
      assert.ok(problemKinds(result).some((kind) => kind === 'preflight-failed' || kind === 'lean-unlocalised'), name + JSON.stringify(result.json.problems));
    }
  });

  test('never excuses a preflight that was killed or timed out, however whole its output looks', async () => {
    const { preflightProblems } = await library();
    const whole = '✖ [2/4] Building Specs.A\nerror: target is out-of-date and needs to be rebuilt\nSome required targets logged failures:\n- Specs.A\nerror: build failed\n';
    const base = { text: whole, status: 3, leanRoot: '/p', declared: new Set(), owns: () => true };
    assert.deepEqual(preflightProblems(base), [], 'the same output of a preflight that ended by itself');
    for (const [name, ended] of [['a signal', { signal: 'SIGKILL' }], ['a time limit', { timedOut: true, signal: 'SIGTERM' }], ['a status that says it was killed', { status: 137 }]]) {
      const problems = preflightProblems({ ...base, ...ended });
      const failed = problems.find((problem) => problem.kind === 'preflight-failed');
      assert.ok(failed, name + JSON.stringify(problems));
      assert.match(failed.detail, /signal|time limit|killed|exited with status 137/, name);
      assert.ok(problems.every((problem) => ['preflight-failed', 'lean-unlocalised'].includes(problem.kind)), name + ': nothing of its output is excused');
    }
    // Through the whole check: a preflight that was killed after it printed the whole answer.
    const fx = stage();
    write(path.join(fx.stub, 'preflight-kill'), '');
    const result = specOnly(fx, { preflight: whole });
    assert.equal(result.status, 1, result.stderr);
    assert.ok(problemKinds(result).includes('preflight-failed'), JSON.stringify(result.json.problems));
  });

  test('excuses a preflight only when its header is there, its list and its out-of-date targets are the same set, and each line is exactly as Lake prints it', () => {
    const out = (name) => '✖ [2/4] Building ' + name + '\nerror: target is out-of-date and needs to be rebuilt\n';
    const header = 'Some required targets logged failures:\n';
    const two = out('Specs.A') + out('Proofs.P');
    for (const [name, preflight] of [
      ['no header', out('Specs.A') + '- Specs.A\nerror: build failed\n'],
      ['an out-of-date target left out of the list', two + header + '- Specs.A\nerror: build failed\n'],
      ['a target listed twice', out('Specs.A') + header + '- Specs.A\n- Specs.A\nerror: build failed\n'],
      ['a listed target that was not named out of date', out('Specs.A') + header + '- Specs.A\n- Proofs.P\nerror: build failed\n'],
      ['an indented bullet', out('Specs.A') + header + '  - Specs.A\nerror: build failed\n'],
      ['a bullet with a note after it', out('Specs.A') + header + '- Specs.A (the one that matters)\nerror: build failed\n'],
      ['an indented bullet appended to the summary', out('Specs.A') + header + '- Specs.A\nerror: build failed\n  - Dep\n'],
      ['an annotated bullet appended to the summary', out('Specs.A') + header + '- Specs.A\nerror: build failed\n- Foo (extra)\n'],
      ['an indented bullet before the last line', out('Specs.A') + header + '- Specs.A\n  - Dep\nerror: build failed\n'],
      ['an unexpected line appended to the summary', out('Specs.A') + header + '- Specs.A\nerror: build failed\nnote: something else\n'],
      ['an indented header', out('Specs.A') + ' ' + header + '- Specs.A\nerror: build failed\n'],
      ['an indented reason', '✖ [2/4] Building Specs.A\n error: target is out-of-date and needs to be rebuilt\n' + header + '- Specs.A\nerror: build failed\n'],
    ]) {
      const result = specOnly(stage(), { preflight });
      // A note after the bullet makes it another target than the one named out of date, and that target is no module of the project.
      if (name === 'a bullet with a note after it' || name === 'an annotated bullet appended to the summary') {
        assert.equal(result.status, 2, name + result.stderr);
        assert.equal(result.json.code, 'dependencies-not-prebuilt', name);
      } else {
        assert.equal(result.status, 1, name + result.stderr);
        assert.ok(problemKinds(result).includes('preflight-failed'), name + JSON.stringify(result.json.problems));
      }
    }
    assert.equal(specOnly(stage(), { preflight: two + header + '- Specs.A\n- Proofs.P\nerror: build failed\n' }).status, 0, 'two targets, each listed once');
  });

  test('a target that is only the end of another path is not the project\'s own: Dep is not Extra/Dep, and a target of the project is judged by the folders its libraries take modules from', () => {
    const fx = stage({ files: { 'Extra/Dep.lean': 'def d := 1\n' } });
    const result = specOnly(fx, { preflight: '✖ [2/4] Building Dep\nerror: target is out-of-date and needs to be rebuilt\nSome required targets logged failures:\n- Dep\nerror: build failed\n' });
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.json.code, 'dependencies-not-prebuilt');
    noBuild(fx);
    // Extra.Dep is the module of that file once a library of the project takes it.
    const target = (name) => '✖ [2/4] Building ' + name + '\nerror: target is out-of-date and needs to be rebuilt\nSome required targets logged failures:\n- ' + name + '\nerror: build failed\n';
    const reached = specOnly(stage({ lakefile: LAKEFILE('\n[[lean_lib]]\nname = "Extra"\nglobs = ["Extra.+"]\n'), files: { 'Extra/Dep.lean': 'def d := 1\n' } }), { preflight: target('Extra.Dep') });
    assert.equal(reached.status, 0, reached.stderr);
    // The same file with no library that reaches it: it stands in the project, but Lake builds no module from it.
    const unreached = specOnly(stage({ files: { 'Extra/Dep.lean': 'def d := 1\n' } }), { preflight: target('Extra.Dep') });
    assert.equal(unreached.status, 2, unreached.stderr);
    assert.equal(unreached.json.code, 'dependencies-not-prebuilt');
  });

  test('knows the modules a project builds from its lakefile: a library takes them from its own source folder, by its globs, its roots or its name, and what they import', async () => {
    const { builtModules } = await library();
    const project = (lakefile, files, lean = false) => {
      const dirMade = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-bc-'));
      madeFolders.push(dirMade);
      const dir = fs.realpathSync(dirMade);
      fs.writeFileSync(path.join(dir, lean ? 'lakefile.lean' : 'lakefile.toml'), lakefile);
      for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); }
      return { dir, files: ['lakefile.toml', ...Object.keys(files)] };
    };
    const tree = { 'x/sub/Foo.lean': 'import Foo.Bar\ndef f := 1\n', 'x/sub/Foo/Bar.lean': 'def b := 1\n', 'x/sub/Unused.lean': 'def u := 1\n', 'Elsewhere.lean': 'def e := 1\n' };
    // Every library has a source folder of its own: the project folder is not one, and a module is named below its folder.
    const own = project('name = "p"\n\n[[lean_lib]]\nname = "L1"\nsrcDir = "x/sub"\nroots = ["Foo"]\n', tree);
    assert.deepEqual([...builtModules(own.dir, own.files)].sort(), ['Foo', 'Foo.Bar'], 'the root, and the module it imports; not a file that nothing reaches');
    // A library with no source folder takes its modules from the project folder.
    const plain = project('name = "p"\n\n[[lean_lib]]\nname = "L1"\nglobs = ["Elsewhere", "x.+"]\n', tree);
    assert.deepEqual([...builtModules(plain.dir, plain.files)].sort(), ['Elsewhere', 'x.sub.Foo', 'x.sub.Foo.Bar', 'x.sub.Unused']);
    // The name of a library is its root when it names no roots or globs.
    const named = project('name = "p"\n\n[[lean_lib]]\nname = "Elsewhere"\n', tree);
    assert.deepEqual([...builtModules(named.dir, named.files)], ['Elsewhere']);
    // No library: the lakefile does not say which modules the project builds.
    const none = project('name = "p"\nsrcDir = "src"\n', tree);
    assert.equal(builtModules(none.dir, none.files), null);
    // A lakefile.lean is not read for libraries.
    const dsl = project('import Lake\nopen Lake DSL\npackage p\n', tree, true);
    assert.equal(builtModules(dsl.dir, dsl.files), null);
  });

  test('asks Lake who owns a module when no library list is readable: a file at the path of the module proves nothing', async () => {
    const { ownership, preflightProblems } = await library();
    const dirMade = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-bc-own-'));
    madeFolders.push(dirMade);
    const dir = fs.realpathSync(dirMade);
    const elsewhereMade = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-bc-own-out-'));
    madeFolders.push(elsewhereMade);
    const elsewhere = fs.realpathSync(elsewhereMade);
    const put = (root, rel) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), 'def x := 1\n'); return path.join(root, rel); };
    fs.writeFileSync(path.join(dir, 'lakefile.lean'), 'import Lake\nopen Lake DSL\npackage p\n');
    fs.writeFileSync(path.join(dir, 'lake-manifest.json'), '{}');
    const own = put(dir, 'Extra/Dep.lean');
    const dependency = put(dir, '.lake/packages/dep/Dep.lean');
    const outside = put(elsewhere, 'Out.lean');
    const nested = put(dir, 'sub/.lake/packages/dep/Dep.lean');
    fs.mkdirSync(path.join(dir, 'Dir.lean'));
    const files = ['lakefile.lean', 'Extra/Dep.lean'];
    const answers = { 'Extra.Dep': own, Dep: dependency, Out: outside, Dir: dir, Text: path.join(dir, 'lake-manifest.json'), Folder: path.join(dir, 'Dir.lean'), Nested: nested, Gone: path.join(dir, 'Gone.lean') };
    const asked = [];
    const owns = ownership({ leanRoot: dir, files, sourceOf: (module) => { asked.push(module); return answers[module] ?? null; } });
    assert.equal(owns('Extra.Dep'), true, 'Lake builds it from a file inside the project');
    assert.equal(owns('Dep'), false, 'its source is in .lake, where the dependencies are');
    assert.equal(owns('Out'), false, 'its source is outside the project');
    assert.equal(owns('Dir'), false, 'a folder is no source');
    assert.equal(owns('Text'), false, 'not a Lean file');
    assert.equal(owns('Folder'), false, 'a folder whose name ends in .lean is no source file');
    assert.equal(owns('Nested'), false, 'a source below a .lake folder that is not the first part of its path is a dependency cache too');
    assert.equal(owns('Gone'), false, 'a source that is not there');
    assert.equal(owns('Unplaced'), false, 'Lake cannot place it');
    assert.equal(ownership({ leanRoot: dir, files, sourceOf: () => null })('Extra.Dep'), false, 'a file stands at the path of the module, and Lake cannot place it: not owned');
    owns('Extra.Dep'); owns('Extra.Dep');
    assert.equal(asked.filter((module) => module === 'Extra.Dep').length, 1, 'Lake is asked once for each module');
    // With the libraries of a lakefile.toml the modules they build decide, and Lake is not asked.
    const tomlMade = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-bc-own-toml-'));
    madeFolders.push(tomlMade);
    const toml = fs.realpathSync(tomlMade);
    fs.writeFileSync(path.join(toml, 'lakefile.toml'), 'name = "p"\n\n[[lean_lib]]\nname = "L"\nglobs = ["Extra.+"]\n');
    put(toml, 'Extra/Dep.lean');
    const byLibrary = ownership({ leanRoot: toml, files: ['lakefile.toml', 'Extra/Dep.lean'], sourceOf: () => { throw new Error('Lake must not be asked'); } });
    assert.equal(byLibrary('Extra.Dep'), true);
    assert.equal(byLibrary('Dep'), false);
    // The preflight excuses only the targets that the project owns.
    const failure = (target) => '✖ [2/4] Building ' + target + '\nerror: target is out-of-date and needs to be rebuilt\nSome required targets logged failures:\n- ' + target + '\nerror: build failed\n';
    const judged = (target, who) => preflightProblems({ text: failure(target), status: 3, leanRoot: dir, declared: new Set(), owns: who });
    assert.deepEqual(judged('Extra.Dep', owns), []);
    assert.ok(judged('Dep', owns).some((problem) => problem.kind === 'preflight-failed'));
    assert.ok(judged('Extra.Dep', undefined).some((problem) => problem.kind === 'preflight-failed'), 'no one to say who owns it: nothing is');
  });

  test('with a lakefile.lean a file at the path of a module proves nothing: the check refuses a target of the preflight that Lake cannot place, and accepts one that it places inside the project', () => {
    const dsl = 'import Lake\nopen Lake DSL\npackage fixture\n';
    const preflight = '✖ [2/4] Building Extra.Dep\nerror: target is out-of-date and needs to be rebuilt\nSome required targets logged failures:\n- Extra.Dep';
    const files = () => ({ files: { 'lakefile.lean': dsl, 'Extra/Dep.lean': 'def d := 1\n' } });
    const unplaced = stage(files());
    write(path.join(unplaced.stub, 'query-fail-for'), 'Extra.Dep\n');
    const refused = specOnly(unplaced, { preflight });
    assert.equal(refused.status, 2, refused.stderr);
    assert.equal(refused.json.code, 'dependencies-not-prebuilt');
    noBuild(unplaced);
    const placed = specOnly(stage(files()), { preflight });
    assert.equal(placed.status, 0, placed.stderr + JSON.stringify(placed.json && placed.json.problems));
  });

  test('reads the summary of the preflight as one ordered block, and an extra, indented or annotated line appended to a valid one fails the whole answer', async () => {
    const { preflightProblems } = await library();
    const head = '✖ [2/4] Building Specs.A\nerror: target is out-of-date and needs to be rebuilt\n';
    const header = 'Some required targets logged failures:\n';
    const valid = head + header + '- Specs.A\nerror: build failed\n';
    const judge = (text) => preflightProblems({ text, status: 3, leanRoot: '/p', declared: new Set(), owns: () => true });
    assert.deepEqual(judge(valid), [], 'the valid summary alone');
    assert.deepEqual(judge(valid + '\n\n'), [], 'blank lines after it');
    assert.deepEqual(judge(head + header + '- Specs.A'), [], 'the answer of a Lake that prints nothing after the list');
    assert.deepEqual(judge(head + header + '- Specs.A\n'), []);
    for (const [name, text] of [
      ['an indented bullet after the last one', head + header + '- Specs.A\n  - Dep\nerror: build failed\n'],
      ['an annotated bullet after the last one', head + header + '- Specs.A\n- Foo (extra)\nerror: build failed\n'],
      ['an extra bullet of a target that was not named', head + header + '- Specs.A\n- Dep\nerror: build failed\n'],
      ['an indented bullet after the whole summary', valid + '  - Dep\n'],
      ['an annotated bullet after the whole summary', valid + '- Foo (extra)\n'],
      ['a bullet after the whole summary', valid + '- Dep\n'],
      ['a line that is neither after the whole summary', valid + 'note: something else\n'],
      ['a line between the bullets and the last line', head + header + '- Specs.A\nnote: something else\nerror: build failed\n'],
      ['a line between the header and the first bullet', head + header + 'note: something else\n- Specs.A\nerror: build failed\n'],
      ['a second header', head + header + '- Specs.A\nerror: build failed\n' + header + '- Specs.A\nerror: build failed\n'],
      ['a second copy of the last line', head + header + '- Specs.A\nerror: build failed\nerror: build failed\n'],
      ['the last line before the header', head + 'error: build failed\n' + header + '- Specs.A\n'],
      ['a bullet before the header', head + '- Specs.A\n' + header + '- Specs.A\nerror: build failed\n'],
      ['a bullet after a list that has no last line', head + header + '- Specs.A\n  - Dep\n'],
      ['a progress line after the summary', valid + '✖ [3/4] Building Specs.B\nerror: target is out-of-date and needs to be rebuilt\n'],
    ]) {
      const problems = judge(text);
      assert.ok(problems.length > 0, name + ': nothing in it is excused');
    }
  });

  test('reads a warning that sits on a line that looks like progress or like an item of the list', () => {
    const missing = '✖ [2/4] Building Specs.A\nerror: target is out-of-date and needs to be rebuilt\n';
    const tail = 'Some required targets logged failures:\n- Specs.A\nerror: build failed\n';
    for (const [name, line] of [
      ['a bullet', '- warning: Proofs/P.lean:3:6: unused variable ' + BACKTICK + 'x' + BACKTICK],
      ['a built line', '⚠ [3/4] Built Proofs.P warning: Proofs/P.lean:3:6: unused variable'],
      ['a building line', '✖ [3/4] Building Specs.B warning: Specs/B.lean:1:1: something'],
      ['an error on a bullet', '- error: Proofs/P.lean:3:6: something'],
    ]) {
      const result = specOnly(stage(), { preflight: missing + line + '\n' + tail });
      assert.equal(result.status, 1, name + result.stderr);
      assert.ok(problemKinds(result).includes('lean-unlocalised') || problemKinds(result).includes('lean-warning') || problemKinds(result).includes('preflight-failed'), name + JSON.stringify(result.json.problems));
    }
  });
});

describe('the build folder of a commit is judged before Lake runs', () => {
  const planted = (fx, entry, target) => {
    write(path.join(fx.base, 'link-text'), target);
    const blob = git(fx.repo, 'hash-object', '-w', path.join(fx.base, 'link-text'));
    git(fx.repo, 'update-index', '--add', '--cacheinfo', '120000,' + blob + ',' + entry);
    git(fx.repo, 'commit', '-q', '-m', 'a link at ' + entry);
    return git(fx.repo, 'rev-parse', 'HEAD');
  };

  test('a commit with no dependencies that holds a link at .lake, or one below it, is refused with nothing built and the place it leads to untouched', () => {
    for (const entry of ['.lake', '.lake/build', '.lake/build/lib']) {
      const fx = fixture({ noDeps: true });
      const outside = path.join(fx.base, 'outside');
      write(path.join(outside, 'keep.txt'), 'x');
      const commit = planted(fx, entry, outside);
      for (const mode of [[], ['--spec-only']]) {
        const result = check(fx, { commit, noBase: mode.length > 0, args: mode });
        assert.equal(result.status, 2, entry + mode + result.stderr);
        assert.equal(result.json.code, 'build-folder-unsafe', entry + mode);
        assert.match(result.json.message, /\.lake/);
        assert.deepEqual(fs.readdirSync(outside), ['keep.txt'], 'nothing was made or removed through the link');
        noBuild(fx);
        assert.equal(fs.readdirSync(fx.work).length, 0);
      }
    }
  });

  test('a spec base whose clean tree holds such a link is refused too, and the folder the link leads to is left alone', () => {
    const fx = fixture({ noDeps: true });
    const outside = path.join(fx.base, 'outside');
    write(path.join(outside, 'keep.txt'), 'x');
    const linked = planted(fx, '.lake', outside);
    git(fx.repo, 'rm', '-q', '--cached', '.lake');
    git(fx.repo, 'commit', '-q', '-m', 'the link is gone');
    const head = git(fx.repo, 'rev-parse', 'HEAD');
    const result = check(fx, { commit: head, args: ['--spec-base', linked] });
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.json.code, 'build-folder-unsafe');
    assert.deepEqual(fs.readdirSync(outside), ['keep.txt']);
    assert.equal(fs.readdirSync(fx.work).length, 0);
  });
});

describe('a work folder that is reached through a link that leads nowhere yet', () => {
  test('a dangling link to a place under the receipt folder, or a dangling receipt folder link, makes the work folder not apart, and nothing is made', () => {
    for (const mode of [[], ['--spec-only']]) {
      const fx = stage();
      const dangling = path.join(fx.base, 'dangling');
      fs.symlinkSync(path.join(fx.receipts, 'inner'), dangling);
      const result = specOnly(fx, { workdir: path.join(dangling, 'work'), args: mode.length > 0 ? mode : [], noBase: mode.length > 0 });
      assert.equal(result.status, 2, mode + result.stderr);
      assert.equal(result.json.code, 'workdir-not-apart', mode + JSON.stringify(result.json));
      assert.equal(fs.existsSync(fx.receipts), false, 'the receipt folder was not made');
      noBuild(fx);

      const fy = stage();
      const there = path.join(fy.base, 'elsewhere', 'receipts');
      const receiptLink = path.join(fy.base, 'receipts-link');
      fs.symlinkSync(there, receiptLink);
      const second = check(fy, { workdir: path.join(there, 'work'), noBase: true, args: ['--spec-only', '--receipt-dir', receiptLink] });
      assert.equal(second.status, 2, second.stderr);
      assert.equal(second.json.code, 'workdir-not-apart');
      assert.equal(fs.existsSync(path.join(fy.base, 'elsewhere')), false, 'nothing was made through the link');
    }
  });

  test('two spellings of one folder are the same folder on a volume that ignores case: an existing receipt folder is known by what it is, a missing one by its name without case', async (t) => {
    const { caseInsensitiveAt } = await library();
    const fx = stage();
    if (!caseInsensitiveAt(fx.base)) return t.skip('this volume tells names that differ in case apart');
    const existing = path.join(fx.base, 'Receipts');
    fs.mkdirSync(existing);
    const result = specOnly(fx, { args: ['--spec-only', '--receipt-dir', existing], workdir: path.join(fx.base, 'receipts', 'work') });
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.json.code, 'workdir-not-apart');
    assert.deepEqual(fs.readdirSync(existing), [], 'nothing was made in it');
    const missing = specOnly(fx, { args: ['--spec-only', '--receipt-dir', path.join(fx.base, 'Later')], workdir: path.join(fx.base, 'LATER', 'work') });
    assert.equal(missing.status, 2, missing.stderr);
    assert.equal(missing.json.code, 'workdir-not-apart');
    assert.equal(fs.existsSync(path.join(fx.base, 'LATER')), false, 'and nothing was made for a folder that is not there');
    noBuild(fx);
  });

  test('caseInsensitiveAt tells whether a volume keeps names apart by what stands inside the directory, and assumes case is ignored when nothing inside can say', async () => {
    const { caseInsensitiveAt } = await library();
    const made = (name) => { const raw = fs.mkdtempSync(path.join(os.tmpdir(), name)); madeFolders.push(raw); return fs.realpathSync(raw); };
    const dir = made('fvs-bc-probe-');
    fs.writeFileSync(path.join(dir, 'Marker.txt'), 'x');
    fs.writeFileSync(path.join(dir, 'marker.txt'), 'y');
    // Two entries stay two where case is kept apart, and become one where it is not.
    assert.equal(caseInsensitiveAt(dir), fs.readdirSync(dir).length === 1);
    // An empty folder, or one whose names have no letters to swap, has nothing to probe with: the answer is the safe one, and
    // the folder is never probed by its own name in its parent (that name is on another volume at a mount point).
    assert.equal(caseInsensitiveAt(made('fvs-bc-probe-empty-')), true);
    const numbers = made('fvs-bc-probe-digits-');
    fs.writeFileSync(path.join(numbers, '123'), 'x');
    assert.equal(caseInsensitiveAt(numbers), true);
    assert.equal(caseInsensitiveAt(path.join(dir, 'missing')), true, 'a folder that cannot be read');
  });

  test('insideFolder: a folder that exists is known by its device and file number, one that does not by its names, and case is folded only where the volume ignores it', async () => {
    const { insideFolder, caseInsensitiveAt } = await library();
    const baseMade = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-bc-case-'));
    madeFolders.push(baseMade);
    const base = fs.realpathSync(baseMade);
    fs.mkdirSync(path.join(base, 'Kept', 'below'), { recursive: true });
    // Missing folder, a work path that spells it differently: inside with a probe that says the volume ignores case, not with one that says it does not.
    assert.equal(insideFolder(path.join(base, 'Missing', 'work'), path.join(base, 'missing'), { insensitive: () => true }), true);
    assert.equal(insideFolder(path.join(base, 'Missing', 'work'), path.join(base, 'missing'), { insensitive: () => false }), false);
    assert.equal(insideFolder(path.join(base, 'missing', 'work'), path.join(base, 'missing'), { insensitive: () => false }), true, 'the same spelling is inside either way');
    assert.equal(insideFolder(path.join(base, 'Other', 'work'), path.join(base, 'missing'), { insensitive: () => true }), false, 'another name is another folder');
    assert.equal(insideFolder(path.join(base, 'Missingness'), path.join(base, 'missing'), { insensitive: () => true }), false, 'a longer name is not below it');
    // Existing folder: a work path under a hard-to-spot second name of it (a link followed already, so only identity tells).
    assert.equal(insideFolder(path.join(base, 'Kept', 'below', 'work'), path.join(base, 'Kept')), true);
    assert.equal(insideFolder(path.join(base, 'Kept'), path.join(base, 'Kept', 'below')), false, 'above is not inside');
    assert.equal(insideFolder(path.join(base, 'Keptish'), path.join(base, 'Kept')), false);
    write(path.join(base, 'Probed', 'Marker.txt'), 'x');
    if (caseInsensitiveAt(base)) {
      assert.equal(insideFolder(path.join(base, 'kept', 'BELOW', 'work'), path.join(base, 'Kept')), true, 'the same existing folder spelled in another case');
      assert.equal(caseInsensitiveAt(path.join(base, 'Probed')), true);
    } else {
      assert.equal(insideFolder(path.join(base, 'kept', 'work'), path.join(base, 'Kept')), false);
      assert.equal(caseInsensitiveAt(path.join(base, 'Probed')), false);
    }
  });

  test('insideFolder: names that are canonically equivalent are one name, whether or not the volume ignores case', async () => {
    const { insideFolder } = await library();
    const baseMade = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-bc-nfc-'));
    madeFolders.push(baseMade);
    const base = fs.realpathSync(baseMade);
    const [composed, decomposed] = ['Caf\u{e9}', 'Cafe\u{301}'];
    assert.notEqual(composed, decomposed);
    for (const insensitive of [() => true, () => false]) {
      assert.equal(insideFolder(path.join(base, composed, 'work'), path.join(base, decomposed), { insensitive }), true, 'a missing folder spelled the other way');
      assert.equal(insideFolder(path.join(base, decomposed), path.join(base, composed), { insensitive }), true);
      assert.equal(insideFolder(path.join(base, 'Cafe', 'work'), path.join(base, composed), { insensitive }), false, 'an accent is part of the name');
    }
    assert.equal(insideFolder(path.join(base, 'cafe\u{301}', 'work'), path.join(base, composed), { insensitive: () => true }), true, 'and without case where the volume ignores it');
    assert.equal(insideFolder(path.join(base, 'cafe\u{301}', 'work'), path.join(base, composed), { insensitive: () => false }), false);
  });

  test('the case probe looks only at a plain file inside the folder, and says yes whenever it cannot tell', async () => {
    const { caseInsensitiveAt } = await library();
    const baseMade = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-bc-probe-'));
    madeFolders.push(baseMade);
    const base = fs.realpathSync(baseMade);
    fs.mkdirSync(path.join(base, 'Empty'));
    assert.equal(caseInsensitiveAt(path.join(base, 'Empty')), true, 'an empty folder: nothing to try, and its own name is not looked up in its parent');
    fs.mkdirSync(path.join(base, 'OnlyFolders', 'Child'), { recursive: true });
    assert.equal(caseInsensitiveAt(path.join(base, 'OnlyFolders')), true, 'a folder inside it could be a mount point of another volume');
    write(path.join(base, 'Digits', '123'), 'x');
    assert.equal(caseInsensitiveAt(path.join(base, 'Digits')), true, 'a name with no letter cannot be swapped');
    assert.equal(caseInsensitiveAt(path.join(base, 'Missing')), true, 'a folder that cannot be read');
    fs.mkdirSync(path.join(base, 'Linked'));
    fs.symlinkSync(path.join(base, 'Digits', '123'), path.join(base, 'Linked', 'Link'));
    assert.equal(caseInsensitiveAt(path.join(base, 'Linked')), true, 'a link is not a plain file');
  });

  test('a missing receipt folder and a work folder that spell the same name two canonically equivalent ways are not apart', () => {
    const fx = stage();
    const result = specOnly(fx, { args: ['--spec-only', '--receipt-dir', path.join(fx.base, 'Cafe\u{301}')], workdir: path.join(fx.base, 'Caf\u{e9}', 'work') });
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.json.code, 'workdir-not-apart');
    assert.equal(fs.existsSync(path.join(fx.base, 'Caf\u{e9}')), false, 'nothing was made');
    noBuild(fx);
  });

  test('links that lead round in a circle are refused rather than guessed at', () => {
    const fx = stage();
    fs.symlinkSync(path.join(fx.base, 'b'), path.join(fx.base, 'a'));
    fs.symlinkSync(path.join(fx.base, 'a'), path.join(fx.base, 'b'));
    const result = specOnly(fx, { workdir: path.join(fx.base, 'a', 'work') });
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.json.code, 'path-links-circle');
    noBuild(fx);
  });
});

describe('a receipt that cannot be read is not the same as no receipt', () => {
  const accepted = () => {
    const fx = fixture();
    assert.equal(check(fx).json.accepted, true);
    return { fx, file: path.join(fx.receipts, fx.commit + '.json') };
  };

  test('a receipt that is not JSON, or is a folder, refuses a preliminary check and is left byte for byte', () => {
    const { fx, file } = accepted();
    write(file, '{ not json');
    const kept = fs.readFileSync(file);
    const result = check(fx, { args: ['--spec-base', fx.commit.slice(0, 12)] });
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.json.code, 'receipt-unreadable');
    assert.deepEqual(fs.readFileSync(file), kept);
    assert.equal(fs.readdirSync(fx.work).length, 0);
    fs.rmSync(file);
    fs.mkdirSync(file);
    assert.equal(check(fx, { args: ['--spec-base', fx.commit.slice(0, 12)] }).json.code, 'receipt-unreadable', 'a folder where the receipt goes');
    assert.equal(fs.readdirSync(fx.work).length, 0);
  });

  test('a receipt that cannot be opened refuses a preliminary check and is left as it was', (t) => {
    if (typeof process.getuid === 'function' && process.getuid() === 0) return t.skip('root can open any file');
    const { fx, file } = accepted();
    const kept = fs.readFileSync(file);
    fs.chmodSync(file, 0o000);
    t.after(() => { try { fs.chmodSync(file, 0o644); } catch { /* the folder is gone */ } });
    const result = check(fx, { args: ['--spec-base', fx.commit.slice(0, 12)] });
    assert.equal(result.status, 2, result.stderr);
    assert.equal(result.json.code, 'receipt-unreadable');
    fs.chmodSync(file, 0o644);
    assert.deepEqual(fs.readFileSync(file), kept);
  });

  test('a link in the place of the receipt (dangling or not), JSON with no boolean accepted, and a receipt folder below a file all refuse a preliminary check and change nothing', () => {
    const preliminary = (fx, receiptDir) => check(fx, { args: ['--spec-base', fx.commit.slice(0, 12), ...(receiptDir ? ['--receipt-dir', receiptDir] : [])] });
    const { fx, file } = accepted();
    const kept = fs.readFileSync(file);
    const moved = path.join(fx.base, 'moved.json');
    fs.renameSync(file, moved);
    fs.symlinkSync(path.join(fx.base, 'nowhere.json'), file);
    assert.equal(preliminary(fx).json.code, 'receipt-unreadable', 'a dangling link');
    assert.equal(fs.readlinkSync(file), path.join(fx.base, 'nowhere.json'), 'the link is as it was');
    fs.rmSync(file);
    fs.symlinkSync(moved, file);
    assert.equal(preliminary(fx).json.code, 'receipt-unreadable', 'a link to a receipt that is there');
    assert.deepEqual(fs.readFileSync(moved), kept);
    fs.rmSync(file);
    for (const text of ['{}\n', '{"accepted":"yes"}\n', '{"accepted":1}\n', 'null\n', '[]\n']) {
      write(file, text);
      assert.equal(preliminary(fx).json.code, 'receipt-unreadable', text);
      assert.equal(fs.readFileSync(file, 'utf8'), text, 'byte for byte');
    }
    write(file, '{"accepted":false}\n');
    assert.equal(preliminary(fx).status, 0, 'a receipt that says accepted: false is replaced');
    // The receipt folder itself sits below a file: lstat says ENOTDIR, which is not "not there".
    const plain = path.join(fx.base, 'plain-file');
    write(plain, 'x');
    const below = preliminary(fx, path.join(plain, 'receipts'));
    assert.equal(below.status, 2, below.stderr);
    assert.equal(below.json.code, 'receipt-unreadable');
    assert.equal(fs.readFileSync(plain, 'utf8'), 'x');
    assert.equal(fs.readdirSync(fx.work).length, 0);
  });

  test('only a receipt that is not there is no receipt: a preliminary check then runs', () => {
    const fx = fixture();
    const result = check(fx, { args: ['--spec-base', fx.commit.slice(0, 12)] });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(Object.hasOwn(result.json, 'receipt') || result.json.accepted !== undefined, 'the check ran and gave a verdict');
  });
});

describe('the full copy of the packages after a clone that failed', () => {
  test('removes what the clone left at the destination before the room is checked, so that is not counted against the room', async () => {
    const { copyPackages } = await library();
    const baseMade = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-bc-copy-'));
    madeFolders.push(baseMade);
    const base = fs.realpathSync(baseMade);
    const source = path.join(base, 'source');
    write(path.join(source, 'dep', 'f.txt'), 'x');
    const within = path.join(base, 'tree');
    fs.mkdirSync(path.join(within, 'proj'), { recursive: true });
    const work = path.join(base, 'work');
    fs.mkdirSync(work);
    const destination = path.join(within, 'proj', '.lake', 'packages');
    const GIB = 1024 ** 3;
    const calls = [];
    // The clone fails after it has made part of the copy; the room that is free is small while that part is there.
    const run = (file, args) => {
      calls.push(args.join(' '));
      fs.mkdirSync(args.at(-1), { recursive: true });
      if (args.includes('--reflink=always')) { write(path.join(args.at(-1), 'partial', 'x'), 'x'); return { status: 1, stderr: 'cannot clone' }; }
      return { status: 0, stderr: '' };
    };
    const statfs = () => ({ bsize: 4096, bavail: (fs.existsSync(path.join(destination, 'partial')) ? 5 * GIB : 25 * GIB) / 4096 });
    assert.equal(copyPackages(source, destination, { within, work, copies: 2, platform: 'linux', shares: () => true, measure: () => 10 * GIB, statfs, run }), 'full');
    assert.equal(calls.length, 2, 'the clone and then the copy');
    assert.equal(fs.existsSync(path.join(destination, 'partial')), false);
  });
});

describe('confirmStubs', () => {
  const theorem = { name: 'foo', qualified: 'foo', line: 1, column: 16, line0: 0, col16: 16 };
  const stage = () => ({ pairs: [{ recallRel: 'Specs/A.lean', recall: { raw: 'foo', line0: 2, col16: 7 }, theoremRel: 'Proofs/P.lean', theorem }], claims: [{ theorem, rel: 'Proofs/P.lean', line: 2 }],
    stubs: new Map([['Proofs/P.lean:1:16', { name: 'foo', file: 'Proofs/P.lean', line: 1, column: 16 }]]), stubTheorems: new Map([['Proofs/P.lean:1:16', { theorem, rel: 'Proofs/P.lean' }]]) });
  const ROOT = '/proj';
  const sourceOf = (module) => `${ROOT}/${module.split('.').join('/')}.lean`;
  const ileans = ({ definitionModule = 'Proofs.P', use = { m: 'Proofs.P', n: 'foo', line: 2, col: 7 }, extra = [] } = {}) => ({
    modules: new Map([['Specs.A', { uses: [use] }], ['Proofs.P', { uses: [] }], ['Proofs.Q', { uses: [] }]]),
    definitions: new Map([['foo', [{ module: definitionModule, m: definitionModule, line: 0, col: 16 }, ...extra]]]), unreadable: [] });

  test('confirms the theorem when the recall resolves to the constant declared at its name in the module of its file', async () => {
    const { confirmStubs } = await library();
    const result = confirmStubs({ stage: stage(), ileans: ileans(), leanRoot: ROOT, sourceOf });
    assert.deepEqual(result.problems, []);
    assert.deepEqual([...result.stubs.keys()], ['Proofs/P.lean:1:16']);
  });

  test('does not confirm a constant of the same name and position that is declared in another module', async () => {
    const { confirmStubs } = await library();
    const result = confirmStubs({ stage: stage(), ileans: ileans({ definitionModule: 'Proofs.Q', use: { m: 'Proofs.Q', n: 'foo', line: 2, col: 7 } }), leanRoot: ROOT, sourceOf });
    assert.deepEqual([...result.stubs.keys()], []);
    assert.deepEqual(result.problems.map((problem) => problem.kind), ['recall-not-confirmed']);
    // An ilean of the older shape names no module for a use: the declaration alone must be in the module of the theorem's file.
    const older = confirmStubs({ stage: stage(), ileans: ileans({ definitionModule: 'Proofs.Q', use: { m: null, n: 'foo', line: 2, col: 7 } }), leanRoot: ROOT, sourceOf });
    assert.deepEqual([...older.stubs.keys()], []);
  });

  test('does not confirm a constant declared twice, a use at another position, or a recall in a module with no ilean', async () => {
    const { confirmStubs } = await library();
    assert.deepEqual([...confirmStubs({ stage: stage(), ileans: ileans({ extra: [{ module: 'Proofs.P', m: 'Proofs.P', line: 5, col: 0 }] }), leanRoot: ROOT, sourceOf }).stubs.keys()], [], 'declared twice in the module');
    assert.deepEqual([...confirmStubs({ stage: stage(), ileans: ileans({ extra: [{ module: 'Proofs.Q', m: 'Proofs.Q', line: 0, col: 16 }] }), leanRoot: ROOT, sourceOf }).stubs.keys()], ['Proofs/P.lean:1:16'], 'a constant of the same name in another module is another constant');
    assert.deepEqual([...confirmStubs({ stage: stage(), ileans: ileans({ use: { m: 'Proofs.P', n: 'foo', line: 3, col: 7 } }), leanRoot: ROOT, sourceOf }).stubs.keys()], []);
    // A use that names no module (an older ilean) says nothing about which module's constant it is: the name must be declared in only one module.
    const unnamed = { m: null, n: 'foo', line: 2, col: 7 };
    assert.deepEqual([...confirmStubs({ stage: stage(), ileans: ileans({ use: unnamed }), leanRoot: ROOT, sourceOf }).stubs.keys()], ['Proofs/P.lean:1:16'], 'declared in one module only');
    assert.deepEqual([...confirmStubs({ stage: stage(), ileans: ileans({ use: unnamed, extra: [{ module: 'Proofs.Q', m: 'Proofs.Q', line: 0, col: 16 }] }), leanRoot: ROOT, sourceOf }).stubs.keys()], [], 'also declared in another module at the same position');
    const missing = ileans();
    missing.modules.delete('Specs.A');
    const result = confirmStubs({ stage: stage(), ileans: missing, leanRoot: ROOT, sourceOf });
    assert.deepEqual([...result.stubs.keys()], []);
    assert.ok(result.problems.some((problem) => problem.kind === 'recall-unresolved'));
  });

  test('binds a file to the module Lake builds from it, not to the longest module that its path ends with, and fails closed when that cannot be told', async () => {
    const { confirmStubs } = await library();
    // x/sub/Foo.lean is the module Foo (source folder x/sub); y/sub/Foo.lean is the module sub.Foo (source folder y).
    const th = { name: 'foo', qualified: 'foo', line: 1, column: 16, line0: 0, col16: 16 };
    const shaped = (theoremRel) => ({ pairs: [{ recallRel: 'Specs/A.lean', recall: { raw: 'foo', line0: 2, col16: 7 }, theoremRel, theorem: th }], claims: [{ theorem: th, rel: theoremRel, line: 2 }],
      stubs: new Map([[theoremRel + ':1:16', { name: 'foo', file: theoremRel, line: 1, column: 16 }]]), stubTheorems: new Map([[theoremRel + ':1:16', { theorem: th, rel: theoremRel }]]) });
    const lean = (declaredIn) => ({ modules: new Map([['Specs.A', { uses: [{ m: declaredIn, n: 'foo', line: 2, col: 7 }] }], ['Foo', { uses: [] }], ['sub.Foo', { uses: [] }]]),
      definitions: new Map([['foo', [{ module: declaredIn, m: declaredIn, line: 0, col: 16 }]]]), unreadable: [] });
    const roots = (module) => ({ Foo: ROOT + '/x/sub/Foo.lean', 'sub.Foo': ROOT + '/y/sub/Foo.lean', 'Specs.A': ROOT + '/Specs/A.lean' })[module] ?? null;
    // The theorem is in y/sub/Foo.lean, which is sub.Foo: confirmed.
    assert.deepEqual([...confirmStubs({ stage: shaped('y/sub/Foo.lean'), ileans: lean('sub.Foo'), leanRoot: ROOT, sourceOf: roots }).stubs.keys()], ['y/sub/Foo.lean:1:16']);
    // The theorem is in x/sub/Foo.lean, which is Foo, while the recall resolves to the constant of sub.Foo at the same place:
    // the longest suffix of the path of x/sub/Foo.lean is sub.Foo, and binding to it would confirm the wrong file.
    const wrong = confirmStubs({ stage: shaped('x/sub/Foo.lean'), ileans: lean('sub.Foo'), leanRoot: ROOT, sourceOf: roots });
    assert.deepEqual([...wrong.stubs.keys()], []);
    assert.deepEqual(wrong.problems.map((problem) => problem.kind), ['recall-not-confirmed']);
    assert.deepEqual([...confirmStubs({ stage: shaped('x/sub/Foo.lean'), ileans: lean('Foo'), leanRoot: ROOT, sourceOf: roots }).stubs.keys()], ['x/sub/Foo.lean:1:16']);
    // Ambiguous (two modules built from the file), missing (Lake gives no file, or another one) and no lookup at all: no stub.
    const both = (module) => (module === 'Foo' || module === 'sub.Foo' ? ROOT + '/y/sub/Foo.lean' : roots(module));
    assert.deepEqual([...confirmStubs({ stage: shaped('y/sub/Foo.lean'), ileans: lean('sub.Foo'), leanRoot: ROOT, sourceOf: both }).stubs.keys()], [], 'two modules from one file');
    assert.deepEqual([...confirmStubs({ stage: shaped('y/sub/Foo.lean'), ileans: lean('sub.Foo'), leanRoot: ROOT, sourceOf: (module) => (module === 'sub.Foo' ? null : roots(module)) }).stubs.keys()], [], 'Lake gives no file');
    assert.deepEqual([...confirmStubs({ stage: shaped('y/sub/Foo.lean'), ileans: lean('sub.Foo'), leanRoot: ROOT }).stubs.keys()], [], 'no lookup');
    // One candidate is placed and matches this very file, the other cannot be placed: the answer is not the one that matched.
    const half = (failing) => (module) => (module === failing ? null : roots(module));
    assert.deepEqual([...confirmStubs({ stage: shaped('y/sub/Foo.lean'), ileans: lean('sub.Foo'), leanRoot: ROOT, sourceOf: half('Foo') }).stubs.keys()], [], 'the other candidate (Foo) cannot be placed');
    assert.deepEqual([...confirmStubs({ stage: shaped('x/sub/Foo.lean'), ileans: lean('Foo'), leanRoot: ROOT, sourceOf: half('sub.Foo') }).stubs.keys()], [], 'the same from the other side');
    assert.deepEqual([...confirmStubs({ stage: shaped('y/sub/Foo.lean'), ileans: lean('sub.Foo'), leanRoot: ROOT, sourceOf: half('Specs.A') }).stubs.keys()], [], 'the recall file cannot be placed');
  });
});

describe('the folders that lead to where Lake writes are real folders', () => {
  const tree = (files, links = {}) => {
    const baseMade = fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-bc-chain-'));
    madeFolders.push(baseMade);
    const base = fs.realpathSync(baseMade);
    const clean = path.join(base, 'tree');
    for (const [name, text] of Object.entries(files)) write(path.join(clean, name), text);
    for (const [name, target] of Object.entries(links)) { fs.mkdirSync(path.dirname(path.join(clean, name)), { recursive: true }); fs.symlinkSync(target, path.join(clean, name)); }
    return { base, clean };
  };
  const manifest = (...packages) => JSON.stringify({ version: '1.1.0', packages, name: 'p' });
  const pathPackage = (name, dir) => ({ type: 'path', name, dir, inherited: false });
  const refusal = (action) => { try { action(); } catch (error) { return error; } return null; };

  test('the project folder and a path package are judged name by name, a link inside the copy as much as one that leaves it, and ".." after a link is not the folder above the link', async () => {
    const { refuseUnsafeBuildFolders } = await library();
    const plain = tree({ 'lakefile.toml': '', 'lake-manifest.json': manifest(pathPackage('pk', 'pkgs/pk')), 'pkgs/pk/lakefile.toml': '', 'pkgs/pk/lake-manifest.json': manifest() });
    assert.equal(refusal(() => refuseUnsafeBuildFolders(plain.clean, plain.clean)), null, 'real folders pass');
    const sub = tree({ 'real/lakefile.toml': '', 'real/lake-manifest.json': manifest() }, { formal: 'real' });
    assert.equal(refusal(() => refuseUnsafeBuildFolders(sub.clean, path.join(sub.clean, 'formal')))?.code, 'build-folder-unsafe', 'the project folder is a link to a folder inside the copy');
    const out = tree({ 'lakefile.toml': '', 'lake-manifest.json': manifest(pathPackage('pk', 'link/pk')), 'real/pk/lakefile.toml': '' }, { link: 'real' });
    const error = refusal(() => refuseUnsafeBuildFolders(out.clean, out.clean));
    assert.equal(error?.code, 'build-folder-unsafe');
    assert.match(error.message, /link, among the folders that lead to the path package pk/);
    const leaving = tree({ 'lakefile.toml': '', 'lake-manifest.json': manifest(pathPackage('pk', 'pkgs/pk')) }, { pkgs: path.join(os.tmpdir(), 'somewhere-else') });
    assert.equal(refusal(() => refuseUnsafeBuildFolders(leaving.clean, leaving.clean))?.code, 'build-folder-unsafe', 'a link that leaves the copy');
    const dotdot = tree({ 'lakefile.toml': '', 'lake-manifest.json': manifest(pathPackage('pk', 'link/../pk')), 'real/x': '', 'pk/lakefile.toml': '' }, { link: 'real' });
    assert.equal(refusal(() => refuseUnsafeBuildFolders(dotdot.clean, dotdot.clean))?.code, 'build-folder-unsafe', 'read as pk by the text, and as real/../pk by the filesystem');
    const nested = tree({ 'lakefile.toml': '', 'lake-manifest.json': manifest(pathPackage('a', 'a')), 'a/lakefile.toml': '', 'a/lake-manifest.json': manifest(pathPackage('b', 'sub/b')), 'real/b/lakefile.toml': '' }, { 'a/sub': '../real' });
    assert.equal(refusal(() => refuseUnsafeBuildFolders(nested.clean, nested.clean))?.code, 'build-folder-unsafe', 'a path package of a path package');
    const absent = tree({ 'lakefile.toml': '', 'lake-manifest.json': manifest(pathPackage('gone', 'not/there')) });
    assert.equal(refusal(() => refuseUnsafeBuildFolders(absent.clean, absent.clean)), null, 'a folder that is not there is for the package check to refuse');
  });

  test('every path package that can be reached is visited however deep the chain, and one that stands outside the copy is refused', async () => {
    const { refuseUnsafeBuildFolders } = await library();
    const chain = (depth, last) => {
      const files = { 'lakefile.toml': '', 'lake-manifest.json': manifest(pathPackage('n1', 'n1')) };
      let folder = 'n1';
      for (let level = 1; level < depth; level += 1) {
        files[folder + '/lakefile.toml'] = '';
        files[folder + '/lake-manifest.json'] = manifest(pathPackage('n' + (level + 1), 'n' + (level + 1)));
        folder += '/n' + (level + 1);
      }
      files[folder + '/lakefile.toml'] = '';
      files[folder + '/lake-manifest.json'] = manifest(...last.packages);
      return { files, links: Object.fromEntries(Object.entries(last.links ?? {}).map(([name, target]) => [folder + '/' + name, target])) };
    };
    const plain = chain(12, { packages: [] });
    const fine = tree(plain.files, plain.links);
    assert.equal(refusal(() => refuseUnsafeBuildFolders(fine.clean, fine.clean)), null, 'a chain of twelve real folders');
    const deep = chain(12, { packages: [pathPackage('x', 'bad/pk')], links: { bad: '../../../..' } });
    const linked = tree(deep.files, deep.links);
    assert.equal(refusal(() => refuseUnsafeBuildFolders(linked.clean, linked.clean))?.code, 'build-folder-unsafe', 'a link below the twelfth path package is found');
    for (const [name, dir] of [['a folder that is there', '../../outside'], ['a folder that is not there', '../../nowhere/at/all'], ['an absolute path', null]]) {
      const outside = tree({ 'lakefile.toml': '', 'lake-manifest.json': manifest(pathPackage('a', 'a')), 'a/lake-manifest.json': '', 'a/lakefile.toml': '' });
      write(path.join(outside.base, 'outside', 'keep'), 'x');
      const target = dir ?? path.join(outside.base, 'outside');
      write(path.join(outside.clean, 'a', 'lake-manifest.json'), manifest(pathPackage('b', target)));
      const error = refusal(() => refuseUnsafeBuildFolders(outside.clean, outside.clean));
      assert.equal(error?.code, 'build-folder-unsafe', name);
      assert.match(error.message, /outside the copy of the commit/);
    }
    // The project's own manifest keeps its own refusal from the package check.
    const own = tree({ 'lakefile.toml': '', 'lake-manifest.json': manifest(pathPackage('a', '../../outside')) });
    assert.equal(refusal(() => refuseUnsafeBuildFolders(own.clean, own.clean)), null);
  });

  const committedLink = (fx, entry, target) => {
    write(path.join(fx.base, 'link-text'), target);
    const blob = git(fx.repo, 'hash-object', '-w', path.join(fx.base, 'link-text'));
    git(fx.repo, 'update-index', '--add', '--cacheinfo', '120000,' + blob + ',' + entry);
  };

  test('a commit whose path package sits below a link is refused before Lake runs, in the spec-only check, and the proof check does not accept it', () => {
    const fx = fixture({ noDeps: true, manifestExtra: [pathPackage('pk', 'link/pk')], files: { 'real/pk/lakefile.toml': 'name = "pk"\n', 'real/pk/lake-manifest.json': manifest() } });
    committedLink(fx, 'link', 'real');
    git(fx.repo, 'commit', '-q', '-m', 'a link above a path package');
    const commit = git(fx.repo, 'rev-parse', 'HEAD');
    const spec = check(fx, { commit, noBase: true, args: ['--spec-only'] });
    assert.equal(spec.status, 2, spec.stderr);
    assert.equal(spec.json.code, 'build-folder-unsafe');
    noBuild(fx);
    const proof = check(fx, { commit });
    assert.notEqual(proof.json.accepted, true);
    noBuild(fx);
    assert.equal(fs.readdirSync(fx.work).length, 0);
  });

  test('a spec base whose path package sits below a link, with a head that names the package another way, is failed on the text before anything is built', () => {
    const fx = fixture({ noDeps: true, manifestExtra: [pathPackage('pk', 'link/pk')], files: { 'real/pk/lakefile.toml': 'name = "pk"\n', 'real/pk/lake-manifest.json': manifest() } });
    committedLink(fx, 'link', 'real');
    git(fx.repo, 'commit', '-q', '-m', 'a link above a path package');
    const base = git(fx.repo, 'rev-parse', 'HEAD');
    git(fx.repo, 'rm', '-q', '--cached', 'link');
    write(path.join(fx.lean, 'lake-manifest.json'), JSON.stringify({ version: '1.1.0', packages: [pathPackage('pk', 'real/pk')] }));
    git(fx.repo, 'add', 'lake-manifest.json');
    git(fx.repo, 'commit', '-q', '-m', 'the path package is named by its real folder');
    const head = git(fx.repo, 'rev-parse', 'HEAD');
    const result = check(fx, { commit: head, args: ['--spec-base', base] });
    // As it comes out: the manifest is a frozen file, so a head that names the path package another way is failed on the text
    // of the commit, before the spec base is built. A head that names it the same way must hold the link too, and is refused
    // on its own side first, and a head with the manifest unchanged but no link is failed as a changed path package. So the
    // spec base copy of the check cannot be reached with a link that the head does not share; it is a second line, and it is
    // the same function.
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.json.accepted, false);
    assert.deepEqual(result.json.integrity.problems.map((problem) => problem.kind), ['frozen-file-changed']);
    assert.equal(fs.existsSync(path.join(fx.stub, 'build-cwd')), false, 'nothing was built');
    assert.equal(fs.existsSync(path.join(fx.stub, 'base-build-cwd')), false);
  });

  test('a project folder that is a link in the commit is refused before Lake runs, with no packages to copy', () => {
    const fx = fixture({ noDeps: true, sub: 'formal' });
    const files = git(fx.repo, 'ls-files', '-s', 'formal').split('\n').map((line) => /^(\d+) ([0-9a-f]+) \d\t(.*)$/.exec(line));
    git(fx.repo, 'rm', '-r', '-q', '--cached', 'formal');
    for (const [, mode, blob, name] of files) git(fx.repo, 'update-index', '--add', '--cacheinfo', mode + ',' + blob + ',real/' + name.slice('formal/'.length));
    committedLink(fx, 'formal', 'real');
    git(fx.repo, 'commit', '-q', '-m', 'the project folder is a link');
    const commit = git(fx.repo, 'rev-parse', 'HEAD');
    for (const mode of [[], ['--spec-only']]) {
      const result = check(fx, { commit, root: path.join(fx.repo, 'formal'), noBase: mode.length > 0, args: mode });
      assert.notEqual(result.json.accepted, true, mode + result.stderr);
      if (mode.length > 0) assert.equal(result.json.code, 'build-folder-unsafe', result.stderr);
      noBuild(fx);
    }
  });

});
