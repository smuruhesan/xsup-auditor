# Security & Usage — Standalone v2 Bookmarklets

**Start here:** [Install XSUP Auditor & KCS Generator](../Install_XSUP_Auditor_and_KCS_Generator.html) · [README](../README.md) · [Release Notes](../RELEASE_NOTES.md)

**Internal, unofficial APAC Cortex TAC tools:** Auditor v2.2.4 and KCS Generator v2.2.5. Use them only where existing enterprise policy permits authenticated TACopilot scripts and approved local file storage.

## Access and code distribution

The v2 bookmarklets run inside the current authenticated browser session, on the exact `https://taco.paloaltonetworks.com:3009` origin under `/taco`. The installer (`Install_XSUP_Auditor_and_KCS_Generator.html`) includes both JS sources **inline as encoded `javascript:` bookmark URLs**, so it works offline and makes no remote code fetch. Downloaded/installable source is readable; users must trust their approved internal repository and verify source changes before distribution. Do not bypass CSP, DLP, authentication or managed-browser restrictions.

## Confidential data

Case inputs may contain Jira, Salesforce, TACO and Engineering evidence, customer identifiers, internal links, attachments and support history. **Full Audit/KCS HTML reports, downloaded ZIPs, Case Chat content and Cortex Brain validation packages must be considered internal and potentially customer-sensitive.** The clean KCS draft is separately sanitized but not guaranteed to remove all identifiers or unsupported claims; manual review is mandatory before broader use.

## What the tool does not do

It does **not** modify Jira, Salesforce or Engineering records; post Review Paste automatically; publish Knowledge; upload generated reports to GitHub; or grant approval/certification. User control and publication responsibility remain external.

## Storage and source control

Automatic browser download is not a confirmed save. Select only an approved destination; keep restricted reports out of a public repo. Use GitHub for source, generic docs and approved sanitized fixtures — not customer case exports, tokens, cookies, API keys, session captures, TACO dumps, Cortex Brain bundles or logs containing sensitive data. `.gitignore` is only a safeguard and **does not remove already tracked files**. Review `git status` and contents before every commit.

## SME / Cortex Brain workflow

`PASS` and `PASS_WITH_REVIEW` are automated review outcomes, not publication approval. Full HTML and Cortex Brain validation packages may include TAC-only and customer context, while public-body clean copy omits known internal sources. Use approved Cortex Brain/Salesforce/SME channels, verify each material claim and record human publication authorization separately.

## Incident reporting

Provide sanitized error codes, stage and version, not confidential case text or credentials. See [Support](../SUPPORT.md) and [Troubleshooting](TROUBLESHOOTING.md).
