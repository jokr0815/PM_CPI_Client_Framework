# AI Bot Instructions

This document gives AI coding agents the context and safety rules needed to work on this repository.

## Repository purpose

This repository contains a Postman pre-request controller for a client-to-SAP-CPI asynchronous integration:

```text
Postman client -> OAuth -> CPI HTTPS endpoint -> CPI integration flow -> JMS -> SAP ERP
```

The main implementation is `src/pre_request.js`.

## Core invariants

Agents must preserve these invariants unless the user explicitly requests a design change:

1. A message GUID is generated once for the current main execution.
2. The SAP GUID is the uppercase, hyphen-free form used in the payload and ERP monitoring URL.
3. Dynamic payload fields are excluded from duplicate identity through configured masking, not by hiding them from the transmitted body.
4. `SUCCESS` is final for a payload hash.
5. `RETRY` and `ERROR` block duplicate delivery until success or manual cancellation.
6. `CANCELLED` applies only to a currently queued retry/error message.
7. `SKIPPED` messages must not be delivered.
8. Queued retries must produce their own `SUCCESS` history row when delivery succeeds.
9. The current Postman URL is resolved at send time so changed endpoint configuration affects retries.
10. OAuth transport errors, invalid token responses, HTTP errors, and missing tokens must remain diagnosable and queueable.

The framework's client-side quality-of-service policy is `ExactlyOnceInOrder`: one FIFO `pending_messages` queue, sequential delivery/retry, and GUID/canonical-MD5 duplicate suppression. CPI delivery includes the header `SapQualityOfService: ExactlyOnceInOrder`. SAP CPI does not currently provide full EOIO semantics for this integration, so never describe the client policy as an end-to-end guarantee without verified CPI/JMS/ERP idempotency and correlation behavior.

## State model

Environment variables used as state:

| Key | Type | Meaning |
|---|---|---|
| `execution_history` | JSON array | Append-only delivery and decision history |
| `pending_messages` | JSON array | Retry queue with request snapshots |
| `execution_lock_timestamp` | number | Short lock against rapid duplicate execution |
| `access_token` | secret string | Cached OAuth token |
| `access_token_timestamp` | number | Token acquisition time |
| `access_token_expires_in` | number | Token lifetime |

Do not change state without understanding both history and queue behavior. A queue entry and its history rows are linked by `guid` and `md5`.

## Request and retry semantics

The controller uses `pm.sendRequest()` for OAuth and CPI delivery. This is deliberate: the callback exposes both transport errors and HTTP responses. The native Postman request is skipped after the controller has decided the outcome.

Do not replace this with a native request casually. A native request can show the normal Postman response panel, but transport failures may not reach a post-response script and therefore may not be queued reliably.

For retries, preserve the stored method, headers, and resolved body snapshot, but use the current Postman request URL at delivery time. Environment-specific CPI base URLs and paths are configuration, not immutable message data.

## CPI integration guidance

Treat CPI as an asynchronous boundary. HTTP `202` means CPI accepted or queued the message, not that SAP ERP completed the business transaction.

Agents should consider:

- OAuth token endpoint, scopes, expiry, clock skew, and client-secret handling.
- CPI route paths and environment-specific hosts.
- Correlation propagation through `request_guid`, `SapMessageIdEx`, CPI monitoring, JMS, and ERP.
- CPI idempotency and duplicate behavior when a client retries after an ambiguous network failure.
- CPI HTTP status mapping: validation errors, authentication failures, throttling, platform errors, and accepted requests should remain distinguishable.
- JMS retry, dead-letter, retention, and ordering policy.
- Whether a business operation is safe to replay.
- Monitoring and alerting for accepted-but-not-completed messages.

## Safe change procedure

Before changing behavior:

1. Read the relevant function and all callers.
2. Preserve existing environment keys and history types.
3. Make the smallest scoped change.
4. Check JavaScript syntax with `node --check src/pre_request.js`.
5. Report whether the user must copy the script into Postman again.

Never commit:

- OAuth client secrets or access tokens.
- Postman environment exports containing secrets.
- Real payloads containing confidential business data.
- `execution_history` or `pending_messages` from a live environment.

## Diagnostics

Normal logging is intentionally limited to the execution history table. `pm_log_level=verbose` enables request/response details. When diagnosing a failure, capture:

- Effective URL.
- HTTP method.
- Response code and status.
- Response headers and body.
- Transport error text.
- Message GUID and payload MD5.
- Retry position and queue size.
- Relevant CPI and ERP monitoring links.

The most common configuration errors are:

- OAuth URL typo such as `xhttps://`.
- Missing `/http/path` in the CPI URL path.
- Wrong active Postman environment.
- A stale queue entry created with an old configuration.
- A dynamic field omitted from `dynamic_json_paths`.
- A successful hash incorrectly treated as retryable.

## Expected user handoff

When delivering a change, state:

- Which file changed.
- Whether existing queued messages are affected.
- Whether the full script must be copied into Postman.
- Which validation commands passed.
- Any remaining CPI or Postman runtime limitation.
