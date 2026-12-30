# Product Policies — v2 Auditor

**Start here:** [Install XSUP Auditor & KCS Generator](../Install_XSUP_Auditor_and_KCS_Generator.html) · [README](../README.md) · [Release Notes](../RELEASE_NOTES.md)

These are **XSUP retrospective candidate triggers** for the standalone **XSUP Auditor v2.2.4**, not a blanket rule for generating Knowledge. The independent KCS Generator accepts XSUP or SFDC cases regardless of retrospective eligibility. The tool reviews **only the Support-owned fields applicable to the selected product profile**.

## XDR / XSIAM

- **Candidate trigger:** current `Resolution = Functions as designed`.
- **Reviewed field:** Resolution.
- Without the actual saved Resolution value, a Technical Assessment can suggest an evidence-backed candidate but cannot verify a mismatch or eligibility. No automatic Jira update.

## XSOAR

- **Candidate trigger:** `Fix Type = None` **or** `Fix Type = Functions as designed` **or** Flag/Label contains `session_candidate`, case-insensitively (`Session_candidate` and `SESSION_CANDIDATE` match).
- **Reviewed fields:** only the triggering Fix Type and/or Flag/Label. Resolution/RCA are not normally part of this product retrospective profile.

## Cortex Cloud

- **Candidate trigger:** actual `Resolution` equals **Duplicate**, **Not a Bug**, **Environment/Config issue**, **Invalid**, **Functions as designed**, **Works as Implemented**, or **Non Issue**; **OR** actual `RCA` includes **User Error**.
- **Reviewed fields:** Resolution when a Resolution trigger applies; RCA when its trigger applies; both if both apply. Fix Type and Flag/Label are not normal Cortex Cloud retrospective fields.
- The **RCA field is multi-select** (up to two distinct allowed values in the generated field assessment). A **RCA Category** is not a substitute for the actual RCA field. Valid RCA category choices include `Configuration Issue`, `User Error`, `3rd Party Integration/Vendor`, and exact `Moved to RFE`; use the current supported Jira schema as implemented in source, not guessed labels.
- **Boundary:** `Configuration Issue` relates to missing/incomplete/mismatched configuration; `User Error` describes incorrect manual user/admin action. `3rd Party Integration/Vendor` should not be inferred from every customer-side event. SME verification and case evidence decide when multiple categories are justified.

## Two evidence modes

- **Technical Assessment (default, no saved Jira TSV):** Case Chat assesses the technical fit of candidate values. Report labels them **ASSESSED** and **Saved Jira value not verified**. Do not paste unverified `Set` instructions into Jira.
- **Saved-field comparison (TSV provided):** compare supplied current values with the recommended values and eligible trigger rules. The reviewer must verify that pasted fields are the current saved Jira state.

## Product selection and safeguards

TACopilot investigation product has high priority, with structured case evidence also contributing. Ambiguous/low-confidence results are reviewed or overridden manually. Product choice and evidence affect reuse eligibility. The tool must never silently treat `Deferred`/`Defer` as an allowed Resolution recommendation.
