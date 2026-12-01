import Verso
import VersoManual
import VersoBlueprint

open Verso.Genre
open Verso.Genre.Manual
open Informal

#doc (Manual) "All FVS Tracks at a Glance" =>
%%%
shortTitle := "All FVS Tracks"
file := "all-tracks"
tag := "all-tracks"
htmlSplit := .never
%%%

FVS 3.0.0 ships 41 commands across six router bundles, 14 specialist agents, and 21 helper scripts.
Pick the track that matches your verification target.

# Four verification workflows
%%%
tag := "workflows-overview"
%%%

:::table +header (align := left)
* * Track
  * Best for
  * Core command sequence
  * Reference
* * Auto track (SWVF)
  * Multi-agent Rust-to-Lean verification in git worktrees with clean-copy acceptance and draft PRs.
  * `/fvs:auto-init` -> `/fvs:auto-extract` -> `/fvs:auto-top-specs` -> `/fvs:auto-execute`
  * [Auto-Track Loop & Trust](auto-track/)
* * Functional correctness (FC)
  * Interactive verification of selected Rust functions translated by Aeneas.
  * `/fvs:aeneas-extract` -> `/fvs:lean-specify` -> `/fvs:lean-spec-review` -> `/fvs:lean-verify` -> `/fvs:lean-refactor` -> `/fvs:trust-audit`
  * [docs/workflow.md](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/docs/workflow.md#functional-correctness-fc)
* * Paper formalisation
  * Turning mathematical paper sections directly into Lean definitions, specs, and proofs.
  * `/fvs:lean-formalise` -> `/fvs:lean-verify` -> `/fvs:lean-refactor`
  * [docs/workflow.md](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/docs/workflow.md#paper-formalise-then-prove)
* * Crypto formalisation loop
  * Multi-iteration protocol and cryptography units with independent plan review and evaluation.
  * `/fvs:crypto-plan` -> `/fvs:crypto-review` -> `/fvs:crypto-execute` -> `/fvs:crypto-eval` -> `/fvs:crypto-followup`
  * [docs/workflow.md](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/docs/workflow.md#crypto-formalisation)
:::

# Command bundles
%%%
tag := "bundles"
%%%

Invoke any bundle router bare to list its members, or run `/fvs:help` for full syntax and flags.

:::table +header (align := left)
* * Bundle router
  * Member commands
* * `/fvs:auto`
  * `/fvs:auto-init`, `/fvs:auto-extract`, `/fvs:auto-top-specs`, `/fvs:auto-execute`
* * `/fvs:aeneas`
  * `/fvs:aeneas-extract`, `/fvs:model-external`, `/fvs:sync-aeneas-verif`
* * `/fvs:context`
  * `/fvs:map-code`
* * `/fvs:fc`
  * `/fvs:fc-plan`, `/fvs:natural-language`, `/fvs:lean-specify`, `/fvs:lean-spec-review`, `/fvs:lean-verify`, `/fvs:lean-refactor`, `/fvs:model-external`, `/fvs:trust-audit`
* * `/fvs:formalise`
  * `/fvs:lean-formalise`, `/fvs:lean-refactor`, `/fvs:crypto-plan`, `/fvs:crypto-review`, `/fvs:crypto-execute`, `/fvs:crypto-eval`, `/fvs:crypto-followup`, `/fvs:protocol-prose`
* * `/fvs:manage`
  * `/fvs:help`, `/fvs:configure`, `/fvs:update`, `/fvs:checkpoint`, `/fvs:pause-work`, `/fvs:resume-work`, `/fvs:reapply-patches`, `/fvs:kb-setup`, `/fvs:roadmap`, `/fvs:issues-setup`, `/fvs:to-issues`, `/fvs:ask-baif`, `/fvs:loop-me-in`
:::

# Full repository references
%%%
tag := "full-references"
%%%

* [Repository README](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/README.md): installation channels, marketplace setup, and Mermaid workflow diagrams.
* [Short SWVF guide (`docs/auto-track.md`)](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/docs/auto-track.md): single-page Markdown summary of the auto track.
* [Full CLI reference (`commands/fvs/help.md`)](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/commands/fvs/help.md): all 41 commands, 14 agents, and 21 helper scripts.
* [Auto-track setup (`auto-setup.md`)](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/fv-skills/references/auto-setup.md): exact-source installation, prerequisites, disk rules, and tested matrix.
* [Seats and ADE capabilities (`auto-seats.md`)](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/fv-skills/references/auto-seats.md): operation ownership and environment capability table.
* [Permissions and push guard (`auto-permissions.md`)](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/fv-skills/references/auto-permissions.md): Claude/Codex allowlists, `fvs-auto-push.mjs`, and unattended sandbox controls.
* [Execution and worker briefs (`auto-execution.md`)](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/fv-skills/references/auto-execution.md): worker cancellation, replacement, and brief rules.
* [PR bundles (`auto-review-bundle.md`)](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/fv-skills/references/auto-review-bundle.md): `fvs-auto-bundle.mjs rulings` and `trust` schemas and size limits.
