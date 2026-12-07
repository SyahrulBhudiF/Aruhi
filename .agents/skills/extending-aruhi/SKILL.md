---
name: extending-aruhi
description: Locates Aruhi's Discord Worker, publisher, and storage boundaries and applies the pinned Effect v4 patterns. Use when adding commands, draft actions, social platforms, or changing account, media, or runtime behavior.
---

# Extending Aruhi

## Start with the version in the lockfile

The Effect version comes from `pnpm-workspace.yaml`. After installing dependencies, read `apps/bot/node_modules/effect/AGENTS.md` and the relevant examples in `apps/bot/node_modules/effect/ai-docs/`; check exports and behavior in `apps/bot/node_modules/effect/src/`. Search those directories explicitly (`rg --no-ignore --follow` for the pnpm symlink) and use `apps/bot/node_modules/dfx/src/` for Discord handler or signature behavior. These are read-only references, not import paths. See Effect's [Coding with LLMs](https://effect.website/docs/v4/getting-started#coding-with-llms) for the upstream workflow.

## Change the layer that owns the behavior

- **Discord:** `apps/bot/src/worker.ts` and `layers.ts` build the request runtime. `commands/index.ts` registers slash commands and component handlers. `draft.ts` owns the preview and component IDs. Keep Discord message parsing and platform selection in the bot, not core.
- **Accounts:** `account-schema.ts` owns Effect schemas used by bot modules. `accounts.ts` wraps RPC in Effect; `account-store.ts` owns encryption and revision-checked reads and writes in Durable Object storage. Workers KV is read-only migration input. Change the stored record shape in `account-store.ts`; there is no separate migration step. Put a schema in a shared package only when multiple packages own that contract.
- **Publishers:** `packages/core` defines `Post`, `PublisherService` and `PublishError`, plus `publishAll`. Keep it independent of Discord and concrete platforms. `Post` carries an optional `link` preview; LinkedIn publishes text-only by omitting `content` and link posts through `content.article`, while Instagram requires an image. Text-only and link drafts therefore target LinkedIn only. For a new platform, follow `packages/linkedin` or `packages/instagram` for a service with `whoAmI` and `publish`; connect it in the bot's platform list, account schema, and `publishers.ts`. Preserve independent per-platform outcomes in `publishAll`.
- **Media and deployment:** `packages/storage/src/image.ts` owns conversion and R2 I/O. `apps/bot/alchemy.run.ts` declares the bindings and `apps/bot/src/env.ts` types them. Update both when a binding changes; do not put Cloudflare bindings in core or publisher packages.

## Use Effect at the boundaries

- Use `Effect.gen` for inline programs and `Effect.fn` or `Effect.fnUntraced` for reusable Effect functions. Keep pure draft formatting as plain TypeScript. Use `Context.Service` and `Layer` for dependencies supplied by the runtime or replaced in tests; keep user credentials request-local. Execute effects at the Worker, `waitUntil`, CLI, or test boundary, not inside domain code.
- Decode external data with `Schema`; derive the type from that schema when both describe the same data. Wrap rejecting binding calls in `Effect.tryPromise` and prefer `Schema.TaggedError` for new domain failures. Map those failures to safe messages at the Discord boundary. Use `Effect.result` when an expected failure is itself a result, as in `publishAll`.
- In the publish job, give the hosted image's lifetime an Effect finalizer covering all consumers. Bound external request and polling time, and only retry operations known to be safe to repeat. Posting and creating media are not safe to retry by default.

## Preserve trust boundaries and verify behavior

- Verify raw Discord signatures before dispatch. Require explicit draft ownership for every component action; neither a component ID nor a missing owner authorizes a mutation. Claim publish work atomically before sending it to providers; removing buttons is only UI feedback. Store per-platform outcomes so a retry re-claims only definitive failures; network failures may have reached the provider and must not be retried automatically.
- Keep tokens `Redacted` until constructing authenticated requests. Prefer authorization headers where supported; do not include provider payloads, tokens, signed URLs, or full request errors in Discord replies or telemetry. Validate media destinations and bound downloads before buffering or conversion.
- Use the fake Effect `HttpClient` in the publisher tests as the model for provider tests. For new Worker behavior, test the signed request boundary with fake bindings and capture `waitUntil` work. Cover the denied or failed path and check that it does not publish or mutate state. Run the affected package's tests using `pnpm --filter @cm/bot test` (substituting its package name), then run workspace checks from `AGENTS.md`.
