---
name: help
description: Show available FVS commands and usage guide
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
- This skill is invoked by mentioning `$fvs:help`.
- Treat all user text after `$fvs:help` as `{{FVS_ARGS}}`.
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
Display the complete FVS command reference.

Output ONLY the reference content below. Do NOT add:

- Project-specific analysis
- Git status or file context
- Next-step suggestions
- Any commentary beyond the reference
</objective>

<reference>
# FVS Command Reference

**FVS** (Formal Verification Skills) encodes the expert verification workflow for Lean 4 across three tracks: the **auto track (SWVF)** coordinates multi-agent Rust-to-Lean verification in git worktrees (`/fvs:auto-init` → `/fvs:auto-extract` → `/fvs:auto-top-specs` → `/fvs:auto-execute`), the **functional-correctness track** interactively verifies Rust code via Aeneas (Rust → Charon → LLBC → Aeneas → Lean 4), and the **paper track** formalises maths/crypto papers directly into Lean.

Commands are grouped into six bundles. Each bundle has a router command (e.g. `/fvs:fc`) that lists its members and forwards to the matched skill; the member commands are also directly typeable.

## Quick Start

**From a Rust crate — auto track (SWVF):**
1. `/fvs:auto-init` - Run compatibility profile, record scope and agreement, choose commit identity/disclosure, optional `probe-aeneas` coverage, reviewer/council/fallback options, and run mode (gated, 2-part snapshot, or 3-stacked-PR)
2. `/fvs:auto-extract <crate path>` - Extract Rust → Lean 4 in translation-patch mode with adversarial patch audit (optional delegated council) and record externals boundaries
3. `/fvs:auto-top-specs` - Author `@[step]` top-level specs per Rust file, run bounded review-fix loop (built-in or custom review skill, optional council), check `--spec-only`, and open draft Specs PR
4. `/fvs:auto-execute` - Prove in parallel worktrees (after spec merge, or preliminary stacked proofs followed by merge-based restacking after spec merge), run clean-copy build check, and open draft Proofs PR (plus optional post-snapshot falsification swarm)

**From a Rust crate — functional-correctness track:**
1. `/fvs:aeneas-extract <path>` - Extract Rust → Lean 4 via the bounded Aeneas repair loop
2. `/fvs:model-external <stub>` - Model a locked external Rust function when the extracted unit depends on one
3. `/fvs:map-code` - Analyze project, build dependency graph
4. `/fvs:fc-plan` - Select verification targets
5. `/fvs:lean-specify <function>` - Generate spec with sorry, then choose an adversarial reviewer
6. `/fvs:lean-verify <spec_path>` - Prove autonomously, then cheat-audit
7. `/fvs:lean-refactor <lean_file_path>` - Reduce proof code through agreed-scope reuse and shared lemmas
8. `/fvs:trust-audit <target>` - Audit the sorry/axiom trust surface

**From a paper — paper track:**
- `/fvs:lean-formalise` - One-shot formalisation of paper/math content, or
- `/fvs:crypto-plan <topic>` - Start the multi-iteration crypto loop (see Formalise below)

## Core Workflow

```
Auto track:  /fvs:auto-init → /fvs:auto-extract → /fvs:auto-top-specs → /fvs:auto-execute
Code track:  /fvs:aeneas-extract → [/fvs:model-external when required] → /fvs:map-code → /fvs:fc-plan → /fvs:lean-specify → /fvs:lean-spec-review → /fvs:lean-verify → /fvs:lean-refactor → /fvs:trust-audit
Paper track: /fvs:lean-formalise → /fvs:lean-verify → /fvs:lean-refactor
Crypto loop: /fvs:crypto-plan → /fvs:crypto-review → /fvs:crypto-execute → /fvs:crypto-eval → /fvs:crypto-followup → /fvs:crypto-review → repeat
```

## Bundles

Six router commands group the skills. Invoke a router bare to print its routing table, or with a request to forward to the matched skill.

- `/fvs:aeneas` — Aeneas/Charon extraction maintenance (aeneas-extract, model-external, sync-aeneas-verif)
- `/fvs:auto` — Auto track in your agent development environment (auto-init, auto-extract, auto-top-specs, auto-execute)
- `/fvs:context` — Codebase context (map-code)
- `/fvs:fc` — Formal-correctness core (fc-plan, model-external, lean-specify, lean-spec-review, lean-verify, natural-language, lean-refactor, trust-audit)
- `/fvs:formalise` — Paper formalisation (lean-formalise, lean-refactor, protocol-prose, crypto loop)
- `/fvs:manage` — Management (help, configure, update, checkpoint, pause-work, resume-work, reapply-patches, kb-setup, roadmap, issues-setup, to-issues, ask-baif, loop-me-in)

### Aeneas (`/fvs:aeneas`)

Aeneas/Charon extraction maintenance.

**`/fvs:aeneas-extract <path>`**
Drive a Rust crate/folder/file through the bounded Aeneas extraction repair loop.

- Auto-detects target shape (crate via `Cargo.toml`, folder, or single file)
- Pre-flight pin audit: warn-and-confirm on Charon/Aeneas pin drift, records `pin_context`
- Loop: extract → classify → dispatch (auto-apply / bisect / gate / escalate) → document → re-extract
- Fires a synchronous Category-B equivalence gate with an independent assessor; refuses completion without the human ratification token
- Extraction mode comes from `scripts/fvs-extract-patches.mjs`: translation patches by default (every change is a patch in `translation-patches/`, applied only in a disposable copy while Charon runs), the legacy `src-modifications.diff` ledger for projects that have not migrated; migration is explicit (`fv-skills/references/extraction-patch-migration.md`)
- Reversible source records at the crate root; generated Lean is never written
- Bounded (attempt-cap 3, no-progress rule); escalation is a human decision point and a valid outcome

Usage: `/fvs:aeneas-extract path/to/crate`
Usage: `/fvs:aeneas-extract src/field.rs`

**`/fvs:model-external <external-stub> [--iteration nN] [--resume ARTIFACT_DIR]`**
Model one external Rust stub and only its required external-stub dependency closure.

- Resolves immutable source from Cargo.lock registry/git entries, configured vendor trees, or a pinned rustc sysroot
- Records exact source file/range/version-or-commit and SHA-256 evidence
- Stops on unsafe Rust; observable effects and nondeterministic/platform abstractions require `HUMAN_RULING`
- Writes only exact hand-written external model/specification targets; generated Lean remains immutable
- Keeps candidate writes reversible and restores canonical Lean on every non-success outcome
- Runs separate model-fidelity and specification reviews, each capped at three rounds
- Completes proofs, guarded build, and CLEAN trust audit before finalization
- Preserves failed candidate patches and evidence under `.formalising/model-external/`

Usage: `/fvs:model-external external_crate.function`

**`/fvs:sync-aeneas-verif`**
Sync Aeneas/Charon upstream docs and reconcile the extraction blocker catalog via two specialised agents.

- Mines the config-driven local Charon + Aeneas clones (no hardcoded paths); reports clone staleness gracefully
- Mode (a) tactics/Lean-syntax: reads `_sync-meta.json` mapping, diffs upstream docs section-by-section, detects and propagates tactic renames
- Mode (b) extraction-docs: syncs Charon/Aeneas extraction documentation and reconciles the blocker catalog in place (retire / update-signature / still-open)
- Reconcile-not-append: existing entries/sections updated in place, never blind-appended or silently overwritten
- Interactive: user approves each proposed change
- Read-only on-demand GitHub fetch as a fallback; never opens or creates an upstream artifact

Usage: `/fvs:sync-aeneas-verif`

### Auto (`/fvs:auto`)

The FVS auto track, coordinated by an orchestrator session of your development environment (any
environment that starts workers in their own worktrees; FVS requires no particular one). Herdr and T3-code
are examples of multi-agent IDEs that fit; `auto-seats.md` lists what the orchestrator needs. A sandbox is
optional. Every command reports
the recorded state, the next action and any pending decision. State lives in `.formalising/auto-fv/`
and changes through the shipped FVS helpers.

**`/fvs:auto-init`**
Run the compatibility profile and reuse or record the initial roadmap agreement, source revision,
configuration, bounded scope, worker limit, commit identity and optional AI disclosure, optional
`probe-aeneas` API coverage choice (`enabled`, `deferred`, or `skipped`), spec reviewer choice
(FVS built-in or a custom installed review skill), optional council skill, optional fallback
reviewer seat, and run mode (standard gated, 2-part snapshot, or 3-stacked-PR). V2 supports an
optional total budget; legacy per-node hours are recorded but not enforced, as there is no
arbitrary per-node proof timeout. Reuse current owner choices without repeated interviewing;
material changes need confirmation. Fresh setup requires the declared Aeneas/Charon locally even
for a prepared extraction; see `auto-setup.md`. No probe is needed for setup or extraction, and a
missing probe never stops it.

**`/fvs:auto-extract <crate path>`**
Extract the recorded revision through `/fvs:aeneas-extract` in translation-patch mode (with an
adversarial patch-audit loop and optional owner-delegated council ratification for semantic
Category B patches), record the result (derived by the script from the build exit status and the
patch engine's checks, so a failed extraction is never recorded as success), the externals record,
optional extraction PR (`record-pr --kind extract`), and regeneration instructions. Extraction
success is not a proof.

**`/fvs:auto-top-specs`**
List every public API item in the agreed scope. Per Rust file, an author writes `@[step]`
statements with non-vacuity and client-consequence checks, and a fresh blind reviewer (FVS
built-in or the owner's selected review skill) checks them in a bounded review-fix loop (with
merge-rule scoping, defect-class sweeps, optional council escalation, and safety-filter fallback).
Statements go in `formal/specs/Specs/Defs` (definitions) and `formal/specs/Specs`, one file per
Rust file, each restated with `recall` and a guarded `#print axioms` list; hand-written axioms go
in `formal/trusted`. Unresolved items at the round cap keep their statement with `sorry` and an
`open: F-<n>` docstring marker rather than weakening. Opens the spec pull request as a draft (with
optional `probe-aeneas` coverage table) and stops in gated/snapshot mode, or continues to
preliminary stacked proofs in 3-stacked-PR mode.

**`/fvs:auto-execute`**
In gated or 2-part snapshot mode, after the owner merges the spec pull request, workers prove one
file per Rust item (complete first, improve later). In 3-stacked-PR mode, workers start preliminary
proofs from the reviewed spec PR head and later merge-restack onto the real spec merge commit
(using merge commits, not squash merges) for final verification. FVS's build check in a fresh clean
copy decides what is accepted; preliminary receipts never count as final acceptance. Opens the
proof pull request as a draft; spec refactors or an optional post-snapshot falsification swarm
arrive as follow-up draft pull requests.

Agents may open draft pull requests and edit a pull request body. They never post comments or reviews
on GitHub, never mark a pull request ready and never merge: only the owner comments, marks ready and
merges. The `stages:` lines of the profile say whether each stage has a route and what is missing
(the `auto-setup.md` reference, "Probes and stage lines", explains them).

### Context (`/fvs:context`)

Codebase context and dependency mapping.

**`/fvs:map-code`**
Build function dependency graph from extracted Lean code and Rust source.

- Detects Aeneas project via `lakefile.toml` + `lean-toolchain`
- Creates `.formalising/` state directory
- Uses probe-aeneas >= 0.19.0 for an exact, reproducible function inventory and count
- Reads Funs.lean only to annotate the probe-supplied functions
- Maps Lean names back to Rust source (if available)
- Auto-detects project definitions (Defs.lean or equivalent)
- Scans existing specs for sorry status
- Writes `.formalising/CODEMAP.md`

Usage: `/fvs:map-code` or `/fvs:map-code /path/to/project`

### Formal-Core (`/fvs:fc`)

The functional-correctness track: plan, specify, verify, explain, refactor.

**`/fvs:fc-plan`**
Choose a verification target, with qualitative notes on complexity, leverage and risk.

- Reads `.formalising/CODEMAP.md` (run `/fvs:map-code` first) and refreshes its graph and progress facts
- Writes qualitative complexity, leverage and risk notes to `.formalising/PLAN.md`
- Lets you pick a target; the notes don't certify that its dependencies are proved

Usage: `/fvs:fc-plan` or `/fvs:fc-plan <function_name>`

**`/fvs:lean-specify <function_name>`**
Generate Lean spec skeleton following @[step] theorem pattern.

- Resolves function in CODEMAP.md or Funs.lean directly
- Deep analysis of function body, types, and control flow
- Checks dependency spec status
- Loads the target repo style guide (`project.style_guide_path` or `doc/STYLE_GUIDE` discovery)
- Generates spec with correct imports, namespace, @[step] theorem, sorry
- Mechanically rejects over-limit lines and ordinary identifiers with 3+ namespace dots
- Validates spec structure and optional build check
- Reads `.formalising/proof-engineering/index.md` first, loads at most eight relevant lessons, and
  reviewably reconciles at most three evidence-backed specification insights as separate files

Usage: `/fvs:lean-specify scalar_mul_inner`
Result: `Specs/{path}/{FunctionName}.lean` with sorry placeholder

**`/fvs:lean-spec-review <spec.lean> [--reviewer codex|claude|pi|other] [--model ID] [--effort LEVEL]`**
Adversarially review an FC specification against Rust, extracted Lean, and interpretation definitions.

- Quality recommends the authenticated opposite provider/runtime at `xhigh` effort; `max` is an explicit opt-in
- Shows one reviewer/model/effort selection manifest before launch; notes rebuild and reconfirm it
- Supports one-run adjustments or saved `spec_review` overrides without changing sibling stages
- Uses fresh reviewers and labels cross-runtime versus same-runtime review
- Missing opposite CLIs ask among setup, same-runtime, Other packet, one-run skip, or cancel
- Preserves immutable `review.md` plus separate author-owned `triage.md` and input hashes
- Unresolved noninteractive selections fail before launch with exact remediation
- One-run `Skip review` records `Unreviewed (user skipped)`, stops, and never starts proof work
- PASS proceeds; APPROVE-WITH-EDITS proceeds after author edits and gates, without another review
- REVISE/BLOCKED create a fresh review with prior history; each invocation stops after three rounds

Runs automatically after `lean-specify` by default, even on projects without config. To disable
only automation, merge `"spec_review": {"automatic": false}` into `.formalising/fvs-config.json`,
or create the file with `{"spec_review": {"automatic": false}}`. Manual invocation still works.

Usage: `/fvs:lean-spec-review Specs/Scalar/Mul.lean --reviewer codex --model <exact-catalog-id> --effort <supported-effort>`

**`/fvs:lean-verify <spec_file_path>`**
Prove a Lean spec autonomously with domain tactics; accept it only after a clean build and a cheat audit.

- Autonomous proof loop: the agent works through every sorry, picks order and step size and checks
  compilation itself
- Inlines the target style guide and mechanically blocks new style violations before compile checks
- Keeps theorem names/statements immutable unless the user explicitly authorizes an edit
- Asks you only to change a theorem statement, when the budget runs out or it is stuck, or when the
  cheat audit flags something
- Optional wall-clock budget (`--budget 90m`, `--budget 2h`, default 4h)
- VERIFIED requires a green build plus a cheat audit: `#print axioms` limited to propext,
  Classical.choice and Quot.sound; unchanged statements, definitions, extracted code and lakefile;
  no new axiom, implemented_by, extern, @[csimp], unsafe or kernel-weakening option
- Routes on proof status: VERIFIED, PARTIAL, STUCK
- Updates CODEMAP.md verification status on completion
- Loads a bounded selection from `.formalising/proof-engineering/` before research and reviewably
  captures only green-build proof patterns or observed-diagnostic lessons for future sessions

Usage: `/fvs:lean-verify Specs/Backend/Field/Sub.lean`
Usage: `/fvs:lean-verify Specs/Backend/Field/Sub.lean --budget 2h`

**`/fvs:natural-language <function_name>`**
Generate detailed natural-language explanation of a function.

- Creates stubs/ markdown file with pre/post conditions
- Explains algorithmic meaning and mathematical properties
- Useful for understanding complex functions before verification

Usage: `/fvs:natural-language scalar_mul`

**`/fvs:lean-refactor <lean_file_path>`** (also in Formalise)
Reduce net Lean LoC across an agreed file/module/project scope through reuse, shared lemmas and
maintainable proofs. Count new helpers/wiring and preserve useful prose.

- Proposes protected statements/core definitions/public interfaces and editable scope before edits
- Reuses a matching approved Contract when available; a recall view is not enforcement
- Shows concrete broader-scope benefit/cost and asks before expanding or adding public API
- Keeps legacy flags; warns once when an explicit legacy mode maps to a search hint; the default needs no compatibility prompt
- Resolves the actual installed project toolchain/overrides and checks capabilities; never upgrades a pin
- Parent runs serial file/project gates, printed type/definition/axiom comparisons and comparable timings
- Net code LoC excludes comment deletion/format packing; helper/wiring costs remain visible
- Unavailable printed coverage or metric syntax uses an explicit reviewed comparison; builds and axiom checks remain required
- Holds material performance/net-cost trade-offs for the owner; stops when worthwhile work ends
- `--report-only` reports proposals without changing proof sources

Usage: `/fvs:lean-refactor Specs/Backend/Field/Sub.lean`
Usage: `/fvs:lean-refactor Specs/Backend/Field/Sub.lean --mode aggressive --max-passes 10`
Usage: `/fvs:lean-refactor Specs/Backend/Field/Sub.lean --theorem sub_spec --report-only`
Usage: `/fvs:lean-refactor MyProject/Algebra/Lemmas.lean --mode safe`

**`/fvs:trust-audit <target spec file | module subtree>`**
Build-backed trust audit of an Aeneas-extracted Lean target.

- Runs `LEAN_NUM_THREADS="${LEAN_NUM_THREADS:-4}" nice -n 19 lake build` as a green-build-guarded precondition; HALTs if the target layer does not compile
- Dispatches the read-only `fvs-axiom-auditor` to introspect every in-scope declaration via `#print axioms`
- Classifies each: `sorryAx` ⇒ sorry, classical trio (propext / Classical.choice / Quot.sound) auto-noted, project-custom axioms require justification
- Strictly-scoped inventory (Rust path convention); cone members surfaced as prerequisites, never inventory rows
- Fail-if-unjustified gate (NOT-CLEAN while any project-custom in-scope axiom lacks a justification)
- Writes a re-runnable, strictly dependency-ordered table to `.formalising/audits/<target>.md`

Usage: `/fvs:trust-audit Specs/Backend/Field/Sub.lean`

### Formalise (`/fvs:formalise`)

The paper track: formalise maths/crypto papers, then refactor.

**`/fvs:protocol-prose <file-or-topic>`**
Improve existing protocol module docs, docstrings or topic prose on explicit invocation.
Uses the source paper's terms and repository conventions; preserves Lean definitions, statements,
proofs and scientific scope. Checks the prose-only diff and baseline/revised builds. Runs in the
current session without an extra model call or review stage. Historical plans/evals get suggestions
instead of overwrites. Missing source or build evidence is reported as blocked.

**`/fvs:lean-formalise`**
Formalise mathematical paper content into Lean 4 specifications (paper track).

- Interactive prompts: describe task, point to resources, select KB, set module path
- Reads PDFs (via pdftotext), images (vision), markdown, LaTeX from .formalising/resources/
- Optional NotebookLM knowledge base integration (set up with /fvs:kb-setup)
- Creates both definition files and spec files (unlike lean-specify which only creates specs)
- Two-phase dispatch: researcher extracts math structure, executor writes Lean files
- Shared with code track: use /fvs:lean-verify for proof attempts
- Uses the indexed proof-engineering store and records source-backed paper/modeling lessons

Usage: `/fvs:lean-formalise`
Result: Lean definition and spec files with sorry placeholders

**`/fvs:lean-refactor <lean_file_path>`** (also in Formal-Core)
Reduce verified proof code within an agreed scope. See the Formalise entry above for the contract, measurement and legacy-flag policy.

Usage: `/fvs:lean-refactor Specs/Backend/Field/Sub.lean`

The crypto formalisation loop
(plan -> independent review -> execute -> eval -> follow-up -> independent review) is a
topic-based, multi-iteration alternative to the one-shot `lean-formalise`. Its stages share the
artifact tree under `fv-plans/<topic>/` and the loop is restartable from those records.

The loop also has a lightweight proof-engineering overlay. Plan, execute, eval, and follow-up read
the index first, load at most eight relevant `crypto`/`shared` lessons, and reconcile at most three
evidence-gated candidates as separate files capped at 800 words each. Crypto modeling choices
require paper or standard
citations and remain provisional until adversarial acceptance or a human ruling. `crypto-review`
is deliberately memory-blind, preserving an independent critique.

**Single- vs dual-runtime (`--codex`).** By default the loop is *single-runtime*: the high-effort thinking (planning, adversarial eval, follow-up) is done by the in-runtime `fvs-crypto-thinker`. The three *thinking* stages — `crypto-plan`, `crypto-eval`, `crypto-followup` — also accept `--codex`, which hands that stage's thinking to an independent **Codex CLI** thinker instead. That makes the loop *dual-runtime*: the adversarial planner/evaluator runs on a different engine than the executor, reducing correlated blind spots. `crypto-execute` is the runtime-neutral executor and takes no `--codex`. Pass `--codex` without the Codex CLI installed and the stage stops with an install hint (never a silent fallback) — re-run without it to stay single-runtime.

**`/fvs:crypto-plan <topic> [nN] [--codex]`**
Author the next bounded, runtime-neutral executor plan for a topic, grounded in the paper via the NotebookLM knowledge base (answers cached under `sources/`).

Usage: `/fvs:crypto-plan "CKA from KEM"`
Usage: `/fvs:crypto-plan "CKA from KEM" --codex`   # hand the planning think-step to Codex

**`/fvs:crypto-review <topic> [nN] [--target plan|followup] [--reviewer codex|claude|pi|other] [--model ID] [--effort LEVEL]`**
Send a plan to a selected fresh adversarial reviewer.

- Quality recommends an authenticated opposite provider/runtime with its authority-tier model + `xhigh` effort; `max` is an explicit opt-in
- Shows one confirmed selection manifest; notes rebuild it, one-run edits stay ephemeral, and saves affect only `crypto_review`
- Labels cross-runtime, same-runtime fresh reviewer, and unverified provenance honestly
- Runs provider-qualified Pi, Codex CLI, or Claude Code CLI with bounded read-only source controls
- Attacks source fidelity, statement soundness, semantic closure, interfaces, gates, boundedness,
  security/data-loss risks, and roadmap coherence
- Wrapper preserves immutable review evidence; the authoring seat writes separate hash-bound triage
- Deliberately excludes canonical and snapshotted proof-engineering memory from reviewer context
- APPROVE-WITH-EDITS proceeds after accepted author edits and gates, with no second review
- REJECT creates a fresh reviewed revision; each invocation stops after three reviewer rounds
- Automatic handoff asks reviewer -> model -> effort and never auto-selects a choice
- One-run `Skip review` records `Unreviewed (user skipped)` and never starts execution

Usage: `/fvs:crypto-review "CKA from KEM" n1 --target plan`
Usage: `/fvs:crypto-review "CKA from KEM" n1 --target followup --reviewer claude --model <exact-catalog-id> --effort <supported-effort>`

Crypto plan and follow-up enter the interactive review handoff by default. To disable only that
automatic handoff, merge `"crypto_review": {"automatic": false}` into
`.formalising/fvs-config.json`. Standalone review remains available, and a trusted user may
explicitly invoke crypto execution from an unreviewed plan.

**`/fvs:crypto-execute <topic> nN`**
Run the current iteration's bounded plan under the green-build guard; a failed proof triggers a short interactive redirect early. (Executor stage — takes no `--codex`.)

Usage: `/fvs:crypto-execute "CKA from KEM" n1`

**`/fvs:crypto-eval <topic> nN [--codex] [--fix-prose]`**
Adversarially evaluate the iteration; ends in exactly one decision (ACCEPT / FOLLOWUP / HUMAN_RULING / BLOCKED).

Usage: `/fvs:crypto-eval "CKA from KEM" n1`
Usage: `/fvs:crypto-eval "CKA from KEM" n1 --codex`
Optional `--fix-prose`: one editorial-only correction in the parent seat, then normal eval of the
corrected prose in one fresh eval. This avoids the planning restart for eligible prose, without a
measured speed claim; semantic/ambiguous findings retain normal followup. An
unresolved finding or stale/incomplete correction record never counts as acceptance.

**`/fvs:crypto-followup <topic> nN [--codex]`**
Convert eval findings into the next bounded follow-up plan; HALTs for a human ruling on a modeling decision.

Usage: `/fvs:crypto-followup "CKA from KEM" n1`

### Manage (`/fvs:manage`)

Session, maintenance, and setup commands.

**`/fvs:configure`**
Configure the role-aware quality profile, exact runtime+stage overrides, compatibility agent
overrides, and FC/crypto review defaults through choice menus. Quality uses strongest+max for
authored authority artifacts, strongest+xhigh for reviews, executor+xhigh for plan
execution/proof filling, and smaller+high for scout work, but only after matching an exact
current runtime/provider catalog entry. Every command shows
one confirmable selection manifest; notes rebuild it before launch.

Usage: `/fvs:configure`

**`/fvs:update`**
Update FVS to latest version.

- Checks npm registry for newer version
- Shows changelog
- Refreshes FVS from the configured plugin marketplace

Usage: `/fvs:update`

**`/fvs:checkpoint <description>`**
Create a structured verification checkpoint commit.

- Captures current verification progress as a commit
- Records what was verified in the message

Usage: `/fvs:checkpoint "verified field_add and field_sub"`

**`/fvs:pause-work`**
Save verification context for a session handoff.

- Writes a handoff doc capturing current state
- Lets you resume later with `/fvs:resume-work`

Usage: `/fvs:pause-work` or `/fvs:pause-work "mid-proof on scalar_mul"`

**`/fvs:resume-work`**
Resume verification from saved handoff context.

- Restores context from a prior `/fvs:pause-work` handoff
- Suggests `/fvs:fc-plan` if no handoff is found

Usage: `/fvs:resume-work`

**`/fvs:reapply-patches`**
Reapply local modifications after an FVS update.

- Detects backed-up patches from `fvs-local-patches/` directory
- Merges user modifications into newly installed version
- Handles conflicts with user input
- Explains fork or project-local customization for immutable plugin installs

Usage: `/fvs:reapply-patches`

**`/fvs:kb-setup`**
Set up NotebookLM knowledge base integration.

- Creates Python venv in .formalising/.kb-venv/
- Installs notebooklm-py library and browser auth
- Interactive login to NotebookLM
- Registers knowledge base with domain tags in fvs-config.json
- Use --add to register additional KBs without recreating venv

Usage: `/fvs:kb-setup`
Usage: `/fvs:kb-setup --add`

**`/fvs:ask-baif [topic-or-target] [question | reconcile | take next | continue]`**
Orient to the current goal/state/blockers and route one evidence-backed next action. Bare calls are
advisory; explicit or already-authorized reconciliation/booking maintains existing tickets only,
with ownership rechecks and honest concurrency limits. Optional within and between batches: compare
progress against the whole goal, then finish, choose remaining ready work, or propose refinement or
another consented batch. Existing track review/proof and publication gates remain intact.

Usage: `/fvs:ask-baif where are we?`
Usage: `/fvs:ask-baif take next`

**`/fvs:loop-me-in [<description of the change> | <topic> nN] [--commit [<ref>] | --working-tree] [--roadmap <path>] [--docs <path>] [--style <path|url|document>...] [--audience "<text>"]`**
Catch up after an automated run: one self-contained HTML walkthrough of the last self-contained
chunk of work, with a quiz.

- Offered once after an interactive `/fvs:crypto-eval` ACCEPT; declining writes nothing
- Describe the change in plain words, with or without quotes; the matching work is shown for confirmation, with no directory name or iteration number required
- Bare: picks the most recently active recorded iteration newer than HEAD, regardless of verdict or evaluation availability, else uncommitted changes, else HEAD; confirms the work, roadmap, audience and style before writing
- Sections: what changed (planned vs observed), where we are on the roadmap (status quoted verbatim), how it was made with `path:line` references, and a multiple-choice quiz with collapsible cited answers
- Audience and extra documentation come from `loop_me_in` in `fvs-config.json` or flags; the reader's level is never inferred from the code
- Match a local document, web tutorial or accessible internal document with repeatable `--style` references (or `loop_me_in.style_refs`); attached or pasted style examples also work; both writing and visual style are adapted where available
- Runs inline (no extra model call); writes `.formalising/loop-me-in/<slug>/<timestamp>-<slug>.html` and never overwrites, commits or edits the roadmap
- `--final [<topic> | <description>] [--base <branch>] [--commit <range>]`: the whole work instead of a chunk, typically at the end: one tutorial at the level of the top-level theorems, every idea stated mathematically and in prose, no Lean beyond a reading table and editor links, with a trust section (axioms per theorem from a bounded check, named obligations, exclusions). Definition = the roadmap; evidence = the branch against the branch it diverged from (pull-request base, then the reflog, then `main` as the stated default), shown with the other candidates for correction; the top-level theorems are confirmed on the screen

Usage: `/fvs:loop-me-in`
Usage: `/fvs:loop-me-in the changes to key validation`
Usage: `/fvs:loop-me-in --final kem-hybrid`
Usage: `/fvs:loop-me-in the changes to key validation --style docs/example-tutorial.html`
Usage: `/fvs:loop-me-in --working-tree --style "https://example.com/tutorial"`
Usage: `/fvs:loop-me-in --working-tree --style "Engineering onboarding guide"`
Usage: `/fvs:loop-me-in ntt n3`
Usage: `/fvs:loop-me-in --commit HEAD~2..HEAD --audience "new to Aeneas"`

**`/fvs:roadmap [path/ROADMAP.md | path/] [goal prompt]`**
Turn the current conversation or a short prompt into a long-horizon verification roadmap.

- Synthesizes facts and existing decisions first; light clarification by default, adaptive deep rounds for material uncertainty or disagreement
- Confirms new/materially changed shared intent explicitly, or reuses a current owner-approved agreement without a fresh interview
- Records claims to establish, scope, external boundaries, milestones with a checkable "done when", and decisions and status logs
- Writes `.formalising/fv-plans/<topic>/ROADMAP.md` (or an explicit path) after checking it is git-excluded
- Bare invocation lists existing roadmaps; a rerun appends to the logs and never rewrites a decision
- Grants no execution, spending or publication authority

Usage: `/fvs:roadmap prove security of this protocol`
Usage: `/fvs:roadmap .formalising/fv-plans/ntt/ROADMAP.md`

**`/fvs:to-issues [path/ROADMAP.md]`**
Break a roadmap or the current conversation into independently reviewable outcomes with blockers,
named evidence and an acceptance procedure. Quiz before publishing; local files stay beneath the
roadmap directory. GitHub publication requires the full sanitized batch's consent, separately
approved label creation, explicit relationships and a retained recovery log. Other trackers stop
with guidance. Creating issues never establishes proof acceptance.

Usage: `/fvs:to-issues .formalising/fv-plans/ntt/ROADMAP.md`

**`/fvs:issues-setup`**
Choose where issues live and record it in fvs-config.json.

- Explores the git remote, `gh` authentication, the existing `issues` section and roadmap overrides (read-only)
- Offers GitHub, local markdown, or other (freeform prose); recommends GitHub only for a GitHub remote with write access
- Keeps the five default labels or maps them to existing ones
- Shows the exact `issues` section, then merges it into `.formalising/fvs-config.json`, preserving every other key
- A roadmap's own `issues:` frontmatter block replaces this default as a whole block
- Never creates GitHub labels or issues

Usage: `/fvs:issues-setup`

**`/fvs:help`**
Show this command reference.

## Files & Structure

```
.formalising/                # FVS state directory (per-project)
├── CODEMAP.md               # Function inventory, deps, verification status
├── proof-engineering/       # Indexed proof and modeling memory
│   ├── index.md             # Links + metadata; always read first
│   └── lessons/
│       ├── fc/              # Functional-correctness lessons
│       ├── crypto/          # Crypto lessons and modeling decisions
│       └── shared/          # Independently reused across tracks
├── fv-plans/                # Per-function/topic planning docs
├── auto-fv/                 # Auto-track state: state.json, externals.json, regenerate.md
└── model-external/          # Immutable source/review evidence and reversible candidates

formal-verification-skills/  # Source repository layout (the npm installer copies it into your runtime's folder)
├── agents/                  # 14 agents
│   ├── fvs-axiom-auditor.md
│   ├── fvs-crypto-executor.md
│   ├── fvs-crypto-thinker.md
│   ├── fvs-doc-syncer.md
│   ├── fvs-draft-investigator.md
│   ├── fvs-equivalence-assessor.md
│   ├── fvs-executor.md
│   ├── fvs-explainer.md
│   ├── fvs-external-modeler.md
│   ├── fvs-extract-applier.md
│   ├── fvs-extract-bisector.md
│   ├── fvs-extract-classifier.md
│   ├── fvs-lean-refactorer.md
│   └── fvs-researcher.md
├── commands/fvs/            # 41 commands: six routers and their member commands
│   ├── aeneas-extract.md
│   ├── aeneas.md  # router
│   ├── ask-baif.md
│   ├── auto-execute.md
│   ├── auto-extract.md
│   ├── auto-init.md
│   ├── auto-top-specs.md
│   ├── auto.md  # router
│   ├── checkpoint.md
│   ├── configure.md
│   ├── context.md  # router
│   ├── crypto-eval.md
│   ├── crypto-execute.md
│   ├── crypto-followup.md
│   ├── crypto-plan.md
│   ├── crypto-review.md
│   ├── fc-plan.md
│   ├── fc.md  # router
│   ├── formalise.md  # router
│   ├── help.md
│   ├── issues-setup.md
│   ├── kb-setup.md
│   ├── lean-formalise.md
│   ├── lean-refactor.md
│   ├── lean-spec-review.md
│   ├── lean-specify.md
│   ├── lean-verify.md
│   ├── loop-me-in.md
│   ├── manage.md  # router
│   ├── map-code.md
│   ├── model-external.md
│   ├── natural-language.md
│   ├── pause-work.md
│   ├── protocol-prose.md
│   ├── reapply-patches.md
│   ├── resume-work.md
│   ├── roadmap.md
│   ├── sync-aeneas-verif.md
│   ├── to-issues.md
│   ├── trust-audit.md
│   └── update.md
├── scripts/                 # 21 helper scripts
│   ├── FvsKernelAudit.lean
│   ├── fvs-auto-agreement.mjs
│   ├── fvs-auto-bundle.mjs
│   ├── fvs-auto-permissions.mjs
│   ├── fvs-auto-push.mjs
│   ├── fvs-auto.mjs
│   ├── fvs-build-check.mjs
│   ├── fvs-checker-build.mjs
│   ├── fvs-checker.mjs
│   ├── fvs-codex-think.mjs
│   ├── fvs-execution.mjs
│   ├── fvs-extract-patches.mjs
│   ├── fvs-kb-query.py
│   ├── fvs-lean-style-check.mjs
│   ├── fvs-model-external.mjs
│   ├── fvs-model-review.mjs
│   ├── fvs-probe-inventory.mjs
│   ├── fvs-probe-linux.mjs
│   ├── fvs-refactor-report.mjs
│   ├── fvs-review-grounding.mjs
│   └── fvs-spec-review.mjs
└── fv-skills/
    ├── references/          # Domain knowledge
    ├── templates/           # Spec, config, stub templates
    ├── upstream/aeneas/     # Pinned upstream documentation snapshot
    │   └── _sync-meta.json  # Mapping table for sync-aeneas-verif
    └── workflows/           # Command orchestration logic

plugins/fvs/                 # Packaged plugin, generated by scripts/build-plugin.cjs
├── .claude-plugin/plugin.json
├── .codex-plugin/plugin.json
├── skills/<name>/SKILL.md   # One skill for each of the 41 commands
├── agents/                  # The same 14 agents
├── scripts/                 # The same 21 helper scripts
└── fv-skills/               # The same references, templates, upstream docs and workflows
```

A plugin install has no `commands/fvs/` folder: each command is the skill of the same name under `skills/`.
The FVS repository ships the plugin in `plugins/fvs/` and has no repository-level marketplace catalog: the
catalogs live in `Beneficial-AI-Foundation/plugins` (`README.md` lists the install commands). The tuples that
have a recorded run are in the "Tested matrix" of `fv-skills/references/auto-setup.md`.

## Status Symbols

```
[OK]  Verified (zero sorry)
[??]  In progress (has sorry)
[--]  Unspecified (no spec)
[XX]  Error (does not compile)
```

## Verification Workflow

```
Rust → Charon → LLBC → Aeneas → Lean 4
                                  ↓
                           Types.lean (auto)
                           Funs.lean  (auto)
                                  ↓
                           Specs/*.lean (you write)
```

- Types.lean, Funs.lean are auto-generated — NEVER edit
- Specs are hand-written with FVS assistance
- Core tactics: step, unfold, simp, ring, field_simp, agrind, scalar_tac

## Getting Help

- Follow a whole project step by step: https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/docs/workflow.md
- Run `/fvs:map-code` to analyze your project
- Check `.formalising/CODEMAP.md` for verification status
- Inspect `${CLAUDE_PLUGIN_ROOT}/fv-skills/references/` for domain knowledge
</reference>
