---
name: fvs-configure
description: Configure runtime-aware FVS stage models, effort levels, and review defaults
---

<pi_package_runtime>
- This skill lives under `pi/skills/<name>/SKILL.md`; the FVS package root is `../../..` relative to its directory.
- Resolve every bundled relative path against the skill directory and pass absolute paths to tool calls and shell commands.
- Agent role instructions live under `../../../agents/`. When a workflow requests Task/subagent dispatch, use an available Pi subagent facility with the matching role instructions. If none is installed, perform the role inline and state that fresh-context separation was unavailable. Exception: a review workflow that requires a fresh reviewer must remain pending or offer its documented fallback; never perform that review inline.
- Use Pi's structured question tool when available; otherwise ask the same question in plain text.
- Never write state into the managed package. Project state belongs under the user's current project (normally `.formalising/`).
</pi_package_runtime>

<objective>
Edit `.formalising/fvs-config.json` through bounded choice menus. Store exact runtime model IDs only
when the runtime reports them, keep quality role-aware by stage, configure the project
`native_decide` policy, preserve one-run user control, and preserve unrelated project configuration.
</objective>

<execution_context>
@../../../fv-skills/references/model-profiles.md
@../../../fv-skills/templates/config.json
</execution_context>

<process>

## 1. Load without clobbering

Read `.formalising/fvs-config.json` when it exists; otherwise start from the shipped template. Reject
malformed JSON and stop before writing. Preserve unknown keys and every unrelated nested value.
Never replace the whole file with a partial settings object.

Add missing current-schema containers without deleting old settings: `stage_overrides`,
`model_overrides`, `effort_overrides`, `spec_review`, and `crypto_review`. A missing top-level
`native_decide` value defaults to `ask`; reject values outside `avoid | ask | allow`. A missing
`git_identity` reads as four `null` fields, which means not configured; do not write it unless the user
sets it in this run.

## 2. Detect runtime, provider, and catalog

Prefer explicit host identity over directory guesses:

1. `PI_CODING_AGENT=true` or `AI_AGENT=pi` means Pi.
2. A host adapter or `AI_AGENT` value naming Claude, Codex, OpenCode, or Antigravity wins next.
3. If identity is still unknown, ask which runtime is being configured.

Read the runtime's current model catalog or picker. On Pi, `pi --list-models` is the CLI fallback.
Keep Pi IDs provider-qualified and identify its active provider. Never invent or persist a guessed
slug. Read the canonical quality stage and runtime matrices from `model-profiles.md`; do not copy or
weaken them here.

For ordinary Pi stages, stay within the active provider. Review routing is configured separately and
may use an authenticated opposite-runtime CLI. Never treat a Claude Code subscription as a Pi
Anthropic credential.

## 3. Main settings menu

Use `AskUserQuestion` and repeat until the user saves or cancels. Retain the question UI's notes or
custom-answer path. Present at most these four choices:

- **Profile** — choose `quality`, `balanced`, or `budget`.
- **Stage overrides** — configure one exact canonical stage for the active runtime.
- **Advanced defaults** — open agent-compatibility, review-default or project-policy settings.
- **Save/exit** — preview, save, discard, or continue.

If structured questions are unavailable, print the same numbered choices plus a notes/custom line,
then stop and wait. Never select on the user's behalf.

## 4. Configure a stage override

Read stage keys and tiers from the sole canonical table in `model-profiles.md`. First choose a tier,
then a stage in that tier. Do not infer a stage from an agent name.

Show the quality recommendation for the detected runtime/provider as an exact catalog match. The
model menu offers:

1. the exact detected quality model when available;
2. `inherit`;
3. up to one other detected runtime/provider model;
4. catalog/custom selection.

If the preferred model is absent, show the detected catalog and require a choice; do not silently
choose a lower family. Custom input must exactly match a catalog entry. On Pi it must include the
provider. For ordinary Pi stages, reject entries whose catalog provider differs from the active
provider; review stages use their separate opposite-provider policy.

For effort, offer every value the selected catalog model reports as supported, with the stage's
quality effort first (`xhigh` for review stages, `max` as an explicit opt-in). Never advertise a
value the model cannot accept. Save either or both fields under:

```
stage_overrides[runtime][stage] = { model?, effort? }
```

Removing both fields removes the stage entry. A saved stage override affects only that runtime and
stage.

## 5. Configure advanced defaults

Use a submenu with at most four choices: **Agent compatibility**, **Review defaults**,
**Project policies**, **Back**. **Project policies** opens three choices: **Proof policy
(`native_decide`)**, **Commit identity & disclosure (`git_identity`)**, **Back**.

### Agent compatibility

Existing broad overrides remain available for projects that need one setting across several
stages. Choose one shipped agent and store exact values under
`model_overrides[runtime][agent]` / `effort_overrides[runtime][agent]`. Explain that a stage override
wins and is preferred when a shared agent performs different roles.

Shipped groups:

- FC: `fvs-researcher`, `fvs-executor`, `fvs-lean-refactorer`, `fvs-explainer`.
- Crypto: `fvs-crypto-thinker`, `fvs-crypto-executor`.
- Extraction: `fvs-extract-classifier`, `fvs-extract-applier`, `fvs-extract-bisector`,
  `fvs-equivalence-assessor`, `fvs-draft-investigator`, `fvs-doc-syncer`.
- Audit: `fvs-axiom-auditor`.

### Proof policy

Choose the project-scoped top-level `native_decide` value:

- `avoid` — fail before use;
- `ask` — require explicit approval when a run proposes use;
- `allow` — permit use while recording it in manifests and trust evidence.

Default to `ask`. Explain that a command may confirm a one-run override, but a one-run choice never
persists; only this configuration menu changes the stored policy.

### Commit identity & disclosure

Edit the top-level `git_identity` section, which `/fvs:auto-init` asks for once and `/fvs:checkpoint`
reads:

| Field | Meaning |
|---|---|
| `user_name`, `user_email` | The commit author for this repository, or `null` while unset. |
| `disclosure` | `null` (unset, no AI trailer), `"none"`, `"pipeline"` or `"custom"`. |
| `trailer` | The exact trailer line for `"pipeline"` and `"custom"`; `null` otherwise. |

1. **Author.** Show the current `git config --get user.name` and `git config --get user.email`, and offer
   them as the default only when they name a person or a team. Never offer or accept a container default
   such as `agent <agent@<sandbox-host>.docker.internal>`, an address without a domain, or an empty value.
2. **AI disclosure.** Ask which one applies:
   - **Disclose nothing (`"none"`, default)**: commits carry no AI trailer.
   - **Pipeline identity (`"pipeline"`)**: one trailer that names the pipeline, for example
     `Co-authored-by: SWVF`.
   - **Custom trailer (`"custom"`)**: one `Name: value` line in the user's own words.
3. **Preview.** Show the exact `git_identity` JSON section, the exact trailer line (or "no trailer") and the
   two git commands below. If `git config --local --get-all` shows another `user.name` or `user.email`, or more
   than one, show the old and the new value and ask about the replacement. Check all four fields first: a
   control character, comma, angle bracket or double quote in the author, or a trailer that is not one
   `Name: value` line, is refused before anything is written. Stop also when the repository's `.git` folder or
   its `config` file is a symbolic link or the file has a second name (a hard link).
4. **Write, only after confirmation.** Change only `git_identity` and preserve every other key, unknown ones
   and unknown nested ones included. Then set the author in the repository's own configuration:

   ```bash
   git config --local --replace-all user.name "$USER_NAME"
   git config --local --replace-all user.email "$USER_EMAIL"
   git var GIT_AUTHOR_IDENT
   git var GIT_COMMITTER_IDENT
   ```

   The last two print the author and the committer that git will really use. When either one is anonymous or not
   the confirmed identity, say which setting or variable overrides it (`author.*`, `committer.*`,
   `GIT_AUTHOR_*`, `GIT_COMMITTER_*`) and do not report the identity as set.

   Never run `git config --global` and never edit `~/.gitconfig`. Warn that linked worktrees share the
   repository-local `.git/config`, so the change applies to all of them.

### Review defaults

Choose `spec_review`, `crypto_review`, or both. Null reviewer/model/effort values keep role-aware
profile routing and the per-command confirmation active. For each explicit saved review setting:

1. choose reviewer runtime `codex`, `claude`, `pi`, `opencode`, `antigravity`, or `other` (`pi` only when the active host is Pi and the selected provider is authenticated);
2. choose an exact model from that reviewer's catalog;
3. choose a supported effort;
4. keep `automatic` unchanged unless explicitly edited.

Only source-qualified routes enter the confirmed launch manifest. OpenCode selections currently
receive a named diagnostic-route limitation from the shared helper, not a Claude fallback or
automatic Other relabeling.
Antigravity reviewer selections need an exact `gemini-4-argon-*` ID and run in a review copy without proof-engineering memory.
Explain missing shell/memory/effort controls and offer explicit
Codex/Claude, fresh Pi, or acknowledged Other alternatives; reconfirm before saving a changed
selection. Preserve preexisting values and ordinary five-runtime stage choices. Unknown telemetry
alone never removes a working choice or forces a new approval.

`spec_review` also holds three optional keys that `/fvs:auto-init` asks for and the auto track reads: `skill`
(a custom review skill, as complete non-interactive `full` and `delta` commands), `council_skill` (an installed
council skill) and `fallback_reviewer` (a second reviewer with a `judge`). `null` means the FVS built-in reviewer,
no council and no fallback. Keep them unchanged unless the user edits them here; `reviewer` stays a runtime name
from the list above, never a skill.

Quality recommends the authenticated opposite provider/runtime and its authority-tier model at
`xhigh` effort; `max` is an explicit opt-in.
On Pi, OpenAI review of Claude-authored work prefers a fresh provider-qualified Pi seat only when
the child facility can honor and report the exact per-child model/effort, then Codex CLI. Review of
OpenAI-authored work uses authenticated Claude Code CLI when available. If the opposite runner is
unavailable, do not silently save a same-runtime fallback.

## 6. Preview and save

Show all changed keys and a selection preview. Ask for confirmation with `Save`, `Continue editing`,
`Discard`, and `Cancel`. Notes rebuild the preview and require another confirmation.

Create `.formalising/` if needed, serialize with two-space indentation and a trailing newline,
validate the complete JSON in a temporary file, then atomically replace
`.formalising/fvs-config.json`. On validation or write failure, leave the old file untouched.

Report runtime/provider, profile, stored `native_decide` policy, commit identity and disclosure when
they changed, changed stage/agent/review settings, and precedence:

1. explicit one-run selection;
2. saved review value for review stages;
3. runtime+stage override;
4. runtime+agent compatibility override;
5. profile/catalog resolution.

Also report that missing preferred models, ordinary-Pi provider mismatches, unsupported efforts,
and unavailable per-child controls prompt interactively, while noninteractive unresolved choices
fail before dispatch with exact remediation.

</process>

<success_criteria>
- [ ] Runtime/provider identified explicitly; every concrete model came from its current catalog.
- [ ] Ordinary Pi stage overrides use the active provider; review overrides follow review routing.
- [ ] Quality recommendations use the canonical authority/work/scout matrices.
- [ ] Stage overrides are stored under the exact runtime+stage key and win over agent overrides.
- [ ] Choice menus expose notes and reconfirm after notes change the preview.
- [ ] Review defaults may remain null so opposite-runtime profile routing stays active.
- [ ] `native_decide` is one of `avoid | ask | allow`, defaults to `ask`, and one-run overrides never persist.
- [ ] `git_identity` was written and `git config --local` run only after the exact preview was confirmed; global git configuration was not touched.
- [ ] Unknown config keys were preserved and malformed JSON was never overwritten.
</success_criteria>
