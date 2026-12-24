// Read-only PR review sections: the trust section and the ruling list. Neither is proof or dispatch authority.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { specStatus, buildCheckReceipt, unverifiedRetiredRecords } from './fvs-auto.mjs';
import { validateFindingsLedger } from './fvs-build-check.mjs';

export class BundleError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
// textBytes is the size a default trust section or ruling list stays within, so that it fits the pull request body
// limit of 65,536 characters with room for the text around it.
export const BUNDLE_LIMITS = Object.freeze({ fileBytes: 32 * 1024 * 1024, textBytes: 45000 });
const fail = (code, message) => { throw new BundleError(code, message); };
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const text = v => typeof v === 'string' && v.trim() !== '';
const AUTO_DIR = path.join('.formalising', 'auto-fv');
const LEAN_STANDARD = ['propext', 'Classical.choice', 'Quot.sound'];
const BOUNDARY_KINDS = ['opaque', 'external', 'handwritten-model', 'semantic-patch'];
const BOUNDARY_STATES = { open: 'open', 'assumption-accepted': 'accepted assumption', blocked: 'blocked', retired: 'retired' };
// Plain layer names. A project's agreement may label some of these (for example A1 and A2).
const LAYERS = {
  'translation-patch': 'accepted translation patch',
  'dependency-crate': 'dependency crate assumed correct',
  'standard-library-gap': 'standard-library function without a model',
  'project-opaque': 'project function left opaque',
  'handwritten-model': 'hand-written model',
  external: 'external function',
};
const STANDARD_CRATES = new Set(['core', 'alloc', 'std']);
// Caller text and record text reach a pull request body, where an @name notifies a person and a closing keyword
// before an issue number closes the issue. Both are neutralised with a zero-width space. A mention inside a code
// span that closes in the same value is left alone, so a Lean attribute such as `@[step]` is never changed.
const ZERO_WIDTH = String.fromCharCode(0x200b);
const CLOSING = /\b(clos(?:e[sd]?)|fix(?:e[sd])?|resolv(?:e[sd]?))(?=\s*:?\s*(?:[\w.-]+\/[\w.-]+#\d|#\d|GH-\d|https?:\/\/github\.com\/\S+\/(?:issues|pull)\/\d))/gi;
const neutraliseClosing = v => v.replace(CLOSING, m => m + ZERO_WIDTH);
// An underscore before the @ does not hide a mention (GitHub reads _@name_ as emphasis around one), so only a letter or digit does.
const MENTION = /(?<![A-Za-z0-9])@(?=[A-Za-z0-9])/g;
// Code spans in a text are trusted only in one plain shape: an even number of backticks, none next to another, none after an
// odd run of backslashes, no span across a line break, and no inline HTML, comment or autolink opener (those take a
// backtick before a code span can). Anywhere else GitHub may pair the backticks differently from this
// tool (an escaped backtick outside a span is text, a longer run is one delimiter), so no span is trusted and every mention in
// the text is neutralised.
const spansTrusted = v => {
  const s = String(v);
  return !/<[A-Za-z\/!?]/.test(s) && (s.match(/`/g) ?? []).length % 2 === 0 && !/``/.test(s) && !/(?<!\\)(?:\\\\)*\\`/.test(s) && !(s.match(/`[^`]*`/g) ?? []).some(span => span.includes('\n'));
};
const defang = (v, spans = true) => { const trusted = spans && spansTrusted(v);
  return neutraliseClosing(String(v)).split(/(`[^`\n]*`)/).map((part, i) => (i % 2 && trusted ? part : part.replace(MENTION, '@' + ZERO_WIDTH))).join(''); };
// A list of caller texts is joined into one table cell, where a backtick in one text would change which part of the next
// text is code. When any text is not in the plain shape no span in the list is trusted, so no mention gets through.
const defangEach = items => { const stray = !items.every(spansTrusted); return items.map(v => defang(v, !stray)); };
// escapeCell is for text that is already neutralised value by value, so that it is not read again as one string.
const escapeCell = v => String(v).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
const cell = v => escapeCell(defang(v));
const code = v => '`' + String(v).replace(/`/g, "'") + '`';
const bytesOf = s => Buffer.byteLength(s, 'utf8');
// The first n characters of a text, cut between characters and not inside one.
const clip = (v, n) => { const chars = Array.from(String(v)); return chars.length <= n ? String(v) : chars.slice(0, n - 1).join('') + '…'; };
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const strings = v => Array.isArray(v) && v.every(text);

// The layer comes from the record's kind and, for an external function, from the crate its
// source symbol names. The record has no layer field and its id carries no meaning here.
function layerOf(record) {
  if (record.kind === 'semantic-patch') return 'translation-patch';
  if (record.kind === 'handwritten-model') return 'handwritten-model';
  if (record.kind === 'opaque') return 'project-opaque';
  const crate = /^([A-Za-z_]\w*)::/.exec(record.source.symbol.trim())?.[1];
  return crate === undefined ? 'external' : STANDARD_CRATES.has(crate) ? 'standard-library-gap' : 'dependency-crate';
}

// A record's model symbol is free text: it may hold several Lean names, a `*` glob, a brace
// group such as `impl_hacl.{Sha256, Sha384}` and remarks in parentheses.
function symbolPatterns(symbol) {
  let rest = symbol.replace(/\([^)]*\)/g, ' ');
  for (let group; (group = /([^\s{},]*)\{([^{}]*)\}([^\s,]*)/.exec(rest));) {
    rest = rest.replace(group[0], group[2].split(',').map(item => group[1] + item.trim() + group[3]).join(' '));
  }
  return rest.split(/[\s,/]+/).filter(word => word !== 'and' && /^[\w'.*]+$/.test(word));
}
// A receipt axiom name has no Lean project root segment, a model symbol does, so a pattern also counts with its
// leading segments removed. The match is by name text only: it is never proof that a record covers an axiom.
// The whole pattern is tried first (strip depth 0). A shortened form drops at most three leading segments and is
// kept only while at least two segments with no `*` remain, so `X.new` never becomes the bare `new` and
// `Trusted.*` never becomes a bare `*` that names every axiom. A pattern with no literal character is dropped.
// Every form is anchored at both ends and starts at a segment boundary, so `A.B.c` never matches `Z.B.c`, and a
// suffix of the axiom never matches. Every segment that is stripped and the first segment that is left must be literal,
// so `A.*.B.c` never becomes `*.B.c` or `B.c`. A match has a rank, depth * 2 plus one when the form has a `*`, so an exact
// name beats a glob at the same depth. The result is the best rank that matches, or null.
const MAX_STRIP = 3;
const literal = segment => /[\w']/.test(segment) && !segment.includes('*');
function matcher(patterns) {
  const forms = [];
  for (const pattern of new Set(patterns)) {
    const segments = pattern.split('.');
    for (let depth = 0; depth <= Math.min(MAX_STRIP, segments.length - 1); depth++) {
      const rest = segments.slice(depth);
      if (depth === 0 ? !/[\w']/.test(pattern) : !segments.slice(0, depth).every(literal) || !literal(rest[0]) || rest.filter(literal).length < 2) continue;
      forms.push({ rank: depth * 2 + (pattern.includes('*') ? 1 : 0), expression: new RegExp('^' + rest.join('.').split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$') });
    }
  }
  return axiom => forms.reduce((best, f) => (f.expression.test(axiom) && (best === null || f.rank < best) ? f.rank : best), null);
}

function readRecord(file, what, problemOf) {
  let value;
  try { value = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return null; fail('trust-record-invalid', what + ' is unreadable or not JSON: ' + file); }
  const problem = problemOf(value);
  if (problem) fail('trust-record-invalid', what + ' is malformed (' + problem + '): ' + file);
  return value;
}
const receiptProblem = (r, commitSha) => {
  if (!plain(r) || r.kind !== 'fvs-build-check' || r.commit !== commitSha) return 'not the build check receipt of this commit';
  if (typeof r.accepted !== 'boolean' || !text(r.label) || !Array.isArray(r.specFiles)) return 'no verdict, label or spec file list';
  const bad = r.specFiles.some(f => !plain(f) || !text(f.path) || !Array.isArray(f.statements)
    || f.statements.some(s => !plain(s) || !text(s.name) || !text(s.status) || !(s.axioms === null || strings(s.axioms))));
  return bad ? 'a spec file or statement row is malformed' : null;
};
const externalsProblem = v => {
  if (!plain(v) || v.schema !== 'fvs/auto-externals' || v.schemaVersion !== 1 || !Array.isArray(v.records)) return 'schema must be fvs/auto-externals version 1';
  const bad = v.records.some(r => !plain(r) || !text(r.id) || !BOUNDARY_KINDS.includes(r.kind) || !Object.hasOwn(BOUNDARY_STATES, r.status)
    || !text(r.source?.symbol) || !text(r.model?.symbol));
  if (bad) return 'a record lacks its id, kind, status, source symbol or model symbol, or has a status this tool does not know';
  return new Set(v.records.map(r => r.id)).size === v.records.length ? null : 'a record id is duplicated';
};

// What the caller knows that no run record holds: the owner questions and the changes to a
// reviewer's brief for each spec file, and the exact claims that rest on a recorded boundary.
// An empty list is the caller's statement that there are none; a missing entry says nothing.
function readNotes(file, specFiles, records) {
  if (file === null || file === undefined) return { reviews: {}, claims: {} };
  const notes = readRecord(file, 'notes file', v => {
    if (!plain(v) || v.schema !== 'fvs/auto-pr-notes' || v.schemaVersion !== 1 || Object.keys(v).some(k => !['schema', 'schemaVersion', 'reviews', 'claims'].includes(k))) return 'schema must be fvs/auto-pr-notes version 1 with reviews and claims only';
    if (v.reviews !== undefined && !(plain(v.reviews) && Object.values(v.reviews).every(r => plain(r) && Object.keys(r).length === 2 && strings(r.ownerQuestions) && strings(r.briefChanges)))) return 'each review entry needs ownerQuestions and briefChanges, both lists of text';
    if (v.claims !== undefined && !(plain(v.claims) && Object.values(v.claims).every(strings))) return 'each claim entry needs a list of text (an empty list says that no claim rests on the record)';
    return null;
  });
  if (notes === null) fail('trust-notes-invalid', 'notes file not found: ' + file);
  const reviews = notes.reviews ?? {}, claims = notes.claims ?? {};
  for (const name of Object.keys(reviews)) if (!specFiles.includes(name)) fail('trust-notes-invalid', 'notes name a spec file with no recorded review: ' + name);
  for (const id of Object.keys(claims)) if (!records.some(r => r.id === id)) fail('trust-notes-invalid', 'notes name a record that externals.json does not hold: ' + id);
  return { reviews, claims };
}

function projectRootOf(raw) {
  try {
    const root = fs.realpathSync(path.resolve(raw));
    if (fs.lstatSync(root).isDirectory()) return root;
  } catch { /* falls through to the refusal */ }
  return fail('trust-usage', 'the project root is not an existing directory: ' + raw);
}
// A retired record stands as retired only while the current extraction shows its symbol gone, exactly as read-state judges it; one
// it cannot show gone stands as open, with the reason in retirementUnverified, so that no count or list hides it.
function loadExternals(root, autoDir) {
  const records = readRecord(path.join(autoDir, 'externals.json'), 'externals.json', externalsProblem)?.records ?? null;
  if (records === null) return null;
  const unverified = unverifiedRetiredRecords(root, records);
  return records.map(r => (r.status === 'retired' && unverified.has(r.id) ? { ...r, status: 'open', retirementUnverified: unverified.get(r.id) } : r));
}
function loadSpecStatus(root) {
  try { return specStatus({ projectRoot: root }); }
  catch (e) { return fail('trust-record-invalid', 'spec review records unreadable: ' + e.message); }
}
function readSpecs(autoDir) {
  return readRecord(path.join(autoDir, 'specs.json'), 'specs.json', v => (plain(v) && Array.isArray(v.specs) ? null : 'no specs list'));
}
// The bytes of a project-root-relative file at a commit, or null when the commit or the file is
// not in this checkout.
function bytesAtCommit(root, sha, relative) {
  const env = { ...process.env };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY']) delete env[name];
  const run = spawnSync('git', ['--no-optional-locks', '-C', root, 'show', `${sha}:./${relative}`], { env, maxBuffer: BUNDLE_LIMITS.fileBytes });
  return run.status === 0 ? run.stdout : null;
}

// ---- Size bound ------------------------------------------------------------------------------
// The default text stays within BUNDLE_LIMITS.textBytes. Optional detail is shortened tier by tier, and a shortened
// text always says how many items it cut. What an owner must see is never cut: if that alone is over the limit the
// tool fails, or, when the complete text goes to a file, prints a loud notice with the exact counts instead.
const writeFull = (file, data) => {
  try { fs.writeFileSync(file, data, { flag: 'wx' }); }
  catch (e) { fail('bundle-usage', 'cannot write the complete text to ' + file + ' (' + (e.code === 'EEXIST' ? 'the file exists and this tool never overwrites one' : e.message) + ')'); }
};
const finish = s => neutraliseClosing(s.replace(/\n{3,}/g, '\n\n').trimEnd()) + '\n';
function bounded({ what, full, fullOut, lenient, fullText, tiers, render, incomplete }) {
  const give = text => { if (fullOut) writeFull(path.resolve(fullOut), fullText); return text; };
  if (full) return give(fullText);
  let smallest = '';
  for (const tier of tiers) {
    smallest = finish(render(tier));
    if (bytesOf(smallest) <= BUNDLE_LIMITS.textBytes) return give(smallest);
  }
  if (!fullOut && lenient) return fullText;
  if (!fullOut) fail('bundle-too-large', 'the ' + what + ' is ' + bytesOf(smallest) + ' bytes with every optional detail shortened, over the limit of ' + BUNDLE_LIMITS.textBytes + ' bytes. Run it again with --full-out FILE to write the complete text to a file and print a short notice here, or with --full to print all of it.');
  // The notice is made before the file is written, so a refusal leaves no file behind.
  const notice = finish(incomplete());
  if (bytesOf(notice) > BUNDLE_LIMITS.textBytes) fail('bundle-too-large', 'even the short notice for the ' + what + ' is ' + bytesOf(notice) + ' bytes, over the limit of ' + BUNDLE_LIMITS.textBytes + ' bytes, and nothing was written. Use --full to print the complete text.');
  return give(notice);
}
const withFull = (result, fullText) => Object.defineProperty(result, 'fullMarkdown', { value: fullText, enumerable: false });

// lenient: the text is part of a JSON record, which is not bounded, so an oversize text is returned complete and not refused.
export function trustSection({ projectRoot, commit: sha, notes = null, full = false, fullOut = null, lenient = false }) {
  const root = projectRootOf(projectRoot), autoDir = path.join(root, AUTO_DIR);
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha ?? '')) fail('trust-usage', 'a full commit SHA is required');
  const receipt = readRecord(path.join(autoDir, 'build-check', sha + '.json'), 'build check receipt', r => receiptProblem(r, sha));
  if (receipt === null) fail('trust-receipt-missing', 'no build check receipt for commit ' + sha + '; run the build check on that commit first');
  // The receipt counts as an acceptance here exactly when the engine counts it (its version, the Lean-level comparison,
  // the externals records it relied on, the Lean checks of stitched files): a receipt the engine would not accept still
  // supplies the axiom lists below, but the section says that the build check did not accept it, and why.
  const verdict = buildCheckReceipt(root, sha);
  const build = !receipt.accepted ? { accepted: false, label: receipt.label }
    : verdict !== null && verdict.accepted ? { accepted: true, label: receipt.label }
      : { accepted: false, label: `not accepted (${verdict?.stale ?? 'the engine does not read this receipt'})` };
  const statements = receipt.specFiles.flatMap(f => f.statements.map(s => ({ file: f.path, name: s.name, built: s.status === 'built' && s.axioms !== null,
    axioms: s.axioms ?? [], flags: strings(s.flags) ? s.flags : [] })));
  const beyondLean = list => list.filter(a => !LEAN_STANDARD.includes(a));
  const records = loadExternals(root, autoDir);
  if (records === null && statements.some(s => s.built && beyondLean(s.axioms).length)) fail('trust-externals-missing', 'externals.json is absent but statements rest on axioms beyond Lean\'s three; run /fvs:auto-extract');
  const registry = (records ?? []).map(r => ({ record: r, layer: layerOf(r), rankOf: matcher(symbolPatterns(r.model.symbol)) }));
  const status = loadSpecStatus(root);
  const checked = readNotes(notes, status.specFiles.map(f => f.specFile), registry.map(x => x.record));

  // Join every statement's axiom list to the records. An axiom no record names stays visible. The records that name
  // an axiom are the ones with the best rank (an exact name beats a glob, and a name beats a shortened one). When several records name
  // it, or a looser match is passed over, the axiom is listed as ambiguous.
  const byRecord = new Map(registry.map(x => [x.record.id, { statements: new Set(), axioms: new Set() }]));
  const hitsOf = new Map(), ambiguous = new Map();
  const hitsFor = axiom => {
    if (!hitsOf.has(axiom)) {
      const matched = registry.map(x => ({ x, rank: x.rankOf(axiom) })).filter(e => e.rank !== null);
      const best = Math.min(...matched.map(e => e.rank));
      const hits = matched.filter(e => e.rank === best).map(e => e.x), looser = matched.filter(e => e.rank > best).map(e => e.x);
      if (hits.length > 1 || looser.length) ambiguous.set(axiom, { axiom, records: hits.map(x => x.record.id), looserMatches: looser.map(x => x.record.id) });
      // A looser match to a record that is not an accepted assumption is not taken as the record of the axiom, but it still counts as reached, so an open, blocked or retired record is never cleared by a closer match.
      hitsOf.set(axiom, { hits, reached: [...hits, ...looser.filter(x => x.record.status !== 'assumption-accepted')] });
    }
    return hitsOf.get(axiom);
  };
  const perStatement = statements.map(s => {
    const touched = new Map(), unnamed = [];
    for (const axiom of s.built ? beyondLean(s.axioms) : []) {
      const { hits, reached } = hitsFor(axiom);
      if (!hits.length) unnamed.push(axiom);
      for (const x of reached) {
        touched.set(x.record.id, x.record);
        byRecord.get(x.record.id).statements.add(s.file + '\0' + s.name);
        byRecord.get(x.record.id).axioms.add(axiom);
      }
    }
    const ids = [...touched.keys()];
    // A record that is not an accepted assumption is unresolved for this statement: open, blocked, or retired while the statement still rests on it.
    return { file: s.file, name: s.name, built: s.built, flags: s.flags, leanStandard: s.built ? s.axioms.filter(a => LEAN_STANDARD.includes(a)).length : null,
      accepted: ids.filter(id => touched.get(id).status === 'assumption-accepted'), unresolved: ids.filter(id => touched.get(id).status !== 'assumption-accepted'),
      unnamed };
  });
  const distinct = new Set(statements.filter(s => s.built).flatMap(s => s.axioms)), unnamedAxioms = new Set(perStatement.flatMap(s => s.unnamed));
  const tally = state => registry.filter(x => x.record.status === state).length;
  const recordRows = registry.map(x => ({ id: x.record.id, kind: x.record.kind, layer: x.layer, status: x.record.status,
    decision: x.record.decision ? { by: x.record.decision.by, at: x.record.decision.at } : null,
    retirementUnverified: x.record.retirementUnverified ?? null,
    statements: byRecord.get(x.record.id).statements.size, axioms: byRecord.get(x.record.id).axioms.size }));
  const specs = readSpecs(autoDir);
  const proofs = (specs?.prs ?? []).filter(pr => pr?.kind === 'proof');
  const lastRow = new Map((specs?.specs ?? []).map(row => [row.specFile, row]));
  const recordedHead = proofs.filter(pr => !pr.merged).at(-1) ?? null, merged = proofs.filter(pr => pr.merged).at(-1) ?? null;

  // Review rows. A record that is not an accepted assumption and that a file's statements rest on is an open
  // owner question for that file, whatever the caller states.
  const reviews = status.specFiles.map(f => {
    const rows = perStatement.filter(s => s.file === f.specFile || s.file.endsWith('/' + f.specFile) || f.specFile.endsWith('/' + s.file));
    const opened = [...new Set(rows.flatMap(s => s.unresolved))];
    const stated = checked.reviews[f.specFile] ?? null;
    // Changed since the review, judged on the file as it is at the checked commit; null when this
    // checkout does not hold that commit.
    const atCommit = bytesAtCommit(root, sha, f.specFile);
    const changed = atCommit === null ? null : hash(atCommit) !== lastRow.get(f.specFile)?.specSha256;
    return { specFile: f.specFile, round: f.round, verdict: f.verdict, label: f.label, changedSinceReview: changed, ownerChange: f.ownerChange,
      statements: rows.length, openRecords: opened, ownerQuestions: stated?.ownerQuestions ?? null, briefChanges: stated?.briefChanges ?? null };
  });
  const model = {
    schema: 'fvs/auto-pr-trust', schemaVersion: 1, authority: 'text for a pull request body; no proof, acceptance or dispatch authority',
    commit: sha, tree: receipt.tree ?? null, build,
    recordedProofPr: recordedHead === null ? null : { head: recordedHead.head ?? null, url: recordedHead.url ?? null, branch: recordedHead.branch ?? null },
    mergedProofPr: merged === null ? null : { mergeCommit: merged.mergeCommit ?? null },
    receiptFlags: strings(receipt.flags) ? receipt.flags : [],
    checks: { unverifiedRetired: recordRows.filter(r => r.retirementUnverified !== null).map(r => ({ id: r.id, why: r.retirementUnverified })),
      records: { total: registry.length, accepted: tally('assumption-accepted'), open: tally('open'), blocked: tally('blocked'), retired: tally('retired') },
      axioms: { distinct: distinct.size, leanStandard: LEAN_STANDARD.filter(a => distinct.has(a)).length, namedByRecords: distinct.size - LEAN_STANDARD.filter(a => distinct.has(a)).length - unnamedAxioms.size, namedByNoRecord: unnamedAxioms.size },
      statements: { total: statements.length, built: statements.filter(s => s.built).length, notBuilt: statements.filter(s => !s.built).map(s => s.name) },
      openRecordsInAxiomLists: recordRows.filter(r => (r.status === 'open' || r.status === 'blocked') && r.statements > 0).map(r => r.id),
      retiredRecordsInAxiomLists: recordRows.filter(r => r.status === 'retired' && r.statements > 0).map(r => r.id),
      recordsInNoAxiomList: recordRows.filter(r => r.layer !== 'translation-patch' && r.status !== 'retired' && r.statements === 0).map(r => r.id) },
    records: recordRows, statements: perStatement, reviews, unnamedAxioms: [...unnamedAxioms].sort(), ambiguousAxioms: [...ambiguous.values()].sort((a, b) => a.axiom.localeCompare(b.axiom)),
  };
  const fullText = finish(renderTrust(model, { full: true }));
  const markdown = bounded({ what: 'trust section', full, fullOut, lenient, fullText, render: tier => renderTrust(model, tier), incomplete: () => incompleteTrust(model),
    tiers: [{ cap: 300 }, { cap: 120 }, { cap: 60 }, { cap: 60, listAccepted: false }, { cap: 30, listAccepted: false }] });
  return withFull({ ...model, markdown }, fullText);
}

const statusLabel = r => (r.retirementUnverified ? 'open: retired, but the retirement is not verified' : r.status === 'retired' && r.statements > 0 ? 'retired, still in an axiom list: UNRESOLVED' : BOUNDARY_STATES[r.status]);
const unverifiedNote = list => 'Retired records counted as open, because the current extraction does not show them gone: ' + list.map(x => code(x.id) + ' (' + defang(x.why, false) + ')').join('; ') + '.';
const decisionText = r => (r.decision ? [r.decision.by, r.decision.at].filter(text).join(', ') || 'recorded, no detail' : 'none yet');
const STATUS_RANK = { open: 0, blocked: 1, retired: 2, 'assumption-accepted': 3 };

// The complete text, or with full false the compact one: the same sections, but the per-statement table becomes a
// table per spec file, accepted records are listed by id, and the caller's free text is clipped to cap characters.
export function renderTrust(m, { full = false, cap = Infinity, listAccepted = true } = {}) {
  const c = m.checks, out = [];
  let clipped = 0;
  const short = v => { const t = clip(v, cap); if (t !== String(v)) clipped++; return t; };
  const list = ids => (ids.length ? ids.map(code).join(', ') : 'none');
  const retiredIds = new Set(m.records.filter(r => r.status === 'retired').map(r => r.id));
  const pr = m.recordedProofPr, merge = m.mergedProofPr;
  out.push('## Trust base', '',
    `Commit ${code(m.commit)}. Build check: ${defang(m.build.label, false)}.`,
    ...(pr === null ? ['Recorded proof pull request head: none.'] : [
      `Recorded proof pull request: ${defang(pr.url ?? 'no URL recorded', false)}${pr.branch ? ' (branch ' + code(pr.branch) + ')' : ''}.`,
      `Recorded proof pull request head: ${pr.head ? code(pr.head) : 'no head recorded'}${!pr.head || pr.head === m.commit ? '' : ' (not the commit above; this text describes the commit above)'}.`]),
    ...(merge === null ? [] : [`Recorded merge of the proof pull request: ${merge.mergeCommit ? code(merge.mergeCommit) + '. A merge commit is not the checked head and is never compared with it.' : 'no merge commit recorded.'}`]),
    'Published head: not read. This text never calls GitHub; compare it with the pull request itself.', '',
    `${c.statements.built} of ${c.statements.total} statements were built by the check.${c.statements.notBuilt.length ? ' Not built: ' + list(c.statements.notBuilt) + '.' : ''}`,
    `externals.json holds ${c.records.total} records: ${c.records.accepted} accepted assumptions, ${c.records.open} open, ${c.records.blocked} blocked${c.records.retired ? ', ' + c.records.retired + ' retired' : ''}.`,
    ...((c.unverifiedRetired ?? []).length ? [unverifiedNote(c.unverifiedRetired)] : []),
    `The statements' axiom lists hold ${c.axioms.distinct} distinct axioms: ${c.axioms.leanStandard} from Lean's standard three, ${c.axioms.namedByRecords} named by an externals record and ${c.axioms.namedByNoRecord} named by no record.`,
    'Every statement also rests on the Aeneas and Charon translation and the Lean backend, which are trusted and not checked here.', '');
  if (m.receiptFlags.length) out.push(`Flags the build check raised: ${defangEach(m.receiptFlags).join('; ')}.`, '');
  if (m.ambiguousAxioms.length) {
    out.push('Axioms whose record is ambiguous. A record is matched to an axiom by name text only, which is not proof that the record covers it:',
      ...m.ambiguousAxioms.map(x => `- ${code(x.axiom)}: named by ${list(x.records)}${x.looserMatches.length ? '; a looser name match is passed over for ' + list(x.looserMatches) + ' (still counted as reached unless it is an accepted assumption)' : ''}`), '');
  }
  out.push('### What a pass means', '',
    'A pass means that a fresh reviewer found the statement faithful to the Rust code and strong enough to be useful. It is not a proof and it is not acceptance. Acceptance is the build check line above, for that commit only.', '',
    '| Spec file | Round | Verdict | Statements | Open owner questions | Reviewer brief changes |', '|---|---|---|---|---|---|');
  for (const r of m.reviews) {
    const questions = [...r.openRecords.map(id => (retiredIds.has(id) ? 'retired record ' + code(id) + ' still in its axiom list' : 'open record ' + code(id))), ...defangEach((r.ownerQuestions ?? []).map(short))];
    const briefChanges = r.briefChanges ? defangEach(r.briefChanges.map(short)) : null;
    const unstated = r.ownerQuestions === null || r.briefChanges === null;
    // A pass is plain only when the caller stated both lists and nothing qualifies it.
    const qualified = questions.length || r.briefChanges?.length || (r.verdict === 'pass' && r.ownerChange);
    const pass = qualified ? 'PASS, qualified' : unstated ? 'PASS, qualifications NOT STATED' : 'PASS';
    const notes = [r.verdict === 'pass' ? r.ownerChange : null,
      r.changedSinceReview === true ? 'CHANGED SINCE REVIEW: the file at this commit differs from the reviewed file'
        : r.changedSinceReview === null ? 'not checked against the commit: this checkout does not hold it' : null].filter(Boolean);
    const verdict = (r.verdict === 'pass' ? pass : r.label) + notes.map(note => '; ' + note).join('');
    out.push(`| ${cell(r.specFile)} | ${r.round} | ${cell(verdict)} | ${r.statements} | ${escapeCell(r.ownerQuestions === null ? [...questions, 'NOT STATED'].join('; ') : questions.join('; ') || 'none')} | ${escapeCell(briefChanges === null ? 'NOT STATED' : briefChanges.join('; ') || 'none')} |`);
  }
  if (!m.reviews.length) out.push('| (no review round is recorded) | | | | | |');
  out.push('', '### Records the statements rest on', '', '| Record | What it is | Status | Decision | Statements | Axioms |', '|---|---|---|---|---|---|');
  const rowOf = r => `| ${code(r.id)} | ${LAYERS[r.layer]} | ${statusLabel(r)} | ${cell(decisionText(r))} | ${r.layer === 'translation-patch' ? 'no per-statement link' : r.statements} | ${r.layer === 'translation-patch' ? 'not an axiom' : r.axioms} |`;
  const byRank = (a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || a.layer.localeCompare(b.layer) || a.id.localeCompare(b.id);
  // The compact table keeps every record that still needs a decision or an eye: open, blocked, and retired while a statement rests on it.
  const shown = full ? [...m.records].sort(byRank) : m.records.filter(r => r.status === 'open' || r.status === 'blocked' || (r.status === 'retired' && r.statements > 0)).sort(byRank);
  for (const r of shown) out.push(rowOf(r));
  if (!m.records.length) out.push('| (externals.json holds no record) | | | | | |');
  else if (!shown.length) out.push('| (no open, blocked or reached retired record) | | | | | |');
  if (!full) {
    const rest = m.records.filter(r => !shown.includes(r));
    out.push('');
    if (!listAccepted) { clipped++; out.push(`${rest.length} other records (accepted assumptions and retired records no statement rests on) are not listed by id in this text.`); }
    else for (const layer of Object.keys(LAYERS)) {
      const ids = rest.filter(r => r.layer === layer).map(r => r.id + (r.status === 'retired' ? ' (retired)' : ''));
      if (ids.length) out.push(`- ${LAYERS[layer]} (${ids.length}): ${ids.map(code).join(', ')}`);
    }
  }
  out.push('', `Open or blocked records in a statement's axiom list: ${list(c.openRecordsInAxiomLists)}. ${c.retiredRecordsInAxiomLists.length ? 'Retired records still in a statement\'s axiom list (unresolved): ' + list(c.retiredRecordsInAxiomLists) + '. ' : ''}Records in no statement's axiom list: ${list(c.recordsInNoAxiomList)}.`,
    'An axiom list shows what a statement can reach through the extracted code. It does not show which of those axioms a proof uses.', '');
  out.push('### Axioms no record names', '',
    m.unnamedAxioms.length ? m.unnamedAxioms.map(code).join(', ') + '.' : 'None.',
    m.unnamedAxioms.length ? 'These come from the receipt. No record in externals.json names them. Hand-written axioms are not recorded one by one; the record that accepted their behaviour does not name them either.' : '', '');
  if (full) {
    out.push('### Per statement', '', '| Statement | Accepted records in its axiom list | Open, blocked or retired records | Axioms no record names | Flags |', '|---|---|---|---|---|');
    for (const s of m.statements) {
      out.push(`| ${cell(s.name)} | ${s.built ? list(s.accepted) : 'not built'} | ${s.built ? list(s.unresolved) : 'not built'} | ${s.built ? s.unnamed.length : 'not built'} | ${s.flags.length ? escapeCell(defangEach(s.flags).join(', ')) : 'none'} |`);
    }
  } else {
    out.push('### Per spec file', '', '| Spec file | Statements | Not built | Rest on an open, blocked or retired record | Rest on axioms no record names | Flagged |', '|---|---|---|---|---|---|');
    for (const file of [...new Set(m.statements.map(s => s.file))]) {
      const rows = m.statements.filter(s => s.file === file);
      out.push(`| ${cell(file)} | ${rows.length} | ${rows.filter(s => !s.built).length} | ${rows.filter(s => s.unresolved.length).length} | ${rows.filter(s => s.unnamed.length).length} | ${rows.filter(s => s.flags.length).length} |`);
    }
    const flagged = m.statements.filter(s => s.flags.length);
    out.push('', '### Flagged statements', '');
    if (flagged.length) out.push('| Statement | Spec file | Flags |', '|---|---|---|', ...flagged.map(s => `| ${cell(s.name)} | ${cell(s.file)} | ${escapeCell(defangEach(s.flags).join(', '))} |`));
    else out.push('None.');
    out.push('', 'The complete per-statement table is not in this text. Run the command again with --full to print it, or with --full-out FILE to write it to a file.');
    if (clipped) out.push(`${clipped} items in this text are shortened or not listed; the complete text holds them.`);
  }
  return out.join('\n');
}

// Printed only when the parts of the section that must never be cut are over the byte limit on their own and the
// complete text went to a file: it says so, with the exact counts of what it leaves out, and carries none of it. It holds
// counts and a clipped label only, so its size does not depend on the project.
function incompleteTrust(m) {
  const c = m.checks;
  const flagged = m.statements.filter(s => s.flags.length).length;
  const changed = m.reviews.filter(r => r.changedSinceReview === true).length;
  const unstated = m.reviews.filter(r => r.ownerQuestions === null || r.briefChanges === null).length;
  return ['## Trust base (INCOMPLETE: do not paste this text)', '',
    `Commit ${code(m.commit)}. Build check: ${defang(clip(m.build.label, 200), false)}.`, '',
    `The parts of this section that must be shown in full are over ${BUNDLE_LIMITS.textBytes} bytes together, so none of them is shown here. Not shown: ${c.records.open + c.records.blocked + c.retiredRecordsInAxiomLists.length} open, blocked or reached retired records; ${m.unnamedAxioms.length} axioms no record names; ${c.statements.notBuilt.length} statements not built; ${flagged} flagged statements; ${m.receiptFlags.length} flags the build check raised; ${m.ambiguousAxioms.length} ambiguous axioms; ${changed} spec files changed since their review; ${unstated} spec file rows whose qualifications are NOT STATED. The complete text is in the file given with --full-out.`].join('\n');
}

// ---- Ruling list for the spec pull request -------------------------------------------------
// Each open boundary record is an exact claim that needs a model or an accepted assumption. The
// spec pull request lists them in plain words with the owner's choices, so the owner can rule at
// the merge and the proofs do not wait for an answer.
const CHOICES = [
  'Accept it as a named assumption. The proofs rest on it, and the record says it is a limitation and not a proof.',
  'Have it modelled (`/fvs:model-external`). The model is an assumption too, until it is proved to match the Rust code.',
  'Narrow the claim. The statement becomes a conditional statement with the behaviour as a hypothesis, or the item leaves the scope.',
  'Block it. The run stops on this claim until you decide.',
];
const NO_CLAIMS_STATED = 'NOT STATED. Name the exact claims that need it, or say that none does.';

// The findings that a review-fix loop left open at its round cap, from its finding ledger (fvs-build-check.mjs). The ledger
// is checked on its own here; that it fits the commit is what the declaration freeze gate checks.
function openFindingsOf(file) {
  let bytes;
  try { bytes = fs.readFileSync(file); } catch (e) { fail('findings-ledger-unreadable', `cannot read the finding ledger ${file} (${e.code})`); }
  try {
    const { ledger, ledgerSha256 } = validateFindingsLedger(bytes);
    const open = ledger.findings.filter(f => f.status === 'open').map(({ id, severity, file: leanFile, declaration, requestedAction, ruling }) => ({ id, severity, file: leanFile, declaration, requestedAction, ruling }));
    return { open, ledgerSha256, freezeBase: ledger.freezeBase, roundCap: ledger.roundCap };
  } catch (e) { fail(e.code ?? 'findings-ledger-invalid', e.message); }
}

export function rulingList({ projectRoot, notes = null, findingsLedger = null, full = false, fullOut = null, lenient = false }) {
  const root = projectRootOf(projectRoot), autoDir = path.join(root, AUTO_DIR);
  const records = loadExternals(root, autoDir);
  if (records === null) fail('trust-externals-missing', 'externals.json is absent; run /fvs:auto-extract before listing the claims that need a ruling');
  const checked = readNotes(notes, loadSpecStatus(root).specFiles.map(f => f.specFile), records);
  const open = records.filter(r => r.status === 'open').map(r => ({ id: r.id, layer: layerOf(r), source: r.source.symbol,
    claimedBehaviour: r.claimedBehaviour ?? null, reason: r.reason ?? null, claims: checked.claims[r.id] ?? null, retirementUnverified: r.retirementUnverified ?? null }));
  const unverified = open.filter(r => r.retirementUnverified !== null).map(r => ({ id: r.id, why: r.retirementUnverified }));
  const count = state => records.filter(r => r.status === state).length;
  const decided = { accepted: count('assumption-accepted'), blocked: count('blocked'), retired: count('retired') };
  const blocked = records.filter(r => r.status === 'blocked').map(r => r.id);
  const unlisted = Object.keys(checked.claims).filter(id => !open.some(r => r.id === id));
  const findings = findingsLedger === null ? null : openFindingsOf(findingsLedger);
  const model = { open, decided, blocked, unlisted, unverified, findings };
  const fullText = finish(renderRulings(model, { full: true }));
  const markdown = bounded({ what: 'ruling list', full, fullOut, lenient, fullText, render: tier => renderRulings(model, tier), incomplete: () => incompleteRulings(model),
    tiers: [{ cap: 300 }, { cap: 160 }, { cap: 80 }, { cap: 40 }] });
  return withFull({ schema: 'fvs/auto-pr-rulings', schemaVersion: 1, authority: 'text for a pull request body; no proof, acceptance or dispatch authority',
    open, decided, blocked, unlistedClaims: unlisted, unverifiedRetired: unverified, ...(findings ? { openFindings: findings.open, findingsLedgerSha256: findings.ledgerSha256 } : {}), markdown }, fullText);
}

// A list and not a table, with every text of the ledger in a code span of its own: there no link, image or HTML in it is
// read as Markdown, and no bar can end a cell.
function renderFindings({ open, ledgerSha256, freezeBase, roundCap }, cap) {
  const out = ['', '## Open review findings (at round cap)', ''];
  const from = `Finding ledger ${code(ledgerSha256)}, freeze base ${code(freezeBase)}`;
  if (!open.length) return [...out, `No review finding is open. ${from}.`];
  let clipped = 0;
  const shown = v => { const t = clip(v, cap); if (t !== v) clipped++; return code(defang(t, false)); };
  out.push(`The review rounds stopped (round cap ${roundCap}) with ${open.length} finding${open.length === 1 ? '' : 's'} open. The declaration freeze gate checks that each declaration below keeps its intended text, a theorem with ${code('sorry')} as its proof, and names its finding in an ${code('open:')} line of its docstring. ${from}.`, '');
  for (const f of open) {
    out.push(`- **${f.id}** (${f.severity}) ${code(defang(f.declaration, false))} in ${code(defang(f.file, false))}: ${shown(f.requestedAction)}`,
      `  - Ruling: ${f.ruling ? `${f.ruling.kind} by the ${f.ruling.by}, decision ${shown(f.ruling.decisionId)}: ${shown(f.ruling.scope)}` : 'none yet'}`);
  }
  if (clipped) out.push('', `${clipped} texts of these findings are shortened; run the command again with --full to print them in full, or with --full-out FILE to write them to a file.`);
  return out;
}

// Each claim is neutralised by itself: a stray backtick in one claim must not change what counts as code in the next.
const claimsText = (claims, short = v => v) => (claims === null ? NO_CLAIMS_STATED : claims.length ? defangEach(claims.map(short)).join('; ') : 'none (stated by caller)');

// The complete text keeps the choices under each record. The compact text prints them once, then one table per
// kind of record, with the caller's free text clipped to cap characters and the number of clipped items stated.
function renderRulings(m, { full = false, cap = Infinity } = {}) {
  const out = ['## Claims that need a model or an accepted assumption', '',
    'These exact claims cannot be proved from the extraction alone: each rests on a function the extraction leaves without a model. Please rule on each one when you merge this pull request, so that the proofs do not wait for an answer. Nothing here is decided yet.', ''];
  let clipped = 0;
  const short = v => { const t = clip(v, cap); if (t !== String(v)) clipped++; return t; };
  if (!m.open.length) out.push('No record in externals.json is open, so no recorded boundary needs a ruling.', '');
  else if (full) {
    for (const r of m.open) {
      out.push(`### ${code(cell(r.id))}: ${cell(r.source)}`, '',
        `- What it is: ${LAYERS[r.layer]}.`,
        `- Claims that rest on it: ${escapeCell(claimsText(r.claims))}`,
        `- What the claim assumes: ${cell(r.claimedBehaviour ?? 'not recorded')}`,
        `- Why there is no model: ${cell(r.reason ?? 'not recorded')}`,
        '- Your choices:', ...CHOICES.map((choice, i) => `  ${i + 1}. ${choice}`), '');
    }
  } else {
    out.push('### Your choices for every claim below', '', ...CHOICES.map((choice, i) => `${i + 1}. ${choice}`), '', `### Open claims (${m.open.length})`, '');
    for (const layer of Object.keys(LAYERS)) {
      const rows = m.open.filter(r => r.layer === layer).sort((a, b) => a.id.localeCompare(b.id));
      if (!rows.length) continue;
      out.push(`#### ${LAYERS[layer]} (${rows.length})`, '', '| Record | Source | Claims that rest on it | What the claim assumes | Why there is no model |', '|---|---|---|---|---|');
      for (const r of rows) out.push(`| ${code(cell(r.id))} | ${cell(short(r.source))} | ${escapeCell(claimsText(r.claims, short))} | ${cell(short(r.claimedBehaviour ?? 'not recorded'))} | ${cell(short(r.reason ?? 'not recorded'))} |`);
      out.push('');
    }
    if (clipped) out.push(`${clipped} texts in this table are shortened; run the command again with --full to print them in full, or with --full-out FILE to write them to a file.`, '');
  }
  if (m.unlisted.length) out.push(`The notes name claims for records that already hold a decision, so they are not listed: ${m.unlisted.map(code).join(', ')}.`, '');
  if ((m.unverified ?? []).length) out.push(unverifiedNote(m.unverified), '');
  if (m.blocked.length) out.push(`Blocked records, on which the run stops until you decide: ${m.blocked.map(code).join(', ')}.`, '');
  out.push(`${m.decided.accepted} records already hold an accepted assumption and ${m.decided.blocked} are blocked${m.decided.retired ? ', and ' + m.decided.retired + ' are retired' : ''}; they are not asked again. This list is only as complete as the records: a function the extraction left without a model that no record names is not here, so the reviewers confirm before this pull request opens that each such function has a record.`);
  if (m.findings) out.push(...renderFindings(m.findings, cap));
  return out.join('\n');
}

// Printed only when even the shortest table is over the byte limit and the complete text went to a file. It holds
// counts only, so a long record id cannot make it longer than the limit.
function incompleteRulings(m) {
  const unstated = m.open.filter(r => r.claims === null).length;
  return ['## Claims that need a model or an accepted assumption (INCOMPLETE: do not paste this text)', '',
    `${m.open.length} claims are open (${unstated} of them with the claims that rest on them NOT STATED) and ${m.blocked.length} records are blocked.${m.findings ? ` ${m.findings.open.length} review findings are open at the round cap.` : ''} Their text is over ${BUNDLE_LIMITS.textBytes} bytes even with every text shortened, so none of it is shown here. The complete list is in the file given with --full-out.`, '',
    '### Your choices for every claim', '', ...CHOICES.map((choice, i) => `${i + 1}. ${choice}`)].join('\n');
}

// trust and rulings: markdown by default (paste it into the body), or the record as JSON. --full prints the
// complete text and --full-out FILE writes it to a new file; the default text stays within the byte limit.
function textCli(command, args) {
  const allowed = command === 'trust' ? ['--project-root', '--commit', '--notes', '--format', '--full-out', '--full'] : ['--project-root', '--notes', '--findings-ledger', '--format', '--full-out', '--full'], flags = {};
  const usage = command + ' --project-root DIR' + (command === 'trust' ? ' --commit SHA' : '') + ' [--notes FILE]' + (command === 'trust' ? '' : ' [--findings-ledger FILE]') + ' [--format markdown|json] [--full] [--full-out FILE]';
  while (args.length) {
    const k = args.shift();
    if (!allowed.includes(k) || Object.hasOwn(flags, k)) fail('bundle-usage', usage);
    if (k === '--full') { flags[k] = true; continue; }
    const v = args.shift();
    if (!v) fail('bundle-usage', usage);
    flags[k] = v;
  }
  if (!flags['--project-root'] || !['markdown', 'json', undefined].includes(flags['--format'])) fail('bundle-usage', usage);
  const options = { projectRoot: flags['--project-root'], notes: flags['--notes'] && path.resolve(flags['--notes']), full: flags['--full'] === true,
    fullOut: flags['--full-out'] ?? null, lenient: flags['--format'] === 'json' };
  const result = command === 'trust' ? trustSection({ ...options, commit: flags['--commit'] }) : rulingList({ ...options, findingsLedger: flags['--findings-ledger'] ?? null });
  return flags['--format'] === 'json' ? result : result.markdown;
}

async function cli(args) {
  const command = args.shift();
  if (command === 'trust' || command === 'rulings') return textCli(command, args);
  fail('bundle-usage', 'trust|rulings --project-root DIR [--commit SHA] [--notes FILE] [--format markdown|json] [--full] [--full-out FILE]');
}
let direct = false; try { direct = fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch {}
if (direct) {
  try { const result = await cli(process.argv.slice(2)); process.stdout.write(typeof result === 'string' ? result : JSON.stringify(result, null, 2) + '\n'); }
  catch (e) { console.log(JSON.stringify({ status: 'unverified', code: e.code ?? 'bundle-unverified', message: e.message }, null, 2)); process.exitCode = e.code==='cancelled'?130:7; }
}
