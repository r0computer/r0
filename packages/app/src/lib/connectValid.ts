// M1b: the shape of a stored connection to r0's remote MCP server (connect.ts), without any network code, so the
// backup module can check one.
export interface Connection { id: string; secret: string; client: string; created: string }
export const MAX_CONNECTIONS = 50;

export function valid(x: unknown): x is Connection {
  const c = x as Connection;
  return !!c && typeof c.id === 'string' && /^r0g_[A-Za-z0-9_-]{10,40}$/.test(c.id) && typeof c.secret === 'string' && /^[A-Za-z0-9_-]{20,60}$/.test(c.secret)
    && typeof c.client === 'string' && c.client.length <= 80 && typeof c.created === 'string' && c.created.length <= 40;
}
