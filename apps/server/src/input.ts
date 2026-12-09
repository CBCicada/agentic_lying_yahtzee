/** Request bodies and MCP arguments are untrusted: treat them as bags of unknown values. */
export const asRecord = (value: unknown): Record<string, unknown> => (
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
);
