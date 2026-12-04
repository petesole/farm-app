# Production web releases

Use a single release operator. Keep production EAS access with that operator. Bare EAS production commands bypass the repository guard. The approval and live Git tags are append-only release records; protect web-approved/* and web-live/* against rewriting and deletion in GitHub.

## Establish the baseline once

Identify the immutable deployment currently serving jspl-farmingmain.expo.app and the exact source commit that produced it. Check for uncommitted build inputs. Stop if the provenance is unknown. Record the verified pair using an annotated web-live/<deployment-id> tag at its full source SHA, and push that tag to origin. Reconcile the reviewed candidate into the production branch using a PR. Never deploy a checkout solely because it is named main.

## Prepare and test

Use a fresh, clean worktree with the dependencies installed. Fetch the release tags. Run `node scripts/web-release.mjs prepare BASELINE_ID APPROVED_PATH ...` with every approved changed path. Quote paths in the shell. The script compares the live and baseline web bundles, checks ancestry and scope, builds once, and writes the commit and previous deployment to dist/jspl-release.json. Run `eas deploy` from that checkout and retain the immutable deployment ID.

Install Chromium with `npx playwright install chromium`. Set JSPL_TEST_SUPABASE_URL and JSPL_TEST_PUBLISHABLE_KEY for a separate, schema-compatible, seeded test project. Use test accounts with the actual Labour Inputter and operations/market roles. Use an unused date in that project. Run `node scripts/test-web-candidate.cjs CANDIDATE_ID EVIDENCE_PATH`. The browser redirects Supabase HTTP traffic to that test project and blocks external requests. Complete the Labour transaction and reopen the date. The harness compares persisted rows with the actual submitted payload. Inspect the tractor task and D-Note dropdown in the same browser and record the observed values. Store the evidence outside the checkout. Do not enter personal data in observations.

## Promote and roll back

After the release checks pass and the release is approved, run `node scripts/web-release.mjs promote BASELINE_ID CANDIDATE_ID EVIDENCE_PATH` from the same commit. It checks the candidate manifest and evidence, archives the approval on GitHub, promotes that immutable deployment ID, checks the production bundle and records the new live tag. If interrupted after promotion, inspect the EAS alias and Git tags before retrying. Never create a second build for promotion.

For a confirmed regression, retrieve previousDeployment from the approved release tag. Verify its immutable URL and promote that previous deployment ID with `eas deploy:alias --prod --id=PREVIOUS_ID`. Check the production bundle and affected screens and record the rollback. This changes the web application only. Database migrations require their own compatibility assessment.
