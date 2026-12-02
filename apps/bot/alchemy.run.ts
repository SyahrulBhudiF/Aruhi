// The deployment: what the bot runs on, and everything it is bound to.
// Deploy with `pnpm --filter @cm/bot deploy` (needs `alchemy profile edit --add Cloudflare` once).
import * as Alchemy from "alchemy"
import * as Output from "alchemy/Output"
import * as Cloudflare from "@alchemy.run/cloudflare"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import type { AccountStore } from "./src/account-store.ts"
import type { DraftState } from "./src/draft-state.ts"
import type { WorkerEnv } from "./src/env.ts"

export default Alchemy.Stack(
  "ContentManagement",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    // Instagram downloads the image from a URL, so the bucket is public (r2.dev).
    const images = yield* Cloudflare.R2.Bucket("ContentImages", {
      name: "content-images",
      publicAccess: true,
      // Post images are only needed while the platforms fetch them.
      lifecycleRules: [
        {
          id: "expire-post-images",
          enabled: true,
          deleteObjectsTransition: {
            condition: { type: "Age", maxAge: 60 * 60 * 24 },
          },
        },
      ],
    })

    // Keep the old namespace for read-only migration into AccountStore.
    const config = yield* Cloudflare.KV.Namespace("Config", {
      title: "content-bot-config",
    })

    const worker = yield* Cloudflare.Worker("ContentBot", {
      name: "content-bot",
      main: "./src/index.ts",
      compatibility: { date: "2026-11-01" },
      domain: "bot.ryuko.my.id",
      env: {
        BUCKET: images,
        IMAGES: Cloudflare.Images.Images("IMAGES"),
        CONFIG: config,
        ACCOUNTS: Cloudflare.DurableObject<AccountStore>("AccountStore"),
        DRAFTS: Cloudflare.DurableObject<DraftState>("DraftState"),
        ACCOUNT_ENCRYPTION_KEY: Config.Redacted("ACCOUNT_ENCRYPTION_KEY"),
        DISCORD_APPLICATION_ID: Config.String("DISCORD_APPLICATION_ID"),
        DISCORD_PUBLIC_KEY: Config.String("DISCORD_PUBLIC_KEY"),
        DISCORD_BOT_TOKEN: Config.Redacted("DISCORD_BOT_TOKEN"),
        R2_PUBLIC_URL: Output.map(images.publicDomain, (domain) =>
          domain ? `https://${domain}` : "",
        ),
        LINKEDIN_API_VERSION: Config.String("LINKEDIN_API_VERSION").pipe(
          Config.withDefault("202611"),
        ),
        INSTAGRAM_API_VERSION: Config.String("INSTAGRAM_API_VERSION").pipe(
          Config.withDefault("v27.0"),
        ),
      },
    })

    // Fails typecheck if the stack stops binding something the Worker reads.
    type _EnvCheck = Cloudflare.InferEnv<typeof worker> extends WorkerEnv ? true : false
    const _envCheck: _EnvCheck = true

    return { url: worker.url, bucketUrl: images.publicDomain }
  }),
)
