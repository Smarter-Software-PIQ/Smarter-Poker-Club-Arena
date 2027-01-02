# 2027-01-02 SECURITY INCIDENT: a read of production's settings tables returned the decoy pepper

**Status: CLOSED when `20270102062456_the_decoy_pepper_is_replaced_after_it_was_read.sql` is installed.**

No secret appears in this record.

- **What happened.** At about 12:26 AM Chicago a helper of the standalone clubs lane read production's one-row settings tables with a SELECT built from a name filter. The filter left out names with secret, token, key and vault, and so it returned `smarter_private.security_decoy_settings`, whose one value is a pepper.
- **What the value is.** It turns the address that used a decoy credential into a hash. It opens no account, service or database.
- **Where it went.** The helper's own session transcript only. It did not write it down, repeat it or use it, and it reported it at once without the value. The lead never saw it.
- **What was done.** `20270102062456_the_decoy_pepper_is_replaced_after_it_was_read.sql` replaces it.
- **What changes.** Settings and configuration tables are never swept: a helper reads named tables and named columns. That line is in the lane's helper rules.
