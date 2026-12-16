# GitHub push checklist (nothing has been pushed)

> **Superseded by `RELEASE_RUNBOOK.md`** (exact push command and approval gates). The checks below are still valid.

**Rules in force:** this branch (`p0-security-prep`) has its push address disabled (`DISABLED_NO_PUSH`). Push only to the owner's repository `jayashree0629-lab/findyourturf`, never to anyone else's. No pull, merge, force-push, reset or history rewrite without the owner's written approval.

## Before the owner approves a push
1. Rotate the leaked secrets and set Render's environment first (see `SECURITY_AND_DEPLOYMENT_CHECKLIST.md` A, B). Pushing does not deploy by itself on every host; check whether Render/Vercel auto-deploy from the branch you push to.
2. Decide about `backend/.env` (section I of the security checklist): it is still tracked in Git. Do **not** push a branch to a public repository before rotation.
3. Run the final checks again on a clean checkout: `cd backend && npm ci && npm test`; `cd admin && npm ci && npm run build`; `cd turf && npm ci && npm run build`; `cd mobile && npm ci && npx tsc --noEmit`.
4. Re-run the secret scan (connection strings with passwords, JWT-shaped strings, private keys) on the diff.
5. Read `git log --oneline main..HEAD` and confirm every commit is expected.

## How to push (only after approval, from the release folder)
```powershell
git remote -v                                  # shows DISABLED_NO_PUSH for push
git remote set-url --push origin https://github.com/jayashree0629-lab/findyourturf.git
git push -u origin p0-security-prep            # a NEW branch name; never push to main directly
```
Then open a pull request into `main` and review it on GitHub before merging. Deploy order: backend, then player site, then admin site (`DEPLOYMENT_PLAN_AND_ROLLBACK.md`).

## After the push
* Put the push address back to the disabled value if the owner wants the safeguard to stay.
* Keep the original folders (`D:\turf\findyourturf`, `D:\fyt-backup`) untouched until the release is stable.
