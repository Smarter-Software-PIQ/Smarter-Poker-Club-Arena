# tripwire-migration-blocks-installs (2026-12-24)

- 10:15:15Z #14199 merged; 10:15:48Z #14212 merged.
- 10:23Z and 10:24Z, Apply Merged Migration (runs 51563811095, 51563817469): `20261224035139` refused.
  `migration_preimage_mismatch: public.fn_ca_money_tripwire(timestamptz, boolean) expected md5
c3dcbe20868cdb100615721b38253604, live is catalog=889d68e7a2f636e1a50711c7ef6f4dee`.
- Same runs' order rule, and runs 51563792555 and 51563787868: newer files were not sent.

Read from production at 10:31Z:

| file                                 | installed   | its expected originals match production |
| ------------------------------------ | ----------- | --------------------------------------- |
| `20261224035139`                     | no, refused | no; corrected here                      |
| `20261224041211` pays twelve winners | no, waiting | pins no function                        |
| `20261224042900`                     | no, waiting | pins no function                        |
| `20261224043000`                     | no, waiting | yes, 11 of 11                           |
| `20261224043100`                     | no, waiting | yes, 7 of 7                             |
| `20261224054959`                     | no, waiting | pins no function                        |
| `20261224060803`                     | no, waiting | yes, the view                           |
| `20261224065500`                     | no, waiting | pins no function                        |

`20261223153536` is also not installed. It waits for the 04:00 Chicago window by design.

Local copies of `20261223203638` and `20261223231017` give `c3dcbe...` and `889d68...` on PostgreSQL 16, the same values
the database reported. The corrected body gives `8717562647fb2c35b766dc8acb554b7b`.
