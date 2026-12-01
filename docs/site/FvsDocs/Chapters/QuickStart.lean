import Verso
import VersoManual
import VersoBlueprint

open Verso.Genre
open Verso.Genre.Manual
open Informal

#doc (Manual) "Overview & Quick Start" =>
%%%
shortTitle := "Overview & Quick Start"
file := "quick-start"
tag := "quick-start"
htmlSplit := .never
%%%

Formal Verification Skills (FVS) 3.0.0 supports three verification tracks: the autonomous multi-agent
SWVF auto track for Rust crates, interactive [Functional Correctness (FC)](fc-track/) for selected
Rust functions, and [Papers & Crypto](crypto-track/) formalisation directly from mathematical or
cryptographic papers.

This chapter walks through installing FVS 3.0.0 for your runtimes and launching your first
autonomous SWVF run. In SWVF, you install Charon, Aeneas, Lean, and your chosen multi-agent IDE
(such as Orca, Agent Orchestrator, Herdr, or T3-code), optionally isolate agents inside a
credential-free Docker `sbx` sandbox, and launch an orchestrator session with a `/goal` prompt. FVS
3.0.0 runs `/fvs:auto-init`, `/fvs:auto-extract`, `/fvs:auto-top-specs`, and `/fvs:auto-execute`,
pausing at owner gates for draft pull requests (or local branch handoffs): top-level specifications
(with extraction normally committed first, or as an optional standalone Extraction PR) and proofs
filling `sorry`s.

Only you comment on GitHub, mark a pull request ready, or merge. FVS core stays ADE-agnostic and
requires no specific IDE, sandbox, or memory store.

# Four steps to your first run
%%%
tag := "four-steps"
%%%

1. *Install tools where agents run.* Install Rust (`rustup`, matching `charon toolchain-version`),
   Lean (`elan`), the full Charon and Aeneas release archive, and your multi-agent ADE. Install FVS
   3.0.0 globally for each agent runtime you plan to use in your ADE (Claude Code, Codex,
   Antigravity, Pi, or OpenCode — see {ref "runtime-installs"}[Install commands by runtime]) so
   every linked git worktree shares one copy. For example:

   ```
   npx fv-skills-baif@3.0.0 --claude --global
   npx fv-skills-baif@3.0.0 --codex --global
   npx fv-skills-baif@3.0.0 --antigravity --global
   pi install npm:fv-skills-baif@3.0.0
   ```

   For Rust-only repositories, commit the minimal Lean starter from
   [auto-setup.md](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/fv-skills/references/auto-setup.md#a-minimal-lean-project-for-a-rust-only-repository)
   first. Point `FVS_EVIDENCE_DIR` and `FVS_WORKDIR` at a volume with free disk space, and give each
   worktree its own writable `.lake/packages` copy (never shared or hard-linked).

2. *Optional: isolate agents in a credential-free sandbox.* Install Docker `sbx` and point your
   coding agent at the example {ref "starter-sandbox"}[sandbox setup skill] (using Orca as a
   concrete example). It creates an isolated clone under `.sbx/`, mounts your host `.git` read-only,
   keeps GitHub tokens off the container, and pauses at every human approval gate.

3. *Start the orchestrator with a `/goal` prompt.* Open your primary checkout inside the ADE or
   sandbox and paste a prompt from the {ref "starter-goals"}[goal prompt templates]. Always state
   that reporting `PAUSED:` once at an owner gate counts as done for the turn, so the loop stops
   cleanly instead of repeating itself.

4. *Review and merge at the owner draft-PR gates.* Check extraction patches and external boundaries
   (in an optional standalone Extraction PR or in the opening commit of the Specs PR), refine and
   merge the top-level Specs PR next, and verify the generated trust bundle before merging the
   Proofs PR.

# Install commands by runtime
%%%
tag := "runtime-installs"
%%%

Commands across these pages use Claude Code notation (`/fvs:...`). Pick the matching installer flag
and help command for your runtime:

:::table +header (align := left)
* * Runtime
  * Global install (v3.0.0)
  * Help command
* * Claude Code
  * `npx fv-skills-baif@3.0.0 --claude --global`
  * `/fvs:help`
* * Codex
  * `npx fv-skills-baif@3.0.0 --codex --global`
  * `$fvs-help`
* * Antigravity (`agy`)
  * `npx fv-skills-baif@3.0.0 --antigravity --global`
  * `/fvs:help`
* * Pi
  * `pi install npm:fv-skills-baif@3.0.0` (or `npx fv-skills-baif@3.0.0 --pi --pi-version 3.0.0 --global`)
  * `/skill:fvs-help`
* * OpenCode
  * `npx fv-skills-baif@3.0.0 --opencode --global`
  * `/fvs-help`
:::

Replace `--global` with `--local` for a project-only install, or install from an exact Git commit
SHA as described in
[auto-setup.md](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/fv-skills/references/auto-setup.md#exact-source-installation).

Continue to [The Auto-Track Loop & Trust Boundary](auto-track/) for SWVF,
[Functional Correctness (FC)](fc-track/) or [Papers & Crypto](crypto-track/) for the interactive
tracks, or jump straight to the [Copy-Paste Starter Kit](starter-kit/).
