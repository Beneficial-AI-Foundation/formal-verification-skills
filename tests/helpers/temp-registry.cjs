'use strict';
// Removes the temporary folders a test file made, and only those. Wrap each mkdtempSync result in
// track(...) on the line after it returns, and register cleanup once per file: `after(cleanup)`.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const made = [];

function track(directory) {
  made.push(directory);
  return directory;
}

function cleanup() {
  for (const directory of made.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
}

// A working folder for a test that can keep its evidence: inside FVS_TEST_EVIDENCE_ROOT when that is set,
// and then left in place and written, by its real path, to the file named by FVS_TEST_RETAINED_MANIFEST
// (set by scripts/run-tests.cjs, which lets through exactly the folders listed there); otherwise a
// tracked folder in the temporary directory.
function evidenceDirectory(prefix) {
  const evidence = process.env.FVS_TEST_EVIDENCE_ROOT;
  if (!evidence) return track(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const directory = fs.mkdtempSync(path.join(evidence, prefix));
  const manifest = process.env.FVS_TEST_RETAINED_MANIFEST;
  if (manifest) fs.appendFileSync(manifest, `${fs.realpathSync(directory)}\n`);
  return directory;
}

module.exports = { track, cleanup, evidenceDirectory };
