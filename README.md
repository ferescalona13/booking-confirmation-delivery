# Booking Confirmation Delivery

When a guest books, the API generates a unique 5-character confirmation code
and delivers it to the guest's phone **out-of-band**, not in the HTTP response.
The phone may be offline, the network may drop messages, and acknowledgements
may get lost: the server keeps retrying until the phone acknowledges, and the
guest still sees each confirmation **exactly once**.

Built with NestJS 12 and TypeScript (strict, ESM), no database. The guest's
phone is simulated in the same process, but talks to the API only over HTTP.

- [Quick start](#quick-start)
- [Demo](#demo)
- [API](#api)
- [How it works](#how-it-works)
- [Decisions and why](#decisions-and-why)
- [Failure scenarios](#failure-scenarios)
- [Configuration](#configuration)
- [Tests](#tests)
- [Trade-offs and next steps](#trade-offs-and-next-steps)
- [Assumptions](#assumptions)

## Quick start

Requires Node.js 22 or later (developed on Node 24).

```bash
npm install
npm run start:dev        # http://localhost:3000, reloads on changes
```

Other scripts: `npm run build` then `npm run start:prod`; `npm test` (unit),
`npm run test:e2e` (end-to-end), `npm run lint`.

Data is saved to `data/state.json`. Delete the file to start over.

## Demo

With the app running, walk a confirmation through an offline phone and lost
acks. The commands use bash (on Windows, use Git Bash or WSL).

```bash
API=http://localhost:3000
GUEST=ana@example.com

# 1. Ana's phone is offline before she even books.
curl -X PUT $API/simulator/guests/$GUEST/settings \
  -H 'content-type: application/json' -d '{"online": false}'

# 2. Book. 202 Accepted, and no confirmation code in the response.
curl -X POST $API/bookings \
  -H 'content-type: application/json' \
  -d '{"reservationId": "R123", "guest": "ana@example.com"}'

# 3. Wait ~15 s: the server logs failed attempts with growing delays,
#    and the phone shows nothing received.
curl $API/simulator/guests/$GUEST

# 4. The phone comes back, but every ack it sends is lost.
curl -X PUT $API/simulator/guests/$GUEST/settings \
  -H 'content-type: application/json' -d '{"online": true, "ackLossRate": 1}'

# 5. Retries back off up to 60 s, so wait a minute or two: the server keeps
#    re-sending, and the inbox still holds ONE confirmation, with
#    timesReceived growing and duplicates ignored.
curl $API/simulator/guests/$GUEST

# 6. Acks get through again: the next re-send is acknowledged, and retries stop.
curl -X PUT $API/simulator/guests/$GUEST/settings \
  -H 'content-type: application/json' -d '{"ackLossRate": 0}'

# 7. Look the booking up with the code the phone received.
CODE=$(curl -s $API/simulator/guests/$GUEST | sed -E 's/.*"confirmationCode":"([a-z0-9]{5})".*/\1/')
curl $API/$CODE
# {"confirmationCode":"...","reservationId":"R123","guest":"ana@example.com",
#  "delivery":{"status":"ACKNOWLEDGED","attempts":7,...}}
```

For a faster demo (seconds between steps instead of minutes), shorten the
delays in `.env` (see [Configuration](#configuration)):
`DELIVERY_BASE_DELAY_MS=1000`, `DELIVERY_MAX_DELAY_MS=2000` and
`DELIVERY_SEND_TIMEOUT_MS=400`.

## API

### Booking API

| Endpoint | Description |
|---|---|
| `POST /bookings` | Body `{ "reservationId": "R123", "guest": "ana@example.com" }`. Creates the booking and schedules delivery of its code. **202** `{ reservationId, guest, createdAt, delivery: { status } }`, without the code. Repeating the same reservation returns the existing booking; the same reservation with another guest is **409**. Invalid body: **400**. |
| `GET /:code` | Booking details for a confirmation code (case-insensitive): `{ confirmationCode, reservationId, guest, createdAt, delivery: { status, attempts, lastAttemptAt, acknowledgedAt } }`. Malformed code: **400**. Unknown code: **404**. |
| `POST /deliveries/:id/ack` | Called by the guest's phone. Body `{ "ackToken": "..." }` from the message. **200** `{ deliveryId, status, acknowledgedAt }`, also when already acknowledged. Wrong token: **403**. Unknown delivery: **404**. |

Delivery status: `PENDING` (not yet accepted by the phone), `SENT` (accepted,
waiting for the ack), `ACKNOWLEDGED` (done). `PENDING` and `SENT` are retried.

### Simulated guest phones

| Endpoint | Description |
|---|---|
| `POST /simulator/webhook` | Where the server delivers confirmations. Returns **503** when the phone is unreachable. |
| `GET /simulator/guests` | All phones. |
| `GET /simulator/guests/:guest` | One phone: `inbox` (what the guest sees), `stats`, `settings`. |
| `PUT /simulator/guests/:guest/settings` | Any of `{ "online": false, "dropRate": 0.5, "ackLossRate": 1 }`. Works before the guest books. |

## How it works

```mermaid
sequenceDiagram
    participant C as Client
    participant API as Bookings API
    participant S as Storage (JSON file)
    participant W as Delivery worker
    participant P as Guest phone (simulated)

    C->>API: POST /bookings
    API->>S: booking + PENDING delivery (one atomic write)
    API-->>C: 202 Accepted (no code)
    loop every 500 ms until acknowledged
        W->>S: claim due deliveries, schedule next retry
        W->>P: POST webhook {deliveryId, code, ackUrl, ackToken}
        alt phone reachable
            P-->>W: 200 → status SENT
            P->>P: store if new deliveryId, ignore if duplicate
            P->>API: POST /deliveries/:id/ack {ackToken}
            API->>S: status ACKNOWLEDGED (retries stop)
        else offline / dropped / timeout
            P--xW: error → stays due, retried with backoff
        end
    end
    C->>API: GET /:code
    API-->>C: booking details + delivery status
```

1. **`POST /bookings`** generates the code and stores the booking **together
   with a `PENDING` delivery record** in one atomic write. The response is
   `202 Accepted` without the code: the guest gets it from the delivery.
2. **The delivery worker** polls every 500 ms. It *claims* due deliveries,
   which counts the attempt and sets `nextAttemptAt` to the next retry time in
   the same atomic write, then POSTs each one to the guest's webhook.
3. **The phone** stores the confirmation if it hasn't seen that `deliveryId`
   before, and acks every message it receives, duplicates included, by
   calling the `ackUrl` with the `ackToken`.
4. **The ack** marks the delivery `ACKNOWLEDGED`, and the worker stops picking
   it up. Without an ack, the delivery becomes due again at `nextAttemptAt`.

### Code layout

```
src/
  bookings/      POST /bookings, GET /:code, confirmation code generator
  deliveries/    delivery worker, backoff, ack endpoint, webhook channel, config
  simulator/     simulated guest phones (the other end of the webhook)
  storage/       async state store: JSON file and in-memory drivers
  common/        injectable clock
test/            end-to-end tests and the test harness
```

## Decisions and why

**Delivery is at-least-once, plus de-duplication on the phone.** Exactly-once
delivery over an unreliable network is impossible: if the phone receives a
message but its ack is lost, the server cannot tell that apart from a lost
message, so it must re-send. Every message therefore carries a stable
`deliveryId`, and the phone ignores ids it has already stored. The server
guarantees *eventually delivered*; the phone guarantees *shown once*. Together
the guest gets the confirmation effectively once.

**The ack is a separate request, not the webhook's 200.** A 200 only means
the request arrived. A separate ack models the real case where the phone gets
the message but the ack never makes it back. The phone acks duplicates too:
that is what stops the retries after a lost ack.

**Webhook to a simulated phone app as the channel.** It matches the spec's
"device sends back an acknowledgement", and a phone app can de-duplicate, which
email can't: a re-sent email is a visible duplicate in the guest's inbox. The
worker only depends on the `DeliveryChannel` interface, so email or push would
be another implementation.

**Outbox pattern, with one field as lock, retry timer and crash recovery.** The
delivery is stored in the same write as the booking, so a booking can never
exist without a delivery that will carry its code. When the worker claims a
delivery, it moves `nextAttemptAt` to the next retry time in the same atomic
write. Nothing else picks it up until then (lock); if no ack has arrived by
then, it is due again (retry timer); if the process dies mid-send, it is retried
after a restart (crash recovery). No separate lock or "in flight" state can be
left stuck.

**Exponential backoff with jitter, retrying forever.** The retry ceiling
doubles per attempt (4 s, 8 s, 16 s ... capped at 60 s) and the delay is random
in its upper half. An offline phone costs a handful of attempts per hour, not
thousands, and when many phones reconnect at once their retries spread out. The
delay never drops near zero, so it always stays longer than one send's timeout;
startup rejects a configuration where it wouldn't. The spec says to keep trying
until delivered, so there is no maximum number of attempts.

**An ack token, so only the phone can acknowledge.** Each delivery has a random
secret sent only inside the message. The ack must present it, compared in
constant time. Knowing a delivery id is not enough to mark someone else's
confirmation as delivered. The token never appears in API responses.

**`POST /bookings` is idempotent per reservation.** A retried or
double-submitted request returns the existing booking instead of creating a
second code, so one reservation can never produce two confirmations. The same
reservation with a different guest is a conflict (409).

**The code is not in the POST response.** The spec requires out-of-band
delivery; returning the code would let the caller skip the channel entirely.

**Codes: 5 characters of `a-z0-9` from `crypto.randomInt`.** That gives about
60 million codes, and they are unpredictable. Codes are looked up
case-insensitively, so `A2B34` works like `a2b34`. Uniqueness is enforced by
checking and claiming the code inside a single atomic store update, with up to
10 retries on collision. A separate "check, then insert" would let two
requests claim the same code.

**Storage: one JSON file behind an async interface.** It meets "no database,
asynchronous reads and writes", and pending deliveries survive a restart, which
"eventually delivered" requires. Updates run one at a time on a copy of the
state, which replaces the real state only after it has been saved, so each
update is all-or-nothing. Writes go to a temp file that is then renamed over the
real one, so a crash can't leave a half-written file. A corrupted file stops
startup instead of being silently replaced with empty data.

**Single process, with the simulator inside it.** This keeps the demo to one
command. The simulator shares no code paths or storage with the API: webhook
in, ack out, over real HTTP. `SIMULATOR_ENABLED=false` plus `GUEST_WEBHOOK_URL`
points the API at any other device service.

## Failure scenarios

| What goes wrong | What happens |
|---|---|
| Phone offline or unreachable | The send fails (503, connection error or timeout). The delivery stays `PENDING` and is retried with backoff until the phone is back. |
| Message lost on the way | Same as offline: no 2xx, retried. |
| Phone gets the message, ack lost | The delivery stays `SENT` and is re-sent at the next retry. The phone ignores the duplicate but acks again. |
| Ack arrives before the webhook response | Handled: a late "sent" result never changes an `ACKNOWLEDGED` delivery back. |
| Server crashes mid-send | The delivery was already rescheduled when claimed, so it is retried after the restart. |
| Server restarts with pending deliveries | They are in `data/state.json`; the worker resumes them. Covered by an end-to-end test. |
| Same booking posted twice, or concurrently | One booking and one delivery; the repeat gets the same booking back. |
| Two worker polls at once | The atomic claim moves `nextAttemptAt` forward, so a delivery is sent once per retry. |
| Someone acks with a guessed delivery id | 403: the ack token doesn't match. |

## Configuration

Every setting has a default, so the app runs without any. To change them,
copy `.env.example` to `.env` or set environment variables (which take
precedence). Invalid values stop startup with a clear error.

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP port. |
| `STORAGE_DRIVER` | `file` | `file` (survives restarts) or `memory`. |
| `STORAGE_FILE` | `data/state.json` | Data file for the `file` driver. |
| `STORAGE_LATENCY_MS` | `0` | Simulated I/O latency for the `memory` driver. |
| `DELIVERY_WORKER_ENABLED` | `true` | Run the background delivery worker. |
| `DELIVERY_POLL_INTERVAL_MS` | `500` | How often the worker looks for due deliveries. |
| `DELIVERY_BATCH_SIZE` | `20` | Max deliveries attempted per poll. |
| `DELIVERY_BASE_DELAY_MS` | `4000` | First retry ceiling; doubles per attempt. |
| `DELIVERY_MAX_DELAY_MS` | `60000` | Retry ceiling cap. |
| `DELIVERY_SEND_TIMEOUT_MS` | `1500` | A send taking longer counts as failed. Must be under half of the base delay. |
| `GUEST_WEBHOOK_URL` | `http://localhost:$PORT/simulator/webhook` | Where confirmations are sent. |
| `PUBLIC_BASE_URL` | `http://localhost:$PORT` | Base of the ack URL in each message. |
| `SIMULATOR_ENABLED` | `true` | Serve the simulated phones in this process. |
| `SIMULATOR_DROP_RATE` | `0` | Default share of incoming messages a phone loses (0 to 1). |
| `SIMULATOR_ACK_LOSS_RATE` | `0` | Default share of acks lost on the way back (0 to 1). |

## Tests

```bash
npm test             # 48 unit tests
npm run test:e2e     # 15 end-to-end tests
```

**Unit tests** cover the storage guarantees (copies on read, all-or-nothing
updates, concurrent check-then-insert, restart, corrupted files), code
generation and collisions, booking idempotency, backoff, the worker (retries,
timeouts, acks, an ack arriving mid-send, concurrent polls) and the simulated
phone.

**End-to-end tests** run the whole app on a real HTTP port: real webhooks to
the simulator, real acks back. A test harness controls the clock and when the
worker polls, so the tests are deterministic without mocking any HTTP, storage
or simulator logic. Scenarios: phone online; offline then back; acks lost;
**20 guests with 50% of messages and 50% of acks lost** (seeded randomness), where
each guest ends up with exactly their one code; **a server restart** with a
pending delivery; and the real background worker on real time.

## Trade-offs and next steps

Choices made for the challenge's scale and time box, and what production
would need:

- **Storage.** Every update copies and rewrites the whole state, and finding
  due deliveries or a reservation scans everything. Fine for thousands of
  bookings; in production, a database with indexes on
  `(status, nextAttemptAt)` and a unique `reservationId`.
- **Single instance.** The claim-as-lock design already works across workers
  sharing one store, but a JSON file can't be shared between processes. With a
  database, the claim becomes a conditional update
  (`... WHERE nextAttemptAt <= now`), or a queue with visibility timeouts.
- **Retries never stop.** As the spec requires. In production, alert after N
  attempts or some hours, and give support a way to see stuck deliveries.
- **Simulator memory.** The phone's de-duplication memory is in-memory; a real
  app would keep it in local storage so it survives the app restarting.
- **Security.** Webhooks aren't signed, and the API has no authentication or
  rate limiting. `GET /:code` exposes the guest's email to anyone with the
  code, and 5-character codes could be guessed by trying many. Next: HMAC-signed
  webhooks, auth on `POST /bookings`, rate limiting on `GET /:code`, and maybe
  masking the email.
- **Observability.** Logs only. Next: metrics for attempts, time to ack and
  pending deliveries; a health check; OpenAPI docs.

## Assumptions

- `guest` is the guest's email address; it identifies their phone. It is
  stored in lowercase.
- A `reservationId` belongs to one guest and gets one confirmation code.
- Codes are lowercase letters and digits, as in the challenge's `a2b34`, and
  are matched case-insensitively.
- "Never receive the same confirmation twice" means the guest never *sees* it
  twice. The network may carry it more than once, which is unavoidable with
  retries, and the phone de-duplicates.
- Retry timings are short so the demo is quick to watch; production would use
  longer ones.
