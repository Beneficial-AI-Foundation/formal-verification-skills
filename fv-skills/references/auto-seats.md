# Who runs each auto-track operation

<overview>
Three seats take part in an auto-track run. The **owner** is the person. The **orchestrator** is the agent session of your development environment that coordinates the run and holds the project's primary checkout; the engine pages call that session the controller. A **worker** is a session your environment started for one assigned node, in its own worktree. FVS names no particular development environment and checks for none; "What the orchestrator needs from your environment" below lists what the orchestrator uses. This page says which seat runs each engine operation, so nobody has to guess whose session a command belongs in.

The engine does not authenticate who typed a command. It checks recorded evidence and state. A seat is therefore a rule about trust and workflow, not a lock. If the host refuses a command in the seat that should run it, do not move the command to a seat that does not own it. Hand the same command to the owner to run in a terminal; see "When a seat cannot run its command" below and the permission guidance in `auto-setup.md`.
</overview>

## The seats

| Seat | Who it is | Decides | Never does |
|------|-----------|---------|------------|
| Owner | The person who owns the project | The scope agreement and the final pull request | Nothing is hidden from the owner |
| Orchestrator | The coordinating session of your development environment, called the controller in the engine pages | Which authorized step runs next | Writes the owner's reply, or decides the final pull request |
| Worker | One session your environment started, in its own worktree | How to prove its assigned node | Records an agreement, accepts a proof, or writes the primary checkout's recorded state |

## What the orchestrator needs from your environment

The orchestrator session uses these capabilities of the development environment it runs in. The environment may be any that starts workers in their own git worktrees and lets the orchestrator message them. The columns show how each capability looks in two environments. They show the shape of a command and are not instructions: check the exact spelling with your environment's own help. The Orca column is example, not tested. The auto track was built in Agent Orchestrator, and FVS records no tested version of either environment. Herdr and T3-code are other environments of the same kind. FVS records no run in them and gives no commands for them: check the same capabilities in their own documentation. A sandbox such as Docker sandboxes is optional.

| Capability | Agent Orchestrator (example) | Orca (example, not tested) |
|---|---|---|
| Start a worker in its own worktree, from the working branch | `ao spawn`; new workers start from the project's default branch | `orca orchestration worker-start --spec-file BRIEF --worktree new-top-level --repo id:REPO --name NAME --agent claude --base-branch REF` |
| Message a worker | `ao send --session ID --message TEXT` | `orca orchestration send --to dispatch:ID --subject TOPIC --body TEXT` |
| Interrupt a busy worker | `ao send --session ID --steer --message TEXT` | No interrupt command found: a message arrives when the worker's current turn ends |
| Read a worker's report | the worker's `ao report` note, or its terminal output | the worker ends with `worker_done` and the orchestrator is woken; `orca agent read ID --json` reads its output |
| Find a worker's worktree | `ao session get` | `orca worktree show --worktree SELECTOR --json` |
| Stop a worker | `ao session kill ID` | not checked: see the Orca guide on recovery and cleanup |
| Set the base of new worktrees | the project's default branch | `--base-branch REF`, or `orca repo set-base-ref --repo id:REPO --ref origin/BRANCH` |

Beads (`bd`) is optional. If you use it, it holds decisions and pointers only; `auto-setup.md` says how.

## Engine operations: `fvs-auto.mjs`

| Operation | Seat | Notes |
|-----------|------|-------|
| `profile` | any | Reads the host and project, changes nothing. |
| `read-state` | any | Reads the recorded state, changes nothing. |
| `init-state` | orchestrator | Records the owner's choices, answered in the owner's own words; a later overwrite needs the owner's confirmation. |
| `record-agreement` | owner | The record step carries the owner's real reply. The helper `fvs-auto-agreement.mjs` drafts the fence and prints the exact command; the owner runs it. |
| `record-roadmap` | orchestrator | Records the owner's accepted or declined answer about the roadmap offer. |
| `record-extraction` | orchestrator | Run by the session that ran `/fvs:auto-extract`; it derives the extraction status itself. |
| `record-scope` | orchestrator | Settles the scope of an extraction recorded before the scope was kept, without extracting again: it reads the workspace at the recorded source commit and, only after the owner confirms, records the one library crate it finds. It refuses several crates. |
| `record-externals` | orchestrator | Records one entry per boundary; it refuses to drop one. |
| `record-spec` | orchestrator | Records one review round for one spec file, in the project checkout; authors and reviewers never run it. |
| `spec-status` | any | Reads the recorded spec files and whether the pull request can open; changes nothing. |
| `record-pr` | orchestrator | Records the draft spec or proof pull request after it is opened, and the owner's merge of the spec pull request after the owner merges it. It never calls GitHub. |
| `allowed-axioms` | orchestrator | In a multi-crate run, writes the list of axioms each crate's statements may rest on, for the commit the build check will check (the open proof pull request's head, else HEAD); the build check takes the file with `--allow-axioms`. It refuses in a one-crate project and when the list cannot be derived. |
| `list-items` | any | Lists the Rust functions Aeneas translated, narrowed by a scope you give; reads `translation.json` and changes nothing. It records no visibility, so the list holds candidates for the public API. |
| `record-override` | orchestrator | Records a run decision made after the agreement, such as a changed pull request base, so a resumed run keeps it. It is append-only and does not amend the agreement. |
| `record-probe` | orchestrator | Records the owner's answer about the optional API coverage probe (`enabled`, `deferred` until after the extraction, or `skipped`, with a reason), so a resumed run does not ask again. `--allow-unverified` goes only with `enabled`, on the owner's explicit approval. It changes no choice and no agreement, and no answer stops a stage. |

## Related scripts

| Script | Seat | Notes |
|--------|------|-------|
| `fvs-auto-agreement.mjs` | orchestrator drafts, owner records | Drafts the agreement fence and prints its digest. It never records. |
| `fvs-auto-bundle.mjs` (`trust`, `rulings`) | orchestrator | Read the run records and print the trust section of the proof pull request body and the ruling list of the spec pull request body to stdout by default (writing no run records; `--full-out FILE` exclusively creates a new file without overwriting). |
| `fvs-auto-boundary.mjs` (`experimental/v1`) | owner, or a session on the host for the owner | Opt-in sandbox-to-host boundary, see the section below. A session inside the sandbox never runs it: it only writes request files. |

What the agreement helper's path checks cover. `--out` must name a new file. The helper resolves the destination and the protected places through every link and compares real paths, so it refuses a destination inside the project's `.formalising` directory, inside its `auto-fv` area (each protected where it really lives, also when it is a link) or among the engine scripts. The dry run keeps its scratch copy in a temporary directory outside the project. A new file elsewhere, even inside the project, is allowed.

These checks are static. A process of the same user that changes a directory or a link between a check and the write that follows is outside what the helper defends against, and outside the threat boundary of this release. The exclusive creation of the output file still stops it replacing an existing file, and the helper checks its scratch directory again after creating it, but it does not claim to be safe against such a race.

## Sandbox-to-host boundary (experimental)

`fvs-auto-boundary.mjs` is for a run whose agents work in a sandbox without credentials while the owner publishes from the host. It is opt-in. Without it nothing changes: the run opens draft pull requests directly or hands over a local branch. The protocol is `experimental/v1`: it is tested against a fake sandbox and not yet in real runs, so its files and commands can change.

```text
node <installed-scripts>/fvs-auto-boundary.mjs doctor --outbox DIR --inbox DIR --host-state DIR --checkout DIR --host-git DIR
```

**The directories.** The sandbox writes the outbox and reads the inbox. The host state directory holds the receipts, decisions, approvals, held reports and the publish ledger, and no sandbox may mount it. The checkout, these three and the Git store are separate from each other, and none lies inside another. The Git store is a bare mirror that only the host writes, made with a plain `git init --bare`: links, alternates, includes and extensions in it are refused, so a SHA-256 repository is not supported yet. The script never runs git in the checkout. It stops when one of the directories is replaced after the start, or when an entry of a host record is damaged or was changed. `doctor` checks all of this. It knows the checkout, the outbox and the inbox, so keeping the host state out of any other mount is up to you.

**Requests.** One JSON file for each request, `REQUEST_ID.json` in the outbox, with `schemaVersion`, `kind`, `requestId` (lower case), `packageId` and the fields of its kind. Write it under a name that starts with a dot and rename it, so that the host never reads half a file. The host reserves the id for these bytes before it does anything. The same id with the same bytes returns the first receipt, or finishes a request that was cut off. The same id with other bytes is refused, also after a request that was `rejected`: correct it under a new id.

| `kind` | Fields | Reply in the inbox |
|---|---|---|
| `pause` | `headSha`, `baseSha`, `stopCode`, optional `branch`, `expectedBranchRef`, `claims`, `summary` | `accepted`, `bounced` or `parked` |
| `pr-request` | `repo`, `destination`, `branch`, `baseBranch`, `headSha`, `baseSha`, `expectedRemoteHead`, `title`, `body`, `operations`, for an edit `prNumber`, optional `claims` | `preview-ready` or `bounced` |
| `seat-request` | `seat` with `kind`, `commitSha`, `targetSymbol` or `assumptionId`, `files`, `providerSlot`, optional `ledgerSha256` and with it `findingIds` | `queued`, later a result; `bounced` when the commit does not have a file, or the host does not hold the finding ledger or a finding in it; `blocked` when a provider already refused this review |
| `decision-request` | `decision` with `decisionId`, `domain`, `scope`, `evidenceDigest`, `question` | `pending`, later the ruling |

`claims` holds `addedLines` (`file`, `line`), `markers` (`file`, `pattern`, literal text), `buildClaim` (`status`, `detail`) and `declarationFreeze` (`freezeBase`, `ledgerSha256`).

**What the host checks.** The commits, the ref, the added lines and the markers are read from the host's Git store and shown as `Host-Verified Fact`. When a request names a `branch`, the head must be the tip of exactly that branch, and another `expectedBranchRef` is refused. A line that the base already has is not an added line. A build or test result is never checked here: it stays an `Untrusted Sandbox Claim`, labelled `sandbox-claimed`. The host checks Git objects only. Never run Lake or FVS's build check on the sandbox's code on the host, because a build runs that code. The result of the clean-worktree build in the sandbox stays unverified until the owner accepts it or a separate, isolated build environment repeats it. A false claim goes back to the sandbox without waking the owner. After two retries the package is parked.

**The declaration freeze on the host.** After a review-fix loop (`auto-top-specs.md`, "The bounded review-fix loop"), `verify-freeze` compares the declarations of two commits byte for byte in the host's Git store. It runs no build. Its `--input` holds `freezeBase`, `headSha` and either the `ledger` itself or the `ledgerSha256` of a ledger in the host state; it prints each problem and exits 1 when the freeze is broken. A sandbox can write any ledger it likes, so the owner reads the ledger and its rulings, and then saves it in the host state as `findings-ledger-<ledgerSha256>.json` (`ledgerSha256` is in the output of the gate). A `declarationFreeze` claim names that digest. The host takes the ledger from its own state only, and shows the result as a `Host-Verified Fact`. A digest that it does not hold is a false claim (`freeze-ledger-not-held`), and so is a broken freeze (`declaration-freeze-broken`). The host accepts every ledger that it holds, so delete one that no longer applies. A request without this claim says nothing about the freeze: run `verify-freeze` yourself before you approve it.

A pull request with a `declarationFreeze` claim also needs the final review outside the sandbox. `approve` and `redeem` refuse it (`final-host-review-required`) until a `final-host-review` seat of the same package has the verdict `pass` at exactly the head commit. The host reads the verdict from its own state. A refused seat, a held report (also after its release), another commit or another package does not count, and one recorded `fail` at that commit stands until there is a new commit. For a seat that checks findings, name the ledger with `ledgerSha256` and the findings with `findingIds` (`F-<n>`). The runner gets both, and reads the ledger from the host state.

**What only the owner decides.** Intent and modelling rulings, the security classification of a finding, every GitHub write, and waivers of a review. A deadline only reminds; it never answers. The owner answers one wording of a question about one state of the evidence: `answer` needs the `questionDigest` and the `domain` that `decisions` shows. Another wording, scope or evidence under the same `decisionId` is a new revision without an answer. The domain of an id never changes, a sandbox cannot use the id of a security classification for another question, and that ruling never goes to the inbox. A package that waits is parked, and unrelated authorized packages go on (`schedule`). A standing `policy.json` in the host state can set `mechanicalRetries`, `deduplicateRequests`, `dependencySafeContinuation` and `reminderHours`, and a policy that touches one of the four owner domains is refused.

**Publishing.** `tick` is for a timer: it receives, verifies, renders previews and reminds, and it publishes nothing. The owner reads `preview` and approves its exact digest with `approve`. `redeem` then runs one approved operation: `push`, `pr-create` (as a draft) or `pr-edit`. It reads the request file again and compares it with the receipt; `--file` must name the file that the preview was made from, and a copy under another name is refused. The digest of each operation covers the claims that the preview shows. A changed file, head, title, body, target or remote head blocks it, and so does an open question or a held report of the package. A finished push is not done again when a later edit fails. When an operation did not report its outcome, the same operation is blocked under every approval, and for a new pull request so is any other one from that branch. The owner looks at the remote and records `completed` or `failed` with `reconcile` (`previewId`, `op`, `outcome`, `reference`). Input files of the owner are plain files outside the mounts; a link of either kind is refused. Comments, reviews and merges are refused always. The script has no publisher of its own: `redeem` calls the module named by `--publisher`, which exports `observeRemoteHead({ repo, destination, branch })` and `publish(operation)` and must never force a push.

**Review seats.** A seat request has typed fields only and no command, argument or prompt. Its `providerSlot` is one of `provider-a`, `provider-b`, `reviewer-seat` and `verifier-seat`, and any other is refused. These are abstract names that your runner maps to a provider. Code that calls `openBoundary` can give its own list as `allowedProviderSlots`; the command line has this list only. `run-seat` gives a queued seat to the module named by `--runner`, which exports `runner(job)`. The job has the checked fields, the files as blob ids of the host's Git store, that store's path and an abort signal, and nothing in the sandbox's own words beyond them. Start the runner without the owner's credentials. A time limit and a limit on seats that run at once apply. A provider that refuses leaves the seat blocked with its original requirement, and nothing sends it to another provider: the same review under a new id is refused until the owner waives it with `release`. The reviewer must say `containsCounterexample: false` for a report to go back to the sandbox. A report with a counterexample, or without that plain answer, also one that comes with a refusal, stays in the host state, and the sandbox sees only an id until the owner classifies it as `non-security`. A reviewer that wrongly says `false` is not caught.

**Stopping and resuming.** Stop codes: `awaiting-owner-ruling`, `awaiting-publish-approval`, `claim-mismatch-cap`, `provider-refused`, `counterexample-held`, `loop-cap`, `unchanged-evidence-parked`, `ready-for-resume`, `completed`. The owner launches each resume from the checkpoint after `resume` allows it. A stop that waits for the owner, a reviewer or a limit allows no resume until that is settled or the owner releases the package, and a later pause does not replace it, also at a new commit. A pause at commits that were already shown stays parked, whatever its summary, stop code or claims say, and limits for each package and each day stop a loop. `release` is the owner's way out of a park.

**Notifications** hold opaque ids, stop codes and counts, and no text from the sandbox or from a report. A notifier adapter may read only the `notification` field of `tick`, or the output of `notify`. Never give it `results`: a `requestId` there is the sandbox's own wording.

Like the seats, the owner commands are a workflow rule: the script does not authenticate who runs them on the host.

## Orchestrator rules for workers and reviews

These are rules for the orchestrator's own commands and messages. The worker rules (build before
commit, test vectors, a standalone push with the FVS push command, the ownership map) are in `auto-execution.md`, "Worker brief
rules". Put them in each worker brief.

- **Redirect a busy worker at once.** A plain message to a worker that is in a turn usually waits until
  the turn ends. When the scope or the plan changes, for example when work is split between two
  workers, use your environment's way to interrupt or steer the worker; if it has none, stop the worker
  and start a replacement with the new brief and the ownership map. A worker that keeps going on the old
  scope can finish work that another worker already owns. Example, Agent Orchestrator:
  `ao send --session ID --steer --message TEXT`.
- **Keep your environment's automatic reviewer off the pull requests.** If your environment has a
  built-in reviewer that posts comments or reviews, switch it off before workers start and never
  trigger it on a proof or spec pull request of the run. The auto track lets no agent post a GitHub
  comment or review: only the owner does. The fresh review in the pipeline is the review of record.
  Example, Agent Orchestrator, where the native reviewer posts its review on the pull request as
  comments:
  1. For the project, set `autoReview` to `false` in the project configuration. New workers copy
     this default. `ao project set-config PROJECT --config-json JSON` replaces the whole saved
     configuration, and it ignores a key it does not know, so a typo can leave it empty. Read the
     saved one first with `ao project get PROJECT --json`, and send back every setting with only
     `autoReview` changed. Check it again with `ao project get`.
  2. A session that already exists has its own switch for native auto-review in the session
     inspector. Turn it off there. The setting in step 1 does not change it.
  3. Never run `ao review trigger` on a proof or spec pull request of the run.
  A worker that only reviews someone else's pull request is claimed with
  `ao session claim-pr PR --no-takeover --review`. That claim already turns native auto-review off
  for that session. Orca: the Orca guide names no built-in pull request reviewer (not found; check
  your version).
- **Reports.** A worker reports through its environment's report command or its final reply, and the
  orchestrator reads it the way its environment shows worker output. A report is a pointer, not
  evidence: it names the result, the exit status and the path of the evidence, and the evidence stays
  in a file in the worker's worktree or in a commit on the branch pushed with the FVS push command. A
  report channel can have a short length limit (the Agent Orchestrator `ao report` note does), so keep
  the report to the result and the evidence path. Acceptance never depends on a report: it comes from
  the build-check receipt on the published head. The orchestrator and its workers normally share a
  filesystem, so the orchestrator reads the evidence in a worker's worktree directly. Where they do not,
  the worker returns the text the orchestrator needs in its final reply, and the orchestrator saves it
  where the workflow says; and if the orchestrator cannot write into a worker's worktree, the worker
  fetches its own Lake packages (`auto-top-specs.md`, "Prepare the working branch").
- **Keep the ownership map and the three commits.** The orchestrator holds the map of items, owners
  and files, and the status line with the accepted, the published and the recorded commit
  (`auto-execution.md`, "Worker brief rules"). A worker never carries them across a handoff on its own.

## When a seat cannot run its command

An orchestrator session is usually set up to coordinate: it starts workers, sends messages and reads reports. Many orchestrator rows above are shell commands that change recorded state, and the host's permission checks may refuse some of them, for example a record step that replaces an agreement. This is a known friction, not a failure of the run.

1. Do not retry the same command in a loop, and do not ask a worker to run an orchestrator row.
2. Send the owner the exact command in words (the helper prints it for the agreement). The owner runs it in a terminal of their own.
3. Tell the orchestrator that it ran, so the orchestrator reads the recorded state again before it continues.

If your orchestrator cannot run shell commands at all, the orchestrator rows have no seat. The owner then starts an ordinary Claude Code or Codex session in the primary checkout and runs those rows there; the engine needs only the command and the project's recorded state.

Owner-run rows are named as such in the setup guide. A goal handed to the orchestrator should treat "waiting for the owner to run the record step" as a stopping point, not a failure.
