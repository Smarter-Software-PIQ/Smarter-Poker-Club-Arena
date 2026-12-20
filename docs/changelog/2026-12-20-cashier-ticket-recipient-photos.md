# Cashier ticket recipient photos

A Facebook profile photo on the Cashier roster triggered the Hub image policy before the browser could verify Send Ticket. The image error handler displayed the default avatar only after the blocked request. Cashier now selects that same default before rendering a recipient with a blocked Facebook CDN photo. The stored profile, recipient identity, search, wallet permissions and site policy stay unchanged. The directory test covers both the fallback and an allowed photo.
