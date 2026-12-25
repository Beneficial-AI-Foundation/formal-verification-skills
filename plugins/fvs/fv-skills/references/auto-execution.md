# Run policy, worker cancellation and worker briefs

<overview>
Use this reference for the run-policy choices, to cancel or replace a worker, and for the rules that
go in every worker brief. Read the actual recorded version first. New projects use v2; existing v1
projects keep their recorded choices and finite deadlines. Reads do not migrate or rewrite them.
</overview>

## Start and resume

New choices contain `limits:{workers:3}` and `budget:{kind:"none"}` alongside the agreed source and
scope. Three is the existing worker default, not a proof deadline. An explicitly selected wall budget
uses `budget:{kind:"wall-clock",hours:<selected number>}`. Record only the owner's actual choice.
The initial roadmap agreement is the setup human gate; later provisional work runs autonomously
within its grants, and final review remains human.

With no selected budget, continue until completion, user or orchestrator cancellation, or a genuine
blocker. Elapsed age does not establish stale proof. The current source, tools, statements,
dependencies and axioms still must match.

## Cancel or replace a worker on the default route

This is the whole procedure for a default run, for example a spec author, a reviewer or a prover. It
uses your development environment's own controls (`auto-seats.md`, "What the orchestrator needs from
your environment"). It needs no work packet, start marker, assignment or tool-specific command.

1. Preserve the work and the evidence first. Write down the worker's exact goal, branch and head,
   what it tried and what failed. Keep its worktree with its uncommitted changes and its evidence
   files. Do not delete or reset the worktree.
2. Stop the worker, and the commands it launched, through your environment (the "Stop a worker" row
   of the capability table). Never signal a process id copied from output or evidence.
3. Establish that it has stopped before you start a replacement. Only your environment's documented,
   successful completion of stopping the worker and the work it launched counts. A request that was
   acknowledged, or a session status that is ambiguous, is not enough, and neither is a read of the
   worktree: a launched command can keep writing, and a compiler can write ignored files. Reads of the
   worktree (`git status`, the head) may help you keep the handoff, but they are not evidence of a
   stop. If your environment gives no such completion, treat the worker as still running: start no
   replacement and tell the owner which capability is missing.
4. Start the replacement with a fresh brief that carries the ownership map, the same worker limit and
   the same selected budget, and the handoff of step 1. A replacement does not reset the original
   task start, the budget or the history, and it takes over only the items the map gives it. Take over
   the old worker's changes only through the ordinary reviewed pipeline.

For a small proof unit, roughly one hour unresolved prompts a look, not a kill: read the worker's
report and its worktree for the exact goal, the last meaningful progress and the failed approaches.
Useful progress can justify going on. A concrete missing lemma or a bad specification can justify
acting earlier. The same blocker twice needs a changed approach (a decomposition, a helper lemma or an
independent review of the specification) before another replacement with the same brief.


## Worker brief rules

Put these rules in every worker brief and check them when a worker reports. A worker's report is a
claim. The evidence named here is what the orchestrator keeps.

- **Build, then commit.** Run the build first and commit after it. Never chain a build and a commit
  with `;`, and never filter the build's output through a pipe in a way that hides its exit status.
  Keep the build's exit status and its full log as evidence, and quote the status in the report. Use
  a hash, never two equal file sizes, for a claim that a build is reproducible.
- **A compiled file is the evidence for a proof.** Compile the whole file with `lake env lean FILE`, or run
  `LEAN_NUM_THREADS="${LEAN_NUM_THREADS:-4}" nice -n 19 lake build`. A tactic run on one goal, or an editor with
  no red marks, is not evidence: a partial run can skip the termination check.
- **Read the pinned Aeneas skills.** Look in `.lake/packages/aeneas/.claude/skills/` (`<name>/SKILL.md`), then
  `.lake/packages/aeneas/documentation/skills/` (`<name>.instructions.md`), then the snapshot
  `${CLAUDE_PLUGIN_ROOT}/fv-skills/upstream/aeneas/`. Open the relevant sections of `aeneas-lean-core.instructions.md`,
  `aeneas-tactics-quickref.instructions.md` and `proof-patterns.instructions.md` by heading; do not paste whole
  files into the brief. FVS policy wins when that advice conflicts. The FVS trust boundaries, frozen statements,
  clean-copy build check, bounded builds, and `native_decide` and `bv_decide` rules stand. For example, some
  upstream skills forbid `lake build` during development and use `native_decide`: FVS allows the bounded build,
  and its build check refuses a new native-decision axiom.
- **Use `step` first.** On an `@[step]` goal, start with `unfold f`, then `step*` or a `step with g_spec as ⟨x, hx⟩`
  chain. `tactic-usage.md` has the six rules for `step*`, and `proof-strategies.md` says which style fits
  which function. Complete first, improve later: any proof is fine in the first pass. Before the proof pull
  request opens, make a `step` pass, and record the blocking goal, or the frozen equation-shaped contract, for each
  proof that still cannot use `step`. This never blocks the draft.
- **Import the callees' proofs.** A caller's proof file imports the proof files of its callees, bottom-up and
  without cycles. Without the import, `step` does not find their `@[step]` specs, and the worker proves them again.
- **Share the adapters.** Put reusable `@[step]` adapters for common external assumptions (logging, formatting,
  deref) in one file, `Proofs/Lemmas/StepAdapters.lean`, that the proof files import. Keep this helper there for
  a contract that is an equation about an earlier call's result:

  ```lean
  theorem spec_with_eq {α : Type} {m : Result α} {p : α → Prop} (h : m ⦃ r => p r ⦄) :
      m ⦃ r => m = ok r ∧ p r ⦄ := by
    cases m <;> simp_all [Std.WP.spec_ok]
  ```

  It needs `open Aeneas Aeneas.Std Result`. `step with spec_with_eq h as ⟨r, h_eq, h_post⟩` then keeps the
  equation `h_eq : m = ok r` next to the postcondition.
- **Test vectors.** Take every vector from the project repository or from an official source, such
  as a standard or a vendor's published test suite, and name the source next to the vector. Never
  write a vector from memory. Add a negative control: one case with a changed input that must give a
  different result or fail, so the check shows that it can fail.
- **Push alone, with the push command.** Push with the FVS push command, as one standalone call, and
  never with `git push`: `node <FVS scripts folder>/fvs-auto-push.mjs --branch fvs/<name>`, using the
  path that `/fvs:auto-init` printed. Commit in an earlier call. The command takes exactly
  `--branch <name>` and pushes that one branch to the destination recorded at init. It is a cooperative
  guard with hardening and not a security boundary. It refuses any other argument, a branch outside the
  recorded namespace and a work tree that points at another repository. It does not run repository hooks for
  this push and drops the git variables that move a repository or select its configuration files, except the git
  configuration variables whose names the owner trusted at init: it keeps those with whatever value they have when
  it runs, and does not refuse a value that changed. It trusts your git
  setup: ssh and transport wrappers, credential helpers, URL rewrite rules, the record file and FVS
  itself, so anything that runs as your user. Do not chain it to another command with `&&`, `;` or a pipe: a host that matches permission rules one
  command at a time may hold a chained line for approval, and the exit status of a chain is the status
  of its last command. The command leaves no `origin/<name>` ref and sets no upstream, so run
  `git fetch` before you look for the branch on the remote. Its receipt names an object id only when
  git reported one: `newRemoteId` is null for a new branch and for an up-to-date branch, and
  `localTipBeforePush` is only what the command read before it pushed. Read the head that is on the
  remote with `git fetch` and `git rev-parse origin/<name>`, and call it a later observation. Quote
  its exit status and its `result` in the report. When it refuses (for example `no-destination-recorded`), do not fall back to `git push`:
  stop, and report its `code` and `message` to the orchestrator.
- **Keep three commits apart.** A status line names the commit the build check accepted, the head
  published on the pull request and the head that `record-pr` recorded, each with its SHA. They can
  differ for hours. Never show a pull request as accepted because another local commit passed the
  check. Accepted means the receipt of the published head.
- **Keep an ownership map.** Keep one table of each item (a statement or a proof unit), the worker
  that owns it and the files that worker may change. Put it in the brief of every continuation,
  replacement and handoff. Confirm a reassignment against the table before a worker resumes, so that
  two workers do not prove the same item or change the same file.
- **Steer a busy worker.** See `auto-seats.md`, "Redirect a busy worker at once". A worker's report
  channel can have a short length limit, so keep a report to the result and the evidence path, and
  leave the evidence in a file or a commit.
- **macOS.** There is no `timeout` command. To cap a command, use the tool's own timeout option, or
  `perl -e 'alarm shift; exec @ARGV' SECONDS COMMAND ARGS`. BSD `sed` needs a suffix after `-i`:
  write `sed -i.bak EXPRESSION FILE` and delete the `.bak` file, which also works with GNU `sed`.
  It has no `\+`, `\|` or `\s` in basic expressions: use `sed -E` and `[[:space:]]`.


## Network and runner support

Use your development environment on the user's local or cloud host. Research, lemma/docs search and dependency acquisition
are network-enabled through configured tools/providers, permissions and selected budgets. Retain pins,
origins and privacy; freeze the exact inputs used by checking. A stable-snapshot check's anti-fetch and
mutation checks do not forbid networking for the full project run. Offline Dalek/qualification cases
are versioned test conditions.

V2 records the actual host/architecture and pinned tools; the compiler runs with ordinary trusted-host
permissions, without nested macOS Seatbelt policy. This is not host/tenant/credential isolation
attestation. A dedicated host/container may supply that boundary. No cloud deployment is implicit.
Linux probe/tool inventory is not full factory qualification; incidental probe/distribution constraints remain per tool. Windows
and other tuples gain no supported-runner claim. Report actual installed/missing tools rather than
selecting Linux-first or silently downloading/upgrading a toolchain.
