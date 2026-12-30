# Support and Reporting

XSUP Auditor v2.2.4 and KCS Generator v2.2.5 are internal APAC Cortex TAC assistance tools, not formally supported Palo Alto Networks products. For help or defects, contact the designated internal tool maintainer through an approved channel.

When reporting a problem, include **sanitized** information: which bookmarklet and `APP_VERSION`, selected mode, XSUP/SFDC mapping without confidential data where possible, expected vs observed result, stage in the five-stage tracker, Case Chat ID, **Processing & Reuse History** reason, browser/download behavior and relevant console error (for example HTTP 422 with the request type and backend detail, not secrets).

For KCS, indicate whether the issue occurred in **draft**, independent **quality review**, optional **single repair**, deterministic checking, clean-copy publication gate or HTML/Markdown export. Distinguish model `PASS_WITH_REVIEW` from actual publication authorization. For installer problems, specify whether drag-and-drop, manual bookmark URL or DevTools Snippet failed.

Do not post customer case exports, internal Jira/SFDC evidence, Cortex Brain bundles, tokens, headers or personally identifying data to public GitHub issues. If repository CI fails, attach the sanitized test output and command.
