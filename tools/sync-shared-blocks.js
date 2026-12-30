#!/usr/bin/env node
"use strict";
// Keeps the shared blocks byte-identical across the two v2 bookmarklets.
//
//   node tools/sync-shared-blocks.js          copy blocks from the Auditor into the KCS Generator
//   node tools/sync-shared-blocks.js --check  exit 1 when the copies differ (CI / tests)
//
// The Auditor file (src/xsup-auditor-v2.js) is the source of truth.
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SOURCE = path.join(ROOT, "src", "xsup-auditor-v2.js");
const TARGET = path.join(ROOT, "src", "kcs-generator-v2.js");
const BLOCKS = [
  ["// === SHARED TACOPILOT vNEXT ADAPTER START ===", "// === SHARED TACOPILOT vNEXT ADAPTER END ==="],
  ["// === SHARED BATCH UI SHELL START ===", "// === SHARED BATCH UI SHELL END ==="]
];

function extractBlock(text, [start, end], label) {
  const s = text.indexOf(start);
  const e = text.indexOf(end);
  if (s < 0 || e < 0 || e < s) throw new Error(`${label}: markers not found or out of order (${start})`);
  if (text.indexOf(start, s + 1) >= 0 || text.indexOf(end, e + 1) >= 0) throw new Error(`${label}: duplicate markers (${start})`);
  return { start: s, end: e + end.length, body: text.slice(s, e + end.length) };
}

function main() {
  const check = process.argv.includes("--check");
  const src = fs.readFileSync(SOURCE, "utf8");
  let dst = fs.readFileSync(TARGET, "utf8");
  const drift = [];
  // Replace from the last block backwards so earlier offsets stay valid.
  const plan = BLOCKS.map(markers => ({
    markers,
    from: extractBlock(src, markers, path.basename(SOURCE)),
    to: extractBlock(dst, markers, path.basename(TARGET))
  })).sort((a, b) => b.to.start - a.to.start);
  for (const p of plan) {
    if (p.from.body === p.to.body) continue;
    drift.push(p.markers[0].replace(/^\/\/ === | START ===$/g, ""));
    dst = dst.slice(0, p.to.start) + p.from.body + dst.slice(p.to.end);
  }
  if (check) {
    if (drift.length) {
      console.error(`Shared blocks differ: ${drift.join(", ")}. Run: node tools/sync-shared-blocks.js`);
      process.exit(1);
    }
    console.log("Shared blocks are identical.");
    return;
  }
  if (!drift.length) {
    console.log("Shared blocks already identical; nothing to do.");
    return;
  }
  fs.writeFileSync(TARGET, dst);
  console.log(`Synced ${drift.join(", ")} into ${path.relative(ROOT, TARGET)}.`);
}

main();
