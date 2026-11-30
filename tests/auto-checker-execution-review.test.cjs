// Standalone checker regressions: the execution policy and the kernel wrappers.
'use strict';
const{test,after}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const f=require('./helpers/checker-execution-review-fixture.cjs'),roots=[],{cleanup}=require('./helpers/temp-registry.cjs');
after(()=>{cleanup();for(const root of roots)fs.rmSync(root,{recursive:true,force:true});});
async function kernel(...args){const x=await f.kernelFixture(...args);roots.push(x.dir);return x;}
test('expected kernel wrapper version/control/supervision rejects coherent downgrade and preceding-phase mutants',async()=>{
 const m=await import('../scripts/fvs-checker.mjs'),e=await import('../scripts/fvs-execution.mjs'),x=await kernel();assert.doesNotThrow(()=>m.checkKernelArtifacts(x.kernel,2,x.control));const legacy=await kernel(1);assert.doesNotThrow(()=>m.checkKernelArtifacts(legacy.kernel,1));
 for(const version of [1,99,undefined]){const k=structuredClone(x.kernel);if(version===undefined)delete k.attempt.version;else k.attempt.version=version;delete k.attempt.supervision;assert.throws(()=>m.checkKernelArtifacts(k,2,x.control),err=>err.code==='stale-input'&&/version/.test(err.message));}
 for(const phase of ['discovery','witness','attempt'])for(const mutation of ['missing','cancelled','incomplete']){const k=structuredClone(x.kernel),p=phase==='attempt'?k.attempt:k.attempt[phase];if(mutation==='missing')delete p.supervision;if(mutation==='cancelled')p.supervision.cancelled=true;if(mutation==='incomplete')p.supervision.cleanupComplete=false;assert.throws(()=>m.checkKernelArtifacts(k,2,x.control),err=>err.code==='stale-input'&&/supervision/.test(err.message));}
 const changed=structuredClone(x.kernel);changed.attempt.execution=e.createExecution('other', {kind:'none'});assert.throws(()=>m.checkKernelArtifacts(changed,2,x.control),err=>err.code==='stale-input'&&/execution policy/.test(err.message));
 const childOnly=structuredClone(x.kernel);childOnly.attempt.supervision.cleanup={kind:'child-terminal-within-caller-owned-group',result:'child-terminal',streamsDrained:true,descendantAttestation:false};assert.throws(()=>m.checkKernelArtifacts(childOnly,2,x.control),err=>err.code==='stale-input'&&/supervision/.test(err.message));
});
test('retained helper audit uses the same explicit version/control guard and rejects unknown or incomplete wrappers',async()=>{
 const m=await import('../scripts/fvs-checker.mjs'),x=await kernel(2,{kind:'none'},false,'accepted-step-reuse-19');assert.doesNotThrow(()=>m.checkKernelArtifacts(x.kernel,2,x.control));
 for(const version of[1,99,undefined]){const k=structuredClone(x.kernel);if(version===undefined)delete k.attempt.version;else k.attempt.version=version;assert.throws(()=>m.checkKernelArtifacts(k,2,x.control),err=>err.code==='stale-input'&&/version/.test(err.message));}
 const missing=structuredClone(x.kernel);delete missing.attempt.discovery.supervision;assert.throws(()=>m.checkKernelArtifacts(missing,2,x.control),err=>err.code==='stale-input'&&/supervision/.test(err.message));
});
test('standalone public continuation keeps frozen execution identity before any build and accepts distinct job IDs at the policy gate',async()=>{
 const m=await import('../scripts/fvs-checker.mjs'),e=await import('../scripts/fvs-execution.mjs'),root=f.root();roots.push(root);const part=path.join(root,'Fixture.olean');fs.writeFileSync(part,'protocol bytes; no compiled proof');
 for(const budget of[{kind:'none'},{kind:'deadline',deadlineMs:Date.now()+60000}]){
  const execution=e.createExecution('standalone-logical',budget),frozen=f.json(root,'standalone-frozen',{schema:'fvs-checker/standalone-baseline',version:2,purpose:'standalone',authority:'audit-only',execution,projectRoot:root,compiled:{'Fixture.olean':f.sha(part)},checker:{},externalBindings:{[part]:f.sha(part)},runtimeBindings:{},targets:[{name:'Fixture.target'}],meaning:{status:'meaning-checked',targetProofsChecked:false}}),base={schema:'fvs-checker/check-request',version:2,purpose:'standalone',runId:'other-producer-job-id',baseline:frozen,projectRoot:root,execution};
  const replacements=[e.createExecution('other-logical',budget),e.createExecution(execution.runId,{kind:'deadline',deadlineMs:Date.now()+120000})];if(budget.kind==='deadline')replacements.push(e.createExecution(execution.runId,{kind:'none'}));
  for(const replacement of replacements){const request=f.json(root,'standalone-renewed',{...base,execution:replacement}),out=path.join(root,'out-'+Date.now()+'-'+Math.random());await assert.rejects(m.check({request:request.file,out}),err=>err.code==='stale-input'&&/execution policy/.test(err.message));assert.equal(fs.existsSync(out),false);}
  const unchanged=f.json(root,'standalone-same',base);await assert.rejects(m.check({request:unchanged.file,out:path.join(root,'not-built-'+Math.random())}),err=>err.code==='invalid-input'&&/meaning wrapper/.test(err.message));
 }
});
