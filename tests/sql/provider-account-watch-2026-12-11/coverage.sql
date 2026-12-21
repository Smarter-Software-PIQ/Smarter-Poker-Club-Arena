-- Fail closed even when the other endpoint and inventory claims look healthy.
DO $test$
DECLARE
  gap jsonb := '{"provider":"vercel","http_status":401,"endpoint_count":2,"endpoints":["vercel:team-members","vercel:integrations"]}';
  cov jsonb := '{"complete":["vercel:member","vercel:integration"],"endpoints":{"vercel:team-members":200,"vercel:integrations":200},"gaps":{}}';
  bad jsonb;
  gh jsonb := '{"provider":"github","http_status":403,"endpoint_count":2,"endpoints":["github:org:audit-log","github:owner/repo:ruleset:42"]}';
  github jsonb := '{"complete":["github:ruleset"],"endpoints":{"github:org:audit-log":200,"github:owner/repo:ruleset:42":200},"gaps":{}}';
BEGIN
  IF NOT smarter_private.fn_provider_coverage_restored(gap, cov)
     OR NOT smarter_private.fn_provider_coverage_restored(gh, github)
     OR smarter_private.fn_provider_coverage_restored(gh, jsonb_set(github, '{gaps}', '{"github:audit-log":"invalid"}'))
     OR smarter_private.fn_provider_coverage_restored(gh, github - 'complete') THEN
    RAISE EXCEPTION 'inventory or audit proof mismatch';
  END IF;
  FOR bad IN SELECT value FROM jsonb_array_elements('[401,403,404,429,500,503,"200","error: TypeError",null]') LOOP
    IF smarter_private.fn_provider_coverage_restored(gap, jsonb_set(cov, '{endpoints,vercel:team-members}', bad)) THEN
      RAISE EXCEPTION 'accepted a failed or malformed HTTP read: %', bad;
    END IF;
  END LOOP;
  FOREACH bad IN ARRAY ARRAY[
    cov #- '{endpoints,vercel:team-members}',
    jsonb_set(cov, '{endpoints}', 'null'),
    jsonb_set(cov, '{endpoints,vercel:user-tokens}', '401'),
    jsonb_set(cov, '{complete}', '["vercel:member"]'),
    jsonb_set(cov, '{gaps}', '{"vercel:member":"partial"}')
  ] LOOP
    IF smarter_private.fn_provider_coverage_restored(gap, bad) THEN
      RAISE EXCEPTION 'accepted partial coverage: %', bad;
    END IF;
  END LOOP;
  FOREACH bad IN ARRAY ARRAY[
    gap - 'endpoint_count',
    gap || '{"endpoint_count":3}',
    gap || '{"provider":"github"}',
    gap || '{"http_status":502}',
    gap || '{"endpoints":["vercel:team-members","vercel:team-members"]}',
    gap || '{"endpoints":[null,"vercel:integrations"]}',
    gap || '{"endpoints":{},"endpoint_count":0}',
    gap || '{"endpoints":[],"endpoint_count":0}'
  ] LOOP
    IF smarter_private.fn_provider_coverage_restored(bad, cov) THEN
      RAISE EXCEPTION 'accepted malformed affected list: %', bad;
    END IF;
  END LOOP;
END $test$;
