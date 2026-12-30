# Release Validation Checklist — v2 Auditor / KCS

**Start here:** [Install XSUP Auditor & KCS Generator](../Install_XSUP_Auditor_and_KCS_Generator.html) · [README](../README.md) · [Release Notes](../RELEASE_NOTES.md)

Use before distributing a new installer or changing a source contract. The current packaged sources are **Auditor 2.2.4 / KCS 2.2.5**.

## Distribution and integrity

- [ ] `node --check` succeeds on **both** `src/*-v2.js` files.
- [ ] `node tools/sync-shared-blocks.js --check` says both shared blocks match.
- [ ] `node tools/build-dist.js` and `node tools/build-dist.js --check` succeed.
- [ ] `node tests/test_installer.js` and `node tests/test_documentation.js` confirm both `javascript:` payloads decode to the exact UTF-8 source and SHA-256 displays match.
- [ ] `Install_XSUP_Auditor_and_KCS_Generator.html`, `index.html` and `dist/XSUP_Auditor_Bookmark_Installer.html` are byte-identical, and v1 legacy installer remains separate.
- [ ] Locally open `Install_XSUP_Auditor_and_KCS_Generator.html` in managed Chrome and **drag each bookmarklet** to the bookmarks bar; check that both names and complete URLs survive browser installation.
- [ ] Manually installed **Copy bookmark URL** fallback and optional Download .js buttons work where permitted.
- [ ] Reinstall procedure is clear: prior bookmarks will **not** auto-update.

## Core regression tests

- [ ] `node tests/test_taco_url_scope.js src/xsup-auditor-v2.js` passes.
- [ ] `node tests/test_taco_url_scope.js src/kcs-generator-v2.js` passes.
- [ ] `node tests/test_direct_kcs_primary.js` passes.
- [ ] `node tests/test_v2_adapter.js` and `node tests/test_v2_apps.js` pass with current contracts.
- [ ] Optional `node tests/test_v2_ui_smoke.js` **runs and passes**, or is explicitly marked skipped (jsdom dependency absent).
- [ ] `src/` changes are restricted to the documented UI/formatting fixes; generation schemas, field policies, gates and TACO protocol are unchanged.

## Controlled live TACopilot checks

- [ ] Each bookmarklet opens separately in an authenticated `/taco` case; both can coexist.
- [ ] Load preflight resolves paired XSUP/SFDC, 8-digit case and product; spinner and status settle.
- [ ] Auto first run generates when needed; second Auto run reuses compatible TACO/Case Chat. Verify the **Processing & Reuse History** and IDs.
- [ ] Explicit **Rerun Only** bypasses selected Case Chat reuse; **Fresh TACO** starts fresh TACO then downstream output.
- [ ] Fujin/Volundr engine ID and case_id guards reject cross-case contamination; no sensitive engine codenames in ordinary user-facing header.
- [ ] Case Chat generation shared two-slot limit holds even with Parallel Workers 10 or All.
- [ ] 422/error details remain visible and bounded retries don't create uncontrolled duplicate posts.

## Auditor and policy

- [ ] XDR/XSIAM, XSOAR (`session_candidate`) and Cortex Cloud (`Works as Implemented` included) triggers match approved current policy.
- [ ] With no saved Jira fields, Technical Assessment shows **Saved Jira value not verified** and candidate recommendations (not false confirmed changes).
- [ ] With supplied TSV current values, mismatch/eligibility comparisons are evidence-backed.
- [ ] Review Paste and All Available Reference Sources retain correct formatting and links.

## KCS content and safety

- [ ] Case Chat can suggest **CREATE / UPDATE EXISTING / NO KCS** with mergeability reasoning and human confirmation required.
- [ ] KCS-only without prior Audit uses native TACO and source evidence.
- [ ] KCS v2.2.5 can consume compatible Auditor v2.2.3/v2.2.4 and KCS v2.2.3/v2.2.4 generation outputs in Auto.
- [ ] Two-pass draft/quality works; `PASS_WITH_REVIEW` doesn't cause an unnecessary third repair pass.
- [ ] FAIL/missing JSON/deterministic errors/BLOCKER prevent clean SME copy.
- [ ] Full report displays **internal-only SME banner** and only one visible article; inline review callouts and citation links work.
- [ ] Duplicate SOURCE reminders are consolidated for display without dropping underlying checks.
- [ ] Clean copy omits known internal/customer references and keeps public docs links.
- [ ] Collapsed Internal Notes / Processing & Reuse History remain accessible.
- [ ] Cortex Brain Copy and Markdown Download use identical approved internal validation payloads; **not customer-facing**.

## Delivery and acceptance

- [ ] HTML, ZIP, SME clean Markdown and Cortex Brain Markdown files actually appear in Chrome Downloads / selected folder.
- [ ] Browser delivery uncertainty is presented accurately; generation completion is not misreported as failure.
- [ ] Actual live workflows have been approved by the responsible reviewer before team release.
- [ ] Documentation/release notes are updated, `git status` contains no customer files/secrets, and installed bookmark URLs are refreshed for the team.
