import type { Upstream } from './types.ts';

const none = () => ({ status: 404, contentType: 'application/json', body: new TextEncoder().encode('{"error":"no models"}') });

/** A provider with no key yet: offers no models (its public attestation is served separately). */
export function idleUpstream(name: string): Upstream {
  return {
    name, mode: 'demo',
    models: () => [],
    report: async () => none(),
    chat: async () => ({ status: 404, contentType: 'application/json', stream: (async function* () { yield none().body; })() }),
  };
}
