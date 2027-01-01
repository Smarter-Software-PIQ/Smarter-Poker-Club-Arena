# 2027-01-01: the clone test builds its file URL the standard way

**Seen.** From 08:07Z every client pull request failed `a-file-url-is-decoded-before-it-is-a-path.law.test.ts`. One of them was #15667, which repairs client publishing (alert 467097), so publishing could not recover.

**Cause.** #15645 added a test that pasted a path into a `file://` address by hand. Its own checks did not run the law: the law lists every tracked file without naming a folder, and CI picks tests by the files and folders they name.

**Fix.** The test uses `pathToFileURL`, as the law asks. Nothing else changes. The gap in how CI picks tests is repaired separately.
