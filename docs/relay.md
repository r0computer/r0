# Run an r0 relay

The relay is the first hop of every r0 request. It sees the user's IP address and an opaque Oblivious HTTP (RFC 9458)
blob; the r0 gateway behind it sees the blob and the relay's IP, never the user's. When someone other than r0 runs the
relay, no single party sees both who a user is and what they send. Inside the blob, the message is encrypted again
to the model enclave, so neither the relay nor the gateway can read it.

## What it does

| Path | Behaviour |
|---|---|
| `POST /api/relay` | Forwards the request body to the r0 gateway (`/gateway`) with only `content-type: message/ohttp-chunked-req`. No client IP, no client headers. Streams the encrypted answer back, and ends the request when the user stops. Rate limit per client IP. |
| `GET /api/config`, `/api/registry`, `/api/receipts/proof`, `/api/ohttp-keys`, `/api/ohttp-keys-ext`, `/api/health`, `/api/status` | Public, read-only data the app needs. Proxied without client IP or headers. |
| `POST /api/credits/buy` | Paid credit purchase with test USDC (x402 on Base Sepolia). Proxied with only the payment headers. Purchases with real USDC on Base (`/api/credits/base/*`) are not on this list. |
| `POST /api/credits/free` | Refused (403): free daily credits are limited per IP address at r0, so they cannot be given out through a relay. |
| `POST /api/credits/shielded-trial` | Refused (403) for the same reason: the free Shielded trial is counted per IP address at r0. The app then says so when a user sends a trial message; an invite code still works. |
| Anything else under `/api/` | 404. The relay is not an open proxy. |
| Other paths | The app files, if `R0_APP_DIR` is set (a copy you made with `mirror`, see below). |

Logs: one line at start and hourly counts (relayed, proxied, refused). No IPs, no paths, no content.

## Run it

Requirements: Node.js 22 or newer. One file, no dependencies: `r0-relay.mjs` (download from the docs site, with its SHA-256 next to it).

```sh
# 1. a copy of the app, every file checked against the published build manifest
node r0-relay.mjs mirror ./app
#    or pin the build you checked (root hash from `node r0.mjs verify-app`); it stops if the live build is another one
node r0-relay.mjs mirror ./app <root hash>

# 2. the relay, serving that copy
HOST=127.0.0.1 PORT=8080 R0_APP_DIR=./app node r0-relay.mjs
```

At start the relay checks the copy in `R0_APP_DIR` again, file by file against its build manifest, and refuses to start
if a file is missing or was changed (make a fresh copy with `mirror`). Its first log line names the root hash it
serves; compare it with the one on r0's Verify this app list. `node r0-relay.mjs help` prints the commands and
settings. A port already in use, a bad `PORT` or a folder without a copy stops it with one plain sentence.

Put it behind your own TLS reverse proxy (browsers need HTTPS). Then set `R0_TRUST_PROXY=1` so the rate limit uses the
client IP from `X-Forwarded-For`. It takes the last address in that header, the one your proxy adds; earlier ones come from
the client and can be made up. The limit counts a whole IPv6 /64 as one client (one user usually holds all of it) and
an IPv4 address on its own. It keeps at most 200,000 clients in memory; when that many are active within one minute, a
new client gets 429 until older entries expire.

| Variable | Default | Meaning |
|---|---|---|
| `R0_GATEWAY` | `https://app.r0.computer/api` | r0 gateway API base |
| `R0_APP_DIR` | (none) | Serve the app from this folder |
| `HOST`, `PORT` | `127.0.0.1`, `8080` | Listen address |
| `R0_RELAY_LIMIT` | `360` | Requests per client IP per minute |
| `R0_TRUST_PROXY` | off | Take the client IP from `X-Forwarded-For` |
| `R0_APP_ORIGIN` | `https://app.r0.computer` | Where `mirror` copies the app from |

Users open your origin. The app's How it works screen then says that your host runs the relay and r0 runs only the
gateway, and its Verify this app screen shows the root hash of the copy you serve, which users can compare with the
list r0 publishes.

## Standard OHTTP relays

r0's gateway also takes plain Oblivious HTTP as RFC 9458 defines it (`message/ohttp-req`, answered with `message/ohttp-res`), next to the chunked form the app uses. So a relay that knows nothing about r0, such as a commercial OHTTP relay service, can carry r0 traffic. The operator points it at:

```
https://app.r0.computer/api/gateway
```

What changes with plain messages:

- The whole answer is encrypted at once. A chat answer arrives in one piece at the end, padded to a size class (powers of two up to 1 MB, then 128 KB steps), so the relay sees no stream of pieces. It still sees the answer's size class (its length to within about a factor of two) and when it arrives, which grows with the answer's length: the steady pace of chunked answers does not apply.
- There is no forward secrecy for the answer on the relay layer. The extension r0 uses for that works only with chunked messages, so a plain request that asks for it is refused. The message to the model is still encrypted to the enclave either way.
- Answers are limited to 8 MB; a longer one is replaced by an error inside the encrypted answer (its credits are spent). The gateway holds at most 8 plain answers at a time and asks others to retry.

The command line can use it today: `node r0.mjs chat --relay https://relay.example/path --plain-ohttp "question"` (any command that talks to r0 takes the two options).

Direct requests still link you. Without more, every command first fetches r0's configuration directly, a moment before its relayed request, so r0 could match the two by time and the relay would hide little. To avoid that, save the configuration once (at another time, or from another network) and pass it:

```
node r0.mjs save-config r0-config.json
node r0.mjs keylog --relay https://relay.example/path --config r0-config.json
```

With `--relay` and `--config` the key log check, enclave checks, receipts, `sync-delete` and `witness` make no direct request to r0; the saved keys are still checked against the key log, through the relay. The relay keys change daily, so save the configuration again within a day. Two things stay direct: free credits for `r0 chat` (r0 gives them out per IP address, so a chat right after can be linked by time) and `r0 certs`. The TLS certificate check is skipped with `--relay`. The web app always uses chunked messages, through r0's relay or one run with this package. r0's code passes the complete example in RFC 9458 Appendix A byte for byte.

Commercial OHTTP relays need an agreement and an account with their operator, which r0 does not have yet: **soon**. Until then, a relay run with this package by someone other than r0 is the way to split who you are from what you send.

## What you are trusted with, and what not

- You see user IPs and the timing and size of requests. Do not log them; the relay does not.
- You cannot read messages, answers or which model is used: they are encrypted to r0's gateway key, and the message
  inside again to the attested enclave.
- You serve the app's code. Users can check your copy against r0's published build hashes; serve exactly what
  `mirror` produced.
- Intel's public certificate collateral (for checking enclave quotes) also travels through the relay, inside the
  encrypted blob, so the app served by your relay talks only to your relay.
- If you collude with r0 (share logs), the IP separation is gone. That is why the relay should be run by someone
  independent of r0.
