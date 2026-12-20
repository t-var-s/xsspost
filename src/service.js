// The vulnerable web service from the article, plus the protections the demo can toggle.
//
// The original 2023 servers.js answered the private page's JSON request like this:
//
//   ok(response, response_body);//WARNING: service does not set content type header
//
// The comment was misleading: ok() was declared as ok(response, body, type='text/html'),
// so the default argument explicitly declared the reflected JSON as HTML. Browsers did
// exactly what they were told. With every protection off, this module reproduces that.

// The request the private page legitimately sends.
export const EXPECTED_REQUEST = Object.freeze({ identifier: 'S239-0HQP', action: 'toggleOption' });

const IDENTIFIER_PATTERN = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;
const ALLOWED_ACTIONS = ['toggleOption'];

// Headers the service sends on every response, given the current protections.
export function serviceHeaders(protections, { error = false } = {}) {
  const headers = {
    // Protection: Content-Type. Off reproduces the original default argument.
    // Error responses were already application/json in the original.
    'Content-Type': protections.jsonContentType || error
      ? 'application/json; charset=utf-8'
      : 'text/html; charset=utf-8',
  };
  // Protection: Content-Security-Policy. No script may run in a document created from this response.
  if (protections.contentSecurityPolicy) headers['Content-Security-Policy'] = "script-src 'none'";
  // Protection: X-Content-Type-Options. The browser must not guess a different type.
  if (protections.noSniff) headers['X-Content-Type-Options'] = 'nosniff';
  return headers;
}

// Handles POST / on the target origin. Pure function: the caller reads the body and sends the result.
export function handleServiceRequest({ contentType, body }, protections) {
  const parsed = protections.strictRequestValidation
    ? parseStrictly(contentType, body)
    : parseLeniently(body);

  if (parsed.error) return serviceError(parsed.status, parsed.error, protections);

  // The service reflects what it received. JSON.stringify produces valid JSON,
  // but it does not escape < or >: the output is only safe while it is treated as data.
  return {
    status: 200,
    headers: serviceHeaders(protections),
    body: JSON.stringify({ ...parsed.parameters, success: true }),
    reflected: true,
  };
}

export function serviceError(status, message, protections) {
  return {
    status,
    headers: serviceHeaders(protections, { error: true }),
    body: JSON.stringify({ success: false, error: message }),
    reflected: false,
  };
}

// Original behaviour: try JSON, otherwise fall back to urlencoded form fields.
// That fallback is what lets a plain HTML form on another site reach the service.
function parseLeniently(body) {
  let parameters;
  try {
    parameters = JSON.parse(body);
  } catch {
    parameters = Object.fromEntries(new URLSearchParams(body));
  }
  if (!isPlainObject(parameters)) return { status: 400, error: 'Expected a JSON object or form fields.' };
  if (!parameters.action) return { status: 400, error: 'Missing action.' };
  return { parameters };
}

// Protection: strict request validation. Only application/json bodies with exactly the
// expected fields and values are accepted, and only validated values are reflected.
function parseStrictly(contentType, body) {
  if (mediaType(contentType) !== 'application/json') {
    return { status: 415, error: 'Content-Type must be application/json.' };
  }
  let parameters;
  try {
    parameters = JSON.parse(body);
  } catch {
    return { status: 400, error: 'Malformed JSON.' };
  }
  if (!isPlainObject(parameters)) return { status: 400, error: 'Expected a JSON object.' };

  const unexpected = Object.keys(parameters).filter((key) => !Object.hasOwn(EXPECTED_REQUEST, key));
  if (unexpected.length > 0) return { status: 400, error: 'Unexpected fields are not allowed.' };

  const { identifier, action } = parameters;
  if (typeof identifier !== 'string' || !IDENTIFIER_PATTERN.test(identifier)) {
    return { status: 400, error: 'Invalid identifier.' };
  }
  if (!ALLOWED_ACTIONS.includes(action)) return { status: 400, error: 'Invalid action.' };
  return { parameters: { identifier, action } };
}

export function mediaType(contentType) {
  return contentType?.split(';')[0].trim().toLowerCase() || null;
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
