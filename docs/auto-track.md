# SWVF: the FVS 3.0.0 auto track

SWVF is the automatic Rust-to-Lean verification track of Formal Verification Skills (FVS) 3.0.0.
It takes the Rust crates you select at setup through Charon and Aeneas extraction, reviewed Lean 4
specifications, parallel proof work, and a clean-copy build check, handing back results as draft
pull requests. Commands below use Claude Code notation; see the
[README](../README.md#getting-started) for your runtime's spelling.

## Environment, seats, and three draft-PR gates

SWVF works in any multi-agent IDE or agent development environment (ADE) that lets an orchestrator
start workers in linked git worktrees from a chosen base branch, message or replace them, read
reports and worktree paths, stop workers and child processes with confirmation, and set the base
ref for new worktrees. Orca, Agent Orchestrator, Herdr, and T3-code are optional examples; FVS
installs and checks for none of them.

![SWVF auto-track lifecycle in FVS 3.0.0](assets/swvf-lifecycle.svg)

| Role | Runs in | Responsibility | Boundary |
|---|---|---|---|
| Owner | Human terminal & GitHub | Scope, observer set, externals rulings, `record-agreement`, PR reviews & merges | Only seat that comments on GitHub, marks ready, or merges |
| Orchestrator | Primary checkout session | Runs engine scripts, integrates commits, records state & evidence | Never posts GitHub comments/reviews, marks ready, or merges |
| Workers | Linked git worktrees | Authors specs, runs fresh adversarial reviews, or proves assigned units | Never edits `.formalising/auto-fv/` or certifies acceptance |
| Build check | `scripts/fvs-build-check.mjs` | Checks frozen paths, Lean `--wfail`, semantics, and axioms on a clean export | Writes version 2 receipts; holds no merge authority |

Three draft-PR review checkpoints keep human effort focused where it matters ([auto-seats.md](../fv-skills/references/auto-seats.md)):

1. **Extraction PR** (standalone extraction PR, or the opening commit reviewed before
   specs). Check translation patches and extraction boundaries.
2. **Specs PR (top-level specifications).** Review and refine the Lean statements with fresh
   cross-provider AI review passes, prune scope, and rule on open external assumptions. Most human
   effort goes here.
3. **Proofs PR.** Once specs are right, workers fill `sorry`s in parallel. You audit the
   trust bundle and confirm top-level specs stayed unchanged, which `fvs-build-check.mjs` enforces.

## Trust boundaries and what acceptance proves

![SWVF trust boundaries and verification gate](assets/swvf-trust-boundary.svg)

Enforcement splits into two layers:

- **Checker-enforced (`fvs-build-check.mjs`).** Against the recorded spec merge commit
  (`--spec-base`), a version 2 `accepted (build check)` receipt establishes on a fresh git export:
  1. *Frozen inputs:* Recalled statements stay textually unchanged up to whitespace and comments.
     Non-Lean manifests and pins (`lakefile.toml`, `lake-manifest.json`, `lean-toolchain`) stay
     byte-exact; in-repo Lake `path` packages must keep the exact same Git tree (comments included).
     Frozen Lean paths (`Specs/Defs/`, `formal/trusted/`, extraction folders) allow only comments,
     docstrings, axiom guards, or a newly bound `Trusted` axiom.
  2. *Full Lean build (`--wfail`):* Every spec, proof, and extraction file is confirmed compiled by
     Lake from that exact source file (`lake build --no-build`). Text guards reject
     `debug.skipKernelTC`, `addDeclWithoutChecking`, and new `native_decide` or `bv_decide` axioms.
  3. *Semantic identity:* A Lean program builds both spec base and head in separate clean copies and
     compares elaborated theorem types and reachable project definitions, instances, and
     abbreviations. Prebuilt dependencies remain trusted.
  4. *Lean-level axiom accounting:* Axioms are read from Lean itself (standard `propext`,
     `Classical.choice`, `Quot.sound` pass). Any new proposition-valued `Trusted` axiom must cite
     one accepted `externals.json` record in backticks; its elaborated type must literally be the
     single parameterless `Prop` definition in a frozen module (`Specs.Defs` recommended; a
     qualifying frozen extraction module also counts) citing that record with unchanged closure, and
     only one `Trusted` axiom may cite a bound record. Multiple unchanged merged `Trusted` axioms
     may share one accepted record only under the no-frozen-`Prop` exception.
  5. *Multi-crate stitching and allowlists:* Stitched files match recorded digests and alias checks.
     A selected crate may rely on another target's genuinely opaque item with an accepted record,
     never a stand-in for a translated provider function or its stale copy.
- **Policy-enforced (seat rules, credentials, repository controls).** Agents do not comment, review,
  mark ready, or merge into the configured target branch. For unattended or skip-permissions runs,
  enforce this outside the agent via credential-free local branch handoff or a fork-only token, a
  `gh` posting guard, and branch protection covering administrators
  ([auto-permissions.md](../fv-skills/references/auto-permissions.md#unattended-runs-in-a-sandbox)).

**Trusted computing base:** Charon, Aeneas, Rust nightly, Lean 4's kernel, Lake, and prebuilt
dependencies; correspondence between external laws or Category B patches and compiled Rust binaries;
and commit code executed during builds (`run_cmd`, elaborators, build scripts) without an OS sandbox
or external `lean4checker` replay (planned after 3.0.0).

## Setup, prerequisites, and disk rules

Install FVS 3.0.0 globally where agents run so every worktree shares one version:
`npx fv-skills-baif@3.0.0 --claude --global` (or `--codex`, `--antigravity`, `--opencode`),
`pi install npm:fv-skills-baif@3.0.0`, BAIF catalog `fvs@beneficial-ai-foundation` (note: plugin
installs root scripts inside the plugin folder rather than `~/.claude/scripts`), or an exact Git
snapshot verified by full SHA ([auto-setup.md](../fv-skills/references/auto-setup.md#exact-source-installation)).

Install Rust (`rustup`, matching `charon toolchain-version`), Lean (`elan`), and the full
Aeneas/Charon release archive yourself; FVS detects them without installing anything. Optional
`lean-lsp-mcp` (`mcpServers.lean-lsp`) and `probe-aeneas` are not required. Native Linux `aarch64`
uses a download-free profile checking pinned `lake` first and reports stage status as `ready`
(working `lake --version`), `ready, not confirmed` (JSON `ready-unchecked`, check skipped), or
`no route here` (JSON `no-route`, missing or failing Lean).

For Rust-only repos, commit the single-library Lean starter from
[auto-setup.md](../fv-skills/references/auto-setup.md#a-minimal-lean-project-for-a-rust-only-repository)
before `/fvs:auto-init`. If you split `Extraction` into its own `lean_lib`, include it in
`defaultTargets` (or build it explicitly and confirm compilation) so bare `lake build` compiles
generated modules before specs exist.

Set `FVS_EVIDENCE_DIR` (extraction copies) and `FVS_WORKDIR` / `--workdir` (build-check clean
copies) on a large volume apart from the checkout, `.lake/packages`, and
`.formalising/auto-fv/build-check/`. Before a full package copy, `fvs-build-check.mjs` checks
`packages * copies + 2 GiB` free space (one copy for `--spec-only`, two with `--spec-base`); if
free space cannot be read, copying proceeds and fails if space runs out, and Linux `FICLONE` skips
the initial check only when a test clone succeeds and re-checks before a full-copy fallback. Give
each worktree its own writable `.lake/packages` via CoW clone (`cp -cR` on macOS,
`cp -R --reflink=always` on Linux) or `cp -R`, never shared or hard-linked.

## The four commands

Run every command from the orchestrator session. Use `node <FVS scripts>/fvs-auto.mjs read-state --project-root .`
for full state (including `extraction.status`), or `--brief` for a compact summary.

### `/fvs:auto-init`

Checks host readiness (`profile`), records scope and limits (`init-state`), drafts the
`fvs-auto-agreement` fence under `## Decisions` in `.formalising/auto-fv/ROADMAP.md`, and sets
permissions and push handling ([auto-init.md](../fv-skills/workflows/auto-init.md)).

- Define the **observer set** once and, in multi-crate workspaces, select targets vs non-targets
  (`crates`, optional `trim-workspace`).
- The owner inspects the drafted agreement digest and runs `record-agreement` in their terminal. A
  missing agreement is a warning that can coexist with phase `done`, while outstanding non-target
  decisions block a multi-crate run.
- In credential-free sandboxes, skip `write-destination` and record `"pushDestination": "skipped"`
  in `permissions.json` (persists across resumes; reversible via `write-destination` and `"wanted"`).

### `/fvs:auto-extract`

Runs `/fvs:aeneas-extract` in `translation-patches` mode inside a disposable copy under
`FVS_EVIDENCE_DIR` ([auto-extract.md](../fv-skills/workflows/auto-extract.md)). While the shared
extractor still supports legacy `src-modifications.diff` ledgers, SWVF stops with `legacy-mode`
until migrated explicitly ([extraction-patch-migration.md](../fv-skills/references/extraction-patch-migration.md)).

- `verify-restore` confirms touched sources and the starting `Cargo.lock` match pre-extraction
  state. In 3.0.0, virtual `/cargo` paths map onto `CARGO_HOME`, missing stdlib crates check
  toolchain `Cargo.lock`, `CARGO_BUILD_JOBS` takes an optional integer `1..999` (omitted from
  recorded invocation), and `--no-code-duplication` / `-filter-trait-methods` pass through.
- Mechanical fixes (`A-mechanical`) and leaf opacity (`A-opacity`) proceed automatically; semantic
  patches or opacity inside required coverage escalate to **Category B** for independent review and
  owner ratification ([extraction-safety-model.md](../fv-skills/references/extraction-safety-model.md)).
- Multi-crate workspaces use one provider-first `crates` spec with `stitch` entries for target calls.
- Pass real `OUT`, `BUILD_STATUS` (`255` if no build ran), and `ORACLE` (`complete`, `refused`, or
  `unknown`) from the last cycle to `record-extraction`, then inspect full `read-state`. Later
  commits pass when extraction inputs and Cargo/toolchain files match the selected revision.
- Record all boundaries via `record-externals`. `--include` transparency alone does not retire a
  record: record the new extraction, then submit the owner's decision and appended evidence via
  `record-externals`. The recorded source symbol must be absent across the whole inventory; if it
  reappears later, the engine reopens the record, and any built statement reaching a `retired`
  record stays blocking/unresolved for owner review.

### `/fvs:auto-top-specs`

Writes and adversarially reviews Lean statements for public API items, validates the spec commit,
and stops at the owner spec merge gate ([auto-top-specs.md](../fv-skills/workflows/auto-top-specs.md)).

- List candidates with `list-items` (`--crate NAME` in multi-crate runs), verify Rust visibility,
  and write case lists before authoring.
- Declare each statement in a `sorry` proof stub and restate it with `recall` in its spec file
  (case-exact paths). Author per Rust file and review with a fresh cross-provider reviewer (max 3
  rounds) using the mandatory per-theorem path audit. Multi-file spec supersession is re-evaluated
  each time (covering zero-item missing rows), while an owner's prune persists only while absent.
- Run stateless `fvs-build-check.mjs --commit <SHA> --spec-only` on the final committed spec head
  (fails every warning/error except `declaration uses 'sorry'` on a recalled theorem).
- Generate the ruling list with `fvs-auto-bundle.mjs rulings`, open or hand off the Specs PR, record
  it with `record-pr --kind spec`, and wait for owner merge.

### `/fvs:auto-execute`

Records the owner's exact spec merge SHA, runs parallel proof workers, checks acceptance in a clean
copy, and prepares the Proofs PR ([auto-execute.md](../fv-skills/workflows/auto-execute.md)).

- Record `--kind spec --merged --merge-commit <SPEC_MERGE>`, prove merged statements in disjoint
  chunks, and add `#guard_msgs in #print axioms <name>` after each `recall`. Never edit frozen files
  on the proof branch: handle any spec fix via a separate `--spec-only` refactor PR, record its
  review rounds and PR (`record-spec`, `record-pr --kind spec`), fetch and record the owner's merge
  SHA (`record-pr --kind spec --merged --merge-commit`), integrate it, and recheck against that
  recorded `--spec-base` (an unrecorded `--spec-base` produces only a preliminary receipt).
- Run `fvs-build-check.mjs --commit <SHA> --spec-base <SPEC_MERGE>` (multi-crate runs first run
  `allowed-axioms` and pass `--allow-axioms .formalising/auto-fv/allowed-axioms.json`).
- Generate the trust summary with `fvs-auto-bundle.mjs trust` and paste it unchanged. Default
  `rulings` and `trust` Markdown stay within 45,000 bytes; if mandatory rows alone exceed 45,000
  bytes, the command fails closed (`bundle-too-large`). Use `--full` for complete stdout, or
  `--full-out FILE` to write a new file (refuses overwrite; watch for an incomplete stdout notice
  instead of blindly pasting redirected stdout). Shortened axiom matching strips at most 3 literal
  leading segments, keeping a literal first segment and at least two literal segments (exact matches
  beat globs at equal depth).
- Record the Proofs PR with `record-pr --kind proof`. Before final merge, confirm the current
  receipt, per-crate acceptance where applicable, and equality of accepted, recorded, and published
  heads; after merge, fetch the owner's merge commit into the checkout first, then record it with
  `record-pr --kind proof --merged --merge-commit`.

## Optional extensions, runtime files, and references

Optional additions: isolated sandboxes, plain Beads memory (`bd`, one primary store, read-only for
workers, never a task queue), and documentation-only multi-model councils (`tstack-council`: 2-of-3
across 3 distinct model families, zero abstentions, owner boundaries stay closed). In `/goal` loops,
state that reaching an owner gate once counts as done.

Git-excluded state (`.git/info/exclude`):
- **Project config & shared git metadata:** `.formalising/fvs-config.json`, `<common-git-dir>/fvs-auto-push.json` (unless skipped).
- **Run records (`.formalising/auto-fv/`):** `state.json` (profile, choices, extraction, agreements),
  `ROADMAP.md` (`fvs-auto-agreement`), `externals.json`, `specs.json` (reviews, hashes, PR heads,
  merges), `overrides.json` (append-only overrides), `permissions.json` (`pushDestination`),
  `regenerate.md`, and `build-check/<SHA>.json` (version 2 receipts).

References: [setup](../fv-skills/references/auto-setup.md) · [seats](../fv-skills/references/auto-seats.md) ·
[permissions](../fv-skills/references/auto-permissions.md) · [execution](../fv-skills/references/auto-execution.md) ·
[PR bundles](../fv-skills/references/auto-review-bundle.md) · [extraction safety](../fv-skills/references/extraction-safety-model.md) ·
[patch migration](../fv-skills/references/extraction-patch-migration.md)
