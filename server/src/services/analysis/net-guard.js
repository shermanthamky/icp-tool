import dns from 'node:dns/promises';
import net from 'node:net';

/**
 * Server-side request forgery guard for the crawler.
 *
 * The analysis engine fetches arbitrary user-supplied URLs, so every target host
 * is resolved and checked against loopback, link-local, and private ranges before
 * a request is made — otherwise a project URL could be pointed at cloud metadata
 * endpoints or internal services. Local development and tests set
 * ALLOW_PRIVATE_TARGETS so a fixture site on 127.0.0.1 can be analysed.
 */

/** [network, prefix length] pairs that must never be fetched. */
const BLOCKED_V4 = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

function ipv4ToInt(address) {
  return address.split('.').reduce((total, octet) => (total << 8) + Number(octet), 0) >>> 0;
}

function isPrivateV4(address) {
  const value = ipv4ToInt(address);
  return BLOCKED_V4.some(([network, prefix]) => {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (value & mask) === (ipv4ToInt(network) & mask);
  });
}

function isPrivateV6(address) {
  const normalized = address.toLowerCase().split('%')[0];
  if (normalized === '::' || normalized === '::1') return true;
  // IPv4-mapped and IPv4-compatible addresses delegate to the v4 rules.
  const mapped = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
  if (mapped) return isPrivateV4(mapped[1]);
  if (/^f[cd]/.test(normalized)) return true; // fc00::/7 unique local
  if (/^fe[89ab]/.test(normalized)) return true; // fe80::/10 link local
  return false;
}

export function isPrivateAddress(address) {
  const version = net.isIP(address);
  if (version === 4) return isPrivateV4(address);
  if (version === 6) return isPrivateV6(address);
  return false;
}

export class BlockedTargetError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BlockedTargetError';
    this.code = 'blocked_target';
  }
}

/**
 * Resolves a URL's host and throws when it points at a non-public address.
 * @param {string} url
 * @param {{allowPrivate?: boolean, lookup?: typeof dns.lookup}} options
 */
export async function assertAllowedTarget(url, { allowPrivate = false, lookup = dns.lookup } = {}) {
  const parsed = new URL(url);
  if (!/^https?:$/.test(parsed.protocol)) {
    throw new BlockedTargetError(`Only http and https URLs can be analysed (got ${parsed.protocol})`);
  }
  if (allowPrivate) return;

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');

  if (net.isIP(hostname)) {
    if (isPrivateAddress(hostname)) {
      throw new BlockedTargetError(`${hostname} is a private address and cannot be analysed`);
    }
    return;
  }

  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    throw new BlockedTargetError('localhost cannot be analysed');
  }

  let records;
  try {
    records = await lookup(hostname, { all: true });
  } catch {
    throw new BlockedTargetError(`Could not resolve ${hostname}`);
  }

  for (const record of records) {
    if (isPrivateAddress(record.address)) {
      throw new BlockedTargetError(`${hostname} resolves to a private address and cannot be analysed`);
    }
  }
}

export default assertAllowedTarget;
