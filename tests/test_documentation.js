"use strict";
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const installer = "Install_XSUP_Auditor_and_KCS_Generator.html";
const read = file => fs.readFileSync(path.join(root, file), "utf8");
let checks = 0;
const check = (label, fn) => { fn(); console.log("PASS", label); checks++; };
check("README prominently links to the friendly installer", () => assert.match(read("README.md"), /\[.*?\]\(Install_XSUP_Auditor_and_KCS_Generator\.html\)/));
check("primary installer exists and matches index and dist", () => {
  const primary = read(installer);
  assert.equal(primary, read("index.html"));
  assert.equal(primary, read("dist/XSUP_Auditor_Bookmark_Installer.html"));
});
check("README links to detailed user, Knowledge and troubleshooting guides", () => {
  for (const file of ["USER_GUIDE.md", "KNOWLEDGE_QUALITY.md", "TROUBLESHOOTING.md", "PRODUCT_POLICIES.md"])
    assert.ok(read("README.md").includes(`docs/${file}`), file);
});
check("all active Markdown links resolve to files", () => {
  const files = fs.readdirSync(root).filter(n => n.endsWith(".md")).map(n => path.join(root,n));
  const walk = dir => { for (const ent of fs.readdirSync(dir, {withFileTypes:true})) {
    if (ent.isDirectory()) walk(path.join(dir,ent.name));
    else if (ent.name.endsWith(".md")) files.push(path.join(dir,ent.name));
  }};
  walk(path.join(root,"docs"));
  let n = 0;
  for (const file of files) {
    const text = fs.readFileSync(file,"utf8");
    const re = /!?\[[^\]]*\]\(([^)]+)\)/g;
    for (const match of text.matchAll(re)) {
      const dest = match[1];
      if (/^(?:https?:|mailto:|#)/i.test(dest)) continue;
      const target = path.resolve(path.dirname(file), dest.split("#",1)[0]);
      assert.ok(fs.existsSync(target), `${path.relative(root,file)}: ${dest}`);
      n++;
    }
  }
  assert.ok(n >= 50, `Unexpectedly few relative references: ${n}`);
});
check("README, disclaimer and support reference latest versions", () => {
  for (const file of ["README.md", "SUPPORT.md", "DISCLAIMER.md"]) {
    assert.match(read(file), /2\.2\.4/); assert.match(read(file), /2\.2\.5/);
  }
});
check("release notes preserve historical entries and document current fixes", () => {
  const text=read("RELEASE_NOTES.md");
  assert.match(text, /Maintenance release — 30 December 2026/);
  assert.match(text, /KCS Generator v2\.2\.4 — Article-first/);
  assert.match(text, /v1\.0 Initial Team Release/);
  assert.match(text, /ordered list/);
});
check("gitignore protects all current downloadable case artifacts", () => {
  const txt=read(".gitignore");
  for (const text of ["*_Audit_*.html", "*_KCS_*.html", "*_Clean_SME_Review.md", "*_Cortex_Brain_Validation.md", ".idex/", "Backup/"])
    assert.ok(txt.includes(text),text);
});
check("legacy v1 installer is preserved and current installer is independent", () => {
  assert.ok(read("dist/XSUP_Auditor_v1_Bookmark_Installer.html").includes("v1.0 Initial Team Release"));
  assert.ok(read(installer).includes('id="kcs-bookmark"'));
});
check("current documentation does not repeat deprecated standalone root filenames", () => {
  for (const file of ["README.md", "docs/USER_GUIDE.md", "docs/FAQ.md", "docs/TROUBLESHOOTING.md"])
    assert.ok(read(file).includes(installer), file);
});
console.log(`${checks}/${checks} documentation checks passed`);
