# PIVOT! Move It Together

**Play now (no login): https://11i.xyz/amiyadesi/pivot**

Everyone on the link grabs the same piece of furniture. Each player pulls their own corner in real time, so the sofa twists, the piano jams in the stairwell and the bookshelf smashes the vases unless your crew agrees on where "left" is. Shout **PIVOT!** and get it home before the timer runs out and the $1000 deposit is gone.

![Gameplay](art/store/en_landscape.png)

- **10 themed levels**: The Stairwell, Zigzag Hallway, Load the Truck, Office Move, The Spiral, The Laundromat, Factory Floor, Pinball Lobby, Rooftop Terrace, Grand Penthouse
- **8 kinds of furniture**: sofa, piano, fridge, bookshelf, bed, bathtub, fragile fish tank (1.35× wall damage), arcade cabinet
- **Interactive hazards & tips**: wet floors (slippery!), bouncy rubber bumpers, conveyor/wind belts, patrolling Roombas, `$100` cash tips with combo tags, and random vases & cardboard boxes every round
- **Coordinated `PIVOT!` mechanic**: Space heaves forward, scatters boxes, stops Uncle Dave from sabotaging, and triggers a `+$60` **SYNC PIVOT!** turbo boost when 2+ players shout together
- **Instant EN / 中文 UI**, animated first-frame drag guide, forgiving elastic auto-latch grab, custom nicknames/avatars, level & furniture picker
- Real-time multiplayer rooms (up to 6), bots fill empty slots, global leaderboard, cloud save, GitHub sign-in

Made in 48h for the [iuiu AI Multiplayer Game Jam #1](https://itch.io/jam/iuiu-ai-multiplayer-jam-1) (theme: *Chaos Together — 1-Link Instant Multiplayer*). If you enjoyed a round, a Star on the game page helps a lot!

## Controls

Mouse or touch: press & drag anywhere to pull the furniture (grab a corner for more spin). `Q` / `E`: rotate while grabbing. `Space` or the **PIVOT!** button: shout. `M`: mute.

Invite friends with the **Invite crew** button (copies a room link). `?level=N&furn=M` opens a private practice room on level N with furniture M.

## Tech

TypeScript + Canvas 2D + [matter-js](https://brm.io/matter-js/) physics, Vite, and [@iuiu-game/sdk](https://11i.xyz) for rooms, host migration, bots, leaderboards, analytics and cloud save. The room host runs the physics and streams the furniture pose at 20 Hz; everyone else interpolates.

```bash
npm install
npm run dev     # local dev server
npm run build   # production build in dist/
```

Levels and furniture specs are plain text maps in `src/levels.ts`.
