# Final Distribution and Maintenance QA — 30 December 2026

**Candidate:** XSUP Auditor **v2.2.4**, KCS Generator **v2.2.5**. Shared TACopilot adapter contract remains **`vnext-2.2.2`**. The latest repository builder is `tools/build-dist.js`; the team-facing installer is [Install XSUP Auditor and KCS Generator](Install_XSUP_Auditor_and_KCS_Generator.html).

## Corrected issues

| Issue from the 30 Dec live exports | Correction | Evidence |
| --- | --- | --- |
| Audit URL placeholder showed literal `&lt;ID&gt;` rather than `<ID>` | Normalize HTML entities in inline-code rendering and plain-text Review Paste before safe HTML escaping. Review Paste also removes unnecessary inline Markdown backticks. | Dedicated parser, Review Paste and XSS-safe encoding regression checks. |
| Audit TACO history said a reused investigation had *completed during this run* | Reword settled status to state the usable existing report was reused and not regenerated. | Shared adapter regressions, both tools. |
| KCS five numbered resolution steps were split into five separate `<ol>` blocks by notes/code | Preserve indented continuation paragraphs and fenced code inside the active list item; keep one semantic ordered list. | Synthetic renderer test and re-render of the **user-supplied** XSUP-81971 clean article: 1 Resolution `<ol>`, 5 numbered `<li>` entries and 2 code blocks. |
| `index.html` too generic for users | Created `Install_XSUP_Auditor_and_KCS_Generator.html` as the primary filename; retained byte-identical `index.html` and `dist/XSUP_Auditor_Bookmark_Installer.html` aliases. | Builder `--check`, installer exact-payload/hash tests, browser interaction checks. |
| README and docs were not directly linked to the renamed installer | Linked new installer from README, Release Notes, file inventory and each active guide, plus linked the individual guides from the README. | 58+ local Markdown links checked by automated regression (exact count may increase as references are added). |

## Compatibility, scope and publication safeguards

- The two standalone applications have unique UI namespaces and remain usable independently in one authenticated TACopilot tab.
- **No prompt template, publication safety gate, product-policy table, Case Chat reuse schema, TACO API route/protocol or source exposure filter was intentionally changed.** The shared UI/adapter text was updated only for display and Markdown rendering.
- Generation contracts remain `audit-v2-2-1`, `kcs-v2-2-1`, and `kcs-draft-v2-2-1`.
- Auditor v2.2.4 accepts compatible v2.2.3/v2.2.4 Audit generation. KCS v2.2.5 accepts compatible v2.2.3/v2.2.4 Audit and v2.2.3/v2.2.4/v2.2.5 KCS generation, subject to case/product/investigation, evidence fingerprints, current TACO signature, structural and quality checks. No new Case Chat work should be necessary for unchanged evidence solely because the UI version changed.
- **All KCS outputs are still internal drafts.** `PASS` or `PASS_WITH_REVIEW` is not human approval; SME review and publication authorization remain mandatory. Full KCS HTML/Cortex Brain bundles can contain customer-sensitive TAC-only notes and must stay internal.
- The legacy v1 application, TXT copy, installer, and historical illustration remain archived and unmodified.

## Verification commands and results

| Command | Result |
| --- | --- |
| `node --check src/xsup-auditor-v2.js` and `node --check src/kcs-generator-v2.js` | PASS |
| `node --check tools/build-dist.js` | PASS |
| `node tools/sync-shared-blocks.js --check` | PASS: adapter/UI blocks identical |
| `node tools/build-dist.js --check` | PASS: installer, index alias, dist HTML, JS copies are consistent |
| `node tests/test_installer.js` | 18/18 PASS |
| `node tests/test_documentation.js` | 9/9 PASS |
| `node tests/test_taco_url_scope.js src/xsup-auditor-v2.js` | 10/10 PASS |
| `node tests/test_taco_url_scope.js src/kcs-generator-v2.js` | 10/10 PASS |
| `node tests/test_direct_kcs_primary.js` | 7/7 PASS |
| `node tests/test_v2_adapter.js` | 70/70 PASS |
| `node tests/test_v2_apps.js` | 25/25 PASS |
| **Total Node assertions** | **149/149 PASS** |
| `node tests/test_v2_ui_smoke.js` | **SKIPPED**: optional `jsdom` dependency not available |

Browser smoke test with headless Chromium (same generated installer HTML injected into a blank page) passed: both draggable anchor elements render, help tabs switch, both Download JS actions save the canonical filenames with bytes exactly matching their source files, and clicking an installer anchor shows drag guidance rather than executing the bookmarklet in the installer page.

**Limitations:** Direct `file://` navigation was blocked by the container's administrative browser policy. The drag-to-bookmarks action was not verified in your managed Chrome. These **new application builds** were not run live in an authenticated TACopilot session; the v2.2.3/v2.2.4 predecessors have live example reports, and code-level/mock validations cover compatibility for this update. Headless tests are not a substitute for browser- or production-backend certification.

## Package hygiene

The ZIP excludes local `.git`, `.idex`, `Backup`, `.DS_Store`, `__MACOSX`, customer HTML reports, and captured case/session material. `.gitignore` covers v2 Audit/KCS HTML, clean SME Markdown, Cortex Brain Markdown and per-tool batch ZIP outputs. Final content scan found none of the known customer names, customer organization identifiers, tenant/project identifiers or specific installation ID from the example exports.

## Remaining user acceptance before broad team distribution

1. Extract the repository ZIP and open the **friendly named installer** locally in the organization's approved Chrome setup. Drag both bookmarklets to the bookmarks bar, or use the policy-compliant manual Copy Bookmark URL fallback.
2. Open authenticated TACopilot and verify each bookmark launches. Run a representative XSUP case in Auto twice: inspect the reuse history and actual HTML downloads.
3. Confirm Auditor review placeholders display and copy correctly, and KCS resolution steps remain one correctly formatted ordered list with code blocks, source references, internal draft warnings and Cortex Brain controls.
4. Review generated content for source/technical correctness and confidentiality. Require an authorized SME and publisher to approve any KCS before use outside internal channels.
5. Install the updated bookmarks after publishing changes: previously installed `javascript:` bookmarks contain embedded older code and never auto-update from GitHub.

**Distribution status:** Source/build/documentation and automated tests are complete. The final team release depends on the managed-Chrome installation and authenticated TACopilot acceptance checks above.
