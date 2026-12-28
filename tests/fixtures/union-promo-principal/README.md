Run only in a new disposable PostgreSQL 17 database with no external connections.
Load schema.sql, the migration 20261228151901 through the end of the private function declarations
(before the first DO $install$, then COMMIT), and cases.sql with ON_ERROR_STOP.
The fixture isolates receipt handling from payment and messaging. The full migration
also verifies all four production function bodies on the production schema probe.
