"use strict";
// Optional launch/UI smoke test using jsdom (not a repo dependency).
//   NODE_PATH=/path/with/jsdom node tests/test_v2_ui_smoke.js
// Skips (exit 0) when jsdom is not resolvable.
const assert = require("assert");
const fs = require("fs");
const path = require("path");

let JSDOM;
try { ({ JSDOM } = require("jsdom")); } catch (_) {
  console.log("SKIP v2 UI smoke test (jsdom not installed; set NODE_PATH to a folder containing jsdom)");
  process.exit(0);
}

const ORIGIN = "https://taco.paloaltonetworks.com:3009";
const CASE = "04270047";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const AUDIT_ANSWER = `**Target Ticket:** XSUP-61234
**Product Family:** XDR/XSIAM
**Retrospective Eligibility:** TECHNICAL ASSESSMENT
**Reported Issue:** Broker VM upgrade fails.
**Technical Conclusion:** The data disk was full.
**Reviewed Fields:** Resolution
**Resolution Change Needed:** ASSESSED
**Resolution Recommended Value:** Environment/Config issue
**Resolution Why:** Customer appliance ran out of disk.
**Knowledge Worthiness:** NO — documented check.
**Recommended Action:** NO KNOWLEDGE ACTION`;
let passed = 0, failed = 0;
const results = [];
async function test(name, fn) {
  try { await fn(); passed++; results.push(`PASS ${name}`); }
  catch (err) { failed++; results.push(`FAIL ${name}\n     ${String(err && err.stack || err).split("\n").slice(0, 4).join("\n     ")}`); }
}

function makeDom() {
  const dom = new JSDOM(`<!doctype html><html><head><meta name="csrf-token" content="tok-1"></head><body><div id="page">TACO</div></body></html>`, {
    url: `${ORIGIN}/taco/case/${CASE}`, runScripts: "outside-only", pretendToBeVisual: true
  });
  const w = dom.window;
  const calls = [];
  const json = (body, status = 200) => ({ ok: status < 300, status, statusText: "OK", headers: { get: () => "application/json" }, text: async () => JSON.stringify(body), json: async () => body });
  const html = (body, status = 200) => ({ ok: status < 300, status, statusText: "OK", headers: { get: () => "text/html" }, text: async () => body });
  w.fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: String(init.method || "GET").toUpperCase(), body: init.body ? String(init.body) : null, headers: init.headers || {} });
    if (/\/taco\/search\?q=/.test(u)) return html(`<div data-search-result @click="$store.app.navigateToCase('${CASE}')"><b>XSUP-61234</b> Broker VM upgrade<button>Watch List</button></div>`);
    if (/\/taco\/case\//.test(u)) return html(`<html><body><h1>Case ${CASE} Cortex XDR</h1><div id="comment-1" data-is-jira="true" data-timestamp="2026-11-01T00:00:00Z">Jira XSUP-61234: disk full on broker VM</div><div id="comment-2" data-is-internal="true">internal note</div></body></html>`);
    if (/\/investigation\/\d+\/progress/.test(u)) return json({ data: { engine: "volundr", status: "completed" } });
    if (/\/investigation\/\d+\/report\//.test(u)) return json({ data: { case_id: CASE, engine: "volundr", overall_progress: 100, verified_conclusion: "Broker VM upgrade failed because the data disk was full." } });
    if (/\/followup\?/.test(u) && init.method === "POST") {
      const q = JSON.parse(init.body).question;
      const id = 900 + calls.filter(c => c.method === "POST").length;
      w.__answers = w.__answers || {};
      w.__answers[id] = /^KCS GENERATOR — DRAFT/.test(q)
        ? "KCS_DECISION: NO_KCS\nDECISION_REASON: Covered by existing documentation.\n--- FINAL ARTIFACT ---\n"
        : AUDIT_ANSWER;
      return json({ followup_id: id, case_id: CASE });
    }
    if (/\/followup\/status\/(\d+)/.test(u)) {
      const id = Number(u.match(/\/status\/(\d+)/)[1]);
      return json({ data: { case_id: CASE, status: "completed", answer: (w.__answers || {})[id] || "" } });
    }
    if (/\/followup\?/.test(u)) return json({ data: { case_id: CASE, followups: [] } });
    if (/\/escalation-assistant\//.test(u)) return json({ data: { case_id: CASE } });
    if (/\/case-files\//.test(u)) return json({ data: { case_id: CASE, files: [] } });
    // fujin #7000 has no Case Chat (followup_count 0) and must never be scanned.
    if (/\/pilot\/investigation\/\d+(?:\?|$)/.test(u)) return json({ data: { case_id: CASE, investigations: [
      { id: 7825, engine: "volundr", status: "completed", product: "xsiam", followup_count: 2, completed_at: "2026-11-05T00:00:00Z" },
      { id: 7000, engine: "fujin", status: "completed", product: "xsiam", followup_count: 0, completed_at: "2026-10-01T00:00:00Z" }
    ] } });
    return json({ error: "no route" }, 404);
  };
  w.URL.createObjectURL = () => "blob:x2";
  w.URL.revokeObjectURL = () => {};
  w.HTMLAnchorElement.prototype.click = function () { w.__downloads = (w.__downloads || []).concat(this.download); };
  w.confirm = () => true;
  w.alert = msg => { throw new Error(`alert: ${msg}`); };
  return { dom, w, calls };
}

function run(w, file) {
  w.eval(fs.readFileSync(path.resolve(__dirname, "..", file), "utf8"));
}

(async () => {
  console.log("# v2 UI smoke (jsdom)");
  const { w, calls } = makeDom();

  await test("both bookmarklets launch side by side without collisions", async () => {
    run(w, "src/xsup-auditor-v2.js");
    run(w, "src/kcs-generator-v2.js");
    const a = w.document.getElementById("xsup-auditor-v2-root");
    const k = w.document.getElementById("kcs-generator-v2-root");
    assert.ok(a && k, "both roots exist");
    assert.ok(w.__xsupAuditorV2 && w.__kcsGeneratorV2, "both namespaces exist");
    assert.ok(w.document.getElementById("xsup-auditor-v2-style") && w.document.getElementById("kcs-generator-v2-style"));
    const ids = [...w.document.querySelectorAll("[id]")].map(e => e.id);
    assert.strictEqual(ids.length, new Set(ids).size, "no duplicate DOM ids");
  });

  await test("re-running a bookmarklet re-shows instead of duplicating", async () => {
    run(w, "src/xsup-auditor-v2.js");
    assert.strictEqual(w.document.querySelectorAll("#xsup-auditor-v2-root").length, 1);
  });

  for (const [id, modes] of [["xsup-auditor-v2", ["Auto (Smart Reuse)", "Rerun Audit Only", "Fresh TACO + Audit"]], ["kcs-generator-v2", ["Auto (Smart Reuse)", "Rerun KCS Only", "Fresh TACO + KCS"]]]) {
    const root = () => w.document.getElementById(`${id}-root`);
    await test(`${id}: global bar controls present`, async () => {
      const r = root();
      assert.ok(r.querySelector("textarea[data-role=input]"));
      assert.deepStrictEqual([...r.querySelectorAll("select[data-role=mode] option")].map(o => o.textContent), modes);
      assert.deepStrictEqual([...r.querySelectorAll("select[data-role=workers] option")].map(o => o.textContent), ["2", "5", "10", "All at once"]);
      assert.strictEqual(r.querySelector("select[data-role=workers]").value, "2");
      assert.ok(r.querySelector("input[data-role=autodl]").checked, "Auto-Download default on");
      for (const a of ["load", "zip", "run-all", "stop-all", "folder", "minimize", "maximize", "close"]) assert.ok(r.querySelector(`[data-action=${a}]`), `control ${a}`);
    });
    await test(`${id}: Load runs preflight (search → SFDC, product, freshness, Case Chat)`, async () => {
      const r = root();
      r.querySelector("textarea[data-role=input]").value = "XSUP-61234";
      const loadBtn = r.querySelector("[data-action=load]");
      loadBtn.click();
      assert.ok(loadBtn.disabled, "Load disabled while loading");
      assert.strictEqual(loadBtn.textContent, "Loading 0/1…");
      for (let i = 0; i < 60 && !/Ready/.test(r.textContent); i++) await sleep(100);
      await sleep(250);
      assert.ok(!loadBtn.disabled && loadBtn.textContent === "Load", "Load restored");
      const txt = r.textContent;
      assert.ok(/XSUP-61234/.test(txt), "ticket row rendered");
      assert.ok(/Ready/.test(txt), `status Ready (got: ${txt.slice(0, 400)})`);
      assert.ok(/XDR\/XSIAM/.test(txt), "product detected from investigation.product");
      assert.ok(!/Fujin|Volundr/i.test(txt), "internal engine codename is not shown in the UI");
      const progress = calls.find(c => /\/progress\?/.test(c.url));
      assert.ok(progress && /engine=volundr/.test(progress.url));
      assert.ok(calls.some(c => /\/followup\?/.test(c.url) && /investigation_id=7825/.test(c.url) && /engine=volundr/.test(c.url)), "Case Chat scan is engine-aware");
      assert.ok(!calls.some(c => /\/followup\?/.test(c.url) && /investigation_id=7000/.test(c.url)), "investigation with followup_count 0 is not scanned");
    });
    await test(`${id}: minimize → bubble → restore; maximize toggles`, async () => {
      const r = root();
      r.querySelector("[data-action=minimize]").click();
      assert.ok(r.classList.contains("x2-min"));
      r.querySelector(".x2-bubble").click();
      assert.ok(!r.classList.contains("x2-min"));
      r.querySelector("[data-action=maximize]").click();
      assert.ok(r.classList.contains("x2-max"));
      r.querySelector("[data-action=maximize]").click();
      assert.ok(!r.classList.contains("x2-max"));
    });
    await test(`${id}: per-ticket mode + workers change, select detail view and back`, async () => {
      const r = root();
      const workers = r.querySelector("select[data-role=workers]");
      workers.value = "all";
      workers.dispatchEvent(new w.Event("change", { bubbles: true }));
      const jm = r.querySelector("select[data-action=job-mode]");
      assert.ok(jm, "per-ticket mode select");
      assert.strictEqual(jm.options[0].textContent, "Use Global");
      const sel = r.querySelector("[data-action=select]");
      assert.ok(sel, "selectable ticket");
      sel.click();
      await sleep(250);
      assert.ok(r.querySelector(".x2-stage") || /SFDC & Preflight/.test(r.textContent), "five-stage tracker shown");
      const dash = r.querySelector("[data-action=dashboard]");
      assert.ok(dash, "back to dashboard");
      dash.click();
      await sleep(200);
    });
    await test(`${id}: Run All completes all five stages and auto-downloads HTML`, async () => {
      const r = root();
      const before = (w.__downloads || []).length;
      r.querySelector("[data-action=run-all]").click();
      for (let i = 0; i < 150 && !/Done/.test(r.querySelector(".x2-main").textContent); i++) await sleep(100);
      const txt = r.textContent;
      assert.ok(/Done/.test(txt), `status Done (got: ${txt.slice(0, 600)})`);
      const downloads = (w.__downloads || []).slice(before);
      assert.strictEqual(downloads.length, 1, "one HTML auto-downloaded");
      assert.ok(new RegExp(`^XSUP-61234_SFDC-${CASE}_${id.startsWith("kcs") ? "KCS" : "Audit"}_.*\\.html$`).test(downloads[0]), downloads[0]);
      const posts = calls.filter(c => c.method === "POST" && /\/followup\?/.test(c.url));
      assert.ok(posts.length && posts.every(p => /engine=volundr/.test(p.url) && JSON.parse(p.body).engine === "volundr"));
      assert.ok(posts.every(p => p.headers["X-CSRFToken"] === "tok-1"), "CSRF token sent on POST");
      assert.ok(posts.every(p => /\[XSUP-AUDITOR-META\][^\n]*engine=volundr/.test(JSON.parse(p.body).question)));
      r.querySelector("[data-action=select]").click();
      await sleep(250);
      assert.ok(r.querySelector("iframe"), "detail view renders the HTML preview");
      const preview = r.querySelector("iframe").srcdoc;
      assert.ok(preview.includes('class="x2-meta"') && !preview.includes('class="x2-links"'), "preview has no duplicate links");
      const job = w[id.startsWith("kcs") ? "__kcsGeneratorV2" : "__xsupAuditorV2"].jobs()[0];
      assert.ok(job.exportHtml.includes('class="x2-links"'), "downloaded HTML keeps its links");
      r.querySelector("[data-action=dashboard]").click();
      await sleep(150);
      r.querySelector("[data-action=stop-all]").click();
    });
  }

  await test("close removes only its own tool", async () => {
    w.__kcsGeneratorV2.close();
    assert.ok(!w.document.getElementById("kcs-generator-v2-root"));
    assert.ok(w.document.getElementById("xsup-auditor-v2-root"));
    assert.ok(!w.__kcsGeneratorV2 && w.__xsupAuditorV2);
  });

  await test("unsupported origin shows alert and does nothing", async () => {
    const dom2 = new JSDOM("<!doctype html><body></body>", { url: "https://example.com/taco/", runScripts: "outside-only" });
    let alerted = "";
    dom2.window.alert = m => { alerted = m; };
    dom2.window.eval(fs.readFileSync(path.resolve(__dirname, "..", "src/kcs-generator-v2.js"), "utf8"));
    assert.ok(/open an authenticated TACO page/.test(alerted));
    assert.ok(!dom2.window.document.getElementById("kcs-generator-v2-root"));
  });

  for (const line of results) console.log(line);
  console.log(`${passed}/${passed + failed} passed`);
  if (failed) process.exitCode = 1;
  setTimeout(() => process.exit(process.exitCode || 0), 50);
})();
