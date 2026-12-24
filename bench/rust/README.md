# Rust engine

The two places where almost all the time goes are also written in Rust, compiled to WebAssembly. Once built, the judge uses them by default:

```sh
npm run build:rust          # needs cargo; no crates are used
PPB_ENGINE=js node ...      # force JavaScript
node bench/rust/compare.mjs # both engines on the same planes
```

| Rust | Stands in for | Agreement with JavaScript |
|---|---|---|
| `src/lattice.rs` | `influence` in `sim/vlm.js`, the wing-lift setup | bit for bit |
| `src/lib.rs` | `fly` in `sim/panelFlight.js` and `flow`/`step` in `sim/paper.js`, realistic model | positions within about 1e-12 m on practice throws, 3e-8 m on long scored flights |

JavaScript is the reference. It is used when the module is not built, so a fresh clone and the Harbor task containers run JavaScript.

- **Changing the physics:** edit the JavaScript. `ported.json` records the files the port was made from, so the Rust engine switches itself off and `rust.test.js` fails until the change is made here too. Then update the hashes with `sha256sum sim/panelFlight.js sim/paper.js sim/vlm.js`.
- **Flight paths** from the Rust engine hold only what the judge reads (time, position, flex, ceiling hits). Code that draws or replays a flight imports `sim/panelFlight.js` directly.
- **Not ported:** fold checking, plane geometry, the sheet setup in `paper()` and scoring.
- A build left over from older Rust sources is not detected; rebuild after pulling changes to `src/`.
