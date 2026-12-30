# Distribution & Documentation QA — 30 December 2026

The current complete report is [Final QA Report](../FINAL_QA_REPORT.md).

**Current builds:** XSUP Auditor **v2.2.4**, KCS Generator **v2.2.5** (shared adapter protocol `vnext-2.2.2`). The primary self-contained offline installer is [Install XSUP Auditor & KCS Generator](../Install_XSUP_Auditor_and_KCS_Generator.html). `index.html` and `dist/XSUP_Auditor_Bookmark_Installer.html` are byte-identical compatibility copies. Legacy v1 remains archived.

## Maintenance fixes

- Auditor Review Paste and inline-code placeholders now display `<ID>` instead of a double-escaped `&lt;ID&gt;`; Review Paste removes unnecessary inline backticks.
- Reused TACO reports no longer claim to have completed during the new run.
- KCS resolution ordered lists keep explanatory notes and fenced code blocks within the original list item.
- Both applications preserve existing compatible Case Chat results when evidence and generation schemas match; no prompt contract bump for UI-only fixes.
- README, User Guide, FAQ and other active guides link to the new friendly installer, release notes and each other.

## Current verification

- Node syntax, shared block parity and distribution builder `--check`: **PASS**.
- Automated Node checks: **149/149 PASS**, comprising installer (18), docs (9), URL scope (20), legacy direct KCS (7), shared adapter (70) and application workflows (25).
- Re-rendered the supplied XSUP-81971 clean article: **one ordered Resolution list with five steps and two fenced code blocks**.
- Headless Chromium content-injection smoke: both bookmark anchors, help tab switch and both exact-byte JavaScript downloads passed.
- The optional `jsdom` UI suite was skipped. Direct browser `file://` navigation was blocked by hosted-environment policy.
- No new authenticated TACopilot integration test or managed Chrome bookmark-drag test was performed for these maintenance versions.

## Release boundary

Full HTML and Cortex Brain bundles can contain confidential case material. Publication remains subject to human SME validation even when the generated KCS passes automated review. Reinstall bookmarks after upgrading, since their scripts are embedded snapshots.

For distribution acceptance, release commands, documented limitations and details of the security/content scan, use the [Final QA Report](../FINAL_QA_REPORT.md) and [Validation Checklist](VALIDATION_CHECKLIST.md).
