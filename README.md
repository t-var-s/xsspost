# xsspost

An interactive, dependency-free demonstration of reflected cross-site scripting (XSS) through a JSON web service that only accepts POST requests, and of how individual mitigations change the outcome.

![Walkthrough: the survey submission runs script on the private page with all protections off, then the protections panel and comparison show what each mitigation stops](docs/walkthrough.gif)

It accompanies the article [Reflected XSS in JSON APIs (demo included)](https://world.hey.com/ricardo.tavares/xss-in-json-post-requests-demo-included-4f2fbbe1). A "private page" calls its own web service with fetch, and the service reflects what it receives. A survey on another site submits an ordinary HTML form to that service, the browser interprets the reflected JSON as HTML, and script runs in the private page's origin, where it can read cookies and local storage. Five protections can then be switched on one at a time to see what each one actually prevents.

## Safety warning

This application is intentionally insecure and meant exclusively for local, educational use.

- The server listens only on 127.0.0.1. Do not expose it to a network or run it behind a proxy.
- All "private data" is synthetic. Every cookie and storage key it creates starts with xsspost_, scripts read those values by name only, and the attacker's server prints nothing but exact synthetic values.
- Cookies for localhost are shared by every app you run on localhost, whatever the port. Use a separate browser profile or a private window, so that cookies from other local projects are not even present while you experiment.

## Requirements

- Node.js 26 (the active LTS line) or newer. Nothing else: no dependencies, no build step.
- A current browser. See Browser verification below for what was tested.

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

One loopback server answers for two origins, which browsers treat as unrelated sites:

- http://localhost:1337 is the vulnerable site: the private page, its synthetic data and the web service at POST /.
- http://127.0.0.1:1337 is the attacker's site: the survey, the attacker's script at /js and a collector that receives what the script reads.

localhost and 127.0.0.1 are different hosts, so they share neither cookies nor local storage. Their same-origin policy boundary is exactly what the attack crosses: the attacker's page cannot read the private page's data, but script that the private site's own response runs can.

## Walkthrough

The private page is organised in four steps.

1. Your private data. The server sets the cookie xsspost_token and the page stores xsspost_employee_name and xsspost_employee_number in local storage. The page explains their scope, lifetime and JavaScript access, and why cookies are shared across ports while local storage is not.
2. The web service. The page sends its legitimate JSON request and shows the request and the real response headers. With the defaults, the response is declared Content-Type: text/html even though its body is JSON. This explains why the page still works: response.json() ignores the header, while a browser loading the same response as a document relies on it.
3. The demonstration.
    - Lab: submit one of three fixed, harmless examples (plain text, HTML markup, and an image whose error handler only marks its own frame) to the service as an HTML form. A frame shows the response and a list explains how the browser interpreted it.
    - Survey: open the survey at http://127.0.0.1:1337/, choose a rating and submit. The tab navigates to http://localhost:1337/, flashes the reflected JSON, and is replaced by a "Thank you" page with an educational notice. The terminal prints the synthetic values the injected script sent.
    - What reached the attacker: back on the private page, the log lists the survey submission and the report.
4. The protections. Enable protections individually or with the presets, inspect the effective configuration and headers, run the comparison, and submit the survey again.

## Expected results

- All protections off (default): the markup example renders as HTML, the script example runs and can read the cookie, and the survey ends on the thank-you page. The terminal prints xsspost_token, xsspost_employee_name and xsspost_employee_number with their synthetic values.
- Content-Type application/json only: the response is shown as data (raw text with a "Pretty-print" option in Chromium, a JSON viewer in Firefox), no script runs and the survey stops at the JSON.
- CSP script-src 'none' only: the markup still renders as HTML, but the script is blocked and the browser console reports a CSP violation. The survey stops at the flash of JSON.
- Strict request validation only: the survey and the lab receive 415 Unsupported Media Type as JSON. The legitimate request from step 2 still works.
- HttpOnly only: script still runs and the thank-you page still appears, but xsspost_token is not readable. Local storage is still stolen.
- nosniff only: no difference from the original behaviour.

## Mitigations

Each protection is explained in detail on the private page: what it does, what it prevents, what it does not prevent, whether it fixes the vulnerability or limits its consequences, and how it interacts with the others.

- Correct response Content-Type. The original ok() function was declared as ok(response, body, type='text/html'), so the service declared its JSON as HTML through a default argument, despite the WARNING comment claiming it set no content type. application/json fixes the underlying bug here. It changes how the browser interprets the response; it does not HTML-encode the body.
- Content-Security-Policy: script-src 'none'. Stops script in any document created from the response, including inline event handlers. It limits the consequences but does not prevent HTML injection.
- Strict request validation. Requires an application/json request with exactly the expected fields and values. HTML forms cannot send application/json, and a cross-origin fetch with it needs a CORS preflight the server never approves, so the survey can no longer reach the service. Request content types (what the client sent) and response content types (how the browser should interpret the reply) are different concerns.
- HttpOnly cookie. Hides the cookie from JavaScript. It protects that cookie's confidentiality but does not prevent XSS: script still runs, reads local storage and can send requests that carry the cookie.
- X-Content-Type-Options: nosniff. Stops browsers from guessing a different type than the declared one. It complements correct MIME types and is not a universal solution: it never turns a declared text/html into data.

In src/service.js, each mitigation is marked with a "Protection:" comment.

## Reset

The Reset demonstration button at the end of the private page removes only what the demo created: the xsspost_token cookie, the two xsspost_ local storage keys and the server's event log. It also restores the default protections. Reload the page to recreate the synthetic data. The "Original behaviour (defaults)" preset restores the default protections without removing any data. Restarting the server also restores the defaults.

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

## Browser verification

The complete walkthrough was verified with Playwright in fresh, isolated browser contexts: the lab examples and the survey under the original configuration and each single protection, the comparison, reset (with an unrelated cookie and storage key left untouched), keyboard access, desktop and mobile widths, dark mode, console errors and network requests.

- Chromium 160.0.8195.19: all checks pass.
- WebKit 27.2 (Playwright build, not Safari itself): all checks pass. When the server upgraded an existing cookie to HttpOnly, WebKit kept returning the old value from document.cookie, even after a reload, so the server now expires the cookie before re-issuing it. WebKit on macOS only moves focus to buttons and checkboxes with Option+Tab by default.
- Firefox: not verified. The locally installed Playwright Firefox build could not start, so Firefox behaviour (such as its JSON viewer) is described from documentation.

The only console errors are expected ones: CSP violation reports when the CSP protection blocks the injected handler, and "Failed to load resource" for intentional 415 responses.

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
