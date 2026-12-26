<overview>

How to get from a clean host to a recorded auto-init state when you are new to functional-correctness
verification: what you install yourself, how to check each tool, what each compatibility verdict means
and what the single next step is, how to keep `.formalising/` out of git, and which operation, tuple
and platforms have a recorded run. It also covers running the auto track in your development environment
(Herdr, T3-code, Agent Orchestrator and Orca are examples) and under Codex: permission and command habits that keep a run from stalling (with a link to the permissions page), worktrees and per-worktree installs,
the project config and the model rule, Codex trust, which steps only the owner runs, a `/goal` wording
that accepts an owner gate as done, rule changes reaching live sessions, and how reports link
artifacts. It also says what the five probes add, which stages need them (none is needed for setup or
extraction), how to point FVS at a probe installed elsewhere, and how to read the profile's stage lines.
The guide separates explicit owner-run FVS setup from read-only
prerequisite checks and makes no claim beyond the tested matrix at the end. `TESTED_TUPLES` in `scripts/fvs-probe-inventory.mjs` is the authority; the
matrix mirrors it and a test keeps the two in step.

</overview>

## Exact-source installation

Use this checklist to install the SWVF auto track of FVS 3.0.0 from one retained source snapshot, so that
every worker runs the same files. A marketplace or npm installation of the same version is the other
route (`README.md`). A full commit SHA identifies a snapshot; a version string or a floating branch does
not. Record remaining runtime qualifications honestly. A full pilot is separate from preparing this
installation.

1. **Prepare the host.** Install the multi-agent development environment of your choice and check that it can
   start workers in their own worktrees ("Herdr, T3-code and other environments" lists optional examples).
   FVS installs none of it and checks for none.
   Keep the selected harness's existing
   authentication and inspect its actual roles, model/effort and permissions. The source installer
   needs Node and Git. The package's declared Node floor is not a tested SWVF compatibility matrix.
   Install/update only through the owner's chosen route and consent. Use the prerequisites below for
   user-assisted Aeneas/Charon, Rust and Lean setup; keep every project pin unchanged. Run the
   read-only profile and resolver before extraction. FVS installs none of those tools.
2. **Select one complete source snapshot.** Acquire the agreed full SHA through the normal permission
   gate, retain it at an absolute path, and verify its actual HEAD, clean status, package version and
   `fv-skills/VERSION`. Set these variables to actual values; the SHA placeholder is not an install pin:

   ```bash
   FVS_SOURCE="/absolute/retained/fvs-source"
   FVS_SHA="<approved full 40-character commit SHA>"
   FVS_VERSION="<the approved release version, for example 3.0.0>"
   WORKTREE="/absolute/selected/actor-worktree"
   test "$(git -C "$FVS_SOURCE" rev-parse HEAD)" = "$FVS_SHA" || exit 1
   FVS_SOURCE_STATUS=$(git -C "$FVS_SOURCE" status --porcelain=v1 --untracked-files=all) || exit 1
   test -z "$FVS_SOURCE_STATUS" || exit 1
   test "$(node -p 'require(process.argv[1]).version' "$FVS_SOURCE/package.json")" = "$FVS_VERSION" || exit 1
   test "$(cat "$FVS_SOURCE/fv-skills/VERSION")" = "$FVS_VERSION" || exit 1
   ```

3. **Install only in the agreed scope.** Inspect existing FVS installations/local patches first and
   choose one channel per runtime. After permission for these exact local writes, the existing
   complete-source Claude route is:

   ```bash
   node "$FVS_SOURCE/scripts/build-hooks.js"
   test -f "$FVS_SOURCE/hooks/dist/fvs-check-update.js" || exit 1
   test -f "$FVS_SOURCE/hooks/dist/fvs-statusline.js" || exit 1
   (cd "$WORKTREE" && node "$FVS_SOURCE/bin/install.js" --claude --local)
   ```

   Run the hook build once per retained source snapshot before actor installs. A raw Git checkout
   omits ignored `hooks/dist`; the build copies the two source hooks without installing dependencies.
   Verify their installed bytes as well as the helper scripts. Keep the retained source fixed afterward.
   Use the selected runtime's existing flag instead of `--claude` when that route is qualified.
   For Pi's complete local-source package use `(cd "$WORKTREE" && pi install "$FVS_SOURCE" --local)`;
   retain that exact source snapshot. The unified `--pi` installer delegates to npm, so it cannot
   install an unpublished source pin. Exact registry prereleases are accepted by `--pi-version`
   only when the requested version is actually published. Plugin users need the actual plugin root
   and runtime role/capability checks; a catalog entry names a version, not a source snapshot.

   **Install FVS where the agents run.** The auto commands run FVS's scripts from the folder the installer
   wrote for the runtime: the user's home folder for a global install, the worktree for a local one. An
   agent in a sandbox or container sees only that sandbox's files, so install FVS there: in the sandbox's
   home with a global install, or in each worktree with a local one. A worktree does not share an ignored
   local install, because a worker's worktree is a fresh checkout that holds only committed files.
4. **Verify every actor installation.** Reload/start the normal session when the owner is ready.
   Read its installed version and manifest, compare the actual scripts to the selected source, and
   check role/tool access from that actor. Repeat for each worker worktree: ignored local installs
   do not propagate through Git ("Agent Orchestrator setup" and "Orca setup" below cover worktree
   installs). To share
   one local install instead, link each entry the install put under `.claude`, one by one, into a
   real per-worktree `.claude` folder. Linking the project's shared
   `settings.json` this way is fine: it holds the hooks, status line and project-wide rules, like a
   committed project settings file. Never link `.claude` itself or `settings.local.json`: that file
   holds each actor's permission grants, so it must stay a real, single-link file in each worktree
   (your environment may write it there).
   Recheck this nested layout on your environment. Rules kept in the main clone's
   `settings.local.json` stop reaching worktrees under this layout, and only worktrees created after
   the change get it. Keep one fixed trusted engine identity across the run. Local shell
   paths resolve to the selected installation even from a nested cwd; plugin resources remain rooted
   at the plugin, and Pi resolves package-relative resources from its skill directory.
   For Claude's Lean MCP tools, the project `.mcp.json` server key must be `lean-lsp`
   (`mcpServers.lean-lsp`); the executable/package name is `lean-lsp-mcp`. FVS agent allowlists use
   that server key. Preserve existing MCP entries and the project's pinned tools/resource caps.
   Configure it before native startup, or use a normal reload and verify actual tool discovery.
   Dependencies must be available before its first Lean diagnostic; installation alone proves neither.
5. **Initialize project choices through `/fvs:auto-init`.** Reuse the existing initial agreement.
   Select source/features, roots, worker/resource limits and execution authority only where missing.
   Recommend local markdown issues for a new project; preserve any existing tracker choice and use
   `/fvs:issues-setup` for an explicit change. Beads memory does not duplicate that task queue.
   Fresh setup requires the declared Aeneas and Charon executables locally even when resuming an
   externally prepared, validated extraction. Missing executables still produce `profile-blocked`;
   the retained witness does not bypass that presence check. Installing them does not qualify the
   tuple or replace the extraction's identity, correspondence and eligibility checks. Rerun the profile,
   not the extraction, when the only missing prerequisite was executable presence.
   Once a recorded extraction has succeeded, a missing Aeneas or Charon is a warning, and the run goes on to
   the spec phase.
6. **Optional memory.** Beads is optional and plain: one primary store in the primary checkout, never a
   store in each worktree. Workers read it and never write it.
   It holds decisions and pointers only. It is never a task queue and never decides whether a proof is accepted.
   FVS never runs `bd init`; set the store up yourself, with its own explained permission.
   Without Beads nothing in the auto track changes.
7. **Run only what the owner granted.** Initial scope/permissions and the final human decision remain
   explicit; routine stage transitions use the existing grants. Missing real provider access,
   unavailable extraction tuples or unsupported target shapes remain named partial/blocked outcomes.
   Report which checks used real tools and which used doubles. This setup grants neither publication
   nor the held public-API path. Keep Lean threads at the agreed cap (here `LEAN_NUM_THREADS=2`),
   serialize heavy work and use only controls available in the project's pinned build tools.

Controller permissions in auto mode:
- Before the run, the owner approves the controller's commands in the controller's own session. These are
  the FVS CLI, your environment's worker commands, `git` and the pinned Lean tools. `/fvs:auto-init` checks which steps of the run
  prompt on this machine and, only after the owner's yes, writes a minimal project allowlist for those
  steps and, for a push, the one rule that names the FVS push command (`fvs-auto-push.mjs`, which pushes one
  branch under the run's namespace to the destination recorded at init; it is a cooperative guard with hardening and
  not a security boundary); it writes no
  other permission setting, never writes a rule that allows a GitHub comment, review or merge, or a `git push`,
  and a `git push` allow rule already in the project settings stops the write (a plain `git push` is not covered
  by the push rule: the owner's other rules and permission mode decide it). `auto-permissions.md` has the rules,
  the push command, what FVS never allows and how to fix a step that keeps prompting. `auto-seats.md` says which seat (owner, orchestrator or worker) runs
  each operation. "Permissions and command rules" below gives the general habits for every session.
- Run one simple, auditable command per step: one FVS CLI operation with its `--input` file, one
  command of your environment's CLI or one `git` call. Compound commands (`&&`, `;`, pipes, `cd` plus a command, subshells) can
  trigger a permission prompt, and an unattended prompt may be aborted.
- If a command is denied or aborted, never retry it verbatim or reshape it to avoid review; report the hold if a plain command is also refused.
- FVS cannot promise that a host permission classifier allows any command, and it contains nothing
  designed to evade one.

## V2 run policy and runner boundary

For a new v2 project, read `auto-execution.md` for the run-policy choices. For
cancellation, replacement and small-proof progress, follow its "Cancel or replace a worker on the
default route". Your development environment may run locally or on a cloud host; no Linux-first
choice is imposed. Orchestration/research and pinned acquisition are network-enabled through the
configured tools and grants. The profile below only detects tools.

The confinement/tool matrix below qualifies a particular probe-inventory operation. It is not a
blanket SWVF networking or nested-sandbox requirement. The v2 compiler path uses the actual trusted
host with pinned inputs and needs its own real qualification. Keep
per-tool availability/distribution constraints and unsupported tuples explicit. Neither an installed
version line nor unit fixtures establish full orchestrator/Lean factory or cloud support.

## Prerequisites you install yourself

The profile and resolver install no prerequisites: you install every prerequisite below yourself.
These checks only detect; they never install, download or modify anything. The separate FVS install
example above is an explicit owner-run step after permission for its local writes.

| Prerequisite | Official source | Version check | What the profile reads |
|---|---|---|---|
| A development environment that starts workers in their own git worktrees | Its own installation documentation | Its own version command | Nothing: the profile checks no development environment, and FVS records no tested version of any. Optional examples and their install notes are in "Agent Orchestrator setup", "Orca setup" and "Herdr, T3-code and other environments". |
| Rust toolchain | https://rustup.rs | `rustup --version`, `cargo --version`, `rustc -vV` | `cargo` and `rustc` on PATH, any `rust-toolchain` pin, and `rustc -vV` run in the crate directory, where a pinned toolchain applies. |
| Lean through elan | https://github.com/leanprover/elan | `elan --version`, `lake --version` | `lean-toolchain`, a `lakefile.toml` or `lakefile.lean`, and `lake --version` run in the project root. |
| Aeneas and Charon | https://github.com/AeneasVerif/aeneas/releases | `aeneas -version`, `charon version` | The Aeneas revision your project pins, and the `aeneas` and `charon` executables for this host. |
| probe-aeneas | https://github.com/Beneficial-AI-Foundation/probe-aeneas/releases | `probe-aeneas --version` | Only after an extraction exists; judged together with the helpers below. Not needed for setup or extraction; "Probes and stage lines" below says what needs it. |

Aeneas and Charon come in one release archive per CPU and OS (asset names look like
`aeneas-macos-aarch64.tar.gz`). It holds `aeneas`, `charon`, `charon-driver`, a `rust-toolchain` file and
the Lean backend: unpack all of it, not just the two executables. Put it under
`.aeneas/releases/<rev>/<platform>/` in your project, or put `aeneas` and `charon` on PATH. `<rev>` is the
exact string your project pins (the `rev` in `lakefile.toml` or its `inputRev` in `lake-manifest.json`; a
release tag such as `nightly-2026.11.09-5a392f4` or a commit hash) and `<platform>` is your host's target
triple, which the first line of the profile prints. Charon works against one Rust nightly: the
`rust-toolchain` file in the archive names it and `charon toolchain-version` prints it. Make sure
`rustup toolchain list` shows it before you extract.

The confined probe-aeneas inventory also needs four helpers at exact versions: probe-rust
(https://github.com/Beneficial-AI-Foundation/probe-rust), scip (https://github.com/scip-code/scip/releases),
probe-lean (https://github.com/Beneficial-AI-Foundation/probe-lean/releases) and rust-analyzer with its
`rust-src` component (installed through rustup). Check them with `probe-rust --version`,
`scip --version`, `~/.local/bin/probe-lean-v4.31.0 --version` and `rust-analyzer --version`. That last
check can pass without `rust-src`, so also run `rustup component list --installed --toolchain 1.98.1`
and confirm that it lists an entry for `rust-analyzer` (such as `rust-analyzer-<target>`) and one for
`rust-src`. The resolver runs the same listing in the crate directory, so that toolchain must be the
one active there. The resolver finds probe-lean only as `~/.local/bin/probe-lean-<Lean version from lean-toolchain>`, with its libraries in
`~/.local/lib/probe-lean-<Lean version>`, so a `probe-lean` elsewhere on PATH does not count unless you
name it with a path override (see "Probes and stage lines" below). The pinned
downloads, digests and install steps for your host are printed by the resolver, which only reads:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/fvs-probe-inventory.mjs" resolve --project-root . --format text
```

The confined probe-aeneas inventory runs every tool check and the probe itself under the operating
system's confinement. On Linux x86_64 the confined probe-aeneas inventory uses bubblewrap, so you need `/usr/bin/bwrap`
(https://github.com/containers/bubblewrap; check it with `/usr/bin/bwrap --version`) and `/usr/bin/xz`
(check it with `/usr/bin/xz --version`) to unpack the probe-aeneas archive. The confined probe-aeneas
inventory there also needs native Linux tools, a PATH of absolute Linux directories without
Windows-mounted entries, and a HOME and project outside `/tmp`, `/var/tmp` and `/run`. The resolver's
guidance for the last prerequisite is: Check whether unprivileged user namespaces are permitted,
including any AppArmor restrictions. FVS does not change system security policy. Neither should you: if
confinement stays unavailable, the profile and the resolver say so and nothing runs, so use a host where
it is already permitted. On macOS the confinement is the system's `/usr/bin/sandbox-exec`, which needs no
installation.

## Check your host

Run the profile from your project root. It prints one verdict per item and, for every item that is not
green, one `next:` line:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/fvs-auto.mjs" profile --project-root . --format text
```

Add `--format json` for the same result with the raw evidence. The items are:

| Item | What it checks |
|---|---|
| `host` | Whether this host's target has a recorded confined run. It is never green, because the evidence covers one operation. |
| `rust` | The Rust toolchain and its host target. |
| `lean` | The Lean project files and Lake. |
| `aeneas` | The Aeneas pin, the installed Aeneas and Charon, and how they compare with the tested tuples. |
| `probe` | probe-aeneas, its helpers and the extraction provenance. |

`/fvs:auto-init` stops on a `missing`, `incompatible` or `unsupported-platform` verdict for any item
except `host` and `probe`. Those two never stop it, because no probe is needed for setup or extraction.
Below the items the text output also prints a `probes:` list and a `stages:` list; "Probes and stage
lines" below explains them.

## What each verdict means

| Verdict | Meaning |
|---|---|
| `supported-and-tested` | An exact tested tuple on this host, for the recorded operation only, with probe-aeneas and every helper at the tested version. The profile names the operation, tuple and platform it covers. |
| `available-but-unverified` | Present, but no recorded FVS run covers it. The reason says exactly why. This is not a failure. A reason that starts with `warning:` (pins that contradict each other, or a Charon or Lean that contradicts a tested Aeneas revision) is also this verdict and never stops setup. |
| `incompatible` | A concrete mismatch. Only the `probe` item prints it, and it never stops setup. Either `translation.json` records an Aeneas revision that was tested with a different Charon or Lean, or the project is on a tested tuple and probe-aeneas or one of its helpers is at a different version than the tested one, or this host cannot confine the run. Being absent from the tested list is never enough. |
| `missing` | A component is actually absent. For `rust`, `lean` and `aeneas` this stops `/fvs:auto-init`. A missing `probe` is only noted, because no probe is needed for setup or extraction. |
| `unsupported-platform` | This host's target has no recorded confined run, or no official probe-aeneas asset. Setup and extraction go on here. "Probes and stage lines" below says what the stages then need. |
| `not-extracted-yet` | The expected state of a fresh project: no `translation.json` and no Aeneas-generated Lean file yet. This is not a failure. |

The single next step is the `next:` line. These are printed verbatim; where the profile adds a lead-in
or a second sentence, the cell shows it:

| Situation | Item | Next step |
|---|---|---|
| `cargo` or `rustc` is not on PATH | `rust` | Install Rust with rustup (https://rustup.rs), then rerun the profile. |
| The Rust version could not be checked on this host | `rust` | Run rustc -vV in the crate directory yourself to confirm the toolchain. |
| `lean-toolchain` is missing or empty | `lean` | Add a lean-toolchain file to the project root pinning the Lean version your Aeneas backend uses. |
| No lakefile in the project root | `lean` | Create the Lean project (a lakefile.toml that requires the Aeneas Lean backend) in the project root. |
| `lake` is not on PATH | `lean` | Install elan (https://github.com/leanprover/elan); it provides lake and the pinned Lean toolchain. |
| The Lake version could not be checked on this host | `lean` | Run lake --version in the project root yourself to confirm the pinned toolchain. |
| No Aeneas requirement in the project | `aeneas` | Require the Aeneas Lean backend in lakefile.toml ([[require]] name = "aeneas" with a pinned rev). |
| `translation.json`, `lake-manifest.json` and `aeneas-config.yml` disagree (a warning: the run goes on) | `aeneas` | The usual step for the verdict, then the sentence that only clears the warning. Nothing here blocks the run: To clear the provenance warning: Regenerate the extraction so translation.json, lake-manifest.json and aeneas-config.yml agree, then rerun the profile. |
| Charon or Lean contradicts a tested Aeneas revision (a warning, not a stop) | `aeneas` | None required; the tuple is recorded as evidence, not a gate. To match the tested tuple instead: Install the Charon and Lean versions this Aeneas revision was tested with, or move to another Aeneas revision. |
| The installed toolchain matches no tested tuple | `aeneas` | None required to extract; results with this tuple stay unverified until a confined run is recorded for it. |
| The project has not been extracted | `probe` | Extract the crate with the shared aeneas-extract workflow (/fvs:aeneas-extract), then rerun the profile. |
| The extraction contradicts a tested tuple | `probe` | Not needed for setup or extraction: Pin the Charon and Lean versions this Aeneas revision was tested with (or move to another Aeneas revision), then re-extract. |

Other next steps name your own revision, host or paths, so the profile writes them for you: install
Aeneas and Charon for the pinned revision under `.aeneas/releases/<rev>/<platform>/`; run the resolver
above for a missing or drifted probe-aeneas or helper. On an `unsupported-platform` host, setup and
extraction go on, and a host with recorded confined-run evidence can also run the confined probe
inventory. Every `probe` step except the one for a project that is not extracted yet, and the `host`
step on an `unsupported-platform` host, starts with "Not needed for setup or extraction:", because no
probe is needed for setup or extraction. For an untested tuple the
`probe` step describes how to qualify it: run probe-aeneas confined against your project with its own
Aeneas, Charon and Lean, record the envelope, helper versions and platform, and add the tuple to
`TESTED_TUPLES` in a reviewed change. Until then it stays `available-but-unverified`.

## Probes and stage lines

The text profile ends with a `probes:` list and a `stages:` list. No probe is needed for setup or
extraction: `/fvs:auto-init`, the extraction and `record-extraction` go on without them, and a missing
probe never stops `auto-init`. Each probe adds one thing, and the profile names what you lose without it:

| Probe | What it adds | Without it |
|---|---|---|
| `probe-aeneas` | Rust-to-Lean mappings confirmed independently of Aeneas. | Every mapping is declared by Aeneas in `translation.json`, never exact, and generated Lean functions are not checked against `functions.json`. |
| `probe-rust` | The Rust atom inventory. | Rust names and spans come from `translation.json` alone, and Rust functions Aeneas did not translate are not detected. |
| `scip` | The code index `probe-rust` reads. | `probe-rust` cannot run. |
| `rust-analyzer` | The indexer `probe-rust` uses. | `probe-rust` cannot run. |
| `probe-lean` | The Lean atom list. | A Lean project commit other than the Rust commit is not reconciled with the published generated Lean files. |

Each probe has one status in the `probes:` list:

| Status | Meaning |
|---|---|
| `qualified` | The resolver checked it for the exact tested tuple of this project. |
| `present-unqualified` | Found, and it answers `--version`, but no tested tuple covers this project. Its output is used and labelled unverified. |
| `unverified-blocked` | Found, but the profile does not count its output as usable: its `--version` run fails, or `probe-aeneas` is older than 0.19.0. It adds no evidence until you replace it. The reason is printed. |
| `missing` | Not found. A `rust-analyzer` that is only the rustup proxy and fails to run counts as missing. |
| `not-checked` | The check did not run, and the reason is printed: an unreadable `lean-toolchain`, a refused path override, or no read-only confinement on this host to run the `--version` check in (including a host that refused to start the sandbox). It adds no evidence until the check can run. |

The stages `auto-top-specs` and `auto-execute` each need `lean`: a Lean project whose launcher is not shown to fail. The profile checks
no development environment: which one starts the workers is your choice. The probes add evidence for
`/fvs:map-code`, `/fvs:fc-plan` and `/fvs:trust-audit`. A lost probe does not stop a stage, and no stage
waits for one. The build check that `/fvs:auto-execute` runs in a fresh clean copy needs none of the probes.
The `stages:` list has one line for each stage, and the line starts with one of these:

| Stage line | Meaning |
|---|---|
| `ready` | `lake --version` ran in the project and worked. The probes only add evidence. |
| `ready, not confirmed` | The `lake --version` check was not performed (for example, this host has no read-only confinement to run it in, or the host refused to start the sandbox because FVS runs inside another sandbox), so Lean is not shown to work. The stage is not stopped. Run `lake --version` in the project root yourself. A `lake` that did start and exited with an error is different: that is `no route here`. |
| `no route here` | `lean` is missing, or `lake --version` ran and failed (the launcher is present but does not start, for example while elan has not installed the pinned toolchain). The line names the cause, then `first, the owner must ...`: the first step. The owner installs software or fixes the host. |

The recorded profile changes only when `init-state` runs again, so each step ends by naming that rerun.
Read the stage line before you start a stage: a `no route here` line says what is missing and who supplies it.

FVS looks for each helper in a fixed place: `probe-rust` on PATH or in `~/.cargo/bin`, `scip` in
`~/.probe-rust/tools` or on PATH, `rust-analyzer` on PATH, and `probe-lean` only as
`~/.local/bin/probe-lean-<Lean version>` with its libraries in `~/.local/lib/probe-lean-<Lean version>`.
When yours lives elsewhere, set the matching variable to an absolute path in the environment of the
command that runs the profile, the resolver or the engine:

| Variable | Names |
|---|---|
| `FVS_PROBE_RUST_PATH` | The `probe-rust` executable. |
| `FVS_SCIP_PATH` | The `scip` executable. |
| `FVS_PROBE_LEAN_PATH` | The `probe-lean` executable. |
| `FVS_PROBE_LEAN_LIBRARY_PATH` | The directory that holds the probe-lean libraries. |

Each path must be absolute and name an executable file (a directory, for the library). An empty
variable counts as unset, and the default place is used. A variable with a value that is unusable is
refused with its name in the reason, and the lookup never falls back to the default place, so you
cannot get a different binary than the one you named. The profile then still prints its table, with
the helpers `not-checked` and the refusal as the reason, and setup does not abort. Fix or unset the
variable and rerun. `rust-analyzer` and `probe-aeneas` have no override: put them on PATH.

Two contradictions are warnings, never stops: Aeneas versions that disagree across `translation.json`,
`lake-manifest.json` and `aeneas-config.yml`, and a Charon or Lean that contradicts a tested Aeneas
revision. The `aeneas` item prints both as `available-but-unverified` with a `warning:` reason. The
`probe` item prints the second one as `incompatible`, which also never stops setup. The run goes on if
the recorded extraction builds against the pinned Lean library, and a failed build stops at
`record-extraction`.

## A minimal Lean project for a Rust-only repository

A Rust repository with no Lean project needs one before `/fvs:auto-init`. FVS has no command that creates
it. Copy the files below, then change the names and the pin. The Lean version must be the one that your
Aeneas revision builds on; the run tuple of this release uses Lean 4.35.0 with Aeneas
`nightly-2026.11.09-5a392f4` ("Tested matrix").

```bash
printf 'leanprover/lean4:v4.35.0\n' > lean-toolchain
mkdir -p MyProject
cat > lakefile.toml <<'TOML'
name = "myproject"
defaultTargets = ["MyProject"]

[[require]]
name = "aeneas"
git = "https://github.com/AeneasVerif/aeneas.git"
subDir = "backends/lean"
rev = "<the Aeneas revision your project pins>"

[[lean_lib]]
name = "MyProject"
globs = ["MyProject.+"]
TOML
printf '%s\n' /.formalising /.lake /.aeneas >> "$(git rev-parse --git-path info/exclude)"
```

Run `lake update` once to create `lake-manifest.json`. Commit `lean-toolchain`, `lakefile.toml` and
`lake-manifest.json`. The exclude entries keep local state and caches out of git. They leave `.claude` alone,
because a shared permission file there may be committed. A build must also reach the spec and proof folders:
step 2 of `auto-top-specs.md` shows how to widen the module globs. Keep `defaultTargets` in `lakefile.toml`:
`probe-lean` builds and reads the libraries it names, so add each library that holds generated Lean files,
specs or proofs.

## API coverage tools and sandboxes

`probe-aeneas` is optional. It adds an API Coverage table to the pull requests ("The optional API coverage
probe" in `auto-init.md`), and no stage waits for it. This section says what it reads and where to install it.

**What it reads.** After the extraction, `aeneas-config.yml` in the project root records the build that the
probe must look at:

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

`crate.dir` is the crate root, relative to the project. `aeneas_args.dest` is the folder that holds
`translation.json`. `charon.cargo_args` holds the Cargo options that Charon was run with; leave the `charon`
block out when there were none. `defaultTargets` in `lakefile.toml` must name the libraries that
`probe-lean` has to read.

**Where to install it.** FVS runs the probe in an operating-system sandbox of its own, without a network. A
container or agent sandbox, such as `sbx`, often has no route to the download pages and often refuses a
second sandbox inside it. So prepare the tools outside it:

1. On the host, or in the base image that the sandbox starts from, install `probe-aeneas`, `probe-rust`,
   `scip`, `rust-analyzer` and the `probe-lean` built for the project's Lean version, from the sources in
   "Prerequisites you install yourself". The resolver's `setup:` lines give the exact command for each tool
   when the project is on a tested tuple.
2. Run the probe where its sandbox works: normally on the host, on a checkout of the same commit, with
   `fvs-probe-inventory.mjs run`. Copy the extract file that it writes to the place where the agents work.
3. If neither is possible, skip it. Inside the sandbox, answer **skip and continue** at `/fvs:auto-init`. The
   run then lists its functions from `translation.json`, and the pull requests print
   `API coverage probe: skipped (<reason>)`.

Tools baked into a base image do not make the nested sandbox work: when the profile says that the version
check was not run, take step 2 or step 3. Never weaken a sandbox to get the table.

### Unverified runs on a newer toolchain

The probe refuses a toolchain that is not in "Tested matrix". The owner may opt in to
`fvs-probe-inventory.mjs run --unverified`, which relaxes only the match with the tested versions. Its sandbox and its
output checks stay, and the result is always labelled `unverified`. **The versions below are not a tested tuple**:
no confined run is recorded for them, and this section adds nothing to "Tested matrix".

For a project on Lean `v4.35.0`, install these by hand. FVS installs none of them, because its installer covers
the pinned release for a tested tuple only:

| Tool | Version | Where the run looks for it |
|---|---|---|
| `probe-aeneas` | 0.22.1 (0.19.0 is the minimum) | PATH first, then the FVS-managed copy |
| `probe-lean` | 0.25.0, the build for Lean `v4.35.0` | `~/.local/bin/probe-lean-v4.35.0`, with its `lib` folder as `~/.local/lib/probe-lean-v4.35.0` |
| `probe-rust` | 0.11.0 | PATH, then `~/.cargo/bin/probe-rust` |
| `scip` | v0.10.0 | `~/.probe-rust/tools/scip`, then PATH |
| `rust-analyzer` with `rust-src` | from the nightly toolchain of the crate | PATH, through rustup |

A `rust-analyzer` that does not match the Rust toolchain of the crate can fail on `--lockfile-path`. The run then
exits 0 with an incomplete call graph, and FVS labels it degraded. Add both components to the nightly that the crate
pins, build the project, and run the probe into a new folder outside it:

```bash
PROBE="${CLAUDE_PLUGIN_ROOT}/scripts/fvs-probe-inventory.mjs"
OUT="$(mktemp -d)"
rustup component add rust-analyzer rust-src --toolchain "$CRATE_NIGHTLY"
(cd "$CRATE_DIR" && cargo fetch --locked)
lake build
node "$PROBE" run --project-root . --unverified --output "$OUT/extract.json" > "$OUT/run.json"
node "$PROBE" coverage "$OUT/extract.json" --translation "$TRANSLATION" --run-receipt "$OUT/run.json" --unverified --format markdown
```

Record the owner's approval first, with `record-probe --mode enabled --allow-unverified`. Without it the agents never
pass `--unverified`.

## Where FVS writes large files

Two settings move large files to a bigger volume. Set them in the environment that runs the commands.

- `FVS_EVIDENCE_DIR` is the folder for extraction evidence: the copy of the crate, the logs and the records
  of each attempt. The extraction recipe in `aeneas-extract.md` reads it, and falls back to
  `$HOME/.fvs/extractions`. The patch engine's `--out`
  option names the folder of one attempt (`auto-extract.md`).
- `FVS_WORKDIR` is the folder where `fvs-build-check.mjs` makes its clean copy of the project and of the
  prebuilt packages. The default is the system temporary folder, and `--workdir DIR` overrides it. The folder
  must be apart from the checkout, the packages and the receipts. The check first exports the committed
  project into that folder and checks the revisions of the packages. Only then, before it copies any package,
  it checks the space: it refuses when the free space is less than the size of the packages times the number
  of copies (one, or two when it compares with a spec base) plus 2 GiB. If the file system cannot say how much
  is free, the check does not stop there: it goes on, and a copy that runs out of room is refused when it happens. On Linux it first tries to clone one
  package file with the file system's block sharing (`FICLONE`) and does not skip the space check unless that
  clone works. It checks again before a full copy if a later clone fails. On macOS it cannot confirm a
  clone, because a copy-on-write copy can quietly fall back to a full one, so it always requires the full
  room. The lock that allows one build at a time stays in the system temporary folder in every case.

**Worktrees on another volume.** Each worktree needs its own copy of the primary checkout's
`.lake/packages`, and never a shared folder. A copy made with hard links (`cp -al`) fails with `EXDEV`
when the worktree is on another file system. Use a plain recursive copy there, after you check the free
space, because the packages folder is large.

## Keep `.formalising/` out of git

FVS keeps its local notes and auto-track state under `.formalising/` in your project. Nothing in this
walkthrough edits your git configuration, so exclude it yourself if you do not want it committed.
`.git/info/exclude` is local to your clone and is shared by its linked worktrees:

```bash
printf '/.formalising\n' >> "$(git rev-parse --git-path info/exclude)"
git check-ignore -v .formalising/
```

The second command prints the rule that matches; no output means the path is not ignored. An ignore
rule does not untrack files already committed: if `git ls-files .formalising/` lists anything, remove
it from the index yourself with `git rm -r --cached .formalising/`. Use `.gitignore` instead only if
your team agrees to share the rule.

## Permissions and command rules

These habits apply to every session in a run: the owner's, the orchestrator's and each worker's. FVS
writes a permission rule only after the owner has seen the exact rules and said yes (`/fvs:auto-init`;
see [the permissions page](auto-permissions.md)); the habits below need no file. They keep a run from stalling on a prompt nobody
answers. The FVS-specific part, what the controller needs approved and how to treat a denied or aborted
command, is in "Controller permissions in auto mode" above.

- **One simple command per call, for every worker.** No `;`, `&&`, `||`, pipes or subshells, and no `cd`
  followed by a command. Use `git -C <path> status` rather than changing directory first. Compound
  commands are the ones a permission layer most often stops.
- **Keep scratch work inside the worktree and plain.** Do not delete or move files, and avoid commands
  that wait for an answer.
- **A prompt nobody answers is aborted.** In one setup, permission prompts and dialogs left unanswered
  were each aborted after about 30 minutes ("Tool use aborted"), five times in a row, and the run
  stalled. The time and wording may differ on your version. An abort is an uncertain outcome, not a
  refusal: treat it as the uncertain-effect case above. Before you leave a run unattended, approve the
  commands each seat needs, or choose the host's permission mode on purpose.

The notes below apply only in the setup each one names. If it is not yours, skip the note.

- **Describe commands in words when you write to another session (optional note).** This applies only if
  you wrote a permission rule that asks before any command starting with a wildcard. Such a rule can
  match words inside quoted text, such as the message you send to a worker. If that message mentions a
  delete, a download or a version-control command, the host may prompt although nothing runs it. An allow
  rule for your environment's message command (for example `ao *`) does not help, because an ask rule
  takes precedence over an allow rule. Say what should happen in plain words ("remove the file", "fetch
  the branch"), and call your environment's command itself directly, not through a wrapper, so the rule
  sees the command it was written for. Where that command has no option to read its message from a file
  (`ao send` has none), keep the message plain.
- **Read pull requests without `gh api` (optional note).** This applies only if your permission rules or
  your project's own rules block `gh api`. Read a pull request with `gh pr view` and `gh pr diff`
  instead. `/fvs:aeneas-extract`'s read-only known-issues search uses `gh api` with an explicit read
  method, `gh search` or `curl` on a public page; where `gh api` is blocked it uses the other two, or
  records the search as `not checked`.
- **A command-rewriting hook changes what a rule sees (optional note).** Some setups install a hook that
  rewrites every shell command, for example to shorten its output; RTK is one such tool. The permission
  layer then sees the rewritten command. An allow rule written for the original form, such as `git fetch *`,
  no longer covers it, and every ask rule anchored on the start of a command needs a twin for the
  rewritten form. Such hooks have also been seen cutting JSON output short, which breaks any step that
  parses it. If a result looks cut off, exempt that command from the hook or switch the hook off for
  the run.

## Agent Orchestrator setup

Agent Orchestrator (AO) is one environment the auto track runs in; FVS needs nothing from AO beyond the
capabilities in `auto-seats.md`, and checks for none. The settings below belong to AO and to your
project. Run `ao <command> --help` on your version: it is the authority, and this section can lag behind
it.

**Install and check.** Install AO from https://github.com/OrchestratorInc/agent-orchestrator/releases (see also
https://docs.orchestrator.inc/installation) and check it with `ao --version`. FVS records no tested AO
version, so a version line shows that the CLI runs and nothing more. In the macOS app bundle the CLI is
`Contents/Resources/daemon/ao`: put its directory on PATH.

**Worktrees.** Every worker runs in its own linked git worktree. Ignored local files do not follow it: a
project-level FVS install (the `.claude` or `.codex` folder), `.formalising/` and local settings live
only in the checkout where they were made. That includes `git_identity`: put the approved disclosure trailer, or
"no AI trailer", in each worker brief, because `/fvs:checkpoint` in a linked worktree takes it from there. Choose one route per runtime and keep one trusted engine
identity for the whole run:
- Install FVS in each worker worktree once the worktree exists, repeating the exact-source steps above.
- Or install FVS once for your user account (`bin/install.js` with `--global`) so every worktree finds
  the same scripts.

**Project config.** `ao project set-config <id>` changes only the fields whose flags you pass:
`--agent-rules` or `--agent-rules-file` (standing instructions for workers), `--orchestrator-rules` or
`--orchestrator-rules-file` (the same for the orchestrator; a rules file is a path inside the repository),
`--model`, `--permission` (`default`, `accept-edits`, `auto` or `bypass-permissions`), `--worker-agent`,
`--orchestrator-agent`, `--env`, `--symlink`, `--post-create` and `--pre-remove`. `ao project get <id>
--json` prints what is saved. `--config-json` is different: it replaces the whole config, and a key it
does not know is ignored without a message, so a typo can leave the config nearly empty. Read the saved
config first, change one field, send the whole object back, and read it again.

**Model aliases and the model rule.** Put short aliases and one rule into the project's standing rules, so
every session picks models the same way: which job, which model, which effort. A shape to adapt:

```text
Model aliases: writer = <model id>; deep-review = <model id>; quick-review = <model id>.
Rule: start implementation workers with writer at <effort>. Start a hard review with deep-review at
<effort> and an easy review with quick-review at <effort>. A reviewer is never the model that wrote
the work it reviews.
```

FVS names no model: use ids and efforts your harness offers. `--model <id>` sets the project default and
`ao spawn --model <id>` overrides it for one session. A reasoning effort has no field flag of its own: it
sits in the agent's `agentConfig` and needs `--config-json`, with the warning above. This is separate from
FVS's own model settings (`/fvs:configure`, `model-profiles.md`), which choose models for FVS's stages.

**Rule changes reach only sessions that start afterwards.** AO resolves the config when a session
spawns, and a session reads its rules once, at its start. After you change rules, message every live
session in plain words that the rules changed and that it should re-read them with `ao project get <id>
--json`, or restart it. A session re-reads the saved rules the same way when it resumes and after its
context is compacted.

## Orca setup

Orca is another environment the auto track can run in. FVS needs nothing from Orca beyond the capabilities
in `auto-seats.md`, and checks for none. Everything in this section is an example, not tested: FVS records
no run in Orca, and these commands are read from Orca's own guides (`orca skills get orchestration` and
`orca skills get orca-cli`) and from `orca orchestration worker-start --help`; they were not run for this
guide. Run `orca <command> --help` on your version: it is the authority.

**Install and check.** Install Orca from its own documentation and check it with `orca --version`. On Linux
outside an Orca terminal the CLI is `orca-ide`, because a bare `orca` there can start the GNOME screen
reader, which is a different program and no use here.

**Worktrees.** Orca gives each worker its own git worktree. `orca worktree show
--worktree SELECTOR --json` and `orca worktree ps --json` give each path. A project-level FVS install and
`.formalising/` live only in the worktree where they were made, as in any environment: install FVS once
for your user account (`bin/install.js` with `--global`), or repeat the local install in each worktree.

**Starting a worker.** `orca orchestration worker-start --spec-file BRIEF --worktree new-top-level --repo
id:REPO --name NAME --agent claude --base-branch REF` starts one worker in a new worktree cut from the
working branch. Add `--model` and `--effort` only when you want to choose them. The worker ends with
`worker_done`, which wakes the orchestrator; do not poll. A worker started with `orca worktree create ...
--prompt` reports nothing back: read it with `orca agent read ID --json`.

**Base of new worktrees.** `--base-branch REF` on the command that creates the worktree, or once for the
project with `orca repo set-base-ref --repo id:REPO --ref origin/BRANCH`.

**Messages.** `orca orchestration send --to dispatch:ID --subject TOPIC --body TEXT`. A working worker gets
the message when its current turn ends, and a finished worker gets it as a follow-up task. The Orca guide
names no interrupt command, so redirect a worker by stopping it and starting a replacement.

**Reviewer.** The Orca guide names no built-in pull request reviewer. Check your version.

**Sandboxes.** A layout that keeps the shared filesystem the workflows assume is one docker sandbox per
project, with the orchestrator and all its workers in it and each worker in its own worktree. Install FVS
in the sandbox's home folder with the global install ("Install FVS where the agents run" above), so every
worktree in the sandbox finds it. If your workers run apart from the orchestrator's filesystem, see
`auto-seats.md`, "Reports".

## Herdr, T3-code and other environments

SWVF works in any multi-agent IDE or ADE that coordinates agents in git worktrees. Herdr and T3-code are two
more examples. This guide records no run in either and gives no commands for them: read their own
documentation, and check that they offer the capabilities that `auto-seats.md` lists. A sandbox, such as
Docker sandboxes, is optional. If you use one, install FVS inside it ("Install FVS where the agents run"
above). Beads memory is optional too (step 6 of the installation checklist).

## Codex trust

This applies when a seat runs Codex. What follows was seen in one setup; re-check it on your version.
- Skills load without trust. A project-level `.codex` install (its config and hooks) loads only when the
  project's exact path is trusted in `~/.codex/config.toml`: a `[projects."<absolute path>"]` table with
  `trust_level = "trusted"`. The owner makes that edit; FVS never writes it.
- In the setup this was seen in (Agent Orchestrator), a worktree resolves to its main repository root for
  this purpose, so one entry covers every worktree of the project. In another environment, check that each
  worktree path is trusted. A parent folder does not pass trust to a child path, there is no wildcard
  form, and the `-c` command-line option cannot grant trust.
- A project hook also needs its own trusted hash: a
  `[hooks.state."<clone>/.codex/hooks.json:session_start:0:0"]` table holding `trusted_hash`. A reinstall
  at another path changes both the key and the hash, so trust it again after any move.
- Until the hooks are trusted, a Codex worker stops at the hooks review prompt: its start fails with
  `agent-hooks-review-prompt`. Before the run, the owner starts Codex once in the project checkout, in the
  environment the workers use (a sandbox has its own Codex configuration), reviews the hooks and approves
  the prompt. Codex then holds the `trusted_hash` above.
- Check without a model call: `codex debug prompt-input` prints what a session would load.

## Owner-run steps

Some steps belong to the owner alone. The owner types them in a terminal of their own; an orchestrator or
worker only prepares them or hands over the exact command. `auto-seats.md` lists every operation by seat.
- Installing FVS in a scope, and installing the prerequisites.
- Changing host trust or permissions: the Codex trust entry, your environment's project or permission
  settings, a permission mode.
- Recording the scope agreement. The orchestrator drafts it with `fvs-auto-agreement.mjs`, which prints
  the fence, its digest and the one record command. The owner compares the digest with what they
  approved, then runs that command. A later agreement for a changed scope needs the overwrite
  confirmation, which is owner-run as well: in one setup the host's permission classifier refused it from
  the orchestrator, and the owner ran it. The helper never records anything.
- The final decision on a pull request.

If the owner explicitly delegates one of these steps to a session, that session writes the delegation and
the step it covers into its report.

## Starting a run with /goal

In Claude Code, `/goal` keeps a session working until a condition holds. An owner gate, such as waiting
for the owner to record the agreement, means the session cannot finish on its own. A goal that does not
accept the gate as done keeps the stop hook from ending the turn: in one setup the session sent nine
near-identical messages and then hit the cap of nine, twice. Use wording that accepts the gate:

```text
/goal Run the auto track under the current agreement until the first checked proof. Reaching an owner
gate, reported once in plain chat, counts as done for now.
```

Add a standing rule next to it: at an owner gate, say so once in plain chat and stop. If the session has
already started repeating itself, clear the goal and set it again with this wording.

## Optional: a council for tactical choices

A long unattended run meets small choices that are not the owner's, such as which of two proof strategies
to try first. A multi-model council skill can settle them without a pause. It asks several models the same
question and tallies the answers. One optional example is `tstack-council`
(https://github.com/t3dotgg/tstack), a generic multi-model council skill. FVS ships no council and needs
none: install one yourself if you want this pattern. Five rules bound it.

1. **Docs only.** No engine state field, command or script reads a council result. A run with one
   model works as it did before.
2. **The owner's boundaries stay closed.** A council never decides any of these, and no majority changes
   that. Only the owner decides:
   - an edit of upstream Rust source outside the recorded patches;
   - a Category-B semantic patch, unless the agreement holds the owner's `Council delegation:` entry
     (`/fvs:auto-init` asks for it), which covers such patches inside the agreed observer set only;
   - accepting, weakening or retiring a record in `externals.json` or a `Trusted/` axiom;
   - weakening a theorem or shrinking the scope;
   - a change to the agreement or to the crates;
   - `record-override`;
   - merging a pull request, reviewing it or commenting on it;
   - pushing a branch, and publishing anything (a pull request, a release, a package, a tag);
   - permissions, credentials and spend.
3. **Two of three, from three model families.** Proceed only when the council has three models from three
   genuinely distinct model families, every model gives an answer, and at least two of them pick the same
   concrete option inside the scope that the owner approved. A split, any abstention, or fewer than three
   distinct families is a human gate: ask the human directly.
4. **Write it down.** Record the question, the model families, the tally and the reason in the run notes or
   in the pull request description. Never record it in `decision.by`, which names the person who decided.
5. **Pause once.** If two of three agree that a human must decide, or the question reaches an owner
   boundary, pause once with the distilled options and treat the `/goal` turn as done. That ends the turn
   only. `read-state` stays open, and the run is not complete.

## Reports, links and owner questions

- **Links and paths.** A link that only one app opens, for example an in-app link of your development environment, is always
  followed by the plain absolute path of the file it points to. Every report and every next action that
  points to an artifact gives that path.
- **Owner questions in plain words.** Offer a short menu and leave room for free text. Each option says
  what happens next, what it costs and what stays blocked. Mark one option as recommended, with a
  one-line reason.

## Reading the primary checkout safely

While a run is going, look at the primary checkout through a read-only worktree at the same commit
rather than opening it in an editor. An editor's Rust language server can re-resolve `Cargo.lock` and
silently change an extraction input. Making Cargo fail instead of changing the lock file (its
`--locked` option) is an idea, not a tested rule: FVS has not checked that the extraction tools accept it.

## Tested matrix

This table mirrors `TESTED_TUPLES`; the code is the authority. The only tested operation is the confined
probe-aeneas inventory, on the rows below. The release run tuple has build-level evidence only. The paragraph
after the table describes it, and it is not a test of an auto-track operation.

| Operation | Tuple | Platform | Isolation | Evidence |
|---|---|---|---|---|
| confined probe-aeneas inventory | aeneas-6e167c9b-charon-0.1.225-lean-v4.31.0 | aarch64-apple-darwin | sandbox-exec | recorded confined run |
| confined probe-aeneas inventory | aeneas-6e167c9b-charon-0.1.225-lean-v4.31.0 | x86_64-unknown-linux-gnu | bubblewrap | recorded confined run |
| Release run tuple, any operation | Aeneas nightly-2026.11.09-5a392f4, Charon 0.1.315, Lean 4.35.0 | any | none | unverified until a recorded confined run; build-level evidence only |

The tuple is Aeneas 6e167c9b, Charon 0.1.225 and Lean 4.31.0, run with probe-aeneas v0.20.0 and tested with Beneficial-AI-Foundation/curve25519-dalek-lean-verify@0a22c281a9a14b6465a5473c200c7d3f1ac92df8.

Recorded helpers for the confined probe-aeneas inventory on aarch64-apple-darwin: probe-rust 0.11.0, scip version v0.10.0, probe-lean 0.14.0, rust-analyzer 1.98.1 (48a229ce 2026-09-01), with the rust-analyzer and rust-src components.

Recorded helpers for the confined probe-aeneas inventory on x86_64-unknown-linux-gnu: probe-rust 0.11.0, scip version v0.10.0, probe-lean 0.14.0, rust-analyzer 1.98.1 (48a229c 2026-09-01), with the rust-analyzer and rust-src components.

The run tuple of this release is Aeneas `nightly-2026.11.09-5a392f4` (commit `5a392f4b80a4d0d05abc240eb2a7fa70622a9a35`),
Charon 0.1.315 and Lean 4.35.0, on Rust `nightly-2026-09-17`. It is the tuple that the libcrux-verify project
pins, and the project's recorded extraction names it (Aeneas `nightly-2026.11.09-5a392f4`, Charon 0.1.315, run
on `aarch64-apple-darwin`). It is also the newest Aeneas revision on Lean 4.35.x: the next Aeneas commit moves
to Lean 4.36. What is recorded against it is that project's extraction and three clean-copy `lake build --wfail` runs on
Lean 4.35.0. They show that the project builds. They are not a test of any auto-track operation, and not of
another project, host or tuple. No confined probe-aeneas inventory and no probe run is recorded for it, so it
stays unverified until a confined run is recorded against it and it is added to `TESTED_TUPLES` in a reviewed
change. The earlier pilot tuple (Aeneas `nightly-2026.09.30-0855ce1`, Charon 0.1.274, Lean 4.31.0) is not the
tuple of this release and is no longer listed.

Linux x86_64 is not validated for FVS extraction or acceptance, even though official binaries exist and the confined probe-aeneas inventory has a recorded run there. One probe run never qualifies the whole auto track. FVS does not choose your tools: your project pins its own Aeneas, Charon and Lean. A combination that is not listed here shows as `available-but-unverified`, and setup and extraction go on. The extraction engine's path parser was written against real Charon 0.1.315 output. No other platform, tuple or operation has a recorded run of the confined probe-aeneas inventory, and the build-level evidence above qualifies nothing.
