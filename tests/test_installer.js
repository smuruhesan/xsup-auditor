"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const vm = require("node:vm");
const root = path.resolve(__dirname, "..");
const read = p => fs.readFileSync(path.join(root, p), "utf8");
const html = read("Install_XSUP_Auditor_and_KCS_Generator.html");
let count = 0;
function check(message, fn) { fn(); count++; console.log(`PASS ${message}`); }
check("friendly installer and legacy index.html alias are byte-identical", () => assert.equal(html, read("index.html")));

check("root installer and current dist installer are byte-identical", () => assert.equal(html, read("dist/XSUP_Auditor_Bookmark_Installer.html")));
for (const item of [
  { id: "audit", app: "auditor", name: "XSUP Auditor v2", path: "src/xsup-auditor-v2.js", copy: "dist/XSUP_Auditor_v2_JS.txt", version: "2.2.4" },
  { id: "kcs", app: "kcs", name: "KCS Generator v2", path: "src/kcs-generator-v2.js", copy: "dist/KCS_Generator_v2_JS.txt", version: "2.2.5" }
]) {
  const src = read(item.path);
  const match = html.match(new RegExp(`<a id="${item.id}-bookmark"[^>]*href="(javascript:[^"]+)"`));
  check(`${item.name} has an installable javascript: href`, () => assert.ok(match && match[1].startsWith("javascript:")));
  check(`${item.name} decodes to exact UTF-8 source`, () => assert.equal(decodeURIComponent(match[1].slice("javascript:".length)), src));
  check(`${item.name} dist text copy matches exact source`, () => assert.equal(read(item.copy), src));
  const digest = crypto.createHash("sha256").update(src, "utf8").digest("hex");
  check(`${item.name} page includes correct SHA-256`, () => assert.ok(html.includes(digest)));
  check(`${item.name} displays its current version`, () => assert.ok(new RegExp(`const APP_VERSION = "${item.version}"`).test(src) && html.includes(`v${item.version}`)));
  check(`${item.name} download button declares the complete source filename`, () => assert.match(html, new RegExp(`data-download="${item.id}" data-filename="${item.path.split("/").pop()}"`)));
}
check("no network loading or external JavaScript on installer", () => {
  assert.ok(!/<script\s+[^>]*src=/i.test(html));
  assert.ok(!/\bfetch\(|\bimport\(|\bXMLHttpRequest\b|https:\/\/.*\.js(?:["'<>]|\?)/i.test(html));
});
check("installer includes two independent drag targets and fallback copy buttons", () => {
  assert.match(html, /id="audit-bookmark"/);
  assert.match(html, /id="kcs-bookmark"/);
  assert.match(html, /data-copy="audit" data-what="bookmark"/);
  assert.match(html, /data-copy="kcs" data-what="bookmark"/);
});
check("Download .js clicks preserve canonical filenames", () => {
  const handlers = {};
  const downloaded = [];
  const sources = Object.fromEntries(["audit", "kcs"].map(key => {
    const match = html.match(new RegExp(`<a id="${key}-bookmark"[^>]*href="(javascript:[^"]+)"`));
    return [key + "-bookmark", match[1]];
  }));
  const buttons = ["audit", "kcs"].map(key => ({
    dataset: { download: key, filename: key === "audit" ? "xsup-auditor-v2.js" : "kcs-generator-v2.js" },
    addEventListener(type, cb) { handlers[key + ":" + type] = cb; }
  }));
  const doc = {
    getElementById(id) {
      if (id === "status") return { textContent: "" };
      if (sources[id]) return { getAttribute(name) { return name === "href" ? sources[id] : null; } };
      throw Error("Unexpected getElementById: " + id);
    },
    querySelectorAll(selector) { return selector === "[data-download]" ? buttons : []; },
    createElement(tag) {
      if (tag !== "a") throw Error("Unexpected element: " + tag);
      return { click() { downloaded.push(this.download); }, remove() {} };
    },
    body: { appendChild() {} }
  };
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  vm.runInNewContext(script, {
    document: doc,
    window: { isSecureContext: false },
    Blob,
    URL: { createObjectURL() { return "blob:test"; }, revokeObjectURL() {} },
    setTimeout() {}
  });
  handlers["audit:click"]();
  handlers["kcs:click"]();
  assert.deepEqual(downloaded, ["xsup-auditor-v2.js", "kcs-generator-v2.js"]);
});
check("legacy v1 source, copy and archived installer are retained", () => {
  assert.ok(fs.statSync(path.join(root,"src/xsup-auditor.js")).size > 500000);
  assert.equal(read("src/xsup-auditor.js"), read("dist/XSUP_Auditor_JS.txt"));
  assert.match(read("dist/XSUP_Auditor_v1_Bookmark_Installer.html"), /v1\.0 Initial Team Release/);
});
console.log(`${count}/${count} installer tests passed`);
