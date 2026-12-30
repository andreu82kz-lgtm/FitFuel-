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
- [ ] Duplicate submit protection and retry behavior are checked; do not assume browser-only locking provides server-side idempotency.

## Configuration prerequisites

The hosted Edge Function should have the Supabase-provided environment variables:
- `SUPABASE_URL`
- `SUPABASE_PUBLISHABLE_KEYS` (JSON map of configured publishable keys)
- `SUPABASE_SECRET_KEYS` or the legacy `SUPABASE_SERVICE_ROLE_KEY`, depending on the implementation version.

Do not print or copy the values into logs, GitHub, or chat. Verify only that the expected variable names exist in the Supabase Dashboard.

## Release gate

Do not deploy this branch's function or storefront until guest and signed-in sandbox tests pass together. The SQL lockdown migration must remain unapplied until the matching frontend release is deployed and verified, otherwise the old live checkout may stop working.
