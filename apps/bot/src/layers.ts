import { Layer, Redacted } from "effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import { DiscordConfig } from "dfx"
import { DiscordLive, webhookLayer } from "dfx/webhooks"
import { Env, type WorkerEnv } from "./env.ts"

/** Everything a request needs: Discord REST, signature checking, and the Worker bindings. */
export const requestLayer = (env: WorkerEnv) =>
  Layer.mergeAll(
    DiscordLive.pipe(Layer.provideMerge(FetchHttpClient.layer)),
    webhookLayer({
      applicationId: env.DISCORD_APPLICATION_ID,
      publicKey: Redacted.make(env.DISCORD_PUBLIC_KEY),
      crypto: crypto.subtle,
      algorithm: "Cloudflare",
    }),
    Layer.succeed(Env, env),
  ).pipe(Layer.provideMerge(DiscordConfig.layer({ token: Redacted.make(env.DISCORD_BOT_TOKEN) })))
