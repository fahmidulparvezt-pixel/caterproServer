# CaterPro Server

REST API for CaterPro, a catering service management platform.

## Live Links

- Server API: https://caterproserver.onrender.com
- Client: https://caterpro-client-gold.vercel.app
- Client repository: https://github.com/fahmidulparvezt-pixel/caterproServer

The server runs on a free Render plan and sleeps when idle. The first request can take about a minute.

## Tech Stack

Node.js, Express, MongoDB, Zod, SSLCommerz (sandbox), Gemini API

## Getting Started

```bash
npm install
npm run dev
```

## Environment Variables

Create `.env` in the project root:

```
PORT=
MONGODB_URI=
DB_NAME=caterpro
CLIENT_URL=http://localhost:3000
AUTH_URL=http://localhost:3000
SERVER_URL=
SSLC_STORE_ID=
SSLC_STORE_PASSWORD=
SSLC_IS_LIVE=false
GEMINI_API_KEY=
GEMINI_MODEL=
```

## Authentication

The client issues JWTs with BetterAuth. The server verifies them using the keys at `AUTH_URL/api/auth/jwks`. The user's role is read from the database.

## API

| Area | Endpoints |
|---|---|
| Categories | `GET /api/categories`, admin `POST`, `PUT /:id`, `DELETE /:id` |
| Packages (public) | `GET /api/packages`, `GET /featured`, `GET /:id` |
| Packages (manager/admin) | `GET /manager/mine`, `POST`, `PUT /:id`, `DELETE /:id`, `GET /admin/all`, `PATCH /:id/visibility` |
| Bookings | `POST /api/bookings`, `GET /mine`, `PATCH /:id/cancel`, `GET /manager/list`, `PATCH /:id/decision`, `PATCH /:id/progress` |
| Payments | `POST /api/payments/init/:bookingId`, `POST /success`, `/fail`, `/cancel`, `/ipn` |
| Analytics | `GET /api/analytics/overview`, `GET /api/analytics/customer` |
| Admin | `GET /api/admin/managers`, `/customers`, `/transactions`, `PATCH /api/admin/users/:id/status`, `/role` |
| Reviews | `GET /api/reviews/latest`, `GET /package/:packageId`, `GET /booking/:bookingId`, `POST /:bookingId` |
| Chat | `POST /api/chat` |

Paths without a full prefix belong to the area's base path.

## Notes

- SSLCommerz IPN needs a public `SERVER_URL`, so it does not reach localhost.
- If your network blocks MongoDB SRV lookups, set public DNS servers with `dns.setServers`.