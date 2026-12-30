# FitFuel — CDEK integration verification checklist

Status: preparation only. No live API calls, credentials, production deployments, or database changes have been performed.

## Confirmed from the official CDEK API documentation

- The developer portal documents separate test and production hosts:
  - Sandbox: `https://api.edu.cdek.ru`
  - Production: `https://api.cdek.ru`
- The documented v2 methods include:
  - `/v2/oauth/token`
  - `/v2/location/suggest/cities`
  - `/v2/location/cities`
  - `/v2/deliverypoints`
  - `/v2/calculator/tarifflist`
- City codes are CDEK directory values; do not substitute postal codes or assume a city code from a display name.

## Configuration checks after CDEK supplies credentials

- [ ] Confirm `CDEK_BASE_URL` points to the sandbox host and includes the expected `/v2` API path (avoid duplicated or missing `/v2`).
- [ ] Store `CDEK_CLIENT_ID` and `CDEK_CLIENT_SECRET` only as Supabase Edge Function secrets. Never put them in browser code, GitHub, or chat.
- [ ] Confirm `TURNSTILE_SECRET` exists as a server-side secret.
- [ ] Confirm the configured Turnstile hostname matches the actual public site hostname.
- [ ] Keep the connector in sandbox until the contract, credentials, and user approval for activation are available.

## City-code verification — do not hard-code until API confirms

Current source contains:
- Sender display name: `Петропавловск`
- Sender code: `10212`
- Fallback recipient city code in pickup-point action: `4961`

Neither code is verified by this checklist. After credentials are supplied:
1. Call `GET /v2/location/suggest/cities?name=Петропавловск&country_code=KZ`.
2. Confirm the exact city name, country code `KZ`, region, and returned numeric `code`.
3. Compare the returned code with `10212`. If it differs, stop and confirm the dispatch city with the user before changing configuration.
4. For every recipient, use the code returned by the city search. Never silently substitute `4961`.
5. Confirm pickup points returned by `GET /v2/deliverypoints?city_code=<verified code>&country_code=KZ` belong to the selected city.
6. Remove the recipient fallback only in a separately reviewed code change, after confirming all frontend callers always pass the selected city code.

## Functional test matrix (sandbox)

- [ ] OAuth: valid credentials return an access token; invalid credentials show a safe actionable error.
- [ ] Turnstile: valid token passes; missing, expired, reused, wrong-hostname, and wrong-action tokens are rejected.
- [ ] Origin: the current Netlify hostname is accepted; an unexpected Origin is rejected.
- [ ] City search: exact match, partial match, unknown city, empty input, and duplicate/ambiguous names.
- [ ] Pickup points: PVZ, POSTAMAT, and ALL; empty results; invalid city code; verify every point's city/address.
- [ ] Calculation: valid route and parcel; invalid city code; zero/negative/oversized dimensions; no available tariff; currency and tariff response.
- [ ] UI: loading state, empty state, API error message, selected pickup point persists into checkout, no stale result after changing city.
- [ ] Privacy: logs contain action, status, and safe diagnostic flags only; never tokens, credentials, phone numbers, addresses, or full provider payloads.
- [ ] Regression: order creation, customer account, admin order status changes, and existing digital-goods flow remain unaffected.

## Important diagnostic note

An HTTP 403 from this function can originate from either:
- the explicit Origin allow-list check, or
- Turnstile verification.

A 403 alone does not prove Turnstile failed. Use the privacy-safe diagnostic event category to distinguish them. CDEK upstream errors are separately logged by endpoint path and HTTP status.

## Activation gate

Do not deploy the updated Edge Function or switch to production until:
1. CDEK contract and credentials are received;
2. city and sender codes are verified against the live CDEK directory;
3. sandbox test matrix passes;
4. user explicitly approves the deployment/activation.
