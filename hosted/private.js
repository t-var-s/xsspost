// Script for the private page on http://localhost:<port>/.
// It creates the synthetic local storage values, calls the web service like the original
// demo, and drives the interactive walkthrough. It only touches xsspost_ keys.

const $ = (id) => document.getElementById(id);

const PROTECTION_NAMES = {
  jsonContentType: 'Content-Type',
  contentSecurityPolicy: 'CSP',
  strictRequestValidation: 'strict validation',
  httpOnlyCookie: 'HttpOnly',
  noSniff: 'nosniff',
};

const STATUS_TEXT = {
  200: 'OK', 400: 'Bad Request', 403: 'Forbidden', 413: 'Content Too Large', 415: 'Unsupported Media Type',
};

// Fixed, harmless examples for the lab. The script example only marks its own frame.
// Attributes use single quotes and the script uses backticks, because JSON.stringify
// escapes double quotes in the reflected response.
const LAB_EXAMPLES = [
  {
    id: 'text',
    label: 'Plain text',
    description: 'No markup at all.',
    payload: 'Hello from the lab',
  },
  {
    id: 'markup',
    label: 'HTML markup',
    description: 'A highlighted sentence. If it appears highlighted, the browser parsed the response as HTML.',
    payload: '<mark data-xsspost-lab>This sentence was rendered as HTML.</mark>',
  },
  {
    id: 'script',
    label: 'Script (synthetic event)',
    description: 'An image whose error handler marks the frame and checks whether the demo cookie is readable. It sends nothing anywhere.',
    payload: "<img src='data:,' alt='' data-xsspost-lab onerror='const d = document.documentElement; d.dataset.xsspostScript = `ran`; d.dataset.xsspostCookie = document.cookie.split(`; `).some((c) => c.startsWith(`xsspost_token=`)) ? `readable` : `hidden`; document.body.prepend(`⚠ Script ran in ${location.origin}. `)'>",
  },
];

let state; // latest response from /api/state
let busy = false;

// --- Server API --------------------------------------------------------------

async function fetchState() {
  const response = await fetch('/api/state');
  if (!response.ok) throw new Error(`Could not load the demo state (${response.status}).`);
  state = await response.json();
  return state;
}

async function sendJson(method, path, data) {
  const response = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? `Request failed (${response.status}).`);
  state = result;
  return state;
}

const saveProtections = (protections) => sendJson('PUT', '/api/protections', protections);

// --- Step 1: private data ------------------------------------------------------

function readCookie(name) {
  // Looks up one cookie by name; other cookies on localhost are never collected.
  return document.cookie.split('; ').find((pair) => pair.startsWith(`${name}=`))?.slice(name.length + 1) ?? null;
}

function createSyntheticStorage() {
  try {
    for (const [key, value] of Object.entries(state.fixtures.storage)) localStorage.setItem(key, value);
  } catch {
    // Storage can be disabled; the page explains values as "not set" in that case.
  }
}

function readStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function renderPrivateData() {
  const value = readCookie(state.fixtures.cookieName);
  $('cookie-value').textContent = value !== null ? value
    : state.protections.httpOnlyCookie
      ? 'Hidden from JavaScript by HttpOnly. The browser still stores and sends it.'
      : 'Not set. Reload the page to recreate it.';
  $('cookie-header').textContent = `Set-Cookie: ${state.setCookie}`;

  const list = $('storage-values');
  list.replaceChildren();
  for (const key of Object.keys(state.fixtures.storage)) {
    const term = document.createElement('dt');
    const code = document.createElement('code');
    code.textContent = key;
    term.append(code);
    const detail = document.createElement('dd');
    detail.textContent = readStorage(key) ?? 'Not set. Reload the page to recreate it.';
    list.append(term, detail);
  }
}

// --- Step 2: the web service -----------------------------------------------------

const titleCase = (name) => name.replace(/(^|-)([a-z])/g, (_, dash, letter) => dash + letter.toUpperCase());

async function callService() {
  const body = JSON.stringify(state.expectedRequest);
  $('service-request').textContent = [
    'POST / HTTP/1.1',
    `Host: ${location.host}`,
    'Content-Type: application/json',
    'Accept: application/json',
    '',
    body,
  ].join('\n');

  const response = await fetch('/', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body,
  });
  const text = await response.text();
  const headers = [...response.headers].map(([name, value]) => `${titleCase(name)}: ${value}`);
  $('service-response').textContent = [
    `HTTP/1.1 ${response.status} ${STATUS_TEXT[response.status] ?? ''}`.trim(),
    ...headers,
    '',
    text,
  ].join('\n');
  // Like the original page: the response is used as data.
  console.log('Web service response parsed as JSON:', JSON.parse(text));
}

// --- Step 3: lab ----------------------------------------------------------------------

function renderLabExamples() {
  const fieldset = $('lab-examples');
  LAB_EXAMPLES.forEach((example, index) => {
    const row = document.createElement('div');
    row.className = 'choice';
    const input = Object.assign(document.createElement('input'), {
      type: 'radio', name: 'example', value: example.id, id: `example-${example.id}`, checked: index === 0,
    });
    input.setAttribute('aria-describedby', `example-${example.id}-description`);
    const label = document.createElement('label');
    label.htmlFor = input.id;
    label.innerHTML = '<strong></strong>';
    label.firstChild.textContent = example.label;
    const description = document.createElement('div');
    description.id = `example-${example.id}-description`;
    description.className = 'small muted';
    description.textContent = example.description;
    const code = document.createElement('code');
    code.textContent = example.payload;
    description.append(code);
    label.append(description);
    row.append(input, label);
    fieldset.append(row);
  });
}

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// Submits an example as a real form into the frame and observes how the browser handled it.
async function runLabExample(example) {
  const frame = $('lab-frame');
  const before = (await fetchState()).events.at(-1)?.id ?? 0;
  $('lab-payload').value = example.payload;
  const loaded = new Promise((resolve) => { frame.addEventListener('load', resolve, { once: true }); });
  $('lab-form').submit();
  await loaded;
  await wait(50); // let any error handler in the frame finish

  let doc = null;
  try {
    doc = frame.contentDocument;
  } catch {
    // Not expected: the frame is same-origin.
  }
  const root = doc?.documentElement;
  const event = (await fetchState()).events.findLast((item) => item.type === 'service' && item.id > before);
  return {
    example,
    status: event?.status ?? null,
    responseContentType: event?.responseContentType ?? 'unknown',
    reflected: event?.reflected ?? false,
    documentType: doc?.contentType ?? 'unknown',
    htmlParsed: Boolean(doc?.querySelector('[data-xsspost-lab]')),
    scriptRan: root?.dataset.xsspostScript === 'ran',
    cookie: root?.dataset.xsspostCookie ?? null,
  };
}

function summarize(result) {
  if (result.status === null) return { tone: 'neutral', text: '? No response recorded' };
  if (result.status >= 400) return { tone: 'good', text: `✓ Rejected by the server (${result.status}), nothing reflected` };
  if (result.scriptRan) {
    return result.cookie === 'readable'
      ? { tone: 'bad', text: '✗ Script ran and could read the cookie' }
      : { tone: 'bad', text: '✗ Script ran, cookie hidden by HttpOnly' };
  }
  if (result.htmlParsed) {
    return result.example.id === 'script'
      ? { tone: 'neutral', text: '◐ Markup injected, script blocked' }
      : { tone: 'bad', text: '✗ Rendered as HTML (HTML injection)' };
  }
  if (result.documentType.includes('html')) return { tone: 'neutral', text: '◐ Parsed as HTML, no markup to inject' };
  return { tone: 'good', text: '✓ Shown as data, not parsed as HTML' };
}

function outcome(text, tone) {
  const span = document.createElement('span');
  span.className = `outcome-${tone}`;
  span.textContent = text;
  return span;
}

function renderLabResult(result) {
  const summary = summarize(result);
  const yesNo = (value, badWhenTrue) => outcome(value ? '✗ Yes' : '✓ No', value === badWhenTrue ? 'bad' : 'good');
  const rows = [
    ['Outcome', outcome(summary.text, summary.tone)],
    ['Server answered', `${result.status ?? '?'} ${STATUS_TEXT[result.status] ?? ''}, ${result.responseContentType}`],
    ['Browser treated it as', result.documentType],
    ['Input reflected', result.reflected ? 'Yes' : 'No'],
  ];
  if (result.example.id !== 'text') rows.push(['Markup became elements', yesNo(result.htmlParsed, true)]);
  if (result.example.id === 'script') {
    rows.push(['Script ran', yesNo(result.scriptRan, true)]);
    if (result.scriptRan) rows.push(['Cookie readable by it', yesNo(result.cookie === 'readable', true)]);
  }
  const list = $('lab-results');
  list.replaceChildren(...rows.map(([name, value]) => {
    const item = document.createElement('li');
    const term = document.createElement('span');
    term.className = 'muted';
    term.textContent = name;
    item.append(term, value);
    return item;
  }));
}

// --- Step 3: what reached the attacker -------------------------------------------------

function protectionList(protections) {
  const enabled = Object.keys(PROTECTION_NAMES).filter((key) => protections[key]).map((key) => PROTECTION_NAMES[key]);
  return enabled.length ? enabled.join(', ') : 'none';
}

function describeEvent(event) {
  if (event.type === 'report') {
    const captured = Object.values(event.findings).includes('captured');
    const details = Object.entries(event.findings).map(([name, finding]) => `${name}: ${finding}`).join(' · ');
    return [outcome(captured ? '✗ Data stolen.' : '◐ Script ran, nothing readable.', captured ? 'bad' : 'neutral'),
      ` The attacker's server received a report from the injected script. ${details}.`];
  }
  const reflectedHtml = event.reflected && event.responseContentType.startsWith('text/html');
  return [outcome(reflectedHtml ? '✗ Reflected as HTML.' : '✓ Not reflected as HTML.', reflectedHtml ? 'bad' : 'good'),
    ` The survey was submitted to the web service, which answered ${event.status} ${STATUS_TEXT[event.status] ?? ''} with ${event.responseContentType}. Protections on: ${protectionList(event.protections)}.`];
}

function renderAttackLog() {
  const events = state.events
    .filter((event) => event.type === 'report' || (event.type === 'service' && event.origin === state.origins.survey))
    .reverse();
  const list = $('attack-log');
  if (events.length === 0) {
    list.innerHTML = '<li class="muted">Nothing yet. Submit the survey, then return to this tab.</li>';
    return;
  }
  list.replaceChildren(...events.map((event) => {
    const item = document.createElement('li');
    const time = document.createElement('time');
    time.dateTime = event.time;
    time.textContent = new Date(event.time).toLocaleTimeString();
    item.append(time, ...describeEvent(event));
    return item;
  }));
}

// --- Step 4: protections ------------------------------------------------------------------

function renderProtections() {
  for (const [key, enabled] of Object.entries(state.protections)) $(`p-${key}`).checked = enabled;
  $('effective-config').textContent = JSON.stringify(state.protections, null, 2);
  $('effective-headers').textContent = [
    ...Object.entries(state.serviceHeaders).map(([name, value]) => `${name}: ${value}`),
    '',
    'On the private page:',
    `Set-Cookie: ${state.setCookie}`,
  ].join('\n');
}

function renderAll() {
  renderPrivateData();
  renderAttackLog();
  renderProtections();
}

async function applyProtections(protections, message) {
  const status = $('protections-status');
  try {
    await saveProtections(protections);
    renderAll();
    await callService();
    status.textContent = `${message} Protections on: ${protectionList(state.protections)}.`;
  } catch (error) {
    status.textContent = `Could not save the protections: ${error.message}`;
    await fetchState().then(renderAll, () => {});
  }
}

async function runComparison() {
  const saved = { ...state.protections };
  const allOn = Object.fromEntries(Object.keys(saved).map((key) => [key, true]));
  const configs = [state.defaults, saved, allOn];
  const results = LAB_EXAMPLES.map(() => []);
  const status = $('compare-status');
  try {
    for (const [index, config] of configs.entries()) {
      status.textContent = `Running configuration ${index + 1} of ${configs.length}…`;
      await saveProtections(config);
      for (const [row, example] of LAB_EXAMPLES.entries()) results[row].push(await runLabExample(example));
    }
    status.textContent = 'Comparison complete. Your configuration has been restored.';
  } finally {
    await saveProtections(saved);
    renderAll();
  }
  $('compare-body').replaceChildren(...results.map((cells, row) => {
    const tr = document.createElement('tr');
    const th = document.createElement('th');
    th.scope = 'row';
    th.textContent = LAB_EXAMPLES[row].label;
    tr.append(th, ...cells.map((result) => {
      const td = document.createElement('td');
      const summary = summarize(result);
      td.append(outcome(summary.text, summary.tone));
      return td;
    }));
    return tr;
  }));
  $('compare-output').hidden = false;
}

async function resetDemo() {
  const status = $('reset-status');
  try {
    await sendJson('POST', '/api/reset', {});
    for (const key of Object.keys(state.fixtures.storage)) localStorage.removeItem(key);
    $('lab-frame').src = 'about:blank';
    $('lab-results').innerHTML = '<li><span class="muted">Nothing submitted yet.</span></li>';
    renderAll();
    status.textContent = `Removed the ${state.fixtures.cookieName} cookie, ${Object.keys(state.fixtures.storage).length} local storage keys and the server's event log. Protections are back to their defaults. Reload the page to recreate the synthetic data.`;
    $('reload-page').hidden = false;
  } catch (error) {
    status.textContent = `Reset failed: ${error.message}`;
  }
}

// --- Wiring ---------------------------------------------------------------------------------

// Runs one action at a time, so lab runs never overlap. Controls stay enabled (and keep
// keyboard focus); input arriving while busy is ignored and the checkboxes are re-synced.
function exclusive(action) {
  return async (event) => {
    if (event?.type === 'submit') event.preventDefault();
    if (busy) {
      renderProtections();
      return;
    }
    busy = true;
    document.documentElement.classList.add('busy');
    try {
      await action(event);
    } catch (error) {
      $('protections-status').textContent = `Something went wrong: ${error.message}`;
      console.error(error);
    } finally {
      document.documentElement.classList.remove('busy');
      busy = false;
    }
  };
}

function bindEvents() {
  $('resend-service').addEventListener('click', exclusive(callService));
  $('lab-form').addEventListener('submit', exclusive(async () => {
    const id = new FormData($('lab-form')).get('example');
    renderLabResult(await runLabExample(LAB_EXAMPLES.find((example) => example.id === id)));
    renderAll();
  }));
  $('protections-form').addEventListener('change', exclusive((event) => {
    const protections = Object.fromEntries(Object.keys(PROTECTION_NAMES).map((key) => [key, $(`p-${key}`).checked]));
    const label = event.target.labels?.[0]?.textContent ?? 'Protection';
    return applyProtections(protections, `${label} ${event.target.checked ? 'enabled' : 'disabled'}.`);
  }));
  $('preset-original').addEventListener('click', exclusive(() => applyProtections(state.defaults, 'Original behaviour restored.')));
  $('preset-all').addEventListener('click', exclusive(() => applyProtections(
    Object.fromEntries(Object.keys(PROTECTION_NAMES).map((key) => [key, true])),
    'All protections enabled.',
  )));
  $('run-compare').addEventListener('click', exclusive(runComparison));
  $('reset-demo').addEventListener('click', exclusive(resetDemo));
  $('reload-page').addEventListener('click', () => location.reload());
  $('refresh-log').addEventListener('click', exclusive(() => fetchState().then(renderAll)));
  // Coming back from the survey tab: show what happened.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !busy) fetchState().then(renderAll, () => {});
  });
}

async function init() {
  renderLabExamples();
  bindEvents();
  await fetchState();
  createSyntheticStorage();
  renderAll();
  await callService();
}

init().catch((error) => {
  $('protections-status').textContent = `The demo could not start: ${error.message}`;
  console.error(error);
});
