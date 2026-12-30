/*!
 * XSUP Auditor v2 — Auditor only (field audit, Review Paste, Audit HTML).
 * Standalone plain-JS bookmarklet for TACopilot vNext
 * (https://taco.paloaltonetworks.com:3009/taco/…). No imports, no build step.
 * Shares an identical TACopilot vNext adapter + batch UI shell with
 * kcs-generator-v2.js (sync: node tools/sync-shared-blocks.js).
 * Writes the Audit to Case Chat with an engine-aware [XSUP-AUDITOR-META] marker
 * that the KCS Generator v2 discovers independently.
 */
(() => {
  "use strict";

  // Per-file identity (unique per bookmarklet so both can run in one tab).
  const APP_ID = "xsup-auditor-v2";
  const APP_NS = "__xsupAuditorV2";
  const APP_TITLE = "XSUP Auditor v2";
  const APP_KIND = "auditor";
  const APP_VERSION = "2.2.4";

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
  // XSUP AUDITOR v2 — AUDITOR-ONLY SECTION (no KCS workflow, queue or UI)
  // ===========================================================================
  // Live XSUP Jira schema (XSUP only). RCA = customfield_27520 (multi-select).
  const AUDIT_FIELD_ALLOWED_VALUES = Object.freeze({
    Resolution: Object.freeze([
      "Accepted", "Answered", "Approved", "Bug", "Cancelled", "Cannot Reproduce", "Closed", "Completed", "Consolidated",
      "Decline", "Declined", "Declined(s)", "Defer", "Deferred", "Deferred (DO NOT USE)", "DELETED", "Deprecated",
      "Done", "Duplicate", "Environment/Config issue", "Expired", "Fixed", "Functions as designed",
      "Hardware failure", "Idea Dropped", "Incomplete", "Infrastructure Change", "Invalid", "Invalid Issue",
      "Its a Feature", "Known Error", "Live", "Needs More Info", "Non Issue", "Not a Bug", "Not Resolved",
      "Old Backlog", "Pending", "Ready", "Ready to Launch", "Rejected", "Reopen", "Reproducible", "Resolved",
      "RMA", "Software failure", "Unresolved", "(unresolved)", "Watch", "Won't Do", "Won't Fix", "Workaround", "Works as Implemented"
    ]),
    "Fix Type": Object.freeze([
      "None", "Cannot reproduce", "Existing Code Fix", "Functions as designed", "Internal Config change",
      "New Code Fix", "System misuse", "Upcoming Version Fix", "Won't Fix", "Workaround"
    ]),
    RCA: Object.freeze([
      "3rd Party Integration/Vendor", "Code Fix - Day 1", "Code Fix - Regression", "Configuration Issue",
      "Customer ask", "Documentation - Content Gap", "Performance/Scalability", "User Error",
      "Moved to RFE", "Could not replicate", "No Response from Customer"
    ])
  });
  // Legacy, deprecated or non-terminal Resolution values: valid in Jira, never recommended.
  const BLOCKED_RESOLUTION_VALUES = Object.freeze([
    "Defer", "Deferred", "Deferred (DO NOT USE)", "Unresolved", "(unresolved)", "Pending", "Not Resolved",
    "Needs More Info", "Reopen", "Ready", "Watch", "Old Backlog", "DELETED", "Ready to Launch"
  ]);
  const MULTI_VALUE_FIELDS = Object.freeze({ RCA: 2 });
  // Official Jira /rest/api/2/resolution descriptions for the values that matter most.
  const RESOLUTION_DESCRIPTIONS = Object.freeze([
    ["Functions as designed", "reproducible behavior that agrees with the SRS"],
    ["Works as Implemented", "the behavior described is as implemented"],
    ["Known Error", "documented root cause and a workaround exist"],
    ["Fixed", "fix is checked in and tested"],
    ["Invalid", "no issue / out of spec"],
    ["Workaround", "a workaround was found"],
    ["Cannot Reproduce", "all reproduction attempts failed; code gives no reason"],
    ["Duplicate", "duplicates an existing issue"],
    ["Environment/Config issue", "customer environment/configuration cause"],
    ["Not a Bug", "reported behavior is not a product defect"]
  ]);
  // One-line boundary definitions for all 11 RCA options.
  const RCA_DEFINITIONS = Object.freeze([
    ["3rd Party Integration/Vendor", "cause is in a third-party product, API or integration"],
    ["Code Fix - Day 1", "defect present since the feature shipped"],
    ["Code Fix - Regression", "working behavior broken by a later release"],
    ["Configuration Issue", "missing, incomplete or mismatched settings"],
    ["Customer ask", "question or request; no defect or misconfiguration"],
    ["Documentation - Content Gap", "correct behavior, but docs missing, wrong or unclear"],
    ["Performance/Scalability", "load, latency, capacity or scale limit"],
    ["User Error", "incorrect manual user/admin action or operational mistake"],
    ["Moved to RFE", "new functionality tracked as an enhancement"],
    ["Could not replicate", "not reproduced; no root cause established"],
    ["No Response from Customer", "customer stopped responding before root cause"]
  ]);
  const KNOWLEDGE_ACTIONS = Object.freeze([
    "CREATE KCS", "UPDATE EXISTING KCS", "UPDATE ADMIN/TECH GUIDE", "CREATE/UPDATE RUNBOOK",
    "KNOWN ISSUE/RELEASE NOTE", "NO KNOWLEDGE ACTION", "UNDETERMINED"
  ]);
  // Hard ceiling for the submitted Audit prompt, including the META marker.
  const AUDIT_PROMPT_MAX_CHARS = 8500;
  const AUDIT_HEADER = "XSUP RETROSPECTIVE AUDIT — SUPPORT-OWNED FIELD REVIEW";
  const TSV_FIELD_KEY = Object.freeze({ Resolution: "resolution", RCA: "rca", "Fix Type": "fixType", "Flag / Label": "labels" });

  function normalizeAllowed(v) {
    return oneLine(v).toLowerCase().replace(/[’`]/g, "'");
  }
  function stripValueWrapper(value) {
    return String(value || "").trim().replace(/^\[|\]$/g, "").replace(/^["']|["']$/g, "").trim();
  }
  function matchSingleAllowedValue(field, value) {
    const list = AUDIT_FIELD_ALLOWED_VALUES[field] || [];
    const v = normalizeAllowed(stripValueWrapper(value));
    return list.find(x => normalizeAllowed(x) === v) || "";
  }
  // Multi-select fields (RCA) accept up to N comma-separated allowed values,
  // primary first. Returns the canonical comma-joined value or "".
  function matchAllowedValue(field, value) {
    const raw = stripValueWrapper(value);
    const exact = matchSingleAllowedValue(field, raw);
    if (exact || !MULTI_VALUE_FIELDS[field] || !/[,;]/.test(raw)) return exact;
    const parts = raw.split(/\s*[,;]\s*/).filter(Boolean);
    if (parts.length > MULTI_VALUE_FIELDS[field]) return "";
    const matched = parts.map(p => matchSingleAllowedValue(field, p));
    if (matched.some(m => !m) || new Set(matched).size !== matched.length) return "";
    return matched.join(", ");
  }
  function isBlockedResolutionValue(value) {
    const v = normalizeAllowed(stripValueWrapper(value));
    return BLOCKED_RESOLUTION_VALUES.some(b => normalizeAllowed(b) === v);
  }
  function validateAuditRecommendedFieldValues(fields) {
    const errors = [];
    for (const f of fields || []) {
      if (!AUDIT_FIELD_ALLOWED_VALUES[f.name]) continue;
      if (/^NOT APPLICABLE/i.test(f.change || "")) continue;
      const value = oneLine(f.recommended);
      if (!value || /^(?:UNDETERMINED|NOT APPLICABLE|N\/A)$/i.test(value)) continue;
      if (f.name === "Resolution" && isBlockedResolutionValue(value)) {
        errors.push(`${f.name} Recommended Value "${value}" is a legacy/non-terminal DO NOT USE value.`);
        continue;
      }
      const max = MULTI_VALUE_FIELDS[f.name] || 1;
      const parts = max > 1 ? stripValueWrapper(value).split(/\s*[,;]\s*/).filter(Boolean) : [value];
      if (parts.length > max) {
        errors.push(`${f.name} Recommended Value "${value}" lists ${parts.length} values; use 1 primary value (at most ${max} only for genuinely distinct root causes).`);
        continue;
      }
      const bad = parts.filter(p => !matchSingleAllowedValue(f.name, p));
      if (bad.length) {
        for (const b of bad) errors.push(`${f.name} Recommended Value "${b}" is not an allowed ${f.name} value.`);
        continue;
      }
      if (!matchAllowedValue(f.name, value)) errors.push(`${f.name} Recommended Value "${value}" repeats the same ${f.name} value.`);
    }
    return errors;
  }

  function savedFieldValue(job, name) {
    return job.tsv ? clip(oneLine(job.tsv[TSV_FIELD_KEY[name]]), name === "Flag / Label" ? 300 : 60) || "not provided" : "NOT_EXPOSED";
  }
  function auditFieldContract(profile, job) {
    return profile.primaryFieldOrder.map(name => {
      const allowed = AUDIT_FIELD_ALLOWED_VALUES[name];
      let values = "Evaluate only the session_candidate label trigger (case-insensitive); do not invent labels.";
      if (name === "RCA") {
        values = `Allowed RCA values (multi-select: primary first; add a second, comma-separated, ONLY for two genuinely distinct root causes):
${RCA_DEFINITIONS.map(([k, d]) => `- ${k}: ${d}`).join("\n")}
Configuration Issue = settings; User Error = a manual action.`;
      } else if (allowed) {
        values = `Allowed ${name} values (choose exactly one): ${allowed.filter(v => name !== "Resolution" || !BLOCKED_RESOLUTION_VALUES.includes(v)).join("; ")}`;
        if (name === "Resolution") {
          values += `\nNever recommend Defer or Deferred, or any unlisted value.
Official Jira Resolution meanings:
${RESOLUTION_DESCRIPTIONS.map(([k, d]) => `- ${k}: ${d}`).join("\n")}`;
        }
      }
      return `FIELD: ${name}${job.tsv ? ` | Saved value: ${savedFieldValue(job, name)}` : ""}\n${values}`;
    }).join("\n\n");
  }
  // The first field carries the hints; later fields repeat the labels only.
  function auditFieldOutputBlocks(profile, job) {
    const tsvMode = Boolean(job.tsv);
    return profile.primaryFieldOrder.map((name, i) => {
      const hint = text => (i ? "[as above]" : `[${text}]`);
      return [
        `**${name} Change Needed:** ${hint(tsvMode ? "YES / NO / NOT APPLICABLE" : "ASSESSED / NOT APPLICABLE")}`,
        `**${name} Current Value:** ${tsvMode ? "[saved value]" : "NOT_EXPOSED"}`,
        tsvMode ? `**${name} Verdict:** ${hint("CORRECT / INCORRECT / NOT APPLICABLE")}` : "",
        `**${name} Recommended Value:** [${name === "RCA" ? "exact allowed value(s)" : AUDIT_FIELD_ALLOWED_VALUES[name] ? "exact allowed value" : 'policy label, or "No label change"'}, or UNDETERMINED]`,
        `**${name} Why:** [1-2 case-specific sentences${name === "Resolution" ? " on the disposition/outcome" : name === "RCA" ? " on the root cause" : ""}]`,
        `**${name} Supporting Evidence:** ${hint("2-4 strongest original-evidence points")}`
      ].filter(Boolean).join("\n");
    }).join("\n\n");
  }

  // Case Chat already has the Jira/SFDC history, attachments and TACO report.
  // Send only what it cannot know: target, policy, allowed values and format.
  function buildAuditPrompt(job, { maxUrls = 8 } = {}) {
    const profile = getProductProfile(job.productKey);
    if (!profile) throw new Error("Select a product before running the Audit.");
    const tsvMode = Boolean(job.tsv);
    const target = job.xsup || `SFDC ${job.caseNumber} (linked XSUP not discovered)`;
    const modeBlock = tsvMode
      ? `SAVED-FIELD COMPARISON MODE
Judge each field from evidence, independently of its saved value. Change Needed = YES only when they differ; the Why then names both values and the deciding evidence. Eligibility: apply the policy to the saved values.`
      : `TECHNICAL ASSESSMENT MODE — NOT A VERIFIED JIRA CHANGE DECISION
Saved Jira field values are not verified. Give technical candidate values only, never a claimed Jira change. Eligibility = TECHNICAL ASSESSMENT. Current Value = NOT_EXPOSED; Change Needed = ASSESSED or NOT APPLICABLE. Instruct reviewers to verify saved fields before changing anything; never issue unconditional Set/Change commands.`;

    return `${AUDIT_HEADER}

Target: ${target} | SFDC ${job.caseNumber} | TACO #${job.investigationId} | ${profile.label}
Review this XSUP using the Jira, SFDC, attachment and TACO records available in TACopilot for this case.

${profile.policy}

${modeBlock}

${auditFieldContract(profile, job)}

RULES
- Authority: original Jira/Engineering and SFDC records, then maintained docs/KCS/runbooks. TACO/AI summaries are never sole proof. Engineering Confirmation needs original Engineering evidence.
- Separate confirmed causes from hypotheses; no unsupported timings, versions or commands.
- In EVERY section use placeholders for customer, tenant, account, repository and user names (<customer-tenant>, <github-org>). Describe observable behavior, not backend internals.
- Never invent URLs or wrap them in backticks. Do not score people.
- Do not repeat Why sentences across fields.
- If Engineering-only access was decisive, do not choose SUPPORT TOOL AVAILABLE.
- A basic check, one-off misconfiguration or "no KCS found" alone is not a knowledge gap.

${verifiedUrlPromptBlock(job.enrichment?.verifiedUrls, maxUrls)}Return EXACTLY this structure and nothing else:

**Target Ticket:** ${target}
**Product Family:** ${profile.label}
**Retrospective Eligibility:** [${tsvMode ? "IN SCOPE / OUT OF SCOPE / UNDETERMINED" : "TECHNICAL ASSESSMENT"}]

## Case Summary
**Reported Issue:** [2-3 sentences: symptom, expected vs actual; not the cause]
**Technical Conclusion:** [2-4 sentences: evidence-backed finding]
**Immediate Operational Guidance:** [action/workaround, or None identified]
**Important Technical Caveat:** [one, or None identified]
**Technical Conclusion Evidence:** [SUPPORTED / PARTIAL / NOT SUPPORTED] — [basis]
**Engineering Confirmation:** [YES / PARTIAL / NO] — [basis]
**Key Evidence:** [2-4 bullets]

## XSUP Retrospective Review
**TAC Work Before XSUP:** [key checks]
**XSUP Escalation Assessment:** [APPROPRIATE / PARTIAL / AVOIDABLE] — [reason]
**Could XSUP Have Been Avoided:** [YES / PARTIAL / NO] — [reason]
**Prior Knowledge Found / Used Before XSUP:** [YES / NO / UNCLEAR] — [which source]
**Engineering Contribution:** [what only Engineering provided]
**Backend / Tool Access Assessment:** [ENGINEERING DEPENDENCY / SUPPORT TOOL AVAILABLE / SUPPORT TOOL / WORKFLOW GAP / CAPABILITY GAP / NOT APPLICABLE / UNDETERMINED] — [reason]
**Support-Accessible Alternative:** [tool/query/runbook, or None identified]
**TAC Learning:** [1-2 lessons]
**TAC Action Item:** [one preventive action]

## Support-Owned Field Decisions
**Reviewed Fields:** ${profile.primaryFieldOrder.join(", ")}${tsvMode ? " (or None — Out of Scope)" : ""}

${auditFieldOutputBlocks(profile, job)}

## Knowledge Routing Signal
**Knowledge Worthiness:** [YES / NO / UNDETERMINED] — [reason]
**Recommended Action:** [${KNOWLEDGE_ACTIONS.join(" / ")}]
**Closest Existing KCS/Doc Link:** [title + link, or None identified]
**1-Line Reusable Gap:** [one sentence, or None]
**Knowledge Availability / Channel Gap:** [EXISTS PUBLICLY (ADMIN/TECH GUIDE) / EXISTS IN SALESFORCE KCS / EXISTS INTERNALLY (CONFLUENCE/SLACK/JIRA) / PARTIAL / ABSENT / UNDETERMINED] — [missed or missing]
**Knowledge Source Coverage:** [CHECKED / NOT AVAILABLE for each: Public Docs; Salesforce KCS; Confluence/Runbooks; Slack; Prior Jira/SFDC Cases]

## All Available Reference Sources
- [Public Docs / Salesforce KCS / Confluence/Runbook / Slack / Prior Jira / Prior Case] [Title](URL) — [Covers issue (missed before XSUP) / Partial coverage / Supporting precedent] — <note>
(one line per relevant source, or "- None identified")

## Reviewer Summary
**Support Action Summary:** [${tsvMode ? "based on verified pasted saved values, what to change or keep; when values cannot be confirmed instruct verification" : "candidate technically appropriate values; explicitly verify current saved Jira values first and change only if different"}]`;
  }
  // Drops URL pointers first so the complete prompt always fits the ceiling.
  function buildAuditQuestion(job, meta) {
    let question = "";
    for (let maxUrls = 8; maxUrls >= 0; maxUrls--) {
      question = appendReuseMarker(buildAuditPrompt(job, { maxUrls }), meta);
      if (question.length <= AUDIT_PROMPT_MAX_CHARS) return question;
    }
    throw new Error(`Audit prompt is ${question.length} characters; the limit is ${AUDIT_PROMPT_MAX_CHARS}.`);
  }

  function buildAuditCorrectionPrompt(job, previousAnswer, errors) {
    return `${AUDIT_HEADER} — CORRECTION PASS

Your previous Audit answer for ${job.xsup || `SFDC ${job.caseNumber}`} broke the output contract:
${errors.map((e, i) => `${i + 1}. ${e}`).join("\n")}

Return the COMPLETE corrected Audit in exactly the same template. Change only what is needed to fix the problems above. Use exact allowed values from this list:
${auditFieldContract(getProductProfile(job.productKey), job)}

PREVIOUS ANSWER
${clip(previousAnswer, 14000)}`;
  }

  function auditFingerprint(job) {
    return stableHashText(JSON.stringify({
      schema: AUDIT_REUSE_SCHEMA,
      product: job.productKey,
      policy: stableHashText(getProductProfile(job.productKey)?.policy || ""),
      tsv: job.tsv || null,
      taco: tacoReuseSignature(job.report),
      evidence: evidenceSignature(job.evidence)
    }));
  }
  function buildAuditMeta(job, extra = {}) {
    return {
      type: "audit", app: APP_ID, schema: AUDIT_REUSE_SCHEMA, v: APP_VERSION,
      engine: job.engine, inv: job.investigationId, case: job.caseNumber, xsup: job.xsup || "none",
      product: job.productKey, mode: job.tsv ? "tsv" : "tech", tsv: job.tsv ? stableHashText(JSON.stringify(job.tsv)) : "none",
      fp: auditFingerprint(job), taco: tacoReuseSignature(job.report), evfp: evidenceSignature(job.evidence),
      evts: Number(job.evidence?.latest_evidence_timestamp_ms) || 0,
      ...extra
    };
  }

  function parseAuditAnswer(answer, productKey) {
    const a = sanitizeGeneratedText(answer);
    const profile = getProductProfile(productKey);
    const get = label => extractField(a, label);
    const block = label => extractFieldBlock(a, label);
    const fields = (profile?.primaryFieldOrder || []).map(name => {
      const change = get(`${name} Change Needed`);
      const rawRecommended = get(`${name} Recommended Value`).replace(/^\[|\]$/g, "");
      return {
        name,
        change: leadingDecision(change, ["NOT APPLICABLE", "ASSESSED", "YES", "NO"]) || change,
        current: get(`${name} Current Value`),
        verdict: leadingDecision(get(`${name} Verdict`), ["NOT APPLICABLE", "INCORRECT", "CORRECT"]) || get(`${name} Verdict`),
        recommended: matchAllowedValue(name, rawRecommended) || rawRecommended,
        why: block(`${name} Why`),
        evidence: block(`${name} Supporting Evidence`)
      };
    });
    const worthinessRaw = get("Knowledge Worthiness");
    return {
      text: a,
      eligibility: leadingDecision(get("Retrospective Eligibility"), ["TECHNICAL ASSESSMENT", "OUT OF SCOPE", "IN SCOPE", "UNDETERMINED"]) || get("Retrospective Eligibility"),
      reportedIssue: block("Reported Issue"),
      technicalConclusion: block("Technical Conclusion"),
      immediateGuidance: block("Immediate Operational Guidance"),
      caveat: block("Important Technical Caveat"),
      conclusionEvidence: get("Technical Conclusion Evidence"),
      engineeringConfirmation: get("Engineering Confirmation"),
      keyEvidence: block("Key Evidence"),
      tacWork: block("TAC Work Before XSUP"),
      escalation: get("XSUP Escalation Assessment"),
      avoidable: get("Could XSUP Have Been Avoided"),
      priorKnowledge: get("Prior Knowledge Found / Used Before XSUP"),
      knowledgeAvailability: get("Knowledge Availability / Channel Gap"),
      knowledgeCoverage: get("Knowledge Source Coverage"),
      referenceSources: parseReferenceSources(extractMarkdownSection(a, "All Available Reference Sources")),
      engineeringContribution: block("Engineering Contribution"),
      backendAccess: get("Backend / Tool Access Assessment"),
      supportAlternative: block("Support-Accessible Alternative"),
      tacLearning: block("TAC Learning"),
      tacAction: block("TAC Action Item"),
      reviewedFields: get("Reviewed Fields"),
      fields,
      knowledgeWorthiness: leadingDecision(worthinessRaw, ["UNDETERMINED", "YES", "NO"]) || worthinessRaw,
      knowledgeWorthinessText: worthinessRaw,
      recommendedAction: leadingDecision(get("Recommended Action"), KNOWLEDGE_ACTIONS) || get("Recommended Action"),
      closestLink: block("Closest Existing KCS/Doc Link"),
      reusableGap: block("1-Line Reusable Gap"),
      supportActionSummary: block("Support Action Summary")
    };
  }
  function extractMarkdownSection(text, heading) {
    const re = new RegExp(`^#{1,4}\\s*${escapeRegExp(heading)}\\s*$([\\s\\S]*?)(?=^#{1,4}\\s|(?![\\s\\S]))`, "im");
    const m = String(text || "").match(re);
    return m ? cleanText(m[1]) : "";
  }
  const REFERENCE_CATEGORY_ALIASES = Object.freeze([
    [/public|admin|tech|api|guide|docs?\b|documentation|live community/i, "Public Docs"],
    [/kcs|knowledge|salesforce kb/i, "Salesforce KCS"],
    [/confluence|runbook|internal (?:wiki|knowledge)/i, "Confluence/Runbook"],
    [/slack/i, "Slack"],
    [/jira|engineering/i, "Prior Jira"],
    [/case|sfdc|salesforce|taco/i, "Prior Case"]
  ]);
  function normalizeReferenceCategory(raw, url) {
    const kind = url ? canonicalVerifiedUrl(url)?.kind : "";
    const byKind = { Docs: "Public Docs", KCS: "Salesforce KCS", Confluence: "Confluence/Runbook", Slack: "Slack", Jira: "Prior Jira", Case: "Prior Case" }[kind];
    for (const [re, label] of REFERENCE_CATEGORY_ALIASES) if (re.test(raw || "")) return label;
    return byKind || oneLine(raw) || "Source";
  }
  // "- [Category] [Title](URL) — [Coverage] — note"
  function parseReferenceSources(section) {
    const out = [];
    for (const rawLine of String(section || "").split(/\r?\n/)) {
      let line = rawLine.trim();
      if (!/^[-*]\s+/.test(line)) continue;
      line = line.replace(/^[-*]\s+/, "").replace(/`\s*(https?:\/\/[^\s`]+)\s*`/g, "$1");
      if (/^none identified\.?$/i.test(line)) continue;
      let category = "";
      const cat = line.match(/^\[([^\]]+)\]\s*(?!\()/);
      if (cat) { category = cat[1]; line = line.slice(cat[0].length).trim(); }
      let title = "", url = "";
      const md = line.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/);
      const parenthesized = line.match(/^(.+?)\s*\((https?:\/\/[^)\s]+)\)/);
      if (md) {
        title = md[1]; url = md[2]; line = line.slice(md[0].length).trim();
      } else if (parenthesized) {
        title = parenthesized[1]; url = parenthesized[2]; line = line.slice(parenthesized[0].length).trim();
      } else {
        const bare = line.match(/https?:\/\/[^\s)>\]]+/);
        if (bare) {
          url = bare[0].replace(/[.,;]+$/, "");
          title = oneLine(line.slice(0, bare.index).replace(/[—–:-]+\s*$/, ""));
          line = line.slice(bare.index + bare[0].length).trim();
        } else {
          const parts = line.split(/\s+[—–]\s+/);
          title = parts.shift() || "";
          line = parts.length ? `— ${parts.join(" — ")}` : "";
        }
      }
      const pieces = line.replace(/^[)\s—–-]+/, "").split(/\s+[—–]\s+/).map(x => oneLine(x).replace(/^\[|\]$/g, "")).filter(Boolean);
      const coverage = pieces[0] || "";
      const note = pieces.slice(1).join(" — ");
      if (!oneLine(title) && !url) continue;
      const titleClean = oneLine(title).replace(/^`+|`+$/g, "");
      const normalizedCategory = normalizeReferenceCategory(category, url);
      let safe = url ? safeUrl(url) : "";
      // A bare exact ID has a deterministic official destination, but never
      // fabricate a Salesforce Lightning record ID from its case number.
      if (!safe && normalizedCategory === "Prior Jira" && /^XSUP-\d+$/i.test(titleClean)) {
        safe = `${JIRA_BROWSE}${titleClean.toUpperCase()}`;
      } else if (!safe && normalizedCategory === "Prior Case" && /^0\d{7}$/.test(titleClean)) {
        safe = `${TACOPILOT_ORIGIN}${TACO_PATH_ROOT}/case/${titleClean}`;
      }
      out.push({ category: normalizedCategory, title: titleClean || safe, url: safe || "", coverage, note });
    }
    return out;
  }

  function validateAuditParsed(parsed, job) {
    const errors = [];
    if (!parsed) return ["Audit answer could not be parsed."];
    const required = [["Retrospective Eligibility", parsed.eligibility], ["Reported Issue", parsed.reportedIssue], ["Technical Conclusion", parsed.technicalConclusion], ["Reviewed Fields", parsed.reviewedFields], ["Recommended Action", parsed.recommendedAction], ["Knowledge Worthiness", parsed.knowledgeWorthiness]];
    for (const [label, value] of required) if (!oneLine(value)) errors.push(`Missing **${label}:**`);
    if (parsed.recommendedAction && !KNOWLEDGE_ACTIONS.includes(parsed.recommendedAction)) errors.push(`Recommended Action "${parsed.recommendedAction}" is not one of: ${KNOWLEDGE_ACTIONS.join(", ")}.`);
    const outOfScope = /OUT OF SCOPE/i.test(parsed.eligibility);
    if (!outOfScope) {
      const anyField = parsed.fields.some(f => oneLine(f.recommended) || /NOT APPLICABLE/i.test(f.change));
      if (!anyField) errors.push("No field decision (Recommended Value) was returned for the product-policy fields.");
    }
    errors.push(...validateAuditRecommendedFieldValues(parsed.fields));
    return errors;
  }

  // Reuse is valid only when the prior Audit used the same product and
  // saved-field mode, no newer Jira/SFDC comment exists, and its TACO
  // basis is either the current report or an evidence-complete run.
  function auditReuseCheck(job, meta, inv) {
    if (!meta || meta.type !== "audit") return { ok: false, reason: "missing Audit META" };
    if (meta.schema !== AUDIT_REUSE_SCHEMA) return { ok: false, reason: "missing or incompatible Audit schema" };
    if (!["2.2.3", "2.2.4"].includes(meta.v)) return { ok: false, reason: `Audit generated with incompatible v${meta.v || "unknown"}; supported generation versions: 2.2.3, 2.2.4` };
    if (String(meta.case || "") !== String(job.caseNumber || "")) return { ok: false, reason: "case mismatch" };
    if (meta.product !== job.productKey) return { ok: false, reason: "product mismatch" };
    if (meta.engine !== inv?.engine || String(meta.inv || "") !== String(inv?.id || "")) return { ok: false, reason: "Audit META investigation/engine mismatch" };
    if (job.xsup && meta.xsup !== job.xsup) return { ok: false, reason: "XSUP mismatch" };
    const wantTsv = job.tsv ? stableHashText(JSON.stringify(job.tsv)) : "none";
    if ((meta.tsv || "none") !== wantTsv) return { ok: false, reason: "saved-field input differs" };
    const latest = Number(job.evidence?.latest_evidence_timestamp_ms) || 0;
    if (latest && Number(meta.evts || 0) < latest) return { ok: false, reason: "newer Jira/SFDC comment since this Audit" };
    const currentTaco = tacoReuseSignature(job.report);
    if (!currentTaco || meta.taco !== currentTaco) return { ok: false, reason: "Audit TACO report fingerprint differs" };
    if (!meta.fp || meta.fp !== auditFingerprint(job)) return { ok: false, reason: "Audit input/evidence fingerprint differs" };
    return { ok: true };
  }

  async function auditorPreflightScan(job) {
    if (!job.investigations?.length) return "No TACO investigation yet.";
    const found = await scanCaseChatHistory(job.caseNumber, job.investigations, {
      types: ["audit"], maxInvestigations: 4,
      accept: (item, inv, meta) => {
        if (!meta.type) return { ok: false, reason: "legacy audit without META" };
        const check = auditReuseCheck(job, meta, inv);
        return check.ok ? { ok: true } : { ok: false, reason: check.reason };
      }
    });
    if (found.item) return `Reusable compatible v${found.meta?.v || "unknown"} Audit: Case Chat #${found.item.id} on TACO #${found.investigation.id}.`;
    return found.skipped.length ? `Prior Audit(s) not reusable (${clip(found.skipped[0], 70)}).` : "No prior Audit in Case Chat.";
  }

  async function auditorGenerate(job, { allowReuse, forceFresh, progress }) {
    job.result = null;
    job.reuseReason = allowReuse ? `Checking current v${APP_VERSION} Audit metadata and evidence.` : "Fresh run selected or TACO refreshed; Audit reuse bypassed.";
    if (allowReuse) {
      progress("Searching Case Chat history across engines for a reusable Audit…");
      const found = await scanCaseChatHistory(job.caseNumber, job.investigations, {
        types: ["audit"], onProgress: progress,
        accept: (item, inv, meta) => {
          if (!meta.type) return { ok: false, reason: "legacy audit without META" };
          const check = auditReuseCheck(job, meta, inv);
          if (!check.ok) return check;
          const parsed = parseAuditAnswer(item.answer, job.productKey);
          const errors = validateAuditParsed(parsed, job);
          return errors.length ? { ok: false, reason: errors[0] } : { ok: true, parsed };
        }
      });
      if (found.item) {
        job.reuseReason = `Compatible v${found.meta?.v || "unknown"} Audit, TACO signature and evidence fingerprints matched.`;
        job.result = {
          answer: found.item.answer, parsed: found.verdict.parsed, followupId: found.item.id,
          investigationId: found.investigation.id, engine: found.investigation.engine,
          reused: true, warnings: [], completedAt: followupTimestamp(found.item)
        };
        progress(`Reused Audit Case Chat #${found.item.id} (TACO #${found.investigation.id}).`);
        return;
      }
      job.reuseReason = found.skipped.length ? `Existing Audit not reusable: ${found.skipped[0]}` : `No prior compatible v${APP_VERSION} Audit found.`;
      if (found.skipped.length) progress(`No reusable Audit (${clip(found.skipped[0], 90)}) · generating a fresh one…`);
    }
    const meta = buildAuditMeta(job);
    const question = buildAuditQuestion(job, meta);
    let run = await runCaseChatPrompt({
      caseNumber: job.caseNumber, investigationId: job.investigationId, engine: job.engine,
      question, label: "Audit", forceFresh, onProgress: progress
    });
    let parsed = parseAuditAnswer(run.answer, job.productKey);
    let errors = validateAuditParsed(parsed, job);
    const warnings = [];
    if (errors.length) {
      progress(`Audit broke the output contract (${clip(errors[0], 80)}) · one correction pass…`);
      const fixQuestion = appendReuseMarker(buildAuditCorrectionPrompt(job, run.answer, errors), buildAuditMeta(job, { pass: "correction" }));
      try {
        const fixed = await runCaseChatPrompt({
          caseNumber: job.caseNumber, investigationId: job.investigationId, engine: job.engine,
          question: fixQuestion, label: "Audit correction", forceFresh: true, onProgress: progress
        });
        const fixedParsed = parseAuditAnswer(fixed.answer, job.productKey);
        const fixedErrors = validateAuditParsed(fixedParsed, job);
        if (fixedErrors.length <= errors.length) { run = fixed; parsed = fixedParsed; errors = fixedErrors; }
      } catch (err) {
        if (isAbortError(err) || isCaseGuardError(err)) throw err;
        warnings.push(`Correction pass failed: ${oneLine(err.message).slice(0, 160)}`);
      }
    }
    warnings.push(...errors.map(e => `Contract: ${e}`));
    job.result = {
      answer: run.answer, parsed, followupId: run.followupId, investigationId: job.investigationId, engine: job.engine,
      reused: Boolean(run.reused), warnings, completedAt: Date.now()
    };
  }

  // ---------------------------------------------------------------------------
  // Review Paste (Jira-ready comment)
  // ---------------------------------------------------------------------------
  function sentenceKey(s) {
    return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }
  // Drop sentences already present in `seen` (shared across fields), so
  // overlapping Resolution/RCA Why text is not pasted twice.
  function dedupeAgainst(text, seen) {
    return String(text || "").split(/(?<=[.!?])\s+/).filter(s => {
      const k = sentenceKey(s);
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    }).join(" ").trim();
  }
  function polishReviewText(value) {
    let text = decodeHtmlEntities(cleanText(value || ""))
      .replace(/`\s*(https?:\/\/[^\s`]+)\s*`/g, "$1")
      .replace(/`([^`\n]+)`/g, "$1")
      .replace(/\[([^\]\n]+?)\]\((https?:\/\/[^)\s]+)\)/g, "$1 ($2)")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/^[-*]\s+/gm, "")
      .replace(/\s*\n\s*/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim();
    text = sanitizeHumanFacingInternalMechanics(text);
    text = text.replace(/\b(?:NOT_EXPOSED|not verified|verify (?:the )?saved (?:jira )?(?:value|field)[^.]*\.)/gi, "").replace(/\s{2,}/g, " ").trim();
    const seen = new Set();
    return text.split(/(?<=[.!?])\s+/).filter(s => {
      const k = s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    }).join(" ");
  }
  function stripDecisionPrefix(value) {
    return String(value || "").replace(/^\s*\[?[A-Z][A-Z /]+\]?\s*[—–-]\s*/, "").trim();
  }
  function applicableFieldDecisions(parsed) {
    return (parsed?.fields || []).filter(f => !/NOT APPLICABLE/i.test(f.change) && oneLine(f.recommended) && !/^(?:N\/A|NOT APPLICABLE)$/i.test(f.recommended));
  }
  function buildReviewPaste(job) {
    const p = job.result?.parsed;
    if (!p) return "";
    const xsup = job.xsup || `SFDC ${job.caseNumber}`;
    const applicable = applicableFieldDecisions(p);
    const profile = getProductProfile(job.productKey);
    const names = applicable.length ? applicable.map(f => f.name) : (profile?.primaryFieldOrder || ["Field"]);
    const correct = applicable.length === 1 ? applicable[0].recommended
      : applicable.length > 1 ? applicable.map(f => `${f.name} — ${f.recommended}`).join("; ")
        : (/OUT OF SCOPE/i.test(p.eligibility) ? "Out of scope for retrospective review" : "UNDETERMINED");
    const seen = new Set();
    const why = applicable.map(f => ({ name: f.name, why: dedupeAgainst(polishReviewText(f.why), seen) })).filter(x => x.why);
    const comment = [];
    const issue = dedupeAgainst(polishReviewText(p.reportedIssue), seen);
    const finding = dedupeAgainst(polishReviewText(p.technicalConclusion), seen);
    const guidance = dedupeAgainst(polishReviewText(p.immediateGuidance), seen);
    if (issue) comment.push(issue);
    if (finding) comment.push(finding);
    if (guidance && !/^none identified\.?$/i.test(guidance)) comment.push(guidance);
    if (applicable.length === 1) comment.push(`Therefore, ${applicable[0].recommended} is the appropriate ${applicable[0].name}.`);
    if (!job.tsv) {
      comment.push("Technical assessment only: current saved Jira field values were not verified. Verify each saved field in Jira and change it only if the verified value differs from the evidence-backed candidate above.");
    }
    if (job.tsv) {
      const fixes = applicable.filter(f => /^YES/i.test(f.change) && oneLine(f.current) && !/not provided/i.test(f.current))
        .map(f => `Saved ${f.name} is ${f.current}; change it to ${f.recommended}.`);
      if (fixes.length) comment.push(fixes.join(" "));
    }
    const action = p.recommendedAction || "UNDETERMINED";
    const plan = [];
    if (action === "NO KNOWLEDGE ACTION") {
      plan.push("No maintained knowledge change recommended.");
      const reason = polishReviewText(stripDecisionPrefix(p.knowledgeWorthinessText));
      if (reason) plan.push(`Why: ${reason}`);
    } else if (action && action !== "UNDETERMINED") {
      plan.push(`Knowledge: ${action}.`);
      const gap = polishReviewText(p.reusableGap);
      if (gap && !/^none\.?$/i.test(gap)) plan.push(`Reusable gap: ${gap}`);
      const link = polishReviewText(p.closestLink);
      if (link && !/^none identified\.?$/i.test(link)) plan.push(`Closest existing knowledge: ${link}`);
    }
    const tacAction = polishReviewText(p.tacAction);
    if (tacAction) plan.push(`TAC action: ${tacAction}`);
    if (!plan.length) plan.push("No additional TAC or knowledge action identified.");
    return [
      `***XSUP APAC Retrospective Review — ${xsup} | ${productLabel(job.productKey)}***`,
      "",
      `***${names.length === 1 ? "Reviewed Field" : "Reviewed Fields"}:*** ${names.join("; ")}`,
      "",
      `***${job.tsv ? "Correct Value" : "Candidate Technical Value (verify saved Jira fields)"}:*** ${correct}`,
      "",
      "***Why this value:***",
      why.length ? (why.length === 1 ? why[0].why : why.map(x => `${x.name}: ${x.why}`).join(" ")) : "See the technical conclusion below.",
      "",
      "***Comment:***",
      comment.join("\n\n") || "No technical comment returned.",
      "",
      "***Action Plan:***",
      plan.join("\n")
    ].join("\n").trim();
  }

  // ---------------------------------------------------------------------------
  // Standalone Audit HTML
  // ---------------------------------------------------------------------------
  // Context-aware badge tone. A YES is only red when it reports a gap.
  //   positive: confirming signals (Engineering Confirmation, Conclusion
  //             Evidence, Prior Knowledge Found) -> YES/SUPPORTED = good
  //   action:   routing signals (Knowledge Worthiness) -> YES = info
  //   negative: gap signals (Could XSUP Have Been Avoided, Escalation
  //             Assessment, Change Needed, Verdict) -> YES/AVOIDABLE/INCORRECT = bad
  function decisionTone(value, context = "neutral") {
    const v = normalizeDecision(value).replace(/^\[/, "");
    if (!v) return "";
    if (/^(?:PARTIAL|UNDETERMINED|UNCLEAR|VERIFY)/.test(v)) return "warn";
    if (/^(?:NOT APPLICABLE|N\/A)/.test(v)) return "";
    if (/^(?:ASSESSED|TECHNICAL ASSESSMENT)/.test(v)) return "info";
    if (/^(?:SUPPORT TOOL \/ WORKFLOW GAP|CAPABILITY GAP)/.test(v)) return "warn";
    if (/^(?:ENGINEERING DEPENDENCY|SUPPORT TOOL AVAILABLE)/.test(v)) return "info";
    if (/^(?:INCORRECT|AVOIDABLE)/.test(v)) return "bad";
    if (/^NOT SUPPORTED/.test(v)) return context === "positive" ? "bad" : "warn";
    if (/^(?:CORRECT|APPROPRIATE)/.test(v)) return "good";
    if (/^SUPPORTED/.test(v)) return "good";
    const yes = /^YES\b/.test(v);
    const no = /^NO\b/.test(v);
    if (!yes && !no) return "info";
    if (context === "positive") return yes ? "good" : "warn";
    if (context === "action") return yes ? "info" : "";
    if (context === "negative") return yes ? "bad" : "good";
    return yes ? "info" : "";
  }
  function auditVerdictText(job) {
    const p = job.result?.parsed;
    if (!p) return job.status === "failed" ? "Failed" : "—";
    const fields = applicableFieldDecisions(p).map(f => `${f.name}: ${f.recommended}${job.tsv && /^YES/i.test(f.change) ? " (change)" : ""}`).join(" · ");
    return `${fields || p.eligibility || "No field decision"} · ${p.recommendedAction || "Knowledge ?"}`;
  }
  function mdInline(text, job) {
    return renderInlineMarkdown(text || "", { caseNumber: job.caseNumber, sfdcUrl: job.links?.sfdc });
  }
  function mdBlock(text, job) {
    return safeMarkdownToHtml(text || "", { caseNumber: job.caseNumber, sfdcUrl: job.links?.sfdc });
  }
  const VERIFIED_KIND_CATEGORY = Object.freeze({ Docs: "Public Docs", KCS: "Salesforce KCS", Confluence: "Confluence/Runbook", Slack: "Slack", Jira: "Prior Jira", Case: "Prior Case" });
  function coverageTone(coverage) {
    if (/covers issue|missed/i.test(coverage || "")) return "warn";
    if (/partial/i.test(coverage || "")) return "info";
    if (/precedent|supporting/i.test(coverage || "")) return "good";
    return "";
  }
  // Visible table (not collapsed): sources listed by Case Chat, plus every
  // TACO-retrieved URL that Case Chat did not already list.
  function referenceSourcesTableHtml(sources, job) {
    const urlKey = url => canonicalVerifiedUrl(url)?.url || url;
    const listed = new Set((sources || []).filter(s => s.url).map(s => urlKey(s.url)));
    const retrieved = (job.enrichment?.verifiedUrls || []).filter(u => !listed.has(urlKey(u.url)));
    const rows = [
      ...(sources || []),
      ...retrieved.map(u => ({ category: VERIFIED_KIND_CATEGORY[u.kind] || u.kind, title: u.title || u.url, url: u.url, coverage: "Retrieved by TACO (not assessed)", note: "" }))
    ];
    const note = retrieved.length ? `<p class="small">Includes ${retrieved.length} source(s) retrieved by TACO that Case Chat did not assess.</p>` : "";
    if (!rows.length) return `<p class="small">No reference sources identified.</p>`;
    const body = rows.map(s => `<tr><td><span class="x2-pill info">${escapeHtml(s.category)}</span></td><td>${s.url ? `<a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.title || s.url)}</a>` : `${escapeHtml(s.title)} <span class="x2-pill warn">No URL supplied</span>`}</td><td>${s.coverage ? `<span class="x2-pill ${coverageTone(s.coverage)}">${escapeHtml(s.coverage)}</span>` : ""}</td><td>${mdInline(s.note || "", job)}</td></tr>`).join("");
    return `${note}<div class="x2-table-wrap"><table class="x2-ref-sources"><thead><tr><th>Category</th><th>Source</th><th>Coverage</th><th>What it covers</th></tr></thead><tbody>${body}</tbody></table></div>`;
  }
  function auditExportHtml(job, { embedded = false } = {}) {
    const r = job.result;
    const p = r?.parsed;
    if (!p) return htmlDoc(`${job.key} Audit`, `${exportHeaderHtml(job, `${job.xsup || job.key} — Retrospective Audit`, [], { embedded })}<div class="x2-box bad">No Audit result.</div>`);
    const fieldsHtml = p.fields.map(f => {
      const na = /NOT APPLICABLE/i.test(f.change);
      const tone = na ? "" : job.tsv ? decisionTone(f.change, "negative") : "info";
      const verdictTone = decisionTone(f.verdict, "negative");
      return `<div class="x2-card"><div class="k">${escapeHtml(f.name)}</div>
<div class="v">${escapeHtml(na ? "Not applicable" : (f.recommended || "UNDETERMINED"))}</div>
<div>${f.change ? `<span class="x2-pill ${tone}">${escapeHtml(job.tsv ? `Change: ${f.change}` : f.change)}</span>` : ""}${job.tsv && f.verdict && !na ? ` <span class="x2-pill ${verdictTone}">Verdict: ${escapeHtml(f.verdict)}</span>` : ""}${job.tsv && f.current ? ` <span class="x2-pill">Saved: ${escapeHtml(f.current)}</span>` : (!job.tsv && !na ? ` <span class="x2-pill warn">Saved Jira value not verified</span>` : "")}</div>
${f.why ? `<div class="s">${mdInline(f.why, job)}</div>` : ""}
${f.evidence ? `<details><summary class="small">Supporting evidence</summary>${mdBlock(f.evidence, job)}</details>` : ""}</div>`;
    }).join("");
    const DECISION_TOKENS = ["ENGINEERING DEPENDENCY", "SUPPORT TOOL AVAILABLE", "SUPPORT TOOL / WORKFLOW GAP", "CAPABILITY GAP",
      "EXISTS PUBLICLY (ADMIN/TECH GUIDE)", "EXISTS IN SALESFORCE KCS", "EXISTS INTERNALLY (CONFLUENCE/SLACK/JIRA)", "ABSENT",
      "NOT APPLICABLE", "UNDETERMINED", "UNCLEAR", "APPROPRIATE", "PARTIAL", "AVOIDABLE", "NOT SUPPORTED", "SUPPORTED", "YES", "NO"];
    // context: "positive" | "action" | "negative" | "neutral" | false (no pill)
    const row = (label, value, context = false) => {
      if (!value) return "";
      const token = context ? leadingDecision(value, DECISION_TOKENS) : "";
      const tone = token && /^EXISTS/.test(token) ? "warn" : token === "ABSENT" ? "info" : decisionTone(token || value, context || "neutral");
      const pillHtml = context ? `<span class="x2-pill ${tone}">${escapeHtml(token || "—")}</span> ` : "";
      const rest = context && token ? oneLine(String(value).replace(/^\s*\[?/, "").slice(token.length).replace(/^\]?\s*[—–:-]?\s*/, "")) : value;
      return `<tr><th style="width:230px">${escapeHtml(label)}</th><td>${pillHtml}${mdInline(rest, job)}</td></tr>`;
    };
    const paste = buildReviewPaste(job);
    const warnings = (r.warnings || []).length ? `<div class="x2-box warn"><b>Output-contract warnings</b><ul>${r.warnings.map(w => `<li>${escapeHtml(w)}</li>`).join("")}</ul></div>` : "";
    const technicalEligibility = /TECHNICAL ASSESSMENT/i.test(p.eligibility || "");
    const body = `${exportHeaderHtml(job, `${job.xsup || job.key} — Retrospective Audit`, [
      { text: productLabel(job.productKey), tone: "info" },
      { text: p.eligibility || "Eligibility ?", tone: /OUT OF SCOPE/i.test(p.eligibility) ? "warn" : "info" },
      // Do not repeat "Technical assessment" when the eligibility pill already says it.
      job.tsv ? { text: "Saved-field comparison" } : technicalEligibility ? null : { text: "Technical assessment" },
      { text: `Knowledge: ${p.recommendedAction || "?"}`, tone: p.recommendedAction === "NO KNOWLEDGE ACTION" ? "" : "info" },
      { text: `TACO #${r.investigationId}` },
      { text: r.reused ? `Reused Case Chat #${r.followupId}` : `Case Chat #${r.followupId}`, tone: r.reused ? "good" : "" }
    ], { embedded })}
${warnings}
<h2>Processing &amp; Reuse History</h2>
<table><tr><th style="width:230px">Auditor version</th><td>${escapeHtml(APP_VERSION)} · Audit contract ${escapeHtml(AUDIT_REUSE_SCHEMA)}</td></tr>
<tr><th>TACO analysis</th><td>${job.tacoRefreshed ? "Fresh investigation" : "Reused usable investigation"} #${escapeHtml(r.investigationId)} · ${escapeHtml(job.freshness?.reason || "")}</td></tr>
<tr><th>Audit Case Chat</th><td>${r.reused ? "Reused" : "Generated"} #${escapeHtml(r.followupId)} · ${escapeHtml(job.reuseReason || "")}</td></tr>
<tr><th>Evidence match</th><td>${escapeHtml(clip(evidenceSignature(job.evidence), 28))} · TACO ${escapeHtml(clip(tacoReuseSignature(job.report), 28))}</td></tr></table>
<h2>Support-Owned Field Decisions</h2>
<div class="x2-cards">${fieldsHtml}</div>
${!job.tsv ? `<div class="x2-box warn"><b>Technical assessment only — Jira saved fields not verified.</b> Suggested field values are candidates, NOT confirmed changes. Check the current saved Resolution/RCA/Fix Type/Labels in Jira before changing anything. ${p.supportActionSummary ? `<details><summary>Original Case Chat suggested action (requires verification)</summary>${mdInline(p.supportActionSummary, job)}</details>` : ""}</div>` : (p.supportActionSummary ? `<div class="x2-box info"><b>Support action:</b> ${mdInline(p.supportActionSummary, job)}</div>` : "")}
<h2>Review Paste</h2>
<div class="x2-copy-row"><button class="x2-copy" data-copy-target="x2-review-paste">Copy Review Paste</button></div>
<div class="x2-paste" id="x2-review-paste">${escapeHtml(paste)}</div>
<h2>Case Summary</h2>
<table>${row("Reported issue", p.reportedIssue)}${row("Technical conclusion", p.technicalConclusion)}${row("Immediate operational guidance", p.immediateGuidance)}${row("Important caveat", p.caveat)}${row("Conclusion evidence", p.conclusionEvidence, "positive")}${row("Engineering confirmation", p.engineeringConfirmation, "positive")}</table>
${p.keyEvidence ? `<h3>Key evidence</h3>${mdBlock(p.keyEvidence, job)}` : ""}
<h2>XSUP Retrospective Review</h2>
<table>${row("TAC work before XSUP", p.tacWork)}${row("Escalation assessment", p.escalation, "negative")}${row("Could XSUP have been avoided", p.avoidable, "negative")}${row("Prior knowledge found / used before XSUP", p.priorKnowledge, "positive")}${row("Engineering contribution", p.engineeringContribution)}${row("Backend / tool access", p.backendAccess, "neutral")}${row("Support-accessible alternative", p.supportAlternative)}${row("TAC learning", p.tacLearning)}${row("TAC action item", p.tacAction)}</table>
<h2>Knowledge Routing Signal</h2>
<div class="x2-box"><table>${row("Knowledge worthiness", p.knowledgeWorthinessText, "action")}${row("Recommended action", p.recommendedAction)}${row("Closest existing KCS/doc", p.closestLink)}${row("Reusable gap", p.reusableGap)}${row("Knowledge availability / channel gap", p.knowledgeAvailability, "neutral")}${row("Knowledge source coverage", p.knowledgeCoverage)}</table>
<p class="small">Routing signal only. Use the KCS Generator for the create-vs-update and mergeability analysis; it picks up this Audit from Case Chat automatically.</p></div>
<h2>All Available Reference Sources</h2>
${referenceSourcesTableHtml(p.referenceSources, job)}
${enrichmentDetailsHtml(job.enrichment, { includeEscalation: true })}
<details><summary>Full Case Chat Audit answer</summary>${mdBlock(r.answer, job)}</details>
<details><summary>Provenance</summary><ul class="small">
<li>SFDC ${escapeHtml(job.caseNumber)} · ${escapeHtml(job.xsup || "XSUP not linked")}</li>
<li>TACO investigation #${escapeHtml(r.investigationId)} · engine ${escapeHtml(r.engine || "?")} · ${escapeHtml(job.freshness?.reason || "")}</li>
<li>Case Chat #${escapeHtml(r.followupId)}${r.reused ? " (reused)" : ""} · completed ${escapeHtml(formatTimestamp(r.completedAt))}</li>
<li>Evidence: ${escapeHtml(evidenceCountsText(job.evidence))} · latest comment ${escapeHtml(formatTimestamp(job.evidence?.latest_evidence_timestamp_ms))}</li>
<li>Product: ${escapeHtml(productLabel(job.productKey))} (${escapeHtml(job.productSource || "?")}${job.productReason ? ` — ${escapeHtml(job.productReason)}` : ""})</li></ul></details>`;
    return htmlDoc(`${job.xsup || job.key} — Audit`, body);
  }
  function auditExportFilename(job) {
    return `${safeFileName(job.xsup || "NOXSUP")}_SFDC-${safeFileName(job.caseNumber || "unknown")}_Audit_${fileStamp(new Date(job.finishedAt || Date.now()))}.html`;
  }

  const APP = {
    shortName: "Auditor",
    side: "right",
    accent: "#0b6e44",
    gradient: "linear-gradient(135deg, #052e20 0%, #0b5d3b 52%, #159457 100%)",
    docTitle: "Retrospective Audit",
    stage4Label: "Case Chat Generation",
    verdictColumn: "Verdict / Action",
    copyLabel: "Copy Review Paste",
    usesEscalation: true,
    emptyHint: "Product-policy field audit (Resolution / RCA / Fix Type / Label) with a Jira-ready Review Paste and a standalone HTML report.",
    modes: [
      { value: "auto", label: "Auto (Smart Reuse)" },
      { value: "rerun", label: "Rerun Audit Only" },
      { value: "fresh", label: "Fresh TACO + Audit" }
    ],
    preflightScan: auditorPreflightScan,
    generate: auditorGenerate,
    verdictText: auditVerdictText,
    copyText: buildReviewPaste,
    exportHtml: auditExportHtml,
    exportFilename: auditExportFilename
  };

  if (typeof globalThis.__X2_TEST_HOOK__ === "function") {
    globalThis.__X2_TEST_HOOK__(APP_ID, {
      parseTicketInput, parseXsupSearchHtml, parseSearchResultCards, assertCaseId, determineTacoFreshness,
      detectProduct, normalizeInvestigation, buildVerifiedUrlIndex, canonicalVerifiedUrl, appendReuseMarker, parseReuseMarker,
      classifyCaseChatFollowup, pilotUrl, buildAuditPrompt, buildAuditQuestion, buildAuditMeta, parseAuditAnswer, validateAuditParsed, auditReuseCheck,
      buildReviewPaste, auditExportHtml, safeMarkdownToHtml, makeStoredZip, configureConcurrency, RUNTIME, acquireGenerationSlot, caseChatSharedGate, saveArtifact, browserDownload, showManualDownloadLink, runJob, auditFingerprint,
      getProgress, getReport, updateAnalysis, getFollowupHistory, getFollowupStatus, postFollowupOnce, runCaseChatPrompt, waitForFollowupId, scanCaseChatHistory, APP,
      getEscalationAssistantDigest, getCaseFilesDigest, elementTimestamp, parseTimestampCandidate, jsonInvestigationId,
      renderInlineMarkdown, settledTacoFreshness, preflightSummaryText, policyTriggerMatches, PRODUCT_PROFILES,
      UI, createJob, renderDashboard, renderRail, detailHeadHtml, statusPillHtml, previewDocHtml, shellCss,
      matchAllowedValue, validateAuditRecommendedFieldValues, decisionTone, parseReferenceSources, referenceSourcesTableHtml, AUDIT_FIELD_ALLOWED_VALUES
    });
    if (globalThis.__X2_TEST_NO_UI__) return;
  }
  createShell();
})();
