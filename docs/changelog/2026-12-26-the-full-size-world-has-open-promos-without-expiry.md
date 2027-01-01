# The full-size world has open promos without an expiry date

`20261227002853` (promo chips never expire) forbids an expiry date on an open promo. The invented world of the
full-size database check still gave them one, so with that migration waiting the world did not load and the check said
COULD NOT TELL for every pull request with a migration.

The check loads main's copy of the world, never the pull request's, so a pull request that carries this change next to
its migration (#14637) can never pass. The world changes on main first, by itself. An open promo without a date loads
on the schema before and after `20261227002853`.
