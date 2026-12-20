# ATS reliability: first implementation from the V3 research

This change implements the first reliability fixes from the supplied JobPilot ATS engineering analysis. It strengthens the existing TypeScript and Playwright engine. It does not certify any provider for production or enable direct API submission.

## Behavior changes

- Schema discovery returns `complete`, `partial`, or `unknown`, plus source, questions and a reason. Network failure, malformed responses and missing questionnaires no longer become successful empty dry runs. Baseline fields from Lever, Ashby, SmartRecruiters, Workable and Recruitee remain incomplete. The client requests browser discovery instead of reporting a successful preview.
- Greenhouse distinguishes an explicit empty questions array from missing data, includes location questions, and reports additional unparsed demographic/consent sections as partial. Completeness describes the fetched questionnaire, not certification of the rendered form or authorization to submit.
- Required uploads are classified by document purpose. A resume cannot satisfy a transcript or cover-letter requirement. File/text alternatives can satisfy the same question; missing documents remain unresolved.
- The API resolver separates current and expected salary, requires job-country context for authorization, validates option membership, uses exact answer-bank keys, and never chooses an arbitrary first option or unrelated notice-period fallback. SmartRecruiters payloads no longer invent location or consent.
- Browser verification checks text, native selects, radios, checkboxes, segmented dates, selected files and committed custom dropdowns. A different value is rejected, and significant punctuation in an email address is preserved.
- The executor excludes rejected/truncated/unverifiable fills from successful answers, rechecks all answers after filling, and verifies user/review edits before storing them in answer memory.
- Immediately before submission, the page is rescanned and matched using field identity rather than old numeric indexes. Changed values, native validation errors and newly revealed required questions stop submission. Multi-page workflows retain earlier-page checks and verify the controls still present on the current page. Challenge fields remain in the existing human-interaction flow.

## Repeatable regression checks

From `backend`:

```sh
npm ci
npm run typecheck
npm run test:ats
```

The browser tests use the project's Playwright Chromium. An installed browser can be selected explicitly:

```sh
PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium npm run test:ats
```

The ATS command runs real local browser fixtures and mocked provider HTTP responses, and writes `artifacts/ats-regressions.json` with individual test results and failure details. This file is ignored by Git. Fixtures use synthetic candidate data and do not submit to employers. Test pass counts are regression coverage, not ATS success rates. CI installs Chromium and retains the full backend JSON regression report for 14 days, including on test failure.

## Remaining work from the research

1. Canonical browser/API schema and a capability registry that separately records discovery, filling, review, authorized submission and independent receipts.
2. Bounded conditional-field resolution loops. This change detects and blocks newly revealed required questions; it does not automatically resolve all conditional branches.
3. Tenant-specific Workday recovery and Lever server-side upload verification, measured against authorized fixtures and sandboxes.
4. Expand the current regression set toward the proposed 300 scenarios, with ground-truth discovery, answer accuracy and accepted-field metrics.
5. Evaluate Stagehand or external execution services only after the baseline can be measured. No new paid service or model dependency is introduced here.

A selected file in the browser is not proof that the ATS server processed it. Local fixtures and mocked HTTP responses do not prove employer-side submission or independently verified receipts. The existing direct-submission disablement remains intact.
