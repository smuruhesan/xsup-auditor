# KCS-Only User Guide

**XSUP Auditor & KCS Generator — v1.0 Initial Team Release (internal pilot)**

Use this guide when your objective is **generating a KCS article or an update proposal**, without performing the retrospective XSUP Audit. You do not need to use the Audit workflow to run Direct Generate KCS.

The tool runs within an authenticated TACopilot page using your existing session. It supports **XDR/XSIAM, XSOAR, and Cortex Cloud**.

> Generated Knowledge is a **draft/proposal**, not approved Salesforce Knowledge. SME/Cortex Brain validation and normal human publication review are mandatory.

## Quick start: Generate KCS only

1. Install the bookmark using the [Bookmark Installer](../dist/XSUP_Auditor_Bookmark_Installer.html), following the main [README](../README.md). Or use the approved Direct JS / DevTools Snippet route.
2. Open an authenticated page under `https://taco.paloaltonetworks.com:3009/taco/` and launch **XSUP Auditor & KCS Generator**.
3. Enter the intended XSUP or supported SFDC case reference, then click **Load as KCS Only**. This prepares the jobs; it does **not** start generation.
4. Check the staged rows: confirm the case, linked SFDC number, product, and **KCS only** workflow. Select an applicable **Run Mode** (Automatic reuse or an available explicit Regenerate option).
5. Select the jobs you want to run and click **Run Selected**.
6. Review the **Knowledge Artifact** result and any generated KCS Draft or Existing KCS Update Proposal. Confirm its actual topic, scope, evidence, and existing-KCS reference before saving or reusing it.
7. Save the standalone `.html` artifact through browser Downloads or an approved selected folder. Use the individual artifact download or the available consolidated download option as needed. Confirm the file exists and opens correctly.
8. Use **SME Validation Tools** at the bottom of the downloaded HTML to copy/download the mandatory Cortex Brain validation payload. Resolve REVIEW/BLOCKER items and follow the normal human publication process.

For users who already loaded the job under another workflow, the dashboard's **KCS only** selection provides the dedicated route where selectable.

## What Direct Generate KCS actually does

**Direct KCS skips:** retrospective Support-owned Jira field review and selection of non-KCS secondary artifact destinations.

**Direct KCS still does:** resolve/verify the case context, identify the product, use/reuse a usable TACO investigation, collect relevant original Jira/SFDC evidence, request KCS content, compare available existing Salesforce KCS content, and apply the Knowledge quality checks.

It initially creates a **Direct KCS Evidence Basis** anchored in the best available TACO technical conclusion (verified conclusion, RCA, final report, or guidance, in that order). Case Chat is then instructed to consult the broader native investigation and supporting sources. The model—not a deterministic JavaScript topic selector—decides the drafting focus from that information.

## Will it generate more than one KCS for a case with multiple issues?

**No, not automatically in v1.0.** Each selected XSUP/SFDC Direct KCS job requests **one primary KCS-family artifact**. The generator does not enumerate all independent issues or ask you to pick one of multiple topics first.

If a case includes multiple unrelated problems, check the generated title, Symptoms/Task, technical conclusion, and reference evidence carefully. It may focus on only one issue or merge related context. **Do not assume all case issues were covered** or that a particular issue was chosen according to a fixed ranking rule.

If the wrong topic was selected or unrelated issues were combined, correct/regenerate the draft and obtain SME review before publication. Automated multi-issue discovery and per-topic selection are not part of the current release.

## How CREATE versus UPDATE is decided

1. The dedicated flow initially requests a **new KCS draft**.
2. Case Chat is instructed to inspect relevant existing Salesforce KCS candidates by their **actual content**, comparing symptoms/task, cause/meaning, checks, resolution/action, and verification.
3. If an existing article covers the same reusable issue and can absorb the gap, **UPDATE EXISTING KCS is the default**. The result should identify the target article and deliver a reviewable update proposal.
4. A separate CREATE draft is appropriate when the proposed topic has a materially distinct scope or an existing article cannot be safely treated as an update target. Unverified existing coverage requires visible REVIEW; the tool must not invent an existing article ID or claim the search is exhaustive.
5. If the tool recommends UPDATE but a genuinely distinct standalone article is needed, direct mode offers **Create New KCS Anyway**. The separate draft must reference the related existing KCS and undergo duplicate/conflict review.

**Important:** This CREATE-to-UPDATE reconciliation is allowed in **Direct KCS**. In **Audit + Knowledge**, the validated Audit destination remains authoritative; a later contradictory suggestion is flagged rather than silently changing the Audit route.

## Understand the results

| Display or output | What it means |
|---|---|
| **KCS Draft** | A proposed new article, still subject to validation and publication review. |
| **KCS Update Proposal** | A proposed update to an identified existing Salesforce KCS. |
| **READY** | Automated readiness assessment; **not** human publication approval. |
| **DRAFTABLE** | Useful draft with outstanding validation. |
| **NOT READY** | Material evidence, quality, or publication-readiness concerns require review. |
| **REVIEW / REVIEW CURRENTNESS** | Specific claim, scope, technical detail, or source-currentness check required. |
| **BLOCKER** | Material issue must be resolved before publication. |
| **Download/save needs attention** | File-delivery issue; distinguish it from the quality status of the article. |

The interface may show a successful Knowledge generation even when one of the delivery actions needs attention. Confirm that the actual standalone HTML was saved.

## Evidence and technical validation

Material technical claims must be linked to real support evidence using `[R#]` and the **Source References** section. Case Chat and TACO summaries are derived analysis and are not sufficient authority on their own. Check current product/version applicability, commands, API routes, configuration values, and any conflict between Engineering history and current documentation.

Use **Internal Notes — TAC Only** for necessary privileged implementation context rather than automatically publishing internal backend identifiers in the public KCS body.

Each downloaded KCS-family HTML includes **Copy for Cortex Brain** and **Download for Cortex Brain**. That payload is marked **MANDATORY VALIDATION — NOT PUBLICATION READY**.

## Reuse and regeneration

**Automatic — reuse valid KCS** can reuse an existing compatible/current result when evidence and reuse conditions permit. An explicit **Regenerate** option requests fresh generation for the selected stage. Regenerating TACO is a separate, explicit choice unless no usable TACO is available. If current Jira/SFDC evidence has changed, stale downstream KCS output should not be accepted as current.

## Saving and sharing

- **Browser Downloads** is the default; optionally use **Choose Folder** where Chrome supports it and organizational policy permits.
- A standalone HTML artifact is the normal per-KCS output. A consolidated Knowledge ZIP is an optional batch export rather than the required format for each KCS.
- Check the downloaded file actually exists and opens on your Mac or Windows workstation; an interface message that delivery was initiated is not proof that the browser saved a file.
- Store/share case-related outputs only through approved internal channels. Do not publish drafts directly.

## Further reading

- [Knowledge Quality](KNOWLEDGE_QUALITY.md) — detailed selection, evidence, duplication, readiness, review, and publication rules.
- [Main README](../README.md) — installation and other workflows.
- [User Guide](USER_GUIDE.md) — full application usage.
- [Troubleshooting](TROUBLESHOOTING.md) — operational issues.
