import Verso
import VersoManual
import VersoBlueprint
import FvsDocs.Chapters.QuickStart
import FvsDocs.Chapters.AutoTrack
import FvsDocs.Chapters.StarterKit
import FvsDocs.Chapters.FunctionalCorrectness
import FvsDocs.Chapters.PapersAndCrypto
import FvsDocs.Chapters.AllTracks

open Verso.Genre
open Verso.Genre.Manual
open Informal

#doc (Manual) "Formal Verification Skills (FVS 3.0.0)" =>
%%%
shortTitle := "FVS 3.0.0 Docs"
%%%

Formal Verification Skills (FVS) helps AI coding assistants write checked Lean 4 specifications and
proofs across three tracks:

* *Auto track (SWVF):* coordinates autonomous worktree workers on Aeneas-extracted Rust crates
  behind clean-copy Lean acceptance checks, handing results back as draft pull requests or local
  branch handoffs ([The Auto-Track Loop & Trust Boundary](auto-track/)).
* *Functional correctness (FC):* interactive Rust-to-Lean verification for selected functions with
  Aeneas extraction, optional `probe-aeneas` mapping, fresh statement review, bounded proving, and
  trust audits ([Functional Correctness (FC)](fc-track/)).
* *Papers & crypto formalisation:* direct paper formalisation (`/fvs:lean-formalise`) and bounded
  protocol iterations with memory-blind plan review, whole-unit execution, and adversarial
  evaluation ([Papers & Crypto](crypto-track/)).

Install FVS 3.0.0 globally for each agent runtime you use:

```
npx fv-skills-baif@3.0.0 --claude --global
npx fv-skills-baif@3.0.0 --codex --global
npx fv-skills-baif@3.0.0 --antigravity --global
pi install npm:fv-skills-baif@3.0.0
```

Start with [Overview & Quick Start](quick-start/), explore the [Auto-Track Loop & Trust Boundary](auto-track/)
and [Copy-Paste Starter Kit](starter-kit/), read [Functional Correctness (FC)](fc-track/) or
[Papers & Crypto](crypto-track/), or browse [All FVS Tracks at a Glance](all-tracks/).

{include 0 FvsDocs.Chapters.QuickStart}
{include 0 FvsDocs.Chapters.AutoTrack}
{include 0 FvsDocs.Chapters.StarterKit}
{include 0 FvsDocs.Chapters.FunctionalCorrectness}
{include 0 FvsDocs.Chapters.PapersAndCrypto}
{include 0 FvsDocs.Chapters.AllTracks}
