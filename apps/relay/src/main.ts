// Usage: node apps/relay/src/main.ts [--host 127.0.0.1] [--port 8787] [--db ./relay.db] [--trust-proxy <hops>]
// Behind a reverse proxy or tunnel, pass --trust-proxy 1 so per-IP rate limits see real client IPs.
import { parseArgs } from 'node:util';
import { buildRelay } from './server.ts';

const { values } = parseArgs({
  options: {
    host: { type: 'string', default: process.env.AGENTMESH_RELAY_HOST ?? '127.0.0.1' },
    port: { type: 'string', default: process.env.AGENTMESH_RELAY_PORT ?? process.env.PORT ?? '8787' },
    db: { type: 'string', default: process.env.AGENTMESH_RELAY_DB ?? 'relay.db' },
    'trust-proxy': { type: 'string', default: process.env.AGENTMESH_TRUST_PROXY ?? '0' },
    quiet: { type: 'boolean', default: false },
  },
});

const app = await buildRelay({ dbPath: values.db, logger: !values.quiet, trustProxyHops: Number(values['trust-proxy']) });
const address = await app.listen({ host: values.host, port: Number(values.port) });
console.log(`agentmesh relay listening on ${address}`);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => {
    void app.close().then(() => process.exit(0));
  });
}
