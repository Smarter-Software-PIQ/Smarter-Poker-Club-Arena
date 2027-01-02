# tests/a-dropped-name-leaves-the-schema-contract.law.test.ts

A migration that drops a public function or a column also removes its name from the base schema contract (or tombstones the function in a fragment), so the phantom gates never bless a call production refuses and the Schema Integrity Audit never stays red over it. The base contract also names no function that exists only in `smarter_private` (2027-01-02): a browser cannot call one.
