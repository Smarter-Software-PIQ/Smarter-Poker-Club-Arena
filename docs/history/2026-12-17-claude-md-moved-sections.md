# CLAUDE.md: Sections Moved Out As History (2026-12-17)

These passages were moved out of `CLAUDE.md` word for word because they are superseded or completed and read like current orders next to the rules that replaced them. Nothing here is deleted: each item below is the exact text that was in `CLAUDE.md` on main before this move, and `CLAUDE.md` keeps a one-line pointer to it. Every section still in force stayed in `CLAUDE.md` unchanged.

This is a record, not an instruction. Where it disagrees with `CLAUDE.md`, `CLAUDE.md` governs.

## A. The duplicate copy of the Owner direction of November 6, 2026 (formerly line 5 of CLAUDE.md)

**Why moved:** Its 04:00-04:05-only timing is superseded by the November 20 and 21 orders at the top of CLAUDE.md. An identical copy of the whole paragraph, including the parts that still apply, remains in CLAUDE.md section 13. Moved because a "04:00 only" order at the very top of the file read as current next to "every three hours".

**Text as it stood in CLAUDE.md:**

```text
**Owner direction November 6, 2026 (chat `01a1b095-8bd5-7d42-afcf-1a0843448274`; its 04:00-04:05-only timing is SUPERSEDED by the November 20 and 21 orders at the top of this file, which run the same certified cutover every three hours; the rest still applies):** All engine upgrades are staged and certified on isolated Backup during the day. Production replacements require certification for the exact version and may activate ONLY in the 04:00-04:05 America/Chicago maintenance window, after the 03:58 notice and all existing custody, freeze, proof, rollback and thaw safeguards. The temporary Phase1 hourly exception and historical urgent/degraded/owner-window replacement exceptions are revoked. A successful sealed release triggers a fresh Backup copy. Agents work in owned branches and merge through required checks; they never edit the live engine or a shared running Backup directly. A failed or missing certificate leaves the current engine running. Source preparation and non-engine delivery continue throughout the day.
```

## B. The September 3, 2026 Club Operations upgrade status banner

**Why moved:** A status snapshot of a programme from September 3, 2026 ("phases 1-3 of 8 are merged ... phase 4 ... starts on a fresh branch"). It records where that programme stood then, not current work. The heading and the handoff file it names stay in CLAUDE.md.

**Text as it stood in CLAUDE.md:**

```text
## ↗ RESUMING THE CLUB OPERATIONS UPGRADE? READ `docs/HANDOFF-2026-09-03-club-operations-upgrade.md`

A DIFFERENT programme from the one above, and a different handoff file. If you
are picking up Dan's 8-phase upgrade of the club operator workspace
(`/hub/club-arena/clubs/:club/operations` and its 26 sub pages), the current
state, every live measurement, the defect register and the exact next actions
are in
[`docs/HANDOFF-2026-09-03-club-operations-upgrade.md`](./docs/HANDOFF-2026-09-03-club-operations-upgrade.md).
Phases 1-3 of 8 are merged (squash `c22a3bb00`) and live; phase 4 is the club
dashboard, and it starts on a fresh branch off `main`. The plan is
[`docs/club-operations/OPERATIONS-UPGRADE-PLAN.md`](./docs/club-operations/OPERATIONS-UPGRADE-PLAN.md).
```

## C. CLAUDE.md section 3, the historical migration programme

**Why moved:** The section was already titled historical and said it "does not assign new work or override the current owner policy". The section heading and the three documents it names stay in CLAUDE.md.

**Text as it stood in CLAUDE.md:**

````text
## 3. Historical migration programme (task-specific reference)

This programme does not assign new work or override the current owner policy. Resume only the phase already authorized for this task, preserving actual migration prerequisites.

There is a server-authoritative migration in progress. Before ANY code work, read:

1. `MIGRATION-LAW.md` -- 11 laws governing all migration work
2. `MASTER-MIGRATION-DOCUMENT.md` -- Section 8 for current phase order
3. `MIGRATION-CHANGELOG.md` -- What's done, where to resume

Phase order (sacred):

```
STEP 1: RIP OUT client-side engine code
STEP 2: VERIFY CLEAN (grep confirms zero local authoritative state)
STEP 3: FIX SERVER BLOCKERS (card security, auto-fold, timer)
STEP 4: PORT CORE (PreciseActionTimer, ServerActionValidator, StateVerifier)
STEP 5: PORT SUPPORTING (TimeBankEngine, DisconnectEngine, PreActionEngine)
STEP 6: PORT ADVANCED (Straddle, RIT, Insurance, MixedGame, Rakeback)
STEP 7: TOURNAMENT & EXTRAS (ChipRace, TableBalancer, OFC, Telemetry)
STEP 8: TABLE SETTINGS & THEME CUSTOMIZATION (Bible V8 Chapter 11)
```

You CANNOT skip ahead. Every change: READ -> DOCUMENT -> CHANGE -> VERIFY -> LOG.
````

## D. The completed October 2026 hourly-to-daily transition sentences (CLAUDE.md section 13)

**Why moved:** The one-time transition is complete. The sentences that remain current (never mark routine work urgent; the DDL-only exclusion; the scorecard migration) stay in CLAUDE.md section 13 word for word.

**Text as it stood in CLAUDE.md:**

```text
**HISTORY (the one-time October 2026 hourly-to-daily transition, completed; the DDL-only exclusion and scorecard sentences at the end remain current):**
The release transaction refuses routine hourly certificates even while an old
engine is still serving during transition. Owner approved one final existing :55 window for this initial installation.
The exact `Engine-Release: daily-maintenance-transition` commit trailer admits
only an old engine's existing hourly certificate; it cannot request an extra
break and is refused once the serving engine exposes its daily schedule.
```
