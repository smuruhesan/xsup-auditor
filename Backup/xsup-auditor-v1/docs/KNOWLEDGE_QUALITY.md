# Knowledge Quality

This document applies to retrospective-generated Knowledge and direct KCS mode in the **v1.0 Initial Team Release**.

The goal is:

> Generate a useful draft quickly, make uncertainty visible, independently validate technical claims, and keep publication decisions with the human reviewer.

The workflow can produce:

- KCS Draft
- KCS Update Proposal
- Admin/Tech Guide Update Proposal
- Runbook Draft
- Known Issue / Release Note Draft

**Direct KCS mode produces a KCS-family artifact only** (a new draft or an existing-KCS update proposal). The other Knowledge artifact types are selected by the retrospective Audit workflow.

It does **not** automatically publish Knowledge.

## How the tool decides what Knowledge to generate

### Audit + Knowledge

The retrospective Audit reviews the case's original Jira/Engineering and Salesforce evidence, current TACO context, and available related knowledge. It assesses knowledge worthiness and chooses the **primary Knowledge action**, with a separate secondary destination only when justified. Supported actions include CREATE KCS, UPDATE EXISTING KCS, Admin/Tech Guide, Runbook, Known Issue / Release Note, or no action.

The **validated Audit decision controls the downstream destination**. For example, if the Audit selected CREATE KCS but subsequent drafting suggests UPDATE EXISTING KCS, the workflow flags a routing conflict for review rather than silently changing the validated Audit route. The Audit path can produce its explicitly selected primary and secondary artifacts; it does not inject an unrequested companion KCS.

### Direct Generate KCS / KCS only

Direct KCS **skips the retrospective review of Support-owned Jira fields and secondary Knowledge destination selection**. It still gathers or reuses a usable TACO investigation and relevant Jira/SFDC evidence, identifies the product, and asks Case Chat to prepare reusable KCS content.

For its initial **Direct KCS Evidence Basis**, the script uses the first available technical conclusion in this order:

1. `verified_conclusion`
2. `result.rca`
3. `final_report`
4. `result.guidance`
5. A generic placeholder if none of the above is available

This is the initial *technical anchor*, not a deterministic topic-ranking algorithm. Case Chat is instructed to inspect the broader current investigation context, case/Engineering history, existing Salesforce Knowledge, and relevant maintained documentation. The resulting focus depends on the available evidence and model assessment.

Direct mode initially requests **CREATE KCS**. After actual content comparison with a relevant existing Salesforce KCS, it may reconcile the result to **UPDATE EXISTING KCS** when the existing article meaningfully covers the issue and can be expanded. The generated update proposal must identify a specific existing article by title and ID/link; title similarity alone is not sufficient. If candidate content cannot be inspected, the tool should not invent an update target; the prompt instead directs it to produce a new draft with an explicit coverage-validation REVIEW.

Where substantial overlap exists, **UPDATE is the default**. A reviewer may explicitly choose **Create New KCS Anyway** in direct mode. The new draft must retain the related existing KCS reference and undergo scope/duplication review before publication.

### When one XSUP/SFDC discusses multiple issues

**Current v1.0 behavior:** Direct KCS generates **one primary KCS-family artifact per selected XSUP/SFDC job**, not automatically one KCS for every independently discussed issue. The script does not include a dedicated step to enumerate all separate issues, rank them, or let the reviewer select among multiple topics before generation.

The TACO conclusion and source evidence guide the model's chosen focus. If a case contains unrelated issues, the generated article may focus on one issue or combine related findings; **the tool does not guarantee that it will select the issue the reviewer intended or cover every issue**. Review the article's title, Symptoms/Task, Applies To, technical conclusion, and source support to ensure that it is coherent and corresponds to the desired topic. Do not treat unrelated symptoms as one confirmed cause merely because they occur in the same case.

If the article's scope is wrong or mixed, **do not publish it as-is**. Use the existing reviewer/SME validation process, correct the scope, or regenerate and review the output as appropriate. Automated multi-issue discovery and per-topic selection are **future enhancements**, not v1.0 features.

## Quality workflow

```text
Audit-selected Knowledge basis OR Direct KCS basis
             ↓
1. Generate enriched draft / proposal
             ↓
2. Independent Knowledge quality review
             ↓
3. Deterministic checks
             ↓
4. One evidence-bounded repair when appropriate
             ↓
5. Deterministic checks again
             ↓
Final artifact readiness: READY / DRAFTABLE / NOT READY
             ↓
Claim-level REVIEW / REVIEW CURRENTNESS / BLOCKER, as applicable
             ↓
SME / Cortex Brain validation
             ↓
Human publication/editorial review
```

**Readiness and review annotations are different concepts.** `READY`, `DRAFTABLE`, and `NOT READY` describe the draft's evidence/readiness assessment; `REVIEW`, `REVIEW CURRENTNESS`, and `BLOCKER` mark specific validation concerns. Neither a successful generation nor automated `READY` constitutes approval to publish.

## Evidence discipline

TACO, Case Chat and XSUP Auditor output are derived analysis and workflow artifacts.

Material technical claims should trace to underlying evidence such as:

- maintained product documentation;
- existing Salesforce KCS;
- original Jira/Engineering evidence;
- original Salesforce case evidence;
- applicable maintained internal guidance.

Historical cases/Jira/Confluence can remain useful context but do not automatically prove current-release behavior.

Derivative/AI evidence is a publication blocker only when it is effectively the sole material authority for a reusable claim. Stronger original/maintained authority should be attached when available.

## Existing Knowledge and duplicate prevention

A new KCS is not justified merely because no exact article title exists.

The workflow evaluates:

1. Knowledge worthiness.
2. Existing Salesforce KCS candidates.
3. What existing material already covers.
4. The remaining reusable gap.
5. Whether the gap can be merged into the existing article.
6. Whether another destination is better (in the retrospective Audit workflow).

When an identified Salesforce KCS has meaningful coverage:

- **UPDATE is the default when the missing content can be absorbed cleanly.**
- **CREATE requires an explicit DISTINCT-scope justification** showing that merging would materially confuse or over-broaden the existing article.

Direct KCS may return an update proposal instead of the initially requested new draft; the Audit-led route is not silently changed after Audit validation. Direct KCS also supports the explicit, reviewer-selected separate-new-KCS override described above.

Related product docs, Confluence, prior cases, Jira and runbooks are preserved as related knowledge but are not mislabeled as Salesforce KCS.

## Source references

Generated KCS artifacts use claim-level `[R#]` references and a canonical **Source References** section.

Salesforce Knowledge links are normalized before rendering so only a canonical `Knowledge__kav/<article-id>/view` URL is used for the article link.

## Public content vs Internal Notes — TAC Only

The public article body should contain supported reusable customer/TAC guidance.

Privileged or unstable implementation details should be generalized or routed to:

**Internal Notes — TAC Only**

Examples include backend-only:

- service/listener/job/worker identifiers;
- feature flags;
- internal policy identifiers;
- privileged implementation mechanics.

Exact internal details can remain available to SMEs/Cortex Brain for validation without automatically becoming public product guarantees.

## Runnable content

Commands, XQL/SQL, API requests and configuration values receive additional validation.

The classifier distinguishes:

- runnable CLI/PowerShell/CMD/BAT;
- XQL/query content;
- API request routes/payloads;
- configuration/registry values;
- read-only output/API responses/schema examples.

Read-only JSON output should not be treated as executable configuration simply because nearby prose describes an API request.

## Review states

Generated artifacts can surface claim-level:

### ⚠ REVIEW

A material technical claim, command, configuration, source, scope or operational detail requires validation.

### ⚠ REVIEW CURRENTNESS

Historical/non-authoritative evidence materially supports a reusable claim and current applicability must be confirmed.

### ✕ BLOCKER

A material issue prevents the draft from being treated as publication-ready.

Typical blocker causes include:

- unsupported material claim;
- sole reliance on derivative/AI authority;
- unsafe exact runnable content without adequate authority;
- unresolved routing/source/context problem;
- material publication-boundary issue.

A BLOCKER is not the same as a generation failure. The draft is preserved so the reviewer can resolve the issue.

### Artifact readiness

- **READY:** The automated checks did not identify a material validation requirement under their applicable rules. Human review remains mandatory.
- **DRAFTABLE:** A useful draft is available but material validation is still required.
- **NOT READY:** The available evidence, structure, or quality assessment cannot support treating the artifact as ready. Review the displayed reasons; a NOT READY indication must not be mistaken for automatic publication approval.

## Bounded repair

The tool can run one controlled repair pass for issues that can be corrected without inventing facts.

Repair must not invent:

- diagnosis;
- product behavior;
- commands;
- APIs;
- fields/datasets;
- UI paths;
- version scope;
- timing guarantees;
- Engineering confirmation.

## Cortex Brain independent validation

Every downloaded KCS-family HTML includes a small **SME Validation Tools** section at the very bottom.

### Copy for Cortex Brain

Copies a paste-ready validation payload.

### Download for Cortex Brain

Downloads the same payload as Markdown.

Both actions use the same validation payload.

The payload includes:

- **MANDATORY VALIDATION — NOT PUBLICATION READY**
- standardized independent-validation instructions;
- clean proposed KCS content;
- Internal Notes — TAC Only when present;
- Engineering/investigation context when included in the KCS;
- claim-level `[R#]` references;
- Source References.

The payload excludes:

- XSUP Auditor REVIEW/BLOCKER UI;
- reviewer-choice cards;
- quality-control callouts;
- report-control metadata.

Cortex Brain is instructed to independently classify material issues and return:

- `CORRECT`
- `INCORRECT`
- `OUTDATED`
- `UNSUPPORTED`
- `INCOMPLETE`
- `REQUIRES SME CONFIRMATION`

and a final:

- `READY`
- `CHANGES REQUIRED`
- `BLOCK`

assessment.

## Publication boundary

Generated KCS content must not be copied into Salesforce Knowledge, sent to customers, or treated as authoritative until the relevant technical validation and normal human publication review are complete.

Even an automated READY state does not mean auto-approved or auto-published.

## Pilot note

The v1.0 team release intentionally favors conservative review behavior.

Minor false-positive REVIEW/BLOCKER classification or dashboard wording differences can be refined from team feedback. The detailed downloaded artifact plus SME/Cortex validation remains the publication-safety boundary.

For KCS-only step-by-step instructions, see [KCS-Only User Guide](KCS_ONLY_GUIDE.md). For the overall application, see [README](../README.md).
