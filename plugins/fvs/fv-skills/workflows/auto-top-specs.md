<purpose>
For the orchestrator session: turn the agreed scope into reviewed Lean statements, one draft pull request
for the owner. The goal and the pipeline are fixed; how the agents get there is theirs to decide.
Without the orchestrator, report the recorded state and stop without writes.
</purpose>

<process>

## Goal

Every public API item in the agreed scope has a statement in Lean that an author agent wrote and a
fresh adversarial reviewer checked, and all statements sit in one draft pull request that the owner
reviews and merges. The statements are what an auditor trusts, so they matter more than the proofs.

## Pipeline

1. **List the items.** After extraction, list every public API item in the agreed scope (the crates,
   modules and features fixed at `/fvs:auto-init`), with the Rust file each one lives in. Read the public
   items of the in-scope Rust modules and cross-check the list against the generated Lean. There is no
   per-item confirmation. Nothing leaves the scope silently: note the items you think are out of scope
   and why, and leave the pruning to the owner in the pull request review. When the owner enabled the
   optional API coverage probe, also make its table now ("API coverage" below) and use it to find public
   functions that the extraction missed. This early table is for finding them only: the pull request body
   gets a new one, made in step 4.

   Before the first review round, list every public API case of each item: the normal result, each
   error and panic path, and each limit and overflow case, such as a running count that can pass its
   limit across several calls. Give the list to the author and to the reviewer. A reviewer who finds a
   case missing in round 3 has found it too late. A case without a statement is named in the pull
   request body, with the reason.

   **Say what a client may conclude.** Turn each important public case into a constructive client
   consequence: a property `G` that a caller needs and that follows from the statement alone. For a
   domain `D`, preconditions `P` and postconditions `Q`, the claim is `∀ x y, D x ∧ P x ∧ Q x y → G x y`.
   Derive `G` from `(P, Q)` only, never from the function body. If `G` does not follow, the statement is
   too weak or the consequence is wrong: give the input and output that show it, and fix one of them.
   Write each consequence as one plain sentence that a person who does not read Lean can check, and put
   the list in the spec pull request body.
2. **Prepare the working branch before any author starts.** Work on a branch of the project's own
   repository; its pull request is the spec PR. Spawn each author from this branch's head: its worktree
   is made from the committed head, so it holds only what is committed. In a fresh project the extraction
   output, the patches, the Aeneas configuration and the Lake configuration are not committed, and a
   statement that imports the generated translation fails with a bad import. Commit the generated
   translation, the patches and the extraction and Lake configuration as the first commit on the branch,
   and never commit local state and caches (`.formalising/`, `.claude/`, `.lake/` and `.aeneas/`).

   Many environments cut new worker worktrees from the project's remote base branch, so a commit that
   exists only in your local checkout never reaches an author or a reviewer. Push the working branch to
   the project's own repository and make it the base new workers start from, in whatever way your
   environment sets the base of new worktrees (for example a project default branch, or a base-branch
   option of the command that creates the worktree). Push it with the FVS push command,
   `node <FVS scripts folder>/fvs-auto-push.mjs --branch fvs/<name>`, and never with `git push`; the command pushes
   a branch under the namespace recorded at init and refuses a name outside it, so name the working branch under it. The spec and proof
   pull requests use it as their base unless the agreement says otherwise.

   The push does not apply if the owner skipped the push destination (`"pushDestination":"skipped"`, a local
   branch handoff): push nothing and use no `gh` command, because the sandbox holds no credentials.
   Worktrees of one repository share its local branches, so cut each worker's worktree from the local
   working branch. If your environment can
   cut worktrees only from a remote branch, report that to the owner and ask for the branch to be
   published ("Direct push or local branch handoff").

   The build must also reach the new files. A Lake library that keeps its default roots compiles no file
   under `formal/`, so a build can finish while no spec was compiled. Widen the library's module globs
   so they cover the spec and proof folders: in `lakefile.toml`, give the `[[lean_lib]]` entry
   `globs = ["<Library>.+"]`, and if the spec and proof folders are separate module roots, add each one
   the same way. The extraction folders need the same coverage, or a built module must import them:
   the lakefile is frozen once this pull request is merged, and the build check refuses a spec, proof
   or extraction file that Lake would not compile, so a gap found later takes a spec refactor to fix.
   A Lake `path` dependency that lives in the repository is frozen the same way, folder and all, and the
   proofs may not change it, so a local package the proofs need belongs in this pull request.
   Confirm that the build really compiles a new spec file before you rely on it; the spec
   pull request carries this Lake change. A fresh worktree has no Lake
   packages. Give each worktree its own copy of the primary checkout's Lake packages folder (a
   copy-on-write clone is fast where the filesystem supports it), or fall back to `lake exe cache get`
   and a dependency build; never share one packages folder between worktrees, because concurrent builds
   would write the same package outputs. A copy made with hard links (`cp -al`) fails with `EXDEV` when
   the worktree is on another volume than the primary checkout, so do not rely on it. Use a plain
   recursive copy, which works across volumes, and check the free space first, because the packages
   folder is large. If your environment does not let you write into a worker's worktree, tell the worker to fetch its own packages with `lake exe cache get` and a
   dependency build. Authors have no recorded state in their worktrees, so only you
   run the engine's steps, in the project checkout, after the authors' files are on the branch.

   The spec check confirms that the build compiles the spec files. `ROOT` is the project root and `SHA` is a
   committed head:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/fvs-build-check.mjs" --project-root "$ROOT" --commit "$SHA" --spec-only
   ```

   It judges one committed head on its own, in a clean copy on the prebuilt packages, and exits 0 only when
   every gate holds:

   - It reads only committed files, so commit first. It refuses `--spec-base` and `--allow-axioms`.
   - The build must exit 0 without `--wfail`. Every warning or error line fails it, localized or not. The
     one exception is Lean's `declaration uses 'sorry'` at the name of a theorem that a spec file restates
     with `recall`, when the statement of that theorem holds no `sorry`.
   - A `sorry` anywhere else fails, in a `def`, an instance, a statement, `Specs/Defs`, `Trusted`,
     `Extraction` or a lakefile. So do `admit`, `native_decide` and `bv_decide`.
   - Lean must agree with the text. Each `recall` is confirmed from the module's `.ilean` file, and from
     the source file that Lake itself names for the module (`lake query`). Lean is asked about the type of
     every theorem that keeps a `sorry`: a type that rests on `sorryAx` fails.
   - Lake must have built every Specs, Trusted, proof and extraction file from that very file. The check
     asks `lake build --no-build` for each file, and a file that Lake does not report as up to date from
     that source fails.

   It writes no receipt and no log outside the clean copy, and it changes no recorded state. Run it for the
   confirmation above, and again on the head of the spec pull request before you open it. The clean copy
   goes in a work folder, by default the system temporary folder. If that volume is small, point
   `--workdir DIR` or the `FVS_WORKDIR` variable at a folder on a larger volume (`--workdir` wins).

   Spawn one author first. Check that its worktree head is the working branch head and that a new spec
   file compiles there, and only then spawn the rest.
3. **Write and review, one Rust file at a time.** An author agent writes the statements for the
   file's items, and a fresh adversarial reviewer (the chosen pair) checks them against the Rust code
   and its documentation. Is each statement faithful, strong enough to be useful, and free of
   assumptions it should prove? At most three rounds by default: where the owner set another `roundCap`
   (default 3), that cap counts instead. Put anything still open in the pull request body.
   Keep exact and conditional claims apart. An exact statement holds for every input. A statement
   that needs a hypothesis (a bound on the inputs, a capacity, an assumption about an external
   function) is conditional. Write them as separate statements with separate names, and label each
   one in its docstring as `exact` or `conditional` with the hypotheses it needs. Never weaken an exact
   statement into a conditional one without saying so in the pull request body.

   **Follow the recorded style.** Read the `conventions` entry that starts with `Spec style guide:`. If it
   names a file, read that file: its rules win over the default below. If the agreement has no such entry,
   discover the guide. `found` gives its `path`; `fallback` means the built-in default:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/fvs-lean-style-check.mjs" discover \
     --root "$ROOT" --config "$ROOT/.formalising/fvs-config.json"
   ```

   The built-in default is one `@[step]` Hoare-triple theorem `<function>_spec` for each Rust function, in the
   function's extracted namespace: `fun_name a b ⦃ (result : ResultType) => post ⦄`. See "Default `@[step]`
   spec style". When a function needs an exact and a conditional statement, tag the one its callers use. Write
   an untagged equation only for a panic or failure path that `⦃ ... ⦄` cannot express. A style guide sets names and
   layout. It never permits a weaker statement or one that breaks the four rules below. Put the guide, or the
   default section, in the brief of every author and reviewer.

   **Four rules for every statement.** An author follows them and a reviewer enforces them:
   1. **Do not restate the body.** A postcondition that repeats the extracted function body, or a theorem that
      closes by `rfl` on a restated body (`wrapper x = inner x`, or one branch of a derived `eq`, `cmp` or
      `clone`), says nothing new. State the documented result. An accessor equality such as
      `len s = ok s.length` is fine when that equality is the documented behaviour.
   2. **Do not write pure bind propagation.** `callee x = fail e → caller x = fail e` only restates how the
      monad works. Keep such a lemma only when the Rust code catches or transforms the failure.
   3. **Do not let a hypothesis carry the conclusion.** Remove circular hypotheses, and prove a condition from
      sibling specs instead of assuming it. A public function that only forwards to an opaque callee keeps
      its theorem, and its docstring carries the label `opaque-passthrough` next to `exact` or `conditional`.
      It names the opaque callee, the contract it assumes and the thin translated logic that is proved.
   4. **A vacuous hypothesis set makes the spec false.** If no input satisfies all the hypotheses together, the
      theorem says nothing, so treat it as false. "Assumptions and Trusted axioms" says which witness shows
      that the hypotheses are satisfiable.

   **Make the statements ready for `step`.** Write the contract of an external function in `Specs/Defs` as a
   triple, `f x ⦃ r => P r ⦄`, or as nested triples when it returns a function, not as an equation such as
   `∃ v, f x = ok v ∧ P v`. `step` then applies it as a local hypothesis. For a result or error type, write the
   postcondition as an exhaustive `match`, not as guarded conjunctions. Each caller's proof file imports the
   proof files of its callees, bottom-up and without cycles, because `step` sees only the `@[step]` specs that are
   imported. Put mutually recursive functions in one proof file. Set these imports in the stubs of this
   pull request.

   **Read the pinned Aeneas skills first.** The project's Aeneas package ships guides that match its version.
   Look in this order: `.lake/packages/aeneas/.claude/skills/` (`<name>/SKILL.md`), then
   `.lake/packages/aeneas/documentation/skills/` (`<name>.instructions.md`), then the snapshot that FVS
   installs in `${CLAUDE_PLUGIN_ROOT}/fv-skills/upstream/aeneas/`. Tell each author to open the relevant sections of
   `aeneas-lean-core.instructions.md` ("The Specification Pattern"), `aeneas-tactics-quickref.instructions.md`
   and `proof-patterns.instructions.md` on demand, by heading. Do not paste whole files into a brief. FVS policy
   wins when that advice conflicts: its trust boundaries, frozen statements, clean-copy build check, bounded
   `LEAN_NUM_THREADS="${LEAN_NUM_THREADS:-4}" nice -n 19 lake build`, and its `native_decide` and `bv_decide` rules.

   **Check the style of each generated file** before its review round. Add `--style-guide FILE` when the
   recorded guide has a path of its own, such as `SPEC-STYLE.md`:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/fvs-lean-style-check.mjs" check "$SPEC_FILE" \
     --root "$ROOT" --config "$ROOT/.formalising/fvs-config.json"
   ```

   It checks layout only. The four rules are for the reviewer: the script does not look for `:= rfl`.

   The reviewer is a different agent from the author, and a new reviewer reads each round. Put "The
   reviewer's contract" below into its brief. After every round the orchestrator records it for each
   spec file (see "Recording the review rounds"). A file that still needs changes after the third round
   is recorded as `blocked`, so it does not hold the pull request back. The third round is the default
   cap: with another `roundCap`, do this after the last round that it allows, and not before.
4. **Put them where an auditor looks.** The default layout for a new project is `formal/specs/Specs/Defs`
   for the definitions the statements use and `formal/specs/Specs` with one file per Rust file. Each
   statement is declared once, in a proof file under `formal/proofs` with a placeholder proof (`sorry`),
   and restated in its spec file with `recall`. A file path spells its module name with the same
   letter case: `Proofs.Hmac` is the file `formal/proofs/Proofs/Hmac.lean`. `recall` needs the declaration to exist, so this pull
   request carries one such stub proof file per Rust item. Hand-written axioms for code Aeneas does not
   translate go in `formal/trusted`, and the spec file lists the ones its statement uses. An existing
   project keeps its layout and follows the same split where it can.

   This pull request must build, and it may warn about `sorry`; warnings as errors applies to the proof
   pull request. After each restatement goes a guarded `#print axioms` list that names the axioms the
   statement rests on, with Lean's three standard axioms always fine. Until the proofs land that list
   shows `sorryAx`, so this pull request may leave the guards out or mark them pending, and agents
   complete or update them in the proof pull request.

   A gap or an assumption that a statement depends on is a `Prop` definition in a `Specs.Defs` module (below),
   and its docstring cites the externals record id in backticks. That citation is how the proof phase
   ties a record to the one proposition an accepted assumption may assert, so an assumption that the
   owner accepts after this pull request merged needs a merged spec refactor pull request that adds its
   `Prop` first. An explicit field on the record that names the proposition is the planned stronger
   form, for runs after this release. "Assumptions and Trusted axioms" below gives the exact rules.
5. **Open the SPEC PR as a draft** on the project's own repository: the destination recorded in the
   agreement at `/fvs:auto-init`, never an upstream. If none is recorded, ask the owner which repository
   before opening anything. In a local branch handoff you open nothing: name the branch and its head
   commit, save the body in a file, and the owner, or a publisher who holds credentials, opens the draft
   pull request from them. Open it once the recorded status says the spec files are ready for a pull
   request; if no file passed, open it anyway and say in the body that none did, so the owner decides.
   Put in the body what each file covers, the client consequences from step 1, the number of
   `opaque-passthrough` theorems apart from the other statements (`auto-review-bundle.md`, "Opaque
   passthroughs"), the items you left out, the axioms
   the statements rest on, the review rounds that were held, and which commit holds the generated
   translation and the Lake change. When the coverage probe is enabled, regenerate the **API Coverage** table
   against the head commit of this draft pull request before you paste it: run the probe and `coverage` again on a
   clean checkout of that commit, because the statements were written after the early table of step 1. Never paste
   the early table. Paste the new one unchanged, with its `UNVERIFIED` and `DEGRADED` notes, and name the commit
   above it. When a later push changes the head, regenerate it and edit the body. Otherwise add the one line `API coverage probe: skipped (<reason>)`
   as `skip-line` prints it, never with a reason that you paste yourself (`auto-review-bundle.md`, "API
   coverage"). Then record the pull request (see "Recording the pull request").

   **Put the rulings in the body.** The owner should be able to rule on every claim that needs a model
   or an accepted assumption when the spec pull request is merged, before any proof starts. A claim
   needs one when it is exact and rests on the behaviour of a function the extraction leaves without
   a model: a standard-library function, a dependency function or a function left opaque. Before the
   body is written:
   1. For each statement, run `#print axioms` on the extracted functions it talks about. The proofs
      are still `sorry`, so the statement's own list says nothing, but each extraction axiom in the
      list of a function names an external function that the claim reaches.
   2. Check that each such function has a record in `externals.json`. If one has none, the extraction
      missed it: record it as open in the externals record (kind `external` or `opaque`) before you go
      on, with `node "${CLAUDE_PLUGIN_ROOT}/scripts/fvs-auto.mjs" record-externals --project-root . --input "$RECORDS"`
      (listed in `auto-seats.md`).
   3. Save a notes file that names, for each open record, the exact claims that need it in plain words
      (`auto-review-bundle.md`, "Pull request trust section", describes the file), and run
      `node "${CLAUDE_PLUGIN_ROOT}/scripts/fvs-auto-bundle.mjs" rulings --project-root . --notes "$NOTES"`.
      Paste its markdown into the body unchanged. The default text stays within 45 KB: it shortens optional
      detail and says how much it cut. When even that is too long, the command stops and names two options:
      `--full-out FILE` writes the complete text to a new file and prints a short notice, and `--full`
      prints all of it (`auto-review-bundle.md` has the details). It lists each open record with what it assumes, why
      it has no model, the claims that rest on it and the owner's choices: accept it as a named
      assumption, have it modelled, narrow the claim, or block it. A record with no claim named reads
      `NOT STATED`, so say which claims need it, or that none does (an empty list in the notes file).
   After the owner rules, record the decision in the externals record with
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/fvs-auto.mjs" record-externals --project-root . --input "$RECORDS"`
   (the `decision` names the owner, the date and where the ruling is). Only the owner decides; never
   record a ruling yourself.
6. **Stop for the owner.** The owner reviews, prunes, marks the pull request ready and merges it.
   Once it is merged, record the merge (see "Recording the pull request"); `/fvs:auto-execute` starts
   the proofs after that.

## Default `@[step]` spec style

This is the built-in style, used when the project records no guide of its own. The example is a Rust function
`settle(balance, amount, fee)` that returns the rest or `InsufficientFunds`, and panics when `amount + fee`
overflows. The proof file declares one tagged theorem:

```lean
-- formal/proofs/Proofs/Settle.lean, after the imports and inside the extracted namespace
/-- **Spec theorem for `ledger::settle`**

Takes `amount` and `fee` from `balance`, or reports that the balance is too small.
Claim: `conditional` on `h_debit`, because `amount + fee` panics on overflow. -/
@[step]
theorem settle_spec (balance amount fee : U32)
    (h_debit : amount.val + fee.val ≤ U32.max) :
    settle balance amount fee ⦃ (result : core.result.Result U32 SettleError) =>
      match result with
      | .Ok rest => rest.val + amount.val + fee.val = balance.val
      | .Err .InsufficientFunds => balance.val < amount.val + fee.val ⦄ := by
  sorry

/-- `settle` panics when the debit overflows. Claim: `conditional` on `h_overflow`. -/
theorem settle_overflow (balance amount fee : U32)
    (h_overflow : U32.max < amount.val + fee.val) :
    settle balance amount fee = fail .integerOverflow := by
  sorry
```

The spec file restates each of them with `recall`:

```lean
-- formal/specs/Specs/Settle.lean, after the imports and inside the extracted namespace
recall settle_spec (balance amount fee : U32)
    (h_debit : amount.val + fee.val ≤ U32.max) :
    settle balance amount fee ⦃ (result : core.result.Result U32 SettleError) =>
      match result with
      | .Ok rest => rest.val + amount.val + fee.val = balance.val
      | .Err .InsufficientFunds => balance.val < amount.val + fee.val ⦄

recall settle_overflow (balance amount fee : U32)
    (h_overflow : U32.max < amount.val + fee.val) :
    settle balance amount fee = fail .integerOverflow
```

Every theorem with a `sorry` needs its `recall`, the untagged one too: the spec-only check refuses a `sorry` that no
`recall` restates. In the spec pull request the guards are pending, because Lean still reports `sorryAx`. When the
proofs land, the same spec file gets one guard for each `recall`:

```lean
-- formal/specs/Specs/Settle.lean, in the proof pull request, after the two restatements
/-- info: 'ledger.settle_spec' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms settle_spec

/-- info: 'ledger.settle_overflow' depends on axioms: [propext, Classical.choice, Quot.sound] -/
#guard_msgs in
#print axioms settle_overflow
```

- The triple already says that the call returns, so it needs no `∃ result, ... = ok result`. It is false for a
  function that fails.
- A Rust error is a returned value, so it belongs in the `match`, with every constructor covered.
- Each precondition is a named hypothesis. State several facts about one result as a conjunction.
- `settle_overflow` has no `@[step]`: a triple cannot say that a call fails, so the panic path is an equation. Write no
  other untagged companion equations.
- One client consequence of `settle_spec` alone: "a successful settlement never leaves more than the old
  balance".

## A statement restated with `recall`

This section shows only how `recall` works. The example is minimal and stands alone: it uses `:= rfl` so that it
compiles without Aeneas. A real spec follows "Default `@[step]` spec style" and the four rules of step 3.

One statement, in the two files that step 4 describes. The proof file declares it. The spec file
restates it with `recall`, which fails the build when the restatement is not the declared statement.
The guard after it names the axioms the statement rests on.

```lean
-- formal/proofs/Proofs/Hmac.lean
theorem hmac_len (n : Nat) : n + 0 = n := rfl
```

```lean
-- formal/specs/Specs/Hmac.lean
import Proofs.Hmac

recall hmac_len (n : Nat) : n + 0 = n

/-- info: 'hmac_len' does not depend on any axioms -/
#guard_msgs in
#print axioms hmac_len
```

Write the module name that your Lake library gives the proof file in the `import`. Lake finds a module by
its path, and Linux tells `Proofs` from `proofs`, so each folder and file name must have the same
letter case as the module name. Here the `Proofs` library has its source folder at `formal/proofs`,
and the `Specs` library has its source folder at `formal/specs`. A layout that builds on macOS can
fail to build on Linux. From Lean 4.35,
`recall` is part of Lean and needs no import, so do not look for it in Mathlib. On Lean 4.34 and
earlier, add `import Mathlib.Tactic.Recall` to the spec file. In the spec pull request the proof is
`sorry` and the guard is left out until the proof lands.

To list the Rust functions that Aeneas translated, with a scope you choose, run
`node "$AUTO" list-items --project-root . --scope PATH[,PATH...]`. A scope is a source file, a
directory or a Rust path such as `crate::module`. It reads `translation.json` from the recorded
extraction, or from `--translation PATH`. The file records no visibility, so the list holds candidates:
check each one in the Rust source before you call it public API.

## API coverage

This part is optional and never stops the pipeline. Read `state.probe` from `read-state`:

- **`mode` is `enabled`.** Run the probe and join its output with `translation.json`, beside `list-items`.
  `$EXTRACT` names a new file in a scratch folder outside the project. On Linux and on macOS the run refuses a
  file that exists and leaves it unchanged, so use a new name for each run. `$RECEIPT` and `$LOG` are two more new files there.

  ```bash
  PROBE="$(dirname "$AUTO")/fvs-probe-inventory.mjs"
  node "$PROBE" run --project-root . --output "$EXTRACT" > "$RECEIPT" 2> "$LOG"
  node "$PROBE" coverage "$EXTRACT" --translation "$TRANSLATION" --run-receipt "$RECEIPT" --scope "$SCOPE" --format markdown
  ```

  `$TRANSLATION` is the `translation.json` that `list-items` reads, and `$SCOPE` is the same scope. Use
  `--format json` to see each function with its class. The probe covers the one crate that `aeneas-config.yml`
  names, so with several crates say which ones the table leaves out.

  Add `--with-public-api` to `run` when `cargo-public-api` is installed. Add `--unverified` to `run` only
  when `state.probe.allowUnverified` is `true`, and then add it to `coverage` too. The log goes to stderr, and the
  one line that `run` prints on stdout is JSON: the receipt of the run. `coverage` refuses a receipt of other
  files, and without the receipt of a verified run it labels the table `UNVERIFIED`, even when every version
  matches a tested tuple. The receipt also carries the degraded reasons to the table: when its `degraded` is
  `true`, the Rust call graph is incomplete. Without a receipt, pass each reason from the log as one
  `--degraded-reason TEXT`. When the probe had to run elsewhere, use the extract and the receipt from there, made
  at the same commit with the same `translation.json`.
- **`mode` is `deferred`.** The owner wants the table, and its answer waits for the extraction. Settle it now with
  the owner ("The optional API coverage probe" in `auto-init.md`), and use the skip line until then.
- **`mode` is `skipped`, nothing is recorded, or the run is refused or fails.** Go on with `list-items` alone.
  Do not retry with `--unverified` on your own: only the owner's recorded answer allows it. The pull request body
  gets the skip line that this command prints, unchanged. Leave `--reason-file` out unless a run was refused or
  failed: the reason is then the recorded one, or `not recorded`.

  ```bash
  node "$PROBE" skip-line --project-root . --reason-file "$LOG"
  ```

  Never paste a recorded reason or a line of `$LOG` into the body yourself. It is untrusted text, and the command
  disables the links, images, HTML, mentions and closing keywords in it.

The table splits the functions in scope, and the `pub` ones apart, into:

- **transparent**: Aeneas translated the body;
- **opaque**: the extract says `trusted`, which means **opaque/assumed, not proved**. Never report it as verified;
- **missing**: no entry in `translation.json`. Look at each one: extract it, or name it in the pull request
  body with the reason;
- **macro-generated**: the function comes from a macro, so it has no source lines of its own to review.

`pub` is not the same as the public API: a `pub` function in a private module is not reachable from outside.
The Public API column is filled only when the extract records it (`--with-public-api`). Without it, check the
Rust source as above.

## Assumptions and Trusted axioms

A hand-written axiom in `formal/trusted` is admitted in the proof phase only through the rules below
(`auto-execute.md`, step 2, gives the proof-side view). The spec pull request is the last place to add
the `Prop` that a rule needs, so write the spec with the rules in mind.

- **One record, one `Prop`.** A record is tied to a `Prop` by its id in backticks in the `Prop`'s
  docstring. The `Prop` is a definition of type `Prop` with no parameters, in a module under `Specs.Defs`
  (the rule below). A new `Trusted` axiom is admitted only when its record is tied to exactly one
  such `Prop` in the merged spec, the axiom's type is that `Prop`, and the `Prop` and the definitions
  behind it are unchanged since the merge. With no `Prop` or with two, the build check refuses the axiom.
- **One axiom, one record.** Every `Trusted` axiom cites exactly one accepted record in its docstring.
  When the record is tied to a `Prop`, no other `Trusted` axiom may cite it.
- **Shared assumptions live in one file.** A `Prop` in a spec file does not count. When several spec
  files rest on the same assumption, define its `Prop` once, in one shared module under
  `Specs.Defs`, and let each spec file use it. Two copies tie the record to two `Prop`s, and the
  check refuses the axiom.
- **An axiom that is already merged and unchanged.** This applies only to a hand-written `Trusted` axiom
  that the merged spec already had, and whose record is tied to no `Prop` in the frozen spec (one record
  may stand for several contract axioms). The axiom stays when its closure is the same in the head as in
  the merged spec: its type and the definitions behind it are unchanged. A changed one is refused. This
  is no route for a new axiom: a new axiom on a record with no `Prop` is refused.

The check reads the Lean module name, not the path on disk. It counts a `Prop` only in a frozen module that is not
a `Trusted` one. The usual frozen module is one whose name has `Specs` followed directly by `Defs`, in any letter
case, as in `Specs.Defs.Gaps`. A module under an extraction folder also counts, that is one with a name part
before the last that starts with `Extraction`, as in `Extraction.Types`. With the source folder
`formal/specs` for the `Specs` library, that module is the file `formal/specs/Specs/Defs/Gaps.lean`. A file at
`formal/specs/Defs/Gaps.lean` has the module `Defs.Gaps` there, which is outside `Specs.Defs`, so its `Prop`
does not count. Check the module name that Lake gives the file before you rely on it. Put assumptions in
`Specs.Defs`: that is where the spec pull request freezes them.

The check ties one record to one `Prop`. It has no binding that ties a record to a family of `Prop`s.

A family of laws about one opaque type, for example several properties of one view function, needs care.
Laws that are each plausible can contradict each other, and a statement under contradictory hypotheses
is true and says nothing. Two ways are open:

- State each theorem that needs the laws as conditional, with the laws as hypotheses `H₁, …, Hₙ`. This
  needs no axiom.
- If the owner accepts the family as one assumption, write one `Prop` that states all the laws, and tie
  one record to it.

Either way, give a joint witness for the hypotheses that the statements share. A joint witness is one
proof that all of them hold together in one model, for example
`example : ∃ m : Model, H₁ m ∧ H₂ m ∧ H₃ m`, where `Model` is a concrete instance of the opaque type and
its view. A witness for each hypothesis alone does not exclude a contradiction among them. The build
check does not read the witness. The reviewer checks it (see below), and the pull request body names it.

**A partial contract needs a returning witness.** A clause such as `f args = ok r → P args r` says nothing about
a function that never returns, so `fun ... => fail .panic` satisfies it. For each partial contract on `f` with
precondition `Pre`, the witness must also prove both of these:

- the input domain is inhabited: `∃ args, Pre args`;
- the call returns on every path that the specs rely on: `∀ args, Pre args → ∃ r, f args = ok r`.

Reject any witness that `fun ... => fail .panic` also satisfies. A triple-shaped contract
`∀ args, Pre args → f args ⦃ r => P args r ⦄` already includes the second point, so its witness adds only the
inhabited domain.

**Where the witnesses go.** Put one shared returning witness for each contract family in `Specs/Defs`. A spec that
adds hypotheses of its own also gets its own returning witness, which covers its full hypothesis set, shared
and local together, in one model. A spec whose hypothesis set has no returning witness counts as false until
the spec is fixed or the witness is written.

## The reviewer's contract

The reviewer reads the Rust source, its documentation and the generated Lean, and ends its report with
one line: `VERDICT: PASS`, `VERDICT: CHANGES` or `VERDICT: BLOCKED`. The engine does not read that line.
The orchestrator reads the report and records the round (see "Recording the review rounds"):

- `PASS` is recorded as `pass`, and `CHANGES` as `changes`.
- `BLOCKED` is recorded only after the blocker has stayed through the rounds (see below).

For every theorem in the file, the reviewer audits the execution paths of the Rust function that it
describes. It lists each call on those paths to an opaque function or an axiom (a standard-library
function, a dependency function, a function left opaque, a hand-written axiom) and checks the call
against the theorem's hypotheses. A call that no hypothesis covers is a finding: the statement needs the
hypothesis and the `conditional` label, or the call needs an externals record for the owner's ruling
(step 5). The report names each theorem with the paths and calls that were checked. A theorem that the
report does not name was not reviewed, so the report is not a `PASS`.

The reviewer then checks each theorem for the defects below. Any one of them is a finding, and a file that has
one never gets a `PASS`:

- **Body restatement.** The postcondition repeats the extracted body, or the theorem closes by `rfl` on a
  restated body. A documented accessor equality is not a defect.
- **Bind propagation.** The theorem only says that a caller fails when its callee fails, and the Rust code
  neither catches nor transforms the failure.
- **Circular hypothesis or undisclosed opaque passthrough.** A hypothesis carries the conclusion, or the main
  postcondition comes from the contract of an opaque callee and the docstring does not say so. A theorem
  labelled `opaque-passthrough` that names the callee, the assumed contract and the proved logic is not a
  defect.
- **Vacuous hypothesis set.** The hypotheses are unsatisfiable together, or no joint witness shows that they are
  satisfiable. Treat the spec as false.
- **Weak witness.** The witness of a partial contract on `f` with precondition `Pre` must prove both that the input
  domain is inhabited (`∃ args, Pre args`) and that `f` returns `ok` on every input that the specs rely on
  (`∀ args, Pre args → ∃ r, f args = ok r`). One returning call is not enough. Reject a witness that lacks either
  part, or that `fun ... => fail .panic` satisfies too. It is also a finding when a spec with local hypotheses has
  no witness for its full set.

Last, the reviewer tests what each statement is good for. For each client consequence in the list from step 1,
derive it from the preconditions and postconditions alone, without the function body, and show the steps. If
it does not follow, give a concrete counterexample: an input and an output that satisfy the statement and break
the consequence. That is a finding. An important public case with no client consequence is a finding too.

`VERDICT: BLOCKED` means the reviewer cannot do its work, for one of two reasons: a source file is missing
or unreadable, or a prerequisite is blocked, for example the build does not reach the spec file. It never
reports an unfinished review. A reviewer that did not finish says what it did not check and returns
`CHANGES`. After a `BLOCKED` report, remove the blocker and run the round again with a fresh reviewer.
A file that is still unresolved after the last round that `roundCap` allows (the third by default), because
it needs changes or because the blocker stays, is recorded as `blocked`, and the pull request body names it with the reason.

## Several crates

A repository with several crates has one target per crate. At `/fvs:auto-init` the owner decides which
crates to verify, and the agreement records the answer in `targets`: the crates to verify (by default every
crate the extraction holds) and, for each crate the owner decided not to verify, that decision in their own
words. `fvs-extract-patches.mjs crates --out OUT --release DIR` lists the crates of the patched repository, and the
order that puts each crate after the crates it depends on. A crate the
owner does not verify only has assumptions: nobody writes statements for its items, and an assumption about
one of its items needs an entry in the externals record that the owner accepted.

`read-state` reports `crates`: the target crates, the crates that are not verified, an order that puts each
crate after the crates it depends on, and any decision the owner has not recorded yet (`pendingDecisions`).
Several crates that wait for a decision appear in one grouped notice that names them all. Carry the pending
decisions into the report. Work crate by crate, providers first:

- List the items of one crate with `node "$AUTO" list-items --project-root . --crate NAME`. With several
  crates the command asks for `--crate`, so a list of one crate never reads as complete.
- One spec file covers one crate. The crate of an item is the first segment of its Rust path, for example
  `base_crate::module::function`. `record-spec` refuses an item of a crate the owner does not verify, an item
  of a crate the agreement names but the extraction lacks, an item Charon could not translate and a spec
  file that names items of two crates.
- A crate that calls another target crate uses that crate's real translation, not an axiom (the
  extraction is not recorded as succeeded otherwise), and its statements use the other crate's
  statements as lemmas. No statement may rest on a hand-written axiom
  that stands in for a function of another target crate that the stitching translated, or on a stale copy
  of it: prove the function in its own crate and use the result. An item a target crate could not
  translate itself, or that the run declares opaque, is a disclosed assumption that the owner accepts in
  the externals record, and statements may rest on it. An
  author may start such a statement early against the other crate's reviewed statement; the proof is
  accepted only after the other crate is accepted (`auto-execute.md`).
- `spec-status` lists each crate with its spec files, providers first, and is ready for the pull request
  only when every target crate has a reviewed pass. `record-pr` names each crate that is not ready.

## GitHub rule

Agents may open draft pull requests and edit a pull request body. They never post comments or reviews
on GitHub, never mark a pull request ready and never merge: only the owner comments, marks ready and
merges.

## Probes

No probe is needed for this pipeline, and a missing probe never stops it. Read the `auto-top-specs`
stage line in the profile first (`auto-setup.md`, "Probes and stage lines", says what each line
means). Use the pipeline above and the build check for every target crate. The one optional use is the table
of "API coverage" above.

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
action. On `no-state`, use `message` and `nextAction`, and stop: run `/fvs:auto-init` first. A missing
or outdated agreement is a warning to carry into the report, not a stop: the owner records the
agreement in their own terminal and the spec phase does not wait for it.

The result holds `fvs`, the folder of the installed FVS and its version. Put both in every worker's
brief, so a worker uses this install and does not search for an older one. When you only need to know
where the run stands, add `--brief`: it prints the phase, the next action, the warnings, the pending
decisions, the externals counts, `fvs` and any `overrides`, and leaves out the recorded profile.
`overrides` are decisions made after the agreement, such as a changed pull request base. They take
precedence over the agreement for this run and do not amend it. Record one with
`node "$AUTO" record-override --project-root . --key KEY --value TEXT --reason WHY`, so that a resumed
run keeps it.

## Recording the review rounds

After every review round, in the project checkout and once the authors' files are on the working
branch, record the round for each spec file:

```bash
node "$AUTO" record-spec --project-root . --spec-file PATH --items ID[,ID...] --round N --verdict pass|changes|blocked --review FILE [--out-of-scope ID[,ID...]] [--commit SHA]
```

`PATH` is the spec file and `FILE` is the reviewer's report saved as a file; both are existing files
inside the project, named relative to its root. Reviewers write in their own worktrees, so copy each
report into the project checkout yourself, under `.formalising/` for example: that folder is never
committed, so the report stays out of the spec pull request. If your environment does not let you read a
reviewer's worktree, have the reviewer return the report text in its final reply and save it yourself. The IDs are the items' Rust paths without spaces, for
example `crate::module::function`, and `--out-of-scope` names the items an agent left out. The command
stores a hash of both files. A later row for the same spec file is the current one, and a round past the
third is recorded with a warning. Three is the default cap. In the bounded review-fix loop the `roundCap` of the
finding ledger counts instead: with a higher cap the warning is expected and the rounds go on, and with a lower one they
stop earlier.

If the authors' files are only on a branch, add `--commit SHA`. The spec file is then read from that
commit instead of the checkout, so the checkout can stay where it is: do not check the branch out just
to record a round. The commit must be local, so fetch the branch first. `PATH` is then the file's path
inside the project, `FILE` is still read from the checkout, and the row keeps the commit. Then read
where things stand:

```bash
node "$AUTO" spec-status --project-root .
```

Add `--commit SHA` to read the spec files at a commit, such as the head of the authors' branch, when the
checkout holds none of them.

It lists each spec file with its items, round, verdict and label: `spec reviewed: pass`,
`spec reviewed: changes requested (round N)`, `spec blocked after N rounds` or
`out of scope (noted by agent)`. It says whether the file changed since its review (`stale`) and
reports `readyForPr`: at least one pass, no file still waiting for changes and nothing stale. A blocked
file does not hold the pull request back; the body names it with its label. A file that still needs
changes after the third round never becomes ready on its own, so record that round as `blocked`. In the bounded
review-fix loop, do this at its `roundCap` and not before. When a
file is stale, have it reviewed again and record that round before opening the pull request.

## Recording the pull request

After the draft pull request is open, record it. `URL` is its address, `BRANCH` its head branch and `SHA`
the commit at its head:

```bash
node "$AUTO" record-pr --project-root . --kind spec --url "$URL" --branch "$BRANCH" --head "$SHA"
```

The step never calls GitHub and does not refuse on content; it warns when no spec file has a reviewed
pass, when the status is not ready, when `SHA` is not a commit in the checkout (fetch the pull request
branch first, or take the local ref in a handoff), and when a recorded spec file is missing from the head or differs there from the file
that was reviewed. Fix what a warning names, or name it in the pull request body. The state stays in the
spec phase, and its next action says the owner reviews and merges the pull request.

When the pull request has no URL yet (see "Direct push or local branch handoff"), leave `--url` out and
record the branch and its head:

```bash
node "$AUTO" record-pr --project-root . --kind spec --branch "$BRANCH" --head "$SHA"
```

`read-state` then names the pull request as `branch BRANCH`. When the pull request exists, run the same
command again with `--url URL`. For the same branch and head it completes the record and adds no second one.

When the owner has merged it, and where you hold `gh` credentials, read the pull request yourself
(`gh pr view` shows its merge commit), fetch the merged branch so that commit is in the checkout, and
record the merge. In a local branch handoff, ask the owner for the merge commit hash, fetch it or take a
local ref that the owner gives you, and record the merge. `SHA` is the merge commit:

```bash
node "$AUTO" record-pr --project-root . --kind spec --merged --merge-commit "$SHA"
```

This moves the state to the proof phase, where `/fvs:auto-execute` takes over. It refuses only a commit
that is not in the checkout. It warns when no open draft spec pull request was recorded, and for each
spec file the owner removed or edited in review; `spec-status` then labels those files `pruned by owner`
or `changed by owner in review`.

## Direct push or local branch handoff

A branch reaches the project's repository in one of two ways. Both end with the owner's pull request review.

- **Direct push.** The owner recorded a push destination at `/fvs:auto-init`. Push each branch with
  `node <FVS scripts folder>/fvs-auto-push.mjs --branch fvs/<name>`. The command refuses to push when no
  destination is recorded.
- **Local branch handoff.** The sandbox holds no credentials, and another party opens the pull request from
  a local branch. The owner skipped the push destination at `/fvs:auto-init` (`"pushDestination":"skipped"`),
  and that choice stands. Do not ask for a destination again, do not push, and do not call `gh`.
  - Name the branch and its head commit to the owner, and save the pull request body in a file for the
    owner or a publisher with credentials. Record the pull request without a URL (see "Recording the pull
    request").
  - Feedback arrives in the conversation: the owner or the publisher relays the review comments. A change
    that the owner made to the branch shows as a local ref or a fetched commit, which `git log` and
    `git diff` read.
  - The owner tells you the merge commit. Make it a local ref or fetch it, and record the merge as usual.

## When the owner requests changes on an open draft PR

The owner asks for changes in the pull request review or in the conversation. Rework the same pull
request. Do not open a second one.

1. Read all the feedback: the review threads and inline review comments, the general comments and any
   change the owner made to the branch. Where you hold `gh` credentials, `gh pr view --comments` and
   `gh pr diff` read the general comments and the diff. The inline comments and review threads need read-only
   `gh api` calls to the pull request's `comments` and `reviews` endpoints (GET only). In a local branch
   handoff, the owner or the publisher relays all of it in the conversation, inline comments included, and
   `git log` and `git diff` on the local refs show the owner's changes. Note each request in the owner's
   words.
2. Give each request to the author or a worker in a brief that names the branch, the files and the exact
   change. A fresh reviewer reads every changed spec file again, and you record that round.
3. Commit the fix locally as new commits on the same branch, and do not push yet. Run the checks on the new head: the
   spec check for a spec pull request, the build check for a proof pull request (`auto-execute.md`). When the
   change went through "The bounded review-fix loop", two more things come before any pull request publication
   or update: the declaration freeze gate passes on this head, and the final independent host review of this same
   head passes. Nothing is pushed and no body is edited until all of these pass. A new commit needs all of them again.
4. Push the commits with the push command or, in a local branch handoff, leave them on the local branch and
   name the new head to the owner. Never rewrite the history the owner has already read. Record the new head
   with `record-pr`.
5. Update the pull request body so that it matches the new head: what changed, the rulings, the rounds
   held and the counts. Replace the old claims, so that none of them is stale. In a local branch handoff,
   save the new body in a file for the owner or the publisher.

Only the owner comments, reviews, marks the pull request ready and merges. The agents answer the owner in
the conversation and never post on GitHub.

## The bounded review-fix loop

Step 3 of the pipeline writes the statements. Use this loop once statements have an approved base commit and a
review finds something in them. Agents can then fix the findings inside the sandbox, and nothing else changes on the way.

**1. Start from a verified finding ledger.** It is one JSON file, outside the commit, for example under
`.formalising/`:

```json
{ "schema": "fvs/spec-findings-ledger", "schemaVersion": 1,
  "freezeBase": "<full commit id>", "baseTreeSha": "<git rev-parse FREEZE_BASE^{tree}>",
  "roundCap": 3, "evidenceDigest": "<sha256>",
  "findings": [{ "id": "F-1", "severity": "BLOCKER", "status": "active",
    "file": "formal/proofs/Proofs/Ledger.lean", "declaration": "ledger.settle_spec",
    "requestedAction": "State the total after the call.",
    "ruling": { "by": "owner", "decisionId": "D-1", "domain": "technical-spec-edit",
      "scope": "the postcondition of settle", "kind": "spec-edit", "at": "2026-12-01T09:00:00Z" } }] }
```

- `freezeBase` is the approved base commit, and `baseTreeSha` is its tree.
- An id `F-<n>` never changes and is never used again. The severity is `BLOCKER`, `MAJOR` or `MINOR`, and the
  status is `active`, `resolved` or `open`.
- `file` is the path from the root of the repository, with `/` between folders. `roundCap` is a whole number from 1 to 100.
- `ruling` is `null` until the owner or a council decides. Every ruling names its `domain`. A council rules only in
  `technical-spec-edit`; `intent-modelling`, `security-classification`, `github-write` and `review-waiver` are the
  owner's. `at` is a time in UTC.
- The `kind` says what the ruling allows. Only a `spec-edit` lets the named declaration change, in
  `technical-spec-edit` or, by the owner, in `intent-modelling`. A `keep-open` keeps the finding for the round cap. An
  `intent-clarification` is an answer of the owner in `intent-modelling`; to change a statement because of it, the
  owner also gives a `spec-edit`.
- `evidenceDigest` is the SHA-256 of the canonical JSON (sorted keys, no spaces) of `freezeBase`, `baseTreeSha`,
  `roundCap` and `findings`. When it is wrong, the gate prints the digest that the content gives.

The digest shows a change made by mistake. It does not stop a worker that writes itself a ruling, because whoever writes the
file can compute the digest again. Only a ledger that the host pinned is evidence (`auto-seats.md`, "The declaration freeze on the host").

**2. Fix, build, and run the declaration freeze gate.** Fix the active BLOCKER and MAJOR findings. Edit only a
declaration that an active finding names and that has an owner or council ruling. Commit, then run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/fvs-build-check.mjs" --project-root "$ROOT" --commit "$SHA" --spec-only \
  --freeze-base "$FREEZE_BASE" --findings-ledger "$LEDGER"
```

The gate compares the Lean files of the two commits byte for byte, before the build and without it. A changed space
or comment in any other declaration fails it, and so does a change to the imports, the `open` lines or the comments
between declarations, a declaration or file that was added, deleted or renamed, or a marker `open: F-<n>` that does
not match the ledger. `freeze` in the JSON lists each problem. Keep to these rules:

- A `recall` is a declaration of its own. To change a statement, have one finding for the theorem in the proof file and
  one for its `recall` in the spec file. A rename needs a finding for the old name and one for the new name.
- Write new comments inside the declaration. A new import or `open` needs a new approved base.
- Blank lines around declarations count too. Put a new declaration on a blank line that is already there, and when you
  delete one, leave the blank lines around it.
- One declaration holds one command. The gate stops with `ambiguous-declaration-boundary` when a ruled or open
  declaration has another command inside it, indented or not, at the freeze base or at the head.
- Two Lean or build configuration files whose paths differ only in case fail the gate.
- A finding whose fix is in the commit stays `active` while the ledger has this `freezeBase`. Mark it `resolved` when a
  new approved base holds the fix.
- A MINOR finding, a finding without a ruling and a ruling that is not a `spec-edit` allow no edit.

**3. Have the change reviewed blind.** A fresh adversarial reviewer seat, a strong model at `high` or `xhigh` effort,
reads the delta since `freezeBase` from scratch, with the Rust source and "The reviewer's contract", and without the
author's session history or arguments. New findings get new ids.

**4. Verify on another provider.** A verifier on a different model provider than that reviewer checks every new
BLOCKER or MAJOR finding and every active earlier finding of the ledger, each against the source. This step fails
closed. When the sandbox has no second provider, ask the host to run the seat outside the sandbox
(`fvs-auto-boundary.mjs`, a `seat-request` as in `auto-seats.md`, with the `ledgerSha256` that the owner saved on the host
and the `findingIds` to check), or stop for the owner. The loop never falls back to the same provider,
and a round without this check does not count as clean.

**5. Repeat up to the round cap, then stop.** Repeat fix, gate, blind review and verification until the verifier
confirms that no BLOCKER or MAJOR finding is left. `roundCap` in the ledger limits the rounds, for example 3, the
default of step 3 of the pipeline. Where the owner set another cap, that cap counts here and when you record the
rounds. At the cap:

1. Keep each intended statement as it is at `freezeBase`, with `sorry` as its proof. Do not weaken it and do not drop it.
   A definition, a structure or another declaration without a proof stays as it is at `freezeBase`, and needs no `sorry`.
2. Set each unresolved finding to `open`, naming the declaration (for a statement the theorem in the proof file, not its
   `recall`), and put its marker once, on a line of its own, in the docstring of that declaration: `open: F-<n>`. This is
   the one edit that an open finding allows, and no other byte may change with it. A declaration without a docstring gets
   `/-- open: F-<n> -/` on the line above it. A half-made fix goes back out, unless another active finding with a ruling covers it.
3. Run the gate again. Every open finding needs its marker, and every marker needs its open finding.
4. Put the open findings in the pull request body, and paste the output unchanged:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/scripts/fvs-auto-bundle.mjs" rulings --project-root . --notes "$NOTES" --findings-ledger "$LEDGER"
   ```

Then stop. Do not start another round, and do not raise the cap yourself.

**6. Leave to the owner what is the owner's.** Questions of intent and modelling go to the owner, or first to a
council that prepares the question. A council is a group of reviewers that the owner lets rule on technical statement
edits. Approval of intent and modelling, the security classification of a finding, GitHub writes and waivers of a review rule
stay with the owner alone, and the ledger refuses a council ruling on them.

A clean loop is not an approval. The final independent host review is mandatory, also when the loop stopped at the cap:
outside the sandbox, the host runs one more fresh review and the freeze check on its own Git objects
(`fvs-auto-boundary.mjs verify-freeze`) before any pull request update is approved or published. For a request with a
`declarationFreeze` claim, the boundary enforces this: without a `final-host-review` seat that passed at the very head
commit, it refuses the approval (`final-host-review-required`).

## Step 3: Run the pipeline, then report

Run the pipeline above for the recorded scope, then print:

```
FVS >> AUTO-TOP-SPECS

State:            {recorded choices, extraction status, items listed, files authored and reviewed}
Next action:      {nextAction, or the owner's review of the spec pull request}
Pending decision: {pendingDecisions, or none}
Spec PR:          {draft pull request URL, or not opened and why}
```

Without the orchestrator or the recorded state, report and stop; write nothing and dispatch no agent.

</process>
