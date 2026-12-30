# XSUP Auditor & KCS Generator

**Two easy-to-use TACopilot tools for reviewing XSUP escalations and creating Knowledge-Centered Service (KCS) drafts.**

Built for the APAC Cortex TAC team, these tools run in your existing **signed-in TACopilot session** as Chrome bookmarks. No browser extension, local programming setup or separate login is needed. **[Get started — installer page](Install_XSUP_Auditor_and_KCS_Generator.html).**

## What can I do with them?

| Tool | Use it for | Output |
| --- | --- | --- |
| **XSUP Auditor v2.2.4** | Review an XSUP case, Engineering findings and product-specific Jira field decisions. | Retrospective Audit HTML, suggested Resolution/RCA and other applicable field values, evidence references and a **Review Paste** for Jira. |
| **KCS Generator v2.2.5** | Draft a new troubleshooting article or propose an update to an existing article. | **CREATE / UPDATE EXISTING / NO KCS** recommendation, article with review callouts, clean draft for SME review and a **Cortex Brain validation package**. |

You can run **either tool independently**. For a case that needs both, run the **Auditor first**, then the **KCS Generator**; the KCS tool can automatically use a compatible Audit decision.

> **Important:** These are internal decision-support tools. They **do not update Jira or Salesforce, post comments, or publish KCS articles**. Always verify recommendations before acting. KCS output is an **internal draft requiring SME validation**, even when the automatic quality check passes.

## 1. Install with the [XSUP Auditor & KCS Generator installer](Install_XSUP_Auditor_and_KCS_Generator.html)

The **[Install XSUP Auditor and KCS Generator](Install_XSUP_Auditor_and_KCS_Generator.html)** page is the recommended offline installer. It has **two green drag-and-drop buttons**, one for each bookmarklet.

1. **Download and extract** the repository ZIP to your computer.
2. Open the downloaded **[Install the tools](Install_XSUP_Auditor_and_KCS_Generator.html)** file in **Google Chrome**. You should see **XSUP Auditor v2** and **KCS Generator v2** installation cards. Open the rendered HTML file, **not** GitHub's source-code preview.
3. Show Chrome's **bookmarks bar**: **Mac:** `⌘ Shift B` · **Windows:** `Ctrl Shift B` (or Chrome menu → **Bookmarks and lists** → **Show bookmarks bar**).
4. **Drag** the green **XSUP Auditor v2** button onto the bookmarks bar. Then drag **KCS Generator v2** onto it. Install one or both. **Drag rather than click** the buttons on the installer page.
5. Sign in to [TACopilot](https://taco.paloaltonetworks.com:3009/taco/), then **click the saved bookmark** to open the tool inside TACopilot.

**If dragging is blocked:** Click **Copy Bookmark URL** in the installer, open Chrome **Bookmark Manager**, add a bookmark with the tool's name, and paste the entire copied `javascript:` URL into its URL field. Follow company browser policies; do not bypass restrictions. The installer also includes Copy/Download JavaScript options for approved DevTools Snippets usage.

**When upgrading:** Installed bookmarks contain a snapshot of their version. After a release, reopen the updated **[Install the tools](Install_XSUP_Auditor_and_KCS_Generator.html)** and replace the old bookmarks. Updating files on GitHub alone **does not** update an installed bookmark.

More detail: [User Guide — Installation](docs/USER_GUIDE.md).

## 2. Run an XSUP Audit

1. Open TACopilot and click **XSUP Auditor v2** from your bookmarks bar.
2. Enter an XSUP number, such as `XSUP-12345`, and click **Load**. For a batch, enter one case per line.
3. Check the matched **Salesforce case** and **product**. Resolve any selection prompts.
4. Keep **Auto (Smart Reuse)** selected for a normal run, then click **Run** for one case or **Run All** for the batch.
5. Review the generated Audit: technical conclusion, suggested Jira fields, supporting references and **Review Paste**.
6. **Check the actual saved fields in Jira** before updating anything or posting the Review Paste yourself.

The Audit recommends field values; it cannot confirm that a saved Jira value needs changing unless that value is available for comparison. For product-specific rules and saved-field TSV input, see [Product Policies](docs/PRODUCT_POLICIES.md) and the [User Guide](docs/USER_GUIDE.md).

## 3. Generate a KCS draft

1. In TACopilot, click **KCS Generator v2**. You can start with an **XSUP number** or **Salesforce case number**; an Audit is optional.
2. Enter the case, click **Load**, confirm the details and choose **Run** (or **Run All**).
3. Review the recommendation: **CREATE**, **UPDATE EXISTING**, or **NO KCS**. The generator considers existing Salesforce Knowledge and related documentation and prefers updating a suitable existing article. **You must verify the search and proposed match**; existing-article discovery is not guaranteed to be exhaustive.
4. Read the **KCS article with review callouts** and the listed source, validation and SME findings.
5. If allowed by the quality gate, use **Copy Clean KCS (SME draft)** or download its Markdown file. Use **SME Validation Tools** to send the review package to Cortex Brain through an **approved internal workflow**.
6. Obtain technical/source validation and publication approval through your normal process. **Do not send the complete HTML report or Cortex Brain package to customers**; they can contain confidential TAC-only context.

More detail: [Knowledge Quality and publication safeguards](docs/KNOWLEDGE_QUALITY.md).

## 4. Which mode should I choose?

| Mode | When to use it |
| --- | --- |
| **Auto (Smart Reuse)** | **Recommended.** Reuses compatible, current TACO and Case Chat results when possible. |
| **Rerun Audit Only / Rerun KCS Only** | Creates a fresh Audit or KCS Case Chat response while keeping usable TACO analysis. |
| **Fresh TACO + Audit / Fresh TACO + KCS** | Starts a fresh TACO investigation and regenerates the selected output. |

**Downloads:** Reports can download automatically, or use **Download HTML** / **Download All (ZIP)**. Check Chrome's Downloads folder: automatic download requests do not guarantee a file was saved.

**Parallel runs:** Workers can run multiple cases, but Case Chat generation is limited to **two simultaneous requests across both tools in the same tab**.

## 5. Help and detailed documentation

| Read this | For more information about |
| --- | --- |
| [User Guide](docs/USER_GUIDE.md) | Installation, case inputs, dashboard, running jobs and downloads. |
| [FAQ](docs/FAQ.md) | Common questions about Auto reuse, KCS decisions and quality results. |
| [Product Policies](docs/PRODUCT_POLICIES.md) | XDR/XSIAM, XSOAR and Cortex Cloud retrospective eligibility and Jira fields. |
| [KCS-Only Workflow Guide](docs/KCS_ONLY_GUIDE.md) | Using the KCS Generator independently, without running an Audit first. |
| [Knowledge Quality](docs/KNOWLEDGE_QUALITY.md) | Existing-article checks, review items, publication gate and Cortex Brain validation. |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | Bookmark issues, failed cases, TACO/Case Chat errors and missing downloads. |
| [Security & Usage](docs/SECURITY_AND_USAGE.md) | Handling sensitive customer data and internal report sharing. |
| [Release Notes](RELEASE_NOTES.md) | What's new and which versions to install. |
| [Technical Guide](docs/TECHNICAL_GUIDE.md) · [Validation Checklist](docs/VALIDATION_CHECKLIST.md) | Maintainer setup, architecture, tests and release checks. |
| [Support](SUPPORT.md) · [Disclaimer](DISCLAIMER.md) | Reporting problems and understanding tool limitations. |

**For maintainers:** The distribution builder, integrity tests and current verification status are documented in the [Technical Guide](docs/TECHNICAL_GUIDE.md), [Release Notes](RELEASE_NOTES.md) and [Final QA Report](FINAL_QA_REPORT.md). The friendly installer is the source to distribute; `index.html` remains an identical compatibility alias.

**Need help?** If a bookmark does not open, first check that you are on a signed-in `https://taco.paloaltonetworks.com:3009/taco/` page. Use the [Troubleshooting Guide](docs/TROUBLESHOOTING.md) and share only sanitized error information through your approved internal support channel.

---

**Current releases (30 December 2026):** XSUP Auditor **v2.2.4** · KCS Generator **v2.2.5**. The shared TACopilot adapter is `vnext-2.2.2`. The previous combined v1 tool is retained in the repository only as a legacy reference.
