# User Guide — Auditor v2.2.4 and KCS Generator v2.2.5

**Start here:** [Install XSUP Auditor & KCS Generator](../Install_XSUP_Auditor_and_KCS_Generator.html) · [README](../README.md) · [Release Notes](../RELEASE_NOTES.md)

This guide covers the **two independent v2 tools**. The older combined v1 workflow and its installer are legacy references only.

## 1. Install via `Install_XSUP_Auditor_and_KCS_Generator.html`

1. Download/extract the repository ZIP. Open the repository-root **`Install_XSUP_Auditor_and_KCS_Generator.html`** in **Chrome** (or use an approved hosted copy of that exact HTML page). Do not use GitHub's raw code viewer as a drag target.
2. Show the bookmarks bar: Mac **⌘ Shift B**; Windows/Linux **Ctrl Shift B**.
3. Drag the **XSUP Auditor v2** and **KCS Generator v2** green buttons to your bookmarks bar. These are **two separate bookmarks**. You may install either or both.
4. If dragging is restricted, click **Copy bookmark URL** beside the relevant button. Create a bookmark manually and paste the **entire `javascript:` URL into the bookmark URL field**, not the address bar. Do not bypass managed-browser policy.
5. Go to an **authenticated** `https://taco.paloaltonetworks.com:3009/taco/` page. Click the matching installed bookmark. Both can open in the same tab independently.
6. For an approved alternative, copy/download source JavaScript from the installer or use `dist/XSUP_Auditor_v2_JS.txt` / `dist/KCS_Generator_v2_JS.txt` in DevTools → Sources → Snippets.

**Version updates:** Remove/replace old installed bookmarks after each release. The bookmark URL contains an embedded copy of the JS and is not automatically updated by a GitHub commit.

## 2. Load cases

Enter one per line: XSUP key, 8-digit SFDC ID, a paired XSUP/SFDC entry or supported saved-field TSV (Auditor). Click **Load**. A spinner/counter tracks preflight while the tool resolves XSUP/SFDC mapping, product and TACO freshness. If it finds multiple SFDC matches, pick the correct one. Product overrides should match original evidence. **Load alone does not post Case Chat generations.**

## 3. Select run mode

| Mode | Auditor | KCS |
| --- | --- | --- |
| Auto (Smart Reuse) | Reuse compatible completed Audit and current TACO | Reuse compatible KCS and current TACO; optionally consume a compatible Audit |
| Rerun Only | Rerun Audit Case Chat, keep usable TACO | Rerun KCS Draft/Quality passes, keep usable TACO |
| Fresh TACO + … | New TACO then new Audit | New TACO then new KCS |

Use global mode or per-row override. Choose Parallel Workers (2, 5, 10, All); the **shared cross-tool Case Chat generation limit is fixed at two**, regardless of worker selection. Use **Run** or **Run All**, and **Stop All** to request stopping local polling/queued work. Server-side tasks already accepted may continue.

## 4. Auditor workflow

The Auditor examines Engineering and original Jira/SFDC case evidence, generates a suggested field assessment, Review Paste, Knowledge routing and Audit HTML. With no saved Jira fields, the recommendation is **Technical Assessment only**; verify current fields before any Jira edit. TSV mode compares supplied saved values. See [Product Policies](PRODUCT_POLICIES.md) and [Technical Guide](TECHNICAL_GUIDE.md).

## 5. KCS workflow

KCS Generator searches for matching existing articles through Case Chat, then recommends **CREATE**, **UPDATE EXISTING**, or **NO KCS**. It evaluates whether an existing KCS can absorb the new information; direct KCS need not follow a separate Auditor run. The candidate match requires human review because Salesforce search coverage is not independently exhaustive.

With a draft, it performs independent quality review and at most one bounded repair. **PASS_WITH_REVIEW** is eligible for **Copy Clean KCS (SME draft)** only when the structured review and deterministic publication gate have no blockers or errors. This is still a draft, not publication approval. The report displays one main article with inline review callouts; source references and detailed findings remain available.

At the bottom, inspect optional collapsed **Audit decision used**, **Processing & Reuse History**, **Internal Notes — TAC only**, full Case Chat and supporting evidence. Use **Copy for Cortex Brain** or **Download for Cortex Brain (.md)** for approved internal SME validation; the bundle may include private details and must never be shared externally.

## 6. Review, save and publish manually

The five-stage tracker covers preflight, evidence, TACO, Case Chat and HTML export. Default Auto-Download requests a browser download but **cannot certify disk write**; verify your Downloads folder. Use optional Save Folder (browser support permitting), per-row Download HTML or Download All (ZIP). Storage errors do not invalidate a successfully generated report. The tool never automatically publishes Knowledge or edits Jira/Salesforce.

Before an article reaches customers: validate the public body, exact API/command steps and version scope; identify internal-only/source claims; confirm whether UPDATE vs CREATE makes sense; and obtain authorized SME/editorial approval. See [Knowledge Quality](KNOWLEDGE_QUALITY.md).
