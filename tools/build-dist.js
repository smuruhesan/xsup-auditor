#!/usr/bin/env node
"use strict";
/* Build the two offline bookmarklet installers from the audited sources.
 * Requires only Node built-ins. No remote scripts or runtime code fetches.
 * Usage: node tools/build-dist.js [--check]
 */
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const ROOT = path.resolve(__dirname, "..");
const read = p => fs.readFileSync(path.join(ROOT, p), "utf8");
const write = (p, value, check) => {
  const out = path.join(ROOT, p);
  if (check) {
    if (!fs.existsSync(out) || fs.readFileSync(out, "utf8") !== value) throw new Error(`${p}: outdated or missing. Run node tools/build-dist.js`);
  } else { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, value, "utf8"); }
};
const esc = value => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const check = process.argv.includes("--check");
const entries = [
  { key: "audit", path: "src/xsup-auditor-v2.js", copy: "dist/XSUP_Auditor_v2_JS.txt", title: "XSUP Auditor v2", label: "XSUP Auditor v2", subtitle: "Retrospective field review, Review Paste and Audit HTML", gradient: "audit", id: "xsup-auditor-v2" },
  { key: "kcs", path: "src/kcs-generator-v2.js", copy: "dist/KCS_Generator_v2_JS.txt", title: "KCS Generator v2", label: "KCS Generator v2", subtitle: "Independent KCS creation/update with quality review", gradient: "kcs", id: "kcs-generator-v2" }
].map(item => {
  const source = read(item.path);
  const ver = source.match(/\bconst APP_VERSION = "([^"]+)";/)?.[1];
  const adapter = source.match(/\bconst ADAPTER_VERSION = "([^"]+)";/)?.[1];
  const kind = source.match(/\bconst APP_KIND = "([^"]+)";/)?.[1];
  if (!ver || !adapter || kind !== (item.key === "audit" ? "auditor" : "kcs")) throw new Error(`${item.path}: unexpected source identity`);
  return { ...item, source, ver, adapter, hash: crypto.createHash("sha256").update(source, "utf8").digest("hex"), href: "javascript:" + encodeURIComponent(source) };
});
const card = x => `<section class="install-card ${x.gradient}" aria-labelledby="${x.key}-title">
  <div class="card-top"><span class="eyebrow">Standalone bookmarklet</span><span class="version">v${esc(x.ver)}</span></div>
  <h2 id="${x.key}-title">${esc(x.title)}</h2><p class="card-desc">${esc(x.subtitle)}</p>
  <div class="drop" aria-label="Drag ${esc(x.title)} into your bookmarks bar">
    <div class="drop-label">DRAG THIS BUTTON TO YOUR BOOKMARKS BAR</div>
    <a id="${x.key}-bookmark" class="bookmark-pill" href="${x.href}" title="Drag to your browser bookmarks bar">${esc(x.label)}</a>
    <div class="drop-help">Drag the green button, not its text. Do not click it on this installer page.</div>
  </div>
  <div class="actions">
    <button type="button" data-copy="${x.key}" data-what="bookmark">Copy bookmark URL</button>
    <button type="button" data-copy="${x.key}" data-what="js">Copy JavaScript</button>
    <button type="button" data-download="${x.key}" data-filename="${x.id}.js">Download .js</button>
  </div>
  <div class="integrity">Source: <code>${esc(x.path)}</code><br>Adapter: <code>${esc(x.adapter)}</code><br>SHA-256: <code class="digest">${x.hash}</code></div>
</section>`;
const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><title>XSUP Auditor + KCS Generator — Install</title>
<style>
:root{--bg:#f0f7f4;--ink:#0d2921;--muted:#426057;--stroke:#bddbd0;--surface:#fff;--mint:#e2f5ed;--focus:#078859}
*{box-sizing:border-box}body{margin:0;color:var(--ink);font:16px/1.56 Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:var(--bg)}
.shell{max-width:1150px;padding:28px 18px 55px;margin:auto} .hero{padding:32px 34px;border-radius:22px;background:linear-gradient(120deg,#052e20,#0b5d3b 50%,#159457);color:#fff;box-shadow:0 14px 35px #083c2818}
.eyebrow{font-size:12px;letter-spacing:.12em;font-weight:800;text-transform:uppercase;opacity:.87}.hero h1{font-size:clamp(27px,4vw,39px);line-height:1.12;margin:11px 0}.hero p{max-width:760px;margin:0;color:#e4fff0}
.statusline{margin:15px 0 2px;color:#285f47;font-size:13px}.cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px;margin-top:22px}.install-card{background:#fff;border:1px solid var(--stroke);border-radius:18px;padding:23px;box-shadow:0 4px 18px #123a2a0d}
.install-card.audit{border-top:6px solid #0b7745}.install-card.kcs{border-top:6px solid #0b7669}.card-top{display:flex;justify-content:space-between;align-items:center;color:#275c4a}.version{font-size:13px;background:#e9f7ef;padding:3px 10px;border-radius:30px;font-weight:800}.install-card h2{font-size:23px;margin:9px 0 3px}.card-desc{font-size:14px;min-height:42px;margin:5px 0 15px;color:var(--muted)}
.drop{background:linear-gradient(120deg,#e9f9f0,#d9f3e7);border:2px dashed #68bc94;border-radius:14px;padding:22px 15px 18px;text-align:center}.kcs .drop{background:linear-gradient(120deg,#e4f7f2,#d2efeb);border-color:#70b6ac}.drop-label{font-size:11px;font-weight:900;letter-spacing:.075em;margin-bottom:13px;color:#1b6649}.bookmark-pill{display:inline-block;padding:13px 22px;border-radius:10px;background:linear-gradient(100deg,#0a6741,#16985d);box-shadow:0 5px 18px #08744e44;color:#fff;font-size:15px;text-decoration:none;font-weight:850;cursor:grab;max-width:100%}.kcs .bookmark-pill{background:linear-gradient(100deg,#07594d,#168c7b)}.bookmark-pill:focus-visible,button:focus-visible{outline:3px solid #fbbe50;outline-offset:3px}.drop-help{font-size:12px;color:#416558;margin-top:12px}
.actions{display:flex;flex-wrap:wrap;gap:8px;margin:17px 0}.actions button{background:#fff;border:1px solid #94c7b2;color:#135138;border-radius:8px;padding:9px 11px;cursor:pointer;font-weight:750;font-size:13px}.actions button:hover{background:#e8f6ee}.integrity{border-top:1px solid #dceae3;padding-top:13px;color:#557067;font-size:12px;overflow-wrap:anywhere}.integrity code{color:#274d3f}.digest{font-size:11px}
.manual{background:#fff;border:1px solid var(--stroke);border-radius:16px;margin-top:23px;padding:23px}.tabs{display:flex;flex-wrap:wrap;gap:8px;border-bottom:1px solid #bedbcc;margin-bottom:18px;padding-bottom:12px}.tabs button{cursor:pointer;padding:9px 12px;background:white;border:1px solid #a9d1c0;border-radius:9px;color:#1b583d;font-weight:800}.tabs button[aria-selected="true"]{background:#087b4c;color:#fff;border-color:#087b4c}.tab-panel[hidden]{display:none}h3{font-size:18px;margin:8px 0}h4{font-size:15px;margin:16px 0 4px}ol,ul{padding-left:24px}li{margin:8px 0}code{word-break:break-word} .notice{border-left:5px solid #d38a29;background:#fff8e9;padding:14px 16px;border-radius:9px;margin-top:16px;font-size:14px}.fine{font-size:13px;color:#48675b}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)}
@media(max-width:800px){.cards{grid-template-columns:1fr}.hero{padding:27px 22px}.shell{padding:15px 12px 40px}.card-desc{min-height:0}.install-card{padding:20px}}
</style></head>
<body><main class="shell">
<header class="hero"><div class="eyebrow">APAC Cortex TAC · Internal tool installer</div><h1>XSUP Auditor + KCS Generator</h1><p>Two independent bookmarklets for authenticated TACopilot vNext. Install either or both by dragging the buttons below into your browser's bookmarks bar. No extension, remote script loader or local installation required.</p></header>
<div class="statusline">Current source versions: Auditor v${esc(entries[0].ver)} · KCS Generator v${esc(entries[1].ver)} · TACO adapter ${esc(entries[0].adapter)}</div>
<div class="cards">${entries.map(card).join("\n")}</div>
<section class="manual" aria-label="Installation and usage guide">
<div class="tabs" role="tablist" aria-label="Help topics">
<button id="tab-start" role="tab" aria-controls="panel-start" aria-selected="true" data-tab="start">Quick Start</button>
<button id="tab-workflows" role="tab" aria-controls="panel-workflows" aria-selected="false" data-tab="workflows">Workflows &amp; Modes</button>
<button id="tab-safety" role="tab" aria-controls="panel-safety" aria-selected="false" data-tab="safety">Policies &amp; Safety</button>
<button id="tab-help" role="tab" aria-controls="panel-help" aria-selected="false" data-tab="help">Troubleshooting / FAQ</button></div>
<div id="panel-start" class="tab-panel" role="tabpanel" aria-labelledby="tab-start">
<h3>Install using drag and drop</h3><ol>
<li>Open this <code>Install_XSUP_Auditor_and_KCS_Generator.html</code> locally in Chrome (or on an approved GitHub Pages host). Do not use GitHub's code preview.</li>
<li>Show your bookmarks bar: <strong>Ctrl + Shift + B</strong> (Windows/Linux) or <strong>⌘ + Shift + B</strong> (Mac). If you use the Bookmarks Manager instead, create a new bookmark manually.</li>
<li><strong>Drag the XSUP Auditor v2 and/or KCS Generator v2 green button</strong> to the bookmarks bar. Dragging is the install step; clicking the button on this page will not run the tool.</li>
<li>Open and sign in to <code>https://taco.paloaltonetworks.com:3009/taco/</code>, on a case or pilot page.</li>
<li>Click the installed bookmark, load ticket IDs, check the staged case/product, select Auto or a rerun mode, and press <strong>Run</strong> or <strong>Run All</strong>.</li></ol>
<p class="fine"><b>Manual fallback:</b> click <b>Copy bookmark URL</b>, create a bookmark called "XSUP Auditor v2" or "KCS Generator v2", and paste the full copied <code>javascript:</code> URL into its URL field. Pasting into the browser address bar is not a substitute. Managed-browser policies may restrict bookmarklets.</p>
</div>
<div id="panel-workflows" class="tab-panel" role="tabpanel" aria-labelledby="tab-workflows" hidden>
<h3>Choose the right standalone tool</h3><p><b>XSUP Auditor:</b> reviews XDR/XSIAM, XSOAR or Cortex Cloud Support-owned fields, evidence, escalation quality and Knowledge routing; exports Audit HTML and a Review Paste for Jira. It does not change Jira fields.</p>
<p><b>KCS Generator:</b> searches available Knowledge through Case Chat, recommends CREATE / UPDATE EXISTING / NO KCS, generates draft and quality-review passes, and exports KCS HTML with source references, review callouts, SME clean draft and Cortex Brain validation controls. It does not publish articles.</p>
<h4>Modes for each tool</h4><ul><li><b>Auto (Smart Reuse):</b> reuse compatible current TACO/Case Chat work.</li><li><b>Rerun Audit Only / Rerun KCS Only:</b> force a fresh applicable Case Chat result while retaining a usable TACO report.</li><li><b>Fresh TACO + Audit / Fresh TACO + KCS:</b> refresh TACO then regenerate downstream.</li></ul>
<p>Supported input: XSUP key, eight-digit SFDC case, paired XSUP/SFDC, or supported TSV/pipe fields for Auditor. The UI allows Parallel Workers 2/5/10/All, but Case Chat generations are capped at two across both tools in the same tab.</p>
</div>
<div id="panel-safety" class="tab-panel" role="tabpanel" aria-labelledby="tab-safety" hidden>
<h3>Internal-use boundaries</h3><ul><li>Tools run only on the exact authenticated TACopilot origin and <code>/taco</code> path.</li><li>KCS output and Cortex Brain bundles are confidential internal drafts, even when automated quality review passes. SME validation is mandatory before any customer use or Salesforce Knowledge publication.</li><li>The complete KCS HTML may contain customer and Engineering details in collapsible TAC-only sections. Share only through approved internal channels.</li><li>Public-body clean copy excludes known private source links and internal notes, but needs human review for unknown sensitive data.</li><li>These tools do not automatically modify Jira or Salesforce, publish Knowledge, or provide InfoSec certification.</li></ul>
</div>
<div id="panel-help" class="tab-panel" role="tabpanel" aria-labelledby="tab-help" hidden>
<h3>If dragging does not work</h3><ol><li>Try the <b>Copy bookmark URL</b> control, create a bookmark manually, and paste the complete <code>javascript:</code> URL.</li><li>Ensure the URL starts with <code>javascript:</code> and was not shortened, converted to a search query or stripped by Chrome policy.</li><li>Click only while on authenticated <code>https://taco.paloaltonetworks.com:3009/taco/…</code>. Re-install after downloading a newer release; bookmarklets are embedded snapshots.</li><li>If Copy is blocked on a local file, use the download/DevTools Snippet alternative or manually copy the bookmark URL. Do not bypass managed-browser controls.</li></ol>
<p class="fine">Source docs: <code>README.md</code> and <code>docs/USER_GUIDE.md</code>. Report incidents only through approved internal support channels; never include customer secrets in a public GitHub issue.</p>
</div></section>
<div class="notice"><b>Internal tool — reviewer responsibility.</b> TACO and AI Case Chat can be inaccurate or incomplete. Do not publish generated KCS content or expose internal report sections without SME verification and approved handling.</div>
<p id="status" role="status" aria-live="polite" class="fine" style="min-height:20px"></p>
</main><script>
(function(){"use strict";
  const $=id=>document.getElementById(id);
  const status=$("status");
  function notify(s){status.textContent=s;}
  function href(id){return $(id+"-bookmark").getAttribute("href");}
  function source(id){const h=href(id);if(!h.startsWith("javascript:"))throw new Error("Bookmark URL is invalid");return decodeURIComponent(h.slice("javascript:".length));}
  async function copy(t,label){try{if(!navigator.clipboard||!window.isSecureContext)throw new Error("Clipboard API unavailable");await navigator.clipboard.writeText(t);notify(label+" copied.");}
    catch(_){const a=document.createElement("textarea");a.value=t;a.style.cssText="position:fixed;left:-9999px;top:0";document.body.appendChild(a);a.focus();a.select();const ok=document.execCommand("copy");a.remove();notify(ok?label+" copied.":"Browser blocked clipboard copy; use the manual bookmark editor or a DevTools Snippet.");}}
  document.querySelectorAll("[data-copy]").forEach(b=>b.addEventListener("click",()=>{const id=b.dataset.copy;const isBookmark=b.dataset.what==="bookmark";copy(isBookmark?href(id):source(id),isBookmark?"Bookmark URL":"JavaScript");}));
  document.querySelectorAll("[data-download]").forEach(b=>b.addEventListener("click",()=>{const id=b.dataset.download;const blob=new Blob([source(id)],{type:"text/javascript;charset=utf-8"});const url=URL.createObjectURL(blob);const a=document.createElement("a");a.href=url;a.download=b.dataset.filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);notify("JavaScript download requested — confirm it in your browser Downloads.");}));
  document.querySelectorAll("[data-tab]").forEach(b=>b.addEventListener("click",()=>{document.querySelectorAll("[data-tab]").forEach(v=>v.setAttribute("aria-selected",String(v===b)));document.querySelectorAll(".tab-panel").forEach(p=>p.hidden=p.id!=="panel-"+b.dataset.tab);}));
  document.querySelectorAll(".bookmark-pill").forEach(a=>a.addEventListener("click",e=>{e.preventDefault();notify("Drag the green button to the bookmarks bar. To run it, open an authenticated TACO page and click the installed bookmark.");}));
})();
</script></body></html>
`;
if (!check) {
  // Preserve a copy of the original v1 installer before making v2 the default.
  const legacy = path.join(ROOT, "dist/XSUP_Auditor_v1_Bookmark_Installer.html");
  const prior = path.join(ROOT, "dist/XSUP_Auditor_Bookmark_Installer.html");
  if (!fs.existsSync(legacy) && fs.existsSync(prior) && fs.readFileSync(prior, "utf8").includes("v1.0 Initial Team Release")) fs.copyFileSync(prior, legacy);
}
for (const x of entries) write(x.copy, x.source, check);
write("Install_XSUP_Auditor_and_KCS_Generator.html", html, check);
write("index.html", html, check); // Compatibility alias for existing links / approved index hosting.
write("dist/XSUP_Auditor_Bookmark_Installer.html", html, check);
console.log((check ? "Verified" : "Built") + ` Install_XSUP_Auditor_and_KCS_Generator.html (plus index.html compatibility alias) and two bookmarklets: Auditor v${entries[0].ver}, KCS v${entries[1].ver}; source hashes and copy files match.`);
