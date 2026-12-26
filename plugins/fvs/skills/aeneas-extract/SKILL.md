---
name: aeneas-extract
description: Drive a Rust crate/folder/file through the bounded Aeneas extraction repair loop
argument-hint: "<path>"
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash
  - Glob
  - Grep
  - AskUserQuestion
  - Task
---

<plugin_runtime>
- FVS is installed at `${CLAUDE_PLUGIN_ROOT}`; hosts expand this placeholder in plugin skill content.
- Resolve every bundled workflow, reference, template, script, and agent beneath that root.
- When executing a shell snippet, quote the resolved plugin-root path even if an inherited example omits quotes.
- Never write state into the plugin cache. Project state belongs under the user's current project (normally `.formalising/`).
</plugin_runtime>

<codex_skill_adapter>
This block applies only when this shared skill runs in Codex. Claude Code must ignore it and use the
shared workflow body with its native slash-command, question, and subagent semantics.

## A. Skill Invocation
- This skill is invoked by mentioning `$fvs:aeneas-extract`.
- Treat all user text after `$fvs:aeneas-extract` as `{{FVS_ARGS}}`.
- If no arguments are present, treat `{{FVS_ARGS}}` as empty.

## B. AskUserQuestion -> request_user_input Mapping
FVS workflows use `AskUserQuestion` (Claude Code syntax). Translate to Codex `request_user_input`:

Parameter mapping:
- `header` -> `header`
- `question` -> `question`
- Options formatted as `"Label" -- description` -> `{label: "Label", description: "description"}`
- Generate `id` from header: lowercase, replace spaces with underscores

Batched calls:
- `AskUserQuestion([q1, q2])` -> single `request_user_input` with multiple entries in `questions[]`

Multi-select workaround:
- Codex has no `multiSelect`. When a question allows multiple selections, do NOT collapse it to a single choice. Use sequential single-selects, or present a numbered freeform list asking the user to enter comma-separated numbers, then collect every selection before proceeding.

Execute mode fallback:
- When `request_user_input` is rejected or unavailable (Execute mode), present every `AskUserQuestion` call as a plain-text numbered list, then stop and wait for the user's reply. Do NOT pick a default and continue.
- You may proceed without a user answer only when one of these is true:
  (a) the invocation included an explicit non-interactive flag (`--auto` or `--all`),
  (b) the user has explicitly approved a specific default for this question, or
  (c) the workflow's documented contract says defaults are safe (e.g. autonomous lifecycle paths).
- Do NOT write workflow artifacts (handoff files, spec files, plan files, checkpoint files) until the user has answered the plain-text questions or one of (a)-(c) above applies. Surfacing the questions and waiting is the correct response — silently defaulting and writing artifacts is the failure mode this header exists to prevent.

## C. Task() -> spawn_agent Mapping
FVS workflows use `Task(...)` (Claude Code syntax). Translate to Codex collaboration tools:

**Delegation authorization:** Invoking this skill is the user's explicit request for the sub-agent delegation this workflow specifies. Each `Task(...)` dispatch in the workflow body, including every pass of a loop, is a skill instruction to spawn a sub-agent with `spawn_agent` when the workflow reaches that step; do not wait for the user to ask for sub-agents again, and do not perform a delegated role inline in this session. If `spawn_agent` is not visible, discover it with `tool_search` first. If sub-agents remain unavailable or disabled, stop before that dispatch, tell the user why, and offer only the workflow's documented alternatives (such as a documented `--codex` runner).

**Schema detection (required first step):** Inspect the visible `spawn_agent` schema. It may have `agent_type` or be generic (no `agent_type`); inspect `model` and `reasoning_effort` fields independently rather than assuming either exists. An available `agent_type` field does not establish that a particular FVS role is registered.

Before spawning, inspect the `spawn_agent` tool's visible parameter schema to determine which form is active.
**Requested specialist gate (at dispatch only):** When a workflow requests a named FVS specialist, check BOTH the visible `spawn_agent` schema and whether the exact requested `agent_type` is advertised there or in a confirmed runtime registry. An `agent_type` field alone is not evidence that this role is registered; bundled `agents/*.md` are instructions, not registered Codex specialists. If the exact role is registered and `agent_type` is available, use typed mapping below WITHOUT a missing-role warning. Otherwise, even if `agent_type` is present, warn the user in plain language: Requested FVS specialist <agent-name> is not registered in this Codex session; the bundled Markdown cannot supply typed identity. Do not warn merely for opening help, installing, or mentioning a skill without requesting specialist dispatch. Apply the settings gate below before considering the generic-agent workaround. Never run an installer on the user's behalf.


Selection-capability gate (before manifest confirmation, child dispatch, or artifact writes):
- Check required specialist identity and sandbox against the exact registered role and effective child settings. A generic role preamble cannot meet a mandatory typed identity or sandbox requirement; stop and explain the unavailable guarantee before dispatch or artifact writes.
- On Codex a registered role does not set the child's sandbox: Codex applies a role's model, effort and instructions, never its `sandbox_mode`, so the child runs in the parent session's sandbox. Report that sandbox as the child's, never the role file's value, and never call a child read-only when the parent session can write.
- If `model` is exposed for this child, pass the requested model. Otherwise compare it with the exact active/inherited Codex model; a different or unconfirmed model is unresolved. Rebuild the manifest around confirmed settings and ask explicitly, choose a capable external runner, or fail before dispatch in noninteractive mode.
- If `reasoning_effort` is exposed for this child, pass the requested effort. Otherwise compare it with the confirmed effective installed/runtime default; a different or unconfirmed effort is unresolved and follows the same rebuild/ask-or-fail rule.
- Model and effort are separate values: pass an exact catalog model id and an effort that model lists. A registered role that pins `model` or `reasoning_effort` (its role description says the setting is locked, or its TOML sets it) overrides the per-call value, so the pinned value is the effective one; if it differs from the confirmed selection it is unresolved.
- Never confirm a requested specialist setting and then omit it with a warning. The marketplace plugin does not install Codex agent TOML; use typed mapping only for an independently registered exact role.

Typed mapping (only when the exact requested FVS role is registered AND agent_type is exposed):
- `Task(subagent_type="X", prompt="Y")` -> `spawn_agent(agent_type="X", message="Y")`
- `Task(model="...")` -> pass `model` if available for this child; otherwise omit only after the selection-capability gate proves it equals the active/inherited model.
- `Task(reasoning_effort="...")` -> pass `reasoning_effort` if available for this child and the role does not pin it; otherwise omit only after the gate proves the effective (pinned or default) effort equals the confirmed effort.

Generic-agent workaround (missing exact registered role OR no agent_type field):
If the requested FVS type (`fvs-researcher`, `fvs-executor`, etc.) is not registered, typed dispatch is NOT possible even with an `agent_type` field. If the field is absent, typed dispatch is also unavailable. Fallback:
1. Read `${CLAUDE_PLUGIN_ROOT}/agents/<agent-name>.md` and extract its instructions. If the token is still literal, resolve the path from this SKILL.md as described above.
2. Only when the settings gate permits generic execution, spawn a generic/default child with those instructions as a role preamble before the task prompt. Do not pass an unregistered `agent_type`.
3. Label output "generic-agent workaround". This is NOT equivalent to a registered specialist: the preamble does not assure typed identity, sandbox, model, or reasoning effort.
4. If required guarantees cannot be honored, stop before dispatch or artifact writes; explain which guarantee is missing. Typed FVS roles currently require the direct Codex installation, a separate complete FVS install: point the user to "Codex specialist roles" in the FVS README and never suggest keeping both channels. Even after switching, confirm exact registration and settings in the runtime.

**Fresh context (typed and generic dispatch):** FVS children start without the parent conversation; put every input the child needs in its message (FVS workflow prompts already inline them). If the schema exposes `fork_turns`, pass `fork_turns: "none"` (omitting it or passing `"all"` forks the full history, which also refuses `model` and `reasoning_effort` overrides); if it exposes only `fork_context`, pass `fork_context: false`. If neither is exposed, fresh context is unconfirmed: say so before dispatch, and stop where the workflow requires a fresh child.

Parallel fan-out:
- Spawn multiple agents -> collect agent IDs -> call `wait_agent(timeout_ms=...)` (or the runtime's visible wait equivalent) until each completes

Result parsing:
- Look for structured markers in agent output: `CHECKPOINT`, `PLAN COMPLETE`, `SUMMARY`, etc.
- If the runtime exposes an agent cleanup or close tool, use it after collecting each result

## D. Shared Plugin Syntax
- This file is shared with Claude Code. On Codex, interpret `/fvs:<name>` references as `$fvs:<name>`.
- Treat `$ARGUMENTS` in the shared body as `{{FVS_ARGS}}`.
- `${CLAUDE_PLUGIN_ROOT}` is the installed plugin root. If a host leaves that token unexpanded, resolve the plugin root as two directories above this SKILL.md.

</codex_skill_adapter>

<objective>
Drive a Rust crate, folder, or single source file through the bounded Aeneas extraction
repair loop and either reach a clean build or escalate the remaining blockers to the human.

This command is the ORCHESTRATOR. It owns loop termination, fires the synchronous Category-B
equivalence gate itself (never delegating gate-firing to a subagent), and runs the success
oracle. The loop subagents do the bounded work (classify, apply, bisect, assess, draft); the
orchestrator routes their results and enforces the hard invariants.

Extraction runs in one of two modes, chosen by `scripts/fvs-extract-patches.mjs`:
`translation-patches` (the default for new projects: every change to the Rust inputs is a
translation patch in `translation-patches/`, applied only in a disposable copy while Charon runs,
so the original checkout is never edited by the loop) or `legacy-source-ledger` (a project that
already carries an active `src-modifications.diff` ledger keeps the in-place flow until the owner
migrates it explicitly; see `extraction-patch-migration.md`).

Output: a clean extraction (or a documented escalation), reversible source records at the
crate root (patch mode: `translation-patches/*.patch` + `series` + `src-assumptions.md`; legacy
mode: `src-modifications.diff` + derived `.json` + `src-modifications.md` +
`src-assumptions.md`), and the workspace tree under the resolved `extract_workspace`. A
translation adaptation does not prove equivalence with the original source; the patches' open
correspondence obligations are reported with every run.
</objective>

<execution_context>
@${CLAUDE_PLUGIN_ROOT}/fv-skills/workflows/aeneas-extract.md
@${CLAUDE_PLUGIN_ROOT}/fv-skills/references/extraction-patch-migration.md
@${CLAUDE_PLUGIN_ROOT}/fv-skills/references/extraction-safety-model.md
@${CLAUDE_PLUGIN_ROOT}/fv-skills/references/blocker-catalog.md
@${CLAUDE_PLUGIN_ROOT}/fv-skills/references/model-profiles.md
@${CLAUDE_PLUGIN_ROOT}/fv-skills/references/ui-brand.md
</execution_context>

<context>
Target path: $ARGUMENTS (required -- a crate root with Cargo.toml, a module folder, or a
single source file).

The loop is restartable from its own on-disk records. If a prior run was paused at a gate, an
escalation, or a session handoff (`/fvs:pause-work` + `/fvs:resume-work`), re-running on the
same target resumes from the reversible records at the crate root -- re-extraction is
idempotent and skips already-clean blockers. There is no separate status/resume command.
</context>

<process>

## Step 1: Read config and resolve subagent models + effort

Read the complete project config and apply the canonical resolution contract in
`model-profiles.md`. Declare these stage keys rather than deriving tiers from agent names:

- `fvs-extract-classifier` -> `extract_classify`
- `fvs-extract-applier` -> `extract_apply`
- `fvs-extract-bisector` -> `extract_bisect`
- `fvs-equivalence-assessor` -> `extract_assess`
- `fvs-draft-investigator` -> `extract_investigate`

Resolve model and effort independently for every distinct stage. Before the first dispatch, show
one command-level selection manifest and obtain confirmation. `Adjust once` changes only this run;
`Save override` writes the exact runtime+stage entry. Notes rebuild the manifest and require
reconfirmation. Missing preferred models or unsupported efforts prompt interactively and fail with
exact remediation in noninteractive mode. Pass only validated native model/effort fields.

The manifest also shows the patch pair for new tool-blocker patches: a `WRITER` seat and a
`REVIEWER` seat. The writer defaults to the saved spec-writing selection (`fc_spec`) and the
reviewer to the saved spec-review selection (`spec_review`); the user can choose another pair at
confirmation. Each seat records its runtime and its model (and effort). The two must resolve to
different models: if they resolve to the same one, stop and ask for a different pair
(noninteractive: stop with the exact remediation, never pick silently). A seat on this runtime whose
child dispatch can set the model runs as a child of this session. A seat on another runtime, or on a
runtime that cannot set a per-child model, runs through an external runner: that runtime's own
authenticated command-line client (Claude Code CLI or Codex CLI, as `model-profiles.md` routes
reviews) or a worker session of your development environment started with the seat's model, with the same
inlined brief; the review record keeps the runner, model and effort the run reports, never the
requested values. So a saved Claude writer with a Codex reviewer, or the reverse, works as the
default. Show a seat as unresolved, and ask for a replacement that differs from the other seat, only
when the chosen runner is really unavailable (client missing or not authenticated, no worker route,
or the saved selection leaves the model unset); noninteractive stops with the exact remediation, and
nothing switches silently. The seats replace the `extract_apply` / `extract_bisect` and
`extract_assess` settings only for the patch write-and-review dispatches below. The pair is whatever
the manifest says; no model is built into this command.

## Step 2: PRE-FLIGHT (pin audit + clone resolution)

Follow the PRE-FLIGHT step of the workflow:

1. Auto-detect the target shape (`crate` if `<path>/Cargo.toml` exists, else `folder` if a
   directory, else `file`) and resolve the crate ROOT (`CRATE_ROOT`). Quote every path expansion, reject a
   path with shell metacharacters, never `eval` a path.
2. Resolve `charon_clone_path` / `aeneas_clone_path` / `extract_workspace` with the precedence
   config -> auto-detect -> prompt -> error. Never hardcode an absolute clone path. Validate a
   resolved clone path is a directory before any `git -C <clone>`.
3. Run the pin audit: read the Aeneas `charon-pin` (strip comments/whitespace) and compare
   against the Charon clone HEAD, the project `lakefile.toml` rev, and the known-good anchor.
   On ANY drift, report loudly which pins moved and whether a fix may/may-not be in the pinned
   Charon, then HALT for explicit user confirmation (warn-and-confirm: never silent, never a
   hard block) and record the acknowledgment as `pin_context`.
4. Report clone staleness gracefully (`up-to-date` / `behind N` / `ahead N` / `diverged`).
5. Collect the coverage policy (config key or prompt); default to "all extracted functions are
   required coverage" (the most conservative posture).
6. Read the observer set, which the target names once and every gate cites. Under the auto track
   it is the agreement's `conventions` entry that starts with `Observer set:`. Standalone, ask the
   user once, offering: `Observer set: return values, error results as callers distinguish them,
   external effects, panic occurrence and the file and line it reports. Not observed: timing,
   backtrace contents, debug formatting.` Write the answer to
   `<extract_workspace>/<target>/observer-set.md`, outside `equivalence-gate/`.

Initialise the workspace tree `<extract_workspace>/<target>/` with subdirs `equivalence-gate/`,
`mwe/`, `drafts/`, `catalog-candidates/`, `escalations/`, `known-issues/`, `patch-review/`.

Run the mandatory cache preflight from the validated Lean project root. A failure stops the
workflow before extraction, delegation, or build:

```bash
if { [ ! -f lakefile.lean ] && [ ! -f lakefile.toml ]; } || [ ! -f lean-toolchain ]; then
  echo "FVS >> ERROR: run from the Lean project root" >&2
  exit 1
fi
LEAN_NUM_THREADS="${LEAN_NUM_THREADS:-4}" nice -n 19 lake exe cache get
CACHE_STATUS=$?
if [ "$CACHE_STATUS" -ne 0 ]; then
  echo "FVS >> ERROR: Lake cache preflight failed; stopping workflow" >&2
  exit "$CACHE_STATUS"
fi
```

Select the extraction mode once, before any edit. Run the engine's read-only `check` with the
crate ROOT and read the `code` field of its JSON result (`legacy-mode` and `mixed-mode` share
exit code 4, so never read the exit status):

```bash
PATCH_ENGINE="${CLAUDE_PLUGIN_ROOT}/scripts/fvs-extract-patches.mjs"
node "$PATCH_ENGINE" check --project-root "$CRATE_ROOT" --format json
```

- `ok` -> PATCH MODE (`translation-patches`).
- `legacy-mode` -> LEGACY MODE (`legacy-source-ledger`); the engine is not run again this run.
- `mixed-mode`, or any other result -> STOP, print the result's `message` verbatim, edit nothing.

The command never migrates a project: `migrate` is an explicit owner action described in
`extraction-patch-migration.md`.

## Step 3: Run the bounded loop

Repeat EXTRACT -> CLASSIFY -> KNOWN ISSUES -> DISPATCH -> WRITE AND REVIEW -> DOCUMENT until clean or escalated, enforcing the
loop bounds (per-blocker attempt-cap 3, per-run cycle hard-cap ~25, bisection variant-budget
~12, patch review rounds 2, no-progress key `sha256(layer || signature)` -- a same-key recurrence
after an applied fix escalates immediately).

**Fresh child per pass:** every pass or round of this loop that delegates work dispatches a new
child of the role named here, with the current inputs and the confirmed settings; the parent never
performs that role's work itself. Wait for the child's terminal result through the runtime's normal
wait or notification; a spawn acknowledgement or progress message is not a result. If the dispatch
fails, the child cannot be confirmed, or it ends in a terminal error, stop and report the affected
pass. Valid results such as a failed build, NOVEL, REJECT, REVISE or FOLLOWUP still route as this
step describes, and parent-owned baseline, build, revert and report steps stay with the parent.

- **EXTRACT:** run extraction and build under `set -o pipefail` + `LEAN_NUM_THREADS="${LEAN_NUM_THREADS:-4}" nice -n 19 lake build`;
  read the tool's real exit status via `${PIPESTATUS[0]}`, never the tail of a piped log.
  Clean -> success oracle (Step 5). Failure -> classify.
  - Patch mode: every cycle runs `node "$PATCH_ENGINE" prepare --project-root "$CRATE_ROOT" --out "$OUT" --release "$RELEASE_DIR"`
    into a NEW `OUT` outside the checkout, then `verify-tree --out "$OUT"`, then the project's Charon
    with `"$OUT/tree"` as its working directory and `--dest-file` outside the tree, then
    `verify-tree` again, Aeneas on the `.llbc`, `verify-restore --out "$OUT"`, and the build. Only
    cargo's `target/` may appear in the copy after `prepare`. An engine refusal STOPs the run: it is
    never classified, never repaired inside the copy, and never re-run against the same `OUT`.
  - Legacy mode: extract and edit in place, as before.
- **CLASSIFY:** `Task(subagent_type="fvs-extract-classifier", model="$CLASSIFIER_MODEL", reasoning_effort="$CLASSIFIER_EFFORT", ...)`
  -> `{ layer, symbol, signature, match }`.
- **KNOWN ISSUES FIRST:** before any new patch to the Rust extraction inputs, whichever layer
  reported the failure (a NOVEL signature before bisecting, a recipe that edits the Rust inputs, or
  a source repair for a downstream `lean` error, such as renaming a Rust identifier that contains
  a middle dot), look for an existing fix in the tools' own trackers. A recipe that edits no Rust
  input (a Lean-side or project edit) skips this. Search open and closed issues and pull requests,
  release notes and the changelog, at the pinned revisions and at the newest release, using the
  stripped `signature` only (for a later layer's failure, the stripped error and the kind of Rust
  construct behind it): never a project name, path, source text or construct name, because a
  search leaves this machine. Reads only (`gh api`
  with an explicit read method, `gh search`, `curl` on a public page); never post, comment, label
  or open anything. Record one outcome per signature, with its link:
  `fix, no source change` (use it, write no patch; a result that makes a coverage target opaque
  still goes through the coverage-escalation guard to the gate), `workaround that edits source`
  (the patch route, citing the link in the patch's `Why:` line and the packet),
  `fix only in a newer version` (report it to the owner as a pin-change option; never change a pin
  alone; the patch route continues for the current pin), `none found`, or `not checked: <why>` when
  the tracker was unreachable (never recorded as `none found`, never cached as an answer, retried
  next time). Keep a short cached record per pin pair in
  `<extract_workspace>/<target>/known-issues/<aeneas-rev>-<charon-rev>.md` (the first twelve
  characters of each revision), keyed by signature, with date, sources, links and result. After the
  owner confirms a pin change, try the patch series with each patch removed in turn (a throwaway
  copy outside the checkout) and replay the oracle of the layer that patch cleared: Charon and
  Aeneas for a patch that cleared one of them, and also an isolated Lean build (the copy's Aeneas
  output built in a throwaway Lean project outside the checkout) for a patch that repairs generated
  Lean, such as an identifier or closure rewrite. Publication stays disabled and no patch is retired
  during the recheck. A patch whose layer cannot be replayed is reported as `not checked: <why>`,
  never as no longer needed; report as no longer seeming needed only the patches whose own layer
  passed without them. This only proposes, and retirement goes through the retire step and the gate.
- **DISPATCH by category + coverage_impact:**
  - Category-A -> `Task(subagent_type="fvs-extract-applier", model="$APPLIER_MODEL", reasoning_effort="$APPLIER_EFFORT", ...)`.
    The coverage-escalation guard: A-opacity on a function inside required coverage is NOT
    auto-applied -- it becomes Category-B and takes the Category-B route below. The prompt names the mode; in
    patch mode a change to the Rust inputs is a translation patch, never an in-place edit, and
    the applier writes no `src-modifications.*` file for any recipe, including non-Rust repairs
    such as `namespace-cascade` and `refresh-manifest`, which stay ordinary edits.
  - NOVEL -> `Task(subagent_type="fvs-extract-bisector", model="$BISECTOR_MODEL", reasoning_effort="$BISECTOR_EFFORT", ...)` to
    minimize to an MFE, write a schema-conformant candidate, and PROPOSE a fix.
  - Forced Category-B (a matched Category-B recipe such as `ITER-ADAPTER` or `NO-BOTTOMS`, a
    meaning-judgment, or A-opacity on a coverage target) -> in patch mode, the known-issues check
    and the write-and-review bullet below first, then the GATE (Step 4); in legacy mode, straight
    to the gate. The writer is the applier for a matched recipe or a coverage-guard escalation, in
    staging form (it stages the patch and installs nothing), and the bisector for a NOVEL signature.
  - Escalate conditions (attempt-cap hit, same-signature recurrence, forced
    toolchain-remediation, gate rejection, a patch the reviewer still objects to after the second
    round, or a gap no patch can fix) -> ESCALATE (Step 6).
- **WRITE AND REVIEW A NEW PATCH (patch mode):** a new patch to the Rust inputs is written by the
  `WRITER` seat (the applier dispatch for a matched recipe, Category A or B, or the bisector dispatch
  for a NOVEL signature, with `model="$WRITER_MODEL"`, `reasoning_effort="$WRITER_EFFORT"`) and staged in `<extract_workspace>/<target>/patch-review/`;
  its prompt inlines the known-issues outcome and link, the header fields, the authoring recipe, the
  line-preserving rule with its zero-context line-count command and the observer set, because
  agents have no @-references. The writer stages the patch with the Write tool and does not run
  the patch engine's `check`, which cannot see a staged patch; it runs after installation. A new `fvs-equivalence-assessor` dispatch with `model="$REVIEWER_MODEL"` and
  `reasoning_effort="$REVIEWER_EFFORT"` then tries to break it: line preservation per hunk, each
  observer-set member against the change, panic occurrence and the file and line it reports. For a
  Category-B patch that dispatch also drafts sections 2-6 of the packet (it is the gate's assessor
  dispatch; do not dispatch a second one for the same bytes). It ends with
  `Reviewer verdict: no objection` or `Reviewer verdict: objection: <observer or line>`; "no
  objection" stamps nothing. An objection goes back to a new writer dispatch (round two); a second
  objection escalates, with no third round. A reviewer's objection is not a patch attempt against
  the attempt-cap, because the patch is never installed and never gets a packet; it is distinct from
  a human rejection at the gate. After "no objection": Category B -> the GATE (Step 4); Category A
  -> install the patch byte for byte, run `check`, and re-extract with a new `prepare`. A gap no
  patch can fix is recorded as a boundary (Step 6). A seat that the manifest routes to an external
  runner (another runtime, or a runtime with no per-child model) gets the same prompt through that
  runner and returns the same files; the `Task` form above is the child form.
- **DOCUMENT:** after any applied change, write the reversible records at the crate ROOT.
  Generated `Types.lean`/`Funs.lean` are NEVER written; annotations are preferred over edits.
  - Patch mode: one `translation-patches/<name>.patch` per function (a classified supporting
    patch is allowed), appended to `translation-patches/series`, with the header the workflow
    specifies (`Classification:`, `Assumptions:`, `Obligations:`, `Evidence:` for B), then
    `check`; plus `src-assumptions.md` entries that name the patch on a line
    `patch-file: <exact file name>`. Every patch is line-preserving: the change goes on an
    existing line, or each hunk keeps its line count (an import goes on an existing `use` line or
    is written as a full path at its use site). The workflow's zero-context diff check is
    necessary, not sufficient; the reviewer checks the panic and the file and line it reports, and
    nothing in the patch engine enforces the rule. A patch that cannot be made line-preserving goes
    to the owner as a gap. Patch mode never writes
    `src-modifications.diff`, `.json` or `.md`: an active ledger beside a patch list is a mixed
    state the engine refuses.
  - Legacy mode: `src-modifications.diff` (regenerated against the pin),
    `src-modifications.md`, `src-assumptions.md`, and the DERIVED `src-modifications.json`
    (hunk -> M-entry -> classification -> ratification-token mapping).

## Step 4: GATE -- fired by THIS orchestrator (the independence invariant)

When DISPATCH yields a Category-B change, THIS command body fires the synchronous gate -- never
a fixing subagent:

1. The proposer (the bisector or proposing agent) supplies section 1 of the packet (the
   minimized diff).
2. Dispatch the DISTINCT assessor to draft sections 2-6 (the gate independence is structural --
   the assessor is a different agent from the proposer and never writes the token):

   ```
   Task(subagent_type="fvs-equivalence-assessor", model="$ASSESSOR_MODEL",
        reasoning_effort="$ASSESSOR_EFFORT", // when supported; otherwise apply the capability gate
        description="Draft equivalence-gate packet sections 2-6",
        prompt="...minimized diff (section 1) + the blocker context...")
   ```

   This `fvs-equivalence-assessor` dispatch is deliberately distinct from the
   `fvs-extract-bisector` dispatch above. For a new patch it is the reviewer dispatch of the
   write-and-review bullet in Step 3.
3. HALT and present the rendered 7-field packet to the owner (write it to
   `<extract_workspace>/<target>/equivalence-gate/<change-id>.md`). Section 7 and the ratification
   token come last, and only from the owner or from someone the owner explicitly delegated to. The
   reviewer's verdict is an ordinary review result and never a stamp; ratifying is a separate
   action. The delegate can be a person, or a model or session the owner named, acting only inside
   the scope the owner recorded, and independent of the patch author (never the model or session
   that wrote the patch). A named model that also reviewed the patch may ratify, in its own action
   after the verdict, working section 7 itself. A delegation is recorded: the stamp's
   `Reviewed-by:` line names the delegate (a model or session by runtime, model and session id)
   and its `Delegation:` line says where the owner recorded the delegation and its scope (the
   agreement, or a dated line the owner wrote); the owner's own stamp reads `Delegation: owner`.
   The orchestrator records the delegate's stamp lines unchanged. With no delegation on record
   there is no stamp. Use `AskUserQuestion` to present the halt; on Codex, degrade to a plain-text
   question and WAIT (fail-closed -- never auto-pick a default, and nothing stamps a packet
   without the owner or a recorded delegate). With an installed council skill and the owner's recorded
   `Council delegation:` entry, the workflow's council audit runs before this halt; it halts for the owner
   on a dispute, an open risk, a tie, an unavailable provider or a change of scope.
4. Re-extract only once the token `equivalence-ratified:` is present. Reject -> record the
   reason and a `status: rejected` line in the packet and ESCALATE; never re-submit the identical
   change.

In patch mode, section 1 is the candidate translation patch itself, with its complete header,
held beside the packet as `equivalence-gate/<change-id>.patch`, and the packet records its
`patch-file:` and `patch-sha256:`. After ratification, a NEW proposal enters
`translation-patches/` and `series` byte for byte; then run `check` and re-extract with a new
`prepare`. A patch that is already installed (a migrated patch, whose legacy approval is
historical) is fired through the gate as it stands, with the installed patch as section 1, and is
NOT installed again: its bytes and its existing `series` entry stay as they are, because a second
entry makes `check` refuse the list.

A packet is active unless it carries a `status: rejected`, `status: superseded` or
`status: retired` line. The oracle's checks read active packets only; retained packets stay in
`equivalence-gate/` as the audit trail. When the loop replaces or removes an installed patch, it
retires it as the workflow's Step 6 describes: remove its `series` entry AND move the patch file
to `translation-patches/retired/` (the engine refuses an unlisted `.patch` file), mark its packet
`status: superseded` (or `status: retired`) with the reason, and change its `src-assumptions.md`
`patch-file:` line to `retired-patch:`, keeping the history.

## Step 5: SUCCESS ORACLE -- refuse completion without the token

Mark the run complete only when every clause of the run's mode holds. The patch-mode clauses
replace the legacy ones; they are not added to them.

Patch mode, for the cycle whose `OUT` built the extraction:

1. The build is clean (the tool's own exit status `0`, read via `${PIPESTATUS[0]}`).
2. `node "$PATCH_ENGINE" verify-tree --out "$OUT"` passes: the tree Charon consumed equals the
   manifest's recorded post-patch state. An unrecorded repair made inside the copy after
   `prepare` fails the run.
3. `node "$PATCH_ENGINE" verify-restore --out "$OUT"` passes: the original sources equal the
   recorded start.
4. Every Category-B patch, migrated ones included, carries a ratification bound to its
   current bytes: the owner's own, or that of a delegate the owner recorded (Step 4). A council
   approval counts only under the agreement's `Council delegation:` entry, with stamp lines that
   name each seat (`Reviewed-by:`) and that entry (`Delegation:`). With no recorded delegation, or
   once the council halts for the owner, only a human ratification by the owner counts.
   The workflow's ratification check finds, in
   `<extract_workspace>/<target>/equivalence-gate/`, an active packet that carries
   `equivalence-ratified:`, names the patch on a `patch-file:` line, and records on a
   `patch-sha256:` line the sha256 the
   manifest records for it. A patch edited after ratification, and any B patch without such a
   packet, fails. A migrated patch's `Evidence:` and `Ratification:` lines are historical
   metadata the check never reads, so it needs a new gate (Step 4) before the run can complete.
   Refuse completion while the check fails.
5. The diff-to-record check holds over patch identities (file name and sha256): the workflow's
   record check finds the patches in `translation-patches/series` exactly the manifest's patches
   (`status --out "$OUT"`), in its order, each with a `Classification:` line, and no active gate
   packet or `src-assumptions.md` entry naming a patch absent from the manifest on a
   `patch-file:` line. Retained (rejected, superseded or retired) packets are the audit trail and
   never block completion.

Legacy mode:

1. The build is clean (the tool's own exit status `0`, read via `${PIPESTATUS[0]}`).
2. Every Category-B change carries a present ratification token --
   `grep -l "equivalence-ratified:" <extract_workspace>/<target>/equivalence-gate/*.md`
   matches for each B-change. Refuse completion while any token is absent.
3. The diff <-> record 1:1 check holds: every hunk in `src-modifications.diff` maps to an entry
   in `src-modifications.json`.

A ledger that `migrate` retired is inactive (`src-modifications.inactive.json` marks it, its
files stay byte for byte): the oracle never reads it and never treats legacy evidence as patch
evidence. The classification, assumptions and obligations `migrate` copied into patch headers are
the patch's record; the copied approval is historical and never counts toward completion.

If any clause fails, the run is not complete -- continue the loop or HALT for the human.

## Step 6: ESCALATE -- a human decision point and a valid outcome

On any escalate condition: persist the blocker to
`<extract_workspace>/<target>/escalations/<id>.md` with the signature, the symbol (fix site),
the attempt history, and the MFE; surface it to the user; and OFFER a draft. Two exits from the
write-and-review bullet land here. A patch the reviewer still objects to after the second round is
recorded with both rounds, the staged patch and the known-issues outcome; the owner picks another
pair, a different patch, or a boundary. A gap no patch can fix is recorded as a boundary: the
function, why no line-preserving patch clears it, the roots that reach it, and the tool issue it
waits for (the link found, or `none found`), plus a matching `src-assumptions.md` entry. The
coverage consequence (accept the function as an assumption, or block the run) is the owner's
explicit decision and is never skipped without a record; under the auto track the externals record
carries the boundary. Drafting runs
ONLY on the user's acceptance -- on acceptance dispatch the draft-investigator:

```
Task(subagent_type="fvs-draft-investigator", model="$DRAFT_MODEL",
     reasoning_effort="$DRAFT_EFFORT", // when supported; otherwise apply the capability gate
     description="Mine precedent + draft an evidence-cited HTML+MD report",
     prompt="...the MFE + the escalation context...")
```

The draft is HTML+MD written to the workspace `drafts/` directory ONLY. No upstream artifact
is auto-opened or auto-created from any draft step. "skip and continue" is ONLY an explicit
human choice; escalation is a valid outcome, not a failure.

## Step 7: RUN-END SUMMARY (FVS >> banner)

Legacy mode:

```
FVS >> EXTRACTION RUN COMPLETE

Target:        {target} ({shape})
Build:         {clean | escalated}
B-changes:     {N} ratified
Escalations:   {M} outstanding (re-offer drafts: {ids})
Pin context:   {pin_context summary}
Records:       src-modifications.diff / .json / .md, src-assumptions.md (crate root)
```

Patch mode reports four things separately; a clean extraction never stands in for the others:

```
FVS >> EXTRACTION RUN COMPLETE

Target:                {target} ({shape}), mode translation-patches
Copy:                  {the OUT of the last cycle}; build exit {that cycle's real exit status, or none when it stopped before the build}
Oracle:                {complete | refused: <the failing oracle clauses> | unknown: <why the oracle did not run>} (complete only when every success-oracle clause above holds)
Extraction:            {clean build | escalated | stopped: <engine code>} ({K} patches in series)
Restored source:       {verify-restore ok | refused: <message>}
Evidence:              tree check {ok | refused}; B patches {N} ratified and bound to their hashes; diff-to-record check {ok | failed}
Obligations remaining: {the open `Obligations:` lines of the patches, grouped by patch file}
Escalations:           {M} outstanding (re-offer drafts: {ids})
Known issues:          {per signature: fix used | workaround cited | newer-version option reported | none found | not checked}; record known-issues/{aeneas-rev}-{charon-rev}.md
Pin context:           {pin_context summary}
Records:               translation-patches/ and series, src-assumptions.md (crate root)
```

Re-remind the user of outstanding escalations and re-offer drafting; note that a later run on
the same target re-surfaces them from their on-disk records.

</process>

<codex_skill_adapter>
On Codex, every interactive HALT in this command -- the pin-audit warn-and-confirm (Step 2),
the Category-B gate presentation (Step 4), and the escalation draft offer (Step 6) -- degrades
to a plain-text question and WAITS for the user. It is fail-closed: it never auto-picks a
default, never lets anything but the owner or a recorded delegate stamp a gate packet, and never writes an upstream artifact. The
Before any Codex dispatch, apply the model-profile capability gate: confirm only the actual
active/inherited model and applicable effort, or fail before dispatch. Never silently ignore a
confirmed field.
</codex_skill_adapter>

<success_criteria>
- [ ] `<path>` auto-detected into crate/folder/file; the loop scoped accordingly.
- [ ] Pin-audit warn-and-confirm on drift records `pin_context`; clone staleness reported gracefully.
- [ ] The mode comes from the engine's `check` verdict (its `code` field): `ok` -> patch mode, `legacy-mode` -> legacy mode, `mixed-mode` or any refusal -> STOP; the command never migrates.
- [ ] EXTRACT reads the tool's real exit status (`set -o pipefail` / `${PIPESTATUS[0]}`); always `LEAN_NUM_THREADS="${LEAN_NUM_THREADS:-4}" nice -n 19 lake build`.
- [ ] Patch-mode EXTRACT runs `prepare`, `verify-tree`, Charon in the copy, `verify-tree`, Aeneas, `verify-restore`; an engine refusal stops the run and is never repaired in the copy.
- [ ] The orchestrator fires the gate itself, dispatching `fvs-equivalence-assessor` distinctly from `fvs-extract-bisector`; the success oracle greps `equivalence-ratified:` and refuses completion without it. The owner (or a delegate the owner named, recorded on the stamp) stamps last.
- [ ] A new or changed patch to the Rust extraction inputs, whichever layer reported the blocker, starts with a read-only known-issues check (stripped signature only; `none found` and `not checked` kept apart), is written and reviewed by two different models with at most two rounds, is line-preserving, and is checked against the one observer set; a gap no patch can fix is recorded as a boundary and the owner decides the coverage consequence.
- [ ] Reversible records at the crate root (patch mode: `translation-patches/` + `series`, never `src-modifications.*`); generated Lean never written; annotations preferred.
- [ ] Patch-mode oracle: clean build AND `verify-tree` AND `verify-restore` AND a ratification bound to the `patch-sha256:` of every B patch, migrated ones included, AND the diff-to-record check over patch identities; retired legacy records are inactive and never read as patch evidence.
- [ ] Attempt-cap 3 + no-progress rule enforced; escalation is a human decision point and a valid outcome.
- [ ] Drafting runs only on acceptance; no `gh` open/create call anywhere in the command or the draft path.
</success_criteria>
