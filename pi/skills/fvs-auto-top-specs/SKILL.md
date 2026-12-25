---
name: fvs-auto-top-specs
description: Write and adversarially review Lean statements for every public API item in the agreed scope, then open a draft spec pull request
---

<pi_package_runtime>
- This skill lives under `pi/skills/<name>/SKILL.md`; the FVS package root is `../../..` relative to its directory.
- Resolve every bundled relative path against the skill directory and pass absolute paths to tool calls and shell commands.
- Agent role instructions live under `../../../agents/`. When a workflow requests Task/subagent dispatch, use an available Pi subagent facility with the matching role instructions. If none is installed, perform the role inline and state that fresh-context separation was unavailable. Exception: a review workflow that requires a fresh reviewer must remain pending or offer its documented fallback; never perform that review inline.
- Use Pi's structured question tool when available; otherwise ask the same question in plain text.
- Never write state into the managed package. Project state belongs under the user's current project (normally `.formalising/`).
</pi_package_runtime>

<objective>
For the orchestrator session: after extraction, list every public API item in the agreed scope. Per Rust
file, an author writes the statements and a fresh adversarial reviewer checks them (at most three
rounds). Statements go in `formal/specs/Specs/Defs` (definitions) and `formal/specs/Specs`, one file per Rust file, each
restated with `recall` and a guarded `#print axioms` list; hand-written axioms go in `formal/trusted`.
Open the spec pull request as a draft on the project's own repository, then stop for the owner.
Only in the opt-in `stacked` run mode, go on to preliminary proofs instead.
The goal and the pipeline are fixed; how the agents get there is theirs to decide.
</objective>

<execution_context>
@../../../fv-skills/workflows/auto-top-specs.md
@../../../fv-skills/references/ui-brand.md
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
`../../../fv-skills/upstream/aeneas/`; FVS policy wins on a conflict.

Give every author and reviewer the four rules: no postcondition that restates the body or closes by `rfl` on it;
no pure bind-propagation failure lemma unless the Rust code catches or transforms the failure; no circular
hypothesis and no undisclosed opaque passthrough (label it `opaque-passthrough` and name the opaque callee, the
assumed contract and the proved logic); and a vacuous hypothesis set counts as false. The witness of a partial
contract must prove both an inhabited input domain (`∃ args, Pre args`) and that the function returns `ok` on every
input that the specs rely on (`∀ args, Pre args → ∃ r, f args = ok r`), not only one returning call; reject one that
`fun ... => fail .panic` satisfies. Put the plain-language client consequences in the pull request body.

Before the pull request opens, run "The spec review-fix loop" on the whole change with the reviewer chosen at
`/fvs:auto-init`: the FVS built-in reviewer, or the saved non-interactive commands of a custom review skill. Only a
defect that the pull request adds or makes worse blocks. At most five fix rounds, unless the owner set another
number. At the limit keep the intended statement with `sorry`, mark it `open: F-<n>`, and list it in the body.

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
- [ ] The final fresh review covers the exact head of the spec pull request; every open finding and parked question is listed in its body, and no statement was weakened or dropped to end the loop.
- [ ] The spec pull request is a draft on the project's own repository, and the agents stop for the owner; with the `stacked` run mode they go on to preliminary proofs instead, and the phase stays `specs` until the real merge is recorded.
- [ ] Nothing is posted as a GitHub comment or review.
</success_criteria>
