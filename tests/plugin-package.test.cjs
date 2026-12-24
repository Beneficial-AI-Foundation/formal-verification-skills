'use strict';

const { after, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { track, cleanup } = require('./helpers/temp-registry.cjs');
after(cleanup);

const ROOT = path.resolve(__dirname, '..');
const PLUGIN_ROOT = path.join(ROOT, 'plugins', 'fvs');
const { renderPluginSkill } = require('../scripts/build-plugin.cjs');

function readJson(relativePath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relativePath), 'utf8'));
}

function filesUnder(root, relative = '') {
  return fs.readdirSync(path.join(root, relative), { withFileTypes: true })
    .flatMap((entry) => {
      const child = relative ? path.join(relative, entry.name) : entry.name;
      return entry.isDirectory() ? filesUnder(root, child) : [child];
    })
    .sort();
}

function basenames(root, suffix) {
  return fs.readdirSync(root)
    .filter((name) => name.endsWith(suffix))
    .map((name) => name.slice(0, -suffix.length))
    .sort();
}

describe('published FVS plugin package', () => {
  it('marketplace role warning is conditional in emitted skill adapters', () => {
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    const start = readme.indexOf('### Claude Code and Codex marketplace');
    const end = readme.indexOf('### Before your first Lean task', start);
    assert.ok(start >= 0 && end > start, 'marketplace section boundaries must exist');
    const marketplace = readme.slice(start, end);
    const prose = marketplace.replace(/\s+/g, ' ');
    assert.match(prose, /ships specialist prompts as Markdown without registering Codex agent roles/);
    assert.match(prose, /FVS warns when a requested role is missing/);
    assert.match(prose, /identity, sandbox, model and reasoning effort are not guaranteed/);
    assert.match(prose, /settings-dependent step stops before dispatch or file writes/);
    assert.match(prose, /Registered roles also need their settings checked/);
    assert.match(prose, /npm installer supplies a complete, separately managed Codex installation with roles, hooks and configuration/);
    assert.match(marketplace, /codex plugin remove fvs@beneficial-ai-foundation\nnpx fv-skills-baif --codex --global/);
    assert.match(prose, /including `\$fvs:update`, do not register roles or run the npm installer/);
    const manifest = readJson('plugins/fvs/.codex-plugin/plugin.json');
    assert.ok(!Object.prototype.hasOwnProperty.call(manifest, 'agents'), 'marketplace manifest must not claim agent registration');
    for (const skillName of ['map-code', 'lean-specify', 'help']) {
      const source = path.join(ROOT, 'commands', 'fvs', `${skillName}.md`);
      const rendered = renderPluginSkill(source, skillName);
      const adapter = rendered.match(/<codex_skill_adapter>[\s\S]*?<\/codex_skill_adapter>/)?.[0];
      assert.ok(adapter, `${skillName} has a generated-in-memory Codex adapter`);
      assert.match(adapter, /When a workflow requests a named FVS specialist/);
      assert.match(adapter, /warn the user in plain language: Requested FVS specialist <agent-name>/);
      assert.match(adapter, /If the exact role is registered[\s\S]*WITHOUT a missing-role warning/);
      assert.match(adapter, /even if `agent_type` is present, warn/);
      assert.match(adapter, /If the field is absent, typed dispatch is also unavailable/);
      assert.match(adapter, /generic-agent workaround/);
      assert.match(adapter, /stop before dispatch or artifact writes/);
      assert.match(adapter, /This block applies only when this shared skill runs in Codex. Claude Code must ignore it/);
      assert.ok(!rendered.slice(0, rendered.indexOf('<codex_skill_adapter>')).includes('Requested FVS specialist <agent-name>'), 'no cross-runtime warning');
      assert.ok(!rendered.slice(0, rendered.indexOf('## C. Task()')).includes('Requested FVS specialist <agent-name>'), 'no entry-time warning');
    }
  });
  it('is synchronized with its deterministic generator', () => {
    childProcess.execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-plugin.cjs'), '--check'], {
      cwd: ROOT,
      stdio: 'pipe',
    });
  });

  it('checks freshness when the temp directory is reached through a symlink', () => {
    // macOS's default TMPDIR sits under the /var symlink; npm publish runs this check.
    const owned = track(fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'fvs-check-tmp-')));
    const real = path.join(owned, 'real');
    const link = path.join(owned, 'link');
    fs.mkdirSync(real);
    fs.symlinkSync(real, link);
    childProcess.execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-plugin.cjs'), '--check'], {
      cwd: ROOT,
      env: { ...process.env, TMPDIR: link },
      stdio: 'pipe',
    });
  });

  it('keeps the 3.0.0 package, payload, and both plugin manifests on one version', () => {
    const version = readJson('package.json').version;
    assert.equal(version, '3.0.0');
    assert.equal(fs.readFileSync(path.join(ROOT, 'fv-skills', 'VERSION'), 'utf8'), version);
    assert.equal(readJson('plugins/fvs/.claude-plugin/plugin.json').version, version);
    assert.equal(readJson('plugins/fvs/.codex-plugin/plugin.json').version, version);
  });

  it('keeps only nested FVS payload manifests, leaving catalog ownership to BAIF', () => {
    assert.ok(!fs.existsSync(path.join(ROOT, '.claude-plugin', 'marketplace.json')));
    assert.ok(!fs.existsSync(path.join(ROOT, '.agents', 'plugins', 'marketplace.json')));

    const claudeManifest = readJson('plugins/fvs/.claude-plugin/plugin.json');
    const codexManifest = readJson('plugins/fvs/.codex-plugin/plugin.json');
    assert.equal(claudeManifest.name, 'fvs');
    assert.equal(codexManifest.name, 'fvs');
  });

  it('exposes every canonical command as a namespaced shared skill', () => {
    const commandNames = basenames(path.join(ROOT, 'commands', 'fvs'), '.md');
    const skillNames = fs.readdirSync(path.join(PLUGIN_ROOT, 'skills'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    assert.deepEqual(skillNames, commandNames);

    for (const skillName of skillNames) {
      const raw = fs.readFileSync(path.join(PLUGIN_ROOT, 'skills', skillName, 'SKILL.md'), 'utf8');
      assert.match(raw, new RegExp(`^name: ${skillName}$`, 'm'), `${skillName} has a portable name`);
      assert.ok(raw.includes('<plugin_runtime>'), `${skillName} has the plugin-root contract`);
      assert.ok(raw.includes('<codex_skill_adapter>'), `${skillName} has the Codex adapter`);
      assert.ok(raw.includes(`$fvs:${skillName}`), `${skillName} documents its Codex invocation`);
    }
  });

  it('bundles every Claude agent and the intended support payload', () => {
    assert.deepEqual(
      basenames(path.join(PLUGIN_ROOT, 'agents'), '.md'),
      basenames(path.join(ROOT, 'agents'), '.md'),
    );
    assert.equal(basenames(path.join(PLUGIN_ROOT, 'agents'), '.md').length, 14);

    const canonicalSupport = filesUnder(path.join(ROOT, 'fv-skills'))
      .filter((relative) => relative !== path.join('workflows', 'update.md'));
    assert.deepEqual(filesUnder(path.join(PLUGIN_ROOT, 'fv-skills')), canonicalSupport);
    assert.deepEqual(
      filesUnder(path.join(PLUGIN_ROOT, 'scripts')),
      [
        'fvs-execution.mjs', 'fvs-auto.mjs', 'fvs-auto-bundle.mjs', 'fvs-auto-agreement.mjs', 'fvs-auto-permissions.mjs', 'fvs-auto-push.mjs',
        'fvs-auto-boundary.mjs',
        'fvs-checker.mjs',
        'fvs-build-check.mjs',
        'fvs-checker-build.mjs',
        'FvsKernelAudit.lean',
        'fvs-codex-think.mjs',
        'fvs-extract-patches.mjs',
        'fvs-kb-query.py',
        'fvs-lean-style-check.mjs',
        'fvs-refactor-report.mjs',
        'fvs-model-external.mjs',
        'fvs-model-review.mjs',
        'fvs-probe-inventory.mjs',
        'fvs-probe-linux.mjs',
        'fvs-review-grounding.mjs',
        'fvs-spec-review.mjs',
      ].sort(),
    );
  });

  it('ships the no-GitHub-comments rule in the packaged auto skills', () => {
    for (const name of ['auto-init', 'auto-top-specs', 'auto-execute']) {
      assert.match(fs.readFileSync(path.join(PLUGIN_ROOT, 'skills', name, 'SKILL.md'), 'utf8'), /They never post comments or reviews\s+on GitHub/, name);
      assert.match(fs.readFileSync(path.join(ROOT, 'pi/skills/fvs-' + name, 'SKILL.md'), 'utf8'), /They never post comments or reviews\s+on GitHub/, name);
    }
  });

  it('uses the portable plugin-root inventory helper in map-code and trust-audit', () => {
    for (const skillName of ['map-code', 'trust-audit']) {
      const raw = fs.readFileSync(path.join(PLUGIN_ROOT, 'skills', skillName, 'SKILL.md'), 'utf8');
      assert.ok(raw.includes('${CLAUDE_PLUGIN_ROOT}/scripts/fvs-probe-inventory.mjs'));
      assert.ok(!raw.includes('~/.claude/scripts/fvs-probe-inventory.mjs'));
    }
  });

  it('contains only plugin-root paths and no mutable npm-install updater', () => {
    for (const relative of filesUnder(PLUGIN_ROOT)) {
      if (relative.endsWith('.png')) continue;
      // A path to the user's own settings file is a file of the user, not installed FVS content, and stays as written.
      const raw = fs.readFileSync(path.join(PLUGIN_ROOT, relative), 'utf8').replace(/~\/\.claude\/settings(\.local)?\.json/g, '');
      assert.ok(!raw.includes('~/.claude/'), `${relative} contains a home Claude path`);
      assert.ok(!raw.includes('$HOME/.claude/'), `${relative} contains a HOME Claude path`);
      assert.ok(!raw.includes('./.claude/'), `${relative} contains a project Claude path`);
    }

    assert.ok(!fs.existsSync(path.join(PLUGIN_ROOT, 'fv-skills', 'workflows', 'update.md')));
    const updateSkill = fs.readFileSync(path.join(PLUGIN_ROOT, 'skills', 'update', 'SKILL.md'), 'utf8');
    assert.ok(updateSkill.includes('claude plugin update fvs@beneficial-ai-foundation'));
    assert.ok(updateSkill.includes('codex plugin marketplace upgrade beneficial-ai-foundation'));
    assert.ok(updateSkill.includes('codex plugin add fvs@beneficial-ai-foundation'));
    assert.ok(!updateSkill.includes('npx fv-skills-baif'));
    // Marketplace and npm installs are separate channels; no plugin file may send a user to npm.
    for (const relative of filesUnder(PLUGIN_ROOT)) {
      if (relative.endsWith('.png')) continue;
      assert.ok(!fs.readFileSync(path.join(PLUGIN_ROOT, relative), 'utf8').includes('npx fv-skills-baif'),
        `${relative} points marketplace users at the npm installer`);
    }
  });

  it('keeps a path to the user\'s own Claude Code settings as written and translates only installed FVS paths', () => {
    const { portablePluginPaths, portablePiPaths } = require('../scripts/build-plugin.cjs');
    const text = 'see ~/.claude/settings.json, $HOME/.claude/settings.local.json, ~/.claude/fv-skills/a.md and $HOME/.claude/scripts/b.mjs';
    assert.equal(portablePluginPaths(text), 'see ~/.claude/settings.json, $HOME/.claude/settings.local.json, ${CLAUDE_PLUGIN_ROOT}/fv-skills/a.md and ${CLAUDE_PLUGIN_ROOT}/scripts/b.mjs');
    assert.equal(portablePiPaths(text), 'see ~/.claude/settings.json, $HOME/.claude/settings.local.json, ../../../fv-skills/a.md and ../../../scripts/b.mjs');
    // The plugin copies that explain where the user's own settings live still say so.
    const page = fs.readFileSync(path.join(PLUGIN_ROOT, 'fv-skills', 'references', 'auto-permissions.md'), 'utf8');
    assert.match(page, /`~\/\.claude\/settings\.json`/, 'the permissions page names the user settings file');
    // No generated copy, in the plugin or the Pi package, points a reader into the package folder for it.
    for (const root of [PLUGIN_ROOT, path.join(ROOT, 'pi')]) {
      for (const relative of filesUnder(root)) {
        if (relative.endsWith('.png')) continue;
        const raw = fs.readFileSync(path.join(root, relative), 'utf8');
        assert.doesNotMatch(raw, /(?:CLAUDE_PLUGIN_ROOT\}|\.\.\/\.\.\/\.\.)\/settings(?:\.local)?\.json/, `${root}/${relative} sends a reader to the package folder for the user's settings`);
      }
    }
    const helper = fs.readFileSync(path.join(PLUGIN_ROOT, 'scripts', 'fvs-auto-permissions.mjs'), 'utf8');
    assert.match(helper, /your user settings \(~\/\.claude\/settings\.json\)/);
  });

  it('documents the BAIF catalog install and update contract for both runtimes', () => {
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    const publicText = [readme, fs.readFileSync(path.join(PLUGIN_ROOT, 'skills', 'update', 'SKILL.md'), 'utf8')].join('\n');
    assert.ok(readme.includes('Beneficial-AI-Foundation/plugins'));
    assert.ok(readme.includes('claude plugin marketplace add Beneficial-AI-Foundation/plugins'));
    assert.ok(readme.includes('claude plugin install fvs@beneficial-ai-foundation'));
    assert.ok(readme.includes('codex plugin marketplace add Beneficial-AI-Foundation/plugins'));
    assert.ok(readme.includes('codex plugin add fvs@beneficial-ai-foundation'));
    assert.ok(readme.includes('/fvs:help'));
    assert.ok(readme.includes('$fvs:help'));
    assert.ok(!publicText.includes('@formal-verification-skills'));
  });
});
