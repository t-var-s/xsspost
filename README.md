# xsspost

An interactive, dependency-free demonstration of reflected cross-site scripting (XSS) through a JSON web service that only accepts POST requests, and of how individual mitigations change the outcome.

![Walkthrough: the survey submission runs script on the private page with all protections off, then the protections panel and comparison show what each mitigation stops](docs/walkthrough.gif)

It accompanies the article [Reflected XSS in JSON APIs (demo included)](https://blog.viewfromtheweb.com/reflected-xss-in-json-apis-demo-included-4f2fbbe1/). A "private page" calls its own web service with fetch, and the service reflects what it receives. A survey on another site submits an ordinary HTML form to that service, the browser interprets the reflected JSON as HTML, and script runs in the private page's origin, where it can read cookies and local storage. Five protections can then be switched on one at a time to see what each one actually prevents.

## Safety warning

This application is intentionally insecure and meant exclusively for local, educational use.

- The server listens only on 127.0.0.1. Do not expose it to a network or run it behind a proxy.
- All "private data" is synthetic. Every cookie and storage key it creates starts with xsspost_, scripts read those values by name only, and the attacker's server prints nothing but exact synthetic values.
- Cookies for localhost are shared by every app you run on localhost, whatever the port. Use a separate browser profile or a private window, so that cookies from other local projects are not even present while you experiment.

## Requirements

- Node.js 26 (the active LTS line) or newer. Nothing else: no dependencies, no build step.
- Any modern browser. 

## Start

```sh
node servers.js
```

npm start does the same. Then open http://localhost:1337/ in your browser.

To use another port:

```sh
XSSPOST_PORT=8080 node servers.js
```

Stop the server with Ctrl+C. Settings are kept in memory, so restarting restores the defaults.

## Two local origins

- http://localhost:1337 is the vulnerable site: the private page, its synthetic data and the web service at POST /.
- http://127.0.0.1:1337 is the attacker's site: the survey, the attacker's script at /js and a collector that receives what the script reads.

localhost and 127.0.0.1 are different hosts, so they share neither cookies nor local storage. Their same-origin policy boundary is exactly what the attack crosses: the attacker's page cannot read the private page's data, but a script that the private site's own response runs can.

## Tests

```sh
npm test
```

This runs the Node.js built-in test runner over test/*.test.js. Each test starts its own server on a free port, so tests are independent and do not need port 1337.

## Troubleshooting

- "Port 1337 is already in use": another copy of the demo, or another program, is listening. Stop it, or start with XSSPOST_PORT=1338 node servers.js.
- "Unsupported host": the server only answers to localhost and 127.0.0.1 with the configured port. Use exactly the URLs printed at startup, not ::1, a LAN address or a custom hostname.
- The survey does not reach the private page's data: check the protections panel, since settings persist in the server's memory until you change them, reset or restart. Also make sure you opened the private page at http://localhost:1337/ at least once so the synthetic data exists.
- Nothing is printed in the terminal: the injected script only reports when it runs, which requires Content-Type, CSP and strict validation to be off. Browser extensions that block scripts or third-party requests can also interfere; a clean profile avoids this.
- Values show as "Not set" after a reset: reload the private page to recreate the synthetic data.
- Safari does not move focus to buttons and checkboxes with Tab: enable "Press Tab to highlight each item" in Safari's settings, or use Option+Tab.
- Node.js reports a syntax or import error: check node --version; Node.js 26 or newer is required.


## Further reading

- OWASP, Cross Site Scripting Prevention Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html
- OWASP, REST Security Cheat Sheet (security headers and content types for APIs): https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html
- MDN, Cross-site scripting (XSS): https://developer.mozilla.org/en-US/docs/Web/Security/Attacks/XSS
- MDN, Content-Type: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Type
- MDN, CSP script-src: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src
- MDN, X-Content-Type-Options: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/X-Content-Type-Options
- MDN, Set-Cookie and HttpOnly: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie
- MDN, Same-origin policy: https://developer.mozilla.org/en-US/docs/Web/Security/Same-origin_policy
- MDN, Cross-Origin Resource Sharing: https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS
- RFC 6265, section 8.5, cookies do not provide isolation by port: https://www.rfc-editor.org/rfc/rfc6265#section-8.5
- WHATWG MIME Sniffing Standard: https://mimesniff.spec.whatwg.org/

## License

MIT, see LICENSE.
