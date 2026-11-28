# Issue #12 — continuous AI execution and KTM recovery

## Product behavior

- Studio no longer passes `--max-turns` or `--run-budget` to Hermes.
- Studio no longer sets a wall-clock timer on the agent process.
- Studio does not impose token, API-call, file-count, session-count or cost caps.
- If Hermes ends a technical session with its own limit, Studio starts a new technical session in the same worktree with the same approved plan, model, effort and task attachments. The owner is not asked to approve again.
- The only automatic stop conditions are:
  - no real Git progress across repeated technical failures (`LOOP_DETECTED`);
  - leaving the project-bound worktree is rejected by the server.
- A manual stop remains available. After an error or stop, the owner can use **Продолжить разработку**; this calls `POST /api/projects/:id/agent/resume` and never creates a new worktree.
- After a Studio restart, an interrupted `EXECUTING` run is reconciled to `STOPPED`, its task returns to `APPROVED`, and the saved worktree is recoverable.

## KTM recovery evidence (2026-11-28)

- Project: `prj_fef7eec2676abc7a`
- Task: `tsk_44352583fd752e89`
- Run: `run_4e84154576976320`
- Worktree: `data/worktrees/ktm-zamechaniya-vladelca-posle-prosmotra-388b5`
- Backup before any check: `data/backups/studio-before-issue12-20261128-225344`
- Worktree status before/after build: **41 changed/new files**; source KTM remained unchanged.
- Existing changes were built successfully with `npm run build` (Next.js 16.2.2, TypeScript passed, 11 static pages generated).
- Separate preview: `http://127.0.0.1:4901/` → HTTP 200; KTM runtime `4400` was not used or changed.
- No new AI call was made.

## Test evidence

- `npm test` — **28/28 PASS**.
- `tests/agent-continuation.test.js` uses a fake Hermes executable:
  - first session emits >24 tool events, changes the worktree and ends with a technical limit;
  - second session runs in the same worktree and succeeds;
  - arguments contain no `--max-turns` / `--run-budget`;
  - repeated no-progress failures stop with `LOOP_DETECTED` after two attempts.
- A separate Studio copy on `4135` showed the error/stopped UI with **Продолжить разработку**, read-only inspection of 41 files, and no automatic plan/execute/resume request on page load.
- An unsafe worktree path returned `409` before any AI discovery.

## Boundaries

- KTM runtime `4400`, KTM source, production and KTM PR #1 were not modified.
- Existing project memory, task description, screenshot and approved plan are preserved.
- The owner must explicitly press **Продолжить разработку** for the real KTM run.
