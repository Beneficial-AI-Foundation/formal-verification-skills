#!/usr/bin/env node
'use strict';

const { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } = require('fs');
const os = require('os');
const { isAbsolute, join, relative, resolve, sep } = require('path');
const { execFileSync } = require('child_process');

const testsDir = join(__dirname, '..', 'tests');
// Test files named on the command line run instead of the whole suite.
const files = process.argv.length > 2
  ? process.argv.slice(2).map(f => resolve(f))
  : readdirSync(testsDir)
    .filter(f => f.endsWith('.test.cjs'))
    .sort()
    .map(f => join(testsDir, f));

if (files.length === 0) {
  console.error('No test files found in tests/');
  process.exit(1);
}

// Tests remove their own fvs-* folders from the temporary directory. A run that leaves a new one
// behind fails. Only folders kept on purpose are let through:
//  - the working evidence of the real-Lean tests, when their switch is set;
//  - the folder holding FVS_TEST_EVIDENCE_ROOT, when that is a folder of the temporary directory;
//  - the exact folders that evidence-keeping tests list in the file named by FVS_TEST_RETAINED_MANIFEST,
//    which this runner creates for the run. This is how evidence is let through when FVS_TEST_EVIDENCE_ROOT
//    is the temporary directory itself; a folder no test listed is a leak whatever its name.
// A second test run that shares this temporary directory at the same time can be blamed for its folders.
// The temporary directory is often reached through a link (macOS /var, /tmp), so compare real paths.
const real = (target) => { try { return realpathSync(target); } catch { return resolve(target); } };
const tmp = os.tmpdir();
const keptWhenSet = [
  ['FVS_REAL_CHECKER', 'fvs-checker-real-'],
  ['FVS_CHECKER_MUTATIONS', 'fvs-checker-mutation-'],
];

const fvsEntries = () => new Set(readdirSync(tmp).filter(name => name.startsWith('fvs-')));

function keptOnPurpose(name, listed) {
  if (keptWhenSet.some(([variable, prefix]) => process.env[variable] === '1' && name.startsWith(prefix))) return true;
  if (listed.has(join(real(tmp), name))) return true;
  const evidence = process.env.FVS_TEST_EVIDENCE_ROOT;
  if (!evidence) return false;
  const inside = relative(real(tmp), real(evidence));
  return inside !== '' && !inside.startsWith('..') && !isAbsolute(inside) && inside.split(sep)[0] === name;
}

const before = fvsEntries();
const manifestDirectory = mkdtempSync(join(tmp, 'run-tests-'));
let status = 0;
let leftovers = [];
try {
  const manifest = join(manifestDirectory, 'retained.txt');
  writeFileSync(manifest, '');
  try {
    execFileSync(process.execPath, ['--test', ...files], { stdio: 'inherit', env: { ...process.env, FVS_TEST_RETAINED_MANIFEST: manifest } });
  } catch {
    status = 1;
  }
  const listed = new Set(readFileSync(manifest, 'utf8').split('\n').filter(Boolean).map(real));
  leftovers = [...fvsEntries()].filter(name => !before.has(name) && !keptOnPurpose(name, listed)).sort();
} finally {
  rmSync(manifestDirectory, { recursive: true, force: true });
}
if (leftovers.length > 0) {
  console.error(`Tests left ${leftovers.length} temporary folder(s) in ${tmp}:`);
  for (const name of leftovers) console.error(`  ${name}`);
  status = 1;
}
process.exit(status);
