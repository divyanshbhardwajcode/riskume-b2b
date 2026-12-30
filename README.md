# Risk-Ume

A recruiter tool that compares resume claims with evidence. It never rejects anyone automatically.

## Run it
Needs Node 20 or newer.

1. `npm install`
2. Copy `.env.example` to `.env.local` and fill it in. Never commit `.env.local`.
3. `npm run dev`, then open http://localhost:3000

Checks: `npm test`, `npm run lint`, `npm run build`

## Accounts and organisations
- Deleting an account: an owner must transfer ownership or close the organisation first. Then delete the user in Supabase under Authentication.
- Keep "Confirm email" on. Invitations rely on it.
- Concurrency test: set `PG_TEST_URL` to a throwaway local Postgres. It erases that database. Never point it at Supabase.
