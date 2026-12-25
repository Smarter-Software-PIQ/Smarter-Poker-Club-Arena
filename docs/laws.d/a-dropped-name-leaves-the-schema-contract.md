# tests/a-dropped-name-leaves-the-schema-contract.law.test.ts

A migration that drops a public function or a column also removes its name from the base schema contract (or tombstones the function in a fragment), so the phantom gates never bless a call production refuses and the Schema Integrity Audit never stays red over it.
