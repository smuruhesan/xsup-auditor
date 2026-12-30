# Technical Guide — TACopilot vNext Split Architecture

**Start here:** [Install XSUP Auditor & KCS Generator](../Install_XSUP_Auditor_and_KCS_Generator.html) · [README](../README.md) · [Release Notes](../RELEASE_NOTES.md)

**Auditor v2.2.4 / KCS v2.2.5 / adapter vnext-2.2.2** (30 December 2026). This describes source-observed contracts. Authenticated production TACO behavior requires controlled live regression verification after future changes.

## Source of truth and distribution

`src/xsup-auditor-v2.js` and `src/kcs-generator-v2.js` are standalone IIFEs. Neither uses imports or a build tool at runtime; per-tool `APP_ID`, namespace and UI roots are distinct. Their `SHARED TACOPILOT vNEXT ADAPTER` and `SHARED BATCH UI SHELL` marked blocks must remain byte-identical. **Auditor source is authoritative only for those shared blocks.**

`tools/sync-shared-blocks.js --check` verifies shared parity; invoking it without `--check` copies the Auditor blocks to KCS and should only be done intentionally. `tools/build-dist.js` is a Node built-in-only distribution builder: it reads both v2 source files, derives `APP_VERSION` and adapter, computes SHA-256 and writes the root **`Install_XSUP_Auditor_and_KCS_Generator.html`**, identical `index.html` compatibility alias and `dist/XSUP_Auditor_Bookmark_Installer.html`, and current `dist/*_v2_JS.txt` copies. It uses `javascript:` + `encodeURIComponent(source)`, the legacy installer approach. The v1 JS, legacy `.txt` and archived v1 installer are retained separately.

## TACopilot scope / API

The strict launch origin is `https://taco.paloaltonetworks.com:3009`, path `/taco` or any `/taco/` descendant. Fujin and Volundr are internal backend engine keys; engine plus investigation ID form the identity (numeric IDs can overlap across engines). A report/followup requires the expected `case_id`. Calls include engine where required and CSRF for mutations; the GET fallback uses native htmx where supported. `/progress` is not used as a source of percentages; status/progress/report detail are read from their respective vNext endpoints. These are engineering integration assumptions, not a claim of current production API certification.

## Worker and network protection

The UI offers 2/5/10/All worker parallelism for independent evidence/TACO handling. **Active Case Chat generations are capped at 2**, including both tools in one tab, using `window.__xsupV2SharedCaseChatGate`. POST staggering, bounded backoff and alternate `investigation_id` type retry on HTTP 422 remain in the shared adapter. The backend can still reject a request; log sanitized details.

## TACO freshness and Smart Reuse

A current usable TACO report can be reused; newer Jira/SFDC evidence or an explicit Fresh mode can trigger refreshing. There is no independent authoritative TACO backend version check. Audit and KCS compatibility is based on engine/investigation, case, product, normalized original evidence, TACO content signature and generation contract. A mere newer completion timestamp does not excuse a mismatched hash.

- **Auditor v2.2.4:** `audit-v2-2-1`; metadata includes `type`, `app`, `schema`, `v`, `engine`, `inv`, `case`, `xsup`, `product`, `mode`, `tsv`, `fp`, `taco`, `evfp`, `evts`. `auditReuseCheck` accepts compatible v2.2.3/v2.2.4 Audit contracts, schema and matching inputs. Reused output also needs completed Case Chat and accepted Audit structure.
- **KCS v2.2.5:** `kcs-v2-2-1` final and `kcs-draft-v2-2-1` draft contracts. `COMPATIBLE_KCS_VERSIONS` explicitly allows v2.2.3, v2.2.4 and v2.2.5 generated KCS. `COMPATIBLE_AUDIT_VERSIONS` accepts Auditor v2.2.3 and v2.2.4 when `auditAcceptFor` validates `evfp` against original evidence, current TACO and matching case/product/investigation. A missing compatible Audit is nonfatal: fall back to native TACO and source evidence.

Do not mechanically bump every schema or adapter string when only the installer/docs change. Generation contract and UI versions have different compatibility purposes.

## Auditor design

The Auditor only reviews product-scoped Support-owned Jira fields and retrospective quality. Without saved-field TSV the output is a **technical candidate**, not a verified Jira change. Source-reference parsing supports Markdown links, `Title (URL)`, bare links and case/Jira IDs; unlinked internal identifiers can be linked to known TACO/Jira destinations. TACO-retrieved URLs are **pointers, not independently verified link/content evidence**. `AUDIT_PROMPT_MAX_CHARS = 8500`.

## KCS design, quality and exports

KCS independently chooses CREATE / UPDATE_EXISTING / NO_KCS. The draft/quality passes use machine-readable `REVIEW_ITEMS` before `--- FINAL ARTIFACT ---`; the generator may attempt one bounded repair when a hard failure requires it. `PASS_WITH_REVIEW` with a valid JSON review and no error/BLOCKER does not require repair; it is eligible for an **internal clean SME draft** only. `kcsPublicationGate()` still blocks fail/malformed/unsafe content. `displayReviewItems()` consolidates visible overlapping SOURCE reminders without changing the underlying safety findings. The main HTML article renders once, with callouts; confidential TAC notes, Audit input and processing history are collapsed. `kcsSmeValidationToolsHtml()` produces an offline Cortex Brain package.

## Delivery, privacy and observability

Browser `a.click()` is only a **download request**, not a confirmed disk write. Folder write errors are a delivery issue, not evidence generation failure; manual download is a fallback. Exported case artifacts and Cortex Brain bundles can contain restricted data. Audit and KCS report metadata include reuse reasons, source/Case Chat IDs and evidence/TACO hashes. Treat these as internal operational logs, not customer-facing content.

## Release validation

```bash
node --check src/xsup-auditor-v2.js
node --check src/kcs-generator-v2.js
node tools/sync-shared-blocks.js --check
node tools/build-dist.js
node tools/build-dist.js --check
node tests/test_installer.js
node tests/test_documentation.js
node tests/test_taco_url_scope.js src/xsup-auditor-v2.js
node tests/test_taco_url_scope.js src/kcs-generator-v2.js
node tests/test_direct_kcs_primary.js
node tests/test_v2_adapter.js
node tests/test_v2_apps.js
node tests/test_v2_ui_smoke.js  # optional jsdom, may skip
```

Also live-test on an authorized TACO case: new/old Case Chat detection, second Auto reuse without a POST, a deliberately fresh run, API error visibility, KCS source/SME controls, actual browser downloads, independent tool launch and cross-tool cap. **Do not infer live authorization/CI completion from unit tests alone.**
