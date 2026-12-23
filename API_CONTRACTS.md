# API Contracts

## GET /
Serve dashboard.

## GET /healthz
Return minimal `{ "ok": true }`; no secrets/config details.

## GET /status
Authenticated compact snapshot: connection, bot state, health, inventory, observation, task, memory sync status and alerts. Omit unavailable values rather than inventing them.

## POST /command
Authenticated JSON:
```json
{ "text": "Bhai mere peeche aa", "source": "dashboard_text" }
```
Sources: `dashboard_text`, `dashboard_voice`, `quick_action`. Minecraft chat is received internally. Validate all input.

Response:
```json
{
  "accepted": true,
  "reply": "Aa raha hoon!",
  "task": { "state": "running", "type": "FOLLOW" }
}
```

Accepted means queued/started, not completed.

## POST /task/cancel
Authenticated cancellation request:
```json
{ "reason": "user_requested" }
```

## Optional GET /events
Authenticated Server-Sent Events for chat/task/alert/status. Polling is an acceptable MVP alternative.

All mutation/status routes require auth, request-size limits, rate limiting and secure handling. Never expose secrets.
