# Cashier ticket recipient photos

A Facebook profile photo on the Cashier roster triggered the Hub image policy before the browser could verify Send Ticket. The image error handler displayed the default avatar only after the blocked request. Cashier now selects that same default before rendering a recipient with a blocked Facebook CDN photo. The stored profile, recipient identity, search, wallet permissions and site policy stay unchanged. The directory test covers both the fallback and an allowed photo.

During qualification, general browser shard 9 exhausted its frame budget across three builds of the same revision. WebKit reported gaps over ten seconds on a visible page with all images loaded. The shard now uses the same two-worker limit as the observer cases on shard 6. All browser tests, thresholds and retries stay in place.
