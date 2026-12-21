# PrepAI

AI-powered placement & communication coach built with **Next.js 16**, **MongoDB**, and **Google Gemini**.

## Features
- **Mock Interview** — Real Interviewer (7-question ramp) & open-ended **Friendly Coach** mode (talk naturally with zero limit).
- **1-on-1 Debate** — Debate AI (Riya) or invite a friend with a room code.
- **AI Group Discussion** — Multi-agent panel (Sara, Nikhil, Ananya, Rohan, Meera) with real end-of-call scorecard.
- **Live Friend GD Room & Practice Calls** — Peer-to-peer WebRTC voice rooms & 1-on-1 calls with AI coaching reports.
- **Live Voice Call + Text/Hybrid Mode** — Switch seamlessly between hands-free voice orb mode and text mode anytime.
- **Ask Gemini Live** — Floating context-aware streaming AI chat drawer available in all modes.
- **Authentication, Profile, Friends, Leaderboard & Analytics** — Signed cookie sessions, XP/streaks, resume parsing, and exportable progress reports.

## Local Setup
1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env.local` and fill in `MONGODB_URI`, `GEMINI_API_KEY`, and `AUTH_SECRET`.
3. Run the dev server:
   ```bash
   npm run dev
   ```
4. Open [http://localhost:3000](http://localhost:3000).

## Deploy to Vercel
1. Push this folder to a GitHub repository.
2. Import the repository on [vercel.com](https://vercel.com).
3. Set `MONGODB_URI` (MongoDB Atlas), `GEMINI_API_KEY`, and `AUTH_SECRET` in **Environment Variables**.
4. Click **Deploy**.
