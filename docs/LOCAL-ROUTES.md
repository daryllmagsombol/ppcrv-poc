# Local Dev Routes

Quick reference for all frontend routes when running `pnpm dev`.

## Ports & Protocol

- **Frontend:** https://localhost:3000 (HTTPS via `--experimental-https`)
- **API:** http://localhost:3001 (proxied via Next.js rewrites to /api/*)
- If port 3000 is occupied, Next.js picks the next available (3002, etc.)
  Check terminal output for the actual URL.

## Main App Routes (with AppHeader)

| Route | Description | Auth |
|---|---|---|
| `/` | Home page with hero + "View Results" link | Public |
| `/results` | Election results with geographic filtering | Public |
| `/analytics` | Analytics dashboard (charts, maps, undervote panel) | Public |
| `/login` | Login page | Public |
| `/validate` | Precinct validation (scan QR, submit results) | QA |
| `/compare` | Compare scanned results with official | QA |
| `/er-dashboard` | ER ops dashboard (precinct stats) | QA |
| `/qr-scanner` | ER Scanner — scan QR receipts and upload | VOLUNTEER |
| `/etl-dashboard` | ETL ops console (uploads, run trigger, status) | ADMIN |
| `/user-management` | Manage users (add, reset password, activate/deactivate) | ADMIN |

## BARMM Standalone Routes (no AppHeader — simplified PPCRV logo only)

| Route | Contest | Code |
|---|---|---|
| `/barmm/parliamentary-political-party` | BARMM Party Representative | 01295000 |
| `/barmm/sectoral-settler-communities` | Sectoral Rep for Settler Communities | 01395000 |
| `/barmm/sectoral-women` | Sectoral Rep for Women | 01495000 |
| `/barmm/sectoral-youth` | Sectoral Rep for Youth | 01595000 |
| `/barmm/sectoral-ulama` | Sectoral Rep for the Ulama | 01695000 |
| `/barmm/sectoral-traditional-leaders` | Sectoral Rep for Traditional Leaders | 01795000 |

### BARMM Route Behavior

- Publicly accessible (no auth required)
- Auto-refreshes every 30 seconds
- Single column on mobile, two columns on desktop (≥1024px)
- Sticky PPCRV logo header on scroll
- Candidate cards: rank badge, name, votes, party, progress bar
