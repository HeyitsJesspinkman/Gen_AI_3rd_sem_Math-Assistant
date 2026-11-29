# Engineering Mathematics and Formula Assistant

Gen AI Applications (BTIN337) CIA-P. A web app and REST API that solves engineering maths problems, looks up formulas, explains concepts and generates practice questions using the Gemini API directly.

## Run locally
1. Install Node.js 18 or later.
2. `npm install`
3. Copy `.env.example` to `.env` and set `GEMINI_API_KEY` (free key from https://aistudio.google.com). Change `ADMIN_KEY`, `WEBHOOK_SECRET` and `DEMO_API_KEY`.
4. `npm start`, then open http://localhost:3000

If the key is missing or wrong, the app shows a clear message in the page instead of crashing.

## Environment variables
| Name | Purpose |
|---|---|
| GEMINI_API_KEY | Gemini API key (required) |
| GEMINI_MODEL | Model name, default `gemini-3.5-flash-lite`. Check AI Studio for current free models |
| ADMIN_KEY | Protects the endpoint that creates client API keys |
| WEBHOOK_SECRET | Signs webhook payloads (HMAC-SHA256) |
| DEMO_API_KEY | Key the website uses to call its own API |
| UPSTASH_REDIS_REST_URL / _TOKEN | Online storage for keys and webhooks (set automatically by the Vercel Upstash integration) |

## Deploy on Vercel
1. Push the project to GitHub (`.env` is ignored, so no secrets are pushed).
2. In Vercel, import the repository. No build settings are needed.
3. Under Settings, Environment Variables, add the variables above.
4. Under Storage or Marketplace, add the free Upstash Redis integration and connect it to the project. Without it, API keys and webhooks are not kept between requests online.
5. Redeploy, then open `/api/health`. It should show `"geminiConfigured": true`.

## Testing checklist
- [ ] `/api/health` returns status ok
- [ ] Solver, Formulas, Explain and Practice tabs return results with the math rendered
- [ ] An off-topic input (for example "best pizza recipe") shows the maths-only message
- [ ] A request without `x-api-key` returns 401; with a wrong key returns 403
- [ ] `POST /api/v1/admin/keys` with the admin key returns 201 and a key; that key works on `/solve`
- [ ] Register a webhook (use https://webhook.site for a test URL), run a solve, and see the signed POST arrive
- [ ] More than 60 requests in a minute returns 429
- [ ] `GET /webhooks` lists the webhook and `DELETE /webhooks/:id` removes it
- [ ] `/docs.html` lists every endpoint

## Automated tests
`npm install` then `npm test`. The suite starts the real server against a mock Gemini (no key or internet needed) and checks API key auth, validation, error format, greetings and maths through the Gemini path, follow-up context, rate limiting, webhooks with HMAC signatures, conversation storage, the web app's JavaScript (in jsdom) and that the app has no docs link. It does not call the real Gemini API, render KaTeX or Plotly, or check visual appearance.

## Conversation history
Chats are saved in the browser and also on the server using the same JSON file (local) or Upstash Redis (Vercel) as the API keys, through `/api/v1/conversations`. Each browser gets a random id (`x-client-id`), so visitors do not see each other's chats. This separates visitors but is not a login: anyone who has the id can read that history.

## Notes
- Rate limiting is per server instance, so on Vercel it is approximate.
- Webhooks are delivered before the response returns (serverless functions stop after responding), and they are not retried.
