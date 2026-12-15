# tests/nothing-ever-appears-above-global-header.law.test.tsx

Nothing ever appears above the GlobalHeader on any Club Arena surface: GlobalHeader always owns viewport y = 0 (including MultiTablePage Lobby and Hub tabs), claims #global-header and --ca-global-header-height, stays synced across same-route tab switches, suppresses duplicate framed Hub headers, and keeps ticker, action bar, progress bars, and overlays strictly below it.
