# Booking Confirmation Delivery

When a guest books, the API generates a unique 5-character confirmation code
and delivers it to the guest **out-of-band**, not in the HTTP response: by
push to the guest's device by default, or by SMS or email. The guest may be unreachable, messages may get lost, and
acknowledgements may get lost: the server keeps retrying until the guest
acknowledges, and the guest still sees each confirmation **exactly once**. If
the guest changes their contact before acknowledging, the code goes to the
**new contact only**.

Built with NestJS 12 and TypeScript (strict, ESM), no database. The guest
devices, SMS gateway, email provider and inboxes are simulated in the same
process, but talk to the API only over HTTP.

- [Change 1: SMS or email, and contact changes](#change-1-sms-or-email-and-contact-changes)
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
- [Not built](#not-built)
- [AI log](#ai-log)
- [Time spent](#time-spent)

The same run instructions, assumptions, AI log and time spent are also in
[docs/README.md](docs/README.md).

## Change 1: SMS or email, and contact changes

> Guests can now receive the code by SMS or by email. If a guest changes their
> contact before they acknowledge, the code must go to the new contact only,
> and the guest must still never receive the same confirmation twice.

Approach:

1. Push stays the default: `POST /bookings` keeps `{ reservationId, guest }` and sends the code to the guest's device; an optional `contact` starts on SMS or email instead.
2. Each delivery records its contact (`push`, `sms` or `email`), and one signed webhook channel routes it to the device, the SMS gateway or the email provider.
3. `PUT /bookings/:reservationId/contact` (SMS, email, or back to push) marks the current delivery `SUPERSEDED` and creates one to the new contact in a single atomic update; a superseded delivery is never sent again and its ack is refused (409).
4. Every device and inbox de-duplicates by confirmation code, so retries and even push → SMS → push show the code once.
5. After the ack a change is refused (409), the same contact again changes nothing, and version 1 data files are upgraded to push contacts on load.

What the change can't do: a message already on its way to the old contact
when the change commits (at most one attempt in flight) can't be recalled, and
an old contact that received the code before the change keeps it. See
[Failure scenarios](#failure-scenarios).

## Quick start

Requires Node.js 22 or later (developed on Node 24).

```bash
npm install
npm run start:dev        # http://localhost:3000, reloads on changes
```

Other scripts: `npm run build` then `npm run start:prod`; `npm test` (unit),
`npm run test:e2e` (end-to-end), `npm run lint`.

Interactive API docs (Swagger UI): <http://localhost:3000/docs>. The OpenAPI
document is at `/docs-json`.

Data is saved to `data/state.json`. Delete the file to start over.

Manual testing: `docs/Manual_Testing_Plan.pdf` (67 step-by-step cases) and
the matching Postman collection in `docs/postman/` (folders A to I run in the
Collection Runner; start the app with the fast demo settings below). Both
cover Change 1: SMS from the start (TC-55 to TC-60) and contact changes from
push to SMS, to email and back to push (section I, TC-61 to TC-67).

## Demo

With the app running, walk a confirmation through an offline device, a contact
change to SMS, and lost acks. The commands use bash (on Windows, use Git Bash
or WSL). Phone numbers go in URLs as `%2B34...` (an encoded `+`).

```bash
API=http://localhost:3000
GUEST=ana@example.com
PHONE=%2B34600111222

# 1. Ana's device is off before she even books.
curl -X PUT $API/simulator/guests/$GUEST/settings \
  -H 'content-type: application/json' -d '{"online": false}'

# 2. Book. 202 Accepted, and no confirmation code in the response. With no
#    contact given, the code goes to her device by push.
curl -X POST $API/bookings -H 'content-type: application/json' \
  -d '{"reservationId": "R123", "guest": "ana@example.com"}'

# 3. Wait ~15 s: the server logs failed push attempts with growing delays.

# 4. Ana switches to SMS. Her phone drops every ack, for now.
curl -X PUT $API/simulator/inboxes/$PHONE/settings \
  -H 'content-type: application/json' -d '{"ackLossRate": 1}'
curl -X PUT $API/bookings/R123/contact -H 'content-type: application/json' \
  -d '{"channel": "sms", "address": "+34600111222"}'

# 5. Her device comes back on: it gets nothing, the code goes by SMS only.
curl -X PUT $API/simulator/guests/$GUEST/settings \
  -H 'content-type: application/json' -d '{"online": true}'

# 6. Wait a minute or two: the server keeps re-sending the SMS, and the
#    phone still holds ONE confirmation, timesReceived growing. The device
#    still has nothing (404: nothing received).
curl $API/simulator/inboxes/$PHONE
curl $API/simulator/guests/$GUEST

# 7. Acks get through again: the next re-send is acknowledged, retries stop.
curl -X PUT $API/simulator/inboxes/$PHONE/settings \
  -H 'content-type: application/json' -d '{"ackLossRate": 0}'

# 8. Look the booking up with the code from the SMS.
CODE=$(curl -s $API/simulator/inboxes/$PHONE | sed -E 's/.*"confirmationCode":"([a-z0-9]{5})".*/\1/')
curl $API/$CODE
# {"confirmationCode":"...","reservationId":"R123","guest":"ana@example.com",
#  "contact":{"channel":"sms","address":"+34600111222"},
#  "delivery":{"status":"ACKNOWLEDGED",...}}
```

For a faster demo (seconds between steps instead of minutes), shorten the
delays in `.env` (see [Configuration](#configuration)):
`DELIVERY_BASE_DELAY_MS=1000`, `DELIVERY_MAX_DELAY_MS=2000` and
`DELIVERY_SEND_TIMEOUT_MS=400`.

## API

Also in Swagger UI at `/docs`, where every endpoint can be tried out.

### Booking API

The guest is an email address (stored in lowercase); it also identifies their
device for push. A contact is `{ "channel": "push" }` (the guest's device, the
default), `{ "channel": "sms", "address": "+34600111222" }` (E.164 phone
number; spaces, dashes, dots and brackets are removed) or
`{ "channel": "email", "address": "ana@example.com" }` (stored in lowercase).
Responses show a push contact with the guest's email as its address.

| Endpoint | Description |
|---|---|
| `POST /bookings` | Body `{ "reservationId": "R123", "guest": "ana@example.com" }`, plus an optional `contact` for SMS or email from the start. Creates the booking and schedules delivery of its code, by push unless a contact is given. **202** `{ reservationId, guest, contact, createdAt, delivery: { status } }`, without the code. Repeating the same reservation returns the existing booking; the same reservation for another guest, or with another contact, is **409** (change the contact with the endpoint below). Invalid body: **400**. |
| `PUT /bookings/:reservationId/contact` | Body: the new contact (SMS, email, or `{ "channel": "push" }` to go back to the device). Sends the code to the new contact only: retries to the old one stop at once. **200** `{ reservationId, guest, contact, createdAt, delivery: { status } }`. The same contact again changes nothing. Already acknowledged: **409**. Unknown reservation: **404**. Invalid contact: **400**. |
| `GET /:code` | Booking details for a confirmation code (case-insensitive): `{ confirmationCode, reservationId, guest, contact, createdAt, delivery: { status, attempts, lastAttemptAt, acknowledgedAt } }`, the delivery to the current contact. Malformed code: **400**. Unknown code: **404**. Over 60 lookups a minute from one IP: **429** with `Retry-After`. |
| `POST /deliveries/:id/ack` | Called when the guest has the code (by the device app, or the link in the SMS or email). Body `{ "ackToken": "..." }` from the message. **200** `{ deliveryId, status, acknowledgedAt }`, also when already acknowledged. Wrong token: **403**. Unknown delivery: **404**. Delivery to a contact the guest has since replaced: **409**. |

### Health

| Endpoint | Description |
|---|---|
| `GET /health` | Readiness: `storage` (readable within 1 s), `deliveryWorker` (completed a poll in the last 30 s) and `deliveries` (pending count, oldest age). **200** when all are up; **503** if storage or the worker is down. A delivery pending over an hour makes it `degraded`, still 200. |
| `GET /health/live` | Liveness: **200** while the process runs. Checks nothing else. |

Delivery status: `PENDING` (not yet accepted by the channel), `SENT`
(accepted, waiting for the ack), `ACKNOWLEDGED` (done), `SUPERSEDED` (the
guest changed contact; replaced by a delivery to the new one). Only `PENDING`
and `SENT` are retried.

### Simulated guest devices, SMS gateway, email provider and inboxes

| Endpoint | Description |
|---|---|
| `POST /simulator/webhook` | The guest devices' webhook, where push confirmations go. Requires a valid signature (**401** otherwise). Returns **503** when the device is unreachable. |
| `POST /simulator/sms` | The SMS gateway, same rules. |
| `POST /simulator/email` | The email provider, same rules. |
| `GET /simulator/guests` | All guest devices (push). |
| `GET /simulator/guests/:guest` | One device: `inbox` (what the guest sees), `stats`, `settings`. |
| `PUT /simulator/guests/:guest/settings` | Any of `{ "online": false, "dropRate": 0.5, "ackLossRate": 1 }`. Works before the guest books. |
| `GET /simulator/inboxes` | All SMS and email inboxes. |
| `GET /simulator/inboxes/:address` | One inbox, by phone number or email address. |
| `PUT /simulator/inboxes/:address/settings` | Same settings as a device. |

A guest's device and a mailbox at the same email address are separate.

## How it works

```mermaid
sequenceDiagram
    participant C as Client
    participant API as Bookings API
    participant S as Storage (JSON file)
    participant W as Delivery worker
    participant P as Guest device / SMS gateway / email provider (simulated)

    C->>API: POST /bookings {reservationId, guest}
    API->>S: booking + PENDING delivery to the contact (one atomic write)
    API-->>C: 202 Accepted (no code)
    loop every 500 ms until acknowledged
        W->>S: claim due PENDING/SENT deliveries, schedule next retry
        W->>P: POST /webhook, /sms or /email {deliveryId, code, guest, contact, ackUrl, ackToken}, HMAC-signed
        alt reachable
            P-->>W: 200 → status SENT
            P->>P: store if new code, ignore if duplicate
            P->>API: POST /deliveries/:id/ack {ackToken}
            API->>S: status ACKNOWLEDGED (retries stop)
        else offline / dropped / timeout
            P--xW: error → stays due, retried with backoff
        end
    end
    opt guest changes contact before acknowledging
        C->>API: PUT /bookings/:reservationId/contact
        API->>S: old delivery SUPERSEDED + new PENDING delivery (one atomic write)
    end
    C->>API: GET /:code
    API-->>C: booking details + delivery status
```

1. **`POST /bookings`** generates the code and stores the booking **together
   with a `PENDING` delivery record** to the guest's contact (push to their
   device unless the request gives SMS or email) in one atomic write. The response is `202 Accepted` without the code: the guest gets it
   from the delivery.
2. **The delivery worker** polls every 500 ms. It *claims* due deliveries,
   which counts the attempt and sets `nextAttemptAt` to the next retry time in
   the same atomic write, then sends each one to the guest's device, the SMS
   gateway or the email provider, depending on the delivery's contact.
3. **The device or inbox** stores the confirmation if it hasn't seen that code before,
   and acks every message it receives, duplicates included, by calling the
   `ackUrl` with the `ackToken` (a real guest would tap the link).
4. **The ack** marks the delivery `ACKNOWLEDGED`, and the worker stops picking
   it up. Without an ack, the delivery becomes due again at `nextAttemptAt`.
5. **A contact change** marks the current delivery `SUPERSEDED` and starts a
   new one to the new contact, in one atomic write. The worker only claims
   `PENDING` and `SENT` deliveries, so the old contact is never sent to again.

### Code layout

```
src/
  bookings/      POST /bookings, GET /:code, confirmation code generator
  deliveries/    delivery worker, backoff, ack endpoint, webhook channel (push/SMS/email), config
  simulator/     simulated guest devices, SMS gateway, email provider and inboxes
  health/        GET /health and /health/live
  storage/       async state store: JSON file and in-memory drivers
  common/        clock, contact (push/SMS/email) validation, signatures, OpenAPI setup
test/            end-to-end tests and the test harness
```

## Decisions and why

**Delivery is at-least-once, plus de-duplication at the receiving end.**
Exactly-once delivery over an unreliable network is impossible: if the guest
receives a message but its ack is lost, the server cannot tell that apart from
a lost message, so it must re-send. Every message therefore carries the
confirmation code, and the receiving device or inbox shows each code once, the
way an SMS or email provider honours an idempotency key. The server guarantees
*eventually delivered*; the receiver guarantees *shown once*. Together the
guest gets the confirmation effectively once.

**The ack is a separate request, not the receiver's 200.** A 200 only means
the device or provider accepted the message. A separate ack (in real life, the
app confirming, or the guest tapping the link in the SMS or email) models the case where the message
arrives but the ack never makes it back. Duplicates are acked too: that is
what stops the retries after a lost ack.

**Push stays the default; SMS and email are added behind the same channel
(Change 1).** `POST /bookings` keeps its original body and still delivers by
push, so existing clients work unchanged. Each delivery records its contact,
and the webhook channel sends it to the guest's device, the SMS gateway or the
email provider accordingly (`GUEST_WEBHOOK_URL`, `SMS_GATEWAY_URL`,
`EMAIL_PROVIDER_URL`). The worker, retries and acks don't know which channel
is used, so the original retry and de-duplication guarantees hold for all
three. A push contact has no address of its own: it is the guest's device. Phone numbers are validated
and stored in E.164 form (`+34600111222`) and emails in lowercase, so the same
contact typed two ways is still the same contact.

**A contact change replaces the delivery instead of editing it (Change 1).**
A delivery's contact never changes. `PUT /bookings/:reservationId/contact`
marks the current delivery `SUPERSEDED` and creates a new one to the new
contact (new id, new ack token), in one atomic update. That one status does all
the fencing: the worker only claims `PENDING` and `SENT` deliveries, so the
old contact is never claimed again; a send result for the old delivery that
arrives late is ignored; an ack for it is refused (409). Editing the contact in
place instead would let a send claimed just before the change, or its ack,
count for the wrong contact. The code itself doesn't change: it is the
confirmation, and the receiving end de-duplicates on it, so a guest who goes
from push to SMS and back to push still sees it once on the device. After the guest has
acknowledged, a change is refused (409): they already have the code.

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

**An ack token, so only the receiver can acknowledge.** Each delivery has a random
secret sent only inside the message. The ack must present it, compared in
constant time. Knowing a delivery id is not enough to mark someone else's
confirmation as delivered. The token never appears in API responses.

**Webhooks are signed (HMAC-SHA256), the scheme Stripe and GitHub use.**
Without it, anyone who knows the device webhook, SMS gateway or email provider
URL could send a guest a fake confirmation. Each message carries
`X-Webhook-Timestamp` and
`X-Webhook-Signature: sha256=<HMAC of "timestamp.body">`, made with a secret
shared by the server and the receivers (`WEBHOOK_SECRET`). The receiver
recomputes it over the
exact bytes received, before parsing anything, so a forged or modified message
is rejected with 401. The timestamp is part of what is signed, and messages
older than 5 minutes are rejected, so a captured message can't be replayed
later. Every retry is signed again with a fresh timestamp. Together with the
ack token, both directions are authenticated: the signature proves the message
came from the server, the ack token proves the ack came from the guest.

**`POST /bookings` is idempotent per reservation.** A retried or
double-submitted request returns the existing booking instead of creating a
second code, so one reservation can never produce two confirmations. The same
reservation for another guest is a conflict (409), and so is one with a
different contact: changing the contact is an explicit request, so a typo in a
repeated POST can't silently redirect the code. A repeat without a contact
(the original request, retried) still returns the booking after a change.

**The code is not in the POST response.** The spec requires out-of-band
delivery; returning the code would let the caller skip the channel entirely.

**Codes: 5 characters of `a-z0-9` from `crypto.randomInt`.** That gives about
60 million codes, and they are unpredictable. Codes are looked up
case-insensitively, so `A2B34` works like `a2b34`. Uniqueness is enforced by
checking and claiming the code inside a single atomic store update, with up to
10 retries on collision. A separate "check, then insert" would let two
requests claim the same code.

**`GET /:code` is rate-limited per client IP.** A code has 5 characters, about
60 million values: without a limit, a script could try codes until it hits real
bookings and their guests' emails. At 60 lookups a minute per IP, finding one
specific code would take years. Every lookup counts, including unknown and
malformed codes, since those are exactly what guessing produces; the 429
response says when to retry (`Retry-After`). Only this route is limited: a
global limit would also throttle the guests' acks, and booking creation is a
different concern (authentication, below).

**Separate readiness and liveness checks (`@nestjs/terminus`).** `GET /health`
answers "can it do its job?": 503 when storage can't be read or the delivery
worker has stopped completing polls, so a load balancer stops sending traffic.
`GET /health/live` only answers "is the process running?", so a storage outage
never makes an orchestrator restart the app in a loop. A delivery pending for
over an hour makes the app `degraded` rather than down: it still works, but a
guest is probably unreachable and someone should look.

**OpenAPI docs generated from the validators.** `@nestjs/swagger` reads the
same Zod schemas the validation pipe enforces (`@Body({ schema })`,
`@Param(name, { schema })`), so the documented request bodies and parameters
can't drift from what the API actually accepts. Only descriptions, examples and
response shapes are written by hand. Swagger UI is mounted at `/docs` before
the Nest routes, so `GET /:code` never catches it.

**Storage: one JSON file behind an async interface.** It meets "no database,
asynchronous reads and writes", and pending deliveries survive a restart, which
"eventually delivered" requires. Updates run one at a time on a copy of the
state, which replaces the real state only after it has been saved, so each
update is all-or-nothing. Writes go to a temp file that is then renamed over the
real one, so a crash can't leave a half-written file. A corrupted file stops
startup instead of being silently replaced with empty data. The file has a
format version: Change 1 moved to version 2 (contacts), and a version 1 file
(push only) is upgraded when loaded, so existing bookings and pending
deliveries carry on by push.

**Single process, with the simulator inside it.** This keeps the demo to one
command. The simulator shares no code paths or storage with the API: message
in, ack out, over real HTTP. `SIMULATOR_ENABLED=false` plus
`GUEST_WEBHOOK_URL`, `SMS_GATEWAY_URL` and `EMAIL_PROVIDER_URL` point the
API at real receivers.

## Failure scenarios

| What goes wrong | What happens |
|---|---|
| Device, phone or mailbox unreachable | The send fails (503, connection error or timeout). The delivery stays `PENDING` and is retried with backoff until it is back. |
| Message lost on the way | Same as unreachable: no 2xx, retried. |
| Guest gets the message, ack lost | The delivery stays `SENT` and is re-sent at the next retry. The device or inbox ignores the duplicate but acks again. |
| Ack arrives before the receiver's response | Handled: a late "sent" result never changes an `ACKNOWLEDGED` delivery back. |
| Guest changes contact before acknowledging | The old delivery is `SUPERSEDED` and never claimed again; a new delivery goes to the new contact only. |
| A send to the old contact is in flight when the contact changes | It can't be recalled, so at most that one attempt can still land. Its result is ignored, and nothing more is sent to the old contact. |
| The old contact received the code before the change (ack lost) | It keeps that one message; it gets nothing more. The new contact receives the code once. |
| The old contact acks after the change | 409: that delivery was replaced. The new contact is retried until it acknowledges. |
| Guest changes push → SMS → push (or A → B → A) | The device (or inbox at A) already has the code, so it ignores the repeat (and acks it): shown once there. |
| Contact change after the guest acknowledged | 409: they already have the code. |
| Server crashes mid-send | The delivery was already rescheduled when claimed, so it is retried after the restart. |
| Server restarts with pending deliveries | They are in `data/state.json`; the worker resumes them. Covered by an end-to-end test. |
| Same booking posted twice, or concurrently | One booking and one delivery; the repeat gets the same booking back. |
| Two worker polls at once | The atomic claim moves `nextAttemptAt` forward, so a delivery is sent once per retry. |
| Someone acks with a guessed delivery id | 403: the ack token doesn't match. |
| Someone sends a device or provider a fake or modified confirmation | 401: the signature doesn't match. |
| Someone replays a captured confirmation later | 401: the signed timestamp is more than 5 minutes old. |
| Someone scripts code guesses | After 60 lookups a minute from one IP: 429 until the window ends. |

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
| `GUEST_WEBHOOK_URL` | `http://localhost:$PORT/simulator/webhook` | Where push confirmations go (the guest devices' webhook). |
| `SMS_GATEWAY_URL` | `http://localhost:$PORT/simulator/sms` | Where SMS confirmations are submitted. |
| `EMAIL_PROVIDER_URL` | `http://localhost:$PORT/simulator/email` | Where email confirmations are submitted. |
| `PUBLIC_BASE_URL` | `http://localhost:$PORT` | Base of the ack URL in each message. |
| `WEBHOOK_SECRET` | public dev secret | Shared secret for signing webhooks, at least 16 characters. Unset, a development secret is used and startup logs a warning: set it in production. |
| `LOOKUP_RATE_LIMIT` | `60` | Max `GET /:code` lookups per client IP per window. |
| `LOOKUP_RATE_WINDOW_MS` | `60000` | Rate limit window. |
| `SIMULATOR_ENABLED` | `true` | Serve the simulated devices, providers and inboxes in this process. |
| `SIMULATOR_DROP_RATE` | `0` | Default share of incoming messages a device or inbox loses (0 to 1). |
| `SIMULATOR_ACK_LOSS_RATE` | `0` | Default share of acks lost on the way back (0 to 1). |

## Tests

```bash
npm test             # 85 unit tests
npm run test:e2e     # 47 end-to-end tests
```

**Unit tests** cover the storage guarantees (copies on read, all-or-nothing
updates, concurrent check-then-insert, restart, corrupted files), code
generation and collisions, booking idempotency, contact changes, backoff, the
worker (retries, timeouts, acks, an ack arriving mid-send, concurrent polls, a
contact change while a send is in flight, a late ack from the old contact),
the simulated devices and inboxes, and upgrading a version 1 data file.

**End-to-end tests** run the whole app on a real HTTP port: real push, SMS and
email requests to the simulator, real acks back. A test harness controls the clock and when the
worker polls, so the tests are deterministic without mocking any HTTP, storage
or simulator logic. Scenarios: device online; offline then back; acks lost;
**20 guests with 50% of messages and 50% of acks lost** (seeded randomness), where
each guest ends up with exactly their one code; **a server restart** with a
pending delivery; the real background worker on real time; rate limiting
(429 after the limit, malformed codes counted, other endpoints unaffected,
lookups allowed again after the window); **contact changes** (push to SMS
sends to the phone only, a device whose ack was lost gets nothing more, push
→ SMS → push shows it once, a device and a mailbox at the same address stay
apart, SMS ↔ email, 409 after the ack, and **20 guests moving off push with
50% of messages and acks lost**, each final contact getting exactly their one
code and the device nothing after the change); signed requests (unsigned,
forged, modified and replayed messages rejected, real push, SMS and email
deliveries accepted);
health checks (all up, 503 with storage down while liveness stays 200); and
the OpenAPI document (every route listed, schemas taken from the validators,
no confirmation code in the POST response).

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
- **Simulator memory.** The de-duplication memory is in-memory. A real app
  would keep it on the device; real SMS and email can't de-duplicate there, so in production
  this relies on the provider honouring an idempotency key (the confirmation
  code per recipient) for as long as retries can happen.
- **Contact changes are not authenticated.** Anyone who can call the API can
  redirect a code before it is acknowledged; in production this endpoint needs
  the same auth as `POST /bookings`, and maybe a notice to the old contact.
- **Security.** `POST /bookings` has no authentication, and `GET /:code`
  exposes the guest's contact to anyone with the code. Next: auth on
  `POST /bookings` and on contact changes, and maybe masking the contact.
  The signing secret is one shared secret; a real system would have one per
  receiver, and
  support rotating it (accepting the old and new secret for a while).
- **Rate limit scope.** Counters live in memory, so each instance limits on its
  own and a restart resets them; with several instances, they would move to a
  shared store such as Redis. Clients are told apart by IP: behind a load
  balancer, Express's `trust proxy` must be set so the real client IP is used.
  A distributed attacker with many IPs needs more (for example longer codes or
  alerting on many 404s).
- **Observability.** Logs and health checks. Next: metrics for attempts, time
  to ack and pending deliveries.
- **API docs in production.** `/docs` is always on. A public deployment might
  turn it off or put it behind auth, and leave out the simulator routes.

## Assumptions

- Push to the guest's device stays the default, as before Change 1: SMS and
  email are what a guest can switch to (or ask for when booking). The guest's
  email identifies their device, as before.
- The guest has one contact at a time: push, SMS or email. Phone numbers are
  E.164 (`+` and country code), emails are stored in lowercase.
- A `reservationId` belongs to one guest and gets one confirmation code. The
  code stays the same when the contact changes: it is the confirmation.
- "The code must go to the new contact only" means nothing is sent to the old
  contact after the change. A message already received there, or one attempt
  already in flight, can't be recalled.
- "Never receive the same confirmation twice" holds per contact: each inbox
  (and the device) shows the code once. A guest who had it on the old contact
  before changing will also get it once on the new one, since that is what
  they asked for.
- Only an unacknowledged confirmation can be redirected: after the ack the
  guest has the code, and a change is refused.
- Codes are lowercase letters and digits, as in the challenge's `a2b34`, and
  are matched case-insensitively.
- "Never receive the same confirmation twice" means the guest never *sees* it
  twice. The network may carry it more than once, which is unavoidable with
  retries, and the receiving end de-duplicates.
- Retry timings are short so the demo is quick to watch; production would use
  longer ones.
- "Retry until acknowledged" means no maximum number of attempts.
- The code must not be in the `POST /bookings` response, since delivery is
  out-of-band.
- A JSON file counts as "no database": reads and writes are asynchronous.
- One instance: the JSON file can't be shared by several processes.

## Not built

Left out on purpose, or for lack of time:

- **Real push, SMS and email providers.** All three are simulated. A real
  integration would map each channel onto a provider API (such as FCM/APNs or
  an SMS gateway), with its idempotency key and delivery receipts.
- **Authentication.** `POST /bookings` and the contact change are open, and
  `GET /:code` shows the guest's contact to anyone who has the code (lookups
  are rate-limited).
- **Contact change history in the API.** Replaced deliveries stay in storage
  as `SUPERSEDED`, but `GET /:code` only shows the current one.
- **A real database and several instances.** Every update rewrites the whole
  JSON file, which is fine for thousands of bookings. Several instances would
  need a database (the claim becomes a conditional update) or a queue.
- **Alerting on stuck deliveries.** `GET /health` reports `degraded` when a
  delivery has been pending over an hour, but nothing notifies anyone, and
  there is no dead-letter state: retries never stop, as the spec asks.
- **Delivery history.** Only the latest attempt is kept (`attempts`,
  `lastAttemptAt`), not a log of each attempt and its error.
- **Metrics** (attempts, time to ack, pending count) and **a Dockerfile**.
- **Webhook secret rotation** and one secret per receiver. There is one shared
  secret (`WEBHOOK_SECRET`).
- **Shared rate-limit counters.** They live in memory per instance and reset
  on restart.
- **Persistent de-duplication in the simulator.** The simulated devices and
  inboxes remember codes in memory, so restarting the app forgets them.
- **Manual test coverage of Swagger.** It has automated end-to-end tests, but
  is not in the PDF test plan or the Postman collection.

## AI log

I used **Claude Code** (model Claude Opus 5.5) in VS Code throughout, as a
pair programmer. It wrote most of the code, tests and documents; I made the
decisions, reviewed the work, ran the manual tests and made every commit
myself.

| Step | What I asked for | What the AI did | My input and review |
|---|---|---|---|
| Setup | A NestJS + TypeScript project | Generated the project and removed the default monitoring module and AI-assistant files | Asked for the cleanup |
| Analysis | Read the challenge and propose an approach, no code yet | Wrote the analysis and a 6-step plan: outbox pattern, at-least-once delivery with de-duplication on the device, exponential backoff, ack token | Asked how the guest receives the code and whether email could work; chose the webhook channel only |
| Steps 1 to 6 | Implement the plan one step at a time | Storage, bookings, delivery worker, simulated phones, end-to-end tests, README | Reviewed each step before the next one; asked where the delivery settings live |
| Manual testing | A Postman testing plan as a PDF | A 50-case PDF plan and a Postman collection that runs automatically | Ran the cases in Postman; asked for fixed guest emails and `R` + 4-digit reservation ids; asked about a failing case (TC-26: the ack token variable was empty) |
| Extras | Suggest extras with what they do and why | Listed options; built rate limiting, signed webhooks, health checks and Swagger, in the order I picked | Picked the extras and the order |
| Change 1 | SMS or email, contact changes before the ack, never twice; on branch `change-1`, approach in 5 lines | Designed and built it: contact model, contact change endpoint that supersedes the delivery, SMS/email channel and simulator, data file upgrade, tests and README. The first version replaced push with SMS and email | Created the branch; noticed push was gone and asked to keep it as the default, with SMS or email after a contact change; reviews the result before committing |
| Docs | These submission notes | Wrote this file from the session history and git log | Chose the headings; reviewed it |

**Checks on the AI's work:** each change was type-checked, linted and run
against the full unit and end-to-end suites, and the main flows were run
against the real server. Problems found along the way and fixed:

- `/health` answered 500 instead of 503 when storage was down, because one
  check threw instead of reporting "down".
- The fake clock in the tests disagreed with real time until the booking
  service used the injected clock.
- The Postman checks failed on repeated runs with fixed emails until they were
  scoped to each run's reservation.
- Swagger dropped the email format from the request body until it was set on
  the Zod schema.

## Time spent

All on 2026-12-18, from the session history and commit times:

| Period | Time | Work |
|---|---|---|
| 13:27 to 14:08 | 0h40 | Project setup before reading the challenge (empty NestJS project) |
| 14:15 to 14:40 | 0h25 | Reading the challenge, analysis and plan |
| 14:40 to 15:11 | 0h30 | Core implementation and tests (steps 1 to 6) |
| 15:11 to 16:26 | 1h15 | Manual testing plan (PDF), Postman collection, manual testing |
| 16:26 to 16:53 | 0h25 | Extras: rate limiting, signed webhooks, health checks, Swagger |
| 16:53 to 17:10 | 0h15 | Submission notes |
| **Total** | **≈ 3h30** | **≈ 2h50 counting only from receiving the challenge (14:15)** |
