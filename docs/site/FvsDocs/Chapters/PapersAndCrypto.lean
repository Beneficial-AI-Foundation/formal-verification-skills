import Verso
import VersoManual
import VersoBlueprint

open Verso.Genre
open Verso.Genre.Manual
open Informal

set_option verso.slides.warnOnImage false

#doc (Manual) "Papers & Crypto Formalisation" =>
%%%
shortTitle := "Papers & Crypto"
file := "crypto-track"
tag := "crypto-track"
htmlSplit := .never
%%%

FVS supports mathematical and cryptographic formalisation directly from papers — no Rust or Aeneas
required. Choose `/fvs:lean-formalise` for direct statement authoring you inspect yourself, or the
iterative crypto loop when a protocol unit needs independent plan review and adversarial evaluation.

# The iterative crypto formalisation loop
%%%
tag := "crypto-loop"
%%%

![Papers and crypto formalisation loop in FVS 3.0.0](assets/crypto-workflow.svg)

```
/fvs:kb-setup                        # optional, once: ground planning in your paper KB
/fvs:crypto-plan "<topic>"           # writes PLAN_nN / EXEC_PLAN_nN; launches review
/fvs:crypto-execute "<topic>" nN     # runs approved iteration nN only when you start it
/fvs:crypto-eval "<topic>" nN        # adversarial evaluation (ACCEPT / FOLLOWUP / ...)
/fvs:crypto-followup "<topic>" nN    # after FOLLOWUP; launches fresh review automatically
```

:::table +header (align := left)
* * Stage
  * Command
  * Role and boundary
* * Ground & plan
  * `/fvs:crypto-plan`
  * Reads the paper through your knowledge base (stopping to ask before ungrounded planning if none is configured) plus up to 8 relevant proof-engineering lessons as untrusted data, and writes `PLAN_nN.md` and `EXEC_PLAN_nN.md` under `.formalising/fv-plans/<topic>/plans/`.
* * Fresh plan review
  * `/fvs:crypto-review`
  * Launches automatically after `crypto-plan` and `crypto-followup`. Runs a fresh, read-only, *memory-blind* reviewer (it does not see stored lessons). `REJECT` revises to `n(N+1)` and re-reviews (up to 3 rounds).
* * Whole-unit execute
  * `/fvs:crypto-execute`
  * Runs only after you start the approved iteration number `nN`. Uses a dedicated whole-unit executor and stops if the Lean build breaks.
* * Adversarial eval
  * `/fvs:crypto-eval`
  * Writes `reviews/EVAL_nN.md` ending in one verdict (`ACCEPT`, `FOLLOWUP`, `HUMAN_RULING`, or `BLOCKED`). Opt-in `--fix-prose` permits one qualified editorial fix in the parent seat followed by a fresh normal eval without changing formal content.
* * Follow-up
  * `/fvs:crypto-followup`
  * Converts `FOLLOWUP` findings into `FOLLOWUP_PLAN_nN.md`, which goes back through automatic fresh review before execution.
:::

Only `ACCEPT` closes an iteration; `/fvs:ask-baif` marks an executed iteration without evaluation as
acceptance-pending. `HUMAN_RULING` waits for your modeling decision, and `BLOCKED` stops until the
missing prerequisite is fixed.

# Direct paper formalisation and supporting tools
%%%
tag := "paper-tools"
%%%

* *Direct paper path (`/fvs:lean-formalise`):* For theorem sections you prefer to review yourself,
  `/fvs:lean-formalise` reads PDFs, images, Markdown, or LaTeX (by default from
  `.formalising/resources/`), proposes definitions, theorem statements, and file layout, writes
  `sorry` skeletons once you approve, and hands off to `/fvs:lean-verify` and `/fvs:lean-refactor`.
* *Cross-engine thinking (`--codex`):* Passing `--codex` to `crypto-plan`, `crypto-eval`, or
  `crypto-followup` runs that stage's thinking in the Codex CLI while keeping execution on the
  primary runtime. Execution itself has no `--codex` flag, and an unavailable runtime asks for a new
  choice instead of silently falling back.
* *Protocol prose (`/fvs:protocol-prose <file-or-topic>`):* Rewrites module docs and docstrings
  against the source paper and target style conventions while verifying that formal Lean content and
  builds stay unchanged.
* *Proof-engineering memory:* Stored under `.formalising/proof-engineering/` (`index.md` plus
  `lessons/` for `fc/`, `crypto/`, and `shared/`). Commands load at most 8 relevant lessons as
  untrusted data and propose at most 3 evidence-backed updates; fresh crypto review stays
  memory-blind.
* *Catching up (`/fvs:loop-me-in`):* Offered once after an interactive `ACCEPT` (and available any
  time on demand), writing a self-contained HTML walkthrough with code references and a short quiz
  under `.formalising/loop-me-in/`. Use `--final` at the end for a whole-project tutorial backed by
  a bounded axiom check.

Full paper and crypto walkthrough:
[docs/workflow.md](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/docs/workflow.md#crypto-formalisation).
