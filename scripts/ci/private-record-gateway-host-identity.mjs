import { createHash } from 'node:crypto';
/** machine-id is a text identifier; one trailing newline must not change host identity. */
export function gatewayMachineIdSha256(raw) {
  const id = String(raw).trim();
  if (!/^[a-fA-F0-9]{32}$/.test(id)) throw new Error('invalid machine identity');
  return createHash('sha256').update(id.toLowerCase()).digest('hex');
}

/**
 * The four conditions the activation helper requires of
 * /etc/club-arena/private-record-gateway-host.json, as booleans only. The
 * activation helper and the read-only inspector both call this, so a refusal
 * and an inspection name the same failed condition. No identifier value ever
 * leaves this function (2026-12-22, issue #13928: the refusal said only
 * "unqualified" and nobody could tell which condition failed).
 */
export const HOST_IDENTITY_CONDITIONS = Object.freeze({
  engineIdWellFormed: 'engine machine id is missing or malformed',
  originIsThisMachine: 'recorded origin machine id does not match this machine',
  engineIsNotThisMachine: 'recorded engine machine id equals this machine',
  independentHostVerified: 'independentHostVerified is not true',
});

export function gatewayHostIdentityConditions(record, thisMachineSha256) {
  const host = record && typeof record === 'object' && !Array.isArray(record) ? record : {};
  const engine = host.engineMachineIdSha256;
  return {
    engineIdWellFormed: typeof engine === 'string' && /^[0-9a-f]{64}$/.test(engine),
    originIsThisMachine:
      typeof host.originMachineIdSha256 === 'string' &&
      host.originMachineIdSha256 === thisMachineSha256,
    engineIsNotThisMachine: engine !== thisMachineSha256,
    independentHostVerified: host.independentHostVerified === true,
  };
}

/** Names of the failed conditions, in a fixed order; empty when qualified. */
export function gatewayHostIdentityFailures(conditions) {
  return Object.keys(HOST_IDENTITY_CONDITIONS).filter((name) => conditions[name] !== true);
}

/** Parse the root-private record without ever echoing its bytes in an error. */
export function parseGatewayHostRecord(text) {
  let value;
  try {
    value = JSON.parse(String(text));
  } catch {
    throw new Error('host identity record is not valid JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('host identity record is not a JSON object');
  return value;
}

/** Throws a refusal naming every failed condition (names only, never a value). */
export function assertGatewayHostIdentity(record, thisMachineSha256) {
  const failures = gatewayHostIdentityFailures(
    gatewayHostIdentityConditions(record, thisMachineSha256)
  );
  if (failures.length)
    throw new Error(
      `independent host identity is unqualified: ${failures
        .map((name) => `${name} (${HOST_IDENTITY_CONDITIONS[name]})`)
        .join('; ')}`
    );
}
