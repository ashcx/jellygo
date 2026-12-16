# Jelly Go! 🫧

Send your jellies, capture enemy bases, and take over the sea — one squishy invasion at a time.

### ▶️ [Play now at ashcx.github.io/jellygo](https://ashcx.github.io/jellygo)

No installs. Just open the link and start capturing. Works on desktop, tablet, and phone (landscape is best).

## How to play

- **Drag** from your building to another to send half your jellies — drag again or double-tap for a full send.
- **Capture** every enemy building to win. Neutral buildings are free real estate if you bring enough jellies.
- **Upgrade** Barracks to produce jellies faster, build **Forts** that shoot incoming invaders, and convert houses into whatever you need.
- **Labs** superweapons take a few seconds to charge: ❄️ Freeze stops a building cold, 🦠 Infect melts it away, and 🎯 Capture steals it outright.
- Grab the floating **power-ups** by capturing the building they land on — faster production, tougher defence, or extra speed for your whole team.
- Watch out for the boss levels. The pirate jelly does not play fair.

New here? The first levels teach you everything as you play.

## Controls

| Action | Mouse / touch | Keyboard |
| --- | --- | --- |
| Send jellies | Drag building → target | |
| Select all producers | **ALL** button | `Space` |
| Full send | Shift while dragging | `Shift` |
| Pause / settings | ⚙️ button | `P` or `Esc` |
| Restart level | ↻ button (asks first) | `R` |
| 2× speed | `1×` button | `F` |

## About

Jelly Go! is a faithful web remake of the classic Flash strategy game, rebuilt for modern browsers with TypeScript, PixiJS, and Vite. All 75 levels, the boss fights, the story intro, achievements, hats, and the original music and sound effects are in there.

## Run it locally

```sh
npm ci
npm run dev
```

Then open the printed URL in your browser. `npm run build` creates the Pages artifact in `dist/`; `npm run test:sim` runs the simulation checks.
