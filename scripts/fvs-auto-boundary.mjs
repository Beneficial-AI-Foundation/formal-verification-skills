#!/usr/bin/env node
// Sandbox-to-host boundary for the auto track. Opt-in, and EXPERIMENTAL (`experimental/v1`): the envelope and the host
// records can change until the protocol has been used in real runs. Without it the direct draft pull request route stays.
//
// A sandbox writes request files into an outbox. The host reads them as untrusted data, checks what can be checked against
// a Git object store that only the host writes, and answers through an inbox. Every record that carries authority
// (receipts, decisions, approvals, held reports, the publish ledger) is in a host-only directory that no sandbox mounts.
//
// What it does not do:
//   - It does not authenticate who runs a host command. Approvals, rulings and classifications are the owner's, and the
//     protection is that the host state directory is outside every sandbox mount. It checks the checkout, the outbox and the
//     inbox; keep the host state out of any other mount yourself.
//   - It runs no build and trusts none, and nobody should build sandbox code on the host because of it. A build result from
//     the sandbox is always labelled `sandbox-claimed`. The one thing it takes from fvs-build-check.mjs is the declaration
//     freeze gate, which only compares files that git holds.
//   - It contains no publisher and no reviewer. `redeemPublish` and `runSeat` call the adapter they are given.
//   - Its path checks run before every read and write, but they are static, like those of the other helpers: a process of
//     the same host user that swaps a directory between a check and the use is outside what it defends against.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { WORD, addressOf, checkPrefixShape, cleanEnvironment, scrub, stripCredential } from './fvs-auto-push.mjs';
import { FINDING_ID, OWNER_DOMAINS, Refusal, checkDeclarationFreeze, validateFindingsLedger } from './fvs-build-check.mjs';

export const SCHEMA_VERSION = 'experimental/v1';
export const MAX_ENVELOPE_BYTES = 1024 * 1024;
const MAX_STATE_BYTES = 64 * 1024 * 1024;
const MAX_CLAIMS = 200;
const LIMITS = { maxResumesPerPacket: 5, maxResumesPerDay: 3, maxNewRequestsPerTick: 200, maxConcurrentSeats: 2, seatTimeoutMs: 30 * 60 * 1000 };

export { OWNER_DOMAINS };
export const DECISION_DOMAINS = [...OWNER_DOMAINS, 'mechanical'];
export const STOP_CODES = ['awaiting-owner-ruling', 'awaiting-publish-approval', 'claim-mismatch-cap', 'provider-refused',
  'counterexample-held', 'loop-cap', 'unchanged-evidence-parked', 'ready-for-resume', 'completed'];
// A sandbox may say why it paused. It may not say that it is done or that the host parked it.
const SANDBOX_STOP_CODES = ['awaiting-owner-ruling', 'awaiting-publish-approval', 'ready-for-resume'];
export const SEAT_KINDS = ['spec-review', 'adversarial-review', 'assumption-falsification', 'final-host-review'];
const SEAT_VERDICTS = ['pass', 'fail', 'inconclusive'];
// Abstract names. The runner of the host maps each one to a provider, so a sandbox can only pick from this list.
export const PROVIDER_SLOTS = ['provider-a', 'provider-b', 'reviewer-seat', 'verifier-seat'];
export const PUBLISH_OPERATIONS = ['push', 'pr-create', 'pr-edit'];
export const FORBIDDEN_OPERATIONS = ['pr-comment', 'pr-review', 'pr-merge'];

export class BoundaryError extends Error {
  constructor(code, message, details = {}) { super(message); this.code = code; this.details = details; }
}
const fail = (code, message, details) => { throw new BoundaryError(code, message, details); };

// ---- small validators ---------------------------------------------------------------------------------------

export const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');
const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (object, key) => (Object.hasOwn(object, key) ? object[key] : undefined);
const token = () => crypto.randomBytes(8).toString('hex');

// JSON with sorted keys, so that a digest does not depend on the order in which a writer listed the fields.
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (plain(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value ?? null);
}

function only(value, allowed, what) {
  if (!plain(value)) fail('invalid-request', `${what} must be an object`);
  const extra = Object.keys(value).filter((key) => !allowed.includes(key));
  if (extra.length) fail('unknown-field', `${what} has ${extra.length} field(s) that ${SCHEMA_VERSION} does not know: ${JSON.stringify(extra.slice(0, 5))}`);
}
const matching = (pattern, what) => (value) => (typeof value === 'string' && pattern.test(value) ? value : fail('invalid-request', `${what} is missing or not in the accepted form`));
// Lower case only: request ids name files, and two ids that differ in case would be one file on macOS.
const requestIdOf = matching(/^[a-z0-9][a-z0-9_-]{0,63}$/, 'requestId');
const packageIdOf = matching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, 'packageId');
const decisionIdOf = matching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, 'decisionId');
const digestOf = matching(/^[0-9a-f]{64}$/, 'evidenceDigest');
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const isSha = (value) => typeof value === 'string' && COMMIT_ID.test(value);
const shaOf = matching(COMMIT_ID, 'a commit id (full, lower-case hex)');
const slotOf = matching(/^[a-z0-9][a-z0-9_-]{0,31}$/, 'providerSlot');
const oneOf = (list, what) => (value) => (list.includes(value) ? value : fail('invalid-request', `${what} must be one of ${list.join(', ')}`));

// Text that a person will read. Control characters and bidirectional overrides can make a terminal show something else.
function textOf(value, what, { max = 4096, multiline = true } = {}) {
  if (typeof value !== 'string' || value.trim() === '' || value.length > max) fail('invalid-request', `${what} must be non-empty text of at most ${max} characters`);
  const unsafe = multiline ? /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/ : /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
  if (unsafe.test(value)) fail('unsafe-text', `${what} holds a control or direction-changing character`);
  return value;
}

function repoPathOf(value) {
  const bad = typeof value !== 'string' || value === '' || value.length > 512 || /[\\\u0000-\u001f\u007f]/.test(value) || /^[-/:]/.test(value)
    || value.split('/').some((part) => part === '' || part === '.' || part === '..' || part.toLowerCase() === '.git');
  return bad ? fail('unsafe-path', 'a file must be a plain path relative to the repository root') : value;
}

function branchNameOf(value, what) {
  if (typeof value !== 'string' || !value.split('/').every((part) => WORD.test(part)) || value.includes('..') || value.endsWith('.lock')) fail('invalid-request', `${what} is not a plain branch name`);
  return value;
}

// ---- directories, files and the lock ------------------------------------------------------------------------

// macOS and Windows volumes usually ignore case, so there two spellings of one directory count as one, also on a volume
// that does tell them apart.
const fold = (value) => (['darwin', 'win32'].includes(process.platform) ? value.normalize('NFC').toLowerCase() : value);

// Whether `child` is `parent` or inside it, for two real paths that exist: by name, and by device and inode of every folder
// above the child, which also sees one folder that is mounted under two names.
export function containsPath(parent, child) {
  const [outer, inner] = [fold(parent), fold(child)];
  if (inner === outer || inner.startsWith(outer.endsWith(path.sep) ? outer : outer + path.sep)) return true;
  const wanted = fs.statSync(parent, { bigint: true });
  for (let at = child; ; at = path.dirname(at)) {
    const seen = fs.statSync(at, { bigint: true });
    if (seen.dev === wanted.dev && seen.ino === wanted.ino) return true;
    if (path.dirname(at) === at) return false;
  }
}

function realDirectory(value, what) {
  if (typeof value !== 'string' || value === '') fail('missing-directory', `${what} is not given`);
  const named = path.resolve(value);
  let seen;
  try { seen = fs.lstatSync(named); } catch (error) { fail('missing-directory', `${what} cannot be read (${error.code})`); }
  if (seen.isSymbolicLink()) fail('symlink-rejected', `${what} is a symbolic link`);
  if (!seen.isDirectory()) fail('not-a-directory', `${what} is not a directory`);
  return fs.realpathSync.native(named);
}

const MOUNTED = ['checkoutDir', 'outboxDir', 'inboxDir'];
const DIRECTORIES = [...MOUNTED, 'hostStateDir', 'hostGitDir'];

// No directory of the boundary is another one or lies inside it, in either direction.
function assertSeparate(dirs) {
  const present = DIRECTORIES.filter((name) => dirs[name]);
  for (const outer of present) {
    for (const inner of present) {
      if (outer === inner || !containsPath(dirs[outer], dirs[inner])) continue;
      if (inner === 'hostGitDir' && MOUNTED.includes(outer)) fail('host-git-inside-mount', `the host Git object store is inside ${outer}, which the sandbox writes`);
      if (outer === 'checkoutDir') fail('boundary-inside-checkout', `${inner} is inside the checkout; put it outside`);
      fail('boundary-overlap', `${inner} and ${outer} overlap; each needs a folder of its own`);
    }
  }
}

// The directories by real path, and which directory each path led to at this moment.
function placeDirectories({ outboxDir, inboxDir, hostStateDir, checkoutDir, repoRoot, hostGitDir }) {
  const dirs = {
    outboxDir: realDirectory(outboxDir, 'the outbox'), inboxDir: realDirectory(inboxDir, 'the inbox'), hostStateDir: realDirectory(hostStateDir, 'the host state directory'),
    checkoutDir: realDirectory(checkoutDir ?? repoRoot, 'the checkout'), hostGitDir: hostGitDir === null || hostGitDir === undefined ? null : realDirectory(hostGitDir, 'the host Git object store'),
  };
  assertSeparate(dirs);
  const identity = DIRECTORIES.filter((name) => dirs[name]).map((name) => { const { dev, ino } = fs.lstatSync(dirs[name], { bigint: true }); return { name, dev, ino }; });
  return { ...dirs, identity };
}

// Runs before every read and write: each path is still the directory that openBoundary saw, and they are still apart.
function assertBoundary(ctx) {
  for (const { name, dev, ino } of ctx.identity) {
    let seen;
    try { seen = fs.lstatSync(ctx[name], { bigint: true }); } catch (error) { fail('boundary-replaced', `${name} can no longer be read (${error.code})`); }
    if (seen.isSymbolicLink()) fail('symlink-rejected', `${name} was replaced by a symbolic link`);
    if (!seen.isDirectory() || seen.dev !== dev || seen.ino !== ino || fs.realpathSync.native(ctx[name]) !== ctx[name]) fail('boundary-replaced', `${name} is not the directory that was opened`);
  }
  assertSeparate(ctx);
}

// Every command starts here. `now` is a function so that deadlines and daily limits can be tested without waiting.
export function openBoundary(options) {
  const ctx = { ...placeDirectories(options), now: options.now ?? (() => new Date()) };
  ctx.policy = readPolicy(ctx, options.policy);
  ctx.limits = { maxClaimRetries: ctx.policy.mechanicalRetries ?? 2, ...LIMITS, ...options.limits };
  for (const [name, value] of Object.entries(ctx.limits)) if (!Number.isInteger(value) || value < 0) fail('invalid-limit', `${name} must be a whole number of at least 0`);
  const slots = options.allowedProviderSlots ?? PROVIDER_SLOTS;
  if (!Array.isArray(slots) || slots.length === 0) fail('invalid-request', 'allowedProviderSlots must be a list of at least one slot');
  ctx.allowedProviderSlots = slots.map(slotOf);
  return ctx;
}

// The bytes of a regular file directly in `dir`, or null when there is none. Nothing is read through a link, and
// O_NONBLOCK keeps a pipe that was put in place of the file from blocking the host. `authority` is for files that only the
// host may write: a second name for such a file could lie where the sandbox writes.
function readRegular(ctx, dir, name, max, { authority = false } = {}) {
  assertBoundary(ctx);
  const file = path.join(dir, name);
  let fd;
  try {
    const seen = fs.lstatSync(file);
    if (seen.isSymbolicLink()) fail('symlink-rejected', 'the file is a symbolic link');
    if (!seen.isFile()) fail('not-regular-file', 'the entry is not a regular file');
    if (authority && seen.nlink !== 1) fail('hard-link-rejected', 'the file has more than one name (a hard link)');
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (error.code === 'ELOOP') fail('symlink-rejected', 'the file is a symbolic link');
    throw error;
  }
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile()) fail('not-regular-file', 'the entry is not a regular file');
    if (authority && opened.nlink !== 1) fail('hard-link-rejected', 'the file has more than one name (a hard link)');
    if (opened.size > max) fail('oversized', `the file is larger than ${max} bytes`);
    const buffer = Buffer.alloc(opened.size + 1);
    let length = 0;
    for (let got; length < buffer.length && (got = fs.readSync(fd, buffer, length, buffer.length - length, null)) > 0;) length += got;
    if (length > opened.size) fail('changed-while-reading', 'the file grew while it was read');
    return buffer.subarray(0, length);
  } finally { fs.closeSync(fd); }
}

function writeAtomic(ctx, dir, name, value, mode) {
  assertBoundary(ctx);
  if (fs.realpathSync.native(dir) !== dir) fail('symlink-rejected', 'the destination directory was replaced by a link');
  const temporary = path.join(dir, `.${name}.${token()}.tmp`);
  try {
    const fd = fs.openSync(temporary, 'wx', mode);
    try { fs.writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temporary, path.join(dir, name));
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function parseJson(bytes, code) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return fail(code, 'the file is not UTF-8 JSON'); }
}

// What each entry of a host record must look like. A record that carries authority is never read leniently: one entry that
// does not fit stops the command. The digests are computed again, so a changed field is found also when it is well formed.
const hex = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const text = (value) => typeof value === 'string' && value !== '';
const count = (value) => Number.isInteger(value) && value >= 0;
const RECEIPT_STATUSES = ['accepted', 'parked', 'bounced', 'preview-ready', 'queued', 'pending', 'stale-reopened', 'answered', 'blocked', 'rejected'];
const fromEnvelope = (entry) => (entry.requestId === null ? entry.envelopeSha256 === null : text(entry.requestId) && hex(entry.envelopeSha256));
// The classification that each status of a held report needs. A report that still waits has none.
const CLASSIFIED = { 'held-security-sensitive': 'security-sensitive', released: 'non-security' };
const isClassified = (entry) => entry.classification === CLASSIFIED[entry.status] && entry.classifiedBy === 'owner' && ['classifiedAt', 'reference'].every((key) => text(entry[key])) && !Number.isNaN(Date.parse(entry.classifiedAt));
const RECEIPT_SCHEMA = 'fvs/auto-boundary-receipt';
// A request that was refused or parked before its commit was looked at can have none.
const isReceipt = ({ receipt, headSha, status }) => receipt.schema === RECEIPT_SCHEMA && receipt.schemaVersion === SCHEMA_VERSION && typeof receipt.kind === 'string' && Object.hasOwn(REQUEST_KINDS, receipt.kind)
  && (receipt.kind === 'decision-request' ? headSha === null : isSha(headSha) || (headSha === null && ['rejected', 'parked'].includes(status)));
const LEDGERS = {
  receipts: (entry, id) => entry.requestId === id && hex(entry.sha256) && (entry.status === 'reserved' ? !Object.hasOwn(entry, 'receipt')
    : RECEIPT_STATUSES.includes(entry.status) && plain(entry.receipt) && entry.receipt.requestId === id && entry.receipt.sha256 === entry.sha256 && entry.receipt.status === entry.status && text(entry.receipt.packageId) && isReceipt(entry)),
  packages: ({ mismatches, stop, evidenceSeen, resumes }) => count(mismatches) && Array.isArray(evidenceSeen) && evidenceSeen.every(hex) && plain(resumes) && count(resumes.total) && plain(resumes.days) && Object.values(resumes.days).every(count)
    && (stop === null || (plain(stop) && STOP_CODES.includes(stop.stopCode) && hex(stop.evidenceDigest) && typeof stop.repeated === 'boolean' && typeof stop.resumed === 'boolean')),
  decisions: (entry, id) => DECISION_DOMAINS.includes(entry.domain) && text(entry.packageId) && ['pending', 'stale-reopened', 'answered'].includes(entry.status) && entry.questionDigest === questionDigestOf({ ...entry, decisionId: id })
    && Array.isArray(entry.requestIds) && entry.requestIds.every(text) && Array.isArray(entry.revisions) && entry.revisions.every((old) => plain(old) && hex(old.questionDigest)) && !Number.isNaN(Date.parse(entry.deadline))
    && (entry.status !== 'answered' || (plain(entry.answer) && text(entry.answer.ruling) && entry.answer.questionDigest === entry.questionDigest)),
  // Its own slot counts as allowed here, so that a shorter list of slots does not make old records unreadable. `runSeat` checks the list.
  seats: (entry) => text(entry.packageId) && ['queued', 'blocked', 'completed', 'held', 'waived-by-owner'].includes(entry.status) && canonicalJson(validateSeatRequest(entry.seat, [entry.seat.providerSlot])) === canonicalJson(entry.seat)
    && (Object.hasOwn(entry, 'holdId') ? text(entry.holdId) : entry.status !== 'held')
    && (!Object.hasOwn(entry, 'verdict') || (entry.status === 'completed' && SEAT_VERDICTS.includes(entry.verdict))),
  holds: (entry, id) => entry.holdId === id && ['packageId', 'seatRequestId', 'kind', 'reason'].every((key) => text(entry[key])) && isSha(entry.commitSha) && hex(entry.reportSha256)
    && (entry.status === HELD ? entry.classification === undefined : Object.hasOwn(CLASSIFIED, entry.status) && isClassified(entry)),
  previews: (entry) => text(entry.packageId) && ['pending', 'approved', 'declined', 'superseded'].includes(entry.status) && fromEnvelope(entry) && (entry.requestId === null ? entry.requestFile === null : text(entry.requestFile)) && canonicalJson(publishRequestOf(entry.request)) === canonicalJson(entry.request)
    && canonicalJson(entry.untrusted) === canonicalJson(untrustedOf(entry.request.claims)) && canonicalJson(entry.operations) === canonicalJson(operationsOf(entry)) && entry.bundleDigest === bundleDigestOf(entry),
  approvals: (entry) => text(entry.packageId) && fromEnvelope(entry) && hex(entry.bundleDigest) && text(entry.reference) && Array.isArray(entry.operations) && entry.operations.length > 0 && entry.operations.every((item) => plain(item) && PUBLISH_OPERATIONS.includes(item.op) && hex(item.digest)),
  'publish-ledger': (entry, id) => id === `${entry.previewId}:${entry.op}` && PUBLISH_OPERATIONS.includes(entry.op) && hex(entry.digest) && ['pending', 'completed', 'failed', 'unknown'].includes(entry.status)
    && ['packageId', 'repo', 'branch', 'headSha'].every((key) => text(entry[key])),
};

function checkEntries(ledger, entries) {
  for (const [id, entry] of Object.entries(entries)) {
    let good;
    try { good = plain(entry) && LEDGERS[ledger](entry, id); } catch { good = false; }
    if (!good) fail('corrupt-ledger', `${ledger}.json holds an entry that is not valid or was changed (${opaqueId('entry', id)})`);
  }
  return entries;
}

function loadRecord(ctx, name) {
  const bytes = readRegular(ctx, ctx.hostStateDir, `${name}.json`, MAX_STATE_BYTES, { authority: true });
  if (bytes === null) return null;
  const value = parseJson(bytes, 'host-state-corrupt');
  if (!plain(value) || value.schemaVersion !== SCHEMA_VERSION || !plain(value.entries)) fail('host-state-corrupt', `${name}.json is not a ${SCHEMA_VERSION} record`);
  return value.entries;
}
const saveRecord = (ctx, name, entries) => writeAtomic(ctx, ctx.hostStateDir, `${name}.json`, { schemaVersion: SCHEMA_VERSION, entries }, 0o600);

// The entries of one record, each valid on its own.
const entriesOf = (ctx, ledger) => (ctx.staged?.has(ledger) ? structuredClone(ctx.staged.get(ledger)) : checkEntries(ledger, loadRecord(ctx, ledger) ?? {}));

// Every report that a seat points to must be recorded, or a lost holds.json would look like "nothing is held". The seats are
// read first: a hold is written before its seat, so a command that runs meanwhile cannot make this fail.
function checkHeldSeats(ctx, seats) {
  const holds = entriesOf(ctx, 'holds');
  for (const [id, { holdId, packageId, seat }] of Object.entries(seats)) {
    if (holdId === undefined) continue;
    const hold = own(holds, holdId);
    if (hold?.seatRequestId !== id || hold.packageId !== packageId || hold.commitSha !== seat.commitSha || hold.kind !== seat.kind) fail('corrupt-ledger', `seats.json names a held report that holds.json does not have (${opaqueId('entry', id)})`);
  }
}

// Every preview from the mailbox still has the receipt of exactly its pull request. The previews are read first: a receipt is
// written before its preview, so a command that runs meanwhile cannot make this fail.
function checkPreviewReceipts(ctx) {
  const previews = Object.entries(entriesOf(ctx, 'previews')).filter(([, preview]) => preview.requestId !== null);
  const receipts = entriesOf(ctx, 'receipts');
  for (const [id, { requestId, envelopeSha256, packageId, request }] of previews) {
    const { sha256: digest, headSha, receipt } = own(receipts, requestId) ?? {};
    if (receipt?.kind !== 'pr-request' || digest !== envelopeSha256 || headSha !== request.headSha || receipt.packageId !== packageId || receipt.previewId !== id) fail('corrupt-ledger', `receipts.json does not hold the receipt of a preview (${opaqueId('entry', id)})`);
  }
}

// What an approval and a recorded operation say, computed from their preview, a preview against its receipt, and a released
// report against its file.
function checkRelated(ctx, ledger, entries) {
  if (['receipts', 'previews'].includes(ledger)) checkPreviewReceipts(ctx);
  if (ledger === 'seats') checkHeldSeats(ctx, entries);
  if (ledger === 'holds') {
    checkHeldSeats(ctx, entriesOf(ctx, 'seats'));
    const released = Object.entries(entries).filter(([, hold]) => hold.status === 'released');
    if (released.length) { const seats = load(ctx, 'seats'); for (const [holdId, hold] of released) heldReport(ctx, holdId, hold, seats); }
  }
  if (!['approvals', 'publish-ledger'].includes(ledger)) return;
  const previews = load(ctx, 'previews');
  for (const [id, entry] of Object.entries(entries)) {
    const previewId = ledger === 'approvals' ? id : entry.previewId;
    const preview = own(previews, previewId);
    const wanted = preview?.status !== 'approved' ? null : ledger === 'approvals' ? approvalFields(previewId, preview) : preview.request.operations.includes(entry.op) ? operationFields(previewId, entry.op, preview) : null;
    if (!wanted || Object.keys(wanted).some((key) => canonicalJson(wanted[key]) !== canonicalJson(entry[key]))) fail('corrupt-ledger', `${ledger}.json holds an entry that does not agree with its preview (${opaqueId('entry', id)})`);
  }
}

function load(ctx, ledger) {
  const entries = entriesOf(ctx, ledger);
  if (!ctx.staged?.has(ledger)) checkRelated(ctx, ledger, entries);
  return entries;
}
const save = (ctx, ledger, entries) => { if (ctx.staged) ctx.staged.set(ledger, entries); else saveRecord(ctx, ledger, entries); };
const reply = (ctx, name, value) => writeAtomic(ctx, ctx.inboxDir, name, value, 0o644);

// Changes several records as one step. `body` works on copies, so an error leaves nothing behind. The journal holds the new
// records until each is written, and the next command finishes what a crash cut off.
function transact(ctx, body) {
  const staged = new Map();
  const result = body({ ...ctx, staged });
  saveRecord(ctx, JOURNAL, Object.fromEntries(staged));
  replayJournal(ctx);
  return result;
}
const JOURNAL = 'journal';
function replayJournal(ctx) {
  const records = loadRecord(ctx, JOURNAL);
  if (records === null) return;
  for (const [ledger, entries] of Object.entries(records)) if (!Object.hasOwn(LEDGERS, ledger) || !plain(entries)) fail('corrupt-ledger', 'the journal names an unknown record'); else checkEntries(ledger, entries);
  for (const [ledger, entries] of Object.entries(records)) saveRecord(ctx, ledger, entries);
  fs.rmSync(path.join(ctx.hostStateDir, `${JOURNAL}.json`));
}

const LOCK = 'host-state.lock';
// One command at a time: two that redeem the same approval would publish twice. A lock that a crash left behind is not
// broken automatically, because nothing here can tell what the crashed command had already published.
function locked(ctx, body) {
  assertBoundary(ctx);
  const file = path.join(ctx.hostStateDir, LOCK);
  let fd;
  try { fd = fs.openSync(file, 'wx', 0o600); } catch (error) {
    if (error.code === 'EEXIST') fail('host-state-locked', `another boundary command holds ${LOCK}; if none is running, look at the publish ledger and then delete that file`);
    throw error;
  }
  // The file stays open until the end, so that its inode number cannot be given to another lock meanwhile.
  const directory = ctx.identity.find(({ name }) => name === 'hostStateDir');
  const lock = fs.fstatSync(fd, { bigint: true });
  const isStill = (at, wanted, kind) => { const seen = fs.lstatSync(at, { bigint: true, throwIfNoEntry: false }); return seen?.[kind]() === true && seen.dev === wanted.dev && seen.ino === wanted.ino; };
  // Removes only the lock of this command, in the directory it was made in. An error here must not hide the one of `body`,
  // and a lock that stays is the safe side.
  const release = () => {
    let mine = false;
    try { mine = isStill(ctx.hostStateDir, directory, 'isDirectory') && isStill(file, lock, 'isFile'); } catch { /* it stays */ }
    fs.closeSync(fd);
    if (mine) fs.rmSync(file, { force: true });
  };
  let result;
  try { fs.writeSync(fd, `${process.pid}\n`); replayJournal(ctx); result = body(); } catch (error) { release(); throw error; }
  if (result instanceof Promise) return result.finally(release);
  release();
  return result;
}

// ---- standing policy ----------------------------------------------------------------------------------------

const POLICY_RULES = { mechanicalRetries: (value) => Number.isInteger(value) && value >= 0 && value <= 10, deduplicateRequests: (value) => value === true,
  dependencySafeContinuation: (value) => typeof value === 'boolean', reminderHours: (value) => Number.isFinite(value) && value > 0 };
const OWNER_WORDS = /intent|model|security|classif|disclos|counterexample|github|push|publish|pull-request|(?:^|-)pr(?:-|$)|merge|comment|review|waive|approv|delegat|time-?out|default|ruling/;

// A policy can only tune mechanical behaviour. Anything that touches a domain only the owner decides is refused with its
// own code, wherever in the file it stands, and any other unknown rule is refused as well.
export function validatePolicy(policy) {
  if (!plain(policy) || policy.schemaVersion !== SCHEMA_VERSION) fail('policy-invalid', `a policy is an object with schemaVersion ${SCHEMA_VERSION}`);
  const { schemaVersion, ...rules } = policy;
  const words = (value) => value.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/[\s_.]+/g, '-').toLowerCase();
  const touches = (value) => (typeof value === 'string' ? OWNER_WORDS.test(words(value))
    : Array.isArray(value) ? value.some(touches) : plain(value) && Object.entries(value).some(([key, item]) => touches(key) || touches(item)));
  if (touches(rules)) fail('owner-domain-delegation-rejected', `a policy cannot delegate, approve, time out or waive what only the owner decides: ${OWNER_DOMAINS.join(', ')}`);
  for (const [name, value] of Object.entries(rules)) {
    if (!Object.hasOwn(POLICY_RULES, name)) fail('policy-rule-unknown', `unknown policy rule ${JSON.stringify(name)}; the rules are ${Object.keys(POLICY_RULES).join(', ')}`);
    if (!POLICY_RULES[name](value)) fail('policy-invalid', `${name} has a value that is not allowed`);
  }
  return { schemaVersion, ...rules };
}

function readPolicy(ctx, given) {
  if (given !== undefined && given !== null) return validatePolicy(given);
  const bytes = readRegular(ctx, ctx.hostStateDir, 'policy.json', MAX_ENVELOPE_BYTES, { authority: true });
  return bytes === null ? { schemaVersion: SCHEMA_VERSION } : validatePolicy(parseJson(bytes, 'policy-invalid'));
}

// ---- host-side checks of Git claims -------------------------------------------------------------------------

// Reads objects by id from the host's own bare store. Nothing here names the sandbox's checkout, and no GIT_* variable of
// the calling session, configuration outside the store, hook, external diff, replacement object or network fetch applies.
function hostGit(ctx, args, { input, encoding = 'utf8', maxBuffer = 32 * 1024 * 1024 } = {}) {
  assertBoundary(ctx);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_')));
  const run = spawnSync('git', ['--git-dir', ctx.hostGitDir, '--literal-pathspecs', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'diff.external=', '-c', 'protocol.allow=never', ...args], {
    cwd: ctx.hostStateDir, input, encoding, timeout: 30000, maxBuffer,
    env: { ...env, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  // The sandbox chooses the size of its files, so this one is a fault of the request and not of the host.
  if (run.error?.code === 'ENOBUFS') fail('git-object-too-large', 'a file named in the request is too large to check');
  if (run.error) fail('host-git-unreadable', `git could not read the host object store (${run.error.code})`);
  return { status: run.status, stdout: run.stdout };
}

// Before Git reads the store: it must hold its own objects, refs and settings. A link, an alternate or a setting that names
// another place could make it read what the sandbox writes.
function assertHostGit(ctx) {
  if (!ctx.hostGitDir) fail('host-git-missing', 'no host Git object store is configured, so no claim can be checked');
  assertBoundary(ctx);
  const at = (...parts) => path.join(ctx.hostGitDir, ...parts);
  for (const [name, isKind] of [['HEAD', 'isFile'], ['config', 'isFile'], ['objects', 'isDirectory'], ['refs', 'isDirectory']]) {
    const seen = fs.lstatSync(at(name), { throwIfNoEntry: false });
    if (seen?.isSymbolicLink()) fail('host-git-linked', `${name} of the host Git object store is a symbolic link`);
    if (!seen?.[isKind]()) fail('host-git-unreadable', `the host Git object store must be a readable bare repository, and it has no ${name}`);
  }
  for (const name of ['objects/info/alternates', 'objects/info/http-alternates', 'commondir']) {
    if (fs.lstatSync(at(name), { throwIfNoEntry: false })) fail('host-git-alternates', 'the host Git object store borrows objects from another repository; make a mirror that holds its own');
  }
  if (fs.readdirSync(ctx.hostGitDir, { recursive: true, withFileTypes: true }).some((entry) => entry.isSymbolicLink())) fail('host-git-linked', 'the host Git object store holds a symbolic link');
  const settings = hostGit(ctx, ['config', '--file', at('config'), '--no-includes', '--name-only', '-z', '--list']);
  if (settings.status !== 0) fail('host-git-unreadable', 'the configuration of the host Git object store cannot be read');
  if (settings.stdout.split('\0').some((name) => /^(?:core\.(?:worktree|hookspath)$|include\.|includeif\.|extensions\.)/i.test(name))) {
    fail('host-git-config', 'the host Git object store sets core.worktree, core.hooksPath, an include or an extension; make it with a plain "git init --bare"');
  }
  if (hostGit(ctx, ['rev-parse', '--is-bare-repository']).stdout.trim() !== 'true') fail('host-git-unreadable', 'the host Git object store must be a readable bare repository');
}

const isCommit = (ctx, sha) => hostGit(ctx, ['cat-file', '-t', sha]).stdout.trim() === 'commit';
const damaged = (what) => fail('corrupt-git-object', `the host Git object store cannot read ${what}; fetch it again`);

// Compared with the names that git lists: asking git for one name also finds a ref that differs in case, on a volume that
// ignores case.
function isTip(ctx, ref, sha) {
  const listed = hostGit(ctx, ['for-each-ref', '--format=%(refname)%00%(objectname)']);
  if (listed.status !== 0) damaged('its refs');
  return listed.stdout.split('\n').includes(`${ref}\0${sha}`);
}

// What a commit has at a path: null when nothing (or a folder) is there, else the blob, with `regular` false for a link or a
// submodule. An object that is missing or damaged is an error and never counts as an absent file.
function entryAt(ctx, sha, file) {
  const listed = hostGit(ctx, ['ls-tree', '-z', '--full-tree', sha, '--', file]);
  if (listed.status !== 0) damaged('the files of a commit');
  if (listed.stdout === '') return null;
  const entry = /^([0-7]{6}) (blob|tree|commit) ([0-9a-f]+)\t([^\0]+)\0$/.exec(listed.stdout);
  if (!entry || entry[4] !== file) damaged('the files of a commit');
  if (entry[2] === 'tree') return null;
  const regular = entry[1] === '100644' || entry[1] === '100755';
  if (regular && hostGit(ctx, ['cat-file', '-e', entry[3]]).status !== 0) damaged('a file of a commit');
  return { regular, blob: entry[3] };
}

function linesAt(ctx, sha, file) {
  const entry = entryAt(ctx, sha, file);
  if (!entry?.regular) return { regular: entry === null, lines: [] };
  const blob = hostGit(ctx, ['cat-file', 'blob', entry.blob]);
  return blob.status === 0 ? { regular: true, lines: blob.stdout.split(/\r?\n/) } : damaged('a file of a commit');
}

function claimsOf(claims) {
  only(claims, ['addedLines', 'markers', 'buildClaim', 'declarationFreeze'], 'claims');
  const list = (name, field) => {
    const items = claims[name] ?? [];
    if (!Array.isArray(items) || items.length > MAX_CLAIMS) fail('invalid-request', `claims.${name} must be a list of at most ${MAX_CLAIMS} claims`);
    return items.map((item) => {
      only(item, ['file', field], `an entry of claims.${name}`);
      return { file: repoPathOf(item.file), [field]: textOf(item[field], `claims.${name}.${field}`, { max: 2000, multiline: false }) };
    });
  };
  const found = { addedLines: list('addedLines', 'line'), markers: list('markers', 'pattern') };
  if (claims.buildClaim !== undefined) {
    only(claims.buildClaim, ['status', 'detail'], 'claims.buildClaim');
    found.buildClaim = { status: oneOf(['passed', 'failed', 'not-run'], 'claims.buildClaim.status')(claims.buildClaim.status) };
    if (claims.buildClaim.detail !== undefined) found.buildClaim.detail = textOf(claims.buildClaim.detail, 'claims.buildClaim.detail');
  }
  if (claims.declarationFreeze !== undefined) {
    only(claims.declarationFreeze, ['freezeBase', 'ledgerSha256'], 'claims.declarationFreeze');
    found.declarationFreeze = { freezeBase: shaOf(claims.declarationFreeze.freezeBase), ledgerSha256: ledgerDigestOf(claims.declarationFreeze.ledgerSha256) };
  }
  return found;
}

const ledgerDigestOf = matching(/^[0-9a-f]{64}$/, 'ledgerSha256');
// A finding ledger that the owner put into the host state, under its own digest. A sandbox can name one and cannot make one.
const heldLedger = (ctx, ledgerSha256) => readRegular(ctx, ctx.hostStateDir, `findings-ledger-${ledgerSha256}.json`, MAX_STATE_BYTES, { authority: true });

// The declaration freeze gate of fvs-build-check.mjs on the host's own Git objects. It runs no build and reads no checkout.
// The ledger is the host's: the one given here, or the one that the host state holds under `ledgerSha256`.
export function verifyBoundaryFreeze(ctx, input) {
  only(input, ['freezeBase', 'headSha', 'ledger', 'ledgerSha256'], 'the freeze to verify');
  const [freezeBase, headSha] = [shaOf(input.freezeBase), shaOf(input.headSha)];
  const ledgerSha256 = input.ledgerSha256 === undefined && input.ledger !== undefined ? undefined : ledgerDigestOf(input.ledgerSha256);
  const ledger = input.ledger ?? heldLedger(ctx, ledgerSha256) ?? fail('freeze-ledger-not-held', 'the host state holds no finding ledger with this digest');
  assertHostGit(ctx);
  const run = (args, stdin) => hostGit(ctx, args, { input: stdin && Buffer.from(stdin), encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 });
  try {
    return checkDeclarationFreeze({ run, freezeBase, headSha, ledger, expectedLedgerSha256: ledgerSha256 });
  } catch (error) {
    if (error instanceof Refusal) damaged('the files of a commit');
    throw error;
  }
}

// The ref whose tip the head must be. A request that names a branch is always held to that branch: the sandbox can neither
// leave the ref out nor name another one.
function branchRefOf(branch, ref) {
  if (ref !== undefined && ref !== null && (typeof ref !== 'string' || !ref.startsWith('refs/'))) fail('invalid-request', 'expectedBranchRef must be a full ref name (refs/...)');
  if (branch === undefined || branch === null) return ref === undefined || ref === null ? null : branchNameOf(ref, 'expectedBranchRef');
  const wanted = `refs/heads/${branchNameOf(branch, 'branch')}`;
  return ref === undefined || ref === null || ref === wanted ? wanted : fail('branch-ref-mismatch', 'expectedBranchRef is not the ref of the branch that the request names');
}

const untrustedOf = (claims) => ({ label: 'Untrusted Sandbox Claim', build: { verification: 'sandbox-claimed', claim: claims.buildClaim ?? null } });

// Checks the claims of a pause or a pull request against the host's objects. A line counts as added only when the file
// at the head has it and the same file at the base does not. The base is the sandbox's own choice: the owner sees it in the
// preview, and the approval is bound to it.
// shortcut: a renamed file compares with nothing at the base, add rename detection when runs start to move files.
export function verifyClaims(ctx, input) {
  only(input, ['headSha', 'baseSha', 'branch', 'expectedBranchRef', 'claims'], 'the claims to verify');
  const headSha = shaOf(input.headSha);
  const baseSha = input.baseSha === undefined || input.baseSha === null ? null : shaOf(input.baseSha);
  const ref = branchRefOf(input.branch, input.expectedBranchRef);
  const claims = claimsOf(input.claims ?? {});
  if (claims.addedLines.length && baseSha === null) fail('invalid-request', 'a claim about added lines needs a baseSha');
  assertHostGit(ctx);
  const mismatches = [];
  const facts = [];
  const check = (good, code, fact, where = {}) => { if (good) facts.push({ fact, ...where }); else mismatches.push({ code, ...where }); return good; };
  let usable = check(isCommit(ctx, headSha), 'head-absent', 'the head commit is in the host object store', { headSha });
  if (baseSha !== null) {
    usable = check(isCommit(ctx, baseSha), 'base-absent', 'the base commit is in the host object store', { baseSha }) && usable;
    if (usable) {
      const { status } = hostGit(ctx, ['merge-base', '--is-ancestor', baseSha, headSha]);
      if (status !== 0 && status !== 1) damaged('the history of a commit');
      usable = check(status === 0, 'base-not-ancestor', 'the base commit is an ancestor of the head', { baseSha });
    }
  }
  if (ref !== null) check(isTip(ctx, ref, headSha), 'stale-head', 'the head is the tip of the expected ref', { ref });
  if (usable) {
    const cache = new Map();
    const at = (sha, file) => {
      const key = `${sha}:${file}`;
      if (!cache.has(key)) cache.set(key, linesAt(ctx, sha, file));
      return cache.get(key);
    };
    claims.addedLines.forEach(({ file, line }, index) => {
      const where = { claim: 'addedLines', index, file };
      if (!at(headSha, file).lines.includes(line)) mismatches.push({ code: 'added-line-missing', ...where });
      else if (!at(baseSha, file).regular) mismatches.push({ code: 'not-a-regular-file', ...where });
      else check(!at(baseSha, file).lines.includes(line), 'line-already-at-base', 'the line is at the head and not at the base', where);
    });
    // A marker is literal text. A pattern from the sandbox is never compiled as a regular expression.
    claims.markers.forEach(({ file, pattern }, index) => check(at(headSha, file).lines.some((line) => line.includes(pattern)), 'marker-missing', 'the marker is in the file at the head', { claim: 'markers', index, file }));
    if (claims.declarationFreeze) {
      const { freezeBase, ledgerSha256 } = claims.declarationFreeze;
      const where = { claim: 'declarationFreeze' };
      if (check(heldLedger(ctx, ledgerSha256) !== null, 'freeze-ledger-not-held', `the host holds the finding ledger ${ledgerSha256}`, where)) {
        const freeze = verifyBoundaryFreeze(ctx, { freezeBase, headSha, ledgerSha256 });
        if (freeze.ok) facts.push({ fact: `every declaration outside the ruled findings of that ledger is byte for byte as at ${freezeBase}`, ...where });
        else mismatches.push({ code: 'declaration-freeze-broken', ...where, kinds: [...new Set(freeze.problems.map(({ kind }) => kind))].sort() });
      }
    }
  }
  return {
    ok: mismatches.length === 0, headSha, baseSha, mismatches,
    hostVerified: { label: 'Host-Verified Fact', facts },
    untrusted: untrustedOf(claims),
  };
}

// What the loop guard compares. It holds the commits and the outcome that the host found, and nothing the sandbox can word or
// choose at the same commit: no summary, no build detail, no stop code and no list of claims.
const evidenceOf = ({ headSha, baseSha, mismatches }) => sha256(canonicalJson({ headSha, baseSha, outcome: mismatches.length ? mismatches.map(({ code }) => code).sort() : 'verified' }));

// ---- package stops, resumes and scheduling ------------------------------------------------------------------

const freshPackage = () => ({ mismatches: 0, stop: null, evidenceSeen: [], resumes: { total: 0, days: {} } });
const packageOf = (packages, id) => { if (!Object.hasOwn(packages, id)) packages[id] = freshPackage(); return packages[id]; };
const dayOf = (ctx) => ctx.now().toISOString().slice(0, 10);

function changePackage(ctx, packageId, change) {
  const packages = load(ctx, 'packages');
  const result = change(packageOf(packages, packageId));
  save(ctx, 'packages', packages);
  return result;
}

// What the owner or a reviewer added since the last pause is new evidence, so the same commit may be worked on again. It also
// settles a stop that waited for exactly this (`settles`).
const freshInput = (ctx, packageId, settles) => changePackage(ctx, packageId, (entry) => {
  entry.evidenceSeen = [];
  if (!entry.stop) return;
  entry.stop.repeated = false;
  if (entry.stop.stopCode === settles) entry.stop.settled = true;
});
// Stops that hold a package on their own, also when no question, preview, report or seat is recorded next to them. The last
// two are settled only by `releasePackage`.
const HOLDING_STOPS = ['awaiting-owner-ruling', 'awaiting-publish-approval', 'counterexample-held', 'provider-refused', 'loop-cap', 'unchanged-evidence-parked'];
const isWaiting = (stop) => stop !== null && !stop.resumed && (stop.stopCode === 'claim-mismatch-cap' || (HOLDING_STOPS.includes(stop.stopCode) && stop.settled !== true));

// A stop that a sandbox can ask for never replaces one that still waits, also at a new commit: only what the owner does
// settles that. A preview that is made meanwhile holds the package through its own record. A repeated pause is stored as a
// park, so that new evidence does not clear it either.
function putStop(ctx, packageId, stopCode, evidenceDigest) {
  return changePackage(ctx, packageId, (entry) => {
    const fromSandbox = SANDBOX_STOP_CODES.includes(stopCode);
    if (fromSandbox && isWaiting(entry.stop)) return { packageId, status: 'parked', stopCode: entry.stop.stopCode, repeated: false };
    const repeated = entry.evidenceSeen.includes(evidenceDigest);
    if (!repeated) entry.evidenceSeen.push(evidenceDigest);
    entry.stop = { stopCode: repeated && fromSandbox ? 'unchanged-evidence-parked' : stopCode, evidenceDigest, repeated, resumed: false, recordedAt: ctx.now().toISOString() };
    return { packageId, status: repeated ? 'parked' : 'stopped', stopCode: repeated ? 'unchanged-evidence-parked' : stopCode, repeated };
  });
}

export const recordStop = (ctx, { packageId, stopCode, evidenceDigest }) => locked(ctx, () => putStop(ctx, packageIdOf(packageId), oneOf(STOP_CODES, 'stopCode')(stopCode), digestOf(evidenceDigest)));

const anyOf = (ctx, ledger, packageId, open) => Object.values(load(ctx, ledger)).some((entry) => entry.packageId === packageId && open(entry));
const hasOpenDecision = (ctx, packageId) => anyOf(ctx, 'decisions', packageId, (decision) => decision.status !== 'answered');
const hasHeldReport = (ctx, packageId) => anyOf(ctx, 'holds', packageId, (hold) => hold.status !== 'released');

// Why a package may not go on now, as a stop code, or null. Read from the records each time, so an answer, a classification
// or a new day takes effect without a second place to update.
function blockOf(ctx, packageId) {
  const entry = own(load(ctx, 'packages'), packageId);
  if (entry?.stop?.stopCode === 'claim-mismatch-cap') return 'claim-mismatch-cap';
  if (hasHeldReport(ctx, packageId)) return 'counterexample-held';
  if (hasOpenDecision(ctx, packageId)) return 'awaiting-owner-ruling';
  if (anyOf(ctx, 'seats', packageId, (seat) => seat.status === 'blocked')) return 'provider-refused';
  if (anyOf(ctx, 'previews', packageId, (preview) => preview.status === 'pending')) return 'awaiting-publish-approval';
  if (!entry?.stop || entry.stop.resumed) return null;
  if (entry.stop.repeated) return 'unchanged-evidence-parked';
  if (HOLDING_STOPS.includes(entry.stop.stopCode) && entry.stop.settled !== true) return entry.stop.stopCode;
  if (entry.resumes.total >= ctx.limits.maxResumesPerPacket || (entry.resumes.days[dayOf(ctx)] ?? 0) >= ctx.limits.maxResumesPerDay) return 'loop-cap';
  return null;
}

// Decides whether a stopped package may resume, and counts the resume when it may. The mode is always a checkpoint resume
// that the owner launches: no adapter has yet shown that it can reach one exact session.
export const planResume = (ctx, { packageId }) => locked(ctx, () => {
  const stop = own(load(ctx, 'packages'), packageIdOf(packageId))?.stop ?? null;
  const answer = (allowResume, stopCode, reason) => ({ packageId, allowResume, resumeMode: 'owner-checkpoint', stopCode, reason });
  const block = blockOf(ctx, packageId);
  if (block) return answer(false, block, 'blocked');
  if (!stop) return answer(false, null, 'no-stop-recorded');
  if (stop.stopCode === 'completed') return answer(false, 'completed', 'completed');
  if (stop.resumed) return answer(false, stop.stopCode, 'already-resumed');
  changePackage(ctx, packageId, (entry) => {
    const day = dayOf(ctx);
    entry.resumes.total += 1;
    entry.resumes.days[day] = (entry.resumes.days[day] ?? 0) + 1;
    entry.stop.resumed = true;
  });
  return answer(true, 'ready-for-resume', 'resume-counted');
});

// The owner's way out of a park: it clears the mismatch count, the per-package resume count and undecided previews, and
// waives the named refused seats. The daily count stays, and so do open questions and held reports.
export const releasePackage = (ctx, { packageId, reference, waivedSeats = [] }) => locked(ctx, () => {
  packageIdOf(packageId);
  textOf(reference, 'reference');
  const seats = load(ctx, 'seats');
  for (const id of waivedSeats) {
    const seat = own(seats, id);
    if (seat?.packageId !== packageId || seat.status !== 'blocked') fail('unknown-seat', 'a waived seat must be a refused seat of this package');
    Object.assign(seat, { status: 'waived-by-owner', reference });
  }
  if (waivedSeats.length) save(ctx, 'seats', seats);
  const previews = load(ctx, 'previews');
  for (const preview of Object.values(previews)) if (preview.packageId === packageId && preview.status === 'pending') preview.status = 'declined';
  save(ctx, 'previews', previews);
  changePackage(ctx, packageId, (entry) => {
    const days = entry.resumes.days;
    Object.assign(entry, freshPackage(), { resumes: { total: 0, days }, release: { reference, at: ctx.now().toISOString() } });
    entry.stop = { stopCode: 'ready-for-resume', evidenceDigest: sha256(`release:${entry.release.at}`), repeated: false, resumed: false, recordedAt: entry.release.at };
  });
  return { packageId, status: 'released', stopCode: blockOf(ctx, packageId) ?? 'ready-for-resume' };
});

// Splits the packages the caller authorized into those that can run now and those that wait. A dependency counts as met
// only when the host recorded it as completed and nothing about it is open again (a question or a held report), so a cycle or
// an unknown name never becomes eligible.
export function scheduleEligiblePackages(ctx, { packages }) {
  if (!Array.isArray(packages)) fail('invalid-request', 'packages must be a list');
  const recorded = load(ctx, 'packages');
  const decisions = load(ctx, 'decisions');
  const completed = (id) => own(recorded, id)?.stop?.stopCode === 'completed' && !hasOpenDecision(ctx, id) && !hasHeldReport(ctx, id);
  const found = { eligible: [], parked: [], completed: [] };
  const ownerWaits = Object.values(decisions).some((decision) => decision.status !== 'answered');
  for (const item of packages) {
    only(item, ['packageId', 'authorized', 'dependsOn', 'decisionIds'], 'a package');
    const id = packageIdOf(item.packageId);
    if (completed(id)) { found.completed.push(id); continue; }
    const reason = item.authorized !== true ? 'not-authorized'
      : blockOf(ctx, id)
        ?? ((item.decisionIds ?? []).some((decision) => own(decisions, decision)?.status !== 'answered') ? 'awaiting-owner-ruling' : null)
        ?? ((item.dependsOn ?? []).every(completed) ? null : 'unresolved-dependency')
        ?? (ctx.policy.dependencySafeContinuation === false && ownerWaits ? 'awaiting-owner-ruling' : null);
    if (reason) found.parked.push({ packageId: id, reason }); else found.eligible.push(id);
  }
  return found;
}

// ---- owner decisions ----------------------------------------------------------------------------------------

const HOUR = 3600 * 1000;
// A sandbox chooses its own ids, and an id can carry words. Notifications show this instead.
export const opaqueId = (prefix, id) => `${prefix}-${sha256(id).slice(0, 16)}`;

// One question in one wording about one state of the evidence. An answer names this digest, so it can never be read as the
// answer to something else.
const questionDigestOf = ({ decisionId, domain, packageId, scope, question, evidenceDigest }) => sha256(canonicalJson({ decisionId, domain, packageId, scope, question, evidenceDigest }));

// Records a question. Under a known id, other content is a new revision: the earlier one moves to `revisions` with its answer
// and its requests, and the new one starts without an answer. The domain and the package of an id never change, and a
// sandbox cannot use the id of a security classification for another question.
function putDecision(ctx, input, requestId) {
  only(input, ['decisionId', 'domain', 'packageId', 'scope', 'evidenceDigest', 'question', 'deadline'], 'a decision');
  const asked = {
    domain: oneOf(DECISION_DOMAINS, 'domain')(input.domain), packageId: packageIdOf(input.packageId), scope: textOf(input.scope, 'scope'),
    evidenceDigest: digestOf(input.evidenceDigest), question: textOf(input.question, 'question', { max: 20000 }),
  };
  const id = decisionIdOf(input.decisionId);
  if (input.deadline !== undefined && Number.isNaN(Date.parse(input.deadline))) fail('invalid-request', 'deadline is not a date');
  const decisions = load(ctx, 'decisions');
  const prior = own(decisions, id);
  if (prior && prior.packageId !== asked.packageId) fail('decision-id-conflict', 'this decisionId belongs to another package');
  if (prior && prior.domain !== asked.domain) fail('decision-domain-conflict', 'this decisionId belongs to a question of another domain; use a new id');
  const questionDigest = questionDigestOf({ decisionId: id, ...asked });
  if (prior?.questionDigest === questionDigest) {
    if (requestId && !prior.requestIds.includes(requestId)) prior.requestIds.push(requestId);
  } else {
    if (prior && requestId && prior.domain === 'security-classification') fail('decision-id-conflict', 'the id of a security classification cannot be used for another question; use a new id');
    const deadline = input.deadline ?? prior?.deadline ?? new Date(ctx.now().getTime() + (ctx.policy.reminderHours ?? 24) * HOUR).toISOString();
    const { revisions = [], ...earlier } = prior ?? {};
    decisions[id] = {
      ...asked, questionDigest, status: ['answered', 'stale-reopened'].includes(prior?.status) ? 'stale-reopened' : 'pending', deadline: new Date(deadline).toISOString(), askedAt: ctx.now().toISOString(),
      requestIds: requestId ? [requestId] : [], revisions: prior ? [...revisions, earlier] : [],
    };
  }
  save(ctx, 'decisions', decisions);
  return { decisionId: id, questionDigest, status: decisions[id].status };
}
export const openDecision = (ctx, input) => locked(ctx, () => putDecision(ctx, input, null));

// The ruling as the sandbox sees it. A security classification says only that it was made.
const rulingReply = (id, entry) => ({ schemaVersion: SCHEMA_VERSION, status: 'answered', decisionId: id, ...(entry.domain === 'security-classification' ? {} : { ruling: entry.answer.ruling }) });

// Records the owner's answer. It names the digest and the domain of the question the owner read, so an answer to an earlier
// wording, other evidence or another kind of question is refused.
export const answerDecision = (ctx, { decisionId, ruling, questionDigest, domain, reference }) => locked(ctx, () => {
  const decisions = load(ctx, 'decisions');
  const entry = own(decisions, decisionId) ?? fail('unknown-decision', 'no such decision is recorded');
  if (entry.questionDigest !== questionDigest) fail('question-mismatch', 'questionDigest is not the one of the question as it stands; read it again before you answer');
  if (entry.domain !== domain) fail('question-mismatch', 'the answer names another domain than the question');
  const answer = { ruling: textOf(ruling, 'ruling', { max: 20000 }), reference: textOf(reference, 'reference'), questionDigest, at: ctx.now().toISOString() };
  if (entry.answer) entry.replacedAnswers = [...(entry.replacedAnswers ?? []), entry.answer];
  Object.assign(entry, { answer, status: 'answered' });
  save(ctx, 'decisions', decisions);
  freshInput(ctx, entry.packageId, 'awaiting-owner-ruling');
  for (const requestId of entry.requestIds) reply(ctx, `${requestId}.result.json`, rulingReply(decisionId, entry));
  return { decisionId, status: 'answered' };
});

// Whether a ruling still stands for the evidence a package has now. Other evidence reopens it.
export const evaluateDecision = (ctx, { decisionId, evidenceDigest }) => locked(ctx, () => {
  digestOf(evidenceDigest);
  const entry = own(load(ctx, 'decisions'), decisionId);
  if (!entry) return { decisionId, status: 'unknown', requiresOwner: true };
  if (entry.evidenceDigest !== evidenceDigest) {
    const { domain, packageId, scope, question } = entry;
    putDecision(ctx, { decisionId, domain, packageId, scope, question, evidenceDigest }, null);
  }
  const now = own(load(ctx, 'decisions'), decisionId);
  return now.status === 'answered' ? { decisionId, status: 'answered', requiresOwner: false, ruling: now.answer.ruling } : { decisionId, status: now.status, requiresOwner: true };
});

function remind(ctx) {
  const decisions = load(ctx, 'decisions');
  const time = ctx.now().getTime();
  let due = 0;
  for (const entry of Object.values(decisions)) {
    if (entry.status === 'answered' || time < Date.parse(entry.nextReminderAt ?? entry.deadline)) continue;
    due += 1;
    entry.nextReminderAt = new Date(time + (ctx.policy.reminderHours ?? 24) * HOUR).toISOString();
  }
  if (due) save(ctx, 'decisions', decisions);
  return due;
}

// A deadline never answers a question. When it passes, the result is a redacted reminder and the package stays parked.
export const checkDeadline = (ctx, { decisionId }) => locked(ctx, () => {
  const entry = own(load(ctx, 'decisions'), decisionId) ?? fail('unknown-decision', 'no such decision is recorded');
  const overdue = entry.status !== 'answered' && ctx.now().getTime() >= Date.parse(entry.deadline);
  return { decisionId, status: entry.status, overdue, autoApproved: false, reminder: overdue ? notificationOf(ctx) : null };
});

// ---- notifications ------------------------------------------------------------------------------------------

/**
 * The one thing a notifier adapter may read or send: ids made by the host or hashed, stop codes and whole numbers. No text
 * of a request, a report or a diff is ever in it. A notifier never gets `results` of `timerTick`: a requestId there is the
 * sandbox's own wording, and wording can carry a finding.
 */
function notificationOf(ctx) {
  const pick = (ledger, open) => Object.entries(load(ctx, ledger)).filter(([, entry]) => open(entry)).map(([id]) => id).sort();
  const decisions = pick('decisions', (entry) => entry.status !== 'answered');
  const held = pick('holds', (entry) => entry.status === 'held-pending-classification');
  const previews = pick('previews', (entry) => entry.status === 'pending');
  const stopCodes = {};
  const packages = new Set(['packages', 'decisions', 'holds', 'seats', 'previews'].flatMap((ledger) => (ledger === 'packages' ? Object.keys(load(ctx, ledger)) : Object.values(load(ctx, ledger)).map((entry) => entry.packageId))));
  for (const id of packages) { const code = blockOf(ctx, id); if (code) stopCodes[code] = (stopCodes[code] ?? 0) + 1; }
  return {
    schemaVersion: SCHEMA_VERSION, pendingDecisionIds: decisions.map((id) => opaqueId('decision', id)), heldCounterexampleIds: held, pendingPreviewIds: previews, stopCodes,
    counts: { pendingDecisions: decisions.length, heldCounterexamples: held.length, pendingPreviews: previews.length, blockedPackages: Object.values(stopCodes).reduce((sum, n) => sum + n, 0) },
  };
}
export const buildNotification = (ctx) => notificationOf(ctx);

// ---- review seats that run outside the sandbox --------------------------------------------------------------

const COMMAND_FIELDS = /^(?:commands?|cmd|shell|argv|args?|arguments|env|environment|scripts?|exec|flags?|options?|prompt|cwd|stdin)$/i;

// The one form in which a sandbox can ask for a review: typed fields, each with its own pattern. There is no field for a
// command, an argument or free text, so nothing from the sandbox can reach a command line through it.
export function validateSeatRequest(seat, allowedProviderSlots = PROVIDER_SLOTS) {
  if (!plain(seat)) fail('invalid-request', 'a seat request must be an object');
  if (Object.keys(seat).some((key) => COMMAND_FIELDS.test(key))) fail('free-form-command-rejected', 'a seat request cannot carry a command, arguments, an environment, a script or a prompt');
  only(seat, ['kind', 'commitSha', 'targetSymbol', 'assumptionId', 'files', 'providerSlot', 'ledgerSha256', 'findingIds'], 'a seat request');
  if ((seat.targetSymbol === undefined) === (seat.assumptionId === undefined)) fail('invalid-request', 'a seat request names either a targetSymbol or an assumptionId');
  if (!Array.isArray(seat.files) || seat.files.length === 0 || seat.files.length > MAX_CLAIMS) fail('invalid-request', `files must be a list of 1 to ${MAX_CLAIMS} paths`);
  if (!allowedProviderSlots.includes(slotOf(seat.providerSlot))) fail('provider-slot-not-allowed', 'the host has no such provider slot');
  const { findingIds } = seat;
  if (findingIds !== undefined) {
    if (seat.ledgerSha256 === undefined) fail('invalid-request', 'findingIds need the ledgerSha256 of the finding ledger that has them');
    if (!Array.isArray(findingIds) || findingIds.length === 0 || findingIds.length > MAX_CLAIMS || new Set(findingIds).size !== findingIds.length) fail('invalid-request', `findingIds must be a list of 1 to ${MAX_CLAIMS} different ids`);
  }
  return {
    kind: oneOf(SEAT_KINDS, 'kind')(seat.kind), commitSha: shaOf(seat.commitSha),
    ...(seat.targetSymbol !== undefined ? { targetSymbol: matching(/^[\p{L}_][\p{L}\p{N}_'.:!?]{0,255}$/u, 'targetSymbol')(seat.targetSymbol) }
      : { assumptionId: matching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, 'assumptionId')(seat.assumptionId) }),
    files: seat.files.map(repoPathOf), providerSlot: seat.providerSlot,
    ...(seat.ledgerSha256 === undefined ? {} : { ledgerSha256: ledgerDigestOf(seat.ledgerSha256) }),
    ...(findingIds === undefined ? {} : { findingIds: findingIds.map(matching(FINDING_ID, 'a finding id (F- and a number)')) }),
  };
}

// What does not fit in the finding ledger that a seat names: the host state must hold it, and it must have each finding.
function seatLedgerMismatches(ctx, { ledgerSha256, findingIds = [] }) {
  if (ledgerSha256 === undefined) return [];
  try {
    const { ledger } = validateFindingsLedger(heldLedger(ctx, ledgerSha256), { expectedLedgerSha256: ledgerSha256 });
    return findingIds.flatMap((id, index) => (ledger.findings.some((finding) => finding.id === id) ? [] : [{ code: 'finding-not-in-ledger', claim: 'findingIds', index }]));
  } catch (error) {
    if (error instanceof Refusal) return [{ code: 'freeze-ledger-not-held', claim: 'ledgerSha256' }];
    throw error;
  }
}

// The files of a seat request as blobs of the host's store. A name that is no regular file of the commit goes back to the
// sandbox by its place in the list, so a made-up name reaches no reviewer.
function seatFiles(ctx, seat) {
  const files = seat.files.map((file) => ({ path: file, entry: entryAt(ctx, seat.commitSha, file) }));
  return {
    mismatches: files.flatMap(({ entry }, index) => (entry?.regular ? [] : [{ code: 'file-absent', claim: 'files', index }])),
    blobs: files.map(({ path: file, entry }) => ({ path: file, blob: entry?.blob })),
  };
}

// Whether a provider already refused this review, for any package. The sandbox chooses the package and the files, so neither
// makes it another review: one more file would otherwise be enough to reach another provider.
const isRefused = (seats, seat) => Object.values(seats).some((entry) => entry.status === 'blocked'
  &&['kind', 'commitSha', 'targetSymbol', 'assumptionId'].every((key) => entry.seat[key] === seat[key]));

const HELD = 'held-pending-classification';
const heldDirectory = (ctx) => {
  assertBoundary(ctx);
  const dir = path.join(ctx.hostStateDir, 'held-counterexamples');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return realDirectory(dir, 'the folder of held reports');
};

// Why a report must not go back to the sandbox yet, or null. The reviewer has to say plainly that it holds no
// counterexample. A missing answer, one that is not a boolean and one that contradicts the verdict all hold the report.
function holdReason(kind, result) {
  if (result.containsCounterexample === true) return 'counterexample';
  if (result.containsCounterexample !== false) return 'counterexample-flag-missing';
  if (Object.keys(result).some((key) => !['status', 'providerSlot', 'containsCounterexample', 'verdict', 'report'].includes(key))) return 'unknown-result-field';
  if (result.status !== 'completed' || !SEAT_VERDICTS.includes(result.verdict) || typeof result.report !== 'string') return 'malformed-result';
  return kind === 'assumption-falsification' && result.verdict === 'fail' ? 'falsified-without-flag' : null;
}

const seatReply = (requestId, kind, result) => ({ schemaVersion: SCHEMA_VERSION, requestId, status: 'completed', kind, result });

// Binds a held report to its seat. `report` is all that the reviewer returned.
const reportDigestOf = ({ holdId, seatRequestId, packageId, commitSha, kind, report }) => sha256(canonicalJson({ holdId, seatRequestId, packageId, commitSha, kind, report }));

// The held report behind a hold, when it is still the one that was stored for exactly this seat. After a release the seat no
// longer waits for the report, and it can point to a later one.
function heldReport(ctx, holdId, hold, seats) {
  const stored = parseJson(readRegular(ctx, heldDirectory(ctx), `${holdId}.json`, MAX_STATE_BYTES, { authority: true }) ?? fail('corrupt-ledger', 'a held report is missing'), 'corrupt-ledger');
  const seat = own(seats, hold.seatRequestId);
  const same = plain(stored) && plain(stored.report) && ['holdId', 'seatRequestId', 'packageId', 'commitSha', 'kind'].every((key) => stored[key] === hold[key]);
  const linked = hold.status === 'released' ? seat?.status !== 'held' || seat.holdId !== holdId : seat?.holdId === holdId;
  if (!same || hold.reportSha256 !== reportDigestOf(stored) || seat?.packageId !== hold.packageId || seat.seat.commitSha !== hold.commitSha || seat.seat.kind !== hold.kind || !linked) fail('corrupt-ledger', 'a held report is not the one that was stored for its seat');
  return stored.report;
}

// Records what the seat runner got back. A provider that refuses leaves the seat blocked with its original requirement: it
// is never handed to another provider here. What came with a refusal is held like any other report.
export const recordSeatResult = (ctx, { requestId, result }) => locked(ctx, () => {
  const seats = load(ctx, 'seats');
  const entry = own(seats, requestId) ?? fail('unknown-seat', 'no such seat request was accepted');
  const holds = load(ctx, 'holds');
  if (!['queued', 'blocked'].includes(entry.status) || (entry.holdId && own(holds, entry.holdId)?.status !== 'released')) fail('seat-result-already-recorded', 'this seat already has a result');
  if (!plain(result)) fail('invalid-request', 'a seat result must be an object');
  const { seat, packageId } = entry;
  if (result.providerSlot !== seat.providerSlot) fail('silent-reroute-rejected', 'the result does not come from the provider slot that was asked');
  const refused = result.status === 'provider-refused';
  const reason = refused && result.containsCounterexample === false ? null : holdReason(seat.kind, result);
  const refusal = refused ? { code: 'provider-refused', rerouted: false } : {};
  delete entry.runningUntil;
  if (reason === null && refused) {
    const blocked = { status: 'blocked', ...refusal, seat };
    Object.assign(entry, { status: 'blocked', ...refusal });
    save(ctx, 'seats', seats);
    reply(ctx, `${requestId}.result.json`, { schemaVersion: SCHEMA_VERSION, requestId, ...blocked });
    return { requestId, ...blocked, wakeOwner: true };
  }
  if (reason === null) {
    reply(ctx, `${requestId}.result.json`, seatReply(requestId, seat.kind, result));
    // The verdict stays with the seat, because the copy in the inbox is in reach of the sandbox. A report that was held and
    // released later leaves none.
    Object.assign(entry, { status: 'completed', verdict: result.verdict });
    save(ctx, 'seats', seats);
    freshInput(ctx, packageId, 'provider-refused');
    return { requestId, status: 'completed', verdict: result.verdict, wakeOwner: false };
  }
  const holdId = `hold-${token()}`;
  const stub = { status: HELD, holdId, kind: seat.kind, ...refusal };
  const bound = { holdId, seatRequestId: requestId, packageId, commitSha: seat.commitSha, kind: seat.kind };
  // As it reads back from the file: a field that is undefined is not there any more.
  const report = JSON.parse(JSON.stringify(result));
  writeAtomic(ctx, heldDirectory(ctx), `${holdId}.json`, { schemaVersion: SCHEMA_VERSION, ...bound, seat, reason, report, recordedAt: ctx.now().toISOString() }, 0o600);
  transact(ctx, (staged) => {
    holds[holdId] = { ...bound, reason, status: HELD, reportSha256: reportDigestOf({ ...bound, report }) };
    save(staged, 'holds', holds);
    Object.assign(entry, { status: refused ? 'blocked' : 'held', holdId, ...refusal });
    save(staged, 'seats', seats);
  });
  reply(ctx, `${requestId}.result.json`, { schema: 'fvs/auto-boundary-held-stub', schemaVersion: SCHEMA_VERSION, ...stub });
  return { requestId, ...stub, wakeOwner: true };
});

// A review can take long, so its result waits up to a minute for another command to finish and is not thrown away.
async function whenUnlocked(body) {
  for (let tries = 0; ; tries += 1) {
    try { return body(); } catch (error) { if (error.code !== 'host-state-locked' || tries === 240) throw error; }
    await sleep(250);
  }
}

// Runs one accepted seat request through `runner`, an adapter of the host that holds no credential of the owner:
//   runner({ kind, commitSha, targetSymbol | assumptionId, files: [{ path, blob }], providerSlot, ledgerSha256?, findingIds?, hostGitDir, signal }) -> the seat result.
// `ledgerSha256` names a finding ledger that the host state holds (findings-ledger-<ledgerSha256>.json), `findingIds` findings in it.
// Those fields are all it gets: each passed its pattern, and each file is a blob of the host's own store. The run is not
// under the state lock, so other commands go on. A run that fails or takes too long leaves the seat as it was.
export async function runSeat(ctx, { requestId, runner }) {
  if (typeof runner !== 'function') fail('runner-missing', 'running a seat needs a runner adapter');
  const job = locked(ctx, () => {
    const seats = load(ctx, 'seats');
    const entry = own(seats, requestId) ?? fail('unknown-seat', 'no such seat request was accepted');
    const { seat } = entry;
    if (entry.status !== 'queued') fail('seat-not-queued', `this seat is ${entry.status}`);
    validateSeatRequest(seat, ctx.allowedProviderSlots);
    if (isRefused(seats, seat)) fail('provider-refused', 'a provider already refused this review; only the owner can waive that');
    const time = ctx.now().getTime();
    const running = Object.values(seats).filter((other) => other.runningUntil > time);
    if (running.includes(entry)) fail('seat-already-running', 'this seat is running');
    if (running.length >= ctx.limits.maxConcurrentSeats) fail('seat-limit-reached', `${running.length} seat(s) are running already`);
    assertHostGit(ctx);
    const { blobs, mismatches } = seatFiles(ctx, seat);
    mismatches.push(...seatLedgerMismatches(ctx, seat));
    if (mismatches.length) fail('claim-mismatch', 'the host does not hold every file and the finding ledger of this seat', { mismatches });
    entry.runningUntil = time + ctx.limits.seatTimeoutMs;
    save(ctx, 'seats', seats);
    return { ...seat, files: blobs, hostGitDir: ctx.hostGitDir };
  });
  const abort = new AbortController();
  let timer;
  try {
    const late = new Promise((_, reject) => { timer = setTimeout(() => { reject(new BoundaryError('seat-timeout', 'the seat runner did not finish in time')); abort.abort(); }, ctx.limits.seatTimeoutMs); });
    const result = await Promise.race([Promise.resolve().then(() => runner(Object.freeze({ ...job, signal: abort.signal }))), late]);
    return await whenUnlocked(() => recordSeatResult(ctx, { requestId, result }));
  } catch (error) {
    await whenUnlocked(() => locked(ctx, () => { const seats = load(ctx, 'seats'); delete seats[requestId].runningUntil; save(ctx, 'seats', seats); }));
    if (error instanceof BoundaryError) throw error;
    return fail('seat-runner-failed', `the seat runner failed (${scrub(error?.message ?? 'no message')})`);
  } finally { clearTimeout(timer); }
}

// The owner's classification of a held report. Only `non-security` sends it back to the sandbox. `security-sensitive` keeps
// it here, and the sandbox still sees the same stub, which does not say how it was classified.
export const classifyCounterexample = (ctx, { holdId, classification, reference }) => locked(ctx, () => {
  const holds = load(ctx, 'holds');
  const hold = own(holds, holdId) ?? fail('unknown-hold', 'no such report is held');
  oneOf(['non-security', 'security-sensitive'], 'classification')(classification);
  textOf(reference, 'reference');
  if (hold.status === 'released') fail('already-released', 'this report was already returned to the sandbox');
  const release = classification === 'non-security';
  const seats = load(ctx, 'seats');
  const report = heldReport(ctx, holdId, hold, seats);
  if (release) {
    // A refused seat stays refused: the owner classified what came with the refusal, and did not waive the review.
    const seat = seats[hold.seatRequestId];
    if (seat.status === 'held') seat.status = 'completed';
    reply(ctx, `${hold.seatRequestId}.result.json`, { ...seatReply(hold.seatRequestId, hold.kind, report), status: seat.status });
  }
  Object.assign(hold, { status: release ? 'released' : 'held-security-sensitive', classification, reference, classifiedBy: 'owner', classifiedAt: ctx.now().toISOString() });
  transact(ctx, (staged) => {
    save(staged, 'seats', seats);
    save(staged, 'holds', holds);
    if (release) freshInput(staged, hold.packageId, 'counterexample-held');
  });
  return { holdId, status: hold.status };
});

// ---- publishing: preview, approval, redemption --------------------------------------------------------------

const PUBLISH_FIELDS = ['repo', 'destination', 'branch', 'headSha', 'baseSha', 'expectedBranchRef', 'baseBranch', 'prNumber', 'expectedRemoteHead', 'title', 'body', 'operations', 'claims'];
const operationOf = (value) => {
  if (FORBIDDEN_OPERATIONS.includes(value)) fail('operation-forbidden', `${value} is never allowed: only the owner comments, reviews and merges`);
  return PUBLISH_OPERATIONS.includes(value) ? value : fail('operation-unsupported', `an operation is one of ${PUBLISH_OPERATIONS.join(', ')}`);
};

// A publish request in one normal form: every field present, with null where it does not apply.
function publishRequestOf(input) {
  only(input, PUBLISH_FIELDS, 'a publish request');
  if (!Array.isArray(input.operations) || input.operations.length === 0) fail('invalid-request', 'operations must name at least one operation');
  input.operations.forEach(operationOf);
  const operations = PUBLISH_OPERATIONS.filter((op) => input.operations.includes(op));
  if (operations.length !== input.operations.length || (operations.includes('pr-create') && operations.includes('pr-edit'))) fail('invalid-request', 'operations must be distinct, with at most one of pr-create and pr-edit');
  const pr = operations.some((op) => op !== 'push');
  const repo = matching(/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+$/, 'repo (OWNER/REPO)')(input.repo);
  const address = typeof input.destination === 'string' ? addressOf(input.destination) : null;
  if (!address || address.scheme === 'http' || stripCredential(input.destination) !== input.destination) fail('invalid-destination', 'destination must be a plain https or ssh address without user information');
  if (address.repo.toLowerCase() !== repo.toLowerCase()) fail('invalid-destination', 'destination and repo name different repositories');
  const branch = branchNameOf(input.branch, 'branch');
  if (!branch.includes('/') || checkPrefixShape(branch) !== null) fail('invalid-request', 'branch must be under a namespace such as fvs/ and not a shared branch');
  if (input.expectedRemoteHead === undefined) fail('invalid-request', 'expectedRemoteHead must be given: a commit id, or null when the branch is not on the remote yet');
  const headSha = shaOf(input.headSha);
  const request = {
    operations, repo, destination: input.destination, branch, headSha, baseSha: input.baseSha === undefined || input.baseSha === null ? null : shaOf(input.baseSha),
    expectedBranchRef: branchRefOf(branch, input.expectedBranchRef), expectedRemoteHead: input.expectedRemoteHead === null ? null : shaOf(input.expectedRemoteHead),
    baseBranch: pr ? branchNameOf(input.baseBranch, 'baseBranch') : null, title: pr ? textOf(input.title, 'title', { max: 256, multiline: false }) : null, body: pr ? textOf(input.body, 'body', { max: 65536 }) : null,
    prNumber: null, claims: claimsOf(input.claims ?? {}),
  };
  if (pr && request.baseSha === null) fail('invalid-request', 'a pull request needs a baseSha');
  if (operations.includes('pr-edit')) request.prNumber = Number.isInteger(input.prNumber) && input.prNumber > 0 ? input.prNumber : fail('invalid-request', 'pr-edit needs the prNumber it edits');
  if (!operations.includes('push') && request.expectedRemoteHead !== headSha) fail('remote-head-mismatch', 'without a push the remote branch must already be at headSha');
  return request;
}

// What the publisher is given for one operation.
function operationPayload(op, request) {
  const { repo, destination, branch, headSha, baseSha, expectedRemoteHead, title, body, baseBranch, prNumber } = request;
  if (op === 'push') return { op, repo, destination, branch, headSha, expectedRemoteHead };
  return { op, repo, destination, branch, baseBranch, baseSha, headSha, title, body, ...(op === 'pr-edit' ? { prNumber } : { draft: true }) };
}
// The digest of one operation covers every field that the owner saw, also those that this operation does not use, with the
// claims and what the preview says about them.
function operationDigest(op, { request, hostVerified, untrusted }) {
  const { repo, destination, branch, headSha, baseSha, expectedRemoteHead, title, body, baseBranch, prNumber, claims } = request;
  return sha256(canonicalJson({ op, repo, destination, branch, headSha, baseSha, expectedRemoteHead, title, body, baseBranch, prNumber, claims, hostVerified, untrusted }));
}
const operationsOf = (preview) => preview.request.operations.map((op) => ({ op, digest: operationDigest(op, preview) }));
// The bundle also names the request file it came from, or null for a preview that the host made itself.
const bundleDigestOf = (preview) => {
  const { packageId, requestId, envelopeSha256, requestFile, request } = preview;
  return sha256(canonicalJson({ schemaVersion: SCHEMA_VERSION, packageId, requestId, envelopeSha256, requestFile, request, operations: operationsOf(preview) }));
};

// What the host records about an approval and about one operation, apart from its outcome. `load` computes both again.
const approvalFields = (previewId, preview) => ({ previewId, packageId: preview.packageId, requestId: preview.requestId, envelopeSha256: preview.envelopeSha256, headSha: preview.request.headSha, bundleDigest: bundleDigestOf(preview), operations: operationsOf(preview) });
const operationFields = (previewId, op, preview) => { const { packageId, request } = preview; return { op, digest: operationDigest(op, preview), previewId, packageId, repo: request.repo, branch: request.branch, headSha: request.headSha, baseSha: request.baseSha }; };

function putPreview(ctx, packageId, request, { hostVerified, untrusted }, { requestId = null, envelopeSha256 = null, requestFile = null } = {}) {
  const source = { packageId, requestId, envelopeSha256, requestFile, request, hostVerified, untrusted };
  const bundleDigest = bundleDigestOf(source);
  const previews = load(ctx, 'previews');
  const pending = Object.entries(previews).filter(([, entry]) => entry.packageId === packageId && entry.status === 'pending');
  const same = pending.find(([, entry]) => entry.bundleDigest === bundleDigest);
  if (same) return { previewId: same[0], ...same[1] };
  for (const [, entry] of pending) if (entry.request.branch === request.branch) entry.status = 'superseded';
  const previewId = `preview-${token()}`;
  previews[previewId] = { ...source, status: 'pending', createdAt: ctx.now().toISOString(), bundleDigest, operations: operationsOf(source) };
  save(ctx, 'previews', previews);
  // A revised preview at the same commit is not a repeated pause: approving it must settle the stop.
  putStop(ctx, packageId, 'awaiting-publish-approval', sha256(`preview:${previewId}`));
  return { previewId, ...previews[previewId] };
}

// A preview that has an approval. `load` checks that the approval covers exactly what the preview lists.
function approvedPreview(ctx, previewId) {
  if (!own(load(ctx, 'approvals'), previewId)) fail('approval-missing', 'the owner has not approved this preview');
  return load(ctx, 'previews')[previewId];
}

// The preview as text for the owner: what the host checked, apart from what the sandbox only says.
export function renderPreview(preview) {
  const { request } = preview;
  const quoted = (text) => (text ?? '').split('\n').map((line) => `  | ${line}`);
  return [
    `Preview ${preview.previewId} (dry run: nothing was published)`, `Repository: ${request.repo} (${request.destination})`, `Branch: ${request.branch}`, `Head: ${request.headSha}`, `Base: ${request.baseSha ?? '(none)'}${request.baseBranch ? ` on ${request.baseBranch}` : ''}`,
    `Expected remote head: ${request.expectedRemoteHead ?? '(the branch is not on the remote)'}`, ...(request.prNumber ? [`Pull request: ${request.prNumber}`] : []),
    ...preview.operations.map(({ op, digest }) => `Operation: ${op} ${digest}`), `Bundle digest: ${preview.bundleDigest}`,
    `${preview.hostVerified.label}:`, ...preview.hostVerified.facts.map(({ fact, file }) => `  - ${fact}${file ? ` (${file})` : ''}`),
    `${preview.untrusted.label}:`, `  - build: ${preview.untrusted.build.claim?.status ?? 'nothing stated'} (${preview.untrusted.build.verification})`,
    ...(request.title === null ? [] : ['  - title:', ...quoted(request.title), '  - body:', ...quoted(request.body)]),
  ].join('\n');
}

// Verifies a publish request, stores a snapshot of it and shows what would be published. It publishes nothing.
export const previewPublish = (ctx, { packageId, request }) => locked(ctx, () => {
  const wanted = publishRequestOf(request);
  return putPreview(ctx, packageIdOf(packageId), wanted, assertClaims(ctx, wanted));
});
// The claims of a publish request, always with the tip of its own branch.
const claimInput = ({ headSha, baseSha, branch, claims }) => ({ headSha, baseSha, branch, claims });
function assertClaims(ctx, request) {
  const verification = verifyClaims(ctx, claimInput(request));
  if (!verification.ok) fail('claim-mismatch', 'the host object store does not bear out this request', { mismatches: verification.mismatches });
  return verification;
}

// A request that claims the declaration freeze comes from the review-fix loop, and that loop ends with a final review outside the
// sandbox. The host state must hold its pass for exactly this commit and package. A recorded fail stands: asking again at the
// same commit does not get around it.
function assertFinalReview(ctx, packageId, { headSha, claims }) {
  if (!claims.declarationFreeze) return;
  const verdicts = Object.values(load(ctx, 'seats')).filter((entry) => entry.packageId === packageId && entry.seat.kind === 'final-host-review' && entry.seat.commitSha === headSha).map((entry) => entry.verdict);
  if (!verdicts.includes('pass') || verdicts.includes('fail')) fail('final-host-review-required', 'a pull request after a review-fix loop needs a final-host-review seat of this package that passed at this very commit, and none that failed');
}

// Records the owner's approval of one preview, in the host state only. The digest is the one the owner saw.
export const approvePublish = (ctx, { previewId, bundleDigest, reference }) => locked(ctx, () => {
  const previews = load(ctx, 'previews');
  const preview = own(previews, previewId) ?? fail('unknown-preview', 'no such preview is recorded');
  if (preview.status !== 'pending') fail('preview-not-pending', `this preview is ${preview.status}; make a new one`);
  if (bundleDigest !== preview.bundleDigest) fail('digest-mismatch', 'the approval does not name the digest of this preview');
  const { packageId } = preview;
  assertFinalReview(ctx, packageId, preview.request);
  const approvals = load(ctx, 'approvals');
  approvals[previewId] = { ...approvalFields(previewId, preview), reference: textOf(reference, 'reference'), at: ctx.now().toISOString() };
  preview.status = 'approved';
  transact(ctx, (staged) => {
    save(staged, 'approvals', approvals);
    save(staged, 'previews', previews);
    freshInput(staged, packageId, 'awaiting-publish-approval');
  });
  return { previewId, status: 'approved', bundleDigest };
});

// The request that a preview from the mailbox stands for, read again from its file. The file, its receipt and the preview
// must still be the same request of the same package. It is always the file that the preview was made from.
function requestOfEnvelope(ctx, preview) {
  load(ctx, 'receipts'); // compares every receipt with its preview
  const { envelope, digest } = readEnvelope(ctx, preview.requestFile);
  if (envelope.kind !== 'pr-request' || envelope.requestId !== preview.requestId || envelope.packageId !== preview.packageId) fail('envelope-mismatch', 'the file holds another request than the one the owner approved');
  if (digest !== preview.envelopeSha256) fail('tampered-request-id', 'the file changed after it was received');
  return publishRequestOf(contentOf(envelope));
}

const UNCERTAIN = ['pending', 'unknown'];
// Whether a recorded operation is the one asked for, under any approval. The digest binds an approval to all that the owner
// saw. One whose outcome is not known counts by what it can have changed, the repository and the branch, whatever its claims,
// its text, its base and the spelling of its address are. So does a pull request that exists for the same commits.
const sameOperation = (entry, op, digest, request) => entry.digest === digest
  || (entry.op === op && entry.repo.toLowerCase() === request.repo.toLowerCase() && entry.branch === request.branch
    && (UNCERTAIN.includes(entry.status) || (op === 'pr-create' && entry.headSha === request.headSha && entry.baseSha === request.baseSha)));

// Publishes one approved operation through `publisher`:
//   observeRemoteHead({ repo, destination, branch }) -> the commit id the remote branch has now, or null when it has none;
//   publish(operation) -> { status: 'completed' | 'failed', error? }. It must not force a push.
// For a preview from the mailbox the file it was made from is always read again. A `file` handed over must be that name: a
// copy under another name is refused. A `request` handed over must say the same. For a preview made on the host it is `request`. Any difference from what was approved, a moved ref or
// another remote head blocks the operation, and so does an open question or a held report of the package. A completed
// operation never runs again. One whose outcome is not known blocks its like under every approval until the owner has looked
// and says what happened (`reconcileOperation`).
export const redeemPublish = async (ctx, { previewId, op, request, file, publisher }) => locked(ctx, async () => {
  operationOf(op);
  const preview = approvedPreview(ctx, previewId);
  const { packageId, requestId } = preview;
  if (file !== undefined && file !== preview.requestFile) fail('envelope-mismatch', 'this is not the request file that the preview was made from');
  const current = requestId === null ? publishRequestOf(request) : requestOfEnvelope(ctx, preview);
  if (requestId !== null && request !== undefined && canonicalJson(publishRequestOf(request)) !== canonicalJson(current)) fail('envelope-mismatch', 'the request handed over is not the one in the request file');
  if (preview.bundleDigest !== bundleDigestOf({ ...preview, request: current })) fail('digest-mismatch', 'the request is not the one the owner approved; make a new preview');
  if (!current.operations.includes(op)) fail('operation-not-approved', `the approval does not cover ${op}`);
  if (hasOpenDecision(ctx, packageId)) fail('package-blocked-by-pending-ruling', 'a question of this package still waits for the owner');
  if (hasHeldReport(ctx, packageId)) fail('package-blocked-by-held-counterexample', 'a report of this package is held for classification');
  assertFinalReview(ctx, packageId, current);
  const digest = operationDigest(op, preview);
  const ledger = load(ctx, 'publish-ledger');
  const key = `${previewId}:${op}`;
  const alike = Object.values(ledger).filter((entry) => sameOperation(entry, op, digest, current));
  if (alike.some((entry) => UNCERTAIN.includes(entry.status))) fail('uncertain-operation-requires-reconciliation', `an earlier ${op} did not report its outcome; look at the remote and record what happened (reconcile)`);
  // A push or a new pull request with the same content is done once, also under a second approval.
  if (own(ledger, key)?.status === 'completed' || (op !== 'pr-edit' && alike.some((entry) => entry.status === 'completed'))) fail('operation-already-completed', `${op} was already done and is not done again`);
  if (op !== 'push' && current.operations.includes('push') && own(ledger, `${previewId}:push`)?.status !== 'completed') fail('push-not-completed', 'the approved push comes first');
  assertClaims(ctx, current);
  if (typeof publisher?.observeRemoteHead !== 'function' || typeof publisher?.publish !== 'function') fail('publisher-missing', 'redeeming needs a publisher adapter');
  const { repo, destination, branch, headSha } = current;
  const observed = await publisher.observeRemoteHead({ repo, destination, branch });
  if (observed !== (op === 'push' ? current.expectedRemoteHead : headSha)) fail('remote-head-mismatch', 'the remote branch is not where the approval expects it');
  // Asking the remote takes time, and the branch in the host store or the request file can change meanwhile.
  assertClaims(ctx, current);
  if (requestId !== null) requestOfEnvelope(ctx, preview);
  const record = (next) => { ledger[key] = { ...operationFields(previewId, op, preview), attempts: (own(ledger, key)?.attempts ?? 0) + (next === 'pending' ? 1 : 0), status: next, at: ctx.now().toISOString() }; save(ctx, 'publish-ledger', ledger); };
  record('pending');
  let outcome;
  try { outcome = await publisher.publish(Object.freeze({ ...operationPayload(op, current), digest, hostGitDir: ctx.hostGitDir })); } catch (error) { outcome = { status: 'threw', error: error?.message }; }
  // Trying a push again is safe because the remote head is compared first, and an edit writes the same text. A second
  // pull request is not, so a create that broke off stays open until the owner has looked.
  const done = outcome?.status === 'completed' ? 'completed' : outcome?.status === 'failed' || (outcome?.status === 'threw' && op !== 'pr-create') ? 'failed' : 'unknown';
  record(done);
  return { previewId, op, digest, status: done, ...(done === 'completed' ? {} : { error: scrub(outcome?.error ?? 'the publisher reported no outcome') }) };
});

// The owner looked at the remote and says what became of an operation whose outcome was not recorded.
export const reconcileOperation = (ctx, { previewId, op, outcome, reference }) => locked(ctx, () => {
  const ledger = load(ctx, 'publish-ledger');
  const entry = own(ledger, `${previewId}:${op}`);
  if (!entry || !UNCERTAIN.includes(entry.status)) fail('nothing-to-reconcile', 'no operation with an unknown outcome is recorded under this preview');
  Object.assign(entry, { status: oneOf(['completed', 'failed'], 'outcome')(outcome), reconciled: { reference: textOf(reference, 'reference'), at: ctx.now().toISOString() } });
  save(ctx, 'publish-ledger', ledger);
  return { previewId, op, status: entry.status };
});

// ---- the mailbox --------------------------------------------------------------------------------------------

const HEADER = ['schemaVersion', 'kind', 'requestId', 'packageId'];
const REQUEST_KINDS = {
  pause: ['headSha', 'baseSha', 'branch', 'expectedBranchRef', 'claims', 'stopCode', 'summary'], 'pr-request': PUBLISH_FIELDS, 'seat-request': ['seat'], 'decision-request': ['decision'],
};
const OWNER_RECORD = /approv|classif|ruling|answer|release|waive|policy|redeem|receipt|reconcil/i;

function readEnvelope(ctx, file) {
  if (typeof file !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json$/.test(file) || file.includes('..')) fail('invalid-filename', 'a request file is a plain name that ends in .json');
  const bytes = readRegular(ctx, ctx.outboxDir, file, MAX_ENVELOPE_BYTES) ?? fail('missing-request', 'the outbox holds no such file');
  const envelope = parseJson(bytes, 'invalid-json');
  if (!plain(envelope) || envelope.schemaVersion !== SCHEMA_VERSION) fail('unsupported-schema', `a request needs schemaVersion ${SCHEMA_VERSION}`);
  // A list with one kind in it would pass as that kind wherever it is used as a key.
  if (typeof envelope.kind !== 'string') fail('invalid-request', 'kind must be text');
  if (OWNER_RECORD.test(envelope.kind) || Object.keys(envelope).some((key) => OWNER_RECORD.test(key))) fail('mount-forged-approval', 'an approval, a ruling or a classification is never read from a folder that the sandbox writes');
  if (!Object.hasOwn(REQUEST_KINDS, envelope.kind)) fail('unknown-kind', `a request is one of ${Object.keys(REQUEST_KINDS).join(', ')}`);
  only(envelope, [...HEADER, ...REQUEST_KINDS[envelope.kind]], `a ${envelope.kind}`);
  requestIdOf(envelope.requestId);
  packageIdOf(envelope.packageId);
  return { envelope, digest: sha256(bytes) };
}
const contentOf = (envelope) => Object.fromEntries(Object.entries(envelope).filter(([key]) => !HEADER.includes(key)));

// A claim that does not hold goes straight back to the sandbox. The owner hears of it only when the retries are used up and
// the package is parked.
function bounce(ctx, packageId, verification) {
  const { mismatches } = verification;
  const tries = changePackage(ctx, packageId, (entry) => { entry.mismatches += 1; return entry.mismatches; });
  if (tries <= ctx.limits.maxClaimRetries) return { status: 'bounced', code: 'claim-mismatch', mismatches, retriesLeft: ctx.limits.maxClaimRetries - tries, wakeOwner: false };
  putStop(ctx, packageId, 'claim-mismatch-cap', evidenceOf(verification));
  return { status: 'parked', stopCode: 'claim-mismatch-cap', mismatches, wakeOwner: true };
}

const HANDLERS = {
  pause(ctx, { packageId, headSha, baseSha, branch, expectedBranchRef, claims, stopCode, summary }) {
    oneOf(SANDBOX_STOP_CODES, 'stopCode')(stopCode);
    if (summary !== undefined) textOf(summary, 'summary', { max: 20000 });
    const verification = verifyClaims(ctx, { headSha, baseSha, branch, expectedBranchRef, claims });
    if (!verification.ok) return bounce(ctx, packageId, verification);
    changePackage(ctx, packageId, (entry) => { entry.mismatches = 0; });
    const stop = putStop(ctx, packageId, stopCode, evidenceOf(verification));
    const parked = stop.status === 'parked';
    return { status: parked ? 'parked' : 'accepted', stopCode: stop.stopCode, hostVerified: verification.hostVerified, untrusted: verification.untrusted, wakeOwner: !parked };
  },
  'pr-request'(ctx, { packageId, ...content }, requestId, envelopeSha256, requestFile) {
    const request = publishRequestOf(content);
    const verification = verifyClaims(ctx, claimInput(request));
    if (!verification.ok) return bounce(ctx, packageId, verification);
    changePackage(ctx, packageId, (entry) => { entry.mismatches = 0; });
    const preview = putPreview(ctx, packageId, request, verification, { requestId, envelopeSha256, requestFile });
    return { status: 'preview-ready', stopCode: 'awaiting-publish-approval', previewId: preview.previewId, untrusted: verification.untrusted, wakeOwner: true };
  },
  'seat-request'(ctx, { packageId, seat: asked }, requestId) {
    const seat = validateSeatRequest(asked, ctx.allowedProviderSlots);
    const verification = verifyClaims(ctx, { headSha: seat.commitSha });
    if (verification.ok) verification.mismatches.push(...seatFiles(ctx, seat).mismatches, ...seatLedgerMismatches(ctx, seat));
    if (verification.mismatches.length) return bounce(ctx, packageId, verification);
    const seats = load(ctx, 'seats');
    // Asking again under a new id, also for another provider or package, does not get around a refusal.
    if (isRefused(seats, seat)) return { status: 'blocked', code: 'provider-refused', stopCode: 'provider-refused', wakeOwner: false };
    seats[requestId] = { packageId, seat, status: 'queued' };
    save(ctx, 'seats', seats);
    return { status: 'queued', wakeOwner: false };
  },
  'decision-request'(ctx, { packageId, decision }, requestId) {
    only(decision, ['decisionId', 'domain', 'scope', 'evidenceDigest', 'question'], 'a decision request');
    const { decisionId, status } = putDecision(ctx, { ...decision, packageId }, requestId);
    if (status === 'answered') return { ...rulingReply(decisionId, own(load(ctx, 'decisions'), decisionId)), wakeOwner: false };
    return { status, stopCode: 'awaiting-owner-ruling', decisionId, wakeOwner: true };
  },
};

// Faults of the host, not of the request. They leave the request open, so that it is handled once the host is in order.
const HOST_FAULT = /^(?:host-|corrupt-|boundary-|symlink-|hard-link-|missing-directory|not-)/;
const receiptFile = (requestId) => `${requestId}.receipt.json`;
const isDelivered = (ctx, requestId) => fs.lstatSync(path.join(ctx.inboxDir, receiptFile(requestId)), { throwIfNoEntry: false })?.isFile() === true;

// First the id is reserved for these bytes, then all that the request changes is stored in one step together with its
// receipt, and the answer goes out last. After a crash or a failed answer the same file finishes the work without doing a
// part twice, and other bytes under the id are refused, whatever happened in between.
function receive(ctx, file) {
  const { envelope, digest } = readEnvelope(ctx, file);
  const { requestId, packageId, kind } = envelope;
  const receipts = load(ctx, 'receipts');
  const known = own(receipts, requestId);
  if (known && known.sha256 !== digest) fail('tampered-request-id', 'this requestId was already received with other content; nothing was changed');
  if (known && known.status !== 'reserved') {
    const missing = !isDelivered(ctx, requestId);
    if (missing) reply(ctx, receiptFile(requestId), known.receipt);
    return { ...known.receipt, idempotent: true, wakeOwner: missing && known.wakeOwner };
  }
  if (!known) {
    receipts[requestId] = { requestId, sha256: digest, status: 'reserved', recordedAt: ctx.now().toISOString() };
    save(ctx, 'receipts', receipts);
  }
  let refusal = null;
  const { receipt, wakeOwner } = transact(ctx, (staged) => {
    save(staged, 'receipts', receipts); // staged first, so that the receipt is written before its preview
    const parked = own(load(staged, 'packages'), packageId)?.stop?.stopCode === 'claim-mismatch-cap';
    let handled;
    try {
      handled = parked ? { status: 'parked', stopCode: 'claim-mismatch-cap', wakeOwner: false } : HANDLERS[kind](staged, { packageId, ...contentOf(envelope) }, requestId, digest, file);
    } catch (error) {
      if (!(error instanceof BoundaryError) || HOST_FAULT.test(error.code)) throw error;
      refusal = error;
      staged.staged.clear();
      handled = { status: 'rejected', code: error.code, wakeOwner: false };
    }
    const { wakeOwner: wake, ...outcome } = handled;
    const made = { schema: RECEIPT_SCHEMA, schemaVersion: SCHEMA_VERSION, requestId, packageId, kind, sha256: digest, ...outcome };
    // A refused request can hold anything in place of a commit id, and the record would then not be valid.
    const named = envelope.headSha ?? envelope.seat?.commitSha;
    receipts[requestId] = { requestId, sha256: digest, status: outcome.status, headSha: isSha(named) ? named : null, receipt: made, wakeOwner: wake, recordedAt: ctx.now().toISOString() };
    save(staged, 'receipts', receipts);
    return { receipt: made, wakeOwner: wake };
  });
  reply(ctx, receiptFile(requestId), receipt);
  if (refusal) throw refusal;
  return { ...receipt, idempotent: false, wakeOwner };
}
export const receiveRequest = (ctx, { file }) => locked(ctx, () => receive(ctx, file));

// What a timer runs: it receives, verifies, renders previews and reminds. It takes no publisher, so it cannot publish. Only
// new requests count against the limit of one run, so files that are finished or unreadable never hold up a later one.
// `results` is for the host's own log. A notifier gets `notification` and nothing else.
// shortcut: every file of the outbox is read in each run, add a cursor when an outbox grows to many thousand files.
export function timerTick(ctx) {
  assertBoundary(ctx);
  const receipts = load(ctx, 'receipts');
  const results = [];
  let fresh = 0;
  for (const file of fs.readdirSync(ctx.outboxDir).filter((name) => !name.startsWith('.')).sort()) {
    try {
      const { envelope, digest } = readEnvelope(ctx, file);
      const known = own(receipts, envelope.requestId);
      if (known && known.status !== 'reserved' && known.sha256 === digest && isDelivered(ctx, envelope.requestId)) continue;
      if (!known && fresh === ctx.limits.maxNewRequestsPerTick) break;
      if (!known) fresh += 1;
      const { requestId, status, idempotent, wakeOwner } = receiveRequest(ctx, { file });
      results.push({ requestId, status, idempotent, wakeOwner });
    } catch (error) {
      // A fault of the boundary itself or of the host's records ends the run. All else concerns one file.
      assertBoundary(ctx);
      if (error instanceof BoundaryError && (error.code.startsWith('host-') || error.code === 'corrupt-ledger')) throw error;
      const expected = error instanceof BoundaryError && error.code !== 'corrupt-git-object';
      results.push({ file: opaqueId('file', file), status: expected ? 'rejected' : 'failed', code: error.code ?? 'unexpected-error', wakeOwner: !expected });
    }
  }
  const reminders = locked(ctx, () => remind(ctx));
  return { schemaVersion: SCHEMA_VERSION, results, reminders, wakeOwner: reminders > 0 || results.some((item) => item.wakeOwner), notification: notificationOf(ctx) };
}

// ---- doctor -------------------------------------------------------------------------------------------------

// Reports each check on its own instead of stopping at the first problem.
export function doctor(options) {
  const checks = [];
  const check = (id, body) => {
    try { checks.push({ id, ok: true, detail: body() ?? 'ok' }); return true; } catch (error) {
      checks.push({ id, ok: false, code: error.code ?? 'error', detail: error.message });
      return false;
    }
  };
  let ctx = null;
  if (check('directories', () => { ctx = { ...placeDirectories({ ...options, hostGitDir: null }), now: options.now ?? (() => new Date()) }; return 'the outbox, the inbox, the host state and the checkout are separate and are not links'; })) {
    check('policy', () => { readPolicy(ctx, options.policy); });
    const git = check('host-git', () => { Object.assign(ctx, placeDirectories(options)); assertHostGit(ctx); });
    const ledgers = check('host-state', () => {
      for (const ledger of Object.keys(LEDGERS)) load(ctx, ledger);
      const seats = load(ctx, 'seats');
      for (const [holdId, hold] of Object.entries(load(ctx, 'holds'))) if (hold.status !== 'released') heldReport(ctx, holdId, hold, seats);
    });
    check('lock', () => { if (fs.existsSync(path.join(ctx.hostStateDir, LOCK))) fail('host-state-locked', `${LOCK} is there: another command runs, or one crashed`); });
    if (git && ledgers) {
      check('receipts', () => {
        const stale = Object.values(load(ctx, 'receipts')).filter((entry) => ['accepted', 'preview-ready', 'queued'].includes(entry.status) && entry.headSha && !isCommit(ctx, entry.headSha));
        if (stale.length) fail('stale-receipts', `${stale.length} receipt(s) name a commit that the host object store no longer holds`);
      });
    }
  }
  return { schemaVersion: SCHEMA_VERSION, ok: checks.every((item) => item.ok), checks };
}

// ---- git commit identity and disclosure ---------------------------------------------------------------------
// `git_identity` of .formalising/fvs-config.json, as /fvs:configure and /fvs:auto-init write it and /fvs:checkpoint reads
// it. The commands follow these rules in words; the functions are the same rules in a form that tests can run.

const DISCLOSURES = [null, 'none', 'pipeline', 'custom'];

const EMAIL = /^[\p{L}\p{N}!#$%&*+/=?^_{|}~-]+(?:\.[\p{L}\p{N}!#$%&*+/=?^_{|}~-]+)*@(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}\p{N}-]*[\p{L}\p{N}]$/u;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
// Git drops some punctuation at the ends of a name, so such a name would never be the one on the commit. An apostrophe inside
// a name stays allowed, as in O'Brien.
const isPlainName = (name) => !CONTROL.test(name) && !/[,<>"`\\]/.test(name) && !/^[\s\p{P}]|[\s\p{P}]$/u.test(name);

// A container gives its user the name agent and an address such as agent@<host>.docker.internal, or one with no domain.
// Neither names anyone.
export function isAnonymousIdentity(name, email) {
  return typeof name !== 'string' || name.trim() === '' || name.trim().toLowerCase() === 'agent' || typeof email !== 'string' || !EMAIL.test(email) || /[@.]docker\.internal$/i.test(email);
}

export function resolveGitIdentity(config) {
  const found = config?.git_identity ?? {};
  if (!plain(found)) fail('git-identity-invalid', 'git_identity must be an object');
  const { user_name = null, user_email = null, disclosure = null, trailer = null } = found;
  if (!DISCLOSURES.includes(disclosure)) fail('git-identity-invalid', 'disclosure must be null, "none", "pipeline" or "custom"');
  if ((user_name !== null || user_email !== null) && isAnonymousIdentity(user_name, user_email)) fail('anonymous-identity', 'user_name and user_email must name a real commit author with a plain address, not a container default');
  if (user_name !== null && !isPlainName(user_name)) fail('git-identity-invalid', 'user_name holds a control character, a comma, an angle bracket or a quote, or it starts or ends with punctuation or a space');
  const discloses = disclosure === 'pipeline' || disclosure === 'custom';
  if ((discloses || trailer !== null) && (typeof trailer !== 'string' || CONTROL.test(trailer) || !/^[A-Za-z][A-Za-z0-9-]*: \S.*$/u.test(trailer))) fail('git-identity-invalid', 'trailer must be one "Name: value" line without control characters');
  // A trailer that an earlier choice left behind is not used when nothing is disclosed.
  return { configured: user_name !== null && user_email !== null && disclosure !== null, user_name, user_email, disclosure, trailer: discloses ? trailer : null };
}

// The configuration with a new git_identity and every other key, known or not, as it was.
export function withGitIdentity(config, identity) {
  const next = { ...config, git_identity: { ...config.git_identity, ...identity } };
  next.git_identity.trailer = resolveGitIdentity(next).trailer;
  return next;
}

export function formatCheckpointMessage(message, config) {
  const { trailer } = resolveGitIdentity(config);
  return trailer === null ? message : `${message.trimEnd()}\n\n${trailer}`;
}

// The author and the committer that git would put on a commit now, with every source of them counted: user.*, author.* and
// committer.* of any configuration file, and the GIT_AUTHOR_* and GIT_COMMITTER_* variables of the session. Both must be
// the configured identity. `settings` are extra git options, to ask before anything is written.
export function verifyEffectiveGitIdentity(repoRoot, config, { env = process.env, settings = [] } = {}) {
  const { user_name: name, user_email: email } = resolveGitIdentity(config);
  if (name === null || email === null) fail('identity-unset', 'git_identity has no commit author; ask the owner');
  for (const variable of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
    const shown = spawnSync('git', ['-C', repoRoot, ...settings, 'var', variable], { encoding: 'utf8', env });
    const [, seenName, seenEmail] = /^(.*) <([^<>]*)> \d+ [+-]\d{4}\n?$/.exec(shown.stdout ?? '') ?? [];
    if (shown.status !== 0 || isAnonymousIdentity(seenName, seenEmail)) fail('anonymous-identity', `${variable} names no real person or team`);
    if (seenName !== name || seenEmail !== email) fail('identity-mismatch', `${variable} is not the configured identity; look for author.*, committer.* or GIT_AUTHOR_* and GIT_COMMITTER_* settings that override it`);
  }
  return { user_name: name, user_email: email };
}

// The repository's own configuration must be a file of this repository. Through a link, git would write the owner's global
// file or another repository's. Returns the real path of the Git directory.
function assertOwnGitConfig(git, repoRoot) {
  // Not --path-format=absolute: that follows a link before it can be seen here.
  const shown = git('rev-parse', '--git-common-dir');
  if (shown.status !== 0) fail('git-config-failed', `git found no repository (${shown.stderr.trim()})`);
  const common = path.resolve(repoRoot, shown.stdout.replace(/\n$/, ''));
  const directory = fs.lstatSync(common, { throwIfNoEntry: false }) ?? fail('git-config-missing', 'the Git directory of the repository does not exist');
  if (!directory.isDirectory()) fail('git-config-linked', 'the Git directory of the repository is a link');
  const file = path.join(common, 'config');
  const seen = fs.lstatSync(file, { throwIfNoEntry: false }) ?? fail('git-config-missing', 'the repository has no configuration file of its own');
  const real = fs.realpathSync.native(common);
  if (!seen.isFile() || seen.nlink !== 1 || fs.realpathSync.native(file) !== path.join(real, 'config')) fail('git-config-linked', 'the configuration file of the repository is a link, has a second name or is no regular file');
  return real;
}

// Sets user.name and user.email in the repository's own configuration, which its linked worktrees share, and never in the
// user's global one. `confirmed` is the owner's yes to the preview; replacing another recorded value needs `overwrite` too.
// Everything is checked before the first key is written.
export function applyRepoLocalGitIdentity(repoRoot, config, { confirmed = false, overwrite = false, env = process.env } = {}) {
  const { user_name: name, user_email: email } = resolveGitIdentity(config);
  if (name === null || email === null) fail('identity-unset', 'git_identity has no commit author; ask the owner');
  if (confirmed !== true) fail('confirmation-required', 'the owner has not confirmed this identity');
  const gitWith = (given) => (...args) => spawnSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8', env: given });
  const git = gitWith(cleanEnvironment(env));
  // As the commits of the session will see it. GIT_CONFIG changes only what `git config` reads, and no commit.
  const session = gitWith(Object.fromEntries(Object.entries(env).filter(([variable]) => variable !== 'GIT_CONFIG')));
  if (assertOwnGitConfig(git, repoRoot) !== assertOwnGitConfig(session, repoRoot)) fail('identity-mismatch', 'a GIT_* variable of the session names another repository, so its commits would not use this configuration');
  const wanted = [['user.name', name], ['user.email', email]];
  for (const [key, value] of wanted) {
    const read = (run, ...args) => {
      const shown = run('config', ...args, '-z', '--get-all', key);
      if (shown.status !== 0 && shown.status !== 1) fail('git-config-failed', `git could not read ${key} (${shown.stderr.trim()})`);
      return shown.stdout.split('\0').slice(0, -1);
    };
    const values = read(git, '--local');
    // The check further down gives the values to git with -c, which also wins over settings that win over the repository's own
    // file: those of the worktree, of the session and of an included file. So they are looked for here.
    const scoped = read(session, '--show-scope');
    const others = (list) => list.filter((item) => item !== value).length;
    if (others(scoped.filter((_, at) => at % 2 === 1 && !['system', 'global'].includes(scoped[at - 1]))) > others(values)) fail('identity-mismatch', `${key} has another value in the worktree's configuration, an included file or a GIT_CONFIG_* variable, which would override the repository's own`);
    if ((values.length > 1 || (values.length === 1 && values[0] !== value)) && overwrite !== true) fail('confirmation-required', `the repository already sets another ${key}, or more than one; replacing it needs its own yes`);
  }
  verifyEffectiveGitIdentity(repoRoot, config, { env, settings: wanted.flatMap(([key, value]) => ['-c', `${key}=${value}`]) });
  for (const [key, value] of wanted) {
    const set = git('config', '--local', '--replace-all', key, value);
    if (set.status !== 0) fail('git-config-failed', `git could not set ${key} (${set.stderr.trim()})`);
  }
  verifyEffectiveGitIdentity(repoRoot, config, { env });
  return { user_name: name, user_email: email, scope: 'repository-local' };
}

// ---- command line -------------------------------------------------------------------------------------------

const DIRECTORY_FLAGS = { '--outbox': 'outboxDir', '--inbox': 'inboxDir', '--host-state': 'hostStateDir', '--checkout': 'checkoutDir', '--host-git': 'hostGitDir' };
const COMMANDS = {
  receive: (ctx, input, flags) => receiveRequest(ctx, { file: flags.file }),
  tick: (ctx) => timerTick(ctx),
  notify: (ctx) => buildNotification(ctx),
  preview: (ctx, input) => { const shown = own(load(ctx, 'previews'), input.previewId) ?? fail('unknown-preview', 'no such preview is recorded'); return { previewId: input.previewId, status: shown.status, bundleDigest: shown.bundleDigest, text: renderPreview({ previewId: input.previewId, ...shown }) }; },
  approve: approvePublish,
  redeem: async (ctx, { previewId, op }, flags) => redeemPublish(ctx, { previewId, op, file: flags.file ?? fail('usage', '--file is needed for this command'), publisher: await hostModule(ctx, flags.publisher, '--publisher') }),
  reconcile: reconcileOperation,
  decisions: (ctx) => Object.entries(load(ctx, 'decisions')).map(([decisionId, entry]) => ({ decisionId, noticeId: opaqueId('decision', decisionId), ...entry })),
  answer: answerDecision,
  'run-seat': async (ctx, { requestId }, flags) => runSeat(ctx, { requestId, runner: (await hostModule(ctx, flags.runner, '--runner')).runner }),
  'seat-result': recordSeatResult,
  classify: classifyCounterexample,
  stop: recordStop,
  resume: planResume,
  release: releasePackage,
  schedule: scheduleEligiblePackages,
  'verify-freeze': verifyBoundaryFreeze,
};
const USAGE = `node fvs-auto-boundary.mjs doctor|${Object.keys(COMMANDS).join('|')} --outbox DIR --inbox DIR --host-state DIR --checkout DIR [--host-git DIR] [--input JSON_FILE] [--file REQUEST_NAME] [--publisher MODULE] [--runner MODULE]
Opt-in sandbox-to-host boundary (${SCHEMA_VERSION}, experimental). See auto-seats.md.`;

// An input, a publisher or a runner comes from the host. One that lies where the sandbox writes is refused, and so is a link
// of either kind: the other name of the file could lie there.
function hostFile(ctx, given, flag) {
  if (!given) fail('usage', `${flag} is needed for this command`);
  assertBoundary(ctx);
  const named = path.resolve(given);
  const seen = fs.lstatSync(named, { throwIfNoEntry: false });
  if (!seen) fail('usage', `${flag} names no readable file`);
  if (seen.isSymbolicLink()) fail('symlink-rejected', `${flag} is a symbolic link`);
  if (!seen.isFile()) fail('not-regular-file', `${flag} is not a regular file`);
  if (seen.nlink !== 1) fail('hard-link-rejected', `${flag} has more than one name (a hard link)`);
  const real = fs.realpathSync.native(named);
  for (const name of MOUNTED) if (containsPath(ctx[name], real)) fail('mount-forged-approval', `${flag} is inside ${name}, which the sandbox writes`);
  return real;
}
function hostInput(ctx, given) {
  const file = hostFile(ctx, given, '--input');
  return parseJson(readRegular(ctx, path.dirname(file), path.basename(file), MAX_STATE_BYTES, { authority: true }), 'invalid-json');
}
const hostModule = (ctx, given, flag) => import(pathToFileURL(hostFile(ctx, given, flag)).href);

export async function main(argv) {
  try {
    const [command, ...rest] = argv;
    if (command === '--help' || command === undefined) { process.stdout.write(`${USAGE}\n`); return; }
    const options = {};
    const flags = {};
    for (let at = 0; at < rest.length; at += 2) {
      const [name, value] = [rest[at], rest[at + 1]];
      if (value === undefined || !(Object.hasOwn(DIRECTORY_FLAGS, name) || ['--input', '--file', '--publisher', '--runner'].includes(name))) fail('usage', USAGE);
      if (Object.hasOwn(DIRECTORY_FLAGS, name)) options[DIRECTORY_FLAGS[name]] = value; else flags[name.slice(2)] = value;
    }
    let result;
    if (command === 'doctor') {
      result = doctor(options);
      if (!result.ok) process.exitCode = 1;
    } else {
      if (!Object.hasOwn(COMMANDS, command)) fail('usage', USAGE);
      const ctx = openBoundary(options);
      const input = flags.input ? hostInput(ctx, flags.input) : {};
      if (!plain(input)) fail('usage', '--input must hold a JSON object');
      result = await COMMANDS[command](ctx, input, flags);
      if (command === 'verify-freeze' && !result.ok) process.exitCode = 1;
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    if (!(error instanceof BoundaryError)) throw error;
    process.stdout.write(`${JSON.stringify({ code: error.code, message: error.message, ...error.details }, null, 2)}\n`);
    process.exitCode = error.code === 'usage' ? 2 : 1;
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) await main(process.argv.slice(2));
