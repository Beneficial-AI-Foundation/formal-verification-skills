#!/usr/bin/env node
// Build check: build one commit of a Lean project in a fresh clean copy and report
// what the build proves.
//
//   node fvs-build-check.mjs --project-root R --commit SHA [--spec-base SHA] [--allow-axioms FILE]
//        [--packages DIR] [--receipt-dir DIR] [--workdir DIR] [--keep] [--timeout SECONDS]
//   node fvs-build-check.mjs --project-root R --commit SHA --spec-only [--freeze-base SHA --findings-ledger FILE]
//        [--packages DIR] [--workdir DIR] [--keep] [--timeout SECONDS]
//
// The copy holds exactly the tracked files of the commit, never the author's working
// tree, and the project's own .lake/build is never copied, so every project module is
// rebuilt and every warning fires again. Only the prebuilt dependency packages are
// reused, cloned copy-on-write where the filesystem allows. They are checked first: a
// dependency that Lake would rebuild (a Mathlib built for another revision, a missing
// package) stops the check before any build starts.
//
// Before any build, two guards run on the commit's files. The spec guard compares the commit with the
// merged spec (the commit given with --spec-base, else the spec merge commit the run state records): every
// recalled statement must be the same text, the lakefile, the manifest, Specs/Defs, Trusted and
// every extraction folder (any folder named Extraction..., and each publish folder or published file
// the run state records for a multi-crate extraction) must be unchanged apart from comments,
// docstrings and axiom guards, nothing may add `sorry`, `admit`, `native_decide`, `bv_decide` (judged
// by the declaration each sits in) or an axiom outside Trusted/ (judged by its name and type, so
// swapping one for another counts), a lakefile may not appear below the project root, and a new Trusted file
// is allowed only for axioms tied to an externals record the owner accepted. Strings and layout are
// compared exactly; only comments, docstrings, guards and the layout of a recalled statement are free. No Lean file or
// lakefile of the commit may name debug.skipKernelTC or addDeclWithoutChecking, whatever the merged spec had. A path
// package inside the repository (a Lake dependency that is a folder of the commit) must be the merged spec's own, file for
// file (the same git tree id), because the Lean-level comparison reads only the project's own modules. The glob guard refuses a spec,
// proof or extraction file that no lean_lib glob of a default target reaches, because Lake would
// never compile it; the lakefile, the manifest and lean-toolchain are frozen. A commit that fails a
// guard gets a failed receipt and no build runs.
//
// After the build, two more conditions must hold. Every spec, proof and extraction file must be one Lake
// compiled from that very file in this build, whether or not the file holds a recall: Lake itself is asked
// (`lake build --no-build FILE` exits 0 only when the module Lake maps FILE to is up to date from that source),
// so a file no library maps, or one whose module name another file holds, is not counted by a .olean of
// the same name. And a small Lean program must find
// that what each recalled statement rests on is what it rested on in the merged spec: it serialises the
// elaborated type of the statement and of every project definition, instance and abbreviation it
// reaches (values included, proofs not), on the head and on a fresh build of the merged spec, and the
// two must agree constant by constant. Text alone cannot say that: a notation, a macro, an instance or a
// helper in a file that is not frozen can change what unchanged text elaborates to. The axioms a
// statement rests on come from Lean, not from the guard text: Lean's three standard axioms, a project
// axiom of the merged spec that has not changed, and a new axiom only in a Trusted module that asserts
// exactly the one frozen proposition of the merged spec whose docstring cites the axiom's accepted
// externals record (a record is cited by one axiom only); a sorry axiom is refused. A native_decide or
// bv_decide axiom is refused when it is new since the merged spec or when a statement rests on one it did
// not rest on there; one a statement already rested on at the merged spec stays, and the receipt flags it.
// That rule is the same with an allowed-axioms list and without one: the list neither needs to name such an
// axiom nor can excuse a new one. If the program cannot run, or the merged spec does not build, the commit is not accepted.
// The receipt keeps the comparison under integrity.semantic.
//
// With --allow-axioms FILE (a list the engine writes from its own records, JSON with schema
// fvs/auto-allowed-axioms, version 1 one flat list or version 2 one list for each crate with its spec
// files) a statement passes only if every axiom Lean says it rests on is one of Lean's three standard
// axioms or is named exactly, fully qualified, in its list (its crate's list in version 2; a statement in a
// spec file that no crate lists is refused). The names come from the Lean program below, not from the
// guard text, so a name that differs from a listed one only in a leading namespace is another name. With a
// list, an axiom whose type is a proposition must be a hand-written Trusted axiom. The receipt records the
// file's sha256 as allowAxioms. Without the flag no statement is held to a list.
//
// The clean copy is made in --workdir, else in $FVS_WORKDIR, else in the system temporary folder. The folder is
// made when it is missing, and must not be inside the checkout, a packages folder (the one given and the
// project's own, wherever a link leads) or the receipt folder, in every mode. The
// one-build-at-a-time lock stays in the system temporary folder whatever the work folder is. The packages are
// copied, never linked (Lake writes below them), for the commit and for the spec base alike: the folders above the
// destination must be real folders before anything is made there, and a link in a copy must not lead out of it.
// Wherever a full copy can happen (everywhere but where a file clone was shown to work, which only Linux can
// show, and again before a full copy that follows a clone that failed), the free space of the work folder must
// cover the full copies (one, or two with a spec base) and 2 GiB more, or the check stops before it copies
// anything and says which folder to change.
//
// A spec base other than the spec merge commit the run state records (any --spec-base, when it records none) is
// for a preliminary look. The receipt it makes is never read as an acceptance by the engine, which holds a receipt
// to the recorded merge, and the check will not replace an accepting receipt of the commit with one: give it
// another --receipt-dir.
//
// With --spec-only the script judges one spec-stage commit on its own: it writes no receipt and no build log, takes no
// --spec-base, prints one JSON object (not shaped like a receipt) and exits 0 only when the commit passes. The clean
// copy is built without --wfail and must exit 0. Standard output and standard error are read together, and every
// warning or error line fails the check, localized or not, except Lean's `declaration uses 'sorry'` at the name of a
// theorem that a `recall` in a Specs file restates, by the full name Lean resolves the recall to, and whose statement
// (up to its first `:=`, and none that has a `let` or `have` before it) holds no `sorry`. A `sorry` anywhere else
// (in a `def`, an instance, a statement, Specs/Defs, Trusted, Extraction or a lakefile), `admit`, `native_decide`,
// `bv_decide` and `warn.sorry` fail it, and so does a Specs, Trusted or proof file that Lake does not build from that
// very file. With --freeze-base and --findings-ledger, given together, it also holds the commit to the declaration
// freeze: byte for byte, only the declarations that a ruled finding of the ledger names may differ from that base (see
// "the declaration freeze gate" below). That needs no build, and a commit that breaks it is not built.
//
// The build is `lake build --wfail`: every warning, so every `sorry`, fails it. Each
// spec file restates its statements with `recall` and pins what they rest on with
// `#guard_msgs ... in #print axioms NAME`; the build enforces those guards, and this
// script refuses a pass that rests on guards it cannot read or that say nothing.
//
// A verdict, accepted or not, is written as a receipt bound to the commit and its tree. Accepted
// means the statements were compared with a merged spec; a build with no spec base is labelled
// "built, integrity not checked" and is not an acceptance. A check that holds the lock and has made its work folder
// replaces any earlier receipt for the commit at once with a non-accepting one, and a refusal or a crash after that
// leaves a non-accepting receipt, so an old acceptance never stands in for a check that did not
// finish. A caller refused the lock changes nothing. The receipt lists the externals records the
// acceptance relied on, each with a digest, so a later change to one of them shows.
// Output: stdout holds one JSON object and nothing else; the report for people goes to stderr.
// Exit status 0 accepted, 1 not accepted (failed, or built without a spec base), 2 refused.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const LABEL_ACCEPTED = 'accepted (build check)';
// A commit that built but was not compared with a merged spec: nothing says its statements are the
// approved ones, so it is not an acceptance and the exit status is not 0.
export const LABEL_UNCHECKED = 'built, integrity not checked';
export const labelFailed = (reason) => `build check failed: ${reason}`;
// The version of the receipt. Version 2 is the first whose acceptance carries the Lean-level comparison of
// the statements with the merged spec (integrity.semantic); the engine counts only an acceptance of this version.
export const RECEIPT_SCHEMA = 2;
const STANDARD_AXIOMS = ['propext', 'Classical.choice', 'Quot.sound'];
// What native_decide and bv_decide add to #print axioms: a generated axiom named after the
// theorem on Lean 4.35, Lean.ofReduceBool on older toolchains.
const NATIVE_AXIOM = /\._native\.(native_decide|bv_decide)\.ax_|^Lean\.(ofReduceBool|trustCompiler)$/;
const SHA_ARGUMENT = /^[0-9a-f]{7,64}$/i;
const FAILED_TARGETS = /^Some required targets logged failures:\s*$/m;
const LOG_MESSAGE = /^(error|warning|info): (.+?):(\d+):(\d+): (.*)$/;

export class Refusal extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const refuse = (code, message) => { throw new Refusal(code, message); };
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

// Every git call reads the objects that the ids name. A replacement (refs/replace) would let one step see another commit than
// the next one.
function gitEnvironment(extra = {}) {
  const env = { ...process.env };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY']) delete env[name];
  return { ...env, GIT_NO_REPLACE_OBJECTS: '1', ...extra };
}

function git(cwd, args, extra = {}) {
  const run = spawnSync('git', ['--no-optional-locks', '-C', cwd, ...args], { encoding: 'utf8', env: gitEnvironment(extra), maxBuffer: 64 * 1024 * 1024 });
  return run.status === 0 ? run.stdout.trim() : null;
}

// ---- reading Lean source -------------------------------------------------------------------

// What Lean 4.35 reads as part of an identifier (Init/Meta/Defs.lean): isIdFirst is an ASCII letter, _ or a letter-like
// character, isIdRest adds ASCII digits, ' ! ? and the subscript characters. The ranges are those of that file (a Greek or
// accented letter outside them, or any other script, is not part of an identifier). The dot joins the parts of a name, so
// it counts here as well: a command word followed by a dot is a name.
const LETTER_LIKE_RANGES = [[0x3b1, 0x3ba], [0x3bc, 0x3c9], [0x391, 0x39f], [0x3a1, 0x3a2], [0x3a4, 0x3a9], [0x3ca, 0x3fb], [0x1f00, 0x1ffe], [0x2100, 0x214f], [0x1d49c, 0x1d59f], [0xc0, 0xd6], [0xd8, 0xf6], [0xf8, 0xff], [0x100, 0x17f]];
const SUBSCRIPT_RANGES = [[0x2080, 0x2089], [0x2090, 0x209c], [0x1d62, 0x1d6a], [0x2c7c, 0x2c7c]];
const rangeClass = (ranges) => ranges.map(([from, to]) => String.fromCodePoint(from) + (to > from ? '-' + String.fromCodePoint(to) : '')).join('');
const ID_START = '[A-Za-z_' + rangeClass(LETTER_LIKE_RANGES) + ']';
const ID_REST = "[A-Za-z0-9_'!?" + rangeClass(LETTER_LIKE_RANGES) + rangeClass(SUBSCRIPT_RANGES) + ']';
const IDENTIFIER_CHARACTER = new RegExp("[A-Za-z0-9_'!?." + rangeClass(LETTER_LIKE_RANGES) + rangeClass(SUBSCRIPT_RANGES) + ']', 'u');
// Whether the character that ends a text before `at` is part of an identifier (one code point, so an astral letter counts).
const identifierBefore = (text, at) => {
  if (at <= 0) return false;
  const low = text.charCodeAt(at - 1);
  const start = low >= 0xdc00 && low <= 0xdfff && at >= 2 ? at - 2 : at - 1;
  return IDENTIFIER_CHARACTER.test(String.fromCodePoint(text.codePointAt(start)));
};
const RAW_STRING = /r(#*)"/y;
const CHARACTER = /'(?:\\(?:x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|[^xu\n])|[^\\'\n])'/y;

// Comments are blanked and docstrings are replaced by a numbered marker, so the text that
// is left can be matched without a commented-out guard counting. A block comment becomes blanks of
// its own width (newlines kept), so it still separates the tokens around it and the columns of
// what follows on its last line stay where they were; Lean reads layout from columns. String
// and character literals are blanked too. With `keepStrings` each literal is replaced by a
// numbered placeholder instead and returned in `strings`, so a comparison sees an edited string
// exactly while code inside it never looks like code. With `layout` every comment, docstring, string and
// character literal becomes blanks of its own width (newlines kept), and what a quoted identifier «x» holds becomes underscores
// of its own width (newlines kept, as the quoted name may hold one) between its own « and », which stay: they end the token
// next to them (open «A»renaming, open«A»), so that a line and a column of the text that is left are those of the original source and nothing
// inside a quoted name is read as syntax; the numbered markers are not used then.
// `layout` also returns where each docstring (`docs`) and each string or character literal (`literals`) stands. `unclosed`
// says that a comment, a string or a quoted name runs to the end of the text.
export function stripLean(text, { keepStrings = false, layout = false } = {}) {
  const docstrings = [];
  const strings = [];
  const quoted = [];
  const docs = [];
  const literals = [];
  let unclosed = false;
  let code = '';
  let i = 0;
  const blockEnd = (from) => {
    let depth = 1;
    let j = from + 2;
    while (j < text.length && depth > 0) {
      if (text.startsWith('/-', j)) { depth += 1; j += 2; } else if (text.startsWith('-/', j)) { depth -= 1; j += 2; } else j += 1;
    }
    if (depth > 0) unclosed = true;
    return j;
  };
  const newlines = (slice) => slice.replace(/[^\n]/g, '');
  // Where the literal that starts at `at` ends, or -1 when none starts there. An `r` or a quote that
  // follows an identifier character belongs to that identifier (`h'`, `bar`), not to a literal.
  const literalEnd = (at) => {
    if (text[at] === '"') {
      let j = at + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      if (j >= text.length) unclosed = true;
      return Math.min(j + 1, text.length);
    }
    if (identifierBefore(text, at)) return -1;
    if (text[at] === 'r') {
      RAW_STRING.lastIndex = at;
      const open = RAW_STRING.exec(text);
      if (!open) return -1;
      const close = `"${open[1]}`;
      const stop = text.indexOf(close, at + open[0].length);
      if (stop < 0) unclosed = true;
      return stop < 0 ? text.length : stop + close.length;
    }
    if (text[at] === "'") {
      CHARACTER.lastIndex = at;
      const literal = CHARACTER.exec(text);
      return literal ? at + literal[0].length : -1;
    }
    return -1;
  };
  while (i < text.length) {
    if (text.startsWith('/--', i)) {
      const end = blockEnd(i);
      if (layout) { docs.push([i, end]); code += text.slice(i, end).replace(/[^\n]/g, ' '); } else {
        docstrings.push(text.slice(i + 3, Math.max(i + 3, end - 2)));
        code += `/--#${docstrings.length - 1}-/${newlines(text.slice(i, end))}`;
      }
      i = end;
    } else if (text.startsWith('/-', i)) {
      const end = blockEnd(i);
      code += text.slice(i, end).replace(/[^\n]/g, ' ');
      i = end;
    } else if (text.startsWith('--', i)) {
      const from = i;
      while (i < text.length && text[i] !== '\n') i += 1;
      if (layout) code += ' '.repeat(i - from);
    } else if (layout && text[i] === '«' && text.indexOf('»', i) > i) {
      // A quoted identifier is a name, whatever it holds, a line break included (Lean's lexer reads to the first »): its width
      // and its line breaks are kept and its characters are not syntax. Where each one stands is returned in `quoted`.
      const end = text.indexOf('»', i) + 1;
      code += '«' + text.slice(i + 1, end - 1).replace(/[^\n]/g, '_') + '»';
      quoted.push([i, end]);
      i = end;
    } else {
      const end = literalEnd(i);
      if (end < 0) {
        if (text[i] === '«' && layout) unclosed = true;
        code += text[i];
        i += 1;
      } else {
        const literal = text.slice(i, end);
        if (layout) { literals.push([i, end]); code += literal.replace(/[^\n]/g, ' '); } else if (keepStrings) {
          strings.push(literal);
          code += `\u0000${strings.length - 1}\u0000`;
        } else code += literal[0] === "'" ? "'?'" : `""${newlines(literal)}`;
        i = end;
      }
    }
  }
  return { code, docstrings, strings, quoted, docs, literals, unclosed };
}

const lineOf = (code, index) => code.slice(0, index).split('\n').length;

// What a guard docstring says the statement rests on, or why it says nothing.
function readGuard(docstring, options) {
  if (/\bdrop\b/.test(options ?? '')) return { problem: 'the guard drops messages' };
  const text = docstring.trim();
  if (text === '') return { problem: 'the guard expects nothing' };
  if (/does not depend on any axioms/.test(text)) return { axioms: [] };
  const list = text.match(/\[([^\]]*)\]/);
  if (!list) return { problem: 'the guard lists no axioms' };
  const axioms = list[1].split(',').map((name) => name.trim()).filter(Boolean);
  if (axioms.length === 0) return { problem: 'the guard lists no axioms' };
  if (axioms.includes('sorryAx')) return { problem: 'the statement rests on sorryAx' };
  return { axioms };
}

// The statements of one source file: each `recall NAME` and each guarded `#print axioms NAME`,
// paired by name. A spec file is one that has either. Nothing that cannot be paired is guessed.
export function readSpecSource(text) {
  const { code, docstrings } = stripLean(text);
  const statements = new Map();
  const entry = (name, line) => {
    if (!statements.has(name)) statements.set(name, { name, line, recallLine: null, guardLine: null, guardFrom: null, guardTo: null, axioms: null, problems: [] });
    return statements.get(name);
  };
  for (const match of code.matchAll(/^[ \t]*recall\s+([^\s(\[{:]+)/gm)) {
    const line = lineOf(code, match.index);
    const statement = entry(match[1], line);
    statement.recallLine = statement.recallLine ?? line;
  }
  const guard = /\/--#(\d+)-\/\s*#guard_msgs\s*(?:\(([^)]*)\))?\s*in\s+#print\s+axioms\s+(\S+)/g;
  for (const match of code.matchAll(guard)) {
    const line = lineOf(code, match.index + match[0].indexOf('#guard_msgs'));
    const statement = entry(match[3], line);
    const read = readGuard(docstrings[Number(match[1])], match[2]);
    statement.guardLine = line;
    statement.guardFrom = lineOf(code, match.index);
    statement.guardTo = lineOf(code, match.index + match[0].length - 1);
    if (read.problem) statement.problems.push(read.problem); else statement.axioms = read.axioms;
  }
  for (const statement of statements.values()) {
    if (statement.recallLine === null) statement.problems.push('not restated with recall');
    if (statement.guardLine === null) statement.problems.push('no #guard_msgs on #print axioms');
    statement.flags = (statement.axioms ?? []).filter((name) => NATIVE_AXIOM.test(name))
      .map((name) => (name.includes('bv_decide') ? 'bv_decide' : name.includes('native_decide') ? 'native_decide' : 'native_decide or bv_decide'));
    statement.beyondStandard = (statement.axioms ?? []).filter((name) => !STANDARD_AXIOMS.includes(name) && !NATIVE_AXIOM.test(name));
  }
  return { statements: [...statements.values()] };
}

// ---- the axioms a statement may rest on ----------------------------------------------------
//
// With `--allow-axioms FILE` a statement may rest on Lean's three standard axioms and on the names
// the file lists, and on nothing else. The file is written by the engine from its own records (the
// extraction's opaque or external declarations, recorded assumptions, accepted ruling), never by a
// worker. Without the flag no statement is held to a list. Names are exact and fully qualified: the
// axioms of a statement are read from Lean's environment, which gives full names, not from the
// guards, which print a name relative to the file's namespace. Two constants that differ only in a
// leading namespace are therefore two names, and listing one never covers the other.
//
// Version 1 is one flat list. Version 2 is one list for each crate: each statement is held to the
// list of the crate whose spec files hold it, and a statement in a spec file that no crate lists is
// refused. The engine computes what a crate may rest on, inheritance from its providers included.

const ALLOWED_AXIOMS_SCHEMA = 'fvs/auto-allowed-axioms';

const validName = (name) => typeof name === 'string' && name !== '' && name === name.trim();

// The allowed names in a file's bytes: { schemaVersion, names (every name), crates (null for version 1,
// else a Map from crate to { specFiles, axioms }) }. The caller hashes the same bytes, so the digest in the
// receipt is the digest of what was read. Anything that is not a well-formed list is refused: a
// mistyped file must never read as "no list".
export function readAllowedAxioms(bytes, file = 'the allowed-axioms file') {
  const invalid = (message) => refuse('allow-axioms-invalid', `${file}: ${message}`);
  let data;
  try { data = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { return invalid('not valid JSON'); }
  if (data?.schema !== ALLOWED_AXIOMS_SCHEMA || ![1, 2].includes(data.schemaVersion)) return invalid(`not a ${ALLOWED_AXIOMS_SCHEMA} version 1 or 2 file`);
  const nameList = (list, where) => {
    if (!Array.isArray(list) || !list.every(validName)) invalid(`${where} must be an array of axiom names, each a non-empty string without surrounding spaces`);
    return list;
  };
  if (data.schemaVersion === 1) return { schemaVersion: 1, names: new Set(nameList(data.axioms, '"axioms"')), crates: null };
  const extra = Object.keys(data).filter((key) => !['schema', 'schemaVersion', 'crates'].includes(key));
  if (extra.length > 0) invalid(`unknown key ${extra[0]}`);
  if (!Array.isArray(data.crates)) invalid('"crates" must be an array');
  const crates = new Map();
  const owner = new Map();
  const names = new Set();
  for (const entry of data.crates) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) invalid('each crate must be an object');
    const unknown = Object.keys(entry).filter((key) => !['crate', 'specFiles', 'axioms'].includes(key));
    if (unknown.length > 0) invalid(`unknown key ${unknown[0]} in a crate`);
    if (!validName(entry.crate)) invalid('each crate needs a non-empty "crate" name without surrounding spaces');
    if (crates.has(entry.crate)) invalid(`the crate ${entry.crate} is listed twice`);
    const specFiles = nameList(entry.specFiles, `"specFiles" of ${entry.crate}`);
    const axioms = nameList(entry.axioms, `"axioms" of ${entry.crate}`);
    for (const specFile of specFiles) {
      if (owner.has(specFile)) invalid(`the spec file ${specFile} is listed under two crates (${owner.get(specFile)} and ${entry.crate})`);
      owner.set(specFile, entry.crate);
    }
    crates.set(entry.crate, { specFiles: new Set(specFiles), axioms: new Set(axioms) });
    for (const name of axioms) names.add(name);
  }
  return { schemaVersion: 2, names, crates };
}

// The axioms in `axioms` that are neither standard nor named exactly in `allowed`. Every axiom
// counts here, a native-decision one too: the caller leaves those to the native rule.
export function axiomsNotAllowed(axioms, allowed) {
  return (axioms ?? []).filter((name) => !STANDARD_AXIOMS.includes(name) && !allowed.has(name));
}

// ---- reading a Lake log --------------------------------------------------------------------

export function readLog(text) {
  const messages = [];
  for (const line of text.split('\n')) {
    const match = LOG_MESSAGE.exec(line);
    if (match) messages.push({ severity: match[1], file: match[2], line: Number(match[3]), text: match[5].trim() });
  }
  const at = text.search(FAILED_TARGETS);
  const failedTargets = at < 0 ? [] : text.slice(at).split('\n').slice(1).map((line) => /^- (.+)$/.exec(line)?.[1]).filter(Boolean);
  return { messages, failedTargets };
}

const firstProblem = (messages) => messages.find((m) => m.severity === 'error') ?? messages.find((m) => m.severity === 'warning') ?? null;
const describe = (m) => `${m.file}:${m.line}: ${m.text}`.slice(0, 240);

// ---- the clean copy ------------------------------------------------------------------------

function leanFiles(root) {
  const files = [];
  const links = [];
  const walk = (directory) => {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      if (item.name === '.lake' || item.name.startsWith('.git')) continue;
      const full = path.join(directory, item.name);
      if (item.isSymbolicLink()) links.push(path.relative(root, full));
      else if (item.isDirectory()) walk(full);
      else if (item.name.endsWith('.lean') || item.name === 'lakefile.toml') files.push(path.relative(root, full));
    }
  };
  walk(root);
  return { files: files.sort(), links: links.sort() };
}

const LEAN_FILE_NAME = /\.lean$|^lakefile\.|^lake-manifest\.json$|^lean-toolchain$/;

// A symbolic link whose final target stays inside the commit is covered by the commit's tree. One
// that leaves it lets the build read something the commit does not record: that fails the check
// when the target is a folder or a Lean file or lakefile, and is only a warning for other files.
// A link that cannot be resolved (dangling, looping) cannot be read by the build either.
function checkSymlinks(cleanRoot, leanRoot, links) {
  const root = fs.realpathSync(cleanRoot);
  const hard = [];
  const soft = [];
  for (const rel of links) {
    let real;
    try { real = fs.realpathSync(path.join(leanRoot, rel)); } catch { continue; }
    if (real === root || real.startsWith(`${root}${path.sep}`)) continue;
    (fs.statSync(real).isDirectory() || LEAN_FILE_NAME.test(path.basename(rel)) ? hard : soft).push(rel);
  }
  return { hard, soft };
}

const hasLakefile = (directory) => ['lakefile.toml', 'lakefile.lean'].some((name) => fs.existsSync(path.join(directory, name)));

// The Lean project of the copy: where the project root is, else the one folder below it.
function leanProjectIn(start) {
  if (hasLakefile(start)) return '';
  const nested = fs.readdirSync(start, { withFileTypes: true })
    .filter((item) => item.isDirectory() && !item.name.startsWith('.') && hasLakefile(path.join(start, item.name))).map((item) => item.name);
  return nested.length === 1 ? nested[0] : null;
}

function readManifest(leanRoot) {
  const file = path.join(leanRoot, 'lake-manifest.json');
  if (!fs.existsSync(file)) return [];
  try { return JSON.parse(fs.readFileSync(file, 'utf8')).packages ?? []; } catch { return refuse('manifest-unreadable', `lake-manifest.json at the commit is not valid JSON`); }
}

// Packages are reusable only if each one is the very revision the manifest at the commit asks for.
function checkPackages({ packages, source, cleanRoot, leanRoot }) {
  const revisions = {};
  for (const item of packages) {
    if (item.type === 'path') {
      const target = path.resolve(leanRoot, item.dir ?? '');
      if (target !== cleanRoot && !target.startsWith(`${cleanRoot}${path.sep}`)) {
        refuse('path-dependency-outside-tree', `the dependency ${item.name} is a path dependency at ${item.dir}, which is not part of the commit; no build ran`);
      }
      continue;
    }
    const directory = path.join(source, item.name);
    const found = fs.existsSync(directory) ? git(directory, ['rev-parse', 'HEAD']) : null;
    if (found === null) refuse('packages-missing', `the dependency ${item.name} is not prebuilt in ${source}; no build ran, to avoid rebuilding it`);
    if (found.toLowerCase() !== String(item.rev).toLowerCase()) {
      refuse('packages-differ', `the dependency ${item.name} is at ${found.slice(0, 12)} in ${source} but the commit's manifest needs ${String(item.rev).slice(0, 12)}; no build ran, to avoid rebuilding it`);
    }
    if (git(directory, ['status', '--porcelain', '--untracked-files=no']) !== '') {
      refuse('packages-modified', `the dependency ${item.name} in ${source} has modified tracked files, so it is not the revision the manifest names; no build ran`);
    }
    revisions[item.name] = found;
  }
  return revisions;
}

// A cloned copy shares disk blocks with the original and cannot change it; where the filesystem cannot clone, a
// full copy is as safe and only slower, and it needs the room (see ensureWorkdirSpace). Both copies of a check, the
// commit's and the spec base's, come through here. The destination and the folders above it must be real folders
// before anything is made or removed (refuseUnsafeDestination), the room is checked wherever a full copy can
// happen (before the copy when blocks cannot be shared, and again before the full copy that follows a clone that
// failed), and the copy must hold no link that leads out of it.
export function copyPackages(source, destination, { within, work, copies, shares = canShareBlocks, measure = treeBytes, statfs = fs.statfsSync, run = spawnSync, platform = process.platform }) {
  refuseUnsafeDestination(within, destination);
  const room = () => ensureWorkdirSpace({ source, work, copies, shares: () => false, measure, statfs });
  const clones = shares(source, work);
  if (!clones) room();
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const real = fs.realpathSync(source);
  const attempts = platform === 'darwin' ? [['-cRp', 'clone'], ['-Rp', 'full']] : [['-a', 'full']];
  if (platform === 'linux') attempts.unshift(['-a', 'clone', '--reflink=always']);
  let failure = '';
  for (const [flags, mode, extra] of attempts) {
    // What an earlier attempt left is removed first, so that a clone that failed half way cannot make the room look short.
    fs.rmSync(destination, { recursive: true, force: true });
    if (mode === 'full' && clones) room();
    const result = run('cp', [flags, ...(extra ? [extra] : []), real, destination], { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
    if (result.status === 0) { refuseEscapingLinks(destination); return mode; }
    failure = result.stderr ?? '';
  }
  if (/no space left/i.test(failure)) return refuse('workdir-full', `the work folder ran out of space while the prebuilt packages in ${source} were copied; point --workdir (or FVS_WORKDIR) at a folder on a larger volume`);
  return refuse('packages-not-copied', `the prebuilt packages in ${source} could not be copied`);
}

const GIB = 1024 ** 3;
// Room kept free in the work folder on top of the copies of the packages.
export const WORKDIR_RESERVE_BYTES = 2 * GIB;
export const workdirSpaceNeeded = ({ packageBytes, copies }) => copies * packageBytes + WORKDIR_RESERVE_BYTES;

// The bytes a full copy of a folder takes: the larger of the size and the space the file holds, summed
// over everything below it (a link counts as itself and is not followed).
function treeBytes(dir) {
  let total = 0;
  const walk = (directory) => {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, item.name);
      const stat = fs.lstatSync(full);
      total += Math.max(stat.size, (stat.blocks ?? 0) * 512);
      if (item.isDirectory()) walk(full);
    }
  };
  walk(dir);
  return total;
}

// The first regular file with something in it below a folder, or null.
function firstFile(dir) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name);
    if (item.isFile() && fs.statSync(full).size > 0) return full;
    if (item.isDirectory()) { const found = firstFile(full); if (found !== null) return found; }
  }
  return null;
}

// Whether the copy of the packages can share disk blocks with them, so that it takes next to no room. That is
// known only where a clone can be tried: on Linux one real file of the packages is cloned into the work folder
// (the reflink ioctl fails where it is not supported). On macOS it cannot be tried: `cp -c` quietly makes a full
// copy for a file it cannot clone, and Node does not clone there, so a clone is never taken as confirmed and the
// room for full copies is required (the price is that a Mac needs the room even where APFS would have cloned).
export function canShareBlocks(source, work, platform = process.platform) {
  if (platform !== 'linux') return false;
  try {
    const probe = firstFile(source);
    if (probe === null) return false;
    const target = path.join(work, 'clone-probe');
    try { fs.copyFileSync(probe, target, fs.constants.COPYFILE_FICLONE_FORCE); return true; } finally { fs.rmSync(target, { force: true }); }
  } catch { return false; }
}

// A size for a message: gibibytes to two places, and the exact bytes, so two sizes that differ never read alike.
const size = (bytes) => `${(bytes / GIB).toFixed(2)} GiB (${bytes} bytes)`;

// Why the work folder cannot take the copies of the packages, or null. A full copy of the packages is held
// by the head and, when the statements are compared with a spec base, by the base as well, and both exist at
// once; the reserve is room for the build output.
export function workdirSpaceProblem({ workdir, free, packageBytes, copies }) {
  const needed = workdirSpaceNeeded({ packageBytes, copies });
  if (free >= needed) return null;
  return `the work folder ${workdir} has ${size(free)} free, but ${copies === 2 ? 'two full copies' : 'a full copy'} of the prebuilt packages (${size(packageBytes)} each) and ${size(WORKDIR_RESERVE_BYTES)} of room need ${size(needed)}, because the copy cannot be taken to share disk blocks with the packages; point --workdir (or FVS_WORKDIR) at a folder on a larger volume`;
}

// Before the packages are copied in full: nothing to check when the copy shares blocks; otherwise the free space
// of the work folder must cover the copies. A filesystem that cannot say how much is free is not refused here:
// a copy that runs out of room is refused when it happens.
export function ensureWorkdirSpace({ source, work, copies, shares = canShareBlocks, measure = treeBytes, statfs = fs.statfsSync }) {
  if (shares(source, work)) return 'shared';
  let free;
  try { const stat = statfs(work); free = Number(stat.bavail) * Number(stat.bsize); } catch { return 'unknown'; }
  if (!Number.isFinite(free)) return 'unknown';
  const problem = workdirSpaceProblem({ workdir: path.dirname(work), free, packageBytes: measure(source), copies });
  if (problem !== null) refuse('workdir-too-small', problem);
  return 'enough';
}

// Where a path really leads, found one component at a time: a link is followed where it stands, so a ".." after a
// link goes up from the link's target and not from the link. A component that does not exist is taken as a plain
// name. Null when links lead round in a circle.
function physicalPath(target) {
  const todo = target.split('/').filter((part) => part !== '');
  let current = path.sep;
  for (let hops = 0; todo.length > 0;) {
    const part = todo.shift();
    if (part === '.') continue;
    if (part === '..') { current = path.dirname(current); continue; }
    const next = path.join(current, part);
    let stat = null;
    try { stat = fs.lstatSync(next); } catch { /* not there: a plain name */ }
    if (stat?.isSymbolicLink()) {
      hops += 1;
      if (hops > 100) return null;
      const to = fs.readlinkSync(next);
      if (path.isAbsolute(to)) current = path.sep;
      todo.unshift(...to.split('/').filter((piece) => piece !== ''));
    } else current = next;
  }
  return current;
}

// A link inside the copied packages must stay inside the copy: Lake writes below the packages, and a link that
// led out could let it write through to the original or elsewhere. A link is judged by where it really leads
// (see physicalPath), so a link whose target is missing, a chain of links and a link through a ".." are judged too.
function refuseEscapingLinks(destination) {
  const root = physicalPath(fs.realpathSync(destination));
  const walk = (directory) => {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, item.name);
      if (item.isSymbolicLink()) {
        const to = fs.readlinkSync(full);
        const target = physicalPath(path.isAbsolute(to) ? to : `${directory}/${to}`);
        if (target === null || (target !== root && !target.startsWith(`${root}${path.sep}`))) refuse('packages-link-escapes', `the copied packages hold a link, ${path.relative(root, full)}, that points out of the copy to ${target ?? to}; no build ran`);
      } else if (item.isDirectory()) walk(full);
    }
  };
  walk(root);
}

// The destination of a copy and every folder above it, down from the clean copy `within`, must be real folders or
// not exist yet: a link among them (a commit can hold one) would lead the making and the removal that come next
// out of the clean copy. Nothing is made or removed before this passes.
function refuseUnsafeDestination(within, destination) {
  const relative = path.relative(within, destination);
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) refuse('packages-destination-unsafe', `the packages are to be copied to ${destination}, which is not inside the copy of the commit; nothing was copied`);
  let current = fs.realpathSync(within);
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    let stat;
    try { stat = fs.lstatSync(current); } catch { return; }
    if (stat.isSymbolicLink() || !stat.isDirectory()) refuse('packages-destination-unsafe', `${path.relative(within, current)} in the copy of the commit is ${stat.isSymbolicLink() ? 'a link' : 'not a folder'}, where the prebuilt packages are to be copied; nothing was copied`);
  }
}



// The real path of a path that may not exist yet, found one component at a time (see physicalPath): a link whose target
// is missing still leads to where its target will be made, so a folder made below it is judged by that place.
function realWithTail(target) {
  const real = physicalPath(path.resolve(target));
  if (real === null) refuse('path-links-circle', `${target} leads through links that go round in a circle`);
  // The part that exists is written as the filesystem writes it (on a volume that ignores case, a path can be spelled
  // in several ways); the part that does not exist yet is kept as it was given.
  const { head, tail } = splitExisting(real);
  return path.join(head, ...tail);
}

const identityOf = (target) => { try { const stat = fs.statSync(target, { bigint: true }); return `${stat.dev}:${stat.ino}`; } catch { return null; } };
const nativeReal = (target) => { try { return fs.realpathSync.native(target); } catch { return target; } };

// A path with no links in it, cut into the deepest folder that exists (as the filesystem spells it) and the names below
// it that do not exist yet.
function splitExisting(real) {
  let head = real;
  const tail = [];
  while (identityOf(head) === null && head !== path.dirname(head)) { tail.unshift(path.basename(head)); head = path.dirname(head); }
  return { head: nativeReal(head), tail };
}

const swapCase = (name) => [...name].map((letter) => (letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase())).join('');

// Whether the volume of a folder ignores case, found with no write: a plain file inside the folder is looked up with its
// case swapped, and the volume ignores case when that finds the same file. Only an entry strictly inside the folder is
// tried (the folder's own name, looked up in its parent, could be a mount point of another volume), and only a plain file
// (a folder inside it could itself be a mount point). When there is no such entry with a letter in its name, or the folder
// cannot be read, the answer is yes, the side on which a wrong answer refuses a folder instead of letting one through.
export function caseInsensitiveAt(directory) {
  let names = [];
  try { names = fs.readdirSync(directory); } catch { return true; }
  for (const name of names) {
    const swapped = swapCase(name);
    if (swapped === name) continue;
    const own = path.join(directory, name);
    let plain = false;
    try { plain = fs.lstatSync(own).isFile(); } catch { /* gone since it was listed */ }
    if (!plain) continue;
    const first = identityOf(own);
    if (first === null) continue;
    return identityOf(path.join(directory, swapped)) === first;
  }
  return true;
}

// Whether the real path `candidate` is `folder` or below it, however the two are spelled. A folder that exists is known
// by what it is (device and file number), which any ancestor of the candidate shares when the candidate is inside it. A
// folder that does not exist yet is the same place as a candidate when both stand below the same existing folder with the
// same names (names are compared without case where that folder's volume ignores case).
export function insideFolder(candidate, folder, { insensitive = caseInsensitiveAt } = {}) {
  const [c, f] = [splitExisting(candidate), splitExisting(folder)];
  if (f.tail.length === 0) {
    const wanted = identityOf(f.head);
    for (let up = c.head; wanted !== null; up = path.dirname(up)) {
      if (identityOf(up) === wanted) return true;
      if (up === path.dirname(up)) break;
    }
  } else if (identityOf(c.head) !== null && identityOf(c.head) === identityOf(f.head)) {
    // Names that are canonically equivalent (é as one character or as e and a combining accent) are one name on a volume that
    // does not tell them apart, so they are compared in one form; and without case where the volume ignores it.
    const fold = insensitive(c.head) ? (name) => name.normalize('NFC').toLowerCase() : (name) => name.normalize('NFC');
    const [ct, ft] = [c.tail.map(fold), f.tail.map(fold)];
    if (ft.every((name, index) => ct[index] === name)) return true;
  }
  return candidate === folder || candidate.startsWith(`${folder}${path.sep}`);
}

// The folders that can hold the prebuilt packages: the one given, and the project's own, at the project root or
// one folder below it (where the Lean project may sit), each at the place it really is, so that a packages folder
// that is a link to another volume is covered too.
function packageFolders(root, packages) {
  const found = [...(packages ? [path.resolve(packages)] : []), path.join(root, '.lake', 'packages')];
  try {
    for (const item of fs.readdirSync(root, { withFileTypes: true })) if (item.isDirectory() && !item.name.startsWith('.')) found.push(path.join(root, item.name, '.lake', 'packages'));
  } catch { /* the folder cannot be listed: only the first two are covered */ }
  return found.map(realWithTail);
}

// The folder for one check's clean copy: --workdir, else FVS_WORKDIR, else the system temporary folder. It is
// made when it is missing. In every mode, the spec-only check included, it must not be inside the checkout, a
// packages folder or the receipt folder (a copy of the packages into a folder below them would copy a folder into
// itself, and a scratch folder below the receipts would leave clutter among them). Nothing is written until
// these checks pass.
function makeWorkdir({ workdir, apart, full }) {
  const parent = path.resolve(workdir || process.env.FVS_WORKDIR || os.tmpdir());
  const real = realWithTail(parent);
  for (const [what, folder] of apart) {
    if (folder && insideFolder(real, folder)) refuse('workdir-not-apart', `the work folder ${parent} is inside ${what} (${folder}); build in a folder apart from the checkout, the packages and the receipts: use --workdir or FVS_WORKDIR`);
  }
  try {
    fs.mkdirSync(parent, { recursive: true });
    return fs.mkdtempSync(path.join(parent, `fvs-build-check-${full.slice(0, 12)}-`));
  } catch (error) {
    return refuse('workdir-unusable', `cannot make a build folder in ${parent} (${error.message}); point --workdir or FVS_WORKDIR at a folder that can be written`);
  }
}

// A path package that lives in the repository is built from the commit's own files, and the Lean-level
// comparison does not read its constants (only the project's own modules are dumped), so a change inside it
// could change what a statement means with no trace. It must therefore be the merged spec's own package, file
// for file: the same folder, with the same git tree id, at the head and at the merged spec. `packages` are the
// manifest's entries (those of type path); `prefix` is the Lean project's folder in the repository. A path
// package that is not a folder below the Lean project cannot be compared this way and is refused.
export function pathPackageProblems({ top, base, head, prefix, packages }) {
  const problems = [];
  const checked = [];
  const refusal = (kind, file, detail) => problems.push({ kind, file, statement: null, detail });
  for (const item of packages.filter((entry) => entry?.type === 'path')) {
    const dir = path.posix.normalize(path.posix.join('.', String(item.dir ?? '.')));
    // One that leaves the repository altogether is refused later, before any build, by the package check.
    const inRepository = path.posix.normalize(path.posix.join(prefix || '.', dir));
    if (path.posix.isAbsolute(dir) || inRepository === '..' || inRepository.startsWith('../')) continue;
    if (dir === '.' || dir === '..' || dir.startsWith('../')) {
      refusal('path-package-outside-project', 'lake-manifest.json', `the dependency ${item.name} is a path package at ${item.dir}, which is not a folder below the Lean project, so it cannot be compared with the merged spec; a path package must be a folder of the project that is the merged spec's own`);
      continue;
    }
    const at = (commit) => git(top, ['rev-parse', '--verify', '--quiet', `${commit}:${prefix ? `${prefix}/` : ''}${dir}`]);
    const [was, now] = [at(base), at(head)];
    checked.push({ name: item.name, dir, tree: now });
    if (was === null || now === null || was !== now) {
      refusal('path-package-changed', `${dir}/`, `the dependency ${item.name} is a package inside the commit (${dir}/) and ${was === null ? 'is not in the merged spec' : now === null ? 'is gone since the merged spec' : 'differs from the merged spec'}; the Lean-level comparison does not read a path package's constants, so the whole package must be the merged spec's own, file for file`);
    }
  }
  return { problems, checked };
}

function extractCommit(top, commit, workdir, cleanRoot) {
  const index = path.join(workdir, 'index');
  if (git(top, ['read-tree', commit], { GIT_INDEX_FILE: index }) === null) refuse('commit-unreadable', `cannot read the files of ${commit}`);
  fs.mkdirSync(cleanRoot, { recursive: true });
  if (git(top, ['checkout-index', '-a', '-f', `--prefix=${cleanRoot}${path.sep}`], { GIT_INDEX_FILE: index }) === null) refuse('commit-unreadable', `cannot write the files of ${commit}`);
}

// The libraries and executables the project declares itself.
function declaredTargets(leanRoot) {
  const names = new Set();
  for (const file of ['lakefile.toml', 'lakefile.lean']) {
    const full = path.join(leanRoot, file);
    if (!fs.existsSync(full)) continue;
    const text = fs.readFileSync(full, 'utf8');
    for (const section of text.split(/^\[\[/m).slice(1)) {
      if (!/^(lean_lib|lean_exe)\]\]/.test(section)) continue;
      const name = /^\s*name\s*=\s*"([^"]+)"/m.exec(section)?.[1];
      if (name) names.add(name);
      for (const root of /^\s*roots\s*=\s*\[([^\]]*)\]/m.exec(section)?.[1].matchAll(/"([^"]+)"/g) ?? []) names.add(root[1]);
    }
    for (const match of text.matchAll(/^\s*lean_(?:lib|exe)\s+(?:«([^»]+)»|([\w.]+))/gm)) names.add(match[1] ?? match[2]);
  }
  return names;
}

// A target is the project's own if it is a declared target or a module the project builds (`owns`). Anything else would
// come from a dependency, and a dependency is never rebuilt here.
function dependencyTargets(targets, declared, owns) {
  return targets.filter((target) => {
    const base = target.replace(/^\+/, '').split(':')[0];
    return !(declared.has(base) || owns(base));
  });
}

// The modules the libraries of a lakefile.toml build: those that a glob (or the roots, or the name) of a library matches
// below the source folder of that library, and the modules these import from a source folder of the project. A file that
// stands in a source folder but that no library reaches is not among them. Null when the project has no lakefile.toml with
// a library (a lakefile.lean is not read): ownership is then asked of Lake itself (ownership below).
export function builtModules(leanRoot, files) {
  const toml = path.join(leanRoot, 'lakefile.toml');
  if (!fs.existsSync(toml) || fs.existsSync(path.join(leanRoot, 'lakefile.lean'))) return null;
  const lake = readLakefileToml(fs.readFileSync(toml, 'utf8'));
  if (lake.libs.length === 0) return null;
  const libs = lake.libs.map((lib) => {
    const dir = path.posix.normalize(path.posix.join(lake.srcDir, lib.srcDir ?? '.'));
    return { folder: dir === '.' ? '' : `${dir}/`, globs: (lib.globs ?? lib.roots ?? (lib.name ? [lib.name] : [])).map(globOf) };
  });
  const folders = [...new Set(libs.map((lib) => lib.folder))];
  const owned = new Set();
  const queue = [];
  for (const lib of libs) {
    for (const rel of files) {
      if (!rel.startsWith(lib.folder) || !rel.endsWith('.lean')) continue;
      const module = rel.slice(lib.folder.length, -'.lean'.length).replaceAll('/', '.');
      if (lib.globs.some((glob) => glob.matches(module))) queue.push({ rel, module });
    }
  }
  while (queue.length > 0) {
    const { rel, module } = queue.pop();
    if (owned.has(module)) continue;
    owned.add(module);
    let text;
    try { text = fs.readFileSync(path.join(leanRoot, rel), 'utf8'); } catch { continue; }
    for (const match of stripLean(text).code.matchAll(IMPORT)) {
      const imported = match[1].replaceAll(/[«»]/g, '');
      for (const dir of folders) {
        const found = `${dir}${imported.replaceAll('.', '/')}.lean`;
        if (files.includes(found)) queue.push({ rel: found, module: imported });
      }
    }
  }
  return owned;
}

// Whether a module is the project's own, as a function of its name. With the libraries of a lakefile.toml it is a module
// they build (builtModules). Otherwise a file at the path of the module proves nothing, and Lake is asked where it builds
// the module from (lake query): the project's own when that source is a Lean file inside the Lean project and outside
// .lake, where the dependencies are. A module Lake cannot place, or one whose source is elsewhere, is not the project's own.
export function ownership({ leanRoot, files, sourceOf }) {
  const built = builtModules(leanRoot, files);
  if (built) return (module) => built.has(module);
  const real = (target) => { try { return fs.realpathSync(target); } catch { return null; } };
  const home = real(leanRoot);
  const asked = new Map();
  return (module) => {
    if (!asked.has(module)) {
      const source = home === null ? null : sourceOf(module);
      const at = typeof source === 'string' ? real(source) : null;
      const below = at === null ? null : path.relative(home, at);
      const parts = below === null ? [] : below.split(path.sep);
      const regular = at !== null && (() => { try { return fs.statSync(at).isFile(); } catch { return false; } })();
      asked.set(module, below !== null && below !== '' && !path.isAbsolute(below) && parts[0] !== '..' && !parts.includes('.lake') && below.endsWith('.lean') && regular);
    }
    return asked.get(module);
  };
}

// `stdoutFile`, when given, takes the standard output apart from the log.
function runLake(args, { cwd, env, log, timeoutSeconds, stdoutFile }) {
  const wrapper = process.platform === 'darwin' && spawnSync('sh', ['-c', 'command -v caffeinate'], { stdio: 'ignore' }).status === 0 ? ['caffeinate', '-is'] : [];
  const argv = [...wrapper, 'nice', '-n', '19', 'lake', ...args];
  const out = fs.openSync(log, 'w');
  const main = stdoutFile ? fs.openSync(stdoutFile, 'w') : out;
  try {
    // The child leads its own process group. A timeout kills only that child, so the whole group is
    // killed once the run returns: no Lean worker may outlive the check and overlap the next build.
    const run = spawnSync(argv[0], argv.slice(1), { cwd, env, stdio: ['ignore', main, out], timeout: timeoutSeconds * 1000, detached: true });
    if (run.pid) { try { process.kill(-run.pid, 'SIGKILL'); } catch { /* the group is already gone */ } }
    return { argv, status: run.status ?? (run.error ? 124 : 1), signal: run.signal ?? null, timedOut: run.error?.code === 'ETIMEDOUT' };
  } finally { fs.closeSync(out); if (main !== out) fs.closeSync(main); }
}

// One build at a time on this machine, whatever the project or the receipt folder.
function acquireLock() {
  const lock = path.join(os.tmpdir(), 'fvs-build-check.lock');
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.mkdirSync(lock);
      fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
      return () => fs.rmSync(lock, { recursive: true, force: true });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let pid = NaN;
      try { pid = Number(fs.readFileSync(path.join(lock, 'pid'), 'utf8').trim()); } catch { /* being taken or released */ }
      let alive = !Number.isInteger(pid) && fs.existsSync(lock) && Date.now() - fs.statSync(lock).mtimeMs < 5000;
      if (Number.isInteger(pid) && pid > 0) { alive = true; try { process.kill(pid, 0); } catch (killed) { alive = killed.code === 'EPERM'; } }
      if (alive) refuse('build-check-running', `another build check is running${Number.isInteger(pid) ? ` (process ${pid})` : ''}; one build runs at a time`);
      fs.rmSync(lock, { recursive: true, force: true });
    }
  }
  return refuse('build-check-running', 'the build check lock could not be taken');
}

// ---- what may change after the merged spec -------------------------------------------------
//
// The proofs are written after the owner merged the spec, so "accepted" must also mean that the
// statements and what they rest on are the merged ones. Both trees are read from git objects, never
// from a working tree. A change is judged on Lean text with comments, docstrings and axiom guards
// taken out. Layout is kept exactly (spacing, indentation, and a block comment by its width), because
// Lean reads blocks from columns; only a recalled statement is compared with its whitespace collapsed,
// a comment counting as a space, since the meaning of a statement is compared at the Lean level.

const lowerFolders = (rel) => rel.toLowerCase().split('/').slice(0, -1);
const LAKE_FILES = /^(?:lakefile\.(?:toml|lean)|lake-manifest\.json|lean-toolchain)$/;
const isTrusted = (rel) => lowerFolders(rel).includes('trusted');
const isProofPath = (rel) => lowerFolders(rel).includes('proofs');

// Extraction output: any folder whose name starts with "extraction" (Extraction, ExtractionCrates),
// plus the folders and files the run state says an extraction published into. `layout` is that
// second part: lowercase folders with a trailing slash, and lowercase file paths.
export function isExtraction(rel, layout = {}) {
  const lower = rel.toLowerCase();
  return lowerFolders(rel).some((name) => name.startsWith('extraction'))
    || (layout.folders ?? []).some((folder) => lower.startsWith(folder))
    || (layout.files ?? []).includes(lower);
}

// Frozen once the spec is merged. Folder names match in any case: the default layout is
// formal/trusted and a real project may say Formal/Trusted.
export function isFrozen(rel, layout = {}) {
  const folders = lowerFolders(rel);
  return LAKE_FILES.test(rel) || folders.includes('trusted') || isExtraction(rel, layout)
    || folders.some((name, i) => name === 'specs' && folders[i + 1] === 'defs');
}

const DECLARATION = /(?:^|\s)(?:theorem|lemma|def|abbrev|axiom|instance|opaque|structure|inductive|coinductive|class|recall|notation|macro|syntax)\s+([^\s(\[{:]+)/g;
// The declaration a position falls in, so a message can name it. Null before the first one.
const declarationNear = (code, index) => [...code.slice(0, index + 1).matchAll(DECLARATION)].at(-1)?.[1] ?? null;

// Comments gone, docstring markers gone, axiom guards gone, whitespace runs collapsed to one space,
// then each string put back exactly as written.
const flatten = (code, strings) => code
  .replace(/\/--#\d+-\//g, ' ')
  .replace(/#guard_msgs\s*(?:\([^)]*\))?\s*in\s+#print\s+axioms\s+\S+/g, ' ')
  .replace(/#print\s+axioms\s+\S+/g, ' ')
  .replace(/\s+/g, ' ').trim()
  .replace(/\u0000(\d+)\u0000/g, (_, n) => strings[Number(n)]);

export const normalizeLean = (text) => { const { code, strings } = stripLean(text, { keepStrings: true }); return flatten(code, strings); };

// The same text with layout kept: comments are blanks of their width, docstring markers and axiom
// guards are gone, a line's trailing blanks and the empty lines are dropped (Lean never reads them),
// and everything else is exactly as written, indentation and the spaces between tokens included. A
// `do` block or a tactic block reads its structure from columns, so a change of indentation can
// change a program and is a change here. Each string is put back as written. With `statements`, the
// text of each recalled statement is collapsed instead, because the elaborated statement is compared
// at the Lean level and a reflowed statement is not a change of meaning.
function exactText(code, strings, { statements = false } = {}) {
  let text = code;
  if (statements) {
    let out = '';
    let at = 0;
    for (const match of text.matchAll(/^[ \t]*recall\s+([^\s(\[{:]+)/gm)) {
      if (match.index < at) continue;
      const ending = /\n(?=\S)/g;
      ending.lastIndex = match.index + match[0].length;
      const stop = ending.exec(text);
      const end = stop ? stop.index : text.length;
      out += `${text.slice(at, match.index)}recall ${match[1]} ${flatten(text.slice(match.index + match[0].length, end), strings)}`;
      at = end;
    }
    text = out + text.slice(at);
  }
  return text
    .replace(/\/--#\d+-\/[ \t]*/g, '')
    .replace(/#guard_msgs\s*(?:\([^)]*\))?\s*in\s+#print\s+axioms\s+\S+/g, '')
    .replace(/#print\s+axioms\s+\S+/g, '')
    .split('\n').map((line) => line.replace(/\s+$/, '')).filter((line) => line !== '').join('\n')
    .replace(/\u0000(\d+)\u0000/g, (_, n) => strings[Number(n)]);
}
export const exactLean = (text, options) => { const { code, strings } = stripLean(text, { keepStrings: true }); return exactText(code, strings, options); };

// Each `recall` statement of a spec file as its text, comments gone and whitespace collapsed. A
// statement runs to the next line that starts in column 0.
export function recalledStatements(text) {
  const { code, strings } = stripLean(text, { keepStrings: true });
  const statements = new Map();
  for (const match of code.matchAll(/^[ \t]*recall\s+([^\s(\[{:]+)/gm)) {
    const ending = /\n(?=\S)/g;
    ending.lastIndex = match.index + match[0].length;
    const stop = ending.exec(code);
    statements.set(match[1], flatten(code.slice(match.index, stop ? stop.index : code.length), strings));
  }
  return statements;
}

// Where two texts first differ, as a short piece of each.
function firstDifference(was, now) {
  let at = 0;
  while (at < was.length && at < now.length && was[at] === now[at]) at += 1;
  const start = Math.max(0, at - 30);
  return { index: at, was: was.slice(start, at + 50), now: now.slice(start, at + 50) };
}

const fileEntry = (blob, read) => { let text; return { blob, text: () => (text ??= read().toString('utf8')) }; };
// A tree held in memory, for a caller that has no repository to read.
export const memoryTree = (files) => new Map(Object.entries(files).map(([rel, text]) => [rel, fileEntry(sha256(text), () => Buffer.from(text))]));

function gitBlob(top, blob) {
  const run = spawnSync('git', ['--no-optional-locks', '-C', top, 'cat-file', 'blob', blob], { env: gitEnvironment(), maxBuffer: 256 * 1024 * 1024 });
  if (run.status !== 0) refuse('commit-unreadable', `cannot read the file ${blob}`);
  return run.stdout;
}

const LAKEFILE_AT = /(?:^|\/)lakefile\.(?:toml|lean)$/;

// Files below a folder with a lakefile of its own belong to another Lake project, not to this one.
// The folders are read from the merged spec's tree when there is one: a lakefile that appears
// only afterwards must not take the files below it out of the comparison.
const nestedFolders = (tree) => [...tree.keys()].filter((rel) => rel.includes('/') && LAKEFILE_AT.test(rel)).map((rel) => rel.slice(0, rel.lastIndexOf('/') + 1));
const without = (tree, folders) => new Map([...tree].filter(([rel]) => !folders.some((folder) => rel.startsWith(folder))));

// The Lean sources, lakefiles and frozen files of the project at `prefix` in one commit.
export function gitTree(top, commit, prefix, layout) {
  const listing = git(top, ['ls-tree', '-r', '-z', '--full-tree', commit, ...(prefix ? ['--', `${prefix}/`] : [])]);
  if (listing === null) refuse('commit-unreadable', `cannot list the files of ${commit}`);
  const tree = new Map();
  for (const line of listing.split('\0').filter(Boolean)) {
    const tab = line.indexOf('\t');
    const [, type, blob] = line.slice(0, tab).split(' ');
    const name = line.slice(tab + 1);
    const rel = prefix ? name.slice(prefix.length + 1) : name;
    if (type === 'blob' && (rel.endsWith('.lean') || isFrozen(rel, layout) || LAKEFILE_AT.test(rel))) tree.set(rel, fileEntry(blob, () => gitBlob(top, blob)));
  }
  return tree;
}

const hasStatements = (text) => readSpecSource(text).statements.length > 0;

// What `sorry`, `admit`, a native check or an axiom outside Trusted/ would add. Read from code alone,
// so a mention in a comment or a string does not count. A use is identified by the declaration it sits
// in and the word, and an axiom by its name and its type, never by a count: a file whose total stays
// the same can still have moved a `native_decide` to another declaration, or swapped one axiom for a
// stronger one.
const FORBIDDEN = [['sorry', /\bsorry\b/g], ['admit', /\badmit\b/g], ['native_decide', /\bnative_decide\b/g], ['bv_decide', /\bbv_decide\b/g],
  ['decide +native', /\bdecide\s*\+\s*native\b/g]];

// An axiom that starts a line, read from the raw text with no lexer in between. If the comment and
// string reader were ever thrown off by odd source, an axiom declared on its own line is still seen.
// It must read like a declaration (a name, then a colon or a binder), so prose that starts a line with
// "axiom" in a docstring is not one. A docstring line that does read like one, such as
// "axiom foo (see above)", is seen too, and counts.
const RAW_AXIOM = /^[ \t]*(?:@\[[^\]\n]*\][ \t]*)*(?:(?:private|protected|noncomputable|unsafe)[ \t]+)*axiom[ \t]+([\p{L}_«][\p{L}\p{N}_.'!?«»]*)(?=\s*[:({\[⦃])/gmu;
const rawAxioms = (text) => [...text.matchAll(RAW_AXIOM)].map((match) => match[1]);

// A multiset as a Map from a key to how many times it occurs.
const tally = (keys) => { const counts = new Map(); for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1); return counts; };

// Each axiom of a source text as "name : type", the type read to the next line that starts in column 0
// and flattened, with the declared name.
function axiomIdentities(text) {
  const { code, strings } = stripLean(text, { keepStrings: true });
  return [...code.matchAll(/\baxiom\s+([^\s(\[{:]+)/g)].map((match) => {
    const ending = /\n(?=\S)/g;
    ending.lastIndex = match.index + match[0].length;
    const stop = ending.exec(code);
    return { name: match[1], identity: flatten(code.slice(match.index, stop ? stop.index : code.length), strings) };
  });
}

function forbiddenAdded(rel, was, now, problems) {
  const before = was === null ? '' : stripLean(was).code;
  const after = stripLean(now).code;
  for (const [token, pattern] of FORBIDDEN) {
    const uses = (code) => [...code.matchAll(pattern)].map((use) => ({ at: use.index, declaration: declarationNear(code, use.index) ?? '' }));
    const had = tally(uses(before).map((use) => use.declaration));
    const seenNow = new Map();
    for (const use of uses(after)) {
      const count = (seenNow.get(use.declaration) ?? 0) + 1;
      seenNow.set(use.declaration, count);
      if (count > (had.get(use.declaration) ?? 0)) {
        problems.push({ kind: 'forbidden-added', file: rel, statement: use.declaration || null, token, detail: `${token} was added${use.declaration ? ` in ${use.declaration}` : ''} (${had.get(use.declaration) ?? 0} there before, ${count} now)` });
      }
    }
  }
  if (isTrusted(rel)) return;
  const hadAxioms = tally(axiomIdentities(was ?? '').map((entry) => entry.identity));
  const haveAxioms = new Map();
  const reported = new Set();
  for (const entry of axiomIdentities(now)) {
    const count = (haveAxioms.get(entry.identity) ?? 0) + 1;
    haveAxioms.set(entry.identity, count);
    if (count > (hadAxioms.get(entry.identity) ?? 0)) {
      reported.add(entry.name);
      problems.push({ kind: 'forbidden-added', file: rel, statement: entry.name, token: 'axiom', detail: `the axiom ${entry.name} is not in the merged spec with this type; an axiom belongs in Trusted/ and needs an accepted externals record` });
    }
  }
  // The same, from the raw lines, by name only.
  const hadRaw = tally(rawAxioms(was ?? ''));
  const haveRaw = new Map();
  for (const name of rawAxioms(now)) {
    const count = (haveRaw.get(name) ?? 0) + 1;
    haveRaw.set(name, count);
    if (count > (hadRaw.get(name) ?? 0) && !reported.has(name)) {
      reported.add(name);
      problems.push({ kind: 'forbidden-added', file: rel, statement: name, token: 'axiom', detail: `the axiom ${name} is not in the merged spec; an axiom belongs in Trusted/ and needs an accepted externals record` });
    }
  }
}

const AXIOM = /(?:\/--#(\d+)-\/\s*)?(?:@\[[^\]]*\]\s*)*(?:(?:private|protected|noncomputable|unsafe)\s+)*\baxiom\s+([^\s(\[{:]+)/g;
const EXTRA_COMMAND = /(?:^|\s)(?:@\[[^\]]*\]\s*)*(?:(?:private|protected|noncomputable|unsafe|partial|local|scoped)\s+)*(def|theorem|lemma|instance|macro_rules|macro|syntax|elab|notation|infixl|infixr|infix|prefix|postfix|attribute|set_option|opaque|abbrev|structure|inductive|coinductive|class|example|initialize|run_cmd|#[a-z_]+)(?=\s)/;

// A new Trusted file is allowed only for axioms the owner accepted: each axiom's docstring names, in
// backticks, the id of an externals record with status assumption-accepted, one axiom for each record.
function trustedAddition(rel, text, records, used, problems, ties) {
  const { code, docstrings } = stripLean(text);
  const extra = EXTRA_COMMAND.exec(normalizeLean(text));
  if (extra) problems.push({ kind: 'trusted-file-extra-code', file: rel, statement: null, detail: `a new Trusted file may hold only imports, namespaces and axioms, not \`${extra[1]}\`` });
  const accepted = new Map((records ?? []).filter((record) => record?.status === 'assumption-accepted' && record.decision && typeof record.id === 'string').map((record) => [record.id, record]));
  const seen = new Set([...code.matchAll(AXIOM)].map((match) => match[2]));
  // An axiom that starts a line but that the comment-aware scan did not see has no docstring to tie it.
  for (const name of rawAxioms(text)) {
    if (!seen.has(name)) problems.push({ kind: 'trusted-axiom-untied', file: rel, statement: name, detail: `the new axiom ${name} is not tied to an accepted assumption: it could not be read together with its docstring; put it in its own declaration with the record id in backticks in its docstring` });
  }
  for (const match of code.matchAll(AXIOM)) {
    const name = match[2];
    const doc = match[1] === undefined ? '' : docstrings[Number(match[1])];
    const cited = [...doc.matchAll(/`([^`\n]+)`/g)].map((m) => m[1].trim()).filter((id) => accepted.has(id));
    const free = cited.find((id) => !used.has(id));
    if (free) {
      used.set(free, name);
      ties.push({ file: rel, axiom: name, record: free });
    } else {
      const why = cited.length > 0 ? `the record ${cited[0]} is already tied to axiom ${used.get(cited[0])}`
        : `its docstring names no externals record with status assumption-accepted${accepted.size === 0 ? ' (none is recorded)' : ''}`;
      problems.push({ kind: 'trusted-axiom-untied', file: rel, statement: name, detail: `the new axiom ${name} is not tied to an accepted assumption: ${why}; name the record id in backticks in the axiom's docstring` });
    }
  }
}

function specChange(rel, was, now, problems) {
  const before = recalledStatements(was);
  const after = recalledStatements(now);
  const found = problems.length;
  for (const [name, text] of before) {
    if (!after.has(name)) problems.push({ kind: 'statement-removed', file: rel, statement: name, detail: `the statement ${name} is no longer restated with recall` });
    else if (after.get(name) !== text) {
      const diff = firstDifference(text, after.get(name));
      problems.push({ kind: 'statement-changed', file: rel, statement: name, detail: `the statement ${name} changed since the merged spec: was "…${diff.was}", now "…${diff.now}"` });
    }
  }
  for (const name of after.keys()) {
    if (!before.has(name)) problems.push({ kind: 'statement-added', file: rel, statement: name, detail: `the statement ${name} is not in the merged spec` });
  }
  if (problems.length === found) {
    const [a, b] = [exactLean(was, { statements: true }), exactLean(now, { statements: true })];
    if (a !== b) {
      const diff = firstDifference(a, b);
      problems.push({ kind: 'spec-code-changed', file: rel, statement: declarationNear(b, diff.index), detail: `code outside the recalled statements, comments and guards changed since the merged spec (spacing and indentation count): was "…${diff.was}", now "…${diff.now}"`.replace(/\n/g, '⏎') });
    }
  }
}

function frozenChange(rel, was, now, problems) {
  if (!rel.endsWith('.lean')) {
    problems.push({ kind: 'frozen-file-changed', file: rel, statement: null, detail: 'this frozen file differs from the merged spec' });
    return;
  }
  const [a, b] = [exactLean(was.text()), exactLean(now.text())];
  if (a === b) return;
  const diff = firstDifference(a, b);
  problems.push({ kind: 'frozen-file-changed', file: rel, statement: declarationNear(b, diff.index), detail: `this frozen file changed beyond comments, docstrings and guards since the merged spec (spacing and indentation count): was "…${diff.was}", now "…${diff.now}"`.replace(/\n/g, '⏎') });
}

// ---- Lake globs ----------------------------------------------------------------------------

const noComment = (line) => {
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '\\' && quoted) i += 1;
    else if (line[i] === '"') quoted = !quoted;
    else if (line[i] === '#' && !quoted) return line.slice(0, i);
  }
  return line;
};
const quotedStrings = (value) => [...value.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);

// The few lakefile.toml settings that decide which modules a bare `lake build` compiles.
export function readLakefileToml(text) {
  const lake = { srcDir: '.', defaultTargets: [], libs: [] };
  let where = lake;
  let open = null;
  const set = (key, value) => {
    const strings = quotedStrings(value);
    const array = value.trim().startsWith('[');
    if (where === lake && key === 'srcDir' && strings[0] !== undefined) lake.srcDir = strings[0];
    else if (where === lake && key === 'defaultTargets') lake.defaultTargets = strings;
    else if (where && where !== lake && ['roots', 'globs'].includes(key)) where[key] = array ? strings : strings.slice(0, 1);
    else if (where && where !== lake && key === 'srcDir' && strings[0] !== undefined) where.srcDir = strings[0];
  };
  for (const raw of text.split('\n')) {
    const line = noComment(raw);
    if (open) {
      open.value += ` ${line}`;
      if ((open.value.match(/\[/g) ?? []).length <= (open.value.match(/\]/g) ?? []).length) { set(open.key, open.value); open = null; }
      continue;
    }
    const table = /^\s*\[\[\s*([\w.-]+)\s*\]\]\s*$/.exec(line);
    if (table) {
      if (table[1] === 'lean_lib') { where = { name: null, roots: null, globs: null, srcDir: null }; lake.libs.push(where); } else where = null;
      continue;
    }
    if (/^\s*\[[^[]/.test(line)) { where = null; continue; }
    const pair = /^\s*([A-Za-z_][\w-]*)\s*=\s*(.*)$/.exec(line);
    if (!pair) continue;
    if (pair[1] === 'name' && where && where !== lake) { where.name = quotedStrings(pair[2])[0] ?? null; continue; }
    if (pair[2].trim().startsWith('[') && (pair[2].match(/\[/g) ?? []).length > (pair[2].match(/\]/g) ?? []).length) open = { key: pair[1], value: pair[2] };
    else set(pair[1], pair[2]);
  }
  return lake;
}

const globOf = (source) => {
  const [, name, mark] = /^(.*?)(?:\.([+*]))?$/.exec(source);
  const names = name.replaceAll(/[«»]/g, '');
  return { source, matches: (module) => (mark === '+' ? module.startsWith(`${names}.`) : mark === '*' ? module === names || module.startsWith(`${names}.`) : module === names) };
};

const IMPORT = /^[ \t]*(?:(?:public|meta)[ \t]+)*import[ \t]+(?:all[ \t]+)?(\S+)/gm;

// The Lean files of `head` that a bare `lake build` compiles: those a lean_lib glob of a default target
// matches, and the modules a built module imports. Null when the lakefile is not a readable
// lakefile.toml: a project with a lakefile.lean is not read here, and the check for a missing .olean
// is the backstop.
function builtFiles(head) {
  const toml = head.get('lakefile.toml');
  if (!toml || head.has('lakefile.lean')) return null;
  const lake = readLakefileToml(toml.text());
  // The folder a library's modules live in, with a trailing slash; empty for the project root.
  const folderOf = (lib) => { const dir = path.posix.normalize(path.posix.join(lake.srcDir, lib.srcDir ?? '.')); return dir === '.' ? '' : `${dir}/`; };
  const direct = lake.libs.filter((lib) => lib.name && lake.defaultTargets.includes(lib.name))
    .map((lib) => ({ name: lib.name, folder: folderOf(lib), globs: (lib.globs ?? lib.roots ?? [lib.name]).map(globOf) }));
  const sources = [...new Set(lake.libs.map(folderOf))];
  const leanFilesHere = [...head.keys()].filter((rel) => rel.endsWith('.lean') && !LAKE_FILES.test(rel) && !rel.startsWith('.lake/'));
  const moduleOf = (rel, folder) => (rel.startsWith(folder) ? rel.slice(folder.length, -'.lean'.length).replaceAll('/', '.') : null);
  const covered = new Set(leanFilesHere.filter((rel) => direct.some((lib) => {
    const module = moduleOf(rel, lib.folder);
    return module !== null && lib.globs.some((glob) => glob.matches(module));
  })));
  const queue = [...covered];
  while (queue.length > 0) {
    const rel = queue.pop();
    for (const match of stripLean(head.get(rel).text()).code.matchAll(IMPORT)) {
      const wanted = `${match[1].replaceAll(/[«»]/g, '').replaceAll('.', '/')}.lean`;
      for (const dir of sources) {
        const found = `${dir}${wanted}`;
        if (head.has(found) && !covered.has(found)) { covered.add(found); queue.push(found); }
      }
    }
  }
  return { direct, sources, leanFilesHere, moduleOf, covered };
}

// A spec, proof or extraction file whose module no lean_lib glob of a default target reaches is never
// built by a bare `lake build`, though the build passes. Modules that a built module imports are built too.
function globProblems(head, changed, layout, specOnly = false) {
  const built = builtFiles(head);
  if (built === null) return [];
  const { direct, sources, leanFilesHere, moduleOf, covered } = built;
  const problems = [];
  for (const rel of leanFilesHere.sort()) {
    if (covered.has(rel) || !(changed.has(rel) || isProofPath(rel) || isExtraction(rel, layout) || hasStatements(head.get(rel).text()) || (specOnly && specStagePath(rel)))) continue;
    const module = sources.map((folder) => moduleOf(rel, folder)).find((name) => name !== null) ?? rel;
    const reach = direct.length === 0 ? 'no lean_lib is a default target (defaultTargets), so a bare lake build builds nothing'
      : `the globs of the default targets are ${direct.map((lib) => `${lib.name}: ${lib.globs.map((glob) => glob.source).join(', ')}`).join('; ')}`;
    problems.push({ kind: 'not-covered-by-lean-lib', file: rel, statement: null, detail: `the module ${module} is not covered by any lean_lib glob that a bare lake build runs, so Lake would not compile this file; ${reach}` });
  }
  return problems;
}

// Two ways to make Lean accept a declaration without running the kernel on it: the option
// debug.skipKernelTC (in a file, in a lakefile's leanOptions, or as a -D argument) and
// Environment.addDeclWithoutChecking from a command or an initializer. Either one lets a false theorem
// into the environment, and nothing the Lean-level program reads afterwards can tell. So the bare
// identifier is refused in any Lean file or lakefile of the commit, whatever the merged spec had,
// read from the raw text (a comment, a docstring or a string holding it counts too, because a string
// can be turned into an option name or a command). Building the name from pieces is beyond a text rule.
const UNCHECKED_DECLARATION = [['debug.skipKernelTC', /skipKernelTC/], ['addDeclWithoutChecking', /addDeclWithoutChecking/]];

function uncheckedDeclarations(head) {
  const problems = [];
  for (const rel of [...head.keys()].sort()) {
    if (rel.startsWith('.lake/') || !/\.lean$|(?:^|\/)lakefile\.[a-z]+$/.test(rel)) continue;
    const text = head.get(rel).text();
    for (const [token, pattern] of UNCHECKED_DECLARATION) {
      const found = pattern.exec(text);
      if (!found) continue;
      const line = text.slice(0, found.index).split('\n').length;
      problems.push({ kind: 'unchecked-declaration', file: rel, statement: null, token, detail: `${token} is named at line ${line}: it lets Lean accept a declaration without running its kernel on it, so nothing a build proves holds, and no project file or lakefile may name it` });
    }
  }
  return problems;
}

// What the head tree may differ in from the merged spec tree, and whether every spec and proof file is
// built. `base` is null when there is no merged spec to compare with; the glob check still runs.
// `externals` returns the records of the run state (or null), and is read only when a new Trusted
// file needs them. With `specOnly`, every Specs and Trusted file is held to the glob and built-by-Lake checks
// as well, whether or not it holds a recall (the spec stage has no proofs to make those files matter otherwise).
export function checkIntegrity({ base: baseTree, head: headTree, externals = () => null, layout = {}, specOnly = false }) {
  // A folder with a lakefile of its own is left out as another project, unless the build reaches into it:
  // Lake does not skip a folder for holding a lakefile, so a file there that a glob or an import of this
  // project reaches is compiled with it and is judged like any other. When the lakefile cannot be read
  // here nothing is left out.
  const built = builtFiles(headTree);
  const left = nestedFolders(baseTree ?? headTree).filter((folder) => built !== null && ![...built.covered].some((rel) => rel.startsWith(folder)));
  const [base, head] = [baseTree && without(baseTree, left), without(headTree, left)];
  const problems = [];
  const ties = [];
  const used = new Map();
  const changed = new Set();
  let records;
  const recordsOnce = () => (records === undefined ? (records = externals()) : records);
  if (base) {
    for (const rel of [...new Set([...base.keys(), ...head.keys()])].sort()) {
      const [was, now] = [base.get(rel), head.get(rel)];
      if (was && now && was.blob === now.blob) continue;
      if (!was && rel.includes('/') && LAKEFILE_AT.test(rel)) {
        problems.push({ kind: 'frozen-file-added', file: rel, statement: null, detail: 'a lakefile was added below the project root after the merged spec; it would make Lake treat this folder as another project' });
        continue;
      }
      const frozen = isFrozen(rel, layout);
      const lean = rel.endsWith('.lean');
      if (!now) {
        if (frozen) problems.push({ kind: 'frozen-file-removed', file: rel, statement: null, detail: 'this frozen file was removed since the merged spec' });
        else if (lean && hasStatements(was.text())) problems.push({ kind: 'spec-file-removed', file: rel, statement: null, detail: 'this spec file was removed since the merged spec' });
        continue;
      }
      if (lean) changed.add(rel);
      if (!was) {
        if (frozen && !(lean && isTrusted(rel))) problems.push({ kind: 'frozen-file-added', file: rel, statement: null, detail: 'a file was added under a frozen path (the lakefile, Defs, Trusted or Extraction) after the merged spec' });
        else if (lean && !frozen && hasStatements(now.text())) problems.push({ kind: 'spec-file-added', file: rel, statement: null, detail: 'this spec file is not in the merged spec' });
        else if (frozen) trustedAddition(rel, now.text(), recordsOnce(), used, problems, ties);
        if (lean) forbiddenAdded(rel, null, now.text(), problems);
        continue;
      }
      if (frozen) frozenChange(rel, was, now, problems);
      else if (lean && (hasStatements(was.text()) || hasStatements(now.text()))) specChange(rel, was.text(), now.text(), problems);
      if (lean) forbiddenAdded(rel, was.text(), now.text(), problems);
    }
  }
  problems.push(...globProblems(head, changed, layout, specOnly), ...uncheckedDeclarations(head));
  // Every spec, proof and extraction file is one Lake must have compiled from that very file, whatever the
  // lakefile says and whether or not it holds a recall. Which module a file has is Lake's to say (the
  // build asks it); the names listed here are only the ones the file could have, its path below a library's
  // source folder or, for a lakefile.lean that is not read here, its path or its path below any folder. A
  // file is `shared` when one of those names is also a name another Lean file could have: Lake then cannot be
  // asked about it together with other files.
  const sourceFolders = built ? built.sources : [''];
  const moduleCandidates = (rel) => {
    const modules = sourceFolders.map((folder) => (rel.startsWith(folder) ? rel.slice(folder.length, -'.lean'.length).replaceAll('/', '.') : null)).filter(Boolean);
    if (!built) { const parts = rel.slice(0, -'.lean'.length).split('/'); for (let i = 1; i < parts.length; i += 1) modules.push(parts.slice(i).join('.')); }
    return [...new Set(modules)];
  };
  const claimed = new Map();
  for (const rel of head.keys()) {
    if (!rel.endsWith('.lean') || LAKE_FILES.test(rel) || rel.startsWith('.lake/')) continue;
    for (const name of moduleCandidates(rel)) claimed.set(name, (claimed.get(name) ?? 0) + 1);
  }
  const required = [...head.keys()].filter((rel) => rel.endsWith('.lean') && !LAKE_FILES.test(rel)
    && (isProofPath(rel) || isExtraction(rel, layout) || hasStatements(head.get(rel).text()) || (specOnly && specStagePath(rel)))).sort().map((rel) => {
    const modules = moduleCandidates(rel);
    return { rel, modules, shared: modules.some((name) => claimed.get(name) > 1) };
  });
  return { problems, ties, required, moduleCandidates };
}

const describeProblem = (problem) => `${problem.file ?? 'Lean check'}${problem.statement ? `: ${problem.statement}` : ''}: ${problem.detail}`;

// ---- the Lean-level check ------------------------------------------------------------------
//
// Text cannot say that the statements still mean what the merged spec's statements mean: a helper
// definition in a proof file, a notation, a macro or an instance can change what unchanged text
// elaborates to. So after the build a small Lean program loads the built project and, for each recalled
// statement, serialises the elaborated type and everything it depends on: the types and values of the
// project's definitions, instances and abbreviations, and the types (not the proofs) of its theorems,
// axioms and constructors. Constants outside the project (Lean, Mathlib, the dependencies) are pinned
// by lean-toolchain and the manifest, which are frozen. The same program runs on the merged spec, and
// the two serialisations must agree, constant by constant, for everything a statement rests on.
// The program also reports, for each statement, the axioms its proof rests on, and which project
// axioms exist and what they assert, so that a new axiom can be held to its accepted record.

const DUMP_SOURCE = String.raw`import Lean
open Lean

/-! Canonical dump of the project's constants reachable from a set of roots, one JSON object per line. -/

structure Ser where
  ids : Std.HashMap Expr Nat := {}
  out : Array String := #[]

abbrev SerM := StateM Ser

def serLevel : Level → String
  | .zero => "0"
  | .succ l => "(s " ++ serLevel l ++ ")"
  | .max a b => "(m " ++ serLevel a ++ " " ++ serLevel b ++ ")"
  | .imax a b => "(i " ++ serLevel a ++ " " ++ serLevel b ++ ")"
  | .param n => "(p " ++ toString n ++ ")"
  | .mvar _ => "?"

partial def serExpr (e : Expr) : SerM Nat := do
  match e with
  | .mdata _ b => serExpr b
  | _ =>
    if let some i := (← get).ids[e]? then return i
    let line ← match e with
      | .bvar i => pure s!"b {i}"
      | .fvar _ => pure "f"
      | .mvar _ => pure "?"
      | .sort l => pure s!"S {serLevel l}"
      | .const n ls => pure s!"C {n} {" ".intercalate (ls.map serLevel)}"
      | .app f a => do let f ← serExpr f; let a ← serExpr a; pure s!"A {f} {a}"
      | .lam _ t b _ => do let t ← serExpr t; let b ← serExpr b; pure s!"L {t} {b}"
      | .forallE _ t b _ => do let t ← serExpr t; let b ← serExpr b; pure s!"P {t} {b}"
      | .letE _ t v b nd => do let t ← serExpr t; let v ← serExpr v; let b ← serExpr b; pure s!"T {t} {v} {b} {nd}"
      | .lit (.natVal n) => pure s!"N {n}"
      | .lit (.strVal s) => pure s!"R {s.quote}"
      | .proj s i b => do let b ← serExpr b; pure s!"J {s} {i} {b}"
      | .mdata _ _ => pure "?"
    let id := (← get).out.size
    modify fun st => { st with out := st.out.push line, ids := st.ids.insert e id }
    return id

def serialize (e : Expr) : String :=
  let (root, st) := (serExpr e).run {}
  s!"{root}|" ++ ";".intercalate st.out.toList

def kindOf : ConstantInfo → String
  | .axiomInfo _ => "axiom"
  | .defnInfo _ => "defn"
  | .thmInfo _ => "thm"
  | .opaqueInfo _ => "opaque"
  | .quotInfo _ => "quot"
  | .inductInfo _ => "induct"
  | .ctorInfo _ => "ctor"
  | .recInfo _ => "rec"

def describe (env : Environment) (isProj : Name → Bool) (ci : ConstantInfo) : Json × Array Name :=
  let valueOf : Option Expr := match ci with
    | .defnInfo d => some d.value
    | _ => none
  let extra : Array Name := match ci with
    | .inductInfo i => i.ctors.toArray ++ i.all.toArray
    | .ctorInfo c => #[c.induct]
    | _ => #[]
  let uses := ci.type.getUsedConstants ++ (valueOf.map (·.getUsedConstants)).getD #[] ++ extra
  let deps := (uses.filter isProj).toList.eraseDups.toArray
  let modName := env.getModuleIdxFor? ci.name |>.map (fun i => env.header.moduleNames[i.toNat]!) |>.getD .anonymous
  let shape : List (String × Json) := match ci with
    | .inductInfo i => [("params", Json.num i.numParams), ("indices", Json.num i.numIndices), ("rec", Json.bool i.isRec), ("ctors", toJson (i.ctors.map toString))]
    | .ctorInfo c => [("cidx", Json.num c.cidx), ("params", Json.num c.numParams), ("fields", Json.num c.numFields)]
    | .defnInfo d => [("safety", Json.str (toString (repr d.safety)))]
    | .axiomInfo _ => [("tc", match ci.type with | .const n [] => Json.str (toString n) | _ => Json.null)]
    | _ => []
  let base : List (String × Json) :=
    [("n", Json.str (toString ci.name)), ("k", Json.str (kindOf ci)), ("m", Json.str (toString modName)),
     ("lp", toJson (ci.levelParams.map toString)), ("t", Json.str (serialize ci.type)),
     ("d", toJson (deps.map toString))] ++ shape
  let withValue := match valueOf with
    | some v => base ++ [("v", Json.str (serialize v))]
    | none => base
  (Json.mkObj withValue, deps)

def main (args : List String) : IO UInt32 := do
  let [argFile] := args | IO.eprintln "usage: Dump <args.json>"; return 2
  let input ← IO.ofExcept (Json.parse (← IO.FS.readFile argFile))
  let mods : Array String ← IO.ofExcept (input.getObjValAs? (Array String) "modules")
  let recalls : Array String ← IO.ofExcept (input.getObjValAs? (Array String) "recalls")
  let ids : Array String ← IO.ofExcept (input.getObjValAs? (Array String) "ids")
  initSearchPath (← findSysroot)
  let names := mods.map String.toName
  let env ← importModules (names.map fun m => { module := m }) {} (trustLevel := 0)
  let projMods : Std.HashSet Name := names.foldl (·.insert ·) {}
  let isProj (c : Name) : Bool := match env.getModuleIdxFor? c with
    | some i => projMods.contains env.header.moduleNames[i.toNat]!
    | none => false
  let ctx : Core.Context := { fileName := "<dump>", fileMap := default }
  IO.println (Json.compress (Json.mkObj [("toolchain", Json.str versionString), ("githash", Json.str githash)]))
  let mut roots : Array Name := #[]
  let projNames : Array Name := env.constants.map₁.fold (fun acc n _ => if isProj n then acc.push n else acc) #[]
  for id in recalls do
    let found := projNames.filter fun n => let s := toString n; s == id || s.endsWith ("." ++ id)
    let mut axioms : Array Json := #[]
    for n in found do
      roots := roots.push n
      let (r, _) ← (Lean.collectAxioms n : CoreM (Array Name)).toIO ctx { env }
      axioms := axioms.push (Json.mkObj [("n", Json.str (toString n)), ("axioms", toJson (r.map toString))])
    IO.println (Json.compress (Json.mkObj [("recall", Json.str id), ("matches", toJson (found.map toString)), ("rests", Json.arr axioms)]))
  let tick := String.singleton (Char.ofNat 96)
  for n in projNames do
    let some ci := env.find? n | continue
    let isAxiom := ci matches .axiomInfo _
    let isProp := match ci.type with | .sort .zero => true | _ => false
    let doc? ← findDocString? env n
    let cites := match doc? with
      | some d => ids.filter fun i => (d.splitOn (tick ++ i ++ tick)).length > 1
      | none => #[]
    if isAxiom then roots := roots.push n
    else if isProp && cites.size > 0 then roots := roots.push n
    if cites.size > 0 && (isProp || isAxiom) then
      let modName := env.getModuleIdxFor? n |>.map (fun i => env.header.moduleNames[i.toNat]!) |>.getD .anonymous
      IO.println (Json.compress (Json.mkObj [("doc", Json.str (toString n)), ("m", Json.str (toString modName)), ("cites", toJson cites), ("prop", Json.bool isProp), ("axiom", Json.bool isAxiom)]))
  let mut seen : Std.HashSet Name := {}
  let mut work := roots.toList
  while true do
    match work with
    | [] => break
    | n :: rest =>
      work := rest
      if seen.contains n then continue
      seen := seen.insert n
      let some ci := env.find? n | continue
      let (json, deps) := describe env isProj ci
      -- An axiom whose type is a proposition asserts something; one whose type is a type only says a thing exists.
      let json ← match ci with
        | .axiomInfo _ =>
          let (asserts, _) ← (Meta.isProp ci.type : MetaM Bool).toIO ctx { env }
          pure (json.setObjVal! "pr" (Json.bool asserts))
        | _ => pure json
      IO.println (Json.compress json)
      work := deps.toList ++ work
  return 0
`;

const digestOf = (value) => sha256(typeof value === 'string' ? value : JSON.stringify(value));

// What the Lean program printed: the toolchain, for each recalled name the project declarations that
// end with it (with the axioms each rests on), the propositions and axioms that cite an externals record,
// and every project constant reachable from a root, each with the digest of its own content.
export function parseDump(text) {
  const dump = { toolchain: null, recalls: new Map(), docs: [], constants: new Map() };
  for (const line of text.split('\n')) {
    if (!line.startsWith('{"')) continue;
    let item;
    try { item = JSON.parse(line); } catch { throw new Error(`a line of the output is not valid JSON: ${line.slice(0, 80)}`); }
    if (item.toolchain !== undefined) dump.toolchain = { lean: item.toolchain, githash: item.githash };
    else if (item.recall !== undefined) dump.recalls.set(item.recall, { matches: item.matches ?? [], rests: item.rests ?? [] });
    else if (item.doc !== undefined) dump.docs.push({ name: item.doc, module: item.m, cites: item.cites ?? [], prop: item.prop === true, axiom: item.axiom === true });
    else if (typeof item.n === 'string') {
      dump.constants.set(item.n, {
        name: item.n, kind: item.k, module: item.m, deps: item.d ?? [], typeConst: item.tc ?? null, asserts: item.pr === true,
        own: digestOf([item.k, item.lp, item.t, item.v ?? null, item.params ?? null, item.indices ?? null, item.rec ?? null, item.ctors ?? null, item.cidx ?? null, item.fields ?? null, item.safety ?? null]),
      });
    }
  }
  if (dump.toolchain === null) throw new Error('the Lean program printed no toolchain line');
  return dump;
}

// The constants a root rests on (itself included), in the order they are met, with each one's digest.
function closureOf(constants, root) {
  const seen = new Map();
  const queue = [root];
  while (queue.length > 0) {
    const name = queue.shift();
    if (seen.has(name) || !constants.has(name)) continue;
    seen.set(name, constants.get(name).own);
    queue.push(...constants.get(name).deps);
  }
  return seen;
}
const closureDigest = (closure) => digestOf([...closure].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

// A module as the path of its file, so the folder rules that name files apply to it.
const moduleRel = (module) => `${module.replaceAll('.', '/')}.lean`;
const inTrustedModule = (module) => isTrusted(moduleRel(module));

// The refusal of an axiom that asserts something and is declared outside Trusted/, in one wording for both rules
// that make it (the semantic comparison and the allowed-axioms list), so a run that applies both reports it once.
const propOutsideTrusted = (id, n, name, module) => `the statement ${id} (${n}) rests on ${name}, an axiom whose type is a proposition, declared outside Trusted/ (in ${module}); only a hand-written Trusted axiom bound to its accepted record may assert something`;

// What the merged spec's statements, axioms and propositions are compared with at the head. `base` and
// `head` come from parseDump; `recalled` are the names the spec files recall; `acceptedIds` are the ids
// of the externals records the owner accepted.
export function semanticProblems({ base, head, recalled, acceptedIds = new Set() }) {
  const problems = [];
  const add = (kind, statement, detail) => problems.push({ kind, file: null, statement, detail });
  if (base.toolchain.lean !== head.toolchain.lean || base.toolchain.githash !== head.toolchain.githash) {
    add('toolchain-changed', null, `the Lean toolchain differs (${base.toolchain.lean} ${String(base.toolchain.githash).slice(0, 8)} at the merged spec, ${head.toolchain.lean} ${String(head.toolchain.githash).slice(0, 8)} now), so the two serialisations cannot be compared`);
    return { problems, statements: [], bindings: [] };
  }
  const statements = [];
  for (const id of recalled) {
    const [was, now] = [base.recalls.get(id), head.recalls.get(id)];
    if (!was || was.matches.length === 0) { add('statement-unresolved', id, `no declaration of the project at the merged spec has a name that ends with ${id}, so the statement cannot be compared`); continue; }
    if (!now || [...was.matches].sort().join('\n') !== [...now.matches].sort().join('\n')) {
      const [a, b] = [new Set(was.matches), new Set(now?.matches ?? [])];
      const changed = [...b].filter((name) => !a.has(name)).map((name) => `${name} (added)`).concat([...a].filter((name) => !b.has(name)).map((name) => `${name} (gone)`));
      add('statement-shadowed', id, `the declarations whose names end with ${id} are not the merged spec's: ${changed.join(', ')}; the recall could resolve to another declaration, so name new declarations differently`);
      continue;
    }
    for (const name of was.matches) {
      const missing = ['base', 'head'].filter((side) => !(side === 'base' ? base : head).constants.has(name));
      if (missing.length > 0) { add('statement-unresolved', id, `the Lean program printed no constant for ${name} on the ${missing.join(' and ')}, so what the statement rests on cannot be compared`); continue; }
      const [closedBase, closedHead] = [closureOf(base.constants, name), closureOf(head.constants, name)];
      const first = [...closedBase].find(([constant, digest]) => closedHead.get(constant) !== digest);
      if (first) {
        add('statement-meaning-changed', id, `the statement ${id} (${name}) no longer means what it meant in the merged spec: ${first[0] === name ? 'its type changed' : `${first[0]}, which it rests on, ${closedHead.has(first[0]) ? 'changed' : 'is gone'}`}`);
        continue;
      }
      statements.push({ name: id, declaration: name, constants: closedHead.size, sha256: closureDigest(closedHead) });
    }
  }

  // Axioms: Lean's three standard ones, the project's own that the merged spec already had (unchanged),
  // and new ones only in a Trusted module, each asserting exactly the proposition its accepted record is
  // tied to in the merged spec.
  const standard = new Set(STANDARD_AXIOMS);
  const projectAxioms = (dump) => [...dump.constants.values()].filter((constant) => constant.kind === 'axiom');
  const baseAxioms = new Set(projectAxioms(base).map((constant) => constant.name));
  const newAxioms = projectAxioms(head).filter((constant) => !baseAxioms.has(constant.name));
  for (const axiom of projectAxioms(head)) {
    if (!baseAxioms.has(axiom.name)) continue;
    if (closureDigest(closureOf(base.constants, axiom.name)) !== closureDigest(closureOf(head.constants, axiom.name))) add('axiom-changed', axiom.name, `the axiom ${axiom.name} of the merged spec asserts something else than it did`);
  }
  // native_decide and bv_decide: a statement may keep resting on a native-decision axiom that it already
  // rested on at the merged spec (the receipt flags it); resting on one it did not rest on there is refused.
  for (const [id, now] of head.recalls) {
    for (const rest of now.rests) {
      const had = new Set((base.recalls.get(id)?.rests.find((entry) => entry.n === rest.n)?.axioms ?? []).filter((name) => NATIVE_AXIOM.test(name)));
      for (const name of rest.axioms) {
        if (standard.has(name)) continue;
        if (NATIVE_AXIOM.test(name)) {
          if (!had.has(name)) add('native-added', id, `the statement ${id} (${rest.n}) rests on ${name}, an axiom that native_decide or bv_decide adds, and it did not rest on it at the merged spec`);
          continue;
        }
        const constant = head.constants.get(name);
        if (!constant || constant.kind !== 'axiom') add('axiom-not-allowed', id, `the statement ${id} (${rest.n}) rests on the axiom ${name}, which is not one of Lean's three standard axioms or an axiom of the project (sorry adds such an axiom)`);
      }
    }
  }
  const bindings = [];
  const cited = (dump, kind) => dump.docs.filter((doc) => doc[kind]);
  // An axiom whose type is a proposition asserts something, so it is held to its accepted record and to exactly the
  // proposition that record is tied to in the merged spec. `statement` is what a refusal is reported on, `subject` how
  // a refusal names the axiom where it says what the axiom must do, and `lead` what it says first about why the
  // axiom is held to this.
  const bind = (axiom, statement, subject, lead, merged = false) => {
    const refuse = (detail) => add('trusted-axiom-unbound', statement, `${lead}${detail}`);
    const doc = cited(head, 'axiom').find((entry) => entry.name === axiom.name);
    const ids = (doc?.cites ?? []).filter((id) => acceptedIds.has(id));
    if (ids.length !== 1) return refuse(`${subject} must cite exactly one accepted externals record in its docstring (it cites ${ids.length})`);
    const record = ids[0];
    const props = cited(base, 'prop').filter((entry) => entry.cites.includes(record) && !inTrustedModule(entry.module) && isFrozen(moduleRel(entry.module)));
    // An axiom of the merged spec whose record is tied to no frozen proposition (an assumption record that covers
    // several contract axioms) has nothing to be compared with: the spec merge approved it, so it is kept when it is
    // in Trusted, cites one accepted record and asserts what it did (a changed one is refused as axiom-changed). Its
    // record goes into the bindings with no proposition, so a revoked record stales the receipt.
    if (merged && props.length === 0) {
      if (closureDigest(closureOf(base.constants, axiom.name)) === closureDigest(closureOf(head.constants, axiom.name))) bindings.push({ axiom: axiom.name, record, proposition: null });
      return undefined;
    }
    if (props.length !== 1) return refuse(`the record ${record} is tied to ${props.length} propositions in the frozen spec of the merged spec; it must be tied to exactly one, so the axiom ${axiom.name} has nothing to assert`);
    const proposition = props[0].name;
    if (axiom.typeConst !== proposition) return refuse(`the axiom ${axiom.name} asserts ${axiom.typeConst ?? 'something that is not one proposition'}, but the record ${record} is tied to the proposition ${proposition} in the merged spec; an axiom must assert exactly that`);
    if (closureDigest(closureOf(base.constants, proposition)) !== closureDigest(closureOf(head.constants, proposition))) return refuse(`the proposition ${proposition} that the record ${record} is tied to changed since the merged spec`);
    const citing = cited(head, 'axiom').filter((entry) => inTrustedModule(entry.module) && entry.cites.includes(record));
    if (citing.length !== 1) return refuse(`the record ${record} is cited by ${citing.length} axioms (${citing.map((entry) => entry.name).join(', ')}); it ties one`);
    bindings.push({ axiom: axiom.name, record, proposition });
    return undefined;
  };
  for (const axiom of newAxioms) {
    if (NATIVE_AXIOM.test(axiom.name)) { add('native-added', axiom.name, `${axiom.name} is an axiom that native_decide or bv_decide added since the merged spec (in ${axiom.module}); the merged spec did not have it`); continue; }
    if (!inTrustedModule(axiom.module)) { add('axiom-not-allowed', axiom.name, `the axiom ${axiom.name} is new since the merged spec and is declared outside Trusted/ (in ${axiom.module})`); continue; }
    bind(axiom, axiom.name, `the new axiom ${axiom.name}`, '');
  }
  // Every proposition-valued axiom of the merged spec that a statement rests on is held to the same: a hand-written
  // Trusted axiom citing one accepted record and asserting exactly that record's proposition, whether or not an
  // allowed-axioms list is given (the list says where a name came from, this says what the axiom asserts).
  const bound = new Set();
  for (const [id, now] of head.recalls) {
    for (const rest of now.rests) {
      for (const name of rest.axioms) {
        const axiom = head.constants.get(name);
        if (!axiom || axiom.kind !== 'axiom' || !axiom.asserts || standard.has(name) || NATIVE_AXIOM.test(name) || !baseAxioms.has(name)) continue;
        if (!inTrustedModule(axiom.module)) { add('prop-axiom-outside-trusted', id, propOutsideTrusted(id, rest.n, name, axiom.module)); continue; }
        if (bound.has(name)) continue;
        bound.add(name);
        bind(axiom, id, 'it', `the statement ${id} (${rest.n}) rests on ${name}, an axiom whose type is a proposition, and `, true);
      }
    }
  }
  return { problems, statements, bindings };
}

// What the allowed-axioms list says about the axioms each statement rests on, read from Lean (full names).
// `recalledFiles` maps a recalled name to the spec files that recall it, as paths from the git top.
// A version 1 list holds every statement to one set; a version 2 list holds a statement to the set of the
// crate whose spec files hold it, and refuses a spec file that no crate lists. An axiom whose type is a
// proposition asserts something, so with a list it may only be a hand-written Trusted axiom (an assumption
// bound to its accepted record, or the merged spec's own); one outside Trusted, an extraction's among them,
// is refused even when listed, because a list vouches for where a name came from, not for what it says.
export function allowedProblems({ head, recalledFiles, allowed }) {
  const problems = [];
  const asserts = (name) => { const constant = head.constants.get(name); return constant?.kind === 'axiom' && constant.asserts ? constant : null; };
  for (const [id, now] of head.recalls) {
    for (const file of recalledFiles.get(id) ?? []) {
      let names = allowed.names;
      let where = '';
      if (allowed.crates !== null) {
        const crate = [...allowed.crates].find(([, entry]) => entry.specFiles.has(file));
        if (!crate) { problems.push({ kind: 'allowed-axioms-crate-unknown', file, statement: id, detail: `the spec file ${file} is listed under no crate of the allowed axioms, so the statement ${id} cannot be held to a crate's list` }); continue; }
        [where, names] = [` of the crate ${crate[0]}`, crate[1].axioms];
      }
      for (const rest of now.rests) {
        // A native-decision axiom is the native rule's alone (refused when it is new since the merged spec, flagged
        // when the statement already rested on it there), so the outcome is the same with a list and without one.
        const resting = rest.axioms.filter((name) => !NATIVE_AXIOM.test(name));
        const outside = axiomsNotAllowed(resting, names);
        if (outside.length > 0) problems.push({ kind: 'axiom-not-allowed', file, statement: id, detail: `the statement ${id} (${rest.n}) rests on the ${outside.length === 1 ? 'axiom' : 'axioms'} ${outside.slice(0, 3).join(', ')}${outside.length > 3 ? ` and ${outside.length - 3} more` : ''}, which the allowed axioms${where} do not name` });
        for (const name of resting) {
          const constant = asserts(name);
          if (constant && !inTrustedModule(constant.module)) problems.push({ kind: 'prop-axiom-outside-trusted', file, statement: id, detail: propOutsideTrusted(id, rest.n, name, constant.module) });
        }
      }
    }
  }
  return problems;
}

// The recorded Lean checks against the files of the commit: each file must be there with the digest the check
// was written for, and its last blockBytes bytes must be the block the check names. A file the commit changed,
// or a block cut from it or edited in it, is refused before any build.
export function stitchFileProblems({ plan, start, leanRoot }) {
  const problems = [];
  const bad = (entry, kind, detail) => problems.push({ kind, file: entry.relativePath, statement: null, detail: `crate ${entry.unit}: ${detail}` });
  const root = fs.realpathSync(start);
  for (const entry of plan.entries) {
    const abs = path.resolve(start, entry.relativePath);
    if (!abs.startsWith(`${root}${path.sep}`) && !abs.startsWith(`${start}${path.sep}`)) { bad(entry, 'stitch-file-outside', `${entry.relativePath} is outside the project, so the Lean check cannot be tied to a file of the commit`); continue; }
    let bytes;
    try { bytes = fs.readFileSync(abs); } catch { bad(entry, 'stitch-file-missing', `${entry.relativePath}, the file its Lean check was written for, is not in the commit`); continue; }
    if (sha256(bytes) !== entry.fileSha256) { bad(entry, 'stitch-file-changed', `${entry.relativePath} is not the published file its Lean check was written for (${sha256(bytes).slice(0, 12)} in the commit, ${entry.fileSha256.slice(0, 12)} recorded)`); continue; }
    if (bytes.length < entry.blockBytes || sha256(bytes.subarray(bytes.length - entry.blockBytes)) !== entry.blockSha256) { bad(entry, 'stitch-block-changed', `the last ${entry.blockBytes} bytes of ${entry.relativePath} are not the Lean check block that was recorded for it, so Lean does not compare the aliases with their constants`); continue; }
    if (path.relative(leanRoot, abs).startsWith('..')) bad(entry, 'stitch-file-outside', `${entry.relativePath} is not below the Lean project`);
  }
  return problems;
}

// The same files once the build passed: each must be one Lake compiled from that very file (so its block ran),
// and a module name the record gives must be one Lake maps the file to (a path below a folder Lake reads sources from).
export function stitchBuiltProblems({ plan, start, leanRoot, isBuilt, sourceDirs }) {
  const problems = [];
  const real = (target) => { try { return fs.realpathSync(target); } catch { return target; } };
  for (const entry of plan.entries) {
    const abs = real(path.resolve(start, entry.relativePath));
    const rel = path.relative(real(leanRoot), abs).split(path.sep).join('/');
    const bad = (kind, detail) => problems.push({ kind, file: entry.relativePath, statement: null, detail: `crate ${entry.unit}: ${detail}` });
    if (rel.startsWith('..') || !isBuilt(rel)) { bad('stitch-unbuilt', `Lake did not build ${entry.relativePath} from that file in this build, so its Lean check did not run`); continue; }
    if (entry.module === null) continue;
    const modules = (sourceDirs ?? []).map((dir) => path.relative(real(dir), abs)).filter((below) => !below.startsWith('..') && below.endsWith('.lean')).map((below) => below.slice(0, -'.lean'.length).split(path.sep).join('.'));
    if (!modules.includes(entry.module)) bad('stitch-module-mismatch', `the recorded module ${entry.module} is not one Lake maps ${entry.relativePath} to (${modules.length === 0 ? 'no source folder of Lake holds the file' : modules.join(', ')})`);
  }
  return problems;
}

// The folders Lake reads Lean sources from, one for each library of the project and of its dependencies.
function lakeSourceDirs({ leanRoot, env, work, timeoutSeconds }) {
  const out = path.join(work, 'source-dirs.txt');
  const run = runLake(['env', 'printenv', 'LEAN_SRC_PATH'], { cwd: leanRoot, env, log: path.join(work, 'source-dirs.log'), stdoutFile: out, timeoutSeconds });
  return run.status === 0 ? fs.readFileSync(out, 'utf8').trim().split(path.delimiter).filter(Boolean) : null;
}

// ---- the run state -------------------------------------------------------------------------

// A run-state file with the digest of the bytes it was read from, or null when there is none.
function readRunFile(root, name) {
  const file = path.join(root, '.formalising', 'auto-fv', name);
  if (!fs.existsSync(file)) return null;
  let bytes;
  try { bytes = fs.readFileSync(file); } catch { return refuse('run-state-unreadable', `${file} cannot be read; fix it, then run the build check again`); }
  try { return { file, sha256: sha256(bytes), data: JSON.parse(bytes.toString('utf8')) }; } catch { return refuse('run-state-unreadable', `${file} is not valid JSON; fix it or move it aside, then run the build check again`); }
}
const readRunRecord = (root, name) => readRunFile(root, name)?.data ?? null;

// JSON with every object's keys in order, as the engine writes its own digests (fvs-auto.mjs, canonicalJson),
// so a record has the same digest in a receipt and when the engine reads the record again.
const canonicalJson = (value) => JSON.stringify(value, (_key, item) => (item !== null && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]])) : item));
export const recordDigest = (record) => sha256(canonicalJson(record ?? null));

// The externals records a check relied on (the ones its new Trusted axioms are tied to, by the text of the
// files and by what the Lean program bound), each with a digest of the record as it stood in the one
// snapshot of externals.json the check read. A consumer that finds a record changed or gone knows the
// receipt was made on an authority that no longer holds.
function externalsBinding(ids, externalsFile) {
  const records = new Map((externalsFile?.data?.records ?? []).map((record) => [record?.id, record]));
  return {
    file: externalsFile?.file ?? null,
    sha256: externalsFile?.sha256 ?? null,
    records: [...new Set(ids)].sort().map((id) => ({ id, sha256: recordDigest(records.get(id)) })),
  };
}

// Where the recorded extraction published its Lean, as the folders and files of the Lean project: a
// multi-crate run lists one publish folder and publication per crate, a single-crate run just the
// publication. `top` is the repository root and `prefix` the Lean project's folder in it. Paths in the
// run state are absolute or relative to the project root; one outside the Lean project is ignored, and
// so is one that is the project itself, which would freeze everything.
export function extractionLayout(state, { root, top, prefix }) {
  const run = state?.extraction?.run;
  // Symlinks resolved as far as the path exists (macOS keeps /tmp under /private/tmp), so it compares with `top`.
  const settled = (target) => {
    let [rest, here] = ['', target];
    while (!fs.existsSync(here) && here !== path.dirname(here)) { rest = path.join(path.basename(here), rest); here = path.dirname(here); }
    return path.join(fs.realpathSync(here), rest);
  };
  const inProject = (value) => {
    if (typeof value !== 'string' || value === '') return null;
    const rel = path.relative(top, settled(path.resolve(root, value))).split(path.sep).join('/');
    if (prefix) return rel.startsWith(`${prefix}/`) ? rel.slice(prefix.length + 1) : null;
    return rel === '' || rel === '..' || rel.startsWith('../') ? null : rel;
  };
  const layout = { folders: [], files: [] };
  // A run, or a crate's row of a multi-crate run (which carries a whole run): its publication lists
  // the published files, and it publishes into the folder that holds its translation.json, or into
  // `publishDir` when the row names one.
  const published = (entry) => {
    for (const file of Array.isArray(entry?.publication) ? entry.publication : []) {
      const rel = inProject(file?.projectPath);
      if (rel) layout.files.push(rel.toLowerCase());
    }
    const dir = typeof entry?.publishDir === 'string' ? entry.publishDir : typeof entry?.translation?.projectPath === 'string' ? path.dirname(entry.translation.projectPath) : null;
    const folder = inProject(dir)?.replace(/\/+$/, '');
    if (folder) layout.folders.push(`${folder.toLowerCase()}/`);
  };
  published(run);
  for (const unit of Array.isArray(run?.units) ? run.units : []) published(unit);
  return { folders: [...new Set(layout.folders)], files: [...new Set(layout.files)] };
}

// The Lean checks the recorded extraction asks of its stitched crates. When a crate's Lean imports another
// crate's real translation, each axiom the extraction would have written becomes an alias of the provider's
// constant, and the extraction appends one block to each file that holds aliases (a command that makes Lean
// compare each alias's type with the constant's). The run state records, for each such file, `leanChecks`:
// { file, relativePath, module, items, blockSha256, blockBytes, fileSha256 }, with relativePath relative to
// the project root, blockSha256 the digest of the file's last blockBytes bytes, fileSha256 the digest of the
// whole published file (the digest its publication row has), and items the number of aliases the block checks.
// This reads those records for a single-crate run or for each unit of a multi-crate run, and refuses a unit
// whose stitch replaced aliases but records no check for them, or whose records do not add up, or a record
// whose digest the publication does not carry. A unit that stitched nothing has nothing to check.
export function stitchPlan(state, { root }) {
  const run = state?.extraction?.run;
  const rows = Array.isArray(run?.units) ? run.units : run && typeof run === 'object' ? [run] : [];
  const problems = [];
  const entries = [];
  let units = 0;
  const fail = (crate, file, detail) => problems.push({ kind: 'stitch-check-missing', file: file ?? null, statement: null, detail: `crate ${crate}: ${detail}` });
  const HEX = /^[0-9a-f]{64}$/;
  for (const unit of rows) {
    const crate = typeof unit?.crate === 'string' ? unit.crate : '(unnamed)';
    const stitch = [].concat(unit?.stitch ?? []);
    const replaced = stitch.reduce((sum, entry) => sum + (Array.isArray(entry?.replaced) ? entry.replaced.length : 0), 0);
    const stitchedFiles = new Set(stitch.flatMap((entry) => (Array.isArray(entry?.files) ? entry.files : [])));
    const checks = unit?.leanChecks === undefined ? [] : unit.leanChecks;
    if (replaced === 0 && stitchedFiles.size === 0 && (!Array.isArray(checks) || checks.length === 0)) continue;
    units += 1;
    if (!Array.isArray(checks)) { fail(crate, null, 'the recorded leanChecks is not a list'); continue; }
    if (replaced > 0 && checks.length === 0) { fail(crate, null, `the stitch replaced ${replaced} alias${replaced === 1 ? '' : 'es'}, but the recorded extraction carries no Lean check for them`); continue; }
    const items = checks.reduce((sum, check) => sum + (Number.isInteger(check?.items) ? check.items : 0), 0);
    if (items !== replaced) fail(crate, null, `the recorded Lean checks cover ${items} alias${items === 1 ? '' : 'es'}, but the stitch replaced ${replaced}`);
    const named = new Set(checks.map((check) => check?.file));
    for (const file of stitchedFiles) if (!named.has(file)) fail(crate, file, `the stitch put aliases into ${file}, but no Lean check is recorded for that file`);
    for (const check of checks) {
      const wellFormed = typeof check?.file === 'string' && typeof check.relativePath === 'string' && check.relativePath !== '' && Number.isInteger(check.items) && check.items > 0
        && Number.isInteger(check.blockBytes) && check.blockBytes > 0 && HEX.test(check.blockSha256) && HEX.test(check.fileSha256) && (check.module === null || typeof check.module === 'string');
      if (!wellFormed) { fail(crate, check?.file, 'a recorded Lean check is missing a field or has one of the wrong kind'); continue; }
      if (!stitchedFiles.has(check.file)) fail(crate, check.file, `a Lean check is recorded for ${check.file}, which the stitch put no aliases into`);
      // A row names its file by the path relative to the project root, and also by the absolute path the extraction
      // wrote to (which differs when the project was moved or cloned), so the relative one decides when it is there.
      const publication = (Array.isArray(unit.publication) ? unit.publication : []).find((row) => (typeof row?.relativePath === 'string'
        ? path.posix.normalize(row.relativePath) === path.posix.normalize(check.relativePath)
        : typeof row?.projectPath === 'string' && path.resolve(root, row.projectPath) === path.resolve(root, check.relativePath)));
      if (!publication) fail(crate, check.relativePath, `${check.relativePath} is in no row of the recorded publication, so the file the check was written for is not one the extraction published`);
      else if (publication.sha256 !== check.fileSha256) fail(crate, check.relativePath, `the recorded publication has ${String(publication.sha256).slice(0, 12)} for ${check.relativePath}, but the Lean check was written for ${check.fileSha256.slice(0, 12)}`);
      entries.push({ unit: crate, file: check.file, relativePath: check.relativePath, module: check.module, items: check.items, blockSha256: check.blockSha256, blockBytes: check.blockBytes, fileSha256: check.fileSha256 });
    }
  }
  return { entries, problems, units };
}

// The merge commit of the last merged spec pull request the run state records, or null.
// A merge counts only when the record says literally `merged: true` and gives a full commit hash. The engine reads
// the recorded merge through these functions too, in every place it does, so that the check and the engine hold a
// receipt to the same commit.
// The latest landing is chosen first and its hash is checked after: a later landing with a malformed hash leaves
// no recorded merge at all (it does not bring back an older one).
export const landedSpecPr = (specs) => {
  const latest = (specs?.prs ?? []).filter((pr) => pr?.kind === 'spec' && pr.merged === true).at(-1);
  return latest !== undefined && typeof latest.mergeCommit === 'string' && /^[0-9a-f]{40}$/.test(latest.mergeCommit) ? latest : null;
};
export const recordedSpecMerge = (specs) => landedSpecPr(specs)?.mergeCommit ?? null;

// The commit the statements are held to: the commit given with --spec-base, else the spec merge commit the run
// state records; it must be in the history of the commit that is checked. Another commit than the recorded merge
// serves a preliminary look: the engine counts a receipt only when its spec base is the recorded merge, so such
// a receipt is never an acceptance there. `recorded` is the recorded merge, or null.
function resolveSpecBase({ top, root, full, specBase }) {
  const resolve = (value, label) => {
    const found = git(top, ['rev-parse', '--verify', '--quiet', `${value}^{commit}`]);
    if (found === null) refuse('spec-base-not-found', `${label} ${value} is not a commit of this repository: fetch the merged spec branch, then run the build check again`);
    return found;
  };
  const recorded = recordedSpecMerge(readRunRecord(root, 'specs.json'));
  const recordedFull = recorded === null ? null : resolve(recorded, 'the recorded spec merge commit');
  const given = specBase === undefined ? null : resolve(specBase, '--spec-base');
  const chosen = given ?? recordedFull;
  if (chosen !== null && git(top, ['merge-base', '--is-ancestor', chosen, full]) === null) {
    refuse('spec-base-not-ancestor', `the spec base ${chosen.slice(0, 12)} is not in the history of ${full.slice(0, 12)}; merge or rebase the proof branch onto it, then run the build check again`);
  }
  return { chosen, recorded: recordedFull, given };
}

// What the receipt already held for a commit is: 'absent' (lstat says ENOENT, and only that), 'accepting', 'other'
// (a receipt that says accepted: false), or 'unreadable' (anything else that is there: a link, a file that cannot be
// read or parsed, JSON with no boolean accepted; a check that replaced it could be replacing an acceptance).
const receiptState = (receipts, full) => {
  const file = path.join(receipts, `${full}.json`);
  try { fs.lstatSync(file); } catch (error) { return error?.code === 'ENOENT' ? 'absent' : 'unreadable'; }
  // Something is there. A link (dangling or not), a folder or anything else that is not a plain file, a file that cannot
  // be read, text that is not JSON, and JSON that does not say whether it accepted are all unreadable.
  try {
    if (!fs.lstatSync(file).isFile()) return 'unreadable';
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof parsed?.accepted !== 'boolean') return 'unreadable';
    return parsed.accepted ? 'accepting' : 'other';
  } catch { return 'unreadable'; }
};

// ---- the spec-stage check ------------------------------------------------------------------
//
// `--spec-only` judges one commit on its own, before any proof exists: no receipt, no log in a receipt folder,
// no spec base. The statements may be proved by `sorry` for now, in the shape the spec stage uses: a theorem in a
// proof file whose statement a spec file restates with `recall`. So the check lets exactly that one Lean
// diagnostic through, `declaration uses 'sorry'` at the name of such a theorem, and fails on every other
// warning or error line, in the localized form (`warning: File.lean:3:4: ...`) or not. The text of the commit
// is read as well, independently of what Lean said: a `sorry` in a statement, in a `def`, an instance or any
// declaration that no recall restates, or anywhere in a frozen file, fails, and so do `admit`, `native_decide`,
// `bv_decide` and `warn.sorry`.

// Lean's message names the sorry with backticks (older versions used straight quotes). Each spelling is exact:
// the two are never mixed.
const SORRY_WARNING = /^declaration uses (?:`sorry`|'sorry')$/;
const SPEC_FORBIDDEN = [...FORBIDDEN, ['sorryAx', /\bsorryAx\b/g]];
// A line that starts a command ends the declaration above it. Any indentation counts, so a file that indents
// the declarations of a namespace is read the same.
// A section may start with @[expose] and the words public, noncomputable and meta, each at most once and in that order (Lean 4.35
// sectionHeader), and the blanks between those tokens may include line breaks (comments are blank in the text this runs on), so
// the whole header is taken as the start of the command when a section follows it. A line may also start with the ] that closes
// a bracket of the command above (variable [A newline ] section; ] ) } ⟩ and ⦄ close the binders, and a run of them may close nested ones): the command starts after it.
const SECTION_HEADER = String.raw`(?:@\[\s*expose\s*\]\s*)?(?:public(?!${IDENTIFIER_CHARACTER.source})\s+)?(?:noncomputable(?!${IDENTIFIER_CHARACTER.source})\s+)?(?:meta(?!${IDENTIFIER_CHARACTER.source})\s+)?`;
const COMMAND_LINE = new RegExp(String.raw`^[ \t]*(?:[\])}⟩⦄][ \t]*)*(?:${SECTION_HEADER}(?=section(?!${IDENTIFIER_CHARACTER.source})))?(?:\/--#\d+-\/[ \t]*)?(?:@\[[^\]\n]*\][ \t]*)*(?:(?:private|protected|public|meta|noncomputable|unsafe|partial|nonrec|local|scoped)[ \t]+)*(theorem|lemma|def|abbrev|axiom|instance|opaque|structure|inductive|coinductive|class|recall|example|namespace|section|end|open|variable|universe|attribute|set_option|notation|macro_rules|macro|syntax|elab_rules|elab|mutual|import|export|deriving|initialize|alias|run_cmd|run_elab|infixl|infixr|infix|prefix|postfix|omit|include|#[a-z_]+)` + '(?:(?!' + IDENTIFIER_CHARACTER.source + ')|(?<=#[a-z_]+|variable)[!?](?!' + IDENTIFIER_CHARACTER.source + '))', 'gmu');
const DECLARING = new Set(['theorem', 'lemma', 'def', 'abbrev', 'instance', 'example', 'structure', 'inductive', 'coinductive', 'class', 'axiom', 'opaque']);
// A Specs or Trusted file is one the spec stage must see built, whether or not it holds a recall.
const specStagePath = (rel) => lowerFolders(rel).includes('specs') || isTrusted(rel);
// Only a file below Specs holds a recall that the spec stage counts.
const isSpecsFile = (rel) => lowerFolders(rel).includes('specs');

// Words after which a `:=` may belong to something in the statement: a binding, or a tactic block (`by obtain h := e`) or a
// calc step. The `:=` of one of those is not the `:=` that starts the proof.
const BINDER_WORD = new RegExp('(?:let_fun|letI|haveI|let|have|show|suffices|by|calc|do)(?!' + IDENTIFIER_CHARACTER.source + ')', 'uy');

// The first `:=` of a declaration that is not inside brackets (a binder default has its own), or -1 for `at`; and
// whether a `let`, `have`, `by` or the like stands before it outside brackets. Then the first `:=` may belong to that
// binding and not to the proof, so the end of the statement cannot be read from the text, and the caller treats
// the whole declaration as its statement.
function assignAt(code, from, to) {
  let depth = 0;
  let binds = false;
  for (let i = from; i < to; i += 1) {
    const c = code[i];
    if ('([{⟨⦃'.includes(c)) depth += 1;
    else if (')]}⟩⦄'.includes(c)) depth -= 1;
    else if (depth <= 0 && c === ':' && code[i + 1] === '=') return { at: i, binds };
    else if (depth <= 0 && /[a-z]/.test(c) && !identifierBefore(code, i)) {
      BINDER_WORD.lastIndex = i;
      if (BINDER_WORD.test(code)) binds = true;
    }
  }
  return { at: -1, binds };
}

// ---- names, opens and scopes, as the text of a spec file gives them ---------------------------------------
//
// A Lean name is dotted parts, and a part is plain or quoted as «...» (a quoted part ends at the first », a line break
// included). Every name that this reader compares (a declaration, a namespace, an open, a renamed name, a recall) is read
// part by part, so that A.«foo» and A.foo are one name, which is the name Lean has for it. A quoted part with a dot, a space
// or a line break in it is not read: the name is null, and what depends on it is refused, because joined with dots it could
// not be told from other names.
const ID_CHAR = IDENTIFIER_CHARACTER.source;
const NAME_PART = String.raw`(?:«[^»]*»|${ID_START}${ID_REST}*)`;
const NAME = String.raw`${NAME_PART}(?:\.${NAME_PART})*`;
const NAME_ONLY = new RegExp('^' + NAME + '$', 'u');
const NAME_PART_ONLY = new RegExp('^' + NAME_PART + '$', 'u');
const NAME_PARTS = new RegExp(NAME_PART, 'gu');
const nameParts = (source) => (NAME_ONLY.test(source) ? source.match(NAME_PARTS) : null);
const PLAIN_PART = new RegExp('^' + ID_START + ID_REST + '*$', 'u');
// A quoted part is read when what it holds is one plain identifier (so «foo» is foo); a quoted part with a dot, a space, a line
// break or another character in it is not read, since what Lean prints for it is not told here.
const partIsSupported = (part) => NAME_PART_ONLY.test(part) && (!part.startsWith('«') || PLAIN_PART.test(part.slice(1, -1)));
const partValue = (part) => (part.startsWith('«') ? part.slice(1, -1) : part);
// The name as dotted plain parts, or null when the text is no name or a part of it is one that cannot be told.
const normalName = (source) => { const parts = nameParts(source); return parts && parts.every(partIsSupported) ? parts.map(partValue).join('.') : null; };
// The parts of a word that is not a name this reader knows, split at the dots that are not inside quotes. A header that
// holds such a word still names that many scopes, so the scopes are counted and none is lost.
function looseParts(word) {
  const parts = [];
  let part = '';
  for (let i = 0; i < word.length;) {
    if (word[i] === '«') { const close = word.indexOf('»', i); const stop = close < 0 ? word.length : close + 1; part += word.slice(i, stop); i = stop; }
    else if (word[i] === '.') { parts.push(part); part = ''; i += 1; }
    else { part += word[i]; i += 1; }
  }
  parts.push(part);
  return parts;
}

const joinName = (outer, inner) => (outer === '' ? inner : inner === '' ? outer : outer + '.' + inner);
// The enclosing namespaces of a name, from the innermost to the root (the empty prefix).
const namePrefixes = (scope) => Array.from({ length: scope.length + 1 }, (_, k) => scope.slice(0, scope.length - k).join('.'));

// What may stand between the end of an open and the next command that this reader sees: blanks, and attributes and
// modifiers that belong to that next command (an attribute on a line of its own).
const MODIFIER = 'private|protected|public|meta|noncomputable|unsafe|partial|nonrec';
const JUNK = String.raw`(?:\s|@\[[^\]]*\]|(?<!${ID_CHAR})(?:${MODIFIER})(?!${ID_CHAR}))`;
const JUNK_ONLY = new RegExp('^' + JUNK + '*$', 'u');
const MODIFIER_END = new RegExp('(?<!' + ID_CHAR + ')(?:' + MODIFIER + ')$', 'u');
// Where the junk at the end of a text starts. It is found from the end, one piece at a time: a search that is not anchored at
// the start would run again from each blank of a long comment (a comment is blanks here).
function junkTailStart(source) {
  let end = source.length;
  for (;;) {
    const trimmed = source.slice(0, end).trimEnd().length;
    if (trimmed < end) { end = trimmed; continue; }
    if (source[end - 1] === ']') {
      const open = source.lastIndexOf('@[', end - 1);
      if (open >= 0 && !source.slice(open + 2, end - 1).includes(']')) { end = open; continue; }
      return end;
    }
    const modifier = MODIFIER_END.exec(source.slice(Math.max(0, end - 40), end));
    if (modifier) { end -= modifier[0].length; continue; }
    return end;
  }
}
const IN_WORD = String.raw`(?<!${ID_CHAR})in(?!${ID_CHAR})`;
const ENDS_IN_IN = new RegExp(IN_WORD + JUNK + '*$', 'u');
const END_IN = new RegExp(IN_WORD + '(?=' + JUNK + '*$)', 'u');
const IN_AFTER_PAIRS = new RegExp(String.raw`^\s*in(?!${ID_CHAR})`, 'u');
const RENAMING_WORD = new RegExp(String.raw`(?<!${ID_CHAR})renaming(?!${ID_CHAR})`, 'u');
const OPEN_TOKEN = new RegExp(NAME + '|[()]|[^\\s()]', 'gu');
// A quoted name ends at its », so renaming may follow it with no blank between (open «A»renaming f → x).
const RENAMING_HEAD = new RegExp(String.raw`^\s*(${NAME})(?:\s+|(?<=»))renaming(?!${ID_CHAR})`, 'u');
const RENAMING_PAIR = new RegExp(String.raw`\s*(${NAME})\s*(?:->|→)\s*(${NAME})`, 'uy');
const RENAMING_COMMA = /\s*,/y;
const UNREAD_RENAMING = 'open with renaming (a name in it that the text check cannot read, or it is not one namespace and then old → new pairs, with nothing after them)';
const UNREAD_OPEN = 'open (a name in it that the text check cannot read)';
const UNREAD_HEADER = 'namespace header (a name in it that the text check cannot read)';

// The renaming form, read for its shape only: one namespace, pairs of names joined by an arrow and separated by commas, and
// then an in or nothing, with nothing else (an attribute or modifier of the next command may follow). Whether the names can be
// read is another question: a clause whose shape is whole has its in where it has it, whatever its names are.
function renamingShape(source) {
  const head = RENAMING_HEAD.exec(source);
  if (!head) return null;
  const pairs = [];
  let at = head[0].length;
  for (;;) {
    RENAMING_PAIR.lastIndex = at;
    const pair = RENAMING_PAIR.exec(source);
    if (!pair) return null;
    pairs.push({ old: pair[1], renamed: pair[2] });
    at = RENAMING_PAIR.lastIndex;
    RENAMING_COMMA.lastIndex = at;
    if (!RENAMING_COMMA.test(source)) break;
    at = RENAMING_COMMA.lastIndex;
  }
  const closing = IN_AFTER_PAIRS.exec(source.slice(at));
  return JUNK_ONLY.test(source.slice(at + (closing ? closing[0].length : 0))) ? { ns: head[1], pairs, closing: closing !== null } : null;
}

// What an open says, from the text after the word. `body` is that text with the comments and quoted names blanked and
// `source` the same text with only the comments blanked, so a position in one is the position in the other.
//
// A renaming (open <ns> renaming a → b, c → d) introduces only the new names, as aliases: it opens nothing else. Lean 4.35
// allows no scoped and no hiding in it. It is read strictly, to its end (see renamingShape), and anything else is unreadable.
// The new names are all this reader needs from it, since a recall that uses one is refused, and a recall that does not is not
// affected by it.
//
// A plain open is read leniently: the names in it are the namespaces it opens (a list of names or a hiding clause only
// narrows what is opened, so the namespace counts as opened whole, which can only add candidates), and anything that
// is not a name is skipped. Only a quoted name that cannot be read makes it unreadable.
//
// An in at the end hands the open to the next command only.
function readOpen(body, source) {
  // The body runs to the next command that this reader knows, so it can end in the in of a command line that this reader does not
  // know. The in of a plain open (or of an open that has no readable shape) is one that ends the body on the line of the open
  // itself; otherwise the open lasts to the end of its scope, which can only refuse more.
  const endIn = body.search(END_IN);
  const toNext = endIn >= 0 && !body.slice(0, endIn).includes('\n');
  if (RENAMING_WORD.test(body)) {
    const shape = renamingShape(source);
    if (!shape) return { unreadable: UNREAD_RENAMING, toNext };
    const names = [shape.ns, ...shape.pairs.flatMap((pair) => [pair.old, pair.renamed])].map(normalName);
    if (names.includes(null)) return { unreadable: UNREAD_RENAMING, toNext: shape.closing };
    return { renamed: shape.pairs.map((pair) => normalName(pair.renamed)), toNext: shape.closing };
  }
  const clause = source.slice(0, toNext ? endIn : junkTailStart(source));
  const names = [];
  let depth = 0;
  for (const [token] of clause.matchAll(OPEN_TOKEN)) {
    if (token === '(') depth += 1;
    else if (token === ')') depth = Math.max(0, depth - 1);
    else if (depth > 0 || token === 'scoped') continue;
    else if (token === 'hiding') break;
    else if (NAME_ONLY.test(token)) {
      const name = normalName(token);
      if (name === null) return { unreadable: UNREAD_OPEN, toNext };
      names.push(name);
    }
  }
  return { names, toNext };
}

// The opens that stand at a recall are a chain: each open is a node that links to the one made before it in the scopes around it,
// so the opens of a scope that ends are simply no longer reached, and recalls in one scope share their chain. `index` is shared by
// all the nodes of a file and lists them by the namespace they open.
function openNode(index, entry, prev) {
  const node = { name: entry.name, dot: '.' + entry.name, root: entry.root, scope: entry.scope, prefixes: null, prev, index, memo: null };
  if (index.byName.has(node.name)) index.byName.get(node.name).push(node); else index.byName.set(node.name, [node]);
  return node;
}

// Whether the file has an open whose name is a dotted ending of `target` (or all of it): if none has, no chain reaches it.
function openNamesEnding(index, target) {
  let known = index.endings.get(target);
  if (known === undefined) {
    known = false;
    for (let dot = -1; !known; ) {
      known = index.byName.has(target.slice(dot + 1));
      dot = target.indexOf('.', dot + 1);
      if (dot < 0) break;
    }
    index.endings.set(target, known);
  }
  return known;
}

// Whether the opens that stand at a recall (the chain that ends in `head`) open the namespace `target`. An open names a namespace
// as written from the root, from inside an enclosing namespace of the open, or from a namespace that an earlier open opened
// (the names on one line open one after the other). Which namespaces exist is not known, so each way counts. The chain is read
// from its end, and the answer is kept at the end of the chain: the next recall, whose chain goes on from that one, reads only
// the opens that were made since.
function opensReach(head, target) {
  if (head === null || !openNamesEnding(head.index, target)) return false;
  if (head.memo === null) head.memo = new Map();
  if (head.memo.has(target)) return head.memo.get(target);
  let found = false;
  for (let node = head; node !== null && !found; node = node.prev) {
    if (node !== head && node.memo !== null && node.memo.has(target)) { found = node.memo.get(target); break; }
    if (node.name === target) found = true;
    else if (!node.root && target.endsWith(node.dot)) {
      const outer = target.slice(0, target.length - node.dot.length);
      if (node.prefixes === null) node.prefixes = namePrefixes(node.scope);
      found = node.prefixes.includes(outer) || opensReach(node.prev, outer);
    }
  }
  head.memo.set(target, found);
  return found;
}

// A command that ends in in (open A in, set_option ... in, variable ... in) governs the command after it. COMMAND_LINE finds
// the commands that start a line; this finds the one that stands on the same line after an in, so that the text of the
// in-command and the text of what it governs are told apart, and what the in-command gives ends where the governed command
// ends. An in inside brackets (a binder, a sum) is not a command boundary.
const INLINE_COMMAND = new RegExp(COMMAND_LINE.source.replace(/^\^/, ''), 'uy');
function inlineCommandAfterIn(code, from, end) {
  const region = code.slice(from, end);
  let depth = 0;
  let seen = 0;
  for (const word of region.matchAll(new RegExp(IN_WORD, 'gu'))) {
    for (; seen < word.index; seen += 1) {
      if ('([{⟨⦃'.includes(region[seen])) depth += 1;
      else if (')]}⟩⦄'.includes(region[seen])) depth -= 1;
    }
    if (depth > 0) continue;
    const afterIn = from + word.index + 2;
    const lineEnd = code.indexOf('\n', afterIn);
    if (code.slice(afterIn, lineEnd < 0 || lineEnd > end ? end : lineEnd).trim() === '') return null;
    INLINE_COMMAND.lastIndex = afterIn;
    const found = INLINE_COMMAND.exec(code);
    if (found && found.index + found[0].length <= end) return found;
  }
  return null;
}

// The commands of a file, in order: the ones that start a line, and the ones that stand after an in on the line of the command
// that has it. A line that is more indented than the declaration above it, whether that declaration starts its line or
// stands after an in, belongs to that declaration, even when it starts with a command word (a tactic block or a term can say
// `open Nat in` or `set_option ... in`): the declaration above is the latest command found, so this is decided as the
// commands are found, and the in-commands that a declaration holds (theorem t := open A in ...) are not looked for.
function commandStarts(code, text) {
  const firstColumn = (index) => {
    const start = code.lastIndexOf('\n', index - 1) + 1;
    let at = start;
    while (text[at] === ' ' || text[at] === '\t') at += 1;
    return at - start;
  };
  const candidates = [...code.matchAll(COMMAND_LINE)];
  const starts = [];
  let above = null;
  candidates.forEach((match, i) => {
    // The command starts at its first token (the @[ or the first modifier of a section header, which may be on an earlier line).
    let anchor = match.index + (match[0].length - match[0].trimStart().length);
    while (anchor < code.length && ')]}⟩⦄ \t'.includes(code[anchor])) anchor += 1;
    match.anchor = anchor;
    const indent = firstColumn(anchor);
    if (above !== null && DECLARING.has(above.keyword) && indent > above.indent) return;
    starts.push(match);
    above = { keyword: match[1], indent };
    const end = i + 1 < candidates.length ? candidates[i + 1].index : code.length;
    let host = match;
    while (!DECLARING.has(host[1])) {
      const nested = inlineCommandAfterIn(code, host.index + host[0].length, end);
      if (!nested) break;
      nested.anchor = match.anchor;
      starts.push(nested);
      host = nested;
      above = { keyword: nested[1], indent: firstColumn(nested.index) };
    }
  });
  return starts;
}

// What an instance may have between its keyword and its name: (priority := low). A binder such as (n : Nat) is not one of these, so
// the instance after it has no name.
const INSTANCE_OPTIONS = /^(?:\s*\(\s*(?:priority|attr)\s*:=(?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))+/;

// The commands of a Lean file (comments, docstrings and strings blanked to their own width, so a position in the
// text that is left is the position in the source), with the theorems and recalls in them, the namespaces each
// one is in and the namespaces that were opened. A theorem's line and column (counted in characters, as Lean
// does) are those of its name, where Lean reports its sorry.
function scanSpecSource(text) {
  const { code, quoted, docs, literals, unclosed } = stripLean(text, { layout: true });
  // The same text with each quoted name as it is written, for reading names: the commands are found in code, where
  // nothing inside a quoted name looks like a command.
  let readable = '';
  let copied = 0;
  for (const [from, to] of quoted) { readable += code.slice(copied, from) + text.slice(from, to); copied = to; }
  readable += code.slice(copied);
  // Where each line starts, once, so that the line of a position is a search and not a pass over the text.
  const lineStarts = [0];
  for (let i = 0; i < code.length; i += 1) if (code[i] === '\n') lineStarts.push(i + 1);
  const lineAt = (index) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) { const mid = (low + high + 1) >> 1; if (lineStarts[mid] <= index) low = mid; else high = mid - 1; }
    return low + 1;
  };
  const columnAt = (index) => index - lineStarts[lineAt(index) - 1];
  const starts = commandStarts(code, text);
  // A column as Lean counts it: in characters, not in UTF-16 units.
  const charColumn = (index) => [...text.slice(lineStarts[lineAt(index) - 1], index)].length;
  const openIndex = { byName: new Map(), endings: new Map() };
  // What an open adds, per scope: the namespaces it opens (with the namespaces it stood in, to read the names again), the
  // names a renaming introduces, and what this reader could not read. A namespace header makes one frame per part of its
  // name (a section with a dotted name as well), so that an end pops as many frames as its header has parts. `pending`
  // is the same for the next command only, from an open ... in.
  const scopeAdds = () => ({ opens: [], renames: [], unreadable: [] });
  // `openHead` is the last open of the scopes up to this one (see openNode); a scope starts from that of the scope around it.
  const frames = [];
  const plainFrame = () => ({ names: [], ...scopeAdds(), openHead: frames.length > 0 ? frames.at(-1).openHead : null });
  frames.push(plainFrame());
  let pending = scopeAdds();
  const theorems = [];
  const recalls = [];
  const segments = starts.map((match, i) => {
    const segment = { start: match.index, end: i + 1 < starts.length ? starts[i + 1].index : code.length, keyword: match[1], theorem: null };
    const after = match.index + match[0].length;
    const body = code.slice(after, segment.end);
    const source = readable.slice(after, segment.end);
    // A quoted name needs no blank before it (recall«x»).
    const options = segment.keyword === 'instance' ? (INSTANCE_OPTIONS.exec(source)?.[0].length ?? 0) : 0;
    const named = (options > 0 ? /^\s*((?:«[^»]*»|[^\s(\[{:«])+)/u : /^(?:[ \t\r\n]+|(?=«))((?:«[^»]*»|[^\s(\[{:«])+)/u).exec(source.slice(options));
    const nameEnd = named ? options + named[0].length : -1;
    const nameAt = named ? after + nameEnd - named[1].length : -1;
    // A name followed by an explicit universe list (foo.{u}) is the name before the dot.
    const nameText = named ? (named[1].endsWith('.') && source[nameEnd] === '{' ? named[1].slice(0, -1) : named[1]) : '';
    const line = lineAt(match.index);
    const where = (index) => ({ line0: lineAt(index) - 1, col16: columnAt(index) });
    const scope = frames.flatMap((frame) => frame.names);
    const key = named ? normalName(nameText) : null;
    // `qualified` is the name Lean has for the declaration (so A.«foo» in a namespace A is A.foo), or null when it cannot be
    // told. It is the name to compare, with the names in an .ilean and with a recall, and the one to hand to Lean.
    const qualified = key === null || scope.some((part) => part.startsWith('\x00')) ? null : key.startsWith('_root_.') ? key.slice('_root_.'.length) : [...scope, key].join('.');
    Object.assign(segment, { keywordAt: after - match[1].length, name: named ? nameText : null, nameEnd: named ? nameAt + nameText.length : -1, qualified });
    const carried = pending;
    pending = scopeAdds();
    // A command that ends in `in` hands what it was given to the command after it.
    if (segment.keyword !== 'open' && ENDS_IN_IN.test(body)) pending = carried;
    const toNext = () => { pending = { opens: [...carried.opens], renames: [...carried.renames], unreadable: [...carried.unreadable] }; return pending; };
    // The name of a namespace, a section or an end may stand on a line below the word if it starts to the right of the command
    // (a column check in Lean's parser), with comments between. A word that starts a line at or left of that column is another
    // command. The parts of the name are those of a name this reader reads, or else of the word split at its dots, so that
    // the scopes are counted whatever the word is.
    // The column that the name must be right of is that of the start of the command (the first of its modifiers: noncomputable
    // section), and of the first command of a chain of in-commands, in characters.
    const commandColumn = charColumn(match.anchor);
    const header = () => {
      const blank = /^\s*/.exec(source)[0].length;
      if (blank === source.length) return null;
      if (source.slice(0, blank).includes('\n') && charColumn(after + blank) <= commandColumn) return null;
      const word = /^(?:«[^»]*»|[^\s«])+/u.exec(source.slice(blank));
      return word ? (nameParts(word[0]) ?? looseParts(word[0])) : null;
    };
    if (segment.keyword === 'namespace' || segment.keyword === 'section') {
      const parts = header();
      if (parts) {
        for (const part of parts) {
          const frame = plainFrame();
          if (segment.keyword === 'namespace') {
            const readable = partIsSupported(part);
            frame.names = [readable ? partValue(part) : '\x00' + part];
            if (!readable) frame.unreadable.push({ line, why: UNREAD_HEADER });
          }
          frames.push(frame);
        }
      } else if (segment.keyword === 'section') frames.push(plainFrame());
    } else if (segment.keyword === 'mutual') frames.push(plainFrame());
    else if (segment.keyword === 'end') {
      const parts = header();
      for (let k = parts ? parts.length : 1; k > 0 && frames.length > 1; k -= 1) frames.pop();
    } else if (segment.keyword === 'open') {
      const read = readOpen(body, source);
      const target = read.toNext ? toNext() : frames.at(-1);
      if (read.unreadable) target.unreadable.push({ line, why: read.unreadable });
      else if (read.renamed) target.renames.push(...read.renamed.map((renamed) => ({ renamed, line })));
      else {
        const entries = read.names.map((name) => ({ name: name.startsWith('_root_.') ? name.slice('_root_.'.length) : name, root: name.startsWith('_root_.'), scope }));
        if (read.toNext) target.opens.push(...entries);
        else for (const entry of entries) target.openHead = openNode(openIndex, entry, target.openHead);
      }
    } else if (segment.keyword === 'recall') {
      // What the open commands of the scopes around it gave, and the in-command before it. A recall with no name token is kept
      // with a null name, so that it is refused and not lost.
      const active = (key) => [...frames.flatMap((frame) => frame[key]), ...carried[key]];
      const at = named ? nameAt : match.index;
      let head = frames.at(-1).openHead;
      for (const entry of carried.opens) head = openNode(openIndex, entry, head);
      recalls.push({ raw: nameText, name: named ? normalName(nameText) : null, scope, opens: head, renames: active('renames'), unreadable: active('unreadable'), line: lineAt(at), ...where(at) });
    } else if ((segment.keyword === 'theorem' || segment.keyword === 'lemma') && named) {
      const at = nameAt;
      const lineStart = lineStarts[lineAt(at) - 1];
      const assign = assignAt(code, after + named[0].length, segment.end);
      segment.theorem = {
        name: nameText,
        qualified,
        line: lineAt(at), column: [...text.slice(lineStart, at)].length, ...where(at), assign: assign.at, binds: assign.binds,
      };
      theorems.push(segment.theorem);
    }
    return segment;
  });
  return { code, segments, theorems, recalls, lineAt, docs, literals, unclosed };
}

// The theorems that a recall may name where it stands, by the names that the commit declares: the name as written under each
// enclosing namespace, from the innermost to the root, and the name under a namespace that an open there opens. Lean decides
// among them; the text reader only lists them, and a recall that more than one theorem of the commit could be is refused. A
// root name is the root theorem: no open reaches it. A name that an open with renaming introduces is not resolved here: a
// recall that uses one is refused before this is asked. `bySuffix` lists the declared names by each of their dotted endings, so
// that what an open reaches is looked up and not searched for.
function recallMatches({ name, scope, opens }, declared, bySuffix) {
  if (name === null) return { found: [], first: null };
  if (name.startsWith('_root_.')) { const root = name.slice('_root_.'.length); return { found: declared.has(root) ? [root] : [], first: root }; }
  const prefixed = namePrefixes(scope).map((prefix) => joinName(prefix, name));
  const found = new Set(prefixed.filter((candidate) => declared.has(candidate)));
  if (opens !== null) {
    // Two names are already ambiguous, so the search stops there.
    for (const theorem of bySuffix.get(name) ?? []) {
      if (found.size > 1) break;
      if (theorem.length > name.length && opensReach(opens, theorem.slice(0, theorem.length - name.length - 1))) found.add(theorem);
    }
  }
  return { found: [...found], first: prefixed[0] };
}

// What the text of the commit says about the spec stage. `stubs` maps "file:line:column" to each theorem that may
// carry a sorry warning: a theorem that a recall in a Specs file restates, outside the frozen files, with no sorry
// in its statement. A recall names its theorem by the full name Lean would resolve it to, so a theorem that
// only shares the last part of a name is not restated by it.
export function specStageProblems(head, layout = {}) {
  const problems = [];
  const add = (kind, file, line, detail) => problems.push({ kind, file, line, statement: null, detail });
  const rels = [...head.keys()].filter((rel) => !rel.startsWith('.lake/') && (rel.endsWith('.lean') || LAKEFILE_AT.test(rel))).sort();
  const scans = new Map(rels.filter((rel) => rel.endsWith('.lean')).map((rel) => [rel, scanSpecSource(head.get(rel).text())]));
  // The theorems of the commit by the name to compare (see scanSpecSource): a theorem whose name cannot be read is not here, so
  // no recall restates it.
  const declared = new Map();
  for (const [rel, scan] of scans) for (const theorem of scan.theorems) if (theorem.qualified !== null) declared.set(theorem.qualified, [...(declared.get(theorem.qualified) ?? []), { theorem, rel }]);
  const bySuffix = new Map();
  for (const name of declared.keys()) {
    for (let at = -1; at < name.length; at = name.indexOf('.', at + 1) < 0 ? name.length : name.indexOf('.', at + 1)) {
      const suffix = name.slice(at + 1);
      if (bySuffix.has(suffix)) bySuffix.get(suffix).push(name); else bySuffix.set(suffix, [name]);
    }
  }
  // What a recall can name depends on its name, its namespaces and its opens only, so it is worked out once for each of those
  // (the opens as the chain they are, see openNode), however many recalls share them.
  const matchCache = new Map();
  const matchesOf = (recall) => {
    let perChain = matchCache.get(recall.opens);
    if (perChain === undefined) { perChain = new Map(); matchCache.set(recall.opens, perChain); }
    const key = recall.scope.join('\x01') + '\x02' + recall.name;
    if (!perChain.has(key)) perChain.set(key, recallMatches(recall, declared, bySuffix));
    return perChain.get(key);
  };
  const recalledTheorems = new Set();
  const recalledNames = new Set();
  const pairs = [];
  const claims = [];
  for (const [rel, scan] of scans) {
    if (!isSpecsFile(rel)) continue;
    // What the text reader cannot read, and the names that an open with renaming introduces, matter only to a recall they
    // reach: one in their scope that is not a root name. Such a recall is refused and restates nothing, and each open is
    // reported once, at its line, with the first recall it reaches.
    const refused = new Map();
    const refuse = (kind, line, recallLine, detail) => { const key = `${kind}:${line}`; if (!refused.has(key)) refused.set(key, { kind, line, recallLine, detail }); };
    const turnedAway = new Set();
    for (const recall of scan.recalls) {
      if (recall.name !== null && recall.name.startsWith('_root_.')) continue;
      if (recall.name === null) {
        refuse('spec-recall-unreadable', recall.line, recall.line, `the recall at line ${recall.line} names ${recall.raw.slice(0, 80)}, a name that the text check cannot read (a quoted part with a dot, a space or a line break in it, or text that is not a name), so which theorem it names cannot be told; write it as a plain name`);
        turnedAway.add(recall);
        continue;
      }
      for (const open of recall.unreadable) {
        refuse('spec-open-unreadable', open.line, recall.line, `this ${open.why} cannot be read by the text check, so which theorem the recall at line ${recall.line} names cannot be told; write that recall with its full name, \`_root_.\` first`);
        turnedAway.add(recall);
      }
      for (const rename of recall.renames) {
        if (recall.name !== rename.renamed && !recall.name.startsWith(`${rename.renamed}.`)) continue;
        refuse('recall-uses-renamed-open', rename.line, recall.line, `the recall at line ${recall.line} names ${recall.raw}, which this open with renaming introduces; the text check does not resolve a renamed name (Lean can reach a declaration that the namespace only exports), so write that recall with its full name, \`_root_.\` first`);
        turnedAway.add(recall);
      }
    }
    for (const item of [...refused.values()].sort((a, b) => a.line - b.line)) add(item.kind, rel, item.line, item.detail);
    for (const recall of scan.recalls) {
      if (turnedAway.has(recall)) continue;
      const { found, first } = matchesOf(recall);
      if (found.length > 1) add('recall-ambiguous', rel, recall.line, `recall ${recall.raw} could mean ${found.join(' or ')}; write the full name`);
      else if (found.length === 1 && declared.get(found[0]).length > 1) add('recall-ambiguous', rel, recall.line, `recall ${recall.raw} names ${found[0]}, which is declared in ${declared.get(found[0]).map((entry) => entry.rel).join(' and in ')}; which of them the recall restates cannot be told from the text`);
      else if (found.length === 1) {
        for (const entry of declared.get(found[0])) { recalledTheorems.add(entry.theorem); pairs.push({ recallRel: rel, recall, theoremRel: entry.rel, theorem: entry.theorem }); }
        recalledNames.add(found[0]);
      }
      else if (first !== null) recalledNames.add(first);
    }
  }
  const flawed = new Set();
  const stubs = new Map();
  const stubTheorems = new Map();
  for (const rel of rels) {
    const text = head.get(rel).text();
    if (/warn\.sorry/.test(text)) add('forbidden-option', rel, null, 'this file mentions warn.sorry, which switches off the sorry warning');
    const frozen = isFrozen(rel, layout) || LAKEFILE_AT.test(rel);
    const scan = scans.get(rel);
    const code = scan ? scan.code : text.split('\n').map(noComment).join('\n');
    for (const [token, pattern] of SPEC_FORBIDDEN) {
      for (const use of code.matchAll(pattern)) {
        const line = scan ? scan.lineAt(use.index) : lineOf(code, use.index);
        if (token !== 'sorry' || frozen || !scan) {
          add('forbidden', rel, line, `${token} is not allowed ${token === 'sorry' || token === 'sorryAx' ? (frozen ? 'in a frozen file (Specs/Defs, Trusted, Extraction or a lakefile)' : 'here') : 'in a spec-stage commit'}`);
          continue;
        }
        const segment = scan.segments.find((item) => use.index >= item.start && use.index < item.end);
        const theorem = segment?.theorem;
        if (!theorem) add('sorry-outside-theorem', rel, line, `sorry in ${segment ? `a ${segment.keyword} declaration` : 'code outside any declaration'}; only the proof of a theorem that a recall restates may be sorry`);
        else if (theorem.assign < 0 || theorem.binds || use.index < theorem.assign) { flawed.add(theorem); add('sorry-in-statement', rel, line, `the statement of ${theorem.name} contains sorry, or it has no := that ends its statement, or a let, have or by outside brackets hides where the statement ends (put the statement in brackets, : (let x := e; P), so that the text can tell)`); }
        else if (!recalledTheorems.has(theorem)) add('sorry-not-recalled', rel, line, `the theorem ${theorem.name} has sorry, but no recall in a Specs file restates it`);
        else claims.push({ theorem, rel, line });
      }
    }
    if (frozen || !scan) continue;
    for (const theorem of scan.theorems) {
      if (theorem.assign >= 0 && !theorem.binds && !flawed.has(theorem) && recalledTheorems.has(theorem)) {
        const key = `${rel}:${theorem.line}:${theorem.column}`;
        stubs.set(key, { name: theorem.qualified, file: rel, line: theorem.line, column: theorem.column });
        stubTheorems.set(key, { theorem, rel });
      }
    }
  }
  return { problems, stubs, stubTheorems, pairs, claims, recalled: [...recalledNames].sort() };
}

// What the build output says. Every warning or error line fails, in the localized form or not, except Lean's
// sorry warning at the name of a stub. `allowed` lists the stubs it let through. A line that mentions a warning or
// an error in any form this reader does not know fails as well: a line that starts with the word, or with a position and
// then the word, always; a line that only mentions it with a colon (the hint under a message does) while nothing
// has failed yet, since a message that failed already says so.
export function specOnlyLogProblems({ text, leanRoot, stubs }) {
  const problems = [];
  const allowed = [];
  const roots = [leanRoot];
  try { roots.push(fs.realpathSync(leanRoot)); } catch { /* the folder is gone */ }
  const relative = (file) => {
    const inside = roots.find((root) => path.isAbsolute(file) && file.startsWith(`${root}${path.sep}`));
    return path.posix.normalize((inside ? file.slice(inside.length + 1) : file).split(path.sep).join('/'));
  };
  for (const line of text.split('\n')) {
    const match = LOG_MESSAGE.exec(line);
    if (match) {
      const [, severity, file, row, column, message] = match;
      if (severity === 'info') continue;
      const rel = relative(file);
      const sorry = SORRY_WARNING.test(message.trim());
      const stub = severity === 'warning' && sorry ? stubs.get(`${rel}:${row}:${column}`) : undefined;
      if (stub) { if (!allowed.includes(stub)) allowed.push(stub); continue; }
      problems.push({ kind: severity === 'error' ? 'lean-error' : 'lean-warning', file: rel, line: Number(row), statement: null,
        detail: `${severity}: ${message.trim().slice(0, 200)}` + (sorry ? ' (not at the name of a theorem that a recall restates, or its statement holds a sorry)' : '') });
    } else if (/^\s*(?:[^\s:]+:\d+(?::\d+)?:\s*)?(?:warning|error)\b/i.test(line) || (problems.length === 0 && /\b(?:warning|error)\s*:/i.test(line))) {
      problems.push({ kind: 'lean-unlocalised', file: null, line: null, statement: null, detail: `a warning or error line that is not in the form "warning: file:line:column: message": ${line.trim().slice(0, 200)}` });
    }
  }
  return { problems, allowed };
}

// ---- what Lean says a recall means ---------------------------------------------------------
//
// The text of a spec file only proposes: a theorem earns a stub when the text reads a recall as restating it AND Lean
// agrees. Lean's agreement is read from what Lake wrote when it built the Specs module, its `.ilean` file: every
// identifier of the module, with the constant Lean resolved it to (its module and its name) and the position of each use,
// and for each declaration the position of its name. The `recall` command resolves its name in the scope it stands in
// (namespaces, opens, aliases and imports, with no overloads allowed) and records the result there, so the identifier of
// a recall is a use at one position, and the constant Lean chose is the one listed for it. The theorem the text has in
// mind must be exactly that constant, declared once, at the position of its name in the module of the file the text
// found it in: a constant of the same name and position in another module is not it.
const ILEAN_FOLDER = ['.lake', 'build', 'lib', 'lean'];

function leanReference(key) {
  if (key.startsWith('{')) {
    try { const c = JSON.parse(key)?.c; return c && typeof c.n === 'string' ? { m: typeof c.m === 'string' ? c.m : null, n: c.n } : null; } catch { return null; }
  }
  return key.startsWith('c:') ? { m: null, n: key.slice(2) } : null;
}

// The ileans of the project's own modules: for each module the uses it lists, and for each constant name the places
// it is declared. `unreadable` lists the files that could not be read.
export function readIleans(leanRoot) {
  const base = path.join(leanRoot, ...ILEAN_FOLDER);
  const modules = new Map();
  const definitions = new Map();
  const unreadable = [];
  const walk = (directory) => {
    for (const item of fs.existsSync(directory) ? fs.readdirSync(directory, { withFileTypes: true }) : []) {
      const full = path.join(directory, item.name);
      if (item.isDirectory()) walk(full);
      else if (item.name.endsWith('.ilean')) {
        const module = path.relative(base, full).slice(0, -'.ilean'.length).split(path.sep).join('.');
        try {
          const references = JSON.parse(fs.readFileSync(full, 'utf8')).references ?? {};
          const uses = [];
          for (const [key, entry] of Object.entries(references)) {
            const id = leanReference(key);
            if (id === null) continue;
            const definition = entry?.definition;
            if (Array.isArray(definition) && definition.length >= 2) definitions.set(id.n, [...(definitions.get(id.n) ?? []), { module, m: id.m, line: definition[0], col: definition[1] }]);
            for (const use of entry?.usages ?? []) if (Array.isArray(use) && use.length >= 2) uses.push({ m: id.m, n: id.n, line: use[0], col: use[1] });
          }
          modules.set(module, { uses });
        } catch { unreadable.push(module); }
      }
    }
  };
  walk(base);
  return { modules, definitions, unreadable };
}

// Narrows the stubs of the text reader to the theorems Lean agrees on, and fails each sorry that was let through only
// because of a recall Lean does not resolve to its theorem. `stage` is what specStageProblems returned.
export function confirmStubs({ stage, ileans, leanRoot, sourceOf = () => null }) {
  const problems = [];
  const confirmed = new Map();
  // The module of a source file is what Lake says it is, not what the name of the file suggests: two libraries with
  // different source folders can give a file and another file names that end alike. The modules that have an .ilean and
  // whose name ends the way the path of the file does are the candidates, each is asked for the file it is built from (sourceOf),
  // and the module of the file is the one candidate built from this very file. No such candidate, or more than one, and
  // the file has no module that can be told: the answer is never guessed.
  const real = (target) => { try { return fs.realpathSync(target); } catch { return path.resolve(target); } };
  const moduleCache = new Map();
  const moduleOf = (rel) => {
    if (moduleCache.has(rel)) return moduleCache.get(rel);
    const parts = rel.replace(/\.lean$/, '').split('/');
    const candidates = parts.map((_, k) => parts.slice(k).join('.')).filter((candidate) => ileans.modules.has(candidate));
    const file = real(path.join(leanRoot ?? '.', rel));
    // A candidate that Lake cannot place is not set aside: another candidate might be built from this very file only because
    // the first was not asked for properly. If any candidate cannot be placed, the file has no module that can be told.
    const sources = candidates.map((candidate) => sourceOf(candidate));
    const built = sources.every((source) => typeof source === 'string') ? candidates.filter((_, index) => real(sources[index]) === file) : [];
    const found = built.length === 1 ? built[0] : null;
    moduleCache.set(rel, found);
    return found;
  };
  const unread = new Set();
  const resolved = new Map();
  for (const pair of stage.pairs) {
    const specModule = moduleOf(pair.recallRel);
    if (specModule === null) { unread.add(pair.recallRel); continue; }
    const uses = ileans.modules.get(specModule).uses.filter((use) => use.line === pair.recall.line0 && use.col === pair.recall.col16);
    const distinct = new Set(uses.map((use) => JSON.stringify([use.m, use.n])));
    if (distinct.size !== 1) { resolved.set(pair.theorem, uses.length === 0 ? 'nothing Lake recorded at the recall' : [...distinct].join(' and ')); continue; }
    const { m, n } = uses[0];
    const home = moduleOf(pair.theoremRel);
    // What is declared under that name in the module of the theorem's file: exactly once, at the name of the theorem. (Another
    // module may declare a constant of the same name; it is a different constant, and the use must be of this module's.)
    const declared = (ileans.definitions.get(n) ?? []).filter((entry) => entry.module === home);
    if (n === pair.theorem.qualified && home !== null && declared.length === 1 && declared[0].line === pair.theorem.line0 && declared[0].col === pair.theorem.col16 && (m === home || (m === null && (ileans.definitions.get(n) ?? []).length === 1))) confirmed.set(pair.theorem, home);
    else resolved.set(pair.theorem, `${m ? `${m}.` : ''}${n}`);
  }
  // A theorem file that has no module either is reported by its claim below (the recall is not confirmed).
  for (const rel of unread) problems.push({ kind: 'recall-unresolved', file: rel, line: null, statement: null, detail: `no single module that Lake builds from ${rel} has a readable .ilean, so what its recalls mean cannot be read from Lean` });
  for (const claim of stage.claims) {
    if (confirmed.has(claim.theorem)) continue;
    problems.push({ kind: 'recall-not-confirmed', file: claim.rel, line: claim.line, statement: null,
      detail: `the sorry in ${claim.theorem.name} is allowed only for a theorem that a recall restates, and Lean does not resolve a recall to this theorem (${resolved.get(claim.theorem) ?? 'no recall resolves to it'})` });
  }
  const stubs = new Map([...stage.stubs].filter(([key]) => confirmed.has(stage.stubTheorems.get(key).theorem)));
  return { stubs, problems, confirmed, resolvedStubs: stubs };
}

// The file Lake builds a module from, asked of Lake itself (lake query +MODULE:lean), once for each module.
function lakeSourceOf({ leanRoot, env, work, timeoutSeconds }) {
  const asked = new Map();
  return (module) => {
    if (!asked.has(module)) {
      const dir = path.join(work, 'query');
      fs.mkdirSync(dir, { recursive: true });
      const [out, log] = [path.join(dir, `${asked.size}.out`), path.join(dir, `${asked.size}.log`)];
      const run = runLake(['query', `+${module}:lean`], { cwd: leanRoot, env, log, stdoutFile: out, timeoutSeconds });
      const lines = run.status === 0 ? fs.readFileSync(out, 'utf8').split('\n').filter((line) => line.trim() !== '') : [];
      asked.set(module, lines.length === 1 && path.isAbsolute(lines[0].trim()) ? lines[0].trim() : null);
    }
    return asked.get(module);
  };
}

// A Lean program that says, for each theorem, whether its type rests on `sorryAx`: in the type itself, or in a constant
// made for it (a proof inside a statement becomes `NAME.proof_1`). The proof of the theorem itself is not looked at. It
// is the check that does not depend on where the text says a statement ends.
export const STATEMENT_SOURCE = String.raw`import Lean
open Lean

def check (env : Environment) (root : Name) : Option Bool := Id.run do
  let some _ := env.find? root | return none
  let mut seen : Std.HashSet Name := {}
  let mut work : List Name := [root]
  while true do
    match work with
    | [] => break
    | n :: rest =>
      work := rest
      if seen.contains n then continue
      seen := seen.insert n
      let some c := env.find? n | continue
      let value : Array Name := if n == root then #[] else match c.value? (allowOpaque := true) with
        | some v => v.getUsedConstants
        | none => #[]
      let used := c.type.getUsedConstants ++ value
      if used.contains (Name.mkSimple "sorryAx") then return some true
      work := (used.filter fun u => root.isPrefixOf u).toList ++ work
  return some false

def main (args : List String) : IO UInt32 := do
  let [argFile] := args | IO.eprintln "usage: Statement <args.json>"; return 2
  let input ← IO.ofExcept (Json.parse (← IO.FS.readFile argFile))
  let mods : Array String ← IO.ofExcept (input.getObjValAs? (Array String) "modules")
  let names : Array String ← IO.ofExcept (input.getObjValAs? (Array String) "names")
  initSearchPath (← findSysroot)
  let env ← importModules (mods.map fun m => { module := m.toName }) {} (trustLevel := 0)
  for s in names do
    let r := match check env s.toName with
      | some b => Json.bool b
      | none => Json.null
    IO.println (Json.compress (Json.mkObj [("n", Json.str s), ("sorry", r)]))
  return 0
`;

// Asks that program about the confirmed theorems. Any failure (the program, its output, a theorem it does not know)
// leaves the theorem without a stub and says so: the answer is never guessed.
function statementProblems({ stubs, stubTheorems, confirmed, leanRoot, env, work, timeoutSeconds }) {
  const problems = [];
  const keys = [...stubs.keys()];
  if (keys.length === 0) return { stubs, problems };
  const names = keys.map((key) => stubTheorems.get(key).theorem.qualified);
  const modules = [...new Set(keys.map((key) => confirmed.get(stubTheorems.get(key).theorem)))];
  const dir = path.join(work, 'statement');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'Statement.lean'), STATEMENT_SOURCE);
  const args = path.join(dir, 'args.json');
  fs.writeFileSync(args, JSON.stringify({ modules, names }));
  const out = path.join(dir, 'out.jsonl');
  const log = path.join(dir, 'run.log');
  const run = runLake(['env', 'lean', '--run', path.join(dir, 'Statement.lean'), args], { cwd: leanRoot, env, log, stdoutFile: out, timeoutSeconds });
  const answers = new Map();
  if (run.status === 0) {
    for (const line of fs.readFileSync(out, 'utf8').split('\n')) {
      if (line.trim() === '') continue;
      try { const answer = JSON.parse(line); answers.set(answer.n, answer.sorry); } catch { /* the name is then unanswered */ }
    }
  }
  const kept = new Map(stubs);
  for (const key of keys) {
    const { theorem, rel } = stubTheorems.get(key);
    const answer = answers.get(theorem.qualified);
    if (answer === false) continue;
    kept.delete(key);
    problems.push(answer === true
      ? { kind: 'sorry-in-statement', file: rel, line: theorem.line, statement: null, detail: `Lean reports that the type of ${theorem.name} rests on sorry` }
      : { kind: 'statement-not-checked', file: rel, line: theorem.line, statement: null, detail: `Lean could not say whether the type of ${theorem.name} rests on sorry (${run.status === 0 ? 'no answer for it' : `the program exited with status ${run.status}`})` });
  }
  return { stubs: kept, problems };
}

const describeSpecProblem = (problem) => `${problem.file ? `${problem.file}${problem.line ? `:${problem.line}` : ''}: ` : ''}${problem.detail}`;

// ---- the check -----------------------------------------------------------------------------

// The list given with --allow-axioms: its names and the digest of the bytes they were read from.
function loadAllowedAxioms(file) {
  const resolved = path.resolve(file);
  let bytes;
  try { bytes = fs.readFileSync(resolved); } catch { refuse('allow-axioms-unreadable', `cannot read the allowed-axioms file ${resolved}`); }
  return { file: resolved, sha256: sha256(bytes), ...readAllowedAxioms(bytes, resolved) };
}

// A link at or below a `.lake` folder of a clean copy (a commit can hold one: `.lake` itself, `.lake/build`, the `.lake` of a path
// package) would lead what Lake writes there out of the copy. It is refused before Lake runs, in the copy of the commit
// and in the copy of the spec base, whether or not any packages are copied.
function refuseLinksUnderLake(cleanRoot) {
  const walk = (directory, inLake) => {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      if (item.name === '.git') continue;
      const full = path.join(directory, item.name);
      const lake = inLake || item.name === '.lake';
      if (item.isSymbolicLink()) {
        if (lake) refuse('build-folder-unsafe', `${path.relative(cleanRoot, full)} in the copy of the commit is a link, in or at a .lake folder where Lake writes its output; no build ran`);
      } else if (item.isDirectory()) walk(full, lake);
    }
  };
  walk(cleanRoot, false);
}

// Lake writes its output into the `.lake` folder of the Lean project, and of every path package, and a folder it writes
// to must stand where the copy of the commit says: no link may be among the folders that lead to one, from the copy down
// to the project (the repository folder and the folder below it) and down to each path package, a link inside the copy
// as much as one that leads out of it (a commit can hold either). The folders of a path package are walked as the
// manifest writes them, one name at a time, so that a link followed by ".." is not read as the folder above the link.
// Every path package that can be reached is visited (a folder once), however deep the chain, and a path package of a path
// package that stands outside the copy is refused.
// Done in the copy of the commit and in the copy of the spec base, whether or not any packages are copied.
export function refuseUnsafeBuildFolders(cleanRoot, leanRoot) {
  const seen = new Set();
  // The folder the names lead to, and whether it is there: a name that is not there ends the walk, and the rest of the names are
  // taken as they are written (there is no link to look for below a folder that does not exist).
  const walk = (start, parts, what) => {
    let current = start;
    let exists = true;
    for (const part of parts) {
      if (part === '' || part === '.') continue;
      if (part === '..') { current = path.dirname(current); continue; }
      current = path.join(current, part);
      if (!exists) continue;
      let stat = null;
      try { stat = fs.lstatSync(current); } catch { exists = false; }
      if (stat?.isSymbolicLink()) refuse('build-folder-unsafe', `${path.relative(cleanRoot, current) || '.'} in the copy of the commit is a link, among the folders that lead to ${what}, where Lake writes its output; no build ran`);
    }
    return { at: current, exists };
  };
  const project = walk(cleanRoot, path.relative(cleanRoot, leanRoot).split(path.sep), 'the Lean project').at;
  const packagesOf = (folder, depth) => {
    if (folder === null || seen.has(folder)) return;
    seen.add(folder);
    let listed = [];
    try { listed = JSON.parse(fs.readFileSync(path.join(folder, 'lake-manifest.json'), 'utf8')).packages ?? []; } catch { /* no manifest, or one that the package check refuses */ }
    for (const item of listed.filter((entry) => entry?.type === 'path')) {
      const dir = String(item.dir ?? '.');
      const raw = path.isAbsolute(dir) ? path.relative(folder, dir) : dir;
      const { at: target, exists } = walk(folder, raw.split(/[\\/]/), `the path package ${item.name}`);
      if (target === cleanRoot || target.startsWith(`${cleanRoot}${path.sep}`)) { if (exists) packagesOf(target, depth + 1); }
      // A path package of the project itself that leaves the copy is refused by the package check, with its own message.
      else if (depth > 0) refuse('build-folder-unsafe', `the path package ${item.name}, named by a path package of the commit, is at ${item.dir}, which is outside the copy of the commit; no build ran`);
    }
  };
  packagesOf(project, 0);
}

// Everything between the clean copy and the build: the prebuilt packages must be the manifest's revisions, the
// work folder must have room for their copies, and Lake must find the dependencies built.
function preparePackages({ root, below, packages, cleanRoot, leanRoot, work, copies, timeoutSeconds }) {
  refuseUnsafeBuildFolders(cleanRoot, leanRoot);
  refuseLinksUnderLake(cleanRoot);
  const manifest = readManifest(leanRoot);
  const source = packages ? path.resolve(packages) : path.join(root, below, '.lake', 'packages');
  const revisions = manifest.length === 0 ? {} : checkPackages({ packages: manifest, source, cleanRoot, leanRoot });
  const destination = path.join(leanRoot, '.lake', 'packages');
  // Only a package fetched into the packages folder is copied; a path package is built from the commit itself.
  const fetched = manifest.some((item) => item.type !== 'path');
  const copy = fetched ? copyPackages(source, destination, { within: cleanRoot, work, copies }) : 'none';
  const env = { ...gitEnvironment(), LEAN_NUM_THREADS: '2' };
  const lakeVersion = (spawnSync('lake', ['--version'], { cwd: leanRoot, encoding: 'utf8', env }).stdout ?? '').split('\n')[0].trim();
  const files = leanFiles(leanRoot);
  // Dependencies must be up to date before the build; only the project's own modules may be missing.
  const preflightLog = path.join(work, 'preflight.log');
  const preflight = runLake(['build', '--no-build', '--no-ansi'], { cwd: leanRoot, env, log: preflightLog, timeoutSeconds: 1800 });
  const preflightText = fs.readFileSync(preflightLog, 'utf8');
  const sourceOf = lakeSourceOf({ leanRoot, env, work, timeoutSeconds });
  const owns = ownership({ leanRoot, files: files.files, sourceOf });
  const stale = dependencyTargets(readLog(preflightText).failedTargets, declaredTargets(leanRoot), owns);
  if (stale.length > 0) refuse('dependencies-not-prebuilt', `Lake would have to build ${stale.slice(0, 5).join(', ')}${stale.length > 5 ? ` and ${stale.length - 5} more` : ''}, which are not prebuilt in ${source}; no build ran`);
  return { source, revisions, fetched, copy, env, lakeVersion, files, sourceOf, owns, preflightText, preflightStatus: preflight.status, preflightEnded: { signal: preflight.signal, timedOut: preflight.timedOut } };
}

// The stateless spec-stage check (--spec-only): see "the spec-stage check" above. It writes no receipt and no
// log outside the clean copy, and its result is not shaped like a receipt, so nothing can mistake it for an
// acceptance.
// The preflight (lake build --no-build) of a spec-only check is read like the build: every line is read as it stands, and
// a warning or an error in it fails the check. A project that is not built yet is what the preflight is for, and Lake
// answers that with a non-zero exit, a progress line and the reason for each target that is not up to date, then a list of
// them. That answer is left out only when it is whole: at least one target is named as out of date, and every target in
// the list is one of them. The exit status is excused only then, so an exit that nothing explains (a Lake that failed for
// another reason, a signal, a timeout) fails the check as well.
const PREFLIGHT_BUILT = /^[^\s\w]\s\[\d+\/\d+\]\s(?:Built|Replayed)\s\S+(?:\s\([\d.]+m?s\))?$/;
const PREFLIGHT_MISSING = /^[^\s\w]\s\[\d+\/\d+\]\sBuilding\s(\S+)(?:\s\([\d.]+m?s\))?$/;
const PREFLIGHT_BULLET = /^- (\S+)$/;
const PREFLIGHT_OUT_OF_DATE = 'error: target is out-of-date and needs to be rebuilt';
const PREFLIGHT_HEADER = 'Some required targets logged failures:';
const PREFLIGHT_FAILED = 'error: build failed';
// Only a line that is exactly one of these, from its first character to its last, is left out, and only when the whole
// answer holds: a preflight that was killed or timed out (a signal, a timeout, or a status that says so) is never excused,
// whatever it printed; the summary is one block, read in order: the header once, one bullet for each target (un-indented,
// each target once), then, in the Lake versions that print it, "error: build failed" as the last line that is not blank, and
// nothing else in it or after it
// (an extra, indented or annotated bullet, a second header, a line out of order, anything appended, fails the whole
// answer); the targets named out of date, each by its progress line and its reason, are the targets of the bullets; and
// every one of those targets is a module or a target of the project itself (owns).
export function preflightProblems({ text, status, signal = null, timedOut = false, leanRoot, owns = () => false }) {
  const lines = text.split('\n');
  const missing = new Set();
  for (let index = 0; index < lines.length; index += 1) {
    const found = PREFLIGHT_MISSING.exec(lines[index]);
    if (found && lines[index + 1] === PREFLIGHT_OUT_OF_DATE) missing.add(found[1]);
  }
  const headers = lines.flatMap((line, index) => (line === PREFLIGHT_HEADER ? [index] : []));
  const bullets = [];
  let summary = null;
  if (headers.length === 1) {
    let at = headers[0] + 1;
    for (let found; at < lines.length && (found = PREFLIGHT_BULLET.exec(lines[at])); at += 1) bullets.push(found[1]);
    // A --no-build run ends its answer at the list (Lake 5.0.0 on Lean 4.35.0 and 4.36.0, exit status 3); the last line
    // "error: build failed", which a build that failed ends with, is accepted there as well, and nothing else is.
    const last = bullets.length > 0 && lines[at] === PREFLIGHT_FAILED ? at : at - 1;
    if (bullets.length > 0 && lines.slice(last + 1).every((line) => line.trim() === '')) summary = { from: headers[0], to: last };
  }
  // A line shaped like a bullet outside the block belongs to no summary: the answer is not whole.
  const stray = lines.some((line, index) => /^\s*-\s/.test(line) && !(summary !== null && index > summary.from && index <= summary.to));
  const ended = signal !== null || timedOut || status >= 128;
  const explained = !ended && !stray && status !== 0 && summary !== null && missing.size > 0
    && bullets.length === missing.size && new Set(bullets).size === missing.size && bullets.every((name) => missing.has(name))
    && dependencyTargets([...missing], new Set(), owns).length === 0;
  const excused = (line, index) => PREFLIGHT_BUILT.test(line)
    || (explained && ((index >= summary.from && index <= summary.to)
      || (line === PREFLIGHT_OUT_OF_DATE && PREFLIGHT_MISSING.test(lines[index - 1] ?? '')) || (PREFLIGHT_MISSING.test(line) && lines[index + 1] === PREFLIGHT_OUT_OF_DATE)));
  const rest = lines.filter((line, index) => line.trim() !== '' && !excused(line, index)).join('\n');
  const { problems } = specOnlyLogProblems({ text: rest, leanRoot, stubs: new Map() });
  if (status !== 0 && !explained) {
    const why = ended ? `it was ${timedOut ? 'stopped at its time limit' : 'ended by a signal'}` : 'its output does not say that only targets of the project are not built yet, each listed once under the header';
    problems.unshift({ kind: 'preflight-failed', file: null, line: null, statement: null, detail: `lake build --no-build exited with status ${status}, and ${why}` });
  }
  return problems;
}

// ---- the declaration freeze gate -----------------------------------------------------------
//
// In the review-fix loop of the spec stage an agent may change only the declarations that a ruled finding names. The gate
// compares two commits as git holds them, byte for byte, and needs no build: nothing is stripped or normalized, so a changed
// space or comment counts. Each changed Lean file is cut into declarations and the text around them, with no byte left
// out, and every piece must be the same unless the verified finding ledger lets that declaration change. A file that
// cannot be cut with certainty fails.
//
// What the ledger proves. `evidenceDigest` shows only that the ledger agrees with itself: whoever can write the file can
// compute it again. So a gate run inside the sandbox catches mistakes and drift, and it does not stop a worker that writes
// itself a ruling. That is what `expectedLedgerSha256` is for: the host takes it from its own state, where no sandbox writes.

export const FINDINGS_LEDGER_SCHEMA = 'fvs/spec-findings-ledger';
// The domains that only the owner decides, for the sandbox-to-host boundary as well.
export const OWNER_DOMAINS = ['intent-modelling', 'security-classification', 'github-write', 'review-waiver'];
// What each kind of ruling can be about. A council rules in the first domain only, and only a spec-edit lets a declaration change.
const TECHNICAL_DOMAIN = 'technical-spec-edit';
const RULING_DOMAINS = { 'spec-edit': [TECHNICAL_DOMAIN, 'intent-modelling'], 'keep-open': [TECHNICAL_DOMAIN, ...OWNER_DOMAINS], 'intent-clarification': ['intent-modelling'] };
// A second line of defence behind the domain: words in the scope of a council ruling that belong to the owner.
const OWNER_SCOPE = /intent|model(?:l)?ing|security|github|waiv|exempt|skip|bypass/i;
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
// A time that exists: 31 February reads back as a day of March.
const isUtcTime = (value) => typeof value === 'string' && UTC_TIME.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 19) === value.slice(0, 19);
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// The boundary checks the ids of a seat request with this same pattern.
export const FINDING_ID = /^F-[1-9]\d*$/;
// Control characters, line breaks and characters that change the direction of the text around them.
const UNSAFE_LINE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const oneLine = (value) => typeof value === 'string' && value !== '' && value === value.trim() && !UNSAFE_LINE.test(value);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const leanPath = (value) => oneLine(value) && value.endsWith('.lean') && !value.includes('\\') && !/^[A-Za-z]:/.test(value)
  && value.split('/').every((part) => part !== '' && part !== '.' && part !== '..' && part.toLowerCase() !== '.git');

export const findingsEvidenceDigest = ({ freezeBase, baseTreeSha, roundCap, findings }) => sha256(canonicalJson({ freezeBase, baseTreeSha, roundCap, findings }));

// A ledger that passed every check, with the digest that a host pins (of its content, whatever the order of its keys).
// `input` is the text of the file or the parsed object. The expected values come from the caller, never from the ledger.
export function validateFindingsLedger(input, { expectedFreezeBase, expectedBaseTreeSha, expectedLedgerSha256 } = {}) {
  const invalid = (message) => refuse('findings-ledger-invalid', `the finding ledger ${message}`);
  let ledger = input;
  if (typeof input === 'string' || Buffer.isBuffer(input)) {
    try { ledger = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(input))); } catch { invalid('is not UTF-8 JSON'); }
  }
  const exact = (value, keys, what) => {
    if (!isObject(value)) invalid(`has ${what} that is not an object`);
    const missing = keys.filter((key) => !Object.hasOwn(value, key));
    const extra = Object.keys(value).filter((key) => !keys.includes(key));
    if (missing.length + extra.length > 0) invalid(`has ${what} ${missing.length > 0 ? `without ${missing.join(', ')}` : `with the unknown field ${JSON.stringify(extra[0])}`}`);
  };
  exact(ledger, ['schema', 'schemaVersion', 'freezeBase', 'baseTreeSha', 'evidenceDigest', 'roundCap', 'findings'], 'a top level');
  if (ledger.schema !== FINDINGS_LEDGER_SCHEMA || ledger.schemaVersion !== 1) invalid(`is not a ${FINDINGS_LEDGER_SCHEMA} version 1 file`);
  for (const key of ['freezeBase', 'baseTreeSha']) if (typeof ledger[key] !== 'string' || !FULL_SHA.test(ledger[key])) invalid(`needs a full lower-case git id as ${key}`);
  if (!Number.isSafeInteger(ledger.roundCap) || ledger.roundCap < 1 || ledger.roundCap > 100) invalid('needs a whole number from 1 to 100 as roundCap');
  if (!Array.isArray(ledger.findings)) invalid('needs a list as findings');
  const ids = new Set();
  for (const finding of ledger.findings) {
    exact(finding, ['id', 'severity', 'status', 'file', 'declaration', 'requestedAction', 'ruling'], 'a finding');
    if (typeof finding.id !== 'string' || !FINDING_ID.test(finding.id)) invalid('has a finding whose id is not F- and a number from 1');
    if (ids.has(finding.id)) invalid(`has two findings with the id ${finding.id}`);
    ids.add(finding.id);
    const bad = (message) => invalid(`has a finding ${finding.id} ${message}`);
    if (!['BLOCKER', 'MAJOR', 'MINOR'].includes(finding.severity)) bad('whose severity is not BLOCKER, MAJOR or MINOR');
    if (!['active', 'resolved', 'open'].includes(finding.status)) bad('whose status is not active, resolved or open');
    if (!leanPath(finding.file)) bad('whose file is not a plain .lean path from the root of the repository');
    if (!oneLine(finding.declaration) || normalName(finding.declaration) === null) bad('whose declaration is not a plain Lean name');
    if (!oneLine(finding.requestedAction)) bad('whose requestedAction is not one trimmed line of plain text');
    const { ruling } = finding;
    if (ruling === null) continue;
    exact(ruling, ['by', 'decisionId', 'domain', 'scope', 'kind', 'at'], `a ruling of ${finding.id}`);
    if (!['owner', 'council'].includes(ruling.by)) bad('with a ruling by neither the owner nor a council');
    if (!['spec-edit', 'keep-open', 'intent-clarification'].includes(ruling.kind)) bad('with a ruling whose kind is not spec-edit, keep-open or intent-clarification');
    if (!oneLine(ruling.decisionId) || !oneLine(ruling.scope)) bad('with a ruling whose decisionId or scope is not one trimmed line of plain text');
    if (!isUtcTime(ruling.at)) bad('with a ruling whose at is not an ISO date and time in UTC, such as 2026-12-01T09:00:00Z');
    if (![TECHNICAL_DOMAIN, ...OWNER_DOMAINS].includes(ruling.domain)) bad(`with a ruling whose domain is not ${TECHNICAL_DOMAIN} or one of ${OWNER_DOMAINS.join(', ')}`);
    if (ruling.by === 'council' && (ruling.domain !== TECHNICAL_DOMAIN || ruling.kind === 'intent-clarification' || OWNER_SCOPE.test(ruling.scope))) {
      bad(`with a council ruling about what only the owner decides (${OWNER_DOMAINS.join(', ')})`);
    }
    if (!RULING_DOMAINS[ruling.kind].includes(ruling.domain)) bad(`with a ${ruling.kind} ruling in the domain ${ruling.domain}, which must be one of ${RULING_DOMAINS[ruling.kind].join(', ')}`);
  }
  const digest = findingsEvidenceDigest(ledger);
  if (ledger.evidenceDigest !== digest) invalid(`has an evidenceDigest that does not match its content, which gives ${digest}`);
  if (expectedFreezeBase !== undefined && ledger.freezeBase !== expectedFreezeBase) invalid(`is for the freeze base ${ledger.freezeBase}, not for ${expectedFreezeBase}`);
  if (expectedBaseTreeSha !== undefined && ledger.baseTreeSha !== expectedBaseTreeSha) invalid(`names the tree ${ledger.baseTreeSha}, but the freeze base has the tree ${expectedBaseTreeSha}`);
  const ledgerSha256 = sha256(canonicalJson(ledger));
  if (expectedLedgerSha256 !== undefined && ledgerSha256 !== expectedLedgerSha256) invalid(`has the digest ${ledgerSha256}, not the pinned ${expectedLedgerSha256}`);
  return { ledger, ledgerSha256 };
}

// Whether a finding lets its declaration change: it is active, it is a blocker or a major one, and its ruling is a spec-edit.
const allowsEdit = (finding) => finding.status === 'active' && finding.severity !== 'MINOR' && finding.ruling?.kind === 'spec-edit';

const FREEZE_KEYWORDS = new Set(['theorem', 'lemma', 'def', 'abbrev', 'axiom', 'instance', 'opaque', 'structure', 'inductive', 'coinductive', 'class', 'recall']);
// The declarations that state something and can have a proof. At the round cap an open one keeps its statement with sorry.
const STATEMENTS = new Set(['theorem', 'lemma', 'recall']);
const DECLARATION_MODIFIER = new RegExp(`(?<!${ID_CHAR})(?:${MODIFIER}|local|scoped)$`, 'u');
// Words that start a command. shortcut: a command that the project defines itself is told only at the left edge of the declaration, by
// a % at its end or by its family; ask Lean for the end of each declaration when a project needs more.
const COMMAND_WORDS = new Set(`theorem lemma def abbrev axiom instance opaque structure inductive coinductive class recall example namespace section end
  variable universe attribute notation notation3 macro_rules macro syntax elab_rules elab mutual import export initialize builtin_initialize alias
  run_cmd run_elab run_meta infixl infixr infix prefix postfix omit include simproc dsimproc simproc_decl dsimproc_decl declare_syntax_cat
  declare_config_elab declare_simp_like_tactic register_simp_attr register_option register_label_attr add_decl_doc seal unseal irreducible_def
  suppress_compilation unsuppress_compilation assert_not_exists assert_exists compile_inductive compile_def library_note unif_hint
  grind_pattern init_grind_norm binder_predicate gen_injective_theorems initialize_simps_projections extend_docs proof_wanted with_weak_namespace
  init_quot docs_to_verso deprecated_module deprecated_syntax unlock_limits register_tactic_tag tactic_extension recommended_spelling
  register_error_explanation assert_not_imported recall? variable? initialize_simps_projections? mk_iff_of_inductive_prop
  cbv_simproc cbv_simproc_decl simproc_pattern dsimproc_pattern grind_propagator norm_cast_add_elim end_local_scope set_library_suggestions
  test_extern library_note2 add_aesop_rules erase_aesop_rules insert_to_additive_translation
  reset_grind_attrs grind_annotated open_locale`.split(/\s+/));
// Lean and Mathlib name whole families of commands like this, and a project can add more. A plain name of this form in the code of a
// declaration is refused with them, because the text does not tell the two apart; a dotted one (ledger.register_user) is a name.
const COMMAND_FAMILY = /^(?:register|declare|builtin)_[^.]+$/;
// These families are also how functions are named (reset_counter), so they count only at the start of a line, and not where the
// line above ends in something that still needs a term. add_ is no family: too many lemmas are called add_comm and the like.
const LINE_FAMILY = /^(?:reset|grind)_/;
const NEEDS_TERM = /(?:[([{⟨,=→←↦▸]|<\||=>)$/u;
// A command such as gen_injective_theorems% has an underscore and ends in %. In n% 2, n%2, n%m and n%(m + 1) the % is the operator.
const PERCENT_WORD = /^[a-z][a-z0-9]*_[a-z0-9_]+$/;
const PERCENT_OPERAND = /^%(?:[\p{L}\p{N}_(↑]|[ \t]*\d)/u;
// Words that start a command only where they start a line: a modifier, and words that are plain names elsewhere (a binder can be
// called module). A deriving clause belongs to its structure, and the word instance gives the command deriving instance away.
const LINE_STARTERS = new Set([...MODIFIER.split('|'), 'local', 'scoped', 'module', 'prelude', 'greatest_fixpoint', 'least_fixpoint']);
// Words that may start a line at the left edge of a declaration and still belong to it.
const CONTINUES = new Set(['where', 'termination_by', 'decreasing_by', 'partial_fixpoint', 'inductive_fixpoint', 'coinductive_fixpoint', 'by', 'with', 'then', 'else', 'do', 'fun']);
const NAME_TOKEN = new RegExp(NAME, 'gu');
// The first word of a line, after the attributes that stand before it.
const LINE_WORD = new RegExp(String.raw`^[^\S\n]*(?:@\[[^\]]*\]\s*)*(${NAME_PART})(\.?)`, 'u');
const HAS_IN = new RegExp(IN_WORD, 'u');

// Where the declaration whose keyword stands at `at` starts: before its modifiers, its attributes and its docstring.
function declarationStart(solid, docs, at) {
  let start = at;
  for (;;) {
    let end = start;
    while (end > 0 && /\s/.test(solid[end - 1])) end -= 1;
    const doc = docs.filter(([from, to]) => from >= end && to <= start).at(-1);
    if (doc) return { start: doc[0], doc };
    if (solid[end - 1] === ']') {
      let open = end - 1;
      for (let depth = 1; depth > 0 && open > 0;) { open -= 1; if (solid[open] === ']') depth += 1; else if (solid[open] === '[') depth -= 1; }
      if (solid[open - 1] !== '@') return { start, doc: null };
      start = open - 1;
      continue;
    }
    const modifier = DECLARATION_MODIFIER.exec(solid.slice(Math.max(0, end - 40), end));
    if (!modifier) return { start, doc: null };
    start = end - modifier[0].length;
  }
}

// A Lean file as pieces that cover it from the first byte to the last: text, declaration, text, ..., text. A piece also keeps
// its code (`solid`: comments blank, literals filled), so that bytes that did not change but now stand inside a comment
// count as changed. An unnamed instance and an example have no name to rule on, so they belong to the text around.
function freezePieces(bytes) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return { problem: 'it is not UTF-8' }; }
  const scan = scanSpecSource(text);
  if (scan.unclosed) return { problem: 'a comment, a string or a quoted name in it is not closed' };
  let solid = '';
  let copied = 0;
  for (const [from, to] of scan.literals) { solid += scan.code.slice(copied, from) + text.slice(from, to).replace(/[^\n]/g, '"'); copied = to; }
  solid += scan.code.slice(copied);
  const piece = (from, to, more = {}) => ({ from, to, text: text.slice(from, to), solid: solid.slice(from, to), ...more });
  const pieces = [];
  const names = new Set();
  let at = 0;
  const heads = scan.segments.map((segment) => declarationStart(solid, scan.docs, segment.keywordAt));
  for (const [index, segment] of scan.segments.entries()) {
    if (!FREEZE_KEYWORDS.has(segment.keyword)) continue;
    const line = scan.lineAt(segment.keywordAt);
    if (segment.name === null && segment.keyword === 'instance') continue;
    if (segment.name === null || segment.qualified === null || (segment.keyword === 'class' && ['inductive', 'abbrev'].includes(segment.name))) return { problem: `the name of the ${segment.keyword} at line ${line} cannot be read` };
    if (names.has(segment.qualified)) return { problem: `${segment.qualified} is declared twice, the second time at line ${line}` };
    names.add(segment.qualified);
    const { start, doc } = heads[index];
    const next = index + 1 < heads.length ? heads[index + 1].start : text.length;
    let end = next;
    while (/\s/.test(solid[end - 1])) end -= 1;
    const lineEnd = text.indexOf('\n', end);
    end = Math.min(lineEnd < 0 ? text.length : lineEnd, next);
    // The whole line break stays in the text around, so an edit that a ruling allows cannot turn a CRLF into a LF.
    while (text[end - 1] === '\r') end -= 1;
    const indent = /[ \t]*$/.exec(text.slice(text.lastIndexOf('\n', start - 1) + 1, start))[0];
    pieces.push(piece(at, start), piece(start, end, { name: segment.qualified, keyword: segment.keyword, keywordAt: segment.keywordAt, nameEnd: segment.nameEnd, doc, indent }));
    at = end;
  }
  pieces.push(piece(at, text.length));
  return { text, scan, pieces, declarations: new Map(pieces.filter((item) => item.name).map((item) => [item.name, item])) };
}

// What stands in a stretch of code beyond the one command that it should hold, or null. Lean needs no line break before a
// command, so a second one is looked for anywhere, and a line at the left edge must not start with a word that could be one.
function foreignCode({ text, scan }, from, to, { edge = -1 } = {}) {
  const code = scan.code.slice(from, to);
  const raw = text.slice(from, to);
  for (const { 0: word, index } of code.matchAll(NAME_TOKEN)) {
    if (COMMAND_WORDS.has(word) || COMMAND_FAMILY.test(word)) return `the command word ${word}`;
    const after = index + word.length;
    if (code[after] === '%' && PERCENT_WORD.test(word) && !PERCENT_OPERAND.test(code.slice(after))) return `the command word ${word}% (put a blank before a % that is the operator)`;
    if ((word === 'open' || word === 'set_option') && !HAS_IN.test(code.slice(index).split('\n', 1)[0])) return `${word} without an in on its line`;
  }
  const hash = /#[a-z_]{2,}(?!\[)/.exec(code);
  if (hash) return `the command ${hash[0]}`;
  if (ENDS_IN_IN.test(code)) return 'an in at its end, which governs the next command';
  // Quotes inside the braces of an interpolated string can pair up differently for Lean than for this reader.
  if (scan.literals.some(([start, end]) => start >= from && end <= to && text[start - 1] === '!' && text.slice(start, end).includes('{'))) return 'an interpolated string, whose end this check cannot tell';
  for (let start = code.indexOf('\n') + 1; start > 0; start = code.indexOf('\n', start) + 1) {
    const [head, word, dot] = LINE_WORD.exec(code.slice(start)) ?? [];
    if (!word) continue;
    // A comment before the word does not indent it, and one that started on a line above hides where the word stands.
    const before = raw.slice(start, start + head.length);
    const close = before.indexOf('-/');
    const blank = close >= 0 && !before.slice(0, close).includes('/-') ? 0 : /^\s*/.exec(before)[0].length;
    const above = code.slice(0, start).trimEnd();
    // Comments and literals are both blank in the code; only a literal is the term that the line above needs.
    const needsTerm = NEEDS_TERM.test(above) && !scan.literals.some(([open]) => open >= from + above.length && open < from + start);
    const family = LINE_FAMILY.test(word) && dot === '' && !needsTerm;
    if (edge >= 0 && (family || LINE_STARTERS.has(word))) return `a line that starts with ${word}, which can start another command`;
    if (blank <= edge && !CONTINUES.has(word)) return `a line that starts with ${word} at the left edge (indent it if it belongs to the declaration)`;
  }
  return null;
}
const indentAt = ({ text }, at) => /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', at - 1) + 1))[0].length;
// From the end of its name on: a theorem can be called register_user_spec.
const foreignInDeclaration = (file, item) => foreignCode(file, item.nameEnd, item.to, { edge: indentAt(file, item.from) });

// Whether the proof of a statement holds sorry. Only the text after the := of the proof counts, so a sorry in the statement and a
// binder called sorry' do not. Where a let or the like stands before the first :=, the proof is told by its end instead.
const SORRY = String.raw`(?<!${ID_CHAR})(?<![\p{L}\p{N}\x60])sorry(?!${ID_CHAR})(?![\p{L}\p{N}])`;
const HAS_SORRY = new RegExp(SORRY, 'u');
const ENDS_IN_SORRY = new RegExp(String.raw`:=\s*(?:by\s+)?${SORRY}\s*$`, 'u');
const WHERE_WORD = new RegExp(`(?<!${ID_CHAR})where(?!${ID_CHAR})`, 'u');
// The proof ends where a where starts: what follows are declarations of their own, and a sorry in one of them stubs only that one.
function isStubbed({ scan }, item) {
  const where = scan.code.slice(item.nameEnd, item.to).search(WHERE_WORD);
  const to = where < 0 ? item.to : item.nameEnd + where;
  const { at, binds } = assignAt(scan.code, item.nameEnd, to);
  return at >= 0 && !binds ? HAS_SORRY.test(scan.code.slice(at + 2, to)) : ENDS_IN_SORRY.test(scan.code.slice(item.nameEnd, to));
}

// The marker of an unresolved finding: a line of its own in the docstring of the declaration.
const OPEN_MARKER = /(?:^|\n)[ \t]*open: (F-[1-9]\d*)(?=[ \t]*(?:\r?\n|$))/g;
const ANY_MARKER = /(?<!\w)open:\s*F-\d+/gi;
const docOf = (item) => (item.doc ? item.text.slice(3, item.doc[1] - item.from - 2) : '');
const markersOf = (item) => [...docOf(item).matchAll(OPEN_MARKER)].map((match) => match[1]);
// A declaration as it is without the lines of these markers, with every other byte kept: one line of the docstring for each, and
// for a docstring that is only a marker the docstring with its line.
function withoutMarkers(item, ids) {
  if (!item.doc) return item.text;
  let doc = docOf(item);
  const rest = item.text.slice(item.doc[1] - item.from);
  const lineBreak = new RegExp(`^\\r?\\n${item.indent}`);
  for (const id of ids) {
    if (doc === ` open: ${id} ` && lineBreak.test(rest)) return rest.replace(lineBreak, '');
    const line = new RegExp(`\\r?\\n[ \\t]*open: ${id}(?=[ \\t]*(?:\\r?\\n|$))`);
    doc = line.test(doc) ? doc.replace(line, '') : doc.replace(new RegExp(`^([ \\t]*)open: ${id}\\r?\\n`), '$1');
  }
  return `/--${doc}-/${rest}`;
}

// Whether every declaration outside the ruled findings, and all the text around the declarations, is what it was at the freeze
// base, and whether the markers in the source and the ledger agree. Pure: `base` and `head` map each path to
// { mode, blob, bytes }, as freezeTrees reads them.
export function verifyDeclarationFreeze({ base, head, ledger: given, freezeBase, baseTreeSha, expectedLedgerSha256 }) {
  const problems = [];
  const edited = [];
  const add = (kind, file, statement, detail) => problems.push({ kind, file, line: null, statement, detail: statement === null ? detail : `${statement}: ${detail}` });
  const result = (details = {}) => ({ ok: problems.length === 0, freezeBase, baseTreeSha, ledgerSha256: null, roundCap: null, openFindings: [], ...details, edited, problems });
  let checked;
  try { checked = validateFindingsLedger(given, { expectedFreezeBase: freezeBase, expectedBaseTreeSha: baseTreeSha, expectedLedgerSha256 }); } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    add(error.code, null, null, error.message);
    return result();
  }
  const { ledger, ledgerSha256 } = checked;
  const byId = new Map(ledger.findings.map((finding) => [finding.id, finding]));

  const parsed = new Map();
  const parse = (side, rel) => {
    const key = `${side === base ? 'base' : 'head'}:${rel}`;
    if (!parsed.has(key)) {
      const entry = side.get(rel);
      const file = entry?.bytes ? freezePieces(entry.bytes) : null;
      if (file?.problem) add('ambiguous-declaration-boundary', rel, null, `the declarations of this file at the ${side === base ? 'freeze base' : 'head'} cannot be told apart: ${file.problem}`);
      parsed.set(key, file);
    }
    return parsed.get(key);
  };

  // The one declaration that each finding names, by its full name or by the end of it, in the file at either commit.
  const targets = new Map();
  for (const finding of ledger.findings) {
    const wanted = normalName(finding.declaration);
    const root = wanted.startsWith('_root_.') ? wanted.slice('_root_.'.length) : null;
    const names = new Set([base, head].flatMap((side) => [...(parse(side, finding.file)?.declarations?.keys() ?? [])]));
    const found = [...names].filter((name) => (root === null ? name === wanted || name.endsWith(`.${wanted}`) : name === root));
    if (found.length === 1) targets.set(finding.id, found[0]);
    else if (found.length > 1 && finding.status !== 'resolved') add('ambiguous-finding-target', finding.file, null, `${finding.id} names ${finding.declaration}, which could be ${found.join(' or ')}; write the full name`);
  }
  const findingsOf = (rel, name) => ledger.findings.filter((finding) => finding.file === rel && targets.get(finding.id) === name);
  const mayEdit = (rel, name) => findingsOf(rel, name).some(allowsEdit);
  const unauthorized = (rel, name, kind, detail) => {
    if (mayEdit(rel, name)) add(kind, rel, name, detail);
    else if (findingsOf(rel, name).some((finding) => finding.status === 'active')) add('unruled-finding-edit', rel, name, `${detail}, and its active finding is not a BLOCKER or MAJOR one with an owner or council ruling that allows an edit`);
    else add(kind, rel, name, `${detail}, and no active finding with a ruling names it`);
  };
  // A declaration that may change is read at both commits, also when it is gone at the head: what else stands inside it at
  // the freeze base would otherwise go or change with it.
  const bounded = new Set();
  const checkBoundary = (rel, file, item) => {
    if (bounded.has(item)) return;
    bounded.add(item);
    const foreign = foreignInDeclaration(file, item);
    if (foreign) add('ambiguous-declaration-boundary', rel, item.name, `the end of this declaration at the ${parsed.get(`base:${rel}`) === file ? 'freeze base' : 'head'} cannot be told: it holds ${foreign}`);
  };
  const changed = (rel, name, ...sides) => {
    for (const [file, item] of sides) checkBoundary(rel, file, item);
    edited.push({ file: rel, declaration: name });
  };

  const compareFile = (rel, was, now) => {
    const names = (file) => [...file.declarations.keys()];
    const common = names(was).filter((name) => now.declarations.has(name));
    if (common.join('\n') !== names(now).filter((name) => was.declarations.has(name)).join('\n')) {
      add('unauthorized-context-edit', rel, null, 'the declarations of this file are in another order than at the freeze base');
      return;
    }
    // The pieces between two declarations that both commits have. `gone` are the declarations that only this side has there.
    const slots = (file, other) => {
      const list = [{ texts: [], gone: [] }];
      for (const item of file.pieces) {
        if (!item.name) list.at(-1).texts.push(item);
        else if (other.declarations.has(item.name)) list.push({ texts: [], gone: [] });
        else list.at(-1).gone.push(item);
      }
      return list;
    };
    const [before, after] = [slots(was, now), slots(now, was)];
    before.forEach((slot, index) => {
      const { texts, gone: added } = after[index];
      const refused = [slot.gone, added].map((items) => items.filter((item) => !mayEdit(rel, item.name)));
      if (refused[0].length + refused[1].length > 0) {
        // A declaration that went and one that came in the same place are one that was renamed: both names need a ruling.
        const pairs = Math.min(slot.gone.length, added.length);
        for (let k = 0; k < pairs; k += 1) unauthorized(rel, slot.gone[k].name, 'unauthorized-declaration-renamed', `it was renamed or replaced: ${added[k].name} stands in its place, and a rename needs a ruled finding for each of the two names`);
        for (const item of slot.gone.slice(pairs).filter((entry) => refused[0].includes(entry))) unauthorized(rel, item.name, 'unauthorized-declaration-deleted', 'it was deleted');
        for (const item of added.slice(pairs).filter((entry) => refused[1].includes(entry))) unauthorized(rel, item.name, 'unauthorized-declaration-added', 'it was added');
        return;
      }
      for (const item of added) changed(rel, item.name, [now, item]);
      for (const item of slot.gone) changed(rel, item.name, [was, item]);
      // Every byte around the declarations stays, blank lines as well. With as many declarations as before, each text keeps its
      // place too. Where one more came or went, the texts on its two sides together are what they were.
      const join = (items, key) => items.map((item) => item[key]).join('');
      const paired = slot.texts.length === texts.length;
      if (['text', 'solid'].some((key) => (paired ? slot.texts.some((item, k) => item[key] !== texts[k][key]) : join(slot.texts, key) !== join(texts, key)))) {
        const k = paired ? Math.max(0, slot.texts.findIndex((item, n) => item.text !== texts[n].text)) : -1;
        const diff = paired ? firstDifference(slot.texts[k].text, texts[k].text) : firstDifference(join(slot.texts, 'text'), join(texts, 'text'));
        add('unauthorized-context-edit', rel, null, `the text ${index === 0 ? 'before the first declaration' : `after ${common[index - 1]}`} changed (imports, open, namespaces, commands, comments and blank lines around declarations are frozen): was ${JSON.stringify(diff.was)}, now ${JSON.stringify(diff.now)}`);
      }
    });
    for (const name of common) {
      const [old, item] = [was.declarations.get(name), now.declarations.get(name)];
      if (old.text === item.text && old.solid === item.solid) continue;
      if (mayEdit(rel, name)) { changed(rel, name, [was, old], [now, item]); continue; }
      const ids = new Set(findingsOf(rel, name).map((finding) => finding.id));
      const [had, has] = [markersOf(old), markersOf(item)];
      const [went, came] = [had.filter((id) => !has.includes(id)), has.filter((id) => !had.includes(id))];
      if (went.length + came.length > 0 && [...went, ...came].every((id) => ids.has(id)) && withoutMarkers(old, went) === withoutMarkers(item, came)) continue;
      const diff = firstDifference(old.text, item.text);
      unauthorized(rel, name, 'frozen-declaration-changed', `its bytes differ from the freeze base (was ${JSON.stringify(diff.was)}, now ${JSON.stringify(diff.now)})`);
    }
  };

  // A whole file may come or go only when a ruled finding names every declaration in it, and when it holds nothing else but
  // imports and the commands that open and close scopes: any other command would come or go without a ruling.
  const FRAME = new Set(['import', 'open', 'namespace', 'section', 'end', 'variable', 'universe', 'mutual']);
  const wholeFile = (rel, file, kind, detail) => {
    const names = [...file.declarations.keys()];
    if (names.length === 0 || !names.every((name) => mayEdit(rel, name))) { add(kind, rel, null, `${detail}, and no active finding with a ruling names every declaration in it`); return; }
    for (const item of file.declarations.values()) changed(rel, item.name, [file, item]);
    const { segments, code } = file.scan;
    const items = [...file.declarations.values()];
    const ruled = new Set(items.map((item) => item.keywordAt));
    const stray = code.slice(0, Math.min(segments[0].start, items[0].from)).trim() !== '' || segments.some((segment) => !ruled.has(segment.keywordAt)
      && (!FRAME.has(segment.keyword) || foreignCode(file, segment.keywordAt + segment.keyword.length, segment.end, { edge: indentAt(file, segment.keywordAt) }) !== null));
    if (stray) add('unauthorized-context-edit', rel, null, `${detail}, and it holds more than the ruled declarations, imports and the commands that open and close scopes`);
  };

  // Two paths that some file system takes for one file (see foldPath): which of them is built is not told by the commit.
  for (const [side, where] of [[base, 'freeze base'], [head, 'head']]) {
    const seen = new Map();
    for (const rel of side.keys()) {
      const folded = foldPath(rel);
      if (seen.has(folded)) add('case-colliding-paths', rel, null, `at the ${where} this path and ${seen.get(folded)} differ only in case or in the Unicode form of a letter`);
      seen.set(folded, rel);
    }
  }
  for (const rel of [...new Set([...base.keys(), ...head.keys()])].sort()) {
    const [was, now] = [base.get(rel), head.get(rel)];
    if (was && now && was.blob === now.blob && was.mode === now.mode) continue;
    if (!was?.bytes && !now?.bytes) { add('frozen-file-changed', rel, null, 'this file decides what is built (a lakefile, the manifest, the toolchain, git attributes, a link or a submodule), and it differs from the freeze base'); continue; }
    if ((was && !was.bytes) || (now && !now.bytes) || (was && now && was.mode !== now.mode)) { add('frozen-file-changed', rel, null, 'the kind or the mode of this Lean file differs from the freeze base'); continue; }
    const [old, file] = [was ? parse(base, rel) : null, now ? parse(head, rel) : null];
    if (old?.problem || file?.problem) continue;
    if (!was) wholeFile(rel, file, 'unauthorized-file-added', 'this Lean file is not at the freeze base');
    else if (!now) wholeFile(rel, old, 'unauthorized-file-deleted', 'this Lean file was deleted');
    else compareFile(rel, old, file);
  }

  // Every marker in the source, in changed and unchanged files alike, belongs to an open finding of that very declaration.
  for (const [rel, entry] of [...head].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!entry.bytes || !new RegExp(ANY_MARKER.source, 'i').test(entry.bytes.toString('utf8'))) continue;
    const file = parse(head, rel);
    if (file.problem) continue;
    let structured = 0;
    for (const item of file.declarations.values()) {
      const ids = markersOf(item);
      structured += ids.length;
      for (const id of new Set(ids)) {
        if (ids.indexOf(id) !== ids.lastIndexOf(id)) add('open-marker-mismatch', rel, item.name, `its docstring says open: ${id} more than once`);
        const finding = byId.get(id);
        if (finding?.status !== 'open' || finding.file !== rel || targets.get(id) !== item.name) add('open-marker-mismatch', rel, item.name, `its docstring says open: ${id}, and the ledger has ${finding ? `${id} as ${finding.status} for ${finding.declaration} in ${finding.file}` : `no finding ${id}`}`);
      }
    }
    if ([...file.text.matchAll(ANY_MARKER)].length !== structured) add('open-marker-mismatch', rel, null, 'an open: F-N marker stands somewhere else than on a line of its own in the docstring of a named declaration');
  }
  const openFindings = ledger.findings.filter((finding) => finding.status === 'open');
  for (const { id, file: rel, declaration } of openFindings) {
    const file = parse(head, rel);
    if (file?.problem) continue;
    const item = file?.declarations.get(targets.get(id));
    if (!item) { add('open-marker-missing', rel, null, `${id} is open, and ${declaration} is not in this file at the head`); continue; }
    if (!markersOf(item).includes(id)) add('open-marker-missing', rel, item.name, `${id} is open, and the docstring has no line "open: ${id}"`);
    // Another command inside it would lend it its sorry. A definition has no proof: its frozen text and the marker are enough.
    checkBoundary(rel, file, item);
    if (STATEMENTS.has(item.keyword) && !isStubbed(file, item)) add('open-statement-not-stubbed', rel, item.name, `${id} is open, so this ${item.keyword} must keep its statement with := and sorry as its proof${item.keyword === 'recall' ? '; for a recall without a proof, name the theorem that it restates' : ''}`);
  }
  return result({ ledgerSha256, roundCap: ledger.roundCap, openFindings: openFindings.map((finding) => finding.id) });
}

// The files of each commit that the gate reads, by path from the root of the repository. `run(args, input)` runs git on the
// caller's object store and returns { status, stdout } with the output as bytes. Links, submodules and the files that
// decide what is built have no `bytes`, because they may not change at all. The names count as foldPath gives them, as they do for
// Lean and Lake on a file system without case.
const FREEZE_LEAN_FILE = /\.lean$/;
const FREEZE_BUILD_FILE = /(?:^|\/)(?:lakefile\.(?:toml|lean)|lake-manifest\.json|lean-toolchain|\.gitattributes)$/;
// One form for all the names that a file system may take for one. Upper case turns ſ into s and ß into ss, but it leaves ẞ, which only
// lower case turns into ß, so the folding runs until nothing changes.
function foldPath(rel) {
  let folded = rel.normalize('NFKD');
  for (let i = 0; i < 4; i += 1) {
    const next = folded.toLowerCase().toUpperCase().toLowerCase().normalize('NFKD');
    if (next === folded) break;
    folded = next;
  }
  return folded.normalize('NFC');
}
function freezeTrees(run, commits) {
  const trees = commits.map((commit) => {
    const listing = run(['ls-tree', '-r', '-z', '--full-tree', commit]);
    if (listing.status !== 0) refuse('commit-unreadable', `cannot list the files of ${commit}`);
    const tree = new Map();
    for (const line of listing.stdout.toString('utf8').split('\0').filter(Boolean)) {
      const tab = line.indexOf('\t');
      const [mode, , blob] = line.slice(0, tab).split(' ');
      const rel = line.slice(tab + 1);
      const regular = mode === '100644' || mode === '100755';
      const folded = foldPath(rel);
      const [lean, decides] = [FREEZE_LEAN_FILE.test(folded), FREEZE_BUILD_FILE.test(folded)];
      if (!regular || lean || decides) tree.set(rel, { mode, blob, lean: regular && lean && !decides });
    }
    return tree;
  });
  const wanted = [...new Set(trees.flatMap((tree) => [...tree.values()].filter((entry) => entry.lean).map((entry) => entry.blob)))];
  if (wanted.length === 0) return trees;
  const batch = run(['cat-file', '--batch'], `${wanted.join('\n')}\n`);
  if (batch.status !== 0) refuse('commit-unreadable', 'cannot read the Lean files of the two commits');
  const contents = new Map();
  let at = 0;
  for (const blob of wanted) {
    const lineEnd = batch.stdout.indexOf(10, at);
    const [id, type, length] = batch.stdout.toString('latin1', at, Math.max(lineEnd, at)).split(' ');
    if (id !== blob || type !== 'blob') refuse('commit-unreadable', `cannot read the file ${blob}`);
    contents.set(blob, batch.stdout.subarray(lineEnd + 1, lineEnd + 1 + Number(length)));
    at = lineEnd + 1 + Number(length) + 1;
  }
  for (const tree of trees) for (const entry of tree.values()) if (entry.lean) entry.bytes = contents.get(entry.blob);
  return trees;
}

// The gate on two commits of one object store.
export function checkDeclarationFreeze({ run, freezeBase, headSha, ledger, expectedLedgerSha256 }) {
  const id = (name) => { const shown = run(['rev-parse', '--verify', '--quiet', name]); return shown.status === 0 ? shown.stdout.toString('utf8').trim() : null; };
  const stopped = (kind, detail) => ({ ok: false, freezeBase, headSha, baseTreeSha: null, ledgerSha256: null, roundCap: null, openFindings: [], edited: [], problems: [{ kind, file: null, line: null, statement: null, detail }] });
  const baseTreeSha = id(`${freezeBase}^{tree}`);
  if (id(`${freezeBase}^{commit}`) !== freezeBase || baseTreeSha === null) return stopped('freeze-base-missing', `the freeze base ${freezeBase} is not a commit of this repository`);
  if (id(`${headSha}^{commit}`) !== headSha) return stopped('freeze-head-missing', `the head ${headSha} is not a commit of this repository`);
  if (run(['merge-base', '--is-ancestor', freezeBase, headSha]).status !== 0) return stopped('freeze-base-not-ancestor', `the freeze base ${freezeBase} is not in the history of ${headSha}`);
  const [base, head] = freezeTrees(run, [freezeBase, headSha]);
  return { headSha, ...verifyDeclarationFreeze({ base, head, ledger, freezeBase, baseTreeSha, expectedLedgerSha256 }) };
}

const checkoutGit = (top) => (args, input) => {
  const run = spawnSync('git', ['--no-optional-locks', '-C', top, ...args], { env: gitEnvironment(), input, maxBuffer: 256 * 1024 * 1024 });
  return { status: run.status, stdout: run.stdout };
};

function specOnlyCheck({ top, root, full, tree, sub, below, prefix, cleanRoot, leanRoot, work, layout, packages, timeoutSeconds, freeze }) {
  const head = gitTree(top, full, prefix, layout);
  const integrity = checkIntegrity({ base: null, head, layout, specOnly: true });
  const stage = specStageProblems(head, layout);
  const frozen = freeze ? checkDeclarationFreeze({ run: checkoutGit(top), headSha: full, ...freeze }) : null;
  const problems = [...(frozen?.problems ?? []), ...stage.problems, ...integrity.problems];
  const allowed = [];
  const verdict = (details = {}) => {
    const passed = problems.length === 0;
    const label = passed ? `spec check passed: ${stage.recalled.length} recalled statement${stage.recalled.length === 1 ? '' : 's'}, ${allowed.length} theorem${allowed.length === 1 ? '' : 's'} still proved by sorry`
      : `spec check failed: ${describeSpecProblem(problems[0])}${problems.length > 1 ? ` (and ${problems.length - 1} more)` : ''}`;
    const report = [label, `commit ${full}`, `tree ${tree}`, `recalled statements: ${stage.recalled.join(', ') || 'none'}`,
      `theorems proved by sorry for now: ${allowed.map((stub) => stub.name).join(', ') || 'none'}`,
      ...(frozen ? [`declaration freeze since ${frozen.freezeBase}: ${frozen.ok ? 'holds' : 'broken'} (finding ledger ${frozen.ledgerSha256 ?? 'not valid'})`] : []),
      ...problems.map((problem) => `not passed: ${problem.kind}: ${describeSpecProblem(problem)}`), 'no receipt and no build log were written'];
    return { ok: true, code: passed ? 'spec-passed' : 'spec-failed', specOnly: true, passed, label, commit: full, tree, leanRoot: path.join(sub, below) || '.', toolchain: toolchainOf(leanRoot),
      recalled: stage.recalled, stubs: allowed, problems, ...(frozen ? { freeze: frozen } : {}), ...details, report };
  };
  // The text alone can fail the commit, and then no build is run.
  if (problems.length > 0) return verdict();
  const prepared = preparePackages({ root, below, packages, cleanRoot, leanRoot, work, copies: 1, timeoutSeconds });
  const log = path.join(work, 'spec-build.log');
  const started = Date.now();
  const build = runLake(['build', '--no-ansi'], { cwd: leanRoot, env: prepared.env, log, timeoutSeconds });
  const seconds = Math.round((Date.now() - started) / 1000);
  const output = fs.readFileSync(log, 'utf8');
  // What the text proposed is narrowed to what Lean agrees on, and only then is the log read: a sorry is let through
  // only at a theorem that a recall resolves to in Lean. The warnings of the preflight count as well.
  const confirmation = build.status === 0 ? confirmStubs({ stage, ileans: readIleans(leanRoot), leanRoot, sourceOf: prepared.sourceOf }) : { stubs: new Map(), problems: [], confirmed: new Map() };
  problems.push(...confirmation.problems);
  problems.push(...preflightProblems({ text: prepared.preflightText, status: prepared.preflightStatus, ...prepared.preflightEnded, leanRoot, owns: prepared.owns }));
  const gate = specOnlyLogProblems({ text: output, leanRoot, stubs: confirmation.stubs });
  problems.push(...gate.problems);
  // Lean is asked about the type of every theorem that is in either set: the ones the log let through, and the ones whose
  // source has a sorry under a recall that Lean confirmed. The second set is the one that cannot be left to the log: a
  // sorry whose warning was suppressed, or reported elsewhere, would otherwise be neither checked nor counted, so a
  // confirmed sorry without its warning at the name of the theorem fails the check.
  const keyOf = (stub) => `${stub.file}:${stub.line}:${stub.column}`;
  const warned = new Map(gate.allowed.map((stub) => [keyOf(stub), stub]));
  const keyOfTheorem = new Map([...stage.stubTheorems].map(([key, { theorem }]) => [theorem, key]));
  const asked = new Map(warned);
  if (build.status === 0) {
    for (const claim of new Map(stage.claims.map((item) => [item.theorem, item])).values()) {
      if (!confirmation.confirmed.has(claim.theorem)) continue;
      const key = keyOfTheorem.get(claim.theorem);
      if (key !== undefined) asked.set(key, stage.stubs.get(key));
      if (key === undefined || !warned.has(key)) problems.push({ kind: 'sorry-warning-missing', file: claim.rel, line: claim.line, statement: null, detail: `the source of ${claim.theorem.name} has a sorry that a recall restates, and the build printed no sorry warning at the name of the theorem (it was suppressed or reported somewhere else), so the sorry is not counted` });
    }
  }
  const statements = asked.size > 0 && build.status === 0
    ? statementProblems({ stubs: asked, stubTheorems: stage.stubTheorems, confirmed: confirmation.confirmed, leanRoot, env: prepared.env, work, timeoutSeconds })
    : { stubs: warned, problems: [] };
  problems.push(...statements.problems);
  allowed.push(...[...statements.stubs].filter(([key]) => warned.has(key)).map(([, stub]) => stub));
  if (build.status !== 0) {
    problems.unshift({ kind: 'build-failed', file: null, line: null, statement: null, detail: `lake exited with status ${build.status}${gate.problems.length === 0 ? `: ${output.trim().split('\n').slice(-3).join(' | ').slice(0, 300)}` : ''}` });
  }
  const symlinks = checkSymlinks(cleanRoot, leanRoot, prepared.files.links);
  if (symlinks.hard.length > 0) problems.push({ kind: 'symlink', file: symlinks.hard[0], line: null, statement: null, detail: 'the commit has symbolic links that lead out of the commit to a folder or a Lean file' });
  if (problems.length === 0) {
    // Lake must have compiled every Specs, Trusted, proof and extraction file from that very file.
    const asked = lakeBuilt({ leanRoot, env: prepared.env, work, files: integrity.required, timeoutSeconds });
    for (const { rel } of integrity.required) {
      if (asked.built.get(rel) !== true) problems.push({ kind: 'not-built', file: rel, line: null, statement: null, detail: 'Lake did not build this file from that very file in this build (lake build --no-build does not report it up to date)' });
    }
  }
  return verdict({ lake: prepared.lakeVersion, packages: { source: prepared.source, copy: prepared.copy, revisions: prepared.revisions }, build: { argv: build.argv, exitCode: build.status, seconds } });
}

export function buildCheck({ projectRoot, commit, specBase, specOnly = false, allowAxioms, freezeBase, findingsLedger, packages, receiptDir, workdir, keep = false, timeoutSeconds = 7200 }) {
  if ((freezeBase === undefined) !== (findingsLedger === undefined)) refuse('usage', '--freeze-base and --findings-ledger are given together or not at all');
  if (freezeBase !== undefined && !specOnly) refuse('usage', '--freeze-base and --findings-ledger need --spec-only');
  if (freezeBase !== undefined && !FULL_SHA.test(freezeBase)) refuse('usage', '--freeze-base must be a full commit hash in lower case');
  if (!projectRoot) refuse('usage', '--project-root is required');
  if (!SHA_ARGUMENT.test(commit ?? '')) refuse('usage', '--commit must be a commit hash of 7 to 64 hexadecimal digits');
  if (specOnly && (specBase !== undefined || allowAxioms !== undefined)) refuse('usage', '--spec-only checks one commit on its own and takes neither --spec-base nor --allow-axioms');
  const root = fs.existsSync(projectRoot) ? fs.realpathSync(projectRoot) : refuse('usage', `no such project root: ${projectRoot}`);
  const topLevel = git(root, ['rev-parse', '--show-toplevel']);
  if (topLevel === null) refuse('not-a-git-checkout', `${root} is not inside a git checkout`);
  const top = fs.realpathSync(topLevel);
  const full = git(top, ['rev-parse', '--verify', '--quiet', `${commit}^{commit}`]);
  const tree = full === null ? null : git(top, ['rev-parse', `${full}^{tree}`]);
  if (full === null || tree === null) refuse('commit-not-found', `${commit} is not a commit of this repository`);
  let freeze = null;
  if (freezeBase !== undefined) {
    try { freeze = { freezeBase, ledger: fs.readFileSync(findingsLedger) }; } catch (error) { refuse('findings-ledger-unreadable', `cannot read the finding ledger ${findingsLedger} (${error.code})`); }
  }

  // Once a proof check holds the lock and has made its work folder, an earlier receipt for the commit no longer
  // stands in for it: a non-accepting receipt replaces it at once, and the verdict (or, if the check is refused
  // or dies, the refusal) replaces that. What is refused before that point (a bad argument, a spec base that is
  // not in the history, a work folder that cannot be made) changes no receipt, and so does a caller that is
  // refused the lock, so neither can spoil the receipt of a check that is running or finished. The spec-only
  // check never writes a receipt.
  const receipts = path.resolve(receiptDir ?? path.join(root, '.formalising', 'auto-fv', 'build-check'));
  const release = acquireLock();
  let work = null;
  let checking = false;
  try {
    if (specBase !== undefined && !SHA_ARGUMENT.test(specBase)) refuse('usage', '--spec-base must be a commit hash of 7 to 64 hexadecimal digits');
    const { chosen: specBaseFull, recorded, given } = specOnly ? { chosen: null, recorded: null, given: null } : resolveSpecBase({ top, root, full, specBase });
    const baseName = specBaseFull !== null && specBaseFull === recorded ? 'the merged spec' : 'the spec base';
    // A --spec-base other than the recorded merge (or any --spec-base when no merge is recorded) makes a
    // preliminary receipt that the engine does not count, so it must not replace the acceptance that one holds.
    const held = given !== null && given !== recorded ? receiptState(receipts, full) : 'absent';
    if (held === 'unreadable') {
      refuse('receipt-unreadable', `the receipt held for ${full.slice(0, 12)} in ${receipts} cannot be read or parsed, and this preliminary check (--spec-base ${given.slice(0, 12)}${recorded === null ? ', with no spec merge recorded' : ', not the recorded spec merge'}) would replace it; repair or move that file, or give another --receipt-dir`);
    }
    if (held === 'accepting') {
      refuse('spec-base-would-replace-acceptance', `--spec-base ${given.slice(0, 12)} is ${recorded === null ? 'given while the run state records no spec merge commit' : `not the spec merge commit the run state records (${recorded.slice(0, 12)})`}, and the receipt held for ${full.slice(0, 12)} is an acceptance that this check would replace; for a preliminary check give another --receipt-dir, or leave --spec-base out to check against the recorded merge`);
    }
    if (allowAxioms === '') refuse('usage', '--allow-axioms needs the path of the allowed-axioms file');
    const allowed = allowAxioms === undefined ? null : loadAllowedAxioms(allowAxioms);
    const allowedRecord = allowed && { file: allowed.file, sha256: allowed.sha256, names: allowed.names.size, ...(allowed.crates ? { crates: allowed.crates.size } : {}) };
    work = makeWorkdir({ workdir, apart: [['the checkout', top], ...packageFolders(root, packages).map((folder) => ['the packages folder', folder]), ['the receipt folder', realWithTail(receipts)]], full });
    if (!specOnly) {
      writeReceipt(receipts, full, { schema: RECEIPT_SCHEMA, kind: 'fvs-build-check', accepted: false, label: labelFailed('the check started and did not finish'), commit: full, tree, startedAt: new Date().toISOString() });
      checking = true;
    }
    const cleanRoot = path.join(work, 'tree');
    extractCommit(top, full, work, cleanRoot);
    const sub = path.relative(top, root);
    const start = path.join(cleanRoot, sub);
    const below = fs.existsSync(start) ? leanProjectIn(start) : null;
    if (below === null) refuse('no-lean-project', `the commit has no single Lean project (a lakefile) at ${sub || '.'} or one folder below it`);
    const leanRoot = path.join(start, below);

    // Before any build: the statements and what they rest on are the merged spec's, and every spec and
    // proof file is one Lake builds. A commit that fails this gets a failed receipt, so an earlier
    // receipt for the same commit never stands in for it.
    // The project's folder in the repository, with `/` separators; empty when it is the repository root.
    const prefix = path.join(sub, below).split(path.sep).filter((part) => part && part !== '.').join('/');
    const runState = readRunRecord(root, 'state.json');
    const layout = extractionLayout(runState, { root, top, prefix });
    if (specOnly) return specOnlyCheck({ top, root, full, tree, sub, below, prefix, cleanRoot, leanRoot, work, layout, packages, timeoutSeconds, freeze });
    // externals.json is read once, when the first rule needs it or, if none does, before the receipt is made,
    // and every use (the records a new Trusted axiom is tied to, the ids the Lean program may bind, the digests
    // in the receipt) is of that snapshot. A file that cannot be read refuses the check; it never reads as no
    // records. The receipt's externals.sha256 is therefore always the digest of the file the check read, and
    // null only when the project has no externals.json.
    let externalsSnapshot;
    const externalsFile = () => (externalsSnapshot === undefined ? (externalsSnapshot = readRunFile(root, 'externals.json')) : externalsSnapshot);
    const integrity = checkIntegrity({
      base: specBaseFull === null ? null : gitTree(top, specBaseFull, prefix, layout),
      head: gitTree(top, full, prefix, layout),
      layout,
      externals: () => { const records = externalsFile()?.data?.records; return Array.isArray(records) ? records : null; },
    });
    let externalsRecord = externalsBinding(integrity.ties.map((tie) => tie.record), externalsFile());
    // The Lean checks the extraction recorded for stitched crates: the files of the commit must still hold
    // the blocks they were written with.
    const stitch = stitchPlan(runState, { root });
    integrity.problems.push(...stitch.problems, ...stitchFileProblems({ plan: stitch, start, leanRoot }));
    // A package inside the repository is compared whole: the folders with a lakefile that the comparison
    // above leaves out are exactly these.
    const pathPackages = { checked: [] };
    const manifestEntries = (root) => { try { return JSON.parse(fs.readFileSync(path.join(root, 'lake-manifest.json'), 'utf8')).packages ?? []; } catch { return []; } };
    if (specBaseFull !== null) {
      const found = pathPackageProblems({ top, base: specBaseFull, head: full, prefix, packages: manifestEntries(leanRoot) });
      integrity.problems.push(...found.problems);
      pathPackages.checked = found.checked;
    }
    const integrityRecord = { specBase: specBaseFull, compared: specBaseFull !== null, ok: integrity.problems.length === 0, problems: integrity.problems, ties: integrity.ties, extraction: layout, pathPackages: pathPackages.checked,
      stitchChecks: { units: stitch.units, files: stitch.entries.length, items: stitch.entries.reduce((sum, entry) => sum + entry.items, 0), builtChecked: false, entries: stitch.entries.map(({ unit, file, relativePath, module, items, blockSha256, fileSha256 }) => ({ unit, file, relativePath, module, items, blockSha256, fileSha256 })) } };
    if (!integrityRecord.ok) {
      const reason = `${describeProblem(integrity.problems[0])}${integrity.problems.length > 1 ? ` (and ${integrity.problems.length - 1} more)` : ''}`;
      return finish(receipts, full, {
        schema: RECEIPT_SCHEMA, kind: 'fvs-build-check', accepted: false, label: labelFailed(reason), commit: full, tree,
        leanRoot: path.join(sub, below) || '.', toolchain: toolchainOf(leanRoot), lake: null, packages: null, build: null,
        specFiles: [], flags: [], warnings: [], specBase: specBaseFull, allowAxioms: allowedRecord, externals: externalsRecord, integrity: integrityRecord, checkedAt: new Date().toISOString(),
      }, baseName);
    }

    const prepared = preparePackages({ root, below, packages, cleanRoot, leanRoot, work, copies: specBaseFull === null ? 1 : 2, timeoutSeconds });
    const { source, revisions, fetched, copy, env, lakeVersion, files } = prepared;

    fs.mkdirSync(receipts, { recursive: true });
    const logFile = path.join(receipts, `${full}.log`);
    const started = Date.now();
    const build = runLake(['build', '--wfail', '--no-ansi'], { cwd: leanRoot, env, log: logFile, timeoutSeconds });
    const seconds = Math.round((Date.now() - started) / 1000);
    const logBytes = fs.readFileSync(logFile);
    const log = readLog(logBytes.toString('utf8'));
    const problem = firstProblem(log.messages);

    // Which spec, proof and extraction files Lake compiled from that very file. A build that passed is asked
    // about all of them at once; after a failed build a file is asked about only when its report needs it.
    const sourceCheck = build.status === 0 ? lakeBuilt({ leanRoot, env, work, files: integrity.required, timeoutSeconds }) : { built: new Map(), calls: 0 };
    const isBuilt = (rel) => {
      if (!sourceCheck.built.has(rel)) { const asked = lakeBuilt({ leanRoot, env, work, files: [{ rel, shared: true }], timeoutSeconds }); sourceCheck.built.set(rel, asked.built.get(rel)); sourceCheck.calls += asked.calls; }
      return sourceCheck.built.get(rel) === true;
    };
    const specFiles = [];
    const tampered = [];
    const recalled = new Set();
    const recalledFiles = new Map();
    for (const rel of files.files) {
      const bytes = fs.readFileSync(path.join(leanRoot, rel));
      const text = bytes.toString('utf8');
      // Raw text, so an option passed as a string in a lakefile is seen too.
      if (/warn\.sorry/.test(text)) tampered.push(`${rel} mentions warn.sorry, which switches off the sorry warning`);
      if (!rel.endsWith('.lean')) continue;
      const spec = readSpecSource(text);
      if (spec.statements.length === 0) continue;
      for (const statement of spec.statements) {
        recalled.add(statement.name);
        recalledFiles.set(statement.name, [...(recalledFiles.get(statement.name) ?? []), path.join(sub, below, rel).split(path.sep).join('/')]);
      }
      const own = log.messages.filter((m) => m.file === rel && m.severity !== 'info');
      const statements = spec.statements.map((statement) => {
        const hit = own.find((m) => m.line === statement.recallLine || (statement.guardFrom !== null && m.line >= statement.guardFrom && m.line <= statement.guardTo));
        const reason = statement.problems[0] ?? (hit ? describe(hit) : null)
          ?? (own.length > 0 ? `its spec file did not build (${describe(firstProblem(own))})` : isBuilt(rel) ? null : 'its spec file was not built');
        return { name: statement.name, line: statement.line, status: reason ? 'failing' : 'built', reason, axioms: statement.axioms, beyondStandard: statement.beyondStandard, flags: statement.flags };
      });
      const fileReason = own.length > 0 ? describe(firstProblem(own) ?? own[0]) : (isBuilt(rel) ? null : 'Lake did not build this file in this build, so it is not part of the build');
      specFiles.push({ path: path.join(sub, below, rel), sha256: sha256(bytes), status: fileReason || statements.some((s) => s.status === 'failing') ? 'failing' : 'built', reason: fileReason, statements });
    }
    const statements = specFiles.flatMap((file) => file.statements);
    const symlinks = checkSymlinks(cleanRoot, leanRoot, files.links);
    let reason = null;
    if (build.status !== 0) reason = problem ? describe(problem) : `lake exited with status ${build.status}`;
    else if (symlinks.hard.length > 0) reason = `the commit has symbolic links that lead out of the commit to a folder or a Lean file: ${symlinks.hard.slice(0, 3).join(', ')}`;
    else if (tampered.length > 0) reason = tampered[0];
    else if (statements.length === 0) reason = 'no spec file restates a statement with recall and guards its axioms';
    else {
      const failing = specFiles.find((file) => file.status === 'failing');
      if (failing) reason = `${failing.path}: ${failing.reason ?? failing.statements.find((s) => s.status === 'failing').reason}`;
    }
    // Lake must have compiled every spec, proof and extraction file, whatever the lakefile says and
    // whether or not the file holds a recall: each needs the .olean this build produced.
    if (reason === null) {
      const unbuilt = integrity.required.filter(({ rel }) => !isBuilt(rel));
      if (unbuilt.length > 0) reason = `Lake did not build ${unbuilt[0].rel} from that file in this build (lake build --no-build does not report it up to date)${unbuilt.length > 1 ? ` (and ${unbuilt.length - 1} more)` : ''}`;
    }
    integrityRecord.sourceCheck = { files: integrity.required.length, calls: sourceCheck.calls };
    // The stitched files must be ones Lake built from that file, in the module the record names.
    if (reason === null && stitch.entries.length > 0) {
      const sourceDirs = stitch.entries.some((entry) => entry.module !== null) ? lakeSourceDirs({ leanRoot, env, work, timeoutSeconds }) : null;
      const unbuilt = stitchBuiltProblems({ plan: stitch, start, leanRoot, isBuilt, sourceDirs });
      integrityRecord.stitchChecks.builtChecked = unbuilt.length === 0;
      if (unbuilt.length > 0) {
        integrityRecord.problems.push(...unbuilt);
        integrityRecord.ok = false;
        reason = `${describeProblem(unbuilt[0])}${unbuilt.length > 1 ? ` (and ${unbuilt.length - 1} more)` : ''}`;
      }
    }
    // The manifest as Lake left it after the build: a path package that Lake resolved but the committed
    // manifest did not list is compared like the others.
    if (reason === null && specBaseFull !== null) {
      const listed = new Set(pathPackages.checked.map((entry) => entry.name));
      const late = pathPackageProblems({ top, base: specBaseFull, head: full, prefix, packages: manifestEntries(leanRoot).filter((entry) => !listed.has(entry?.name)) });
      integrityRecord.pathPackages.push(...late.checked);
      if (late.problems.length > 0) {
        integrityRecord.problems.push(...late.problems);
        integrityRecord.ok = false;
        reason = `${describeProblem(late.problems[0])}${late.problems.length > 1 ? ` (and ${late.problems.length - 1} more)` : ''}`;
      }
    }
    // The Lean-level comparison with the merged spec. Without a merged spec there is nothing to compare.
    if (reason === null && specBaseFull !== null) {
      const accepted = new Set((externalsFile()?.data?.records ?? []).filter((r) => r?.status === 'assumption-accepted' && r.decision && typeof r.id === 'string').map((r) => r.id));
      const lean = leanCheck({ top, sub, below, specBaseFull, baseName, work, leanRoot, source, hasPackages: fetched, env, timeoutSeconds, integrity, recalled, recalledFiles, allowed, acceptedIds: accepted });
      if (lean.error) reason = `the Lean check could not run: ${lean.error}`;
      else {
        integrityRecord.semantic = { toolchain: lean.toolchain, statements: lean.statements, bindings: lean.bindings, dumps: lean.dumps };
        // The receipt names every record the acceptance rests on: those the text of the new Trusted files ties
        // axioms to and those the Lean program bound (a command can make an axiom the text never shows). A tie
        // in the text that Lean did not bind to the same record is a disagreement, and is refused.
        const bound = new Set(lean.bindings.map((binding) => binding.record));
        for (const tie of lean.problems.length > 0 ? [] : integrity.ties) {
          if (!bound.has(tie.record)) lean.problems.push({ kind: 'tie-not-bound', file: tie.file, statement: tie.axiom, detail: `the text of ${tie.file} ties the axiom ${tie.axiom} to the record ${tie.record}, but the Lean program bound no axiom to that record` });
        }
        externalsRecord = externalsBinding([...integrity.ties.map((tie) => tie.record), ...lean.bindings.map((binding) => binding.record)], externalsSnapshot ?? null);
        if (lean.problems.length > 0) {
          integrityRecord.problems.push(...lean.problems);
          integrityRecord.ok = false;
          reason = `${describeProblem(lean.problems[0])}${lean.problems.length > 1 ? ` (and ${lean.problems.length - 1} more)` : ''}`;
        }
      }
    }
    const flags = statements.filter((s) => s.flags.length > 0).map((s) => `${s.name} uses ${s.flags.join(', ')}`);
    const warnings = symlinks.soft.length === 0 ? [] : [`symbolic links lead out of the commit to files Lake does not read as Lean sources: ${symlinks.soft.slice(0, 3).join(', ')}${symlinks.soft.length > 3 ? ` and ${symlinks.soft.length - 3} more` : ''}`];
    // Accepted means the statements were compared with the merged spec; a build alone is not that.
    const accepted = reason === null && specBaseFull !== null;
    const label = reason !== null ? labelFailed(reason) : accepted ? LABEL_ACCEPTED : LABEL_UNCHECKED;
    const receipt = {
      schema: RECEIPT_SCHEMA, kind: 'fvs-build-check', accepted, label, commit: full, tree,
      leanRoot: path.join(sub, below) || '.', toolchain: toolchainOf(leanRoot),
      lake: lakeVersion, packages: { source, copy, revisions },
      build: { argv: build.argv, exitCode: build.status, seconds, log: logFile, logSha256: sha256(logBytes) },
      specFiles, flags, warnings, specBase: specBaseFull, allowAxioms: allowedRecord, externals: externalsRecord, integrity: integrityRecord, checkedAt: new Date().toISOString(),
    };
    return finish(receipts, full, receipt, baseName);
  } catch (error) {
    throw checking ? leaveRefusal(receipts, full, tree, error) : error;
  } finally {
    release();
    if (work && !keep) fs.rmSync(work, { recursive: true, force: true });
  }
}

// Whether Lake compiled each file from that very file, asked of Lake itself: `lake build --no-build FILE`
// exits 0 only when the module Lake maps FILE to is up to date from this source, and not for a file no
// library maps (unknown module source path) or one whose module's artifact came from another source.
// One call can take many files, except that a call is not sound for files that could be the same module
// (Lake runs one job for a module name, so the second file would pass on the first one's job): those are
// asked one at a time, and so is every file of a batch that fails, to say which one it was.
function lakeBuilt({ leanRoot, env, work, files, timeoutSeconds }) {
  const built = new Map();
  let calls = 0;
  const ask = (rels) => { calls += 1; return runLake(['build', '--no-build', '--no-ansi', ...rels], { cwd: leanRoot, env, log: path.join(work, `source-check-${calls}.log`), timeoutSeconds }).status === 0; };
  const alone = files.filter((file) => file.shared).map((file) => file.rel);
  const batch = files.filter((file) => !file.shared).map((file) => file.rel);
  for (let at = 0; at < batch.length; at += 40) {
    const group = batch.slice(at, at + 40);
    if (ask(group)) for (const rel of group) built.set(rel, true);
    else alone.push(...group);
  }
  for (const rel of alone) built.set(rel, ask([rel]));
  return { built, calls };
}

// The modules this build compiled for the project itself: the .olean files in its own build folder (a
// dependency builds into its own package folder), each named by its path.
function projectModules(root) {
  const base = path.join(root, '.lake', 'build', 'lib', 'lean');
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
      if (entry.isDirectory()) walk(path.join(dir, entry.name));
      else if (entry.name.endsWith('.olean')) found.push(path.relative(base, path.join(dir, entry.name)).slice(0, -'.olean'.length).split(path.sep).join('.'));
    }
  };
  walk(base);
  return found.sort();
}

// Runs the Lean program on the built head and on a fresh build of the merged spec in a copy of its own,
// then compares them. An `error` means the comparison could not be made, which is not an acceptance.
function leanCheck({ top, sub, below, specBaseFull, baseName, work, leanRoot, source, hasPackages, env, timeoutSeconds, integrity, recalled, recalledFiles, allowed, acceptedIds }) {
  const dump = path.join(work, 'dump');
  fs.mkdirSync(dump, { recursive: true });
  fs.writeFileSync(path.join(dump, 'Dump.lean'), DUMP_SOURCE);
  const tail = (file) => { try { return fs.readFileSync(file, 'utf8').trim().split('\n').slice(-3).join(' | ').slice(0, 300); } catch { return ''; } };
  const dumpOf = (side, root) => {
    const modules = projectModules(root);
    const args = path.join(dump, `${side}-args.json`);
    fs.writeFileSync(args, JSON.stringify({ modules, recalls: [...recalled].sort(), ids: [...acceptedIds].sort() }));
    const [out, log] = [path.join(dump, `${side}.jsonl`), path.join(dump, `${side}.log`)];
    const run = runLake(['env', 'lean', '--run', path.join(dump, 'Dump.lean'), args], { cwd: root, env, log, stdoutFile: out, timeoutSeconds });
    if (run.status !== 0) return { error: `the Lean program failed on the ${side} (exit ${run.status}): ${tail(log)}` };
    const text = fs.readFileSync(out, 'utf8');
    try { return { dump: parseDump(text), sha256: sha256(text) }; } catch (error) { return { error: `the Lean program's output for the ${side} cannot be read (${error.message}): ${tail(log)}` }; }
  };
  const head = dumpOf('head', leanRoot);
  if (head.error) return head;

  const baseClean = path.join(work, 'base');
  fs.mkdirSync(path.join(work, 'base-index'), { recursive: true });
  extractCommit(top, specBaseFull, path.join(work, 'base-index'), baseClean);
  const baseRoot = path.join(baseClean, sub, below);
  if (!hasLakefile(baseRoot)) return { error: `${baseName} ${specBaseFull.slice(0, 12)} has no Lean project at ${path.join(sub, below) || '.'}` };
  refuseUnsafeBuildFolders(baseClean, baseRoot);
  refuseLinksUnderLake(baseClean);
  if (hasPackages) copyPackages(source, path.join(baseRoot, '.lake', 'packages'), { within: baseClean, work, copies: 1 });
  const baseLog = path.join(work, 'base-build.log');
  const build = runLake(['build', '--no-ansi'], { cwd: baseRoot, env, log: baseLog, timeoutSeconds });
  if (build.status !== 0) {
    const problem = firstProblem(readLog(fs.readFileSync(baseLog, 'utf8')).messages);
    return { error: `${baseName} ${specBaseFull.slice(0, 12)} does not build (${problem ? describe(problem) : `lake exited with status ${build.status}`})` };
  }
  const base = dumpOf('base', baseRoot);
  if (base.error) return base;
  const { problems, statements, bindings } = semanticProblems({ base: base.dump, head: head.dump, recalled: [...recalled].sort(), acceptedIds });
  if (allowed) {
    // A refusal that both the comparison and the list make is reported once, with the spec file the list knows.
    const listed = allowedProblems({ head: head.dump, recalledFiles, allowed });
    const same = (a, b) => a.kind === b.kind && a.statement === b.statement && a.detail === b.detail;
    problems.splice(0, problems.length, ...problems.filter((problem) => !listed.some((other) => same(problem, other))), ...listed);
  }
  return { problems, statements, bindings, toolchain: head.dump.toolchain, dumps: { base: base.sha256, head: head.sha256 } };
}

const toolchainOf = (leanRoot) => (fs.existsSync(path.join(leanRoot, 'lean-toolchain')) ? fs.readFileSync(path.join(leanRoot, 'lean-toolchain'), 'utf8').trim() : null);

// Writes a receipt bound to the commit, replacing the one that was there. If the new one cannot be
// written, the old one is removed rather than left standing.
function writeReceipt(receipts, full, receipt) {
  const receiptPath = path.join(receipts, `${full}.json`);
  try {
    fs.mkdirSync(receipts, { recursive: true });
    fs.writeFileSync(`${receiptPath}.tmp`, `${JSON.stringify(receipt, null, 2)}\n`);
    fs.renameSync(`${receiptPath}.tmp`, receiptPath);
  } catch (error) {
    try { fs.rmSync(receiptPath, { force: true }); } catch { /* the folder cannot be written at all */ }
    throw new Refusal('receipt-not-written', `the receipt ${receiptPath} could not be written (${error.message})`);
  }
  return receiptPath;
}

// A refused or crashed check leaves a terminal, non-accepting receipt for the commit, so an earlier
// accepting receipt does not stand in for a check that did not complete.
function leaveRefusal(receipts, full, tree, error) {
  const code = error instanceof Refusal ? error.code : 'internal-error';
  const message = error instanceof Error ? error.message : String(error);
  try {
    const file = writeReceipt(receipts, full, { schema: RECEIPT_SCHEMA, kind: 'fvs-build-check', accepted: false, label: `build check refused (${code}): ${message}`.slice(0, 400), commit: full, tree, refusal: { code, message }, checkedAt: new Date().toISOString() });
    if (error instanceof Refusal) error.receipt = file;
  } catch { /* the earlier receipt was already replaced or removed */ }
  return error;
}

// Writes the receipt for a verdict, bound to the commit, and returns the result. A receipt is written
// for every verdict, so a later verdict for the same commit replaces an earlier one.
function finish(receipts, full, receipt, baseName) {
  const receiptPath = writeReceipt(receipts, full, receipt);
  const code = receipt.accepted ? 'accepted' : receipt.label === LABEL_UNCHECKED ? 'unchecked' : 'failed';
  return { ok: true, code, ...receipt, receipt: receiptPath, report: reportLines(receipt, baseName) };
}

function reportLines(receipt, baseName = 'the merged spec') {
  const { integrity } = receipt;
  const lines = [receipt.label, `commit ${receipt.commit}`, `tree ${receipt.tree}`, ...receipt.warnings.map((warning) => `warning: ${warning}`)];
  lines.push(integrity.compared ? `spec base ${integrity.specBase}: statements, frozen paths and added code compared with ${baseName}`
    : 'spec base: none given or recorded, so the statements were not compared with a merged spec and this is not an acceptance');
  if (integrity.compared && baseName !== 'the merged spec') lines.push('this spec base is not the spec merge commit the run state records, so the engine does not count this receipt as an acceptance');
  lines.push(receipt.allowAxioms ? `allowed axioms: ${receipt.allowAxioms.names} names${receipt.allowAxioms.crates === undefined ? '' : ` in ${receipt.allowAxioms.crates} crate${receipt.allowAxioms.crates === 1 ? '' : 's'}`} from ${receipt.allowAxioms.file} (sha256 ${receipt.allowAxioms.sha256}); a statement that rests on any other non-standard axiom does not pass`
    : 'allowed axioms: no list given, so no statement is held to a list of axioms');
  const { folders, files } = integrity.extraction ?? { folders: [], files: [] };
  lines.push(`extraction output held fixed, besides the folders named Extraction...: ${folders.length + files.length === 0 ? 'none recorded in the run state' : [...folders, ...files].join(', ')}`);
  if (integrity.pathPackages?.length > 0) lines.push(`path packages inside the repository, each the merged spec's own: ${integrity.pathPackages.map((entry) => `${entry.name} (${entry.dir})`).join(', ')}`);
  if (integrity.sourceCheck) lines.push(`Lake compiled from their own files: ${integrity.sourceCheck.files} spec, proof and extraction files (${integrity.sourceCheck.calls} Lake calls)`);
  if (integrity.stitchChecks?.files > 0) {
    const { units, files, items, builtChecked } = integrity.stitchChecks;
    lines.push(`stitch checks: ${files} file${files === 1 ? '' : 's'} of ${units} crate${units === 1 ? '' : 's'} (${items} alias${items === 1 ? '' : 'es'}): each file and its Lean check block as recorded${builtChecked ? ', and each built by Lake' : ''}`);
  }
  if (integrity.semantic) {
    const { statements, bindings, toolchain } = integrity.semantic;
    lines.push(`Lean check (${toolchain.lean}): recalled declarations compared: ${statements.length} (${statements.reduce((sum, item) => sum + item.constants, 0)} project constants); Trusted axioms bound to their records: ${bindings.length}`);
  }
  for (const problem of integrity.problems) lines.push(`not accepted: ${problem.kind}: ${describeProblem(problem)}`);
  for (const tie of integrity.ties) lines.push(`accepted assumption: axiom ${tie.axiom} (${tie.file}) is tied to externals record ${tie.record}`);
  for (const file of receipt.specFiles) {
    lines.push(`${file.path}: ${file.status}${file.reason ? ` (${file.reason})` : ''}`);
    for (const s of file.statements) {
      const list = s.axioms === null ? null : s.axioms.join(', ') || 'none';
      const rests = list === null ? 'axioms unknown' : s.status === 'built' ? `axioms: ${list}` : `claimed axioms, not confirmed: ${list}`;
      lines.push(`  ${s.name}: ${s.status === 'built' ? 'built' : `failing (${s.reason})`}; ${rests}${s.flags.length ? `; flagged: ${s.flags.join(', ')}` : ''}`);
    }
  }
  return lines;
}

function parseArguments(argv) {
  const options = {};
  const valued = { '--project-root': 'projectRoot', '--commit': 'commit', '--spec-base': 'specBase', '--allow-axioms': 'allowAxioms', '--freeze-base': 'freezeBase', '--findings-ledger': 'findingsLedger', '--packages': 'packages', '--receipt-dir': 'receiptDir', '--workdir': 'workdir', '--timeout': 'timeoutSeconds' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--keep') options.keep = true;
    else if (argv[i] === '--spec-only') options.specOnly = true;
    else if (valued[argv[i]] && i + 1 < argv.length) { options[valued[argv[i]]] = argv[i + 1]; i += 1; } else refuse('usage', `unknown or incomplete argument ${argv[i]}`);
  }
  if (options.timeoutSeconds !== undefined) {
    options.timeoutSeconds = Number(options.timeoutSeconds);
    if (!Number.isInteger(options.timeoutSeconds) || options.timeoutSeconds < 1) refuse('usage', '--timeout must be a positive whole number of seconds');
  }
  return options;
}

// Run only when this file is the program, not when it is imported or read from stdin (argv[1] is then
// missing or names no file).
let direct = false;
try { direct = fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { /* imported or piped */ }
if (direct) {
  try {
    const { report, ...result } = buildCheck(parseArguments(process.argv.slice(2)));
    // stdout holds the JSON result and nothing else, so a caller can parse it; the report is for people.
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.stderr.write(`${report.join('\n')}\n`);
    process.exitCode = (result.specOnly ? result.passed : result.accepted) ? 0 : 1;
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    process.stdout.write(`${JSON.stringify({ ok: false, code: error.code, message: error.message, ...(error.receipt ? { receipt: error.receipt } : {}) }, null, 2)}\n`);
    process.stderr.write(`refused (${error.code}): ${error.message}\n`);
    process.exitCode = 2;
  }
}
