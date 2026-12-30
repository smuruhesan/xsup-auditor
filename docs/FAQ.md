# FAQ — v2 Standalone Tools

**Start here:** [Install XSUP Auditor & KCS Generator](../Install_XSUP_Auditor_and_KCS_Generator.html) · [README](../README.md) · [Release Notes](../RELEASE_NOTES.md)

## Where do I install them?
Use repository-root **`Install_XSUP_Auditor_and_KCS_Generator.html`**, opened as a rendered local HTML file or on an approved hosting site. Show Chrome bookmarks bar and drag **two independent green buttons**: Auditor v2.2.4 and KCS Generator v2.2.5. If dragging is blocked, manually create a bookmark using the **Copy bookmark URL** control (full `javascript:` URL). Install only in accordance with browser policy.

## Does updating GitHub update my bookmarks?
**No.** Each bookmarklet contains an embedded snapshot of the JavaScript. Reopen the newly generated `Install_XSUP_Auditor_and_KCS_Generator.html` and replace both bookmarks as applicable.

## Can I run only KCS or only Audit?
**Yes.** The tools are separate, but can run together on the same authenticated `/taco` tab without UI ID collisions. KCS can reuse a validated compatible Audit or fall back to original case evidence and TACO.

## What does Auto reuse?
It checks TACO freshness, case/product/engine/investigation context, reuse schema and report/evidence fingerprints. Auditor accepts compatible v2.2.3/v2.2.4 Audit generation; KCS v2.2.5 can reuse compatible KCS v2.2.3/v2.2.4/v2.2.5 and Auditor v2.2.3/v2.2.4. New evidence can require fresh generation. Backend TACO release version is not independently verified.

## How do I force a fresh result?
Use **Rerun Audit Only** or **Rerun KCS Only** for new Case Chat output while retaining usable TACO. **Fresh TACO + …** refreshes TACO and downstream analysis. `Auto` is the reuse path.

## Does the tool modify ticket fields or publish KCS?
**No.** Audit field values are candidates unless verified against current saved Jira values; Knowledge is always an internal draft requiring SME validation and manual publication.

## What does the Parallel Workers selector mean?
Worker options 2/5/10/All allow parallel read/preflight/TACO work. **Only two simultaneous Case Chat generations are permitted across both bookmarklets in the same tab.**

## Does KCS check existing articles and prefer UPDATE?
The KCS Case Chat prompt searches available Salesforce Knowledge and related product guidance, comparing content match and mergeability; UPDATE EXISTING is preferred for a strong/partial matching article. CREATE is allowed for a distinct reusable gap; NO KCS when unwarranted. The model's search is not independently exhaustive; confirm the existing article and chosen action before publication. Related Jira/Confluence docs do not automatically equal an existing Salesforce KCS.

## What does PASS_WITH_REVIEW mean?
Quality review returned a useful draft but identified validation/source/SME reminders. The **clean SME draft can be copied only if no actual deterministic errors or BLOCKER items remain and the JSON review is valid**. Neither PASS nor PASS_WITH_REVIEW means publication approval.

## Why does the report show fewer review items than raw Case Chat?
KCS v2.2.5 consolidates overlapping deterministic and model SOURCE reminders in the displayed summary while retaining underlying checks. Source reference count (R1–R5, etc.) counts distinct cited sources, not review issues.

## Is “Not in TACO-retrieved index” proof a link is wrong?
No; it only means the URL was not among URLs retrieved by that TACO response. Independently verify reachability and technical content.

## What is the Cortex Brain export?
An internal validation package containing the draft, references and potentially TAC-only context, plus instructions for independent SME checking. **Do not send it to customers.**

## Why didn't my HTML download appear?
Automatic download means the browser click was requested, not that disk storage was confirmed. Check Downloads, download prompts, Save Folder permissions and any manual fallback link. See [Troubleshooting](TROUBLESHOOTING.md).
