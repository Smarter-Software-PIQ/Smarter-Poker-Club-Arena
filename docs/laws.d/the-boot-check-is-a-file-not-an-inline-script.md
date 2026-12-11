# tests/the-boot-check-is-a-file-not-an-inline-script.law.test.ts

2026-12-10: Club Arena runs under the World Hub's Content-Security-Policy, which
is moving script-src off 'unsafe-inline'. index.html's self-healing boot check
was an inline script with inline onclick buttons; it is now
public/boot-self-heal.js, loaded as a classic script under the build base right
after main.tsx. The law pins that index.html has no inline executable script and
no inline handler attribute, that the file is loaded that way, and that it still
recovers, stands down for a booting app and sets the native class.
