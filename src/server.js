// HTTP server for both local origins: routing, static pages, the demo's state API
// and the attacker's report collector. The lesson itself lives in service.js.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DEFAULT_PROTECTIONS, FIXTURES, MAX_BODY_BYTES, MAX_EVENTS, originsFor,
} from './config.js';
import {
  EXPECTED_REQUEST, handleServiceRequest, mediaType, serviceError, serviceHeaders,
} from './service.js';

const HOSTED_DIR = join(import.meta.dirname, '..', 'hosted');

const CONTENT_TYPES = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  text: 'text/plain; charset=utf-8',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Creates the demo server (not yet listening). Assets are read once, asynchronously, up front.
export async function createDemoServer({ log = console.log, logError = console.error } = {}) {
  const assets = await loadAssets(['private.html', 'private.js', 'form.html', 'payload.js', 'style.css']);
  const state = { protections: { ...DEFAULT_PROTECTIONS }, events: [], lastEventId: 0 };

  // Routes for http://localhost:<port>, the site with private data and the vulnerable service.
  const targetRoutes = {
    '/': { GET: sendPrivatePage, POST: handleService },
    '/api/state': { GET: sendState },
    '/api/protections': { PUT: updateProtections },
    '/api/reset': { POST: resetDemo },
    '/assets/style.css': { GET: staticFile('style.css', 'css') },
    '/assets/private.js': { GET: staticFile('private.js', 'js') },
  };

  // Routes for http://127.0.0.1:<port>, the attacker's site.
  const surveyRoutes = {
    '/': { GET: (context) => sendTemplate(context, 'form.html') },
    '/js': { GET: staticFile('payload.js', 'js') },
    '/collect': { POST: collectReport },
    '/assets/style.css': { GET: staticFile('style.css', 'css') },
  };

  const server = createServer(async (request, response) => {
    try {
      await route(request, response);
    } catch (error) {
      if (response.headersSent || response.destroyed || request.socket.destroyed) {
        response.destroy();
        return;
      }
      if (error instanceof HttpError) {
        sendJson(response, error.status, { success: false, error: error.message });
        return;
      }
      logError(`Unexpected error while handling ${request.method} ${request.url}: ${error.message}`);
      sendJson(response, 500, { success: false, error: 'Internal server error.' });
    }
  });

  async function route(request, response) {
    // The port comes from the socket, so the same code works on 1337, on a custom port or on port 0 in tests.
    const origins = originsFor(request.socket.localPort);
    const host = request.headers.host?.toLowerCase();
    const routes = host === new URL(origins.target).host ? targetRoutes
      : host === new URL(origins.survey).host ? surveyRoutes
        : null;

    if (!routes) {
      sendText(response, 421, `Unsupported host. Open ${origins.target}/ or ${origins.survey}/ instead.\n`);
      return;
    }

    let pathname;
    try {
      pathname = new URL(request.url, origins.target).pathname;
    } catch {
      throw new HttpError(400, 'Malformed request target.');
    }

    const methods = Object.hasOwn(routes, pathname) ? routes[pathname] : null;
    if (!methods) {
      sendText(response, 404, 'Not found.\n');
      return;
    }
    const method = request.method === 'HEAD' ? 'GET' : request.method;
    const handler = Object.hasOwn(methods, method) ? methods[method] : null;
    if (!handler) {
      const allowed = Object.keys(methods).flatMap((name) => (name === 'GET' ? ['GET', 'HEAD'] : [name]));
      sendText(response, 405, 'Method not allowed.\n', { Allow: allowed.join(', ') });
      return;
    }
    await handler({ request, response, origins });
  }

  // --- Target origin -------------------------------------------------------

  function sendPrivatePage(context) {
    // Only the private page itself sets the synthetic cookie, like a site that signs you in.
    sendTemplate(context, 'private.html', { 'Set-Cookie': demoCookie(state.protections) });
  }

  async function handleService({ request, response, origins }) {
    let result;
    try {
      const body = await readBody(request);
      result = handleServiceRequest({ contentType: request.headers['content-type'], body }, state.protections);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      result = serviceError(error.status, error.message, state.protections);
    }
    record({
      type: 'service',
      origin: knownOrigin(request.headers.origin, origins),
      destination: fetchDestination(request.headers['sec-fetch-dest']),
      requestContentType: knownRequestType(request.headers['content-type']),
      status: result.status,
      responseContentType: result.headers['Content-Type'],
      reflected: result.reflected,
      protections: { ...state.protections },
    });
    send(response, result.status, result.headers, result.body);
  }

  function sendState({ response, origins }) {
    sendJson(response, 200, publicState(origins));
  }

  async function updateProtections({ request, response, origins }) {
    const changes = await readSameOriginJson(request, origins);
    if (typeof changes !== 'object' || changes === null || Array.isArray(changes)) {
      throw new HttpError(400, 'Expected a JSON object.');
    }
    for (const [key, value] of Object.entries(changes)) {
      if (!Object.hasOwn(DEFAULT_PROTECTIONS, key)) throw new HttpError(400, `Unknown protection: ${key}.`);
      if (typeof value !== 'boolean') throw new HttpError(400, `Protection ${key} must be true or false.`);
    }
    Object.assign(state.protections, changes);
    // Re-issue the cookie so HttpOnly takes effect immediately, but never recreate a removed cookie.
    // Expiring it first matters: without it, WebKit kept returning the old value from
    // document.cookie after the cookie was upgraded to HttpOnly, even after a reload.
    const headers = hasDemoCookie(request) ? { 'Set-Cookie': [expiredDemoCookie(), demoCookie(state.protections)] } : {};
    sendJson(response, 200, publicState(origins), headers);
  }

  async function resetDemo({ request, response, origins }) {
    await readSameOriginJson(request, origins);
    state.protections = { ...DEFAULT_PROTECTIONS };
    state.events = [];
    // Expire only the demo's own cookie. localStorage is cleared by the page, which owns it.
    sendJson(response, 200, publicState(origins), { 'Set-Cookie': expiredDemoCookie() });
  }

  // --- Attacker origin -----------------------------------------------------

  // Receives what the injected script read. Only values that exactly match a synthetic
  // fixture are recorded or printed; anything else is discarded without being logged.
  async function collectReport({ request, response }) {
    let report;
    try {
      report = JSON.parse(await readBody(request));
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, 'Malformed JSON.');
    }
    if (typeof report !== 'object' || report === null || Array.isArray(report)) {
      throw new HttpError(400, 'Expected a JSON object.');
    }

    const findings = {};
    for (const [name, expected] of fixtureEntries()) {
      const received = Object.hasOwn(report, name) ? report[name] : null;
      findings[name] = received === expected ? 'captured'
        : received === null || received === '' ? 'not readable'
          : 'discarded';
    }
    record({ type: 'report', findings });

    const summary = Object.entries(findings).map(([name, finding]) => (finding === 'captured'
      ? `${name}=${fixtureValue(name)}`
      : `${name} (${finding})`));
    log(`[attacker server] the injected script sent synthetic data: ${summary.join(', ')}`);
    send(response, 204, {});
  }

  // --- Helpers that need the state or assets --------------------------------

  function record(event) {
    state.lastEventId += 1;
    state.events.push({ id: state.lastEventId, time: new Date().toISOString(), ...event });
    if (state.events.length > MAX_EVENTS) state.events.shift();
  }

  function publicState(origins) {
    return {
      origins,
      protections: state.protections,
      defaults: DEFAULT_PROTECTIONS,
      serviceHeaders: serviceHeaders(state.protections),
      // The cookie value is deliberately not exposed: an API that echoes an HttpOnly
      // cookie back to JavaScript would undo HttpOnly.
      setCookie: demoCookie(state.protections).replace(FIXTURES.cookie.value, '<synthetic value>'),
      fixtures: { cookieName: FIXTURES.cookie.name, storage: FIXTURES.storage },
      expectedRequest: EXPECTED_REQUEST,
      maxBodyBytes: MAX_BODY_BYTES,
      events: state.events,
    };
  }

  function sendTemplate({ response, origins }, name, headers = {}) {
    const html = assets[name]
      .replaceAll('{{TARGET_ORIGIN}}', origins.target)
      .replaceAll('{{SURVEY_ORIGIN}}', origins.survey);
    send(response, 200, { 'Content-Type': CONTENT_TYPES.html, ...headers }, html);
  }

  function staticFile(name, type) {
    return ({ response }) => send(response, 200, { 'Content-Type': CONTENT_TYPES[type] }, assets[name]);
  }

  return server;
}

// --- Stateless helpers -------------------------------------------------------

async function loadAssets(names) {
  const entries = await Promise.all(names.map(async (name) => [name, await readFile(join(HOSTED_DIR, name), 'utf8')]));
  return Object.fromEntries(entries);
}

// Reads the request body as UTF-8, rejecting anything larger than MAX_BODY_BYTES.
function readBody(request) {
  return new Promise((resolve, reject) => {
    if (Number(request.headers['content-length']) > MAX_BODY_BYTES) {
      reject(new HttpError(413, `Request body must not exceed ${MAX_BODY_BYTES} bytes.`));
      return;
    }
    const chunks = [];
    let size = 0;
    const onData = (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        // Stop buffering; Node discards the rest once the response has been sent.
        request.off('data', onData);
        reject(new HttpError(413, `Request body must not exceed ${MAX_BODY_BYTES} bytes.`));
        return;
      }
      chunks.push(chunk);
    };
    request.on('data', onData);
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
    request.on('close', () => {
      if (!request.complete) reject(new Error('The client disconnected before sending the whole body.'));
    });
  });
}

async function readSameOriginJson(request, origins) {
  if (request.headers.origin !== origins.target) {
    throw new HttpError(403, 'Requests must come from the private page.');
  }
  if (mediaType(request.headers['content-type']) !== 'application/json') {
    throw new HttpError(415, 'Content-Type must be application/json.');
  }
  const body = await readBody(request);
  try {
    return JSON.parse(body);
  } catch {
    throw new HttpError(400, 'Malformed JSON.');
  }
}

function send(response, status, headers, body = '') {
  const shouldClose = status === 413; // the unread remainder of the body is discarded
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    ...(shouldClose ? { Connection: 'close' } : {}),
    ...headers,
  });
  response.end(body);
}

function sendJson(response, status, data, headers = {}) {
  send(response, status, { 'Content-Type': CONTENT_TYPES.json, ...headers }, JSON.stringify(data));
}

function sendText(response, status, text, headers = {}) {
  send(response, status, { 'Content-Type': CONTENT_TYPES.text, ...headers }, text);
}

function demoCookie(protections) {
  const { name, value } = FIXTURES.cookie;
  return [`${name}=${value}`, 'Path=/', 'SameSite=Lax', ...(protections.httpOnlyCookie ? ['HttpOnly'] : [])].join('; ');
}

function expiredDemoCookie() {
  return `${FIXTURES.cookie.name}=; Path=/; Max-Age=0; SameSite=Lax`;
}

// Looks for the demo cookie by name only; other cookies in the header are ignored.
function hasDemoCookie(request) {
  return (request.headers.cookie ?? '').split(';').some((pair) => pair.trim().startsWith(`${FIXTURES.cookie.name}=`));
}

function fixtureEntries() {
  return [[FIXTURES.cookie.name, FIXTURES.cookie.value], ...Object.entries(FIXTURES.storage)];
}

function fixtureValue(name) {
  return Object.fromEntries(fixtureEntries())[name];
}

// Events only store values from small allowlists, never arbitrary request data.
function knownOrigin(origin, origins) {
  if (origin === undefined) return null;
  return origin === origins.target || origin === origins.survey ? origin : 'other';
}

function fetchDestination(destination) {
  return ['document', 'iframe', 'empty'].includes(destination) ? destination : null;
}

function knownRequestType(contentType) {
  const type = mediaType(contentType);
  const known = ['application/json', 'application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'];
  if (type === null) return null;
  return known.includes(type) ? type : 'other';
}
