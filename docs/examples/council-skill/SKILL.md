---
name: council-skill
description: Optional generic multi-ADE adaptation of tstack-council for three-provider read-only tactical review during FVS runs. Keeps all FVS owner trust boundaries closed.
---

# council-skill (optional generic ADE council skill)

> Optional reference template adapted from [`tstack-council`](https://github.com/t3dotgg/tstack) for
> any multi-agent IDE or ADE (Orca, T3-code, Herdr, Agent Orchestrator, or native parallel
> subagents). FVS core ships no council and requires none.

Use a council to settle tactical, design, proof-strategy, or code-review questions without pausing
the run for routine engineering trade-offs. Before convening a review council, fix known issues and
run local checks first so delegates review current work.

## Non-delegable FVS trust boundaries (five hard rules)

No majority vote overrides these rules:

1. **Tactical aid only (never replaces FVS gates).** No FVS engine script or state file reads a
   council result. A council never replaces FVS's built-in fresh spec review
   (`/fvs:lean-spec-review`, `/fvs:auto-top-specs`) or clean-copy proof acceptance
   (`fvs-build-check.mjs`).
2. **Owner scope and trust boundaries stay closed.** Only the owner decides:
   - editing upstream Rust source outside recorded translation patches;
   - ratifying a Category B semantic patch, unless the agreement holds the owner's
     `Council delegation:` entry for it (`/fvs:auto-init` asks);
   - accepting, weakening, or retiring any `externals.json` record or `Trusted/` axiom;
   - weakening a theorem statement or shrinking scope;
   - changing the agreement or target crates;
   - running `record-override`;
   - merging, reviewing, or commenting on a pull request;
   - pushing a branch, and publishing anything (a pull request, a release, a package, or a tag);
   - changing permissions, credentials, or spend.
3. **Three distinct providers at high effort (zero silent substitution).** Convene three independent
   read-only delegates from three genuinely distinct model providers at high reasoning effort (for
   example Anthropic Claude, OpenAI GPT, and Google Gemini, or the exact roster the user named). If
   a provider or named model is unavailable, stop and report it. Never silently substitute another
   model or run two delegates from the same provider to make three.
4. **No GitHub mutations, publication, or hidden records.** Neither the coordinator nor any delegate
   comments on GitHub, posts reviews, commits, pushes, opens or edits PRs, marks PRs ready, merges,
   or publishes releases, packages, or tags. Never record a council tally in `decision.by` (which
   names only a human decision).
5. **Report scores in chat only.** Show delegate scores and round tables in chat only, never in PR
   bodies, commit messages, or GitHub comments. If a delegate omits a score, write `no score`; never
   invent one.

## Dispatching delegates across ADEs

Start all three delegates in parallel with identical, self-contained read-only briefs stored outside
the tracked repository files. Every brief must explicitly forbid file edits, commits, pushes,
GitHub mutations, and spawning further subagents.

| Environment | Parallel read-only dispatch pattern |
|---|---|
| Orca | `orca orchestration worker-start --spec-file <brief> --worktree current --agent <agent> --model <id> --effort high` (one call per provider; yield and wait for `worker_done`). |
| T3-code | Resolve models with `orchestrator_capabilities`, then call `delegate_task` in parallel for all three providers. |
| Agent Orchestrator / Herdr / other ADEs | Launch three read-only worker sessions pointing at the same commit/worktree with explicit provider, model, and high-effort settings. |
| Native subagent runtimes | Launch three parallel read-only subagents with explicit provider/model assignments where supported; report if three distinct providers cannot be reached. |

Wait for every started delegate to settle cleanly. Do not edit files in the reviewed checkout while
a delegate is still reading that checkout.

## Tallying and decision rule

- **Tactical choice (within owner-approved scope):** Proceed only when all three distinct providers
  answer with zero abstentions and at least 2 of 3 select the same concrete option inside approved
  scope (a 2–1 vote is permitted). Record the question, provider families, tally, and reason in
  local run notes (never in `decision.by`).
- **No two agree (1–1–1), abstention, unavailable provider, or owner boundary:** Stop immediately and
  hand the distilled options to the owner in plain chat starting with `PAUSED:`. Under `/goal`,
  pausing once at a human gate counts as done for the turn.
- **Review rounds:** For design or proof-refactor reviews, ask each delegate for a score out of 10
  and specific findings. Fix accepted findings after all delegates finish, then start a fresh round
  if needed. Fight scope creep across rounds.

Report review rounds in chat only using this table:

```markdown
## Council review

Rounds: 2

| Delegate | Round 1 | Round 2 |
|---|---|---|
| Provider A (Model) | 7/10 | 9/10 |
| Provider B (Model) | 8/10 | 10/10 |
| Provider C (Model) | 7/10 | 9/10 |
```

## Credit

Adapted from [`tstack-council`](https://github.com/t3dotgg/tstack) to stay ADE-agnostic and enforce
FVS 3.0.0 owner trust boundaries.
