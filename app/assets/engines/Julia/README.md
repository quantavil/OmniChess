# Julia 1.1

Chess engine with a 984-byte neural evaluator, MIT licensed (`LICENSE`).

`julia.wasm` (wasm32 + simd128) is copied from
[quantavil/userscript `super-chess-bot/engine`](https://github.com/quantavil/userscript/tree/main/super-chess-bot/engine),
which carries the patched source of [anandh8x/julia](https://github.com/anandh8x/julia) `v1.1.0`.

SHA-256: `c68bcf962bd8d83914f3b74ea43058e5daf1949419a86b61b8e9cecb0275bd53`

Standard chess and Chess960 only. It has no strength limiting of its own, so the ELO
setting only caps the search depth.
