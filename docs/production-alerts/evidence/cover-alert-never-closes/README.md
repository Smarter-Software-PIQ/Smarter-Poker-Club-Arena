# cover-alert-never-closes

Row 466824, `HorseOverlayGuard.overlay_cover_short`. Read on production 2027-01-01 02:05Z to 02:12Z, read only.

- Event: `Cert RH Guaranteed`, `d0a3f2c7-17c2-4643-adef-77df8c6efeba`, a certification event in a club with no Horses. Guarantee 5, three entries.
- 01:43:36Z: the closing rescue asked for 14 Horses and got 0. That is true: the club has none.
- 01:44:13Z: COMPLETED. Escrow closed at exact zero; the club treasury posted 2.30 and the winner was paid 5.00.
- 02:04:00Z: `fn_resolve_settled_financial_alerts` closed the event's two other guarantee warnings. This one stayed open.
- Cause: CLASS 5B of the installed resolver (md5 `4dbd832af4425752ee0d2377a25976f5`) lists two of the three warnings. No row of this source existed in the 30 days before, so the gap had not shown.
- No open pull request touched the resolver or `HorseOverlayGuard.ts` at 02:10Z.

Found with it, fixed separately: the same event paid house money and no `Tournament.guarantee_closed_with_house_money` report was raised.
