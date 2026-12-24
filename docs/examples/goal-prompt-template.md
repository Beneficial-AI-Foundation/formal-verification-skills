# Copy-paste `/goal` prompt templates for SWVF

> Optional starter templates for running FVS 3.0.0 inside an isolated sandbox or multi-agent ADE.
> FVS core is ADE-agnostic and requires no specific loop runner.

Long autonomous runs stall or repeat messages when a goal does not say how to stop at human gates.
Both templates below treat pausing once with `PAUSED:` at an owner gate or draft-PR checkpoint as a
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

## Optional: runs that use the experimental boundary

Only when the owner set up `fvs-auto-boundary.mjs` (`experimental/v1`, opt-in; see the
[sandbox setup skill](sandbox-setup-skill/SKILL.md), section 7), add these rules to either template. Without it,
keep the handoff note as written above.

```text
Boundary rules:
- Write each request as one new JSON file in <OUTBOX> (kinds: pause, pr-request, seat-request,
  decision-request) and read the reply in <INBOX>. Never reuse a requestId for other content.
- State only claims the host can check: full headSha and baseSha, exact added lines, exact markers. Report a
  build only as buildClaim; it stays "sandbox-claimed", and the host never builds your code to check it.
- On "bounced", correct the claim and send a new request. On "parked", stop with `PAUSED:` and the stop code.
  Never send the same evidence again to get past a stop.
- An unanswered question is not a yes. Go on only with packages that do not depend on it.
- A refused review seat stays blocked. Never ask another provider in its place.
- Never write an approval, a ruling or a classification into <OUTBOX>; the owner records those on the host.
```

## Adapting across runtimes

| Runtime | How to launch the template |
|---|---|
| Claude Code | Paste the block verbatim starting with `/goal ...` inside the orchestrator session. |
| Antigravity (`agy`) | Paste the block verbatim starting with `/goal ...` inside the orchestrator session. |
| Codex | Remove the leading `/goal ` prefix and pass the text as the orchestrator session prompt (or task instruction in your ADE), keeping the `PAUSED:` stop condition intact. |
