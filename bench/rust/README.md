# Rust prototype of the flight loop

An experiment, not used by the benchmark. It ports `fly` (`sim/panelFlight.js`) and `flow`/`step` (`sim/paper.js`), realistic model only, to Rust compiled to WebAssembly. JavaScript still builds the plane and solves the wing lattice. The JavaScript version stays the reference.

```sh
rustup target add wasm32-unknown-unknown
(cd bench/rust && cargo build --release --target wasm32-unknown-unknown)  # from here, so .cargo/config.toml applies
node bench/rust/compare.mjs            # both loops on the same planes
node bench/speed.mjs --rust            # full iterations per minute; drop --rust for JavaScript
```

No crates are used. A change to the flight physics in `sim/` has to be made here too; `rust.test.js` fails if the two drift apart, and is skipped when the module has not been built.

Not ported: the final grid's perturbed copies and the judge's diagnostics (`evaluate.mjs` returns the practice score only), and the unrealistic legacy model.
