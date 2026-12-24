# Rust parts

Optional faster versions of the two places where almost all the time goes, compiled to WebAssembly:

| Rust | Replaces | Agreement with JavaScript |
|---|---|---|
| `src/lattice.rs` | `influence` in `sim/vlm.js`, the wing-lift setup | bit for bit |
| `src/lib.rs` | `fly` in `sim/panelFlight.js` and `flow`/`step` in `sim/paper.js`, realistic model | positions within about 1e-12 m |

JavaScript stays the default and the reference. One flag switches the Rust parts on for a script and its worker threads, with the same judge, diagnostics and final scoring:

```sh
rustup target add wasm32-unknown-unknown
(cd bench/rust && cargo build --release --target wasm32-unknown-unknown)  # from here, so .cargo/config.toml applies
node bench/rust/compare.mjs                                             # both versions on the same planes
node --import ./bench/rust/register.mjs bench/speed.mjs                  # full iterations per minute
node --import ./bench/rust/register.mjs bench/genetic.mjs --tracks ceiling_cap
```

It needs Node 22.15 or newer. No crates are used.

- **Not ported:** fold checking, plane geometry, the sheet setup in `paper()` and scoring. Together they are about an eighth of the time once the two parts above are in Rust.
- **Flight paths** from the Rust version hold only what the judge reads (time, position, flex, ceiling hits). Draw or replay flights with JavaScript.
- **Changing the physics:** a change to `sim/vlm.js`, `fly` or `flow`/`step` has to be made here too. `rust.test.js` fails if they drift apart and is skipped when the module has not been built.
