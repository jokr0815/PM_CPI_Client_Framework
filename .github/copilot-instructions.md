# Repository Instructions

## Project

This repository contains a Postman pre-request controller for an asynchronous client-to-SAP-CPI integration. The main implementation is `src/pre_request.js`. It obtains OAuth tokens, resolves request variables, calculates an idempotency hash, processes retry messages, sends requests through `pm.sendRequest()`, records execution history, and reports Postman tests.

The integration flow is:

```text
Postman client -> OAuth -> CPI HTTPS endpoint -> CPI JMS -> SAP ERP
```

`202 Accepted` means CPI accepted the message for asynchronous processing; it does not confirm ERP completion.

## Important invariants

- Preserve message GUID, SAP GUID, payload MD5, and execution-history relationships.
- `SUCCESS` is final for a payload hash.
- `RETRY` and `ERROR` block duplicate delivery until success or manual cancellation.
- `CANCELLED` is valid only for a currently queued retry/error message.
- `SKIPPED` messages must not be sent.
- A successful queued retry must have its own `SUCCESS` history row.
- Retry delivery must use the current Postman request URL so changed CPI configuration affects delivery. The stored snapshot retains method, headers, and body.
- Keep OAuth transport errors and HTTP errors distinguishable and queueable.
- Preserve the client-side `ExactlyOnceInOrder` policy: one FIFO `pending_messages` queue, sequential retries, GUID/canonical-MD5 duplicate suppression, and the `SapQualityOfService: ExactlyOnceInOrder` header. SAP CPI does not currently provide full EOIO semantics for this integration; never claim end-to-end exactly-once without verified CPI/JMS/ERP idempotency.
- Do not expose or commit OAuth secrets, access tokens, environment exports, payloads, history, or queue data.

## Postman behavior

The controller intentionally uses `pm.sendRequest()` and skips the native request after deciding the outcome. This provides callbacks for both transport errors and HTTP responses. Do not replace it with a native request without considering that transport failures may not reach a post-response script.

State is stored in Postman environment variables:

- `execution_history`
- `pending_messages`
- `execution_lock_timestamp`
- `access_token`, `access_token_timestamp`, `access_token_expires_in`

Dynamic fields are masked before hashing. Defaults include `Control_Record.request_guid` and `Record_Data.item.alloc_nmbr`; preserve or deliberately update `dynamic_json_paths` when adding generated fields.

## CPI considerations

Preserve end-to-end correlation through `request_guid`, `SapMessageIdEx`, CPI monitoring, JMS, and ERP. Consider OAuth scopes and expiry, CPI route paths, HTTP status mapping, CPI/JMS retry and dead-letter policy, replay safety, timeout alignment, and the distinction between CPI acceptance and ERP completion.

## Validation

After JavaScript changes, run:

```bash
node --check src/pre_request.js
```

There is no package build or automated test suite in this repository. Changes to `src/pre_request.js` must be copied into the Postman Pre-request Script tab and tested with a representative request. Use `pm_log_level=verbose` for request/response diagnostics.

Read `README.md` for setup and `AGENTS.md` for the extended agent and operational guidance. Make the smallest safe change and report whether existing queued messages are affected.
