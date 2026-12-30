# Knowledge Quality and Publication Safety — KCS v2.2.5

**Start here:** [Install XSUP Auditor & KCS Generator](../Install_XSUP_Auditor_and_KCS_Generator.html) · [README](../README.md) · [Release Notes](../RELEASE_NOTES.md)

**Every generated article is an internal draft, even if the automated quality verdict is `PASS`.** A human SME and authorized publisher must approve it for customer use or Salesforce Knowledge publication.

## Workflow

```text
Current TACO + original case evidence + optional compatible v2.2.4 Audit
    → Existing Salesforce Knowledge/content match and mergeability decision
    → Draft KCS Case Chat (CREATE / UPDATE_EXISTING / NO_KCS)
    → Independent Quality Case Chat (structured JSON REVIEW_ITEMS)
    → Deterministic checks / public exposure controls
    → At most one bounded repair if FAIL, malformed review, errors or blockers
    → Internal HTML report, SME clean copy (only if gate allows)
    → Independent Cortex Brain / Product/Engineering SME validation
    → Human editorial and publication approval
```

## Existing knowledge and duplication

KCS Case Chat is instructed to look for existing Salesforce Knowledge articles, compare symptoms, cause and resolution, and recommend `UPDATE_EXISTING` when the existing article can absorb the information. CREATE needs a distinct reusable gap; `NO_KCS` is appropriate for already-documented, one-off or non-durable knowledge. A human must verify the article and source link; this is **not a dedicated exhaustive Salesforce Knowledge API search**.

## Article-first report

The v2.2.5 HTML displays the article **once**, with `[R#]` source links and inline callouts. A visible **INTERNAL DRAFT — SME VALIDATION REQUIRED** banner appears under the title. An eligible draft has **Copy Clean KCS (SME draft)** and **Download Clean KCS (.md)** actions without repeating the entire article on screen. Lower sections include distinct review findings, Source References, and collapsed **Internal Notes — TAC only**, **Audit decision used**, **Processing & Reuse History**, evidence and full Case Chat.

## Quality verdicts and review items

- `PASS`: automated model criteria passed; human SME review is still required.
- `PASS_WITH_REVIEW`: model issued actionable SOURCE/VALIDATE/SME_REVIEW reminders; these **do not automatically block the SME clean-copy action**.
- `FAIL`, missing/invalid JSON verdict, deterministic publication errors or a `BLOCKER`: **disable clean-copy action** and require correction.
- Deterministic and model SOURCE reminders may refer to the same reference. The **display** consolidates overlapping reminders; internal checks remain unchanged. Citation Source References (R1, R2, etc.) are a separate count.

The KCS copy button is intended for **internal SME review**, not immediate publication.

## Evidence and public/private boundary

The model may rely on original Jira Engineering comments, Salesforce case evidence, maintained public docs and existing KCS. An AI/TACO summary is **not itself independent technical authority**. Ensure citations support their exact statements. Historical incidents do not prove current-release behavior; confirm product/version scope. Never publish TAC-only service names, customer/tenant names or unapproved internal URLs.

The clean copy strips internal source-marker notations, Source References and TAC-only notes and retains allowed public documentation links (e.g. `cortex-docs.paloaltonetworks.com`, `docs-cortex.paloaltonetworks.com`, public knowledge domains). Salesforce `lightning.force.com`/internal Jira/Confluence references remain TAC-only. Automated redaction may miss unusual customer data — **human verification is mandatory**.

## Executable material

For commands, API payloads, credentials, URL paths, request/response schemas, version numbers, side effects and schedules, seek maintained authoritative evidence. Validate exact runnable syntax and safety before copying into customer instructions. If no maintained public authority supports the claim, generalize, remove, or label it for SME review.

## Cortex Brain validation

At the bottom of the KCS HTML, use **Copy for Cortex Brain** or **Download for Cortex Brain (.md)**. The offline validation package includes a mandatory validation prompt and the original full proposed draft, source list and possibly TAC-only internal notes. Keep it in approved internal Cortex Brain and restricted storage. A reviewer should provide claim-by-claim correctness, source verification, precise fixes and a publication assessment (READY/CHANGES REQUIRED/BLOCK). Never treat the package as customer-safe or publication-approved.

The earlier v1 quality-process graphic is archived under `docs/legacy/` and does not describe this v2.2.5 flow.
