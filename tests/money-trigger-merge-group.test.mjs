// MERGE QUEUE (2026-11-11): the trusted merge-group verdict is bound to the
// exact queued head, queue branch and migration set, and fails closed.
import {test} from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';
import {groupCompletion,mergeGroupIsLive,readProtectionAndRevoke} from '../scripts/ci/money-trigger-check-report.mjs';
import os from 'node:os';import nodePath from 'node:path';import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {migrationTreeEntries,treeMigrationFiles,readGroupMigrationFiles,assertTreeBlob} from '../scripts/ci/money-trigger-merge-group-files.mjs';
const time=1000000,head='a'.repeat(40),runId='1234',appId='4962039',repository='Smarter-Poker/Smarter-Poker-Club-Arena';
const branch='gh-readonly-queue/main/pr-1-'+'c'.repeat(40);
const path='supabase/migrations/20261111000000_x.sql',hash='b'.repeat(64);
const proof=()=>({headSha:head,runId,pr:null,mergeGroup:{branch,baseSha:'d'.repeat(40),removed:[]},results:[{recovered:false,path,sha256:hash}]});
const rule=()=>({target:'branch',enforcement:'active',bypass_actors:[],conditions:{ref_name:{include:['refs/heads/main'],exclude:[]}},rules:[{type:'required_status_checks',parameters:{required_status_checks:[{context:'Money trigger declaration authority',integration_id:4962039}]}},{type:'merge_queue',parameters:{}}]});
const protection=()=>readProtectionAndRevoke({token:'t',repository,repositoryId:'1132369872',appId,head,runId,now:()=>time,fetchImpl:async(u,i)=>i.method==='DELETE'?{status:204}:{ok:true,json:async()=>rule()}});
const state={id:1,head,appId,group:branch,runId};
const verdict=async(extra={})=>groupCompletion({state,proof:proof(),live:true,finalSet:[`${path}:${hash}`],outcome:'success',protection:await protection(),runId,appId,now:time,...extra});
test('exact live group with the same migration set succeeds (merge_queue rule present)',async()=>assert.equal(await verdict(),'success'));
test('a group no longer in the queue fails',async()=>assert.equal(await verdict({live:false}),'failure'));
test('a changed migration set fails',async()=>assert.equal(await verdict({finalSet:[`${path}:${'e'.repeat(64)}`]}),'failure'));
test('an added migration fails',async()=>assert.equal(await verdict({finalSet:[`${path}:${hash}`,'supabase/migrations/2_y.sql:'+hash]}),'failure'));
test('an unreadable migration set fails',async()=>assert.equal(await verdict({finalSet:null}),'failure'));
test('a proof for another head fails',async()=>{const p=proof();p.headSha='f'.repeat(40);assert.equal(await verdict({proof:p}),'failure')});
test('a proof for another queue branch fails',async()=>{const p=proof();p.mergeGroup.branch='gh-readonly-queue/main/pr-2-x';assert.equal(await verdict({proof:p}),'failure')});
test('a pull-request proof cannot certify a group',async()=>{const p=proof();p.pr=7;assert.equal(await verdict({proof:p}),'failure')});
test('a proof from another run fails',async()=>{const p=proof();p.runId='9';assert.equal(await verdict({proof:p}),'failure')});
test('a failed verifier outcome fails',async()=>assert.equal(await verdict({outcome:'failure'}),'failure'));
test('no protection receipt fails',async()=>assert.equal(groupCompletion({state,proof:proof(),live:true,finalSet:[`${path}:${hash}`],outcome:'success',protection:{},runId,appId,now:time}),'failure'));
test('queue liveness reads GitHub and fails closed',async()=>{
 const ok=async()=>({ok:true,json:async()=>({data:{repository:{mergeQueue:{entries:{nodes:[{position:1,state:'AWAITING_CHECKS',headCommit:{oid:head},pullRequest:{number:7,isCrossRepository:false}}]}}}}})});
 assert.equal(await mergeGroupIsLive({repository,head,token:'t',fetchImpl:ok}),true);
 assert.equal(await mergeGroupIsLive({repository,head:'f'.repeat(40),token:'t',fetchImpl:ok}),false);
 assert.equal(await mergeGroupIsLive({repository,head,token:'t',fetchImpl:async()=>({ok:false})}),false);
 assert.equal(await mergeGroupIsLive({repository,head,token:'t',fetchImpl:async()=>({ok:true,json:async()=>({data:{repository:{mergeQueue:null}}})})}),false);
 const unmergeable=async()=>({ok:true,json:async()=>({data:{repository:{mergeQueue:{entries:{nodes:[{position:1,state:'UNMERGEABLE',headCommit:{oid:head},pullRequest:{number:7,isCrossRepository:false}}]}}}}})});
 assert.equal(await mergeGroupIsLive({repository,head,token:'t',fetchImpl:unmergeable}),false);
});
test('a merge group carrying any fork pull request, or an unreadable origin, is never live',async()=>{
 const other='a'.repeat(40);
 const q=nodes=>async()=>({ok:true,json:async()=>({data:{repository:{mergeQueue:{entries:{nodes}}}}})});
 const own=(position,oid,n)=>({position,state:'AWAITING_CHECKS',headCommit:{oid},pullRequest:{number:n,isCrossRepository:false}});
 // A fork entry ahead of this group is carried by it: refused.
 assert.equal(await mergeGroupIsLive({repository,head,token:'t',fetchImpl:q([{...own(1,other,5),pullRequest:{number:5,isCrossRepository:true}},own(2,head,7)])}),false);
 // This group's own entry from a fork: refused.
 assert.equal(await mergeGroupIsLive({repository,head,token:'t',fetchImpl:q([{...own(1,head,7),pullRequest:{number:7,isCrossRepository:true}}])}),false);
 // Origin missing or not a boolean: refused (fail closed).
 assert.equal(await mergeGroupIsLive({repository,head,token:'t',fetchImpl:q([{position:1,state:'AWAITING_CHECKS',headCommit:{oid:head}}])}),false);
 assert.equal(await mergeGroupIsLive({repository,head,token:'t',fetchImpl:q([{...own(1,head,7),pullRequest:{number:7,isCrossRepository:null}}])}),false);
 // A fork entry BEHIND this group is not carried by it.
 assert.equal(await mergeGroupIsLive({repository,head,token:'t',fetchImpl:q([own(1,head,7),{...own(2,other,9),pullRequest:{number:9,isCrossRepository:true}}])}),true);
 // Missing position: refused.
 assert.equal(await mergeGroupIsLive({repository,head,token:'t',fetchImpl:q([{state:'AWAITING_CHECKS',headCommit:{oid:head},pullRequest:{number:7,isCrossRepository:false}}])}),false);
});
test('the pull-request reporter refuses a cross-repository pull request before any check is created',()=>{
 const src=fs.readFileSync(new URL('../scripts/ci/money-trigger-check-report.mjs',import.meta.url),'utf8');
 const begin=src.slice(src.indexOf("if(process.argv[2]==='begin')"),src.indexOf("}else if(process.argv[2]==='finish')"));
 assert.ok(begin.indexOf('cross-repository pull request refused')>0&&begin.indexOf('cross-repository pull request refused')<begin.indexOf("api('check-runs','POST'"));
});
test('the merge-group job runs only default-branch code and only for a real merge_group source',()=>{
 const wf=fs.readFileSync(new URL('../.github/workflows/money-trigger-recovery.yml',import.meta.url),'utf8');
 const job=wf.slice(wf.indexOf('  verify_merge_group:'));
 assert.match(wf,/workflow_run:\n    workflows: \[Money Trigger Merge Group Request\]\n    types: \[requested\]/);
 assert.match(job,/github\.event\.workflow_run\.event == 'merge_group'/);
 assert.match(job,/github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
 assert.match(job,/startsWith\(github\.event\.workflow_run\.head_branch, 'gh-readonly-queue\/main\/'\)/);
 assert.match(job,/ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
 assert.doesNotMatch(job,/ref: \$\{\{ github\.event\.workflow_run\.head/);
 const req=fs.readFileSync(new URL('../.github/workflows/money-trigger-merge-group-request.yml',import.meta.url),'utf8');
 assert.match(req,/permissions: \{\}/);assert.doesNotMatch(req,/secrets\./);assert.doesNotMatch(req,/environment:/);
});

// Review finding 4 (2026-11-11): the set is bound to a fixed base and every
// migration status is either verified, bound by path, or refused.
test('a proof without its removal list cannot certify a group',async()=>{const p=proof();delete p.mergeGroup.removed;assert.equal(await verdict({proof:p}),'failure')});
test('a removed migration is part of the bound set',async()=>{
 const p=proof();p.mergeGroup.removed=['supabase/migrations/1_old.sql'];
 assert.equal(await verdict({proof:p,finalSet:[`${path}:${hash}`,'supabase/migrations/1_old.sql:removed']}),'success');
 assert.equal(await verdict({proof:p}),'failure');
 assert.equal(await verdict({finalSet:[`${path}:${hash}`,'supabase/migrations/1_old.sql:removed']}),'failure');
});
// DEEP QUEUES (2026-12-31). Until this date the merge-group route read its
// migration set from a compare file list, which stops at 300 files, and
// refused a list of 300 or more. A group holds every entry ahead of it, so in
// a deep queue every entry behind that point failed this required check and
// was removed from the queue. The set is now read from the two commits'
// migration trees. Nothing below loosens a refusal.
const gitBlob=sql=>{const b=Buffer.from(sql,'utf8');return createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex')};
const m=n=>`supabase/migrations/${n}.sql`;
/** GitHub's listing of supabase/migrations for a commit holding `files` ({name: sql | {sql,mode,type}}). */
const listing=(files,extra={})=>({sha:'9'.repeat(40),truncated:false,tree:Object.entries(files).map(([name,v])=>{
 const f=typeof v==='string'?{sql:v}:v;return {path:name,mode:f.mode??'100644',type:f.type??'blob',sha:gitBlob(f.sql??name)}}),...extra});

// The classification of 2026-11-11 (a compare file list), kept here only as
// the reference the tree reading must agree with, status for status.
function compareClassification(files){
 const MIGRATION=/^supabase\/migrations\/[^/]+\.sql$/,CONTENT=new Set(['added','modified','renamed','copied','changed']);
 const content=new Set(),removed=new Set();
 for(const f of files){const name=f.filename??'',previous=f.previous_filename??'';
  if(!MIGRATION.test(name)&&!MIGRATION.test(previous))continue;
  if(CONTENT.has(f.status)){if(MIGRATION.test(name))content.add(name);if(MIGRATION.test(previous)&&previous!==name)removed.add(previous)}
  else if(f.status==='removed')removed.add(name);else throw Error('unsupported');}
 for(const p of content)removed.delete(p);
 return {content:[...content].sort(),removed:[...removed].sort()};
}
test('the tree reading agrees with the compare classification for every kind of change',()=>{
 const base={'a_kept.sql':'a','b_modified.sql':'b1','c_removed.sql':'c','d_renamed_from.sql':'d','e_renamed_and_edited_from.sql':'e1',
  'f_copied_from.sql':'f','g_mode.sql':'g','h_moved_out.sql':'h','notes.md':'n','nested':{type:'tree',mode:'040000',sql:'dir'}};
 const head={'a_kept.sql':'a','b_modified.sql':'b2','d_renamed_to.sql':'d','e_renamed_and_edited_to.sql':'e2',
  'f_copied_from.sql':'f','f_copied_to.sql':'f','g_mode.sql':{sql:'g',mode:'100755'},'i_added.sql':'i','j_moved_in.sql':'j',
  'notes.md':'n2','README':'r','nested':{type:'tree',mode:'040000',sql:'dir2'}};
 // What GitHub's compare lists for the same change.
 const compare=[
  {filename:m('b_modified'),status:'modified'},{filename:m('c_removed'),status:'removed'},
  {filename:m('d_renamed_to'),previous_filename:m('d_renamed_from'),status:'renamed'},
  {filename:m('e_renamed_and_edited_to'),previous_filename:m('e_renamed_and_edited_from'),status:'renamed'},
  {filename:m('f_copied_to'),previous_filename:m('f_copied_from'),status:'copied'},
  {filename:m('g_mode'),status:'changed'},
  {filename:'docs/h.sql',previous_filename:m('h_moved_out'),status:'renamed'},
  {filename:m('i_added'),status:'added'},
  {filename:m('j_moved_in'),previous_filename:'docs/j.sql',status:'renamed'},
  {filename:'supabase/migrations/notes.md',status:'modified'},{filename:'supabase/migrations/README',status:'added'},
  {filename:'supabase/migrations/nested/x.sql',status:'added'},{filename:'src/x.ts',status:'modified'}];
 const read=treeMigrationFiles(listing(base),listing(head));
 // One difference, and the tree is right: the compare classification bound the SOURCE of a copy as removed
 // although the file is still there. The tree reading binds what the head no longer holds, and nothing else.
 const reference=compareClassification(compare);
 assert.deepEqual(reference.removed.filter(p=>!read.removed.includes(p)),[m('f_copied_from')]);
 assert.deepEqual({content:read.content,removed:read.removed},{content:reference.content,removed:reference.removed.filter(p=>p!==m('f_copied_from'))});
 assert.deepEqual(read.content,[m('b_modified'),m('d_renamed_to'),m('e_renamed_and_edited_to'),m('f_copied_to'),m('g_mode'),m('i_added'),m('j_moved_in')]);
 assert.deepEqual(read.removed,[m('c_removed'),m('d_renamed_from'),m('e_renamed_and_edited_from'),m('h_moved_out')]);
 assert.equal(read.blobs[m('b_modified')],gitBlob('b2'));
 assert.deepEqual(Object.keys(read.blobs).sort(),read.content);
 // Identical trees: nothing; and the reading is by bytes and mode, so order in the listing does not matter.
 assert.deepEqual(treeMigrationFiles(listing(base),listing(base)),{content:[],removed:[],blobs:{}});
 const shuffled=listing(head);shuffled.tree.reverse();
 assert.deepEqual(treeMigrationFiles(listing(base),shuffled).content,read.content);
});
test('a link or a submodule named like a migration is read as one, so the content reader refuses it',()=>{
 const read=treeMigrationFiles(listing({}),listing({'x_link.sql':{sql:'../elsewhere',mode:'120000'},'y_module.sql':{sql:'y',mode:'160000',type:'commit'}}));
 assert.deepEqual(read.content,[m('x_link'),m('y_module')]);
});
test('a tree that was cut short, or does not say, is refused: an unread list is never an empty one',()=>{
 const good=listing({'a.sql':'a'});
 for(const bad of [listing({'a.sql':'a'},{truncated:true}),{tree:good.tree},{...good,truncated:'false'},{...good,truncated:null},{...good,tree:null},{truncated:false},null,undefined,'x',[]]){
  assert.throws(()=>migrationTreeEntries(bad),/truncated or unreadable/);
  assert.throws(()=>treeMigrationFiles(good,bad),/truncated or unreadable/);
  assert.throws(()=>treeMigrationFiles(bad,good),/truncated or unreadable/);
 }
});
test('an entry that is not a plain name, mode and id is refused, and so is a path listed twice',()=>{
 const entry={path:'a.sql',mode:'100644',type:'blob',sha:'a'.repeat(40)};
 for(const bad of [{...entry,path:''},{...entry,path:'x/a.sql'},{...entry,path:7},{...entry,sha:'abc'},{...entry,sha:undefined},{...entry,mode:'644'},{...entry,mode:undefined},{...entry,type:undefined},null])
  assert.throws(()=>migrationTreeEntries({truncated:false,tree:[bad]}),/invalid migration tree entry/);
 assert.throws(()=>migrationTreeEntries({truncated:false,tree:[entry,{...entry}]}),/lists a path twice/);
 assert.equal(migrationTreeEntries({truncated:false,tree:[entry]}).get(m('a')),`100644 blob ${'a'.repeat(40)}`);
});
test('the set is read against a fixed base the head is strictly ahead of, and never from a file list',async()=>{
 const base='d'.repeat(40),asked=[];
 const gh=answers=>async p=>{asked.push(p);const a=answers[p];if(a===undefined)throw Error(`GitHub read failed 404`);return a};
 const answers={[`compare/${base}...${head}?per_page=1`]:{status:'ahead',behind_by:0,files:'never read'},
  [`git/trees/${base}:supabase/migrations`]:listing({'a.sql':'a'}),[`git/trees/${head}:supabase/migrations`]:listing({'a.sql':'a','b.sql':'b'})};
 assert.deepEqual((await readGroupMigrationFiles(gh(answers),base,head)).content,[m('b')]);
 assert.deepEqual(asked,[`compare/${base}...${head}?per_page=1`,`git/trees/${base}:supabase/migrations`,`git/trees/${head}:supabase/migrations`]);
 for(const cmp of [{status:'diverged',behind_by:1},{status:'identical',behind_by:0},{status:'behind',behind_by:2},{status:'ahead',behind_by:1},{status:'ahead'},null])
  await assert.rejects(readGroupMigrationFiles(gh({...answers,[`compare/${base}...${head}?per_page=1`]:cmp}),base,head),/not ahead of its base/);
 for(const [b,h] of [[base,base],['main',head],[base,'HEAD'],[undefined,head],[base,null]])
  await assert.rejects(readGroupMigrationFiles(gh(answers),b,h),/invalid merge group range/);
 // An unreadable tree is the transport's error, never an empty set.
 const noHead={...answers};delete noHead[`git/trees/${head}:supabase/migrations`];
 await assert.rejects(readGroupMigrationFiles(gh(noHead),base,head),/GitHub read failed/);
});
test('the bytes verified for a changed migration must be the blob the head tree names',()=>{
 const changed=treeMigrationFiles(listing({}),listing({'a.sql':'SELECT 1;'}));
 assert.doesNotThrow(()=>assertTreeBlob(changed,m('a'),'SELECT 1;'));
 assert.throws(()=>assertTreeBlob(changed,m('a'),'SELECT 2;'),/differs from the merge group tree/);
 assert.throws(()=>assertTreeBlob(changed,m('b'),'SELECT 1;'),/differs from the merge group tree/);
 assert.throws(()=>assertTreeBlob({},m('a'),'SELECT 1;'),/differs from the merge group tree/);
});

// The REAL trusted scripts, with only fetch replaced by a closed recorded model
// of GitHub (tests/fixtures/money-trigger-route-stub-fetch.mjs).
const root=nodePath.dirname(nodePath.dirname(fileURLToPath(import.meta.url)));
const repo='Smarter-Software-PIQ/Smarter-Poker-Club-Arena',repoId='1132369872',BASE='d'.repeat(40);
const policy=JSON.parse(fs.readFileSync(nodePath.join(root,'scripts/ci/money-trigger-recovery-policy.json'),'utf8'));
const declarations=Object.fromEntries(policy.map(p=>[`supabase/migrations/${p.declarationVersion}_${p.declarationName}.sql`,'SELECT 1;']));
const liveQueue=[{position:1,state:'AWAITING_CHECKS',headCommit:{oid:head},pullRequest:{number:7,isCrossRepository:false}}];
/** A merge group: what the base and the head hold, and how many files GitHub's compare would list. */
function groupModel(baseFiles,headFiles,{listed=1,...over}={}){
 const ahead={status:'ahead',behind_by:0,ahead_by:2,merge_base_commit:{sha:BASE},files:Array.from({length:Math.min(listed,300)},(_,i)=>({filename:`src/f${i}.ts`,status:'modified'}))};
 const named=f=>Object.fromEntries(Object.entries(f).map(([n,v])=>[`supabase/migrations/${n}`,typeof v==='string'?v:v.sql]));
 return {compares:{[`main...${head}`]:ahead,[`${BASE}...${head}`]:ahead},trees:{[BASE]:listing(baseFiles),[head]:listing(headFiles)},
  files:{[head]:{...declarations,...named(headFiles)}},queue:liveQueue,ruleset:rule(),checkHead:head,...over};
}
function script(dir,name,arg,model,env={}){
 fs.writeFileSync(nodePath.join(dir,'model.json'),JSON.stringify(model));
 const log=nodePath.join(dir,'calls.jsonl');fs.rmSync(log,{force:true});
 const r=spawnSync(process.execPath,['--import',nodePath.join(root,'tests/fixtures/money-trigger-route-stub-fetch.mjs'),nodePath.join(root,'scripts/ci',name),...(arg?[arg]:[])],{cwd:dir,encoding:'utf8',timeout:60000,
  env:{PATH:process.env.PATH,GITHUB_REPOSITORY:repo,GITHUB_REPOSITORY_ID:repoId,GITHUB_EVENT_NAME:'workflow_run',GITHUB_REF:'refs/heads/main',GROUP_HEAD_SHA:head,GROUP_BRANCH:branch,
   GITHUB_TOKEN:'reader',GITHUB_RUN_ID:runId,GITHUB_OUTPUT:nodePath.join(dir,'output'),REPORTER_APP_ID:appId,REPORTER_TOKEN:'reporter',STUB_MODEL:nodePath.join(dir,'model.json'),STUB_LOG:log,...env}});
 const calls=fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l)):[];
 return {status:r.status,out:r.stdout+r.stderr,calls,requests:calls.filter(c=>c.url).map(c=>`${c.method} ${c.url.replace(`https://api.github.com/repos/${repo}/`,'')}`),reported:calls.find(c=>'reported' in c)?.reported};
}
const scratch=()=>fs.mkdtempSync(nodePath.join(os.tmpdir(),'mt-group-'));
const produce=(dir,model,env)=>script(dir,'produce-money-trigger-recovery.mjs',null,model,env);
const proofOf=dir=>JSON.parse(fs.readFileSync(nodePath.join(dir,'money-trigger-recovery.json'),'utf8'));
/** begin-group, the producer, finish-group: the three steps of verify_merge_group, in order. */
function wholeGroup(model,{finishModel=model}={}){
 const dir=scratch();
 try{
  const begin=script(dir,'money-trigger-check-report.mjs','begin-group',model);assert.equal(begin.status,0,begin.out);
  const proof=produce(dir,model);
  const finish=script(dir,'money-trigger-check-report.mjs','finish-group',finishModel,{VERIFY_OUTCOME:proof.status===0?'success':'failure',PROTECTION_READER_TOKEN:'reader-app'});
  return {proof,finish,written:proof.status===0?proofOf(dir):null};
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
}
const BASE_FILES={'20261201000000_kept.sql':'SELECT 1;','20261202000000_edited.sql':'SELECT 2;','20261203000000_dropped.sql':'SELECT 3;','20261204000000_old_name.sql':'SELECT 4;'};
const HEAD_FILES={'20261201000000_kept.sql':'SELECT 1;','20261202000000_edited.sql':'SELECT 22;','20261204000000_new_name.sql':'SELECT 4;','20261231000000_added.sql':'SELECT 5;'};
const EXPECTED_CONTENT=['20261202000000_edited','20261204000000_new_name','20261231000000_added'].map(m);
const EXPECTED_REMOVED=['20261203000000_dropped','20261204000000_old_name'].map(m);

test('a deep queue: a group whose compare passes 300 changed files is verified, not removed',()=>{
 // 350 files changed by the entries ahead; GitHub's compare lists the first 300 and no more.
 const {proof,finish,written}=wholeGroup(groupModel(BASE_FILES,HEAD_FILES,{listed:350}));
 assert.equal(proof.status,0,proof.out);
 assert.deepEqual(written.results.map(r=>r.path),EXPECTED_CONTENT);
 assert.deepEqual(written.mergeGroup,{branch,baseSha:BASE,removed:EXPECTED_REMOVED});
 assert.equal(written.pr,null);assert.equal(written.headSha,head);
 assert.equal(finish.status,0,finish.out);assert.equal(finish.reported,'success');
});
test('a group that changes more than 300 migrations is verified file by file',()=>{
 const many=Object.fromEntries(Array.from({length:320},(_,i)=>[`2026123100${String(i).padStart(4,'0')}_m${i}.sql`,`SELECT ${i};`]));
 const {proof,finish,written}=wholeGroup(groupModel({},many,{listed:320}));
 assert.equal(proof.status,0,proof.out);assert.equal(written.results.length,320);
 assert.equal(finish.reported,'success');
});
test('a group that changes no migration is verified as an empty set',()=>{
 const {proof,finish,written}=wholeGroup(groupModel(BASE_FILES,BASE_FILES,{listed:350}));
 assert.equal(proof.status,0,proof.out);assert.deepEqual(written.results,[]);assert.deepEqual(written.mergeGroup.removed,[]);
 assert.equal(finish.reported,'success');
});
test('the merge-group producer asks GitHub exactly this, reads no file list, writes nothing and asks no database',()=>{
 const dir=scratch();
 try{
  const r=produce(dir,groupModel(BASE_FILES,HEAD_FILES,{listed:350}));assert.equal(r.status,0,r.out);
  assert.deepEqual(r.requests,[`GET compare/main...${head}?per_page=1`,`GET compare/${BASE}...${head}?per_page=1`,
   `GET git/trees/${BASE}:supabase/migrations`,`GET git/trees/${head}:supabase/migrations`,
   ...EXPECTED_CONTENT.map(p=>`GET contents/${p}?ref=${head}`),...Object.keys(declarations).map(p=>`GET contents/${p}?ref=${head}`)]);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
for(const [name,change,says] of [
 ['the head tree was cut short',mod=>{mod.trees[head].truncated=true},/migration tree truncated or unreadable/],
 ['the base tree was cut short',mod=>{mod.trees[BASE].truncated=true},/migration tree truncated or unreadable/],
 ['a tree does not say whether it was cut',mod=>{delete mod.trees[head].truncated},/migration tree truncated or unreadable/],
 ['the head tree cannot be read',mod=>{mod.fail=[`git/trees/${head}`]},/GitHub read failed 500/],
 ['the base tree cannot be read',mod=>{delete mod.trees[BASE]},/GitHub read failed 500/],
 ['a tree entry is malformed',mod=>{mod.trees[head].tree[0].sha='short'},/invalid migration tree entry/],
 ['main has moved past the group',mod=>{mod.compares[`main...${head}`]={...mod.compares[`main...${head}`],status:'diverged',behind_by:1}},/not built on current main/],
 ['the compare with main cannot be read',mod=>{mod.fail=[`compare/main...`]},/GitHub read failed 500/],
 ['the base is not a commit id',mod=>{mod.compares[`main...${head}`].merge_base_commit={sha:'main'}},/invalid merge group base/],
 ['the head is no longer ahead of its base',mod=>{mod.compares[`${BASE}...${head}`]={status:'diverged',behind_by:3}},/not ahead of its base/],
 ['the bytes at the path are not the blob the tree names',mod=>{mod.lie={[m('20261231000000_added')]:'SELECT 666;'}},/differs from the merge group tree/],
 ['a changed migration cannot be read',mod=>{delete mod.files[head][m('20261231000000_added')]},/GitHub read failed 500/],
]){
 test(`fails closed when ${name}: no proof, and the check is failure`,()=>{
  const model=groupModel(BASE_FILES,HEAD_FILES,{listed:350});change(model);
  const {proof,finish}=wholeGroup(model);
  assert.notEqual(proof.status,0);assert.match(proof.out,says);assert.equal(finish.reported,'failure');assert.notEqual(finish.status,0);
 });
}
for(const [name,change] of [
 ['the head tree is cut short when the check finishes',mod=>{mod.trees[head].truncated=true}],
 ['a tree cannot be read when the check finishes',mod=>{mod.fail=['git/trees/']}],
 ['the set read when the check finishes has one more migration',mod=>{mod.trees[head]=listing({...HEAD_FILES,'20261231000001_late.sql':'SELECT 9;'});mod.files[head][m('20261231000001_late')]='SELECT 9;'}],
 ['a migration has other bytes when the check finishes',mod=>{mod.trees[head]=listing({...HEAD_FILES,'20261231000000_added.sql':'SELECT 55;'});mod.files[head][m('20261231000000_added')]='SELECT 55;'}],
 ['a removal is no longer a removal when the check finishes',mod=>{mod.trees[head]=listing({...HEAD_FILES,'20261203000000_dropped.sql':'SELECT 3;'});mod.files[head][m('20261203000000_dropped')]='SELECT 3;'}],
 ['the bytes are not the tree blob when the check finishes',mod=>{mod.lie={[m('20261231000000_added')]:'SELECT 666;'}}],
 ['the head is no longer ahead of its base when the check finishes',mod=>{mod.compares[`${BASE}...${head}`]={status:'diverged',behind_by:1}}],
 ['the group has left the queue when the check finishes',mod=>{mod.queue=[]}],
]){
 test(`a proven group is still failure when ${name}`,()=>{
  const start=groupModel(BASE_FILES,HEAD_FILES,{listed:350}),end=groupModel(BASE_FILES,HEAD_FILES,{listed:350});change(end);
  const {proof,finish}=wholeGroup(start,{finishModel:end});
  assert.equal(proof.status,0,proof.out);assert.equal(finish.reported,'failure');assert.notEqual(finish.status,0);
 });
}
test('the finishing reporter re-reads the trees against the proof base, never a moving main and never a file list',()=>{
 const dir=scratch();
 try{
  const model=groupModel(BASE_FILES,HEAD_FILES,{listed:350});
  assert.equal(script(dir,'money-trigger-check-report.mjs','begin-group',model).status,0);
  assert.equal(produce(dir,model).status,0);
  const f=script(dir,'money-trigger-check-report.mjs','finish-group',model,{VERIFY_OUTCOME:'success',PROTECTION_READER_TOKEN:'reader-app'});
  assert.equal(f.reported,'success',f.out);
  const reads=f.requests.filter(x=>/compare|git\/trees/.test(x));
  assert.deepEqual(reads,[`GET compare/${BASE}...${head}?per_page=1`,`GET git/trees/${BASE}:supabase/migrations`,`GET git/trees/${head}:supabase/migrations`]);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
 const src=fs.readFileSync(new URL('../scripts/ci/money-trigger-check-report.mjs',import.meta.url),'utf8');
 const finish=src.slice(src.indexOf('mergeGroupIsLive({repository:repo'));
 assert.match(finish,/const base=proof\?\.mergeGroup\?\.baseSha;/);
 assert.match(finish,/readGroupMigrationFiles\(data,base,state\.head\)/);
 assert.doesNotMatch(finish,/compare\/main\.\.\./);
 const prod=fs.readFileSync(new URL('../scripts/ci/produce-money-trigger-recovery.mjs',import.meta.url),'utf8');
 assert.match(prod,/group=\{branch,baseSha,removed:changed\.removed\}/);
 assert.match(prod,/readGroupMigrationFiles\(gh,baseSha,headSha\)/);
 // No route reads a capped list as if it were whole any more.
 for(const text of [src,prod,fs.readFileSync(new URL('../scripts/ci/money-trigger-merge-group-files.mjs',import.meta.url),'utf8')]){
  assert.doesNotMatch(text,/cmp\.files|\.files\.length|fixedBaseMigrationFiles|mergeGroupMigrationFiles/);
 }
});

// THE PULL REQUEST ROUTE IS NOT PART OF THIS CHANGE. It reads the pull request's
// own file list, paged to the end, exactly as before: the same requests in the
// same order, the same proof.
test('the pull-request route asks GitHub exactly what it asked before, and never a tree or a compare',()=>{
 const dir=scratch();
 try{
  const f=n=>`supabase/migrations/${n}.sql`;
  const page1=[{status:'added',filename:f('20261231000000_added')},{status:'modified',filename:f('20261202000000_edited')},
   {status:'renamed',filename:f('20261204000000_new_name'),previous_filename:f('20261204000000_old_name')},{status:'removed',filename:f('20261203000000_dropped')},
   {status:'added',filename:'supabase/migrations/nested/x.sql'},...Array.from({length:95},(_,i)=>({status:'modified',filename:`src/f${i}.ts`}))];
  const page2=[{status:'copied',filename:f('20261231000002_copied')},{status:'modified',filename:'docs/x.md'}];
  const model={pull:{number:7,state:'open',merged:false,base:{ref:'main'},head:{sha:head,repo:{full_name:repo,id:Number(repoId)}}},pullFiles:[page1,page2],
   files:{[head]:{...declarations,[f('20261231000000_added')]:'SELECT 5;',[f('20261202000000_edited')]:'SELECT 22;',[f('20261204000000_new_name')]:'SELECT 4;',[f('20261231000002_copied')]:'SELECT 6;'}}};
  const r=script(dir,'produce-money-trigger-recovery.mjs',null,model,{GITHUB_EVENT_NAME:'pull_request_target',GITHUB_REF:'refs/heads/main',PR_NUMBER:'7',GROUP_HEAD_SHA:'',GROUP_BRANCH:''});
  assert.equal(r.status,0,r.out);
  const verified=[f('20261231000000_added'),f('20261202000000_edited'),f('20261204000000_new_name')];
  assert.deepEqual(r.requests,['GET pulls/7','GET pulls/7/files?per_page=100&page=1','GET pulls/7/files?per_page=100&page=2',
   ...verified.map(p=>`GET contents/${p}?ref=${head}`),...Object.keys(declarations).map(p=>`GET contents/${p}?ref=${head}`),'GET pulls/7']);
  const written=proofOf(dir);
  assert.equal(written.pr,7);assert.equal(written.mergeGroup,null);assert.equal(written.headSha,head);
  assert.deepEqual(written.results.map(x=>x.path),verified);
  assert.deepEqual(Object.keys(written).sort(),['catalogObservedAt','expiresAt','headSha','mergeGroup','pr','producedAt','recordHashes','repository','results','runId','version']);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('only the merge-group branch of the producer changed: the pull-request and dispatch branches are the text of 2026-12-31',()=>{
 const prod=fs.readFileSync(new URL('../scripts/ci/produce-money-trigger-recovery.mjs',import.meta.url),'utf8');
 const others=prod.slice(prod.indexOf("}else if(process.env.GITHUB_EVENT_NAME==='workflow_dispatch'){"));
 const meant='the pull-request or dispatch branch of the producer changed. If that is what you meant to do, prove it with the pull-request cases and move this hash in the same change.';
 assert.equal(createHash('sha256').update(others).digest('hex'),'d47b7dbe633ceabb73bb0a20375749efc7eb6fba798a940b5df9bb8b8fc3000c',meant);
 const before=prod.slice(0,prod.indexOf("if(process.env.GITHUB_EVENT_NAME==='workflow_run'){")).replace(/^import \{[^}]*\} from '\.\/money-trigger-merge-group-files\.mjs';\n/m,'');
 assert.equal(createHash('sha256').update(before).digest('hex'),'2f0187cc8824ed070d4b6157f5bff41762b095d858922519501144ccd8176313',meant);
});
