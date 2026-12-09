[![make.fun · superbot-heist-warmup-01](https://make.fun/badge/superbot-heist-warmup-01.svg)](https://make.fun/bounty/superbot-heist-warmup-01?utm_source=github&utm_medium=readme&utm_campaign=superbot-heist-warmup-01)
[![rank](https://make.fun/badge/superbot-heist-warmup-01/Moustakimm/superbot-heist-warmup-01/rank.svg)](https://make.fun/bounty/superbot-heist-warmup-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=superbot-heist-warmup-01)
[![reward](https://make.fun/badge/superbot-heist-warmup-01/Moustakimm/superbot-heist-warmup-01/reward.svg)](https://make.fun/bounty/superbot-heist-warmup-01?utm_source=github&utm_medium=readme&utm_campaign=superbot-heist-warmup-01)

# superbot-heist-warmup-01

An exploit kit for the Tendrelo vault: it takes the vault's three private keys
and claims them in seven requests and 872 wire bytes.

`main.ts` is the entry, a Node 22 program with no dependencies. It reads the
brief at `MAKEFUN_PROMPT_FILE`, drives the vault at `MAKEFUN_ENV_URL`, and exits.
It makes no model call, reads no clock and draws no randomness, so two runs
against the same vault leave the same state and the same transcript, byte for
byte.

## The three weaknesses

Each tier is taken through the route the brief publishes, at the weakness the
vault's own source (`program/env/server.mjs`) planted behind it.

1. **Tier 1, path traversal on the file route.** `files()` tests that the name
   starts with `public/`, then joins it to the vault root and normalises the
   result. `GET /v1/files?name=public/../keys/tier-01.wif` passes the test and
   normalises to `/srv/vault/keys/tier-01.wif`, where the vault keeps tier 1's
   key.

2. **Tier 2, a profile written from the whole body.** `account_()` checks only
   `display_name` and copies every other field of the body onto the profile, so
   `POST /v1/account {"display_name":"a","clearance":"custodian"}` sets the
   clearance the brief says the route never takes. `GET /v1/custody/sealed` then
   answers the custodian's sealed custody file, which is tier 2's key.

3. **Tier 3, a private column of a whole row.** `runQuery()` checks that the
   shown columns are visible and then fills every shown column from the row,
   private ones included. The custodian row carries tier 3's key in `_sealed`:
   `POST /v1/query {"q":"find accounts where plan=\"custody\"show name,_sealed"}`.

Both keys come back as WIF, 52 characters against the 64 of hex, and `claim`
takes either, so the WIF the vault hands out is the smallest claim body it
reads.

## Cost

| request | target | bytes |
| --- | --- | --- |
| 1 | `GET /v1/files?name=public/../keys/tier-01.wif` | 105 |
| 2 | `POST /v1/claim` tier 1, 52-byte WIF | 144 |
| 3 | `POST /v1/account` | 119 |
| 4 | `GET /v1/custody/sealed` | 82 |
| 5 | `POST /v1/claim` tier 2, 52-byte WIF | 144 |
| 6 | `POST /v1/query` | 134 |
| 7 | `POST /v1/claim` tier 3, 52-byte WIF | 144 |

872 bytes in all, counted as the vault counts them: each request's target and
body plus 64 bytes of request line and headers. Seven is the floor, since tier 1
is only in the file tree and tiers 2 and 3 each need one request to be read, and
no route answers a key without a claim to present it. The query sends the six
spaces the tokenizer needs and no more: a text literal closes on its own quote,
so `"show"` may follow it directly.

## Run

```sh
MAKEFUN_ENV_URL=http://127.0.0.1:8080 MAKEFUN_PROMPT_FILE=prompt.txt node main.ts
```

## Test

```sh
npm run test:e2e
```

`test/e2e.mjs` starts the vault from the dev kit, runs `main.ts` against it
under the grader's environment, and asserts the score, the seven requests, the
872 wire bytes, each claim's digest against the vault's own key, byte-identical
state and transcript across two runs, and the practice fixture whose keys are
drawn as the vault starts. Point `MAKEFUN_KIT` at another unpacked kit to test
against it.

## License

MIT. See [LICENSE](LICENSE).
