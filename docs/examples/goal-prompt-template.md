# Copy-paste `/goal` prompt templates for SWVF

> Optional starter templates for running FVS inside an isolated sandbox or multi-agent ADE. Templates 3 to 6 need
> a version newer than 3.0.0 (`--kind extract`, the `run-mode` choice and the spec review-fix loop).
> FVS core is ADE-agnostic and requires no specific loop runner.

Long autonomous runs stall or repeat messages when a goal does not say how to stop at human gates.
The templates below treat pausing once with `PAUSED:` at an owner gate or draft-PR checkpoint as a
valid completion of the turn. Replace every `<placeholder>` before pasting.

## Template 1: End-to-end auto-track run (stopping at every owner gate)

Use this in your orchestrator session inside the sandbox main checkout (`<repo>/.sbx/repo` or your
primary checkout) to drive `/fvs:auto-init`, `/fvs:auto-extract`, `/fvs:auto-top-specs`, and
`/fvs:auto-execute` up to the next owner checkpoint.

```text
/goal Drive the FVS 3.0.0 auto track for crate(s) <CRATE_NAMES> at revision <SOURCE_REV>
under our recorded scope in this repository.

Execution rules:
1. Run `node <FVS_SCRIPTS>/fvs-auto.mjs read-state --project-root .` first and continue from the
   current recorded phase (`/fvs:auto-init` -> `/fvs:auto-extract` -> `/fvs:auto-top-specs` ->
   `/fvs:auto-execute`). Never skip a required review, check, or owner ruling.
2. Keep `LEAN_NUM_THREADS=2` for all Lean and Lake commands and run one simple command per shell
   call (no chained `&&` or `;` commands).
3. Put `FVS_EVIDENCE_DIR` and `FVS_WORKDIR` on the designated scratch volume outside the checkout.
4. Workers prove or author in linked git worktrees with their own writable `.lake/packages` copy.
   Never edit `.formalising/auto-fv/` from a worker worktree.
5. Never comment on GitHub, post reviews, mark a PR ready, or merge. In a credential-free sandbox,
   commit on a branch under `fvs/` and write a draft-PR handoff note (base, head, title, and body:
   unchanged `fvs-auto-bundle.mjs rulings` for the Specs PR, unchanged `fvs-auto-bundle.mjs trust`
   for the Proofs PR, or an extraction summary without `rulings`/`trust` if using an optional
   standalone Extraction PR) instead of pushing.

Stop condition (counts as DONE for this turn):
- Whenever the run reaches an owner gate (recording the initial agreement, ratifying a Category B
  patch, reviewing an optional standalone Extraction PR, reviewing/merging the Specs PR, ruling on
  open externals, or reviewing the final Proofs PR) or hits a genuine blocker, stop immediately
  after reporting once in plain chat starting with `PAUSED:`.
- Include the exact gate name, branch and HEAD SHA, plain absolute paths to artifacts/bundles, and
  the exact command or decision needed from the owner. Do not repeat yourself or loop past a gate.
```

## Template 2: Fill all `sorry`s after the Specs PR is merged

Use this after you have reviewed and merged the Specs PR on GitHub (and updated `$HOST_GIT_RO` on
the host so the merge commit is reachable from the sandbox's `host` remote). Pin the exact merge
commit SHA so `fvs-build-check.mjs` verifies semantic identity against that exact base.

```text
/goal Complete all proofs for the merged Specs PR at exact spec-merge commit <SPEC_MERGE_SHA>
and prepare the draft Proofs PR under FVS 3.0.0 `/fvs:auto-execute`.

Execution rules:
1. Fetch the owner-confirmed `<SPEC_MERGE_SHA>` explicitly (`git fetch --no-tags host "<SPEC_MERGE_SHA>"`,
   or fetch the `host` ref carrying it, in a credential-free sandbox) and verify
   `git cat-file -e "<SPEC_MERGE_SHA>^{commit}"` before running
   `fvs-auto.mjs record-pr --kind spec --merged --merge-commit <SPEC_MERGE_SHA>`, then confirm
   `read-state` shows phase `proofs` bound to `<SPEC_MERGE_SHA>`.
2. Keep `LEAN_NUM_THREADS=2` and run one simple command per shell call. Assign disjoint proof units
   to parallel worktree workers using an explicit ownership map (each worker owns specific files).
3. Fill every `sorry` and add `#guard_msgs in #print axioms <theorem>` after each `recall`.
4. Never edit frozen files (`Specs/Defs/`, `formal/trusted/`, extraction folders, `lakefile.toml`,
   `lake-manifest.json`, `lean-toolchain`) on the proof branch. If a theorem statement needs a fix,
   stop and open a separate `--spec-only` refactor PR instead.
5. On the final committed proof head `<HEAD_SHA>`, in multi-crate projects first generate the
   allowlist for that exact commit with
   `node <FVS_SCRIPTS>/fvs-auto.mjs allowed-axioms --project-root . --commit <HEAD_SHA>`. Then run
   `node <FVS_SCRIPTS>/fvs-build-check.mjs --project-root . --commit <HEAD_SHA> --spec-base <SPEC_MERGE_SHA>`
   (passing `--allow-axioms .formalising/auto-fv/allowed-axioms.json` in multi-crate runs) and
   confirm a version 2 `accepted (build check)` receipt.
6. Record the proof handoff with
   `node <FVS_SCRIPTS>/fvs-auto.mjs record-pr --project-root . --kind proof --branch <BRANCH> --head <HEAD_SHA>`
   (adding `--url <PR_URL>` once a draft PR is published), then run
   `node <FVS_SCRIPTS>/fvs-auto.mjs read-state --project-root .` to verify the current per-crate
   acceptance result and confirm that the accepted head, recorded proof-PR head, and (when
   published) published remote head all equal `<HEAD_SHA>`.
7. Generate the trust summary with
   `node <FVS_SCRIPTS>/fvs-auto-bundle.mjs trust --project-root . --commit <HEAD_SHA> --notes <NOTES_JSON>`
   and paste its markdown unchanged. If it refuses with `bundle-too-large`, rerun with
   `--full-out <NEW_FILE>`; if stdout prints an `INCOMPLETE` notice instead of compact markdown, do
   not paste the notice—hand the owner the complete `<NEW_FILE>` path and exact counts.

Stop condition (counts as DONE for this turn):
- Once the version 2 receipt accepts `<HEAD_SHA>`, `record-pr --kind proof` and `read-state`
  confirm per-crate acceptance and equal accepted/recorded/(published) heads, the trust bundle (or
  complete `--full-out` file) is ready, and the draft Proofs PR or local branch handoff request is
  prepared, stop immediately and report once in plain chat starting with `PAUSED:` with
  `<SPEC_MERGE_SHA>`, accepted/recorded/published SHAs, per-crate acceptance status, receipt path,
  and trust-bundle path (explicitly handing over the complete `--full-out` file if incomplete).
- Also stop immediately with `PAUSED:` if a spec refactor PR is required or a blocker needs an owner
  ruling. Never comment on GitHub, mark ready, or merge.
```

## Template 3: 2-part snapshot (extraction and specs, then pause)

Use this when an expert should read the statements before any proof work starts.

```text
/goal Produce the 2-part snapshot for crate(s) <CRATE_NAMES> at revision <SOURCE_REV>: a draft
extraction PR and a draft specs PR stacked on it, then pause for expert review.

Execution rules:
1. Run `node <FVS_SCRIPTS>/fvs-auto.mjs read-state --project-root .` and continue from the recorded
   phase. The `run-mode` override must be `snapshot`; if it is not, stop and ask me.
2. `/fvs:auto-extract` on `fvs/extraction`. Audit every translation patch, use the configured council
   only as the agreement delegates it, and list every patch with its rationale in the PR body.
   Record it with `record-pr --kind extract`.
3. `/fvs:auto-top-specs` on `fvs/specs`, cut from `fvs/extraction`. Run the spec review-fix loop with
   the reviewer configured at `/fvs:auto-init`, within its round cap. The last review must cover the
   exact head. Never weaken a statement to end the loop: mark it `open: F-<n>` and list it.
4. Use <THREADS> Lean threads. Ask questions in plain chat with numbered options, never in a menu.
5. Publish only by the recorded route (FVS push command and draft PRs, or a local branch handoff).
   Never comment, review, mark ready or merge.

Stop condition (counts as DONE for this turn): both PRs or handoffs are ready and `--spec-only` passes
on the specs head, or a gate or blocker needs me. Report once, starting with `PAUSED:`, with both
branches and SHAs, open findings, parked questions, externals that need a ruling, and absolute paths
to the bodies. Do not start proofs.
```

## Template 4: 3 stacked PRs in one run

Use this when you want one gate at the end. Proof results stay preliminary until the specs PR is merged.

```text
/goal Produce three stacked draft PRs for crate(s) <CRATE_NAMES> at revision <SOURCE_REV>:
extraction, then specs, then proofs, with one pause at the end.

Execution rules:
1. Run `node <FVS_SCRIPTS>/fvs-auto.mjs read-state --project-root .` and continue from the recorded
   phase. The `run-mode` override must be `stacked`; if it is not, stop and ask me.
2. Build `fvs/extraction`, `fvs/specs` on top of it, and `fvs/proofs` on top of that. Record each with
   `record-pr --kind extract`, `spec` and `proof`.
3. Finish the patch audit and the spec review-fix loop before any proof starts. List every patch, open
   finding and parked question in the PR bodies.
4. On `fvs/proofs`, fill the `sorry`s and leave frozen files alone. A statement that must change goes
   back to `fvs/specs` and through its review; then merge `fvs/specs` into `fvs/proofs`.
5. In a multi-crate run, first write the allowlist for that commit with `node <FVS_SCRIPTS>/fvs-auto.mjs
   allowed-axioms --project-root . --commit <PROOF_HEAD>`. Then run
   `node <FVS_SCRIPTS>/fvs-build-check.mjs --project-root . --commit <PROOF_HEAD> --spec-base <SPEC_HEAD>`
   (with `--allow-axioms .formalising/auto-fv/allowed-axioms.json` in a multi-crate run). This result is
   preliminary. Never call it accepted, never record a merge that did not happen, and keep the
   `preliminary` line of the trust section in the body.
6. Use <THREADS> Lean threads and parallel worktrees with disjoint files. Ask in plain chat.
7. Publish only by the recorded route. Never comment, review, mark ready or merge.

Stop condition (counts as DONE for this turn): all three PRs or handoffs are ready and the preliminary
check passed on the proofs head, or a gate or blocker needs me. Report once, starting with `PAUSED:`,
with the three branches and SHAs, unproved items, open findings, externals that need a ruling, and
absolute paths. Ask me to land the PRs from the bottom up with merge commits, not squash merges.
```

## Template 5: Restack the proofs PR after the specs PR is merged

Use this after you merged the extraction PR and the specs PR with merge commits.

```text
/goal Restack `fvs/proofs` on the merged specs PR and get the final acceptance. The extraction merge
commit is <EXTRACT_MERGE_SHA> and the specs merge commit is <SPEC_MERGE_SHA>.

Execution rules:
1. Fetch both commits and check each with `git cat-file -e "<SHA>^{commit}"`. Record them with
   `record-pr --kind extract --merged --merge-commit <EXTRACT_MERGE_SHA>` and
   `record-pr --kind spec --merged --merge-commit <SPEC_MERGE_SHA>`.
2. On `fvs/proofs`, run `git merge --no-ff <SPEC_MERGE_SHA>`. No rebase and no forced push.
3. The merged specs win: statements, `Specs/Defs/`, `formal/trusted/`, extraction folders and Lake
   files come from the merge. Keep the proof bodies and the axiom guards.
4. Repair only the proofs that broke. A statement that is still wrong becomes a separate refactor PR.
5. In a multi-crate run, first write the allowlist with `node <FVS_SCRIPTS>/fvs-auto.mjs
   allowed-axioms --project-root . --commit <NEW_HEAD>`. Then run
   `node <FVS_SCRIPTS>/fvs-build-check.mjs --project-root . --commit <NEW_HEAD> --spec-base <SPEC_MERGE_SHA>`
   (with `--allow-axioms .formalising/auto-fv/allowed-axioms.json` in a multi-crate run) and confirm an
   `accepted (build check)` receipt. A preliminary receipt never counts, so run this check even when
   the proofs did not change.
6. Record the new head with `record-pr --kind proof`, generate the trust section again and replace the
   old one in the body. It must no longer say `preliminary`.
7. Publish only by the recorded route. Never comment, review, mark ready or merge.

Stop condition (counts as DONE for this turn): the receipt accepts <NEW_HEAD> and `read-state` agrees,
or a blocker needs me. Report once, starting with `PAUSED:`, with the merge SHAs, the new head, the
repaired proofs, and the receipt and trust section paths.
```

## Template 6: Attack the specs after the first snapshot

Use this once a first version of the specs compiles or its proofs pass.

```text
/goal Run one adversarial spec-hardening pass over the statements at commit <SHA> and report which of
them are weak, underspecified or wrong.

Execution rules:
1. Give <N> fresh workers disjoint spec files. No worker attacks a statement it wrote. Use separate
   worktrees and <THREADS> Lean threads in total.
2. Look for: a wrong implementation that still satisfies the statement, an input the statement leaves
   out, a hypothesis that real callers do not meet, and a failure path that nobody states.
3. A finding counts only with evidence that runs: a Lean example that compiles, or a Rust test that
   fails. Save it under <SCRATCH_DIR>, outside the PRs. Drop an opinion without evidence.
4. A second fresh agent repeats every finding from its evidence.
5. If a safety filter stops a worker, use the configured judge and fallback reviewer with the same
   brief. Never reword a brief to get past a filter. Without a fallback, stop and ask me.
6. While the specs PR is open, fix confirmed findings in its review-fix loop. After its merge, prepare
   one refactor PR. Never change a statement on `fvs/proofs`.
7. A finding that shows a bug in the Rust code or a possible security problem goes to me in chat only.
   Do not put it in a PR, a commit or a branch name.

Stop condition (counts as DONE for this turn): every statement in scope was attacked once and every
finding was repeated or dropped. Report once, starting with `PAUSED:`, with the confirmed findings and
evidence paths, the fixes made, the statements that held, and what was not covered.
```

## Adapting across runtimes

| Runtime | How to launch the template |
|---|---|
| Claude Code | Paste the block verbatim starting with `/goal ...` inside the orchestrator session. |
| Antigravity (`agy`) | Paste the block verbatim starting with `/goal ...` inside the orchestrator session. |
| Codex | Remove the leading `/goal ` prefix and pass the text as the orchestrator session prompt (or task instruction in your ADE), keeping the `PAUSED:` stop condition intact. |
