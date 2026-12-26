<purpose>
For the orchestrator session: after the owner has merged the spec pull request, have workers prove the
statements, let FVS's build check decide what is accepted, and open the proof pull request as a draft.
The goal and the pipeline are fixed; how the workers get there is theirs to decide. Worker reports
establish no proof acceptance. Without the orchestrator, reconcile the recorded state and report.
</purpose>

<process>

## Goal

Every statement in the merged spec pull request has a Lean proof with no `sorry`, and FVS's build check
has accepted it in a fresh clean copy. The result is one draft pull request of proofs for the owner.

## Pipeline

Start only when the owner has merged the spec pull request. If it is not merged, say so and stop;
the agent never marks it ready or merges it. Once it is merged, record the merge (see "Recording the
merge and the proof pull request"). The one exception is a run whose owner chose the `stacked` mode at
`/fvs:auto-init` ("Snapshot and stacked modes" below).

1. **Prove, one proof file per Rust item** (`formal/proofs`). The merged spec pull request holds each
   statement in a stub proof file with `sorry`; a worker replaces the `sorry` and leaves the statement
   alone. Run as many workers as the agreement allows. Complete first: get every statement proved by
   whatever works. Improve later: once everything is proved, make the proofs shorter, more robust to
   translation changes and better factored into lemmas. The statements do not change in either phase.
   A statement that turns out wrong or too weak is noted for a refactor pull request, never edited in
   a proof.

   **`step` first.** For an `@[step]` goal, `unfold f` and then `step*`, or a `step with ... as ⟨...⟩` chain, is
   the default from the first pass, in place of manual `rw [bind_ok]` chains. A caller's proof file imports its
   callees' proof files, bottom-up and without cycles; add an import that a stub lacks, because `step` sees only
   imported `@[step]` specs. Any other proof is fine in the first pass if `step` gets stuck. Before you open
   the draft proof pull request, make one `step` pass over the proofs that do not use it. For each one that
   still does not, record the blocking goal, or that its frozen contract is an equation that `step` cannot
   apply. That record goes in the pull request body and never holds the draft back.

   **Pinned Aeneas skills.** Point each worker to the guides of the project's own Aeneas version, in this order:
   `.lake/packages/aeneas/.claude/skills/` (`<name>/SKILL.md`), then
   `.lake/packages/aeneas/documentation/skills/` (`<name>.instructions.md`), then the snapshot
   `${CLAUDE_PLUGIN_ROOT}/fv-skills/upstream/aeneas/`. A worker opens the relevant sections of
   `aeneas-lean-core.instructions.md`, `aeneas-tactics-quickref.instructions.md` and
   `proof-patterns.instructions.md` by heading, and FVS's own `tactic-usage.md` and `proof-strategies.md`. FVS
   policy wins when upstream advice conflicts: trust boundaries, frozen statements, the clean-copy build
   check, the bounded `LEAN_NUM_THREADS="${LEAN_NUM_THREADS:-4}" nice -n 19 lake build`, and the
   `native_decide` and `bv_decide` rules in step 2. `auto-execution.md`, "Worker brief rules", has the text for
   the briefs.
2. **Axioms.** Lean's three standard axioms are always fine, and so are the hand-written axioms that
   the statement's spec file lists. In a multi-crate run that holds only for axioms on the engine's
   allowed list (step 3): a statement that rests on an axiom about a function of another targeted
   crate does not pass, whatever its spec file lists. A proof that starts using a new axiom fails the check. The one way
   through is the owner's ruling: if the owner accepts the assumption, mark it `assumption-accepted` in
   the externals record, and put the axiom in a new file under `formal/trusted`, with the record id in
   backticks in the axiom's docstring (one axiom for each record). The axiom's type must be exactly one
   proposition, a `Prop` definition in a `Specs.Defs` module of the merged spec whose docstring cites the same
   record id in backticks; the spec pull request is where that definition is written. The docstring
   citation is how the record and its proposition are tied in this release; an explicit field on the
   record that names the proposition is the planned stronger form, for runs after this release. The
   check holds every hand-written axiom whose type is a proposition that a statement rests on to this,
   the merged spec's own included, whether or not a list of allowed axioms is given: it must be in
   `formal/trusted`, cite one accepted record, and state exactly that record's proposition. An
   assumption axiom of the merged spec whose record is tied to no frozen proposition (one record may
   cover several contract axioms) is approved by the spec merge: it stays if it is in `formal/trusted`,
   cites one accepted record and its closure (its type and the definitions behind it) is unchanged, and a new
   axiom citing that record is refused.
   `native_decide` and `bv_decide` are fine in scratch work, but the check refuses a statement that
   now rests on an axiom they add (their generated axioms, or Lean's `ofReduceBool` and `trustCompiler`)
   and did not rest on it at the merged spec, so remove them before it runs. Aeneas's `bv_tac` can
   close a goal in its preprocessing with standard axioms only, and that is fine. When it falls back to the SAT
   solver of `bv_decide`, it adds the same axiom, and the same rule holds. `#print axioms` shows which one
   happened. A statement that already
   rested on one at the merged spec keeps it, and the receipt flags it (`flags`) instead of refusing:
   the owner accepted that spec as it was. `auto-top-specs.md`, "Assumptions and Trusted axioms", states
   the same rules for the spec author.
3. **FVS's build check decides accepted.** It runs in a fresh clean copy of the commit, never in a
   worker's checkout. Run it on the integration tree's head, and pass the spec merge commit you
   recorded as the spec base (`ROOT` is the project root, `SHA` the head and `SPEC_MERGE` the spec merge):

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/fvs-build-check.mjs" --project-root "$ROOT" --commit "$SHA" --spec-base "$SPEC_MERGE"
   ```

   The check copies the prebuilt packages into a work folder, by default the system temporary folder. On
   a small volume, point `--workdir DIR` or the `FVS_WORKDIR` variable at a folder on a larger volume
   (`--workdir` wins). The lock that allows one build at a time stays in the system temporary folder in
   every case. A worker worktree on another volume than the primary checkout needs its own plain copy of
   the packages, because a hard-link copy fails across volumes (`auto-top-specs.md`, step 2).

   Before it builds anything, it compares the commit with the merged spec. It does not accept, and
   no build runs, when:
   - a recalled statement (its binders, hypotheses or conclusion) differs in more than spaces and
     comments, or is removed or added;
   - the lakefile, the manifest, `lean-toolchain`, a `Specs/Defs` folder, `formal/trusted` or an extraction folder (every
     crate's folder in a multi-crate extraction) changed in more than comments, docstrings and axiom
     guards (spacing and indentation count there, because Lean reads blocks from columns), or a file
     was added to them (a new Trusted file is allowed only as step 2 says), or a lakefile appeared
     below the project root;
   - a change added `sorry`, `admit`, `native_decide`, `bv_decide` (to a declaration that had none),
     or an axiom outside `formal/trusted` (an axiom is told by its name and type, so replacing one
     axiom with another is an addition);
   - a change turned the kernel check off (`debug.skipKernelTC`) or added a declaration without checking
     it (`addDeclWithoutChecking`), anywhere in the commit's Lean files;
   - a spec file, proof file or extraction file is not covered by a `lean_lib` glob of a default
     target, and no built module imports it, so Lake would never compile it;
   - a Lake path package inside the repository (a `path` entry of the manifest) differs from the merged
     spec in any file, was added, is gone, or is not a folder below the Lean project: such a package is
     read by neither the text comparison nor the Lean-level one, so it is held to the merged spec file for
     file, once from the committed manifest and once from the manifest Lake resolved;
   - a stitched extraction file (see below) is not the file the extraction recorded.

   An extraction that replaced axioms of one crate with aliases of another crate's real translation
   appends to each such file a Lean block that compares every alias with its constant, and records the
   file's digest, the block's digest and the module name. The build check holds the commit to that record
   before it builds: the file must have the recorded digest and end with the recorded block, and every
   stitched file must have a record. After the build, the module must be one Lake maps the file to and
   Lake must have compiled that file. The receipt carries the entries (`integrity.stitchChecks`), so the
   engine can see that these checks ran and not only that the build was green.

   When the engine has written a list of allowed axioms (`fvs-auto.mjs allowed-axioms`, a multi-crate
   run), add `--allow-axioms <FILE>`. A statement then passes only if every axiom it rests on, beyond
   Lean's three, is named in the list by the full name Lean reports (read from Lean, not from the guard
   text). A name is covered only by itself: the same function under another namespace is another axiom.
   Version 2 of the file has one section for each crate with the spec files that belong to it, and holds
   a statement to the section of the crate whose spec file holds it. A spec file that no section lists is
   refused by name, and so is a file that repeats a crate, lists a spec file under two crates, or has an
   unknown key or an empty name. An axiom whose type is a proposition asserts something, so it may only
   be a hand-written axiom in `formal/trusted`, bound to its accepted record as step 2 says (or already
   in the merged spec); a proposition declared anywhere else, the extraction's included, is refused even
   when the list names it. The list names the axioms that have a legitimate record, never one about a
   function of a targeted crate. A native-decision axiom (step 2) is not the list's to allow or refuse:
   the same rule holds with a list as without one, so the list need not name an axiom that the merged
   spec already rested on, and naming a new one does not excuse it. The receipt records the file's sha256, its number of names and, for
   version 2, its number of crates, so the engine can tell which list a receipt was made with.

   Each refusal names the file, the statement and the kind of change. A statement that is wrong or too
   weak is not fixed in a proof: it becomes a refactor pull request (step 5), and once the owner
   merges it and you record the merge, that merge commit is the new spec base. The check holds the
   commit to the spec merge that the run state records. A `--spec-base` that names another commit gives
   a preliminary look: the same checks run, and the receipt is never an acceptance, because `fvs-auto.mjs`
   counts a receipt only when it was built against the recorded spec merge. A preliminary run will not
   replace an accepting receipt of the same commit, so give it its own `--receipt-dir`.

   Then the whole project builds with warnings as errors, so any `sorry` fails, and each statement's
   guarded `#print axioms` list must still match. Every spec, proof and extraction file must also have
   been compiled by Lake from that very file in that build, whether or not it holds a recall (a lakefile
   that does not build a proof file is refused, in either lakefile format). Which file Lake compiled is
   Lake's to say: the check asks Lake file by file and does not guess from the name of an `.olean`, because
   another file with the same module name, in another source folder, would stand in for it. Last, a Lean program compares what each
   recalled statement rests on with the merged spec, which the check builds in a copy of its own: the
   elaborated statement and every definition, instance or abbreviation it reaches must be the same, so
   a helper, notation or instance in a proof file that changes what an unchanged statement means is
   refused. The axioms a statement rests on are read from Lean, not from the guard text: Lean's three,
   an axiom the merged spec already had (a proposition-valued one only when it is bound to its record,
   as step 2 says), or a new axiom that is in `formal/trusted` and asserts exactly its record's
   proposition (an axiom `: False` under an accepted record is refused). If the Lean
   program cannot run, or the merged spec does not build, the commit is not accepted. The JSON result is on stdout and the report for
   people is on stderr. Read `label` from the JSON: it is `accepted (build check)`,
   `build check failed: REASON`, or `built, integrity not checked` when no spec base was given or
   recorded (a build alone is not an acceptance, and the exit status is not 0 then). The state reports
   `done` only once the proof pull request is recorded and its head has passed the check against the
   recorded spec merge (a receipt made without `--spec-base`, or against another commit, does not
   count), so record that pull request with the commit you checked, and run the check again after any
   new commit on its branch. A receipt also stops counting when an externals record that its
   acceptance relied on changes, and an acceptance from an older build check (a receipt before version
   2, or one with no Lean-level comparison) does not count either: run the check again. A check that is refused or does not finish leaves a receipt that is
   not an acceptance, so an earlier acceptance of the same commit does not stand. Do not redirect
   the receipt: the state reads it only from the build check's default location. A preliminary run is the one
   exception, because the state never reads its receipt as an acceptance. A worker's report,
   or a green build in its own checkout, is not acceptance.

   An acceptance is the result of these checks and no more. What it does not establish:
   - Lean's kernel checked every declaration that the text rules could see. Other metaprogramming (a
     command, macro or tactic in a proof file that builds a declaration name from pieces, or that adds a
     declaration by another route) can still add one the kernel did not check. The planned follow-up after
     this release is to replay the compiled environment with an independent checker such as `lean4checker`.
   - A hand-written axiom is bound to its accepted record by the docstring that cites the record id. An
     explicit field on the record that names the proposition is the planned stronger form, after this
     release. A new axiom must assert exactly the one `Prop` that its record is tied to. An axiom of the
     merged spec whose record is tied to no `Prop` is kept while its closure is unchanged, and the receipt
     records it with no proposition. An axiom whose type is data is held only by the allowed list.
   - The build and the Lean program run code that comes from the commit (elaborators, `run_cmd`, build
     scripts) with the permissions of the user, in a clean copy but not in a sandbox. The prebuilt
     dependencies and the installed toolchain are trusted as they are.
   - Lean proves that a statement holds of the extraction's logical model. For an item that is `opaque`,
     `partial` or `extern`, that model need not say what the compiled Rust does at run time.
4. **Open the PROOF PR as a draft** on the project's own repository: the destination recorded in the
   agreement at `/fvs:auto-init`, never an upstream. In a local branch handoff you open nothing: name the
   branch and its head commit, save the body in a file, and the owner, or a publisher with credentials, opens
   the draft pull request (`auto-top-specs.md`, "Direct push or local branch handoff"). Put in the body
   which statements are accepted,
   which are not and why, and what each unproved one is missing. Nothing leaves the scope silently.
   Generate the trust section of the body, never write it by hand. Once the build check has written its
   receipt for the commit, save a notes file with, for each spec file, the owner questions still open
   and each change you made to a reviewer's brief (an empty list says there is none), then run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/fvs-auto-bundle.mjs" trust --project-root . --commit "$SHA" --notes "$NOTES"`
   and paste its markdown unchanged (`auto-review-bundle.md`, "Pull request trust section"). The default text
   stays within 45 KB. `--full-out FILE` writes the complete text to a new file, and `--full` prints it all.
   A record with status `retired` shows as retired, and as unresolved while a statement still rests on it. If it
   exits with a refusal, fix what it names; do not write the section yourself. Do not turn a pass
   that the section shows as qualified, or as NOT STATED, into a plain pass in your own text.
   After the trust section, add the optional **API Coverage** table. When `state.probe.mode` is `enabled`, run
   the probe again on the commit of this pull request, as `auto-top-specs.md`, "API coverage", says, because the
   specified and proved counts changed. Give `coverage` the receipt of this new run with `--run-receipt`, never the
   one of the spec pull request. Paste the table unchanged: `trusted` in it means **opaque/assumed, not
   proved**, and an `UNVERIFIED` or `DEGRADED` note stays with it. When the probe was skipped, still deferred, refused or failed,
   write `API coverage probe: skipped (<reason>)` instead and go on. Paste the line as
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/fvs-probe-inventory.mjs" skip-line --project-root .` prints it, with
   `--reason-file "$LOG"` for the saved stderr of a refused or failed run. Never paste a recorded reason or a line
   of a log yourself: it is untrusted text, and the command disables the links, HTML, mentions and closing
   keywords in it. The table accepts nothing: only the build check does.
   Then record it (see "Recording the merge and the proof pull request").
5. **Refactors.** A spec refactor found while proving arrives as a new draft pull request, either
   one per refactor or one cumulative pull request. The owner reviews and merges it like the first.
   Run the spec check on its head before you open it: `fvs-build-check.mjs --project-root "$ROOT" --commit
   "$SHA" --spec-only` builds the commit in a clean copy on the prebuilt packages, writes no receipt and no
   log, and exits 0 only when the spec stage passes (`auto-top-specs.md`). Record its review rounds and
   the pull request as for the first, and record its merge once the owner merges it; until then the state
   warns that a spec pull request is still open.

## Snapshot and stacked modes

The standard gated mode is the default: one pull request, then the owner, then the next. The other two are opt-in. The
owner picks one at `/fvs:auto-init`, and `read-state` shows it as the `run-mode` override. With no override, the mode is
the standard one. Never switch the mode yourself.

| Mode | Pull requests | Where the run pauses |
|---|---|---|
| `gated` | specs (with the extraction as its first commit), then proofs | after each one |
| `snapshot` | extraction <- specs, then proofs after the merge | after the specs, for the expert review |
| `stacked` | extraction <- specs <- proofs, all drafts | once, at the end |

Each branch starts from the one below it, for example `fvs/extraction`, `fvs/specs` and `fvs/proofs`, and each pull request
has that branch as its base. Record them with `record-pr --kind extract`, `spec` and `proof`.

**Snapshot.** The proofs start after the owner has merged the spec pull request, as in the standard mode.

**Stacked.** Finish "The spec review-fix loop" of `auto-top-specs.md` first, and then prove against the head of the unmerged spec
pull request (`SPEC_HEAD`), which holds the frozen files:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/fvs-build-check.mjs" --project-root "$ROOT" --commit "$PROOF_HEAD" --spec-base "$SPEC_HEAD"
```

This result is preliminary, and its receipt says so for good (`preliminary: true`): recording the spec merge later never
turns it into an acceptance, even when the merge is that same commit. `read-state` and the trust section say
`preliminary (checked against unmerged spec PR head <SHA>; re-verify after spec merge)`. It is never an acceptance, the run
is not `done`, and you never record a merge that did not happen. Say so in the body of the proof pull request. If a
new commit lands on the spec branch, merge that branch into the proof branch, repair the proofs it breaks and run the check on
the new heads. Then pause once, with the three pull requests and their heads.

### Restack after the spec merge

The proof branch keeps its history: use merges, no rebase and no forced push.

1. Ask the owner to land the extraction pull request and then the spec pull request with **merge commits**, not with squash
   merges. A squash drops the commits that the next branch is built on, and the restack then conflicts on files that nobody changed.
   Each pull request gets the project's base branch as its base before it lands.
2. Fetch the base branch and record the real merges, first the extraction and then the spec one. `SPEC_MERGE` is the merge commit of the spec pull request:

   ```bash
   node "$AUTO" record-pr --project-root . --kind extract --merged --merge-commit "$EXTRACT_MERGE"
   node "$AUTO" record-pr --project-root . --kind spec --merged --merge-commit "$SPEC_MERGE"
   ```

3. On the proof branch, merge that commit. It contains the reviewed `fvs/specs` branch. Merge the commit itself and not
   only the branch, because the build check needs the recorded spec merge in the history of the commit it checks:

   ```bash
   git merge --no-ff "$SPEC_MERGE"
   ```

4. The merged spec pull request is authoritative. In a conflict, take its version of the statements, `Specs/Defs`,
   `formal/trusted`, the extraction folders and the Lake files. Keep the proof bodies and the axiom guards of the proof branch.
   Prove what the owner merged: a pruned statement loses its proof, and a changed one gets a new proof.
5. Build, and repair only the proofs that broke. Commit.
6. Run the final check on the new head, with the merge as the spec base (in a multi-crate run, write
   `allowed-axioms` for the new head first and add `--allow-axioms`):

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/fvs-build-check.mjs" --project-root "$ROOT" --commit "$NEW_PROOF_HEAD" --spec-base "$SPEC_MERGE"
   ```

7. Record the new head with `record-pr --kind proof`, generate the trust section again, and update the body and the base of
   the proof pull request. Only now can the run be `done`.

If the owner squash-merged anyway, record that commit as the spec merge, merge it the same way and expect conflicts in step 4.

### Optional: attack the specs after the first snapshot

Once a first version of the specs compiles, or its proofs pass, the owner can ask for one adversarial pass over the statements. It looks for
weak or underspecified statements that a proof does not reveal. Offer it once, and run it only on a yes.

- Give several fresh workers separate files. No worker attacks a statement that it wrote.
- Each worker looks for a wrong implementation that would still satisfy the statement, an input that the statement leaves out, a hypothesis
  that real callers do not meet, and a failure path that nobody states.
- A finding counts only with evidence that runs: a Lean example that compiles, or a Rust test that fails. An opinion without one is dropped.
  Workers keep these files outside the pull requests.
- A second fresh agent repeats each finding from its evidence before you accept it.
- While the spec pull request is open, fix a confirmed finding in the spec review-fix loop. After its merge, fix it in a refactor
  pull request (step 5), never on the proof branch.
- A finding that shows a real bug in the Rust code, or a possible security problem, goes to the owner in the conversation only. Do not put it in a pull request,
  a commit or a branch name.

If a safety filter stops a worker, follow "When a safety filter stops a reviewer" in `auto-top-specs.md`.

## Several crates

With several target crates the build check still builds the whole project once and writes one receipt for a
head. It also gets the list of axioms the statements may rest on beyond Lean's three standard ones. The
engine writes that list for the commit it checks, with one section for each target crate: the crate's spec
files and the axioms its statements may rest on. The check holds each statement to the section of the crate
whose spec file holds it, and refuses a statement that rests on an axiom its section does not name, or that
is in a spec file no section lists, naming the statement and the axiom:

```bash
node "$AUTO" allowed-axioms --project-root . --commit "$SHA"
node "${CLAUDE_PLUGIN_ROOT}/scripts/fvs-build-check.mjs" --project-root "$ROOT" --commit "$SHA" --spec-base "$SPEC_MERGE" \
  --allow-axioms .formalising/auto-fv/allowed-axioms.json
```

The state reports `done` only when the receipt was made with the list the engine derives from that commit
today, was made with the externals records as they are now, and also holds for every target crate. A new,
accepted or revoked externals record, or a changed Lean file, can change the list, so write it again. The
check also records the externals file it read, and a record that changed in any other way (its model, its
decision or its evidence) makes the receipt stale even when the list stays the same: run the check again
in both cases. `allowed-axioms` prints each axiom it leaves out and why.

A native-decision axiom (`native_decide` or `bv_decide`) is never in the list, and a name that only looks
native does not get in. The check judges it against the merged spec: one a statement already rested on
there is kept and flagged, a new one fails. When an accepted receipt carries flags, `read-state` shows
them as a warning on the `done` state, so the owner's review sees them.

A crate's section holds the axioms its own published Lean declares and the owner may assume, those of every
crate it depends on (a crate it is stitched to, or one its code calls, followed to the end), and the Trusted
axioms. So a statement of a crate that others use never rests on an assumption made only for a crate that
uses it.

An axiom is in a section only when its origin shows it is the owner's to assume:

- the extraction declares it for an item of another library or of a crate the owner does not verify. It
  only says that the item exists;
- the extraction declares it for an item of another target crate that the crate has no definition for, and
  the extraction's stitch lists that item as assumed;
- the extraction declares it for an item of the crate itself that was left opaque, and the owner accepted an
  externals record whose source starts with that item's path;
- a Trusted file declares it by hand, and its docstring names, in backticks, the id of an accepted externals
  record whose source names a crate path and no target crate.

Everything else stays off the list: a hand-written axiom that stands in for a function the stitching
translated, a stale copy of such a function (a crate's own copy of another target crate's function that
the stitching replaced), a Trusted axiom with no accepted record, an axiom the engine cannot place. Prove
such a function in its own crate and use that crate's theorem in the crate that calls it, or stitch the
calling crate to it. A target crate's own item that Charon or Aeneas cannot translate, or that the run
declares opaque, is different: it is a disclosed assumption, and the owner accepts it with an externals
record (the third rule above).
`read-state` shows `crates`: for each crate whether it is accepted and, when it is not, why. A crate is
accepted when:

- its recorded spec files built and hold at least one statement;
- it is stitched to every target crate it uses, so none of those calls is an axiom in its own Lean. When
  the owner's decisions change after the extraction and leave such a crate unstitched, `read-state`
  warns and the crate is not accepted: stitch it and extract again, or record the crate it uses as a
  non-target in the agreement;
- every target crate it depends on is accepted too.

A crate the extraction only assumes (a non-target) also keeps the run from being done until the owner records
the decision about it in the agreement; `pendingDecisions` names it. Nobody but the owner decides that a
crate is not verified. The same holds for a library crate of the workspace that is missing from the
extraction, and for one a patch removed from the copy.

The extraction is recorded as succeeded only for the scope the owner agreed. When the agreement names
several crates, or the workspace holds several library crates, a copy with no extraction attempt and one
with the attempt of a single crate are refused: extract every crate, then record again. A run whose crates
do not agree with its roster (each crate's package, folder and stitch providers, the order, the non-targets
and the crates a patch removed) is refused too, and so is a stitch that does not name the Lean modules it
imports and the digest of the provider's publication it was made from. A label such as an import does not
count as a stitch. In each case the reason says what to do.

That the work is a single crate is a fact the extraction records when it prepares the copy; it is never what
is left when nothing says otherwise. A copy that does not say whether it is one crate or several, such as a
workspace prepared without a release folder, is refused, and so is a recorded extraction that lacks this fact:
the state stays at the extraction until it is settled. Extracting again settles it. An extraction recorded
by an earlier FVS lacks the fact only because it was made before the scope was kept, and it can be settled
without extracting again: the workspace at the commit the extraction was made from (not the working tree,
which has moved on) is read, and when it holds exactly one library crate, the owner confirms that and it is
recorded. The release folder is the one the extraction used.

```
node "$AUTO" record-scope --project-root . --release DIR
node "$AUTO" record-scope --project-root . --release DIR --confirm
```

The first call only reports what it found and writes nothing. Run the second only after the owner agrees.
Settling rewrites the state file, and the Lean graph record binds that file's bytes, so a Lean graph record
that was already made over the earlier state is no longer bound to the settled one and the Lean run behind it
is repeated: settle the scope before that run. A build-check receipt does not bind the state file, and
settling changes none of the Lean checks it is compared with, so it is not affected. If the workspace holds
several library crates, or the scan cannot tell, the command refuses and says so: a
multi-crate extraction is needed. A run of several crates that loses a crate's row or the crate list is not
read as a smaller run; the crates stay owed until they are extracted again. A build-check receipt counts for a crate
with stitches only while the Lean checks it verified are exactly the ones the extraction recorded; after any
other change the build check runs again.

Dispatch workers providers first, in the order `crates.order` gives, and accept bottom-up, one crate at a
time. A crate that depends on another may be proved early against the other crate's reviewed statement, but
it counts as accepted only after the other crate is. An item of a crate the owner does not verify may be
assumed, with the owner's accepted entry in the externals record. A project whose extraction says it is one
crate is not affected: the receipt alone decides, and the build check runs without the list.

## GitHub rule

Agents may open draft pull requests and edit a pull request body. They never post comments or reviews
on GitHub, never mark a pull request ready and never merge: only the owner comments, marks ready and
merges.

## Probes

No probe is needed for this pipeline. The optional API Coverage table of step 4 is its one use, and a
missing, incompatible or skipped probe never stops the stage. Read the `auto-execute` stage line in the profile first
(`auto-setup.md`, "Probes and stage lines", says what each line means). The build check above is the
route for every target crate. Keep the agreement's optional budget (`auto-execution.md`). A spec
refactor is a new draft pull request.

## Step 1: Locate the engine

```bash
AUTO="${CLAUDE_PLUGIN_ROOT}/scripts/fvs-auto.mjs"
```

This command runs in the orchestrator session: the agent session of your development environment that can
start worker sessions, each in its own worktree, and message them (see `auto-seats.md`). FVS checks for no
particular environment. A session that cannot start workers reports the recorded state and stops without
writes.

## Step 2: Read the recorded state

```bash
node "$AUTO" read-state --project-root .
```

On `malformed-state` or `malformed-externals`, use `message` as the state and `nextStep` as the next
action. When only the recorded extraction cannot be read, the next step is to run `/fvs:auto-extract`
again: it replaces that one record, changes nothing else, and keeps the state file as it was beside it as
`state.json.<time>.bak`. On `no-state`, use `message` and `nextAction`, and stop: run `/fvs:auto-init` first. A missing
or outdated agreement is a warning to carry into the report, not a stop.

The result holds `fvs`, the folder of the installed FVS and its version. Put both in every worker's
brief, so a worker uses this install and does not search for an older one. When you only need to know
where the run stands, add `--brief`: it prints the phase, the next action, the warnings, the pending
decisions, the externals counts, `fvs` and any `overrides`, and leaves out the recorded profile.
`overrides` are decisions made after the agreement, such as a changed pull request base. They take
precedence over the agreement for this run and do not amend it. Record one with
`node "$AUTO" record-override --project-root . --key KEY --value TEXT --reason WHY`, so that a resumed
run keeps it.

## Recording the merge and the proof pull request

If the state still says the spec phase, the merge is not recorded yet. When the owner has merged the
spec pull request, and where you hold `gh` credentials, read it yourself (`gh pr view` shows its merge commit),
fetch the merged branch so that commit is in the checkout, and record the merge. In a local branch handoff,
ask the owner for the merge commit hash, fetch it or take a local ref that the owner gives you, and record
the merge (`SHA` is the merge commit):

```bash
node "$AUTO" record-pr --project-root . --kind spec --merged --merge-commit "$SHA"
```

This moves the state to the proof phase. It refuses only a commit that is not in the checkout. It
warns when no open draft spec pull request was recorded, and for each spec file the owner removed or
edited in review; `node "$AUTO" spec-status --project-root .` then labels those files `pruned by owner` or
`changed by owner in review`. Prove what the owner merged: a pruned file is out of scope.

After the draft proof pull request is open, record it with the commit the build check accepted (`URL` is its
address, `BRANCH` its head branch and `SHA` its head commit):

```bash
node "$AUTO" record-pr --project-root . --kind proof --url "$URL" --branch "$BRANCH" --head "$SHA"
```

When the pull request has no URL yet, because the branch is handed off locally and someone else opens the
pull request (`auto-top-specs.md`, "Direct push or local branch handoff"), leave `--url` out. Run the same
command again with `--url URL` once the pull request exists. This only records the pull request; it accepts nothing. The state stays in the proof phase until a
passing build check exists for that head. After a new commit on the branch, record the new head the
same way and run the build check on it again.

## When the owner requests changes on an open draft PR

Follow the section of this name in `auto-top-specs.md`. For a proof pull request the checks to rerun are
the build check on the new head with the recorded spec merge as `--spec-base` (step 3), and the new
head is recorded with `record-pr --kind proof`. Generate the trust section of the body again for the new
commit (step 4); never edit it by hand. A change that the owner asks for in a statement is a spec
refactor (step 5), not a proof edit.

## Step 3: Run the pipeline, then report

Run the pipeline above for the recorded scope, then print:

```
FVS >> AUTO-EXECUTE

State:            {recorded choices, extraction and spec pull request status, items proved, accepted and open}
Next action:      {nextAction, or the owner's review of the proof pull request}
Pending decision: {pendingDecisions, or none}
Proof PR:         {draft pull request URL, or not opened and why}
```

Without the orchestrator or the recorded state, report and stop; dispatch no worker. Only an accepted
result counts as accepted; keep provisional worker results apart from it.

</process>
