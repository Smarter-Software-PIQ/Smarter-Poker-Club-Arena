# tests/typed-search-resets-on-page-leave.law.test.tsx

Every free-text search box across Club Arena pages, panels, and modals is
strictly transient per visit and resets to empty text whenever the player leaves
the page or closes the modal. No `usePlayerPreference` call or `<input>` search
field in `src/` may persist typed search text to `localStorage`,
`sessionStorage`, or `user_page_preferences`, and legacy stored workspace search
fields are purged and normalized to empty text on read and write while keeping
non-search view, sort, and column preferences intact.
