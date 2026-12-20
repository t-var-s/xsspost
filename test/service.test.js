import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { ALL_ON, startServer } from './helpers.js';
import { handleServiceRequest } from '../src/service.js';
import { DEFAULT_PROTECTIONS, MAX_BODY_BYTES } from '../src/config.js';

let demo;
beforeEach(async () => { demo = await startServer(); });
afterEach(() => demo.close());

const post = (body, contentType = 'application/json', extra = {}) => demo.request({
  method: 'POST', headers: { 'content-type': contentType, origin: demo.origins.target, ...extra }, body,
});

describe('original behaviour (all protections off)', () => {
  test('the legitimate JSON request is reflected with success: true', async () => {
    const response = await demo.legitimateRequest();
    assert.equal(response.status, 200);
    assert.deepEqual(response.json(), { identifier: 'S239-0HQP', action: 'toggleOption', success: true });
  });

  test('the reflected JSON is declared as text/html, as the default argument did', async () => {
    const response = await demo.legitimateRequest();
    assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(response.headers['content-security-policy'], undefined);
    assert.equal(response.headers['x-content-type-options'], undefined);
  });

  test('urlencoded survey fields are accepted and reflected unescaped', async () => {
    const response = await demo.submitSurvey();
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
    const reflected = response.json();
    assert.equal(reflected.payload, "<img src='data:,' alt='' onerror='alert(1)'>");
    assert.ok(response.text.includes("<img src='data:,'"), 'JSON.stringify does not escape < or >');
    assert.equal(reflected.success, true);
  });

  test('a missing action returns 400 with valid JSON', async () => {
    const response = await post(JSON.stringify({ identifier: 'S239-0HQP' }));
    assert.equal(response.status, 400);
    assert.match(response.headers['content-type'], /^application\/json/);
    assert.deepEqual(response.json(), { success: false, error: 'Missing action.' });
  });

  const nonObjects = ['null', '[]', '[{"action":"x"}]', '"text"', '42', 'true', 'false'];
  for (const body of nonObjects) {
    test(`JSON ${body} is rejected with 400 instead of crashing`, async () => {
      const response = await post(body);
      assert.equal(response.status, 400);
      assert.equal(response.json().success, false);
    });
  }

  const malformed = ['{', '{"action":', 'action', '', '\u0000\u0001', '%E0%A4%A'];
  for (const body of malformed) {
    test(`malformed body ${JSON.stringify(body)} returns a JSON 400`, async () => {
      const response = await post(body);
      assert.equal(response.status, 400);
      assert.equal(response.json().success, false);
    });
  }

  test('a __proto__ field is reflected as data without polluting prototypes', async () => {
    const response = await post('{"action":"x","__proto__":{"polluted":true}}');
    assert.equal(response.status, 200);
    assert.equal({}.polluted, undefined);
    assert.deepEqual(JSON.parse(response.text).__proto__, { polluted: true });
  });

  test('multibyte characters split across chunks are decoded correctly', async () => {
    const body = Buffer.from(JSON.stringify({ action: 'x', name: 'Ünïcødé ☺️' }));
    const reply = await demo.raw(Buffer.concat([
      Buffer.from(`POST / HTTP/1.1\r\nHost: ${demo.hosts.target}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`),
      body,
    ]));
    assert.ok(reply.includes('Ünïcødé ☺️'));
  });
});

describe('request body size limit', () => {
  test(`a body of exactly ${MAX_BODY_BYTES} bytes is accepted`, async () => {
    const filler = 'a'.repeat(MAX_BODY_BYTES - JSON.stringify({ action: 'x', f: '' }).length);
    const response = await post(JSON.stringify({ action: 'x', f: filler }));
    assert.equal(response.status, 200);
  });

  test('a declared Content-Length over the limit returns 413 JSON', async () => {
    const response = await post('x'.repeat(MAX_BODY_BYTES + 1));
    assert.equal(response.status, 413);
    assert.match(response.headers['content-type'], /^application\/json/);
    assert.equal(response.json().success, false);
  });

  test('a chunked body that grows over the limit returns 413 JSON', async () => {
    const chunk = 'x'.repeat(1024);
    const chunks = Array.from({ length: 10 }, () => `${(chunk.length).toString(16)}\r\n${chunk}\r\n`).join('');
    const reply = await demo.raw(`POST / HTTP/1.1\r\nHost: ${demo.hosts.target}\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n${chunks}0\r\n\r\n`);
    assert.match(reply, /^HTTP\/1\.1 413/);
    assert.match(reply, /"success":false/);
  });

  test('the server keeps working after an oversized request', async () => {
    await post('x'.repeat(MAX_BODY_BYTES * 4));
    const response = await demo.legitimateRequest();
    assert.equal(response.status, 200);
  });
});

describe('resilience', () => {
  test('a client that disconnects mid-body does not affect later requests', async () => {
    await demo.raw(`POST / HTTP/1.1\r\nHost: ${demo.hosts.target}\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{"action":`, { endAfterWrite: true, timeout: 300 });
    const response = await demo.legitimateRequest();
    assert.equal(response.status, 200);
  });

  test('a malformed HTTP request is answered with 400 and the server survives', async () => {
    const reply = await demo.raw('THIS IS NOT HTTP\r\n\r\n');
    assert.match(reply, /^HTTP\/1\.1 400/);
    assert.equal((await demo.legitimateRequest()).status, 200);
  });

  test('a burst of invalid requests leaves the server healthy', async () => {
    const bodies = ['null', '[]', '{', '"x"', '1', 'x'.repeat(MAX_BODY_BYTES + 10)];
    await Promise.all(bodies.map((body) => post(body)));
    const response = await demo.legitimateRequest();
    assert.equal(response.status, 200);
    assert.equal(response.json().success, true);
  });
});

describe('individual protections', () => {
  test('jsonContentType declares application/json and leaves the body unchanged', async () => {
    const before = await demo.submitSurvey();
    await demo.api.protections({ jsonContentType: true });
    const after = await demo.submitSurvey();
    assert.equal(after.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(after.text, before.text, 'the body is not HTML-encoded');
  });

  test('contentSecurityPolicy adds script-src none and still reflects as HTML', async () => {
    await demo.api.protections({ contentSecurityPolicy: true });
    const response = await demo.submitSurvey();
    assert.equal(response.headers['content-security-policy'], "script-src 'none'");
    assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
    assert.equal(response.status, 200);
  });

  test('noSniff adds X-Content-Type-Options and does not change the declared type', async () => {
    await demo.api.protections({ noSniff: true });
    const response = await demo.submitSurvey();
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
    assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
  });

  test('httpOnlyCookie does not change the service response', async () => {
    await demo.api.protections({ httpOnlyCookie: true });
    const response = await demo.submitSurvey();
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
  });

  describe('strictRequestValidation', () => {
    beforeEach(async () => { await demo.api.protections({ strictRequestValidation: true }); });

    test('the survey form is rejected with 415 before anything is reflected', async () => {
      const response = await demo.submitSurvey();
      assert.equal(response.status, 415);
      assert.match(response.headers['content-type'], /^application\/json/);
      assert.doesNotMatch(response.text, /img/);
    });

    test('the legitimate request keeps working', async () => {
      const response = await demo.legitimateRequest();
      assert.equal(response.status, 200);
      assert.deepEqual(response.json(), { identifier: 'S239-0HQP', action: 'toggleOption', success: true });
    });

    test('application/json with a charset parameter is accepted', async () => {
      const response = await post(JSON.stringify({ identifier: 'S239-0HQP', action: 'toggleOption' }), 'Application/JSON; charset=utf-8');
      assert.equal(response.status, 200);
    });

    test('a text/plain body that happens to be valid JSON is rejected with 415', async () => {
      const response = await post('{"identifier":"S239-0HQP","action":"toggleOption","x":"="}', 'text/plain');
      assert.equal(response.status, 415);
    });

    const invalid = [
      ['a missing Content-Type', JSON.stringify({ identifier: 'S239-0HQP', action: 'toggleOption' }), undefined, 415],
      ['multipart/form-data', 'x', 'multipart/form-data; boundary=x', 415],
      ['malformed JSON', '{"identifier":', 'application/json', 400],
      ['null', 'null', 'application/json', 400],
      ['an array', '[]', 'application/json', 400],
      ['an extra payload field', JSON.stringify({ identifier: 'S239-0HQP', action: 'toggleOption', payload: '<img>' }), 'application/json', 400],
      ['an invalid identifier', JSON.stringify({ identifier: '<img>', action: 'toggleOption' }), 'application/json', 400],
      ['a non-string identifier', JSON.stringify({ identifier: 42, action: 'toggleOption' }), 'application/json', 400],
      ['an unknown action', JSON.stringify({ identifier: 'S239-0HQP', action: 'deleteEverything' }), 'application/json', 400],
      ['a missing action', JSON.stringify({ identifier: 'S239-0HQP' }), 'application/json', 400],
    ];
    for (const [name, body, contentType, status] of invalid) {
      test(`${name} is rejected with ${status}`, async () => {
        const headers = { origin: demo.origins.target, ...(contentType ? { 'content-type': contentType } : {}) };
        const response = await demo.request({ method: 'POST', headers, body });
        assert.equal(response.status, status);
        assert.equal(response.json().success, false);
      });
    }
  });
});

describe('combinations of protections', () => {
  test('all protections: survey rejected, legitimate request served as JSON with every header', async () => {
    await demo.api.protections(ALL_ON);
    const survey = await demo.submitSurvey();
    assert.equal(survey.status, 415);
    assert.equal(survey.headers['content-security-policy'], "script-src 'none'");
    assert.equal(survey.headers['x-content-type-options'], 'nosniff');
    const legitimate = await demo.legitimateRequest();
    assert.equal(legitimate.status, 200);
    assert.equal(legitimate.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(legitimate.headers['content-security-policy'], "script-src 'none'");
    assert.equal(legitimate.headers['x-content-type-options'], 'nosniff');
  });

  test('Content-Type with nosniff: reflected as JSON data', async () => {
    await demo.api.protections({ jsonContentType: true, noSniff: true });
    const response = await demo.submitSurvey();
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
  });

  test('CSP with HttpOnly: still reflected as HTML, only consequences are limited', async () => {
    await demo.api.protections({ contentSecurityPolicy: true, httpOnlyCookie: true });
    const response = await demo.submitSurvey();
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
    assert.match(response.text, /onerror/);
  });

  test('error responses always use application/json, even with Content-Type protection off', async () => {
    const response = await post('null');
    assert.equal(response.headers['content-type'], 'application/json; charset=utf-8');
  });
});

describe('handleServiceRequest (pure function)', () => {
  test('every combination of protections produces a consistent response', () => {
    const keys = Object.keys(DEFAULT_PROTECTIONS);
    for (let mask = 0; mask < 2 ** keys.length; mask += 1) {
      const protections = Object.fromEntries(keys.map((key, bit) => [key, Boolean(mask & (1 << bit))]));
      const result = handleServiceRequest({
        contentType: 'application/x-www-form-urlencoded',
        body: 'action=x&payload=%3Cimg%3E',
      }, protections);
      assert.equal(result.status, protections.strictRequestValidation ? 415 : 200);
      assert.equal(result.reflected, !protections.strictRequestValidation);
      const htmlDeclared = result.headers['Content-Type'].startsWith('text/html');
      assert.equal(htmlDeclared, !protections.jsonContentType && !protections.strictRequestValidation);
      assert.equal('Content-Security-Policy' in result.headers, protections.contentSecurityPolicy);
      assert.equal('X-Content-Type-Options' in result.headers, protections.noSniff);
      JSON.parse(result.body);
    }
  });
});
