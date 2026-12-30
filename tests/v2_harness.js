"use strict";
// Loads a v2 bookmarklet inside a Node VM with minimal browser mocks and
// returns the internal API exposed through globalThis.__X2_TEST_HOOK__.
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ORIGIN = "https://taco.paloaltonetworks.com:3009";

function jsonResponse(body, status = 200) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "ERR",
    headers: { get: () => "application/json" },
    text: async () => text,
    json: async () => JSON.parse(text)
  };
}

// routes: array of [predicate(url, init) | RegExp, handler(url, init) -> body | Response]
function loadApp(file, { routes = [] } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: String(init.method || "GET").toUpperCase(), body: init.body == null ? null : String(init.body), headers: init.headers || {} });
    for (const [match, handler] of routes) {
      const hit = match instanceof RegExp ? match.test(u) : match(u, init);
      if (!hit) continue;
      const out = await handler(u, init);
      return out && typeof out.text === "function" ? out : jsonResponse(out);
    }
    return jsonResponse({ error: `no mock route for ${u}` }, 404);
  };
  let api = null;
  const document = {
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
    createElement: () => ({ style: {}, dataset: {}, setAttribute() {}, appendChild() {}, remove() {} }),
    addEventListener() {},
    removeEventListener() {},
    cookie: "",
    head: { appendChild() {} },
    body: { appendChild() {} }
  };
  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    AbortController, URL, URLSearchParams, TextEncoder, TextDecoder, Blob, DOMException,
    fetch, document,
    location: { origin: ORIGIN, pathname: "/taco/pilot/", href: `${ORIGIN}/taco/pilot/`, protocol: "https:", host: "taco.paloaltonetworks.com:3009", hostname: "taco.paloaltonetworks.com", port: "3009" },
    navigator: {},
    alert: msg => { throw new Error(`unexpected alert: ${msg}`); },
    confirm: () => true,
    __X2_TEST_NO_UI__: true,
    __X2_TEST_HOOK__: (id, exposed) => { api = { id, ...exposed }; }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const source = fs.readFileSync(path.resolve(__dirname, "..", file), "utf8");
  vm.runInContext(source, sandbox, { filename: file });
  if (!api) throw new Error(`${file} did not call __X2_TEST_HOOK__`);
  return { api, calls, sandbox };
}

function makeRunner(title) {
  let passed = 0, failed = 0;
  const queue = [];
  const test = (name, fn) => queue.push([name, fn]);
  const run = async () => {
    console.log(`# ${title}`);
    for (const [name, fn] of queue) {
      try { await fn(); passed++; console.log(`PASS ${name}`); }
      catch (err) { failed++; console.log(`FAIL ${name}\n     ${err && err.stack ? err.stack.split("\n").slice(0, 3).join("\n     ") : err}`); }
    }
    console.log(`${passed}/${passed + failed} passed`);
    if (failed) process.exitCode = 1;
  };
  return { test, run };
}

module.exports = { loadApp, jsonResponse, makeRunner, ORIGIN };
