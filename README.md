# @risk-labs/logger

@risk-labs/logger is a specialized logger package optimized for minimal dependencies, ensuring compatibility and ease of integration.

@risk-labs/logger initially was maintained as a part of [UMAProtocol/protocol repo](https://github.com/UMAprotocol/protocol) and tag `@uma/logger@1.3.3` is the last common version for these logger implementations.

## Installing the package

```bash
pnpm add @risk-labs/logger
```

## Importing the package

The [Logger](./src/logger) directory contains helpers and factories for logging with Winston. To get the default
logger:

```js
const { Logger } = require("@risk-labs/logger")

// You can also log directly using the winston logger.
Logger.debug({
  at: "createPriceFeed",
  message: "Creating CryptoWatchPriceFeed",
  otherParam: 5,
})
```

### Transports

`createNewLogger` builds its transports from factories that each read their own environment variable.
`defaultTransportFactories` covers console / GCP (`ENVIRONMENT`), Slack (`SLACK_CONFIG`), incident.io
(`INCIDENT_IO_CONFIG`) and PagerDuty (`PAGER_DUTY_V2_CONFIG`), and backs the `Logger` export. Inject anything else
locally, as factories via `transportFactories` or as pre-built instances via `transports`:

```js
const { createNewLogger, defaultTransportFactories } = require("@risk-labs/logger")

const myTransports = (env) => (env.MY_CONFIG ? [new MyTransport(JSON.parse(env.MY_CONFIG))] : [])
const logger = createNewLogger({ transportFactories: [...defaultTransportFactories, myTransports] })
```

A transport should pass a `TransportError` to its `log()` callback on failure. Transports with `logTransportErrors: true`
receive those errors; if none do, they go to the console. A transport that sets `logTransportErrors: true` must not pass
its own failures to the callback (`PagerDutyV2Transport` swallows them): winston would unpipe it from the
transport-error logger and the report would be lost.

`waitForLogger` waits for every transport with an `isFlushed` getter, up to `LOGGER_FLUSH_TIMEOUT` seconds, then awaits
`pauseProcessing()` on every transport that has one, for up to another `LOGGER_FLUSH_TIMEOUT` seconds. A transport
draining a background queue should stop pulling from it there and resolve once the element in flight is logged. A
failure goes to the transport-error logger rather than to the caller.

The logger does not handle uncaught exceptions or unhandled rejections; Node exits immediately and queued logs are
lost. Call `exitOnUncaughtException(logger)` from the entrypoint, once per logger, to run `waitForLogger` on each and
then exit with code 1. The process keeps running while it waits.

### Parallel incident.io delivery

After deploying the matching native HTTP alert source, set `INCIDENT_IO_CONFIG`
through the consumer's secret configuration. It has a `destination` object with
`url`, `token` (the source token, not a workspace API key), and `urgency` (`high`,
`low`, or `severity_based`), plus optional `customServices` destinations keyed by
`notificationPath`. Use the same service mapping as `PAGER_DUTY_V2_CONFIG`.
Keep PagerDuty configured: these are independent transports and each receives
error-level events. Omitting the new configuration or setting `disabled: true`
disables only incident.io. Do not store source credentials in Git.

Each existing trigger-only log occurrence remains a separate alert unless the
producer supplies `incidentDeduplicationKey`. That key is scoped by bot identifier
and notification path; all delivery retries reuse it. PagerDuty receives the same
key, so repeats join its open incident. The transport tracks pending
requests for `waitForLogger`, retries transient failures within a bounded budget,
and sanitizes delivery errors. Logger silence does not resolve alerts; existing
producer recovery semantics must be implemented separately before final cutover.
A destination can specify daily `supportHours` with `timeZone`, `startHour` and
`endHour`: high urgency inside the half-open interval, low outside. For the
reviewed legacy Indexer policy these are `America/New_York`, `2`, and `18` every
day. IANA timezone conversion preserves daylight saving; the interval is evaluated
at send time. Confirm the live policy before enabling this configuration.

Publish the reviewed logger release, update the consumers' dependency versions,
and then configure production destinations through each consumer's deployment
workflow. Adding this library code alone does not change any running producer.

### ACX / UMA suppression (2.1.0)

A destination can opt into the reviewed service policy with:

```json
{
  "suppression": {
    "projectId": "integrations-incident-io-4694",
    "databaseId": "logger-suppression",
    "service": "acx",
    "policyVersion": 1
  }
}
```

This is part of the `destination` object, alongside its URL/token/urgency. Select
`uma` for the UMA source. Configure custom destinations separately; do not reuse
an ACX policy for a different PagerDuty service. Omitting `suppression` preserves
the previous behavior. Older logger versions reject this configuration, so
publish and roll out 2.1.0 before configuring it.

`IncidentSuppression.ts` implements the ordered ACX/UMA rules audited on
2026-12-01. The first matching rule wins, including permanent suppression.
[PCL string matching and trigger counts](https://docs.pagerduty.com/developer/pcl-overview)
count the current event; thresholds do not reset after a page. Each rule has one
rolling counter shared by all producers of that service. Firestore transactions
use database time and retain at most threshold+1 timestamps (a capped count,
not a total-event metric). The oldest boundary is exclusive: `(now-window, now]`.
The existing counters start empty on first deployment; allow a two-hour warm-up
before comparing this policy with PagerDuty's already-populated windows.

Each log occurrence gets a UUID independent of `incidentDeduplicationKey`.
Transactions atomically write the counter and a hashed occurrence receipt;
transaction/HTTP retries do not count it again. Receipts expire after seven days.
Only timestamps and decisions are stored, never the log payload. ADC uses the
runtime service account; provision the named database, TTL policy and its
**database-scoped** `roles/datastore.user` grant through Zion before activation.
No service-account key or additional secret is needed.

A matching counter that cannot be evaluated within ten seconds reports a
sanitized transport error and withholds the incident.io page. PagerDuty delivery
remains independent. An SDK transaction may still commit after that deadline;
it cannot cause a late HTTP send. Unmatched events do not need a database call.
Permanent suppressions also avoid storage. A `suppression` transport event
exposes only the service, rule, decision and capped count; passed alerts carry
these in `metadata.paging_suppression` for receiver validation. Suppression
failure is reported through the existing transport-error logger.

UMA's native GCP `all-calls-correctly` monitor is deliberately rejected on this
logger route: its separate native source owns the cancellable ten-minute delay.
This policy does not reproduce PagerDuty's learned grouping or learned transient
pause. It neither acknowledges nor resolves incidents. Keep PD running while
verifying real paired delivery and these deterministic rules; library tests do
not establish a production overlap window.

The policy and transaction tests are mirrored in `UMAprotocol/protocol`'s
`packages/logger` for UMA. Keep the versioned policy consistent when changing
either implementation. The separate protocol image must include its own
suppression change; publishing this package does not update UMA spokes.
