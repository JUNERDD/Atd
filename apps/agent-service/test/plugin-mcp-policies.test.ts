import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import type { InvalidateFrame } from '@atd/agent-contracts';
import { registerInvalidation } from '../dist/invalidate.js';
import { validateMcpHttpPolicy } from '../dist/plugins/mcp-policies.js';

test('validateMcpHttpPolicy enforces https, credentials, fragments, host suffixes, loopback, and SSRF IP blocks', () => {
  const databricks = { allowedHostSuffixes: ['.cloud.databricks.com', '.azuredatabricks.net'] };
  assert.equal(
    validateMcpHttpPolicy('https://acme.cloud.databricks.com/api/mcp', databricks),
    null,
  );
  assert.equal(
    validateMcpHttpPolicy('https://TEAM.AZUREDABRICKS.NET/mcp', {
      allowedHostSuffixes: ['.azuredabricks.net'],
    }),
    null,
  );
  // Bare suffix without a leading subdomain label is rejected.
  assert.notEqual(validateMcpHttpPolicy('https://cloud.databricks.com/api/mcp', databricks), null);
  assert.notEqual(validateMcpHttpPolicy('https://evil.example.com/api/mcp', databricks), null);
  assert.notEqual(
    validateMcpHttpPolicy('http://acme.cloud.databricks.com/api/mcp', databricks),
    null,
  );
  assert.notEqual(
    validateMcpHttpPolicy('https://user:pass@acme.cloud.databricks.com/api/mcp', databricks),
    null,
  );
  assert.notEqual(
    validateMcpHttpPolicy('https://acme.cloud.databricks.com/api/mcp#frag', databricks),
    null,
  );
  assert.notEqual(
    validateMcpHttpPolicy('https://acme.cloud.databricks.com/api/mcp#', databricks),
    null,
  );

  // Even allowCustomHttpsHost blocks private, loopback, link-local, CGNAT, ULA, and mapped IPs.
  const custom = { allowCustomHttpsHost: true };
  assert.equal(validateMcpHttpPolicy('https://n8n.customer.example/mcp', custom), null);
  for (const blocked of [
    'https://localhost/mcp',
    'https://sub.localhost/mcp',
    'https://127.0.0.1/mcp',
    'https://10.0.0.5/mcp',
    'https://100.64.1.2/mcp',
    'https://169.254.169.254/latest/meta-data',
    'https://172.16.5.4/mcp',
    'https://192.168.1.10/mcp',
    'https://[::1]/mcp',
    'https://[fc00::1]/mcp',
    'https://[fd12:3456::1]/mcp',
    'https://[fe80::1]/mcp',
    'https://[::ffff:127.0.0.1]/mcp',
    'https://[::ffff:169.254.169.254]/mcp',
    'https://[::ffff:10.0.0.1]/mcp',
  ]) {
    assert.notEqual(validateMcpHttpPolicy(blocked, custom), null, `must reject ${blocked}`);
  }

  // allowLoopback permits http/https on localhost, 127.0.0.1, and ::1 only.
  const loop = { allowLoopback: true };
  assert.equal(validateMcpHttpPolicy('http://localhost:3000/mcp', loop), null);
  assert.equal(validateMcpHttpPolicy('http://127.0.0.1:3000/mcp', loop), null);
  assert.equal(validateMcpHttpPolicy('http://[::1]:3000/mcp', loop), null);
  assert.notEqual(validateMcpHttpPolicy('http://127.0.0.2:3000/mcp', loop), null);
  assert.notEqual(validateMcpHttpPolicy('https://remote.example.com/mcp', loop), null);
  assert.notEqual(validateMcpHttpPolicy('https://remote.example.com/mcp', undefined), null);
});

test('POST /v1/plugins/prerequisites/check is a private write that emits no invalidation frames', async () => {
  const frames: InvalidateFrame[] = [];
  const app = Fastify();
  registerInvalidation(app, (frame) => frames.push(frame));
  app.post('/v1/plugins/prerequisites/check', async () => ({ results: [] }));
  const res = await app.inject({
    method: 'POST',
    url: '/v1/plugins/prerequisites/check',
    payload: { commands: ['npx'] },
  });
  await app.close();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(frames, []);
});
