# Optional starter examples for SWVF

These files are optional reference templates for running the FVS 3.0.0 auto track (SWVF). FVS core
is ADE-agnostic and requires none of them. Copy, adapt, or skip any item here to match your host,
sandbox, and multi-agent IDE.

| Example | Purpose |
|---|---|
| [sandbox-setup-skill/SKILL.md](sandbox-setup-skill/SKILL.md) ([README](sandbox-setup-skill/README.md)) | Agent-driven setup for a credential-free Docker `sbx` sandbox with Orca as an example ADE, plus safe host-side draft-PR handoff. |
| [goal-prompt-template.md](goal-prompt-template.md) | Copy-paste `/goal` prompts for end-to-end, 2-part snapshot and 3-stacked-PR runs, proof filling, restacking and spec hardening in Claude Code, Codex, and Antigravity (`agy`). |
| [council-skill/SKILL.md](council-skill/SKILL.md) | Generic ADE adaptation of `tstack-council` for three-provider read-only tactical review that keeps FVS owner trust boundaries closed. |

See [the SWVF auto-track guide](../auto-track.md) for the short walkthrough, diagrams, and links to
the full engine references.
