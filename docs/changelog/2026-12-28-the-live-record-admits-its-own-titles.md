# The push-to-live record admits every title it writes (2026-12-28)

The record of #14863 was refused by the program that wrote it: "record refused: title". Each title is
cleaned, then cut to 120 characters. When the 120th character is a space the cut leaves that space on the
end, and the check, which cleans the title again and compares, takes it off and sees two different titles.
Because nothing was stored, every later publication picked #14863 up again and failed the same way
(runs 52306753414, 52307982755, 52311381107).

The cut now drops a space it ends on, so cleaning twice gives the same text. The next publication records
the pull requests the failed runs missed, because it reads back to the last stored publication.

Proof: `tests/unit/pushToLiveRecord.test.ts` runs four real titles of this shape through the measurer and
the store. All four fail on the old line.
