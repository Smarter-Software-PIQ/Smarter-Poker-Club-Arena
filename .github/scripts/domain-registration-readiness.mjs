// Public evidence for the existing daily Estate Digest. This never renews a
// domain or changes DNS, and cannot verify account auto-renew or payment.
export const DOMAIN = 'smarter.poker';
export const EXPECTED_NAMESERVERS = ['ns1.vercel-dns.com', 'ns2.vercel-dns.com'];
export const DOMAIN_SOURCES = [
  {
    id: 'registrar',
    label: 'Namecheap RDAP',
    url: 'https://rdap.namecheap.com/domain/smarter.poker',
  },
  {
    id: 'google',
    label: 'Google DNS',
    url: 'https://dns.google/resolve?name=smarter.poker&type=NS',
  },
  {
    id: 'cloudflare',
    label: 'Cloudflare DNS',
    url: 'https://cloudflare-dns.com/dns-query?name=smarter.poker&type=NS',
  },
];

const DAY_MS = 86_400_000;
const REQUEST_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 65_536;
// The existing digest runs once a day. Older HTTP evidence cannot qualify
// today's report. RDAP registration/last-changed events are NOT cache clocks.
const MAX_EVIDENCE_AGE_MS = DAY_MS;
const CLOCK_SKEW_MS = 300_000;
// Namecheap starts auto-renew attempts 30 days before expiry. Reporting that
// same advance window does not assume an attempt or a successful payment.
const NOTICE_DAYS = 30;

const normalName = (value) =>
  typeof value === 'string' ? value.trim().toLowerCase().replace(/\.$/, '') : '';
const equalSets = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);
const names = (values) => [...new Set(values)].sort();
const validName = (value) =>
  value.length <= 253 &&
  value.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part));

function instant(value) {
  if (typeof value !== 'string') return null;
  const parts =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.exec(value);
  if (!parts) return null;
  const [, year, month, day, hour, minute, second] = parts.map(Number);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > new Date(Date.UTC(year, month, 0)).getUTCDate() ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  )
    return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function evidence(observation, nowMs) {
  const retrievedAt = instant(observation?.retrievedAt);
  const httpDate = typeof observation?.httpDate === 'string' ? observation.httpDate : null;
  const dateMs = httpDate ? Date.parse(httpDate) : NaN;
  const age = observation?.httpAge;
  const ageSeconds = typeof age === 'string' && /^\d+$/.test(age) ? Number(age) : null;
  let freshness = 'fresh';
  if (
    retrievedAt === null ||
    !Number.isFinite(dateMs) ||
    (age != null && ageSeconds === null) ||
    retrievedAt > nowMs + CLOCK_SKEW_MS ||
    dateMs > nowMs + CLOCK_SKEW_MS
  ) {
    freshness = 'unknown';
  } else if (
    nowMs - retrievedAt > MAX_EVIDENCE_AGE_MS ||
    nowMs - dateMs > MAX_EVIDENCE_AGE_MS ||
    ageSeconds * 1000 > MAX_EVIDENCE_AGE_MS
  ) {
    freshness = 'stale';
  }
  return {
    retrievedAt: retrievedAt === null ? null : new Date(retrievedAt).toISOString(),
    httpDate: Number.isFinite(dateMs) ? new Date(dateMs).toISOString() : null,
    ageSeconds,
    freshness,
  };
}

function registration(observation, nowMs) {
  const result = {
    ...evidence(observation, nowMs),
    status: 'unknown',
    expiration: null,
    registryExpiration: null,
    registryExpirationError: null,
    expirationCandidates: [],
    daysRemaining: null,
    error: observation?.error ?? null,
  };
  const body = observation?.body;
  if (result.error) return result;
  if (body?.objectClassName !== 'domain' || normalName(body.ldhName) !== DOMAIN)
    return { ...result, error: 'RDAP domain identity missing or different' };
  const registrars = Array.isArray(body.entities)
    ? body.entities.filter(
        (entity) => Array.isArray(entity?.roles) && entity.roles.includes('registrar')
      )
    : [];
  const registrarIds = registrars.flatMap((entity) =>
    Array.isArray(entity.publicIds)
      ? entity.publicIds.filter((id) => id?.type === 'IANA Registrar ID').map((id) => id.identifier)
      : []
  );
  if (registrars.length !== 1 || registrarIds.length !== 1 || registrarIds[0] !== '1068')
    return { ...result, error: 'Current Namecheap registrar identity is unverified' };
  // The registrar's renewal deadline and a registry auto-renew grace-period
  // extension are different facts. Never let the latter hide the former.
  const events = Array.isArray(body.events) ? body.events : [];
  const registryDates = events
    .filter((event) => event?.eventAction === 'expiration')
    .map((event) => instant(event.eventDate));
  const registryUnique = [...new Set(registryDates)];
  if (registryDates.some((value) => value === null)) {
    result.registryExpirationError = 'RDAP registry expiration is invalid';
  } else if (registryUnique.length > 1) {
    result.registryExpirationError = 'RDAP registry expiration events conflict';
  } else if (registryUnique.length === 1) {
    result.registryExpiration = new Date(registryUnique[0]).toISOString();
  }
  const expiryEvents = events.filter((event) => event?.eventAction === 'registrar expiration');
  const expirations = expiryEvents.map((event) => instant(event.eventDate));
  if (!expirations.length || expirations.some((value) => value === null))
    return { ...result, error: 'RDAP registrar expiration missing or invalid' };
  const unique = [...new Set(expirations)];
  result.expirationCandidates = unique.slice(0, 5).map((value) => new Date(value).toISOString());
  if (unique.length !== 1) return { ...result, error: 'RDAP registrar expiration events conflict' };
  const daysRemaining = (unique[0] - nowMs) / DAY_MS;
  return {
    ...result,
    expiration: new Date(unique[0]).toISOString(),
    daysRemaining,
    status: daysRemaining <= 0 ? 'expired' : daysRemaining <= NOTICE_DAYS ? 'expiring' : 'valid',
  };
}

function dnsObservation(source, observation, nowMs) {
  const result = {
    source: source.label,
    ...evidence(observation, nowMs),
    nameservers: null,
    ttlSeconds: null,
    error: observation?.error ?? null,
  };
  const body = observation?.body;
  if (result.error) return result;
  if (body?.Status !== 0)
    return {
      ...result,
      error: `DNS status ${Number.isInteger(body?.Status) ? body.Status : 'unknown'}`,
    };
  if (body.TC !== false) return { ...result, error: 'DNS truncation state is not complete' };
  if (
    !Array.isArray(body.Question) ||
    body.Question.length !== 1 ||
    normalName(body.Question[0]?.name) !== DOMAIN ||
    body.Question[0]?.type !== 2
  )
    return { ...result, error: 'DNS question name or type differs' };
  const records = Array.isArray(body.Answer)
    ? body.Answer.filter((record) => record?.type === 2 && normalName(record.name) === DOMAIN)
    : [];
  if (!records.length)
    return { ...result, error: 'DNS answer has no NS records for smarter.poker' };
  const normalized = records.map((record) => normalName(record.data));
  if (
    normalized.some((value) => !validName(value)) ||
    records.some((record) => !Number.isInteger(record.TTL) || record.TTL < 0)
  )
    return { ...result, error: 'DNS nameserver or TTL is invalid' };
  const ttlSeconds = Math.min(...records.map((record) => record.TTL));
  // DNS TTL also bounds cached HTTP evidence. HTTP Date has one-second
  // precision; allow that rounding without accepting an exhausted TTL.
  const httpAgeSeconds = Math.max(
    result.ageSeconds ?? 0,
    (nowMs - Date.parse(result.httpDate)) / 1000
  );
  const freshness =
    result.freshness === 'fresh' && httpAgeSeconds > ttlSeconds + 1 ? 'stale' : result.freshness;
  return { ...result, freshness, nameservers: names(normalized), ttlSeconds };
}

export function assessDomainRegistration(observations, { nowMs = Date.now() } = {}) {
  if (!Number.isFinite(nowMs)) throw new Error('Observation clock is invalid');
  const rdap = registration(observations?.registrar, nowMs);
  const resolvers = DOMAIN_SOURCES.slice(1).map((source) =>
    dnsObservation(source, observations?.[source.id], nowMs)
  );
  const expected = names(EXPECTED_NAMESERVERS);
  const complete = resolvers.every(
    (result) => !result.error && result.nameservers !== null && result.freshness === 'fresh'
  );
  const answered = resolvers.every((result) => result.nameservers !== null);
  const disagree = answered && !equalSets(resolvers[0].nameservers, resolvers[1].nameservers);
  const drift = resolvers.some(
    (result) => result.nameservers !== null && !equalSets(result.nameservers, expected)
  );
  const delegation = {
    status: disagree ? 'conflict' : drift ? 'drift' : complete ? 'expected' : 'unknown',
    expected,
    resolvers,
  };
  return {
    domain: DOMAIN,
    observedAt: new Date(nowMs).toISOString(),
    status:
      rdap.status === 'valid' &&
      !rdap.registryExpirationError &&
      rdap.freshness === 'fresh' &&
      delegation.status === 'expected'
        ? 'OK'
        : 'ATTENTION',
    registration: rdap,
    delegation,
  };
}

async function boundedJson(response) {
  if (!response.body) throw new Error('empty_response');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw new Error('response_too_large');
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    reader.cancel().catch(() => {});
  }
}

async function readSource(source, { fetchFn, now, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const observation = { retrievedAt: new Date(now()).toISOString(), httpDate: null, httpAge: null };
  try {
    const response = await fetchFn(source.url, {
      method: 'GET',
      headers: {
        accept:
          source.id === 'registrar'
            ? 'application/rdap+json, application/json'
            : 'application/dns-json',
        'cache-control': 'no-cache',
      },
      credentials: 'omit',
      redirect: 'error',
      signal: controller.signal,
    });
    observation.httpDate = response.headers.get('date');
    observation.httpAge = response.headers.get('age');
    if (!response.ok) {
      response.body?.cancel().catch(() => {});
      throw new Error(`http_${response.status}`);
    }
    observation.body = await boundedJson(response);
  } catch (error) {
    const known = /^(http_\d{3}|response_too_large|empty_response)$/.test(error?.message ?? '');
    observation.error = controller.signal.aborted
      ? 'request_timeout'
      : known
        ? error.message
        : error instanceof SyntaxError
          ? 'invalid_json'
          : 'request_failed';
  } finally {
    clearTimeout(timer);
    observation.retrievedAt = new Date(now()).toISOString();
  }
  return observation;
}

export async function readDomainRegistration({
  fetchFn = globalThis.fetch,
  now = Date.now,
  timeoutMs = REQUEST_TIMEOUT_MS,
} = {}) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > REQUEST_TIMEOUT_MS)
    throw new Error('Request timeout must be between 1 and 5000ms');
  const observations = await Promise.all(
    DOMAIN_SOURCES.map(async (source) => [
      source.id,
      await readSource(source, { fetchFn, now, timeoutMs }),
    ])
  );
  return assessDomainRegistration(Object.fromEntries(observations), { nowMs: now() });
}

const evidenceText = (name, result) =>
  `${name}: ${result.freshness}, fetched ${result.retrievedAt ?? 'unknown'}, HTTP Date ${result.httpDate ?? 'unknown'}, Age ${result.ageSeconds === null ? 'unknown' : `${result.ageSeconds}s`}`;

export function domainRegistrationDigestLines(report) {
  const { registration: rdap, delegation } = report;
  let expiry = `registrar expiration unknown (${rdap.error ?? 'unreadable'})`;
  if (rdap.expiration) {
    const distance =
      rdap.daysRemaining <= 0
        ? 'reported date has passed'
        : `${rdap.daysRemaining.toFixed(1)} days away`;
    expiry = `Namecheap RDAP reports expiration ${rdap.expiration} (${distance})`;
  }
  const lines = [
    `Domain registration: ${report.status}. ${DOMAIN}: ${expiry}; delegation ${delegation.status.toUpperCase()}${rdap.freshness !== 'fresh' ? `; RDAP evidence ${rdap.freshness}` : ''}${rdap.registryExpirationError ? `; ${rdap.registryExpirationError}` : ''}. Advance notice starts at ${NOTICE_DAYS} days.`,
  ];
  if (rdap.registryExpiration)
    lines.push(
      `Registry expiration: ${rdap.registryExpiration}. A registry extension does not establish registrar renewal or payment.`
    );
  if (rdap.expirationCandidates.length > 1)
    lines.push(`Conflicting registrar expiration dates: ${rdap.expirationCandidates.join(', ')}.`);
  if (rdap.status !== 'valid' || rdap.freshness !== 'fresh')
    lines.push(
      'Verify the current registration and renewal receipt in the registrar account. A past or stale public RDAP date does not prove that a renewal failed.'
    );
  lines.push(
    `Delegation: ${delegation.status.toUpperCase()}. Expected exactly ${delegation.expected.join(', ')}. ${delegation.resolvers.map((result) => `${result.source}: ${result.nameservers?.join(', ') ?? 'unknown'}${result.error ? ` (${result.error})` : ''}${result.ttlSeconds !== null ? `; TTL ${result.ttlSeconds}s` : ''}`).join('. ')}.`
  );
  lines.push(
    `Evidence at ${report.observedAt}. ${[evidenceText('RDAP', rdap), ...delegation.resolvers.map((result) => evidenceText(result.source, result))].join('. ')}.`
  );
  lines.push(
    'These public point-in-time records do not verify account auto-renew or payment settings. Confirm those separately; DNS resolver agreement is not a guarantee for every client.'
  );
  return lines;
}
