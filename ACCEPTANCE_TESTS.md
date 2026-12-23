# Acceptance Tests

## Communications
- [ ] Minecraft chat works without dashboard.
- [ ] Dashboard text uses same command gateway.
- [ ] Voice works where supported; unsupported browser has text fallback.
- [ ] Quick controls use deterministic commands.

## Observation
- [ ] Position, health, food, oxygen and inventory are Mineflayer-derived.
- [ ] Nearby blocks/entities are bounded and labelled as structured observation.
- [ ] No fake camera/video claims.

## Tasks
- [ ] Follow, stop, status and cancellation work.
- [ ] Gathering is bounded by target count, radius and deadline.
- [ ] Storage verifies saved container location.
- [ ] Basic crafting validates recipe and materials.
- [ ] Survival monitor can interrupt ordinary tasks.
- [ ] No automated combat or weapon functionality.

## Memory
- [ ] Explicit Save Home triggers immediate GitHub commit.
- [ ] Bot confirms durable save only after GitHub success.
- [ ] Failed immediate commit retains dirty data and reports pending state.
- [ ] Normal updates wait until 10 minutes after last successful commit.
- [ ] A successful immediate commit resets the normal timer.
- [ ] New normal changes do not restart the timer.
- [ ] Failed batch does not clear dirty state or reset timer.
- [ ] One commit queue prevents concurrent SHA races.
- [ ] Multiple changed memory files are committed in one logical Git commit.
- [ ] Restart restores last committed locations/facts/summary.

## Render deployment filters
- [ ] Auto-Deploy remains ON.
- [ ] A memory-only commit does not trigger a Render build/deploy.
- [ ] An `index.js` commit triggers deployment.
- [ ] A `public/**` change triggers deployment.
- [ ] A `package.json` change triggers deployment.
- [ ] A commit containing both memory and code changes triggers deployment once.
- [ ] Memory remains durable even though memory-only commits do not redeploy.

## AI and security
- [ ] AI response strict JSON is validated.
- [ ] Unknown actions rejected.
- [ ] NVIDIA failure can fall back to Groq with bounded retry.
- [ ] Both providers unavailable does not crash app.
- [ ] Secrets absent from client, logs and API responses.
- [ ] Auth and rate limits protect endpoints.

## Resource use
- [ ] Measure RSS at startup, idle, observation and task execution.
- [ ] Test long session for memory growth.
- [ ] Report actual measurements; do not claim <150 MB without evidence.
