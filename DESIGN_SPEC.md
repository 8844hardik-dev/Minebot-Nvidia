# Minecraft AI Buddy — Software Design Specification (SDS)
Version 2.0 — Updated memory protocol and Render deployment filters

## 1. Product vision

Build a lightweight Hinglish/English Minecraft survival companion using Node.js and Mineflayer. The bot communicates through Minecraft chat and a mobile dashboard, performs bounded non-combat survival tasks, exposes structured world observations, and preserves important memory in a single GitHub repository.

This package is a handoff specification, not implemented or tested source code.

## 2. Hard constraints

- ₹0 budget; no paid tiers or credit card requirement.
- Android browser is the primary management interface.
- One flat/single GitHub repository. Never split frontend/backend into separate repositories.
- Render Free Web Service target: 512 MB RAM.
- Aim for under 150 MB under a controlled workload; this is a measurement target, not a guarantee.
- Node.js 18/20 and Mineflayer.
- Paper 1.20.4 server with Geyser/Floodgate for the Bedrock player and Java connectivity for the bot, subject to Aternos rules and connection tests.
- Lightweight dependencies; no Mindcraft or heavyweight agent framework.
- Never expose provider keys, GitHub token, dashboard password, or session secret to browser code, logs, chat, or status endpoints.
- MVP is non-combat: following, navigation, exploration, gathering, basic utility crafting, storage, hazard avoidance and alerts. Do not implement automated combat, weapon/shield crafting, or weapon/shield use.

## 3. Feasibility and hosting facts

1. Render Free services can sleep after inactivity and can restart. A self-ping or external uptime monitor is not a guarantee of uninterrupted uptime.
2. Render Free grants 750 instance-hours per workspace per calendar month. A continuously running single free service uses roughly 672–744 hours depending on month length, leaving little/no room for other free services. Sleeping services do not consume instance-hours.
3. Render Free filesystems are ephemeral. GitHub is the durable memory store.
4. Render auto-deploy normally reacts to repository commits, but Render Build Filters can exclude paths. Configure `memory/**` as an ignored path so memory-only commits do NOT trigger builds. Keep auto-deploy ON for application code.
5. This is the key design: **GitHub persistence does not require a Render deployment.** A successful GitHub commit already stores the memory durably. Do not redeploy the running app just because memory changed.
6. NVIDIA NIM and Groq free access, models and quotas can change. Configure provider URLs/models; never hard-code a promised RPM/daily quota.
7. Aternos connectivity from Render must be tested while the server is online. Dynamic ports, server state, host policies and network restrictions may interrupt connection.
8. Mineflayer world data is not rendered video. MVP observation panel shows structured world state. A true camera/video feed requires a separate rendering/capture system and is a future experiment, potentially incompatible with 512 MB.
9. Browser Speech Recognition support varies. Text chat and quick controls must remain usable if voice is unavailable.

## 4. User-facing features

### Dashboard (served by the same Node service)

- Connection bar: service, Minecraft connection, bot username and last update.
- Structured observation: coordinates, dimension/biome when available, health, food, oxygen, water/on-ground state, held item, inventory summary, nearby block names/distances, nearby entity types/distances, active task and target.
- Chat: text messages and bot replies.
- Voice: push-to-talk or tap-to-start/stop, `en-IN` default and optional `hi-IN`, transcript review before send.
- Quick controls: Follow, Stop, Gather Wood, Store Items, Save Home, Status.
- Task panel: task state, progress, cancel.
- Alert panel: low health/food/oxygen, disconnected, stuck, full inventory, missing chest, task failure.
- Memory panel: last successful commit time, dirty files, sync status and last error.
- Label observation as structured Mineflayer data, never as live video.

### Communication channels

1. Minecraft in-game chat.
2. Dashboard text chat.
3. Dashboard voice input.
4. Dashboard quick-action buttons.

All channels must feed the same command gateway and validation pipeline. The user must be able to talk to the bot from Minecraft without opening the dashboard.

## 5. Architecture

```text
Minecraft chat ────────────┐
Dashboard text ────────────┼──> Unified Command Gateway
Dashboard voice ───────────┤              |
Quick action buttons ──────┘              v
                                  Intent parser / AI Router
                                 NVIDIA NIM -> Groq fallback
                                             |
                                             v
                                   Validated Action Schema
                                             |
                                             v
                                      Task Manager
                                  /        |        \
                            Pathfinder  Mineflayer  Survival
                               |         actions    monitor
                               v            |          |
                           Minecraft server           |
                                             Memory Manager
                                                   |
                                                   v
                                      GitHub Contents / Git Data API
                                                   |
                                      memory-only commits, no Render build
```

### Runtime modules

- HTTP server: Express, static dashboard, auth, routes.
- Minecraft adapter: Mineflayer connection, chat, reconnect.
- Command gateway: normalize commands from all channels.
- AI router: provider abstraction, timeout, fallback, JSON validation.
- Action registry: allowlisted local handlers only.
- Task manager: one main task, cancellation, deadline and progress.
- Observation service: bounded world/inventory snapshot.
- Survival monitor: health, food, oxygen, water, stuck and disconnect.
- Memory manager: cache, dirty files, commit-relative scheduler, GitHub sync.
- Logger: bounded logs and secret redaction.

## 6. Repository layout — one repository only

```text
minecraft-ai-buddy/
├── package.json
├── package-lock.json
├── index.js
├── .gitignore
├── .env.example
├── README.md
├── render.yaml                 # optional; can encode build filters
├── public/
│   ├── index.html
│   ├── app.js
│   └── styles.css
├── memory/
│   ├── locations.json
│   ├── facts.json
│   └── summary.txt
└── docs/
    ├── DESIGN_SPEC.md
    ├── API_CONTRACTS.md
    ├── DEPLOYMENT.md
    ├── MEMORY_PROTOCOL.md
    └── ACCEPTANCE_TESTS.md
```

The `public/` and `memory/` folders are inside the same repository. Do not create another repository for the dashboard.

## 7. AI request contract

Use strict JSON output, not free-form action tags:

```json
{
  "reply": "Theek hai, follow kar raha hoon!",
  "action": {
    "type": "FOLLOW",
    "args": {}
  }
}
```

Allowed MVP actions:
- `FOLLOW`
- `STOP`
- `STATUS`
- `SAVE_LOCATION`
- `GOTO_LOCATION`
- `GATHER_BLOCKS`
- `STORE_ITEMS`
- `CRAFT_BASIC_TOOLS`
- `REMEMBER_FACT`
- `CANCEL_TASK`

Validate all action names and arguments locally. Never execute model-generated code, shell commands, arbitrary Mineflayer method names, or arbitrary block names. Use allowlists and bounded limits.

### One player command = at most one intent request

- Call the LLM only for a player-originated natural-language command that cannot be handled deterministically.
- Never call the LLM from pathfinding, mining, observation, or survival loops.
- Follow/stop/status/quick buttons should use deterministic parsing where possible.
- AI output proposes an action; local code decides whether it is valid and safe.
- Keep bot replies concise, usually <=15 words, without sacrificing clarity.

### Provider routing

- Primary: configurable NVIDIA NIM endpoint/model.
- Fallback: configurable Groq endpoint/model.
- Bounded timeout and retry.
- Fallback on transient errors such as 429, timeout, 5xx or network failure.
- If both providers fail, explain AI is temporarily unavailable. Deterministic controls must still work.
- Never log API keys or authorization headers.

## 8. Task execution

Task states: `idle`, `queued`, `running`, `paused`, `cancelling`, `completed`, `failed`.

Rules:
- One primary movement/gathering task at a time.
- Every task has a deadline, cancellation flag, bounded search radius, bounded target count and clear result.
- `STOP` cancels current work and clears pathfinder controls.
- Emergency monitor can interrupt ordinary work.
- Do not claim completion until Mineflayer confirms it.

### Following and navigation

- Conservative pathfinder movement and drop limits.
- Throttle goal recalculation.
- Stop if player unavailable or path is unsafe/unreachable.
- Saved locations include dimension and coordinates.
- Never invent a location if it is not in memory.

### Gathering

- Bounded nearby search and allowlisted resource names.
- Validate tool requirements before digging.
- Do not dig arbitrary blocks, containers or unsafe terrain.
- Stop at target count, inventory threshold, cancellation or deadline.
- Report when resource is not in loaded/known world data.

### Storage

- Require a saved container location and verify the container block.
- Preserve essential items.
- Deposit eligible gathered resources only.
- Handle full/missing chest and API errors gracefully.
- Never destroy or overwrite container contents.

### Basic crafting

- Validate recipe, ingredients, crafting table and inventory space.
- Craft basic utility tools only.
- Report missing ingredients and stop safely.
- No combat equipment crafting/use.

### Survival and recovery

- Monitor health, food, oxygen, water, position progress and connection.
- Prefer retreat to known safe location or stop-and-alert over risky improvisation.
- Water escape uses supported movement controls; if blocked/oxygen low, interrupt task and alert.
- Stuck detection cancels/replans first. Never enable unrestricted terrain digging.
- No automated combat, targeting or attacks.

## 9. Structured observation (MVP)

At a modest configurable interval (e.g. 1–2 seconds), send a compact snapshot:
- coordinates/orientation;
- dimension/biome if supported;
- health, food, oxygen, water and on-ground state;
- held item/inventory summary;
- capped nearby block names/distances;
- capped nearby entity types/distances for awareness only;
- task, target, pathfinder goal and timestamp.

Never send or cache entire chunk/world structures. Do not retain unnecessary player/entity data.

### Future camera feed

A true rendered first-person feed is not included in MVP. Mineflayer is not a renderer. Investigate only after measuring MVP RAM/CPU; do not add a heavy rendering client by default.

## 10. Memory storage and exact commit protocol

Files:
- `memory/locations.json`: named coordinates, dimension, created/updated timestamps and optional note.
- `memory/facts.json`: up to 20 short non-sensitive game/world facts; prune oldest.
- `memory/summary.txt`: rolling 4–5 line session summary.

### Priority classification

**Immediate persistence (high priority):**
- User explicitly asks to save a location (home, base, chest, mine, etc.).
- A named location is created, renamed or corrected.
- User explicitly says “remember this” for a durable Minecraft/world fact.
- Other events explicitly classified as important by deterministic application rules.

On these events, enqueue a high-priority memory commit immediately. Do not wait for the normal 10-minute batch. Do not claim durable save until GitHub confirms success. If the immediate commit fails, retain the dirty data and clearly tell the user it is pending/retrying.

**Normal buffered persistence:**
- Routine facts/observations that are not explicitly important.
- Session summary changes.
- Other low-priority memory updates.

Keep these in the in-memory cache and mark their files dirty. Commit them in a batch when 10 minutes have elapsed since the last successful memory commit.

### Commit-relative timer (not wall-clock aligned)

- The timer is measured from the timestamp of the last successful GitHub memory commit.
- On successful immediate commit, reset the normal 10-minute timer from that success time.
- On successful normal batch commit, reset the timer from that success time.
- If additional normal changes arrive during the waiting period, add them to the pending dirty set; do not restart the timer.
- If there are no dirty files at the deadline, do nothing and keep the deadline logic safe; next dirty change is committed at the next eligible deadline, unless the implementation chooses to flush immediately when already overdue.
- If a commit fails, do not clear dirty state and do not pretend the commit succeeded. Retry with bounded exponential backoff. Keep the normal scheduler anchored to the last successful commit, not the failed attempt.
- Serialize all commits through one queue to avoid overlapping SHA races.
- If a high-priority update arrives while a normal batch is queued, high priority should be promoted/merged into the next commit and flushed immediately.
- If a normal batch is currently uploading, finish safely, then process high-priority changes immediately.
- Clear a file's dirty flag only if the uploaded version is still the current in-memory version. If the file changed during upload, leave it dirty for the next commit.
- On graceful shutdown, attempt one bounded flush. Do not rely on shutdown hooks as the only durability mechanism; forced restarts may not run them.

### GitHub commit strategy

Prefer one logical Git commit containing all changed memory files:
1. Read current branch reference.
2. Fetch current tree and relevant file blobs/SHAs as required.
3. Create blobs for changed files.
4. Create a new tree based on the latest tree, replacing only changed memory paths.
5. Create one commit with the new tree and parent commit.
6. Update branch reference.
7. On non-fast-forward/conflict, refetch latest branch/tree and retry a bounded number of times.

The Git Data API (blobs/trees/commits/refs) is suitable for a multi-file atomic commit. The Contents API is also valid but updating multiple files separately can create multiple commits. Never overwrite unrelated repository files.

GitHub token:
- Fine-grained token restricted to the single repository.
- Repository permission `Contents: Read and write`.
- Store only in Render environment variables.
- GitHub API usage does not require a paid GitHub plan, but API limits and secondary throttles still apply.

## 11. Render auto-deploy design — critical

**Auto-Deploy must remain ON for application code.** But memory-only commits must not trigger a Render build.

Configure Render Build Filters to ignore:

```yaml
buildFilter:
  ignoredPaths:
    - memory/**
```

Optionally also ignore documentation-only paths if desired:

```yaml
buildFilter:
  ignoredPaths:
    - memory/**
    - docs/**
    - README.md
```

Do not ignore application paths:
- `index.js`
- `package.json`
- `package-lock.json`
- `public/**`
- `.env.example` (changing examples usually does not require a deploy, but choose deliberately)
- `render.yaml` (Render Blueprint changes may be processed regardless of filters; verify current Render behavior).

Expected behavior:

| Commit contents | Render auto-deploy |
|---|---|
| Only `memory/locations.json` | No |
| Only `memory/facts.json` | No |
| Only `memory/summary.txt` | No |
| `index.js` changed | Yes |
| `package.json` changed | Yes |
| `public/index.html` changed | Yes |
| Code + memory changed | Yes, because code path changed |

This preserves the user's intent:
- important memory is immediately durable in GitHub;
- normal memory is batched every 10 minutes after the last successful commit;
- code changes still automatically deploy;
- memory commits do not consume Render build/pipeline minutes.

**Do not use UptimeRobot or any uptime monitor to solve build-minute consumption.** Uptime monitoring is a separate availability experiment and cannot filter GitHub-triggered builds.

## 12. HTTP API

Required routes:
- `GET /`: dashboard.
- `GET /healthz`: minimal health.
- `GET /status`: authenticated compact status.
- `POST /command`: authenticated text/voice/quick command.
- `POST /task/cancel`: authenticated cancellation.
- Optional `GET /events`: authenticated SSE; polling is acceptable for MVP.

Request example:
```json
{ "text": "Bhai mere peeche aa", "source": "dashboard_text" }
```

Response:
```json
{
  "accepted": true,
  "reply": "Aa raha hoon!",
  "task": { "state": "running", "type": "FOLLOW" }
}
```

The server must assign/validate the source channel. Add auth, request-size limits, rate limiting and secure session handling. Never return environment variables or secrets.

## 13. Environment variables

```env
MC_HOST=
MC_PORT=
MC_VERSION=1.20.4
BOT_NAME=AI_Buddy

NVIDIA_API_KEY=
NVIDIA_BASE_URL=
NVIDIA_MODEL=
GROQ_API_KEY=
GROQ_BASE_URL=
GROQ_MODEL=

GH_TOKEN=
GH_REPO=owner/repository
GH_BRANCH=main

DASHBOARD_PASSWORD=
SESSION_SECRET=

PORT=3000
ENABLE_KEEP_ALIVE=false
MEMORY_SYNC_INTERVAL_MS=600000
STATUS_POLL_INTERVAL_MS=2000
AI_TIMEOUT_MS=15000
MAX_ACTIVE_TASKS=1
```

Use the provider's current supported environment names consistently in code and `.env.example`. Never commit real values.

## 14. Implementation phases

1. Express server, auth, dashboard shell, health/status.
2. Mineflayer connect/reconnect and in-game chat.
3. Unified command gateway for Minecraft, dashboard text, voice and quick controls.
4. Follow/stop/status task manager.
5. Structured observation panel with bounded data.
6. GitHub memory manager with immediate-priority + commit-relative 10-minute batch protocol.
7. Render build filters: prove memory-only commit does not deploy; prove code commit does.
8. NVIDIA/Groq router with strict JSON validation.
9. Bounded gather/store/basic craft tasks.
10. Survival monitor, Android testing, resource measurements and deployment docs.

Deliver runnable code and manual tests at each phase. Do not produce the entire app in one untested pass.

## 15. Definition of done

- In-game chat works without dashboard.
- Dashboard text, voice (where supported), and quick controls work.
- All channels share one command pipeline.
- Observation panel displays truthful Mineflayer-derived data, not fake video.
- Tasks are bounded, cancellable and do not repeatedly call the LLM.
- Important locations/facts are committed immediately.
- Normal memory is committed 10 minutes after the last successful commit.
- GitHub commit failure preserves dirty data.
- Memory-only GitHub commits do not trigger Render deployment.
- Application code commits do trigger Render deployment.
- Restart restores the last successfully committed memory.
- Secrets remain server-side.
- No combat/weapon functionality.
- RAM/CPU measurements are recorded honestly.
