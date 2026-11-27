// Execution control is scheduling metadata, never proof authority.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { types } from 'node:util';

const canonical = value => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const hash = value => crypto.createHash('sha256').update(canonical(value)).digest('hex');
export class ExecutionError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const reject = message => { throw new ExecutionError('execution-invalid', message); };

// Descriptor-only validation: no reads through user accessors, hooks, coercion or proxy traps.
const plainObjectData = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
function ownData(value, label = 'JSON object') {
  if (types.isProxy(value) || !plainObjectData(value)) throw new ExecutionError('invalid-input', label + ' must be a plain own-data object');
  const descriptors = Object.getOwnPropertyDescriptors(value), result = Object.create(null);
  for (const key of Reflect.ownKeys(descriptors)) {
    const d = descriptors[key];
    if (typeof key !== 'string' || !d.enumerable || !Object.prototype.hasOwnProperty.call(d, 'value')) throw new ExecutionError('invalid-input', label + ' contains hidden/symbol/accessor properties');
    result[key] = d.value;
  }
  return result;
}
function dataSnapshot(value, seen = new Set()) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'object' || types.isProxy(value) || seen.has(value)) throw new ExecutionError('invalid-input', 'only acyclic finite plain JSON data is supported');
  seen.add(value);
  let result;
  if (Array.isArray(value)) {
    if (![Array.prototype, null].includes(Object.getPrototypeOf(value))) throw new ExecutionError('invalid-input', 'custom array prototypes are not JSON data');
    const ds = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(ds), length = ds.length.value;
    if (keys.length !== length + 1) throw new ExecutionError('invalid-input', 'sparse or extended arrays are not supported JSON data');
    result = []; Object.setPrototypeOf(result, null);
    for (let i = 0; i < length; i++) {
      const d = ds[String(i)];
      if (!d || !d.enumerable || !Object.prototype.hasOwnProperty.call(d, 'value')) throw new ExecutionError('invalid-input', 'array accessors/hidden entries are not JSON data');
      result[i] = dataSnapshot(d.value, seen);
    }
  } else {
    const data = ownData(value);
    result = Object.create(null);
    for (const key of Object.keys(data).sort()) result[key] = dataSnapshot(data[key], seen);
  }
  seen.delete(value); return result;
}
function closed(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) reject('invalid closed ' + label);
}
export const executionData = value => JSON.parse(JSON.stringify(dataSnapshot(value)));
export function parseBudget(raw, resolved = false) {
  const value = JSON.parse(JSON.stringify(dataSnapshot(raw)));
  if (value?.kind === 'none') closed(value, ['kind'], 'no-budget policy');
  else if (resolved && value?.kind === 'deadline') {
    closed(value, ['kind', 'deadlineMs'], 'selected deadline');
    if (!Number.isSafeInteger(value.deadlineMs) || value.deadlineMs < 0) reject('invalid selected deadline');
  } else if (!resolved && value?.kind === 'wall-clock') {
    closed(value, ['kind', 'hours'], 'selected wall budget');
    if (typeof value.hours !== 'number' || !Number.isFinite(value.hours) || value.hours <= 0) reject('invalid selected wall budget');
  } else reject('unsupported budget policy');
  return value;
}
export function createExecution(runId, budget) {
  if (typeof runId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(runId)) reject('execution run identity required');
  const value = { schema: 'fvs/execution-control', schemaVersion: 1, runId, budget: parseBudget(budget, true) };
  return { ...value, policySha256: hash(value) };
}
export function parseExecution(raw) {
  const value = JSON.parse(JSON.stringify(dataSnapshot(raw)));
  closed(value, ['schema', 'schemaVersion', 'runId', 'budget', 'policySha256'], 'execution control');
  if (value.schema !== 'fvs/execution-control' || value.schemaVersion !== 1) reject('unsupported execution control');
  const expected = createExecution(value.runId, value.budget);
  if (value.policySha256 !== expected.policySha256) reject('execution policy identity differs');
  return expected;
}
export const sameExecutionPolicy=(left,right)=>canonical(parseExecution(left))===canonical(parseExecution(right));

export function resolveBudget(budget, startedAtMs) {
  const selected = parseBudget(budget);
  if (!Number.isSafeInteger(startedAtMs) || startedAtMs < 0) reject('invalid original start');
  if (selected.kind === 'none') return selected;
  const deadlineMs = Math.floor(startedAtMs + selected.hours * 3600000);
  if (!Number.isSafeInteger(deadlineMs) || deadlineMs <= startedAtMs) reject('selected budget exceeds representable clock');
  return { kind: 'deadline', deadlineMs };
}
export function requestControl(job) {
  if (job?.version === 2) {
    if (Object.hasOwn(job, 'deadlineMs')) reject('v2 cannot mix legacy deadlineMs');
    return parseExecution(job.execution);
  }
  if (job?.version !== 1 || Object.hasOwn(job, 'execution') || !Number.isSafeInteger(job.deadlineMs)) reject('v1 finite deadline or v2 execution control required');
  return job.deadlineMs;
}
export function controlDeadline(control) {
  if (typeof control === 'number') {
    if (!Number.isSafeInteger(control)) reject('finite legacy deadline required');
    return control;
  }
  const value = parseExecution(control);
  return value.budget.kind === 'none' ? null : value.budget.deadlineMs;
}
export function assertRunning(control, { signal, now = Date.now } = {}) {
  if (signal?.aborted) throw new ExecutionError('cancelled', 'operation cancelled; no proof result');
  const deadline = controlDeadline(control);
  if (deadline !== null && !Number.isSafeInteger(now())) reject('valid selected-budget clock required');
  if (deadline !== null && now() >= deadline) throw new ExecutionError('timeout', 'selected execution budget exhausted');
}
export function timeoutOptions(control, { now = Date.now, administrativeMs } = {}) {
  assertRunning(control, { now });
  const deadline = controlDeadline(control);
  const remaining = deadline === null ? null : Math.max(1, deadline - now());
  if (administrativeMs !== undefined && (!Number.isSafeInteger(administrativeMs) || administrativeMs <= 0)) reject('invalid administrative operation timeout');
  const timeout = administrativeMs === undefined ? remaining : remaining === null ? administrativeMs : Math.min(remaining, administrativeMs);
  return timeout === null ? {} : { timeout };
}
export function executionFields(job) {
  const control = requestControl(job);
  return job.version === 2 ? { version: 2, execution: control } : { version: 1, deadlineMs: control };
}
export function trustedRunner(tools = {}) {
  return { schema: 'fvs/trusted-runner-profile', schemaVersion: 1, platform: process.platform, architecture: process.arch,
    network: 'enabled', boundary: 'trusted host; no per-command OS isolation or descendant attestation claimed', tools };
}

// Signals apply only to a retained live child, never to a replayed PID.
export function runOwned(argv, options, control, { signal, spawnProcess = spawn, now = Date.now, inheritGroup = false, onSpawn, scheduleTimeout = setTimeout, cancelTimeout = clearTimeout, probeGroup = pid => {
  try { process.kill(-pid, 0); return 'present'; } catch (error) { return error.code === 'ESRCH' ? 'absent' : 'unknown'; }
} } = {}) {
  assertRunning(control, { signal, now });
  if (!Array.isArray(argv) || !argv.length || !path.isAbsolute(argv[0])) reject('absolute owned executable required');
  if (!options || !path.isAbsolute(options.cwd ?? '') || !options.env || Object.keys(options).some(key => !['cwd', 'env', 'maxBuffer', 'encoding'].includes(key))) reject('explicit owned cwd/environment and no hidden process timeout required');
  if (Object.values(options.env).some(value => typeof value !== 'string')) reject('string-only explicit child environment required');
  if (signal && (typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function' || typeof signal.aborted !== 'boolean')) reject('AbortSignal service required');
  const inheritedBefore=inheritGroup?observeCheckingGroup():null;
  if(inheritGroup&&inheritedBefore.status!=='quiescent')throw new ExecutionError('execution-uncertain','current checker does not own a quiescent supported checking group');
  const deadline = controlDeadline(control);
  const maxBuffer = options.maxBuffer ?? 32 * 1024 * 1024;
  if (!Number.isSafeInteger(maxBuffer) || maxBuffer < 1) reject('bounded child output required');
  return new Promise((resolve, rejectPromise) => {
    let child, timer, drainTimer, forcedDrain = false, size = 0, cancelled = false, timedOut = false, overflow = false, error;
    const stdout = [], stderr = [];
    const stop = () => {
      if (!child || child.exitCode !== null || child.signalCode !== null || !(child.pid > 1)) return;
      try { if (process.platform === 'win32' || inheritGroup) child.kill('SIGKILL'); else process.kill(-child.pid, 'SIGKILL'); }
      catch (failure) { if (failure.code !== 'ESRCH') error ??= failure; }
    };
    const cancel = () => { cancelled = true; stop(); };
    try {
      assertRunning(control, { signal, now });
      child = spawnProcess(argv[0], argv.slice(1), { ...options, detached: process.platform !== 'win32' && !inheritGroup, stdio: ['ignore', 'pipe', 'pipe'] });
      child.on('error', failure => { error = failure; });
      child.once('exit',()=>{
        // A terminal parent must not leave the API waiting forever on an unsupported child pipe.
        drainTimer=setTimeout(()=>{forcedDrain=true;child.stdout.destroy();child.stderr.destroy();},1000);
      });
      child.on('close', async (status, childSignal) => {
        if (timer !== undefined) cancelTimeout(timer);if(drainTimer!==undefined)clearTimeout(drainTimer);
        signal?.removeEventListener('abort', cancel);
        const observeGroup = () => { try { const result = probeGroup(child.pid); return ['absent','present','unknown'].includes(result) ? result : 'unknown'; } catch { return 'unknown'; } };
        let inheritedAfter=inheritGroup?observeCheckingGroup():null;
        let ownership = inheritGroup ? inheritedAfter.status : child.pid > 1 && process.platform !== 'win32' ? observeGroup() : 'unsupported';
        // Bounded absence confirmation after exit is administrative cleanup, not a proof timer.
        const cleanupUntil = performance.now() + 1000;
        let joinAttempts=1;
        while ((ownership === 'present'||(inheritGroup&&ownership==='busy')) && performance.now() < cleanupUntil) {
          await new Promise(done => setTimeout(done, 25));
          if(inheritGroup){inheritedAfter=observeCheckingGroup();ownership=inheritedAfter.status;joinAttempts++;}else ownership=observeGroup();
        }
        resolve({ pid: child.pid ?? null, status, signal: childSignal, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr),
          error, cancelled, timedOut, outputLimitExceeded: overflow, cleanupComplete: !forcedDrain && (ownership === 'absent' || ownership === 'quiescent'),
          cleanup: { kind: inheritGroup ? 'recorded-checking-group-join' : 'recorded-owned-group-absence', result: ownership, descendantAttestation: false, streamsDrained: !forcedDrain, ...(inheritGroup?{join:{before:inheritedBefore,after:inheritedAfter,attempts:joinAttempts}}:{}) } });
      });

      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel();
      if (deadline !== null) {
        const monotonicEnd = performance.now() + Math.max(0, deadline - now());
        const arm = () => {
          const remaining = Math.min(deadline - now(), monotonicEnd - performance.now());
          if (remaining <= 0) { timedOut = true; stop(); return; }
          timer = scheduleTimeout(arm, Math.min(2147483647, Math.max(1, Math.ceil(remaining))));
        };
        arm();
      }
      const collect = list => bytes => {
        size += bytes.length;
        if (size > maxBuffer) { overflow = true; stop(); } else list.push(Buffer.from(bytes));
      };
      child.stdout.on('data', collect(stdout)); child.stderr.on('data', collect(stderr));
      onSpawn?.(child);
    } catch (failure) {
      if (timer !== undefined) cancelTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (child) { error = failure; stop(); } else rejectPromise(failure);
    }
  });
}

// CLI signals are lifecycle intent; owned-process receipts establish the outcome.
export async function withProcessCancellation(operation, { stdinCancelId } = {}) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  let input = '';
  const cancelInput = bytes => {
    input += bytes.toString('utf8');
    if (input.length > 4096) { input = ''; return; }
    for (;;) { const end = input.indexOf('\n'); if (end < 0) break; const line = input.slice(0,end); input = input.slice(end+1); try { const value = JSON.parse(line); if (Object.keys(value).length === 2 && value.kind === 'cancel' && value.invocationId === stdinCancelId) stop(); } catch {} }
  };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  if (stdinCancelId) process.stdin.on('data', cancelInput);
  try { return await operation({ signal: controller.signal }); }
  finally { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); if (stdinCancelId) { process.stdin.removeListener('data', cancelInput); process.stdin.pause(); } }
}

// Supported installed Node/Git/Lean tools fit this finite executable bound.
const TOOL_BYTES = 256 * 1024 * 1024;
// Qualified Apple dispatcher identity for the system Git executable.
const SYSTEM_GIT = { file:'/usr/bin/git',sha256:'b8763cf250e607a778bb4603cecb5b90338814d0a3dfcba0d57b1de242f610e9',size:118640,links:78,mode:0o100755 };
function fileHash(file, limit = TOOL_BYTES, links = 1) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || fs.realpathSync(file) !== file) reject('canonical owned file required');
  const before = fs.lstatSync(file);
  const systemGit=file===SYSTEM_GIT.file&&before.uid===0&&before.gid===0&&before.mode===SYSTEM_GIT.mode&&before.size===SYSTEM_GIT.size&&before.nlink>=1&&before.nlink<=SYSTEM_GIT.links;
  if (!before.isFile() || (before.nlink !== links&&!systemGit) || before.size > limit) reject('regular non-aliased bounded owned file required');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW), h = crypto.createHash('sha256'), chunk = Buffer.alloc(1024 * 1024);
  try {
    const opened = fs.fstatSync(fd);
    if (opened.ino !== before.ino || opened.dev !== before.dev) reject('owned file changed before read');
    let total = 0, n;
    while ((n = fs.readSync(fd, chunk, 0, chunk.length, null))) { total += n; if (total > limit) reject('owned file grew beyond bound'); h.update(chunk.subarray(0, n)); }
    const after = fs.fstatSync(fd), current = fs.lstatSync(file);
    for (const key of ['dev','ino','size','mtimeMs','ctimeMs','nlink']) if (after[key] !== before[key] || current[key] !== before[key]) reject('owned file changed during read');
    if (total !== before.size) reject('incomplete owned file read');
    const digest=h.digest('hex');if(systemGit&&digest!==SYSTEM_GIT.sha256)reject('system Git dispatcher identity differs');return digest;
  } finally { fs.closeSync(fd); }
}
export const executionToolIdentity = file => ({file,sha256:fileHash(file)});
// System observation of the known checking PGID, never a source of destructive signals.
export function executionScopeTool() {
  const file=fs.realpathSync('/bin/ps'),s=fs.lstatSync(file);
  if(!['darwin','linux'].includes(process.platform)||s.uid!==0||!(s.mode&0o111)||(s.mode&0o022))throw new ExecutionError('execution-uncertain','unsupported checking-group observer');
  return executionToolIdentity(file);
}
function numericGroups(stdout) {
  if(typeof stdout!=='string'||Buffer.byteLength(stdout)>1024*1024)reject('bounded numeric group inventory required');
  const rows=[],seen=new Set();
  for(const line of stdout.split('\n')){
    if(!line.trim())continue;const match=/^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if(!match)reject('incomplete numeric group inventory');const pid=Number(match[1]),pgid=Number(match[2]);
    if(!Number.isSafeInteger(pid)||!Number.isSafeInteger(pgid)||seen.has(pid)||rows.length>=65536)reject('ambiguous numeric group inventory');
    seen.add(pid);rows.push({pid,pgid});
  }
  return rows;
}
function checkingObservationValid(o) {
  closed(o,['schema','schemaVersion','rootPid','observerPid','tool','toolAfterSha256','argv','env','cwd','exitCode','signal','error','stdout','stderr','observedAtMs','status','members'],'checking-group observation');
  closed(o.tool,['file','sha256'],'scope observer tool');
  if(o.schema!=='fvs/checking-group-observation'||o.schemaVersion!==1||!Number.isSafeInteger(o.rootPid)||o.rootPid<=1||!Number.isSafeInteger(o.observerPid)||o.observerPid<=1
    ||!path.isAbsolute(o.tool.file)||!/^[0-9a-f]{64}$/.test(o.tool.sha256)||o.toolAfterSha256!==o.tool.sha256||canonical(o.argv)!==canonical([o.tool.file,'-axo','pid=,pgid='])
    ||canonical(o.env)!==canonical({PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'})||o.cwd!=='/'||o.exitCode!==0||o.signal!==null||o.error!==null||o.stderr!==''||!Number.isSafeInteger(o.observedAtMs))return false;
  const rows=numericGroups(o.stdout),self=rows.find(r=>r.pid===o.rootPid),members=rows.filter(r=>r.pgid===o.rootPid).map(r=>r.pid).sort((a,b)=>a-b);
  return self?.pgid===o.rootPid&&canonical(o.members)===canonical(members)&&canonical(members)===canonical([o.rootPid])&&o.status==='quiescent';
}
function observeCheckingGroup() {
  let tool,p,after;const env={PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'};
  try{
    tool=executionScopeTool();const argv=[tool.file,'-axo','pid=,pgid='];
    p=spawnSync(argv[0],argv.slice(1),{cwd:'/',env,encoding:'utf8',detached:true,timeout:1000,maxBuffer:1024*1024});after=executionScopeTool();
    const value={schema:'fvs/checking-group-observation',schemaVersion:1,rootPid:process.pid,observerPid:p.pid??null,tool,toolAfterSha256:after.sha256,argv,env,cwd:'/',exitCode:p.status,signal:p.signal,error:p.error?.code??null,stdout:p.stdout??'',stderr:p.stderr??'',observedAtMs:Date.now(),status:'unknown',members:[]};
    if(p.status!==0||p.signal||p.error||value.stderr||after.sha256!==tool.sha256)return value;
    const rows=numericGroups(value.stdout),self=rows.find(r=>r.pid===process.pid);value.members=rows.filter(r=>r.pgid===process.pid).map(r=>r.pid).sort((a,b)=>a-b);
    value.status=self?.pgid!==process.pid?'unsupported':value.members.length===1&&value.members[0]===process.pid?'quiescent':'busy';return value;
  }catch(error){return{status:'unknown',reason:error.message};}
}
export function conclusiveOwnedSupervision(raw) {
  try{
    const s=executionData(raw);closed(s,['cancelled','timedOut','cleanupComplete','cleanup'],'owned supervision');
    if(s.cancelled!==false||s.timedOut!==false||s.cleanupComplete!==true)return false;
    const c=s.cleanup;closed(c,c?.kind==='recorded-checking-group-join'?['kind','result','descendantAttestation','streamsDrained','join']:['kind','result','descendantAttestation','streamsDrained'],'owned cleanup');
    if(c.descendantAttestation!==false||c.streamsDrained!==true)return false;
    if(c.kind==='recorded-owned-group-absence')return c.result==='absent';
    if(c.kind!=='recorded-checking-group-join'||c.result!=='quiescent')return false;
    closed(c.join,['before','after','attempts'],'owned checking join');
    return Number.isSafeInteger(c.join.attempts)&&c.join.attempts>0&&checkingObservationValid(c.join.before)&&checkingObservationValid(c.join.after)
      &&c.join.before.rootPid===c.join.after.rootPid&&canonical(c.join.before.tool)===canonical(c.join.after.tool);
  }catch{return false;}
}
