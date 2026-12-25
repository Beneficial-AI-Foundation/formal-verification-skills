---
name: orca-sandbox-setup
description: Optional public example skill for configuring a credential-free Docker sbx sandbox and Orca workspace for a Rust/Lean FVS auto-track repository. Run on the host machine only.
disable-model-invocation: true
---

# orca-sandbox-setup (optional example skill)

> Optional reference template. FVS core is ADE-agnostic and requires neither Docker `sbx` nor Orca.
> Adapt the paths, mounts, and ADE commands to your own environment before use.

This skill configures a credential-free Docker `sbx` sandbox for a Rust/Lean repository and connects
Orca to it, so autonomous agents can run inside the sandbox while GitHub tokens and host checkouts
stay outside.

## Ground rules

- **Run on the host machine only.** Nothing in this skill runs inside a sandbox except over
  `ssh <name>.sbx`.
- **Isolate the sandbox clone.** The sandbox works on its own clone under `$PRIMARY/.sbx/repo` and
  puts worktrees under `$PRIMARY/.sbx/worktrees`. It mounts the selected read-only Git metadata
  directory (`HOST_GIT_RO`: your verified `$PRIMARY/.git` or a sanitized read-only bare mirror)
  read-only and points the sandbox's `host` remote at that same `HOST_GIT_RO` path (so agents can
  fetch owner-confirmed commits from `host` without tokens), and never mounts your primary working
  tree or any GitHub credential.
- **Treat `.sbx/` as untrusted on the host.** Sandbox agents can write `.sbx/repo/.git`, including
  git hooks and config. Limit host `git` commands inside `$PRIMARY/.sbx/repo` strictly to the
  initial trusted clone setup in Section 2 before the sandbox is created or started. Once the
  sandbox exists, never run `git` inside `$PRIMARY/.sbx/repo` on the host, never check out sandbox
  commits into your primary working tree, and never run builds or editors against `.sbx/`. Read
  sandbox branches from the host only over SSH with `git -C "$PRIMARY" ls-remote` and
  `git -C "$PRIMARY" fetch --no-tags`.
- **Verify zero GitHub credentials reach the sandbox.** Never run `sbx secret set github`,
  `sbx secret import --all`, or a bare `sbx setup`. Skipping token setup alone does **not**
  guarantee a credential-free run: an existing global GitHub service secret in `sbx` (`sbx secret ls`)
  or credential-bearing host Git metadata in `$PRIMARY/.git/config` (embedded `user:pass@` URLs,
  `http.*.extraheader`, `credential.*`, or credential-carrying `url.*.insteadOf` rules) can still
  authenticate sandbox requests. Run the Section 1 credential preflight before cloning or mounting
  `$PRIMARY/.git`, and stop (or switch to a sanitized read-only bare mirror) if any binding or
  embedded credential is present. Agents commit inside the sandbox and write plain-text draft-PR
  requests; the owner reviews full diffs, and publication happens from the host under
  "Publish only a confirmed preview" below.
- **Check symlinks before host writes.** Before writing any host file into a sandbox-writable folder
  (such as handoffs), verify with `test ! -L` on both the folder and target file. Stop and report
  if either is a symlink.
- **Respect human gates.** Only the owner runs `sbx login`, `sbx env create`, agent logins and Orca
  SSH host setup. At every gate, print the exact command or UI step and stop until the owner confirms.
- **Publish only a confirmed preview.** The host orchestrator prepares one exact, SHA-pinned preview
  (branches, SHAs, diffs, the `.github/` check, pull request title and body, and the commands) and stops.
  Only after the owner confirms that exact preview does the host-side `git push` and
  `gh pr create --draft` happen: the owner runs the previewed commands, or explicitly approves the
  host orchestrator running those same commands. Anything that changes needs a new preview. The host
  orchestrator never comments, marks a pull request ready or merges.

## 1. Check host prerequisites and credential isolation

Resolve the primary checkout path (`PRIMARY`) and choose a lowercase sandbox name (`NAME`, for
example the repository directory name in lowercase). Check whether `sbx` is installed and signed in,
and whether your base template with Rust, Lean (`elan`), Charon, Aeneas, Node, and your agent CLIs
exists.

- If `sbx` is missing, stop at a human gate for installation and `sbx login`, plus
  `sbx policy init balanced` if no network policy exists and `sbx setup ssh` before the first SSH
  connection on a fresh host.
- Never store a GitHub token in `sbx` secrets.
- Before cloning or mounting `$PRIMARY/.git`, run this silent fail-closed credential preflight (it
  parses host Git config without ignoring read/parse errors and checks secret names and
  credential-bearing config entries without printing matching keys or values):

```bash
set -euo pipefail

PRIMARY="/absolute/path/to/your/repo"

# 1. Fail closed if sbx secret lookup fails or any global/sandbox GitHub/Git binding exists (silent)
if ! SBX_SECRETS="$(sbx secret ls 2>/dev/null)"; then
  echo "STOP: Unable to inspect sbx secret bindings; stop before creating a credential-free sandbox." >&2
  exit 1
fi
rc=0
printf '%s\n' "$SBX_SECRETS" | grep -iE '(^|[^a-z0-9])(github|gh|git)([^a-z0-9]|$)' >/dev/null 2>&1 || rc=$?
if [ "$rc" -ne 1 ]; then
  echo "STOP: Existing sbx GitHub/Git secret binding detected (or scan failed); remove or isolate it before creating a credential-free sandbox." >&2
  exit 1
fi

# 2. Resolve and parse host .git/config (including includes) fail-closed with generic diagnostics only
if ! HOST_GIT_CONFIG="$(git -C "$PRIMARY" rev-parse --path-format=absolute --git-path config 2>/dev/null)" \
   || ! test -r "$HOST_GIT_CONFIG" \
   || ! HOST_GIT_ENTRIES="$(git config --file "$HOST_GIT_CONFIG" --includes --list 2>/dev/null)"; then
  echo "STOP: Unable to resolve or parse host git config; stop or switch to a sanitized read-only mirror." >&2
  exit 1
fi

# 3. Silent fail-closed scan: reject includes, credential/auth/header/rewrite keys, or embedded URL userinfo
#    Only grep exit status 1 (no match) clears the mount; 0 (match) and >=2 (scan error) both stop.
SCAN_PATTERN='(^include(\..+)?\.path(=|$)|^includeif\..+\.path(=|$)|^credential\.|^http(\..+)?\.[^=]*(auth|header|cookie|sslkey)[^=]*(=|$)|^url\..+\.(insteadof|pushinsteadof)(=|$)|^core\.(askpass|sshcommand)(=|$)|://[^/@[:space:]]+@|authorization:|bearer[[:space:]]|gh[pousr]_|github_pat_)'
rc=0
printf '%s\n' "$HOST_GIT_ENTRIES" | grep -iE "$SCAN_PATTERN" >/dev/null 2>&1 || rc=$?
if [ "$rc" -ne 1 ]; then
  echo "STOP: Credential-bearing or included git config detected (or scan failed); stop or switch to a sanitized read-only mirror." >&2
  exit 1
fi
rc=0
grep -iE '(://[^/@[:space:]]+@|authorization:|bearer[[:space:]]|gh[pousr]_|github_pat_)' "$HOST_GIT_CONFIG" >/dev/null 2>&1 || rc=$?
if [ "$rc" -ne 1 ]; then
  echo "STOP: Credential-bearing git config detected (or scan failed); stop or switch to a sanitized read-only mirror." >&2
  exit 1
fi
```

If this preflight stops, do **not** mount `$PRIMARY/.git` into the sandbox. Either remove the
credential-bearing keys from host config or create a sanitized read-only bare mirror with a clean
`config` and mount that mirror read-only instead.

## 2. Prepare `.sbx/` safely on the host

Ask the owner for the sandbox memory ceiling before creating the declaration. Memory is a ceiling,
not a reservation, and stays fixed until the sandbox is recreated (`16g` default, `24g` for large
Lean or Rust builds, `8g` to `12g` for small crates).

Create `$PRIMARY/.sbx` exclusively (`set -euo pipefail`, `mkdir` without `-p`) so the script fails
closed if `.sbx` already exists or is a symlink, require a fresh `git clone` with hooks disabled
from a credential-free URL before any subsequent step runs, and confine host `git` commands inside
`$PRIMARY/.sbx/repo` strictly to this initial trusted setup:

```bash
set -euo pipefail

PRIMARY="/absolute/path/to/your/repo"
# Selected read-only Git metadata directory mounted into the sandbox and wired as the `host` remote.
# Use "$PRIMARY/.git" only when Section 1 passed; otherwise point to your sanitized bare mirror.
HOST_GIT_RO="$PRIMARY/.git"   # or "/absolute/path/to/sanitized-mirror.git"
test -d "$HOST_GIT_RO"
test ! -L "$HOST_GIT_RO"

# Set an explicit credential-free HTTPS URL (or verify origin has no embedded userinfo)
CLONE_URL="$(git -C "$PRIMARY" remote get-url origin)"
test -n "$CLONE_URL"
if grep -E '://[^/@]+@' >/dev/null <<<"$CLONE_URL"; then
  echo "STOP: clone URL carries embedded credentials; supply a credential-free URL." >&2
  exit 1
fi

test ! -L "$PRIMARY/.sbx"
test ! -e "$PRIMARY/.sbx"

# Atomic exclusive directory creation fails immediately if .sbx already exists
mkdir "$PRIMARY/.sbx"
mkdir "$PRIMARY/.sbx/worktrees"
mkdir "$PRIMARY/.sbx/handoffs"
mkdir "$PRIMARY/.sbx/handoffs/pr-requests"

# Require a fresh clone with hooks disabled before any subsequent access
test ! -e "$PRIMARY/.sbx/repo"
git -c core.hooksPath=/dev/null clone --origin origin "$CLONE_URL" "$PRIMARY/.sbx/repo"
test -d "$PRIMARY/.sbx/repo/.git"
test ! -L "$PRIMARY/.sbx/repo/.git"

# Initial trusted setup only — once the sandbox starts, never run host git inside .sbx/repo
git -C "$PRIMARY/.sbx/repo" -c core.hooksPath=/dev/null remote add host "$HOST_GIT_RO"

HOST_EXCLUDE="$(git -C "$PRIMARY" rev-parse --path-format=absolute --git-path info/exclude)"
grep -qxF '/.sbx/' "$HOST_EXCLUDE" || printf '%s\n' '/.sbx/' >> "$HOST_EXCLUDE"

CLONE_EXCLUDE="$(git -C "$PRIMARY/.sbx/repo" -c core.hooksPath=/dev/null rev-parse --path-format=absolute --git-path info/exclude)"
grep -qxF '.formalising/' "$CLONE_EXCLUDE" || printf '%s\n' '.formalising/' >> "$CLONE_EXCLUDE"
```

Do not symlink `.formalising/` into `$PRIMARY/.sbx/repo` or any worktree. FVS requires a real
`.formalising` directory in each checkout and worktree, and `.formalising/` in the clone exclude
file keeps it untracked at every depth.

Write `$PRIMARY/.sbx/sbxenv.yaml` using the Docker `sbx` environment-file schema with the agreed
memory ceiling and show the exact workspace and mount list to the owner. Mount the exact same
`HOST_GIT_RO` path read-only in `additionalWorkspaces` as you passed to
`remote add host "$HOST_GIT_RO"` above (either `$PRIMARY/.git` when Section 1 passed, or your
sanitized read-only bare mirror path):

```yaml
schemaVersion: "1"
name: my-project-sbx
agent: claude
workspace: ./repo
additionalWorkspaces:
  - path: ./worktrees
  - path: ./handoffs
  - path: <HOST_GIT_RO> # exact same path as HOST_GIT_RO above (e.g. /absolute/path/to/your/repo/.git or /absolute/path/to/sanitized-mirror.git)
    readOnly: true
sandboxOptions:
  template: rust-lean-base:v1
  pullPolicy: never
  cpus: 4
  memory: 24g
```

## 3. Create the sandbox (human gate)

Print the commands below and wait until the owner reviews the mount list and confirms. Run
`sbx setup ssh` before the first SSH connection on a fresh host:

```bash
set -euo pipefail
sbx env create "$PRIMARY/.sbx/sbxenv.yaml"
sbx setup ssh
```

After creation, verify SSH reachability and installed tools over `ssh <name>.sbx true`.

## 4. Sign in and install FVS inside the sandbox (human gate)

Print the tunnel command and wait for the owner to sign in to the agents they plan to use:

```bash
set -euo pipefail
ssh -L 1455:localhost:1455 <name>.sbx
```

Inside the sandbox session, sign in to each chosen CLI (`claude` then `/login`, `codex login`, or
`agy`) and install FVS globally so every worktree shares one copy. Use a version that has what the run needs:
`git_identity`, `record-pr --kind extract` and the `snapshot` and `stacked` run modes came after 3.0.0,
so the npm package `3.0.0` does not have them. Set `FVS_VERSION` to a published release or release candidate whose
`CHANGELOG.md` lists them. While none is published, install from a source checkout at a commit you reviewed.
Do not set a global git identity: `/fvs:auto-init` asks once for the commit author and the AI disclosure, records them as
`git_identity` in `.formalising/fvs-config.json`, and sets `user.name` and `user.email` in the sandbox
clone's own configuration, which its worktrees share. Commits then never carry the anonymous container
identity (`agent <agent@<sandbox-host>.docker.internal>`). `/fvs:configure` changes it later.

```bash
set -euo pipefail
FVS_VERSION="<release-or-rc-newer-than-3.0.0>"
npx "fv-skills-baif@${FVS_VERSION}" --claude --global
npx "fv-skills-baif@${FVS_VERSION}" --codex --global
npx "fv-skills-baif@${FVS_VERSION}" --antigravity --global
```

Or, from a source checkout inside the sandbox:

```bash
set -euo pipefail
FVS_SOURCE="/absolute/path/to/formal-verification-skills"
git -C "$FVS_SOURCE" checkout --detach "<reviewed-commit-sha>"
node "$FVS_SOURCE/bin/install.js" --claude --global
node "$FVS_SOURCE/bin/install.js" --codex --global
node "$FVS_SOURCE/bin/install.js" --antigravity --global
```

**Optional API coverage tools.** Do not install `probe-aeneas`, `probe-lean`, `probe-rust`, `scip` or
`rust-analyzer` from inside the sandbox. The network policy can refuse the downloads, and FVS runs the
probe in an operating-system sandbox of its own that often cannot start inside `sbx`. Choose one with the owner:

- Install the five tools on the host, from their official release pages, and run the probe there on a
  separate host checkout of the same commit (`fvs-probe-inventory.mjs run`), never on `.sbx/`. Copy the
  extract file and the receipt (the JSON line that `run` prints) into `$PRIMARY/.sbx/handoffs/` after the symlink check above. The agents can write to that
  folder, so keep the SHA-256 of the file on the host.
- Bake the tools into the base image that the sandbox starts from. This saves the downloads only: the probe
  still needs its own sandbox, so check the profile for `confinementUnavailable` before you rely on it.
- Skip the probe. No FVS stage needs it.

## 5. Connect Orca as an example ADE (human gate)

1. In Orca, open **Settings -> SSH Hosts -> + Add host**, set Host to `<name>.sbx` and Username to
   `_default_user_`, then test and save.
2. Create a workspace for the project running on `<name>.sbx` and set its project location to the
   existing folder `$PRIMARY/.sbx/repo`.
3. Point the sandbox Orca server's worktree base path to `$PRIMARY/.sbx/worktrees` so new worktrees
   stay on the mounted volume instead of inside ephemeral container storage:

   ```bash
   set -euo pipefail
   orca project setup-update --environment "<orca-env>" --setup "<setup-id>" \
     --worktree-base-path "$PRIMARY/.sbx/worktrees"
   ```

4. Ask the owner to run `pwd` in the main sandbox workspace terminal and confirm it prints
   `$PRIMARY/.sbx/repo`.

Run `/fvs:auto-init` in the sandbox main workspace and choose skipped push destination
(`"pushDestination": "skipped"` in `.formalising/auto-fv/permissions.json`) so workers commit
locally without expecting a GitHub token. When it asks about the optional API coverage probe and the tools
or a nested sandbox are not available, choose **skip and continue**: the run lists its functions from
`translation.json`, and the pull request bodies print `API coverage probe: skipped (<reason>)`.

## 6. Credential-free draft-PR handoff (on the host)

When the sandbox finishes a Specs PR or Proofs PR (or an optional standalone Extraction PR; normally
extraction lands as the opening commit on the Specs branch), the orchestrator commits on a branch under the run namespace (for example
`fvs/specs`) and writes a plain-text request file in `$PRIMARY/.sbx/handoffs/pr-requests/<id>.md`
containing the base branch, candidate branch, title, and body:

- **Specs PR:** include the unchanged `fvs-auto-bundle.mjs rulings` section.
- **Proofs PR:** include the unchanged `fvs-auto-bundle.mjs trust` section (or the complete
  `--full-out` file when the compact output prints an incomplete notice).
- **Optional standalone Extraction PR:** summarize the extraction patches, `externals.json`
  boundaries, and regeneration notes (never request `rulings` or `trust` bundles for extraction).

On the host, treat the request file, commit messages, and diffs as untrusted data. Never check out
the candidate branch in `$PRIMARY`, never run host `git` inside `.sbx/repo`, and never pass an
agent-writable `.sbx/handoffs/` file directly to authenticated `gh`. Fetch both the agreed
destination base branch and the sandbox candidate branch over SSH with `set -euo pipefail`, pin
both exact commit object IDs (`BASE_SHA` and `CAND_SHA`), and inspect the full three-dot diff
`BASE_SHA...CAND_SHA`, including `.github/`:

```bash
set -euo pipefail

PRIMARY="/absolute/path/to/your/repo"
DEST_REPO="OWNER/REPO"                         # agreed destination repo (matches gh -R)
DEST_URL="https://github.com/${DEST_REPO}.git" # or git@github.com:${DEST_REPO}.git
BASE="main"                                    # agreed destination base branch
CANDIDATE="fvs/specs"                          # sandbox candidate branch
SANDBOX_NAME="my-project-sbx"                  # SSH host <name>.sbx

# Fetch agreed destination base and sandbox candidate without tags or hooks, pinning exact SHAs
git -C "$PRIMARY" -c core.hooksPath=/dev/null fetch --no-tags \
  "$DEST_URL" "refs/heads/$BASE:refs/remotes/sbx-review/base/$BASE"
BASE_SHA="$(git -C "$PRIMARY" rev-parse --verify "refs/remotes/sbx-review/base/${BASE}^{commit}")"

git -C "$PRIMARY" -c core.hooksPath=/dev/null fetch --no-tags \
  "ssh://${SANDBOX_NAME}.sbx${PRIMARY}/.sbx/repo" \
  "refs/heads/$CANDIDATE:refs/remotes/sbx-review/candidate/$CANDIDATE"
CAND_SHA="$(git -C "$PRIMARY" rev-parse --verify "refs/remotes/sbx-review/candidate/${CANDIDATE}^{commit}")"

printf 'BASE_SHA=%s\nCAND_SHA=%s\n' "$BASE_SHA" "$CAND_SHA"

# Review commits, file status, workflow/CI changes, and full three-dot diff on the pinned SHAs
git -C "$PRIMARY" log --oneline "${BASE_SHA}..${CAND_SHA}"
git -C "$PRIMARY" diff --name-status "${BASE_SHA}...${CAND_SHA}"
git -C "$PRIMARY" diff "${BASE_SHA}...${CAND_SHA}" -- .github/
git -C "$PRIMARY" diff "${BASE_SHA}...${CAND_SHA}"
```

Only after the owner confirms the exact preview, with the full diff (and explicitly approves any `.github/` edits, which
change CI) and copies the approved body text into a **host-only regular file** outside `.sbx/` (for
example via `mktemp`), run every file, commit, push, and remote-head check as a standalone line
under `set -euo pipefail` (never inside an `&&`-list, which Bash exempts from `errexit`), then open
the draft PR against the explicit `-R OWNER/REPO`:

```bash
set -euo pipefail

PRIMARY="/absolute/path/to/your/repo"
DEST_REPO="OWNER/REPO"
DEST_URL="https://github.com/${DEST_REPO}.git"
BASE="main"
CANDIDATE="fvs/specs"
CAND_SHA="<pinned-40-char-sha-from-review>"
APPROVED_BODY="/tmp/approved-pr-body.md"       # host-only regular file outside .sbx/

test -f "$APPROVED_BODY"
test ! -L "$APPROVED_BODY"
test -n "$CAND_SHA"
git -C "$PRIMARY" cat-file -e "${CAND_SHA}^{commit}"

# Push the exact pinned commit SHA and verify the published remote head matches it
git -C "$PRIMARY" push "$DEST_URL" "${CAND_SHA}:refs/heads/${CANDIDATE}"
PUB_SHA="$(git -C "$PRIMARY" ls-remote "$DEST_URL" "refs/heads/${CANDIDATE}" | awk '{print $1}')"
test -n "$PUB_SHA"
test "$PUB_SHA" = "$CAND_SHA"

gh pr create --draft -R "$DEST_REPO" \
  --base "$BASE" --head "$CANDIDATE" \
  --title "<approved title>" --body-file "$APPROVED_BODY"
```

When the owner merges the Specs PR on GitHub, update `$HOST_GIT_RO` on the host (fetch the agreed
base branch into `$PRIMARY` or refresh your sanitized bare mirror) so the owner-confirmed merge
commit (`MERGE_SHA`) is reachable in `$HOST_GIT_RO`. Inside the sandbox, fetch that exact commit
(or the `host` ref carrying it) and verify `git cat-file -e` confirms it as a commit object before
calling `fvs-auto.mjs record-pr`:

```bash
set -euo pipefail

MERGE_SHA="<owner-confirmed-spec-merge-sha>"
git fetch --no-tags host "${MERGE_SHA}"   # or fetch the host ref carrying it (e.g. refs/remotes/origin/<BASE>)
git cat-file -e "${MERGE_SHA}^{commit}"
```

## 7. Proactive Host Orchestrator Playbook

An agent session on the host can drive the sandbox orchestrator, so that the owner does not carry messages
between the two. It starts goals, relays decisions, fetches and checks the result, and prepares the publication.
It never answers a question that is the owner's, and it never publishes without the owner's confirmation of the exact preview.

**1. Check the sandbox before each goal.** A full disk or a low open-file limit ends a Lean build hours later:

```bash
ssh "${SANDBOX_NAME}.sbx" 'df -h "$HOME"; ulimit -n; ulimit -Hn'
```

Compare the free space with the size of one `.lake/packages` folder for each worker worktree, plus one clean copy for the build check.
If the open-file limit is low (1024 is a common default), raise it in the shell that starts the agents, for
example `ulimit -n 65536`, up to the hard limit. Report a shortage before you start the goal.

**2. Send goals and follow-ups as messages.** Do not type into the sandbox terminal: typed text is lost or lands in
an open menu. With Orca, write the text in a host file and send it to the orchestrator's handle on the paired server:

```bash
orca orchestration send --on <server> --to <orchestrator-handle> \
  --subject "Goal: specs snapshot" --body-file <host-file>
```

Start from [goal-prompt-template.md](../goal-prompt-template.md). Another ADE has its own message command. A message is not an approval: quote
the owner's decision and its date when you relay one.

**3. Keep decisions out of menus.** An interactive menu in an unattended session times out, or takes a default. Tell the
sandbox orchestrator to ask in plain chat with numbered options, to end its turn with `PAUSED:`, and to write each
answered question in the run notes. Show the owner each question in full, wait for the answer, and send it back in the
owner's words.

**4. Fetch and check, read only.** When the sandbox reports a branch, use the Section 6 commands: fetch the base and the candidate
over SSH with `core.hooksPath=/dev/null` and pin both SHAs. Check that the fetched SHA is the one in the report, and read the full diff, `.github/`
included. Never build sandbox code on the host and never check it out: a build result from the
sandbox is the sandbox's claim. For a second build, use another isolated environment.

**5. Show one preview, then ask.** Put everything for one publication in one message: repository, base branch and `BASE_SHA`,
candidate branch and `CAND_SHA`, the diffs with the `.github/` check, title, body, the exact Section 6 commands, and what is
unverified. Then stop. After the owner confirms that exact preview, either the owner runs those commands, or you run
exactly those commands if the owner explicitly approved that. A new commit or a changed body needs a new preview. For stacked pull
requests, show one preview for each and open them from the bottom up, each with the branch below it as its base.

**6. After a merge.** Read the merge commit, make it reachable as at the end of Section 6, and send the
sandbox the exact SHA with the restack goal. A squash merge makes the restack harder, so ask the owner for a merge
commit before the owner lands a stacked pull request.

The host session never comments, reviews, marks a pull request ready or merges. A report of a possible security problem stays between the
sandbox, this session and the owner: do not put it in a pull request, a commit or a branch name.
