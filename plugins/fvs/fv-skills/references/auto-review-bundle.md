# Pull request trust and ruling sections

<overview>
The script `fvs-auto-bundle.mjs` has two commands: `trust` writes the trust section of a proof pull
request body, and `rulings` writes the ruling list of a spec pull request body. Both read the run records.
</overview>

## Pull request trust section

The same script writes the trust section of a proof pull request body from the run records. It is
text for people. By default it prints to stdout and writes no files; with `--full-out FILE` it
exclusively creates that new file (never overwriting an existing file and never modifying run
records). It never calls GitHub and carries no proof, acceptance or dispatch authority.

```text
node <installed-scripts>/fvs-auto-bundle.mjs trust --project-root DIR --commit SHA [--notes FILE] [--format markdown|json] [--full] [--full-out FILE]
```

Run it after the build check has written its receipt for `SHA`, and paste the markdown into the body
unchanged. Do not write the trust text by hand: the counts and labels in a hand-written section have
been wrong. An exit status other than 0 means no section was written; the refusal is JSON with a
`code`. A refusal is not a warning to paste around.

Inputs, all under `.formalising/auto-fv/`:

| Record | What the section takes from it |
|---|---|
| `build-check/SHA.json` | The commit, the verdict label and each statement's `#print axioms` list. The receipt must be the one for exactly `SHA`. A statement that was not built adds nothing to the counts and is named. The receipt counts as an acceptance only when the engine counts it (its version, the Lean-level comparison, the externals records it relied on and the Lean checks of stitched files, as `read-state` judges them): otherwise the axiom lists are still shown, but the section says `Build check: not accepted (REASON)` and never that the build check accepted the commit. |
| `externals.json` | Every boundary record with its kind, status (`open`, `assumption-accepted`, `blocked` or `retired`) and decision. A missing file is refused when a statement rests on an axiom beyond Lean's three. |
| `specs.json` | The current review verdict per spec file, what the owner changed in review, the recorded proof pull request head and the recorded merge. Whether a spec file changed since its review is judged on the file as git holds it at `SHA`, not on the checkout. When the checkout does not hold that commit, the section says that it did not check. A proof pull request may change the axiom guards in a spec file, so a `CHANGED SINCE REVIEW` line is a fact for the reader to weigh, not a refusal. |

The section holds:

- the commit, the verdict label, the recorded proof pull request head and, if there is one, the
  recorded merge. Only a head that differs from the commit is flagged. The section never reads the
  published head: it says so, so compare the three (accepted, recorded, published) yourself;
- counts that come from one pass over the records: statements built, records by status, and the
  distinct axioms split into Lean's standard three, axioms an externals record names and axioms no
  record names;
- a reviews table with each spec file's verdict, and beside it the open owner questions and the
  changes to the reviewer's brief. A statement of what a pass means sits above it: the statement
  was reviewed and approved, which is not a proof and not acceptance;
- a records table with each record's layer, status and decision and the number of statements whose
  axiom list it is in;
- the axioms no record names, listed in full, and a per-statement table.

How the join works. A record's model symbol is matched against each axiom name. It may hold several
Lean names, a `*` glob, a brace group such as `impl_hacl.{Sha256, Sha384}` and remarks in
parentheses. A receipt axiom name has no Lean project root segment, so after trying the full
pattern first, a symbol also matches in shortened forms with at most three leading literal prefix
segments removed (every stripped segment must contain no `*`). A shortened form is kept only while
its first remaining segment is literal and at least two literal segments remain, so `X.new` never
becomes bare `new`, `Trusted.*` never becomes bare `*`, and `A.*.B.c` never strips into a wildcard
to become `*.B.c` or `B.c`. Every form is anchored at both ends on segment boundaries, and a pattern
with no literal character matches nothing. Exact names outrank globs at the same strip depth, and
shorter strips outrank deeper ones. An axiom that no record matches stays in the "no record names"
list. That
list is expected to hold hand-written axioms, because the registry records the boundary they
describe, not each axiom. The section never says that a proof does not use an axiom: an axiom list
shows what a statement can reach through the extracted code, not what its proof uses.

Layers come from the record's kind and, for an external function, from the crate its source symbol
names. They never come from the record's id:

| Layer in the section | Record |
|---|---|
| accepted translation patch | kind `semantic-patch` |
| hand-written model | kind `handwritten-model` |
| project function left opaque | kind `opaque` |
| standard-library function without a model | kind `external`, source crate `core`, `alloc` or `std` |
| dependency crate assumed correct | kind `external`, any other source crate |

A project's agreement may call some layers by its own labels (for example A1 for the translation
and A2 for assumed-correct dependency crates). The section uses the plain names above. The
translation (Aeneas, Charon and the Lean backend) is trusted by every statement and is stated once.
A patch changes generated code and is not an axiom, so the records table shows no per-statement link
for it. An open or blocked record is shown next to every spec file whose statements reach it.

### Opaque passthroughs

A theorem whose docstring carries the label `opaque-passthrough` proves only thin translated logic, such as
forwarding or dereferencing. Its main postcondition comes from a contract that the theorem assumes for an opaque
callee. That contract is a hypothesis, so it does **not** appear in `#print axioms`, and the trust section
cannot count it. The person or agent who writes the pull request body states the count, outside the pasted section:

- In the **spec** pull request, give two numbers: the `opaque-passthrough` theorems, and the other statements.
  List each passthrough with its opaque callee and the contract it assumes.
- In the **proof** pull request, report the same two numbers for the proved theorems. Never add passthroughs to
  the count of proved logic.

Take the numbers from the docstring labels, not from memory. For example, "40 theorems proved: 34 about
translated logic, 6 `opaque-passthrough`".

For the spec pull request, `rulings` prints the claims that need a ruling before any proof starts:

```text
node <installed-scripts>/fvs-auto-bundle.mjs rulings --project-root DIR [--notes FILE] [--findings-ledger FILE] [--format markdown|json] [--full] [--full-out FILE]
```

It needs only `externals.json`. With `--findings-ledger FILE` it also lists every finding that the review-fix loop left
`open` at its round cap, under "Open review findings (at round cap)": the id, the severity, the declaration and its file, the requested
action and any ruling (`openFindings` in the JSON). The ledger is refused when it is malformed or its `evidenceDigest`
is wrong. The command does not compare it with a commit; the declaration freeze gate does (`auto-top-specs.md`,
"The bounded review-fix loop"). Each open record is listed with its layer, the behaviour it
assumes, why it has no model, the claims the caller names for it and the owner's four choices (accept
it as a named assumption, have it modelled, narrow the claim, block it). A record with no claim named
reads `NOT STATED`. The list is as complete as the records are: a function that no record names is
not in it, so the reviewers confirm that each external function a statement reaches has a record
before the pull request opens. The list records no ruling. After the owner rules, the orchestrator
records the decision with `record-externals`.

## API coverage

Both pull request bodies can carry an **API Coverage** table. It is optional and is not part of the trust
section: `fvs-auto-bundle.mjs` does not write it. It comes from `fvs-probe-inventory.mjs coverage --format
markdown`, which joins an extract of `probe-aeneas` with `translation.json` (`auto-top-specs.md`, "API
coverage"). Make it at the head commit of the pull request that it goes into, and paste it after the ruling list
or the trust section, unchanged. Reading it:

- `trusted` in a probe extract means **opaque/assumed, not proved**. The table counts it in the
  `Opaque/assumed, not proved` column. Never count it as verified.
- An `UNVERIFIED` note gives its reason: an untested toolchain, an opt-in run, or no receipt of a verified run
  (`--run-receipt`). A receipt is a plain file, so a table without the note is a record and not a proof.
- A `DEGRADED` note says that the Rust call graph is incomplete, so a count can be too low. An `EMPTY` note says
  that the extract holds no Rust function. Keep every note with the table.
- The `Proved` row counts a translated function only when its primary spec theorem is verified. An opaque or
  missing function is never in it.
- The table is information for the reviewer. It accepts no statement and no proof, and it replaces neither the
  axiom lists nor the build check.

When there is no table, write one line in its place and keep the list from `translation.json`:

```text
API coverage probe: skipped (<reason>)
```

Let the script write that line, and paste its output unchanged:

```text
node <installed-scripts>/fvs-probe-inventory.mjs skip-line --project-root DIR [--reason-file LOG]
```

The reason is the recorded one (`state.probe.reason`). With `--reason-file` it is the last line of `LOG`, the saved
stderr of the refused or failed run. Both are untrusted text, because a log can hold what the project's code
printed. Never paste a recorded reason or a line of a log into a pull request body yourself. The command makes it
one short line of code text, in which links, images, HTML, backticks, `@` mentions and issue references (so also
closing keywords such as `Fixes #12`) do nothing.

## Bodies that cross the sandbox boundary

In the opt-in `experimental/v1` boundary mode (`fvs-auto-boundary.mjs`; `auto-seats.md`, "Sandbox-to-host boundary
(experimental)") the pull request body travels as the `body` of a `pr-request`. Paste the sections above into it
unchanged, as in the direct route. The preview shows the whole body as an `Untrusted Sandbox Claim`, the trust section
included, because the host did not write it: it checks the commits, the added lines and the markers, and labels a build
result `sandbox-claimed`. The host reads Git objects only. Never run the build check or Lake on the host to confirm the
trust section, because a build runs the sandbox's code there. The section stays unverified until the owner accepts it, or
until a separate, isolated build environment builds the same commit and its receipt agrees. The owner's approval covers the exact body, so any later change, also a
regenerated section, needs a new preview and a new approval. Never put the text of a held counterexample report in a body.

## Size of the text

The default markdown of both commands stays within 45 KB (45,000 bytes), so a pull request body can hold
it. When the text is longer, the command shortens optional detail, tier by tier, and says how many items
it cut. In the trust section the per-statement table shrinks first, to one row for each spec file. The
command never cuts what the owner must see: the records that are open, blocked, or retired while a
statement rests on them, the axioms no record names, the statements that were not built and the flags. If
those parts alone are over the limit, the command stops with `bundle-too-large` and names two options:

- `--full` prints the complete text.
- `--full-out FILE` writes the complete text to a new file and prints the compact text. It never
  overwrites a file. If even the compact text is over the limit, it prints a short notice with exact
  counts and points to the file.

`--format json` is not bounded.

## Retired records

A record with status `retired` is counted as retired. A retired record that a statement still rests on is
listed as `retired, still in an axiom list: UNRESOLVED`. A retired record that the current extraction
does not show as gone is treated as open, and the text gives the reason.

The notes file holds what no run record does. The reviewers' briefs and the owner's questions live
in the orchestrator's conversation, so the orchestrator states them:

```json
{
  "schema": "fvs/auto-pr-notes",
  "schemaVersion": 1,
  "reviews": {
    "formal/specs/Specs/Hmac.lean": {
      "ownerQuestions": ["Should a cumulative-limit overflow panic or return an error?"],
      "briefChanges": ["Round 2: the reviewer was told not to fail the file for the open question above."]
    }
  },
  "claims": { "record-id": ["the exact claim in plain words"], "other-record-id": [] }
}
```

An empty list is the caller's statement that there is none: for a spec file's `ownerQuestions` or
`briefChanges`, and for a record in `claims`, where it says that no claim rests on the record (shown as
`none (stated by caller)`). A spec file with no entry reads
`NOT STATED` and its pass is shown as `PASS, qualifications NOT STATED`, never as a plain `PASS`.
Every pass that a brief change, an open question or an owner change in review qualifies shows as
`PASS, qualified`. A notes file that names a spec file with no recorded review, or a record that
`externals.json` does not hold, is refused. The `claims` entries are used by the ruling list, not by
the trust section, and the `reviews` entries are used by the trust section, not by the ruling list.
