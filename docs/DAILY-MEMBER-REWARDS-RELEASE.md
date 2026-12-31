# Daily Member Rewards Release

World Hub Passport, Club Arena Check-In, And Daily Missions Share One Authenticated RPC And One Chicago Reward-Date Journal. The Release Covers All Eligible Human Accounts. A Club Arena Claim Additionally Requires An Active, Undeparted Club Membership. Guests, Horses, Fixture Accounts, And Certification Accounts Continue Through Their Existing Routes. What A Member Receives, And The Most A Member May Receive, Is Set By The Reward Terms Below.

## Reward Terms

Every Amount And Limit Lives In One Versioned Table, `smarter_private.daily_v1_reward_terms`. The Row With The Latest `effective_on` Not After A Chicago Reward Date Is In Force On That Date. No Function Body, Claim Card Or Art Catalog Spells An Amount; The Status Response Carries Them In `terms`, And Both Clients Show What It Sends.

| Version | In Force                                                               | Check-In By Streak Day (Free) | Check-In (VIP)             | Missions (Free / VIP) | Per Date (Free / VIP) | Per Rolling 30 Dates (Free / VIP) | Per Rolling 7 Dates |
| ------- | ---------------------------------------------------------------------- | ----------------------------- | -------------------------- | --------------------- | --------------------- | --------------------------------- | ------------------- |
| 1       | From The 2026-12-06 Cutover                                            | None                          | None                       | 4 / 4                 | 4 / 4                 | 48 / 48                           | 12                  |
| 2       | The First Whole Chicago Date After Migration `20261223045500` Installs | 5, 5, 10, 10, 15, 15, 40      | 10, 10, 20, 20, 30, 30, 80 | 5 / 10                | 60 / 120              | 600 / 1,200                       | None                |

Version 2 Is The Owner's Ruling Of 2026-12-22. There Is No Platform-Wide Ceiling: The Limits Are Per Member Only. The Issuer's Own Platform Allowance (110 A Date And 3,300 A Month, 150 And 4,500 For VIP, Shared With Every Other Catalog Reward) Still Applies And Is Not A Programme Term.

- **Check-In.** Paid Once Per Chicago Date, On Whichever Of The World Hub Visit Or The Club Arena Claim Records First, Under The Wallet Reference `daily_v1_checkin:<member>:<date>`. The Receipt Is The Journal Row Of That Lane.
- **Weekly Streak Day.** Read From The Journal: The Run Of Consecutive Chicago Dates Holding A World Hub Visit Or A Club Arena Check-In, Counted In Sevens. A Missed Date Starts Again At Day One. Day Eight Is Day One Of The Next Week.
- **VIP.** The Profile Test The Issuer Uses: `is_vip` With A Lifetime Tier Or An Unexpired `vip_expires_at`, Read When The Payment Is Made. A Membership That Lapses Mid-Week Pays Free Amounts From Then On And Keeps Its Streak.
- **Limits.** A Payout Larger Than The Room Left Under A Member Limit Pays The Room, And The Receipt Records `rolling_cap` When No Room Is Left. A Payout The Platform Allowance Cannot Cover Whole Pays Nothing (`insufficient_allowance`). The Stamp, Item And Seal Are Kept Either Way.
- **Changing The Terms.** Insert The Next Version With A Future `effective_on`. A Trigger Refuses An Edit Or Delete Of Terms In Force, A Backdated Version, And A Skipped Number. Amounts Above 110 A Date For A Free Member Would Meet The Platform Allowance First.

```sql
select version, effective_on, checkin, checkin_vip, mission, mission_vip,
       daily_limit, daily_limit_vip, window30_limit, window30_limit_vip
  from smarter_private.daily_v1_reward_terms order by version;
```

Daily Missions Streak Milestones Are A Separate Reward (`public.daily_challenge_milestones`, Paid As `daily_mission_milestone`, Outside The Limits Above): 250, 500 And 1,000 Diamonds At 30, 60 And 100 Days From The Same Migration, The Same For Every Member.

## Publication And Cutover

1. Install The Journal Migration Through The Normal Database Release Lane. Its Initial Mode Is **Staged**. It Creates No Member Records Or Wallet Credits.
2. Publish Both Production Clients And Verify Their Authenticated Routes Understand The Same Response. The Read-Only Status And Wallet Routes Cannot Grant A Reward.
3. Schedule The First Whole Chicago Reward Date After The Clients Are Ready. The Database Clock Determines The Boundary And Handles Daylight Saving Time. This Preserves The Last Complete Legacy Reward Date For Members Who Used The Earlier Client. The Following One-Time Update Is Safe To Repeat.

```sql
update smarter_private.daily_v1_rollout
   set mode = 'active',
       starts_on = (now() at time zone 'America/Chicago')::date + 1
 where singleton and mode = 'staged';
select * from smarter_private.daily_v1_release_status;
```

An Active Release With A Future Start Date Still Routes To The Legacy Program Until Local Midnight. After The Boundary, Every Eligible Account Uses The New Rules. The Server Derives Past Hub Visits From Positive Login Receipts, Arena Progress From Previously Claimed Days, And Mission Progress From Dates With Two Distinct Completed Daily Assignments. A Member's First Deliberate Operation Records Those Baselines And Restores Qualifying Stamps And Noncurrency Milestones. Past Diamonds, Timed Benefits, And Spin Tickets Retain Their Original Receipts And Redemption Owners.

## Runtime Verification

Use The Aggregate Release Status Above To Verify Installation, The Scheduled Reward Date, And Whether The Cutover Is Effective. The Wallet And Profile Readbacks Are Scoped To Their Existing Account And Privacy Rules. Run The Transaction Tests In An Empty Local PostgreSQL Cluster. They Exercise Two Independent Client Connections, Retry Replay, Past Progress, Club Eligibility, Purchased Feature Inventory, Cosmetic Activation, Mission Evidence, Wallet Freeze, Each Weekly Streak Day, The VIP Double, The Daily And Thirty-Date Limits, Replay, A VIP Membership That Lapses Mid-Week, And Retained Spin Tickets.

```sh
node scripts/ci/test-member-daily-rewards-postgres.mjs
```

## Pause And Resume

An Operational Pause Stops New Grants. The Same Journal Keeps Serving Ownership And Receipts. Previously Issued Benefits Remain Bound To Their Member. Use The Same Start Date To Resume. Old Issuers Stay Closed For Dates After Cutover.

```sql
update smarter_private.daily_v1_rollout set mode = 'paused' where singleton and mode = 'active';
select * from smarter_private.daily_v1_release_status;
-- Resume Using The Original Start Date.
update smarter_private.daily_v1_rollout set mode = 'active' where singleton and mode = 'paused';
```

## Recovering a verified Daily Missions payment

A member who completes two board objectives keeps both accepted answers and the dated seal if the issuer refuses its database write with SQLSTATE 42501 or 55P03. The receipt records `issuer_unavailable`. A same-day Missions claim or sync retries the ordinary issuer with the same wallet reference. History continues to show the receipt after the Chicago date closes.

For a verified case dated today or earlier, verify the signed-in gateway subject, the matching issuer-stage database event, the original date and persisted board proof. For an older rolled-back answer, establish that the wallet was reached after the second board-owned answer passed. Check the original allowance, mission caps, native wallet reference and any prior manual correction. Keep account identifiers and source logs in the private incident record. Calculate the SHA-256 of those exact reviewed bytes.

The database operator registers one row per verified account/date in `smarter_private.daily_v1_recovery_cases`. Supply `user_id`, `reward_date`, `first_request_at`, `first_failure_at`, `failed_attempts` and `evidence_sha256`. The returned `case_id` accompanies that case in the private Staff Desk handoff. Registration records evidence only. A retry reads the original case and checks every source field for equality. A different evidence digest or timestamp requires review.

In the Diamond Staff Desk, submit a positive player correction for the mission amount in force on the earned date (4 under version 1 of the reward terms; 5, or 10 for a member verified as VIP that day, under version 2) using the reason `Daily Missions recovery YYYY-MM-DD case <case_uuid>`. The existing owner-designated correction source, live staff membership, separate approver and mint/freeze checks apply. During settlement, the dated journal, inventory, case link, wallet legs and immutable staff receipt commit together. A replay of the same adjustment returns its receipt. A second adjustment for the same case is refused. A member can still answer today's board after a correction. The shared lock and funded dated receipt keep the ordinary issuer and Staff Desk from crediting the same date twice. A fully paid native reward, a nontechnical policy refusal, a lost race or an affected rolling cap also prevents settlement.

The original reward date also owns the correction's daily and monthly allowance usage. `smarter_private.daily_v1_cap_usage` counts ordinary cap-eligible wallet receipts and settled recovery receipts linked through the private case, immutable adjustment and matching player mint/wallet leg. Registration, proposals and approvals consume no allowance. Generic admin mints retain their existing exemption, and no wallet row is rewritten or reclassified. The ordinary reward issuer, Daily Bonus allowance display and Daily Missions funding status use this same counter, so a correction consumes the allowance available to subsequent ordinary rewards. The historical correction check includes all existing credits in its Chicago calendar month, including credits after the earned date; the programme's own member limits are checked against the reward terms in force on each affected date.

The guard retains the existing current-profile VIP calculation. It does not reconstruct a historical tier: the private evidence review must still verify the original day's tier and allowance before registering a case. A current tier change is not evidence of the original entitlement. The correction retains its authorized admin funding source, while the original reward date determines its member allowance usage. Exact-action family caps and existing mint policy/freeze controls keep their current meaning.

The earned date remains the original Chicago date. Existing journal entries retain their award numbers and items. A previously missing date receives the next unissued cumulative reward number and any milestone due at that number. Settle multiple missing dates for the same member oldest first. If a member has already answered part of today's board, finish that board or let the Chicago date change before adding a missing date. No answer is reconstructed. Verify the member's archived receipt has the corrected amount and funding reason `staff_correction`, the earned items appear on the correct date, and the private case links to the original adjustment.

## Changing Rewards Without A Release

Platform staff use **Reward Controls** in the Diamond Staff Desk, Rewards tab. None of it can change a Diamond amount, a limit or a receipt.

- **On And Off.** Bonus items, chests, Daily Missions, club goals and push reminders each have a switch (`smarter_private.reward_switches`). No switch stops a check-in or its Diamonds. An earned chest or crest waits; it is not lost.
- **Plans.** The 30-day calendar, the chest set and the personal missions change by a dated plan (`smarter_private.reward_plans`): save a draft, read the preview, publish. The first possible date is tomorrow. A published plan can be withdrawn until its date begins, and is never edited. A plan names items only and may give away no more table features than the calendar does.
- **From Visit To Missions.** Fourteen reward dates of visits, members, page opens, claims and finished missions, without test accounts. The daily email adds one line when the share of members who checked in falls under 60% of the usual day.
- **Claims From One Device.** For a person to look at. It never blocks, pays or changes anyone, and leaves out staff, protected and exempt accounts.

Reminders are sent by the `daily-reward-reminders-hourly` database job to players who chose an hour: at most one of each kind a reward date, taken down once the player checks in.
