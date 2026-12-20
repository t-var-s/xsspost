import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { ALL_ON, startServer } from './helpers.js';
import { DEFAULT_PROTECTIONS, FIXTURES, PREFIX } from '../src/config.js';

let demo;
beforeEach(async () => { demo = await startServer(); });
afterEach(() => demo.close());

const cookieOf = (response) => response.headers['set-cookie']?.[0];
const demoCookieHeader = { cookie: `other_app=keep-me; ${FIXTURES.cookie.name}=${FIXTURES.cookie.value}` };

describe('cookie attributes', () => {
  test('defaults: session cookie on path /, SameSite=Lax, readable by JavaScript', async () => {
    const cookie = cookieOf(await demo.request());
    assert.equal(cookie, 'xsspost_token=2h0r590rphds8hs30f0suy; Path=/; SameSite=Lax');
    assert.doesNotMatch(cookie, /HttpOnly|Max-Age|Expires|Domain|Secure/i);
  });

  test('httpOnlyCookie adds HttpOnly to the private page cookie', async () => {
    await demo.api.protections({ httpOnlyCookie: true });
    assert.equal(cookieOf(await demo.request()), 'xsspost_token=2h0r590rphds8hs30f0suy; Path=/; SameSite=Lax; HttpOnly');
  });

  test('changing protections re-issues an existing demo cookie with the new attributes', async () => {
    const response = await demo.api.protections({ httpOnlyCookie: true }, demoCookieHeader);
    assert.deepEqual(response.headers['set-cookie'], [
      'xsspost_token=; Path=/; Max-Age=0; SameSite=Lax',
      'xsspost_token=2h0r590rphds8hs30f0suy; Path=/; SameSite=Lax; HttpOnly',
    ]);
    const off = await demo.api.protections({ httpOnlyCookie: false }, demoCookieHeader);
    assert.equal(off.headers['set-cookie'][1], 'xsspost_token=2h0r590rphds8hs30f0suy; Path=/; SameSite=Lax');
  });

  test('changing protections never recreates a cookie the browser does not have', async () => {
    const response = await demo.api.protections({ httpOnlyCookie: true }, { cookie: 'other_app=1' });
    assert.equal(response.status, 200);
    assert.equal(cookieOf(response), undefined);
  });

  test('only the private page sets cookies', async () => {
    const responses = [
      await demo.legitimateRequest(),
      await demo.submitSurvey(),
      await demo.request({ path: '/api/state' }),
      await demo.request({ path: '/assets/style.css' }),
      await demo.request({ host: demo.hosts.survey }),
      await demo.request({ host: demo.hosts.survey, path: '/js' }),
    ];
    for (const response of responses) assert.equal(cookieOf(response), undefined);
  });
});

describe('protections API', () => {
  test('state reports defaults and the headers the service sends', async () => {
    const state = await demo.api.state();
    assert.deepEqual(state.protections, DEFAULT_PROTECTIONS);
    assert.deepEqual(state.defaults, DEFAULT_PROTECTIONS);
    assert.deepEqual(state.serviceHeaders, { 'Content-Type': 'text/html; charset=utf-8' });
    assert.deepEqual(state.origins, demo.origins);
  });

  test('state reflects every enabled protection', async () => {
    await demo.api.protections(ALL_ON);
    const state = await demo.api.state();
    assert.deepEqual(state.protections, ALL_ON);
    assert.deepEqual(state.serviceHeaders, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Security-Policy': "script-src 'none'",
      'X-Content-Type-Options': 'nosniff',
    });
    assert.match(state.setCookie, /HttpOnly/);
  });

  test('partial updates leave the other protections unchanged', async () => {
    await demo.api.protections({ noSniff: true });
    await demo.api.protections({ contentSecurityPolicy: true });
    const state = await demo.api.state();
    assert.deepEqual(state.protections, { ...DEFAULT_PROTECTIONS, noSniff: true, contentSecurityPolicy: true });
  });

  const invalid = [
    ['an unknown protection', { cors: true }, 400],
    ['a non-boolean value', { noSniff: 'yes' }, 400],
    ['null', null, 400],
    ['an array', [], 400],
  ];
  for (const [name, body, status] of invalid) {
    test(`${name} is rejected with ${status} and changes nothing`, async () => {
      const response = await demo.api.protections(body);
      assert.equal(response.status, status);
      assert.equal(response.json().success, false);
      assert.deepEqual((await demo.api.state()).protections, DEFAULT_PROTECTIONS);
    });
  }

  test('requests from the survey origin are rejected with 403', async () => {
    const response = await demo.api.protections({ strictRequestValidation: false }, { origin: demo.origins.survey });
    assert.equal(response.status, 403);
  });

  test('requests without an Origin header are rejected with 403', async () => {
    const response = await demo.request({
      method: 'PUT', path: '/api/protections', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(response.status, 403);
  });

  test('non-JSON requests are rejected with 415', async () => {
    const response = await demo.api.protections({ noSniff: true }, { 'content-type': 'text/plain' });
    assert.equal(response.status, 415);
    assert.equal((await demo.api.state()).protections.noSniff, false);
  });

  test('malformed JSON is rejected with 400', async () => {
    const response = await demo.request({
      method: 'PUT',
      path: '/api/protections',
      headers: { origin: demo.origins.target, 'content-type': 'application/json' },
      body: '{',
    });
    assert.equal(response.status, 400);
  });

  test('each server instance starts from the defaults', async () => {
    await demo.api.protections(ALL_ON);
    const other = await startServer();
    try {
      assert.deepEqual((await other.api.state()).protections, DEFAULT_PROTECTIONS);
    } finally {
      await other.close();
    }
  });
});

describe('events', () => {
  test('service requests are recorded with allowlisted metadata only', async () => {
    await demo.submitSurvey();
    await demo.request({
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/x-secret', 'sec-fetch-dest': 'weird' },
      body: 'action=x',
    });
    const [survey, other] = (await demo.api.state()).events;
    assert.equal(survey.type, 'service');
    assert.equal(survey.origin, demo.origins.survey);
    assert.equal(survey.requestContentType, 'application/x-www-form-urlencoded');
    assert.equal(survey.status, 200);
    assert.equal(survey.reflected, true);
    assert.equal(survey.responseContentType, 'text/html; charset=utf-8');
    assert.deepEqual(survey.protections, DEFAULT_PROTECTIONS);
    assert.equal(other.origin, 'other');
    assert.equal(other.requestContentType, 'other');
    assert.equal(other.destination, null);
    assert.doesNotMatch(JSON.stringify(other), /evil|secret|weird/);
  });

  test('the event log keeps a bounded number of entries', async () => {
    for (let index = 0; index < 40; index += 1) await demo.legitimateRequest();
    const { events } = await demo.api.state();
    assert.equal(events.length, 30);
    assert.equal(events.at(-1).id, 40);
  });
});

describe('isolation of synthetic data', () => {
  const report = (data) => demo.request({
    host: demo.hosts.survey,
    method: 'POST',
    path: '/collect',
    headers: { 'content-type': 'text/plain;charset=UTF-8', origin: demo.origins.target },
    body: JSON.stringify(data),
  });

  test('all fixtures use the project prefix', () => {
    assert.ok(FIXTURES.cookie.name.startsWith(PREFIX));
    for (const key of Object.keys(FIXTURES.storage)) assert.ok(key.startsWith(PREFIX));
  });

  test('the collector records and prints only exact synthetic fixture values', async () => {
    const response = await report({
      xsspost_token: FIXTURES.cookie.value,
      xsspost_employee_name: 'A Real Person',
      unrelated_cookie: 'session=secret-value',
    });
    assert.equal(response.status, 204);
    const event = (await demo.api.state()).events.at(-1);
    assert.deepEqual(event.findings, {
      xsspost_token: 'captured',
      xsspost_employee_name: 'discarded',
      xsspost_employee_number: 'not readable',
    });
    const output = demo.logs.join('\n');
    assert.match(output, /xsspost_token=2h0r590rphds8hs30f0suy/);
    assert.doesNotMatch(output, /A Real Person|secret-value|unrelated_cookie/);
    assert.doesNotMatch(JSON.stringify(event), /A Real Person|secret-value|unrelated_cookie/);
  });

  test('the collector rejects invalid reports without logging them', async () => {
    for (const body of ['null', '[]', '{', '"x"']) {
      const response = await demo.request({ host: demo.hosts.survey, method: 'POST', path: '/collect', body });
      assert.equal(response.status, 400);
    }
    assert.equal(demo.logs.length, 0);
  });

  test('the state API never exposes the cookie value', async () => {
    await demo.api.protections({ httpOnlyCookie: true });
    const text = (await demo.request({ path: '/api/state' })).text;
    assert.ok(!text.includes(FIXTURES.cookie.value));
    assert.match(JSON.parse(text).setCookie, /^xsspost_token=<synthetic value>; Path=\/; SameSite=Lax; HttpOnly$/);
  });

  test('the attacker script reads only the synthetic names and never enumerates', async () => {
    const payload = await readFile(new URL('../hosted/payload.js', import.meta.url), 'utf8');
    const names = [FIXTURES.cookie.name, ...Object.keys(FIXTURES.storage)];
    for (const name of names) assert.ok(payload.includes(`'${name}'`), name);
    assert.doesNotMatch(payload, /Object\.keys\(\s*(window\.)?localStorage|localStorage\.key\(|localStorage\.length|for\s*\(.*in\s+localStorage/);
    const quoted = [...payload.matchAll(/'(xsspost_[a-z_]+)'/g)].map((match) => match[1]);
    assert.deepEqual([...new Set(quoted)].sort(), names.sort());
    const sent = payload.match(/body: JSON\.stringify\((\w+)\)/)?.[1];
    assert.equal(sent, 'stolen', 'only the object of synthetic values is sent');
  });

  test('the private page script touches storage only through the fixture list', async () => {
    const script = await readFile(new URL('../hosted/private.js', import.meta.url), 'utf8');
    assert.doesNotMatch(script, /localStorage\.clear\(|localStorage\.key\(|Object\.keys\(localStorage/);
    for (const call of script.matchAll(/localStorage\.(setItem|getItem|removeItem)\((\w+)/g)) {
      assert.equal(call[2], 'key', 'storage access goes through fixture keys');
    }
  });
});

describe('reset', () => {
  test('reset restores defaults, clears events and expires only the demo cookie', async () => {
    await demo.api.protections(ALL_ON);
    await demo.legitimateRequest();
    const response = await demo.api.reset();
    assert.equal(response.status, 200);
    const cookies = response.headers['set-cookie'];
    assert.deepEqual(cookies, ['xsspost_token=; Path=/; Max-Age=0; SameSite=Lax']);
    const state = response.json();
    assert.deepEqual(state.protections, DEFAULT_PROTECTIONS);
    assert.deepEqual(state.events, []);
  });

  test('reset from another origin is rejected and changes nothing', async () => {
    await demo.api.protections({ noSniff: true });
    const response = await demo.api.reset({ origin: demo.origins.survey });
    assert.equal(response.status, 403);
    assert.equal(response.headers['set-cookie'], undefined);
    assert.equal((await demo.api.state()).protections.noSniff, true);
  });

  test('the service follows the defaults again after reset', async () => {
    await demo.api.protections(ALL_ON);
    await demo.api.reset();
    const response = await demo.submitSurvey();
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
  });
});
