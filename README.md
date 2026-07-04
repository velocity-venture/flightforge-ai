# FlightForge.ai

AI-powered aviation training platform. FAR/AIM study companion with persona-based coaching. Not paid-ready: checkout exists but no entitlement system does, so no money should be collected (see the Roosevelt vault FlightForge specs).

## What It Is

- **Chat Interface:** AI study partner using Jordan (friendly) or Captain Reynolds (strict CFI) personas
- **Citation Gate:** Regex format check that requires the student to cite a specific FAR/AIM/PHAK reference before the persona accepts a correction (it does not verify citations against FAA content)
- **Stripe Checkout (not gated):** Checkout endpoints exist but there is no paywall or entitlement delivery yet — do not charge
- **Training Modules:** Checkride prep, systems review, weather, regulations

## Tech Stack

| Layer | Choice |
|-------|--------|
| Frontend | Next.js 14 (static export) |
| API Gateway | Cloudflare Worker (flightforge-api) |
| AI | Provider router: OpenAI / Anthropic / Groq / Cloudflare Workers AI (Gemini retired) |
| Payments | Stripe |
| Deploy | Cloudflare Pages |
| Domain | flightforge.ai |

## Architecture

Frontend is a static Next.js export deployed to Cloudflare Pages. API calls hit a separate Cloudflare Worker at `/api/*`. The worker handles AI chat via a provider router (`workers/api-gateway/providers/`), Stripe checkout, and PDF proxy. Do not modify the worker without a separate deployment step.

```
flightforge.ai (Pages)  -->  /api/* (Worker: flightforge-api)
                                     |--> AI provider router (OpenAI | Anthropic | Groq | Workers AI)
                                     |--> Stripe
                                     |--> PDF proxy
```

Provider selection is environment-driven: `FLIGHTFORGE_AI_PROVIDER`, `FLIGHTFORGE_AI_MODEL`, `FLIGHTFORGE_AI_FALLBACK_PROVIDER`, `FLIGHTFORGE_AI_FALLBACK_MODEL`. Gemini is retired and only exists as a deprecated legacy adapter that is disabled by default.

## Development

```bash
npm install
npm run dev
```

## Build and Deploy

```bash
npm run build
npx wrangler pages deploy out --project-name flightforge --branch main
```

## API Endpoints (Worker)

- `POST /api/ai/chat` : AI chat with citation format check (`/api/gemini/chat` is a deprecated alias)
- `POST /api/ai/voice` : returns 501; voice is not implemented
- `GET /api/health` : worker liveness + provider configuration; `?deep=true` runs a real provider check
- `POST /api/create-checkout` : Initiate Stripe checkout (no entitlement delivery yet)
- `GET /api/verify-session?session_id=XXX` : Verify payment session

## Worker Tests

```bash
npm run test:worker
```

## Design System

Light theme. Inter font. Sky blue (#2563EB), navy (#0F172A), amber (#F59E0B).

See `PHASE2-BRIEF.md` for current build context and `REBUILD-BRIEF.md` for original design spec.
