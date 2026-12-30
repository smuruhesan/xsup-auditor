"use strict";
// Shared TACopilot vNext adapter tests, run against BOTH v2 bookmarklets.
//   node tests/test_v2_adapter.js
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { loadApp, jsonResponse, makeRunner, ORIGIN } = require("./v2_harness.js");

const FILES = ["src/xsup-auditor-v2.js", "src/kcs-generator-v2.js"];
const { test, run } = makeRunner("v2 shared adapter");
const same = (a, b, m) => assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), m);
const read = f => fs.readFileSync(path.resolve(__dirname, "..", f), "utf8");

// --- Static properties --------------------------------------------------------
test("both files are standalone IIFEs with no imports/requires", () => {
  for (const f of FILES) {
    const s = read(f);
    assert.ok(/^\(\(\) => \{\s*\n\s*"use strict";/m.test(s), `${f}: IIFE + use strict`);
    assert.ok(/\}\)\(\);\s*$/.test(s), `${f}: IIFE close`);
    assert.ok(!/^\s*import\s[\s\S]*?from\s|^\s*import\s*\(|\brequire\(/m.test(s), `${f}: no import/require`);
    assert.ok(!/^\s*export\s+(?:default|const|function|\{)/m.test(s), `${f}: no export`);
  }
});

test("shared adapter + shell blocks are byte-identical", () => {
  const blocks = [
    ["// === SHARED TACOPILOT vNEXT ADAPTER START ===", "// === SHARED TACOPILOT vNEXT ADAPTER END ==="],
    ["// === SHARED BATCH UI SHELL START ===", "// === SHARED BATCH UI SHELL END ==="]
  ];
  const [a, k] = FILES.map(read);
  for (const [s, e] of blocks) {
    const slice = t => { const i = t.indexOf(s), j = t.indexOf(e); assert.ok(i >= 0 && j > i, `markers ${s}`); return t.slice(i, j + e.length); };
    assert.strictEqual(slice(a), slice(k), `${s} drifted — run node tools/sync-shared-blocks.js`);
  }
});

test("distinct DOM ids and window namespaces (no collision in one tab)", () => {
  const [a, k] = FILES.map(read);
  const id = t => (t.match(/const APP_ID = "([^"]+)"/) || [])[1];
  const ns = t => (t.match(/const APP_NS = "([^"]+)"/) || [])[1];
  assert.strictEqual(id(a), "xsup-auditor-v2");
  assert.strictEqual(id(k), "kcs-generator-v2");
  assert.strictEqual(ns(a), "__xsupAuditorV2");
  assert.strictEqual(ns(k), "__kcsGeneratorV2");
});

test("no single-case patches remain", () => {
  const banned = [/pan_dss_raw/i, /\bcytool\b/i, /CloudIdAgentDebug/i, /agent_chunk/i, /\bOU A\b[^\n]{0,20}\bOU B\b/, /logoff\s*\/\s*logon/i];
  for (const f of FILES) {
    const s = read(f);
    for (const re of banned) assert.ok(!re.test(s), `${f} still contains ${re}`);
  }
});

test("Auditor has no KCS workflow; KCS has no Review Paste / field audit", () => {
  const [a, k] = FILES.map(read);
  assert.ok(!/KCS GENERATOR — DRAFT GENERATION|buildKcsDraftPrompt|kcsGenerate/.test(a), "Auditor must not contain the KCS workflow");
  assert.ok(!/buildReviewPaste|XSUP RETROSPECTIVE AUDIT — SUPPORT-OWNED FIELD REVIEW/.test(k), "KCS must not contain the Auditor workflow");
});

// --- Behavioural tests on both builds -----------------------------------------
for (const file of FILES) {
  const tag = path.basename(file, ".js");

  test(`${tag}: search parser reads [data-search-result] @click, ignores Watch List button`, () => {
    const { api } = loadApp(file);
    const html = `
<div class="results">
  <div data-search-result class="card" @click="$store.app.navigateToCase('04270047')">
    <div class="title">XSUP-61234 · Broker VM upgrade fails</div>
    <span>Case 04270047</span>
    <button type="button" @click.stop="$store.app.toggleWatch('09999999')">Watch List</button>
  </div>
  <div data-search-result class="card" @click="$store.app.navigateToCase(&#39;04111111&#39;)">
    <div class="title">XSUP-70000 unrelated</div>
  </div>
</div>`;
    const c = api.parseXsupSearchHtml(html, "XSUP-61234");
    assert.strictEqual(c.length, 1);
    assert.strictEqual(c[0].case_number, "04270047");
    assert.strictEqual(c[0].source, "search-card");
    const entity = api.parseSearchResultCards(html.replace("XSUP-61234", "XSUP-70001").replace("XSUP-70000", "XSUP-61234"), "XSUP-61234");
    same(entity.map(x => x.case_number), ["04111111"], "decodes &#39; inside @click");
  });

  test(`${tag}: search parser does not match XSUP-6123 for XSUP-61234 and falls back without cards`, () => {
    const { api } = loadApp(file);
    assert.strictEqual(api.parseXsupSearchHtml(`<div data-search-result @click="navigateToCase('04270047')">XSUP-612345</div>`, "XSUP-61234").length, 0);
    const legacy = `<table><tr><td>XSUP-61234</td><td><a href="/taco/case/04270099">open</a></td></tr></table>`;
    const fb = api.parseXsupSearchHtml(legacy, "XSUP-61234");
    same(fb.map(x => [x.case_number, x.source]), [["04270099", "search-fallback"]]);
  });

  test(`${tag}: case_id hard guard`, () => {
    const { api } = loadApp(file);
    assert.ok(api.assertCaseId({ case_id: "04270047" }, "04270047", "t", { required: true }));
    assert.ok(api.assertCaseId({ case_id: 4270047 }, "04270047", "t", { required: true }), "numeric id normalizes");
    assert.throws(() => api.assertCaseId({ case_id: "04111111" }, "04270047", "t"), e => e.code === "CASE_ID_MISMATCH");
    assert.throws(() => api.assertCaseId({}, "04270047", "t", { required: true }), e => e.code === "CASE_ID_MISSING");
    assert.ok(api.assertCaseId({}, "04270047", "t"), "optional guard passes when case_id is absent");
  });

  test(`${tag}: engine= on /progress, /report, /update, /followup, /followup/status`, async () => {
    const routes = [
      [/\/progress\?/, () => ({ data: { engine: "volundr", status: "running" } })],
      [/\/report\/7825\?/, () => ({ data: { case_id: "04270047", engine: "volundr", overall_progress: 40, verified_conclusion: "x".repeat(40) } })],
      [(u, i) => /\/update\?/.test(u) && i.method === "POST", () => ({ success: true, investigation_id: 7826, engine: "volundr" })],
      [(u, i) => /\/followup\?/.test(u) && i.method === "POST", () => ({ task_id: "t1", case_id: "04270047" })],
      [/\/followup\/status\/55\?/, () => ({ data: { case_id: "04270047", status: "completed", answer: "ok" } })],
      [/\/followup\?/, () => ({ data: { case_id: "04270047", followups: [] } })]
    ];
    const { api, calls } = loadApp(file, { routes });
    const p = await api.getProgress("04270047", "7825", "volundr");
    same([p.engine, p.status], ["volundr", "running"]);
    await api.getReport("04270047", "7825", "volundr");
    await api.updateAnalysis("04270047", "7825", "volundr");
    await api.postFollowupOnce("04270047", "7825", "volundr", "Q?");
    await api.getFollowupStatus("04270047", 55, "volundr");
    await api.getFollowupHistory("04270047", "7825", "volundr");
    const paths = ["/progress", "/report/7825", "/update", "/followup?", "/followup/status/55", "/followup?"];
    for (const p of paths) {
      const c = calls.find(x => x.url.includes(p));
      assert.ok(c, `called ${p}`);
      assert.ok(new URL(c.url, ORIGIN).searchParams.get("engine") === "volundr", `${p} has engine=volundr in query (${c.url})`);
    }
    const upd = JSON.parse(calls.find(x => x.url.includes("/update")).body);
    same(upd, { investigation_id: 7825, engine_guidance: null, engineer_guidance: null, engine: "volundr" });
    const fu = JSON.parse(calls.find(x => x.method === "POST" && x.url.includes("/followup")).body);
    same(fu, { question: "Q?", investigation_id: 7825, engine: "volundr" });
  });

  test(`${tag}: fujin /followup sends string investigation_id; volundr and /update send integers`, async () => {
    const { api, calls } = loadApp(file, { routes: [[() => true, () => ({ task_id: "t", case_id: "04270047" })]] });
    await api.postFollowupOnce("04270047", "7825", "fujin", "Q");
    await api.updateAnalysis("04270047", "7825", "fujin");
    await api.postFollowupOnce("04270047", "7825", "volundr", "Q");
    same(calls.map(c => JSON.parse(c.body).investigation_id), ["7825", 7825, 7825]);
    assert.strictEqual(api.jsonInvestigationId("abc-1"), "abc-1");
    assert.strictEqual(api.jsonInvestigationId(42), 42);
  });

  test(`${tag}: Escalation Assistant reads live d.escalations and fetches /report/<id>?engine=`, async () => {
    const routes = [
      [/\/escalation-assistant\/04270047\/report\/31\?/, () => ({ data: {
        case_id: "04270047", validity_verdict: "VALID", recommended_category: "Product defect",
        validity_reasoning: "Engineering backend logs were required.",
        checklist: [{ item: "Logs collected", status: "done" }],
        troubleshooting_gaps: ["Disk usage not checked"],
        similar_jiras_assessment: "XSUP-100 is similar."
      } })],
      [/\/escalation-assistant\/04270047(?:\?|$)/, () => ({ data: { case_id: "04270047", total: 2, escalations: [
        { id: 30, engine: "fujin", status: "completed", created_at: "2026-10-01T00:00:00Z" },
        { id: 31, engine: "volundr", status: "completed", created_at: "2026-10-02T00:00:00Z" }
      ] } })]
    ];
    const { api, calls } = loadApp(file, { routes });
    const d = await api.getEscalationAssistantDigest("04270047");
    const rep = calls.find(c => /\/report\/31/.test(c.url));
    assert.ok(rep, "fetched newest escalation report");
    assert.strictEqual(new URL(rep.url, ORIGIN).searchParams.get("engine"), "volundr");
    assert.strictEqual(d.available, true);
    assert.ok(/Logs collected: done/.test(d.text), "checklist extracted");
    assert.ok(/Disk usage not checked/.test(d.text), "troubleshooting_gaps extracted");
    assert.ok(/XSUP-100 is similar/.test(d.text), "similar_jiras_assessment extracted");
    assert.ok(/Validity reasoning: Engineering backend logs/.test(d.text), "validity_reasoning extracted");
  });

  test(`${tag}: /case-files guard accepts data.case; kind + key feed classification and dedupe`, async () => {
    const { api } = loadApp(file);
    assert.ok(api.assertCaseId({ case: "04270047" }, "04270047", "t", { required: true }));
    assert.throws(() => api.assertCaseId({ case: "04111111" }, "04270047", "t"), e => e.code === "CASE_ID_MISMATCH");
    const routes = [[/\/case-files\//, () => ({ data: { case: "04270047", files: [
      { name: "capture.bin", kind: "har", key: "a1", ai_summary: "HAR shows 403" },
      { name: "capture.bin", kind: "har", key: "a2", ai_summary: "second upload" }
    ] } })]];
    const ok = loadApp(file, { routes });
    const d = await ok.api.getCaseFilesDigest("04270047");
    same(d.files.map(f => f.kind), ["HAR", "HAR"], "o.kind classifies; o.key keeps distinct uploads");
    const bad = loadApp(file, { routes: [[/\/case-files\//, () => ({ data: { case: "04999999", files: [] } })]] });
    await assert.rejects(bad.api.getCaseFilesDigest("04270047"), e => e.code === "CASE_ID_MISMATCH");
  });

  test(`${tag}: elementTimestamp reads author+date concatenations and bare ISO is UTC`, () => {
    const { api } = loadApp(file);
    const el = (spans, text) => ({
      getAttribute: () => null,
      querySelectorAll: sel => (sel === "time, span" ? spans.map(t => ({ textContent: t })) : []),
      textContent: text
    });
    assert.strictEqual(api.elementTimestamp(el(["Marko Vulovic2026-10-26 23:37"], "")), Date.parse("2026-10-26T23:37:00Z"));
    assert.strictEqual(api.elementTimestamp(el([], "Demisto appsintegration22026-10-26 12:13 body")), Date.parse("2026-10-26T12:13:00Z"));
    assert.strictEqual(api.elementTimestamp(el(["no date", "x2026-11-01 08:05:09"], "")), Date.parse("2026-11-01T08:05:09Z"), "inspects each span");
    assert.strictEqual(api.parseTimestampCandidate("2026-10-26 23:37"), Date.parse("2026-10-26T23:37:00Z"));
    assert.strictEqual(api.parseTimestampCandidate("2026-10-26T23:37:10"), Date.parse("2026-10-26T23:37:10Z"));
    assert.strictEqual(api.parseTimestampCandidate("2026-10-26T23:37:10+08:00"), Date.parse("2026-10-26T15:37:10Z"), "explicit offset honored");
  });

  test(`${tag}: Stage 1 summary drops stale Running once Stage 3 reuses a completed report`, () => {
    const { api } = loadApp(file);
    const report = { case_id: "04270047", verified_conclusion: "c".repeat(60) };
    const waitF = { action: "wait", reason: "TACO #9 is still running." };
    const settled = api.settledTacoFreshness({ freshness: waitF, report, investigationId: "9", refreshed: false });
    assert.strictEqual(settled.action, "reuse");
    const job = { caseNumber: "04270047", productKey: "XDR_XSIAM", freshness: settled };
    assert.ok(!/Running/.test(api.preflightSummaryText(job)), api.preflightSummaryText(job));
    assert.ok(/Current/.test(api.preflightSummaryText(job)));
    assert.ok(!/Fujin|Volundr/i.test(settled.reason));
  });

  test(`${tag}: verified URL index classifies all 6 reference source categories`, () => {
    const { api } = loadApp(file);
    const chunks = [
      { url: "https://docs-cortex.paloaltonetworks.com/r/Cortex-XSIAM/Admin", title: "Admin guide", score: 0.99 },
      { url: "https://docs.paloaltonetworks.com/cortex/api", title: "API guide", score: 0.98 },
      { url: "https://cortex-docs.paloaltonetworks.com/x", title: "Cortex docs", score: 0.97 },
      { url: "https://live.paloaltonetworks.com/t5/blog/1", title: "LIVE", score: 0.96 },
      { url: "https://paloaltonetworks.lightning.force.com/lightning/r/Knowledge__kav/ka0Ui000000AbCdEFG/view", title: "KCS", score: 0.95 },
      { url: "https://knowledgebase.paloaltonetworks.com/KCSArticleDetail?id=kA10g000000ClXX", title: "KB", score: 0.94 },
      { url: "https://confluence-dc.paloaltonetworks.com/pages/viewpage.action?pageId=123&x=1", title: "Runbook", score: 0.93 },
      { url: "https://panw-global.slack.com/archives/C01/p1700000000", title: "Slack thread", score: 0.92 },
      { url: "https://jira-dc.paloaltonetworks.com/browse/XSUP-900", title: "Prior XSUP", score: 0.91 },
      { url: "", collection: "jira", original_id: "xsup-901", score: 0.9 },
      { url: "https://paloaltonetworks.lightning.force.com/lightning/r/Case/500Ui00000AbCdEFGH/view", title: "Prior case", score: 0.89 },
      { url: "https://taco.paloaltonetworks.com:3009/taco/case/04111111", score: 0.88, original_id: "cases/kb_prior_case_04111111.txt" }
    ];
    const idx = api.buildVerifiedUrlIndex({ call_history: [{ metadata: { chunk_scoring: { chunks } } }], result: { citations: [{ url: "https://other.slack.com/archives/C02/p1", title: "Cited slack" }] } });
    const kinds = new Set(idx.map(x => x.kind));
    for (const k of ["Docs", "KCS", "Confluence", "Slack", "Jira", "Case"]) assert.ok(kinds.has(k), `has ${k}`);
    assert.strictEqual(idx.length, 13, "all 13 URLs kept (cap 30)");
    const synth = idx.find(x => x.url === "https://jira-dc.paloaltonetworks.com/browse/XSUP-901");
    assert.ok(synth, "synthesized Jira URL from original_id");
    assert.strictEqual(synth.kind, "Jira");
    const taco = idx.find(x => /taco\/case\/04111111$/.test(x.url));
    assert.strictEqual(taco.kind, "Case");
    assert.strictEqual(taco.title, "prior case 04111111", "title fallback from original_id basename");
    assert.ok(idx.some(x => x.origin === "citation" && x.kind === "Slack"));
    assert.ok(idx.find(x => /confluence/.test(x.url)).url.endsWith("?pageId=123"));
  });

  test(`${tag}: HTML entity placeholders are escaped once and do not become tags`, () => {
    const { api } = loadApp(file);
    const html = api.renderInlineMarkdown("Visit `.../settings/installations/&lt;ID&gt;` and `&lt;img src=x onerror=alert(1)&gt;`.");
    assert.ok(html.includes("<code>.../settings/installations/&lt;ID&gt;</code>"), html);
    assert.ok(!html.includes("&amp;lt;ID&amp;gt;"), "no double encoding");
    assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"), "XSS markup remains escaped");
    assert.ok(!html.includes("<img "), "no executable HTML inserted");
  });

  test(`${tag}: ordered KCS steps retain nested paragraphs and fenced code inside one list`, () => {
    const { api } = loadApp(file);
    const md = ["## Resolution", "1. **Get installation ID:**", "", "   Read the ID in GitHub.", "   *(Check App ID.)*", "", "2. **Update instance:**", "   Run:", "   ```bash", "   curl -X PUT https://api.example.invalid/instance", "   ```", "", "3. **Verify:**", "   Confirm scans are green."].join("\n");
    const html = api.safeMarkdownToHtml(md);
    assert.strictEqual((html.match(/<ol(?:\s|>)/g) || []).length, 1, html);
    assert.strictEqual((html.match(/<li>/g) || []).length, 3, html);
    assert.ok(/<li>.*?<p>Read the ID in GitHub\.<\/p>/s.test(html), html);
    assert.ok(/<li>.*?<pre><code class="language-bash">curl -X PUT/s.test(html), html);
    assert.ok(!/<ol start="2">/.test(html), html);
  });

  test(`${tag}: renderInlineMarkdown makes backtick-wrapped URLs clickable`, () => {
    const { api } = loadApp(file);
    const html = api.renderInlineMarkdown("See `https://docs-cortex.paloaltonetworks.com/r/X` and `code`.");
    assert.ok(/<a href="https:\/\/docs-cortex\.paloaltonetworks\.com\/r\/X"/.test(html), html);
    assert.ok(!/<code>https/.test(html));
    assert.ok(/<code>code<\/code>/.test(html), "ordinary inline code kept");
  });

  test(`${tag}: Dashboard, rail and Detail header show no engine codenames; actions stay on one line`, () => {
    const { api } = loadApp(file);
    const job = api.createJob({ key: "XSUP-1", xsup: "XSUP-1", caseNumber: "04270047", tsv: null });
    Object.assign(job, { engine: "volundr", investigationId: "7825", productKey: "XDR_XSIAM", status: "ready",
      freshness: { action: "reuse", reason: "TACO #7825 completed and is current." } });
    api.UI.jobs.set(job.key, job);
    api.UI.order.push(job.key);
    const dash = api.renderDashboard();
    assert.ok(!/<th>Engine<\/th>/.test(dash), "no Engine column");
    for (const [name, html] of [["dashboard", dash], ["rail", api.renderRail()], ["detail", api.detailHeadHtml(job)]]) {
      assert.ok(!/Fujin|Volundr/i.test(html), `${name} has no engine codename`);
    }
    const head = api.detailHeadHtml(job);
    assert.ok(/<span class="x2-actions"><button[^>]*data-action="run"[\s\S]*?data-action="copy"[\s\S]*?Download HTML<\/button><\/span>/.test(head), "action buttons grouped");
    assert.ok(/\.x2-dhead \.x2-actions\{[^}]*flex-wrap:nowrap[^}]*white-space:nowrap/.test(api.shellCss()), "nowrap CSS");
  });

  test(`${tag}: policy triggers — Works as Implemented (Cortex Cloud), session_candidate any case (XSOAR)`, () => {
    const { api } = loadApp(file);
    same(api.policyTriggerMatches("CORTEX_CLOUD", "Resolution", "Works as Implemented"), ["Works as Implemented"]);
    assert.ok(/Works as Implemented/.test(api.PRODUCT_PROFILES.CORTEX_CLOUD.policy));
    same(api.policyTriggerMatches("XSOAR", "Flag / Label", "foo, Session_Candidate"), ["session_candidate"]);
    same(api.policyTriggerMatches("XSOAR", "Flag / Label", "SESSION_CANDIDATE"), ["session_candidate"]);
    assert.ok(/case-insensitively/.test(api.PRODUCT_PROFILES.XSOAR.policy));
    same(api.policyTriggerMatches("XDR_XSIAM", "Resolution", "Works as Implemented"), []);
  });

  test(`${tag}: /report and /followup reject cross-case payloads (overlapping IDs)`, async () => {
    const routes = [
      [/\/report\//, () => ({ data: { case_id: "04999999", engine: "fujin", verified_conclusion: "y".repeat(40) } })],
      [/\/followup\/status\//, () => ({ data: { case_id: "04999999", status: "completed", answer: "a" } })],
      [/\/followup\?/, () => ({ data: { case_id: "04999999", followups: [] } })]
    ];
    const { api } = loadApp(file, { routes });
    await assert.rejects(api.getReport("04270047", "7825", "fujin"), e => e.code === "CASE_ID_MISMATCH");
    await assert.rejects(api.getFollowupHistory("04270047", "7825", "fujin"), e => e.code === "CASE_ID_MISMATCH");
    await assert.rejects(api.getFollowupStatus("04270047", 9, "fujin"), e => e.code === "CASE_ID_MISMATCH");
  });

  test(`${tag}: /report without case_id is refused`, async () => {
    const { api } = loadApp(file, { routes: [[/\/report\//, () => ({ data: { engine: "fujin", verified_conclusion: "z".repeat(40) } })]] });
    await assert.rejects(api.getReport("04270047", "1", "fujin"), e => e.code === "CASE_ID_MISSING");
  });

  test(`${tag}: POST sends CSRF token from <meta name="csrf-token">`, async () => {
    const { api, calls, sandbox } = loadApp(file, { routes: [[() => true, () => ({ task_id: "t", case_id: "04270047" })]] });
    sandbox.document.querySelector = sel => (/csrf-token/.test(sel) ? { getAttribute: () => "tok123" } : null);
    await api.postFollowupOnce("04270047", "1", "fujin", "Q");
    const h = calls[0].headers;
    assert.strictEqual(h["X-CSRFToken"], "tok123");
    assert.strictEqual(h["X-CSRF-Token"], "tok123");
  });

  test(`${tag}: META marker requires engine and round-trips`, () => {
    const { api } = loadApp(file);
    assert.throws(() => api.appendReuseMarker("P", { type: "audit", inv: 1 }), /engine/);
    const q = api.appendReuseMarker("PROMPT", { type: "audit", engine: "volundr", inv: 7825, case: "04270047", product: "XDR_XSIAM" });
    assert.ok(/\[XSUP-AUDITOR-META\] .*engine=volundr/.test(q));
    const m = api.parseReuseMarker(q);
    same([m.type, m.engine, m.inv, m.case, m.product], ["audit", "volundr", "7825", "04270047", "XDR_XSIAM"]);
    assert.strictEqual(api.classifyCaseChatFollowup({ question: q }), "audit");
  });

  test(`${tag}: freshness — newer comment than latest completed TACO forces refresh`, () => {
    const { api } = loadApp(file);
    const inv = api.normalizeInvestigation({ id: 10, engine: "fujin", status: "completed", completed_at: "2026-11-01T00:00:00Z", followup_count: 2 });
    const report = { case_id: "04270047", verified_conclusion: "c".repeat(60) };
    const base = { investigations: [inv], baseline: inv, progress: { status: "completed" }, report };
    const stale = api.determineTacoFreshness({ ...base, evidenceTimestamp: Date.parse("2026-11-02T00:00:00Z") });
    assert.strictEqual(stale.action, "refresh");
    assert.strictEqual(stale.newerEvidence, true);
    const current = api.determineTacoFreshness({ ...base, evidenceTimestamp: Date.parse("2026-10-30T00:00:00Z") });
    assert.strictEqual(current.action, "reuse");
    assert.strictEqual(api.determineTacoFreshness({ ...base, report: {} , progress: { status: "failed" }, investigations: [{ ...inv, status: "failed", completedMs: null }], baseline: { ...inv, status: "failed", completedMs: null } }).action, "refresh");
    assert.strictEqual(api.determineTacoFreshness({ ...base, progress: { status: "running" } }).action, "wait");
    assert.strictEqual(api.determineTacoFreshness({ investigations: [], evidenceTimestamp: 1 }).action, "refresh");
  });

  test(`${tag}: Case Chat scan is engine-aware and skips cross-engine META`, async () => {
    const histories = {
      "fujin:7825": { case_id: "04270047", followups: [{ followup_id: 1, status: "completed", question: "XSUP RETROSPECTIVE AUDIT\n[XSUP-AUDITOR-META] type=audit engine=volundr inv=7825 case=04270047", answer: "A".repeat(50), created_at: "2026-11-05T00:00:00Z" }] },
      "volundr:7825": { case_id: "04270047", followups: [{ followup_id: 2, status: "completed", question: "XSUP RETROSPECTIVE AUDIT\n[XSUP-AUDITOR-META] type=audit engine=volundr inv=7825 case=04270047", answer: "B".repeat(50), created_at: "2026-11-04T00:00:00Z" }] }
    };
    const routes = [[/\/followup\?/, u => {
      const sp = new URL(u, ORIGIN).searchParams;
      return { data: histories[`${sp.get("engine")}:${sp.get("investigation_id")}`] || { case_id: "04270047", followups: [] } };
    }]];
    const { api } = loadApp(file, { routes });
    const invs = [
      api.normalizeInvestigation({ id: 7825, engine: "fujin", status: "completed", completed_at: "2026-11-05T00:00:00Z", followup_count: 1 }),
      api.normalizeInvestigation({ id: 7825, engine: "volundr", status: "completed", completed_at: "2026-11-03T00:00:00Z", followup_count: 1 }),
      api.normalizeInvestigation({ id: 7000, engine: "fujin", status: "completed", completed_at: "2026-10-01T00:00:00Z", followup_count: 0 })
    ];
    const found = await api.scanCaseChatHistory("04270047", invs, { types: ["audit"], accept: () => ({ ok: true }) });
    assert.ok(found.item, "found an audit");
    assert.strictEqual(found.item.id, 2, "fujin #7825 item with engine=volundr META is ignored");
    assert.strictEqual(found.investigation.engine, "volundr");
  });

  test(`${tag}: verified URL index canonicalizes and dedupes chunk_scoring URLs`, () => {
    const { api } = loadApp(file);
    const report = { call_history: [
      { metadata: { chunk_scoring: { chunks: [
        { url: "https://paloaltonetworks.lightning.force.com/lightning/r/Knowledge__kav/ka0Ui000000AbCdEFG/view?x=1", title: "KCS A", score: 0.9 },
        { url: "https://paloaltonetworks.lightning.force.com/lightning/r/Knowledge__kav/ka0Ui000000AbCdEFG", title: "KCS A dup", score: 0.7 },
        { url: "https://docs-cortex.paloaltonetworks.com/r/Cortex-XDR/Admin/Broker-VM/", title: "Docs", score: 0.8 },
        { url: "https://jira-dc.paloaltonetworks.com/browse/xsup-123?focused=1", title: "Jira", score: 0.5 },
        { url: "https://example.com/random", title: "nope", score: 1 }
      ] } } }
    ] };
    const idx = api.buildVerifiedUrlIndex(report);
    same(idx.map(x => x.kind), ["KCS", "Docs", "Jira"]);
    assert.strictEqual(idx[0].url, "https://paloaltonetworks.lightning.force.com/lightning/r/Knowledge__kav/ka0Ui000000AbCdEFG/view");
    assert.strictEqual(idx[0].hits, 2);
    assert.strictEqual(idx[2].url, "https://jira-dc.paloaltonetworks.com/browse/XSUP-123");
  });

  test(`${tag}: ticket input parser (XSUP, SFDC, pair, TSV)`, () => {
    const { api } = loadApp(file);
    const rows = api.parseTicketInput([
      "XSUP | SFDC | Resolution | RCA | Fix Type | Labels",
      "XSUP-1\t04270047\tFixed\tConfiguration Issue\tWorkaround\t-",
      "xsup-2",
      "04111111",
      "XSUP-3 / 04222222",
      "XSUP-1"
    ].join("\n"));
    same(rows.map(r => [r.key, r.caseNumber]), [["XSUP-1", "04270047"], ["XSUP-2", ""], ["SFDC-04111111", "04111111"], ["XSUP-3", "04222222"]]);
    same(rows[0].tsv, { resolution: "Fixed", rca: "Configuration Issue", fixType: "Workaround", labels: "" });
    assert.strictEqual(rows[1].tsv, null);
  });

  test(`${tag}: product detection prefers latestInvestigation.product`, () => {
    const { api } = loadApp(file);
    const d = api.detectProduct({ evidence: { records: [], structured_fields: [] }, investigation: { product: "XSOAR" } });
    assert.strictEqual(d.key, "XSOAR");
  });

  test(`${tag}: stored ZIP has valid signatures`, async () => {
    const { api } = loadApp(file);
    const blob = api.makeStoredZip([{ name: "a.html", content: "<p>a</p>" }, { name: "b.html", content: "b" }]);
    const buf = Buffer.from(await blob.arrayBuffer());
    assert.strictEqual(buf.readUInt32LE(0), 0x04034b50);
    assert.strictEqual(buf.readUInt32LE(buf.length - 22), 0x06054b50);
    assert.strictEqual(buf.readUInt16LE(buf.length - 12), 2);
  });

  test(`${tag}: concurrency config — All at once staggers POSTs`, () => {
    const { api } = loadApp(file);
    api.configureConcurrency("all");
    assert.ok(api.RUNTIME.postStaggerMs >= 1000);
    assert.strictEqual(api.RUNTIME.generationLimit, 2);
    assert.strictEqual(api.caseChatSharedGate().limit, 2);
    api.configureConcurrency("10");
    assert.strictEqual(api.RUNTIME.generationLimit, 2);
    api.configureConcurrency("2");
    assert.strictEqual(api.RUNTIME.generationLimit, 2);
  });
}

for (const file of FILES) {
  const tag = path.basename(file, ".js");
  const CASE = "04270047";
  // Submissions are accepted as tasks; `taskFor(n)` is the task payload of POST n.
  const chatApp = ({ postFor = n => ({ task_id: `t${n}`, case_id: CASE }), taskFor = () => ({}) }) => {
    let posts = 0;
    const app = loadApp(file, { routes: [
      [(u, i) => /\/followup\?/.test(u) && i.method === "POST", () => postFor(++posts)],
      [/\/investigation\/task\/t(\d+)/, u => taskFor(Number(u.match(/task\/t(\d+)/)[1]))],
      [/\/followup\/status\//, () => ({ data: { case_id: CASE, status: "completed", answer: "final answer" } })],
      [/\/followup\?/, () => ({ data: { case_id: CASE, followups: [] } })]
    ] });
    app.api.RUNTIME.postStaggerMs = 0;
    const warnings = [];
    app.sandbox.console = { ...console, warn: m => warnings.push(String(m)) };
    const ids = () => app.calls.filter(c => c.method === "POST").map(c => JSON.parse(c.body).investigation_id);
    const ask = engine => app.api.runCaseChatPrompt({ caseNumber: CASE, investigationId: "4713", engine, question: "Question?" });
    return { ...app, warnings, ids, ask };
  };
  const rejected = { success: false, error: "Service error (422)", detail: "investigation_id: wrong type" };

  test(`${tag}: task 422 retries once with the alternate investigation_id type`, async () => {
    for (const [engine, expected] of [["fujin", ["4713", 4713]], ["volundr", [4713, "4713"]]]) {
      const c = chatApp({ taskFor: n => (n === 1 ? rejected : { data: { followup_id: 77 } }) });
      const run = await c.ask(engine);
      assert.strictEqual(run.answer, "final answer");
      same(c.ids(), expected, engine);
      assert.strictEqual(c.warnings.length, 1);
      assert.ok(/question\.length=9/.test(c.warnings[0]) && c.warnings[0].includes(JSON.stringify(rejected)), c.warnings[0]);
    }
  });

  test(`${tag}: submission HTTP 422 also retries once with the alternate type`, async () => {
    const c = chatApp({ postFor: n => (n === 1 ? jsonResponse({ detail: "bad id" }, 422) : { followup_id: 78, case_id: CASE }) });
    assert.strictEqual((await c.ask("fujin")).followupId, 78);
    same(c.ids(), ["4713", 4713]);
    assert.ok(/bad id/.test(c.warnings[0]));
  });

  test(`${tag}: a second 422 fails with the backend detail; other rejections do not switch type`, async () => {
    const c = chatApp({ taskFor: () => ({ success: false, detail: [{ loc: ["body"], msg: "too long" }], error: "Service error (422)", status_code: 422 }) });
    await assert.rejects(c.ask("fujin"), /Case Chat task rejected: .*too long/);
    assert.strictEqual(c.ids().length, 2);
    const other = chatApp({ taskFor: () => ({ success: false, error: "Not permitted" }) });
    await assert.rejects(other.ask("fujin"), /Case Chat task rejected: Not permitted/);
    same(other.ids(), ["4713"]);
    const nested = chatApp({ taskFor: () => ({ data: { status: "failed", error_message: "Model refused" } }) });
    await assert.rejects(nested.api.waitForFollowupId(CASE, "4713", "fujin", "t1", "Q", new Set(), null, "L"), /Model refused/);
  });

  test(`${tag}: loading shows spinner and live step in dashboard, rail and detail`, () => {
    const { api } = loadApp(file);
    const job = api.createJob({ key: "XSUP-1", xsup: "XSUP-1", caseNumber: "", tsv: null });
    Object.assign(job, { status: "loading", activity: "Reading SFDC comments…" });
    api.UI.jobs.set(job.key, job); api.UI.order.push(job.key);
    for (const html of [api.renderDashboard(), api.renderRail(), api.detailHeadHtml(job)]) {
      assert.ok(/x2-spin[^>]*>⟳<\/span> Preflight…/.test(html), html);
      assert.strictEqual(html.split("Reading SFDC comments…").length - 1, 1, "live step shown once");
    }
    assert.ok(/x2-mini loading/.test(api.renderRail()));
    job.status = "ready";
    assert.ok(!/x2-spin|Reading SFDC/.test(api.statusPillHtml(job)));
    assert.ok(/@keyframes x2-spin/.test(api.shellCss()) && /@keyframes x2-stripe/.test(api.shellCss()));
  });

  test(`${tag}: embedded preview omits title and links and shows settled freshness`, () => {
    const { api } = loadApp(file);
    const job = api.createJob({ key: "XSUP-1", xsup: "XSUP-1", caseNumber: CASE, tsv: null });
    job.freshness = api.settledTacoFreshness({ freshness: { action: "wait", reason: "TACO #9 is still running." }, report: { verified_conclusion: "c".repeat(60) }, investigationId: "9" });
    const embedded = api.previewDocHtml(job, { embedded: true });
    assert.ok(!/<h1>|class="x2-links"/.test(embedded) && /class="x2-meta"/.test(embedded));
    assert.ok(/TACO #9 report was reused/.test(embedded) && !/still running/.test(embedded));
    assert.ok(/<h1>/.test(api.previewDocHtml(job)) && /class="x2-links"/.test(api.previewDocHtml(job)));
  });

  test(`${tag}: Cortex green gradient theme, no purple, single-row detail header`, () => {
    const { api } = loadApp(file);
    const css = api.shellCss();
    const [accent, gradient] = /auditor/.test(file)
      ? ["#0b6e44", "linear-gradient(135deg, #052e20 0%, #0b5d3b 52%, #159457 100%)"]
      : ["#0d6e5b", "linear-gradient(135deg, #042b26 0%, #0a574a 52%, #138a72 100%)"];
    same([api.APP.accent, api.APP.gradient], [accent, gradient]);
    for (const sel of [".x2-top{", ".x2-bubble{", ".x2-mini>i{"]) {
      const at = css.indexOf(sel);
      assert.ok(css.slice(at, css.indexOf("}", at)).includes(`background:${gradient}`), sel);
    }
    const exported = api.previewDocHtml(api.createJob({ key: "XSUP-1", xsup: "XSUP-1", caseNumber: CASE }));
    assert.ok(exported.includes(`a{color:${accent}}`) && !/\$\{APP|undefined/.test(exported.split("</style>")[0]));
    assert.ok(!/#4338ca|#6366f1|#eef2ff|#c7d2fe|#3730a3|#7c3aed|#f5f7ff|#faf5ff/i.test(read(file)));
    assert.ok(/\.x2-dhead\{display:flex;flex-wrap:nowrap;align-items:center;gap:6px/.test(css) && /@media \(max-width:959px\)/.test(css));
  });
}

test("current standalone releases have independent app versions and a shared adapter", () => {
  assert.ok(/const APP_VERSION = "2\.2\.4"/.test(read(FILES[0])));
  assert.ok(/const APP_VERSION = "2\.2\.5"/.test(read(FILES[1])));
  for (const f of FILES) assert.ok(/const ADAPTER_VERSION = "vnext-2\.2\.2"/.test(read(f)), f);
});

run();
