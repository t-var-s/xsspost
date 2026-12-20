// Starts the demo: node servers.js (or npm start).
// One loopback server answers for two origins, http://localhost:1337 and http://127.0.0.1:1337.

import { LISTEN_HOST, originsFor, readPort } from './src/config.js';
import { createDemoServer } from './src/server.js';

let port;
try {
  port = readPort();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

const server = await createDemoServer();

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use, perhaps by another copy of this demo.`);
    console.error(`Stop the other process or choose a different port, for example: XSSPOST_PORT=${port + 1} node servers.js`);
  } else if (error.code === 'EACCES') {
    console.error(`Permission denied while trying to listen on port ${port}. Choose a port above 1023 with XSSPOST_PORT.`);
  } else {
    console.error(`The server could not start: ${error.message}`);
  }
  process.exit(1);
});

server.listen(port, LISTEN_HOST, () => {
  const origins = originsFor(server.address().port);
  console.log(`
xsspost: reflected XSS in POST requests, an educational demo

  WARNING: this application is intentionally insecure. It listens only on
  ${LISTEN_HOST} and is meant for local use. Prefer a separate browser profile.

  1. Private page (the vulnerable site):  ${origins.target}/
  2. Survey (the attacker's site):        ${origins.survey}/

Start with the private page. Synthetic data reported by the injected
script will be printed below. Press Ctrl+C to stop.
`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
  });
}
