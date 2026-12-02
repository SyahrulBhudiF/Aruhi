# Aruhi

- This pnpm workspace runs one Cloudflare Worker for Discord interactions. Use `.agents/setup` to install the pinned dependencies. Run `pnpm typecheck`, `pnpm test`, `pnpm lint`, and `pnpm format:check` locally; they need no secrets or cloud services.
- Load [extending-aruhi](.agents/skills/extending-aruhi/SKILL.md) for Worker, publisher, storage, or Effect changes. Start with the installed Effect version's source and agent docs linked there, not generic Effect examples.
- Load [deploying-aruhi](.agents/skills/deploying-aruhi/SKILL.md) for Cloudflare production releases or Discord command registration.
- `pnpm dev` can create resources in Cloudflare, and `pnpm --filter @cm/bot register` changes Discord's global commands. Neither is a local verification step. Use fake bindings and HTTP clients for local tests.
