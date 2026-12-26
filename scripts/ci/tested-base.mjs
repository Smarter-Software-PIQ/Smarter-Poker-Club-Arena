import { testedBaseOfStep } from './classify-ci-changes.mjs';

// For shell steps: prints the base to compare HEAD with (see testedBase).
console.log(testedBaseOfStep(process.cwd()) || '');
