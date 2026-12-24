'use strict';

// The commit identity and the AI disclosure of a project: `git_identity` in .formalising/fvs-config.json.
// Every git call here runs with its own HOME and its own global configuration, in a repository made for the test.

const { before, after, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { track, cleanup } = require('./helpers/temp-registry.cjs');

const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const template = () => JSON.parse(read('fv-skills/templates/config.json'));
const NAME = 'Example Author';
const EMAIL = 'author@example.org';
const ANONYMOUS = 'agent <agent@<sandbox-host>.docker.internal>';
const identity = (extra = {}) => ({ user_name: NAME, user_email: EMAIL, disclosure: 'none', trailer: null, ...extra });
const withCode = (code) => (error) => error.code === code;

let api;
before(async () => { api = await import(pathToFileURL(path.join(root, 'scripts', 'fvs-auto-boundary.mjs')).href); });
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
  const local = (key) => spawnSync('git', ['-C', repo, 'config', '--local', '--get', key], { encoding: 'utf8', env }).stdout.trim();
  return { base, home, repo, env, git, local, globalConfig, globalBefore: fs.readFileSync(globalConfig, 'utf8') };
}

describe('git_identity in the configuration', () => {
  it('ships unset, next to the keys that were there', () => {
    const config = template();
    assert.deepEqual(config.git_identity, { user_name: null, user_email: null, disclosure: null, trailer: null });
    for (const key of ['model_profile', 'native_decide', 'stage_overrides', 'model_overrides', 'spec_review', 'knowledge_bases']) {
      assert.ok(Object.hasOwn(config, key), `${key} is still in the template`);
    }
    assert.equal(config.native_decide, 'ask');
    assert.equal(api.resolveGitIdentity(config).configured, false);
  });

  it('replaces only its own section and keeps every other key, known or not', () => {
    const config = { ...template(), future_key: { nested: [1, { deep: true }] } };
    config.git_identity.later_field = 'kept';
    const original = structuredClone(config);
    const next = api.withGitIdentity(config, identity({ disclosure: 'pipeline', trailer: 'Co-authored-by: SWVF' }));
    assert.deepEqual(config, original, 'the given configuration is not changed in place');
    const { git_identity: written, ...others } = next;
    const { git_identity: _, ...before_ } = original;
    assert.deepEqual(others, before_);
    assert.deepEqual(written, { ...identity({ disclosure: 'pipeline', trailer: 'Co-authored-by: SWVF' }), later_field: 'kept' });
    assert.equal(api.withGitIdentity(next, { disclosure: 'none' }).git_identity.trailer, null, 'turning disclosure off drops the trailer');
  });

  it('counts as configured only with an author and a disclosure', () => {
    assert.equal(api.resolveGitIdentity({ git_identity: identity() }).configured, true);
    for (const missing of ['user_name', 'user_email', 'disclosure']) {
      const partial = missing === 'disclosure' ? identity({ disclosure: null }) : { ...identity(), user_name: null, user_email: null };
      assert.equal(api.resolveGitIdentity({ git_identity: partial }).configured, false, missing);
    }
    assert.throws(() => api.resolveGitIdentity({ git_identity: identity({ user_email: null }) }), withCode('anonymous-identity'));
    assert.throws(() => api.resolveGitIdentity({ git_identity: 'someone' }), withCode('git-identity-invalid'));
  });
});

describe('AI disclosure in a checkpoint message', () => {
  const message = 'spec(aeneas): add field_add\n\n- state the bound';

  it('adds nothing when it is unset or "none"', () => {
    for (const config of [{}, template(), { git_identity: identity() }, { git_identity: identity({ trailer: 'Co-authored-by: SWVF' }) }]) {
      assert.equal(api.formatCheckpointMessage(message, config), message);
    }
  });

  it('appends the exact trailer for "pipeline" and "custom", and git reads it as a trailer', () => {
    const { repo, env } = sandbox();
    for (const [disclosure, trailer] of [['pipeline', 'Co-authored-by: SWVF'], ['custom', 'Assisted-by: our proof pipeline']]) {
      const result = api.formatCheckpointMessage(message, { git_identity: identity({ disclosure, trailer }) });
      assert.equal(result, `${message}\n\n${trailer}`);
      const parsed = spawnSync('git', ['-C', repo, 'interpret-trailers', '--parse'], { input: `${result}\n`, encoding: 'utf8', env });
      assert.equal(parsed.stdout.trim(), trailer);
    }
  });

  it('refuses an unknown mode and a trailer that is empty, not a trailer or more than one line', () => {
    const reject = (extra) => assert.throws(() => api.formatCheckpointMessage(message, { git_identity: identity(extra) }), withCode('git-identity-invalid'), JSON.stringify(extra));
    reject({ disclosure: 'always' });
    for (const trailer of [null, '', '   ', 'no colon here', 'A: b\nSigned-off-by: someone', 'A: b\rC: d', 'A: \u0000', 'A: \u001b[2Jb', 'A: b\u0000', 'A: b\u007f', 'A\u001b: b', 'A: b\u202ec']) {
      reject({ disclosure: 'pipeline', trailer });
      reject({ disclosure: 'custom', trailer });
      if (trailer !== null) reject({ disclosure: 'none', trailer });
    }
    assert.ok(api.formatCheckpointMessage(message, { git_identity: identity({ disclosure: 'custom', trailer: 'Assisted-by: Équipe de preuve' }) }).endsWith('Équipe de preuve'));
  });
});

describe('commit author', () => {
  it('refuses the container default and a missing or incomplete author', () => {
    for (const [name, email] of [
      ['agent', 'agent@my-project.docker.internal'], ['agent', 'agent@docker.internal'], [NAME, 'agent@MY-PROJECT.DOCKER.INTERNAL'],
      ['', EMAIL], ['  ', EMAIL], [null, EMAIL], [NAME, ''], [NAME, null], [undefined, undefined], [NAME, 'agent@localhost'], [NAME, 'nobody'],
    ]) {
      assert.equal(api.isAnonymousIdentity(name, email), true, `${name} <${email}>`);
    }
    assert.equal(api.isAnonymousIdentity(NAME, EMAIL), false);
    const { repo, env, local } = sandbox();
    const config = { git_identity: identity({ user_name: 'agent', user_email: 'agent@my-project.docker.internal' }) };
    assert.throws(() => api.applyRepoLocalGitIdentity(repo, config, { confirmed: true, env }), withCode('anonymous-identity'));
    assert.throws(() => api.applyRepoLocalGitIdentity(repo, template(), { confirmed: true, env }), withCode('identity-unset'));
    assert.equal(local('user.name'), '');
  });

  it('sets the repository-local author, also for a linked worktree, and leaves the global file alone', () => {
    const { base, home, repo, env, git, local, globalConfig, globalBefore } = sandbox();
    const config = { git_identity: identity() };
    assert.throws(() => api.applyRepoLocalGitIdentity(repo, config, { env }), withCode('confirmation-required'));
    assert.equal(local('user.name'), '', 'nothing is set before the owner confirms');

    assert.deepEqual(api.applyRepoLocalGitIdentity(repo, config, { confirmed: true, env }), { user_name: NAME, user_email: EMAIL, scope: 'repository-local' });
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'first');
    assert.equal(git(repo, 'log', '-1', '--format=%an <%ae>'), `${NAME} <${EMAIL}>`);
    const linked = path.join(base, 'linked');
    git(repo, 'worktree', 'add', '-q', linked);
    git(linked, 'commit', '-q', '--allow-empty', '-m', 'second');
    assert.equal(git(linked, 'log', '-1', '--format=%an <%ae>'), `${NAME} <${EMAIL}>`);

    assert.equal(fs.readFileSync(globalConfig, 'utf8'), globalBefore);
    assert.deepEqual(fs.readdirSync(home), ['.gitconfig']);
  });

  it('replaces another repository-local author only with a yes for that', () => {
    const { repo, env, git, local } = sandbox();
    git(repo, 'config', '--local', 'user.email', 'earlier@example.com');
    const config = { git_identity: identity() };
    assert.throws(() => api.applyRepoLocalGitIdentity(repo, config, { confirmed: true, env }), withCode('confirmation-required'));
    assert.equal(local('user.email'), 'earlier@example.com');
    assert.equal(local('user.name'), '', 'a refusal leaves no half-set author');
    api.applyRepoLocalGitIdentity(repo, config, { confirmed: true, overwrite: true, env });
    api.applyRepoLocalGitIdentity(repo, config, { confirmed: true, env });
    assert.equal(local('user.email'), EMAIL);
  });

  it('refuses a malformed name or address, and writes no key when any field is bad', () => {
    const { repo, env, local } = sandbox();
    const refused = (extra) => {
      assert.throws(() => api.applyRepoLocalGitIdentity(repo, { git_identity: identity(extra) }, { confirmed: true, overwrite: true, env }), (error) => ['anonymous-identity', 'git-identity-invalid'].includes(error.code), JSON.stringify(extra));
      assert.deepEqual([local('user.name'), local('user.email')], ['', ''], JSON.stringify(extra));
    };
    for (const user_name of ['agent', 'Agent', 'A\u0000B', 'A\nB', 'A\rB', 'A\u001bB', 'Doe, Jane', 'A <B', 'A>', '"Jane"', "'Jane'", 'Jane.', 'Jane,', ' Jane']) refused({ user_name });
    for (const user_email of ['author@example.org,', '<author@example.org>', 'author@example.org>', 'a,b@example.org', '"a"@example.org', 'author@example.org.', 'author@example.org\u0000', 'author@example.org\n', 'a@b@example.org', '.a@example.org', 'author@-example.org']) refused({ user_email });
    refused({ disclosure: 'custom', trailer: 'A: \u0000' });
    refused({ disclosure: 'always' });
    for (const user_name of ["Miles O'Brien", 'Zoë Ångström', 'J. R. Smith']) assert.equal(api.resolveGitIdentity({ git_identity: identity({ user_name }) }).user_name, user_name);
    assert.equal(api.resolveGitIdentity({ git_identity: identity({ user_email: '123+someone@users.noreply.example.com' }) }).configured, true);
  });

  it('refuses several recorded values, and replaces them all with a yes for that', () => {
    const { repo, env, git } = sandbox();
    const all = () => git(repo, 'config', '--local', '--get-all', 'user.email').split('\n');
    // The last value is the wanted one, so reading only that one would see nothing to ask about.
    for (const value of ['earlier@example.com', EMAIL]) git(repo, 'config', '--local', '--add', 'user.email', value);
    const config = { git_identity: identity() };
    assert.throws(() => api.applyRepoLocalGitIdentity(repo, config, { confirmed: true, env }), withCode('confirmation-required'));
    assert.deepEqual(all(), ['earlier@example.com', EMAIL]);
    api.applyRepoLocalGitIdentity(repo, config, { confirmed: true, overwrite: true, env });
    assert.deepEqual(all(), [EMAIL]);
  });

  it('writes through no link to another configuration file', () => {
    const apply = (s) => assert.throws(() => api.applyRepoLocalGitIdentity(s.repo, { git_identity: identity() }, { confirmed: true, overwrite: true, env: s.env }), withCode('git-config-linked'));
    for (const make of ['symlinkSync', 'linkSync']) {
      const s = sandbox();
      const config = path.join(s.repo, '.git', 'config');
      // The global file as the repository's own: a write would change the author everywhere.
      fs.rmSync(config);
      fs[make](s.globalConfig, config);
      apply(s);
      assert.equal(fs.readFileSync(s.globalConfig, 'utf8'), s.globalBefore, make);
    }
    const s = sandbox();
    const other = path.join(s.base, 'other.git');
    fs.renameSync(path.join(s.repo, '.git'), other);
    fs.symlinkSync(other, path.join(s.repo, '.git'));
    const before = fs.readFileSync(path.join(other, 'config'), 'utf8');
    apply(s);
    assert.equal(fs.readFileSync(path.join(other, 'config'), 'utf8'), before);
  });

  it('looks at the author and the committer that git would really use', () => {
    const config = { git_identity: identity() };
    const s = sandbox();
    api.applyRepoLocalGitIdentity(s.repo, config, { confirmed: true, env: s.env });
    assert.deepEqual(api.verifyEffectiveGitIdentity(s.repo, config, { env: s.env }), { user_name: NAME, user_email: EMAIL });
    const effective = (extra, code) => assert.throws(() => api.verifyEffectiveGitIdentity(s.repo, config, { env: { ...s.env, ...extra } }), withCode(code), JSON.stringify(extra));
    effective({ GIT_AUTHOR_EMAIL: 'agent@my-project.docker.internal' }, 'anonymous-identity');
    effective({ GIT_COMMITTER_NAME: 'agent' }, 'anonymous-identity');
    effective({ GIT_AUTHOR_NAME: 'Someone Else' }, 'identity-mismatch');
    effective({ GIT_COMMITTER_EMAIL: 'else@example.com' }, 'identity-mismatch');
    assert.throws(() => api.verifyEffectiveGitIdentity(s.repo, template(), { env: s.env }), withCode('identity-unset'));
    for (const [key, value, code] of [['author.email', 'agent@my-project.docker.internal', 'anonymous-identity'], ['author.name', 'Someone Else', 'identity-mismatch'], ['committer.email', 'else@example.com', 'identity-mismatch'], ['committer.name', 'agent', 'anonymous-identity']]) {
      const fresh = sandbox();
      fresh.git(fresh.repo, 'config', '--global', key, value);
      assert.throws(() => api.applyRepoLocalGitIdentity(fresh.repo, config, { confirmed: true, env: fresh.env }), withCode(code), key);
      assert.equal(fresh.local('user.name'), '', `${key}: nothing is written when the result would not be used`);
    }
  });

  it('writes nothing when another setting would still win over the repository-local author', () => {
    const config = { git_identity: identity() };
    const other = 'Someone Else';
    const pair = (key, value) => ({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: key, GIT_CONFIG_VALUE_0: value });
    const worktree = (key, value) => (s) => { s.git(s.repo, 'config', 'extensions.worktreeConfig', 'true'); s.git(s.repo, 'config', '--worktree', key, value); };
    const included = (s) => { const file = path.join(s.base, 'included'); fs.writeFileSync(file, `[user]\n\tname = ${other}\n`); s.git(s.repo, 'config', '--local', 'include.path', file); };
    const cases = {
      'worktree user.name': worktree('user.name', other), 'worktree user.email': worktree('user.email', 'else@example.com'), 'worktree author.name': worktree('author.name', other), 'worktree committer.email': worktree('committer.email', 'else@example.com'),
      'included user.name': included, 'included user.name, also recorded': (s) => { s.git(s.repo, 'config', '--local', 'user.name', other); included(s); },
      'session user.email': () => pair('user.email', 'else@example.com'), 'session author.name': () => pair('author.name', other), GIT_AUTHOR_NAME: () => ({ GIT_AUTHOR_NAME: other }), GIT_COMMITTER_EMAIL: () => ({ GIT_COMMITTER_EMAIL: 'else@example.com' }),
      GIT_DIR: (s) => { s.git(s.base, 'init', '-q', 'elsewhere'); return { GIT_DIR: path.join(s.base, 'elsewhere', '.git') }; },
    };
    for (const [what, prepare] of Object.entries(cases)) {
      const s = sandbox();
      const env = { ...s.env, ...prepare(s) };
      const file = path.join(s.repo, '.git', 'config');
      const before = fs.readFileSync(file, 'utf8');
      assert.throws(() => api.applyRepoLocalGitIdentity(s.repo, config, { confirmed: true, overwrite: true, env }), withCode('identity-mismatch'), what);
      assert.equal(fs.readFileSync(file, 'utf8'), before, what);
    }
    const same = sandbox();
    worktree('user.name', NAME)(same);
    assert.equal(api.applyRepoLocalGitIdentity(same.repo, config, { confirmed: true, env: { ...same.env, ...pair('user.email', EMAIL) } }).user_name, NAME, 'a setting that says the same is no conflict');
  });

  it('refuses a folder that is no repository, and a repository without a configuration file', () => {
    const config = { git_identity: identity() };
    const s = sandbox();
    const apply = (at) => () => api.applyRepoLocalGitIdentity(at, config, { confirmed: true, env: s.env });
    assert.throws(apply(s.home), withCode('git-config-failed'));
    assert.deepEqual(fs.readdirSync(s.home), ['.gitconfig']);
    const file = path.join(s.repo, '.git', 'config');
    fs.rmSync(file);
    assert.throws(apply(s.repo), withCode('git-config-missing'));
    assert.equal(fs.existsSync(file), false);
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
    const recorded = { git_identity: identity({ disclosure: 'pipeline', trailer: 'Co-authored-by: SWVF' }) };
    assert.ok(api.formatCheckpointMessage('spec: x', recorded).endsWith('\n\nCo-authored-by: SWVF'));
  });

  it('the workflow example is a section that the rules accept once it is filled in', () => {
    const block = read('fv-skills/workflows/auto-init.md').match(/```json\n(\{\n {2}"git_identity"[\s\S]*?\n\})\n```/);
    assert.ok(block, 'the workflow shows the section');
    const shown = JSON.parse(block[1]).git_identity;
    assert.deepEqual(Object.keys(shown), Object.keys(template().git_identity));
    assert.equal(api.resolveGitIdentity({ git_identity: { ...shown, user_name: NAME, user_email: EMAIL } }).configured, true);
  });

  it('the sandbox guide sends the owner to auto-init instead of a global identity', () => {
    const text = flat('docs/examples/sandbox-setup-skill/SKILL.md');
    assert.doesNotMatch(text, /git config --global/);
    for (const needed of ['/fvs:auto-init', '/fvs:configure', 'git_identity']) assert.ok(text.includes(needed), needed);
  });
});
