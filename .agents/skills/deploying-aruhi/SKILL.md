---
name: deploying-aruhi
description: Plans, deploys, and smoke-tests the Aruhi Discord Worker with Alchemy. Use for Cloudflare production releases, Worker binding changes, or Discord command registration.
---

# Deploying Aruhi

- Run `.agents/setup`, `pnpm typecheck`, `pnpm test`, `pnpm lint`, and `pnpm format:check` before release. Run `pnpm audit --json` when dependencies change. GitHub `main` and the Cloudflare production Worker are separate delivery steps; pushing does not deploy.
- Use `apps/bot/alchemy.run.ts` as the stack definition and `prod` as the stage. Use injected `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`, or an existing Alchemy Cloudflare profile. Supply the Discord app ID, public key, bot token, and stable `ACCOUNT_ENCRYPTION_KEY` through secrets or ignored `apps/bot/.env`; see `.env.example`. Check presence without printing values. Do not rotate the account key as part of a normal deployment.
- Run `pnpm plan` and inspect the complete result. When adding Durable Objects, expect new SQLite namespaces on the Worker, not deletion of the migration KV namespace. Stop on unrelated replacements, deletion of stateful resources, or unexplained plan errors.
- With authorization and after the plan checks out, run `pnpm --filter @cm/bot exec alchemy deploy --stage prod --yes`. Preserve the command's exit status and check the actual result, especially when capturing logs. Do not fall back to untracked Wrangler changes. The scoped token cannot write Worker tags, so the pinned Alchemy patch omits them. Keep Durable Object class and binding names stable; don't rename or transfer either namespace without reviewing the migration.
- Smoke-test the returned production domain `https://bot.ryuko.my.id`: GET should return 405, and a POST without a valid Discord signature should return 401. These only check the public boundary. For a Discord-side smoke test use `/account test`; publishing a real post is a separate operation.
- If slash command definitions changed, register them separately with `pnpm --filter @cm/bot register` for the same Discord application. Registration changes global commands; it is not part of a Worker deploy and does not require re-saving an unchanged endpoint. Discord can take time to surface global command changes.
