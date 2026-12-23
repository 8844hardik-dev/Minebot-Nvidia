# Memory Protocol — Exact Rules

## Priority A: Immediate commit

Commit immediately when:
- The player explicitly asks to save a named location.
- A saved location is created, renamed or corrected.
- The player explicitly says to remember a durable Minecraft/world fact.
- A deterministic rule classifies an event as critical durable memory.

The bot must not say “saved permanently” until GitHub confirms the commit. If upload fails, say the save is pending and retry while preserving dirty data.

## Priority B: Buffered commit

Routine observations, ordinary facts and rolling session summary changes are buffered in RAM and marked dirty.

Flush when 10 minutes have elapsed since the **last successful GitHub memory commit**.

## Timer rules

- The timer is commit-relative, not aligned to clock minutes.
- Any successful commit (immediate or batch) resets the timer.
- New normal changes do not reset the timer.
- Failed commits do not reset the timer.
- One serialized commit queue prevents concurrent SHA races.
- High-priority updates pre-empt the waiting period; merge into an in-flight batch safely or commit immediately after it.
- Only clear dirty state if the uploaded file version is still current.
- On graceful shutdown, attempt a bounded flush; do not rely on it for forced restarts.

## Example

- 00:00 normal batch commit succeeds.
- 02:00 user saves Home -> immediate commit succeeds; timer restarts at 02:00.
- 05:00 routine discovery -> buffered.
- 11:59 no batch yet.
- 12:00 ten minutes since 02:00 -> batch commit.
- If batch succeeds at 12:01, next deadline is 22:01.

## GitHub API implementation

Use one multi-file Git Data API commit where possible (blobs -> tree -> commit -> update branch ref). Read latest branch/tree and retry conflicts with bounded retries. Do not use three independent Contents API updates if a single atomic commit is desired.

## Critical separation

GitHub commit = durable memory.
Render deploy = application rollout.

A memory commit does not need to redeploy the running app. Configure Render Build Filters to ignore `memory/**`, while leaving auto-deploy enabled for application code.
