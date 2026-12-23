# Minecraft AI Buddy

Lightweight Hinglish/English Minecraft survival companion (non-combat MVP) built with Node.js, Express, Mineflayer, and a single-repo mobile dashboard with **Beige (Light)** and **Coffee (Dark)** themes.

## Features
- **Single repository:** Backend (`index.js` + `lib/`), mobile dashboard (`public/`), and durable memory (`memory/`).
- **Non-combat MVP:** Follow, Stop, Status, Save/Go to Location, Bounded Gather, Store Items, Basic Utility Crafting, Remember Fact, and Cancel Task.
- **Unified Command Gateway:** Minecraft in-game chat, dashboard text chat, dashboard voice input (`en-IN` / `hi-IN` with transcript review and text fallback), and quick buttons all use the same validation pipeline.
- **AI Router:** Primary NVIDIA NIM (`nvidia/nemotron-3.5-lightning-30b-a3b`) with Groq fallback and strict JSON allowlist validation. Deterministic commands bypass the LLM.
- **Durable GitHub Memory:** Uses GitHub Git Data API (atomic multi-file commits) with Priority A (immediate save) and Priority B (10-minute commit-relative batch timer).
- **Render Build Filters:** `memory/**`, `docs/**`, and `README.md` are ignored so memory-only commits never trigger a Render deploy while code commits still auto-deploy.
- **Old-browser compatible UI:** Plain vanilla HTML, CSS, and classic ES5 JavaScript (no React, Tailwind, or build step).

## Quick Setup
1. Push this folder to a single GitHub repository (e.g., `minecraft-ai-buddy`, branch `main`).
2. Create a GitHub Fine-Grained Personal Access Token limited to that repository with **Contents: Read and write**.
3. Create a new **Render Web Service** (Node runtime, Free plan) connected to the repo:
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Auto-Deploy: **ON**
   - Settings → Build & Deploy → **Build Filters** → Ignored Paths: `memory/**` (also included in `render.yaml`).
4. Set environment variables in Render (copy keys from `.env.example`):
   - Required: `MC_HOST`, `MC_PORT`, `DASHBOARD_PASSWORD`, `SESSION_SECRET`
   - AI: `NVIDIA_API_KEY` (default model `nvidia/nemotron-3.5-lightning-30b-a3b`), optional `GROQ_API_KEY`
   - Memory: `GH_TOKEN`, `GH_REPO` (`owner/repo`), `GH_BRANCH` (`main`)
5. Never commit `.env` or real secrets to GitHub.

## Local Verification
```bash
npm install
npm run check
npm start
```

## Verify Render Build Filter
1. Trigger a `Save Home` action from dashboard/chat: confirm a commit appears on GitHub touching only `memory/locations.json` and **no Render build starts**.
2. Push a small change to `index.js` or `public/styles.css`: confirm **Render auto-deploy starts**.
