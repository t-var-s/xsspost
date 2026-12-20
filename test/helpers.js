// Shared helpers: each test file starts its own server on a free port.

import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
import { createDemoServer } from '../src/server.js';

export async function startServer() {
  const logs = [];
  const server = await createDemoServer({ log: (line) => logs.push(line), logError: (line) => logs.push(line) });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  const hosts = { target: `localhost:${port}`, survey: `127.0.0.1:${port}` };
  const origins = { target: `http://${hosts.target}`, survey: `http://${hosts.survey}` };

  // Sends one HTTP request to the loopback server with an explicit Host header.
  function request({ host = hosts.target, method = 'GET', path = '/', headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const req = httpRequest({
        host: '127.0.0.1', port, method, path, headers: { host, ...headers }, agent: false,
      }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) });
        });
      });
      req.on('error', reject);
      if (body !== undefined) req.write(body);
      req.end();
    });
  }

  // Writes raw bytes to the server and resolves with whatever comes back before the socket closes.
  function raw(data, { endAfterWrite = false, timeout = 2000 } = {}) {
    return new Promise((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => {
        socket.write(data);
        if (endAfterWrite) socket.end();
      });
      let received = '';
      socket.setTimeout(timeout, () => { socket.destroy(); resolve(received); });
      socket.on('data', (chunk) => { received += chunk; });
      socket.on('close', () => resolve(received));
      socket.on('error', reject);
    });
  }

  // Helpers for the target origin's JSON API.
  const api = {
    state: async () => (await request({ path: '/api/state' })).json(),
    protections: (changes, headers = {}) => request({
      method: 'PUT',
      path: '/api/protections',
      headers: { origin: origins.target, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(changes),
    }),
    reset: (headers = {}) => request({
      method: 'POST',
      path: '/api/reset',
      headers: { origin: origins.target, 'content-type': 'application/json', ...headers },
      body: '{}',
    }),
  };

  // The survey's urlencoded form submission, as a browser would send it.
  const surveyBody = new URLSearchParams({
    action: 'bogusActionToPassValidation',
    payload: "<img src='data:,' alt='' onerror='alert(1)'>",
    rating: 'rate10',
  }).toString();
  const submitSurvey = () => request({
    method: 'POST',
    headers: { origin: origins.survey, 'content-type': 'application/x-www-form-urlencoded' },
    body: surveyBody,
  });
  const legitimateRequest = () => request({
    method: 'POST',
    headers: { origin: origins.target, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ identifier: 'S239-0HQP', action: 'toggleOption' }),
  });

  const close = () => new Promise((resolve) => {
    server.closeAllConnections();
    server.close(resolve);
  });

  return { port, hosts, origins, logs, request, raw, api, submitSurvey, legitimateRequest, close };
}

export const ALL_ON = {
  jsonContentType: true,
  contentSecurityPolicy: true,
  strictRequestValidation: true,
  httpOnlyCookie: true,
  noSniff: true,
};
