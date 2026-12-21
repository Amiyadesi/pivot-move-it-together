# PIVOT! Move It Together

iuiu AI Multiplayer Jam #1 entry. Vite + TypeScript + Canvas 2D + matter-js + @iuiu-game/sdk (custom UI mode, no overlay).

- Core game lives in `src/main.ts`; the 10 themed 40x22 levels and 8 furniture types live in `src/levels.ts` (legend above `LEVELS`).
- The room host runs physics and emits packet `"s"` at 20 Hz; guests interpolate. Bots run via `room.ai.registerController` on the host only.
- Dev: `npm run dev`. `?level=N&furn=M` opens a private practice room on level N with furniture M. Type check + build: `npm run build`.
- Publish to https://11i.xyz/amiyadesi/pivot: `npm run build && npx @iuiu-game/cli@0.3.4 publish --json` (account login lives in `~/.iuiu/credentials.json`; never commit tokens). `distribute.autoDistribute` is false because no channels are bound.
- itch.io page https://amiya-desi.itch.io/pivot-move-it-together takes a zip of `dist/` with forward-slash paths (zip with Python, not PowerShell 5 `Compress-Archive`).
- `iuiu verify` stops at step 5 (voice) because the project was created with voice disabled.
