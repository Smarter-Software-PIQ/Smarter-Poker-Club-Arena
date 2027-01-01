-- Who made a ruleset change, and whether it loosened anything (20270101194500).
DO $test$
DECLARE
  ours text := 'User:254329056';
  since timestamptz := '2026-12-26 23:27:07+00';
  was jsonb := '{"repo":"o/r","id":1,"name":"main","target":"branch","enforcement":"active","source":"o/r","conditions":{"ref_name":{"include":["refs/heads/main"],"exclude":[]}},"bypass_actors":[],"rules":[{"type":"deletion"},{"type":"pull_request","parameters":{"allowed_merge_methods":["squash"]}},{"type":"required_status_checks","parameters":{"strict_required_status_checks_policy":false,"required_status_checks":[{"context":"A"},{"context":"B"}]}}]}';
  -- December 27: one more required check.
  stricter jsonb := jsonb_set(was, '{rules,2,parameters,required_status_checks,2}', '{"context":"U4.4: Policy functions are executable"}');
  by_us jsonb := jsonb_build_array(jsonb_build_object('at', '2026-12-27T00:44:28.923-06:00', 'actor', ours), jsonb_build_object('at', '2026-11-28T14:49:46-06:00', 'actor', ours));
  c record;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('our account, one more check', stricter, by_us, true),
    ('not read', stricter, NULL::jsonb, false),
    ('read as an error', stricter, '{"message":"Not Found"}', false),
    ('an unknown account', stricter, jsonb_set(by_us, '{0,actor}', '"User:1"'), false),
    ('no account given', stricter, by_us #- '{0,actor}', false),
    ('an unknown account before ours', stricter, by_us || jsonb_build_array(jsonb_build_object('at', '2026-12-27T00:00:00Z', 'actor', 'User:1')), false),
    ('the list does not reach back to the last reading', stricter, by_us - 1, false),
    ('no version since the last reading', stricter, by_us - 0, false),
    ('a check removed', was #- '{rules,2,parameters,required_status_checks,0}', by_us, false),
    ('a rule removed', was #- '{rules,0}', by_us, false),
    ('a rule changed', jsonb_set(was, '{rules,1,parameters,allowed_merge_methods,1}', '"merge"'), by_us, false),
    ('a bypass added', jsonb_set(was, '{bypass_actors,0}', '{"actor_id":5}'), by_us, false),
    ('the bypass list cannot be read', jsonb_set(was, '{bypass_actors}', 'null'), by_us, false),
    ('switched off', jsonb_set(was, '{enforcement}', '"disabled"'), by_us, false),
    ('another branch', jsonb_set(was, '{conditions,ref_name,exclude,0}', '"refs/heads/main"'), by_us, false)
  ) AS x(name, becomes, made_by, ours) LOOP
    IF smarter_private.provider_ruleset_change_is_ours(was, c.becomes, c.made_by, since) IS DISTINCT FROM c.ours THEN
      RAISE EXCEPTION 'wrong answer: %', c.name;
    END IF;
  END LOOP;
END $test$;
