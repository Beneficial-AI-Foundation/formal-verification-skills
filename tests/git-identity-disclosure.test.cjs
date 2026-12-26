'use strict';

// The commit identity and the AI disclosure of a project: `git_identity` in .formalising/fvs-config.json.
// Every git call here runs with its own HOME and its own global configuration, in a repository made for the test.

const { after, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { track, cleanup } = require('./helpers/temp-registry.cjs');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const template = () => JSON.parse(read('fv-skills/templates/config.json'));
const ANONYMOUS = 'agent <agent@<sandbox-host>.docker.internal>';

after(cleanup);

// A repository whose HOME and global configuration are its own, so that nothing here reaches the real ones.
function sandbox() {
  const base = track(fs.mkdtempSync(path.join(os.tmpdir(), 'fvs-git-identity-')));
  const home = path.join(base, 'home');
  const repo = path.join(base, 'repo');
  fs.mkdirSync(home);
  const globalConfig = path.join(home, '.gitconfig');
  fs.writeFileSync(globalConfig, '[user]\n\tname = Global Person\n\temail = global@example.net\n');
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (cwd, ...args) => {
    const run = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env });
    assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`);
    return run.stdout.trim();
  };
  git(base, 'init', '-q', repo);
  return { base, repo, env, git };
}

describe('git_identity in the configuration', () => {
  it('ships unset, next to the keys that were there', () => {
    const config = template();
    assert.deepEqual(config.git_identity, { user_name: null, user_email: null, disclosure: null, trailer: null });
    for (const key of ['model_profile', 'native_decide', 'stage_overrides', 'model_overrides', 'spec_review', 'knowledge_bases']) {
      assert.ok(Object.hasOwn(config, key), `${key} is still in the template`);
    }
    assert.equal(config.native_decide, 'ask');
  });
});

describe('the commands say the same', () => {
  const flat = (file) => read(file).replace(/\s+/g, ' ');

  it('every checkpoint copy follows git_identity and has no fixed ban', () => {
    for (const file of ['commands/fvs/checkpoint.md', 'pi/skills/fvs-checkpoint/SKILL.md', 'plugins/fvs/skills/checkpoint/SKILL.md']) {
      const text = flat(file);
      assert.doesNotMatch(text, /NEVER add "Co-Authored-By"/i, file);
      for (const needed of ['`git_identity` in `.formalising/fvs-config.json`', 'NO AI trailer and NO `Co-Authored-By` line', '`disclosure` `"none"`', '`disclosure` `"pipeline"` or `"custom"` with a valid `trailer`', 'after a blank line', '/fvs:configure',
        'one `Name: value` line', 'no control character', 'check the alternative again', 'git var GIT_AUTHOR_IDENT', 'git var GIT_COMMITTER_IDENT', 'With no user to ask']) {
        const wanted = file.startsWith('commands/') ? needed : needed.replace('/fvs:configure', 'configure');
        assert.ok(text.includes(wanted), `${file}: ${wanted}`);
      }
      assert.doesNotMatch(text, /git commit[^\n]*-m/, `${file}: a message in quotes is read by the shell`);
    }
  });

  it('the commit step of checkpoint passes any message to git unread by the shell', () => {
    const block = read('commands/fvs/checkpoint.md').match(/```bash\n(git commit -F - <<'(\w+)'\n\{approved message\}\n\2)\n/);
    assert.ok(block, 'the message is a quoted heredoc');
    const { base, repo, env, git } = sandbox();
    const sentinel = path.join(base, 'ran');
    const message = `spec: add $(touch ${sentinel}) \`touch ${sentinel}\` $HOME "quoted" 'single'\n\n- a \\ line\n\nCo-authored-by: SWVF`;
    fs.writeFileSync(path.join(repo, 'a'), 'x');
    git(repo, 'add', 'a');
    const run = spawnSync('bash', ['-c', block[1].replace('{approved message}', () => message)], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(git(repo, 'log', '-1', '--format=%B'), message);
    assert.equal(fs.existsSync(sentinel), false);
  });

  it('auto-init checks the author and the committer on a fresh and on a resumed run', () => {
    for (const file of ['fv-skills/workflows/auto-init.md', 'commands/fvs/auto-init.md', 'commands/fvs/configure.md']) {
      const text = flat(file);
      for (const needed of ['git var GIT_AUTHOR_IDENT', 'git var GIT_COMMITTER_IDENT']) assert.ok(text.includes(needed), `${file}: ${needed}`);
    }
    const workflow = flat('fv-skills/workflows/auto-init.md');
    assert.match(workflow, /on every run, fresh or resumed[^.]*before the first commit/i);
    assert.match(workflow, /--get-all user\.name/);
    assert.match(workflow, /Stop when either one is anonymous or is not the recorded identity/);
  });

  it('configure offers it under Project policies, within four choices', () => {
    const text = flat('commands/fvs/configure.md');
    assert.match(text, /at most four choices: \*\*Agent compatibility\*\*, \*\*Review defaults\*\*, \*\*Project policies\*\*, \*\*Back\*\*/);
    assert.match(text, /\*\*Proof policy \(`native_decide`\)\*\*, \*\*Commit identity & disclosure \(`git_identity`\)\*\*, \*\*Back\*\*/);
    assert.match(text, /avoid \| ask \| allow/);
    for (const choice of ['Disclose nothing (`"none"`, default)', 'Pipeline identity (`"pipeline"`)', 'Custom trailer (`"custom"`)']) assert.ok(text.includes(choice), choice);
  });

  it('configure and auto-init ask, preview, write one key and stay out of the global configuration', () => {
    for (const file of ['commands/fvs/configure.md', 'commands/fvs/auto-init.md', 'fv-skills/workflows/auto-init.md']) {
      const text = flat(file);
      for (const needed of ['git_identity', '"none"', '"pipeline"', '"custom"', ANONYMOUS, 'git config --local']) assert.ok(text.includes(needed), `${file}: ${needed}`);
      assert.match(text, /preview|Show the exact section/i, file);
      assert.match(text, /never (?:with |run )?`git config --global`/i, file);
    }
    for (const file of ['commands/fvs/configure.md', 'fv-skills/workflows/auto-init.md']) {
      assert.match(flat(file), /linked worktrees share the repository-local/i, file);
      assert.match(flat(file), /preserve every other key/, file);
    }
  });

  it('a run without an owner keeps a recorded disclosure, and adds no trailer only when none is recorded', () => {
    const workflow = flat('fv-skills/workflows/auto-init.md');
    assert.match(workflow, /non-interactive run there is no owner to ask, so leave `git_identity` as it is\. A recorded `disclosure` still holds: with `"pipeline"` or `"custom"`, the worker briefs and the checkpoints carry the recorded trailer line, and with `"none"` they carry none\. Only when `git_identity` is missing or its `disclosure` is `null`, add no AI trailer\. Stop before the first commit when the author is unset or is the anonymous container identity/);
    for (const file of ['commands/fvs/auto-init.md', 'pi/skills/fvs-auto-init/SKILL.md', 'plugins/fvs/skills/auto-init/SKILL.md']) {
      assert.match(flat(file), /With no owner to ask, a recorded `disclosure` still holds, trailer included; add no AI trailer only when it is unset\. Stop when the identity is unset or anonymous\./, file);
    }
    for (const file of ['fv-skills/workflows/auto-init.md', 'commands/fvs/auto-init.md']) assert.doesNotMatch(flat(file), /no owner to ask[.,] add no AI trailer/i, file);
    assert.match(flat('commands/fvs/checkpoint.md'), /An unset or `null` `disclosure` adds no trailer/);
  });

  it('a worker in a linked worktree takes the disclosure from its brief or the primary checkout, and else adds none', () => {
    for (const file of ['commands/fvs/checkpoint.md', 'pi/skills/fvs-checkpoint/SKILL.md', 'plugins/fvs/skills/checkpoint/SKILL.md']) {
      assert.match(flat(file), /linked worktree that file is often absent.*1\. the worker brief you were started with: the approved trailer line, or "no AI trailer"; 2\. `git_identity` in the `\.formalising\/fvs-config\.json` of the primary checkout.*When neither gives one, add no trailer\./, file);
    }
    assert.match(flat('fv-skills/workflows/auto-init.md'), /in each worker brief: `\.formalising\/fvs-config\.json` is often absent from a linked worktree/);
    assert.match(flat('fv-skills/references/auto-setup.md'), /put the approved disclosure trailer, or "no AI trailer", in each worker brief/);
  });

  it('the workflow example has the keys of the template', () => {
    const block = read('fv-skills/workflows/auto-init.md').match(/```json\n(\{\n {2}"git_identity"[\s\S]*?\n\})\n```/);
    assert.ok(block, 'the workflow shows the section');
    assert.deepEqual(Object.keys(JSON.parse(block[1]).git_identity), Object.keys(template().git_identity));
  });

  it('the sandbox guide sends the owner to auto-init instead of a global identity', () => {
    const text = flat('docs/examples/sandbox-setup-skill/SKILL.md');
    assert.doesNotMatch(text, /git config --global/);
    for (const needed of ['/fvs:auto-init', '/fvs:configure', 'git_identity']) assert.ok(text.includes(needed), needed);
  });
});
