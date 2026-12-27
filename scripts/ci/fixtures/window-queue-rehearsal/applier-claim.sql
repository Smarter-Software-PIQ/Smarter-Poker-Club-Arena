-- Fixture: production's applier claim (migration 20261119053515), the parts that read the
-- migration history. The history table itself is absent, as it is in the restored copy.
CREATE SCHEMA IF NOT EXISTS smarter_private;
CREATE TABLE smarter_private.ca_migration_applier_claims (version text, name text, source_md5 text);
CREATE FUNCTION smarter_private.fn_ca_migration_applier_claim_admit() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations m
              WHERE m.version = NEW.version OR m.name = NEW.name OR m.name = left(NEW.name, 55)) THEN
    RAISE EXCEPTION 'migration_already_applied: %', NEW.version USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $f$;
CREATE FUNCTION smarter_private.fn_ca_migration_applier_claim_recorded() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations m
                  WHERE m.version = NEW.version AND m.name = NEW.name
                    AND cardinality(m.statements) = 1 AND md5(m.statements[1]) = NEW.source_md5) THEN
    RAISE EXCEPTION 'migration_applier_claim_unrecorded: %', NEW.version USING ERRCODE = '55000';
  END IF;
  RETURN NULL;
END $f$;
CREATE TRIGGER admit BEFORE INSERT ON smarter_private.ca_migration_applier_claims
  FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_ca_migration_applier_claim_admit();
CREATE CONSTRAINT TRIGGER ca_migration_applier_claim_is_recorded AFTER INSERT ON smarter_private.ca_migration_applier_claims
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_ca_migration_applier_claim_recorded();
CREATE FUNCTION smarter_private.fn_ca_migration_applier_claim(p_version text, p_name text, p_source_md5 text)
RETURNS void LANGUAGE sql AS $f$
  INSERT INTO smarter_private.ca_migration_applier_claims VALUES (p_version, p_name, p_source_md5)
$f$;
