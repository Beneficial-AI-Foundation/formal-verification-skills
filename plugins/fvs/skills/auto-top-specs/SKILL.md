---
name: auto-top-specs
description: Write and adversarially review Lean statements for every public API item in the agreed scope, then open a draft spec pull request
argument-hint: ""
allowed-tools:
  - Read
  - Write
  - Bash
  - Skill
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
- This skill is invoked by mentioning `$fvs:auto-top-specs`.
- Treat all user text after `$fvs:auto-top-specs` as `{{FVS_ARGS}}`.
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
For the orchestrator session: after extraction, list every public API item in the agreed scope. Per Rust
file, an author writes the statements and a fresh adversarial reviewer checks them (at most three
rounds). Statements go in `formal/specs/Specs/Defs` (definitions) and `formal/specs/Specs`, one file per Rust file, each
restated with `recall` and a guarded `#print axioms` list; hand-written axioms go in `formal/trusted`.
Open the spec pull request as a draft on the project's own repository, then stop for the owner.
The goal and the pipeline are fixed; how the agents get there is theirs to decide.
</objective>

<execution_context>
@${CLAUDE_PLUGIN_ROOT}/fv-skills/workflows/auto-top-specs.md
@${CLAUDE_PLUGIN_ROOT}/fv-skills/references/ui-brand.md
</execution_context>

<process>
Follow the auto-top-specs workflow. Finish with its report block, which always carries the
`State:`, `Next action:` and `Pending decision:` lines.

Before the first review round, list every public API case of each item, overflow cases included,
and keep exact and conditional claims as separate, labelled statements. Put in the spec pull request
body the list of exact claims that need a model or an accepted assumption, in plain words with the
owner's choices, so the owner can rule at the merge.

When the recorded state has the optional API coverage probe enabled, run `fvs-probe-inventory.mjs run` and
`coverage` beside `list-items` to find public functions that the extraction missed. Then regenerate the table at
the head commit of the draft pull request, and put that API Coverage table in its body. `trusted` there means
opaque/assumed, not proved. Pass `--unverified` only when the record allows it. When the probe is skipped or
refused, go on from `translation.json` and print `API coverage probe: skipped (<reason>)` in the body,
as `fvs-probe-inventory.mjs skip-line` writes it: never paste a reason or a log line yourself.

Follow the recorded `Spec style guide:` convention, or discover the guide with
`fvs-lean-style-check.mjs discover`. Without one, write one `@[step]` theorem `<function>_spec` per Rust function,
`fun_name a b ⦃ (result : ResultType) => post ⦄`, with an exhaustive `match` for error types, and untagged
equations only for panic or failure paths. Write external contracts in `Specs/Defs` as triples, and let each proof
file import the proof files of its callees, bottom-up. Point authors to the pinned Aeneas skills in
`.lake/packages/aeneas/.claude/skills/`, then `.lake/packages/aeneas/documentation/skills/`, then
`${CLAUDE_PLUGIN_ROOT}/fv-skills/upstream/aeneas/`; FVS policy wins on a conflict.

Give every author and reviewer the four rules: no postcondition that restates the body or closes by `rfl` on it;
no pure bind-propagation failure lemma unless the Rust code catches or transforms the failure; no circular
hypothesis and no undisclosed opaque passthrough (label it `opaque-passthrough` and name the opaque callee, the
assumed contract and the proved logic); and a vacuous hypothesis set counts as false. The witness of a partial
contract must prove both an inhabited input domain (`∃ args, Pre args`) and that the function returns `ok` on every
input that the specs rely on (`∀ args, Pre args → ∃ r, f args = ok r`), not only one returning call; reject one that
`fun ... => fail .panic` satisfies. Put the plain-language client consequences in the pull request body.

When a review finds something in statements that have an approved base commit, run the workflow's bounded review-fix
loop. Start from a verified finding ledger. Edit only declarations that an active finding with an owner or council ruling
names, and pass the declaration freeze gate (`fvs-build-check.mjs --spec-only --freeze-base SHA --findings-ledger FILE`).
Then have a fresh reviewer read the delta blind, and a verifier on a different model provider check the findings. Without a
second provider, ask the host for the seat or stop for the owner; never fall back to the same provider. At the round cap,
keep each unresolved statement with `sorry` (a definition as it is) and one marker `open: F-<n>` in its docstring, list the
open findings in the pull request body with `rulings --findings-ledger`, and stop. Questions of intent go to the owner. The
freeze gate and one final independent host review pass before any pull request update.

Agents may open draft pull requests and edit a pull request body. They never post comments or reviews
on GitHub, never mark a pull request ready and never merge: only the owner comments, marks ready and
merges.
</process>

<success_criteria>
- [ ] Reports the recorded state read through `fvs-auto.mjs read-state`, or why it cannot.
- [ ] Every public API item in the agreed scope is listed; nothing leaves the scope silently.
- [ ] Every public API case, overflow included, was listed before the first review round; exact and conditional claims are separate, labelled statements.
- [ ] Each Rust file's statements were written by an author and checked by a fresh adversarial reviewer, in at most three rounds.
- [ ] Statements follow the recorded spec style guide or the built-in `@[step]` default, and `fvs-lean-style-check.mjs check` passes on each generated file.
- [ ] No statement restates the body, only propagates a bind failure, hides an opaque passthrough or rests on a vacuous hypothesis set; every partial contract has a returning witness.
- [ ] Each important public case has a client consequence that follows from the statement alone, listed in the pull request body.
- [ ] The spec pull request body lists each exact claim that needs a model or an accepted assumption, with the owner's choices.
- [ ] The spec pull request body has the API Coverage table with its notes, made at the head commit of that pull request, or the line `API coverage probe: skipped (<reason>)`; neither one blocks the stage.
- [ ] Fixes to approved statements pass the declaration freeze gate; at the round cap each open finding has its `open: F-<n>` marker and its line in the pull request body.
- [ ] The spec pull request is a draft on the project's own repository, and the agents stop for the owner.
- [ ] Nothing is posted as a GitHub comment or review.
</success_criteria>
