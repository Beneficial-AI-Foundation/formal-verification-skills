<purpose>
Extract the revision and configuration recorded by auto-init through the shared aeneas-extract in
translation-patch mode, then record the result, the externals record and the regeneration
instructions. `scripts/fvs-auto.mjs record-extraction` derives the extraction status itself: a
caller cannot state success, so a failed extraction is never recorded as success.
`record-externals` validates every boundary record and refuses to drop one. Extraction success is
not a proof.
</purpose>

<process>

## Step 1: Locate the engine and read the recorded setup state

```bash
AUTO="${CLAUDE_PLUGIN_ROOT}/scripts/fvs-auto.mjs"
PATCH_ENGINE="${CLAUDE_PLUGIN_ROOT}/scripts/fvs-extract-patches.mjs"
node "$AUTO" read-state --project-root .
```

This command needs an agent session in the project checkout; FVS checks for no particular development
environment. The writer and reviewer seats of the extraction run as children of this session, or through
another runtime's command-line client or a worker session of your environment (`aeneas-extract.md`, seat
routing).

Read the `code` field: `no-state` -> stop and point to `/fvs:auto-init`; `malformed-state` or
`malformed-externals` -> print `message` and `nextStep` verbatim and stop, except when `nextStep` says to
run `/fvs:auto-extract` again: the only fault of the state is then the recorded extraction, which cannot
be read, and Step 4 replaces that one record (it says what is kept). The refusal does not carry the
choices, so read them from the state file it names in `file`, which still reads apart from the extraction.
On `ok`, or in that case, take the recorded `state.choices.source` (revision and configuration) and
`state.choices.scope`.

## Step 2: Check the checkout and the mode

Resolve the crate root (`CRATE_ROOT`) from the argument, or ask for it. Quote every path and refuse
one with shell metacharacters. Then:

```bash
node "$PATCH_ENGINE" check --project-root "$CRATE_ROOT" --format json
```

The checkout does not have to sit at the recorded revision. A later commit, such as one that holds the Lean
output and the translation patches, may stand in for it. `record-extraction` (Step 4) compares the two whole
trees by path, mode and content, and records both commits. A difference counts only in these places:

- a file under one of the extraction inputs (the files the Rust build reads);
- a build file anywhere in the repository, a sibling workspace member's included: `Cargo.toml`,
  `Cargo.lock`, `build.rs`, `rust-toolchain` or `rust-toolchain.toml`, and `.cargo/config` or
  `.cargo/config.toml`.

The crate's own `translation-patches/` folder is left out, because the manifest binds each patch by its
hash. The lock gets its own rule. If the recorded revision tracks a `Cargo.lock`, the copy must have started
from that exact file. If the revision tracks none and a later commit stands in for it, the extraction itself
must have generated the lock, or have run without one: a lock that sat in the working tree but in no commit
is in neither tree, so equal trees say nothing about it. When the inputs differ, or the lock rule fails, the
extraction is recorded as failed, and the record names the files or the reason. When git cannot compare the
trees, the exact-commit rule stays: the checkout must sit at the recorded revision. Never check out, reset
or stash anything yourself. If the inputs differ, ask the owner to bring them back to the recorded revision,
or to change the revision through `/fvs:auto-init`.

- `check` code `ok`: translation-patch mode; continue.
- `legacy-mode`: stop. The auto track extracts through translation patches only; the owner
  migrates explicitly as `extraction-patch-migration.md` describes. Never migrate here.
- `mixed-mode` or any other code: print the result's `message` verbatim and stop.

### The crates of the repository, and the lock

List the crates of the repository before extracting (read-only, nothing is written):

```bash
RELEASE_DIR="<the release directory of the recorded Aeneas/Charon setup>"
node "$PATCH_ENGINE" crates --project-root "$CRATE_ROOT" --release "$RELEASE_DIR"
```

With more than one crate that has a library, the extraction covers several crates. Every one is a
target unless the agreement (`targets`, recorded by `/fvs:auto-init`) lists it as a non-target, which
only the owner decides; the answer's `order` gives the crates with providers first. The same result
names the `inputs` a copy needs and the symbolic links under them. A link the build certainly reads
(a manifest, lock, build script, toolchain or cargo configuration file, a Rust source file, anything
under `src`, or an input itself) is named in `links` and refused: the owner replaces it with the
content, or leaves its crate out. Every other link (the C headers a crate generates, say) is also
refused, because a build script or an `include_str!` may read a link of any name and fall back silently
when it is missing; the owner lists it in `extraction.unreadLinks` as a link the build does not read.
`proposedUnreadLinks` holds that list ready to adopt (each link, its target, a reason, and whether its
crate has a build script); show it to the owner and write it to `extraction.unreadLinks` only after the
owner's yes. A listed link is not copied, and the copy's manifest records it as `source.links` with its
target and reason. When the project has no
`Cargo.lock`, or its lock does not match the patched manifests, the owner agrees to
`--lock update --release "$RELEASE_DIR"` for the copy: the lock is made inside the copy, never in the
checkout, and its hash and origin are recorded. The lock stays in `"$OUT/tree/Cargo.lock"`: `OUT` is
in the evidence directory (`$HOME/.fvs/extractions`, or `FVS_EVIDENCE_DIR`), and the whole attempt
directory is kept for as long as the extraction record that cites it.

When the repository is much larger than its targets, `trim-workspace --project-root "$CRATE_ROOT"
--release "$RELEASE_DIR" --keep <the target crates>` prints, and writes nothing, the patches that cut
the workspace down to the targets and what they need by path, with the crates left out, the size of
the test-only ones (`--dev-dependencies drop` removes those), the `extraction.inputs` the trimmed
copy needs, and the links under them (`links`, `proposedUnreadLinks`, as in the `crates` answer above;
the owner's yes covers listing them in `extraction.unreadLinks`). Show it to the owner. Only the owner's yes installs the patches and writes those inputs;
this track never installs them on its own, and the crates left out are recorded as `dropped` in the
spec (`aeneas-extract.md`, "A workspace larger than the verification targets").

## Step 3: Hand off to the shared extractor

**Where the evidence goes.** Every attempt writes its copy, logs and records under `$HOME/.fvs/extractions`, or
under the folder that `FVS_EVIDENCE_DIR` names. On a machine with a small home volume, set `FVS_EVIDENCE_DIR`
before the extraction. The patch engine's `--out` option names the attempt's own folder. Keep it outside the
checkout, and keep it for as long as the extraction record cites it.

Run `/fvs:aeneas-extract "$CRATE_ROOT"` with the recorded configuration (features, target and
extraction options) and scope. It keeps all of its own pre-flight, gates, ratification rule and
success oracle; nothing here relaxes them. Take three facts from its run-end summary: from the `Copy:`
line, `OUT`, the copy of the last cycle, and `BUILD_STATUS`, that cycle's real exit status (`255` when
the run stopped before the build); from the `Oracle:` line, `ORACLE`, the final success-oracle verdict
(`complete`, `refused` or `unknown`), and its reason. A green build is not a complete extraction: an
oracle refusal after a clean build (an unratified Category-B patch, a failed diff-to-record check) is
`refused`. When the summary has no `Oracle:` line, or the run stopped before the oracle ran, pass
`unknown`; never pass `complete` unless the summary says so.

### Auditing the translation patches

Every new or changed patch goes through an internal audit before a human is asked: a writer, then a fresh adversarial
reviewer on another model (`aeneas-extract.md`, Step 4a). A patch that changes the meaning of the code (Category B) then goes
to the installed council skill, when the owner configured one and delegated this at `/fvs:auto-init` (Step 5
there, "Council audit before the halt"). A requested change is a new proposal and a new audit, inside the attempt-cap.

Pause for the owner only when it is needed: a disputed or unresolved risk, a tie, an unavailable provider, or a change of scope or of the
observer set. With no council or no delegation, every Category B patch pauses for the owner's ratification, as before.

List every patch in the body of the pull request that carries the extraction, audited or not, so that the owner can overrule one:

| Patch | sha256 | Category | What changes | Why it is equivalent | Rounds | Ratified by | Open obligations |
|---|---|---|---|---|---|---|---|

Take the values from the patch headers, the gate packets and the review records. A Category A patch has "not needed" under
"Ratified by". Name each patch that was rejected or replaced, with the reason.

### Extracting several crates

For several crates, give the extractor one spec with a `crates` list (`aeneas-extract.md`, "Several
crates"). A workspace of several library crates always takes this form, even for one target (a `crates` list
of one, the rest `nonTargets` or `dropped`): the extractor refuses the single-crate spec on such a
workspace. One entry for each target crate with its own `publishDir` and `moduleRoot`, `nonTargets` for the
crates the agreement excludes (`dropped` for those left out of the copy; the attempt refuses a crate of
the workspace that is none of target, `nonTargets` or `dropped`), and, for each target that calls another target, a `stitch` entry naming
that target. Stitching makes the caller's Lean use the other crate's real translation; without it the
calls would be axioms in the caller's Lean, so publication of a crate that calls a target without a
stitch entry fails and the extraction is not recorded as succeeded. Use a
`substitutions` entry only to rename a name Lean cannot read (Aeneas writes a shadowed local as `len·`);
any other change to the translation is a patch of the Rust source, and a substitution never touches an
axiom, the name or type of a definition, or a Trusted file. The extractor runs the chain of each crate in
the `order` the attempt records, and the run-end summary still names one copy, `OUT`. A crate whose chain
fails fails the whole extraction; the others stay on disk as evidence.

Each `crates` entry names its Cargo package in its own `package` field, as `Cargo.toml` spells it (a hyphen is
fine there), and `crate` is the underscored name that Charon uses. The engine adds `--package` itself.

The multi-crate spec may also carry `cargoArgs`, `charonArgs` and `aeneasArgs` at its top level. Each crate
inherits them. A crate that has its own array of the same name uses that array alone: the two are not merged,
so repeat any shared argument in the crate's own array. `--package` is refused in either place, whether the
crate's own `cargoArgs` or the inherited top-level one, and the refusal names the field that carries it and
points to the `package` field.

Each tool takes a closed list of arguments, and the engine refuses any other. A flag that takes a value is two
separate entries of the array, as in `"--features", "std"`; the joined form `--features=std` is refused. The
refusal names the position and the class of the argument (override, url, key=value, path-override or
unsupported), never its value.

- `charonArgs` accepts `--no-code-duplication`, and `--sysroot` with the value `default` only. It also accepts
  `--opaque`, `--exclude`, `--include` and `--start-from`, each followed by an item path such as
  `my_crate::module::function` (names joined by `::`, with `*` allowed for the last one).
- `cargoArgs` accepts `--locked`, `--no-default-features`, `--all-features`, `--lib` and `--features` followed
  by a feature list. A spec for a single crate, with no `crates` list, may also carry `--package` followed by
  a package name.
- `aeneasArgs` accepts `-filter-trait-methods` and nothing else. Other flags, such as `-split-files`, are
  refused.

To read every error of a long extracted file, see "Reading a long output" in `aeneas-extract.md`.

## Step 4: Record the extraction

Record every attempt, success or failure:

```bash
node "$AUTO" record-extraction --project-root . --out "$OUT" --build-exit-code "$BUILD_STATUS" --oracle "$ORACLE"
```

Add `--oracle-reason "<reason>"` only when the summary gives a reason for a `refused` or `unknown`
verdict; leave the flag out otherwise. A blank reason is recorded as no reason.

- `recorded`: the script found a zero build exit, a `complete` oracle verdict, a prepared copy whose
  tree and restored source pass the engine's checks, extraction inputs equal to those of the recorded
  revision and no uncommitted input changes. The two declared inputs (build exit and oracle verdict) can only block success, never
  create it.
- `extraction-failed`: the attempt is recorded as failed with its `reasons`. Report them as the
  state; never retry by editing the record. An extraction over several crates also fails when crates
  depend on each other, and when a crate the owner verifies uses another crate the owner verifies
  without being stitched to it: its calls would be axioms in its own Lean, not the other crate's
  translation. The reason names both crates. Stitch the first to the second in the extraction spec and
  extract again, or, when the owner decides not to verify the second crate, record that decision in the
  agreement (`targets`) and run this step again.
- `no-state` or `malformed-state`: print `message` and `nextStep` and stop.

When this step replaces an extraction record that could not be read (Step 1), the result's `message` and
its `backup` field say so: the state file as it was is kept next to it as `state.json.<time>.bak`, and
nothing else in the state changes. Tell the owner where the backup is. FVS replaces an extraction record
this way only when that record cannot be read or is invalid, never one that reads, and it repairs no
other part of the state.

On a failure, skip Step 6 (the instructions describe a successful extraction) and still run Step 5
when boundaries are known, so no boundary is lost.

## Step 5: Write the externals record

Read the current record first (`.formalising/auto-fv/externals.json`, absent on a first run) and
resubmit every recorded boundary. Add one record for each new boundary:

| Kind | Where it comes from |
|---|---|
| `opaque` | functions the extraction leaves opaque (extraction options, A-opacity patches) |
| `external` | declarations Aeneas emits as external stubs (`*External*.lean` templates) |
| `handwritten-model` | models written by `/fvs:model-external` |
| `semantic-patch` | every translation patch classified Category B: a semantic change to an otherwise extracted function |

After a stitched extraction, these also need a record, each `open` until the owner decides:

- every item the stitching left as an axiom on purpose (`stitch[].assumed` in the run);
- every axiom that stitching made visible in a crate's statements and that is not Lean's standard: the
  provider crate's own opaque items (one Charon or Aeneas cannot translate, or the run declares
  `--opaque`), the standard-library and helper-crate axioms its translation still rests on, and the same
  external item when two crates each carry an axiom for it (both copies in one record);
- the items of a crate the owner chose not to verify.

An opaque item of a verified crate may be listed through its accepted externals record: that is a
disclosed assumption, not a black box. What is not allowed is a hand-written axiom that stands in for a
function the stitching translated, or a stale copy of one (for example the caller's own copy of a
provider function that stitching replaced): replace it with the provider's accepted theorem, or delete
it.

Each record holds `id` (stable across reruns), `kind`, `source` (`symbol`, and `commit`: the
recorded revision's commit), `model` (`symbol`, and `sha256` of the Lean file holding it),
`claimedBehaviour` (the exact behaviour assumed), `reason`, `affectedRoots` (`[]` until roots exist
in milestone 2), `evidence` (paths to the gate packet, the patch file or the model), `status` and
`decision`. A new boundary is `open` with `decision: null`.

A function the extraction loop could not patch is recorded as an `opaque` boundary, lifted from its
escalation record (`<extract_workspace>/<target>/escalations/<id>.md`), once the function is left
opaque and the extraction emits an external stub or axiom for it. `model` then names that Lean
declaration (`symbol`) and the `sha256` of the Lean file that holds it. A function with no such
declaration cannot be recorded here: it stays in its escalation record, and the run stays blocked
until the owner decides. The `reason` names the tool issue the function waits for, with the link, or
says `none found` (or `not checked` when the tracker could not be reached); the roots that reach it
stay in the escalation record, because `affectedRoots` is `[]` for now. `evidence` points to that
escalation record and to the known-issues record in the same workspace. The record stays `open`
until the owner decides: `assumption-accepted` (a limitation, never proof) or `blocked`.

Status changes only on a decision: `assumption-accepted` or `blocked` names who decided, when and
on what evidence (`decision: {by, at, evidence}`); accepting an assumption is labelled as a
limitation, never as proof. `correspondence-proved` is refused in this milestone: it needs checked
correspondence evidence, and checked correspondence receipt validation is not implemented yet. No
file path, hash, ratification packet or review link stands in for it, so keep such a boundary
`open`, `assumption-accepted` or `blocked`. A replacement model never closes an open obligation.

Run this as one command. A shell variable or a `trap` does not survive from one call to the next, so the
subshell below holds both. With `set -e`, a failing `mktemp` or `cat` stops the subshell at once, before
`record-externals` reads empty or cut-off input. Its `trap` removes the file when the subshell ends, also
when a step fails, and the exit status is the one of `record-externals`:

```bash
(
  set -e
  RECORDS="$(mktemp)"
  trap 'rm -f "$RECORDS"' EXIT
  cat > "$RECORDS" <<'JSON'
[ ...the JSON array of every record... ]
JSON
  node "$AUTO" record-externals --project-root . --input "$RECORDS"
)
```

- `recorded`: written.
- `record-loss`: the list dropped the boundaries in `lost`; add them back and rerun. A boundary is
  never deleted.
- `invalid-input`: fix the records named in `errors` and rerun.

## What the project does after stitching

Stitching changes which axioms the project's theorems rest on: the items it replaced leave the lists,
and the axioms the provider's own translation still rests on enter them. A project that pins those
lists (a checked message around `#print axioms`) must regenerate the pinned lists in its own Lean
project, as an ordinary change that is reviewed; this workflow never rewrites a pin in the project.
Each axiom that newly appears needs the externals record above. Hand-written Trusted axioms about a
function that is now translated are replaced by the provider's theorems or removed. Report these as the
next action; they are the project's work, not part of the extraction.

## Step 6: Write the regeneration instructions

First make sure the project root has an `aeneas-config.yml` recording `aeneas.commit` (the pinned Aeneas
commit), `crate.dir` (the crate root, relative to the project) and `aeneas_args.dest` (the directory Aeneas
wrote `translation.json` to). The resolver and probe-aeneas read those three keys; without them the profile
reports the extraction's provenance as unknown even though `translation.json` exists. Create or update
it only with the owner's agreement, and rerun the profile afterwards.

The optional API coverage probe reads two more settings. Set them when the owner wants the table
(`state.probe.mode` is `enabled` or `deferred`); the extraction itself needs neither:

- **`charon.cargo_args` in `aeneas-config.yml`.** Record the Cargo options that Charon was run with, such as
  the features, or `-p` and the package of a workspace. `probe-aeneas` reads this key, so that it looks at the
  same build as the extraction and can tell which package of a workspace is meant.
- **`defaultTargets` in `lakefile.toml`.** `probe-lean` builds and reads the libraries listed there (every
  `lean_lib` when the key is absent). Name the library that holds the generated Lean files and the ones that
  hold the specs and proofs: a library left out of the list is missing from the table.

```yaml
aeneas:
  commit: "<the pinned Aeneas commit>"
crate:
  dir: "crate"
charon:
  cargo_args: ["--features", "<feature>"]
aeneas_args:
  dest: "MyProject"
```

When `state.probe.mode` is `deferred`, settle it now, because the extraction gives the exact tuple: follow "Settle
a deferred answer after the extraction" in `auto-init.md`. The pinned installer covers a tested tuple only. For
another tuple the owner installs the newer tools and explicitly approves `--unverified` runs, or skips. A failure
here never undoes or blocks the recorded extraction: report it, and the later stages print the skip.

After a recorded success, write `.formalising/auto-fv/regenerate.md` from `read-state`: the crate
root, the recorded revision and its commit (`state.extraction.inputs.sourceCommit`), the
configuration, the ordered patches with their sha256 (`state.extraction.inputs.patches`), the
manifest sha256, and the steps: check out that commit with a clean extraction input set, rerun
`/fvs:auto-extract`, and compare the new record's patch list and source commit with these. For several
crates add the extraction spec (each crate's package, directory, `publishDir`, `moduleRoot`, `stitch`,
`substitutions`, and the non-targets), and the lock's origin and hash (`state.extraction.run.lock`):
a lock that was generated or updated is not in the checkout, so say where its copy is kept.

### The extraction pull request (snapshot and stacked modes)

In the standard mode the extraction is the first commit of the spec pull request. When the run mode is `snapshot` or
`stacked` (`run-mode` in `overrides`), it is a draft pull request of its own on a branch such as `fvs/extraction`, and
its body has the patch table of Step 3, the externals and the regeneration steps. Record it with:

```bash
node "$AUTO" record-pr --project-root . --kind extract --url "$URL" --branch "$BRANCH" --head "$SHA"
```

`read-state` shows it as `extractPr`. It changes no phase and accepts nothing. Leave `--url` out for a branch without
a pull request yet. Do not wait for its merge: `/fvs:auto-top-specs` starts from this branch.

## Step 7: Report

```
FVS >> AUTO-EXTRACT

Extraction:            {succeeded | failed: <reasons>} for revision {revision} ({K} patches)
Restored source:       {verify-restore ok | refused}
Crates:                {one crate | each crate with its status; stitched to which providers; non-targets and who decided}
Lock:                  {read | generated | updated} {sha256 prefix}; copy kept at {path}
Evidence:              tree check {ok | refused}; B patches ratified as aeneas-extract reported
Patch audit:           {A} Category A, {B} Category B: ratified by {owner | council under the recorded delegation}; {waiting for the owner, or none}
Obligations remaining: {open externals by kind, and the patches' open Obligations: lines}
Note:                  Extraction success is not a proof; no specification has been stated or proved.

State:            extraction {status}; externals {total} ({open} open, {assumption-accepted} accepted assumptions, {blocked} blocked)
Next action:      {nextAction from read-state}
Pending decision: {pendingDecisions, plus any boundary awaiting an owner decision, or none}
Project work:     {after stitching: regenerate the pinned axiom lists and add the externals records; or none}
```

</process>
