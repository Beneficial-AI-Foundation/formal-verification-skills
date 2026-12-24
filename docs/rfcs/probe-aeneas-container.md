# RFC: running probe-aeneas in a container

| | |
|---|---|
| Issue | #141 (the optional native probe is #140) |
| Status | Feasibility study. **The empirical part is blocked.** No runner is proposed for merge. |
| Date | 2026-12-24 |

## What was and was not done

**Empirical offline container execution is blocked in this environment.** The Docker CLI (29.7.2) is
installed, but its daemon is stopped and `/var/run/docker.sock` does not exist. `probe-aeneas` 0.22.1 is not
installed, and there is no approved Aeneas consumer checkout on Lean `v4.35.0`.

**Zero container builds and zero container runs were performed for this document.** It records no measurement
of a container. The text uses three labels:

- **Verified**: read in this repository's code, or in the release list of the upstream project.
- **Analysis**: follows from the verified facts or from how the tools are designed. Nobody ran it.
- **MISSING EMPIRICAL MEASUREMENT**: only a run can answer it. The protocol below says how.

**Recommendation.** Do not add a container runner now. Use the fallback in "What to use today". Run the
parity protocol when a Docker daemon, `probe-aeneas` 0.22.1 and an approved consumer are available, and decide
from its results.

## Verified facts

### In this repository

- The Schema 3.0 check, `validateEnvelope` in `scripts/fvs-probe-inventory.mjs`, reads the JSON only: schema
  name, schema version `3.0`, tool name, `probe-aeneas` 0.19.0 or newer, and the types of the atom fields. It is
  runner-agnostic: it does not know where the file was made.
- The `coverage` command calls that check, then joins the extract with `translation.json`. So it can already
  read an extract from a container, with no new code. It labels the table `UNVERIFIED` unless `--run-receipt`
  gives the receipt of a verified `run` of these exact files. A container run has no such receipt.
- The `run` command is not runner-agnostic. Without `--unverified` it accepts only the pinned `probe-aeneas`
  0.20.0, by digest and by version. It starts the probe itself, under `sandbox-exec` on macOS and under
  bubblewrap on Linux. It has no container mode.
- `scripts/fvs-probe-linux.mjs` is x86_64-only. `planLinuxSandbox` refuses any host that is not Linux x64, its
  seccomp filter accepts only x86_64 system calls, and the release table marks `aarch64-unknown-linux-gnu` as
  unsupported. `--unverified` does not lift this. So the FVS runner cannot run inside a `linux/arm64` container.
- Both runners write the extract to private staging, check it, and publish it only as a new file: an existing output
  is refused and left unchanged.
- The macOS policy lets the probe write to `.lake`, `.verilib`, `target`, `data` and `index.scip` in the project.
  The Linux runner gives it a disposable copy of the project, mounted at the original path. A container needs
  such a copy too; a read-only mount of the project alone is not enough.
- The Linux runner mounts `$CARGO_HOME` read-only and sets `CARGO_NET_OFFLINE=true`.
- The only tested tuple uses Lean `v4.31.0`. No receipt exists for Lean `v4.35.0`, for `probe-aeneas` 0.22.1 or
  for any container.

### On the host used for this study

Installed: `probe-aeneas` 0.20.0, `probe-lean` 0.25.0 (for Lean `v4.35.0`), `probe-rust` 0.11.0, `scip` at
`~/.probe-rust/tools/scip`, Lean `v4.35.0` and `rust-analyzer` 1.100.0-nightly. Absent: a running Docker
daemon, `probe-aeneas` 0.22.1 and an approved Lean `v4.35.0` consumer.

### Upstream release assets

Read from the GitHub release lists. The names are verified; no asset was downloaded or run.

| Tool and release | `linux/arm64` | `linux/amd64` | macOS arm64 | Other prebuilt assets |
|---|---|---|---|---|
| `Beneficial-AI-Foundation/probe-aeneas` `v0.22.1` | yes: `probe-aeneas-aarch64-unknown-linux-gnu.tar.xz` | yes | yes | macOS x86_64, Windows x86_64 |
| `Beneficial-AI-Foundation/probe-rust` `v0.11.0` | yes: `probe-rust-aarch64-unknown-linux-gnu.tar.xz` | yes | yes | macOS x86_64, Windows x86_64 |
| `sourcegraph/scip` `v0.10.0` | yes: `scip-linux-arm64.tar.gz` | yes | yes | macOS x86_64 |
| `Beneficial-AI-Foundation/probe-lean` `v0.25.0` | **no** | yes: `probe-lean-v4.35.0-linux-x86_64.tar.gz` | yes: `probe-lean-v4.35.0-darwin-arm64.tar.gz` | none |

The three `linux/arm64` archives have a `.sha256` file beside them. The FVS setup steps name the `scip`
release under the `scip-code` organisation; confirm the owner before a digest is pinned.

**How `probe-lean` is built for a Lean version.** The `lean-toolchain` file on the tag `v0.25.0` says
`leanprover/lean4:v4.28.0-rc1`, not `v4.35.0`. The `v4.35.0` in an asset name is the build target, not the pin of the
tag. The release workflow (`release.yml`) makes each asset in four steps:

1. It writes `leanprover/lean4:<target>` to `lean-toolchain` and removes `.lake`. It keeps `lake-manifest.json`.
2. It runs `tools/resolve-cli-rev.sh <target>` to find the `lean4-cli` revision for that Lean version.
3. It changes only the `rev` of the `lean4-cli` `[[require]]` in `lakefile.toml`.
4. It runs `lake --keep-toolchain update Cli`, `lake build`, `lake build tests` and `.lake/build/bin/tests`.

## The seven open questions

### Q1. Can a Linux container read the `.olean` files that macOS built?

- **Verified:** the probe reads a built Lean project, and FVS asks for `lake build` before the run. The macOS
  policy lets it write to `.lake`.
- **Analysis:** an `.olean` file is tied to the exact Lean version. It is meant to be portable between 64-bit
  little-endian hosts, and Mathlib shares one cache across operating systems. Native products (object files,
  shared libraries, precompiled modules) are not portable. Lake can also find that a recorded trace does not
  match on another platform and rebuild, which is slow, or impossible without a network.
- **MISSING EMPIRICAL MEASUREMENT:** whether `probe-lean` 0.25.0 on Linux loads a `.lake` tree that macOS built
  with Lean `v4.35.0`, and whether Lake starts a rebuild. Until then, assume that the container needs its own
  `.lake`, built on Linux.

### Q2. What do proc-macros, C headers and `cfg` change?

- **Verified:** `probe-rust` indexes the crate through `rust-analyzer`. When `cargo metadata` fails inside it, the
  probe can still exit 0 with a partial call graph; FVS now reports such a run as degraded.
- **Analysis:** proc-macros and build scripts run on the platform of the container, so a macOS `target/` is no use
  and they must compile again on Linux. A crate that binds a C library needs its headers and a C compiler in the
  image. Items under `#[cfg(target_os = "macos")]` or `#[cfg(target_arch = ...)]` can differ from the ones that
  Charon extracted on macOS, and then a function looks missing when it is only configured out.
- **MISSING EMPIRICAL MEASUREMENT:** the difference in functions and call edges on a consumer with proc-macros,
  with a C dependency, and with platform `cfg` items; and whether a `--target` in `charon.cargo_args` removes it.

### Q3. `$CARGO_HOME` mounted `:ro`, or `cargo vendor`?

- **Verified:** the bubblewrap runner already works from a read-only `$CARGO_HOME`, offline.
- **Analysis:** prefer the read-only mount, because it leaves the project unchanged. Mount only the `registry/`
  and `git/` folders: the rest of `$CARGO_HOME` can hold `credentials.toml` and programs of the host. Run
  `cargo fetch --locked` first. `cargo vendor` needs no mount, but it adds a source replacement to the Cargo
  configuration and moves the dependency sources, so paths in the extract can change.
- **MISSING EMPIRICAL MEASUREMENT:** a full offline run (`--network none`) with each choice, including a crate
  with a git dependency, and whether Cargo or `rust-analyzer` fails on a lock or cache file in a `:ro` mount.

### Q4. Do all tools exist for `linux/arm64`?

- **Verified: no.** `probe-aeneas`, `probe-rust` and `scip` do. `probe-lean` `v0.25.0` publishes only
  `darwin-arm64` and `linux-x86_64`, so a native `linux/arm64` image cannot be made from prebuilt binaries. This
  is the image that an Apple Silicon host runs by default.
- **Analysis:** two ways are left. Compile `probe-lean` from source for `linux/arm64` inside the image: it runs
  at native speed, but its binary matches no published checksum. Or use a `linux/amd64` image under emulation:
  every binary is a published one, but Lean and `rust-analyzer` run slower and emulation can fail in its own ways.
  The best fix is upstream: ask `probe-lean` for a `linux-arm64` asset.
- **MISSING EMPIRICAL MEASUREMENT:** whether `probe-lean` compiles for `linux/arm64` with Lean `v4.35.0`, and the
  time, peak memory and result of the arm64 source build against the amd64 emulation on the same consumer.

### Q5. A matrix of images, or one Lean-only base?

- **Verified:** `probe-lean` assets are named per Lean version, and `rust-analyzer` must fit the Rust toolchain of
  the crate.
- **Analysis:** a full matrix (Lean version × Rust toolchain × architecture × probe release) grows too fast to
  keep tested. Prefer one base for each Lean version and architecture, with the four fixed tools, and a small
  layer on top for the Rust toolchain that the crate pins. That layer must be built while there is a network.
  A Lean-only base is smaller, but every user then builds the probe tools too.
- **MISSING EMPIRICAL MEASUREMENT:** the size of each layer, the build time, and how often the Rust layer has to
  change for a real consumer.

### Q6. How does the result reach agents in a sandbox, without Docker-in-Docker?

- **Verified:** the example `sbx` skill has a `.sbx/handoffs/` folder between host and sandbox. The skill mounts it
  **writable** for the agents, because they put draft pull request texts there. The skill also forbids builds on
  the host against `.sbx/`.
- **Analysis:** run the container on the host, never inside the agent sandbox. A Docker socket in the sandbox
  would give the agents control of the host. The steps are:
  1. The owner fetches the agreed commit into a separate host checkout, by its full SHA.
  2. The host runs the container on a disposable copy, with no network, and keeps the SHA-256 of the extract.
  3. The host puts the extract, the commit SHA and the checksum in a folder for probe results, for example
     `.sbx/handoffs/probe/`. That folder is a separate mount with `readOnly: true`. Check for symlinks before
     the write, as the skill says.
  4. The agents run `coverage` on the file. They start no container.

  The container runs build scripts and proc-macros from agent-written code. So it is a security boundary: no
  network, no capabilities, no credentials, and no mount of the home folder.
- **MISSING EMPIRICAL MEASUREMENT:** whether `sbx` honours a read-only mount nested in the writable
  `.sbx/handoffs/`. If not, use a sibling folder such as `.sbx/probe-artifacts/`.

### Q7. Official pinned images, or images that users build?

- **Verified:** FVS pins the native probe by digest and trusts a tuple only with a recorded receipt. There is no
  `PROBE_IMAGES` table in the code today.
- **Analysis:** do the same for containers, in two steps. First, a user builds a local image, and its extract is
  always `unverified`, the same as a native `--unverified` run. Later, if receipts exist, add a `PROBE_IMAGES`
  table that maps a tested tuple to an image by `sha256` digest, never by tag. An official image also needs an
  owner, a rebuild plan for security updates, and a registry. FVS has none of them yet.
- **MISSING EMPIRICAL MEASUREMENT:** a passing parity run, which is the evidence that a `PROBE_IMAGES` entry would
  have to cite. No digest is proposed here, because no image exists.

## UNBUILT PROTOTYPE SKETCH — NOT TESTED

This Dockerfile was never built. It shows the shape for `linux/arm64` with `probe-lean` from source. Each value in
`<...>` must be filled in from a published checksum or a reviewed commit. The build fails until then.

```dockerfile
# UNBUILT PROTOTYPE SKETCH — NOT TESTED. Do not use it for results.
FROM debian:bookworm-slim@sha256:<base image digest> AS base
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl git xz-utils build-essential pkg-config clang \
 && rm -rf /var/lib/apt/lists/*
ENV HOME=/opt/probe-home ELAN_HOME=/opt/elan RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo
ENV PATH=/opt/probe/bin:/opt/elan/bin:/opt/cargo/bin:/usr/local/bin:/usr/bin:/bin

# elan and rustup, each installed from a pinned, checksummed installer (steps left out of the sketch).
# RUN ... install elan,   then: elan toolchain install leanprover/lean4:v4.35.0
# RUN ... install rustup, then: rustup toolchain install <crate toolchain> -c rust-analyzer -c rust-src

# probe-lean v0.25.0 has no linux-arm64 asset, so this stage compiles it, with the steps of its release.yml.
# The tag pins Lean v4.28.0-rc1. The first test checks that pin, so a wrong commit stops the build.
FROM base AS probe-lean-src
ARG PROBE_LEAN_COMMIT=<full commit of tag v0.25.0>
ARG LEAN_TARGET=v4.35.0
RUN git clone https://github.com/Beneficial-AI-Foundation/probe-lean /src/probe-lean
WORKDIR /src/probe-lean
RUN git checkout --detach "$PROBE_LEAN_COMMIT" \
 && test "$(cat lean-toolchain)" = "leanprover/lean4:v4.28.0-rc1" \
 && printf 'leanprover/lean4:%s\n' "$LEAN_TARGET" > lean-toolchain \
 && rm -rf .lake
# Only the rev of the lean4-cli [[require]] changes. awk reads one paragraph at a time and fails unless it
# changed exactly one.
RUN CLI_REV="$(tools/resolve-cli-rev.sh "$LEAN_TARGET")" && test -n "$CLI_REV" \
 && awk -v rev="$CLI_REV" 'BEGIN { RS = ""; ORS = "\n\n" } /\[\[require\]\]/ && /lean4-cli/ { n += sub(/rev *= *"[^"]*"/, "rev = \"" rev "\"") } { print } END { exit n != 1 }' \
      lakefile.toml > /tmp/lakefile.toml \
 && cp /tmp/lakefile.toml lakefile.toml && git diff --stat
RUN lake --keep-toolchain update Cli \
 && lake build && lake build tests && .lake/build/bin/tests
# The library folder has the layout of the prebuilt archive: lib/ProbeLean*, with no lean/ level. The copy is made
# here with cp, because COPY of a folder that matches a wildcard copies what is in it and loses its name.
RUN mkdir -p /out/lib && cp -r .lake/build/lib/lean/ProbeLean* /out/lib/
# TO CHECK: the paragraphs of lakefile.toml.

FROM base
ARG PROBE_AENEAS_SHA256=<from probe-aeneas-aarch64-unknown-linux-gnu.tar.xz.sha256>
ARG PROBE_RUST_SHA256=<from probe-rust-aarch64-unknown-linux-gnu.tar.xz.sha256>
ARG SCIP_SHA256=<from scip-linux-arm64.tar.gz.sha256>
RUN set -eu; cd /tmp; \
    baif=https://github.com/Beneficial-AI-Foundation; \
    curl -fsSLO "$baif/probe-aeneas/releases/download/v0.22.1/probe-aeneas-aarch64-unknown-linux-gnu.tar.xz"; \
    curl -fsSLO "$baif/probe-rust/releases/download/v0.11.0/probe-rust-aarch64-unknown-linux-gnu.tar.xz"; \
    curl -fsSLO "https://github.com/sourcegraph/scip/releases/download/v0.10.0/scip-linux-arm64.tar.gz"; \
    echo "$PROBE_AENEAS_SHA256  probe-aeneas-aarch64-unknown-linux-gnu.tar.xz" | sha256sum -c -; \
    echo "$PROBE_RUST_SHA256  probe-rust-aarch64-unknown-linux-gnu.tar.xz" | sha256sum -c -; \
    echo "$SCIP_SHA256  scip-linux-arm64.tar.gz" | sha256sum -c -; \
    mkdir -p /opt/probe/bin "$HOME/.probe-rust/tools" "$HOME/.local/bin" "$HOME/.local/lib"; \
    tar -xJf probe-aeneas-*.tar.xz --strip-components=1 -C /opt/probe/bin; \
    tar -xJf probe-rust-*.tar.xz --strip-components=1 -C /opt/probe/bin; \
    tar -xzf scip-linux-arm64.tar.gz -C "$HOME/.probe-rust/tools" scip; \
    rm -f /tmp/*.tar.*
COPY --from=probe-lean-src /src/probe-lean/.lake/build/bin/probe-lean /opt/probe-home/.local/bin/probe-lean-v4.35.0
COPY --from=probe-lean-src /out/lib/ /opt/probe-home/.local/lib/probe-lean-v4.35.0/
USER 65532:65532
ENTRYPOINT ["probe-aeneas"]
```

The `linux/amd64` variant uses the prebuilt `probe-lean-v4.35.0-linux-x86_64.tar.gz` and has no source stage.

## Reproduction and native-vs-container parity protocol

Nobody has run these steps. Run them on an Apple Silicon host with the Docker daemon started, and record the output
of each step. `$FVS` is the FVS `scripts` folder. The other folders are separate from each other and from the project:

- `$TREE` is a prepared copy of the project. Every container gets it read-only (`:ro`).
- `$RESULTS` holds the native reference and the logs. No container ever mounts it, so no container can change what
  it is compared with.
- `$EXPERIMENTS` gets one new folder for each container run, with an empty `work` and an empty `out` folder. These
  two are the only writable mounts, and no other run uses them.

Export the variables, and run each block below as its own `bash` script. Every block stops at its first error. The
blocks of steps 3 and 5 set `noclobber`, so they never write over a file that exists.

1. **Choose the consumer.** The owner approves one Aeneas project on Lean `v4.35.0`, by full commit SHA, with
   its `translation.json`, `aeneas-config.yml` and `lake-manifest.json`. Check it out at `$PROJECT`.
2. **Prepare while there is a network.** In `$PROJECT`, run `lake exe cache get` if it uses Mathlib, then
   `lake build`. In the crate, run `cargo fetch --locked`. Now make `$TREE` for step 5, before the native run
   writes to the project: one copy with the `.lake` that macOS built, and one with a `.lake` built on Linux.
3. **Native reference.** Install `probe-aeneas` 0.22.1 for macOS arm64 by hand and check its `.sha256`. Then run:

   ```bash
   set -euo pipefail
   set -o noclobber
   node "$FVS/fvs-probe-inventory.mjs" run --project-root "$PROJECT" \
     --probe "$NATIVE_PROBE" --unverified --output "$RESULTS/native.json" \
     > "$RESULTS/native.run.json" 2> "$RESULTS/native.log"
   ```

   Stop if `native.run.json` says `"degraded":true`: a partial graph is no reference.
4. **Build the image** from the completed sketch. Record the image ID, its size and the build time. Do it for
   `linux/arm64` (source build) and `linux/amd64` (emulation).
5. **Container run, offline.** Give each run its own `$NAME`, such as `macos-lake` (never `native`), and its own new folder: when
   the name was used before, the `mkdir` or the log redirection fails and no container starts. The checkout is mounted read-only at `/src`. The probe has to write
   to its project, so the container first copies `/src` into the empty `work` folder, which is mounted at the
   original path so that the paths in the extract agree. Mount what is below and nothing else:

   ```bash
   set -euo pipefail
   set -o noclobber
   RUN="$EXPERIMENTS/$NAME"
   mkdir "$RUN" && mkdir "$RUN/work" "$RUN/out" && docker run --rm --network none --read-only --cap-drop ALL \
     --security-opt no-new-privileges --user "$(id -u):$(id -g)" --tmpfs /tmp \
     --mount "type=bind,src=$TREE,dst=/src,readonly" \
     --mount "type=bind,src=$HOME/.cargo/registry,dst=/opt/cargo/registry,readonly" \
     --mount "type=bind,src=$HOME/.cargo/git,dst=/opt/cargo/git,readonly" \
     --mount "type=bind,src=$RUN/work,dst=$PROJECT" \
     --mount "type=bind,src=$RUN/out,dst=/out" \
     --env CARGO_NET_OFFLINE=true --entrypoint /bin/sh \
     "$IMAGE_ID" -c 'cp -a /src/. "$1"/ && exec probe-aeneas extract "$1" -o /out/extract.json' sh "$PROJECT" \
     > "$RESULTS/$NAME.log" 2>&1
   ```

   The host writes the log, outside every mount. After the container exits with 0, the host copies the extract
   beside the reference. `cp -n` replaces nothing, and a link is refused:

   ```bash
   set -euo pipefail
   RUN="$EXPERIMENTS/$NAME"
   test -f "$RUN/out/extract.json" && test ! -L "$RUN/out/extract.json" \
     && test ! -e "$RESULTS/$NAME.json" && cp -n "$RUN/out/extract.json" "$RESULTS/$NAME.json"
   ```

   Do it twice: with the `.lake` that macOS built, and with a `.lake` built on Linux (Q1). Repeat with
   `cargo vendor` in place of the two Cargo mounts (Q3). Run steps 6 to 9 for each `$NAME`.
6. **Schema 3.0 validation.** Both commands must exit 0 and print the same count:

   ```bash
   set -euo pipefail
   node "$FVS/fvs-probe-inventory.mjs" "$RESULTS/native.json" --format count
   node "$FVS/fvs-probe-inventory.mjs" "$RESULTS/$NAME.json" --format count
   ```

7. **Compare counts and translations.** Make the coverage of both extracts with the same `translation.json`. The
   JSON has the counts and, for each function, its Rust name, Lean name and class. The `diff` must be empty:

   ```bash
   set -euo pipefail
   for side in native "$NAME"; do
     node "$FVS/fvs-probe-inventory.mjs" coverage "$RESULTS/$side.json" \
       --translation "$TRANSLATION" --unverified --format json > "$RESULTS/$side.coverage.json"
   done
   diff "$RESULTS/native.coverage.json" "$RESULTS/$NAME.coverage.json"
   ```

8. **Compare the graph.** Coverage does not show call edges, so compare them on the raw extracts:

   ```bash
   set -euo pipefail
   for side in native "$NAME"; do
     jq -S '.data | map_values({language, kind, translation: ."translation-name",
       status: ."verification-status", dependencies: ((.dependencies // []) | sort)})' \
       "$RESULTS/$side.json" > "$RESULTS/$side.graph.json"
   done
   diff "$RESULTS/native.graph.json" "$RESULTS/$NAME.graph.json"
   ```

9. **Check for a degraded run.** `grep -iE 'cargo metadata|--lockfile-path' "$RESULTS/$NAME.log"` must find
   no failure. An exit status of 0 is not enough.
10. **Check the confinement.** A run with one dependency removed from the Cargo cache must fail and must not
    download it. The container must change nothing in `$TREE`, in `$PROJECT` or in the Cargo cache of the host.
    Record the SHA-256 of `native.json` before the first container run, and check it again after the last one.
11. **Repeat** on a consumer with proc-macros, a C dependency and platform `cfg` items (Q2). Explain every
    difference, or the parity is not shown.

The container passes only when steps 6 to 10 pass on an approved consumer. A pass on one consumer covers that tuple
and that architecture only. It adds no entry to `TESTED_TUPLES`: that needs its own reviewed receipt.

## What to use today

1. **Native probe on the host, outside `sbx` (#140).** On an extracted project, run
   `fvs-probe-inventory.mjs run`. Lean `v4.35.0` has no qualified receipt yet, so the owner must opt in with
   `--unverified`. The run stays confined, Schema 3.0 is still checked, and every result is labelled
   `unverified`. Copy the extract to the agents as in Q6.
2. **Clean skip.** Answer **skip and continue** at `/fvs:auto-init`. The run lists its functions from
   `translation.json`, and the pull requests print `API coverage probe: skipped (<reason>)`. No stage waits for
   the probe.

Inside a `linux/arm64` sandbox only the second one works, because the Linux runner is x86_64-only.
