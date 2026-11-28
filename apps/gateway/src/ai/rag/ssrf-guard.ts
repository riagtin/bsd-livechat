// SPDX-License-Identifier: AGPL-3.0-only
import dns from 'node:dns';
import net from 'node:net';

export interface UrlValidationResult {
  valid: boolean;
  normalizedUrl?: string;
  errorCode?: string;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 127) return true; // Loopback 127.0.0.0/8
  if (a === 169 && b === 254) return true; // Link-local / Cloud Metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmark 198.18.0.0/15
  if (a >= 224) return true; // Multicast & Reserved
  return false;
}

function isPrivateIp(ip: string): boolean {
  const clean = ip.toLowerCase().trim();
  if (net.isIPv4(clean)) {
    return isPrivateIpv4(clean);
  }
  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('::ffff:')) {
      const v4 = clean.slice(7);
      if (net.isIPv4(v4)) return isPrivateIpv4(v4);
    }
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true; // fc00::/7 ULA
    if (clean.startsWith('fe80:') || clean.startsWith('fe8') || clean.startsWith('fe9') || clean.startsWith('fea') || clean.startsWith('feb')) {
      return true; // fe80::/10 link-local
    }
    if (clean.startsWith('ff')) return true; // Multicast
    return false;
  }
  return true;
}

/**
 * Validates that a URL is public HTTP/HTTPS and does not resolve to private/internal networks (SSRF Guard).
 */
export async function validatePublicUrl(rawUrl: string): Promise<UrlValidationResult> {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { valid: false, errorCode: 'INVALID_URL' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, errorCode: 'INVALID_URL' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, errorCode: 'UNSUPPORTED_URL_PROTOCOL' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, errorCode: 'INVALID_URL' };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    return { valid: false, errorCode: 'INVALID_URL' };
  }

  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    return { valid: false, errorCode: 'BLOCKED_PRIVATE_HOST' };
  }

  if (net.isIP(hostname) !== 0) {
    if (isPrivateIp(hostname)) {
      return { valid: false, errorCode: 'BLOCKED_PRIVATE_HOST' };
    }
    return { valid: true, normalizedUrl: parsed.toString() };
  }

  try {
    const records = await dns.promises.lookup(hostname, { all: true });
    if (!records || records.length === 0) {
      return { valid: false, errorCode: 'URL_HOST_UNREACHABLE' };
    }
    for (const rec of records) {
      if (isPrivateIp(rec.address)) {
        return { valid: false, errorCode: 'BLOCKED_PRIVATE_HOST' };
      }
    }
  } catch {
    return { valid: false, errorCode: 'URL_HOST_UNREACHABLE' };
  }

  return { valid: true, normalizedUrl: parsed.toString() };
}

