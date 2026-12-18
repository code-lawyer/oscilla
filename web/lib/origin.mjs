import { isIP } from 'node:net';

// Keep the published reading link and the pilot's ticket origin in the same
// canonical format. Neither is inferred from an incoming request.
export function isSiteOrigin(value) {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const { hostname } = new URL(value);
  return value === 'https://' + hostname && hostname.length < 200 &&
    hostname.includes('.') && !isIP(hostname) && !/\.(local|localhost)$/.test(hostname) &&
    hostname.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}
