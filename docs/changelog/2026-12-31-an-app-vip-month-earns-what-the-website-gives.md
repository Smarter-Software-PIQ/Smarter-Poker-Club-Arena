# A VIP Month Bought In The App Earns What The Website Gives

Every place that sells VIP promises 500 Diamonds and 25 promo chips with each
paid month. The app's settlement (`fn_iap_settle_event`) gave the membership and
stopped: the website's award functions accepted only Stripe ids, so no store
payment could reach them. Nobody has bought VIP in the app, so nobody is owed.

The same award functions now accept a store month, proved by the store's own
event. The daily renewal retry, the chips that wait for a club, the monthly
cosmetic and the refund hold read the same rows and cover the app too.

The App Store runbook told people to create VIP at $9.99 and $99.99. It now says
$1 for the first month, then $20 a month, with no yearly plan, and lists what
must change before the app may sell it. Every sales switch is still off.
