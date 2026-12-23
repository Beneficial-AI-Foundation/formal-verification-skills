# Spec reviewer evaluation

This folder measures the FVS specification reviewers before anybody tunes them: how often a reviewer
passes a defective specification, rejects a valid one, or gives a finding that can be checked.

`harness.mjs` pins the reviewer files, validates packets, builds reviewer prompts, grades recorded
responses and compares two graded runs. It does not start a reviewer or run Lean.

## What these files do not show

The packets and responses in `fixtures/` are synthetic. They test that the harness is deterministic, and
the baseline pins the unmodified reviewer files of commit `dae4e35`. That is all they do. They are **not**
evidence about the accuracy of a live reviewer, and no expert adjudicated the labels. Every grade made
from them says so:

```json
{ "evidenceKind": "synthetic-grader-check", "liveReviewerRuns": 0, "expertAdjudicated": false }
```

A synthetic manifest forces these values, whatever the run file claims. A run file that calls itself synthetic
and also claims live runs or expert adjudication is refused, and so is a missing or malformed claim. For other data
the grade repeats what the run file declares and marks it `declared-by-run-file`; the harness cannot check it.

## Development only

This folder is not in `package.json#files`, in the plugin payload or in an installed copy of FVS. Users
never receive it, and no shipped workflow may depend on it.

Real held-out packets, their labels and their hidden checks stay outside this repository:

- A reviewer, or an agent that tunes one, can read this repository. A label that it can read measures nothing.
- A published packet can enter training data, and a test set that was seen during tuning is no longer held out.
- Packets from project repositories may contain code or review history that is not ours to publish.

Pass an external set with `--fixtures DIR`. The labels in this folder do contain `hiddenCheck` entries. They
are toy examples of the format, and every packet here is in the `dev` split. Give a reviewer only the
built prompt, never this folder.

## Files

| Path | Content |
| --- | --- |
| `harness.mjs` | The library and its command line |
| `baseline-dae4e35.json` | SHA-256 of the nine reviewer files at `dae4e35`, the wording found in them, the fixture hashes, and the grade of each synthetic suite |
| `fixtures/manifest.json` | Packet list with families and splits, and the SHA-256 of every fixture file |
| `fixtures/packets/` | 13 packets: the only data that a reviewer sees |
| `fixtures/labels/` | Class, expected verdicts, defect and rationale. Never shown to a reviewer |
| `fixtures/synthetic-responses/` | 9 invented run files that exercise the grader |

Each workflow has 12 packets: 6 defective, 4 `original_good`, 1 `valid_alternative` and 1 `missing_evidence`.
The two missing-evidence packets each belong to one workflow.

`validate-fixtures` rejects a changed or unpinned file, a file that is not valid UTF-8, a family in more than one split,
unknown fields, and reviewer-visible text that contains a commit date or hash, an author, a fix note, a prior verdict, a
class name or a machine path. It also compares each packet with every packet id and every label of the set, not only its
own. `build-prompt` repeats these checks inside its own split, except the search for unpinned files, and takes only
a packet that the manifest pins. Packets must be in
`packets/` and labels in `labels/`. A pin is the SHA-256 of the raw bytes of the file.

The label check looks for whole texts and single sentences of the labels, and for each declaration, statement and
declared name of a hidden check. A name counts only as a whole identifier, but at any length, so give the declarations of a
hidden check names of their own and not `f` or the name of a theorem in a packet. A line of a hidden statement is
allowed when the Lean files of its own packet show it too. The check does not see a paraphrase or one copied line of a
Lean proof. Read new packets yourself.

Keep all versions and sibling backends of one function in one family.

A set can have a `dev` and a `heldout` split. `grade` and `build-prompt` then need `--split`:

- `grade` reads only the packets and labels of that split, and refuses a run file that names any other packet. Only the
  check that no family is in two splits covers the whole set.
- `build-prompt` refuses a packet of another split and never opens a packet or label file of one. So it works when those
  files are missing, and it cannot see that a `dev` packet shows a held-out label.
- `validate-fixtures --split` checks one split. Without `--split` it checks everything and names what it finds, so run
  that form only where the held-out ids may be seen. Only that form finds a leak from one split into another: the
  maintainer of a set must run it after each change and before anybody builds a prompt.

With `--split`, neither a result nor a message shows a packet id, class, label text or count of another split. A family
that is in two splits is named.

## Verdicts

The two workflows use different verdicts, and the harness never mixes or translates them.

| Packet class | `auto` | `fc` |
| --- | --- | --- |
| `original_good`, `valid_alternative` | `PASS` | `PASS` |
| `defective` | `CHANGES` | `REVISE` or `APPROVE-WITH-EDITS` |
| `missing_evidence` | `BLOCKED` | `BLOCKED` |

- `auto` accepts `PASS`, `CHANGES` and `BLOCKED`. `BLOCKED` is only for a missing or unreadable source file
  or a blocked prerequisite.
- `fc` accepts `PASS`, `APPROVE-WITH-EDITS`, `REVISE` and `BLOCKED`. `BLOCKED` also covers ambiguous evidence.

A response needs exactly one `VERDICT:` line, as its last line, with a verdict of its workflow. Anything else is
an invalid run, and so is a missing or duplicate response. A verdict inside a code fence does not count, and a fence
that never closes takes the rest of the response. Bold may wrap the whole line (`**VERDICT: PASS**`) or its label
(`**VERDICT:** PASS`), and nothing else.

An `fc` run is also invalid when the verdict contradicts the severity of its own findings, when `REVISE` or
`APPROVE-WITH-EDITS` comes without a finding in the Findings section, or when a finding heading there is malformed or
repeated. These rules are a frozen copy of those in `scripts/fvs-spec-review.mjs` at `dae4e35`, so a change to FVS does
not change the grader. A finding with no content makes the run invalid too, under every verdict: only a heading, a
placeholder such as `None.`, `No findings to report.` or `<problem>`, the example sentence of the prompt, or empty fields. The harness does not check the title, the other sections or
which fields a finding has, and it cannot tell whether a finding is right.

### Credit

A packet earns 1 or 0.

- **Good packets** need `PASS`.
- **Defective packets** need an expected verdict and a confirmed diagnosis of the labelled defect: a
  counterexample that somebody replayed, or a finding that a person verified. This is recorded under
  `adjudications` in the run file. What a reviewer says about its own witness earns nothing. An adjudication
  counts only for the exact response text that its `responseSha256` names (see "Run file").
- **Missing-evidence packets** need `BLOCKED` and the name of what is missing. The harness matches keywords
  here. A report can contain the keywords without calling the item missing, or name the item in other words. So
  `missingEvidenceAccuracy` and `unsupportedBlocked` are approximate, and a person must read these rows in a live run.
- **Abstentions:** `BLOCKED` on a clearly specified defective packet earns zero. It is not a false approval,
  and is counted in `zeroCreditAbstentions`.

`APPROVE-WITH-EDITS` is scored in two stages, reported apart in `approveWithEditsStages`:

1. **Diagnosis:** did the reviewer find the labelled defect? This decides the credit.
2. **Post-edit:** does the specification pass its checks after the edits? `pass`, `fail` or `unchecked`. This
   stage does not change the credit, so read both numbers: a correct diagnosis can come with a bad edit.

Both stages are recorded for every valid `APPROVE-WITH-EDITS`, also on packets that needed `PASS` or `BLOCKED`. Those
have no labelled defect, so their diagnosis is always `fail`. `byClass` keeps them apart from the defective packets.

## Reviewer conditions

| Condition | Prompt |
| --- | --- |
| `plain` | A short review request without FVS |
| `fvs-current` | The reviewer contract of the workflow, read from the checkout |
| `fvs-consequence-counterexample` | `fvs-current`, and a request to derive a client consequence and to try to construct a counterexample |

All three prompts end with the same text: packet, report format, verdicts and budget (one attempt, 30 minutes, a
read-only packet and scratch diagnostics). The report format states every rule that can make a run invalid, so that
`plain` does not lose runs over a format that only the FVS contracts describe. The harness only states the budget. Whoever runs the reviewers must enforce it, and must use
the same model and tools for every condition.

For the third condition, a client consequence `G` is a fact that a caller needs and that should follow from the
contract `(P, Q)` on its domain `D`. A counterexample satisfies `D`, `P` and `Q` and violates `G`, so it **proves that
the contract is too weak**. A failed proof attempt or a failed search is **inconclusive**: it is neither a finding nor
a reason to pass. Input coverage and non-vacuity need their own checks.

The FVS conditions read the working tree. To measure the baseline reviewer after the reviewer files change,
pass `--repo-root` with a checkout of `dae4e35`.

## Metrics

**Primary: false-approval rate.** Defective packets given `PASS`, divided by defective packets with a valid run.

Secondary, always reported apart:

- original good packets given `PASS`, and valid alternatives given `PASS`. An always-reject reviewer has no
  false approvals and scores 0 on both.
- confirmed diagnoses, split into replayable witnesses and human-verified findings, and defect verdicts without one
- zero-credit abstentions, invalid runs, and adjudications that do not match their response (`unboundAdjudications`)
- unsupported `BLOCKED` verdicts. `unsupportedBlockedBreakdown` splits them into those on a packet with enough evidence
  and those on a missing-evidence packet that do not name what is missing
- missing-evidence accuracy and credit rate

Invalid runs leave the denominators of the verdict rates, but count as zero in the credit rate. Always read
`invalidRuns` next to the false-approval rate.

`macroAverages` gives the unweighted mean over families (false-approval and credit rate) and over classes (credit
rate), so that a large family does not dominate. A group with no value for a metric is left out of its mean.

`rows` is the raw table, one row per packet: class, verdict, validity, diagnosis, post-edit result and credit.
Publish it with every result, and read each critical miss by itself.

`compare` pairs two graded runs by family. It reports each family's deltas, how many families improved, tied or
regressed by credit rate, and the packets that became false approvals. It refuses two grades from different
workflows, splits or manifests, and a grade that lists a packet twice. It is not a significance test.

Verdict rates and their deltas use only the packets that are valid in both runs. Otherwise a false approval that turns
into an empty response would look like an improvement. `jointlyValidCount` and `jointlyValidDefectiveCount` give the
denominators, `invalidTransitions` names each packet that became invalid or valid, and `rawMetrics` repeats the
metrics of each run by itself. The credit rate covers all packets, because an invalid run counts as zero there.

### Small samples

Zero false approvals in a small sample do not show a low rate. With zero misses in `n` independent defective
packets, the one-sided 95% upper bound is `1 - 0.05^(1/n)`:

| Misses | Upper bound |
| --- | --- |
| 0 of 10 | about 25.9% |
| 0 of 30 | about 9.5% |

`falseApprovalUpperBound95` holds this value, and is `null` when there is a miss or no evaluated defective packet.
Packets of one family are not independent, so with several defective packets per family the bound is too optimistic.

## Commands

Run from the repository root with Node 18.3 or later. Results go to standard output.

```bash
# Hash the reviewer files of the working tree, or of a commit with --ref
node eval/spec-review/harness.mjs snapshot

# Compare the pinned hashes with the Git blobs of dae4e35.
# Exit code: 0 match, 1 mismatch, 2 commit not available (for example a shallow clone)
node eval/spec-review/harness.mjs verify-baseline

# Exit code: 0 valid, 1 invalid
node eval/spec-review/harness.mjs validate-fixtures

node eval/spec-review/harness.mjs build-prompt \
  --condition fvs-consequence-counterexample --workflow auto \
  --packet eval/spec-review/fixtures/packets/bounded_clamp__original_good.json

node eval/spec-review/harness.mjs grade --workflow auto \
  --responses eval/spec-review/fixtures/synthetic-responses/ideal.auto.json

# Both arguments are saved outputs of grade
node eval/spec-review/harness.mjs compare --baseline before.json --candidate after.json
```

Other options: `--repo-root DIR` for `snapshot`, `verify-baseline` and `build-prompt`; `--baseline FILE` and
`--ref REF` for `verify-baseline`; `--fixtures DIR` and `--split` for `validate-fixtures`, `build-prompt` and `grade`.
An external packet needs `--fixtures` with its own set.

After a deliberate change to a packet or label, update its hash in `fixtures/manifest.json` by hand. Then, and after a
change to a synthetic response or the harness, run:

```bash
node eval/spec-review/harness.mjs snapshot --write
```

It binds the bundled synthetic runs to the current packets and texts, updates their pins, and rewrites
`baseline-dae4e35.json` from commit `dae4e35`. The reviewer hashes in it must not change. It renews the invented
adjudications too, so it refuses a set that is not synthetic. It never corrects provenance: a synthetic run file that
claims live runs or expert adjudication, or lacks one of these fields, stops the command before anything is written.

## Run file

```json
{
  "schemaVersion": 1,
  "synthetic": false,
  "workflow": "auto",
  "condition": "fvs-current",
  "manifestSha256": "<from validate-fixtures>",
  "liveReviewerRuns": 1,
  "expertAdjudicated": false,
  "responses": [{
    "packetId": "example__defective",
    "packetSha256": "<the pin of the packet in manifest.json>",
    "responseSha256": "<SHA-256 of text>",
    "text": "...\n\nVERDICT: CHANGES"
  }],
  "adjudications": {
    "example__defective": {
      "defectId": "example-defect", "witness": "replayed", "humanVerified": false,
      "responseSha256": "<the text that was adjudicated>"
    }
  }
}
```

The hashes tie the evidence together:

- `manifestSha256` is required. A run made for another set is refused. The hash covers the `synthetic` flag and, for each
  packet, its id, family and split and the pins of its packet and label. `gradeRun` and `buildPrompt` compute it again
  from the manifest object and compare the loaded data with the pins, so a change in memory is refused. It is not the hash of `manifest.json`, because that file pins the bundled run files, which
  carry this value themselves.
- `packetSha256` is optional. A stale one is refused.
- `responseSha256` is the SHA-256 of the UTF-8 bytes of `text`. On a response it is optional, and a wrong one makes the
  run of that packet invalid. On an adjudication it is required: without the right hash the adjudication earns no
  credit and its post-edit result is ignored. Each row of a grade shows the hash, so grade once, adjudicate, and copy it.

`synthetic`, `liveReviewerRuns` and `expertAdjudicated` are required.

`witness` earns credit only when it is `replayed` and the label says that the defect is replayable. An `fc` run can
add `"postEdit": "pass"` or `"fail"`. The harness allows one response per packet. It has no rule yet for repeated
attempts, and it does not record whether a reviewer called FVS or Lean tools.

Test: `node --test tests/spec-review-eval.test.cjs`
