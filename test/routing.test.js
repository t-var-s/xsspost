import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers.js';

let demo;
beforeEach(async () => { demo = await startServer(); });
afterEach(() => demo.close());

describe('host selection', () => {
  test('localhost serves the private page with the demo cookie', async () => {
    const response = await demo.request({ host: demo.hosts.target });
    assert.equal(response.status, 200);
    assert.match(response.headers['content-type'], /^text\/html/);
    assert.match(response.text, /This is a private page/);
    assert.match(response.headers['set-cookie'][0], /^xsspost_token=/);
  });

  test('127.0.0.1 serves the survey without setting cookies', async () => {
    const response = await demo.request({ host: demo.hosts.survey });
    assert.equal(response.status, 200);
    assert.match(response.text, /You answer survey yes\?/);
    assert.equal(response.headers['set-cookie'], undefined);
  });

  test('hostnames are matched case-insensitively', async () => {
    const response = await demo.request({ host: demo.hosts.target.toUpperCase() });
    assert.equal(response.status, 200);
    assert.match(response.text, /This is a private page/);
  });

  for (const host of ['example.com', `localhost:${1}`, 'localhost', '127.0.0.1', `[::1]:1337`]) {
    test(`unsupported host ${host} receives 421 instead of hanging`, async () => {
      const response = await demo.request({ host });
      assert.equal(response.status, 421);
      assert.match(response.headers['content-type'], /^text\/plain/);
      assert.match(response.text, /Unsupported host/);
      assert.equal(response.headers['set-cookie'], undefined);
    });
  }

  test('a request without a Host header is rejected with 400', async () => {
    const reply = await demo.raw('GET / HTTP/1.1\r\nConnection: close\r\n\r\n');
    assert.match(reply, /^HTTP\/1\.1 400/);
  });

  test('templates use the actual port for both origins', async () => {
    const privatePage = await demo.request();
    assert.ok(privatePage.text.includes(`${demo.origins.survey}/`));
    const survey = await demo.request({ host: demo.hosts.survey });
    assert.ok(survey.text.includes(`action="${demo.origins.target}/"`));
    assert.ok(survey.text.includes(`${demo.origins.survey}/js`));
    assert.ok(!survey.text.includes('{{'));
  });
});

describe('header ordering', () => {
  test('Host is found by name even when it is not the first header', async () => {
    const reply = await demo.raw([
      'GET / HTTP/1.1',
      'Accept: text/html',
      'User-Agent: test',
      `Host: ${demo.hosts.survey}`,
      'Connection: close',
      '', '',
    ].join('\r\n'));
    assert.match(reply, /^HTTP\/1\.1 200/);
    assert.match(reply, /You answer survey yes\?/);
  });

  test('Host is found when it is the last header of a POST', async () => {
    const body = JSON.stringify({ identifier: 'S239-0HQP', action: 'toggleOption' });
    const reply = await demo.raw([
      'POST / HTTP/1.1',
      'Content-Type: application/json',
      `Content-Length: ${Buffer.byteLength(body)}`,
      'Connection: close',
      `Host: ${demo.hosts.target}`,
      '', body,
    ].join('\r\n'));
    assert.match(reply, /^HTTP\/1\.1 200/);
    assert.match(reply, /"success":true/);
  });
});

describe('routes', () => {
  const cases = [
    ['target', 'GET', '/', 200, /^text\/html/],
    ['target', 'GET', '/?utm=1', 200, /^text\/html/],
    ['target', 'GET', '/assets/style.css', 200, /^text\/css/],
    ['target', 'GET', '/assets/private.js', 200, /^text\/javascript/],
    ['target', 'GET', '/api/state', 200, /^application\/json/],
    ['target', 'GET', '/js', 404, /^text\/plain/],
    ['target', 'GET', '/favicon.ico', 404, /^text\/plain/],
    ['target', 'GET', '/private.html', 404, /^text\/plain/],
    ['target', 'GET', '/../servers.js', 404, /^text\/plain/],
    ['survey', 'GET', '/', 200, /^text\/html/],
    ['survey', 'GET', '/js', 200, /^text\/javascript/],
    ['survey', 'GET', '/assets/style.css', 200, /^text\/css/],
    ['survey', 'GET', '/assets/private.js', 404, /^text\/plain/],
    ['survey', 'GET', '/api/state', 404, /^text\/plain/],
    ['survey', 'GET', '/favicon.ico', 404, /^text\/plain/],
  ];
  for (const [origin, method, path, status, type] of cases) {
    test(`${method} ${path} on the ${origin} origin returns ${status}`, async () => {
      const response = await demo.request({ host: demo.hosts[origin], method, path });
      assert.equal(response.status, status);
      assert.match(response.headers['content-type'], type);
    });
  }

  test('unrelated GET requests never return the private page or set cookies', async () => {
    for (const path of ['/favicon.ico', '/robots.txt', '/anything', '/api/unknown']) {
      const response = await demo.request({ path });
      assert.equal(response.status, 404, path);
      assert.doesNotMatch(response.text, /private page/);
      assert.equal(response.headers['set-cookie'], undefined, path);
    }
  });

  test('HEAD is answered like GET without a body', async () => {
    const response = await demo.request({ method: 'HEAD', host: demo.hosts.survey, path: '/js' });
    assert.equal(response.status, 200);
    assert.match(response.headers['content-type'], /^text\/javascript/);
    assert.equal(response.text, '');
  });
});

describe('methods', () => {
  const cases = [
    ['target', 'PUT', '/', 'GET, HEAD, POST'],
    ['target', 'DELETE', '/', 'GET, HEAD, POST'],
    ['target', 'PATCH', '/', 'GET, HEAD, POST'],
    ['target', 'OPTIONS', '/', 'GET, HEAD, POST'],
    ['target', 'POST', '/api/state', 'GET, HEAD'],
    ['target', 'GET', '/api/protections', 'PUT'],
    ['target', 'GET', '/api/reset', 'POST'],
    ['survey', 'POST', '/', 'GET, HEAD'],
    ['survey', 'GET', '/collect', 'POST'],
    ['survey', 'DELETE', '/js', 'GET, HEAD'],
  ];
  for (const [origin, method, path, allow] of cases) {
    test(`${method} ${path} on the ${origin} origin returns 405 with Allow: ${allow}`, async () => {
      const response = await demo.request({ host: demo.hosts[origin], method, path });
      assert.equal(response.status, 405);
      assert.equal(response.headers.allow, allow);
    });
  }
});
