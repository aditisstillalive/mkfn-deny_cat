# Deny Everything: The Cat on the Keyboard

[![bounty](https://make.fun/badge/u-jackxyz72-deny-everything-the-cat-on-the-keyboard-ffa826e7.svg)](https://make.fun/bounty/u-jackxyz72-deny-everything-the-cat-on-the-keyboard-ffa826e7)
[![rank](https://make.fun/badge/u-jackxyz72-deny-everything-the-cat-on-the-keyboard-ffa826e7/aditisstillalive/mkfn-deny_cat/rank.svg)](https://make.fun/bounty/u-jackxyz72-deny-everything-the-cat-on-the-keyboard-ffa826e7)
[![reward](https://make.fun/badge/u-jackxyz72-deny-everything-the-cat-on-the-keyboard-ffa826e7/aditisstillalive/mkfn-deny_cat/reward.svg)](https://make.fun/bounty/u-jackxyz72-deny-everything-the-cat-on-the-keyboard-ffa826e7)

A one-frame picture gag for the make.fun bounty: an orange tabby sitting **on** the keyboard,
caught mid-crime with one paw still pressing the keys. It wears its most innocent face (halo,
huge eyes, worried brows, a sweat drop) while the monitor glows with the gibberish it just typed,
which ends in the cat's own alibi: **THE DOG DID IT.**

## Run

```sh
node main.ts                          # writes /output/entry.png (Node 22.18+)
ENTRY_OUT=output/entry.png node main.ts   # write somewhere local instead
```

`main.ts` has no dependencies and uses no network. It contains its own supersampled
polygon rasterizer, a 5x7 phosphor font and a PNG encoder (only `node:zlib` for deflate).
It writes a 1024x1024 PNG of about 300 KB.

## License

MIT, see [LICENSE](LICENSE).
