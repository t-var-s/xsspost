// Central configuration: every host, port, limit and synthetic value used by the demo.

// The server only ever listens on the IPv4 loopback interface.
export const LISTEN_HOST = '127.0.0.1';
export const DEFAULT_PORT = 1337;

// Two hostnames that both reach the same loopback server. Browsers treat them
// as different origins (and different sites), which lets one process play both
// the vulnerable site and the attacker's site.
export const HOSTNAMES = Object.freeze({
  target: 'localhost', // the private page and its vulnerable web service
  survey: '127.0.0.1', // the attacker's survey and script
});

export function originsFor(port) {
  return {
    target: `http://${HOSTNAMES.target}:${port}`,
    survey: `http://${HOSTNAMES.survey}:${port}`,
  };
}

// Reads the port from XSSPOST_PORT, falling back to 1337.
export function readPort(env = process.env) {
  const value = env.XSSPOST_PORT;
  if (value === undefined || value === '') return DEFAULT_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError(`XSSPOST_PORT must be an integer between 0 and 65535, received "${value}".`);
  }
  return port;
}

// Request bodies larger than this are rejected with 413.
export const MAX_BODY_BYTES = 8 * 1024;

// How many recent events the server keeps in memory for the private page.
export const MAX_EVENTS = 30;

// Every cookie and storage key created by the demo starts with this prefix.
export const PREFIX = 'xsspost_';

// The only "private data" in the demo. These values are synthetic.
export const FIXTURES = Object.freeze({
  cookie: Object.freeze({ name: `${PREFIX}token`, value: '2h0r590rphds8hs30f0suy' }),
  storage: Object.freeze({
    [`${PREFIX}employee_name`]: 'Fizz Buzzer',
    [`${PREFIX}employee_number`]: '987654321',
  }),
});

// Protections start disabled to reproduce the original 2023 behaviour.
export const DEFAULT_PROTECTIONS = Object.freeze({
  jsonContentType: false,
  contentSecurityPolicy: false,
  strictRequestValidation: false,
  httpOnlyCookie: false,
  noSniff: false,
});
