# Booking Confirmation Delivery: submission notes

Design decisions, failure scenarios, the full API and configuration are in the
[project README](../README.md).

> These notes describe the original challenge submission. Change 1 kept push
> to the guest's device as the default and added SMS and email, with contact
> changes before the acknowledgement; it is described in the
> [project README](../README.md#change-1-sms-or-email-and-contact-changes).

## HOW TO RUN

Requires Node.js 22 or later (developed on Node 24). No database or other
services are needed. Run every command from the project root.

```bash
npm install
npm run start:dev        # http://localhost:3000
```

- **Swagger UI:** <http://localhost:3000/docs>, where every endpoint can be
  tried out. The OpenAPI document is at `/docs-json`.
- **Data:** saved to `data/state.json`. Delete the file to start over.
- **Configuration:** optional. Copy `.env.example` to `.env` to change any
  setting. For a fast demo (retries seconds apart instead of up to a minute):

  ```bash
  DELIVERY_BASE_DELAY_MS=1000
  DELIVERY_MAX_DELAY_MS=2000
  DELIVERY_SEND_TIMEOUT_MS=400
  ```

- **Production build:** `npm run build`, then `npm run start:prod`.

### Try it

```bash
# 1. Book. 202 Accepted, without the confirmation code.
curl -X POST http://localhost:3000/bookings \
  -H 'content-type: application/json' \
  -d '{"reservationId": "R1234", "guest": "ana@example.com"}'

# 2. The code reaches the guest's (simulated) phone out-of-band. See it here:
curl http://localhost:3000/simulator/guests/ana@example.com

# 3. Look the booking up with that code.
curl http://localhost:3000/<code>
```

The project README's [Demo](../README.md#demo) walks one confirmation through an offline
phone and lost acknowledgements.

### Tests

```bash
npm test             # 70 unit tests
npm run test:e2e     # 31 end-to-end tests (whole app over real HTTP)
npm run lint
```

### Manual testing

- `docs/Manual_Testing_Plan.pdf`: 67 test cases, step by step, success and
  failure cases.
- `docs/postman/Booking_Confirmation_Delivery.postman_collection.json`: the
  same cases as a Postman collection. Folders A to I run automatically in the
  Collection Runner (start the app with the fast demo settings above); folder Z
  holds the cases that need a manual step. From the command line:

  ```bash
  npx newman run docs/postman/Booking_Confirmation_Delivery.postman_collection.json \
    --folder "A. Create bookings (POST /bookings)" \
    --folder "B. Delivery and lookup (GET /:code)" \
    --folder "C. Acknowledgements (POST /deliveries/:id/ack)" \
    --folder "D. Reliability scenarios" \
    --folder "E. Simulated devices and inboxes (/simulator)" \
    --folder "F. Rate limiting (GET /:code)" \
    --folder "G. Signed webhooks (POST /simulator/webhook, /sms, /email)" \
    --folder "H. Health checks (GET /health, GET /health/live)" \
    --folder "I. Contact changes (PUT /bookings/:reservationId/contact)"
  ```

## ASSUMPTIONS

- **The guest's device is a phone app reached by webhook.** The spec leaves the
  channel open. A webhook to an app fits "the guest's device sends back an
  acknowledgement", and an app can ignore duplicates, which email can't. The
  phone is simulated in the same process but talks to the API only over HTTP.
- **`guest` is the guest's email address.** It identifies their phone and is
  stored in lowercase.
- **One reservation, one guest, one code.** Posting the same `reservationId`
  again returns the existing booking without sending a second confirmation;
  the same `reservationId` with a different guest is rejected (409).
- **Codes are lowercase letters and digits**, as in the challenge's example
  `a2b34`, and are looked up case-insensitively.
- **"Never receive the same confirmation twice" means the guest never *sees* it
  twice.** No system can guarantee a message crosses an unreliable network
  exactly once: when an ack is lost, the server must re-send. Every message
  carries a stable `deliveryId`, and the phone ignores ids it already has.
- **"Retry until acknowledged" means no maximum number of attempts.** Retries
  back off exponentially (up to one a minute) and never stop.
- **The code must not be in the `POST /bookings` response**, since delivery is
  out-of-band. The response is 202 Accepted with the delivery status.
- **A JSON file counts as "no database".** Reads and writes are asynchronous,
  and pending deliveries survive a restart.
- **One instance.** The JSON file can't be shared by several processes.

## NOT BUILT

Left out on purpose, or for lack of time:

- **Email channel.** Considered and dropped: a re-sent email is a visible
  duplicate in the guest's inbox. The worker only depends on a
  `DeliveryChannel` interface, so email or push would be another
  implementation.
- **Authentication.** `POST /bookings` is open, and `GET /:code` shows the
  guest's email to anyone who has the code (lookups are rate-limited).
- **A real database and several instances.** Every update rewrites the whole
  JSON file, which is fine for thousands of bookings. Several instances would
  need a database (the claim becomes a conditional update) or a queue.
- **Alerting on stuck deliveries.** `GET /health` reports `degraded` when a
  delivery has been pending over an hour, but nothing notifies anyone, and
  there is no dead-letter state: retries never stop, as the spec asks.
- **Delivery history.** Only the latest attempt is kept (`attempts`,
  `lastAttemptAt`), not a log of each attempt and its error.
- **Metrics** (attempts, time to ack, pending count) and **a Dockerfile**.
- **Webhook secret rotation** and one secret per device. There is one shared
  secret (`WEBHOOK_SECRET`).
- **Shared rate-limit counters.** They live in memory per instance and reset
  on restart.
- **Persistent de-duplication on the phone.** The simulated phone remembers
  delivery ids in memory; a real app would keep them in local storage.
- **Manual test coverage of Swagger.** It has automated end-to-end tests, but
  is not in the PDF test plan or the Postman collection.

## AI LOG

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

## TIME SPENT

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
