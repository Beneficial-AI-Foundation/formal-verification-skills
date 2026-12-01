import Verso
import VersoManual
import VersoBlueprint

open Verso.Genre
open Verso.Genre.Manual
open Informal

set_option verso.slides.warnOnImage false

#doc (Manual) "The Auto-Track Loop & Trust Boundary" =>
%%%
shortTitle := "Auto-Track Loop & Trust"
file := "auto-track"
tag := "auto-track"
htmlSplit := .never
%%%

SWVF separates autonomous work in linked git worktrees from clean-copy Lean acceptance checking and
human merge authority. Each stage writes structured state under git-excluded `.formalising/auto-fv/`
and stops at explicit owner gates.

# Lifecycle: four commands and owner draft-PR gates
%%%
tag := "lifecycle"
%%%

![SWVF auto-track lifecycle in FVS 3.0.0](assets/swvf-lifecycle.svg)

:::table +header (align := left)
* * Command
  * What it does
  * Owner gate
* * `/fvs:auto-init`
  * Checks host tools (`profile`), records target crates, observer set, and limits (`init-state`), drafts the agreement fence, and configures permissions or skipped push handoff.
  * Owner inspects the digest and runs `record-agreement`.
* * `/fvs:auto-extract`
  * Runs Charon and Aeneas in `translation-patches` mode inside a disposable copy, records extraction status and `externals.json` boundaries, and escalates Category B patches.
  * Normally committed at the start of the Specs branch (or an *optional standalone Extraction PR* / local handoff; `record-pr` records only `spec` and `proof` PRs): owner checks patches and boundaries.
* * `/fvs:auto-top-specs`
  * Authors `sorry` stubs plus `recall` statements per Rust file, runs a fresh reviewer using the chosen author/reviewer seats (up to 3 rounds; cross-provider review is a configured choice, not enforced by `record-spec`), runs stateless `--spec-only` checking, and generates the `rulings` list.
  * *Specs PR* (draft PR or local handoff; main human review): owner refines statements, rules on externals, and merges.
* * `/fvs:auto-execute`
  * Pins the owner's spec merge SHA, proves units in parallel worktrees with `#print axioms` guards, runs clean-copy acceptance, and generates the `trust` summary.
  * *Proofs PR* (draft PR or local handoff): owner checks the trust bundle and diff, then merges.
:::

Spec fixes discovered during proof work never touch frozen files on the proof branch. They go
through a separate reviewed `--spec-only` refactor PR, whose merge SHA becomes the new
`--spec-base`.

# Seats and boundaries
%%%
tag := "seats"
%%%

:::table +header (align := left)
* * Seat
  * Runs in
  * Responsibility
  * Hard boundary
* * Owner
  * Human terminal and GitHub
  * Scope, externals rulings, `record-agreement`, PR reviews and merges
  * Only seat that comments, marks ready, or merges
* * Orchestrator
  * Primary checkout session
  * Runs engine scripts, integrates commits, records state and evidence
  * Never posts GitHub comments/reviews, marks ready, or merges
* * Workers
  * Linked git worktrees
  * Authors specs, runs fresh adversarial reviews, or fills proofs
  * Never edits `.formalising/auto-fv/` or certifies acceptance
* * Build check
  * `scripts/fvs-build-check.mjs`
  * Verifies frozen paths, Lean `--wfail`, semantics, and axioms on a clean export
  * Writes version 2 receipts; holds no merge authority
:::

# Trust boundary and what acceptance establishes
%%%
tag := "trust-boundary"
%%%

![SWVF trust boundaries and verification gate](assets/swvf-trust-boundary.svg)

Enforcement splits across two distinct layers, paired with an explicit trusted computing base:

: Checker-enforced (`fvs-build-check.mjs`)

  Against the recorded spec merge commit (`--spec-base`), a version 2 `accepted (build check)`
  receipt on a fresh git export establishes four facts:

  1. _Frozen inputs._ Recalled statements stay unchanged up to comments and whitespace. Manifests
     (`lakefile.toml`, `lake-manifest.json`, `lean-toolchain`) stay byte-exact, in-repo Lake `path`
     packages keep the exact Git tree, and frozen Lean paths (`Specs/Defs/`, `formal/trusted/`,
     extraction folders) allow only comments, docstrings, axiom guards, or a newly bound `Trusted`
     axiom.
  2. _Clean Lake build (`--wfail`)._ Lake confirms every spec, proof, and extraction file compiled
     from that exact source (`lake build --no-build`). Text guards reject `debug.skipKernelTC`,
     `addDeclWithoutChecking`, and new `native_decide` or `bv_decide` axioms.
  3. _Semantic identity._ Separate clean builds of spec base and head compare elaborated theorem
     types and reachable project definitions, instances, and abbreviations.
  4. _Axiom and stitch accounting._ Axioms are read directly from Lean (`propext`,
     `Classical.choice`, and `Quot.sound` pass). Any new proposition-valued `Trusted` axiom must
     bind uniquely to one accepted `externals.json` record and its frozen parameterless `Prop`
     definition. Multi-crate stitched files must match recorded digests and allowlists.

: Policy-enforced (outside the agent)

  Seat rules forbid agent comments, reviews, marking ready, and merging. In unattended or
  skip-permissions sandboxes, enforce this outside the agent with credential-free local branch
  handoff (or a fork-only token), a `gh` posting guard, and branch protection covering
  administrators (see
  [auto-permissions.md](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/fv-skills/references/auto-permissions.md#unattended-runs-in-a-sandbox)).

: Trusted computing base

  Charon, Aeneas, Rust nightly, the Lean 4 kernel, Lake, and prebuilt dependencies; correspondence
  between external laws or Category B patches and compiled Rust binaries; and build-time code
  (`run_cmd`, elaborators, build scripts) run without an OS sandbox or external `lean4checker`
  replay.

Inspect run state at any point from the primary checkout:

```
node <FVS_SCRIPTS>/fvs-auto.mjs read-state --project-root .
```
