# FitFuel — secure checkout verification

Preparation checklist for the isolated branch. This document does not authorize deployment or production changes.

## Request authentication contract

The current storefront uses `supabaseClient.functions.invoke("create-order", ...)`.

- Every request must carry the project's configured public key in `apikey`.
- A guest request may have no `Authorization` header, or the client may mirror the exact same publishable key into `Authorization: Bearer`. The server validates `apikey` against the configured `SUPABASE_PUBLISHABLE_KEYS` map and, for legacy clients, `SUPABASE_ANON_KEY`.
- A signed-in request carries the user's Supabase Auth access token in `Authorization: Bearer <user JWT>` and the public API key in `apikey`.
- The server must verify the user token with Supabase Auth and derive `user_id` from the verified user. Never accept `user_id` from the browser.
- Never accept a key solely because it starts with `sb_publishable_`; compare it with the exact configured project key.
- Do not put publishable keys in `Authorization` as a substitute for the `apikey` header. New Supabase keys are not JWTs.

## Sandbox test matrix

- [ ] Guest, current publishable key in `apikey`, no Authorization header: accepted as guest.
- [ ] Guest, exact same configured publishable key in both `apikey` and `Authorization: Bearer`: accepted as guest (client key mirror).
- [ ] Guest, legacy anon key in `apikey`: accepted only if that exact legacy key is configured.
- [ ] Guest, legacy anon key in both `apikey` and `Authorization: Bearer`: accepted only if that exact legacy key is configured.
- [ ] Wrong project publishable key: rejected with 401.
- [ ] Random string with `sb_publishable_` prefix: rejected with 401.
- [ ] Signed-in buyer, correct `apikey` and valid user JWT: accepted; stored `user_id` equals the Auth-verified user.
- [ ] Signed-in buyer, invalid/expired JWT: rejected with 401.
- [ ] Signed-in buyer, correct JWT but wrong project `apikey`: rejected with 401.
- [ ] Browser-supplied `user_id` is ignored; server-derived identity is authoritative.
- [ ] Guest order containing digital goods is rejected.
- [ ] Inactive or deleted product, duplicate product ID, invalid quantity, or forged browser price is rejected/ignored according to server validation; total and price always come from current database records.
- [ ] Server error leaves the customer's cart intact; successful order returns canonical server-generated number, item names, prices, and total.
- [ ] Same idempotency key + identical canonical payload returns the original order; exactly one order row exists.
- [ ] Same idempotency key + changed payload is rejected; no second order is created.
- [ ] Same idempotency key used by another authenticated user is rejected.
- [ ] Two concurrent requests with the same key create only one order and both resolve to that order.
- [ ] Browser retry after timeout reuses the pending key; a changed checkout payload gets a new key.
- [ ] When sessionStorage is unavailable, the in-memory retry key is reused after a failed request and cleared after a confirmed order.
- [ ] If the server created an order but the response was lost, retry returns the same order and the local cache stores it only once.
- [ ] A localStorage read/write failure does not turn a confirmed cloud order into a failed checkout or duplicate order.
- [ ] Selected CDEK city and pickup-point code/UUID/name/address are persisted on the order.
- [ ] Pickup delivery without city or pickup point is rejected; pickup fields on courier/digital delivery are rejected.
- [ ] Changing the city clears the previous pickup point; a delayed response from an earlier city search cannot overwrite the latest search.
- [ ] Partial/ambiguous city name never silently selects the first suggestion; the buyer must enter an exact city name.
- [ ] Missing, non-integer, zero, or negative CDEK city_code is rejected; no fallback city is substituted.

## Configuration prerequisites

The hosted Edge Function should have the Supabase-provided environment variables:
- `SUPABASE_URL`
- `SUPABASE_PUBLISHABLE_KEYS` (JSON map of configured publishable keys)
- `SUPABASE_SECRET_KEYS` or the legacy `SUPABASE_SERVICE_ROLE_KEY`, depending on the implementation version.

Do not print or copy the values into logs, GitHub, or chat. Verify only that the expected variable names exist in the Supabase Dashboard.

## Release gate

Do not deploy this branch's function or storefront until guest and signed-in sandbox tests pass together. The SQL lockdown migration must remain unapplied until the matching frontend release is deployed and verified, otherwise the old live checkout may stop working.
