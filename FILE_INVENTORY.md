# File Inventory — XSUP Auditor + KCS Generator

Primary current releases: **Auditor v2.2.4**, **KCS Generator v2.2.5**. The installer and docs are generated/maintained separately from the application source.

| File | Role |
| --- | --- |
| [Install_XSUP_Auditor_and_KCS_Generator.html](Install_XSUP_Auditor_and_KCS_Generator.html) | **Recommended offline drag-and-drop installer**, containing both v2 bookmarklet payloads. |
| [src/xsup-auditor-v2.js](src/xsup-auditor-v2.js) | Current independent XSUP Auditor source. |
| [src/kcs-generator-v2.js](src/kcs-generator-v2.js) | Current independent KCS Generator source. |
| [tools/build-dist.js](tools/build-dist.js) | Rebuilds `Install_XSUP_Auditor_and_KCS_Generator.html` plus compatibility alias `index.html`, current dist installer and v2 JS text copies from source; `--check` validates consistency. |
| `index.html` | Compatibility alias, identical to the primary installer, for GitHub Pages and existing links. |
| `dist/XSUP_Auditor_Bookmark_Installer.html` | Exact duplicate of root `Install_XSUP_Auditor_and_KCS_Generator.html`; default current installer. |
| `dist/XSUP_Auditor_v2_JS.txt` | Copy-friendly text of the exact current Auditor v2 JavaScript. |
| `dist/KCS_Generator_v2_JS.txt` | Copy-friendly text of the exact current KCS v2 JavaScript. |
| `tools/sync-shared-blocks.js` | Checks/synchronizes shared TACopilot adapter and UI blocks; Auditor is the source of truth. |
| `tests/test_documentation.js` | Validates friendly installer links, active Markdown references, documentation versions and distribution safeguards. |
| `tests/test_installer.js` | Distribution integrity, exact payload and version/hash tests. |
| `tests/v2_harness.js` | Node VM testing with mocked browser and TACopilot responses. |
| `tests/test_v2_adapter.js` | Shared adapter, UI and concurrency behaviors. |
| `tests/test_v2_apps.js` | Auditor and KCS prompts, policy, source, generation and reuse tests. |
| `tests/test_v2_ui_smoke.js` | Optional jsdom smoke tests (skip when jsdom is not installed). |
| `tests/test_taco_url_scope.js` | Strict TACO origin/path acceptance tests. |
| `tests/test_direct_kcs_primary.js` | Direct KCS and classification regression tests. |
| `README.md` | v2 overview, drag-and-drop installation, usage and maintainer commands. |
| `RELEASE_NOTES.md` | Version history, including the v2 split, hardening, 2026-12-29 releases and v1 archive. |
| `docs/USER_GUIDE.md` | Full installation and user workflow. |
| `docs/FAQ.md` | Short answers about tools, safety and reuse. |
| `docs/PRODUCT_POLICIES.md` | XDR/XSIAM, XSOAR, Cortex Cloud retrospective triggers. |
| `docs/KNOWLEDGE_QUALITY.md` | Existing Knowledge/mergeability, quality, SME and Cortex Brain procedures. |
| `docs/legacy/kcs-quality-overview-v1.png` | Retired v1 knowledge-quality illustration; historical reference only. |
| `docs/TECHNICAL_GUIDE.md` | Architecture, TACO API, fingerprints and release maintenance. |
| `FINAL_QA_REPORT.md` | Latest maintenance-release QA evidence, browser caveat and shipping checklist. |
| `docs/DISTRIBUTION_QA_REPORT.md` | Build, test results and remaining controlled-release validation gates. |
| `docs/VALIDATION_CHECKLIST.md` | Source, distribution, live integration and safety release checklist. |
| `docs/TROUBLESHOOTING.md` | Diagnostics for bookmarklet, TACO, Case Chat and output errors. |
| `docs/SECURITY_AND_USAGE.md` | Storage, access boundaries, privacy and distribution safety. |
| `DISCLAIMER.md`, `SUPPORT.md` | Internal draft notices, incident data, support limitations. |
| `src/xsup-auditor.js` | **Legacy v1** combined tool; retained unchanged as historical reference. |
| `dist/XSUP_Auditor_JS.txt` | **Legacy v1** copy-friendly script; retained unchanged. |
| `dist/XSUP_Auditor_v1_Bookmark_Installer.html` | Archived **v1** original installer; preserved to avoid silently replacing its historical content. |

Never commit customer case HTML, Cortex Brain validation bundles, local session exports, credentials or downloaded TACO data. Use `.gitignore`, manual review and approved access controls.
