---
name: fvs-checkpoint
description: Create structured verification checkpoint commit
---

<pi_package_runtime>
- This skill lives under `pi/skills/<name>/SKILL.md`; the FVS package root is `../../..` relative to its directory.
- Resolve every bundled relative path against the skill directory and pass absolute paths to tool calls and shell commands.
- Agent role instructions live under `../../../agents/`. When a workflow requests Task/subagent dispatch, use an available Pi subagent facility with the matching role instructions. If none is installed, perform the role inline and state that fresh-context separation was unavailable. Exception: a review workflow that requires a fresh reviewer must remain pending or offer its documented fallback; never perform that review inline.
- Use Pi's structured question tool when available; otherwise ask the same question in plain text.
- Never write state into the managed package. Project state belongs under the user's current project (normally `.formalising/`).
</pi_package_runtime>

<objective>
Stage verification-related files and create a structured git commit with a framework-adaptive prefix. Tracks verification progress by counting unfinished proof gaps across the project.

Output: Git commit with message `checkpoint({framework}): {description} - {progress}`
</objective>

<execution_context>
@../../../fv-skills/references/ui-brand.md
</execution_context>

<context>
Checkpoint description: $ARGUMENTS (optional -- will prompt if empty).

- Framework-agnostic command that adapts commit prefix by detected framework
- Stages all modified verification-related files automatically
</context>

<process>

## Step 1: Detect framework

Use project markers to determine the verification framework:

```bash
# Detect from project files — extend this list as new frameworks are supported
if [ -f "lakefile.toml" ] || [ -f "lakefile.lean" ] || [ -f "lean-toolchain" ]; then
  FRAMEWORK="lean"
  PROOF_EXTENSIONS="*.lean"
  GAP_PATTERN="sorry"
elif [ -f "dune-project" ] || [ -f "_CoqProject" ]; then
  FRAMEWORK="coq"
  PROOF_EXTENSIONS="*.v"
  GAP_PATTERN="Admitted\.\|admit\."
else
  FRAMEWORK="fv"
  PROOF_EXTENSIONS=""
  GAP_PATTERN=""
fi
echo "Framework: $FRAMEWORK"
```

## Step 2: Count verification progress

If a framework was detected, count proof gaps:

```bash
if [ -n "$GAP_PATTERN" ] && [ -n "$PROOF_EXTENSIONS" ]; then
  GAP_COUNT=$(grep -r "$GAP_PATTERN" --include="$PROOF_EXTENSIONS" . 2>/dev/null | wc -l | tr -d ' ')
  PROOF_FILES=$(find . -name "$PROOF_EXTENSIONS" 2>/dev/null | wc -l | tr -d ' ')
  COMPLETE_FILES=$(find . -name "$PROOF_EXTENSIONS" 2>/dev/null | while read f; do
    grep -q "$GAP_PATTERN" "$f" || echo "$f"
  done | wc -l | tr -d ' ')
  echo "Proof files: $PROOF_FILES total, $COMPLETE_FILES complete, $GAP_COUNT gaps remaining"
fi
```

Parse `$ARGUMENTS` as the checkpoint description. If `$ARGUMENTS` is empty:

```
What did you verify? (e.g., "mul bounds proof" or "switching to ring strategy")
```

Wait for user to provide description.

## Step 3: Stage relevant files

Stage modified verification files:

```bash
# Stage all modified proof and spec files
git add -A .formalising/ 2>/dev/null

# Stage proof files based on detected framework
if [ -n "$PROOF_EXTENSIONS" ]; then
  git add $(git diff --name-only --diff-filter=M | grep "$PROOF_EXTENSIONS" | head -50) 2>/dev/null
fi

# Show what will be committed
git diff --staged --stat
```

If nothing is staged:

```
FVS >> [XX] NO CHANGES TO CHECKPOINT

No modified verification files found. Make changes first, then run /fvs:checkpoint.
```

Exit -- do not proceed.

## Step 4: Propose commit message

Draft a commit message following these rules:
- Conventional commit format: `checkpoint({framework}): {description}`
- Subject line under 50 characters, imperative mood
- Add a body only if changes are complex (wrap at 72 chars)
- Focus on WHAT changed and WHY, not how
- Be as SHORT as possible while remaining descriptive
- AI disclosure follows `git_identity` in `.formalising/fvs-config.json`, and nothing else:
  - In a linked worktree that file is often absent, because an ignored file does not follow the worktree. When this
    checkout has none, take the disclosure from the first of these that gives one:
    1. the worker brief you were started with: the approved trailer line, or "no AI trailer";
    2. `git_identity` in the `.formalising/fvs-config.json` of the primary checkout, the first entry of
       `git worktree list --porcelain`, when you can read it.

    The rules below then apply to it, the check of the trailer included. When neither gives one, add no trailer.
  - `git_identity` missing, `disclosure` `null`, or `disclosure` `"none"`: add NO AI trailer and NO
    `Co-Authored-By` line, and do not mention AI tools or assistants. This is the default.
  - `disclosure` `"pipeline"` or `"custom"` with a valid `trailer`: append that exact `trailer` line
    (for example `Co-authored-by: SWVF`) after a blank line at the end of the message, unchanged. Add no
    other trailer. A valid trailer is one `Name: value` line: the name starts with a letter and has only
    letters, digits and hyphens, a value follows the colon and one space, and there is no control character
    anywhere (no line break, NUL or escape).
  - `disclosure` `"pipeline"` or `"custom"` with any other `trailer`, also an empty one: do not repair it and
    do not commit. Say what is wrong and stop.
  - `/fvs:configure` (Advanced defaults, Project policies) edits `git_identity`. Do not change it here.

Check who the commit will name before you propose it:

```bash
git var GIT_AUTHOR_IDENT
git var GIT_COMMITTER_IDENT
```

These are the identities git will use, with `author.*`, `committer.*` and the `GIT_AUTHOR_*` and
`GIT_COMMITTER_*` variables counted. Stop before the commit when either command fails, or when either one is
anonymous: the name `agent`, or an address that ends in `docker.internal` or has no domain. When
`git_identity`, from this checkout or the primary one, sets `user_name` and `user_email`, stop also when either one differs from them. Name the
identity you found and send the user to `/fvs:configure`.

Present the proposed message and staged diff to the user for approval:

```
FVS >> PROPOSED CHECKPOINT

checkpoint({framework}): {description}

{body, only if needed}

{the configured trailer line, only if git_identity discloses one}

Staged files:
{git diff --staged --stat output}

Approve this commit message, or provide an alternative:
```

Wait for user confirmation. If the user provides an alternative message, check the alternative again before
you use it: the subject format above, no control character, and exactly the trailer that `git_identity`
discloses, or none. Add a missing disclosed trailer, leave out any other AI trailer, show the final message
when it differs from what the user wrote, and wait for a yes to it.

With no user to ask, for example in a non-interactive run, commit only when the description was given and all
the checks above pass. An unset or `null` `disclosure` adds no trailer, unless a worker brief gives one as above. A missing or anonymous identity stops
the run before the commit. Never choose an identity or a disclosure yourself.

## Step 5: Commit and confirm

Pass the message on standard input with the quoted delimiter exactly as below. The shell then reads nothing in
it, so `$()`, backticks and `$NAME` stay plain text. Never put the message inside quotes on the command line. If
a line of the message is exactly `EOF`, use another word that is no line of the message, in both places.

```bash
git commit -F - <<'EOF'
{approved message}
EOF
```

When the commit succeeded:

```bash
COMMIT_HASH=$(git rev-parse --short HEAD)
```

```
FVS >> CHECKPOINT CREATED

{commit hash} {commit subject}
Progress: {complete}/{total} proof files complete, {gap_count} gaps remaining
```

</process>

<success_criteria>
- [ ] Framework detected from project markers
- [ ] Proof gap count tracked for progress reporting
- [ ] Verification-related files staged automatically
- [ ] Structured commit with framework-adaptive prefix created
- [ ] The commit message carries exactly the trailer that `git_identity` discloses, or none, also when the user wrote the message
- [ ] The author and the committer that git uses are not anonymous and match `git_identity` when it is set
- [ ] The message reached git through a quoted heredoc, never inside quotes on the command line
- [ ] Progress summary displayed
</success_criteria>
