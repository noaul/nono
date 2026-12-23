export const ADDRESS_PATTERN = /^[a-z0-9][a-z0-9_-]{1,39}$/;

export const RESERVED_SLUGS = new Set([
  'admin', 'dashboard', 'api', 'register', 'login', 'setup', 'privacy', 's', 'mobile',
  'mcp', 'oauth', 'nodesk', 'nostar', 'nomoney', 'health', 'healthz', 'ready', 'readyz',
  'assets', 'static', 'favicon', 'robots', 'manifest', 'well-known',
]);

export function isReservedAccountAddress(value: string) {
  return RESERVED_SLUGS.has(value.trim().toLowerCase());
}

export type AccountAddressStatus = 'empty' | 'reserved' | 'invalid' | 'ok';

export function validateAccountAddress(value: string): AccountAddressStatus {
  const trimmed = value.trim();
  if (!trimmed) return 'empty';
  if (isReservedAccountAddress(trimmed)) return 'reserved';
  if (!ADDRESS_PATTERN.test(trimmed)) return 'invalid';
  return 'ok';
}
