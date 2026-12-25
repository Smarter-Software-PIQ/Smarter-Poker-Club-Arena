-- What the live site answers, for a cluster with no network: the row says it.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE TABLE extensions.published_client(status integer,content text);
INSERT INTO extensions.published_client VALUES(404,'Not Found');
CREATE FUNCTION extensions.http_set_curlopt(a varchar,b varchar) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION extensions.http_get(uri varchar,OUT status integer,OUT content text) LANGUAGE sql AS $$
 SELECT c.status,c.content FROM extensions.published_client c WHERE uri='https://smarter.poker/hub/club-arena/diamond-spins-client.json' $$;
