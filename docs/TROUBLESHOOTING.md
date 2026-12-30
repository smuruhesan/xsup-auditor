# Troubleshooting — v2 Auditor and KCS Generator

**Start here:** [Install XSUP Auditor & KCS Generator](../Install_XSUP_Auditor_and_KCS_Generator.html) · [README](../README.md) · [Release Notes](../RELEASE_NOTES.md)

This guide applies to Auditor **v2.2.4** and KCS Generator **v2.2.5**. Capture sanitized console and Processing & Reuse History details before reporting problems.

## Installer button cannot be dragged

Open the rendered local `Install_XSUP_Auditor_and_KCS_Generator.html`, not a GitHub source preview. Show the Chrome bookmarks bar (`⌘ Shift B` or `Ctrl Shift B`) and drag the green bookmarklet button. For manual installation choose **Copy bookmark URL**, create a new bookmark and paste the complete `javascript:` URL into its URL field. If corporate policy strips bookmarklet URLs, use an approved DevTools Snippet or ask IT — **do not bypass managed browser controls**.

## Bookmark runs the wrong or old version

The bookmarklet contains JavaScript embedded at install time, so GitHub source updates do not update existing bookmarks. Rebuild `Install_XSUP_Auditor_and_KCS_Generator.html` via `node tools/build-dist.js`, replace the old bookmark and install again. Check the version in tool header or HTML footer. Auditor is 2.2.4; KCS is 2.2.5.

## Bookmark does not open the tool

Sign into `https://taco.paloaltonetworks.com:3009/taco/` first. The exact origin, port and `/taco` path are required. Opening from the installer itself is not supported. Re-clicking an already running tool should reveal it rather than duplicate its UI.

## Load shows an unresolved SFDC or product

Select the correct Salesforce case or provide a supported paired XSUP/SFDC ID. Verify product from original evidence and override only where justified. A single unresolved row should not force all other rows to fail. Load performs preflight; Run initiates generation.

## Why is the job queued while others run?

Workers can be 2/5/10/All for preflight/TACO, but **two Case Chat generations maximum** are shared across both tools on the same tab. Queued jobs resume as a slot becomes free. Stop All requests local cancellation but does not guarantee backend task termination.

## Auto reused a result I expected to be new

Check the **Processing & Reuse History** section. Reuse requires matching contract/schema, source/evidence and TACO report fingerprints, product, case and engine/investigation. For a fresh Case Chat choose **Rerun Audit Only** or **Rerun KCS Only**; for fresh TACO choose **Fresh TACO + …**. A UI-only KCS v2.2.5 change intentionally accepts compatible v2.2.3/v2.2.4 KCS responses.

## Auto generated fresh output when I expected reuse

Inspect the report's rejection reason, latest original evidence timestamp, TACO signature and metadata version. Auditor reuses compatible v2.2.3/v2.2.4 Audit contracts; KCS v2.2.5 recognizes specified compatible generation versions. Any changed case evidence or report may legitimately invalidate reuse.

## HTTP 422 or Case Chat failure

Record which pass failed (Audit, KCS Draft, Quality, Repair), case context safely, timing and the backend error. The shared adapter has one alternate `investigation_id` type retry for certain 422 failures; repeated 422 indicates an incompatible or rejected request, not an excuse to force repeated POSTs. Never post raw tokens/headers or customer notes publicly.

## KCS says PASS_WITH_REVIEW or Clean Copy is unavailable

PASS_WITH_REVIEW means **human SME review required**. Clean SME copy may be available if JSON review is valid and there are no deterministic errors or BLOCKER items. FAIL, missing verdict, malformed items or hard privacy checks block clean copy. Internal HTML remains available to investigate. Source references and review findings count different things; some SOURCE reminders are consolidated for display.

## KCS CREATE when an existing article might exist

Case Chat is prompted to compare Salesforce Knowledge and decide UPDATE_EXISTING for mergeable coverage, CREATE for distinct gaps, NO_KCS for non-durable/already-covered topics. Searches are not independently exhaustive. Open linked existing articles and ask an authorized SME to confirm CREATE/UPDATE before publishing. The Auditor knowledge signal is not a final KCS decision.

## The file did not save / download appears missing

Auto-Download requests a Chrome browser download but does not certify write success. Check Chrome Downloads and prompts, Save Folder support/permission, manual **Download HTML** and **Download All (ZIP)**. In the KCS HTML use **Download Clean KCS (.md)** only for an eligible internal SME draft; **Download for Cortex Brain (.md)** includes confidential internal validation material.

## Generated content is technically doubtful

Use original Jira/Engineering, Salesforce and maintained product documentation. Confirm exact commands/API schemas, scope and actual saved Jira fields. Treat Case Chat output as derived analysis and retain internal-only information only in approved internal channels.
