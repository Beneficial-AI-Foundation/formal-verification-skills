import Verso
import VersoManual
import VersoBlueprint
import FvsDocs.Chapters.QuickStart
import FvsDocs.Chapters.AutoTrack
import FvsDocs.Chapters.StarterKit
import FvsDocs.Chapters.AllTracks

open Verso.Genre
open Verso.Genre.Manual
open Informal

#doc (Manual) "Formal Verification Skills (FVS 3.0.0)" =>
%%%
shortTitle := "FVS 3.0.0 Docs"
%%%

Formal Verification Skills (FVS) helps AI coding assistants write checked Lean 4 specifications and
proofs for Rust crates (via Charon and Aeneas) and mathematical or cryptographic papers. In FVS
3.0.0, the SWVF auto track coordinates autonomous worktree workers behind clean-copy Lean
acceptance checks and hands results back as draft pull requests or local branch handoffs (Specs PR
and Proofs PR, plus an optional standalone Extraction PR).

Install FVS 3.0.0 globally where your agents run:

```
npx fv-skills-baif@3.0.0 --claude --global
# Also supports: --codex, --antigravity, --opencode
# For Pi (pin the Pi package version explicitly):
# pi install npm:fv-skills-baif@3.0.0
# or: npx fv-skills-baif@3.0.0 --pi --pi-version 3.0.0 --global
```

Start with [Overview & Quick Start](quick-start/), read the visual lifecycle in
[The Auto-Track Loop & Trust Boundary](auto-track/), copy templates from the
[Copy-Paste Starter Kit](starter-kit/), or browse [All FVS Tracks at a Glance](all-tracks/).

{include 0 FvsDocs.Chapters.QuickStart}
{include 0 FvsDocs.Chapters.AutoTrack}
{include 0 FvsDocs.Chapters.StarterKit}
{include 0 FvsDocs.Chapters.AllTracks}
