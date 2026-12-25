# SWVF: the FVS 3.0.0 auto track

SWVF is the automatic Rust-to-Lean verification track of Formal Verification Skills (FVS) 3.0.0.
It takes the Rust crates you select through Charon and Aeneas extraction, adversarial Lean 4
specification review, parallel proof work, and a clean-copy build check. Results arrive as draft
pull requests (or local branch handoffs in a credential-free sandbox)—a Specs PR and a Proofs PR,
with an optional standalone Extraction PR—and only you comment on GitHub, mark a pull request ready,
or merge.

SWVF works in any multi-agent IDE or agent development environment (ADE) that runs workers in linked
git worktrees and lets an orchestrator message and stop them. Orca, Agent Orchestrator, Herdr, and
T3-code are optional examples; FVS installs and checks for none of them. Commands below use Claude
Code notation; see the [README](../README.md#getting-started) for Codex, Antigravity, Pi, and
OpenCode spellings.

## Quick start

1. **Install prerequisites on the machine or sandbox where agents run.** Install Rust (`rustup`,
   matching `charon toolchain-version`), Lean (`elan`), the full Charon and Aeneas release archive,
   and your chosen multi-agent ADE. Install FVS 3.0.0 globally so every worktree shares one copy:

   ```bash
   npx fv-skills-baif@3.0.0 --claude --global   # or --codex, --antigravity, --opencode
   # Pi (pin the Pi package version explicitly):
   pi install npm:fv-skills-baif@3.0.0          # or: npx fv-skills-baif@3.0.0 --pi --pi-version 3.0.0 --global
   ```

   For Rust-only repositories, commit the minimal Lean starter from
   [auto-setup.md](../fv-skills/references/auto-setup.md#a-minimal-lean-project-for-a-rust-only-repository)
   first. Put `FVS_EVIDENCE_DIR` and `FVS_WORKDIR` on a volume with room for extraction and
   build-check copies, and give each worktree its own writable `.lake/packages` copy (never shared
   or hard-linked).

2. **Optional: isolate the run in a credential-free sandbox.** Install Docker `sbx` and point your
   coding agent at the optional [sandbox setup skill](examples/sandbox-setup-skill/SKILL.md)
   (using Orca as a concrete example). It puts an isolated clone under `.sbx/`, mounts your host
   `.git` read-only, keeps GitHub tokens out of the sandbox, and stops at human approval gates.

3. **Start the orchestrator with a `/goal` prompt.** Open the primary checkout inside your ADE or
   sandbox and copy a prompt from [goal-prompt-template.md](examples/goal-prompt-template.md).
   Always state that pausing once at an owner gate counts as done for the turn, so the loop stops
   cleanly instead of repeating itself.

4. **Review and merge at the owner draft-PR gates.** Inspect extraction patches (in an optional
   standalone Extraction PR or in the opening commit of the Specs PR), refine and merge the
   top-level Specs PR, then check the generated trust bundle before merging the Proofs PR.

## Four commands and owner draft-PR gates

![SWVF auto-track lifecycle in FVS 3.0.0](assets/swvf-lifecycle.svg)

| Command | What it does | Draft PR / owner gate |
|---|---|---|
| `/fvs:auto-init` | Checks tools (`profile`), records target crates, observer set, and limits (`init-state`), drafts the agreement fence, and configures permissions or skipped push handoff. | Owner inspects the digest and runs `record-agreement`. |
| `/fvs:auto-extract` | Runs Charon and Aeneas in `translation-patches` mode inside a disposable copy, records extraction status and `externals.json` boundaries, and audits every patch (Category B patches wait for the owner, or for the council the owner delegated them to). | Normally committed as the opening commit of the Specs branch (or an **optional standalone Extraction PR** / local handoff, recorded with `record-pr --kind extract`): owner checks patches and boundaries. |
| `/fvs:auto-top-specs` | Authors `sorry` stubs plus `recall` statements per Rust file, runs a fresh reviewer using the chosen author/reviewer seats (up to 3 rounds; cross-provider review is a configured choice, not enforced by `record-spec`), runs stateless `--spec-only` checking, and generates the `rulings` list. | **Specs PR** (draft PR or local handoff; main human review): owner refines statements, rules on externals, and merges. |
| `/fvs:auto-execute` | Pins the owner's spec merge SHA, proves units in parallel worktrees with `#print axioms` guards, runs clean-copy acceptance, and generates the `<= 45 KB` `trust` summary. | **Proofs PR** (draft PR or local handoff): owner audits the trust bundle and diff, then merges. |

Spec fixes found during proof work never edit frozen files on the proof branch. They go through a
separate reviewed `--spec-only` refactor PR, whose merge SHA becomes the new `--spec-base`.

`/fvs:auto-init` also asks for the spec reviewer (built-in, or your installed review skill), an optional
council skill, an optional fallback reviewer and the run mode. The default run mode stops after each
PR. The two opt-in modes are a 2-part snapshot (extraction and specs stacked, then a pause) and 3 stacked PRs
with one gate at the end. In the stacked mode a build check against the unmerged specs is only
preliminary, and the proofs are checked again after the spec merge.

| Seat | Runs in | Owns | Boundary |
|---|---|---|---|
| Owner | Human terminal and GitHub | Scope, externals rulings, `record-agreement`, PR reviews and merges | Only seat that comments, marks ready, or merges |
| Orchestrator | Primary checkout session | Engine scripts, branch integration, state and evidence records | Never comments, marks ready, or merges |
| Workers | Linked git worktrees | Spec authoring, fresh adversarial review, or proof filling | Never edits `.formalising/auto-fv/` or certifies acceptance |
| Build check | `scripts/fvs-build-check.mjs` | Clean-copy frozen-path, `--wfail`, semantic, and axiom verification | Writes version 2 receipts; holds no merge authority |

## Trust boundary and what acceptance establishes

![SWVF trust boundaries and verification gate](assets/swvf-trust-boundary.svg)

Enforcement splits across two layers, with an explicit trusted computing base:

- **Checker-enforced (`fvs-build-check.mjs`).** Against the recorded spec merge commit
  (`--spec-base`), a version 2 `accepted (build check)` receipt on a fresh git export establishes
  four properties:
  1. *Frozen inputs:* Recalled statements stay unchanged up to comments and whitespace. Manifests
     (`lakefile.toml`, `lake-manifest.json`, `lean-toolchain`) stay byte-exact, in-repo Lake `path`
     packages keep the exact Git tree, and frozen Lean paths (`Specs/Defs/`, `formal/trusted/`,
     extraction folders) allow only comments, docstrings, axiom guards, or a newly bound `Trusted`
     axiom.
  2. *Clean Lake build (`--wfail`):* Lake confirms every spec, proof, and extraction file compiled
     from that exact source (`lake build --no-build`). Text guards reject `debug.skipKernelTC`,
     `addDeclWithoutChecking`, and new `native_decide` or `bv_decide` axioms.
  3. *Semantic identity:* Separate clean builds of spec base and head compare elaborated theorem
     types and reachable project definitions, instances, and abbreviations.
  4. *Axiom and stitch accounting:* Axioms are read from Lean itself (`propext`, `Classical.choice`,
     and `Quot.sound` pass). Any new proposition-valued `Trusted` axiom must bind uniquely to one
     accepted `externals.json` record and its frozen parameterless `Prop` definition. Multi-crate
     stitched files must match recorded digests and allowlists.
- **Policy-enforced (outside the agent).** Seat rules forbid agent comments, reviews, and merges.
  For unattended or skip-permissions runs, enforce this externally with credential-free local
  branch handoff (or a fork-only token), a `gh` posting guard, and branch protection covering
  administrators ([auto-permissions.md](../fv-skills/references/auto-permissions.md#unattended-runs-in-a-sandbox)).
- **Trusted computing base.** Charon, Aeneas, Rust nightly, the Lean 4 kernel, Lake, and prebuilt
  dependencies; correspondence between external laws or Category B patches and compiled Rust
  binaries; and build-time code (`run_cmd`, elaborators, build scripts) run without an OS sandbox or
  external `lean4checker` replay.

## Optional starter examples and full references

The templates under `docs/examples/` are optional examples; FVS core is ADE-agnostic and requires
none of them:

- [Sandbox setup skill](examples/sandbox-setup-skill/SKILL.md) ([overview](examples/sandbox-setup-skill/README.md)):
  agent-driven setup for a credential-free Docker `sbx` sandbox with Orca and host-side draft-PR handoff.
- [Goal prompt templates](examples/goal-prompt-template.md): copy-paste `/goal` prompts for
  end-to-end, snapshot and stacked runs, proof filling, restacking and spec hardening in Claude Code,
  Codex, and Antigravity.
- [Council skill](examples/council-skill/SKILL.md): three-provider read-only
  tactical and review aid adapted from `tstack-council`, keeping all owner trust boundaries closed.

Optional plain Beads memory (`bd`, one primary store, read-only for workers, never a task queue)
can hold cross-session notes. Run records live in git-excluded `.formalising/auto-fv/` (`state.json`,
`ROADMAP.md`, `externals.json`, `specs.json`, `overrides.json`, `permissions.json`, `regenerate.md`,
and `build-check/<SHA>.json`). Inspect state any time with `fvs-auto.mjs read-state --project-root .`.

Full references:
[setup](../fv-skills/references/auto-setup.md) ·
[seats](../fv-skills/references/auto-seats.md) ·
[permissions](../fv-skills/references/auto-permissions.md) ·
[execution](../fv-skills/references/auto-execution.md) ·
[PR bundles](../fv-skills/references/auto-review-bundle.md) ·
[extraction safety](../fv-skills/references/extraction-safety-model.md) ·
[patch migration](../fv-skills/references/extraction-patch-migration.md) ·
workflows ([init](../fv-skills/workflows/auto-init.md), [extract](../fv-skills/workflows/auto-extract.md), [top-specs](../fv-skills/workflows/auto-top-specs.md), [execute](../fv-skills/workflows/auto-execute.md))
