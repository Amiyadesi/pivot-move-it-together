# PIVOT! Move It Together

**Play now (no login): https://11i.xyz/amiyadesi/pivot**

Everyone on the link grabs the same piece of furniture. Each player pulls their own corner in real time, so the sofa twists, the piano jams in the stairwell and the bookshelf smashes the vases unless your crew agrees on where "left" is. Shout **PIVOT!** and get it home before the timer runs out and the $1000 deposit is gone.

![Gameplay](art/store/en_landscape.png)

- 5 levels: The Stairwell, Zigzag Hallway, Load the Truck, Office Move, The Spiral
- 5 kinds of furniture: sofa, piano, fridge, bookshelf, bed
- New random vases and cardboard boxes every round
- Real-time multiplayer rooms (up to 6), bots fill empty slots but only lift while a human does
- Global leaderboard, cloud save, GitHub sign-in

Made in 48h for the [iuiu AI Multiplayer Game Jam #1](https://itch.io/jam/iuiu-ai-multiplayer-jam-1) (theme: *Chaos Together — 1-Link Instant Multiplayer*). If you enjoyed a round, a Star on the game page helps a lot!

## Controls

Mouse or touch: press on the furniture to grab it, drag to pull, release to let go. Space or the PIVOT! button: shout.

Invite friends with the **Invite crew** button (copies a room link). `?level=N` opens a private practice room on level N.

## Tech

TypeScript + Canvas 2D + [matter-js](https://brm.io/matter-js/) physics, Vite, and [@iuiu-game/sdk](https://11i.xyz) for rooms, host migration, bots, leaderboards and cloud save. The room host runs the physics and streams the furniture pose at 20 Hz; everyone else interpolates.

```bash
npm install
npm run dev     # local dev server
npm run build   # production build in dist/
```

Levels are plain text maps at the top of `src/main.ts`.
