# tests/operations/package-supply-chain-hygiene.law.test.ts

Every tracked package.json pins dependency specs (no latest, \*, or unpinned remote URLs) and defines no preinstall, install, postinstall, preuninstall, or postuninstall lifecycle scripts.
