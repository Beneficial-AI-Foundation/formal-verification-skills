import Verso
import VersoManual
import VersoBlueprint

open Verso.Genre
open Verso.Genre.Manual
open Informal

set_option verso.slides.warnOnImage false

#doc (Manual) "Functional Correctness (FC) Track" =>
%%%
shortTitle := "Functional Correctness (FC)"
file := "fc-track"
tag := "fc-track"
htmlSplit := .never
%%%

The functional-correctness (FC) track verifies selected Rust functions translated to Lean 4 by
Charon and Aeneas. Unlike the multi-agent SWVF auto track, FC runs interactively in one working
tree: you pick the target, confirm the fresh statement reviewer, decide when proof work starts, and
approve every commit.

# Interactive Rust-to-Lean workflow
%%%
tag := "fc-workflow"
%%%

![Functional correctness (FC) workflow in FVS 3.0.0](assets/fc-workflow.svg)

```
/fvs:aeneas-extract <crate>         # skip if Types.lean and Funs.lean already exist
/fvs:model-external <stub>          # only when an external Rust stub blocks you
/fvs:map-code                       # optional: probe-aeneas dependency graph
/fvs:fc-plan                        # optional: target recommendations
/fvs:natural-language <function>    # optional: plain-English pre/postconditions
/fvs:lean-specify <function>        # launches fresh /fvs:lean-spec-review automatically
/fvs:lean-verify <spec.lean>        # runs only when you start proof work
/fvs:lean-refactor <spec.lean>
/fvs:trust-audit <spec.lean>
```

:::table +header (align := left)
* * Step
  * Command
  * What it does and where it stops
* * Extract
  * `/fvs:aeneas-extract`
  * Runs Charon and Aeneas in a disposable copy using patches under `translation-patches/` (never editing generated `Types.lean` or `Funs.lean`). Fixes that could change semantics go to an independent assessor and wait for your ratification.
* * External stubs
  * `/fvs:model-external`
  * Models a blocking external Rust function from locked source with separate model and specification reviews, reversible writes, proof completion, and a trust audit. Stops on unsafe Rust and asks you to rule on observable effects.
* * Map & plan (opt.)
  * `/fvs:map-code`, `/fvs:fc-plan`
  * Uses `probe-aeneas` to write `.formalising/CODEMAP.md` and `.formalising/PLAN.md` on verified host/toolchain pairs. Without a verified probe graph, both write exploratory notes instead and `trust-audit` cannot emit a verdict.
* * Specify
  * `/fvs:lean-specify`
  * Writes `Specs/<path>/<Function>.lean` with the theorem statement and `sorry`, then launches `/fvs:lean-spec-review` automatically.
* * Fresh review
  * `/fvs:lean-spec-review`
  * Sends the statement, Rust code, and extracted Lean to a fresh read-only reviewer (recommending a different provider than the author). `PASS` moves on; `REVISE` or `BLOCKED` loops back for up to 3 rounds.
* * Prove
  * `/fvs:lean-verify`
  * Works through every `sorry` within a wall-clock budget (`4h` by default; adjust with `--budget`). Reports `VERIFIED` only after a green build and a cheat audit checking axioms (`propext`, `Classical.choice`, `Quot.sound`) and unchanged statements/extracted code.
* * Refactor & audit
  * `/fvs:lean-refactor`, `/fvs:trust-audit`
  * Agrees protected meaning and editable files before shortening proofs, measures net LoC and elaboration cost, then lists every `sorry` and axiom dependency in `.formalising/audits/<target>.md` (`CLEAN` vs `NOT-CLEAN`).
:::

# Review controls, checkpoints, and interactive boundaries
%%%
tag := "fc-controls"
%%%

* *Cross-provider review and overrides:* `/fvs:lean-spec-review` keeps an unchanged `review.md`
  separate from the author's triage notes. You can configure defaults with `/fvs:configure` or pass
  `--reviewer codex|claude|pi|opencode|antigravity|other`, `--model`, and `--effort`. Skipped,
  disabled, failed, or pending review never approves a statement or starts proof work unless you
  explicitly request trusted-path work (which retains its unreviewed status).
* *Reviewing someone else's PR:* Check out the branch and run `/fvs:lean-spec-review` on each new or
  modified spec, followed by `/fvs:trust-audit` on the target.
* *No silent Git mutations:* On interactive tracks, FVS never pushes, merges, or opens a pull
  request. `/fvs:checkpoint "<summary>"` is the only interactive command that commits, and only
  after showing you the staged diff for approval.
* *Cross-session continuity:* Use `/fvs:ask-baif` to pick the next roadmap issue, `/fvs:pause-work`
  and `/fvs:resume-work` to hand off across sessions, and `/fvs:loop-me-in` (or `--final`) to
  generate an HTML walkthrough of what changed.

Full interactive walkthrough:
[docs/workflow.md](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/docs/workflow.md#functional-correctness-fc).
