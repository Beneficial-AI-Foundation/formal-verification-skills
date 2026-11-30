'use strict';

// Structural gates for the crypto formalisation iteration loop.
//
// These assertions close the structural rows for the crypto-loop requirements
// (FORM-01..06): they are machine-enforced invariants over the four stage
// command + workflow files, so a future edit that weakens them fails the suite
// rather than silently regressing a loop property.
//
// The four stage command + workflow files arrive across later waves (Plans 02
// and 03 create crypto-plan/crypto-execute/crypto-eval/crypto-followup). Until a
// given file exists, its checks are SKIPPED via a guarded existence check, so
// this gate stays green before those files land and turns into a live assertion
// the moment each file is created. The intent is documented per-block.
//
// Enforced invariants (once the files exist):
//   1. Loop artifact layout: fv-plans/<topic>/{plans,reviews,sources,merge}.
//   2. The bounded-plan contract headings (stop conditions, verification
//      commands, immutable public statements).
//   3. The always-adversarial decision verbs ACCEPT|FOLLOWUP|HUMAN_RULING|BLOCKED.
//   4. The KB grounding language: loud-fail-once + labeled-degrade +
//      /fvs:kb-setup + fvs-kb-query.py + the sources/ cache-before-requery rule.
//   5. The single-runtime dispatch shape (fvs-crypto-thinker + fvs-crypto-executor).
//   6. The set -o pipefail + ${PIPESTATUS green-build guard in crypto-execute.
//
// Pure node:test + node:assert/strict, zero npm dependencies.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CMD_DIR = path.join(ROOT, 'commands', 'fvs');
const WF_DIR = path.join(ROOT, 'fv-skills', 'workflows');
const AGENTS_DIR = path.join(ROOT, 'agents');

function rel(absPath) {
  return path.relative(ROOT, absPath);
}

// Read a file, dropping markdown comment / header-prose lines that begin with
// '#', so a token appearing only in explanatory prose does not satisfy a gate.
// We keep code-fence and content lines; we drop leading-'#' heading lines.
function readContentLines(absPath) {
  return fs.readFileSync(absPath, 'utf8')
    .split('\n')
    .filter(line => !/^\s*#/.test(line));
}

function readContent(absPath) {
  return readContentLines(absPath).join('\n');
}

// Guarded describe: only register the assertions if the target file exists.
// Before Plans 02/03 land their files this is a no-op (green); afterward it is a
// live gate. We register a single bookkeeping `it` either way so the suite shows
// the gate is wired.
function whenExists(absPath, label, register) {
  describe(label, () => {
    if (!fs.existsSync(absPath)) {
      it(`${rel(absPath)} not yet present -- gate dormant (created in a later wave)`, () => {
        assert.ok(true);
      });
      return;
    }
    register(readContent(absPath), absPath);
  });
}

const STAGE_FILES = {
  cmdPlan: path.join(CMD_DIR, 'crypto-plan.md'),
  cmdExecute: path.join(CMD_DIR, 'crypto-execute.md'),
  cmdEval: path.join(CMD_DIR, 'crypto-eval.md'),
  cmdFollowup: path.join(CMD_DIR, 'crypto-followup.md'),
  cmdReview: path.join(CMD_DIR, 'crypto-review.md'),
  wfPlan: path.join(WF_DIR, 'crypto-plan.md'),
  wfExecute: path.join(WF_DIR, 'crypto-execute.md'),
  wfEval: path.join(WF_DIR, 'crypto-eval.md'),
  wfFollowup: path.join(WF_DIR, 'crypto-followup.md'),
  wfReview: path.join(WF_DIR, 'crypto-review.md'),
  cmdSpecify: path.join(CMD_DIR, 'lean-specify.md'),
  wfSpecify: path.join(WF_DIR, 'lean-specify.md'),
};

// ---------------------------------------------------------------------------
// 1. Loop artifact layout: fv-plans/<topic>/{plans,reviews,sources,merge}.
//    The plan command + workflow define the layout; assert each subfolder name
//    appears alongside the fv-plans root.
// ---------------------------------------------------------------------------
for (const key of ['cmdPlan', 'wfPlan']) {
  whenExists(STAGE_FILES[key], `Crypto loop: artifact layout in ${rel(STAGE_FILES[key])} (FORM-01)`, (content, absPath) => {
    it('references the fv-plans/<topic> root', () => {
      assert.ok(/fv-plans\//.test(content), `${rel(absPath)} missing fv-plans/ artifact root`);
    });
    for (const sub of ['plans', 'reviews', 'sources', 'merge']) {
      it(`references the ${sub}/ subfolder`, () => {
        assert.ok(new RegExp(`\\b${sub}\\b`).test(content),
          `${rel(absPath)} missing the ${sub} loop subfolder`);
      });
    }
  });
}

// ---------------------------------------------------------------------------
// 2. Bounded-plan contract headings (FORM-02).
// ---------------------------------------------------------------------------
for (const key of ['cmdPlan', 'wfPlan']) {
  whenExists(STAGE_FILES[key], `Crypto loop: bounded-plan contract in ${rel(STAGE_FILES[key])} (FORM-02)`, (content, absPath) => {
    it('carries the stop-conditions contract heading', () => {
      assert.ok(/stop[- ]condition/i.test(content), `${rel(absPath)} missing stop-conditions contract`);
    });
    it('carries the verification-commands contract heading', () => {
      assert.ok(/verification command/i.test(content), `${rel(absPath)} missing verification-commands contract`);
    });
    it('carries the immutable-public-statements contract', () => {
      assert.ok(/public statement|must not change|immutable/i.test(content),
        `${rel(absPath)} missing the immutable-public-statements contract`);
    });
    it('verifies via nice -n 19 lake build (never a bare lake build)', () => {
      assert.ok(/nice -n 19 lake build/.test(content),
        `${rel(absPath)} missing the nice -n 19 lake build verification command`);
    });
  });
}

// ---------------------------------------------------------------------------
// 3. Always-adversarial decision verbs (FORM-04).
//    The eval stage must end in exactly one of these four; the followup stage
//    must HALT on HUMAN_RULING.
// ---------------------------------------------------------------------------
for (const key of ['cmdEval', 'wfEval']) {
  whenExists(STAGE_FILES[key], `Crypto loop: adversarial decision verbs in ${rel(STAGE_FILES[key])} (FORM-04)`, (content, absPath) => {
    for (const verb of ['ACCEPT', 'FOLLOWUP', 'HUMAN_RULING', 'BLOCKED']) {
      it(`carries the ${verb} decision verb`, () => {
        assert.ok(new RegExp(`\\b${verb}\\b`).test(content),
          `${rel(absPath)} missing the ${verb} decision verb`);
      });
    }
  });
}

for (const key of ['cmdFollowup', 'wfFollowup']) {
  whenExists(STAGE_FILES[key], `Crypto loop: followup HALTs on HUMAN_RULING in ${rel(STAGE_FILES[key])} (FORM-04)`, (content, absPath) => {
    it('HALTs on HUMAN_RULING (never fabricates a plan)', () => {
      assert.ok(/HUMAN_RULING/.test(content) && /HALT/i.test(content),
        `${rel(absPath)} missing the HUMAN_RULING HALT discipline`);
    });
  });
}

// ---------------------------------------------------------------------------
// 4. KB grounding: loud-fail-once + labeled-degrade + setup + cache (FORM-03/06).
// ---------------------------------------------------------------------------
for (const key of ['cmdPlan', 'wfPlan']) {
  whenExists(STAGE_FILES[key], `Crypto loop: KB grounding in ${rel(STAGE_FILES[key])} (FORM-03/06)`, (content, absPath) => {
    it('references the KB setup command (/fvs:kb-setup)', () => {
      assert.ok(/\/fvs:kb-setup/.test(content), `${rel(absPath)} missing /fvs:kb-setup reference`);
    });
    it('references the KB query script (fvs-kb-query.py)', () => {
      assert.ok(/fvs-kb-query\.py/.test(content), `${rel(absPath)} missing fvs-kb-query.py reference`);
    });
    it('carries the loud-fail-once + labeled-degrade language', () => {
      assert.ok(/loud[- ]fail/i.test(content) && /degrad/i.test(content),
        `${rel(absPath)} missing the loud-fail-once / labeled-degrade KB language`);
    });
    it('caches KB answers under sources/ (cache-before-requery)', () => {
      assert.ok(/sources\//.test(content) && /cache/i.test(content),
        `${rel(absPath)} missing the sources/ cache-before-requery rule`);
    });
  });
}

// ---------------------------------------------------------------------------
// 5. Single-runtime dispatch shape: thinker then executor.
// ---------------------------------------------------------------------------
for (const key of ['cmdPlan', 'cmdExecute', 'cmdEval', 'cmdFollowup']) {
  whenExists(STAGE_FILES[key], `Crypto loop: dispatch shape in ${rel(STAGE_FILES[key])} (FORM-04)`, (content, absPath) => {
    const isExecuteStage = /crypto-execute/.test(absPath);
    if (isExecuteStage) {
      it('dispatches the crypto executor (fvs-crypto-executor)', () => {
        assert.ok(/subagent_type="fvs-crypto-executor"/.test(content),
          `${rel(absPath)} missing the fvs-crypto-executor dispatch`);
      });
    } else {
      it('dispatches the high-effort thinker (fvs-crypto-thinker)', () => {
        assert.ok(/subagent_type="fvs-crypto-thinker"/.test(content),
          `${rel(absPath)} missing the fvs-crypto-thinker dispatch`);
      });
    }
  });
}

// ---------------------------------------------------------------------------
// 7. --codex thinker mode on the three thinker stages (FORM-05 / D-06 / D-08).
//
//    The --codex mode swaps the in-runtime thinker dispatch for the FVS-owned
//    helper scripts/fvs-codex-think.mjs at the plan / eval / followup stages. It
//    must pass the stage-resolved Codex model/effort rather than bypassing the
//    quality matrix, and carry the artifact-mediated / no-live-bridge language
//    (the swappable thinker is not a second loop, not a streaming IPC). The
//    execute stage has no thinker, so it is intentionally excluded here.
//
//    We strip leading-'#' prose lines (readContent), but a Codex flag could still
//    appear in explanatory prose; the regexes target the concrete invocation
//    token (fvs-codex-think) so a mere mention cannot satisfy the gate.
// ---------------------------------------------------------------------------
for (const key of ['cmdPlan', 'cmdEval', 'cmdFollowup']) {
  whenExists(STAGE_FILES[key], `Crypto loop: --codex thinker mode in ${rel(STAGE_FILES[key])} (FORM-05)`, (content, absPath) => {
    it('carries the --codex mode flag', () => {
      assert.ok(/--codex/.test(content), `${rel(absPath)} missing the --codex mode flag`);
    });
    it('invokes the FVS-owned Codex helper (fvs-codex-think)', () => {
      assert.ok(/fvs-codex-think/.test(content),
        `${rel(absPath)} missing the fvs-codex-think helper invocation`);
    });
    it('passes the stage-resolved effort instead of a fixed helper default', () => {
      assert.match(content, /--effort\s+"\$THINKER_EFFORT"/,
        `${rel(absPath)} does not pass the resolved thinker effort`);
      assert.doesNotMatch(content, /--effort\s+xhigh/,
        `${rel(absPath)} hardcodes xhigh instead of the stage selection`);
    });
    it('passes the confirmed model including explicit inherit to the wrapper', () => {
      assert.match(content, /--model\s+"\$THINKER_MODEL"/,
        `${rel(absPath)} does not pass the resolved thinker model`);
      assert.match(content, /inherit[\s\S]*confirmation/i);
    });
    it('declares artifact-mediated coordination / no live bridge', () => {
      assert.ok(/artifact[- ]mediated/i.test(content) && /no\b[^\n]*live[- ]?(cross[- ]process )?bridge/i.test(content),
        `${rel(absPath)} missing the artifact-mediated / no-live-bridge language`);
    });
  });
}

// ---------------------------------------------------------------------------
// 6. crypto-execute green-build guard: set -o pipefail + ${PIPESTATUS.
// ---------------------------------------------------------------------------
for (const key of ['cmdExecute', 'wfExecute']) {
  whenExists(STAGE_FILES[key], `Crypto loop: green-build guard in ${rel(STAGE_FILES[key])}`, (content, absPath) => {
    it('uses the pipefail / PIPESTATUS green-build trap guard', () => {
      assert.ok(/set -o pipefail/.test(content) && /\$\{PIPESTATUS/.test(content),
        `${rel(absPath)} missing the pipefail / PIPESTATUS guard`);
    });
    it('verifies via nice -n 19 lake build (never a bare lake build)', () => {
      assert.ok(/nice -n 19 lake build/.test(content),
        `${rel(absPath)} missing the nice -n 19 lake build command`);
    });
  });
}

// ---------------------------------------------------------------------------
// 6a. Crypto execution runtime + Lake safety policy (#49/#50).
// ---------------------------------------------------------------------------
describe('Crypto loop: executor declares its IDE diagnostics capability (#49)', () => {
  const source = fs.readFileSync(path.join(AGENTS_DIR, 'fvs-crypto-executor.md'), 'utf8');
  const frontmatter = source.match(/^---\n([\s\S]*?)\n---/);
  assert.ok(frontmatter, 'agents/fvs-crypto-executor.md missing YAML frontmatter');
  const toolsValue = frontmatter[1].match(/^tools:\s*(.+)$/m);
  assert.ok(toolsValue, 'agents/fvs-crypto-executor.md missing tools frontmatter value');
  const tools = toolsValue[1].split(',').map(tool => tool.trim());

  it('lists mcp__ide__getDiagnostics in frontmatter, not only body prose', () => {
    assert.ok(tools.includes('mcp__ide__getDiagnostics'),
      'agents/fvs-crypto-executor.md tools must declare mcp__ide__getDiagnostics');
  });

  it('separates diagnostics and goals and requires warned parent-mediated compiler consent', () => {
    assert.match(source, /lean_diagnostic_messages/);
    assert.match(source, /lean_goal/);
    assert.match(source, /IDE[\s\S]{0,100}diagnostics[\s\S]{0,100}not goals/i);
    assert.match(source, /warn[\s\S]{0,180}explicit[\s\S]{0,100}accept/i);
    assert.match(source, /required-live[\s\S]{0,100}stop/i);
    assert.match(source, /lake env lean/);
    assert.doesNotMatch(source, /when its call fails[\s\S]*fall back to Bash/i);
  });
});

for (const key of ['cmdExecute', 'wfExecute']) {
  whenExists(STAGE_FILES[key], `Crypto loop: cache-first dispatch in ${rel(STAGE_FILES[key])} (#50)`, (_content, absPath) => {
    const source = fs.readFileSync(absPath, 'utf8');
    const cacheAt = source.indexOf('LEAN_NUM_THREADS="${LEAN_NUM_THREADS:-4}" nice -n 19 lake exe cache get');
    const dispatchAt = source.indexOf('subagent_type="fvs-crypto-executor"');

    it('warms the project cache before dispatching the build-performing executor', () => {
      assert.ok(cacheAt >= 0, `${rel(absPath)} missing mandatory lake exe cache get preflight`);
      assert.ok(dispatchAt >= 0 && cacheAt < dispatchAt,
        `${rel(absPath)} cache preflight must precede fvs-crypto-executor dispatch`);
    });

    it('halts on a failed cache preflight', () => {
      const failureGuard = source.slice(cacheAt, cacheAt + 500);
      assert.match(failureGuard, /CACHE_STATUS=\$\?/,
        `${rel(absPath)} does not capture the cache command's real exit status`);
      assert.match(failureGuard, /exit "\$CACHE_STATUS"/,
        `${rel(absPath)} does not halt on cache failure`);
    });
  });
}

for (const absPath of [STAGE_FILES.cmdExecute, STAGE_FILES.wfExecute,
  path.join(AGENTS_DIR, 'fvs-crypto-executor.md')]) {
  describe(`Crypto loop: bounded builds in ${rel(absPath)} (#50)`, () => {
    const buildLines = fs.readFileSync(absPath, 'utf8')
      .split('\n')
      .filter(line => line.includes('nice -n 19 lake build'));

    it('uses the configurable four-thread default for every positive build instruction', () => {
      assert.ok(buildLines.length > 0, `${rel(absPath)} has no build instruction to check`);
      for (const line of buildLines) {
        assert.ok(line.includes('LEAN_NUM_THREADS="${LEAN_NUM_THREADS:-4}" nice -n 19 lake build'),
          `${rel(absPath)} has an unbounded build instruction: ${line.trim()}`);
      }
    });
  });
}

// ---------------------------------------------------------------------------
// 10. Crypto executor discipline (D-01/D-04).
//     The dedicated crypto executor must carry the whole-unit
//     implement -> check -> complete -> escalate -> BLOCKED discipline, drive
//     proofs via the runtime getDiagnostics tool, report to IMPLEMENTATION_nN.md,
//     and EXPECT style warnings that surface only at lake build. It works the
//     whole bounded unit with diagnostics between meaningful edits.
// ---------------------------------------------------------------------------
const CRYPTO_EXECUTOR = path.join(AGENTS_DIR, 'fvs-crypto-executor.md');
describe('Crypto executor: precise editing contract (#107)', () => {
  const executor = fs.readFileSync(CRYPTO_EXECUTOR, 'utf8');
  const tools = executor.match(/^tools: (.+)$/m)[1].split(', ');

  it('grants Edit only to the executor, retaining read-only planners and no children', () => {
    assert.ok(tools.includes('Edit') && tools.includes('Write'));
    assert.ok(!tools.includes('Task') && !tools.includes('Agent'));
    assert.match(executor, /Never spawn children or delegate implementation/);
    const thinker = fs.readFileSync(path.join(AGENTS_DIR, 'fvs-crypto-thinker.md'), 'utf8');
    assert.equal(thinker.match(/^tools: (.+)$/m)[1], 'Read, Bash, Grep, Glob');
    assert.match(executor, /plan's exact source allowlist/);
    assert.match(executor, /immutable\s+public statements and definition semantics/);
  });

  it('requires checked localized edits and native creation, with no shell-write workaround', () => {
    for (const name of ['Claude `Edit`', 'Pi `edit`', 'OpenCode `edit`', 'Codex `apply_patch`']) {
      assert.ok(executor.includes(name), `missing runtime tool guidance: ${name}`);
    }
    assert.match(executor, /actual tool\/schema; never infer availability/);
    assert.match(executor, /exact preimage has one unique match/);
    assert.match(executor, /missing or non-unique exact match, including a fuzzy-only match, stops before\s+the editing tool is called/);
    assert.match(executor, /new files or genuine full rewrites only/);
    assert.match(executor, /Never use replace-all or deliberately rely on fuzzy matching/);
    assert.match(executor, /Pi 1\.2\.0 `edit` has fuzzy\s+fallback and no strict-match switch/);
    assert.match(executor, /precheck does not disable that fallback or provide an atomic/);
    assert.match(executor, /requires tool-enforced exact matching, report BLOCKED/);
    assert.match(executor, /Never use Bash, scripts, shell redirection/);
    assert.doesNotMatch(executor, /All (?:file )?writes MUST use the Write tool/);
  });

  for (const file of [STAGE_FILES.cmdExecute, STAGE_FILES.wfExecute,
    path.join(ROOT, 'pi/skills/fvs-crypto-execute/SKILL.md'),
    path.join(ROOT, 'plugins/fvs/skills/crypto-execute/SKILL.md')]) {
    it(`${rel(file)} checks effective capability before writes/execution and confirmation`, () => {
      const source = fs.readFileSync(file, 'utf8');
      const gate = source.indexOf('## Step 2a: Effective editing-capability gate');
      assert.ok(gate > 0);
      for (const action of ['## Step 2b:', 'lake exe cache get', 'Task(\n']) {
        assert.ok(gate < source.indexOf(action), `gate must precede ${action}`);
      }
      const policy = source.slice(gate, source.indexOf('## Step 2b:'));
      for (const term of ['Write-only', 'unknown', 'permissions', 'schema', 'overrides',
        'before dispatch', 'source execution', 'reconfirm', 'no child spawning']) {
        assert.ok(policy.includes(term), `${rel(file)} missing ${term}`);
      }
      assert.match(policy, /before any artifact write, cache\/source\s+execution, or dispatch confirmation|Before any artifact write, cache\/source execution, or dispatch confirmation/);
      assert.match(policy, /agent-prechecked/);
      assert.match(policy, /native fuzzy fallback and no strict-match switch/);
      assert.match(policy, /fuzzy-only matches stop before/);
      assert.match(policy, /tool-enforced exact-match[\s\S]*native guarantee/);
      assert.ok(source.includes('<editing_capability>\n$EDITING_CAPABILITY\n</editing_capability>'));
      assert.match(source, /selection manifest including the established\s+`Editing capability:` record/);
    });
  }

  // Contract simulation only: no host tools/model are invoked. Native tool qualification is separate.
  function fixture({ inventory = tools, policy = 'precise', oldText = '  exact h', source,
    requireNativeExact = false, nativeExact = false } = {}) {
    let text = source || 'theorem retained (p : Prop) (h : p) : p := by\n  exact h\n-- untouched\n';
    const before = text;
    const calls = [];
    // The parent must reject incompatible effective access before model/source dispatch.
    if (!inventory.includes('Edit') || policy !== 'precise' || (requireNativeExact && !nativeExact)) {
      return { text, before, calls, blocked: true };
    }
    calls.push('dispatch');
    const first = text.indexOf(oldText);
    if (!oldText || first < 0 || text.indexOf(oldText, first + 1) >= 0) {
      return { text, before, calls, blocked: true };
    }
    calls.push({ tool: 'Edit', oldText, newText: '  assumption' });
    text = text.slice(0, first) + '  assumption' + text.slice(first + oldText.length);
    return { text, before, calls, blocked: false };
  }

  it('simulates a unique localized edit without a whole-file Write payload', () => {
    const result = fixture();
    assert.equal(result.blocked, false);
    assert.equal(result.text, result.before.replace('  exact h', '  assumption'));
    assert.deepEqual(result.calls, ['dispatch', { tool: 'Edit', oldText: '  exact h', newText: '  assumption' }]);
  });
  it('simulates mismatch/nonunique rejection without any partial mutation', () => {
    for (const input of [{ oldText: 'missing' }, { source: '  exact h\n  exact h\n' }]) {
      const result = fixture(input);
      assert.equal(result.blocked, true);
      assert.equal(result.text, result.before);
      assert.deepEqual(result.calls, ['dispatch']);
    }
  });
  it('rejects a fuzzy-only preimage at the agent precheck without calling the editor', () => {
    const result = fixture({ source: '-- keep Unicode dash: a–b\n', oldText: 'a-b' });
    assert.equal(result.blocked, true);
    assert.equal(result.text, result.before);
    assert.deepEqual(result.calls, ['dispatch']);
  });
  it('rejects a native-strict request before dispatch when only agent prechecks are supported', () => {
    const result = fixture({ requireNativeExact: true });
    assert.equal(result.blocked, true);
    assert.equal(result.text, result.before);
    assert.deepEqual(result.calls, []);
  });
  it('simulates Write-only tool or higher-priority policy incompatibility before dispatch', () => {
    for (const input of [{ inventory: tools.filter(tool => tool !== 'Edit') }, { policy: 'write-only' },
      { policy: 'unknown' }]) {
      const result = fixture(input);
      assert.equal(result.blocked, true);
      assert.equal(result.text, result.before);
      assert.deepEqual(result.calls, []);
    }
  });
});

whenExists(CRYPTO_EXECUTOR, `Crypto loop: executor discipline in ${rel(CRYPTO_EXECUTOR)} (D-01/D-04)`, (content, absPath) => {
  it('uses actual separate diagnostic and goal tools, retaining conditional IDE diagnostics', () => {
    assert.match(content, /mcp__ide__getDiagnostics/);
    assert.match(content, /lean_diagnostic_messages/);
    assert.match(content, /lean_goal/);
    assert.match(content, /child[\s\S]{0,180}inventory/i);
  });
  it('reports to an IMPLEMENTATION_ report file', () => {
    assert.ok(/IMPLEMENTATION_/.test(content),
      `${rel(absPath)} missing the IMPLEMENTATION_ report contract`);
  });
  it('carries the escalate + BLOCKED discipline', () => {
    assert.ok(/escalate/i.test(content) && /\bBLOCKED\b/.test(content),
      `${rel(absPath)} missing the escalate / BLOCKED handback discipline`);
  });
  it('expects style warnings that surface only at lake build (D-04)', () => {
    assert.ok(/nice -n 19 lake build/.test(content) && /style/i.test(content),
      `${rel(absPath)} missing the lake-build style-authority expectation`);
  });
  it('works the whole unit with diagnostics between meaningful edits', () => {
    assert.match(content, /whole specified unit/i);
    assert.match(content, /diagnostics between meaningful edits/i);
  });
});

// ---------------------------------------------------------------------------
// 10a. Standalone paper crypto stays independent from FC/Aeneas while an
//      explicitly planned implementation/model bridge remains fail-closed.
// ---------------------------------------------------------------------------
const CRYPTO_BOUNDARY_SURFACES = [
  path.join(AGENTS_DIR, 'fvs-crypto-thinker.md'),
  CRYPTO_EXECUTOR,
  ...['plan', 'execute', 'eval', 'followup'].flatMap(stage => [
    path.join(CMD_DIR, `crypto-${stage}.md`),
    path.join(WF_DIR, `crypto-${stage}.md`),
  ]),
];

describe('Crypto loop: standalone paper boundary (#65)', () => {
  for (const absPath of CRYPTO_BOUNDARY_SURFACES) {
    const content = readContent(absPath);

    it(`${rel(absPath)} has no FC/Aeneas-only identity or handoff`, () => {
      assert.doesNotMatch(content,
        /Lean-via-Aeneas|\/fvs:aeneas-extract|(?:^|[^-])fvs-executor|\bFC\b|proof-attempt|sorry-grind/im);
      assert.doesNotMatch(content,
        /NEVER (?:edit|write) generated|never write (?:a )?generated|no generated-Lean (?:write|edits)/im);
    });

    it(`${rel(absPath)} permits bridge writes only through an explicit plan allowlist`, () => {
      assert.match(content, /plan\s+explicitly declares\s+implementation\/model bridg/i);
      assert.match(content, /generated[\s\S]*Funs\.lean[\s\S]*Types\.lean[\s\S]*templates?[\s\S]*immutable/i);
      assert.equal(content.match(/`Funs\.lean`/g)?.length, 1);
      assert.equal(content.match(/`Types\.lean`/g)?.length, 1);
      assert.match(content, /exact[\s\S]*plan-named[\s\S]*hand-written/i);
      assert.match(content, /project\s+markers?[\s\S]*(?:no|never)[\s\S]*write\s+authority/i);
    });
  }
});

// ---------------------------------------------------------------------------
// 11. Runtime-parametric, bounded author/reviewer loops.
// ---------------------------------------------------------------------------
for (const key of ['cmdReview', 'wfReview']) {
  whenExists(STAGE_FILES[key], `Crypto loop: rival review in ${rel(STAGE_FILES[key])}`, (content, absPath) => {
    it('selects reviewer, model, and effort with profile routing and an Other packet route', () => {
      for (const token of ['--reviewer', '--model', '--effort', 'crypto_review',
        'selection manifest', 'opposite', 'Other']) {
        assert.ok(content.includes(token), `${rel(absPath)} missing ${token}`);
      }
      assert.match(content, /reviewer[\s\S]*model[\s\S]*effort/i,
        `${rel(absPath)} does not bind reviewer, model, and effort`);
    });
    it('supports both initial and follow-up plan review artifacts', () => {
      for (const token of ['PLAN_REVIEW_', 'FOLLOWUP_REVIEW_']) {
        assert.ok(content.includes(token), `${rel(absPath)} missing ${token} artifact contract`);
      }
    });
    it('keeps reviewer read-only and records honest provenance', () => {
      assert.match(content, /read-only/i);
      for (const label of ['cross-runtime', 'same-runtime, fresh reviewer', 'unverified']) {
        assert.ok(content.includes(label), `${rel(absPath)} missing ${label}`);
      }
    });
    it('preserves reviewer text and writes separate immutable triage', () => {
      for (const token of ['PLAN_REVIEW_nN_TRIAGE.md', 'FOLLOWUP_REVIEW_nN_TRIAGE.md',
        'finding IDs', 'pre-edit', 'post-edit']) {
        assert.ok(content.includes(token), `${rel(absPath)} missing ${token}`);
      }
      assert.match(content, /reviewer.*(?:never edits|read-only)/i);
      assert.match(content, /refus(?:e|ing).*overwrite|exclusive/i);
    });
    it('makes bounded edits terminal but true rejection require a fresh review', () => {
      assert.match(content, /APPROVE-WITH-EDITS[\s\S]{0,900}approved after edits/i);
      assert.match(content, /no second review|without another review/i);
      assert.match(content, /REJECT[\s\S]{0,500}fresh (?:authored )?(?:revision|plan|review)/i);
    });
    it('keeps failed, cancelled, pending, and unverified outcomes from execution', () => {
      for (const state of ['failed', 'cancelled', 'pending', 'unverified']) {
        assert.ok(content.toLowerCase().includes(state), `${rel(absPath)} missing ${state} state`);
      }
      assert.match(content, /never auto-start|do not.*(?:execution|crypto-execute)/i);
    });
  });
}

for (const key of ['cmdPlan', 'wfPlan', 'cmdFollowup', 'wfFollowup']) {
  whenExists(STAGE_FILES[key], `Crypto loop: optional interactive handoff in ${rel(STAGE_FILES[key])}`,
    (content, absPath) => {
      it('checks the persistent automatic-review setting without selecting choices', () => {
        assert.ok(content.includes('review-automatic'), `${rel(absPath)} missing config helper`);
        assert.ok(content.includes('crypto_review.automatic'), `${rel(absPath)} missing config key`);
        assert.match(content, /missing choices[\s\S]{0,250}reviewer[\s\S]*model[\s\S]*effort/i);
        assert.match(content, /recommend[\s\S]{0,200}non-author runtime/i);
        assert.match(content, /honor[\s\S]{0,200}explicit/i);
        assert.match(content, /never (?:auto-select|choose)/i);
      });
      it('keeps disabled and one-run skip outcomes explicitly unreviewed', () => {
        assert.ok(content.includes('Unreviewed (automatic review disabled)'));
        assert.ok(content.includes('Unreviewed (user skipped)'));
        assert.match(content, /do not auto-start|never auto-start/i);
      });
    });
}

for (const key of ['cmdSpecify', 'wfSpecify']) {
  whenExists(STAGE_FILES[key], `FC specification: interactive automatic handoff in ${rel(STAGE_FILES[key])}`,
    (content, absPath) => {
      it('waits for missing reviewer choices and preserves explicit choices', () => {
        assert.match(content, /missing choices[\s\S]{0,250}reviewer[\s\S]*model[\s\S]*effort/i);
        assert.match(content, /recommend[\s\S]{0,200}non-author runtime/i);
        assert.match(content, /honor[\s\S]{0,200}explicit/i);
        assert.match(content, /never (?:auto-select|choose)/i);
      });
      it('records one-run skip without starting proof', () => {
        assert.ok(content.includes('Unreviewed (user skipped)'));
        assert.match(content, /do not auto-start|never (?:begin|auto-start).*proof/i);
      });
    });
}

const REVIEW_CONTRACT = path.join(ROOT, 'fv-skills', 'references', 'crypto-plan-review.md');
whenExists(REVIEW_CONTRACT, 'Crypto loop: adversarial review contract covers formal-verification failure modes', (content, absPath) => {
  for (const surface of [
    'Source fidelity',
    'Statement-level soundness',
    'Semantic closure',
    'Precedent and interface realism',
    'Gates',
    'Boundedness and safety',
    'Roadmap coherence',
  ]) {
    it(`covers ${surface}`, () => {
      assert.ok(content.includes(surface), `${rel(absPath)} missing ${surface}`);
    });
  }
  it('forbids proof attempts and requires cited evidence', () => {
    assert.ok(/MUST NOT[\s\S]*Attempt proofs/i.test(content) && /path:line/.test(content),
      `${rel(absPath)} missing proof-attempt fence or evidence standard`);
  });
  it('requires exactly one pre-execution verdict', () => {
    for (const verdict of ['APPROVE', 'APPROVE-WITH-EDITS', 'REJECT']) {
      assert.ok(content.includes(verdict), `${rel(absPath)} missing ${verdict}`);
    }
    assert.ok(/VERDICT:.*exactly once|exactly one verdict/is.test(content),
      `${rel(absPath)} missing exactly-one-verdict requirement`);
  });
  it('assigns edits to the authoring seat and preserves the reviewer artifact', () => {
    assert.match(content, /authoring seat[\s\S]*APPROVE-WITH-EDITS/i);
    assert.match(content, /reviewer (?:response|artifact)[\s\S]*(?:unchanged|byte-for-byte|immutable)/i);
    assert.match(content, /REJECT[\s\S]*(?:fresh|another) review/i);
  });
  it('keeps author resolution aligned with the bounded-edit workflow', () => {
    const resolution = content.match(/<authoring_seat_resolution>([\s\S]*?)<\/authoring_seat_resolution>/)[1];
    assert.match(resolution, /pre-edit\/post-edit target hashes/);
    assert.match(resolution, /Checked evidence with finding IDs[\s\S]*REJECT-FINDING,[\s\S]*DESCOPE,[\s\S]*DEFER-WITH-RULING/);
    assert.match(resolution, /do not repeat evidence for accepted\s+findings/);
    assert.match(resolution, /dispositions only after a REJECT verdict/);
    assert.match(resolution, /plan-contract\s+fields for presence and consistency/);
    assert.match(resolution, /not Lean builds or another content review/);
    assert.match(resolution, /at\s+most three reviewer rounds[\s\S]*never auto-approve at the cap/);
    assert.doesNotMatch(resolution, /rechecks each finding|reruns the plan gates/);
  });
});

for (const key of ['cmdPlan', 'cmdFollowup']) {
  whenExists(STAGE_FILES[key], `Crypto loop: ${rel(STAGE_FILES[key])} routes through review`, (content, absPath) => {
    it('records truthful authoring-runtime provenance', () => {
      assert.ok(/Authoring runtime:/.test(content),
        `${rel(absPath)} missing Authoring runtime marker contract`);
    });
    it('routes Next Up through /fvs:crypto-review', () => {
      assert.ok(/\/fvs:crypto-review/.test(content),
        `${rel(absPath)} bypasses the independent review stage`);
    });
    it('runs at most three reviewer rounds with prior review/triage history', () => {
      assert.match(content, /(?:at most|maximum|hard cap)[^\n]*three review/i);
      assert.ok(content.includes('--history'), `${rel(absPath)} missing history handoff`);
      assert.match(content, /REJECT[\s\S]*(?:fresh|new).*review/i);
    });
  });
}

for (const file of [
  path.join(CMD_DIR, 'lean-spec-review.md'),
  path.join(WF_DIR, 'lean-spec-review.md'),
  path.join(ROOT, 'fv-skills', 'references', 'fc-spec-review.md'),
  path.join(CMD_DIR, 'lean-specify.md'),
  path.join(WF_DIR, 'lean-specify.md'),
]) {
  whenExists(file, `FC specification rival review in ${rel(file)}`, (content, absPath) => {
    it('distinguishes terminal edits from true revision verdicts', () => {
      for (const verdict of ['PASS', 'APPROVE-WITH-EDITS', 'REVISE', 'BLOCKED']) {
        assert.ok(content.includes(verdict), `${rel(absPath)} missing ${verdict}`);
      }
      assert.match(content, /APPROVE-WITH-EDITS[\s\S]{0,1000}approved after edits/i);
      assert.match(content, /REVISE|BLOCKED/);
      assert.match(content, /fresh|another review/i);
    });
    it('keeps author edits separate, hash-recorded, and locally gated', () => {
      assert.match(content, /authoring seat|lean-specify/i);
      assert.ok(content.includes('triage.md'), `${rel(absPath)} missing separate triage`);
      assert.match(content, /old\/new hashes|pre-edit.*post-edit|before\/after hashes/i);
      assert.match(content, /structure[\s\S]*style[\s\S]*(?:optional )?build/i);
    });
    it('caps true-revision review cycles at three with prior history', () => {
      assert.match(content, /(?:at most|maximum|hard cap)[^\n]*three review/i);
      assert.match(content, /prior (?:review|round)|history/i);
    });
  });
}

// ---------------------------------------------------------------------------
// 8. fvs-codex-think.mjs path confinement (security): a --topic that resolves
//    outside .formalising/fv-plans/ must be refused BEFORE any codex spawn, so a
//    `..` escape cannot hand the thinker workspace-write access to an arbitrary
//    directory. Runs the real script; topic validation precedes the codex probe,
//    so this holds whether or not codex is installed.
// ---------------------------------------------------------------------------
const CODEX_THINK = path.join(ROOT, 'scripts', 'fvs-codex-think.mjs');
whenExists(CODEX_THINK, 'Crypto loop: fvs-codex-think.mjs confines --topic to the loop tree', () => {
  const { spawnSync } = require('node:child_process');
  for (const escape of ['/tmp', '../../../tmp', '.formalising/fv-plans/../../escape']) {
    it(`refuses --topic "${escape}" (resolves outside the loop tree)`, () => {
      const r = spawnSync(process.execPath, [CODEX_THINK, 'plan', '--topic', escape, '--effort', 'xhigh'], {
        cwd: ROOT, encoding: 'utf8',
      });
      assert.notStrictEqual(r.status, 0,
        `expected non-zero exit refusing escaping --topic "${escape}"`);
      assert.match(`${r.stderr || ''}${r.stdout || ''}`, /outside \.formalising\/fv-plans|path traversal|refusing/i,
        `expected a confinement refusal for "${escape}"`);
    });
  }
});

whenExists(CODEX_THINK, 'Crypto loop: review helper reuses safe provider machinery', (content, absPath) => {
  it('imports provider launch, validation, and provenance from the FC helper', () => {
    assert.ok(content.includes("from './fvs-spec-review.mjs'"), `${rel(absPath)} duplicates provider code`);
    for (const token of ['runReviewer', 'validateReviewerOptions', 'classifyReviewProvenance']) {
      assert.ok(content.includes(token), `${rel(absPath)} missing shared ${token}`);
    }
  });
  it('owns exclusive final writes and managed review packets', () => {
    assert.match(content, /PACKET-/);
    assert.match(content, /writeFileSync\(outputPath[\s\S]*flag: 'wx'/);
    assert.ok(content.includes('review-import'), `${rel(absPath)} missing import route`);
  });
  it('loads the shipped crypto-plan-review contract', () => {
    assert.ok(/crypto-plan-review\.md/.test(content),
      `${rel(absPath)} missing the specialised review contract`);
  });
  it('applies confirmed authoring model and effort selections', () => {
    assert.match(content, /cli\.push\('-m', args\.model\)/,
      `${rel(absPath)} does not pass the selected authoring model to Codex`);
    assert.match(content, /model_reasoning_effort="\$\{args\.effort\}"/,
      `${rel(absPath)} does not pass the selected authoring effort to Codex`);
    assert.match(content, /VALID_EFFORTS[^\n]*max/,
      `${rel(absPath)} does not accept authority-tier max effort`);
  });
  it('marks Codex-authored plans so later review cannot masquerade as independent', () => {
    assert.ok(/authorRuntime: 'Codex CLI'/.test(content),
      `${rel(absPath)} does not stamp Codex authoring provenance`);
  });
});

// ---------------------------------------------------------------------------
// 9. Command-layer path-traversal guard (security): the slug guard must reject
//    `..` and `/` so a topic cannot escape .formalising/fv-plans/ on the
//    single-runtime (non --codex) path, which never goes through
//    fvs-codex-think.mjs.
// ---------------------------------------------------------------------------
for (const key of ['cmdPlan', 'cmdReview', 'cmdExecute', 'cmdEval', 'cmdFollowup']) {
  whenExists(STAGE_FILES[key], `Crypto loop: path-traversal guard in ${rel(STAGE_FILES[key])}`, (content, absPath) => {
    it('rejects a topic containing ".." or "/" (path traversal)', () => {
      assert.match(content, /\*\.\.\*\|\*\/\*|path traversal/,
        `${rel(absPath)} missing a path-traversal (.. or /) rejection in the slug guard`);
    });
  });
}

// ---------------------------------------------------------------------------
// 12. Kernel-trusting crypto eval: challenge statements and trust boundaries,
//     reuse current executor build evidence, and permit one bounded fallback.
// ---------------------------------------------------------------------------
it('persists execution settings without masking simulated build failures or rewriting the plan', (t) => {
  const { cleanup, evidenceDirectory } = require('./helpers/temp-registry.cjs');
  const { spawnSync } = require('node:child_process');
  const tmp = evidenceDirectory('execution-log-simulation-');
  t.after(cleanup);
  const bin = path.join(tmp, 'bin'); fs.mkdirSync(bin);
  // A private simulated nice executable stands in for the entire build invocation.
  fs.writeFileSync(path.join(bin, 'nice'), '#!/bin/sh\nprintf "simulated build stdout\\n"\nprintf "simulated build stderr\\n" >&2\nexit "$FVS_SIMULATED_BUILD_STATUS"\n', { mode: 0o755 });
  const approved = path.join(tmp, 'EXEC_PLAN_n1.md'); fs.writeFileSync(approved, 'immutable approved plan');
  const editing = { runtime: 'pi', route: 'simulated-child', requested: 'precise', tool: 'edit',
    policy: 'precise', enforcement: 'agent-prechecked', nativeFuzzyFallback: true,
    evidence: 'simulated inventory; not native qualification' };
  const settings = { stage: 'crypto_execute', route: 'simulated-child',
    requested: { runtime: 'pi', model: 'provider/exact', effort: 'low', source: 'explicit run choice' },
    resolved: { runtime: 'pi', model: 'provider/exact', effort: 'low', source: 'simulated launch' },
    observed: { effort: { value: 'unknown', reason: 'no independent telemetry', source: 'simulated response' } } };
  try {
    for (const file of [STAGE_FILES.cmdExecute, STAGE_FILES.wfExecute]) {
      const source = fs.readFileSync(file, 'utf8');
      const section = source.slice(source.indexOf('## Step 4: Verify under the green-build guard'));
      const command = section.match(/```bash\n([\s\S]*?)\n```/)[1];
      for (const code of [0, 9]) {
        const result = spawnSync('/bin/bash', ['-c', command], { cwd: tmp, encoding: 'utf8', env: {
          ...process.env, ROOT: tmp, PATH: bin + path.delimiter + process.env.PATH,
          EDITING_CAPABILITY: JSON.stringify(editing),
          STAGE_SETTINGS_JSON: JSON.stringify(settings), FVS_SIMULATED_BUILD_STATUS: String(code),
        } });
        assert.equal(result.status, code, result.stderr);
        const log = fs.readFileSync(path.join(tmp, 'build.log'), 'utf8');
        assert.match(log, /simulated build stdout\nsimulated build stderr/);
        assert.deepEqual(JSON.parse(log.match(/^Editing capability: (.+)$/m)[1]), editing);
        assert.equal(JSON.parse(log.match(/^Stage settings: (.+)$/m)[1]).observed.effort.value, 'unknown');
        assert.ok(log.includes(`Build exit status: ${code}`));
        assert.equal(fs.readFileSync(approved, 'utf8'), 'immutable approved plan');
      }
    }
  } finally {
    if (!process.env.FVS_TEST_EVIDENCE_ROOT) fs.rmSync(tmp, { recursive: true, force: true });
  }
});

for (const absPath of [STAGE_FILES.cmdEval, STAGE_FILES.wfEval,
  path.join(AGENTS_DIR, 'fvs-crypto-thinker.md')]) {
  whenExists(absPath, `Crypto loop: kernel-trusting eval in ${rel(absPath)}`, (content) => {
    it('encodes the bounded statement-conformance contract', () => {
      assert.match(content, /TRUSTS THE LEAN KERNEL/i);
      assert.match(content, /definitions[\s\S]{0,240}theorem signatures[\s\S]{0,240}constants[\s\S]{0,240}API shape/i);
      assert.match(content, /reserved names[\s\S]{0,240}forbidden imports[\s\S]{0,240}sorry[\s\S]{0,240}axiom[\s\S]{0,240}native_decide[\s\S]{0,240}set_option/i);
      assert.match(content, /reuse[\s\S]{0,240}build\.log/i);
      assert.match(content, /at most one[\s\S]{0,240}LEAN_NUM_THREADS="\$\{LEAN_NUM_THREADS:-4\}" nice -n 19 lake build/i);
      assert.match(content, /(?:no|never|do not) retry/i);
      assert.match(content, /classif[\s\S]{0,240}(?:unexplained|disallowed)[\s\S]{0,240}ACCEPT/i);
      assert.match(content, /(?:outside|external)[\s-]script[\s\S]{0,240}recomput/i);
      assert.doesNotMatch(content, /re-derive independently|REFUTE the spec, the proof|lake env lean/i);
    });
  });
}

// Eval wall time must be a measured clock value with explicit absent/failed semantics.
for (const key of ['cmdEval', 'wfEval']) {
  whenExists(STAGE_FILES[key], `Crypto eval: measured thinker wall time in ${rel(STAGE_FILES[key])}`, raw => {
    // Prose wraps lines, so match whitespace-collapsed text.
    const content = raw.replace(/\s+/g, ' ');
    it('persists a measured Thinker wall time line or an explicit reason it was not measured', () => {
      assert.match(content, /`Thinker wall time: <N> s \(measured: parent clock from launch to terminal response\)`/);
      assert.match(content, /`Thinker wall time: <N> ms \(measured: --codex helper process\)`/);
      assert.match(content, /`Thinker wall time: not measured \(<reason>\)`/);
    });
    it('stops the in-runtime timer at the terminal response, not at a spawn acknowledgement', () => {
      assert.match(content, /terminal response or confirmed terminal failure/);
      assert.match(content, /a spawn acknowledgement, task ID or intermediate message does not end the timer/);
    });
    it('keeps the start sample attempt-local and validates both samples before reporting', () => {
      assert.match(content, /keep the printed value as this attempt's start/);
      assert.match(content, /never write it to a shared file/);
      assert.match(content, /every attempt, including a correction recheck, samples its own start/);
      assert.match(content, /both samples are integers from this attempt and end >= start/);
      assert.doesNotMatch(content, /\.eval-dispatch-started/);
    });
    it('reuses the helper durationMs and keeps failed or timed-out runs out of EVAL_nN', () => {
      assert.match(content, /envelope's `durationMs`/);
      assert.match(content, /failed or timed-out thinker run persists no EVAL_nN/);
      assert.match(content, /never derive it from model, token or reasoning telemetry/);
    });
  });
}
