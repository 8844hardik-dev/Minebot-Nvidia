# Deployment Guide

## GitHub

1. Create one repository for the entire app.
2. Create a fine-grained personal access token restricted to this repository.
3. Grant Contents: Read and write.
4. Put token in Render environment variable `GH_TOKEN` only.
5. Never commit `.env` or expose the token to dashboard JavaScript.

GitHub REST/Git Data APIs are usable on the Free plan; observe rate limits and secondary throttles.

## Render

- Create one Node.js Web Service connected to the repository.
- Set build command and start command as documented in package.json.
- Bind server to `0.0.0.0` and `process.env.PORT`.
- Set environment variables from `.env.example`.
- Keep Auto-Deploy ON for code changes.
- Add Build Filter ignored path `memory/**`.

If using `render.yaml`, a build filter example is:

```yaml
services:
  - type: web
    name: minecraft-ai-buddy
    runtime: node
    buildCommand: npm install
    startCommand: npm start
    buildFilter:
      ignoredPaths:
        - memory/**
```

Check the current Render Blueprint schema before deploying. Dashboard Build Filters can also be configured in service Settings → Build & Deploy.

Test two cases:
1. Commit changing only `memory/locations.json`: GitHub commit appears, no Render deploy starts.
2. Commit changing `index.js`: Render deploy starts.

If both happen, re-check filter paths and branch configuration.

## Render Free limits

Free web services have 750 instance-hours per workspace per calendar month and 512 MB RAM. They can spin down after inactivity and have an ephemeral filesystem. A 30/31-day month is 720/744 hours, but other services consume the same workspace allowance. Do not promise uninterrupted uptime.

An external uptime monitor sends inbound requests; it may help keep a service active, but it does not solve Git-triggered builds. Build Filters solve the memory-commit deployment problem.

## Aternos

Verify Render can connect to the current Java address/port while Aternos is online. Do not assume a stable port or uninterrupted availability.

## First launch

- Verify dashboard auth.
- Verify `/healthz` and protected `/status`.
- Verify Minecraft connection and in-game chat.
- Verify dashboard text and voice fallback.
- Verify immediate location commit.
- Verify 10-minute commit-relative batch.
- Verify memory-only commit does not deploy.
- Verify code commit does deploy.
- Verify restart loads last committed memory.
- Measure actual RSS/CPU.
