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
