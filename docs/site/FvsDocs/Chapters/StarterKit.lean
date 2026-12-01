import Verso
import VersoManual
import VersoBlueprint

open Verso.Genre
open Verso.Genre.Manual
open Informal

#doc (Manual) "Copy-Paste Starter Kit" =>
%%%
shortTitle := "Copy-Paste Starter Kit"
file := "starter-kit"
tag := "starter-kit"
htmlSplit := .never
%%%

Everything on this page is an optional reference template. FVS core stays ADE-agnostic and requires
none of these skills or prompts. Copy and adapt what fits your machine and IDE.

# Sandbox setup skill (Docker `sbx` + Orca example)
%%%
tag := "starter-sandbox"
%%%

Point your host coding agent at the standalone template in
[docs/examples/sandbox-setup-skill/SKILL.md](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/docs/examples/sandbox-setup-skill/SKILL.md)
([README](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/docs/examples/sandbox-setup-skill/README.md)).
It isolates autonomous agents in `.sbx/repo`, puts worker worktrees in `.sbx/worktrees`, runs a
credential preflight before mounting host `.git` read-only (stopping for a sanitized mirror if
`sbx secret ls` or `.git/config` carries credentials), runs `sbx setup ssh` on fresh hosts, and
stops at human approval gates (`sbx env create`, agent logins, and Orca SSH host setup).

Safe `.sbx/` preparation on the host (fail-fast `set -euo pipefail`, exclusive `mkdir`, credential-free
clone URL, fresh clone verified; use the exact same `HOST_GIT_RO` path for both the `host` remote
below and the read-only `additionalWorkspaces` mount in `sbxenv.yaml`, and limit host `git` inside
`.sbx/repo` strictly to this initial trusted setup before the sandbox starts):

```
set -euo pipefail

PRIMARY="/absolute/path/to/your/repo"
# Use "$PRIMARY/.git" only if the Section 1 preflight passed; otherwise point to
# your sanitized read-only bare mirror and mount this exact same HOST_GIT_RO path
# read-only in sbxenv.yaml additionalWorkspaces.
HOST_GIT_RO="$PRIMARY/.git"
test -d "$HOST_GIT_RO"
test ! -L "$HOST_GIT_RO"

CLONE_URL="$(git -C "$PRIMARY" remote get-url origin)"
test -n "$CLONE_URL"
if grep -E '://[^/@]+@' >/dev/null <<<"$CLONE_URL"; then
  echo "Refusing credential-bearing URL" >&2
  exit 1
fi

test ! -L "$PRIMARY/.sbx"
test ! -e "$PRIMARY/.sbx"

mkdir "$PRIMARY/.sbx"
mkdir "$PRIMARY/.sbx/worktrees"
mkdir "$PRIMARY/.sbx/handoffs"
mkdir "$PRIMARY/.sbx/handoffs/pr-requests"

test ! -e "$PRIMARY/.sbx/repo"
git -c core.hooksPath=/dev/null clone --origin origin \
  "$CLONE_URL" "$PRIMARY/.sbx/repo"
test -d "$PRIMARY/.sbx/repo/.git"
test ! -L "$PRIMARY/.sbx/repo/.git"

# Initial trusted setup only; never run host git in .sbx/repo once started
git -C "$PRIMARY/.sbx/repo" -c core.hooksPath=/dev/null \
  remote add host "$HOST_GIT_RO"

HOST_EXCLUDE="$(git -C "$PRIMARY" rev-parse \
  --path-format=absolute --git-path info/exclude)"
grep -qxF '/.sbx/' "$HOST_EXCLUDE" || printf '%s\n' '/.sbx/' >> "$HOST_EXCLUDE"
CLONE_EXCLUDE="$(git -C "$PRIMARY/.sbx/repo" -c core.hooksPath=/dev/null \
  rev-parse --path-format=absolute --git-path info/exclude)"
grep -qxF '.formalising/' "$CLONE_EXCLUDE" \
  || printf '%s\n' '.formalising/' >> "$CLONE_EXCLUDE"
```

Safe host-side draft-PR review and handoff runs in two separate steps so publishing cannot execute
before the owner reviews the full diff.

Step 1 — fetch and inspect the full diff (fail-fast `set -euo pipefail`, SSH fetch without running
host `git` inside `.sbx/repo`, pin `BASE_SHA` and `CAND_SHA`, and inspect the complete three-dot
diff including `.github/`):

```
set -euo pipefail

PRIMARY="/absolute/path/to/your/repo"
DEST_REPO="OWNER/REPO"
DEST_URL="https://github.com/${DEST_REPO}.git"
BASE="main"
CANDIDATE="fvs/specs"
SANDBOX_NAME="my-project-sbx"

git -C "$PRIMARY" -c core.hooksPath=/dev/null fetch --no-tags \
  "$DEST_URL" "refs/heads/$BASE:refs/remotes/sbx-review/base/$BASE"
BASE_SHA="$(git -C "$PRIMARY" rev-parse --verify \
  "refs/remotes/sbx-review/base/${BASE}^{commit}")"

git -C "$PRIMARY" -c core.hooksPath=/dev/null fetch --no-tags \
  "ssh://${SANDBOX_NAME}.sbx${PRIMARY}/.sbx/repo" \
  "refs/heads/$CANDIDATE:refs/remotes/sbx-review/candidate/$CANDIDATE"
CAND_SHA="$(git -C "$PRIMARY" rev-parse --verify \
  "refs/remotes/sbx-review/candidate/${CANDIDATE}^{commit}")"

printf 'BASE_SHA=%s\nCAND_SHA=%s\n' "$BASE_SHA" "$CAND_SHA"
git -C "$PRIMARY" log --oneline "${BASE_SHA}..${CAND_SHA}"
git -C "$PRIMARY" diff --name-status "${BASE_SHA}...${CAND_SHA}"
git -C "$PRIMARY" diff "${BASE_SHA}...${CAND_SHA}" -- .github/
git -C "$PRIMARY" diff "${BASE_SHA}...${CAND_SHA}"
```

Stop here for owner inspection of the full `BASE_SHA...CAND_SHA` diff (including any `.github/`
changes) and copy the approved PR body into a host-only regular file outside `.sbx/`.

Step 2 — publish only after owner approval (standalone checks under `set -euo pipefail`, no
`&&`-lists, push the pinned `CAND_SHA`, verify the published remote head equals `CAND_SHA`, and
open the draft PR with explicit `-R OWNER/REPO`):

```
set -euo pipefail

PRIMARY="/absolute/path/to/your/repo"
DEST_REPO="OWNER/REPO"
DEST_URL="https://github.com/${DEST_REPO}.git"
BASE="main"
CANDIDATE="fvs/specs"
CAND_SHA="<pinned-40-char-sha-from-step-1>"
APPROVED_BODY="/tmp/approved-pr-body.md"

test -f "$APPROVED_BODY"
test ! -L "$APPROVED_BODY"
test -n "$CAND_SHA"
git -C "$PRIMARY" cat-file -e "${CAND_SHA}^{commit}"

git -C "$PRIMARY" push "$DEST_URL" "${CAND_SHA}:refs/heads/${CANDIDATE}"
PUB_SHA="$(git -C "$PRIMARY" ls-remote "$DEST_URL" \
  "refs/heads/${CANDIDATE}" | awk '{print $1}')"
test -n "$PUB_SHA"
test "$PUB_SHA" = "$CAND_SHA"

gh pr create --draft -R "$DEST_REPO" \
  --base "$BASE" --head "$CANDIDATE" \
  --title "<approved title>" --body-file "$APPROVED_BODY"
```

# `/goal` prompt templates
%%%
tag := "starter-goals"
%%%

Full file:
[docs/examples/goal-prompt-template.md](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/docs/examples/goal-prompt-template.md).
Paste into Claude Code or Antigravity (`agy`) verbatim; for Codex, drop the leading `/goal ` prefix
and pass the same instructions as the orchestrator task prompt.

## End-to-end auto-track run

```
/goal Drive the FVS 3.0.0 auto track for crate(s) <CRATE_NAMES>
at revision <SOURCE_REV> under our recorded scope in this repository.

1. Run `node <FVS_SCRIPTS>/fvs-auto.mjs read-state --project-root .`
   first and continue from the recorded phase (`/fvs:auto-init` ->
   `/fvs:auto-extract` -> `/fvs:auto-top-specs` -> `/fvs:auto-execute`).
   Never skip a review, check, or owner ruling.
2. Keep `LEAN_NUM_THREADS=2` and run one simple command per shell call.
3. Put `FVS_EVIDENCE_DIR` and `FVS_WORKDIR` on the designated scratch
   volume outside the checkout.
4. Workers run in linked worktrees with their own writable
   `.lake/packages` copy and never edit `.formalising/auto-fv/`.
5. Never comment on GitHub, post reviews, mark a PR ready, or merge.

Stop condition (counts as DONE for this turn):
- At any owner gate (agreement, Category B patch, optional standalone
  Extraction PR, Specs PR, externals ruling, or Proofs PR) or genuine
  blocker, report once in plain chat starting with `PAUSED:` (gate name,
  branch/SHA, absolute artifact paths, and exact decision needed) and stop.
```

## Fill all `sorry`s after the Specs PR merges

```
/goal Complete all proofs for the merged Specs PR at exact spec-merge
commit <SPEC_MERGE_SHA> and prepare the draft Proofs PR under FVS 3.0.0
`/fvs:auto-execute`.

1. Fetch the owner-confirmed `<SPEC_MERGE_SHA>` explicitly
   (`git fetch --no-tags host "<SPEC_MERGE_SHA>"`, or fetch the `host`
   ref carrying it, in a credential-free sandbox) and verify
   `git cat-file -e "<SPEC_MERGE_SHA>^{commit}"` before running
   `fvs-auto.mjs record-pr --kind spec --merged --merge-commit
   <SPEC_MERGE_SHA>`, then confirm `read-state` shows phase `proofs`
   bound to `<SPEC_MERGE_SHA>`.
2. Keep `LEAN_NUM_THREADS=2` and assign disjoint proof files to
   parallel worktree workers using an explicit ownership map.
3. Fill every `sorry` and add `#guard_msgs in #print axioms <theorem>`
   after each `recall`.
4. Never edit frozen files on the proof branch. Route any spec change
   through a separate `--spec-only` refactor PR.
5. On final committed proof head `<HEAD_SHA>`, in multi-crate runs first
   generate `.formalising/auto-fv/allowed-axioms.json` with
   `node <FVS_SCRIPTS>/fvs-auto.mjs allowed-axioms --project-root . --commit <HEAD_SHA>`.
   Then run `node <FVS_SCRIPTS>/fvs-build-check.mjs --project-root .
   --commit <HEAD_SHA> --spec-base <SPEC_MERGE_SHA>` (passing
   `--allow-axioms .formalising/auto-fv/allowed-axioms.json` in
   multi-crate runs) and confirm a version 2 accepted receipt.
6. Record the proof handoff with `node <FVS_SCRIPTS>/fvs-auto.mjs
   record-pr --project-root . --kind proof --branch <BRANCH>
   --head <HEAD_SHA>` (adding `--url <PR_URL>` once published), verify
   current per-crate acceptance via `read-state`, and confirm equality
   of accepted, recorded, and (when published) published heads.
7. Generate the trust summary with `fvs-auto-bundle.mjs trust
   --project-root . --commit <HEAD_SHA> --notes <NOTES_JSON>` (paste
   unchanged; if `bundle-too-large`, use `--full-out <NEW_FILE>` and
   hand the owner the complete file if stdout prints an `INCOMPLETE`
   notice).

Stop condition (counts as DONE for this turn):
- Once the receipt accepts `<HEAD_SHA>`, `record-pr --kind proof` and
  `read-state` confirm per-crate acceptance and equal SHAs, and the
  trust bundle (or complete `--full-out` file) and draft Proofs PR (or
  local handoff) are ready, stop immediately and report once starting
  with `PAUSED:` with all SHAs, per-crate status, and artifact paths.
```

# Council skill (`council-skill`)
%%%
tag := "starter-council"
%%%

Adapted from [`tstack-council`](https://github.com/t3dotgg/tstack) for Orca, T3-code, Herdr, Agent
Orchestrator, or native parallel subagents:
[docs/examples/council-skill/SKILL.md](https://github.com/Beneficial-AI-Foundation/formal-verification-skills/blob/main/docs/examples/council-skill/SKILL.md).

A council dispatches three independent read-only delegates from three distinct providers at high
reasoning effort (never silently substituting an unavailable model) and obeys five non-delegable FVS
trust boundaries:

1. *Tactical aid only:* no FVS script reads council output, and it never replaces `/fvs:lean-spec-review`,
   `/fvs:auto-top-specs`, or `fvs-build-check.mjs`.
2. *Closed owner boundaries:* only the owner decides upstream Rust edits outside recorded patches,
   Category B patches, accepting/weakening/retiring `externals.json` records or `Trusted/` axioms,
   weakening theorems or shrinking scope, changing the agreement or target crates, `record-override`,
   permissions/credentials/spend, pushing branches, and all publication (pull requests, releases,
   packages, and tags) — see the full rule in `council-skill/SKILL.md`.
3. *Three distinct providers:* proceed on tactical choices only with zero abstentions and at least 2
   of 3 agreement inside approved scope (2–1 is permitted); when no two agree (1–1–1), any delegate
   abstains, or a provider is missing, pause for the owner.
4. *No GitHub mutations or publication:* never posts, comments, reviews, commits, pushes, opens or
   edits PRs, merges, or publishes releases/packages/tags, and never writes council tallies into
   `decision.by`.
5. *Chat-only scores:* report review round scores in chat only, never in PR bodies or commit
   messages.
