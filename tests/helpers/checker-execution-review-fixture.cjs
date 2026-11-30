// Protocol/wrapper fixtures for the standalone checker tests.
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {track}=require('./temp-registry.cjs');
const ROOT=path.resolve(__dirname,'../..'),sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function ref(file){return{file,sha256:sha(file)};}
function json(root,name,value){const file=path.join(root,name+'-'+crypto.randomUUID()+'.json');fs.writeFileSync(file,JSON.stringify(value));return ref(file);}
// Registered the moment it exists: the caller removes it with the registry's cleanup, even when the fixture fails midway.
function root(){return fs.realpathSync(track(fs.mkdtempSync(path.join(os.tmpdir(),'fvs-execution-review-'))));}
async function kernelFixture(version=2,budget={kind:'none'},baseline=false,runId='kernel-producer'){
 const e=await import('../../scripts/fvs-execution.mjs'),dir=root(),control=e.createExecution('logical-kernel',budget),compiled=path.join(dir,'Fixture.olean');fs.writeFileSync(compiled,'opaque protocol bytes; never a compiled proof');
 const req={schema:'fvs-checker/kernel-request',version,runId,...(version===2?{execution:control}:{deadlineMs:1}),lean:{path:process.execPath,sha256:sha(process.execPath)},externalSearchPaths:[],externalImports:[],modules:[{name:'Fixture',parts:[compiled]}],referenceModules:[{name:'Fixture',parts:[compiled]}],targets:[{name:'Fixture.target',expectedName:'Fixture.target'}],meaningRoots:[]};
 const original=json(dir,'original-request',req),sealed=json(dir,'sealed-request',req),runner=path.join(dir,'runner.mjs'),helper=path.join(dir,'Audit.lean');fs.copyFileSync(path.join(ROOT,'scripts/fvs-checker.mjs'),runner);fs.copyFileSync(path.join(ROOT,'scripts/FvsKernelAudit.lean'),helper);
 const supervision={cancelled:false,timedOut:false,cleanupComplete:true,cleanup:{kind:'recorded-owned-group-absence',result:'absent',descendantAttestation:false,streamsDrained:true}},phase={argv:[],exit:0,signal:null,error:null,...(version===2?{execution:control,supervision}: {})};
 const audit={schema:baseline?'fvs-kernel-baseline/result':'fvs-kernel-audit/result',version:1,runId,status:baseline?'meaning-checked':'kernel-checked',targetProofsChecked:!baseline,targets:['Fixture.target'],replayed:['Fixture.target'],meaning:[],axioms:[],imports:[]};
 const kernel={authority:'audit-only',audit,attempt:{schema:'fvs-checker/kernel-attempt',authority:'audit-only',version,runId,inputs:{[original.file]:original.sha256,[process.execPath]:sha(process.execPath),[path.join(ROOT,'scripts/fvs-checker.mjs')]:sha(path.join(ROOT,'scripts/fvs-checker.mjs')),[path.join(ROOT,'scripts/FvsKernelAudit.lean')]:sha(path.join(ROOT,'scripts/FvsKernelAudit.lean')),[compiled]:sha(compiled)},snapshots:{runner,helper,modules:[{file:compiled,sha256:sha(compiled)}]},imports:[],discovery:phase,witness:phase,requestSha256:sealed.sha256,argv:[process.execPath,'--run',helper,baseline?'baseline':'audit',sealed.file],exit:0,signal:null,error:null,...(version===2?{execution:control,supervision}: {})}};
 return{dir,kernel,control,req,original,sealed,write:(name,v)=>json(dir,name,v)};
}
module.exports={ROOT,sha,ref,json,root,kernelFixture};
