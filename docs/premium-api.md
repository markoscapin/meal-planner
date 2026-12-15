# Premium service API

Step pictures and recipe videos are Premium. The open-source app doesn't make them itself: a server with a
`SUBSCRIPTION_KEY` asks the Premium service, which makes them with its own providers and counts them against
the subscription. The hosted app uses the same API with its own key.

This page is the contract between the app (`src/premium.js`) and the service.

## Basics

- Base URL: `https://premium.meal-planner.app` (fixed in `src/config.js`; `SUBSCRIPTION_API_URL` overrides it for
  development and tests only).
- Every request sends `Authorization: Bearer <SUBSCRIPTION_KEY>`.
- Bodies are JSON. Errors are `{ "error": { "code": "...", "message": "..." } }`.
- The app keeps the subscription answer for 10 minutes (1 minute after a failure).

## `GET /v1/subscription`

What the key includes.

```json
{
  "active": true,
  "plan": "Premium",
  "features": ["images", "video"],
  "usage": { "images": { "used": 3, "limit": 100 }, "videos": { "used": 0, "limit": 5 } },
  "renewsAt": "2027-01-15T00:00:00Z",
  "manageUrl": "https://meal-planner.app/account"
}
```

`usage`, `renewsAt` and `manageUrl` are optional. `manageUrl` must be `https`.

## `POST /v1/images`

One picture. Request: `{ "prompt": "...", "aspect": "3:2" }`.
Response: `{ "image": "<base64>", "mime": "image/jpeg" }` (JPEG, PNG or WebP, at most 8 MB).

## `POST /v1/videos` and `GET /v1/videos/{id}`

Start a video: `{ "prompt": "...", "aspect": "16:9" }` → `{ "id": "job_42" }`.

Check on it: `{ "status": "pending" }`, then `{ "status": "done", "url": "https://..." }` or `{ "status": "failed" }`.
The `url` is a temporary `https` link to an MP4 of at most 80 MB; the app downloads and keeps it. The app checks
about every 6 seconds while someone has the app open, and gives up after 20 minutes.

## Errors

| Status | `error.code` | Meaning | What the app shows |
| --- | --- | --- | --- |
| 401 | any | Unknown or revoked key | "This server's subscription key isn't valid" |
| 402 | any | Subscription not active (unpaid, cancelled) | "This server's Premium subscription isn't active" |
| 403 | any | The plan doesn't include this feature | "This server's Premium plan doesn't include this" |
| 422 | any | The provider refused the prompt | "Premium couldn't make this one" |
| 429 | `limit_reached` | This month's allowance is used up | "This month's Premium allowance is used up" |
| 429 | anything else | Too many requests right now | "Premium is busy" |
| 5xx | any | Service problem | "Premium had a problem" |
