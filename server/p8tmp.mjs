import {guardPolicyDigest,guardQualificationSourceDigest,GUARD_RUNTIME_POLICY_SOURCE_FILES,GUARD_QUALIFICATION_SOURCE_FILES} from './scripts/phase8-strength-assemble.mjs';
import {readFileSync} from 'node:fs';
import path from 'node:path';
let reads=0, bytes=0;
const read=p=>{reads++; const b=readFileSync(path.resolve('..',p)); bytes+=b.length; return b;};
let t=Date.now();
const runtime=guardPolicyDigest(read), qualification=guardQualificationSourceDigest(read);
console.error('one pair ms',Date.now()-t,'reads',reads,'MB',(bytes/1e6).toFixed(1),'files',GUARD_RUNTIME_POLICY_SOURCE_FILES.length,GUARD_QUALIFICATION_SOURCE_FILES.length);
