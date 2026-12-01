# Sandbox setup example skill (`orca-sandbox-setup`)

This optional example shows one way to isolate an FVS 3.0.0 auto-track run inside a credential-free
Docker `sbx` sandbox with Orca as the multi-agent IDE. FVS core is ADE-agnostic and does not require
this skill, Docker `sbx`, or Orca.

## Why this layout

Running autonomous workers with permission prompts disabled requires safety boundaries outside the
agent:

- The sandbox works on an isolated clone under `<repo>/.sbx/repo` and puts worker worktrees under
  `<repo>/.sbx/worktrees`.
- The selected read-only Git metadata directory (`HOST_GIT_RO`: either your verified host
  `<repo>/.git` after confirming no credential-bearing config entries exist, or a sanitized
  read-only bare mirror) is mounted read-only and wired as the sandbox's `host` remote so sandbox
  agents can fetch owner-confirmed commits without receiving any GitHub token.
- `.formalising/` is kept as a real, git-excluded directory inside the sandbox clone and each
  worktree (never symlinked).
- Draft pull requests cross back to the host as local branch refs plus plain-text request files. You
  fetch both base and candidate refs over SSH, pin both exact SHAs, inspect the complete three-dot
  diff (including `.github/`), push the pinned SHA, verify the remote head matches, and run
  `gh pr create --draft -R OWNER/REPO` with an owner-approved host-only body file.

## How to use

1. Copy `SKILL.md` into your local skills directory (for example `~/.agents/skills/orca-sandbox-setup/SKILL.md`,
   and symlink into `~/.claude/skills/` if using Claude Code).
2. Replace placeholder paths and the base Docker `sbx` template name with your own values.
3. Start an agent session on your host machine in your repository and invoke `/orca-sandbox-setup`
   (or point your coding agent directly at `SKILL.md`).
4. Approve each human gate (`sbx env create`, agent sign-ins, Orca SSH host setup) as the agent
   stops for you.
5. Once connected, open the main sandbox workspace and paste a prompt from
   [`../goal-prompt-template.md`](../goal-prompt-template.md).
