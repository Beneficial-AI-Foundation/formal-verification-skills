# Formal Verification Skills

FVS helps AI coding assistants write Lean 4 specifications and proofs. The functional-correctness
track verifies Rust translated by Aeneas. The paper track formalises mathematics and cryptography
directly from papers. You choose the targets, review the statements and decide when proof work begins.

[![npm version](https://img.shields.io/npm/v/fv-skills-baif?style=for-the-badge&logo=npm&logoColor=white&color=CB3837)](https://www.npmjs.com/package/fv-skills-baif)
[![Documentation](https://img.shields.io/badge/docs-FVS%203.0.0-2563EB?style=for-the-badge&logo=readthedocs&logoColor=white)](https://beneficial-ai-foundation.github.io/formal-verification-skills/)
[Docs site](https://beneficial-ai-foundation.github.io/formal-verification-skills/) · [SWVF guide](docs/auto-track.md) · [Pi package](https://pi.dev/packages/fv-skills-baif) · [MIT license](LICENSE)

![FVS Install](assets/terminal.svg)

## SWVF: the auto track

SWVF is the auto track of FVS 3.0.0. It takes a Rust project from an agreed scope to Lean statements
and checked proofs, and it hands you the results as draft pull requests (or local branch handoffs).
It works in any multi-agent IDE or agent development environment (ADE) that coordinates several
agents in git worktrees. Herdr, T3-code, Agent Orchestrator and Orca are examples, and FVS needs
none of them. Adding a sandbox (such as Docker sandboxes) to isolate agent work from your machine is
optional. Read the [SWVF auto-track guide](docs/auto-track.md) for the short walkthrough, diagrams,
and optional [starter examples](docs/examples/) (sandbox setup skill, `/goal` templates, and council
skill), browse the [FVS 3.0.0 docs site](https://beneficial-ai-foundation.github.io/formal-verification-skills/)
([source](docs/site/)), or follow the
[setup guide](fv-skills/references/auto-setup.md) for per-worker installation, including a checked
installation from an exact source snapshot.
The agreed scope stays explicit. Project memory is optional. If you use Beads, keep one primary store for
decisions and pointers; it is separate from the local issue tracker.

## Getting started

Run `npx fv-skills-baif` for an interactive installation, or select your runtime explicitly:

| Runtime | User/global install | Help after restarting the session |
|---|---|---|
| Pi | `npx fv-skills-baif --pi --global` | `/skill:fvs-help` |
| Claude Code | `npx fv-skills-baif --claude --global` | `/fvs:help` |
| Codex | `npx fv-skills-baif --codex --global` | `$fvs-help` |
| Antigravity (agy) | `npx fv-skills-baif --antigravity --global` | `/fvs:help` |
| OpenCode | `npx fv-skills-baif --opencode --global` | `/fvs-help` |

Replace `--global` with `--local` to install for the current project. Non-Pi installs copy the
commands and support files into the runtime's configuration directory. Use
`npx fv-skills-baif --help` for custom directory options. Keep one FVS installation per runtime.

Antigravity gets a native agy plugin in `~/.gemini/config/plugins/fvs/` (or `.agents/plugins/fvs/`
in the project), loaded after restarting agy. `--gemini` was removed with the retired Gemini CLI;
installing or removing with `--antigravity` also clears an old FVS Gemini install.

### Pi

The installer delegates to Pi's native package manager. You can also use it directly:

```bash
pi install npm:fv-skills-baif
pi install npm:fv-skills-baif --local
pi update npm:fv-skills-baif
```

Project packages require project trust and take precedence over the user installation.
The default `latest` source stays updateable. `--pi-version X.Y.Z` selects a chosen published version;
X.Y.Z is a metavariable; exact SemVer prereleases such as `3.0.0-rc1` are accepted too, once published.
To install from a source snapshot instead of the registry, use `pi install "$FVS_SOURCE" --local` from the
exact retained source snapshot, as the setup guide explains. Exact registry pins are skipped by `pi update`; rollback means reinstalling a chosen
published pin. If FVS exists in the opposite scope, choose keep, move or cancel. Scripts must pass
`--pi-conflict keep` or `--pi-conflict move`. Pi owns its settings paths, so `--config-dir` does not
redirect them. See [Pi package documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md).

### Claude Code and Codex marketplace

Install from the [BAIF catalog](https://github.com/Beneficial-AI-Foundation/plugins):

```bash
claude plugin marketplace add Beneficial-AI-Foundation/plugins
claude plugin install fvs@beneficial-ai-foundation
codex plugin marketplace add Beneficial-AI-Foundation/plugins
codex plugin add fvs@beneficial-ai-foundation
```

Claude's default is user scope; `--scope project` and `--scope local` select plugin scopes.
Codex has its own plugin interface; do not reuse Claude's scope flags. After restarting, use
`/fvs:help` in Claude or `$fvs:help` in Codex.

The Codex marketplace ships specialist prompts as Markdown without registering Codex agent roles.
FVS warns when a requested role is missing. A settings-independent step may use a labelled generic
agent with the full specialist prompt; its identity, sandbox, model and reasoning effort are not
guaranteed. A settings-dependent step stops before dispatch or file writes. Registered roles also
need their settings checked.

The npm installer supplies a complete, separately managed Codex installation with roles, hooks and
configuration. To switch channels, remove the plugin first:

```bash
codex plugin remove fvs@beneficial-ai-foundation
npx fv-skills-baif --codex --global
```

Plugin updates, including `$fvs:update`, do not register roles or run the npm installer.

### Before your first Lean task

Use a Lean project with `lakefile.lean` or `lakefile.toml` and its existing `lean-toolchain` pin.
For Rust verification, supply Aeneas-generated `Types.lean` and `Funs.lean`, or start with
`/fvs:aeneas-extract`. Papers need no Rust or Aeneas. NotebookLM integration via `/fvs:kb-setup` is optional.

We recommend [lean-lsp-mcp](https://github.com/oOo0oOo/lean-lsp-mcp) for goal states and diagnostics.
Configure it in your chosen runtime and check that the writing agent can access it; IDE diagnostics
alone do not provide goal states. If live feedback is required but unavailable, the task stops.
Compiler-only work needs your explicit acceptance of that fallback. Project build, style and trust
checks still apply. [Practical Lake builds](fv-skills/references/lake-build.md) explains targeted
checks, import artifacts and caches without changing your project's toolchain or dependency pins.

FC dependency graphs use [probe-aeneas](https://github.com/Beneficial-AI-Foundation/probe-aeneas).
`/fvs:map-code` and `/fvs:fc-plan` first check your project's probe/toolchain combination and print
readable setup diagnostics, so you never need to read the compatibility data yourself. If the
combination is not verified, they offer probe setup, continuing without a graph, or cancelling.
Verified mapping writes the function inventory and progress to `.formalising/CODEMAP.md`.
Unsupported platforms or unverified probe/toolchain combinations cannot produce a verified graph.
SPQR compatibility is not supported. Tools are not installed automatically, and runtime installation
alone does not establish tool access.

The optional verified probe workflow supports tested toolchain combinations on macOS arm64
and Linux x86_64. Linux requires native tools, an absolute Linux-only `PATH`, `/usr/bin/xz`,
and `/usr/bin/bwrap` with working unprivileged namespaces, `--disable-userns`, and seccomp.
FVS does not install these
prerequisites or change system security policy; unavailable confinement stops execution.
The receipt records preparation requirements and indexing/proof limitations. Native Windows
and Linux arm64 remain unsupported.

Linux extraction stages an independent project copy and keeps tool homes read-only.
Helper executable or library links through an intermediate symlink are rejected during resolution.
Malformed `.git` pointer files and symlinked `.git` entries are unsupported and rejected;
ordinary linked Git worktrees remain supported with read-only external Git metadata.

To prepare a host for the FVS auto track, follow the [auto-track setup walkthrough](fv-skills/references/auto-setup.md).
It lists the tools you install yourself with the command that checks each one, explains each
compatibility verdict and its next step, and gives the tested matrix. Today only the confined
probe-aeneas inventory on the listed tuples and platforms is qualified by a recorded confined run;
the release run tuple has build-level evidence only (not a test of an auto-track operation).

Approval prompts that nobody answers stall a run: one unanswered prompt is aborted after about 30 minutes.
`/fvs:auto-init` checks which steps of the run prompt on your machine and, only after your yes, writes a
minimal allowlist for them, and for pushes one rule that names the FVS push command, which pushes one branch to the
destination recorded at init. That command is a cooperative guard with hardening, not a security boundary: it
trusts your git setup, and the page says what it checks and what it trusts. The [permissions page](fv-skills/references/auto-permissions.md) lists the rules for
Claude Code and Codex, the push command, why each exists, what FVS never allows, and what to do when a step keeps
asking.

FVS asks for runtime, model and effort choices at each relevant stage. Requested settings,
resolved settings and observed settings are recorded separately; unavailable observations are stated
explicitly. Use `/fvs:configure` to save defaults. See [model profiles](fv-skills/references/model-profiles.md)
for selection rules and runtime limitations.

## Workflows

`/fvs:ask-baif` picks the next move. [A typical FVS project](docs/workflow.md) explains each step.

```mermaid
---
title: Functional correctness
---
flowchart TD
  extract["/fvs:aeneas-extract<br/>(optional)"] -.-> roadmap["/fvs:roadmap"]
  roadmap --> setup["/fvs:issues-setup<br/>(once)"]
  setup --> issues["/fvs:to-issues"]
  issues -.-> map["/fvs:map-code<br/>/fvs:fc-plan<br/>(optional)"]
  map -.-> ask
  issues --> ask{"/fvs:ask-baif"}
  ask --> specify["/fvs:lean-specify"]
  specify --> review["/fvs:lean-spec-review<br/>(automatic)"]
  review --> verify["/fvs:lean-verify"]
  verify --> fin{"Roadmap<br/>finished?"}
  fin -- "no" --> ask
  fin -- "yes" --> done["Done"]
  configure["/fvs:configure<br/>models and effort"]
  loop["/fvs:loop-me-in<br/>(any time; --final at the end)"]
```

```mermaid
---
title: Crypto formalisation
---
flowchart TD
  roadmap["/fvs:roadmap"] --> setup["/fvs:issues-setup<br/>(once)"]
  setup --> issues["/fvs:to-issues"]
  issues --> ask{"/fvs:ask-baif"}
  ask --> plan["/fvs:crypto-plan<br/>(one issue)"]
  plan --> review["/fvs:crypto-review<br/>(automatic)"]
  review --> exec["/fvs:crypto-execute"]
  exec --> eval["/fvs:crypto-eval<br/>(optional)"]
  eval --> fin{"Roadmap<br/>finished?"}
  fin -- "no" --> ask
  fin -- "yes" --> done["Done"]
  configure["/fvs:configure<br/>models and effort"]
  loop["/fvs:loop-me-in<br/>(any time; --final at the end)"]
```

```mermaid
---
title: Auto track (SWVF)
---
flowchart TD
  env["Optional sandbox + /goal<br/>(credential-free, any ADE)"] -.-> init
  init["/fvs:auto-init<br/>scope, agreement, permissions"] --> extract["/fvs:auto-extract<br/>Charon + Aeneas in patch copy"]
  extract --> specs["/fvs:auto-top-specs<br/>authors + fresh reviewer<br/>(extraction commits first)"]
  extract -. "optional" .-> extpr["Optional Extraction PR<br/>(draft or local handoff)"]
  extpr -.-> specs
  specs --> specpr["Specs PR<br/>(draft or local handoff;<br/>owner reviews & merges)"]
  specpr --> exec["/fvs:auto-execute<br/>parallel worktree provers"]
  exec --> check["Build check<br/>(clean copy; frozen specs & axioms)"]
  check --> proofpr["Proofs PR<br/>(draft or local handoff;<br/>owner checks trust summary & merges)"]
  exec -. "spec refactor PR" .-> specpr
```

### Auto track

```text
/fvs:auto-init → /fvs:auto-extract → /fvs:auto-top-specs → /fvs:auto-execute
```

The auto track runs in any multi-agent IDE or ADE that coordinates agents in git worktrees: it must
start workers in their own worktrees and let the orchestrator message them. Herdr, T3-code, Agent
Orchestrator and Orca are examples. FVS names no required one and checks for none. A sandbox, such as
Docker sandboxes, and plain Beads memory are optional additions. `/fvs:auto-init` checks the
project and records the scope and the agreement. After extraction, an author writes a Lean statement
for every public API item in that scope, one file per Rust file, and a fresh adversarial reviewer
checks it. The spec pull request opens as a draft; you review, prune, mark it ready and merge it.
Workers then prove one file per Rust item, and FVS's build check in a fresh clean copy decides what
is accepted. The proof pull request follows as a draft. Agents never post
comments or reviews on GitHub and never merge: only you do.

### Functional correctness

```text
/fvs:natural-language → /fvs:lean-specify → automatic fresh /fvs:lean-spec-review
                                                   ↓ when you request proof work
                                             /fvs:lean-verify → repeat
```

Use `/fvs:map-code` to map dependencies and `/fvs:fc-plan` to choose a target.
The FC prover works on its own within a wall-clock budget, checks its own builds and reports
VERIFIED only after a cheat audit. Finish with `/fvs:lean-refactor` and `/fvs:trust-audit`.
`/fvs:model-external` handles external Rust stubs with separate model and specification reviews,
reversible writes, proof completion and a trust audit.

### Papers and crypto

```text
/fvs:crypto-plan → automatic fresh /fvs:crypto-review → /fvs:crypto-execute
       ↑                                               (when you request it)
/fvs:crypto-followup ← /fvs:crypto-eval ←────────────────────┘
       └──────────── automatic fresh review before execution
```

`/fvs:lean-formalise` creates definitions and specification skeletons in one pass. For larger work,
the crypto loop uses a dedicated whole-unit executor. Evaluation returns ACCEPT, FOLLOWUP,
HUMAN_RULING or BLOCKED; unresolved human rulings and blockers stop the loop.
Opt-in `/fvs:crypto-eval <topic> nN --fix-prose` permits one qualified editorial correction in the
parent seat followed by one fresh normal eval of corrected files. This avoids a planning restart
for eligible prose findings; no measured speed improvement is claimed. Scientific meaning and formal content
stay fixed; unresolved or ambiguous findings retain semantic followup rather than acceptance.
Thinking stages can explicitly use `--codex`; execution has no such flag. An unavailable requested
runtime requires a new choice rather than a silent fallback.

Both tracks use a fresh read-only reviewer and immutable review evidence. The author owns triage
and accepted edits. Approval after edits requires the prescribed checks; revision rounds are bounded.
Skipped, disabled, failed or pending review does not approve a statement or start proof/execution.
You can opt out of automatic review and explicitly request trusted-path work while retaining its
unreviewed status. Review can also use Google's Argon through the Antigravity CLI (`agy`). An Argon
review sends the review packet (your sources and plans) to Google under your own agy account terms,
and on consumer accounts Google may use that content. See [review policy](fv-skills/references/review-policy.md),
[FC statement review](fv-skills/references/fc-spec-review.md) and
[crypto plan review](fv-skills/references/crypto-plan-review.md).

The learning store lives in `.formalising/proof-engineering/`. Commands read `index.md` first,
load at most eight relevant lessons from `lessons/` (`fc/`, `crypto/`, `shared/`) as untrusted data,
and propose at most three evidence-backed updates. Fresh crypto review remains memory-blind.
[Learning-store details](fv-skills/references/proof-engineering-loop.md).

## Commands

The table uses Claude command notation. Use the help entry for your channel to find its spelling
and arguments. Bundle routers list their members when invoked without arguments.
[Full command help](commands/fvs/help.md).

| Bundle | Members |
|---|---|
| `/fvs:aeneas` | `/fvs:aeneas-extract`, `/fvs:model-external`, `/fvs:sync-aeneas-verif` |
| `/fvs:context` | `/fvs:map-code` |
| `/fvs:fc` | `/fvs:fc-plan`, `/fvs:natural-language`, `/fvs:lean-specify`, `/fvs:lean-spec-review`, `/fvs:lean-verify`, `/fvs:lean-refactor`, `/fvs:model-external`, `/fvs:trust-audit` |
| `/fvs:formalise` | `/fvs:lean-formalise`, `/fvs:lean-refactor`, `/fvs:crypto-plan`, `/fvs:crypto-review`, `/fvs:crypto-execute`, `/fvs:crypto-eval`, `/fvs:crypto-followup`, `/fvs:protocol-prose` |
| `/fvs:auto` | `/fvs:auto-init`, `/fvs:auto-extract`, `/fvs:auto-top-specs`, `/fvs:auto-execute` |
| `/fvs:manage` | `/fvs:help`, `/fvs:configure`, `/fvs:update`, `/fvs:checkpoint`, `/fvs:pause-work`, `/fvs:resume-work`, `/fvs:reapply-patches`, `/fvs:kb-setup`, `/fvs:roadmap`, `/fvs:issues-setup`, `/fvs:to-issues`, `/fvs:ask-baif`, `/fvs:loop-me-in` |

`/fvs:ask-baif` gives a concise evidence-backed goal/state/blocker brief and routes one next step.
It is optional before, within and between issue batches. Explicit or already-authorized requests
can reconcile or reserve existing tickets; new issues still require to-issues' exact batch consent.
Batch completion is distinct from whole-goal completion and proof acceptance.

`/fvs:roadmap` synthesizes existing context, clarifies lightly or deeply where needed, and confirms
shared intent. It reuses current owner-approved agreements without repeating settled questions;
semantic agreement, file edits and execution/publication authority remain separate.

`/fvs:to-issues [path/ROADMAP.md]` drafts reviewable outcomes with blockers and acceptance
evidence from a roadmap or the current conversation. It quizzes the decomposition, then previews
the full batch before local export or GitHub publication. The tracker comes from the roadmap's
override or project configuration; GitHub publication requires explicit consent for sanitized
content and relationships, with a retained log for safe retries.

Protocol exposition: `/fvs:protocol-prose <file-or-topic>` is an opt-in prose-only revision using
the source paper and target documentation conventions, with formal-content comparison and build
checks. Existing crypto authoring calls also receive the shared prose guidance; no extra model
call or review stage is added.

Catching up: `/fvs:loop-me-in` writes a self-contained HTML walkthrough of the last self-contained
chunk of work (a crypto iteration, uncommitted changes or the last commit): what changed,
where it sits in the roadmap, how it was made with code references, and a quiz. It is offered once
after an interactive `/fvs:crypto-eval` ACCEPT and runs on demand otherwise.
Without an explicit target, it prefers the most recently active recorded iteration newer than
`HEAD`, regardless of verdict or evaluation availability, then uncommitted changes, then `HEAD`.
You can describe the change in plain words, such as `/fvs:loop-me-in the changes to key validation`;
the matching work is shown for confirmation, with no directory name or iteration number required.
Audience and extra documentation come from `loop_me_in` in `.formalising/fvs-config.json`.
To match another document's writing and visual style, pass `--style <path|url|document>` (repeatable),
for example `--style docs/example-tutorial.html`, or configure `loop_me_in.style_refs`.
Web tutorials, accessible internal documents, and attached or pasted style examples are supported.
It runs inline, writes under `.formalising/loop-me-in/` and never commits or edits the roadmap.

At the end, `/fvs:loop-me-in --final [<topic>]` explains the whole work: a tutorial at the level
of the top-level theorems, ideas stated mathematically, no Lean beyond a reading table and editor
links, and a trust section backed by a bounded axiom check. The work is the roadmap plus the branch
against the branch it diverged from (detected, shown with the other candidates for correction, or
`--commit <range>`); the top-level theorems are confirmed on the same screen.


## Updates and removal

Use your channel's FVS update command, or rerun the npm installer with `fv-skills-baif@latest` and
the same runtime/scope flags. `/fvs:reapply-patches` helps retain local customizations.
For marketplace updates:

```bash
claude plugin marketplace update beneficial-ai-foundation
claude plugin update fvs@beneficial-ai-foundation
codex plugin marketplace upgrade beneficial-ai-foundation
codex plugin add fvs@beneficial-ai-foundation
```

Remove an npm installation with the same runtime/scope and `--uninstall`, for example
`npx fv-skills-baif --claude --local --uninstall`. For Pi, use `pi remove npm:fv-skills-baif`
for the user installation or `pi remove npm:fv-skills-baif --local` for the project. Unified Pi removal
also supports `npx fv-skills-baif --pi --global --uninstall` (or `--local`). Remove a marketplace
installation with its host's `plugin remove fvs@beneficial-ai-foundation` command.

If you use the skills CLI, it reports each install to skills.sh: the CLI version, the public
repository, the skill names and their paths in it, and the target agents, plus, when they apply, a
global-install flag, the name of the AI agent running the CLI, a CI flag and any `--metadata` you
pass. skills.sh sees your IP address; no account, machine ID, local path or file contents are sent.
To opt out, set `DISABLE_TELEMETRY=1` or `DO_NOT_TRACK=1` before invoking it; opting out also turns
off the CLI's security-audit lookup, so retain independent source and integrity checks. See the
[skills CLI FAQ](https://www.skills.sh/docs/faq) and [privacy policy](https://vercel.com/legal/privacy-policy).
The `fvs-setup` entry provides native installation guidance; copying it alone does not install the
full FVS workflows.

## Credits and license

FVS adapts documentation and proof skills from [Aeneas](https://github.com/AeneasVerif/aeneas)
(Apache 2.0; [retained upstream documentation](fv-skills/upstream/aeneas/)). Its distribution
architecture follows [GSD Core](https://github.com/open-gsd/gsd-core). We also use
[probe-aeneas](https://github.com/Beneficial-AI-Foundation/probe-aeneas) and recommend
[lean-lsp-mcp](https://github.com/oOo0oOo/lean-lsp-mcp). The Lake reference credits its source talk.
[Jin Xing Lim](https://github.com/jinxinglim) proposed independent crypto-plan review and its reviewer prompt.
The ordinary-Lean entry point, compiled-proof prerequisite, reuse/strategy focus and helper-locality
defaults draw on `/lean4:refactor`; sequence-packing hints draw on `/lean4:golf`, from
[lean4-skills](https://github.com/cameronfreer/lean4-skills) by Cameron Freer and the Lean 4 Theorem
Proving Skill Contributors (MIT, pinned commit
[`83582df9d9172456993929f32ac4dd9d99c6211c`](https://github.com/cameronfreer/lean4-skills/tree/83582df9d9172456993929f32ac4dd9d99c6211c)).
FVS newly writes the guidance rather than copying upstream text or code. Its refactor workflow
first agrees protected meaning and editable scope, then measures net LoC including helpers and
actual build/elaboration cost. Parent-only serial gates compare a pre-edit printed boundary; the comparison is not a kernel identity proof.
Unsupported printed coverage or metric syntax uses an explicit reviewed comparison, with compilation
and axiom checks retained. Broader scope or public-API changes need an explicit proposal.
The optional [council skill example](docs/examples/council-skill/SKILL.md) adapts `tstack-council`
from [tstack](https://github.com/t3dotgg/tstack) to stay ADE-agnostic and enforce FVS owner trust
boundaries.

MIT. See [LICENSE](LICENSE).
