'use strict';

const { it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { evidenceDirectory } = require('./helpers/temp-registry.cjs');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'fvs-codex-think.mjs');
const REVIEW = '# FVS Crypto Plan Review\n\n## Authority hierarchy\nPaper, then implementation.\n\n' +
  '## Findings\n\nNone.\n\n## Content coverage statement\nChecked source fidelity against cited definitions.\n\n' +
  '## Cleared surfaces\n\nChecked source fidelity and gates.\n\n' +
  '## Probe log\n\nRepository reads were sufficient.\n\n## Resolution map\n\n' +
  '| Finding | Suggested edit | Destination plan/section |\n|---|---|---|\n\nVERDICT: APPROVE\n';

it('runs crypto review through selected read-only runtimes and immutable packets', {
  skip: process.platform === 'win32',
}, () => {
  const tmp = evidenceDirectory('fvs-crypto-review-test-');
  try {
    const project = path.join(tmp, 'project with spaces');
    const bin = path.join(tmp, 'bin');
    const topicRoot = path.join(project, '.formalising', 'fv-plans');
    const log = path.join(tmp, 'invocation.json');
    const calls = path.join(tmp, 'calls.jsonl');
    fs.mkdirSync(topicRoot, { recursive: true });
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(project, 'helper.lean'), 'theorem helper : True := by trivial\n');
    fs.writeFileSync(path.join(project, 'inventory.json'), JSON.stringify({ version: 1,
      declarations: [], cited_apis: [{ path: 'helper.lean', start: 1, end: 1 }] }));

    const fake = [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      'const args = process.argv.slice(2);',
      "fs.appendFileSync(process.env.FVS_REVIEW_TEST_CALLS, JSON.stringify(args) + '\\n');",
      "if (args[0] === '--version') { console.log('2.1.267'); process.exit(0); }",
      "const mode = process.env.FVS_REVIEW_TEST_MODE || '';",
      "if (['login', 'auth'].includes(args[0])) process.exit(mode === 'auth' ? 1 : 0);",
      "const input = fs.readFileSync(0, 'utf8');",
      'fs.writeFileSync(process.env.FVS_REVIEW_TEST_LOG, JSON.stringify({ runtime: process.argv[1], args, input, cwd: process.cwd() }));',
      "if (mode === 'fail') process.exit(9);",
      "if (mode === 'changed') fs.appendFileSync('.formalising/fv-plans/changed/plans/PLAN_n1.md', '\\nchanged');",
      `let review = mode === 'invalid' ? 'VERDICT: APPROVE' : ${JSON.stringify(REVIEW)};`,
      "if (mode === 'duplicate') review += '\\nVERDICT: REJECT';",
      "if (mode === 'styled') review = '```markdown\\n' + review.trim().replace('VERDICT: APPROVE', '**VERDICT:** APPROVE') + '\\n```';",
      "if (mode === 'wrapper') review = 'All evidence is gathered; writing the review.\\n\\n' + review;",
      "if (mode === 'root-exited') { const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio:['ignore','inherit','inherit']}); fs.writeFileSync(process.env.FVS_FAKE_PID_FILE, String(child.pid)); }",
      "if (args[0] === 'exec') fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], review);",
      "else console.log(JSON.stringify({ result: review, is_error: mode === 'error', modelUsage: mode === 'unknown' ? {} : { [mode === 'mismatch' ? 'different-observed-model' : args[args.indexOf('--model') + 1]]: {} } }));",
    ].join('\n');
    for (const runtime of ['codex', 'claude']) {
      fs.writeFileSync(path.join(bin, runtime), fake);
      fs.chmodSync(path.join(bin, runtime), 0o755);
    }
    // The real agy bills its account: this fake must shadow it for every antigravity run.
    fs.writeFileSync(path.join(bin, 'agy'), [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      'const args = process.argv.slice(2);',
      "fs.appendFileSync(process.env.FVS_REVIEW_TEST_CALLS, JSON.stringify(args) + '\\n');",
      "if (args[0] === '--version') { console.log('1.4.3'); process.exit(0); }",
      "if (args[0] === 'models') { console.log('gemini-4-argon-high'); process.exit(0); }",
      "const input = JSON.parse(fs.readFileSync(0, 'utf8').split('\\n')[0]).message.content;",
      "const topic = '.formalising/fv-plans/agy-cross/';",
      'fs.writeFileSync(process.env.FVS_REVIEW_TEST_LOG, JSON.stringify({ args, input, cwd: process.cwd(),',
      "  plan: fs.existsSync(topic + 'plans/PLAN_n1.md'), snapshot: fs.existsSync(topic + 'sources/proof-engineering-context.md') }));",
      "console.log(JSON.stringify({ event: 'init', init: { model: args[args.indexOf('--model') + 1] } }));",
      `console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: ${JSON.stringify(REVIEW)} } }));`,
    ].join('\n'), { mode: 0o755 });

    const makeTopic = (name, markers = ['Claude Code', 'Claude Code']) => {
      const topic = path.join(topicRoot, name);
      fs.mkdirSync(path.join(topic, 'plans'), { recursive: true });
      fs.mkdirSync(path.join(topic, 'reviews'), { recursive: true });
      for (const [file, marker] of [['PLAN_n1.md', markers[0]], ['EXEC_PLAN_n1.md', markers[1]]]) {
        fs.writeFileSync(path.join(topic, 'plans', file),
          `# ${file}\n\n${marker === null ? '' : `Authoring runtime: ${marker}\n`}`);
      }
      fs.writeFileSync(path.join(topic, 'plans', 'FOLLOWUP_PLAN_n1.md'),
        '# Follow-up\n\nAuthoring runtime: Codex CLI\n');
      return topic;
    };
    const invoke = (args, mode = '', env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd: project,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${bin}${path.delimiter}${process.env.PATH || ''}`,
        FVS_REVIEW_TEST_LOG: log,
        FVS_REVIEW_TEST_CALLS: calls,
        FVS_REVIEW_TEST_MODE: mode,
        ...env,
      },
    });
    const piEnv = { PI_CODING_AGENT: 'true', AI_AGENT: 'pi' };
    const nonPiEnv = { PI_CODING_AGENT: '', AI_AGENT: '' };
    const sha256 = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const config = path.join(project, '.formalising', 'fvs-config.json');
    assert.equal(invoke(['review-automatic']).stdout.trim(), 'true');
    assert.ok(!fs.existsSync(config), 'default lookup must not create config');
    for (const [value, expected] of [[{}, 'true'], [{ crypto_review: {} }, 'true'],
      [{ crypto_review: { automatic: false } }, 'false'],
      [{ crypto_review: { automatic: true } }, 'true']]) {
      fs.writeFileSync(config, JSON.stringify(value));
      assert.equal(invoke(['review-automatic']).stdout.trim(), expected);
    }
    fs.writeFileSync(config, '{"crypto_review":{"automatic":"false"}}');
    assert.notEqual(invoke(['review-automatic']).status, 0);
    fs.writeFileSync(config, 'broken JSON');
    assert.notEqual(invoke(['review-automatic']).status, 0);
    fs.writeFileSync(config, '{"crypto_review":{"automatic":false}}');

    // Budget preflight is inspection only: no review tree, packet, scratch, or provider call.
    fs.writeFileSync(path.join(project, 'Api.lean'),
      Array.from({ length: 10 }, (_, i) => `-- line ${i + 1}`).join('\n') + '\n');
    const budgetInventory = (file, count) => fs.writeFileSync(path.join(project, file), JSON.stringify({
      version: 1, cited_apis: [], declarations: Array.from({ length: count }, (_, i) => ({
        name: `D${i}`, signature: 'True',
        analogs: [{ path: 'Api.lean', start: 1, end: 10, handling: 'REUSE-AS-IS' }],
        search: { queries: ['Api.lean'], roots: ['.'], conclusion: 'fixture' } })) }));
    budgetInventory('budget-ok.json', 20);
    budgetInventory('budget-over.json', 21);
    const preflightTopic = path.join(topicRoot, 'preflight');
    fs.mkdirSync(path.join(preflightTopic, 'plans'), { recursive: true });
    for (const file of ['PLAN_n1.md', 'EXEC_PLAN_n1.md']) {
      fs.writeFileSync(path.join(preflightTopic, 'plans', file), `# ${file}\n\nAuthoring runtime: Claude Code\n`);
    }
    const tree = () => fs.readdirSync(project, { recursive: true }).sort().map(name => {
      const file = path.join(project, name);
      return fs.statSync(file).isFile() ? `${name}:${sha256(file)}` : name;
    });
    const preflight = (...extra) => invoke(['review-preflight', '--topic', '.formalising/fv-plans/preflight',
      '--iteration', 'n1', ...extra]);
    const treeBefore = tree();
    const accepted = preflight('--target', 'plan', '--grounding', 'budget-ok.json');
    assert.equal(accepted.status, 0, accepted.stderr);
    const acceptedBudget = accepted.stdout.match(/Grounding budget: (.+)/)[1];
    assert.match(acceptedBudget, /^charged 200\/200 signature lines \(analogs 200, cited_apis 0\); 1 distinct span \(10 lines\)/);
    const overflow = preflight('--grounding', 'budget-over.json');
    assert.notEqual(overflow.status, 0);
    assert.match(overflow.stderr, /charged 210\/200 .*analogs 210, cited_apis 0.*first overflow at declarations\[20\] "D20" analogs\[0\] Api\.lean:1-10 \(cumulative 210\)/);
    assert.match(preflight().stdout, /missing-scout-inventory/);
    assert.notEqual(preflight('--iteration', 'bad', '--grounding', 'budget-ok.json').status, 0);
    assert.deepEqual(tree(), treeBefore, 'preflight must not change the project');
    assert.ok(!fs.existsSync(path.join(preflightTopic, 'reviews')));
    assert.ok(!fs.existsSync(calls) && !fs.existsSync(log), 'preflight must not invoke a provider or auth probe');

    const buildArgs = ['review', '--topic', '.formalising/fv-plans/preflight', '--iteration', 'n1',
      '--target', 'plan', '--reviewer', 'other', '--model', 'external', '--effort', 'low', '--grounding'];
    const rejectedBuild = invoke([...buildArgs, 'budget-over.json']);
    assert.notEqual(rejectedBuild.status, 0);
    assert.equal(rejectedBuild.stderr, overflow.stderr, 'build and preflight must report the same budget outcome');
    assert.ok(!fs.existsSync(path.join(preflightTopic, 'reviews')), 'over-budget build must not create reviews/');
    fs.writeFileSync(path.join(project, 'Api.lean'), '-- edited after preflight\n' +
      Array.from({ length: 9 }, (_, i) => `-- line ${i + 2}`).join('\n') + '\n');
    const acceptedBuild = invoke([...buildArgs, 'budget-ok.json']);
    assert.equal(acceptedBuild.status, 0, acceptedBuild.stderr);
    assert.equal(acceptedBuild.stdout.match(/Grounding budget: (.+)/)[1], acceptedBudget);
    const builtPacket = path.join(project, acceptedBuild.stdout.match(/Review packet: (.+)/)[1]);
    const builtGrounding = JSON.parse(fs.readFileSync(path.join(builtPacket, 'grounding.json'), 'utf8'));
    assert.match(builtGrounding.declarations[0].analogs[0].signature, /^-- edited after preflight/,
      'build must re-read current source rather than reuse the preflight');
    const builtRecord = JSON.parse(fs.readFileSync(path.join(builtPacket, 'packet.json'), 'utf8')).grounding;
    assert.ok(builtRecord.inputs.some(input => input.path === 'Api.lean' &&
      input.sha256 === sha256(path.join(project, 'Api.lean'))));

    const run = (name, reviewer, authorMarkers, extra = [], mode = '', env = {}) => {
      const topic = makeTopic(name, authorMarkers);
      const before = fs.readFileSync(path.join(topic, 'plans', 'PLAN_n1.md'), 'utf8');
      const selected = reviewer === 'claude'
        ? ['--model', 'catalog-claude-model', '--effort', 'high']
        : reviewer === 'pi'
          ? ['--model', 'openai/catalog-pi-authority', '--effort', 'max']
          : reviewer === 'other'
            ? ['--model', 'external-catalog-model', '--effort', 'low']
            : ['--model', 'catalog-codex-model', '--effort', 'max'];
      const result = invoke(['review', '--topic', `.formalising/fv-plans/${name}`,
        '--iteration', 'n1', '--target', 'plan', '--reviewer', reviewer,
        ...selected, ...extra], mode, env);
      assert.equal(fs.readFileSync(path.join(topic, 'plans', 'PLAN_n1.md'), 'utf8'), before);
      return { topic, result, before };
    };

    makeTopic('missing-selection', ['Claude Code', 'Claude Code']);
    const missingSelection = invoke(['review', '--topic', '.formalising/fv-plans/missing-selection',
      '--iteration', 'n1', '--target', 'plan', '--reviewer', 'codex']);
    assert.notEqual(missingSelection.status, 0, 'review model/effort must be explicit');

    const codex = run('codex-cross', 'codex', ['Claude Code', 'Claude Code'],
      ['--model', 'catalog-codex-authority', '--effort', 'max', '--grounding', 'inventory.json']);
    assert.equal(codex.result.status, 0, codex.result.stderr);
    let record = fs.readFileSync(path.join(codex.topic, 'reviews', 'PLAN_REVIEW_n1.md'), 'utf8');
    assert.match(record, /Provenance: cross-runtime/);
    assert.match(record, /Requested reviewer: codex/);
    assert.match(record, /Requested model: catalog-codex-authority/);
    assert.match(record, /^- Reviewer wall time: \d+ ms$/m);
    assert.match(record, /^- Validation warnings: none$/m);
    let call = JSON.parse(fs.readFileSync(log));
    assert.equal(call.args[call.args.indexOf('--sandbox') + 1], 'workspace-write');
    assert.ok(call.args.includes('--ignore-user-config') && call.args.includes('--ephemeral'));
    assert.ok(call.args.includes('catalog-codex-authority') &&
      call.args.includes('model_reasoning_effort="max"'));
    const codexScratch = call.args[call.args.indexOf('-C') + 1];
    assert.equal(call.cwd, codexScratch);
    assert.ok(codexScratch.includes(`${path.sep}attempt-`) && codexScratch.endsWith(`${path.sep}scratch`));
    assert.ok(fs.statSync(codexScratch).isDirectory(), 'Codex scratch must survive with the review attempt');
    assert.ok(call.input.includes('Source fidelity') && call.input.includes('PLAN_n1.md'));
    assert.ok(call.input.includes('theorem helper : True := by trivial'));
    for (const text of ['one stated review question',
      'Codex sandbox: only the saved scratch directory is writable']) assert.ok(call.input.includes(text), text);
    assert.ok(!call.input.includes('about 40 lines'), 'reviewer instructions carry no numeric probe budget');
    assert.ok(!call.input.includes('Bash is OS-sandboxed'), 'Codex must not get Claude-only sandbox lines');

    const claude = run('claude-cross', 'claude', ['Codex CLI', 'Codex CLI'],
      ['--model', 'catalog-claude-scout', '--effort', 'high']);
    assert.equal(claude.result.status, 0, claude.result.stderr);
    record = fs.readFileSync(path.join(claude.topic, 'reviews', 'PLAN_REVIEW_n1.md'), 'utf8');
    assert.match(record, /Provenance: cross-runtime/);
    assert.match(record, /Runtime-reported models: catalog-claude-scout/);
    call = JSON.parse(fs.readFileSync(log));
    assert.ok(call.input.includes('Bash is OS-sandboxed') &&
      call.input.includes('one stated review question'));
    assert.match(record, /^- Stage settings: /m, 'completed review must persist separated settings evidence');
    const settings = JSON.parse(record.match(/^- Stage settings: (.+)$/m)[1]);
    assert.equal(settings.stage, 'crypto_review');
    assert.equal(settings.requested.model, 'catalog-claude-scout');
    assert.equal(settings.observed.model.value, 'catalog-claude-scout');
    assert.equal(settings.observed.effort.value, 'unknown');
    const mismatch = run('actual-model-mismatch', 'claude', ['Codex CLI', 'Codex CLI'], [], 'mismatch');
    assert.equal(mismatch.result.status, 0, mismatch.result.stderr);
    assert.match(mismatch.result.stderr, /SETTINGS_MISMATCH.*model/);
    assert.match(mismatch.result.stderr, /reconfirm|choose/i);
    const mismatchRecord = fs.readFileSync(path.join(mismatch.topic, 'reviews', 'PLAN_REVIEW_n1.md'), 'utf8');
    assert.match(JSON.parse(mismatchRecord.match(/^- Stage settings: (.+)$/m)[1]).mismatch, /SETTINGS_MISMATCH/);
    const unknown = run('unknown-observations-valid', 'claude', ['Pi', 'Pi'], [], 'unknown');
    assert.equal(unknown.result.status, 0, unknown.result.stderr);
    const unknownRecord = fs.readFileSync(path.join(unknown.topic, 'reviews/PLAN_REVIEW_n1.md'), 'utf8');
    const unknownSettings = JSON.parse(unknownRecord.match(/^- Stage settings: (.+)$/m)[1]);
    assert.equal(unknownSettings.requested.effort, 'high');
    for (const field of ['runtime', 'provider', 'model', 'effort']) {
      assert.equal(unknownSettings.observed[field].value, 'unknown');
      assert.ok(unknownSettings.observed[field].reason && unknownSettings.observed[field].source);
    }
    const alias = run('alias-observation-unresolved', 'claude', ['Pi', 'Pi'],
      ['--model', 'catalogalias', '--model-is-alias'], 'mismatch');
    assert.equal(alias.result.status, 0,
      `a confirmed catalog alias without exact-ID equivalence is not a proven substitution: ${alias.result.stderr}`);
    const aliasRecord = fs.readFileSync(path.join(alias.topic, 'reviews', 'PLAN_REVIEW_n1.md'), 'utf8');
    assert.ok(!('mismatch' in JSON.parse(aliasRecord.match(/^- Stage settings: (.+)$/m)[1])));
    const bareExact = run('bare-exact-model-mismatch', 'claude', ['Pi', 'Pi'],
      ['--model', 'exactmodel'], 'mismatch');
    assert.equal(bareExact.result.status, 0, bareExact.result.stderr);
    assert.match(bareExact.result.stderr, /SETTINGS_MISMATCH/);
    const bareRecord = fs.readFileSync(path.join(bareExact.topic, 'reviews', 'PLAN_REVIEW_n1.md'), 'utf8');
    assert.match(JSON.parse(bareRecord.match(/^- Stage settings: (.+)$/m)[1]).mismatch, /SETTINGS_MISMATCH/,
      'bare exact IDs must not be guessed to be aliases');
    call = JSON.parse(fs.readFileSync(log));
    for (const flag of ['--safe-mode', '--strict-mcp-config', '--no-session-persistence']) {
      assert.ok(call.args.includes(flag));
    }
    assert.equal(call.args[call.args.indexOf('--tools') + 1], 'Read,Glob,Grep,Bash');

    makeTopic('pi-outside-host', ['Claude Code', 'Claude Code']);
    const piOutsideHost = invoke(['review', '--topic', '.formalising/fv-plans/pi-outside-host',
      '--iteration', 'n1', '--target', 'plan', '--reviewer', 'pi', '--model',
      'openai/catalog-pi-authority', '--effort', 'max'], '', nonPiEnv);
    assert.notEqual(piOutsideHost.status, 0, 'Pi reviewer must require an active Pi host');
    makeTopic('pi-bare-model', ['Claude Code', 'Claude Code']);
    const piBareModel = invoke(['review', '--topic', '.formalising/fv-plans/pi-bare-model',
      '--iteration', 'n1', '--target', 'plan', '--reviewer', 'pi', '--model',
      'catalog-pi-authority', '--effort', 'max'], '', piEnv);
    assert.notEqual(piBareModel.status, 0, 'Pi reviewer model must be provider-qualified');

    const pi = run('pi-cross', 'pi', ['Claude Code', 'Claude Code'], [], '', piEnv);
    assert.equal(pi.result.status, 0, pi.result.stderr);
    assert.match(pi.result.stdout, /PI_READY/);
    const piPacket = path.join(project, pi.result.stdout.match(/Review packet: (.+)/)[1]);
    const piResponse = path.join(project, 'pi-response.md');
    const piReceipt = path.join(project, 'pi-receipt.json');
    fs.writeFileSync(piResponse, REVIEW);
    const piImportArgs = ['review-import-pi', '--topic', '.formalising/fv-plans/pi-cross',
      '--packet', path.relative(project, piPacket), '--response', 'pi-response.md',
      '--dispatch-receipt', 'pi-receipt.json'];
    assert.notEqual(invoke(['review-import', '--topic', '.formalising/fv-plans/pi-cross',
      '--packet', path.relative(project, piPacket), '--response', 'pi-response.md']).status, 0,
    'Other importer must reject Pi packets');
    assert.notEqual(invoke(piImportArgs.slice(0, -2), '', piEnv).status, 0,
      'Pi import must require dispatch evidence');
    const receipt = {
      version: 1,
      run_id: 'pi-child-test-run',
      status: 'complete',
      fresh_context: true,
      read_only: true,
      model: 'openai/catalog-pi-authority',
      effort: 'low',
      packet_sha256: sha256(path.join(piPacket, 'packet.json')),
      response_sha256: sha256(piResponse),
    };
    fs.writeFileSync(piReceipt, JSON.stringify(receipt));
    assert.notEqual(invoke(piImportArgs, '', piEnv).status, 0,
      'Pi import must reject a child effort mismatch');
    receipt.effort = 'max';
    fs.writeFileSync(piReceipt, JSON.stringify(receipt));
    assert.notEqual(invoke(piImportArgs, '', nonPiEnv).status, 0,
      'Pi import must require an active Pi host');
    const piImported = invoke(piImportArgs, '', piEnv);
    assert.equal(piImported.status, 0, piImported.stderr);
    record = fs.readFileSync(path.join(pi.topic, 'reviews', 'PLAN_REVIEW_n1.md'), 'utf8');
    assert.match(record, /Requested reviewer: pi/);
    assert.match(record, /Requested model: openai\/catalog-pi-authority/);
    assert.match(record, /Provenance: cross-runtime/);
    assert.match(record, /Runtime-reported models: openai\/catalog-pi-authority/);
    assert.match(record, /Runtime-reported effort: max/);
    assert.match(record, /Pi dispatch evidence: run pi-child-test-run/);
    assert.match(record, /^- Reviewer wall time: not measured \(imported response\)$/m);

    const same = run('same-runtime', 'codex', ['Codex CLI', 'Codex CLI'],
      ['--effort', 'medium']);
    assert.equal(same.result.status, 0, same.result.stderr);
    assert.match(fs.readFileSync(path.join(same.topic, 'reviews', 'PLAN_REVIEW_n1.md'), 'utf8'),
      /same-runtime, fresh reviewer/);
    for (const reviewer of ['opencode']) {
      const callsBefore = fs.readFileSync(calls, 'utf8');
      const limited = run(`${reviewer}-limited`, reviewer, ['Pi', 'Pi'],
        ['--model', 'provider/exact-model', '--effort', 'high']);
      assert.notEqual(limited.result.status, 0);
      assert.match(limited.result.stderr, new RegExp(`CAPABILITY_UNAVAILABLE.*${reviewer}`, 'i'));
      assert.match(limited.result.stderr, /sandbox|memory/i);
      assert.match(limited.result.stderr, /codex|claude/);
      assert.ok(!fs.existsSync(path.join(limited.topic, 'reviews', 'PLAN_REVIEW_n1.md')));
      assert.equal(fs.readFileSync(calls, 'utf8'), callsBefore, 'limited route must not launch any provider');
    }
    fs.mkdirSync(path.join(topicRoot, 'agy-cross', 'sources'), { recursive: true });
    fs.writeFileSync(path.join(topicRoot, 'agy-cross', 'sources', 'proof-engineering-context.md'), 'SNAPSHOT-CANARY');
    const agy = run('agy-cross', 'antigravity', ['Claude Code', 'Claude Code'],
      ['--model', 'gemini-4-argon-high', '--effort', 'high'], '', { HOME: path.join(tmp, 'agy-home') });
    assert.equal(agy.result.status, 0, agy.result.stderr);
    record = fs.readFileSync(path.join(agy.topic, 'reviews', 'PLAN_REVIEW_n1.md'), 'utf8');
    assert.match(record, /Requested reviewer: antigravity/);
    assert.match(record, /Provenance: cross-runtime/);
    call = JSON.parse(fs.readFileSync(log));
    assert.ok(call.plan && !call.snapshot, 'the review copy keeps the plan but not the memory snapshot');
    assert.ok(!call.input.includes('SNAPSHOT-CANARY'));
    assert.ok(call.input.includes('Lake builds of the project are unavailable in this copy. A check the available tools could') &&
      !call.input.includes('checks as blocked'), 'an unavailable Lake build is a coverage note, not a blocked check');
    for (const author of ['Pi', 'OpenCode', 'Antigravity']) {
      const known = run(`known-${author.replace(/ /g, '-')}`, 'codex', [author, author]);
      assert.equal(known.result.status, 0, known.result.stderr);
      const packetDir = path.join(project, known.result.stdout.match(/Review packet: (.+)/)[1]);
      const packet = JSON.parse(fs.readFileSync(path.join(packetDir, 'packet.json'), 'utf8'));
      assert.notEqual(packet.request.author_runtime, 'unknown');
      assert.equal(packet.request.observed_author_runtime, author);
    }
    for (const [name, markers] of [
      ['unrelated-codex', ['not Codex tooling', 'not Codex tooling']],
      ['conflicting-one-file', ['Pi\nAuthoring runtime: Claude Code', 'Pi']],
      ['unknown-author', [null, null]],
      ['foreign-author', ['Local Model', 'Local Model']],
      ['conflicting-author', ['Claude Code', 'Codex CLI']],
    ]) {
      const unverified = run(name, 'codex', markers);
      assert.equal(unverified.result.status, 0, unverified.result.stderr);
      assert.match(fs.readFileSync(path.join(unverified.topic, 'reviews', 'PLAN_REVIEW_n1.md'), 'utf8'),
        /Provenance: unverified/);
    }

    const external = run('external', 'other', ['Claude Code', 'Claude Code'],
      ['--model', 'reviewer/model', '--effort', '8192-token-budget']);
    assert.equal(external.result.status, 0, external.result.stderr);
    assert.match(external.result.stdout, /PENDING/);
    const packetMatch = external.result.stdout.match(/Review packet: (.+)/);
    assert.ok(packetMatch, external.result.stdout);
    const packetDir = path.join(project, packetMatch[1]);
    assert.ok(fs.readFileSync(path.join(packetDir, 'prompt.md'), 'utf8').includes('PLAN_n1.md'));
    const response = path.join(project, 'external-response.md');
    fs.writeFileSync(response, REVIEW);
    const imported = invoke(['review-import', '--topic', '.formalising/fv-plans/external',
      '--packet', path.relative(project, packetDir), '--response', 'external-response.md']);
    assert.equal(imported.status, 0, imported.stderr);
    assert.match(fs.readFileSync(path.join(external.topic, 'reviews', 'PLAN_REVIEW_n1.md'), 'utf8'),
      /externally supplied response/);
    assert.notEqual(invoke(['review-import', '--topic', '.formalising/fv-plans/external',
      '--packet', path.relative(project, packetDir), '--response', 'external-response.md']).status, 0,
    'must not overwrite a final review');

    const provenanceTamper = run('provenance-tamper', 'other', ['Claude Code', 'Claude Code']);
    const provenancePacket = path.join(project,
      provenanceTamper.result.stdout.match(/Review packet: (.+)/)[1]);
    const provenanceJson = path.join(provenancePacket, 'packet.json');
    const altered = JSON.parse(fs.readFileSync(provenanceJson, 'utf8'));
    altered.request.author_runtime = 'codex';
    altered.request.observed_author_runtime = 'Codex CLI';
    altered.provenance = 'unverified (record the external reviewer/author identities in triage)';
    fs.writeFileSync(provenanceJson, JSON.stringify(altered));
    const rejectedProvenance = invoke(['review-import', '--topic',
      '.formalising/fv-plans/provenance-tamper', '--packet', path.relative(project, provenancePacket),
      '--response', 'external-response.md']);
    assert.notEqual(rejectedProvenance.status, 0, 'must reject tampered author metadata');
    assert.ok(!fs.existsSync(path.join(provenanceTamper.topic, 'reviews', 'PLAN_REVIEW_n1.md')));
    altered.request.author_runtime = 'claude';
    altered.request.observed_author_runtime = 'Claude Code';
    altered.provenance = 'cross-runtime';
    fs.writeFileSync(provenanceJson, JSON.stringify(altered));
    const rejectedLabel = invoke(['review-import', '--topic',
      '.formalising/fv-plans/provenance-tamper', '--packet', path.relative(project, provenancePacket),
      '--response', 'external-response.md']);
    assert.notEqual(rejectedLabel.status, 0, 'must reject tampered provenance');
    assert.ok(!fs.existsSync(path.join(provenanceTamper.topic, 'reviews', 'PLAN_REVIEW_n1.md')));

    const styled = run('styled-output', 'codex', ['Claude Code', 'Claude Code'], [], 'styled');
    assert.equal(styled.result.status, 0, styled.result.stderr);
    const styledPacket = path.join(project, styled.result.stdout.match(/Review packet: (.+)/)[1]);
    const validation = fs.readdirSync(styledPacket).find(name => name.startsWith('validation-'));
    const validationDir = path.join(styledPacket, validation);
    assert.match(fs.readFileSync(path.join(validationDir, 'raw-response.md'), 'utf8'), /^```markdown/);
    assert.equal(fs.readFileSync(path.join(validationDir, 'normalized-response.md'), 'utf8'), REVIEW.trimEnd());
    assert.match(fs.readFileSync(path.join(validationDir, 'README.md'), 'utf8'), /raw-response\.md.*unchanged/s);

    const wrapped = run('wrapped-output', 'codex', ['Claude Code', 'Claude Code'], [], 'wrapper');
    assert.equal(wrapped.result.status, 0, wrapped.result.stderr);
    assert.match(fs.readFileSync(path.join(wrapped.topic, 'reviews', 'PLAN_REVIEW_n1.md'), 'utf8'), /VERDICT: APPROVE/);
    const descendant = run('orphan-stdout', 'codex', ['Claude Code', 'Claude Code'], [], 'root-exited',
      { FVS_REVIEW_TIMEOUT_MS: '1100', FVS_REVIEW_AUTH_TIMEOUT_MS: '2500',
        FVS_FAKE_PID_FILE: path.join(tmp, 'orphan.pid') });
    assert.notEqual(descendant.result.status, 0);
    assert.throws(() => process.kill(Number(fs.readFileSync(path.join(tmp, 'orphan.pid'), 'utf8')), 0), /ESRCH/);
    assert.match(descendant.result.stderr, /deadline.*Review attempt preserved/s);
    assert.ok(!fs.existsSync(path.join(descendant.topic, 'reviews', 'PLAN_REVIEW_n1.md')));
    for (const [name, mode] of [['auth-failure', 'auth'], ['process-failure', 'fail'],
      ['invalid-output', 'invalid'], ['duplicate-verdict', 'duplicate'], ['changed', 'changed']]) {
      const failed = run(name, 'codex', ['Claude Code', 'Claude Code'], [], mode);
      assert.notEqual(failed.result.status, 0, name);
      assert.ok(!fs.existsSync(path.join(failed.topic, 'reviews', 'PLAN_REVIEW_n1.md')), name);
    }
    const stalePacket = run('stale-import', 'other', ['Claude Code', 'Claude Code'],
      ['--model', 'reviewer/model', '--effort', 'custom']);
    const staleDir = path.join(project, stalePacket.result.stdout.match(/Review packet: (.+)/)[1]);
    fs.appendFileSync(path.join(stalePacket.topic, 'plans', 'PLAN_n1.md'), '\nchanged');
    assert.notEqual(invoke(['review-import', '--topic', '.formalising/fv-plans/stale-import',
      '--packet', path.relative(project, staleDir), '--response', 'external-response.md']).status, 0);
    const grounded = run('grounded-import', 'other', ['Claude Code', 'Claude Code'],
      ['--model', 'external', '--grounding', 'inventory.json']);
    const groundedDir = path.join(project, grounded.result.stdout.match(/Review packet: (.+)/)[1]);
    fs.appendFileSync(path.join(project, 'helper.lean'), '-- changed upstream\n');
    assert.notEqual(invoke(['review-import', '--topic', '.formalising/fv-plans/grounded-import',
      '--packet', path.relative(project, groundedDir), '--response', 'external-response.md']).status, 0);
    assert.ok(!fs.existsSync(path.join(grounded.topic, 'reviews/PLAN_REVIEW_n1.md')));
    const tampered = JSON.parse(fs.readFileSync(path.join(groundedDir, 'packet.json')));
    tampered.output = '../escaped.md';
    fs.writeFileSync(path.join(groundedDir, 'packet.json'), JSON.stringify(tampered));
    fs.writeFileSync(response, 'invalid external response');
    assert.notEqual(invoke(['review-import', '--topic', '.formalising/fv-plans/grounded-import',
      '--packet', path.relative(project, groundedDir), '--response', 'external-response.md']).status, 0);
    assert.ok(!fs.existsSync(path.join(tmp, 'escaped.md')));
    assert.ok(fs.readdirSync(groundedDir).some(name => name.startsWith('validation-')));
    assert.notEqual(invoke(['review-import', '--topic', '.formalising/fv-plans/external',
      '--packet', path.relative(project, packetDir), '--response', '../response.md']).status, 0);
  } finally {
    if (!process.env.FVS_TEST_EVIDENCE_ROOT) fs.rmSync(tmp, { recursive: true, force: true });
  }
});
