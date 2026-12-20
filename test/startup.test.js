import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { LISTEN_HOST, readPort } from '../src/config.js';

const ENTRY = fileURLToPath(new URL('../servers.js', import.meta.url));

function start(env, cwd = tmpdir()) {
  const child = spawn(process.execPath, [ENTRY], { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  return { child, output: () => ({ stdout, stderr }) };
}

async function waitFor(predicate, timeout = 5000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeout) throw new Error('Timed out waiting for the server.');
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
}

function get(port, host) {
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, headers: { host }, agent: false }, (response) => {
      let body = '';
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, body }));
    }).on('error', reject).end();
  });
}

describe('startup', () => {
  test('starts from a different working directory and serves both origins', async () => {
    const { child, output } = start({ XSSPOST_PORT: '0' });
    try {
      await waitFor(() => /http:\/\/localhost:(\d+)\//.test(output().stdout));
      const { stdout } = output();
      const port = Number(stdout.match(/http:\/\/localhost:(\d+)\//)[1]);
      assert.match(stdout, new RegExp(`http://127\\.0\\.0\\.1:${port}/`));
      assert.match(stdout, /intentionally insecure/);
      const privatePage = await get(port, `localhost:${port}`);
      assert.equal(privatePage.status, 200);
      assert.match(privatePage.body, /This is a private page/);
      const survey = await get(port, `127.0.0.1:${port}`);
      assert.match(survey.body, /You answer survey yes\?/);
      assert.equal(LISTEN_HOST, '127.0.0.1');
      const ipv6 = connect(port, '::1');
      const [error] = await once(ipv6, 'error');
      assert.ok(['ECONNREFUSED', 'EADDRNOTAVAIL', 'ENETUNREACH'].includes(error.code), error.code);
    } finally {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
  });

  test('stops cleanly on SIGTERM', async () => {
    const { child, output } = start({ XSSPOST_PORT: '0' });
    await waitFor(() => output().stdout.includes('Ctrl+C'));
    child.kill('SIGTERM');
    const [code] = await once(child, 'exit');
    assert.equal(code, 0);
  });

  test('explains the problem and exits with 1 when the port is in use', async () => {
    const blocker = createServer();
    await new Promise((resolve) => { blocker.listen(0, '127.0.0.1', resolve); });
    const { port } = blocker.address();
    try {
      const { child, output } = start({ XSSPOST_PORT: String(port) });
      const [code] = await once(child, 'exit');
      assert.equal(code, 1);
      assert.match(output().stderr, new RegExp(`Port ${port} is already in use`));
      assert.match(output().stderr, /XSSPOST_PORT=/);
    } finally {
      blocker.close();
    }
  });

  test('rejects an invalid XSSPOST_PORT with a helpful message', async () => {
    const { child, output } = start({ XSSPOST_PORT: 'banana' });
    const [code] = await once(child, 'exit');
    assert.equal(code, 1);
    assert.match(output().stderr, /XSSPOST_PORT must be an integer/);
  });

  test('readPort defaults to 1337 and validates its input', () => {
    assert.equal(readPort({}), 1337);
    assert.equal(readPort({ XSSPOST_PORT: '' }), 1337);
    assert.equal(readPort({ XSSPOST_PORT: '8080' }), 8080);
    for (const value of ['-1', '65536', '1.5', 'abc']) assert.throws(() => readPort({ XSSPOST_PORT: value }), RangeError);
  });
});
