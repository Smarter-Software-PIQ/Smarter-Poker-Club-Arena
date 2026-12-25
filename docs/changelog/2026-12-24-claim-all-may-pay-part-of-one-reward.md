# Claim All may pay part of one reward

The Daily Missions production check failed when a 500 or 600 diamond reward
happened to be paid first. Under the 300 a day activity limit that reward takes
all the room, so diamonds are paid but no reward is finished. The page
then shows "285 Diamonds Paid. Activity Limit Reached, So The Rest Stays In Your
Vault" and no settlement dialog. The check always waited for the dialog.

The check now reads the receipt: a finished reward must show the dialog, and a
part payment must show that notice with the exact amount and no dialog.
`tests/unit/claimAllPaysPartOfOneReward.test.tsx` runs the page's own Claim All
against both receipts, so the check and the page cannot disagree again.

The page and the payment are unchanged.
