"use strict";
// App-specific tests for the Auditor v2 and KCS Generator v2 sections,
// including mocked end-to-end Case Chat generation.
//   node tests/test_v2_apps.js
const assert = require("assert");
const { loadApp, makeRunner, ORIGIN } = require("./v2_harness.js");

const { test, run } = makeRunner("v2 Auditor + KCS apps");
const same = (a, b, m) => assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), m);
const CASE = "04270047";

function baseJob(api, overrides = {}) {
  return {
    key: "XSUP-61234", xsup: "XSUP-61234", caseNumber: CASE, tsv: null,
    productKey: "XDR_XSIAM", productSource: "auto", productConfidence: "HIGH",
    investigationId: "7825", engine: "volundr",
    investigations: [api.normalizeInvestigation({ id: 7825, engine: "volundr", status: "completed", completed_at: "2026-11-05T00:00:00Z", followup_count: 3 })],
    report: { case_id: CASE, verified_conclusion: "Broker VM upgrade fails because the appliance disk is full; freeing space resolves it." },
    evidence: { records: [], jira_comments: [], sfdc_internal: [], sfdc_tac_public: [], sfdc_customer_public: [], structured_fields: [], counts: {}, latest_evidence_timestamp_ms: Date.parse("2026-11-01T00:00:00Z"), links: {} },
    enrichment: { escalation: { available: false, reason: "n/a" }, caseFiles: { available: true, count: 0, files: [] }, verifiedUrls: [] },
    links: { jira: "https://jira-dc.paloaltonetworks.com/browse/XSUP-61234", sfdc: "", tacopilot: "" },
    freshness: { reason: "current" },
    ...overrides
  };
}

// Simulated Case Chat server: POST returns followup_id immediately, status is completed.
function caseChatRoutes({ history = {}, answerFor }) {
  let nextId = 900;
  const posted = [];
  const answers = new Map();
  const routes = [
    [(u, i) => /\/followup\?/.test(u) && String(i.method).toUpperCase() === "POST", (u, i) => {
      const body = JSON.parse(i.body);
      const id = ++nextId;
      posted.push({ url: u, body, id });
      answers.set(id, answerFor(body.question, posted.length));
      return { success: true, followup_id: id, case_id: CASE };
    }],
    [/\/followup\/status\/(\d+)/, u => {
      const id = Number(u.match(/\/status\/(\d+)/)[1]);
      return { data: { case_id: CASE, status: "completed", answer: answers.get(id) || "" } };
    }],
    [/\/followup\?/, u => {
      const sp = new URL(u, ORIGIN).searchParams;
      return { data: history[`${sp.get("engine")}:${sp.get("investigation_id")}`] || { case_id: CASE, followups: [] } };
    }]
  ];
  return { routes, posted };
}

const GOOD_AUDIT = `**Target Ticket:** XSUP-61234

**Product Family:** XDR/XSIAM

**Retrospective Eligibility:** TECHNICAL ASSESSMENT

## Case Summary

**Reported Issue:** Broker VM upgrade fails at 40% and rolls back.

**Technical Conclusion:** The upgrade failed because the Broker VM data disk was full. Freeing space allowed the upgrade to complete.

**Immediate Operational Guidance:** Check Broker VM disk usage before upgrading.

**Important Technical Caveat:** None identified

**Technical Conclusion Evidence:** SUPPORTED — Engineering confirmed disk exhaustion.

**Engineering Confirmation:** YES — Engineering comment confirms disk full.

**Key Evidence:**
- Engineering comment confirming the disk was full.

## XSUP Retrospective Review

**TAC Work Before XSUP:** Collected logs.

**XSUP Escalation Assessment:** PARTIAL — disk usage was visible in the UI.

**Could XSUP Have Been Avoided:** PARTIAL — disk usage check existed.

**Engineering Contribution:** Confirmed the failure mode.

**Backend / Tool Access Assessment:** SUPPORT TOOL AVAILABLE — Broker VM UI shows disk usage.

**Support-Accessible Alternative:** Broker VM UI disk usage view.

**TAC Learning:** Check disk usage on failed Broker VM upgrades.

**TAC Action Item:** Add disk check to the upgrade triage checklist.

## Support-Owned Field Decisions

**Reviewed Fields:** Resolution

**Resolution Change Needed:** ASSESSED
**Resolution Current Value:** NOT_EXPOSED
**Resolution Recommended Value:** Environment/Config issue
**Resolution Why:** The failure was caused by the customer appliance running out of disk space.
**Resolution Supporting Evidence:** Engineering comment.

## Knowledge Routing Signal

**Knowledge Worthiness:** YES — recurring, non-obvious upgrade failure.

**Recommended Action:** CREATE KCS

**Closest Existing KCS/Doc Link:** None identified

**1-Line Reusable Gap:** No article explains Broker VM upgrade rollback caused by a full data disk.

## Reviewer Summary

**Support Action Summary:** Set Resolution to Environment/Config issue.`;

const KCS_ARTICLE = `# Broker VM upgrade fails and rolls back at 40%

## Issue
The Broker VM upgrade stops at 40% and rolls back [R1].

## Environment
- Cortex XDR / XSIAM Broker VM

## Cause
The Broker VM data disk has insufficient free space for the upgrade [R1].

## Resolution
1. Open the Broker VM page and check disk usage [R2].
2. Free disk space and rerun the upgrade.
3. Verify the Broker VM reports the new version.

## Source References
- [R1] Broker VM upgrade troubleshooting — https://docs-cortex.paloaltonetworks.com/r/Cortex-XDR/Broker-VM-Upgrade — Documentation
- [R2] Broker VM disk usage — https://paloaltonetworks.lightning.force.com/lightning/r/Knowledge__kav/ka0Ui000000AbCdEFG/view — KCS

## Internal Notes (TAC only)
- Originating escalation: XSUP-61234 (Engineering confirmed disk exhaustion) [R1].`;

// ============================== Auditor ======================================
test("Auditor: prompt is slim, product-scoped, Technical Assessment by default, no Defer", () => {
  const { api } = loadApp("src/xsup-auditor-v2.js");
  const p = api.buildAuditPrompt(baseJob(api));
  assert.ok(p.startsWith("XSUP RETROSPECTIVE AUDIT — SUPPORT-OWNED FIELD REVIEW"));
  assert.ok(/TECHNICAL ASSESSMENT MODE/.test(p) && !/SAVED-FIELD COMPARISON MODE/.test(p));
  assert.ok(/Never recommend Defer or Deferred/.test(p));
  assert.ok(!/Allowed Resolution values[^\n]*\bDeferred\b/.test(p), "Defer/Deferred removed from allowed list");
  assert.ok(/## Knowledge Routing Signal/.test(p) && /\*\*1-Line Reusable Gap:\*\*/.test(p));
  assert.ok(/\*\*Backend \/ Tool Access Assessment:\*\*/.test(p));
  assert.ok(!/VERIFIED URL INDEX/.test(p), "omitted when there are no URLs");
  const fields = (p.split("Return EXACTLY this structure")[1].match(/^\*\*[^*\n]+:\*\*/gm) || []).length;
  assert.ok(fields >= 20 && fields <= 34, `output template has ${fields} fields (target ~25-32 incl. v2.1 knowledge signals)`);
});

test("Auditor v2.1: prompt embeds Jira Resolution descriptions, RCA boundaries, reference sources, consistency rules", () => {
  const { api } = loadApp("src/xsup-auditor-v2.js");
  const p = api.buildAuditPrompt(baseJob(api, { productKey: "CORTEX_CLOUD" }));
  assert.ok(/Official Jira Resolution meanings/.test(p));
  assert.ok(/Functions as designed: reproducible behavior that agrees with the SRS/.test(p));
  assert.ok(/Works as Implemented: the behavior described is as implemented/.test(p));
  assert.ok(/Known Error: documented root cause and a workaround/.test(p));
  for (const v of api.AUDIT_FIELD_ALLOWED_VALUES.RCA) assert.ok(p.includes(`- ${v}:`), `RCA definition for ${v}`);
  assert.ok(/Configuration Issue: missing, incomplete or mismatched/.test(p) && /User Error: incorrect manual user\/admin action/.test(p));
  assert.ok(/multi-select: primary first/.test(p));
  assert.ok(/Do not repeat Why sentences across fields/.test(p) && /\*\*Resolution Why:\*\* [^\n]*disposition\/outcome/.test(p) && /\*\*RCA Why:\*\* [^\n]*root cause/.test(p));
  assert.ok(/## All Available Reference Sources/.test(p));
  assert.ok(/\[Covers issue \(missed before XSUP\) \/ Partial coverage \/ Supporting precedent\]/.test(p));
  for (const c of ["Public Docs", "Salesforce KCS", "Confluence/Runbook", "Slack", "Prior Jira", "Prior Case"]) assert.ok(p.includes(c), c);
  assert.ok(/Never invent URLs or wrap them in backticks/.test(p));
  assert.ok(/\*\*Prior Knowledge Found \/ Used Before XSUP:\*\* \[YES \/ NO \/ UNCLEAR\]/.test(p));
  assert.ok(/\*\*Knowledge Availability \/ Channel Gap:\*\* \[EXISTS PUBLICLY \(ADMIN\/TECH GUIDE\)/.test(p));
  assert.ok(/\*\*Knowledge Source Coverage:\*\* \[CHECKED \/ NOT AVAILABLE for each: Public Docs;/.test(p));
  assert.ok(/If Engineering-only access was decisive, do not choose SUPPORT TOOL AVAILABLE/.test(p));
  assert.ok(/<github-org>/.test(p) && /In EVERY section use placeholders/.test(p));
  assert.ok(/Works as Implemented, Non Issue/.test(p), "Cortex Cloud policy lists Works as Implemented");
  assert.ok(!/Moved to RFE \(Request for Enhancement\)/.test(p), "exact Jira RCA value");
  assert.ok(!/Fujin|Volundr/.test(p), "prompt uses the raw internal engine id only");
  assert.ok(!/XSUA/.test(p), "XSUP scope only");
});

test("Auditor v2.1: RCA multi-select, Moved to RFE, blocked Resolution values", () => {
  const { api } = loadApp("src/xsup-auditor-v2.js");
  const v = (name, recommended) => api.validateAuditRecommendedFieldValues([{ name, change: "ASSESSED", recommended }]);
  same(api.AUDIT_FIELD_ALLOWED_VALUES.RCA.length, 11);
  same(v("RCA", "Configuration Issue, User Error"), []);
  assert.strictEqual(api.matchAllowedValue("RCA", "configuration issue; user error"), "Configuration Issue, User Error");
  same(v("RCA", "Moved to RFE"), []);
  assert.ok(v("RCA", "Moved to RFE (Request for Enhancement)").length, "legacy label rejected");
  assert.ok(v("RCA", "Configuration Issue, User Error, Customer ask").some(e => /3 values/.test(e)), "max 2");
  assert.ok(v("RCA", "Configuration Issue, Banana").some(e => /"Banana" is not an allowed RCA value/.test(e)));
  assert.ok(v("RCA", "User Error, User Error").length, "duplicates rejected");
  assert.ok(v("Resolution", "Fixed, Workaround").length, "Resolution stays single-valued");
  for (const ok of ["Approved", "Completed", "Answered", "Works as Implemented"]) same(v("Resolution", ok), [], ok);
  for (const blocked of ["Deferred (DO NOT USE)", "Unresolved", "(unresolved)", "Pending", "Not Resolved", "Needs More Info", "Reopen", "Ready", "Watch", "Old Backlog", "DELETED", "Ready to Launch", "Defer", "Deferred"]) {
    assert.ok(v("Resolution", blocked).some(e => /DO NOT USE/.test(e)), `${blocked} blocked`);
  }
  const p = api.buildAuditPrompt(baseJob(api, { productKey: "CORTEX_CLOUD" }));
  const allowedLine = p.split("\n").find(l => l.startsWith("Allowed Resolution values"));
  assert.ok(/Approved/.test(allowedLine) && !/Unresolved|Deferred \(DO NOT USE\)/.test(allowedLine));
  const cc = GOOD_AUDIT.replace("**Product Family:** XDR/XSIAM", "**Product Family:** Cortex Cloud")
    .replace("**Resolution Supporting Evidence:** Engineering comment.", "**Resolution Supporting Evidence:** Engineering comment.\n\n**RCA Change Needed:** ASSESSED\n**RCA Current Value:** NOT_EXPOSED\n**RCA Recommended Value:** Configuration Issue, User Error\n**RCA Why:** Egress was not approved and the admin deleted the active app.\n**RCA Supporting Evidence:** Jira comment.");
  const parsed = api.parseAuditAnswer(cc, "CORTEX_CLOUD");
  assert.strictEqual(parsed.fields[1].recommended, "Configuration Issue, User Error");
  same(api.validateAuditParsed(parsed, baseJob(api, { productKey: "CORTEX_CLOUD" })), []);
});

test("Auditor v2.1: HTML export — context-aware pills, no duplicate eligibility, clickable URLs, visible sources, no engine names", () => {
  const { api } = loadApp("src/xsup-auditor-v2.js");
  const answer = GOOD_AUDIT
    .replace("**Engineering Contribution:**", "**Prior Knowledge Found / Used Before XSUP:** YES — TAC linked the Broker VM upgrade guide.\n\n**Engineering Contribution:**")
    .replace("**Could XSUP Have Been Avoided:** PARTIAL — disk usage check existed.", "**Could XSUP Have Been Avoided:** YES — disk usage check existed in `https://docs-cortex.paloaltonetworks.com/r/Broker-VM`.")
    .replace("## Reviewer Summary", `**Knowledge Availability / Channel Gap:** EXISTS PUBLICLY (ADMIN/TECH GUIDE) — the admin guide documents disk requirements.

**Knowledge Source Coverage:** Public Docs: CHECKED; Salesforce KCS: CHECKED; Confluence/Runbooks: NOT AVAILABLE; Slack: CHECKED; Prior Jira/SFDC Cases: CHECKED

## All Available Reference Sources

- [Public Docs] [Broker VM upgrade](https://docs-cortex.paloaltonetworks.com/r/Broker-VM) — Covers issue (missed before XSUP) — documents the free-space requirement
- [Slack] [#xdr-broker thread](\`https://panw.slack.com/archives/C1/p2\`) — Supporting precedent — same rollback seen before
- [Prior Jira] https://jira-dc.paloaltonetworks.com/browse/XSUP-555 — Partial coverage — earlier disk issue

## Reviewer Summary`);
  const job = baseJob(api);
  job.result = { answer, parsed: api.parseAuditAnswer(answer, "XDR_XSIAM"), followupId: 901, investigationId: "7825", engine: "volundr", reused: false, warnings: [], completedAt: Date.now() };
  const html = api.auditExportHtml(job);
  const pillFor = label => (html.match(new RegExp(`<th[^>]*>${label}</th><td><span class="x2-pill ([a-z]*)">([^<]*)</span>`, "i")) || []).slice(1);
  same(pillFor("Engineering confirmation"), ["good", "YES"], "Engineering Confirmation YES is green");
  same(pillFor("Conclusion evidence"), ["good", "SUPPORTED"]);
  same(pillFor("Prior knowledge found / used before XSUP"), ["good", "YES"]);
  same(pillFor("Knowledge worthiness"), ["info", "YES"], "routing YES is blue");
  same(pillFor("Could XSUP have been avoided"), ["bad", "YES"], "gap YES is red");
  assert.strictEqual(api.decisionTone("AVOIDABLE", "negative"), "bad");
  assert.strictEqual(api.decisionTone("YES", "negative"), "bad");
  assert.strictEqual(api.decisionTone("INCORRECT", "negative"), "bad");
  assert.strictEqual(api.decisionTone("YES", "positive"), "good");
  assert.strictEqual(api.decisionTone("YES", "action"), "info");
  // Eligibility pill appears once.
  const header = html.split("<h2>")[0];
  assert.strictEqual((header.match(/>TECHNICAL ASSESSMENT</g) || []).length, 1);
  assert.ok(!/>Technical assessment</.test(header), "no duplicate Technical assessment pill");
  // Engine names stay out of everything except the collapsed Provenance section.
  assert.ok(!/Fujin|Volundr/i.test(header), "export header has no engine codename");
  assert.ok(!/TACO #7825 · /.test(header));
  const provenance = html.slice(html.indexOf("<summary>Provenance</summary>"));
  assert.ok(/engine volundr/.test(provenance), "engine kept in Provenance for debugging");
  // Backtick-wrapped URL is clickable, never inside <code>.
  assert.ok(/<a href="https:\/\/docs-cortex\.paloaltonetworks\.com\/r\/Broker-VM"/.test(html));
  assert.ok(!/<code>https?:/.test(html), "no URL rendered as inline code");
  // Visible reference-sources table (outside <details>).
  const refIdx = html.indexOf("<h2>All Available Reference Sources</h2>");
  assert.ok(refIdx > 0);
  const before = html.slice(0, refIdx);
  assert.strictEqual((before.match(/<details/g) || []).length, (before.match(/<\/details>/g) || []).length, "table is not inside <details>");
  const table = html.slice(refIdx, html.indexOf("</table>", refIdx));
  assert.ok(/class="x2-ref-sources"/.test(table));
  assert.ok(/Public Docs/.test(table) && /Slack/.test(table) && /Prior Jira/.test(table));
  assert.ok(/<a href="https:\/\/panw\.slack\.com\/archives\/C1\/p2"/.test(table), "backticked source URL still linked");
  assert.ok(/Covers issue \(missed before XSUP\)/.test(table) && /documents the free-space requirement/.test(table));
  assert.ok(/Knowledge availability \/ channel gap/.test(html) && /Knowledge source coverage/.test(html));
});

test("Auditor v2.1: TSV verdict INCORRECT and Change YES are red; Review Paste dedupes Why and strips URL backticks", () => {
  const { api } = loadApp("src/xsup-auditor-v2.js");
  const shared = "The admin deleted the active integration instance.";
  const answer = GOOD_AUDIT
    .replace("**Product Family:** XDR/XSIAM", "**Product Family:** Cortex Cloud")
    .replace("**Retrospective Eligibility:** TECHNICAL ASSESSMENT", "**Retrospective Eligibility:** IN SCOPE")
    .replace(/\*\*Resolution Change Needed:\*\* ASSESSED\n\*\*Resolution Current Value:\*\* NOT_EXPOSED/, "**Resolution Change Needed:** YES\n**Resolution Current Value:** Not a Bug\n**Resolution Verdict:** INCORRECT")
    .replace("**Resolution Why:** The failure was caused by the customer appliance running out of disk space.", `**Resolution Why:** ${shared} See \`https://docs-cortex.paloaltonetworks.com/r/Y\`.`)
    .replace("**Resolution Supporting Evidence:** Engineering comment.", `**Resolution Supporting Evidence:** Engineering comment.\n\n**RCA Change Needed:** NO\n**RCA Current Value:** User Error\n**RCA Verdict:** CORRECT\n**RCA Recommended Value:** User Error\n**RCA Why:** ${shared} No product defect was involved.\n**RCA Supporting Evidence:** Jira.`);
  const job = baseJob(api, { productKey: "CORTEX_CLOUD", tsv: { resolution: "Not a Bug", rca: "User Error", fixType: "", labels: "" } });
  job.result = { answer, parsed: api.parseAuditAnswer(answer, "CORTEX_CLOUD"), followupId: 1, investigationId: "7825", engine: "fujin", reused: false, warnings: [], completedAt: Date.now() };
  const html = api.auditExportHtml(job);
  assert.ok(/<span class="x2-pill bad">Change: YES<\/span>/.test(html));
  assert.ok(/<span class="x2-pill bad">Verdict: INCORRECT<\/span>/.test(html));
  assert.ok(/<span class="x2-pill good">Change: NO<\/span>/.test(html));
  assert.ok(/>Saved-field comparison</.test(html));
  const paste = api.buildReviewPaste(job);
  assert.strictEqual(paste.split(shared).length - 1, 1, "overlapping Why sentence pasted once");
  assert.ok(/No product defect was involved/.test(paste));
  assert.ok(!/`/.test(paste), "no raw backticks around URLs");
  assert.ok(/https:\/\/docs-cortex\.paloaltonetworks\.com\/r\/Y/.test(paste));
});

test("Auditor: encoded TAC action URL placeholder is normalized for Review Paste", () => {
  const { api } = loadApp("src/xsup-auditor-v2.js");
  const job = baseJob(api);
  const parsed = api.parseAuditAnswer(GOOD_AUDIT, "XDR_XSIAM");
  parsed.tacAction = "Check `.../settings/installations/&lt;ID&gt;` before re-onboarding.";
  job.result = { parsed };
  const paste = api.buildReviewPaste(job);
  assert.ok(paste.includes(".../settings/installations/<ID>"), paste);
  assert.ok(!paste.includes("&lt;ID&gt;"), paste);
  assert.ok(!paste.includes("`.../settings/installations/"), paste);
});

test("Auditor: TSV mode adds mismatch instructions only when values were pasted", () => {
  const { api } = loadApp("src/xsup-auditor-v2.js");
  const p = api.buildAuditPrompt(baseJob(api, { tsv: { resolution: "Functions as designed", rca: "", fixType: "", labels: "" } }));
  assert.ok(/SAVED-FIELD COMPARISON MODE/.test(p));
  assert.ok(/Saved value: Functions as designed/.test(p));
  assert.ok(/\*\*Resolution Verdict:\*\*/.test(p));
});

test("Auditor: parse + validate good answer; Deferred is rejected", () => {
  const { api } = loadApp("src/xsup-auditor-v2.js");
  const job = baseJob(api);
  const parsed = api.parseAuditAnswer(GOOD_AUDIT, "XDR_XSIAM");
  same(api.validateAuditParsed(parsed, job), []);
  assert.strictEqual(parsed.fields[0].recommended, "Environment/Config issue");
  assert.strictEqual(parsed.recommendedAction, "CREATE KCS");
  const bad = api.parseAuditAnswer(GOOD_AUDIT.replace("**Resolution Recommended Value:** Environment/Config issue", "**Resolution Recommended Value:** Deferred"), "XDR_XSIAM");
  assert.ok(api.validateAuditParsed(bad, job).some(e => /DO NOT USE/.test(e)));
});

test("Auditor: Review Paste is Jira-ready and free of NOT_EXPOSED filler", () => {
  const { api } = loadApp("src/xsup-auditor-v2.js");
  const job = baseJob(api);
  job.result = { parsed: api.parseAuditAnswer(GOOD_AUDIT, "XDR_XSIAM") };
  const paste = api.buildReviewPaste(job);
  assert.ok(paste.startsWith("***XSUP APAC Retrospective Review — XSUP-61234 | XDR/XSIAM***"));
  assert.ok(/\*\*\*Candidate Technical Value \(verify saved Jira fields\):\*\*\* Environment\/Config issue/.test(paste), paste);
  assert.ok(/verify/i.test(paste) && /saved Jira/i.test(paste), "unverified fields carry a warning");
  assert.ok(/Knowledge: CREATE KCS\./.test(paste));
  assert.ok(!/NOT_EXPOSED/.test(paste));
});

test("Auditor: end-to-end generate writes META with engine=, then Auto reuses it", async () => {
  const chat = caseChatRoutes({ answerFor: () => GOOD_AUDIT });
  const { api } = loadApp("src/xsup-auditor-v2.js", { routes: chat.routes });
  api.configureConcurrency("2");
  api.RUNTIME.postStaggerMs = 0;
  const job = baseJob(api);
  await api.APP.generate(job, { allowReuse: true, forceFresh: false, progress: () => {} });
  assert.strictEqual(chat.posted.length, 1);
  const post = chat.posted[0];
  assert.strictEqual(new URL(post.url, ORIGIN).searchParams.get("engine"), "volundr");
  assert.strictEqual(post.body.engine, "volundr");
  const meta = api.parseReuseMarker(post.body.question);
  same([meta.type, meta.engine, meta.inv, meta.case, meta.product], ["audit", "volundr", "7825", CASE, "XDR_XSIAM"]);
  assert.strictEqual(job.result.reused, false);
  assert.strictEqual(job.result.parsed.recommendedAction, "CREATE KCS");
  const html = api.auditExportHtml(job);
  assert.ok(/<!doctype html>/i.test(html) && /Copy Review Paste/.test(html) && /Knowledge Routing Signal/.test(html));

  // Second run: history now contains the audit on volundr #7825 -> reused, no POST.
  const history = { "volundr:7825": { case_id: CASE, followups: [{ followup_id: post.id, status: "completed", question: post.body.question, answer: GOOD_AUDIT, completed_at: "2026-11-06T00:00:00Z" }] } };
  const chat2 = caseChatRoutes({ history, answerFor: () => { throw new Error("should not post"); } });
  const second = loadApp("src/xsup-auditor-v2.js", { routes: chat2.routes });
  const job2 = baseJob(second.api);
  await second.api.APP.generate(job2, { allowReuse: true, forceFresh: false, progress: () => {} });
  assert.strictEqual(chat2.posted.length, 0);
  assert.strictEqual(job2.result.reused, true);
  assert.strictEqual(job2.result.engine, "volundr");
});

test("Auditor: reuse rejected when a newer comment exists or product differs", () => {
  const { api } = loadApp("src/xsup-auditor-v2.js");
  const job = baseJob(api);
  const inv = job.investigations[0];
  const meta = api.buildAuditMeta(job);
  assert.ok(api.auditReuseCheck(job, meta, inv).ok);
  assert.ok(api.auditReuseCheck(job, { ...meta, v: "2.2.3" }, inv).ok, "prior UI-only Audit remains reusable");
  assert.ok(!api.auditReuseCheck(job, { ...meta, evts: "1" }, inv).ok, "newer original evidence");
  assert.ok(!api.auditReuseCheck(job, { ...meta, product: "XSOAR" }, inv).ok, "product mismatch");
  assert.ok(!api.auditReuseCheck(job, { ...meta, schema: "audit-v2-1" }, inv).ok, "old schema is not reusable");
  assert.ok(!api.auditReuseCheck(job, { ...meta, v: "2.2.2" }, inv).ok, "old generation version is not reusable");
  assert.ok(!api.auditReuseCheck(job, { ...meta, taco: "fake" }, inv).ok, "TACO hash mismatch even with current timestamp");
  assert.ok(!api.auditReuseCheck(job, { ...meta, fp: "fake" }, inv).ok, "evidence fingerprint mismatch");
});

// ================================ KCS ========================================
test("KCS: JSON review array parsed (with trailing-comma repair)", () => {
  const { api } = loadApp("src/kcs-generator-v2.js");
  const header = 'QUALITY_VERDICT: PASS_WITH_REVIEW\nREVIEW_ITEMS:\n```json\n[\n {"kind":"validate","target":"rolls back","issue":"Version scope not cited","action":"Cite release notes","refs":["R1"]},\n {"kind":"BLOCKER","target":"","issue":"Customer name present","action":"Remove"},\n]\n```\n';
  const r = api.parseKcsReviewItems(header);
  assert.strictEqual(r.format, "json");
  same(r.items.map(i => [i.kind, i.refs]), [["VALIDATE", ["R1"]], ["BLOCKER", []]]);
});

test("KCS: legacy pipe-format review items fall back", () => {
  const { api } = loadApp("src/kcs-generator-v2.js");
  const header = "QUALITY_VERDICT: PASS_WITH_REVIEW\nREVIEW_ITEM: SME | data disk | Internal detail | Generalize | R2\n- [SOURCE] [R3] | Undefined source | Define it";
  const r = api.parseKcsReviewItems(header);
  assert.strictEqual(r.format, "legacy");
  same(r.items.map(i => i.kind), ["SME_REVIEW", "SOURCE"]);
  assert.strictEqual(api.parseKcsReviewItems("QUALITY_VERDICT: PASS").format, "none");
});

test("KCS: quality response splits header / JSON / final artifact", () => {
  const { api } = loadApp("src/kcs-generator-v2.js");
  const raw = `QUALITY_VERDICT: PASS\nKCS_DECISION: CREATE\nKCS_TYPE: TROUBLESHOOTING\nEXISTING_KCS: None\nCONTENT_MATCH: NONE\nMERGEABILITY: NOT_APPLICABLE\nDECISION_REASON: New gap.\nREVIEW_ITEMS:\n\`\`\`json\n[]\n\`\`\`\n--- FINAL ARTIFACT ---\n${KCS_ARTICLE}\n\n[XSUP-AUDITOR-META] type=kcs engine=volundr`;
  const q = api.parseKcsQualityResponse(raw);
  same([q.verdict, q.decision, q.type, q.existing, q.format], ["PASS", "CREATE", "TROUBLESHOOTING", "", "json"]);
  assert.ok(q.artifact.startsWith("# Broker VM upgrade fails"));
  assert.ok(!/XSUP-AUDITOR-META/.test(q.artifact));
});

test("KCS: deterministic checks flag undefined refs, case number, missing sections", () => {
  const { api } = loadApp("src/kcs-generator-v2.js");
  same(api.kcsDeterministicChecks(KCS_ARTICLE, { caseNumber: CASE }).errors, []);
  const broken = KCS_ARTICLE.replace("## Cause", "## Root").replace("[R2].", `[R9]. Case ${CASE}.`);
  const c = api.kcsDeterministicChecks(broken, { caseNumber: CASE });
  assert.ok(c.errors.some(e => /Cause/.test(e)));
  assert.ok(c.errors.some(e => /R9/.test(e)));
  assert.ok(!c.errors.some(e => new RegExp(CASE).test(e)), "case number in TAC-only notes does not make public body unsafe");
  const publicLeak = KCS_ARTICLE.replace("The Broker VM upgrade stops at 40%", `Case ${CASE}: the Broker VM upgrade stops at 40%`);
  assert.ok(api.kcsDeterministicChecks(publicLeak, { caseNumber: CASE }).errors.some(e => /originating SFDC case number/.test(e)), "public case leak is blocked");
  const items = api.deriveDeterministicReviewItems(broken, { caseNumber: CASE }, c);
  assert.ok(items.some(i => i.kind === "BLOCKER") && items.some(i => i.kind === "SOURCE"));
});

test("KCS: clean copy strips [R#], Internal Notes, Source References; keeps public links", () => {
  const { api } = loadApp("src/kcs-generator-v2.js");
  const clean = api.cleanKcsCopy(KCS_ARTICLE);
  assert.ok(!/\[R\d+\]/.test(clean));
  assert.ok(!/Internal Notes|XSUP-61234|Source References/.test(clean));
  assert.ok(/## Related Links/.test(clean) && /docs-cortex\.paloaltonetworks\.com/.test(clean), clean);
  assert.ok(!/Knowledge__kav|lightning\.force\.com/.test(clean), "private Salesforce Knowledge link must stay TAC-only");
});

test("KCS: Audit intake reads v2 and v1 field names", () => {
  const { api } = loadApp("src/kcs-generator-v2.js");
  const v2 = api.extractAuditDecision(GOOD_AUDIT);
  same([v2.action, api.validateAuditDecision(v2).length], ["CREATE KCS", 0]);
  const v1 = api.extractAuditDecision("**Technical Finding:** Disk full.\n**Primary Knowledge Action:** UPDATE EXISTING KCS — article covers it");
  assert.strictEqual(v1.action, "UPDATE EXISTING KCS");
  assert.ok(api.validateAuditDecision(api.extractAuditDecision("**Reported Issue:** x")).length > 0);
});

test("KCS: draft prompt has mergeability gate; no-audit fallback; no Escalation Assistant", () => {
  const { api } = loadApp("src/kcs-generator-v2.js");
  const p = api.buildKcsDraftPrompt(baseJob(api), null);
  assert.ok(p.startsWith("KCS GENERATOR — DRAFT GENERATION"));
  assert.ok(/MERGEABILITY GATE/.test(p) && /--- FINAL ARTIFACT ---/.test(p));
  assert.ok(/No validated Audit decision exists/.test(p));
  assert.ok(!/ESCALATION ASSISTANT DIGEST/.test(p));
  assert.ok(!/VERIFIED URL INDEX|CASE FILE AI SUMMARIES/.test(p));
  const q = api.buildKcsQualityPrompt(baseJob(api), { decision: "CREATE", artifact: KCS_ARTICLE }, null);
  assert.ok(/```json/.test(q) && q.indexOf("```json") < q.indexOf("--- FINAL ARTIFACT ---"), "JSON review array precedes the delimiter");
});

test("KCS: end-to-end — finds Audit on another engine, two passes, META engine=, export", async () => {
  const history = { "fujin:7700": { case_id: CASE, followups: [] } };
  const answers = [
    `KCS_DECISION: CREATE\nKCS_TYPE: TROUBLESHOOTING\nEXISTING_KCS: None\nCONTENT_MATCH: NONE\nMERGEABILITY: NOT_APPLICABLE\nDECISION_REASON: New reusable gap.\n--- FINAL ARTIFACT ---\n${KCS_ARTICLE}`,
    `QUALITY_VERDICT: PASS_WITH_REVIEW\nKCS_DECISION: CREATE\nKCS_TYPE: TROUBLESHOOTING\nEXISTING_KCS: None\nCONTENT_MATCH: NONE\nMERGEABILITY: NOT_APPLICABLE\nDECISION_REASON: New reusable gap.\nREVIEW_ITEMS:\n\`\`\`json\n[{"kind":"VALIDATE","target":"insufficient free space","issue":"Exact free-space requirement not stated","action":"Confirm the minimum free space","refs":["R1"]}]\n\`\`\`\n--- FINAL ARTIFACT ---\n${KCS_ARTICLE}`
  ];
  const chat = caseChatRoutes({ history, answerFor: (_q, n) => answers[n - 1] });
  const { api } = loadApp("src/kcs-generator-v2.js", { routes: chat.routes });
  api.RUNTIME.postStaggerMs = 0;
  const job = baseJob(api, {
    investigations: [
      api.normalizeInvestigation({ id: 7825, engine: "volundr", status: "completed", completed_at: "2026-11-05T00:00:00Z", followup_count: 0 }),
      api.normalizeInvestigation({ id: 7700, engine: "fujin", status: "completed", completed_at: "2026-11-02T12:00:00Z", followup_count: 1 })
    ]
  });
  // Construct a compatible historical Audit marker using exactly the current
  // TACO and original evidence from this KCS job. No timestamp-only shortcuts.
  const auditor = loadApp("src/xsup-auditor-v2.js").api;
  const current = auditor.buildAuditMeta({ ...job, engine: "fujin", investigationId: "7700", xsup: job.xsup });
  const auditQ = `XSUP RETROSPECTIVE AUDIT — SUPPORT-OWNED FIELD REVIEW\n...\n${api.appendReuseMarker("", current).trim()}`;
  history["fujin:7700"].followups.push({ followup_id: 50, status: "completed", question: auditQ, answer: GOOD_AUDIT, completed_at: "2026-11-03T00:00:00Z" });
  await api.APP.generate(job, { allowReuse: true, forceFresh: false, progress: () => {} });
  assert.strictEqual(chat.posted.length, 2, "draft + quality (no repair needed)");
  for (const p of chat.posted) {
    assert.strictEqual(p.body.engine, "volundr");
    assert.strictEqual(new URL(p.url, ORIGIN).searchParams.get("engine"), "volundr");
    assert.strictEqual(api.parseReuseMarker(p.body.question).engine, "volundr");
  }
  same(chat.posted.map(p => api.parseReuseMarker(p.body.question).type), ["kcs_draft", "kcs"]);
  assert.ok(/AUDIT DECISION \(validated Audit, Case Chat #50 on TACO #7700\)/.test(chat.posted[0].body.question));
  const r = job.result;
  same([r.decision.decision, r.audit.followupId, r.audit.engine, r.reviewFormat, r.checks.errors.length], ["CREATE", 50, "fujin", "json", 0]);
  assert.ok(r.items.some(i => i.kind === "VALIDATE"));
  const html = api.kcsExportHtml(job);
  assert.ok(/Copy Clean KCS/.test(html) && /Internal Notes \(TAC only\)/.test(html) && /id="x2-src-R1"/.test(html) && /href="#x2-src-R1"/.test(html));
  assert.ok(/Audit decision used/.test(html));
  assert.ok(/Exact free-space requirement not stated/.test(html), "review item rendered (list fallback without DOMParser)");
});

test("KCS: end-to-end fallback without any Audit, NO_KCS draft stops after pass 1", async () => {
  const chat = caseChatRoutes({ answerFor: () => "KCS_DECISION: NO_KCS\nKCS_TYPE: TROUBLESHOOTING\nEXISTING_KCS: None\nCONTENT_MATCH: HIGH\nMERGEABILITY: NOT_APPLICABLE\nDECISION_REASON: Existing documentation already covers this.\n--- FINAL ARTIFACT ---\n" });
  const { api } = loadApp("src/kcs-generator-v2.js", { routes: chat.routes });
  api.RUNTIME.postStaggerMs = 0;
  const job = baseJob(api);
  await api.APP.generate(job, { allowReuse: true, forceFresh: false, progress: () => {} });
  assert.strictEqual(chat.posted.length, 1);
  assert.ok(/No validated Audit decision exists/.test(chat.posted[0].body.question));
  same([job.result.decision.decision, job.result.artifact, job.result.audit], ["NO_KCS", "", null]);
  assert.ok(/No KCS recommended/.test(api.APP.copyText(job)));
  assert.ok(/No article produced\./.test(api.kcsExportHtml(job)));
});

test("KCS: blocking issue triggers exactly one repair pass", async () => {
  const brokenArticle = KCS_ARTICLE.replace("## Cause", "## Root");
  const answers = [
    `KCS_DECISION: CREATE\nKCS_TYPE: TROUBLESHOOTING\n--- FINAL ARTIFACT ---\n${brokenArticle}`,
    `QUALITY_VERDICT: FAIL\nREVIEW_ITEMS:\n\`\`\`json\n[]\n\`\`\`\n--- FINAL ARTIFACT ---\n${brokenArticle}`,
    `QUALITY_VERDICT: PASS\nREVIEW_ITEMS:\n\`\`\`json\n[]\n\`\`\`\n--- FINAL ARTIFACT ---\n${KCS_ARTICLE}`
  ];
  const chat = caseChatRoutes({ answerFor: (_q, n) => answers[n - 1] });
  const { api } = loadApp("src/kcs-generator-v2.js", { routes: chat.routes });
  api.RUNTIME.postStaggerMs = 0;
  const job = baseJob(api);
  await api.APP.generate(job, { allowReuse: false, forceFresh: true, progress: () => {} });
  assert.strictEqual(chat.posted.length, 3);
  assert.strictEqual(api.parseReuseMarker(chat.posted[2].body.question).pass, "repair");
  same(job.result.checks.errors, []);
  assert.ok(job.result.runs.repair);
});

test("KCS: reuse check requires same product, Audit and no newer evidence", () => {
  const { api } = loadApp("src/kcs-generator-v2.js");
  const job = baseJob(api);
  const inv = job.investigations[0];
  const meta = {type: "kcs", app: "kcs-generator-v2", schema: "kcs-v2-2-1", v: "2.2.5",
    engine: job.engine, inv: job.investigationId, case: job.caseNumber, xsup: job.xsup,
    product: job.productKey, fp: api.kcsFingerprint(job, null), taco: loadApp("src/xsup-auditor-v2.js").api.buildAuditMeta(job).taco,
    evts: Number(job.evidence.latest_evidence_timestamp_ms) || 0, audit: "none"};
  assert.ok(api.kcsReuseCheck(job, meta, inv, null).ok, "current KCS generation is reusable");
  assert.ok(api.kcsReuseCheck(job, { ...meta, v: "2.2.3" }, inv, null).ok, "compatible v2.2.3 KCS remains reusable");
  assert.ok(api.kcsReuseCheck(job, { ...meta, v: "2.2.4" }, inv, null).ok, "compatible v2.2.4 KCS remains reusable");
  assert.ok(!api.kcsReuseCheck(job, { ...meta, v: "2.2.2" }, inv, null).ok, "old incompatible version rejected");
  assert.ok(!api.kcsReuseCheck(job, meta, inv, { followupId: 50 }).ok, "Audit changed");
  assert.ok(!api.kcsReuseCheck(job, { ...meta, evts: "1" }, inv, null).ok);
  assert.ok(!api.kcsReuseCheck(job, { ...meta, product: "XSOAR" }, inv, null).ok);
  assert.ok(!api.kcsReuseCheck(job, { ...meta, taco: "wrong" }, inv, null).ok, "TACO mismatch");
  assert.ok(!api.kcsReuseCheck(job, { ...meta, fp: "wrong" }, inv, null).ok, "fingerprint mismatch");
});

// ============================== v2.2 =========================================
function noisyJob(api, overrides = {}) {
  const rec = { type: "JIRA", sequence: 1, original_text: "RAW-COMMENT-TEXT", timestamp_iso: "2026-11-01T00:00:00Z" };
  const url = i => ({ kind: ["KCS", "Docs", "Confluence", "Slack", "Jira", "Case"][i % 6], title: `Source title ${i} ${"t".repeat(60)}`, url: `https://docs-cortex.paloaltonetworks.com/r/${i}` });
  return baseJob(api, {
    evidence: { ...baseJob(api).evidence, records: [rec], jira_comments: [rec], structured_fields: [{ label: "Product", value: "TAXONOMY-TEXT" }] },
    enrichment: { escalation: { available: true, text: "ESCALATION-PROSE" }, caseFiles: { available: true, count: 1, text: "CASE-FILE-SUMMARY", files: [] }, verifiedUrls: Array.from({ length: 30 }, (_, i) => url(i)) },
    ...overrides
  });
}
const DUMPS = /RAW-COMMENT-TEXT|TAXONOMY-TEXT|ESCALATION-PROSE|CASE-FILE-SUMMARY|EVIDENCE DIGEST|STRUCTURED CASE TAXONOMY|CASE FILE AI SUMMARIES|ESCALATION ASSISTANT DIGEST/;
function assertUrlBlock(p) {
  const block = (p.match(/TACO-RETRIEVED URL POINTERS[^\n]*\n((?:- [^\n]+\n)+)/) || [])[1] || "";
  const lines = block.trim().split("\n");
  assert.ok(block && lines.length <= 8 && block.length <= 750, `${lines.length} lines, ${block.length} chars`);
  assert.ok(lines.every(l => /^- (?:KCS|Docs|Confluence|Slack): /.test(l)), block);
}

test("Auditor v2.2.3: prompt has no case dumps and submitted question stays <= 8,500 chars", () => {
  const { api } = loadApp("src/xsup-auditor-v2.js");
  const long = { resolution: "r".repeat(500), rca: "c".repeat(500), fixType: "f".repeat(500), labels: "l".repeat(500) };
  for (const productKey of ["XDR_XSIAM", "XSOAR", "CORTEX_CLOUD"]) {
    for (const tsv of [null, long]) {
      const job = noisyJob(api, { productKey, tsv, engine: "fujin", xsup: "" });
      assert.ok(!DUMPS.test(api.buildAuditPrompt(job)));
      const q = api.buildAuditQuestion(job, api.buildAuditMeta(job));
      assert.ok(q.length <= 8500, `${productKey} tsv=${Boolean(tsv)}: ${q.length}`);
      assert.strictEqual(api.parseReuseMarker(q).type, "audit", "META survives");
    }
  }
  assertUrlBlock(api.buildAuditPrompt(noisyJob(api)));
});

test("KCS v2.2: draft and quality prompts have no case dumps", () => {
  const { api } = loadApp("src/kcs-generator-v2.js");
  for (const p of [api.buildKcsDraftPrompt(noisyJob(api), null), api.buildKcsQualityPrompt(noisyJob(api), { decision: "CREATE", artifact: KCS_ARTICLE }, null)]) {
    assert.ok(!DUMPS.test(p));
    assertUrlBlock(p);
  }
});

test("v2.2: embedded reports omit title and links; downloads keep them; TACO URLs merge into the table", () => {
  const { api } = loadApp("src/xsup-auditor-v2.js");
  const answer = `${GOOD_AUDIT}\n\n## All Available Reference Sources\n- [Public Docs] [Listed](https://docs-cortex.paloaltonetworks.com/r/1) — Partial coverage — note`;
  const job = noisyJob(api);
  job.result = { answer, parsed: api.parseAuditAnswer(answer, "XDR_XSIAM"), followupId: 1, investigationId: "7825", engine: "fujin", warnings: [], completedAt: Date.now() };
  const kcs = loadApp("src/kcs-generator-v2.js").api;
  const kjob = baseJob(kcs);
  kjob.result = { decision: { decision: "NO_KCS" }, artifact: "", items: [], checks: { errors: [], warnings: [] }, runs: {}, warnings: [] };
  for (const [app, j] of [[api, job], [kcs, kjob]]) {
    const embedded = app.APP.exportHtml(j, { embedded: true });
    const full = app.APP.exportHtml(j, { embedded: false });
    assert.ok(!/<h1>|class="x2-links"/.test(embedded) && /class="x2-meta"/.test(embedded));
    assert.ok(/<h1>/.test(full) && /class="x2-links"/.test(full));
    assert.ok(!/#4338ca/i.test(full));
  }
  const html = api.auditExportHtml(job);
  const at = html.indexOf('class="x2-ref-sources"');
  const table = html.slice(at, html.indexOf("</table>", at));
  assert.strictEqual(table.split('/r/1"').length - 1, 1, "listed URL is not duplicated");
  assert.ok(/\/r\/29"/.test(table), "unlisted TACO URL merged");
});

run();
