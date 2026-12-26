import { execFileSync } from 'node:child_process';
import { testedBase } from './classify-ci-changes.mjs';

// For shell steps: prints the base to compare HEAD with (see testedBase).
const git = (...args) => execFileSync('git', args, { stdio: ['ignore', 'pipe', 'ignore'] });
console.log(testedBase(git, process.env.CI_BASE_SHA, process.env.CI_PR_HEAD_SHA) || '');
