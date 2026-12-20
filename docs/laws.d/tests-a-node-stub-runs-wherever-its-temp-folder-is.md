# tests/a-node-stub-runs-wherever-its-temp-folder-is.law.test.ts

A #!node stub a test writes (a fake gh or git on PATH) loads built-ins with process.getBuiltinModule, never require(), so it runs whether its temp folder sits inside an ES-module package or not.
