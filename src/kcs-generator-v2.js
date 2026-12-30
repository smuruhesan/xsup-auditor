/*!
 * KCS Generator v2 — KCS only (draft, two-pass quality review, clean copy, KCS HTML).
 * Standalone plain-JS bookmarklet for TACopilot vNext
 * (https://taco.paloaltonetworks.com:3009/taco/…). No imports, no build step.
 * Independent of the Auditor: it scans Case Chat history on every investigation
 * (both engines) for a validated Audit decision and otherwise falls back to the
 * native TACO analysis, case evidence and verified URLs.
 * Shares an identical TACopilot vNext adapter + batch UI shell with
 * xsup-auditor-v2.js (sync: node tools/sync-shared-blocks.js).
 */
(() => {
  "use strict";

  // Per-file identity (unique per bookmarklet so both can run in one tab).
  const APP_ID = "kcs-generator-v2";
  const APP_NS = "__kcsGeneratorV2";
  const APP_TITLE = "KCS Generator v2";
  const APP_KIND = "kcs";
  const APP_VERSION = "2.2.5";

  if (window[APP_NS] && typeof window[APP_NS].show === "function") {
    window[APP_NS].show();
    return;
  }

  // === SHARED TACOPILOT vNEXT ADAPTER START ===
  // This block is byte-identical in xsup-auditor-v2.js and kcs-generator-v2.js.
  // Edit it in src/xsup-auditor-v2.js, then run `node tools/sync-shared-blocks.js`
  // to copy it into src/kcs-generator-v2.js. Tests fail when the copies drift.
  // It depends only on the per-file identity constants declared above it
  // (APP_ID, APP_NS, APP_TITLE, APP_KIND, APP_VERSION).

  const ADAPTER_VERSION = "vnext-2.2.2";
  const TACOPILOT_ORIGIN = "https://taco.paloaltonetworks.com:3009";
  const TACO_PATH_ROOT = "/taco";
  const PILOT_ROOT = `${TACO_PATH_ROOT}/pilot`;
  const TACO_ENGINES = Object.freeze(["fujin", "volundr"]);
  const POLL_MS = 5000;
  const TACO_INVESTIGATION_RECHECK_MS = 30 * 1000;
  const TACO_MUTATION_GRACE_MS = 30 * 1000;
  const TACO_STALL_NOTICE_MS = 15 * 60 * 1000;
  const TACO_MAX_WAIT_MS = 120 * 60 * 1000;
  const TACO_NEW_INVESTIGATION_WAIT_MS = 90 * 1000;
  const CHAT_TIMEOUT_MS = 15 * 60 * 1000;
  const NETWORK_FETCH_TIMEOUT_MS = 20000;
  const QUICK_GET_TIMEOUT_MS = 12000;
  const CASECHAT_POLL_TIMEOUT_MS = 10000;
  const REUSE_META_PREFIX = "[XSUP-AUDITOR-META]";
  const KNOWLEDGE_FINAL_DELIMITER = "--- FINAL ARTIFACT ---";
  const AUDIT_REUSE_SCHEMA = "audit-v2-2-1";
  const KCS_REUSE_SCHEMA = "kcs-v2-2-1";
  const KCS_DRAFT_REUSE_SCHEMA = "kcs-draft-v2-2-1";
  const JIRA_BROWSE = "https://jira-dc.paloaltonetworks.com/browse/";
  const SFDC_LIGHTNING = "https://paloaltonetworks.lightning.force.com";

  function isSupportedTacoLocation(loc = location) {
    const pathname = String(loc?.pathname || "");
    return loc?.origin === TACOPILOT_ORIGIN &&
      (pathname === TACO_PATH_ROOT || pathname.startsWith(`${TACO_PATH_ROOT}/`));
  }
  if (!isSupportedTacoLocation(location)) {
    alert(`${APP_TITLE}: open an authenticated TACO page under ${TACOPILOT_ORIGIN}${TACO_PATH_ROOT}/ first, then run this tool.`);
    return;
  }

  // ---------------------------------------------------------------------------
  // Runtime / cancellation
  // ---------------------------------------------------------------------------
  const RUNTIME = {
    controller: new AbortController(),
    epoch: 1,
    postGate: Promise.resolve(),
    lastPostAt: 0,
    postStaggerMs: 600,
    postMaxRetries: 4,
    // Fixed limit, independent of selected read/preflight worker count.
    generationLimit: 2,
    generationActive: 0
  };

  function makeAbortError(message = "Stopped by user.") {
    return new DOMException(message, "AbortError");
  }
  function isAbortError(err) {
    return err?.name === "AbortError";
  }
  function assertRunning() {
    if (RUNTIME.controller.signal.aborted) throw makeAbortError();
  }
  function abortRuntime() {
    try { RUNTIME.controller.abort(makeAbortError()); } catch (_) { RUNTIME.controller.abort(); }
  }
  function resetRuntimeIfStopped() {
    if (RUNTIME.controller.signal.aborted) {
      RUNTIME.controller = new AbortController();
      RUNTIME.epoch++;
      RUNTIME.generationActive = 0;
      RUNTIME.postGate = Promise.resolve();
    }
  }
  function sleep(ms) {
    return new Promise((resolve, reject) => {
      const signal = RUNTIME.controller.signal;
      if (signal.aborted) { reject(makeAbortError()); return; }
      const onAbort = () => { clearTimeout(timer); reject(makeAbortError()); };
      const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, Math.max(0, ms));
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }
  function configureConcurrency(workers) {
    const all = workers === "all" || !Number.isFinite(Number(workers));
    const n = all ? Infinity : Math.max(1, Number(workers));
    RUNTIME.generationLimit = 2;
    // Reads are fully concurrent. Mutating POST /followup calls are serialized
    // through a stagger gate; larger batches get a wider gap to avoid 429/500.
    RUNTIME.postStaggerMs = all ? 1500 : n >= 10 ? 1000 : n >= 5 ? 800 : 600;
    return n;
  }

  // ---------------------------------------------------------------------------
  // Text helpers
  // ---------------------------------------------------------------------------
  function cleanText(s) {
    return String(s ?? "")
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  function oneLine(s) {
    return cleanText(s).replace(/\s+/g, " ").trim();
  }
  function clip(value, max = 1200) {
    const text = cleanText(value);
    return text.length > max ? `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…` : text;
  }
  function escapeRegExp(s) {
    return String(s ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }
  function decodeHtmlEntities(s) {
    return String(s ?? "")
      .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&");
  }
  function htmlToText(html) {
    return oneLine(decodeHtmlEntities(String(html ?? "")
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")));
  }
  function safeUrl(url) {
    try {
      const raw = String(url ?? "").trim().replace(/^[<`]+/, "").replace(/[>`]+$/, "");
      if (!raw) return null;
      const base = typeof location !== "undefined" ? location.href : TACOPILOT_ORIGIN;
      const u = new URL(raw, base);
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      return u.href;
    } catch (_) {
      return null;
    }
  }
  function sanitizeGeneratedText(text) {
    return String(text || "")
      .replace(/<verification-warning\b[^>]*>[\s\S]*?<\/verification-warning>/gi, "")
      .replace(/<q\b[^>]*>[\s\S]*?<\/q>/gi, "")
      .replace(/<\/?ref\b[^>]*>/gi, "")
      .replace(/<\/?q\b[^>]*>/gi, "")
      .replace(/<\/?verification-warning\b[^>]*>/gi, "")
      .replace(/\[(?:inference|from case data|derived analysis)\]/gi, "")
      .replace(/\(\s*(?:[,;:]\s*)*\)/g, "")
      .replace(/[ \t]+([,.;:])(?=\s|$)/g, "$1")
      .replace(/,\s*,+/g, ", ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  function hasUnbalancedMarkdownFence(text) {
    let count = 0;
    for (const line of String(text || "").split(/\r?\n/)) {
      if (!line.includes("```")) continue;
      const tokens = line.match(/```/g) || [];
      if (tokens.length !== 1 || !/^```(?:[A-Za-z0-9_+.-]+)?\s*$/.test(line.trim())) return true;
      count++;
    }
    return count % 2 !== 0;
  }
  function extractField(text, label) {
    const re = new RegExp(`\\*\\*${escapeRegExp(label)}:\\*\\*[ \\t]*([^\\n]*)`, "i");
    const m = String(text || "").match(re);
    return m ? cleanText(m[1]) : "";
  }
  function extractFieldBlock(text, label) {
    const re = new RegExp(
      `\\*\\*${escapeRegExp(label)}:\\*\\*\\s*([\\s\\S]*?)(?=\\n\\s*\\*\\*[^\\n]+?:\\*\\*|\\n\\s*#{1,6}\\s|$)`,
      "i"
    );
    const m = String(text || "").match(re);
    return m ? cleanText(m[1]) : "";
  }
  function normalizeDecision(s) {
    return oneLine(s).toUpperCase();
  }
  function leadingDecision(value, allowed) {
    const v = normalizeDecision(value).replace(/^\[|\]$/g, "");
    const sorted = [...allowed].sort((a, b) => b.length - a.length);
    return sorted.find(a => v === a || v.startsWith(`${a} `) || v.startsWith(`${a}—`) || v.startsWith(`${a} —`) || v.startsWith(`${a}-`) || v.startsWith(`${a}:`) || v.startsWith(`${a}.`)) || "";
  }
  function sanitizeHumanFacingInternalMechanics(value) {
    let text = String(value || "");
    text = text.replace(/\bgoverned by (?:backend )?feature flags?\b/gi, "governed by supported tenant entitlement and platform configuration");
    text = text.replace(/\bbackend feature flags?\b/gi, "internal entitlement/configuration controls");
    text = text.replace(/`(?:expose_[a-z0-9_]+|[a-z][a-z0-9_]+(?:_flag|_toggle|_enabled|_metadata))`/g, "internal configuration");
    text = text.replace(/\bbackend tenant metadata\s*(?:\([^)]*\))?/gi, "internal tenant configuration");
    text = text.replace(/\bproduction (?:database|db|firestore)(?:\s+metadata)?\b/gi, "internal platform data");
    text = text.replace(/\b(?:pod|container|namespace|microservice|internal service|internal proxy|internal listener)\s+`[^`]+`/gi, "internal service component");
    return text.replace(/[ \t]{2,}/g, " ").trim();
  }
  function stableHashText(value) {
    const s = String(value ?? "");
    let h1 = 0xdeadbeef ^ s.length;
    let h2 = 0x41c6ce57 ^ s.length;
    for (let i = 0; i < s.length; i++) {
      const ch = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
  }
  function parseTimestampCandidate(value) {
    if (value == null) return null;
    if (typeof value === "number" && Number.isFinite(value)) {
      if (value > 1e12) return value;
      if (value > 1e9) return value * 1000;
      return null;
    }
    const s = String(value).trim();
    if (!s) return null;
    if (/^\d{10,13}$/.test(s)) {
      const n = Number(s);
      return s.length >= 13 ? n : n * 1000;
    }
    if (!/20\d{2}/.test(s)) return null;
    // Bare server timestamps without an offset are UTC. Never let the local
    // browser timezone skew TACO-vs-comment freshness comparisons.
    const bare = s.match(/^(20\d{2}-\d{2}-\d{2})[T ]([0-2]?\d):([0-5]\d)(?::([0-5]\d)(\.\d+)?)?$/);
    if (bare) {
      const n = Date.parse(`${bare[1]}T${bare[2].padStart(2, "0")}:${bare[3]}:${bare[4] || "00"}${bare[5] || ""}Z`);
      return Number.isFinite(n) ? n : null;
    }
    const direct = Date.parse(s);
    if (Number.isFinite(direct)) return direct;
    const m = s.match(/(20\d{2})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (m) {
      const n = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0));
      return Number.isFinite(n) ? n : null;
    }
    return null;
  }
  function timestampFromObject(...objects) {
    const keys = ["completed_at", "completedAt", "finished_at", "finishedAt", "updated_at", "updatedAt",
      "generated_at", "generatedAt", "report_generated_at", "created_at", "createdAt"];
    let best = null;
    for (const obj of objects) {
      if (!obj || typeof obj !== "object") continue;
      for (const key of keys) {
        const ts = parseTimestampCandidate(obj[key]);
        if (ts && (!best || ts > best)) best = ts;
      }
    }
    return best;
  }
  function formatTimestamp(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return "Unknown";
    try { return new Date(n).toLocaleString(); } catch (_) { return "Unknown"; }
  }
  function formatElapsed(ms) {
    const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}:${String(s).padStart(2, "0")}`;
  }
  function fileStamp(date = new Date()) {
    const p = n => String(n).padStart(2, "0");
    return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}`;
  }
  function safeFileName(value) {
    return String(value || "artifact").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 120) || "artifact";
  }

  // ---------------------------------------------------------------------------
  // Transport: same-origin fetch, CSRF, native HTMX GET fallback
  // ---------------------------------------------------------------------------
  function csrfToken() {
    try {
      const meta = document.querySelector('meta[name="csrf-token"],meta[name="csrf_token"],meta[name="_csrf"]');
      const fromMeta = meta?.getAttribute("content");
      if (fromMeta) return fromMeta;
      if (typeof window.csrfToken === "string" && window.csrfToken) return window.csrfToken;
      if (typeof window.getCsrfToken === "function") {
        const t = window.getCsrfToken();
        if (t) return String(t);
      }
      const m = String(document.cookie || "").match(/(?:^|;\s*)(?:csrftoken|csrf_token|XSRF-TOKEN)=([^;]+)/i);
      return m ? decodeURIComponent(m[1]) : "";
    } catch (_) {
      return "";
    }
  }
  function httpError(method, url, status, body) {
    const err = new Error(`${method} ${url} -> HTTP ${status}: ${String(body || "").slice(0, 300)}`);
    err.status = status;
    err.body = String(body || "");
    return err;
  }
  function transientGetStatus(status) {
    return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
  }
  function transientNetworkError(err) {
    const msg = String(err?.message || err || "");
    return err?.name === "TimeoutError" || err instanceof TypeError ||
      /Failed to fetch|NetworkError|Load failed|network request failed|timed out|ECONNRESET|connection/i.test(msg);
  }
  function makeBufferedResponse({ status = 200, statusText = "OK", body = "", contentType = "", url = "" } = {}) {
    const textBody = String(body ?? "");
    return {
      ok: status >= 200 && status < 300,
      status, statusText, url,
      headers: { get(name) { return String(name || "").toLowerCase() === "content-type" ? contentType : null; } },
      async text() { return textBody; },
      async json() { return JSON.parse(textBody); },
      clone() { return makeBufferedResponse({ status, statusText, body: textBody, contentType, url }); }
    };
  }
  async function fetchWithTimeout(url, init = {}, timeoutMs = NETWORK_FETCH_TIMEOUT_MS) {
    assertRunning();
    const local = new AbortController();
    const parent = RUNTIME.controller.signal;
    const onAbort = () => local.abort(makeAbortError());
    if (parent.aborted) onAbort(); else parent.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => local.abort(new DOMException(`Request timed out after ${timeoutMs} ms`, "TimeoutError")), timeoutMs);
    try {
      return await fetch(url, { ...init, signal: local.signal });
    } catch (err) {
      if (parent.aborted) throw makeAbortError();
      throw err;
    } finally {
      clearTimeout(timer);
      parent.removeEventListener("abort", onAbort);
    }
  }
  async function requestGetViaHtmx(url, timeoutMs = 20000) {
    if (!window.htmx || typeof window.htmx.ajax !== "function") {
      throw new Error("TACopilot native HTMX transport is unavailable.");
    }
    assertRunning();
    const requested = new URL(url, location.href);
    const target = document.createElement("div");
    target.style.cssText = "display:none!important";
    target.setAttribute("aria-hidden", "true");
    target.dataset.x2Transport = APP_ID;
    document.body.appendChild(target);
    let settled = false;
    let timer = null;
    let resolveRaw, rejectRaw;
    const raw = new Promise((resolve, reject) => { resolveRaw = resolve; rejectRaw = reject; });
    const matches = evt => {
      const xhr = evt?.detail?.xhr;
      if (!xhr) return false;
      try {
        const u = new URL(xhr.responseURL || evt?.detail?.pathInfo?.requestPath || requested.href, location.href);
        return u.origin === requested.origin && u.pathname === requested.pathname && u.search === requested.search;
      } catch (_) { return false; }
    };
    const cleanup = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      document.removeEventListener("htmx:afterRequest", onAfter, true);
      document.removeEventListener("htmx:responseError", onError, true);
      document.removeEventListener("htmx:sendError", onError, true);
      RUNTIME.controller.signal.removeEventListener("abort", onStop);
      target.remove();
    };
    const onAfter = evt => {
      if (!matches(evt)) return;
      const xhr = evt.detail.xhr;
      const res = makeBufferedResponse({
        status: Number(xhr.status || 0), statusText: xhr.statusText || "", body: xhr.responseText || "",
        contentType: xhr.getResponseHeader?.("content-type") || "", url: xhr.responseURL || requested.href
      });
      cleanup();
      if (res.ok) resolveRaw(res); else rejectRaw(httpError("GET", url, res.status, xhr.responseText));
    };
    const onError = evt => {
      if (!matches(evt)) return;
      const xhr = evt.detail?.xhr;
      cleanup();
      rejectRaw(xhr ? httpError("GET", url, xhr.status || 0, xhr.responseText || xhr.statusText) : new Error(`GET ${url} -> HTMX request failed`));
    };
    const onStop = () => { cleanup(); rejectRaw(makeAbortError()); };
    document.addEventListener("htmx:afterRequest", onAfter, true);
    document.addEventListener("htmx:responseError", onError, true);
    document.addEventListener("htmx:sendError", onError, true);
    RUNTIME.controller.signal.addEventListener("abort", onStop, { once: true });
    timer = setTimeout(() => { cleanup(); rejectRaw(new Error(`GET ${url} -> TACopilot native transport timed out.`)); }, timeoutMs);
    try {
      void window.htmx.ajax("GET", url, { target, swap: "none" });
    } catch (err) {
      cleanup();
      throw err;
    }
    return raw;
  }
  async function request(url, options = {}) {
    assertRunning();
    const method = String(options.method || "GET").toUpperCase();
    const headers = { Accept: "application/json, text/html, */*", ...(options.headers || {}) };
    if (options.body != null) headers["Content-Type"] = headers["Content-Type"] || "application/json";
    if (method !== "GET") {
      const token = csrfToken();
      if (token) { headers["X-CSRFToken"] = token; headers["X-CSRF-Token"] = token; }
      // Mutations are submitted once here. Callers own retry/recovery so an
      // accepted-but-interrupted request is never blindly duplicated.
      const r = await fetch(url, { credentials: "same-origin", ...options, method, headers, signal: RUNTIME.controller.signal });
      if (!r.ok) {
        const txt = await r.text().catch(() => "");
        throw httpError(method, url, r.status, txt);
      }
      return r;
    }
    let lastError = null;
    for (let attempt = 1; attempt <= 5; attempt++) {
      assertRunning();
      try {
        const r = await fetchWithTimeout(url, { credentials: "same-origin", ...options, method: "GET", headers });
        if (r.ok) return r;
        const txt = await r.text().catch(() => "");
        lastError = httpError("GET", url, r.status, txt);
        if (!transientGetStatus(r.status)) throw lastError;
      } catch (err) {
        if (isAbortError(err)) throw err;
        lastError = err;
        if (err?.status && !transientGetStatus(err.status)) throw err;
        if (!err?.status && !transientNetworkError(err)) throw err;
      }
      try {
        return await requestGetViaHtmx(url);
      } catch (nativeErr) {
        if (isAbortError(nativeErr)) throw nativeErr;
        lastError = nativeErr;
      }
      if (attempt < 5) await sleep(Math.min(5000, 750 * (2 ** (attempt - 1))));
    }
    throw lastError || new Error(`GET ${url} failed.`);
  }
  async function requestQuickGet(url, timeoutMs = QUICK_GET_TIMEOUT_MS) {
    assertRunning();
    try {
      const r = await fetchWithTimeout(url, { credentials: "same-origin", method: "GET", headers: { Accept: "application/json, text/html, */*" } }, timeoutMs);
      if (r.ok) return r;
      const txt = await r.text().catch(() => "");
      throw httpError("GET", url, r.status, txt);
    } catch (err) {
      if (isAbortError(err)) throw err;
      if (err?.status && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429) throw err;
      return await requestGetViaHtmx(url, Math.min(timeoutMs, 12000));
    }
  }
  async function readJson(response, label = "TACopilot") {
    const txt = await response.text();
    let j;
    try { j = JSON.parse(txt); } catch (_) {
      throw new Error(`${label}: TACopilot returned a non-JSON response (${oneLine(txt).slice(0, 140)})`);
    }
    if (j?.success === false || (j?.error && j?.data == null)) {
      throw new Error(`${label}: ${typeof j.error === "string" ? j.error : JSON.stringify(j.error || "request rejected")}`);
    }
    return j;
  }
  async function readJsonLenient(response) {
    const txt = await response.text().catch(() => "");
    try { return JSON.parse(txt); } catch (_) { return {}; }
  }

  // ---------------------------------------------------------------------------
  // Engine-aware TACopilot vNext API
  // ---------------------------------------------------------------------------
  function normalizeEngine(value) {
    return String(value ?? "").trim().toLowerCase();
  }
  function engineLabel(engine) {
    const e = normalizeEngine(engine);
    return e ? e.charAt(0).toUpperCase() + e.slice(1) : "Engine ?";
  }
  function pilotUrl(path, params = {}) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) {
      if (v !== undefined && v !== null && String(v) !== "") qs.set(k, String(v));
    }
    const s = qs.toString();
    return `${PILOT_ROOT}${path}${s ? `?${s}` : ""}`;
  }
  function normalizeCaseNumber(value) {
    const s = String(value ?? "").trim();
    return /^\d{1,8}$/.test(s) ? s.padStart(8, "0") : s;
  }
  function caseIdOf(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    let v = data.case_id ?? data.caseId ?? data.case_number ?? null;
    // /case-files/<SFDC> reports the case as `case`.
    if (v == null && (typeof data.case === "string" || typeof data.case === "number") && /^\d{6,8}$/.test(String(data.case).trim())) v = data.case;
    return v == null || String(v).trim() === "" ? null : v;
  }
  // TACopilot expects a numeric investigation_id in POST JSON bodies.
  function jsonInvestigationId(id) {
    return /^\d+$/.test(String(id)) ? Number(id) : id;
  }
  // HARD GUARD. Investigation IDs overlap across engines (fujin #7825 and
  // volundr #7825 can belong to different cases). Every /report and /followup
  // payload must belong to the case we asked for, or it is rejected.
  function assertCaseId(data, caseNumber, label, { required = false } = {}) {
    const got = caseIdOf(data);
    if (got == null) {
      if (!required) return true;
      const err = new Error(`${label}: response did not include case_id; refusing to use it for SFDC ${caseNumber}.`);
      err.code = "CASE_ID_MISSING";
      throw err;
    }
    if (String(normalizeCaseNumber(got)) !== String(normalizeCaseNumber(caseNumber))) {
      const err = new Error(`${label}: case_id mismatch (received ${got}, expected ${caseNumber}). Refusing cross-case data — check the engine parameter.`);
      err.code = "CASE_ID_MISMATCH";
      throw err;
    }
    return true;
  }
  function isCaseGuardError(err) {
    return err?.code === "CASE_ID_MISMATCH" || err?.code === "CASE_ID_MISSING" || err?.code === "ENGINE_MISMATCH";
  }
  function assertEngine(data, engine, label) {
    const got = normalizeEngine(data?.engine);
    const want = normalizeEngine(engine);
    if (got && want && got !== want) {
      const err = new Error(`${label}: engine mismatch (received ${got}, expected ${want}).`);
      err.code = "ENGINE_MISMATCH";
      throw err;
    }
  }
  function normalizeInvestigation(raw) {
    const completedMs = parseTimestampCandidate(raw?.completed_at ?? raw?.completedAt);
    const updatedMs = parseTimestampCandidate(raw?.updated_at ?? raw?.updatedAt);
    const createdMs = parseTimestampCandidate(raw?.created_at ?? raw?.createdAt);
    const fc = Number(raw?.followup_count ?? raw?.followupCount);
    return {
      id: String(raw?.id ?? raw?.investigation_id ?? raw?.investigationId ?? "").trim(),
      engine: normalizeEngine(raw?.engine),
      status: String(raw?.status || "").toLowerCase(),
      stage: String(raw?.stage || ""),
      product: String(raw?.product || raw?.product_type || ""),
      followup_count: Number.isFinite(fc) ? fc : null,
      completed_at: raw?.completed_at ?? null,
      updated_at: raw?.updated_at ?? null,
      created_at: raw?.created_at ?? null,
      completedMs, updatedMs, createdMs,
      raw
    };
  }
  function investigationKey(inv) {
    return inv ? `${normalizeEngine(inv.engine) || "default"}:${inv.id}` : "";
  }
  function investigationActivityMs(inv) {
    return Math.max(inv?.completedMs || 0, inv?.updatedMs || 0, inv?.createdMs || 0);
  }
  function sortInvestigationsNewest(list) {
    return [...(list || [])].sort((a, b) =>
      (investigationActivityMs(b) - investigationActivityMs(a)) || (Number(b.id) - Number(a.id)) || 0);
  }
  function latestInvestigation(list) {
    return sortInvestigationsNewest(list)[0] || null;
  }
  function latestCompletedInvestigation(list) {
    return [...(list || [])].filter(i => i.status === "completed" || i.completedMs)
      .sort((a, b) => (b.completedMs || investigationActivityMs(b)) - (a.completedMs || investigationActivityMs(a)))[0] || null;
  }
  function findInvestigation(list, id, engine) {
    const e = normalizeEngine(engine);
    return (list || []).find(i => String(i.id) === String(id) && (!e || !i.engine || i.engine === e)) || null;
  }
  function isActiveTacoStatus(status) {
    const s = String(status || "").toLowerCase();
    return Boolean(s && !["completed", "failed", "error", "cancelled", "canceled"].includes(s));
  }
  function isFailedTacoStatus(status) {
    return ["failed", "error", "cancelled", "canceled"].includes(String(status || "").toLowerCase());
  }
  // Baseline for freshness: newest investigation, unless it terminally failed
  // and a completed one exists (then the completed one is the usable report).
  function pickTacoBaseline(list) {
    const newest = latestInvestigation(list);
    if (newest && isFailedTacoStatus(newest.status)) return latestCompletedInvestigation(list) || newest;
    return newest;
  }
  async function getInvestigations(caseNumber) {
    const r = await request(pilotUrl(`/investigation/${encodeURIComponent(caseNumber)}`));
    const j = await readJson(r, "Investigations");
    const d = j?.data ?? j;
    assertCaseId(d, caseNumber, "Investigation list");
    const list = Array.isArray(d?.investigations) ? d.investigations : Array.isArray(d) ? d : [];
    return list.map(normalizeInvestigation).filter(i => i.id);
  }
  async function startAnalysis(caseNumber) {
    const r = await request(pilotUrl(`/investigation/${encodeURIComponent(caseNumber)}/start`), { method: "POST" });
    return readJsonLenient(r);
  }
  async function updateAnalysis(caseNumber, investigationId, engine) {
    const e = normalizeEngine(engine);
    const r = await request(pilotUrl(`/investigation/${encodeURIComponent(caseNumber)}/update`, { engine: e }), {
      method: "POST",
      // engine_guidance is the vNext field; engineer_guidance is kept for older builds.
      body: JSON.stringify({ investigation_id: jsonInvestigationId(investigationId), engine_guidance: null, engineer_guidance: null, engine: e || undefined })
    });
    return readJsonLenient(r);
  }
  function mutationResultInfo(payload) {
    const seen = new Set();
    let id = "", engine = "";
    const walk = v => {
      if (!v || typeof v !== "object" || seen.has(v) || (id && engine)) return;
      seen.add(v);
      if (!id) {
        const c = v.investigation_id ?? v.investigationId;
        if (c != null && String(c).trim()) id = String(c).trim();
      }
      if (!engine && typeof v.engine === "string" && v.engine.trim()) engine = normalizeEngine(v.engine);
      for (const [k, child] of Object.entries(v)) {
        if (!id && /investigation/i.test(k) && child && typeof child === "object" && child.id != null) id = String(child.id).trim();
        walk(child);
      }
    };
    walk(payload);
    return { investigationId: id, engine };
  }
  async function waitForNewInvestigation(caseNumber, { mutationAt, previous = null, onProgress = () => {} } = {}) {
    const deadline = Date.now() + TACO_NEW_INVESTIGATION_WAIT_MS;
    while (Date.now() < deadline) {
      assertRunning();
      try {
        const list = await getInvestigations(caseNumber);
        const candidate = sortInvestigationsNewest(list).find(i =>
          Math.max(i.createdMs || 0, i.updatedMs || 0) >= mutationAt - 5000 &&
          (isActiveTacoStatus(i.status) || i.status === "completed" || investigationKey(i) !== investigationKey(previous)));
        if (candidate) return candidate;
        if (previous) {
          const same = findInvestigation(list, previous.id, previous.engine);
          if (same && isActiveTacoStatus(same.status)) return same;
        }
      } catch (err) {
        if (isAbortError(err) || isCaseGuardError(err)) throw err;
      }
      onProgress("TACO accepted the request · waiting for the investigation to appear…");
      await sleep(3000);
    }
    if (previous) return previous;
    throw new Error("TACO accepted the start request, but no investigation became visible.");
  }
  async function getProgress(caseNumber, investigationId, engine) {
    const e = normalizeEngine(engine);
    const r = await requestQuickGet(pilotUrl(`/investigation/${encodeURIComponent(caseNumber)}/progress`, { investigation_id: investigationId, engine: e }), CASECHAT_POLL_TIMEOUT_MS);
    const j = await readJson(r, "Progress");
    const d = j?.data ?? j ?? {};
    assertEngine(d, e, `Progress #${investigationId}`);
    // vNext /progress exposes only {engine, status}. Progress percentage,
    // current node and report count live on /report/<id>?engine=.
    return { engine: normalizeEngine(d.engine) || e, status: String(d.status || "").toLowerCase(), raw: d };
  }
  async function getReport(caseNumber, investigationId, engine, { quick = false } = {}) {
    const e = normalizeEngine(engine);
    const url = pilotUrl(`/investigation/${encodeURIComponent(caseNumber)}/report/${encodeURIComponent(investigationId)}`, { engine: e });
    const r = quick ? await requestQuickGet(url, 25000) : await request(url);
    const j = await readJson(r, "Report");
    const d = j?.data ?? {};
    if (!d || typeof d !== "object" || !Object.keys(d).length) return {};
    const label = `Report #${investigationId} (${e || "default engine"})`;
    assertCaseId(d, caseNumber, label, { required: true });
    assertEngine(d, e, label);
    return d;
  }
  function reportProgressInfo(report) {
    const pct = Number(report?.overall_progress ?? report?.progress?.overall_progress);
    const count = Number(report?.report_count ?? report?.reports_count ?? report?.reportCount);
    return {
      overall_progress: Number.isFinite(pct) ? pct : null,
      current_node: String(report?.current_node ?? report?.progress?.current_node ?? ""),
      report_count: Number.isFinite(count) ? count : (Array.isArray(report?.reports) ? report.reports.length : null)
    };
  }
  function reportConclusionText(report) {
    const c = report?.verified_conclusion || report?.final_report || report?.report_html ||
      report?.result?.rca || report?.result?.rca_html || report?.result?.guidance || report?.result?.guidance_html;
    return typeof c === "string" ? c : c ? JSON.stringify(c) : "";
  }
  function reportReady(report) {
    return reportConclusionText(report).trim().length >= 20;
  }
  function reportMarker(report) {
    if (!reportReady(report)) return "";
    const info = reportProgressInfo(report);
    return stableHashText(JSON.stringify({
      updated_at: report?.updated_at || report?.completed_at || report?.created_at || null,
      report_count: info.report_count,
      conclusion: reportConclusionText(report).slice(0, 2000),
      hypotheses: Array.isArray(report?.hypotheses) ? report.hypotheses.length : 0,
      citations: Array.isArray(report?.result?.citations) ? report.result.citations.length : 0
    }));
  }
  function tacoReuseSignature(report) {
    if (!reportReady(report)) return "";
    return stableHashText(JSON.stringify({
      conclusion: reportConclusionText(report),
      rca: report?.result?.rca || "",
      guidance: report?.result?.guidance || "",
      hypotheses: (report?.hypotheses || []).map(h => h?.statement || h?.conclusion || ""),
      count: reportProgressInfo(report).report_count
    }));
  }
  // User-facing text never names the internal engine (it stays in API calls,
  // META markers and the export Provenance section).
  function describeTacoProgress({ id, status, info }) {
    const bits = [`TACO #${id}`];
    if (status) bits.push(status);
    if (Number.isFinite(info?.overall_progress)) bits.push(`${Math.round(info.overall_progress)}%`);
    if (info?.current_node) bits.push(info.current_node);
    if (Number.isFinite(info?.report_count)) bits.push(`reports ${info.report_count}`);
    return bits.join(" · ");
  }

  // ---------------------------------------------------------------------------
  // TACO freshness + waiting (vNext: /progress + /report + /investigation list)
  // ---------------------------------------------------------------------------
  // Auto (Smart Reuse) contract:
  //   refresh  -> no investigation, no usable report, last run failed, or the
  //               newest Jira/SFDC comment is newer than the newest completed
  //               TACO completed_at.
  //   wait     -> an investigation is active (or its report is materializing).
  //   reuse    -> newest completed report is usable and no newer evidence exists.
  function determineTacoFreshness({ investigations = [], baseline = null, progress = null, report = null, evidenceTimestamp = null, forceRefresh = false } = {}) {
    const list = investigations || [];
    const base = baseline || pickTacoBaseline(list);
    const completed = latestCompletedInvestigation(list);
    const info = reportProgressInfo(report);
    const status = String(progress?.status || base?.status || "").toLowerCase();
    const valid = reportReady(report);
    const tacoTimestamp = completed?.completedMs || (valid ? timestampFromObject(report) : null);
    const out = extra => ({
      investigation: base, engine: base?.engine || "", status, valid, tacoTimestamp,
      evidenceTimestamp: Number.isFinite(evidenceTimestamp) ? evidenceTimestamp : null,
      overallProgress: info.overall_progress, currentNode: info.current_node, reportCount: info.report_count,
      ...extra
    });
    if (forceRefresh) return out({ action: "refresh", reason: "Fresh TACO run requested." });
    if (!base) return out({ action: "refresh", reason: "No TACO investigation exists for this case yet." });
    const pctActive = Number.isFinite(info.overall_progress) && info.overall_progress < 100 && status !== "completed";
    if (isActiveTacoStatus(status) || pctActive) {
      return out({ action: "wait", reason: `TACO #${base.id} is still ${status || "running"}${Number.isFinite(info.overall_progress) ? ` at ${Math.round(info.overall_progress)}%` : ""}.` });
    }
    if (isFailedTacoStatus(status) && !valid) {
      return out({ action: "refresh", reason: `Latest TACO #${base.id} ended as ${status} without a usable report.` });
    }
    if (!valid) {
      if (status === "completed" || (Number.isFinite(info.overall_progress) && info.overall_progress >= 100)) {
        return out({ action: "wait", reason: `TACO #${base.id} completed; waiting for the synthesized report to materialize.`, waitReason: "report_materialization" });
      }
      return out({ action: "refresh", reason: "No usable synthesized TACO report is available." });
    }
    if (Number.isFinite(evidenceTimestamp) && Number.isFinite(tacoTimestamp) && evidenceTimestamp > tacoTimestamp) {
      return out({ action: "refresh", newerEvidence: true, reason: `Newer Jira/SFDC comment (${formatTimestamp(evidenceTimestamp)}) than the latest completed TACO (${formatTimestamp(tacoTimestamp)}).` });
    }
    if (!Number.isFinite(tacoTimestamp)) {
      return out({ action: "reuse", reason: `Usable TACO #${base.id} report exists; completed_at was not exposed, so it is reused.` });
    }
    return out({ action: "reuse", reason: `TACO #${base.id} completed ${formatTimestamp(tacoTimestamp)} and is current.` });
  }
  // After Stage 3 the TACO report is settled: a "wait" or "refresh" decision
  // taken during preflight must not keep showing as Running / Needs TACO run.
  function settledTacoFreshness(taco) {
    const f = taco?.freshness || {};
    if (!reportReady(taco?.report) || f.action === "reuse") return f;
    const done = taco.refreshed
      ? `Refreshed TACO #${taco.investigationId} completed during this run.`
      : `Existing TACO #${taco.investigationId} report was reused (not regenerated by this run).`;
    return { ...f, action: "reuse", newerEvidence: false, status: taco.status || "completed", valid: true, reason: done };
  }
  function freshnessShortLabel(f) {
    if (!f) return "Not checked";
    if (f.action === "reuse") return "Current";
    if (f.action === "wait") return "Running";
    return f.newerEvidence ? "Stale (newer comment)" : "Needs TACO run";
  }

  async function waitForAnalysis(caseNumber, { investigationId, engine, mutationAt = 0, previousMarker = "", requireFresh = false, onProgress = () => {} } = {}) {
    let currentId = String(investigationId || "");
    let currentEngine = normalizeEngine(engine);
    const startedAt = Date.now();
    let lastListAt = 0;
    let lastChangeAt = Date.now();
    let lastSignature = "";
    let failedConfirmations = 0;
    let report = null;
    let poll = 0;
    while (true) {
      assertRunning();
      poll++;
      if (Date.now() - startedAt > TACO_MAX_WAIT_MS) throw new Error(`TACO #${currentId} did not finish within ${Math.round(TACO_MAX_WAIT_MS / 60000)} minutes.`);
      let listEntry = null;
      if (Date.now() - lastListAt >= TACO_INVESTIGATION_RECHECK_MS || poll === 1) {
        lastListAt = Date.now();
        try {
          const list = await getInvestigations(caseNumber);
          listEntry = findInvestigation(list, currentId, currentEngine);
          const newer = sortInvestigationsNewest(list).find(i =>
            investigationKey(i) !== `${currentEngine || "default"}:${currentId}` &&
            isActiveTacoStatus(i.status) &&
            Math.max(i.createdMs || 0, i.updatedMs || 0) >= (mutationAt || startedAt) - 5000);
          if (newer) {
            onProgress(`Following newer TACO #${newer.id}…`, { tacoId: newer.id, engine: newer.engine });
            currentId = newer.id;
            currentEngine = newer.engine;
            listEntry = newer;
            failedConfirmations = 0;
          }
        } catch (err) {
          if (isAbortError(err) || isCaseGuardError(err)) throw err;
        }
      }
      let progress = null;
      try {
        progress = await getProgress(caseNumber, currentId, currentEngine);
        if (progress.engine && !currentEngine) currentEngine = progress.engine;
      } catch (err) {
        if (isAbortError(err) || isCaseGuardError(err)) throw err;
      }
      const status = progress?.status || listEntry?.status || "";
      const completedLike = status === "completed";
      if (completedLike || poll % 2 === 1 || !report) {
        try {
          report = await getReport(caseNumber, currentId, currentEngine, { quick: true });
        } catch (err) {
          if (isAbortError(err) || isCaseGuardError(err)) throw err;
        }
      }
      const info = reportProgressInfo(report);
      const signature = JSON.stringify([status, info.overall_progress, info.current_node, info.report_count]);
      if (signature !== lastSignature) { lastSignature = signature; lastChangeAt = Date.now(); }
      onProgress(describeTacoProgress({ id: currentId, engine: currentEngine, status, info }), {
        tacoId: currentId, engine: currentEngine, status, progress: info.overall_progress
      });
      const done = completedLike || (Number.isFinite(info.overall_progress) && info.overall_progress >= 100 && !isActiveTacoStatus(status));
      if (done && reportReady(report)) {
        const marker = reportMarker(report);
        const freshByTime = mutationAt && Math.max(listEntry?.completedMs || 0, timestampFromObject(report) || 0) >= mutationAt - 5000;
        if (!requireFresh || marker !== previousMarker || freshByTime) {
          return { investigationId: currentId, engine: currentEngine, report, status: status || "completed" };
        }
        if (Date.now() - (mutationAt || startedAt) > TACO_MUTATION_GRACE_MS * 4) {
          onProgress(`TACO #${currentId} reports completed but the report did not change · accepting the current report.`);
          return { investigationId: currentId, engine: currentEngine, report, status: status || "completed", unchanged: true };
        }
      }
      if (isFailedTacoStatus(status)) {
        const inGrace = mutationAt && Date.now() - mutationAt < TACO_MUTATION_GRACE_MS;
        if (!inGrace) {
          failedConfirmations++;
          if (failedConfirmations >= 2) throw new Error(`TACO #${currentId} ended as ${status}.`);
        }
      } else {
        failedConfirmations = 0;
      }
      if (Date.now() - lastChangeAt > TACO_STALL_NOTICE_MS) {
        onProgress(`TACO #${currentId} shows no progress change for ${Math.floor((Date.now() - lastChangeAt) / 60000)}m · still waiting…`);
      }
      await sleep(done ? 3000 : POLL_MS);
    }
  }

  // Ensure a usable TACO report according to the mode. Returns
  // {investigationId, engine, report, freshness, refreshed}.
  async function ensureTacoReport(caseNumber, { mode = "auto", evidenceTimestamp = null, onProgress = () => {} } = {}) {
    const investigations = await getInvestigations(caseNumber);
    const baseline = pickTacoBaseline(investigations);
    let progress = null;
    let report = null;
    if (baseline) {
      try { progress = await getProgress(caseNumber, baseline.id, baseline.engine); } catch (err) { if (isAbortError(err) || isCaseGuardError(err)) throw err; }
      try { report = await getReport(caseNumber, baseline.id, baseline.engine, { quick: true }); } catch (err) { if (isAbortError(err) || isCaseGuardError(err)) throw err; }
    }
    const freshness = determineTacoFreshness({ investigations, baseline, progress, report, evidenceTimestamp, forceRefresh: mode === "fresh" });
    // "Rerun" modes never start TACO when a usable report exists.
    if (mode === "rerun" && freshness.action === "refresh" && reportReady(report)) {
      return { investigationId: baseline.id, engine: baseline.engine, report, freshness: { ...freshness, action: "reuse", reason: `${freshness.reason} Rerun mode keeps the existing TACO report.` }, refreshed: false, investigations };
    }
    if (freshness.action === "reuse") {
      return { investigationId: baseline.id, engine: baseline.engine, report, freshness, refreshed: false, investigations };
    }
    if (freshness.action === "wait") {
      onProgress(freshness.reason);
      const waited = await waitForAnalysis(caseNumber, { investigationId: baseline.id, engine: baseline.engine, onProgress });
      return { ...waited, freshness, refreshed: false, investigations };
    }
    onProgress(`Starting TACO analysis · ${freshness.reason}`);
    const previousMarker = reportMarker(report);
    const mutationAt = Date.now();
    let mutation = null;
    if (baseline && baseline.id) {
      try {
        mutation = await updateAnalysis(caseNumber, baseline.id, baseline.engine);
      } catch (err) {
        if (isAbortError(err)) throw err;
        onProgress(`TACO update was rejected (${oneLine(err.message).slice(0, 120)}) · starting a new analysis…`);
        mutation = await startAnalysis(caseNumber);
      }
    } else {
      mutation = await startAnalysis(caseNumber);
    }
    const info = mutationResultInfo(mutation);
    let target = null;
    if (info.investigationId) {
      target = { id: info.investigationId, engine: info.engine || baseline?.engine || "" };
    } else {
      target = await waitForNewInvestigation(caseNumber, { mutationAt, previous: baseline, onProgress });
    }
    const waited = await waitForAnalysis(caseNumber, {
      investigationId: target.id, engine: target.engine, mutationAt, previousMarker, requireFresh: true, onProgress
    });
    return { ...waited, freshness, refreshed: true, investigations };
  }

  // ---------------------------------------------------------------------------
  // XSUP -> SFDC search (vNext card layout first, broad fallback second)
  // ---------------------------------------------------------------------------
  function xsupTokenRegex(xsup, flags = "i") {
    const m = String(xsup || "").toUpperCase().match(/^XSUP-(\d+)$/);
    if (!m) return null;
    return new RegExp(`(?<![A-Z0-9-])XSUP-${m[1]}(?!\\d)`, flags);
  }
  function containsXsup(text, xsup) {
    const re = xsupTokenRegex(xsup);
    return Boolean(re && re.test(String(text || "")));
  }
  function extractCaseNumbersFromSearchContext(raw) {
    const text = decodeHtmlEntities(String(raw || ""));
    const found = [];
    const add = v => { const c = String(v || "").trim(); if (/^\d{8}$/.test(c) && !found.includes(c)) found.push(c); };
    for (const m of text.matchAll(/navigateToCase\(\s*['"]?(\d{8})['"]?\s*\)/gi)) add(m[1]);
    for (const m of text.matchAll(/\/taco\/case\/(\d{8})(?![\d])/gi)) add(m[1]);
    for (const m of text.matchAll(/\b(?:SFDC|Case(?:\s+(?:Number|No\.?|#))?|Salesforce\s+Case)\s*[:#-]?\s*(\d{8})\b/gi)) add(m[1]);
    return found;
  }
  // Slice each <... data-search-result ...> element (balanced by tag name).
  function sliceSearchResultCards(html) {
    const s = String(html || "");
    const cards = [];
    const openRe = /<([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*\bdata-search-result\b[^>]*>/g;
    let m;
    while ((m = openRe.exec(s))) {
      const tag = m[1].toLowerCase();
      const start = m.index;
      const tagRe = new RegExp(`<${tag}\\b[^>]*>|<\\/${tag}\\s*>`, "gi");
      tagRe.lastIndex = start;
      let depth = 0, end = -1, t;
      while ((t = tagRe.exec(s))) {
        if (t[0][1] === "/") depth--; else if (!/\/>$/.test(t[0])) depth++;
        if (depth <= 0) { end = t.index + t[0].length; break; }
        if (t.index - start > 40000) break;
      }
      if (end < 0) end = Math.min(s.length, start + 8000);
      cards.push({ openTag: m[0], html: s.slice(start, end) });
      openRe.lastIndex = start + m[0].length;
    }
    return cards;
  }
  function parseSearchResultCards(html, xsup) {
    const clean = String(xsup || "").trim().toUpperCase();
    const out = [];
    for (const card of sliceSearchResultCards(html)) {
      const text = htmlToText(card.html);
      if (!containsXsup(text, clean) && !containsXsup(decodeHtmlEntities(card.html), clean)) continue;
      // The card itself carries navigateToCase('<SFDC>') in @click. The only
      // <button> inside is the Watch List control, so never read buttons here.
      const fromClick = extractCaseNumbersFromSearchContext(card.openTag);
      const nums = fromClick.length ? fromClick : extractCaseNumbersFromSearchContext(`${card.html}\n${text}`);
      for (const num of nums) out.push(buildSearchCandidate(clean, num, text, card.html, "search-card"));
      if (!nums.length) {
        const bare = (text.match(/\b\d{8}\b/g) || []).filter(n => /^0/.test(n));
        if (bare.length === 1) out.push(buildSearchCandidate(clean, bare[0], text, card.html, "search-card-text"));
      }
    }
    return dedupeCandidates(out);
  }
  function parseSearchFallback(html, xsup) {
    const clean = String(xsup || "").trim().toUpperCase();
    const s = String(html || "");
    const re = xsupTokenRegex(clean, "gi");
    const out = [];
    if (!re) return out;
    let m;
    while ((m = re.exec(s))) {
      const start = Math.max(0, m.index - 1500);
      const end = Math.min(s.length, m.index + m[0].length + 1500);
      const windowHtml = s.slice(start, end);
      for (const num of extractCaseNumbersFromSearchContext(windowHtml)) {
        out.push(buildSearchCandidate(clean, num, htmlToText(windowHtml), windowHtml, "search-fallback"));
      }
    }
    return dedupeCandidates(out);
  }
  function buildSearchCandidate(xsup, caseNumber, text, rawHtml, source) {
    return {
      xsup, case_number: caseNumber, source,
      details: clip(oneLine(text), 260),
      text: clip(text, 2000),
      sfdc_url: extractSalesforceCaseUrlFromHtml(rawHtml || "")
    };
  }
  function dedupeCandidates(list) {
    const seen = new Set();
    return list.filter(c => !seen.has(c.case_number) && seen.add(c.case_number));
  }
  function parseXsupSearchHtml(html, xsup) {
    const cards = parseSearchResultCards(html, xsup);
    if (cards.length) return cards;
    return parseSearchFallback(html, xsup);
  }
  function extractSalesforceCaseUrlFromHtml(html) {
    const s = String(html || "").replace(/&amp;/g, "&");
    const abs = s.match(/https:\/\/[^\s"'<>]*(?:lightning\.force\.com|salesforce\.com)\/lightning\/r\/Case\/(500[a-zA-Z0-9]{12,15})\/view/i);
    if (abs) return abs[0];
    const rel = s.match(/\/lightning\/r\/Case\/(500[a-zA-Z0-9]{12,15})\/view/i);
    if (rel) return `${SFDC_LIGHTNING}${rel[0]}`;
    return "";
  }
  async function getTacoSearchHtml(xsup) {
    const url = `${TACO_PATH_ROOT}/search?q=${encodeURIComponent(xsup)}`;
    let nativeErr = null;
    if (window.htmx && typeof window.htmx.ajax === "function") {
      const target = document.createElement("div");
      target.style.cssText = "display:none!important";
      target.setAttribute("aria-hidden", "true");
      document.body.appendChild(target);
      try {
        assertRunning();
        await window.htmx.ajax("GET", url, { target, swap: "innerHTML" });
        // innerHTML serialization drops Alpine "@click" only in some builds;
        // prefer outerHTML of each node so the attribute survives.
        const html = target.innerHTML || "";
        if (html.trim()) return html;
      } catch (err) {
        if (isAbortError(err)) throw err;
        nativeErr = err;
      } finally {
        target.remove();
      }
    }
    try {
      const r = await request(url, { headers: { Accept: "text/html" } });
      return await r.text();
    } catch (err) {
      if (isAbortError(err)) throw err;
      const e = new Error(`TACopilot search for ${xsup} failed${nativeErr ? ` (native: ${oneLine(nativeErr.message).slice(0, 80)})` : ""}: ${oneLine(err.message).slice(0, 160)}`);
      e.code = "XSUP_SFDC_LOOKUP_UNAVAILABLE";
      throw e;
    }
  }
  async function resolveXSUPCandidates(xsup) {
    const clean = String(xsup || "").trim().toUpperCase();
    const html = await getTacoSearchHtml(clean);
    return parseXsupSearchHtml(html, clean);
  }
  async function resolveXSUPFromSFDC(caseNumber) {
    const r = await request(`${TACO_PATH_ROOT}/case/${encodeURIComponent(caseNumber)}`, { headers: { Accept: "text/html" } });
    const html = await r.text();
    const keys = new Set();
    for (const m of html.matchAll(/jira-dc\.paloaltonetworks\.com\/browse\/(XSUP-\d+)/gi)) keys.add(m[1].toUpperCase());
    return [...keys];
  }

  // ---------------------------------------------------------------------------
  // Case evidence (comments + structured fields)
  // ---------------------------------------------------------------------------
  function classifyComment(el) {
    if (el.id === "comment-jira-ticket") return "JIRA_TICKET_EVENT";
    if (el.dataset?.isJira === "true") return "JIRA_COMMENT";
    if (el.dataset?.isInternal === "true") return "SFDC_INTERNAL";
    if (el.dataset?.isExternal === "true") return "SFDC_CUSTOMER_PUBLIC";
    return "SFDC_TAC_PUBLIC";
  }
  function elementTimestamp(el) {
    if (!el) return null;
    const candidates = [];
    const attrs = ["data-timestamp", "data-time", "data-datetime", "datetime"];
    for (const a of attrs) candidates.push(el.getAttribute?.(a));
    for (const node of el.querySelectorAll?.("[data-timestamp],[data-time],[data-datetime],[datetime]") || []) {
      for (const a of attrs) candidates.push(node.getAttribute(a));
    }
    for (const node of el.querySelectorAll?.("[title]") || []) {
      const t = node.getAttribute("title");
      if (t && /20\d{2}/.test(t)) candidates.push(t);
    }
    for (const c of candidates) {
      const ts = parseTimestampCandidate(c);
      if (ts) return ts;
    }
    // Live TACopilot glues the author onto the date with no whitespace
    // ("Marko Vulovic2026-10-26 23:37", "appsintegration22026-10-26 12:13"),
    // so the date regex must not require a leading word boundary.
    const fromText = text => {
      const t = cleanText(text || "");
      const m = t.match(/20\d{2}-\d{2}-\d{2}[T ][0-2]?\d:[0-5]\d(?::[0-5]\d)?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/) ||
        t.match(/20\d{2}\/\d{1,2}\/\d{1,2}[ T][0-2]?\d:[0-5]\d(?::[0-5]\d)?/);
      return m ? parseTimestampCandidate(m[0]) : null;
    };
    for (const node of el.querySelectorAll?.("time, span") || []) {
      const ts = fromText(node.textContent);
      if (ts) return ts;
    }
    return fromText(el.textContent);
  }
  function extractStructuredCaseFields(doc) {
    const rows = [];
    const seen = new Set();
    const add = (label, value, source) => {
      label = oneLine(label); value = oneLine(value);
      if (!label || !value || label === value || label.length > 120 || value.length > 1000) return;
      const k = `${label}\u001f${value}`;
      if (seen.has(k)) return;
      seen.add(k);
      rows.push({ label, value, source });
    };
    doc.querySelectorAll("tr").forEach(tr => {
      const cells = [...tr.children].filter(el => /^(TH|TD)$/i.test(el.tagName));
      if (cells.length >= 2) add(cells[0].textContent, cells.slice(1).map(c => c.textContent).join(" · "), "table");
    });
    doc.querySelectorAll("dt").forEach(dt => {
      const dd = dt.nextElementSibling;
      if (dd?.tagName === "DD") add(dt.textContent, dd.textContent, "definition");
    });
    doc.querySelectorAll("[data-label]").forEach(el => add(el.getAttribute("data-label"), el.textContent, "data-label"));
    return rows.slice(0, 120);
  }
  function caseSummaryText(doc) {
    const body = doc.body?.cloneNode(true);
    if (!body) return "";
    body.querySelectorAll('[id^="comment-"],script,style,noscript').forEach(el => el.remove());
    return cleanText(body.textContent || "").slice(0, 8000);
  }
  async function collectCaseEvidence(caseNumber, xsup = "") {
    const r = await request(`${TACO_PATH_ROOT}/case/${encodeURIComponent(caseNumber)}`, { headers: { Accept: "text/html" } });
    const html = await r.text();
    const doc = new DOMParser().parseFromString(html, "text/html");
    const els = [...doc.querySelectorAll('[id^="comment-"]')];
    const records = els.map((el, index) => {
      const ts = elementTimestamp(el);
      return {
        sequence: index, dom_id: el.id || null, type: classifyComment(el),
        timestamp_ms: ts, timestamp_iso: Number.isFinite(ts) ? new Date(ts).toISOString() : null,
        original_text: cleanText(el.textContent || "")
      };
    });
    const hrefs = [...doc.querySelectorAll("a[href]")].map(a => a.getAttribute("href") || "").filter(Boolean);
    const jiraKeys = [...new Set(hrefs.map(h => (h.match(/\/browse\/(XSUP-\d+)/i) || [])[1]).filter(Boolean).map(x => x.toUpperCase()))];
    const sfdcHref = hrefs.find(h => /lightning\.force\.com\/lightning\/r\/Case\/500[a-zA-Z0-9]{12,15}\/view/i.test(h)) || extractSalesforceCaseUrlFromHtml(html);
    const times = records.map(x => x.timestamp_ms).filter(Number.isFinite);
    const latest = times.length ? Math.max(...times) : null;
    const counts = {};
    for (const rec of records) counts[rec.type] = (counts[rec.type] || 0) + 1;
    return {
      case_number: caseNumber, counts, records,
      jira_comments: records.filter(x => x.type === "JIRA_COMMENT"),
      sfdc_internal: records.filter(x => x.type === "SFDC_INTERNAL"),
      sfdc_tac_public: records.filter(x => x.type === "SFDC_TAC_PUBLIC"),
      sfdc_customer_public: records.filter(x => x.type === "SFDC_CUSTOMER_PUBLIC"),
      jira_ticket_event: records.find(x => x.type === "JIRA_TICKET_EVENT") || null,
      latest_evidence_timestamp_ms: latest,
      structured_fields: extractStructuredCaseFields(doc),
      case_summary_text: caseSummaryText(doc),
      linked_xsups: jiraKeys,
      links: {
        jira: xsup ? `${JIRA_BROWSE}${xsup}` : (jiraKeys.length === 1 ? `${JIRA_BROWSE}${jiraKeys[0]}` : ""),
        sfdc: sfdcHref || "",
        tacopilot: `${TACOPILOT_ORIGIN}${TACO_PATH_ROOT}/case/${caseNumber}`
      }
    };
  }
  function evidenceSignature(evidence) {
    return stableHashText((evidence?.records || []).map(r => [r.type, r.dom_id, r.timestamp_iso || "", r.original_text].join("\u001f")).join("\u001e"));
  }
  function evidenceCountsText(evidence) {
    const c = evidence?.counts || {};
    return `Jira ${c.JIRA_COMMENT || 0} · SFDC internal ${c.SFDC_INTERNAL || 0} · TAC public ${c.SFDC_TAC_PUBLIC || 0} · customer ${c.SFDC_CUSTOMER_PUBLIC || 0}`;
  }

  // ---------------------------------------------------------------------------
  // Product profiles + detection
  // ---------------------------------------------------------------------------
  const PRODUCT_PROFILES = Object.freeze({
    XDR_XSIAM: Object.freeze({
      key: "XDR_XSIAM", label: "XDR/XSIAM", primaryFieldOrder: ["Resolution"],
      eligibility: 'Resolution = "Functions as designed"',
      triggers: { Resolution: ["Functions as designed"] },
      policy: `XDR/XSIAM RETROSPECTIVE POLICY
- IN SCOPE when the current Resolution is exactly "Functions as designed".
- Resolution is the applicable retrospective field. RCA, Fix Type and Flag/Label are NOT APPLICABLE.
- If the current Resolution is established and is not "Functions as designed", the ticket is OUT OF SCOPE.`
    }),
    XSOAR: Object.freeze({
      key: "XSOAR", label: "XSOAR", primaryFieldOrder: ["Fix Type", "Flag / Label"],
      eligibility: 'Label = "session_candidate" (case-insensitive) OR Fix Type = "None" / "Functions as designed"',
      triggers: { "Fix Type": ["None", "Functions as designed"], "Flag / Label": ["session_candidate"] },
      policy: `XSOAR RETROSPECTIVE POLICY
- IN SCOPE when the Label/Flag contains "session_candidate" (match case-insensitively: Session_candidate, session_candidate and SESSION_CANDIDATE are the same label) OR the current Fix Type is "None" or "Functions as designed".
- Review Fix Type when it matches the trigger; review Flag/Label when session_candidate is present (any case); review both when both apply.
- Resolution and RCA are NOT APPLICABLE.`
    }),
    CORTEX_CLOUD: Object.freeze({
      key: "CORTEX_CLOUD", label: "Cortex Cloud", primaryFieldOrder: ["Resolution", "RCA"],
      eligibility: 'Resolution in {Duplicate, Not a Bug, Environment/Config issue, Invalid, Functions as designed, Works as Implemented, Non Issue} OR RCA = "User Error"',
      triggers: { Resolution: ["Duplicate", "Not a Bug", "Environment/Config issue", "Invalid", "Functions as designed", "Works as Implemented", "Non Issue"], RCA: ["User Error"] },
      policy: `CORTEX CLOUD RETROSPECTIVE POLICY
- IN SCOPE when the current Resolution is one of: Duplicate, Not a Bug, Environment/Config issue, Invalid, Functions as designed, Works as Implemented, Non Issue; OR the current RCA is "User Error".
- Review Resolution when it matches a Resolution trigger; review RCA when it is "User Error"; review both when both apply.
- Fix Type and Flag/Label are NOT APPLICABLE.`
    })
  });
  const PRODUCT_KEYS = Object.freeze(Object.keys(PRODUCT_PROFILES));
  function getProductProfile(key) { return PRODUCT_PROFILES[key] || null; }
  // Case-insensitive trigger match. Multi-value fields (labels, multi-select
  // RCA) are split on commas/semicolons; any matching value counts.
  function policyTriggerMatches(profileOrKey, field, value) {
    const profile = typeof profileOrKey === "string" ? getProductProfile(profileOrKey) : profileOrKey;
    const triggers = profile?.triggers?.[field] || [];
    const norm = v => oneLine(v).toLowerCase().replace(/[’`]/g, "'");
    const splitter = field === "Flag / Label" ? /[,;\s]+/ : /[,;]/;
    const values = String(value ?? "").split(splitter).map(norm).filter(Boolean);
    return triggers.filter(t => values.includes(norm(t)));
  }
  function productLabel(key) { return getProductProfile(key)?.label || "Product?"; }
  function normalizeProductKey(value) {
    const v = oneLine(String(value || "").replace(/[_-]+/g, " ")).toUpperCase();
    if (!v) return "";
    if (/XSOAR|DEMISTO/.test(v)) return "XSOAR";
    if (/CORTEX\s+CLOUD|PRISMA\s+CLOUD|CNAPP|CSPM|CWP|CLOUD\s+POSTURE|^CLOUD$/.test(v)) return "CORTEX_CLOUD";
    if (/XSIAM|CORTEX\s+XDR|\bXDR\b/.test(v)) return "XDR_XSIAM";
    return "";
  }
  function productEvidenceMatches(text) {
    const s = String(text || "");
    const out = [];
    if (/\b(?:Cortex\s+)?XSOAR\b|\bDemisto\b/i.test(s)) out.push("XSOAR");
    if (/\bCortex\s+Cloud\b|\bPrisma\s+Cloud\b|\bCNAPP\b|\bCSPM\b|\bCWP\b/i.test(s)) out.push("CORTEX_CLOUD");
    if (/\bXSIAM\b|\bCortex\s+XDR\b|\bXDR\b/i.test(s)) out.push("XDR_XSIAM");
    return [...new Set(out)];
  }
  function detectProduct({ evidence = null, candidate = null, investigation = null } = {}) {
    const scores = { XDR_XSIAM: 0, XSOAR: 0, CORTEX_CLOUD: 0 };
    const reasons = { XDR_XSIAM: [], XSOAR: [], CORTEX_CLOUD: [] };
    const add = (key, pts, why) => { if (key in scores) { scores[key] += pts; reasons[key].push(why); } };
    // vNext: the investigation list exposes `product` (e.g. "xsiam"). This is
    // TACopilot's own classification and is the strongest signal available.
    const invProduct = normalizeProductKey(investigation?.product || "");
    if (invProduct) add(invProduct, 160, `TACO investigation product="${investigation.product}"`);
    const rawType = JSON.stringify(investigation?.raw || {}).match(/product[_\s-]*type["'\s:=]+(CORTEX\s+XSIAM|XSIAM|CORTEX\s+XDR|XDR|XSOAR|CORTEX\s+CLOUD|PRISMA\s+CLOUD)/i);
    if (rawType) add(normalizeProductKey(rawType[1]), 120, `TACO product_type=${rawType[1]}`);
    for (const f of evidence?.structured_fields || []) {
      if (!/product|technology|platform|service|case\s*type|category|subcategory/i.test(f.label || "")) continue;
      for (const k of productEvidenceMatches(f.value)) add(k, 100, `Case field ${f.label}: ${clip(f.value, 80)}`);
    }
    for (const k of productEvidenceMatches(`${candidate?.details || ""} ${candidate?.text || ""}`)) add(k, 65, "Search result mentions the product");
    for (const k of productEvidenceMatches(evidence?.case_summary_text || "")) add(k, 55, "Case header mentions the product");
    for (const k of productEvidenceMatches(evidence?.jira_ticket_event?.original_text || "")) add(k, 35, "Jira ticket snapshot mentions the product");
    const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
    const [bestKey, best] = ranked[0];
    const margin = best - (ranked[1]?.[1] || 0);
    if (!best) return { key: "", confidence: "LOW", ambiguous: true, reason: "No reliable product signal found.", scores, reasons };
    const confidence = best >= 100 && margin >= 45 ? "HIGH" : best >= 55 && margin >= 25 ? "MEDIUM" : "LOW";
    return { key: bestKey, confidence, ambiguous: confidence === "LOW" || margin < 25, reason: reasons[bestKey][0] || "", scores, reasons };
  }

  // ---------------------------------------------------------------------------
  // Read-only enrichment: Escalation Assistant, Case Files, Verified URL index
  // ---------------------------------------------------------------------------
  function walkObjects(root, visit, maxDepth = 8) {
    const seen = new Set();
    const go = (v, depth) => {
      if (!v || typeof v !== "object" || seen.has(v) || depth > maxDepth) return;
      seen.add(v);
      visit(v);
      for (const child of Array.isArray(v) ? v : Object.values(v)) go(child, depth + 1);
    };
    go(root, 0);
  }
  function firstKey(root, keys) {
    let found;
    walkObjects(root, o => {
      if (found !== undefined) return;
      for (const k of keys) if (o[k] != null && o[k] !== "") { found = o[k]; return; }
    });
    return found;
  }
  function textOf(v, max = 400) {
    if (v == null) return "";
    if (typeof v === "string") return clip(htmlToText(v) || v, max);
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    if (Array.isArray(v)) return clip(v.map(x => textOf(x, 160)).filter(Boolean).join("; "), max);
    const pick = v.summary || v.verdict || v.text || v.description || v.reason || v.assessment || v.value || v.label || v.name;
    return pick ? textOf(pick, max) : clip(JSON.stringify(v), max);
  }

  async function getEscalationAssistantDigest(caseNumber) {
    let listPayload;
    try {
      const r = await requestQuickGet(pilotUrl(`/escalation-assistant/${encodeURIComponent(caseNumber)}`), 15000);
      listPayload = await readJson(r, "Escalation Assistant");
    } catch (err) {
      if (isAbortError(err)) throw err;
      return { available: false, reason: oneLine(err.message).slice(0, 160), text: "" };
    }
    const d = listPayload?.data ?? listPayload;
    assertCaseId(d, caseNumber, "Escalation Assistant");
    let report = null;
    const hasContent = o => firstKey(o, ["validity_verdict", "recommended_category", "checklist", "troubleshooting_gaps"]) !== undefined;
    // Live vNext: { data: { case_id, escalations: [{ id, engine, status, ... }], total } }
    const list = (Array.isArray(d) ? d : d?.escalations || d?.reports || d?.assessments || d?.items || d?.investigations || []).filter(x => x && typeof x === "object");
    const newest = [...list].sort((a, b) => (timestampFromObject(b) || Number(b.id) || 0) - (timestampFromObject(a) || Number(a.id) || 0))[0];
    if (newest?.id != null) {
      try {
        const r = await requestQuickGet(pilotUrl(`/escalation-assistant/${encodeURIComponent(caseNumber)}/report/${encodeURIComponent(newest.id)}`, { engine: normalizeEngine(newest.engine) }), 20000);
        const j = await readJson(r, "Escalation Assistant report");
        report = j?.data ?? j;
        assertCaseId(report, caseNumber, "Escalation Assistant report");
      } catch (err) {
        if (isAbortError(err) || isCaseGuardError(err)) throw err;
      }
    }
    if (!report && hasContent(d)) report = d;
    if (!report || !hasContent(report)) return { available: false, reason: "No Escalation Assistant assessment exists for this case.", text: "" };
    const verdict = textOf(firstKey(report, ["validity_verdict"]), 300);
    const category = textOf(firstKey(report, ["recommended_category"]), 200);
    const checklist = firstKey(report, ["checklist"]);
    const checklistLines = [];
    if (Array.isArray(checklist)) {
      for (const item of checklist.slice(0, 14)) {
        if (!item || typeof item !== "object") { checklistLines.push(`  - ${textOf(item, 140)}`); continue; }
        const name = textOf(item.item || item.name || item.title || item.label || item.check || item.question, 120);
        const st = textOf(item.status || item.result || item.state || item.verdict, 40);
        if (name || st) checklistLines.push(`  - ${name || "check"}: ${st || "n/a"}`);
      }
    } else if (checklist && typeof checklist === "object") {
      for (const [k, v] of Object.entries(checklist).slice(0, 14)) checklistLines.push(`  - ${k}: ${textOf(v?.status ?? v, 60)}`);
    }
    const gaps = firstKey(report, ["troubleshooting_gaps"]);
    const gapLines = (Array.isArray(gaps) ? gaps : gaps ? [gaps] : []).slice(0, 8).map(g => `  - ${textOf(g, 220)}`);
    const similar = textOf(firstKey(report, ["similar_jiras_assessment"]), 600);
    const reasoning = textOf(firstKey(report, ["validity_reasoning"]), 600);
    const lines = [
      `Validity verdict: ${verdict || "not stated"}`,
      reasoning ? `Validity reasoning: ${reasoning}` : "",
      `Recommended category: ${category || "not stated"}`,
      checklistLines.length ? `Checklist status:\n${checklistLines.join("\n")}` : "",
      gapLines.length ? `Troubleshooting gaps:\n${gapLines.join("\n")}` : "",
      similar ? `Similar Jiras assessment: ${similar}` : ""
    ].filter(Boolean);
    return { available: true, verdict, category, reasoning, text: lines.join("\n") };
  }

  function classifyCaseFile(name, type) {
    const n = String(name || "").toLowerCase();
    const t = String(type || "").toLowerCase();
    if (/tenant_and_license_data\.json$/.test(n)) return "Tenant & license data";
    if (/\.har$/.test(n) || /har/.test(t)) return "HAR";
    if (/\.(mp4|webm|mov|avi|mkv)$/.test(n) || /video|recording/.test(t)) return "Recording";
    if (/broker/.test(n) || /broker/.test(t)) return "Broker VM bundle";
    if (/\.(png|jpe?g|gif|bmp|webp)$/.test(n) || /image|screenshot/.test(t)) return "Screenshot";
    if (/\.(tar|tgz|gz|zip|7z)$/.test(n) || /log|bundle/.test(t)) return "Log bundle";
    return "File";
  }
  async function getCaseFilesDigest(caseNumber) {
    let j;
    try {
      const r = await requestQuickGet(pilotUrl(`/case-files/${encodeURIComponent(caseNumber)}`), 20000);
      j = await readJson(r, "Case files");
    } catch (err) {
      if (isAbortError(err)) throw err;
      return { available: false, count: 0, reason: oneLine(err.message).slice(0, 160), text: "", files: [] };
    }
    const d = j?.data ?? j;
    assertCaseId(d, caseNumber, "Case files");
    const files = [];
    const seen = new Set();
    walkObjects(d, o => {
      const name = o.file_name || o.filename || o.name || o.title;
      if (typeof name !== "string" || !name.trim()) return;
      const summary = o.ai_summary || o.summary || o.analysis || o.ai_analysis || o.description || o.insights || o.content_summary;
      if (summary == null && !/\.(har|png|jpe?g|mp4|webm|mov|json|tar|gz|zip|log)$/i.test(name)) return;
      const key = `${name}\u001f${o.id ?? ""}\u001f${o.key ?? o.ref ?? ""}`;
      if (seen.has(key)) return;
      seen.add(key);
      const kind = classifyCaseFile(name, o.kind || o.file_type || o.content_type || o.type || o.category);
      files.push({ name: name.trim(), kind, summary: textOf(summary, kind === "Tenant & license data" ? 600 : 420), at: timestampFromObject(o) });
    });
    if (!files.length) return { available: true, count: 0, text: "", files: [] };
    const priority = { "Tenant & license data": 0, "HAR": 1, "Broker VM bundle": 2, "Recording": 3, "Screenshot": 4, "Log bundle": 5, "File": 6 };
    files.sort((a, b) => (priority[a.kind] - priority[b.kind]) || ((b.at || 0) - (a.at || 0)));
    const shown = files.slice(0, 14);
    const text = shown.map(f => `- [${f.kind}] ${clip(f.name, 90)}: ${f.summary || "no AI summary available"}`).join("\n") +
      (files.length > shown.length ? `\n- (+${files.length - shown.length} more files not listed)` : "");
    return { available: true, count: files.length, text, files };
  }

  // Six reference source categories: Docs (public admin/tech/API guides),
  // KCS (Salesforce knowledge), Confluence (internal runbooks), Slack,
  // Jira (prior engineering issues), Case (prior Salesforce / TACO cases).
  const VERIFIED_URL_KINDS = Object.freeze(["Docs", "KCS", "Confluence", "Slack", "Jira", "Case"]);
  function canonicalVerifiedUrl(raw) {
    const href = safeUrl(raw);
    if (!href) return null;
    let u;
    try { u = new URL(href); } catch (_) { return null; }
    const host = u.hostname.toLowerCase();
    const path = u.pathname;
    let kind = "";
    if (/Knowledge__kav\//i.test(path)) {
      kind = "KCS";
      const m = path.match(/(\/lightning\/r\/Knowledge__kav\/[A-Za-z0-9]{15,18})(?:\/view)?/i);
      if (m) return { kind, url: `${u.origin}${m[1]}/view` };
    } else if (/(^|\.)knowledgebase\.paloaltonetworks\.com$/.test(host)) {
      kind = "KCS";
      const id = u.searchParams.get("id");
      if (id) return { kind, url: `${u.origin}${path}?id=${id}` };
    } else if (/\/lightning\/r\/Case\/500[A-Za-z0-9]{12,15}/i.test(path)) {
      kind = "Case";
      const m = path.match(/(\/lightning\/r\/Case\/500[A-Za-z0-9]{12,15})/i);
      return { kind, url: `${u.origin}${m[1]}/view` };
    } else if (/(^|\.)taco\.paloaltonetworks\.com$/.test(host) && /\/taco\/case\/\d{6,8}/.test(path)) {
      kind = "Case";
      const m = path.match(/(\/taco\/case\/\d{6,8})/);
      return { kind, url: `${u.origin}${m[1]}` };
    } else if (/(^|\.)docs-cortex\.paloaltonetworks\.com$/.test(host) || /(^|\.)docs\.paloaltonetworks\.com$/.test(host) ||
      /(^|\.)cortex-docs\.paloaltonetworks\.com$/.test(host) || /(^|\.)live\.paloaltonetworks\.com$/.test(host)) {
      kind = "Docs";
    } else if (/(^|\.)confluence-dc\.paloaltonetworks\.com$/.test(host) || /confluence/.test(host)) {
      kind = "Confluence";
      const pageId = u.searchParams.get("pageId");
      if (pageId) return { kind, url: `${u.origin}${path}?pageId=${pageId}` };
    } else if (/(^|\.)slack\.com$/.test(host)) {
      kind = "Slack";
    } else if (/jira-dc/.test(host) || /\/browse\/[A-Z]+-\d+/.test(path)) {
      kind = "Jira";
      const m = path.match(/\/browse\/([A-Z][A-Z0-9]+-\d+)/i);
      if (m) return { kind, url: `${u.origin}/browse/${m[1].toUpperCase()}` };
    } else {
      return null;
    }
    return { kind, url: `${u.origin}${path.replace(/\/+$/, "")}` };
  }
  function cleanSourceTitle(originalId) {
    const base = String(originalId || "").split(/[\\/]/).pop() || "";
    return oneLine(base.replace(/\.txt$/i, "").replace(/^kb_/i, "").replace(/[_]+/g, " "));
  }
  function buildVerifiedUrlIndex(report, max = 30) {
    const map = new Map();
    const add = (raw, title, score, origin) => {
      const c = canonicalVerifiedUrl(raw);
      if (!c) return;
      const s = Number(score);
      const prev = map.get(c.url);
      const sc = Number.isFinite(s) ? s : 0;
      if (!prev) map.set(c.url, { ...c, title: oneLine(title || "").slice(0, 140), score: sc, hits: 1, origin });
      else {
        prev.hits++;
        if (sc > prev.score) prev.score = sc;
        if (!prev.title && title) prev.title = oneLine(title).slice(0, 140);
      }
    };
    for (const call of Array.isArray(report?.call_history) ? report.call_history : []) {
      const chunks = call?.metadata?.chunk_scoring?.chunks;
      if (!Array.isArray(chunks)) continue;
      for (const ch of chunks) {
        if (!ch || typeof ch !== "object") continue;
        let url = ch.url || ch.source_url || ch.link || ch.metadata?.url || ch.metadata?.source_url;
        const originalId = ch.original_id ?? ch.metadata?.original_id ?? "";
        const collection = String(ch.collection ?? ch.metadata?.collection ?? "").toLowerCase();
        if (!url && collection === "jira" && /^[A-Za-z][A-Za-z0-9]+-\d+$/.test(String(originalId).trim())) {
          url = `${JIRA_BROWSE}${String(originalId).trim().toUpperCase()}`;
        }
        const title = ch.title || ch.metadata?.title || ch.source_title || cleanSourceTitle(originalId);
        const score = ch.score ?? ch.relevance_score ?? ch.rerank_score ?? ch.similarity;
        add(url, title, score, "chunk");
      }
    }
    for (const c of report?.result?.citations || report?.citations || []) {
      if (!c) continue;
      if (typeof c === "string") { add(c, "", 0.5, "citation"); continue; }
      add(c.url || c.link || c.source_url, c.title || cleanSourceTitle(c.original_id), 0.5, "citation");
    }
    return [...map.values()]
      .sort((a, b) => (b.score - a.score) || (b.hits - a.hits))
      .slice(0, max);
  }
  // Optional compact pointer list for prompts: KCS/Docs/Confluence/Slack only,
  // at most 8 lines and 600 characters. Returns "" when there is nothing to add.
  function verifiedUrlPromptBlock(index, maxLines = 8, maxChars = 750) {
    const lines = [];
    let used = 0;
    for (const x of index || []) {
      if (lines.length >= maxLines) break;
      if (!["KCS", "Docs", "Confluence", "Slack"].includes(x.kind)) continue;
      const line = `- ${x.kind}: ${x.title ? `${oneLine(x.title).slice(0, 50)} — ` : ""}${x.url}`;
      if (used + line.length + 1 > maxChars) continue;
      lines.push(line);
      used += line.length + 1;
    }
    return lines.length ? `TACO-RETRIEVED URL POINTERS (not independently verified; use exact URLs only after checking their content)\n${lines.join("\n")}\n\n` : "";
  }
  async function collectEnrichment(caseNumber, report, { onProgress = () => {} } = {}) {
    onProgress("Reading Escalation Assistant, case files and TACO-retrieved URL pointers…");
    const [esc, files] = await Promise.all([
      getEscalationAssistantDigest(caseNumber).catch(err => { if (isAbortError(err) || isCaseGuardError(err)) throw err; return { available: false, text: "", reason: err.message }; }),
      getCaseFilesDigest(caseNumber).catch(err => { if (isAbortError(err) || isCaseGuardError(err)) throw err; return { available: false, count: 0, text: "", files: [], reason: err.message }; })
    ]);
    return { escalation: esc, caseFiles: files, verifiedUrls: buildVerifiedUrlIndex(report) };
  }

  // ---------------------------------------------------------------------------
  // Case Chat (follow-up) transport — engine-aware, staggered POST, backoff
  // ---------------------------------------------------------------------------
  function isTransientCaseChatAnswer(answer) {
    const a = cleanText(answer);
    return a.length < 700 && /temporary (?:system )?error|please try again|something went wrong|service (?:is )?unavailable|internal server error|rate limit/i.test(a);
  }
  function isRetryableSubmissionError(err) {
    if (err?.status) return err.status === 403 || err.status === 408 || err.status === 425 || err.status === 429 || err.status >= 500;
    return transientNetworkError(err) || /CSRF|temporarily unavailable|timeout/i.test(String(err?.message || ""));
  }
  async function withPostGate(fn) {
    const previous = RUNTIME.postGate;
    let release;
    RUNTIME.postGate = new Promise(resolve => { release = resolve; });
    try {
      await previous;
      const wait = RUNTIME.lastPostAt + RUNTIME.postStaggerMs - Date.now();
      if (wait > 0) await sleep(wait);
      RUNTIME.lastPostAt = Date.now();
      return await fn();
    } finally {
      release();
    }
  }
  // Both standalone tools share the same per-tab generation semaphore.
  // A worker setting of 10 or All never permits more than two active Case Chats.
  function caseChatSharedGate() {
    const key = "__xsupV2SharedCaseChatGate";
    const g = window[key];
    if (g && typeof g.active === "number") return g;
    const created = { active: 0, limit: 2 };
    window[key] = created;
    return created;
  }
  async function acquireGenerationSlot(onProgress, label) {
    const gate = caseChatSharedGate();
    let announced = false;
    while (gate.active >= gate.limit || RUNTIME.generationActive >= RUNTIME.generationLimit) {
      assertRunning();
      if (!announced) { onProgress?.(`${label}: waiting for a Case Chat slot (${gate.active}/${gate.limit} across both tools)…`); announced = true; }
      await sleep(400);
    }
    assertRunning();
    gate.active++;
    RUNTIME.generationActive++;
    const epoch = RUNTIME.epoch;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      gate.active = Math.max(0, gate.active - 1);
      if (epoch === RUNTIME.epoch) RUNTIME.generationActive = Math.max(0, RUNTIME.generationActive - 1);
    };
  }

  function followupUrl(caseNumber, suffix, params) {
    return pilotUrl(`/investigation/${encodeURIComponent(caseNumber)}/followup${suffix}`, params);
  }
  async function getFollowupHistory(caseNumber, investigationId, engine, { quick = true } = {}) {
    const e = normalizeEngine(engine);
    const url = followupUrl(caseNumber, "", { investigation_id: investigationId, engine: e });
    const r = quick ? await requestQuickGet(url) : await request(url);
    const j = await readJson(r, "Case Chat history");
    const d = j?.data ?? j;
    assertCaseId(d, caseNumber, `Case Chat history #${investigationId}`);
    return d;
  }
  function collectFollowupHistoryItems(payload) {
    const found = new Map();
    walkObjects(payload, v => {
      const looks = typeof v.question === "string" || typeof v.answer === "string";
      const rawId = v.followup_id ?? (looks ? v.id : null);
      if (rawId == null || !/^\d+$/.test(String(rawId)) || !looks) return;
      if (v.case_id != null && payload?.case_id != null && String(normalizeCaseNumber(v.case_id)) !== String(normalizeCaseNumber(payload.case_id))) return;
      const item = {
        id: Number(rawId),
        question: typeof v.question === "string" ? v.question : "",
        answer: typeof v.answer === "string" ? v.answer : "",
        status: String(v.status || "").toLowerCase(),
        case_id: v.case_id ?? null,
        created_at: v.created_at || v.createdAt || "",
        updated_at: v.updated_at || v.updatedAt || "",
        completed_at: v.completed_at || v.completedAt || ""
      };
      const prev = found.get(item.id);
      if (!prev || (item.answer.length + item.question.length) > (prev.answer.length + prev.question.length)) found.set(item.id, item);
    }, 10);
    return [...found.values()];
  }
  function followupTimestamp(item) {
    return timestampFromObject({ completed_at: item?.completed_at, updated_at: item?.updated_at, created_at: item?.created_at });
  }
  function sortFollowupsNewest(items) {
    return [...items].sort((a, b) => ((followupTimestamp(b) || 0) - (followupTimestamp(a) || 0)) || (b.id - a.id));
  }
  function findFollowupInHistory(payload, question, excluded = null) {
    const ex = excluded instanceof Set ? excluded : new Set();
    const target = String(question || "").trim();
    const hit = sortFollowupsNewest(collectFollowupHistoryItems(payload)).find(x => x.question.trim() === target && !ex.has(x.id));
    return hit ? hit.id : null;
  }
  function extractFollowupId(payload) {
    let id = null;
    walkObjects(payload, v => {
      if (id) return;
      if (v.followup_id != null && /^\d+$/.test(String(v.followup_id))) { id = Number(v.followup_id); return; }
      if (String(v.status || "").toLowerCase() === "completed") {
        for (const k of ["result", "id"]) {
          if (v[k] != null && /^\d+$/.test(String(v[k])) && v.task_id == null) { id = Number(v[k]); return; }
        }
      }
    });
    if (!id && typeof payload === "string") {
      const m = payload.match(/followup[_-]?id\D{0,20}(\d+)/i) || payload.match(/\/followup\/status\/(\d+)/i);
      if (m) id = Number(m[1]);
    }
    return id;
  }
  // Readable backend detail; FastAPI-style `detail` can be an array or object.
  function backendDetailText(j) {
    const v = j?.detail || j?.data?.error_message || j?.error || j?.error_message;
    return v ? (typeof v === "string" ? v : JSON.stringify(v)) : "unknown error";
  }
  function caseChatError(prefix, payload) {
    const detail = backendDetailText(payload);
    const err = new Error(`${prefix}: ${detail}`);
    err.caseChatFailure = true;
    err.payload = payload;
    // The 422 code can sit in a different field than the most specific detail.
    const codes = JSON.stringify([payload?.detail, payload?.error, payload?.error_message, payload?.data?.error, payload?.data?.error_message]);
    if (Number(payload?.status_code) === 422 || /\(422\)|\b(?:HTTP|status(?:[ _]code)?|error)["\s:=]*422\b/i.test(codes)) err.status = 422;
    return err;
  }
  // fujin accepts investigation_id as a string on /followup; volundr takes an integer.
  function followupIdType(engine) {
    return normalizeEngine(engine) === "fujin" ? "string" : "number";
  }
  async function postFollowupOnce(caseNumber, investigationId, engine, question, idType = followupIdType(engine)) {
    const e = normalizeEngine(engine);
    const r = await request(followupUrl(caseNumber, "", { engine: e }), {
      method: "POST",
      body: JSON.stringify({ question, investigation_id: idType === "string" ? String(investigationId) : jsonInvestigationId(investigationId), engine: e || undefined })
    });
    const j = await readJsonLenient(r);
    if (j?.success === false || (j?.error && !j?.task_id && !j?.data)) throw caseChatError("Case Chat submission rejected", j);
    const d = j?.data ?? j;
    if (d && typeof d === "object") assertCaseId(d, caseNumber, "Case Chat submission");
    return j;
  }
  async function submitFollowupWithBackoff(caseNumber, investigationId, engine, question, baseline, onProgress, label, idType) {
    let lastErr = null;
    for (let attempt = 1; attempt <= RUNTIME.postMaxRetries + 1; attempt++) {
      assertRunning();
      try {
        return await withPostGate(() => postFollowupOnce(caseNumber, investigationId, engine, question, idType));
      } catch (err) {
        if (isAbortError(err) || isCaseGuardError(err) || !isRetryableSubmissionError(err)) throw err;
        lastErr = err;
        // The server may have accepted the prompt before the connection broke.
        try {
          await sleep(1200);
          const history = await getFollowupHistory(caseNumber, investigationId, engine);
          const recovered = findFollowupInHistory(history, question, baseline);
          if (recovered) {
            onProgress?.(`${label}: recovered accepted Case Chat #${recovered} from history.`);
            return { followup_id: recovered, recovered_from_history: true };
          }
        } catch (hErr) { if (isAbortError(hErr) || isCaseGuardError(hErr)) throw hErr; }
        if (attempt > RUNTIME.postMaxRetries) break;
        const backoff = Math.min(30000, 2000 * (2 ** (attempt - 1))) + Math.floor(Math.random() * 900);
        onProgress?.(`${label}: TACopilot returned ${err.status ? `HTTP ${err.status}` : "a network error"} · retry ${attempt}/${RUNTIME.postMaxRetries} in ${Math.round(backoff / 1000)}s…`);
        await sleep(backoff);
      }
    }
    throw lastErr || new Error(`${label}: Case Chat submission failed.`);
  }
  async function waitForFollowupId(caseNumber, investigationId, engine, taskId, question, baseline, onProgress, label) {
    const deadline = Date.now() + CHAT_TIMEOUT_MS;
    const e = normalizeEngine(engine);
    let poll = 0;
    while (Date.now() < deadline) {
      assertRunning();
      poll++;
      try {
        const r = await requestQuickGet(pilotUrl(`/investigation/task/${encodeURIComponent(taskId)}`, { engine: e }), CASECHAT_POLL_TIMEOUT_MS);
        const j = await readJsonLenient(r);
        if (j?.success === false) throw caseChatError("Case Chat task rejected", j);
        const id = extractFollowupId(j);
        if (id) return id;
        const st = String((j?.data || j)?.status || "").toLowerCase();
        if (st === "failed" || st === "error") throw caseChatError("Case Chat task failed", j);
      } catch (err) {
        if (isAbortError(err) || err.caseChatFailure || err.status === 422) throw err;
      }
      if (poll % 3 === 0) {
        try {
          const history = await getFollowupHistory(caseNumber, investigationId, engine);
          const id = findFollowupInHistory(history, question, baseline);
          if (id) return id;
        } catch (err) { if (isAbortError(err) || isCaseGuardError(err)) throw err; }
      }
      onProgress?.(`${label}: waiting for Case Chat task · poll ${poll}`);
      await sleep(3000);
    }
    throw new Error(`${label}: timed out waiting for the Case Chat follow-up ID.`);
  }
  async function getFollowupStatus(caseNumber, followupId, engine) {
    const r = await requestQuickGet(followupUrl(caseNumber, `/status/${encodeURIComponent(followupId)}`, { engine: normalizeEngine(engine) }), CASECHAT_POLL_TIMEOUT_MS);
    const j = await readJson(r, "Case Chat status");
    const d = j?.data ?? {};
    assertCaseId(d, caseNumber, `Case Chat #${followupId}`);
    return { status: String(d.status || "").toLowerCase(), answer: typeof d.answer === "string" ? d.answer : "", error: d.error_message || "", raw: d };
  }
  async function waitForFollowup(caseNumber, followupId, engine, onProgress, label) {
    const deadline = Date.now() + CHAT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      assertRunning();
      let s = null;
      try { s = await getFollowupStatus(caseNumber, followupId, engine); } catch (err) {
        if (isAbortError(err) || isCaseGuardError(err)) throw err;
      }
      if (s?.status === "completed") return s.answer || "";
      if (s?.status === "failed" || s?.status === "error") throw caseChatError(`${label}: Case Chat #${followupId} failed`, s.raw);
      onProgress?.(`${label}: Case Chat #${followupId} ${s?.status || "waiting"}…`);
      await sleep(3000);
    }
    throw new Error(`${label}: timed out waiting for Case Chat #${followupId}.`);
  }
  async function runCaseChatPrompt({ caseNumber, investigationId, engine, question, label = "Case Chat", forceFresh = false, onProgress = () => {} }) {
    if (!caseNumber || !investigationId) throw new Error(`${label}: TACO investigation is not available.`);
    let history = null;
    try { history = await getFollowupHistory(caseNumber, investigationId, engine); } catch (err) {
      if (isAbortError(err) || isCaseGuardError(err)) throw err;
    }
    const target = String(question).trim();
    const sameQuestion = history ? collectFollowupHistoryItems(history).filter(x => x.question.trim() === target) : [];
    if (!forceFresh) {
      const done = sortFollowupsNewest(sameQuestion).find(x => x.status === "completed" && cleanText(x.answer) && !isTransientCaseChatAnswer(x.answer));
      if (done) {
        onProgress(`${label}: reused identical completed Case Chat #${done.id}.`);
        return { answer: done.answer, followupId: done.id, investigationId, engine, reused: true };
      }
    }
    const baseline = new Set(sameQuestion.map(x => x.id));
    const release = await acquireGenerationSlot(onProgress, label);
    try {
      let idType = followupIdType(engine);
      let alternateTried = false;
      let transientRetried = false;
      while (true) {
        try {
          const submit = await submitFollowupWithBackoff(caseNumber, investigationId, engine, question, baseline, onProgress, label, idType);
          const directId = extractFollowupId(submit);
          const taskId = submit?.task_id ?? submit?.data?.task_id;
          if (!directId && !taskId) throw new Error(`${label}: TACopilot did not return task_id or followup_id.`);
          const followupId = directId || await waitForFollowupId(caseNumber, investigationId, engine, taskId, question, baseline, onProgress, label);
          baseline.add(followupId);
          onProgress(`${label}: Case Chat #${followupId} generating…`);
          const answer = await waitForFollowup(caseNumber, followupId, engine, onProgress, label);
          if (!cleanText(answer)) throw new Error(`${label}: Case Chat returned an empty answer.`);
          if (isTransientCaseChatAnswer(answer)) throw Object.assign(new Error(`${label}: Case Chat returned a temporary error answer.`), { transientAnswer: true });
          return { answer, followupId, investigationId, engine, reused: false };
        } catch (err) {
          if (isAbortError(err) || isCaseGuardError(err)) throw err;
          if (err.status === 422) {
            console.warn(`[${APP_TITLE}] ${label}: Case Chat returned 422 · question.length=${question.length} · investigation_id sent as ${idType} · backend response: ${err.payload ? JSON.stringify(err.payload) : err.body || err.message}`);
            if (alternateTried || !/^\d+$/.test(String(investigationId))) throw err;
            alternateTried = true;
            idType = idType === "string" ? "number" : "string";
            onProgress(`${label}: Case Chat returned 422 · retrying once with investigation_id as a ${idType}…`);
            // Exclude the rejected record so history recovery cannot pick it up.
            try {
              const rejected = await getFollowupHistory(caseNumber, investigationId, engine);
              for (const x of collectFollowupHistoryItems(rejected)) if (x.question.trim() === target) baseline.add(x.id);
            } catch (hErr) { if (isAbortError(hErr) || isCaseGuardError(hErr)) throw hErr; }
            continue;
          }
          const retryable = err.transientAnswer || isRetryableSubmissionError(err) || /task failed|timed out/i.test(err.message);
          if (transientRetried || !retryable) throw err;
          transientRetried = true;
          onProgress(`${label}: temporary failure (${oneLine(err.message).slice(0, 90)}) · retrying once…`);
          await sleep(2500);
        }
      }
    } finally {
      release();
    }
  }

  // ---------------------------------------------------------------------------
  // META markers + cross-investigation Case Chat scan
  // ---------------------------------------------------------------------------
  function tokenValue(value) {
    return String(value ?? "").replace(/\s+/g, "_").replace(/[^A-Za-z0-9_.:\/-]/g, "").slice(0, 160) || "none";
  }
  function buildReuseMarker(meta) {
    return `${REUSE_META_PREFIX} ${Object.entries(meta || {})
      .filter(([, v]) => v !== undefined && v !== null && v !== "")
      .map(([k, v]) => `${k}=${tokenValue(v)}`).join(" ")}`;
  }
  function appendReuseMarker(prompt, meta) {
    if (!meta || !normalizeEngine(meta.engine)) throw new Error("META marker requires engine=.");
    return `${String(prompt || "").trim()}\n\n${buildReuseMarker(meta)}`;
  }
  function parseReuseMarker(question) {
    const q = String(question || "");
    const idx = q.lastIndexOf(REUSE_META_PREFIX);
    if (idx < 0) return null;
    const line = q.slice(idx + REUSE_META_PREFIX.length).split(/\r?\n/, 1)[0];
    const out = {};
    for (const m of line.matchAll(/([A-Za-z][A-Za-z0-9_]*)=(\S+)/g)) out[m[1]] = m[2];
    return Object.keys(out).length ? out : null;
  }
  function classifyCaseChatFollowup(item) {
    const q = String(item?.question || "").trim();
    const meta = parseReuseMarker(q);
    const t = String(meta?.type || "").toLowerCase();
    if (t) return t;
    const head = q.slice(0, 600);
    if (/^XSUP\s+RETROSPECTIVE\s+AUDIT/i.test(head)) return "audit";
    if (/^KNOWLEDGE\s+(?:ENRICHMENT|ARTIFACT\s+GENERATION)|^KCS\s+GENERATOR\s+—\s+DRAFT/i.test(head)) return "kcs_draft";
    if (/^KNOWLEDGE\s+QUALITY\s+(?:REVIEW|REPAIR)|^KCS\s+GENERATOR\s+—\s+(?:QUALITY|REPAIR)/i.test(head)) return "kcs";
    return "other";
  }
  // Scan every investigation (both engines) that has Case Chat history,
  // newest first. `accept(item, investigation, meta)` returns a truthy value
  // (validation result) to stop the scan. Cross-engine safety: a META marker
  // that names a different inv/engine than the history it was read from is ignored.
  async function scanCaseChatHistory(caseNumber, investigations, { types = [], accept = () => true, maxInvestigations = 10, onProgress = () => {} } = {}) {
    const wanted = new Set(types.map(x => String(x).toLowerCase()));
    const candidates = sortInvestigationsNewest(investigations)
      .filter(i => i.followup_count == null || i.followup_count > 0)
      .slice(0, maxInvestigations);
    const skipped = [];
    for (const inv of candidates) {
      assertRunning();
      onProgress(`Scanning Case Chat on TACO #${inv.id}…`);
      let history;
      try { history = await getFollowupHistory(caseNumber, inv.id, inv.engine); } catch (err) {
        if (isAbortError(err)) throw err;
        skipped.push(`#${inv.id} ${inv.engine}: ${isCaseGuardError(err) ? "case_id mismatch" : "history unavailable"}`);
        continue;
      }
      for (const item of sortFollowupsNewest(collectFollowupHistoryItems(history))) {
        if (item.status !== "completed" || !cleanText(item.answer) || isTransientCaseChatAnswer(item.answer)) continue;
        const kind = classifyCaseChatFollowup(item);
        if (wanted.size && !wanted.has(kind)) continue;
        const meta = parseReuseMarker(item.question) || {};
        if (meta.inv && String(meta.inv) !== String(inv.id)) continue;
        if (meta.engine && inv.engine && normalizeEngine(meta.engine) !== inv.engine) continue;
        if (meta.case && String(normalizeCaseNumber(meta.case)) !== String(normalizeCaseNumber(caseNumber))) continue;
        const verdict = accept(item, inv, meta, kind);
        if (verdict && verdict.ok !== false) return { item, investigation: inv, meta, kind, verdict, skipped };
        if (verdict && verdict.reason) skipped.push(`#${item.id}: ${verdict.reason}`);
      }
    }
    return { item: null, skipped };
  }

  // ---------------------------------------------------------------------------
  // Safe Markdown -> HTML
  // ---------------------------------------------------------------------------
  function renderInlineMarkdown(raw, options = {}) {
    let s = String(raw ?? "");
    const links = [];
    const codes = [];
    const refIds = options.sourceRefIds instanceof Set ? options.sourceRefIds : null;
    const linkRefs = options.linkSourceRefs !== false;
    const caseNumber = options.caseNumber || "";
    const sfdcUrl = options.sfdcUrl || "";
    // Backtick-wrapped standalone URLs (`https://…`) must stay clickable.
    s = s.replace(/`\s*(https?:\/\/[^\s`<>"']+)\s*`/g, "$1");
    s = s.replace(/`([^`\n]+)`/g, (_, code) => { codes.push(`<code>${escapeHtml(decodeHtmlEntities(/^\*\*[^*]+\*\*$/.test(code) ? code.slice(2, -2) : code))}</code>`); return `@@X2C${codes.length - 1}@@`; });
    const protect = (url, label, suffix = "", cls = "") => {
      const clean = safeUrl(url);
      if (!clean) return null;
      links.push(`<a${cls ? ` class="${cls}"` : ""} href="${escapeHtml(clean)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>${escapeHtml(suffix)}`);
      return `@@X2L${links.length - 1}@@`;
    };
    let out = "";
    for (let i = 0; i < s.length;) {
      if (s[i] !== "[") { out += s[i++]; continue; }
      let depth = 0, close = -1;
      for (let j = i; j < s.length; j++) {
        if (s[j] === "[") depth++;
        else if (s[j] === "]" && --depth === 0) { close = j; break; }
      }
      if (close < 0 || s[close + 1] !== "(") { out += s[i++]; continue; }
      let pd = 1, end = -1;
      for (let k = close + 2; k < s.length; k++) {
        if (s[k] === "(") pd++;
        else if (s[k] === ")" && --pd === 0) { end = k; break; }
      }
      const url = end > 0 ? s.slice(close + 2, end).trim() : "";
      if (end < 0 || !/^https?:\/\//i.test(url) || /\s/.test(url)) { out += s[i++]; continue; }
      const token = protect(url, s.slice(i + 1, close));
      out += token || s.slice(i, end + 1);
      i = end + 1;
    }
    s = out;
    const refToken = key => {
      if (!linkRefs || !refIds || !refIds.has(key)) return `[${key}]`;
      links.push(`<a class="x2-ref" href="#x2-src-${escapeHtml(key)}" title="Source ${escapeHtml(key)}">[${escapeHtml(key)}]</a>`);
      return `@@X2L${links.length - 1}@@`;
    };
    s = s.replace(/\[((?:R\d+\s*(?:[,;]\s*R\d+)+))\]/gi, (_, g) => (g.match(/R\d+/gi) || []).map(k => refToken(k.toUpperCase())).join(""));
    s = s.replace(/\[R(\d+)\]/g, (_, n) => refToken(`R${n}`));
    s = s.replace(/https?:\/\/[^\s<>"'`]+/g, url => {
      let core = url, trail = "";
      while (/[.,;:!?]$/.test(core)) { trail = core.slice(-1) + trail; core = core.slice(0, -1); }
      while (core.endsWith(")") && (core.match(/\(/g) || []).length < (core.match(/\)/g) || []).length) { trail = ")" + trail; core = core.slice(0, -1); }
      return protect(core, core, trail) || url;
    });
    s = s.replace(/\bXSUP-\d+\b/gi, key => protect(`${JIRA_BROWSE}${key.toUpperCase()}`, key.toUpperCase()) || key);
    if (caseNumber && sfdcUrl) s = s.replace(new RegExp(`\\b${escapeRegExp(caseNumber)}\\b`, "g"), c => protect(sfdcUrl, c) || c);
    s = escapeHtml(s)
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/__([^_]+)__/g, "<strong>$1</strong>")
      .replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    s = s.replace(/@@X2L(\d+)@@/g, (_, i) => links[Number(i)] || "");
    s = s.replace(/@@X2C(\d+)@@/g, (_, i) => codes[Number(i)] || "");
    return s;
  }
  function safeMarkdownToHtml(markdown, options = {}) {
    const lines = sanitizeGeneratedText(String(markdown || "")).replace(/\r/g, "").split("\n");
    const out = [];
    const stack = [];
    let inCode = false, codeLang = "", codeLines = [], codeIndent = 0;
    const indentOf = raw => raw.replace(/\t/g, "  ").match(/^\s*/)[0].length;
    const listToken = line => {
      let m = line.match(/^(\s*)[-*+]\s+(.+)$/);
      if (m) return { type: "ul", indent: indentOf(m[1]), body: m[2] };
      m = line.match(/^(\s*)(\d+)[.)]\s+(.+)$/);
      return m ? { type: "ol", indent: indentOf(m[1]), body: m[3], number: Number(m[2]) } : null;
    };
    const closeLevel = () => { const l = stack.pop(); if (l) { if (l.liOpen) out.push("</li>"); out.push(`</${l.type}>`); } };
    const closeLists = () => { while (stack.length) closeLevel(); };
    const openList = t => { out.push(`<${t.type}${t.type === "ol" && t.number > 1 ? ` start="${t.number}"` : ""}>`); stack.push({ type: t.type, indent: t.indent, liOpen: false }); };
    const cells = raw => {
      let v = String(raw || "").trim();
      if (!v.includes("|")) return [];
      if (v.startsWith("|")) v = v.slice(1);
      if (v.endsWith("|")) v = v.slice(0, -1);
      return v.split(/(?<!\\)\|/).map(x => x.replace(/\\\|/g, "|").trim());
    };
    const isSep = raw => { const c = cells(raw); return c.length > 0 && c.every(x => /^:?-{3,}:?$/.test(x)); };
    const inline = t => renderInlineMarkdown(t, options);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const fence = line.match(/^\s*```([A-Za-z0-9_+.-]*)\s*$/);
      if (fence) {
        if (inCode) {
          out.push(`<pre><code${codeLang ? ` class="language-${escapeHtml(codeLang)}"` : ""}>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
          inCode = false; codeLines = []; codeLang = ""; codeIndent = 0;
        } else {
          // An indented fenced code block belongs to the current list item.
          const ind = indentOf(line);
          if (!stack.length || ind <= stack[stack.length - 1].indent) closeLists();
          inCode = true; codeLang = fence[1] || ""; codeIndent = ind;
        }
        continue;
      }
      if (inCode) {
        // Remove only the list indentation, retaining deliberate code alignment.
        codeLines.push(line.slice(Math.min(codeIndent, indentOf(line))));
        continue;
      }
      const t = line.trim();
      if (!t) {
        let next = "";
        for (let j = i + 1; j < lines.length; j++) if (lines[j].trim()) { next = lines[j]; break; }
        // Keep list context when the next paragraph/code belongs to this item.
        if (stack.length && (listToken(next) || (next.trim() && indentOf(next) > stack[stack.length - 1].indent))) continue;
        closeLists();
        continue;
      }
      const head = cells(line);
      if (head.length && i + 1 < lines.length && isSep(lines[i + 1])) {
        closeLists();
        const rows = [];
        i++;
        while (i + 1 < lines.length && lines[i + 1].trim() && lines[i + 1].includes("|") && !isSep(lines[i + 1])) { rows.push(cells(lines[++i])); }
        out.push(`<div class="x2-table-wrap"><table><thead><tr>${head.map(h => `<th>${inline(h)}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${head.map((_, k) => `<td>${inline(r[k] || "")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
        continue;
      }
      const tok = listToken(line);
      if (tok) {
        while (stack.length && tok.indent < stack[stack.length - 1].indent) closeLevel();
        let top = stack[stack.length - 1];
        if (!top) openList(tok);
        else if (tok.indent > top.indent) { if (!top.liOpen) { out.push("<li>"); top.liOpen = true; } openList(tok); }
        else if (tok.type !== top.type) { closeLevel(); openList(tok); }
        else if (top.liOpen) { out.push("</li>"); top.liOpen = false; }
        out.push(`<li>${inline(tok.body)}`);
        stack[stack.length - 1].liOpen = true;
        continue;
      }
      // Indented text following an ordered item is a continuation, not a new
      // top-level paragraph. Preserve semantic <ol><li> structure for KCS.
      const continuation = stack.length && indentOf(line) > stack[stack.length - 1].indent;
      if (!continuation) closeLists();
      let m;
      if (continuation) { out.push(`<p>${inline(line.trim())}</p>`); continue; }
      if ((m = line.match(/^(#{1,4})\s+(.+)$/))) { const lv = m[1].length; out.push(`<h${lv}>${inline(m[2])}</h${lv}>`); continue; }
      if ((m = line.match(/^\s*>\s?(.*)$/))) { out.push(`<blockquote>${inline(m[1])}</blockquote>`); continue; }
      if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) { out.push("<hr>"); continue; }
      out.push(`<p>${inline(line)}</p>`);
    }
    if (inCode) out.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
    closeLists();
    return out.join("\n");
  }

  // ---------------------------------------------------------------------------
  // Storage: in-memory folder handle, browser download fallback, stored ZIP
  // ---------------------------------------------------------------------------
  const STORAGE = { dirHandle: null, dirName: "" };
  function storageLabel() {
    return STORAGE.dirHandle ? `Folder: ${STORAGE.dirName}` : "Downloads";
  }
  async function chooseSaveFolder() {
    if (typeof window.showDirectoryPicker !== "function") throw new Error("This browser does not support folder selection; files will go to Downloads.");
    const handle = await window.showDirectoryPicker({ id: APP_ID, mode: "readwrite" });
    STORAGE.dirHandle = handle;
    STORAGE.dirName = handle.name || "selected folder";
    return STORAGE.dirName;
  }
  function browserDownload(filename, content, mime = "text/html;charset=utf-8") {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    try { a.click(); } finally {
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 120000);
    }
    // A synthetic click cannot certify that Chrome has written a file.
    return { saved: false, requested: true, where: "browser Downloads (unconfirmed)" };
  }
  function showManualDownloadLink(filename, content, mime = "text/html;charset=utf-8") {
    // A visible, real-click anchor is the fallback for managed browsers where
    // native save pickers or programmatic downloads are restricted.
    if (!UI.root || !document?.createElement) return false;
    const zoneId = `${APP_ID}-manual-downloads`;
    let zone = document.getElementById(zoneId);
    if (!zone) {
      zone = document.createElement("div");
      zone.id = zoneId;
      zone.setAttribute("role", "status");
      zone.style.cssText = "position:fixed;bottom:65px;right:20px;z-index:2147483647;max-width:440px;padding:12px 14px;border-radius:10px;border:2px solid #065f46;background:#fff;color:#10231d;box-shadow:0 8px 30px #0005;font-size:13px;display:grid;gap:7px";
      UI.root.appendChild(zone);
    }
    const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const line = document.createElement("div");
    line.style.cssText = "display:flex;gap:8px;align-items:center";
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.textContent = `Click to save ${filename}`;
    a.style.cssText = "color:#065f46;font-weight:750;text-decoration:underline;overflow-wrap:anywhere";
    const close = document.createElement("button");
    close.textContent = "×";
    close.title = "Dismiss download link";
    close.style.cssText = "cursor:pointer;border:1px solid #ccc;background:white;border-radius:4px";
    const remove = () => { line.remove(); URL.revokeObjectURL(url); if (!zone.children.length) zone.remove(); };
    close.addEventListener("click", remove, { once: true });
    line.append(a, close);
    zone.appendChild(line);
    setTimeout(remove, 10 * 60 * 1000);
    return true;
  }
  async function saveArtifact(filename, content, mime = "text/html;charset=utf-8", { manual = false } = {}) {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
    if (STORAGE.dirHandle) {
      try {
        let perm = "granted";
        if (typeof STORAGE.dirHandle.queryPermission === "function") {
          perm = await STORAGE.dirHandle.queryPermission({ mode: "readwrite" });
          if (perm !== "granted" && typeof STORAGE.dirHandle.requestPermission === "function") perm = await STORAGE.dirHandle.requestPermission({ mode: "readwrite" });
        }
        if (perm === "granted") {
          const fh = await STORAGE.dirHandle.getFileHandle(filename, { create: true });
          const w = await fh.createWritable();
          try { await w.write(blob); await w.close(); } catch (err) { try { await w.abort?.(); } catch (_) {} throw err; }
          return { saved: true, requested: false, where: STORAGE.dirName };
        }
      } catch (err) {
        console.warn(`[${APP_TITLE}] folder write failed; offering browser download`, err);
      }
    }
    // Manual use is a direct browser gesture: prefer the native cross-platform
    // Save dialog when supported (macOS/Windows). This confirms actual bytes.
    if (manual && typeof window.showSaveFilePicker === "function") {
      const ext = filename.toLowerCase().endsWith(".zip") ? ".zip" : ".html";
      const type = ext === ".zip" ? "application/zip" : "text/html";
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: filename, types: [{ description: ext === ".zip" ? "ZIP archive" : "HTML report", accept: { [type]: [ext] } }] });
        const writer = await handle.createWritable();
        try { await writer.write(blob); await writer.close(); } catch (err) { try { await writer.abort?.(); } catch (_) {} throw err; }
        return { saved: true, requested: false, where: "selected file" };
      } catch (err) {
        if (err?.name === "AbortError") throw err; // user intentionally cancelled
        console.warn(`[${APP_TITLE}] native Save As unavailable; using visible fallback link`, err);
        if (showManualDownloadLink(filename, blob, mime)) return { saved: false, requested: true, linkReady: true, where: "visible download link" };
      }
    }
    const requested = browserDownload(filename, blob, mime);
    if (manual) requested.linkReady = showManualDownloadLink(filename, blob, mime);
    return requested;
  }

  function zipCrc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
      crc ^= bytes[i];
      for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function makeStoredZip(files) {
    const enc = new TextEncoder();
    const le16 = v => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v >>> 0, true); return b; };
    const le32 = v => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); return b; };
    const cat = parts => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
    const d = new Date();
    const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
    const dosDate = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const local = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(String(f.name || "artifact.html"));
      const data = f.content instanceof Uint8Array ? f.content : enc.encode(String(f.content || ""));
      const crc = zipCrc32(data);
      const lh = cat([le32(0x04034b50), le16(20), le16(0x0800), le16(0), le16(dosTime), le16(dosDate), le32(crc), le32(data.length), le32(data.length), le16(name.length), le16(0), name]);
      local.push(lh, data);
      central.push(cat([le32(0x02014b50), le16(20), le16(20), le16(0x0800), le16(0), le16(dosTime), le16(dosDate), le32(crc), le32(data.length), le32(data.length), le16(name.length), le16(0), le16(0), le16(0), le16(0), le32(0), le32(offset), name]));
      offset += lh.length + data.length;
    }
    const c = cat(central), l = cat(local);
    const eocd = cat([le32(0x06054b50), le16(0), le16(0), le16(files.length), le16(files.length), le32(c.length), le32(l.length), le16(0)]);
    return new Blob([l, c, eocd], { type: "application/zip" });
  }
  async function copyToClipboard(text) {
    const value = String(text || "");
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(value); return true; }
    } catch (_) { /* fall back */ }
    const ta = document.createElement("textarea");
    ta.value = value;
    ta.style.cssText = "position:fixed;opacity:0;left:-9999px";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
    ta.remove();
    return ok;
  }

  // ---------------------------------------------------------------------------
  // Standalone HTML export shell
  // ---------------------------------------------------------------------------
  // Evaluated per export: APP is defined after this block.
  const EXPORT_CSS = () => `
body{font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;max-width:1080px;margin:28px auto;padding:0 22px;color:#111827;line-height:1.55;background:#fff}
h1{font-size:24px;margin:0 0 6px}h2{font-size:18px;border-bottom:1px solid #e5e7eb;padding-bottom:5px;margin-top:1.6em}h3{font-size:15px;margin-top:1.3em}h4{font-size:14px}
a{color:${APP.accent}}code{background:#f3f4f6;border-radius:4px;padding:1px 4px;font-size:.92em}
pre{background:#0f172a;color:#e2e8f0;border-radius:8px;padding:12px;overflow:auto;white-space:pre-wrap;word-break:break-word}pre code{background:none;color:inherit;padding:0}
blockquote{border-left:4px solid #a7f3d0;margin:8px 0;padding:4px 12px;color:#374151;background:#f8fafc}
.x2-table-wrap{overflow-x:auto;margin:10px 0}table{border-collapse:collapse;width:100%;font-size:13px}th,td{border:1px solid #d1d5db;padding:6px 8px;text-align:left;vertical-align:top}th{background:#f8fafc}
.x2-meta{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 16px}.x2-pill{display:inline-block;border:1px solid #d1d5db;border-radius:999px;padding:2px 9px;font-size:12px;background:#f9fafb}
.x2-pill.good{background:#ecfdf5;border-color:#a7f3d0;color:#065f46}.x2-pill.warn{background:#fffbeb;border-color:#fde68a;color:#92400e}.x2-pill.bad{background:#fef2f2;border-color:#fecaca;color:#991b1b}.x2-pill.info{background:#f0fdf4;border-color:${APP.accent};color:${APP.accent}}
.x2-links a{margin-right:12px;font-weight:600}
.x2-box{border:1px solid #e5e7eb;border-radius:10px;padding:12px 14px;margin:12px 0;background:#fff}.x2-box.info{border-left:5px solid ${APP.accent};background:#f0fdf4}.x2-box.warn{border-left:5px solid #d97706;background:#fffbeb}.x2-box.bad{border-left:5px solid #dc2626;background:#fef2f2}.x2-box.good{border-left:5px solid #16a34a;background:#f0fdf4}.x2-box.internal{border-left:5px solid #0f766e;background:#f0fdfa}
.x2-copy-row{display:flex;justify-content:flex-end;margin-bottom:6px}.x2-copy{border:1px solid #a7f3d0;background:#ecfdf5;color:#065f46;border-radius:7px;padding:5px 10px;font:inherit;font-size:12px;font-weight:700;cursor:pointer}
.x2-paste{white-space:pre-wrap;background:#f8fafc;border:1px solid #e5e7eb;border-radius:10px;padding:14px;font-size:13px}
.x2-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;margin:10px 0}.x2-card{border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;background:#fff}.x2-card .k{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:#6b7280;font-weight:700}.x2-card .v{font-size:15px;font-weight:700;margin-top:3px}.x2-card .s{font-size:12px;color:#4b5563;margin-top:4px}
.x2-ref{font-weight:700;text-decoration:none;background:#ecfdf5;border-radius:4px;padding:0 3px;font-size:.85em}
.x2-callout{margin:6px 0 12px;padding:8px 11px;border-radius:8px;font-size:13px;border:1px solid #fde68a;background:#fffbeb}.x2-callout.blocker{border-color:#fecaca;background:#fef2f2}.x2-callout b{display:inline-block;margin-right:6px}
.x2-flag{background:#fef9c3;border-radius:3px;box-shadow:0 0 0 1px #fde047}.x2-flag.blocker{background:#fee2e2;box-shadow:0 0 0 1px #fca5a5}
.x2-src-list{padding-left:20px}.x2-src-list li{margin:8px 0}.x2-src-list .d{font-size:12px;color:#4b5563}
.x2-review-list{padding-left:18px;font-size:13px}.x2-review-list li{margin:6px 0}
details{margin:10px 0}summary{cursor:pointer;font-weight:700}
.small{font-size:12px;color:#6b7280}
@media print{.x2-copy-row{display:none}}
`;
  function htmlDoc(title, bodyHtml) {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${EXPORT_CSS()}</style>
</head>
<body>
${bodyHtml}
<p class="small">Generated by ${escapeHtml(APP_TITLE)} ${escapeHtml(APP_VERSION)} (adapter ${ADAPTER_VERSION}) on ${escapeHtml(new Date().toLocaleString())}. Draft for human review — not an approved or published record.</p>
<script>
(function(){
  function copyText(t){if(navigator.clipboard&&window.isSecureContext)return navigator.clipboard.writeText(t);var a=document.createElement("textarea");a.value=t;a.style.position="fixed";a.style.opacity="0";document.body.appendChild(a);a.select();document.execCommand("copy");a.remove();return Promise.resolve();}
  document.addEventListener("click",function(e){var b=e.target.closest("[data-copy-target]");if(!b)return;var el=document.getElementById(b.getAttribute("data-copy-target"));if(!el)return;var txt=el.getAttribute("data-raw")!=null?decodeURIComponent(el.getAttribute("data-raw")):(el.innerText||el.textContent||"");var o=b.textContent;copyText(txt).then(function(){b.textContent="Copied";setTimeout(function(){b.textContent=o;},1400);},function(){b.textContent="Copy failed";setTimeout(function(){b.textContent=o;},1800);});});
})();
</script>
</body>
</html>`;
  }
  function exportHeaderHtml(job, title, pills = [], { embedded = false } = {}) {
    const meta = `<div class="x2-meta">${pills.filter(p => p && p.text).map(p => `<span class="x2-pill ${escapeHtml(p.tone || "")}">${escapeHtml(p.text)}</span>`).join("")}</div>`;
    // The in-app Detail header already shows the title and links.
    if (embedded) return meta;
    const links = [
      job.links?.jira ? `<a href="${escapeHtml(job.links.jira)}" target="_blank" rel="noopener noreferrer">Jira ${escapeHtml(job.xsup || "")}</a>` : "",
      job.links?.sfdc ? `<a href="${escapeHtml(job.links.sfdc)}" target="_blank" rel="noopener noreferrer">SFDC ${escapeHtml(job.caseNumber || "")}</a>` : (job.caseNumber ? `<span>SFDC ${escapeHtml(job.caseNumber)}</span>` : ""),
      job.caseNumber ? `<a href="${escapeHtml(`${TACOPILOT_ORIGIN}${TACO_PATH_ROOT}/case/${job.caseNumber}`)}" target="_blank" rel="noopener noreferrer">TACO case</a>` : ""
    ].filter(Boolean).join("");
    return `<h1>${escapeHtml(title)}</h1>
<div class="x2-links">${links}</div>
${meta}`;
  }
  function enrichmentDetailsHtml(enrichment, { includeEscalation = true } = {}) {
    if (!enrichment) return "";
    const urls = (enrichment.verifiedUrls || []).map(u => `<li><span class="x2-pill info">${escapeHtml(u.kind)}</span> <a href="${escapeHtml(u.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(u.title || u.url)}</a></li>`).join("");
    return `<details><summary>Inputs used: Escalation Assistant, case files, TACO-retrieved URLs</summary>
${includeEscalation ? `<h4>Escalation Assistant (derived analysis)</h4>${enrichment.escalation?.available ? `<pre>${escapeHtml(enrichment.escalation.text)}</pre>` : `<p class="small">Not available${enrichment.escalation?.reason ? ` — ${escapeHtml(enrichment.escalation.reason)}` : ""}.</p>`}` : ""}
<h4>Case file summaries (${Number(enrichment.caseFiles?.count || 0)})</h4>${enrichment.caseFiles?.count ? `<pre>${escapeHtml(enrichment.caseFiles.text)}</pre>` : `<p class="small">None.</p>`}
<h4>TACO-retrieved URL pointers (not independently verified)</h4>${urls ? `<ol>${urls}</ol>` : `<p class="small">No source URL pointers exposed by TACO retrieval.</p>`}
</details>`;
  }
  // === SHARED TACOPILOT vNEXT ADAPTER END ===
  // === SHARED BATCH UI SHELL START ===
  // Identical in both v2 files (synced by tools/sync-shared-blocks.js). The
  // per-file APP object supplies modes, generation, rendering and export.
  const STAGE_KEYS = Object.freeze(["preflight", "evidence", "taco", "generate", "export"]);
  const UI = {
    root: null, jobs: new Map(), order: [], selected: null,
    mode: "auto", workers: "2", autoDownload: true,
    queue: [], active: 0, batchStartedAt: 0, loadingDone: 0, loadingTotal: 0, minimized: false, maximized: false,
    renderQueued: false, pendingRender: false, ticker: null, toastTimer: null
  };
  const ROOT_ID = `${APP_ID}-root`;
  const STATUS_TEXT = Object.freeze({
    new: "New", loading: "Preflight…", needs_input: "Needs input", ready: "Ready", queued: "Queued",
    running: "Running", done: "Done", failed: "Failed", stopped: "Stopped"
  });
  const STATUS_TONE = Object.freeze({
    new: "", loading: "info", needs_input: "warn", ready: "info", queued: "info", running: "info", done: "good", failed: "bad", stopped: "warn"
  });

  function stageLabel(key) {
    return ({
      preflight: "1. SFDC & Preflight",
      evidence: "2. Evidence & Attachments",
      taco: "3. TACO Analysis",
      generate: `4. ${APP.stage4Label}`,
      export: "5. HTML Export"
    })[key] || key;
  }
  function needsInputError(message) {
    const err = new Error(message);
    err.code = "NEEDS_INPUT";
    return err;
  }

  // ---------------------------------------------------------------------------
  // Ticket input parsing
  // ---------------------------------------------------------------------------
  function normalizeTsvValue(v) {
    const s = oneLine(v);
    return /^(?:-|—|n\/a|na|none\s*provided|empty)$/i.test(s) ? "" : s;
  }
  function parseTicketInput(raw) {
    const out = [];
    const seen = new Set();
    const push = (xsup, caseNumber, tsv) => {
      const x = String(xsup || "").toUpperCase();
      const c = String(caseNumber || "");
      const key = x || (c ? `SFDC-${c}` : "");
      if (!key || seen.has(key)) return;
      seen.add(key);
      out.push({ key, xsup: x, caseNumber: c, tsv });
    };
    for (const rawLine of String(raw || "").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (/^\W*xsup\b/i.test(line) && /\bsfdc\b/i.test(line) && !/XSUP-\d+/i.test(line)) continue;
      const delimiter = line.includes("\t") ? "\t" : line.includes("|") ? "|" : "";
      if (delimiter) {
        const cols = line.split(delimiter).map(c => c.trim());
        const xsup = (cols.join(" ").match(/XSUP-\d+/i) || [""])[0];
        const caseNumber = (cols.slice(0, 2).join(" ").match(/(?<!\d)\d{8}(?!\d)/) || cols.join(" ").match(/(?<!\d)\d{8}(?!\d)/) || [""])[0];
        let tsv = null;
        if (cols.length >= 3) {
          const t = { resolution: normalizeTsvValue(cols[2]), rca: normalizeTsvValue(cols[3]), fixType: normalizeTsvValue(cols[4]), labels: normalizeTsvValue(cols[5]) };
          if (t.resolution || t.rca || t.fixType || t.labels) tsv = t;
        }
        push(xsup, caseNumber, tsv);
        continue;
      }
      const xsups = line.match(/XSUP-\d+/gi) || [];
      const cases = line.match(/(?<!\d)\d{8}(?!\d)/g) || [];
      if (xsups.length > 1 && !cases.length) { xsups.forEach(x => push(x, "", null)); continue; }
      if (!xsups.length && cases.length > 1) { cases.forEach(c => push("", c, null)); continue; }
      push(xsups[0] || "", cases[0] || "", null);
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Job model
  // ---------------------------------------------------------------------------
  function freshStages() {
    return Object.fromEntries(STAGE_KEYS.map(k => [k, { state: "pending", startedAt: 0, endedAt: 0, note: "" }]));
  }
  function createJob(parsed) {
    return {
      key: parsed.key, xsup: parsed.xsup, caseNumber: parsed.caseNumber, tsv: parsed.tsv || null,
      candidates: [], productKey: "", productSource: "", productConfidence: "", productReason: "",
      modeOverride: "global", status: "new", error: "", activity: "", stages: freshStages(),
      investigations: [], investigationId: "", engine: "", report: null, freshness: null,
      evidence: null, enrichment: null, links: { jira: parsed.xsup ? `${JIRA_BROWSE}${parsed.xsup}` : "", sfdc: "", tacopilot: "" },
      existingNote: "", result: null, exportHtml: "", previewHtml: "", downloaded: false, stale: false,
      startedAt: 0, finishedAt: 0, viewVersion: 1, preflightAt: 0
    };
  }
  function jobsInOrder() {
    return UI.order.map(k => UI.jobs.get(k)).filter(Boolean);
  }
  function effectiveMode(job) {
    return job.modeOverride && job.modeOverride !== "global" ? job.modeOverride : UI.mode;
  }
  function modeLabel(value) {
    return (APP.modes.find(m => m.value === value) || {}).label || value;
  }
  function touch(job, bump = true) {
    if (job && bump) job.viewVersion++;
    scheduleRender();
  }
  function setStatus(job, status, bump = true) {
    job.status = status;
    touch(job, bump);
  }
  function stageStart(job, key, note = "") {
    const s = job.stages[key];
    Object.assign(s, { state: "running", startedAt: Date.now(), endedAt: 0, note });
    job.activity = note || stageLabel(key);
    touch(job, false);
  }
  function stageEnd(job, key, state = "done", note = "") {
    const s = job.stages[key];
    s.state = state;
    if (!s.startedAt) s.startedAt = Date.now();
    s.endedAt = Date.now();
    if (note) s.note = note;
    touch(job, false);
  }
  function stageNote(job, key, note) {
    if (job.stages[key]) job.stages[key].note = oneLine(note).slice(0, 260);
    job.activity = oneLine(note).slice(0, 260);
    touch(job, false);
  }
  function currentStageKey(job) {
    return STAGE_KEYS.find(k => job.stages[k].state === "running") || "";
  }
  function counts() {
    const c = { total: 0, ready: 0, running: 0, done: 0, failed: 0, waiting: 0 };
    for (const j of jobsInOrder()) {
      c.total++;
      if (j.status === "done") c.done++;
      else if (j.status === "running" || j.status === "loading") c.running++;
      else if (j.status === "failed") c.failed++;
      else if (j.status === "queued") { c.running++; c.waiting++; }
      else if (j.status === "ready" || j.status === "new" || j.status === "stopped" || j.status === "needs_input") c.ready++;
    }
    return c;
  }
  async function runPool(items, limit, fn) {
    const queue = [...items];
    const n = Math.max(1, Math.min(queue.length, Number.isFinite(limit) ? limit : queue.length));
    const workers = Array.from({ length: n }, async () => {
      while (queue.length) {
        const item = queue.shift();
        try { await fn(item); } catch (err) { if (isAbortError(err)) return; }
      }
    });
    await Promise.all(workers);
  }
  function workerLimit() {
    return UI.workers === "all" ? Infinity : Math.max(1, Number(UI.workers) || 2);
  }

  // ---------------------------------------------------------------------------
  // Preflight (Load)
  // ---------------------------------------------------------------------------
  function applyProductDetection(job, detected) {
    if (job.productSource === "manual") return;
    job.productKey = detected.key || "";
    job.productSource = detected.key ? "auto" : "";
    job.productConfidence = detected.confidence || "";
    job.productReason = detected.reason || "";
  }
  function preflightSummaryText(job) {
    return `SFDC ${job.caseNumber} · ${productLabel(job.productKey)} · ${freshnessShortLabel(job.freshness)}`;
  }
  async function preflightJob(job, { forRun = false } = {}) {
    const epoch = RUNTIME.epoch;
    if (!forRun) { job.status = "loading"; job.error = ""; }
    stageStart(job, "preflight", "Resolving SFDC…");
    try {
      if (!job.caseNumber && job.xsup) {
        stageNote(job, "preflight", "Searching TACopilot…");
        const candidates = await resolveXSUPCandidates(job.xsup);
        job.candidates = candidates;
        if (candidates.length === 1) {
          job.caseNumber = candidates[0].case_number;
          if (candidates[0].sfdc_url) job.links.sfdc = candidates[0].sfdc_url;
        } else {
          throw needsInputError(candidates.length
            ? `${candidates.length} SFDC cases match ${job.xsup} — choose one.`
            : `No SFDC case found for ${job.xsup} — enter the 8-digit SFDC number.`);
        }
      }
      if (!job.caseNumber) throw needsInputError("Enter the 8-digit SFDC case number.");
      stageNote(job, "preflight", "Reading SFDC comments…");
      const [evidence, investigations] = await Promise.all([
        collectCaseEvidence(job.caseNumber, job.xsup),
        getInvestigations(job.caseNumber)
      ]);
      if (epoch !== RUNTIME.epoch) throw makeAbortError();
      job.evidence = evidence;
      job.investigations = investigations;
      if (!job.xsup && evidence.linked_xsups.length === 1) {
        job.xsup = evidence.linked_xsups[0];
      }
      job.links = { jira: job.xsup ? `${JIRA_BROWSE}${job.xsup}` : "", sfdc: evidence.links.sfdc || job.links.sfdc || "", tacopilot: evidence.links.tacopilot };
      const candidate = job.candidates.find(c => c.case_number === job.caseNumber) || null;
      applyProductDetection(job, detectProduct({ evidence, candidate, investigation: latestInvestigation(investigations) }));
      stageNote(job, "preflight", "Checking TACO freshness…");
      const baseline = pickTacoBaseline(investigations);
      let progress = null, report = null;
      if (baseline) {
        try { progress = await getProgress(job.caseNumber, baseline.id, baseline.engine); } catch (err) { if (isAbortError(err) || isCaseGuardError(err)) throw err; }
        try { report = await getReport(job.caseNumber, baseline.id, baseline.engine, { quick: true }); } catch (err) { if (isAbortError(err) || isCaseGuardError(err)) throw err; }
      }
      job.freshness = determineTacoFreshness({ investigations, baseline, progress, report, evidenceTimestamp: evidence.latest_evidence_timestamp_ms });
      job.engine = baseline?.engine || "";
      job.investigationId = baseline?.id || "";
      if (reportReady(report)) job.report = report;
      job.existingNote = "";
      if (typeof APP.preflightScan === "function" && job.productKey) {
        stageNote(job, "preflight", "Checking Case Chat…");
        try { job.existingNote = await APP.preflightScan(job) || ""; } catch (err) { if (isAbortError(err)) throw err; job.existingNote = ""; }
      }
      job.preflightAt = Date.now();
      if (!job.productKey) throw needsInputError("Product could not be detected — select it.");
      stageEnd(job, "preflight", "done", preflightSummaryText(job));
      if (!forRun) setStatus(job, "ready");
    } catch (err) {
      if (isAbortError(err)) {
        stageEnd(job, "preflight", "pending", "Stopped.");
        if (!forRun) setStatus(job, "stopped");
        throw err;
      }
      const needs = err.code === "NEEDS_INPUT";
      job.error = oneLine(err.message);
      stageEnd(job, "preflight", needs ? "pending" : "failed", job.error);
      if (!forRun) setStatus(job, needs ? "needs_input" : "failed");
      throw err;
    }
  }
  async function loadFromTextarea() {
    if (UI.loadingTotal) return;
    resetRuntimeIfStopped();
    const ta = UI.root.querySelector("[data-role=input]");
    const parsed = parseTicketInput(ta.value);
    if (!parsed.length) { toast("Paste XSUP keys, 8-digit SFDC numbers, XSUP / SFDC pairs or TSV rows first.", "warn"); return; }
    const toLoad = [];
    for (const p of parsed) {
      let job = UI.jobs.get(p.key);
      if (!job) {
        job = createJob(p);
        UI.jobs.set(p.key, job);
        UI.order.push(p.key);
      } else if (job.status === "running" || job.status === "queued") {
        continue;
      } else {
        if (p.caseNumber && p.caseNumber !== job.caseNumber) { job.caseNumber = p.caseNumber; job.candidates = []; }
        if (p.tsv) job.tsv = p.tsv;
      }
      job.stages = freshStages();
      toLoad.push(job);
    }
    if (!toLoad.length) { toast("These tickets are already queued or running.", "warn"); return; }
    UI.loadingDone = 0;
    UI.loadingTotal = toLoad.length;
    updateLoadButton();
    scheduleRender();
    toast(`Preflight for ${toLoad.length} ticket(s)…`);
    try {
      await runPool(toLoad, workerLimit(), async job => {
        try { await preflightJob(job); } finally { UI.loadingDone++; updateLoadButton(); }
      });
    } finally {
      UI.loadingDone = 0;
      UI.loadingTotal = 0;
      updateLoadButton();
    }
    const c = counts();
    toast(`Loaded · ${c.ready} ready to run · ${jobsInOrder().filter(j => j.status === "needs_input").length} need input.`, "ok");
  }

  // ---------------------------------------------------------------------------
  // Run pipeline
  // ---------------------------------------------------------------------------
  async function runJob(job) {
    const epoch = RUNTIME.epoch;
    const mode = effectiveMode(job);
    job.error = "";
    job.startedAt = Date.now();
    job.finishedAt = 0;
    job.stages = freshStages();
    job.result = null;
    job.exportHtml = "";
    job.previewHtml = "";
    job.downloaded = false;
    job.downloadRequested = false;
    job.deliveryNote = "";
    job.stale = false;
    setStatus(job, "running");
    let stage = "preflight";
    try {
      await preflightJob(job, { forRun: true });
      if (epoch !== RUNTIME.epoch) throw makeAbortError();

      stage = "evidence";
      stageStart(job, stage, "Refreshing case comments and attachments…");
      const evidence = await collectCaseEvidence(job.caseNumber, job.xsup);
      job.evidence = evidence;
      job.links = { ...job.links, sfdc: evidence.links.sfdc || job.links.sfdc, tacopilot: evidence.links.tacopilot };
      stageNote(job, stage, "Reading Escalation Assistant and case-file summaries…");
      const [escalation, caseFiles] = await Promise.all([
        APP.usesEscalation ? getEscalationAssistantDigest(job.caseNumber).catch(err => { if (isAbortError(err) || isCaseGuardError(err)) throw err; return { available: false, text: "", reason: oneLine(err.message).slice(0, 140) }; }) : Promise.resolve({ available: false, text: "", reason: "not used" }),
        getCaseFilesDigest(job.caseNumber).catch(err => { if (isAbortError(err) || isCaseGuardError(err)) throw err; return { available: false, count: 0, text: "", files: [], reason: oneLine(err.message).slice(0, 140) }; })
      ]);
      job.enrichment = { escalation, caseFiles, verifiedUrls: [] };
      stageEnd(job, stage, "done", `${evidenceCountsText(evidence)} · files ${caseFiles.count || 0}${APP.usesEscalation ? ` · EA ${escalation.available ? "yes" : "no"}` : ""}`);

      stage = "taco";
      stageStart(job, stage, "Checking TACO freshness…");
      const tacoMode = mode === "fresh" ? "fresh" : mode === "rerun" ? "rerun" : "auto";
      const taco = await ensureTacoReport(job.caseNumber, {
        mode: tacoMode,
        evidenceTimestamp: evidence.latest_evidence_timestamp_ms,
        onProgress: text => stageNote(job, "taco", text)
      });
      if (!reportReady(taco.report)) throw new Error("TACO did not produce a usable synthesized report.");
      Object.assign(job, { investigationId: taco.investigationId, engine: taco.engine, report: taco.report, freshness: settledTacoFreshness(taco), tacoRefreshed: taco.refreshed });
      job.investigations = taco.refreshed ? await getInvestigations(job.caseNumber) : taco.investigations;
      job.enrichment.verifiedUrls = buildVerifiedUrlIndex(taco.report);
      // Stage 1 was summarised before TACO settled; drop a stale "Running" label.
      if (job.stages.preflight.state === "done") job.stages.preflight.note = preflightSummaryText(job);
      touch(job); // refresh the preview so it drops the preflight freshness text
      stageEnd(job, stage, "done", `${taco.refreshed ? "Refreshed" : "Reused"} TACO #${job.investigationId} · ${job.enrichment.verifiedUrls.length} verified URLs`);

      stage = "generate";
      stageStart(job, stage, `${APP.stage4Label}…`);
      await APP.generate(job, {
        mode,
        allowReuse: mode === "auto" && !taco.refreshed,
        forceFresh: mode !== "auto",
        progress: text => stageNote(job, "generate", text)
      });
      stageEnd(job, stage, "done", APP.verdictText(job));

      stage = "export";
      stageStart(job, stage, "Building standalone HTML…");
      job.exportHtml = APP.exportHtml(job, { embedded: false });
      job.previewHtml = APP.exportHtml(job, { embedded: true });
      // Article/report validity and local delivery are separate outcomes.
      // A blocked browser download must never destroy a completed artifact.
      if (UI.autoDownload) {
        try {
          const saved = await saveArtifact(APP.exportFilename(job), job.exportHtml);
          job.downloaded = Boolean(saved.saved);
          job.downloadRequested = Boolean(saved.requested);
          job.deliveryNote = saved.saved ? `Saved to ${saved.where}` : `Download requested, not confirmed. Use Download HTML if missing.`;
        } catch (err) {
          job.deliveryNote = `Automatic delivery failed: ${oneLine(err.message).slice(0, 150)}. Use Download HTML.`;
        }
        stageEnd(job, stage, "done", job.deliveryNote);
      } else {
        stageEnd(job, stage, "done", "Report ready; use Download HTML to save");
      }
      job.finishedAt = Date.now();
      setStatus(job, "done");
    } catch (err) {
      job.finishedAt = Date.now();
      if (isAbortError(err) || epoch !== RUNTIME.epoch) {
        if (job.stages[stage]?.state === "running") stageEnd(job, stage, "pending", "Stopped.");
        setStatus(job, "stopped");
        return;
      }
      job.error = oneLine(err.message || String(err));
      if (job.stages[stage]?.state !== "failed") stageEnd(job, stage, err.code === "NEEDS_INPUT" ? "pending" : "failed", job.error);
      setStatus(job, err.code === "NEEDS_INPUT" ? "needs_input" : "failed");
      console.warn(`[${APP_TITLE}] ${job.key} failed:`, err);
    }
  }
  function enqueue(jobs) {
    resetRuntimeIfStopped();
    configureConcurrency(UI.workers);
    let added = 0;
    for (const job of jobs) {
      if (!job || job.status === "running" || job.status === "queued" || job.status === "loading") continue;
      job.status = "queued";
      job.error = "";
      UI.queue.push(job.key);
      added++;
    }
    if (added && !UI.batchStartedAt) UI.batchStartedAt = Date.now();
    scheduleRender();
    pump();
    return added;
  }
  function pump() {
    const limit = workerLimit();
    while (UI.queue.length && UI.active < limit) {
      const job = UI.jobs.get(UI.queue.shift());
      if (!job || job.status !== "queued") continue;
      UI.active++;
      runJob(job).finally(() => {
        UI.active = Math.max(0, UI.active - 1);
        if (!UI.queue.length && !UI.active) {
          const c = counts();
          toast(`Batch finished · ${c.done} done · ${c.failed} failed.`, c.failed ? "warn" : "ok");
          UI.batchStartedAt = 0;
        }
        scheduleRender();
        pump();
      });
    }
  }
  function runAll() {
    const runnable = jobsInOrder().filter(j => ["new", "ready", "failed", "stopped"].includes(j.status) || (j.status === "done" && j.stale));
    if (!runnable.length) { toast("Nothing to run. Load tickets first, or use Rerun on a finished ticket.", "warn"); return; }
    toast(`Running ${enqueue(runnable)} ticket(s) · ${UI.workers === "all" ? "all at once" : `${UI.workers} workers`}.`);
  }
  function stopAll() {
    abortRuntime();
    for (const key of UI.queue) { const j = UI.jobs.get(key); if (j && j.status === "queued") j.status = "stopped"; }
    UI.queue = [];
    UI.batchStartedAt = 0;
    toast("Stopped. In-flight requests were cancelled; server-side TACO/Case Chat tasks may still finish.", "warn");
    scheduleRender();
  }
  async function downloadJob(job) {
    if (!job) return;
    if (!job.exportHtml && job.status === "done") job.exportHtml = APP.exportHtml(job, { embedded: false });
    if (!job.exportHtml) { toast("Nothing to download yet — run the ticket first.", "warn"); return; }
    const saved = await saveArtifact(APP.exportFilename(job), job.exportHtml, "text/html;charset=utf-8", { manual: true });
    job.downloaded = Boolean(saved.saved);
    job.downloadRequested = Boolean(saved.requested);
    job.deliveryNote = saved.saved ? `Saved to ${saved.where}` : saved.linkReady ? "Visible Click to Save link is ready; click it to save the file." : "Browser download requested; verify the file in Downloads.";
    toast(`${saved.saved ? "Saved" : "Download requested for"} ${APP.exportFilename(job)}${saved.saved ? ` to ${saved.where}` : saved.linkReady ? " — click the visible download link if missing" : " — verify in Downloads"}.`, saved.saved ? "ok" : "warn");
    scheduleRender();
  }
  async function downloadAllZip() {
    const done = jobsInOrder().filter(j => j.status === "done");
    if (!done.length) { toast("No finished tickets to export.", "warn"); return; }
    const files = done.map(j => ({ name: APP.exportFilename(j), content: j.exportHtml || (j.exportHtml = APP.exportHtml(j, { embedded: false })) }));
    const name = `${APP_ID}-batch-${fileStamp()}.zip`;
    const saved = await saveArtifact(name, makeStoredZip(files), "application/zip", { manual: true });
    toast(`${saved.saved ? "Saved" : "Download requested for"} ${files.length} report(s) in ${name}${saved.saved ? ` to ${saved.where}` : " — verify ZIP in Downloads"}.`, saved.saved ? "ok" : "warn");
  }
  async function copyJob(job) {
    const text = job ? APP.copyText(job) : "";
    if (!text) { toast(APP_KIND === "kcs" ? "Clean KCS copy is locked: resolve quality, source and exposure issues. Download the full HTML draft for SME review." : `Nothing to copy yet for ${job?.key || "this ticket"}.`, "warn"); return; }
    const ok = await copyToClipboard(text);
    toast(ok ? `${APP.copyLabel}: copied ${job.key}.` : "Clipboard blocked by the browser.", ok ? "ok" : "bad");
  }
  function setManualSfdc(job, value) {
    const c = String(value || "").replace(/\D/g, "");
    if (!/^\d{8}$/.test(c)) { toast("SFDC case numbers are 8 digits.", "warn"); return; }
    job.caseNumber = c;
    const cand = job.candidates.find(x => x.case_number === c);
    if (cand?.sfdc_url) job.links.sfdc = cand.sfdc_url;
    job.stages = freshStages();
    resetRuntimeIfStopped();
    preflightJob(job).catch(() => {});
  }
  function setProduct(job, key) {
    if (!PRODUCT_PROFILES[key]) return;
    job.productKey = key;
    job.productSource = "manual";
    job.productConfidence = "MANUAL";
    job.productReason = "Reviewer override";
    if (job.status === "needs_input" && job.caseNumber) job.status = "ready";
    if (job.status === "done") job.stale = true;
    touch(job);
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------
  function shellCss() {
    const R = `#${ROOT_ID}`;
    const side = APP.side === "left" ? "left" : "right";
    return `
${R}{all:initial;font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:#0f172a}
${R} *{box-sizing:border-box;font-family:inherit}
${R} .x2-panel{position:fixed;top:2vh;${side}:12px;width:min(1320px,97vw);height:94vh;background:#f8fafc;border:1px solid #cbd5e1;border-radius:14px;box-shadow:0 22px 60px rgba(15,23,42,.35);display:flex;flex-direction:column;overflow:hidden;font-size:13px;line-height:1.4}
${R}.x2-max .x2-panel{top:6px;left:6px;right:6px;width:auto;height:calc(100vh - 12px)}
${R}.x2-min .x2-panel{display:none}
${R} .x2-top{display:flex;align-items:center;gap:10px;padding:9px 12px;background:${APP.gradient || APP.accent};color:#fff}
${R} .x2-top b{font-size:14px}${R} .x2-top .x2-sub{opacity:.85;font-size:12px;flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${R} .x2-top button{background:rgba(255,255,255,.18);color:#fff;border:0;border-radius:7px;width:28px;height:26px;cursor:pointer;font-size:14px}
${R} .x2-top button:hover{background:rgba(255,255,255,.32)}
${R} .x2-input{display:flex;gap:8px;padding:10px 12px 6px;background:#fff;border-bottom:1px solid #e2e8f0}
${R} .x2-input textarea{flex:1;min-height:54px;height:62px;resize:vertical;border:1px solid #cbd5e1;border-radius:9px;padding:7px 9px;font:12px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;color:#0f172a;background:#fff}
${R} .x2-input .x2-loadcol{display:flex;flex-direction:column;gap:4px;width:150px}
${R} .x2-hint{font-size:11px;color:#64748b}
${R} .x2-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:7px 12px;background:#fff;border-bottom:1px solid #e2e8f0}
${R} .x2-bar label{display:flex;align-items:center;gap:5px;font-size:12px;color:#334155;font-weight:600}
${R} select,${R} input[type=text]{border:1px solid #cbd5e1;border-radius:7px;padding:4px 6px;font-size:12px;background:#fff;color:#0f172a}
${R} .x2-btn{border:1px solid #cbd5e1;background:#fff;color:#0f172a;border-radius:8px;padding:5px 10px;font-size:12px;font-weight:650;cursor:pointer;white-space:nowrap}
${R} .x2-btn:hover{background:#f1f5f9}${R} .x2-btn:disabled{opacity:.45;cursor:not-allowed}
${R} .x2-btn.pri{background:${APP.accent};border-color:${APP.accent};color:#fff}${R} .x2-btn.pri:hover{filter:brightness(1.08)}
${R} .x2-btn.danger{color:#b91c1c;border-color:#fecaca}${R} .x2-btn.sm{padding:3px 7px;font-size:11px}
${R} .x2-spacer{flex:1}
${R} .x2-body{flex:1;display:flex;min-height:0}
${R} .x2-rail{width:250px;border-right:1px solid #e2e8f0;background:#fff;overflow:auto;padding:8px}
${R} .x2-dashbtn{width:100%;text-align:left;border:1px solid #e2e8f0;border-radius:10px;padding:8px 10px;background:#f8fafc;cursor:pointer;margin-bottom:8px}
${R} .x2-dashbtn.sel,${R} .x2-row.sel{border-color:${APP.accent};box-shadow:0 0 0 2px ${APP.accent}33}
${R} .x2-counters{display:flex;gap:6px;flex-wrap:wrap;margin-top:5px;font-size:11px}
${R} .x2-row{border:1px solid #e2e8f0;border-radius:9px;padding:6px 8px;margin-bottom:6px;cursor:pointer;background:#fff}
${R} .x2-row:hover{background:#f8fafc}
${R} .x2-row .id{font-weight:700;font-size:12px}${R} .x2-row .pills{display:flex;gap:4px;flex-wrap:wrap;margin-top:3px}
${R} .x2-mini{height:4px;background:#e2e8f0;border-radius:3px;margin-top:5px;overflow:hidden}${R} .x2-mini>i{display:block;height:100%;background:${APP.gradient || APP.accent}}
${R} .x2-mini.loading>i{background:repeating-linear-gradient(45deg,${APP.accent} 0 8px,#a7f3d0 8px 16px);background-size:22.63px 22.63px;animation:x2-stripe .8s linear infinite}
${R} .x2-spin{display:inline-block;animation:x2-spin 1s linear infinite}
@keyframes x2-spin{to{transform:rotate(360deg)}}
@keyframes x2-stripe{to{background-position:22.63px 0}}
${R} .x2-pill{display:inline-block;border:1px solid #cbd5e1;border-radius:999px;padding:1px 7px;font-size:10.5px;background:#f8fafc;color:#334155;white-space:nowrap}
${R} .x2-pill.good{background:#ecfdf5;border-color:#a7f3d0;color:#065f46}${R} .x2-pill.warn{background:#fffbeb;border-color:#fde68a;color:#92400e}
${R} .x2-pill.bad{background:#fef2f2;border-color:#fecaca;color:#991b1b}${R} .x2-pill.info{background:#f0fdf4;border-color:${APP.accent};color:${APP.accent}}
${R} .x2-main{flex:1;min-width:0;overflow:auto;padding:10px 12px}
${R} .x2-main.detail{display:flex;flex-direction:column;overflow:hidden}
${R} table.x2-tbl{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;font-size:12px}
${R} .x2-tbl th{background:#f1f5f9;text-align:left;padding:6px 7px;font-size:11px;color:#475569;position:sticky;top:0}
${R} .x2-tbl td{border-top:1px solid #e2e8f0;padding:6px 7px;vertical-align:top}
${R} .x2-tbl a,${R} .x2-links a{color:${APP.accent};text-decoration:none;font-weight:600;margin-right:7px}
${R} .x2-tbl a:hover,${R} .x2-links a:hover{text-decoration:underline}
${R} .x2-idlink{font-weight:800;cursor:pointer;color:#0f172a}
${R} .x2-muted{color:#64748b;font-size:11px}
${R} .x2-err{color:#b91c1c;font-size:11px;margin-top:3px}
${R} .x2-needs{margin-top:4px;display:flex;gap:4px;flex-wrap:wrap;align-items:center}
${R} .x2-empty{padding:40px;text-align:center;color:#64748b}
${R} .x2-dhead{display:flex;flex-wrap:nowrap;align-items:center;gap:6px;background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:8px 10px}
${R} .x2-dhead .t{font-size:15px;font-weight:800}
${R} .x2-dinfo{display:flex;align-items:center;gap:6px;flex:1 1 auto;min-width:0;overflow:hidden;white-space:nowrap}
${R} .x2-dinfo .x2-activity{overflow:hidden;text-overflow:ellipsis}
${R} .x2-dctl{display:flex;flex-wrap:nowrap;align-items:center;gap:6px;flex:0 0 auto;margin-left:auto;white-space:nowrap}${R} .x2-dctl select{max-width:150px}
@media (max-width:959px){${R} .x2-dhead,${R} .x2-dinfo,${R} .x2-dctl{flex-wrap:wrap}${R} .x2-dctl{flex:1 1 auto}}
${R} .x2-dhead .x2-actions{display:inline-flex;flex-wrap:nowrap;align-items:center;gap:6px;white-space:nowrap;flex:0 0 auto}
${R} .x2-stages{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:6px;margin:8px 0}
${R} .x2-stage{background:#fff;border:1px solid #e2e8f0;border-radius:9px;padding:6px 8px;min-height:54px}
${R} .x2-stage .h{display:flex;justify-content:space-between;gap:4px;font-weight:700;font-size:11.5px}
${R} .x2-stage .n{font-size:11px;color:#475569;margin-top:3px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
${R} .x2-stage.running{border-color:${APP.accent};background:#f0fdf4}${R} .x2-stage.done{border-color:#a7f3d0;background:#f0fdf4}${R} .x2-stage.failed{border-color:#fecaca;background:#fef2f2}
${R} .x2-pre{background:#fff;border:1px solid #fde68a;border-radius:10px;padding:8px 10px;margin-bottom:8px}
${R} .x2-frame{flex:1;min-height:260px;width:100%;border:1px solid #e2e8f0;border-radius:10px;background:#fff}
${R} .x2-bubble{position:fixed;bottom:18px;${side}:18px;display:none;align-items:center;gap:8px;background:${APP.gradient || APP.accent};color:#fff;border-radius:999px;padding:9px 14px;box-shadow:0 10px 30px rgba(15,23,42,.35);cursor:pointer;font-size:12.5px;font-weight:700}
${R}.x2-min .x2-bubble{display:flex}
${R} .x2-toast{position:fixed;bottom:18px;${side}:calc(50% - 220px);width:440px;max-width:92vw;background:#0f172a;color:#fff;padding:9px 13px;border-radius:10px;font-size:12.5px;box-shadow:0 10px 30px rgba(0,0,0,.3);opacity:0;pointer-events:none;transition:opacity .2s}
${R} .x2-toast.show{opacity:1}${R} .x2-toast.warn{background:#92400e}${R} .x2-toast.bad{background:#991b1b}${R} .x2-toast.ok{background:#065f46}
`;
  }
  function pill(text, tone = "", title = "") {
    return text ? `<span class="x2-pill ${tone}"${title ? ` title="${escapeHtml(title)}"` : ""}>${escapeHtml(text)}</span>` : "";
  }
  function jobProgressPct(job) {
    if (job.status === "done") return 100;
    const done = STAGE_KEYS.filter(k => job.stages[k].state === "done").length;
    return Math.round((done / STAGE_KEYS.length) * 100);
  }
  function linkHtml(job) {
    const tacoUrl = job.caseNumber ? `${TACOPILOT_ORIGIN}${TACO_PATH_ROOT}/case/${job.caseNumber}` : "";
    return [
      job.links.jira ? `<a href="${escapeHtml(job.links.jira)}" target="_blank" rel="noopener noreferrer">Jira</a>` : "",
      job.links.sfdc ? `<a href="${escapeHtml(job.links.sfdc)}" target="_blank" rel="noopener noreferrer">SFDC</a>` : "",
      tacoUrl ? `<a href="${escapeHtml(tacoUrl)}" target="_blank" rel="noopener noreferrer">TACO</a>` : ""
    ].filter(Boolean).join("");
  }
  function productSelectHtml(job) {
    return `<select data-action="product" data-key="${escapeHtml(job.key)}" title="${escapeHtml(job.productReason || "")}">
<option value="">Select…</option>${PRODUCT_KEYS.map(k => `<option value="${k}"${job.productKey === k ? " selected" : ""}>${escapeHtml(productLabel(k))}</option>`).join("")}</select>${job.productKey && job.productSource === "auto" && job.productConfidence !== "HIGH" ? ` ${pill(job.productConfidence || "LOW", "warn", "Auto-detected with limited confidence — confirm")}` : ""}`;
  }
  function modeSelectHtml(job) {
    return `<select data-action="job-mode" data-key="${escapeHtml(job.key)}"><option value="global"${job.modeOverride === "global" ? " selected" : ""}>Use Global</option>${APP.modes.map(m => `<option value="${m.value}"${job.modeOverride === m.value ? " selected" : ""}>${escapeHtml(m.label)}</option>`).join("")}</select>`;
  }
  function needsInputHtml(job) {
    if (job.status !== "needs_input" || job.caseNumber) return "";
    const opts = job.candidates.map(c => `<option value="${c.case_number}">${c.case_number} — ${escapeHtml(clip(c.details, 70))}</option>`).join("");
    return `<div class="x2-needs">${opts ? `<select data-role="sfdc-pick" data-key="${escapeHtml(job.key)}">${opts}</select><button class="x2-btn sm" data-action="sfdc-pick" data-key="${escapeHtml(job.key)}">Use</button>` : ""}
<input type="text" placeholder="SFDC 8 digits" maxlength="8" size="10" data-role="sfdc-input" data-key="${escapeHtml(job.key)}"><button class="x2-btn sm" data-action="sfdc-set" data-key="${escapeHtml(job.key)}">Set</button></div>`;
  }
  function statusBadgeHtml(job) {
    if (job.status === "loading") return `<span class="x2-pill info"><span class="x2-spin" aria-hidden="true">⟳</span> ${escapeHtml(STATUS_TEXT.loading)}</span>`;
    return pill(STATUS_TEXT[job.status] || job.status, STATUS_TONE[job.status] || "");
  }
  function activityHtml(job) {
    return job.status === "loading" && job.activity ? `<div class="x2-muted x2-activity">${escapeHtml(job.activity)}</div>` : "";
  }
  function statusPillHtml(job) {
    const stage = currentStageKey(job);
    const quality = APP_KIND === "kcs" && job.status === "done" && job.result?.artifact
      ? (job.result.publicationGate?.state === "NOT_READY" ? pill("KCS NOT READY", "bad") : pill("SME validation required", "warn")) : "";
    return `${statusBadgeHtml(job)}${quality}${job.stale ? pill("Stale", "warn", "Product changed after the run — rerun") : ""}${activityHtml(job)}${stage && job.status === "running" ? `<div class="x2-muted">${escapeHtml(stageLabel(stage))}</div>` : ""}`;
  }
  function renderRail() {
    const c = counts();
    const rows = jobsInOrder().map(job => `<div class="x2-row${UI.selected === job.key ? " sel" : ""}" data-action="select" data-key="${escapeHtml(job.key)}">
<div class="id">${escapeHtml(job.xsup || job.key)}${job.xsup && job.caseNumber ? ` <span class="x2-muted">/ ${escapeHtml(job.caseNumber)}</span>` : ""}</div>
<div class="pills">${job.productKey ? pill(productLabel(job.productKey), "info") : pill("Product?", "warn")}${statusBadgeHtml(job)}</div>${activityHtml(job)}
<div class="x2-mini${job.status === "loading" ? " loading" : ""}"><i style="width:${job.status === "loading" ? 100 : jobProgressPct(job)}%"></i></div></div>`).join("");
    return `<button class="x2-dashbtn${UI.selected ? "" : " sel"}" data-action="dashboard"><b>Batch Dashboard</b>
<div class="x2-counters">${pill(`Ready ${c.ready}`, "info")}${pill(`Running ${c.running}`, c.running ? "info" : "")}${pill(`Done ${c.done}`, c.done ? "good" : "")}${pill(`Failed ${c.failed}`, c.failed ? "bad" : "")}</div></button>${rows || `<div class="x2-muted" style="padding:8px">No tickets loaded.</div>`}`;
  }
  function renderDashboard() {
    const jobs = jobsInOrder();
    if (!jobs.length) return `<div class="x2-empty"><b>${escapeHtml(APP_TITLE)}</b><br><br>${APP.emptyHint}<br><br>Paste tickets above and press <b>Load</b>.</div>`;
    const rows = jobs.map(job => {
      const k = escapeHtml(job.key);
      const busy = job.status === "running" || job.status === "queued" || job.status === "loading";
      const fresh = job.freshness ? `${pill(freshnessShortLabel(job.freshness), job.freshness.action === "reuse" ? "good" : job.freshness.action === "wait" ? "info" : "warn", job.freshness.reason)}` : `<span class="x2-muted">—</span>`;
      return `<tr>
<td><span class="x2-idlink" data-action="select" data-key="${k}">${escapeHtml(job.xsup || job.key)}</span><div class="x2-muted">${job.caseNumber ? `SFDC ${escapeHtml(job.caseNumber)}` : "SFDC ?"}</div><div class="x2-links">${linkHtml(job)}</div></td>
<td>${productSelectHtml(job)}</td>
<td>${statusPillHtml(job)}${job.investigationId ? `<div class="x2-muted">TACO #${escapeHtml(job.investigationId)}</div>` : ""}${job.error ? `<div class="x2-err">${escapeHtml(clip(job.error, 160))}</div>` : ""}${needsInputHtml(job)}</td>
<td>${fresh}${job.existingNote ? `<div class="x2-muted">${escapeHtml(clip(job.existingNote, 90))}</div>` : ""}</td>
<td>${job.result ? `<span title="${escapeHtml(APP.verdictText(job))}">${escapeHtml(clip(APP.verdictText(job), 110))}</span>` : `<span class="x2-muted">${busy && job.status !== "loading" ? escapeHtml(clip(job.activity, 90)) : "—"}</span>`}</td>
<td>${modeSelectHtml(job)}</td>
<td><button class="x2-btn sm pri" data-action="run" data-key="${k}"${busy ? " disabled" : ""}>${job.status === "done" || job.status === "failed" ? "Rerun" : "Run"}</button></td>
<td><button class="x2-btn sm" data-action="download" data-key="${k}"${job.status === "done" ? "" : " disabled"}>HTML</button></td></tr>`;
    }).join("");
    return `<table class="x2-tbl"><thead><tr><th>Ticket</th><th>Product</th><th>Status</th><th>Freshness</th><th>${escapeHtml(APP.verdictColumn)}</th><th>Mode</th><th>Run</th><th>Download</th></tr></thead><tbody>${rows}</tbody></table>`;
  }
  function stageTrackerHtml(job) {
    const icon = { pending: "○", running: "◐", done: "✓", failed: "✕" };
    return STAGE_KEYS.map(k => {
      const s = job.stages[k];
      const time = s.state === "running" && s.startedAt ? `<span data-since="${s.startedAt}">${formatElapsed(Date.now() - s.startedAt)}</span>`
        : s.endedAt && s.startedAt ? formatElapsed(s.endedAt - s.startedAt) : "";
      return `<div class="x2-stage ${s.state}"><div class="h"><span>${icon[s.state] || "○"} ${escapeHtml(stageLabel(k))}</span><span class="x2-muted">${time}</span></div><div class="n" title="${escapeHtml(s.note)}">${escapeHtml(s.note)}</div></div>`;
    }).join("");
  }
  function detailHeadHtml(job) {
    const k = escapeHtml(job.key);
    const busy = job.status === "running" || job.status === "queued" || job.status === "loading";
    return `<span class="x2-dinfo"><span class="t">${escapeHtml(job.xsup || job.key)}</span>${job.caseNumber ? `<span class="x2-muted">SFDC ${escapeHtml(job.caseNumber)}</span>` : ""}
<span class="x2-links">${linkHtml(job)}</span>${statusPillHtml(job)}${job.investigationId ? pill(`TACO #${job.investigationId}`) : ""}</span>
<span class="x2-dctl">${productSelectHtml(job)}${modeSelectHtml(job)}<span class="x2-actions"><button class="x2-btn sm pri" data-action="run" data-key="${k}"${busy ? " disabled" : ""}>${job.status === "done" || job.status === "failed" ? "Rerun" : "Run"}</button><button class="x2-btn sm" data-action="copy" data-key="${k}"${job.status === "done" && (APP_KIND !== "kcs" || !job.result?.artifact || job.result.publicationGate?.readyForCopy) ? "" : " disabled"}>${escapeHtml(APP.copyLabel)}</button><button class="x2-btn sm" data-action="download" data-key="${k}"${job.status === "done" ? "" : " disabled"}>Download HTML</button></span></span>`;
  }
  function previewDocHtml(job, { embedded = false } = {}) {
    if (job.status === "done" && job.result) {
      const key = embedded ? "previewHtml" : "exportHtml";
      return job[key] || (job[key] = APP.exportHtml(job, { embedded }));
    }
    const lines = [];
    if (job.error) lines.push(`<div class="x2-box bad"><b>${job.status === "needs_input" ? "Needs input" : "Error"}:</b> ${escapeHtml(job.error)}</div>`);
    if (job.freshness) lines.push(`<div class="x2-box info"><b>TACO freshness:</b> ${escapeHtml(job.freshness.reason)}</div>`);
    if (job.existingNote) lines.push(`<div class="x2-box"><b>Case Chat:</b> ${escapeHtml(job.existingNote)}</div>`);
    if (job.deliveryNote) lines.push(`<div class="x2-box ${/failed|error/i.test(job.deliveryNote) ? "warn" : "info"}"><b>Artifact delivery:</b> ${escapeHtml(job.deliveryNote)}</div>`);
    if (job.evidence) lines.push(`<div class="x2-box"><b>Evidence:</b> ${escapeHtml(evidenceCountsText(job.evidence))} · latest comment ${escapeHtml(formatTimestamp(job.evidence.latest_evidence_timestamp_ms))}</div>`);
    if (job.tsv) lines.push(`<div class="x2-box"><b>Pasted saved fields:</b> Resolution ${escapeHtml(job.tsv.resolution || "—")} · RCA ${escapeHtml(job.tsv.rca || "—")} · Fix Type ${escapeHtml(job.tsv.fixType || "—")} · Labels ${escapeHtml(job.tsv.labels || "—")}</div>`);
    lines.push(`<p class="small">Mode: ${escapeHtml(modeLabel(effectiveMode(job)))}. Results appear here when stage 4 completes.</p>`);
    return htmlDoc(`${job.key} — ${APP_TITLE}`, exportHeaderHtml(job, `${job.xsup || job.key} — ${APP.docTitle}`, [
      { text: job.productKey ? productLabel(job.productKey) : "Product?", tone: job.productKey ? "info" : "warn" },
      { text: STATUS_TEXT[job.status] || job.status }
    ], { embedded }) + lines.join("\n"));
  }
  function renderDetailInto(main, job) {
    if (main.dataset.view !== `detail:${job.key}`) {
      main.dataset.view = `detail:${job.key}`;
      main.dataset.version = "";
      main.className = "x2-main detail";
      main.innerHTML = `<div class="x2-dhead"></div><div class="x2-stages"></div><div class="x2-pre" style="display:none"></div><iframe class="x2-frame" title="Report preview" allow="clipboard-write"></iframe>`;
    }
    main.querySelector(".x2-dhead").innerHTML = detailHeadHtml(job);
    main.querySelector(".x2-stages").innerHTML = stageTrackerHtml(job);
    const pre = main.querySelector(".x2-pre");
    const needs = needsInputHtml(job);
    pre.style.display = needs ? "" : "none";
    pre.innerHTML = needs ? `<b>Choose the SFDC case for ${escapeHtml(job.xsup)}</b>${needs}` : "";
    const version = `${job.viewVersion}:${job.status}`;
    if (main.dataset.version !== version) {
      main.dataset.version = version;
      main.querySelector("iframe").srcdoc = previewDocHtml(job, { embedded: true });
    }
  }
  function renderNow() {
    UI.renderQueued = false;
    if (!UI.root) return;
    const active = document.activeElement;
    if (active && UI.root.contains(active) && /^(INPUT|SELECT)$/.test(active.tagName) && active.closest(".x2-main,.x2-rail")) {
      UI.pendingRender = true;
      return;
    }
    UI.pendingRender = false;
    UI.root.querySelector(".x2-rail").innerHTML = renderRail();
    const main = UI.root.querySelector(".x2-main");
    const job = UI.selected ? UI.jobs.get(UI.selected) : null;
    if (job) renderDetailInto(main, job);
    else {
      main.dataset.view = "dashboard";
      main.className = "x2-main";
      main.innerHTML = renderDashboard();
    }
    const c = counts();
    UI.root.querySelector(".x2-sub").textContent = c.total
      ? `${c.total} ticket(s) · ${c.running} running · ${c.done} done · ${c.failed} failed · ${storageLabel()}`
      : `${APP_VERSION} · adapter ${ADAPTER_VERSION} · ${storageLabel()}`;
    UI.root.querySelector("[data-role=folder]").textContent = STORAGE.dirHandle ? `📁 ${STORAGE.dirName}` : "📁 Save Folder";
    updateBubble();
  }
  function updateLoadButton() {
    const btn = UI.root?.querySelector("[data-action=load]");
    if (!btn) return;
    btn.disabled = UI.loadingTotal > 0;
    btn.textContent = UI.loadingTotal ? `Loading ${UI.loadingDone}/${UI.loadingTotal}…` : "Load";
  }
  function scheduleRender() {
    if (UI.renderQueued) return;
    UI.renderQueued = true;
    setTimeout(renderNow, 120);
  }
  function updateBubble() {
    if (!UI.root) return;
    const c = counts();
    const elapsed = UI.batchStartedAt ? ` · ${formatElapsed(Date.now() - UI.batchStartedAt)}` : "";
    UI.root.querySelector(".x2-bubble").textContent = `${APP.shortName} · ▶${c.running} ✓${c.done} ✕${c.failed}${elapsed}`;
  }
  function tick() {
    if (!UI.root) return;
    const now = Date.now();
    UI.root.querySelectorAll("[data-since]").forEach(el => { el.textContent = formatElapsed(now - Number(el.dataset.since)); });
    updateBubble();
  }
  function toast(message, tone = "") {
    if (!UI.root) return;
    const el = UI.root.querySelector(".x2-toast");
    el.textContent = message;
    el.className = `x2-toast show ${tone}`;
    clearTimeout(UI.toastTimer);
    UI.toastTimer = setTimeout(() => { el.className = "x2-toast"; }, tone === "bad" || tone === "warn" ? 6500 : 3800);
  }
  function bringToFront() {
    window.__x2TopZ = (window.__x2TopZ || 2147483000) + 1;
    UI.root.style.zIndex = String(window.__x2TopZ);
  }
  function closeApp() {
    if (UI.active && !confirm(`${APP_TITLE}: ${UI.active} ticket(s) are still running. Stop them and close?`)) return;
    abortRuntime();
    clearInterval(UI.ticker);
    UI.root?.remove();
    document.getElementById(`${APP_ID}-style`)?.remove();
    UI.root = null;
    try { delete window[APP_NS]; } catch (_) { window[APP_NS] = undefined; }
  }

  // ---------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------
  async function onClick(e) {
    const el = e.target.closest("[data-action]");
    if (!el || !UI.root.contains(el) || el.tagName === "SELECT") return;
    const action = el.dataset.action;
    const job = el.dataset.key ? UI.jobs.get(el.dataset.key) : null;
    try {
      switch (action) {
        case "load": await loadFromTextarea(); break;
        case "run-all": runAll(); break;
        case "stop-all": stopAll(); break;
        case "zip": await downloadAllZip(); break;
        case "folder":
          try { toast(`Saving to folder: ${await chooseSaveFolder()}`, "ok"); } catch (err) { if (err?.name !== "AbortError") toast(err.message, "warn"); }
          scheduleRender();
          break;
        case "minimize": UI.minimized = true; UI.root.classList.add("x2-min"); break;
        case "restore": UI.minimized = false; UI.root.classList.remove("x2-min"); scheduleRender(); break;
        case "maximize": UI.maximized = !UI.maximized; UI.root.classList.toggle("x2-max", UI.maximized); break;
        case "close": closeApp(); break;
        case "dashboard": UI.selected = null; scheduleRender(); break;
        case "select": UI.selected = el.dataset.key; scheduleRender(); break;
        case "run": if (job) { enqueue([job]); toast(`Queued ${job.key} · ${modeLabel(effectiveMode(job))}`); } break;
        case "download": await downloadJob(job); break;
        case "copy": await copyJob(job); break;
        case "sfdc-pick": {
          const sel = UI.root.querySelector(`[data-role=sfdc-pick][data-key="${CSS.escape(el.dataset.key)}"]`);
          if (job && sel) setManualSfdc(job, sel.value);
          break;
        }
        case "sfdc-set": {
          const inp = UI.root.querySelector(`[data-role=sfdc-input][data-key="${CSS.escape(el.dataset.key)}"]`);
          if (job && inp) setManualSfdc(job, inp.value);
          break;
        }
        default: break;
      }
    } catch (err) {
      if (!isAbortError(err)) toast(oneLine(err.message || String(err)), "bad");
    }
  }
  function onChange(e) {
    const el = e.target;
    if (!UI.root.contains(el)) return;
    const role = el.dataset.role || el.dataset.action;
    const job = el.dataset.key ? UI.jobs.get(el.dataset.key) : null;
    if (role === "mode") UI.mode = el.value;
    else if (role === "workers") { UI.workers = el.value; configureConcurrency(UI.workers); pump(); }
    else if (role === "autodl") UI.autoDownload = el.checked;
    else if (role === "product" && job) { setProduct(job, el.value); el.blur(); }
    else if (role === "job-mode" && job) { job.modeOverride = el.value; touch(job, false); el.blur(); }
    scheduleRender();
  }

  function createShell() {
    document.getElementById(ROOT_ID)?.remove();
    document.getElementById(`${APP_ID}-style`)?.remove();
    const style = document.createElement("style");
    style.id = `${APP_ID}-style`;
    style.textContent = shellCss();
    document.head.appendChild(style);
    const root = document.createElement("div");
    root.id = ROOT_ID;
    root.innerHTML = `<div class="x2-panel" role="dialog" aria-label="${escapeHtml(APP_TITLE)}">
<div class="x2-top"><b>${escapeHtml(APP_TITLE)}</b><span class="x2-sub"></span>
<button data-action="minimize" title="Minimize to bubble">–</button><button data-action="maximize" title="Maximize / restore">⤢</button><button data-action="close" title="Close">✕</button></div>
<div class="x2-input"><textarea data-role="input" spellcheck="false" placeholder="One ticket per line: XSUP-12345 · 04270047 · XSUP-12345 / 04270047 · or TSV: XSUP | SFDC | Resolution | RCA | Fix Type | Labels"></textarea>
<div class="x2-loadcol"><button class="x2-btn pri" data-action="load">Load</button><span class="x2-hint">Resolves SFDC, detects product, checks TACO &amp; Case Chat across engines.</span></div></div>
<div class="x2-bar">
<label>Mode <select data-role="mode">${APP.modes.map(m => `<option value="${m.value}"${m.value === UI.mode ? " selected" : ""}>${escapeHtml(m.label)}</option>`).join("")}</select></label>
<label>Parallel Workers <select data-role="workers"><option value="2" selected>2</option><option value="5">5</option><option value="10">10</option><option value="all">All at once</option></select></label>
<button class="x2-btn" data-action="folder" data-role="folder">📁 Save Folder</button>
<label title="Download each ticket's HTML as soon as it finishes"><input type="checkbox" data-role="autodl" checked> Auto-Download HTML</label>
<span class="x2-spacer"></span>
<button class="x2-btn" data-action="zip">Download All (ZIP)</button>
<button class="x2-btn pri" data-action="run-all">Run All</button>
<button class="x2-btn danger" data-action="stop-all">Stop All</button></div>
<div class="x2-body"><div class="x2-rail"></div><div class="x2-main"></div></div></div>
<div class="x2-bubble" data-action="restore" title="Restore ${escapeHtml(APP_TITLE)}"></div>
<div class="x2-toast"></div>`;
    document.body.appendChild(root);
    UI.root = root;
    root.addEventListener("click", onClick);
    root.addEventListener("change", onChange);
    root.addEventListener("mousedown", bringToFront);
    root.addEventListener("focusout", () => { if (UI.pendingRender) setTimeout(scheduleRender, 50); });
    root.addEventListener("keydown", e => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && e.target.dataset.role === "input") { e.preventDefault(); loadFromTextarea(); }
      if (e.key === "Enter" && e.target.dataset.role === "sfdc-input") { const job = UI.jobs.get(e.target.dataset.key); if (job) setManualSfdc(job, e.target.value); }
    });
    if (typeof window.showDirectoryPicker !== "function") {
      const f = root.querySelector("[data-role=folder]");
      f.disabled = true;
      f.title = "Folder selection is not supported in this browser; files go to Downloads.";
    }
    bringToFront();
    configureConcurrency(UI.workers);
    UI.ticker = setInterval(tick, 1000);
    renderNow();
    window[APP_NS] = {
      version: APP_VERSION,
      adapter: ADAPTER_VERSION,
      show() { if (!UI.root) return; UI.minimized = false; UI.root.classList.remove("x2-min"); bringToFront(); scheduleRender(); },
      close: closeApp,
      jobs: () => jobsInOrder()
    };
  }
  // === SHARED BATCH UI SHELL END ===

  // ===========================================================================
  // KCS GENERATOR v2 — KCS-ONLY SECTION (independent of the Auditor)
  // ===========================================================================
  const FENCE = "```";
  const KCS_DRAFT_HEADER = "KCS GENERATOR — DRAFT GENERATION";
  const KCS_QUALITY_HEADER = "KCS GENERATOR — QUALITY REVIEW + FINALIZATION";
  const KCS_REPAIR_HEADER = "KCS GENERATOR — QUALITY REPAIR";
  const KNOWLEDGE_ACTIONS = Object.freeze([
    "CREATE KCS", "UPDATE EXISTING KCS", "UPDATE ADMIN/TECH GUIDE", "CREATE/UPDATE RUNBOOK",
    "KNOWN ISSUE/RELEASE NOTE", "NO KNOWLEDGE ACTION", "UNDETERMINED"
  ]);
  const REVIEW_KINDS = Object.freeze(["BLOCKER", "VALIDATE", "SME_REVIEW", "SOURCE", "STYLE"]);
  const REVIEW_KIND_ALIASES = Object.freeze({
    BLOCKING: "BLOCKER", CRITICAL: "BLOCKER", ERROR: "BLOCKER", MUST_FIX: "BLOCKER",
    VERIFY: "VALIDATE", VALIDATION: "VALIDATE", NEEDS_VALIDATION: "VALIDATE", FRESHNESS: "VALIDATE", TIMING: "VALIDATE",
    SME: "SME_REVIEW", TECHNICAL_REVIEW: "SME_REVIEW", INTERNAL_MECHANICS: "SME_REVIEW", SME_VALIDATION: "SME_REVIEW",
    CITATION: "SOURCE", SOURCES: "SOURCE", SOURCE_GOVERNANCE: "SOURCE", PROVENANCE: "SOURCE", REFERENCE: "SOURCE",
    STYLE_ISSUE: "STYLE", WORDING: "STYLE", FORMAT: "STYLE", CLARITY: "STYLE"
  });
  const SOURCE_REF_NAMES = Object.freeze(["Source References", "Sources", "References"]);
  const INTERNAL_NOTE_NAMES = Object.freeze(["Internal Notes", "TAC-only Internal Notes", "Internal Notes for TAC", "TAC Internal Notes"]);
  const KCS_TYPE_HEADINGS = Object.freeze({
    TROUBLESHOOTING: Object.freeze([["Issue", "Symptoms", "Problem"], ["Environment"], ["Cause"], ["Resolution", "Solution"], SOURCE_REF_NAMES]),
    HOW_TO: Object.freeze([["Question", "Goal", "Objective"], ["Environment"], ["Answer", "Procedure", "Steps"], SOURCE_REF_NAMES])
  });

  // ---------------------------------------------------------------------------
  // Markdown section helpers
  // ---------------------------------------------------------------------------
  function headingInfo(line) {
    let m = String(line || "").match(/^\s*(#{1,4})\s+(.+?)\s*#*\s*$/);
    if (m) return { level: m[1].length, title: m[2].replace(/\*\*/g, "").replace(/:\s*$/, "").trim() };
    m = String(line || "").match(/^\s*\*\*([^*\n]{2,80}?):?\*\*:?\s*$/);
    if (m) return { level: 2, title: m[1].trim() };
    return null;
  }
  function sectionRegex(names) {
    return new RegExp(`^(?:${names.map(n => escapeRegExp(n)).join("|")})(?:\\s*\\([^)]*\\))?\\s*:?$`, "i");
  }
  function findSectionRanges(text, names) {
    const lines = String(text || "").replace(/\r/g, "").split("\n");
    const re = sectionRegex(names);
    const ranges = [];
    let inCode = false;
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*```/.test(lines[i])) { inCode = !inCode; continue; }
      if (inCode) continue;
      const h = headingInfo(lines[i]);
      if (!h || !re.test(h.title)) continue;
      let end = lines.length;
      let code = false;
      for (let j = i + 1; j < lines.length; j++) {
        if (/^\s*```/.test(lines[j])) { code = !code; continue; }
        if (code) continue;
        const n = headingInfo(lines[j]);
        if (n && n.level <= h.level) { end = j; break; }
      }
      ranges.push({ start: i, bodyStart: i + 1, end });
      i = end - 1;
    }
    return { lines, ranges };
  }
  function extractSection(text, names) {
    const { lines, ranges } = findSectionRanges(text, names);
    if (!ranges.length) return "";
    return ranges.map(r => lines.slice(r.bodyStart, r.end).join("\n")).join("\n").trim();
  }
  function hasSection(text, names) {
    return findSectionRanges(text, names).ranges.length > 0;
  }
  function removeSections(text, names) {
    const { lines, ranges } = findSectionRanges(text, names);
    if (!ranges.length) return String(text || "");
    const drop = new Set();
    for (const r of ranges) for (let i = r.start; i < r.end; i++) drop.add(i);
    return lines.filter((_, i) => !drop.has(i)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }
  function stripInternalMetadata(text) {
    return String(text || "")
      .split(/\r?\n/)
      .filter(line => !line.includes(REUSE_META_PREFIX))
      .filter(line => !/^\s*\**\s*(?:KCS_DECISION|KCS_TYPE|EXISTING_KCS|CONTENT_MATCH|MERGEABILITY|DECISION_REASON|QUALITY_VERDICT)\s*\**\s*:/i.test(line))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  function effectiveKcsType(header, artifact) {
    const t = String(header?.type || "").toUpperCase().replace(/[\s-]+/g, "_");
    if (/HOW/.test(t)) return "HOW_TO";
    if (/TROUBLE/.test(t)) return "TROUBLESHOOTING";
    if (hasSection(artifact, ["Question", "Goal", "Objective"]) && !hasSection(artifact, ["Cause"])) return "HOW_TO";
    return "TROUBLESHOOTING";
  }
  function kcsTypeLabel(type) {
    return type === "HOW_TO" ? "How-To KCS" : "Troubleshooting KCS";
  }
  function kcsDecisionLabel(decision) {
    return ({ CREATE: "Create new KCS", UPDATE_EXISTING: "Update existing KCS", NO_KCS: "No KCS recommended" })[decision] || "Decision ?";
  }

  // ---------------------------------------------------------------------------
  // Audit decision intake (v2 Auditor and v1 field names)
  // ---------------------------------------------------------------------------
  function extractAuditDecision(answer) {
    const a = sanitizeGeneratedText(answer);
    const first = (...labels) => {
      for (const l of labels) { const v = extractFieldBlock(a, l); if (v) return v; }
      return "";
    };
    const actionRaw = first("Recommended Action", "Primary Knowledge Action", "Recommended Knowledge Action", "Knowledge Action");
    return {
      product: first("Product Family"),
      target: first("Target Ticket"),
      reportedIssue: first("Reported Issue", "Issue Summary"),
      technicalConclusion: first("Technical Conclusion", "Technical Finding", "Root Cause"),
      guidance: first("Immediate Operational Guidance"),
      caveat: first("Important Technical Caveat"),
      engineeringConfirmation: first("Engineering Confirmation"),
      keyEvidence: first("Key Evidence"),
      worthiness: first("Knowledge Worthiness", "Knowledge Gap Assessment"),
      action: leadingDecision(actionRaw, KNOWLEDGE_ACTIONS) || "",
      actionRaw,
      closestLink: first("Closest Existing KCS/Doc Link", "Existing KCS Decision", "Existing Knowledge Coverage"),
      reusableGap: first("1-Line Reusable Gap", "Reusable Knowledge Gap", "Knowledge Gap"),
      tacLearning: first("TAC Learning")
    };
  }
  function validateAuditDecision(decision) {
    const errors = [];
    if (!decision) return ["Audit answer could not be parsed."];
    if (!oneLine(decision.technicalConclusion)) errors.push("Audit has no Technical Conclusion.");
    if (!decision.action) errors.push("Audit has no recognizable Recommended Action.");
    return errors;
  }
  function auditDecisionPacket(audit) {
    if (!audit) {
      return `AUDIT DECISION
No validated Audit decision exists in Case Chat for this case. Derive the knowledge decision yourself from the native TACO analysis and the Jira/Salesforce case history. Do not mention the missing Audit in the artifact.`;
    }
    const d = audit.decision;
    const line = (label, value, max = 900) => oneLine(value) ? `- ${label}: ${clip(cleanText(value), max)}` : "";
    return [
      `AUDIT DECISION (validated Audit, Case Chat #${audit.followupId} on TACO #${audit.investigationId}) — a routing input, not proof. Re-check it against the native records.`,
      line("Recommended knowledge action", d.actionRaw || d.action, 300),
      line("Knowledge worthiness", d.worthiness, 400),
      line("Closest existing KCS/doc", d.closestLink, 500),
      line("Reusable gap", d.reusableGap, 400),
      line("Reported issue", d.reportedIssue),
      line("Technical conclusion", d.technicalConclusion, 1400),
      line("Immediate operational guidance", d.guidance),
      line("Important caveat", d.caveat, 500),
      line("Engineering confirmation", d.engineeringConfirmation, 500),
      line("Key evidence", d.keyEvidence, 1200),
      d.action === "NO KNOWLEDGE ACTION" ? "- The Audit recommended NO KNOWLEDGE ACTION. Return KCS_DECISION: NO_KCS unless the native evidence clearly shows a durable, reusable gap." : ""
    ].filter(Boolean).join("\n");
  }

  // ---------------------------------------------------------------------------
  // Prompts
  // ---------------------------------------------------------------------------
  function kcsQualityRubric() {
    return `KCS QUALITY RUBRIC (generic; applies to every product)
1. One problem or one task per article. The title uses the words a customer or engineer would search for (symptom or goal), not the root cause or internal jargon.
2. The public body is customer-safe: no customer/tenant names or IDs, case numbers, internal hostnames, internal Jira keys, people names, or internal implementation identifiers (feature flags, service/pod names, internal datasets, raw backend fields). Describe the supported, observable behavior instead.
3. Every material technical claim (cause, fix, setting path, command, API behavior, version scope, limit, timing) carries an [R#] citation to a maintained source or to original Engineering evidence. Exact timings, prevalence, limits and version scope appear only when a cited source states them; otherwise generalize and flag for validation.
4. A hypothesis is never presented as a confirmed cause. When the cause is not confirmed, say what is known and what to check.
5. Resolution/Answer steps are numbered, actionable, performed with Support- or customer-accessible tools, and end with a verification step.
6. TAC-only context (escalation path, Jira links, internal evidence, backend observations, case-specific history) belongs in Internal Notes, never in the public body.
7. Do not duplicate an existing article. When an existing KCS already covers the problem, write UPDATE content addressed to that article and name it in EXISTING_KCS.
8. Concise, neutral, present tense. No filler, no marketing language, no references to this conversation, tools or prompts.`;
  }
  function kcsTemplates() {
    return `TEMPLATES (choose one; use exactly these markdown headings)
TROUBLESHOOTING:
# <Symptom-focused title>
## Issue
## Environment
## Cause
## Resolution
## Additional Information
## Source References
## Internal Notes (TAC only)

HOW_TO:
# How to <goal>
## Question
## Environment
## Answer
## Additional Information
## Source References
## Internal Notes (TAC only)`;
  }
  function kcsSourceRules() {
    return `SOURCE RULES
- Number sources R1..Rn in order of first use and cite them inline as [R1] or [R1, R2].
- Source References lines use exactly: - [R1] <title> — <URL or "no URL"> — <KCS | Documentation | Jira | Confluence | Case record | TACO analysis>
- Prefer verified URLs listed in this prompt or native records you actually inspected. Never invent URLs, article numbers or document titles.
- Case records and TACO analysis may support Internal Notes. A public Cause/Resolution claim needs maintained knowledge or original Engineering evidence; otherwise state it conservatively and flag it for validation.
- Every [R#] used in the body must be defined in Source References.`;
  }
  function kcsTarget(job) {
    return job.xsup ? `${job.xsup} / SFDC ${job.caseNumber}` : `SFDC ${job.caseNumber}`;
  }
  function buildKcsDraftPrompt(job, audit) {
    const profile = getProductProfile(job.productKey);
    if (!profile) throw new Error("Select a product before generating the KCS.");
    return `${KCS_DRAFT_HEADER}

TARGET
Ticket: ${kcsTarget(job)}
TACO investigation: #${job.investigationId} 
Product: ${profile.label}

PURPOSE
Write one reusable Salesforce KCS draft from this case. Inspect the Jira/Engineering history, Salesforce case history, attachments and TACO analysis available in TACopilot for this case.

${auditDecisionPacket(audit)}

MERGEABILITY GATE (do this before writing)
1. Search Salesforce KCS and product documentation for an article that already covers this symptom/goal for ${profile.label}.
2. CONTENT_MATCH: HIGH (same problem and fix), PARTIAL (same problem, missing or outdated fix/scope), LOW (related topic only), NONE.
3. HIGH or PARTIAL with a maintained article → KCS_DECISION: UPDATE_EXISTING, and write the article content as the updated version of that article.
4. No durable, reusable, non-obvious knowledge (one-off misconfiguration, basic check already documented, purely case-specific) → KCS_DECISION: NO_KCS and an empty artifact.
5. Otherwise → KCS_DECISION: CREATE. "No KCS found" alone is not a reason to create one.

${kcsQualityRubric()}

${kcsTemplates()}

${kcsSourceRules()}

${verifiedUrlPromptBlock(job.enrichment?.verifiedUrls)}Return EXACTLY this structure:
KCS_DECISION: CREATE | UPDATE_EXISTING | NO_KCS
KCS_TYPE: TROUBLESHOOTING | HOW_TO
EXISTING_KCS: <title + direct link of the matched article, or None>
CONTENT_MATCH: HIGH | PARTIAL | LOW | NONE
MERGEABILITY: MERGEABLE | NOT_MERGEABLE | NOT_APPLICABLE
DECISION_REASON: <one sentence>
${KNOWLEDGE_FINAL_DELIMITER}
<the complete KCS article in markdown using one template above, or nothing when NO_KCS>`.trim();
  }
  function reviewItemsJsonContract() {
    return `${FENCE}json
[
  {"kind": "BLOCKER | VALIDATE | SME_REVIEW | SOURCE | STYLE", "target": "<short exact phrase copied from the final artifact>", "issue": "<what is wrong, unsupported or risky>", "action": "<what the reviewer must do>", "refs": ["R1"]}
]
${FENCE}
Kinds: BLOCKER = must be fixed before publication; VALIDATE = a claim needing current validation (timing, version, limit, behavior); SME_REVIEW = technical accuracy or internal-mechanics exposure for an SME; SOURCE = citation/provenance problem; STYLE = clarity/format. Return [] when nothing remains.`;
  }
  function buildKcsQualityPrompt(job, draft, audit) {
    return `${KCS_QUALITY_HEADER}

TARGET
Ticket: ${kcsTarget(job)}
TACO investigation: #${job.investigationId} 
Product: ${productLabel(job.productKey)}

TASK
Review the draft below against the rubric and the native case/Engineering evidence, fix every problem you can, and return a reviewed final draft for independent SME validation (NOT automatically publication-ready). Re-check the mergeability decision. Keep [R#] citations consistent with Source References. List only the issues that still need a human after your fixes.

${kcsQualityRubric()}

${kcsSourceRules()}

${audit ? `AUDIT ROUTING (validated Audit Case Chat #${audit.followupId}): ${clip(audit.decision.actionRaw || audit.decision.action, 300)}` : "AUDIT ROUTING: no validated Audit; rely on the native evidence."}

${verifiedUrlPromptBlock(job.enrichment?.verifiedUrls)}DRAFT DECISION
KCS_DECISION: ${draft.decision || "?"}
KCS_TYPE: ${draft.type || "?"}
EXISTING_KCS: ${draft.existing || "None"}
CONTENT_MATCH: ${draft.contentMatch || "?"}
MERGEABILITY: ${draft.mergeability || "?"}
DECISION_REASON: ${draft.reason || "?"}

DRAFT ARTICLE
${clip(draft.artifact, 16000)}

Return EXACTLY this structure:
QUALITY_VERDICT: PASS | PASS_WITH_REVIEW | FAIL
KCS_DECISION: CREATE | UPDATE_EXISTING | NO_KCS
KCS_TYPE: TROUBLESHOOTING | HOW_TO
EXISTING_KCS: <title + link, or None>
CONTENT_MATCH: HIGH | PARTIAL | LOW | NONE
MERGEABILITY: MERGEABLE | NOT_MERGEABLE | NOT_APPLICABLE
DECISION_REASON: <one sentence>
REVIEW_ITEMS:
${reviewItemsJsonContract()}
${KNOWLEDGE_FINAL_DELIMITER}
<the complete final KCS article in markdown>`.trim();
  }
  function buildKcsRepairPrompt(job, artifact, issues) {
    return `${KCS_REPAIR_HEADER}

TARGET
Ticket: ${kcsTarget(job)} · TACO #${job.investigationId}  · ${productLabel(job.productKey)}

The final article below still has these problems:
${issues.map((x, i) => `${i + 1}. ${x}`).join("\n")}

Fix them. Change only what is needed; keep the template headings, the [R#] numbering and the Source References format. If a claim cannot be supported, generalize it or move it to Internal Notes instead of inventing a source.

${kcsSourceRules()}

ARTICLE
${clip(artifact, 16000)}

Return EXACTLY this structure:
QUALITY_VERDICT: PASS | PASS_WITH_REVIEW | FAIL
REVIEW_ITEMS:
${reviewItemsJsonContract()}
${KNOWLEDGE_FINAL_DELIMITER}
<the complete repaired KCS article in markdown>`.trim();
  }

  // ---------------------------------------------------------------------------
  // Parsers
  // ---------------------------------------------------------------------------
  function headerValue(head, key) {
    const m = String(head || "").match(new RegExp(`^\\s*\\**\\s*${key}\\s*\\**\\s*:\\s*\\**\\s*(.+?)\\s*\\**\\s*$`, "im"));
    return m ? cleanText(m[1]) : "";
  }
  function splitOnDelimiter(raw) {
    const text = String(raw || "").replace(/\r/g, "");
    const idx = text.indexOf(KNOWLEDGE_FINAL_DELIMITER);
    if (idx >= 0) return { head: text.slice(0, idx), body: text.slice(idx + KNOWLEDGE_FINAL_DELIMITER.length), delimited: true };
    return { head: text, body: "", delimited: false };
  }
  function parseKcsDecisionHeader(raw) {
    const { head, body, delimited } = splitOnDelimiter(raw);
    let artifact = delimited ? body : "";
    if (!delimited) {
      const m = head.match(/^#\s+.+$/m);
      if (m) artifact = head.slice(m.index);
    }
    artifact = stripInternalMetadata(sanitizeGeneratedText(artifact));
    const decisionRaw = headerValue(head, "KCS_DECISION").toUpperCase().replace(/[\s-]+/g, "_");
    const decision = /^UPDATE/.test(decisionRaw) ? "UPDATE_EXISTING" : /^NO/.test(decisionRaw) ? "NO_KCS" : /^CREATE/.test(decisionRaw) ? "CREATE" : "";
    const typeRaw = headerValue(head, "KCS_TYPE");
    const existing = headerValue(head, "EXISTING_KCS");
    return {
      decision,
      type: effectiveKcsType({ type: typeRaw }, artifact),
      existing: /^none\b/i.test(existing) ? "" : existing,
      contentMatch: (headerValue(head, "CONTENT_MATCH").toUpperCase().match(/HIGH|PARTIAL|LOW|NONE/) || [""])[0],
      mergeability: (headerValue(head, "MERGEABILITY").toUpperCase().replace(/[\s-]+/g, "_").match(/NOT_MERGEABLE|MERGEABLE|NOT_APPLICABLE/) || [""])[0],
      reason: headerValue(head, "DECISION_REASON"),
      artifact,
      delimited
    };
  }
  function normalizeReviewKind(value) {
    const k = String(value || "").toUpperCase().replace(/[^A-Z]+/g, "_").replace(/^_+|_+$/g, "");
    if (REVIEW_KINDS.includes(k)) return k;
    if (REVIEW_KIND_ALIASES[k]) return REVIEW_KIND_ALIASES[k];
    const first = k.split("_")[0];
    return REVIEW_KIND_ALIASES[first] || (REVIEW_KINDS.find(x => x.startsWith(first)) || "VALIDATE");
  }
  function normalizeRefs(value) {
    const raw = Array.isArray(value) ? value.join(" ") : String(value || "");
    return [...new Set((raw.match(/R\d+/gi) || []).map(x => x.toUpperCase()))];
  }
  function normalizeReviewItem(raw, source = "model") {
    if (!raw || typeof raw !== "object") return null;
    const item = {
      kind: normalizeReviewKind(raw.kind || raw.type || raw.severity || raw.category),
      target: oneLine(raw.target || raw.text || raw.claim || raw.quote || ""),
      issue: oneLine(raw.issue || raw.what || raw.problem || raw.why || ""),
      action: oneLine(raw.action || raw.fix || raw.recommendation || raw.outcome || ""),
      refs: normalizeRefs(raw.refs || raw.references || raw.sources),
      source
    };
    if (/^(?:none|n\/a|-)?$/i.test(item.target)) item.target = "";
    return item.issue || item.target ? item : null;
  }
  function locateJsonArray(text) {
    const s = String(text || "");
    const fence = s.match(/```(?:json)?\s*\n([\s\S]*?)\n?\s*```/i);
    if (fence && /^\s*[[{]/.test(fence[1])) return fence[1];
    const start = s.indexOf("[");
    if (start < 0) return null;
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < s.length; i++) {
      const ch = s[i];
      if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === "\"") inStr = false; continue; }
      if (ch === "\"") inStr = true;
      else if (ch === "[") depth++;
      else if (ch === "]" && --depth === 0) return s.slice(start, i + 1);
    }
    return null;
  }
  function parseReviewItemsJson(text) {
    const block = locateJsonArray(text);
    if (block == null) return null;
    const attempts = [
      block,
      block.replace(/,\s*([\]}])/g, "$1"),
      block.replace(/[“”]/g, "\"").replace(/[‘’]/g, "'").replace(/,\s*([\]}])/g, "$1")
    ];
    for (const candidate of attempts) {
      try {
        const parsed = JSON.parse(candidate);
        const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : Array.isArray(parsed?.review_items) ? parsed.review_items : null;
        if (!list) continue;
        return list.map(x => normalizeReviewItem(x, "model")).filter(Boolean);
      } catch (_) { /* try next repair */ }
    }
    return null;
  }
  // Legacy pipe format: "REVIEW_ITEM: KIND | target | issue | action | R1,R2"
  // or "- [KIND] target | issue | action".
  function parseLegacySpecialReviewItems(text) {
    const items = [];
    for (const line of String(text || "").split(/\r?\n/)) {
      let m = line.match(/^\s*(?:[-*]\s*)?(?:REVIEW_ITEM|SPECIAL_REVIEW|SPECIAL REVIEW ITEM|REVIEW)\s*:\s*(.+)$/i);
      let parts;
      if (m && m[1].includes("|")) parts = m[1].split("|").map(x => x.trim());
      else if ((m = line.match(/^\s*[-*]\s*\[([A-Z_ ]{3,20})\]\s*(.+)$/)) && m[2].includes("|")) parts = [m[1], ...m[2].split("|").map(x => x.trim())];
      else continue;
      const item = normalizeReviewItem({ kind: parts[0], target: parts[1], issue: parts[2], action: parts[3], refs: parts[4] }, "legacy");
      if (item) items.push(item);
    }
    return items;
  }
  function parseKcsReviewItems(header) {
    const json = parseReviewItemsJson(header);
    if (json) return { items: json, format: "json" };
    const legacy = parseLegacySpecialReviewItems(header);
    return legacy.length ? { items: legacy, format: "legacy" } : { items: [], format: "none" };
  }
  function parseKcsQualityResponse(rawAnswer) {
    const { head, body, delimited } = splitOnDelimiter(rawAnswer);
    const review = parseKcsReviewItems(head);
    const header = parseKcsDecisionHeader(rawAnswer);
    let artifact = header.artifact;
    if (!delimited && artifact) artifact = artifact.replace(/```json[\s\S]*?```/gi, "").trim();
    const verdictRaw = headerValue(head, "QUALITY_VERDICT").toUpperCase().replace(/[\s-]+/g, "_");
    return {
      verdict: (verdictRaw.match(/PASS_WITH_REVIEW|PASS|FAIL/) || [""])[0],
      items: review.items,
      format: review.format,
      decision: header.decision,
      type: header.type,
      existing: header.existing,
      contentMatch: header.contentMatch,
      mergeability: header.mergeability,
      reason: header.reason,
      artifact: delimited ? stripInternalMetadata(sanitizeGeneratedText(body)) : artifact,
      delimited
    };
  }

  // ---------------------------------------------------------------------------
  // Deterministic quality checks (generic)
  // ---------------------------------------------------------------------------
  function parseSourceReferences(artifact) {
    const map = new Map();
    const section = extractSection(artifact, SOURCE_REF_NAMES);
    for (const line of section.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:[-*]|\d+[.)])?\s*\[?(R\d+)\]?[\s:.)—–-]+(.+)$/i);
      if (!m) continue;
      const key = m[1].toUpperCase();
      const rest = m[2].trim();
      const md = rest.match(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/);
      const url = md ? md[2] : ((rest.match(/https?:\/\/[^\s<>)\]]+/) || [""])[0].replace(/[.,;]+$/, ""));
      const parts = rest.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/, "$1").split(/\s+[—–]\s+|\s+-\s+(?=\S)/).map(x => x.trim()).filter(Boolean);
      const title = (md ? md[1] : parts[0] || "").replace(/https?:\/\/\S+/, "").trim() || url;
      const typeHint = parts.length > 1 ? parts[parts.length - 1] : "";
      if (!map.has(key)) map.set(key, { key, title: oneLine(title), url, typeHint: /https?:/.test(typeHint) ? "" : oneLine(typeHint), rest });
    }
    return map;
  }
  function publicBodyOf(artifact) {
    return removeSections(removeSections(stripInternalMetadata(artifact), INTERNAL_NOTE_NAMES), SOURCE_REF_NAMES);
  }
  function usedReferenceIds(text) {
    const ids = new Set();
    for (const m of String(text || "").matchAll(/\[(R\d+(?:\s*[,;]\s*R\d+)*)\]/gi)) for (const k of m[1].match(/R\d+/gi) || []) ids.add(k.toUpperCase());
    return ids;
  }
  // Conservative, targeted checks: cannot identify every customer name.
  // An SME must still inspect the customer-facing body before publication.
  function publicExposureFindings(publicBody, job = {}) {
    const findings = [];
    const add = (label, re) => { if (re.test(publicBody)) findings.push(label); };
    add("Public body includes an internal XSUP/Jira issue key.", /\b(?:XSUP|PANW|JIRA)-\d+\b/i);
    add("Public body includes a TACopilot/internal Jira/Confluence/Salesforce URL.", /https?:\/\/(?:[^\s/]*\.)?(?:taco\.paloaltonetworks\.com|jira-dc\.paloaltonetworks\.com|confluence-dc\.paloaltonetworks\.com|paloaltonetworks\.lightning\.force\.com|[^\s/]*\.pan\.local)(?:[/:?#]|\b)/i);
    add("Public body includes an internal GitLab or private-network hostname.", /https?:\/\/(?:gitlab\.[^\s/]*\.(?:internal|corp|local)|[^\s/]+\.(?:internal|corp|local))(?:[/:?#]|\b)/i);
    if (job.caseNumber && new RegExp(`\\b${escapeRegExp(job.caseNumber)}\\b`).test(publicBody)) findings.push("Public body includes the originating SFDC case number.");
    if (job.xsup && new RegExp(`\\b${escapeRegExp(job.xsup)}\\b`, "i").test(publicBody) && !findings.some(x => x.includes("XSUP/Jira"))) findings.push("Public body includes the originating XSUP key.");
    for (const field of job.evidence?.structured_fields || []) {
      const label = oneLine(field.label || "");
      const value = oneLine(field.value || "");
      if (!/customer|tenant|account\s*name|organization\s*name|repository\s*name/i.test(label)) continue;
      if (value.length < 4 || value.length > 120 || /^(?:none|unknown|n\/a|not available|not exposed)$/i.test(value)) continue;
      if (new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(value)}(?![A-Za-z0-9])`, "i").test(publicBody)) {
        findings.push(`Public body contains case-specific ${label} value; remove or generalize it.`);
      }
    }
    return [...new Set(findings)];
  }
  function kcsDeterministicChecks(artifact, job = {}) {
    const errors = [];
    const warnings = [];
    const text = String(artifact || "");
    if (!cleanText(text)) return { errors: ["The final artifact is empty."], warnings, undefinedRefs: [], unusedRefs: [], missingHeadings: [], exposureFindings: [] };
    const type = effectiveKcsType(null, text);
    if (!/^#\s+\S/m.test(text)) errors.push("The article has no '# Title' heading.");
    const missingHeadings = KCS_TYPE_HEADINGS[type].filter(names => !hasSection(text, names)).map(names => names[0]);
    if (missingHeadings.length) errors.push(`Missing required section(s): ${missingHeadings.join(", ")}.`);
    if (hasUnbalancedMarkdownFence(text)) errors.push("Unbalanced markdown code fence.");
    const refs = parseSourceReferences(text);
    const bodyAndNotes = removeSections(text, SOURCE_REF_NAMES);
    const used = usedReferenceIds(bodyAndNotes);
    const undefinedRefs = [...used].filter(x => !refs.has(x));
    const unusedRefs = [...refs.keys()].filter(x => !used.has(x));
    if (undefinedRefs.length) errors.push(`Citation(s) used but not defined in Source References: ${undefinedRefs.join(", ")}.`);
    if (unusedRefs.length) warnings.push(`Source(s) defined but never cited: ${unusedRefs.join(", ")}.`);
    const publicBody = publicBodyOf(text);
    const exposureFindings = publicExposureFindings(publicBody, job);
    errors.push(...exposureFindings);
    const publicUsed = usedReferenceIds(publicBody);
    if (!publicUsed.size) errors.push("Public article has no citations; citations in Internal Notes do not establish public claim support.");
    for (const names of type === "HOW_TO" ? [["Answer"]] : [["Cause"], ["Resolution"]]) {
      const section = extractSection(text, names);
      if (oneLine(section) && !usedReferenceIds(section).size) errors.push(`${names[0]} section has no source citations for its material guidance.`);
    }
    for (const key of publicUsed) {
      if (!refs.has(key)) continue;
      const prov = inferProvenance(refs.get(key));
      if (!prov.public) warnings.push(`${key} cites internal/derived evidence in the public body; confirm original Engineering authority and maintain source context for SME review.`);
    }
    warnings.push("Automated checks cannot identify all customer names, tenant IDs, or unsupported claims; human technical review is mandatory.");
    return { errors, warnings, undefinedRefs, unusedRefs, missingHeadings, exposureFindings };
  }

  function sentencesOf(text) {
    return cleanText(String(text || "").replace(/^#+\s+.*$/gm, "")).split(/(?<=[.!?])\s+|\n+/).map(s => s.trim()).filter(Boolean);
  }
  function deriveDeterministicReviewItems(artifact, job = {}, checks = null) {
    const items = [];
    const publicBody = publicBodyOf(artifact);
    for (const s of sentencesOf(publicBody)) {
      if (/\b\d+(?:\.\d+)?\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?)\b/i.test(s) && !/\[R\d+/i.test(s)) {
        items.push({ kind: "VALIDATE", target: clip(s.replace(/^[-*\d.)\s]+/, ""), 140), issue: "Exact timing stated without a cited source.", action: "Cite a maintained source for the timing or generalize it.", refs: [], source: "deterministic" });
      }
      if (/\b(?:feature flags?|pods?|namespaces?|microservices?|firestore|internal (?:service|api|endpoint|table|dataset)|backend (?:table|dataset|field|flag))\b/i.test(s)) {
        items.push({ kind: "SME_REVIEW", target: clip(s.replace(/^[-*\d.)\s]+/, ""), 140), issue: "Internal implementation detail in the customer-facing body.", action: "Describe the supported observable behavior, or move the detail to Internal Notes.", refs: [...usedReferenceIds(s)], source: "deterministic" });
      }
    }
    const c = checks || kcsDeterministicChecks(artifact, job);
    for (const k of c.undefinedRefs) items.push({ kind: "SOURCE", target: `[${k}]`, issue: `Citation ${k} is not defined in Source References.`, action: "Define the source or remove the citation.", refs: [k], source: "deterministic" });
    for (const problem of c.exposureFindings || []) items.push({ kind: "BLOCKER", target: "", issue: problem, action: "Remove or generalize the internal/customer identifier from the public article; keep exact context only in Internal Notes.", refs: [], source: "deterministic" });
    for (const error of c.errors) if (/citations|source citations/i.test(error)) items.push({ kind: "BLOCKER", target: "", issue: error, action: "Attach appropriate original or maintained citations to material public claims before copy/publication.", refs: [], source: "deterministic" });
    for (const warning of c.warnings) if (/cites internal\/derived evidence/i.test(warning)) items.push({ kind: "SOURCE", target: "", issue: warning, action: "Confirm the originating Engineering evidence and obtain maintained authority for any reusable public claim.", refs: [], source: "deterministic" });
    return items;
  }
  function reviewItemKey(item) {
    return `${item.kind}|${oneLine(item.target || item.issue).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 80)}`;
  }
  function mergeReviewItems(primary, derived) {
    const out = [];
    const seen = new Set();
    for (const item of [...(primary || []), ...(derived || [])]) {
      if (!item) continue;
      const key = reviewItemKey(item);
      const targetKey = oneLine(item.target).toLowerCase();
      if (seen.has(key) || (targetKey && out.some(x => oneLine(x.target).toLowerCase() === targetKey && x.kind === item.kind))) continue;
      seen.add(key);
      out.push(item);
    }
    const order = k => REVIEW_KINDS.indexOf(k);
    return out.sort((a, b) => order(a.kind) - order(b.kind));
  }

  // Display-only consolidation: do not alter stored review items or publication gates.
  // Deterministic internal-citation reminders may duplicate a more specific model
  // SOURCE item for the same reference. Keep the model action and record both origins.
  function displayReviewItems(items) {
    const list = (items || []).filter(Boolean).map(item => ({ ...item, refs: [...(item.refs || [])] }));
    const filtered = [];
    for (const item of list) {
      const generic = item.kind === "SOURCE" && item.source === "deterministic"
        ? String(item.issue || "").match(/^(R\d+) cites internal\/derived evidence in the public body/i)
        : null;
      const source = generic?.[1]?.toUpperCase();
      const matching = source ? list.find(other =>
        other !== item && other.kind === "SOURCE" && other.source !== "deterministic" &&
        (other.refs || []).map(ref => String(ref).toUpperCase()).includes(source) &&
        /internal|jira|confluence|engineering|source|maintained|public/i.test(String(other.issue || ""))
      ) : null;
      if (matching) {
        matching.source = "model + deterministic";
        matching.additionalCheck = `Deterministic check also flags ${source} as internal/derived evidence.`;
        continue;
      }
      filtered.push(item);
    }
    return filtered;
  }

  // Tool releases and generation contracts are intentionally separate.
  // UI/report-only KCS v2.2.5 may consume the unchanged v2.2.3/v2.2.4 generation
  // contract, including Auditor v2.2.3. Do not auto-accept unknown future builds.
  const COMPATIBLE_AUDIT_VERSIONS = Object.freeze(["2.2.3", "2.2.4"]);
  const COMPATIBLE_KCS_VERSIONS = Object.freeze(["2.2.3", "2.2.4", "2.2.5"]);

  // ---------------------------------------------------------------------------
  // Reuse + Audit discovery + generation
  // ---------------------------------------------------------------------------
  function kcsFingerprint(job, audit) {
    return stableHashText(JSON.stringify({
      schema: KCS_REUSE_SCHEMA,
      product: job.productKey,
      taco: tacoReuseSignature(job.report),
      evidence: evidenceSignature(job.evidence),
      audit: audit ? `${audit.engine}:${audit.investigationId}:${audit.followupId}` : "none"
    }));
  }
  function buildKcsMeta(job, type, audit, extra = {}) {
    return {
      type, app: APP_ID, schema: type === "kcs_draft" ? KCS_DRAFT_REUSE_SCHEMA : KCS_REUSE_SCHEMA, v: APP_VERSION,
      engine: job.engine, inv: job.investigationId, case: job.caseNumber, xsup: job.xsup || "none",
      product: job.productKey, fp: kcsFingerprint(job, audit), taco: tacoReuseSignature(job.report),
      evts: Number(job.evidence?.latest_evidence_timestamp_ms) || 0,
      audit: audit ? audit.followupId : "none",
      ...extra
    };
  }
  function auditAcceptFor(job) {
    return (item, inv, meta, kind) => {
      if (kind !== "audit") return null;
      if (!meta || meta.type !== "audit" || meta.schema !== AUDIT_REUSE_SCHEMA) return { ok: false, reason: "Audit schema/metadata unavailable" };
      if (!COMPATIBLE_AUDIT_VERSIONS.includes(meta.v)) return { ok: false, reason: `Audit v${meta.v || "unknown"} is not in the explicitly supported Audit generation contract versions (${COMPATIBLE_AUDIT_VERSIONS.join(", ")})` };
      if (String(meta.case || "") !== String(job.caseNumber || "")) return { ok: false, reason: "Audit case mismatch" };
      if (meta.product !== job.productKey) return { ok: false, reason: "Audit product mismatch" };
      if (meta.engine !== inv?.engine || String(meta.inv || "") !== String(inv?.id || "")) return { ok: false, reason: "Audit engine/investigation mismatch" };
      if (job.xsup && meta.xsup !== job.xsup) return { ok: false, reason: "Audit XSUP mismatch" };
      const latest = Number(job.evidence?.latest_evidence_timestamp_ms) || 0;
      if (latest && Number(meta.evts || 0) < latest) return { ok: false, reason: "newer Jira/SFDC comment since this Audit" };
      const currentTaco = tacoReuseSignature(job.report);
      if (!currentTaco || meta.taco !== currentTaco) return { ok: false, reason: "Audit TACO basis differs from current report" };
      if (!meta.fp || !/^[a-f0-9]{16}$/i.test(meta.fp)) return { ok: false, reason: "Audit evidence fingerprint absent/invalid" };
      if (!meta.evfp || meta.evfp !== evidenceSignature(job.evidence)) return { ok: false, reason: "Audit original case evidence changed; run a current Audit or use native TACO" };
      const decision = extractAuditDecision(item.answer);
      const errors = validateAuditDecision(decision);
      return errors.length ? { ok: false, reason: errors[0] } : { ok: true, decision };
    };
  }

  async function findAuditDecision(job, progress = () => {}, maxInvestigations = 10) {
    if (!job.investigations?.length) return null;
    const found = await scanCaseChatHistory(job.caseNumber, job.investigations, {
      types: ["audit"], maxInvestigations, onProgress: progress, accept: auditAcceptFor(job)
    });
    if (!found.item) return null;
    return {
      decision: found.verdict.decision, followupId: found.item.id,
      investigationId: found.investigation.id, engine: found.investigation.engine,
      completedAt: followupTimestamp(found.item), meta: found.meta
    };
  }
  function kcsReuseCheck(job, meta, inv, audit) {
    if (!meta || meta.type !== "kcs" || meta.schema !== KCS_REUSE_SCHEMA) return { ok: false, reason: "missing/incompatible KCS schema" };
    if (!COMPATIBLE_KCS_VERSIONS.includes(meta.v)) return { ok: false, reason: `KCS generated with v${meta.v || "unknown"}; compatible generation versions: ${COMPATIBLE_KCS_VERSIONS.join(", ")}` };
    if (String(meta.case || "") !== String(job.caseNumber || "")) return { ok: false, reason: "case mismatch" };
    if (meta.product !== job.productKey) return { ok: false, reason: "product mismatch" };
    if (job.xsup && meta.xsup !== job.xsup) return { ok: false, reason: "XSUP mismatch" };
    if (meta.engine !== inv?.engine || String(meta.inv || "") !== String(inv?.id || "")) return { ok: false, reason: "KCS META engine/investigation mismatch" };
    const latest = Number(job.evidence?.latest_evidence_timestamp_ms) || 0;
    if (latest && Number(meta.evts || 0) < latest) return { ok: false, reason: "newer Jira/SFDC comment since this KCS" };
    const currentTaco = tacoReuseSignature(job.report);
    if (!currentTaco || meta.taco !== currentTaco) return { ok: false, reason: "KCS TACO report fingerprint differs" };
    const wantAudit = audit ? String(audit.followupId) : "none";
    if (String(meta.audit || "none") !== wantAudit) return { ok: false, reason: "Audit decision changed since this KCS" };
    if (!meta.fp || meta.fp !== kcsFingerprint(job, audit)) return { ok: false, reason: "KCS input/evidence fingerprint differs" };
    return { ok: true };
  }

  async function kcsPreflightScan(job) {
    if (!job.investigations?.length) return "No TACO investigation yet.";
    const audit = await findAuditDecision(job, () => {}, 4);
    const parts = [audit
      ? `Audit decision: Case Chat #${audit.followupId} (TACO #${audit.investigationId})`
      : "No validated Audit in Case Chat (native TACO + evidence will be used)"];
    const found = await scanCaseChatHistory(job.caseNumber, job.investigations, {
      types: ["kcs"], maxInvestigations: 4,
      accept: (item, inv, meta) => meta.type ? kcsReuseCheck(job, meta, inv, audit) : { ok: false, reason: "legacy KCS without META" }
    });
    parts.push(found.item ? `Reusable compatible KCS: Case Chat #${found.item.id} (generated v${found.meta?.v || "unknown"})` : (found.skipped.length ? `Prior KCS not reusable: ${clip(found.skipped[0], 65)}` : `No compatible KCS Case Chat`));
    return parts.join(" · ");
  }
  function kcsPublicationGate(result) {
    if (!result || !result.artifact || result.decision?.decision === "NO_KCS") return { readyForCopy: false, state: "NO_ARTICLE", reasons: ["No KCS article was generated."] };
    const reasons = [];
    if (!["PASS", "PASS_WITH_REVIEW"].includes(result.qualityVerdict)) reasons.push(`Quality verdict is ${result.qualityVerdict || "missing"}.`);
    if (result.reviewFormat !== "json") reasons.push("Machine-readable quality review items were not successfully returned.");
    reasons.push(...(result.checks?.errors || []));
    for (const item of result.items || []) if (item.kind === "BLOCKER") reasons.push(`Blocking review item: ${item.issue}`);
    // Review reminders remain visible and require SME validation, but are not
    // equivalent to a failed quality verdict or an actual publication blocker.
    return { readyForCopy: reasons.length === 0, state: reasons.length ? "NOT_READY" : "SME_VALIDATION_REQUIRED", reasons: [...new Set(reasons)] };
  }
  function finalizeKcsResult(job, { parsed, draft = null, audit, runs, reused, warnings, sourceVersion = APP_VERSION }) {
    const artifact = parsed.artifact || "";
    const checks = artifact ? kcsDeterministicChecks(artifact, job) : { errors: [], warnings: [], undefinedRefs: [], unusedRefs: [], missingHeadings: [], exposureFindings: [] };
    const items = artifact ? mergeReviewItems(parsed.items, deriveDeterministicReviewItems(artifact, job, checks)) : [];
    const pick = key => parsed[key] || draft?.[key] || "";
    job.result = {
      decision: {
        decision: pick("decision") || (artifact ? "CREATE" : "NO_KCS"),
        type: artifact ? effectiveKcsType({ type: parsed.type || draft?.type }, artifact) : (draft?.type || ""),
        existing: pick("existing"), contentMatch: pick("contentMatch"), mergeability: pick("mergeability"), reason: pick("reason")
      },
      artifact, items, reviewFormat: parsed.format || "none", qualityVerdict: parsed.verdict || "", checks,
      audit, runs, investigationId: job.investigationId, engine: job.engine,
      followupId: runs.repair?.followupId || runs.quality?.followupId || runs.draft?.followupId || "",
      reused: Boolean(reused), reuseReason: job.reuseReason || "", generationVersion: APP_VERSION, sourceVersion,
      warnings: [...warnings, ...checks.warnings], completedAt: Date.now()
    };
    job.result.publicationGate = kcsPublicationGate(job.result);
  }

  async function kcsGenerate(job, { allowReuse, forceFresh, progress }) {
    job.result = null;
    job.reuseReason = allowReuse ? `Checking compatible KCS generation contracts (${COMPATIBLE_KCS_VERSIONS.join(", ")}) and current evidence.` : "Fresh run selected or TACO refreshed; KCS reuse bypassed.";
    progress("Scanning Case Chat history across engines for a validated Audit decision…");
    const audit = await findAuditDecision(job, progress);
    progress(audit
      ? `Using compatible v${audit.meta?.v || APP_VERSION} Audit decision from Case Chat #${audit.followupId} (TACO #${audit.investigationId}).`
      : `No compatible Audit · using native TACO analysis, case evidence and retrieved URLs…`);
    if (allowReuse) {
      const found = await scanCaseChatHistory(job.caseNumber, job.investigations, {
        types: ["kcs"], onProgress: progress,
        accept: (item, inv, meta) => {
          if (!meta.type) return { ok: false, reason: "legacy KCS without META" };
          const check = kcsReuseCheck(job, meta, inv, audit);
          if (!check.ok) return check;
          const parsed = parseKcsQualityResponse(item.answer);
          if (!parsed.artifact) return { ok: false, reason: "no final artifact" };
          const checks = kcsDeterministicChecks(parsed.artifact, job);
          if (!["PASS", "PASS_WITH_REVIEW"].includes(parsed.verdict) || parsed.format !== "json") return { ok: false, reason: "prior KCS quality review not PASS/PASS_WITH_REVIEW + JSON" };
          if (checks.errors.length) return { ok: false, reason: checks.errors[0] };
          if (mergeReviewItems(parsed.items, deriveDeterministicReviewItems(parsed.artifact, job, checks)).some(i => i.kind === "BLOCKER")) return { ok: false, reason: "prior KCS has blocking review items" };
          return { ok: true, parsed };
        }
      });
      if (found.item) {
        job.reuseReason = `Reused compatible v${found.meta?.v || "unknown"} KCS quality review; TACO signature and evidence fingerprints matched.`;
        finalizeKcsResult(job, {
          parsed: found.verdict.parsed, audit, reused: true, warnings: [], sourceVersion: found.meta?.v || "unknown",
          runs: { quality: { followupId: found.item.id, answer: found.item.answer, investigationId: found.investigation.id, engine: found.investigation.engine, reused: true } }
        });
        job.result.investigationId = found.investigation.id;
        job.result.engine = found.investigation.engine;
        job.result.completedAt = followupTimestamp(found.item) || Date.now();
        progress(`Reused final KCS Case Chat #${found.item.id} (TACO #${found.investigation.id}).`);
        return;
      }
      job.reuseReason = found.skipped.length ? `Existing KCS not reusable: ${found.skipped[0]}` : `No prior compatible KCS found.`;
      if (found.skipped.length) progress(`No reusable KCS (${clip(found.skipped[0], 90)}) · generating…`);
    }
    const base = { caseNumber: job.caseNumber, investigationId: job.investigationId, engine: job.engine, onProgress: progress };
    const warnings = [];
    const runs = {};

    progress("Pass 1/2 · KCS draft with mergeability gate…");
    runs.draft = await runCaseChatPrompt({
      ...base, label: "KCS draft", forceFresh,
      question: appendReuseMarker(buildKcsDraftPrompt(job, audit), buildKcsMeta(job, "kcs_draft", audit))
    });
    const draft = parseKcsDecisionHeader(runs.draft.answer);
    if (draft.decision === "NO_KCS") {
      finalizeKcsResult(job, { parsed: { ...draft, artifact: "", items: [], format: "none" }, draft, audit, runs, reused: runs.draft.reused, warnings });
      progress("Draft decision: NO_KCS.");
      return;
    }
    if (!draft.artifact) {
      warnings.push("Draft did not include the final-artifact delimiter; the full answer was reviewed instead.");
      draft.artifact = stripInternalMetadata(sanitizeGeneratedText(runs.draft.answer));
    }

    progress("Pass 2/2 · quality review + finalization…");
    runs.quality = await runCaseChatPrompt({
      ...base, label: "KCS quality review", forceFresh,
      question: appendReuseMarker(buildKcsQualityPrompt(job, draft, audit), buildKcsMeta(job, "kcs", audit, { pass: "quality", draft: runs.draft.followupId }))
    });
    let quality = parseKcsQualityResponse(runs.quality.answer);
    if (quality.decision === "NO_KCS" && !quality.artifact) {
      finalizeKcsResult(job, { parsed: quality, draft, audit, runs, reused: runs.quality.reused, warnings });
      progress("Quality review decision: NO_KCS.");
      return;
    }
    if (!quality.artifact) {
      warnings.push("Quality pass returned no final artifact; the draft is shown instead.");
      quality = { ...quality, artifact: draft.artifact };
    }
    if (quality.format === "legacy") warnings.push("Review items were returned in the legacy pipe format.");
    if (quality.format === "none") warnings.push("Quality pass returned no machine-readable review items.");

    let checks = kcsDeterministicChecks(quality.artifact, job);
    let items = mergeReviewItems(quality.items, deriveDeterministicReviewItems(quality.artifact, job, checks));
    const blockers = list => list.filter(i => i.kind === "BLOCKER");
    if (!["PASS", "PASS_WITH_REVIEW"].includes(quality.verdict) || quality.format !== "json" || checks.errors.length || blockers(items).length) {
      const issues = [
        ...(!["PASS", "PASS_WITH_REVIEW"].includes(quality.verdict) ? [`Quality verdict is ${quality.verdict || "missing"}; repair or explicitly retain as NOT READY.`] : []),
        ...(quality.format !== "json" ? ["Quality response must contain valid JSON review items, including [] when none remain."] : []),
        ...checks.errors,
        ...blockers(items).map(b => `${b.issue}${b.target ? ` (target: "${clip(b.target, 120)}")` : ""}${b.action ? ` — ${b.action}` : ""}`)
      ];
      progress(`Quality gate: ${issues.length} blocking issue(s) · one repair pass…`);
      try {
        const repairRun = await runCaseChatPrompt({
          ...base, label: "KCS repair", forceFresh: true,
          question: appendReuseMarker(buildKcsRepairPrompt(job, quality.artifact, issues), buildKcsMeta(job, "kcs", audit, { pass: "repair", draft: runs.draft.followupId }))
        });
        const repaired = parseKcsQualityResponse(repairRun.answer);
        if (repaired.artifact) {
          const rChecks = kcsDeterministicChecks(repaired.artifact, job);
          const rItems = mergeReviewItems(repaired.items, deriveDeterministicReviewItems(repaired.artifact, job, rChecks));
          const score = (p, c, list) => c.errors.length * 3 + blockers(list).length * 3 + (p.verdict === "PASS" ? 0 : p.verdict === "PASS_WITH_REVIEW" ? 3 : 8) + (p.format === "json" ? 0 : 5);
          if (score(repaired, rChecks, rItems) < score(quality, checks, items)) {
            runs.repair = repairRun;
            quality = { ...quality, ...Object.fromEntries(Object.entries(repaired).filter(([, v]) => v !== "" && v != null)) };
            checks = rChecks;
            items = rItems;
          } else {
            warnings.push("Repair pass did not improve the article; the reviewed version is kept.");
          }
        } else {
          warnings.push("Repair pass returned no artifact; the reviewed version is kept.");
        }
      } catch (err) {
        if (isAbortError(err) || isCaseGuardError(err)) throw err;
        warnings.push(`Repair pass failed: ${oneLine(err.message).slice(0, 160)}`);
      }
    }
    finalizeKcsResult(job, { parsed: quality, draft, audit, runs, reused: runs.draft.reused && runs.quality.reused, warnings });
  }

  // ---------------------------------------------------------------------------
  // Clean copy + standalone KCS HTML
  // ---------------------------------------------------------------------------
  function inferProvenance(ref) {
    const u = String(ref?.url || "");
    const title = String(ref?.title || "").toLowerCase();
    const kind = String(ref?.typeHint || "").toLowerCase();
    const isPrivateUrl = /https?:\/\/(?:[^\s/]*\.)?(?:taco\.paloaltonetworks\.com|jira-dc\.paloaltonetworks\.com|confluence-dc\.paloaltonetworks\.com|paloaltonetworks\.lightning\.force\.com|[^\s/]*\.(?:internal|corp|local))(?:[/:?#]|$)/i.test(u);
    if (/jira|engineering|xsup/.test(kind) || /jira|\/browse\/[A-Z][A-Z0-9]+-\d+/i.test(u)) return { kind: "Jira", tone: "warn", public: false };
    if (/confluence|runbook/.test(kind) || /confluence/i.test(u)) return { kind: "Confluence", tone: "warn", public: false };
    if (/case record|sfdc|taco analysis/.test(kind) || /lightning\/r\/Case|salesforce\.com|\/taco\//i.test(u)) return { kind: "Case record", tone: "warn", public: false };
    // Classify an existing Salesforce Knowledge article as KCS, not a generic
    // internal page. It remains PRIVATE and must never enter public clean-copy links.
    if (/knowledge__kav/i.test(u)) return { kind: "KCS", tone: "warn", public: Boolean(u) && !isPrivateUrl };
    if (isPrivateUrl) return { kind: "Internal", tone: "warn", public: false };
    if (/\/articles\/|knowledgebase|knowledge\.paloaltonetworks/i.test(u) || /kcs|knowledge/.test(kind)) return { kind: "KCS", tone: "good", public: Boolean(u) };
    if (/(?:docs(?:-cortex)?|cortex-docs|live)\.paloaltonetworks\.com/i.test(u) || /documentation|admin guide|tech guide/.test(kind)) return { kind: "Documentation", tone: "good", public: Boolean(u) };
    if (/\bTACO\b|case chat/i.test(title)) return { kind: "TACO analysis", tone: "warn", public: false };
    return { kind: u ? "Web" : "Unlinked", tone: "", public: false };
  }

  function cleanKcsCopy(artifact) {
    if (!cleanText(artifact)) return "";
    const refs = parseSourceReferences(artifact);
    let body = publicBodyOf(artifact).replace(/[ \t]*\[R\d+(?:\s*[,;]\s*R\d+)*\]/gi, "");
    const links = [...refs.values()].filter(r => r.url && inferProvenance(r).public && ["KCS", "Documentation"].includes(inferProvenance(r).kind) && /^https?:\/\/(?:cortex-docs|docs(?:-cortex)?|live|knowledge(?:base)?)\.paloaltonetworks\.com(?:[\/:?#]|$)/i.test(r.url));
    if (links.length) body = `${body.trim()}\n\n## Related Links\n${links.map(r => `- ${r.title && r.title !== r.url ? `${r.title}: ` : ""}${r.url}`).join("\n")}`;
    return body.replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
  }
  function renderSourceReferencesHtml(refs, verifiedIndex, usedIds) {
    if (!refs.size) return `<p class="small">No Source References section.</p>`;
    const verified = new Set((verifiedIndex || []).map(v => v.url));
    const items = [...refs.values()].map(r => {
      const prov = inferProvenance(r);
      const canon = r.url ? canonicalVerifiedUrl(r.url) : null;
      const isVerified = canon && verified.has(canon.url);
      const href = safeUrl(r.url);
      return `<li id="x2-src-${escapeHtml(r.key)}"><b>[${escapeHtml(r.key)}]</b> ${href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(r.title || r.url)}</a>` : escapeHtml(r.title || "Untitled source")}
<div class="d"><span class="x2-pill ${prov.tone}">${escapeHtml(prov.kind)}</span>${isVerified ? ` <span class="x2-pill info">TACO-retrieved URL (not independently verified)</span>` : (href ? ` <span class="x2-pill warn">Not in TACO-retrieved index — verify source</span>` : "")}${usedIds.has(r.key) ? "" : ` <span class="x2-pill">Not cited</span>`}${prov.public ? "" : ` <span class="x2-pill warn">Internal source — public claims need maintained evidence</span>`}</div></li>`;
    }).join("");
    return `<ol class="x2-src-list">${items}</ol>`;
  }
  function reviewCalloutHtml(item, index) {
    const refs = (item.refs || []).map(k => `<a class="x2-ref" href="#x2-src-${escapeHtml(k)}">[${escapeHtml(k)}]</a>`).join(" ");
    return `<div class="x2-callout${item.kind === "BLOCKER" ? " blocker" : ""}" id="x2-review-${index + 1}"><b>#${index + 1} ${escapeHtml(item.kind.replace("_", " "))}</b>${escapeHtml(item.issue || "")}${item.action ? ` <i>→ ${escapeHtml(item.action)}</i>` : ""}${refs ? ` ${refs}` : ""}</div>`;
  }
  function applyReviewCallouts(html, items) {
    if (typeof DOMParser !== "function" || !items?.length) return { html, placed: new Set() };
    const doc = new DOMParser().parseFromString(`<div id="x2-kcs-root">${html}</div>`, "text/html");
    const root = doc.getElementById("x2-kcs-root");
    const blocks = [...root.querySelectorAll("p, li, td, h1, h2, h3, h4, blockquote, pre")];
    const norm = s => String(s || "").replace(/\[R\d+(?:\s*[,;]\s*R\d+)*\]/gi, "").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
    const placed = new Set();
    items.forEach((item, i) => {
      const target = norm(item.target);
      if (target.length < 4) return;
      const block = blocks.find(b => !b.querySelector("li") && norm(b.textContent).includes(target)) || blocks.find(b => norm(b.textContent).includes(target));
      if (!block) return;
      const raw = String(item.target || "").replace(/[*_`]/g, "").trim();
      const walker = doc.createTreeWalker(block, 4);
      let node;
      while ((node = walker.nextNode())) {
        const idx = node.nodeValue.toLowerCase().indexOf(raw.toLowerCase());
        if (idx < 0 || !raw) continue;
        const range = doc.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + raw.length);
        const mark = doc.createElement("mark");
        mark.className = `x2-flag${item.kind === "BLOCKER" ? " blocker" : ""}`;
        mark.title = `Review #${i + 1}: ${item.issue || item.kind}`;
        try { range.surroundContents(mark); } catch (_) { /* crosses element boundary */ }
        break;
      }
      const holder = doc.createElement("div");
      holder.innerHTML = reviewCalloutHtml(item, i);
      const callout = holder.firstElementChild;
      if (/^(?:LI|TD)$/.test(block.tagName)) block.appendChild(callout);
      else block.after(callout);
      placed.add(i);
    });
    return { html: root.innerHTML, placed };
  }
  function kcsVerdictText(job) {
    const r = job.result;
    if (!r) return job.status === "failed" ? "Failed" : "—";
    const d = r.decision || {};
    if (d.decision === "NO_KCS") return `No KCS · ${clip(d.reason || "no durable gap", 70)}`;
    const blockers = r.items.filter(i => i.kind === "BLOCKER").length;
    const gate = kcsPublicationGate(r);
    return `${gate.state === "NOT_READY" ? "NOT READY · " : "SME VALIDATION REQUIRED · "}${kcsDecisionLabel(d.decision)} · ${kcsTypeLabel(d.type)} · ${blockers ? `${blockers} blocker(s) · ` : ""}${displayReviewItems(r.items).length} review item(s) · ${r.audit ? "Audit-led" : "Native evidence"}`;
  }
  function kcsCopyText(job) {
    const r = job.result;
    if (!r) return "";
    if (!r.artifact) return `No KCS recommended for ${job.xsup || `SFDC ${job.caseNumber}`}: ${r.decision?.reason || "no durable, reusable knowledge gap."}`;
    if (!kcsPublicationGate(r).readyForCopy) return "";
    return cleanKcsCopy(r.artifact);
  }
  // v1 parity: KCS-only independently downloadable SME / Cortex Brain validation package.
  // Includes the canonical draft (with source references and internal context), not review UI.
  const CORTEX_BRAIN_KCS_VALIDATION_PROMPT = `MANDATORY VALIDATION — NOT PUBLICATION READY

This proposed KCS is generated content. It MUST be independently validated before it is published, copied into Salesforce Knowledge, sent to customers, or treated as authoritative.

You are reviewing a proposed Palo Alto Networks KCS article generated from an XSUP/support investigation. Independently validate the technical content using the internal Cortex Brain knowledge, source access, code/repository access, current product documentation, Engineering evidence, and other applicable authoritative sources available to you.

Validate every material technical claim, including product behavior, product/version/platform scope, prerequisites, root cause, limitations, timing statements, commands, PowerShell/CLI, XQL/SQL, API routes/request/response schemas, configuration or registry values, paths/files/logs, service actions, upgrade targets, workarounds, side effects, verification steps, and customer-facing versus TAC-only boundaries.

For each material issue found:
1. Quote or identify the exact claim/section.
2. Classify it as CORRECT, INCORRECT, OUTDATED, UNSUPPORTED, INCOMPLETE, or REQUIRES SME CONFIRMATION.
3. Cite the authoritative evidence used for the conclusion.
4. Provide the corrected wording/procedure when a change is needed.

Additional rules:
- Do not treat this generated KCS or any AI/Case Chat/TACO synthesis as authoritative evidence.
- Trace [R#] citations to the underlying source and verify that the source actually supports the specific claim.
- Distinguish historical/case-observed behavior from current supported product behavior.
- Verify exact runnable syntax and exact API/configuration contracts; do not assume plausible-looking syntax is correct.
- Confirm that internal implementation identifiers or Engineering-only mechanics are not presented as supported customer-facing guarantees unless maintained public/approved documentation explicitly supports them.
- Identify any unsupported generalization, missing prerequisite, dangerous side effect, stale version scope, or conflicting source.
- Preserve useful TAC-only context as internal-only; do not recommend publishing privileged/internal implementation detail merely because it is technically accurate.

At the end, provide:
- Publication assessment: READY / CHANGES REQUIRED / BLOCK
- Required changes before publication
- Any claims that still require named Product/Engineering/Documentation SME confirmation.`;

  function kcsSmeValidationPackage(job, result) {
    if (!result?.artifact) return "";
    return `${CORTEX_BRAIN_KCS_VALIDATION_PROMPT}

---
PROPOSED KCS CONTENT FOR INDEPENDENT SME VALIDATION
Artifact: ${job.xsup || job.key || "Unlinked XSUP"} — ${kcsTypeLabel(result.decision?.type)}
Product: ${productLabel(job.productKey)}
Related Salesforce Case: ${job.caseNumber || "Not available"}
Knowledge decision: ${kcsDecisionLabel(result.decision?.decision)}
Automated review: ${result.qualityVerdict || "UNAVAILABLE"} · ${kcsPublicationGate(result).state}
---

${stripInternalMetadata(result.artifact)}`.trim();
  }

  function kcsSmeValidationToolsHtml(job, result) {
    const payload = kcsSmeValidationPackage(job, result);
    if (!payload) return "";
    const suffix = result.decision?.decision === "UPDATE_EXISTING" ? "KCS_Update" : "KCS_Draft";
    const filename = `${safeFileName(job.xsup || "NOXSUP")}_SFDC-${safeFileName(job.caseNumber || "unknown")}_${suffix}_Cortex_Brain_Validation.md`;
    const id = `x2-sme-${safeFileName(job.xsup || job.caseNumber || "kcs")}`;
    const encoded = escapeHtml(encodeURIComponent(payload));
    // The link is a real user-activated download (no synthetic a.click() or external request).
    // A data: link also works with a standalone downloaded HTML document on macOS/Windows.
    return `<section class="x2-box internal" aria-label="SME Validation Tools" style="margin-top:26px">
<h2>SME Validation Tools</h2>
<p><strong>Internal SME use only.</strong> Independently validate this generated article in the approved internal Cortex Brain environment before publication. This package includes the original proposed KCS and source references, including TAC-only notes when present, but excludes the Auditor's review UI and other HTML controls.</p>
<div class="x2-copy-row" style="gap:8px;justify-content:flex-start;flex-wrap:wrap">
<button class="x2-copy" data-copy-target="${escapeHtml(id)}" type="button">Copy for Cortex Brain</button>
<a class="x2-copy" style="text-decoration:none" download="${escapeHtml(filename)}" href="data:text/markdown;charset=utf-8,${encoded}">Download for Cortex Brain (.md)</a>
</div>
<div id="${escapeHtml(id)}" data-raw="${encoded}" hidden></div>
<p class="small">Independent validation is required even when automated quality checks pass. Do not send this unvalidated draft to customers or publish it in Salesforce Knowledge.</p>
</section>`;
  }

  function kcsExportHtml(job, { embedded = false } = {}) {
    const r = job.result;
    const title = `${job.xsup || job.key} — KCS Draft`;
    if (!r) return htmlDoc(title, `${exportHeaderHtml(job, title, [], { embedded })}<div class="x2-box bad">No KCS result.</div>`);
    const d = r.decision || {};
    const md = (text, extra = {}) => safeMarkdownToHtml(text || "", { caseNumber: job.caseNumber, sfdcUrl: job.links?.sfdc, ...extra });
    const pills = [
      { text: productLabel(job.productKey), tone: "info" },
      { text: kcsDecisionLabel(d.decision), tone: d.decision === "NO_KCS" ? "warn" : "good" },
      { text: kcsTypeLabel(d.type) },
      r.qualityVerdict ? { text: `Quality: ${r.qualityVerdict.replace(/_/g, " ")}`, tone: r.qualityVerdict === "PASS" ? "good" : r.qualityVerdict === "FAIL" ? "bad" : "warn" } : null
    ];
    const gate = kcsPublicationGate(r);
    const displayItems = displayReviewItems(r.items);
    const sourceText = `${displayItems.length} distinct review finding(s)${displayItems.length !== (r.items || []).length ? ` (consolidated from ${(r.items || []).length} review signals)` : ""}`;
    const reviewNotice = `<div class="x2-box ${gate.readyForCopy ? "warn" : "bad"}" role="note" aria-label="Internal draft and publication safety warning">
<b>${gate.readyForCopy ? "INTERNAL DRAFT — SME VALIDATION REQUIRED" : "NOT READY — CLEAN COPY LOCKED"}</b>
<p>This article was generated with AI-assisted analysis for <b>internal review only</b>. It has not been approved for customers or publication in Salesforce Knowledge. An authorized SME must independently validate technical claims, commands, API procedures, version scope, citations and customer-identification risks.</p>
<p class="small"><b>Confidentiality:</b> The complete HTML report contains internal TAC/Engineering context and may contain customer-specific information. Do not distribute the full HTML or the Cortex Brain validation package externally.</p>
${gate.reasons.length ? `<ul>${gate.reasons.map(reason => `<li>${escapeHtml(reason)}</li>`).join("")}</ul>` : ""}
</div>`;
    const decisionBox = `<div class="x2-box info"><b>Knowledge recommendation: ${escapeHtml(kcsDecisionLabel(d.decision))}</b>${d.contentMatch ? ` · Existing-content match: ${escapeHtml(d.contentMatch)}` : ""}
<details><summary>Existing-article check and decision rationale</summary><table>
<tr><th style="width:200px">Existing KCS</th><td>${d.existing ? renderInlineMarkdown(d.existing) : "No matching existing article reported by Case Chat (not an exhaustive catalog guarantee)."}</td></tr>
${d.contentMatch ? `<tr><th>Content match</th><td>${escapeHtml(d.contentMatch)}</td></tr>` : ""}
${d.mergeability ? `<tr><th>Mergeability</th><td>${escapeHtml(d.mergeability.replace(/_/g, " "))}</td></tr>` : ""}
${d.reason ? `<tr><th>Reason</th><td>${renderInlineMarkdown(d.reason)}</td></tr>` : ""}
</table><p class="small">Case Chat evaluates CREATE / UPDATE EXISTING / NO KCS. Independently confirm Salesforce Knowledge matches before publishing or updating an article.</p></details></div>`;
    const auditDetails = r.audit
      ? `<div class="x2-box"><b>Audit decision used</b> — Case Chat #${escapeHtml(r.audit.followupId)} on TACO #${escapeHtml(r.audit.investigationId)}: ${escapeHtml(r.audit.decision.actionRaw || r.audit.decision.action)}${r.audit.decision.reusableGap ? `<div class="small">Reusable gap: ${renderInlineMarkdown(clip(r.audit.decision.reusableGap, 500))}</div>` : ""}</div>`
      : `<div class="x2-box">No compatible Audit was found. The KCS decision was derived from native TACO and case evidence instead.</div>`;
    const reuseHistory = `<table>
<tr><th style="width:230px">Running KCS tool</th><td>${escapeHtml(APP_VERSION)} · KCS generation contract ${escapeHtml(KCS_REUSE_SCHEMA)}</td></tr>
<tr><th>Case Chat generation version</th><td>${escapeHtml(r.sourceVersion || APP_VERSION)}${r.reused ? " (reused prior output)" : " (new output)"}</td></tr>
<tr><th>TACO analysis</th><td>${job.tacoRefreshed ? "Fresh investigation" : "Reused usable investigation"} #${escapeHtml(r.investigationId)} · ${escapeHtml(job.freshness?.reason || "")}</td></tr>
<tr><th>Audit decision input</th><td>${r.audit ? `Compatible v${escapeHtml(r.audit.meta?.v || "unknown")} Audit Case Chat #${escapeHtml(r.audit.followupId)}` : "No compatible Audit; native TACO + case evidence"}</td></tr>
<tr><th>KCS Case Chat</th><td>${r.reused ? "Reused" : "Generated"} #${escapeHtml(r.followupId)} · ${escapeHtml(r.reuseReason || "")}</td></tr>
<tr><th>Evidence match</th><td>${escapeHtml(clip(evidenceSignature(job.evidence), 28))} · TACO ${escapeHtml(clip(tacoReuseSignature(job.report), 28))}</td></tr></table>`;
    const supportingDetails = `<details><summary>Audit decision used</summary>${auditDetails}</details>
<details><summary>Processing &amp; Reuse History</summary>${reuseHistory}</details>`;
    const answersHtml = `<details><summary>Full Case Chat answers — internal</summary>${Object.entries(r.runs || {}).map(([k, v]) => `<h4>${escapeHtml(k)} · Case Chat #${escapeHtml(v.followupId)}${v.reused ? " (reused)" : ""}</h4>${md(v.answer)}`).join("")}</details>`;
    const warnings = (r.warnings || []).length
      ? `<details><summary>Automated warnings (${r.warnings.length})</summary><ul>${r.warnings.map(w => `<li>${escapeHtml(w)}</li>`).join("")}</ul></details>` : "";
    const header = `${exportHeaderHtml(job, title, pills, { embedded })}${reviewNotice}${decisionBox}`;
    if (!r.artifact) {
      return htmlDoc(title, `${header}
<div class="x2-box warn"><b>No article produced.</b> ${escapeHtml(d.reason || "No durable, reusable knowledge gap identified.")} Review the decision before treating it as final.</div>
${supportingDetails}${warnings}${enrichmentDetailsHtml(job.enrichment, { includeEscalation: false })}${answersHtml}`);
    }
    const refs = parseSourceReferences(r.artifact);
    const refIds = new Set(refs.keys());
    const used = usedReferenceIds(removeSections(r.artifact, SOURCE_REF_NAMES));
    const publicHtml = md(publicBodyOf(r.artifact), { sourceRefIds: refIds });
    const withCallouts = applyReviewCallouts(publicHtml, displayItems);
    const internal = extractSection(r.artifact, INTERNAL_NOTE_NAMES);
    const clean = gate.readyForCopy ? cleanKcsCopy(r.artifact) : "";
    const suffix = d.decision === "UPDATE_EXISTING" ? "KCS_Update" : "KCS_Draft";
    const cleanFile = `${safeFileName(job.xsup || "NOXSUP")}_SFDC-${safeFileName(job.caseNumber || "unknown")}_${suffix}_Clean_SME_Review.md`;
    const encodedClean = escapeHtml(encodeURIComponent(clean));
    const cleanActions = gate.readyForCopy
      ? `<div class="x2-box"><b>Clean KCS draft — SME review only</b>
<div class="x2-copy-row" style="gap:8px;justify-content:flex-start;flex-wrap:wrap;margin-top:8px">
<button class="x2-copy" data-copy-target="x2-clean-kcs" type="button">Copy Clean KCS (SME draft)</button>
<a class="x2-copy" style="text-decoration:none" download="${escapeHtml(cleanFile)}" href="data:text/markdown;charset=utf-8,${encodedClean}">Download Clean KCS (.md)</a>
</div><div id="x2-clean-kcs" data-raw="${encodedClean}" hidden></div>
<p class="small">This copy omits TAC-only notes, internal [R#] source markers and review callouts. It is not publication approval. The full article appears once below.</p></div>`
      : `<div class="x2-box bad"><b>Clean KCS copy unavailable.</b> Resolve the blocking findings before copying or publishing. The full article remains available for internal review.</div>`;
    const reviewList = displayItems.length
      ? `<ol class="x2-review-list">${displayItems.map((item, i) => `<li><span class="x2-pill ${item.kind === "BLOCKER" ? "bad" : item.kind === "STYLE" ? "" : "warn"}">${escapeHtml(item.kind.replace("_", " "))}</span> ${withCallouts.placed.has(i) ? `<a href="#x2-review-${i + 1}">` : ""}${escapeHtml(item.issue || "")}${withCallouts.placed.has(i) ? "</a>" : ""}${item.target ? ` <span class="small">“${escapeHtml(clip(item.target, 120))}”</span>` : ""}${item.action ? ` — <i>${escapeHtml(item.action)}</i>` : ""}${item.additionalCheck ? ` <span class="small">${escapeHtml(item.additionalCheck)}</span>` : ""}<span class="small"> (${escapeHtml(item.source)})</span></li>`).join("")}</ol>`
      : `<p class="small">No open automated review items; independent SME validation is still required.</p>`;
    const body = `${header}
${cleanActions}
<h2>KCS article with review callouts</h2>
<div class="x2-box">${withCallouts.html}</div>
<h2>Review items (${displayItems.length})</h2>
<p class="small">${escapeHtml(sourceText)}. Source-level findings may not be attached to one article sentence. These items are guidance for SME validation, not automatic publication approval.</p>
${reviewList}
<h2>Source References (${refs.size})</h2>
${renderSourceReferencesHtml(refs, job.enrichment?.verifiedUrls, used)}
${internal ? `<details><summary>Internal Notes (TAC only) — confidential</summary><div class="x2-box internal">${md(internal, { sourceRefIds: refIds })}<p class="small">Never copy these notes into a customer-facing article.</p></div></details>` : ""}
${supportingDetails}
${warnings}
<details><summary>Deterministic quality checks</summary><ul class="small">${[...r.checks.errors.map(e => `<li><b>Error:</b> ${escapeHtml(e)}</li>`), ...r.checks.warnings.map(w => `<li>Warning: ${escapeHtml(w)}</li>`)].join("") || "<li>All checks passed.</li>"}</ul><p class="small">Review-item format: ${escapeHtml(r.reviewFormat)}.</p></details>
${enrichmentDetailsHtml(job.enrichment, { includeEscalation: false })}
${answersHtml}
<details><summary>Provenance — internal</summary><ul class="small">
<li>SFDC ${escapeHtml(job.caseNumber)} · ${escapeHtml(job.xsup || "XSUP not linked")}</li>
<li>TACO investigation #${escapeHtml(r.investigationId)} · engine ${escapeHtml(r.engine || "?")} · ${escapeHtml(job.freshness?.reason || "")}</li>
<li>Evidence: ${escapeHtml(evidenceCountsText(job.evidence))} · latest comment ${escapeHtml(formatTimestamp(job.evidence?.latest_evidence_timestamp_ms))}</li>
<li>Product: ${escapeHtml(productLabel(job.productKey))} (${escapeHtml(job.productSource || "?")})</li>
<li>Completed ${escapeHtml(formatTimestamp(r.completedAt))}</li></ul></details>
${kcsSmeValidationToolsHtml(job, r)}`;
    return htmlDoc(title, body);
  }
  function kcsExportFilename(job) {
    return `${safeFileName(job.xsup || "NOXSUP")}_SFDC-${safeFileName(job.caseNumber || "unknown")}_KCS_${fileStamp(new Date(job.finishedAt || Date.now()))}.html`;
  }

  const APP = {
    shortName: "KCS",
    side: "left",
    accent: "#0d6e5b",
    gradient: "linear-gradient(135deg, #042b26 0%, #0a574a 52%, #138a72 100%)",
    docTitle: "KCS Draft",
    stage4Label: "Case Chat Generation / Quality Review",
    verdictColumn: "KCS Decision / Review",
    copyLabel: "Copy Clean KCS",
    usesEscalation: false,
    emptyHint: "Two-pass KCS draft (mergeability gate + quality review) with review callouts, TAC-only Internal Notes, a clean KCS copy and a standalone HTML export. Uses a validated Audit from Case Chat when one exists.",
    modes: [
      { value: "auto", label: "Auto (Smart Reuse)" },
      { value: "rerun", label: "Rerun KCS Only" },
      { value: "fresh", label: "Fresh TACO + KCS" }
    ],
    preflightScan: kcsPreflightScan,
    generate: kcsGenerate,
    verdictText: kcsVerdictText,
    copyText: kcsCopyText,
    exportHtml: kcsExportHtml,
    exportFilename: kcsExportFilename
  };

  if (typeof globalThis.__X2_TEST_HOOK__ === "function") {
    globalThis.__X2_TEST_HOOK__(APP_ID, {
      parseTicketInput, parseXsupSearchHtml, parseSearchResultCards, assertCaseId, determineTacoFreshness,
      detectProduct, normalizeInvestigation, buildVerifiedUrlIndex, canonicalVerifiedUrl, appendReuseMarker, parseReuseMarker,
      classifyCaseChatFollowup, pilotUrl, safeMarkdownToHtml, makeStoredZip, configureConcurrency, RUNTIME,
      getProgress, getReport, updateAnalysis, getFollowupHistory, getFollowupStatus, postFollowupOnce, runCaseChatPrompt, waitForFollowupId, scanCaseChatHistory,
      extractAuditDecision, validateAuditDecision, buildKcsDraftPrompt, buildKcsQualityPrompt, buildKcsRepairPrompt,
      parseKcsDecisionHeader, parseReviewItemsJson, parseLegacySpecialReviewItems, parseKcsReviewItems, parseKcsQualityResponse,
      parseSourceReferences, inferProvenance, kcsDeterministicChecks, deriveDeterministicReviewItems, displayReviewItems, publicExposureFindings, kcsPublicationGate, finalizeKcsResult, kcsSmeValidationPackage, kcsSmeValidationToolsHtml, cleanKcsCopy, kcsExportHtml, kcsReuseCheck, kcsFingerprint, acquireGenerationSlot, caseChatSharedGate, saveArtifact, browserDownload, showManualDownloadLink, runJob,
      auditAcceptFor, APP,
      getEscalationAssistantDigest, getCaseFilesDigest, elementTimestamp, parseTimestampCandidate, jsonInvestigationId,
      renderInlineMarkdown, settledTacoFreshness, preflightSummaryText, policyTriggerMatches, PRODUCT_PROFILES,
      UI, createJob, renderDashboard, renderRail, detailHeadHtml, statusPillHtml, previewDocHtml, shellCss
    });
    if (globalThis.__X2_TEST_NO_UI__) return;
  }
  createShell();
})();
