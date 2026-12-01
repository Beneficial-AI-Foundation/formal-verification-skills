# FVS 3.0.0 Documentation Site (Verso Blueprint)

This directory contains the Lean 4 Verso Blueprint source for the Formal Verification Skills (FVS)
documentation site:

- `FvsDocs/Blueprint.lean`: landing page and chapter assembly
- `FvsDocs/Chapters/QuickStart.lean`: overview, quick start, and runtime install table
- `FvsDocs/Chapters/AutoTrack.lean`: SWVF lifecycle, seats, and trust boundaries
- `FvsDocs/Chapters/StarterKit.lean`: optional sandbox skill, `/goal` templates, and council summary
- `FvsDocs/Chapters/FunctionalCorrectness.lean`: interactive Rust-to-Lean FC workflow, reviews, and trust audit
- `FvsDocs/Chapters/PapersAndCrypto.lean`: direct paper formalisation and iterative crypto loop
- `FvsDocs/Chapters/AllTracks.lean`: all FVS tracks, command bundles, and full references

## Build locally

Requires `elan` / `lake` (matching `lean-toolchain`):

```bash
cd docs/site
LEAN_NUM_THREADS=2 ./scripts/ci-pages.sh
```

The generated static site is written to `docs/site/_out/site/html-multi/` (git-ignored along with
`docs/site/.lake/`).

## GitHub Pages deployment (one-time owner setup)

The workflow [`.github/workflows/docs-pages.yml`](../../.github/workflows/docs-pages.yml) builds the
site with read-only permissions on pull requests and deploys strictly from `main`. Before the first
deployment succeeds, a repository owner must enable GitHub Pages once:

1. Open **Settings -> Pages** in GitHub.
2. Under **Build and deployment -> Source**, select **GitHub Actions**.
3. Push to `main` (or trigger **Docs Pages (Verso Blueprint)** via `workflow_dispatch` on `main`).
