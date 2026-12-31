# The First Screen Downloads No Page's Service

**What happened.** On December 30 the initial load on main reached 320 kB of its 320 kB limit. From then on pull requests that touched no client code failed "Track Bundle Size" at 321 kB.

**Why.** The limit only speaks when it is crossed, and it speaks to whoever comes next. The load had grown from 296 kB (October 17) a little at a time. Two whole services sat in it for one function each: ClubRosterService, taken by the roster cache for its row converter, and the achievements catalog, taken by IdentityDNA to record a login.

**What changed.** The converter moved, unchanged, to `src/lib/rosterRow.ts`. The achievements code loads when a login is recorded; if it cannot load, the next sign-in or tab return tries again. Initial load: 313 kB.

**So it cannot return.** The entry list was refreshed, so the 36 modules that had left since the last refresh are no longer excused. The size check warns at 6 kB or less of room, on the pull request using it up. Pinned by `tests/the-first-screen-downloads-no-page-service.law.test.ts`.
