// Registers the slash commands with Discord. Run once, and again whenever a command changes.
import { Effect, Layer, Redacted } from "effect"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import { DiscordConfig } from "dfx"
import { DiscordLive } from "dfx/webhooks"
import { interactions } from "../src/commands/index.ts"

const token = process.env.DISCORD_BOT_TOKEN
if (!token) throw new Error("Set DISCORD_BOT_TOKEN in apps/bot/.env")

const layer = DiscordLive.pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(DiscordConfig.layer({ token: Redacted.make(token) })),
)

const commands = await Effect.runPromise(interactions.syncGlobal.pipe(Effect.provide(layer)))
console.log(`Registered: ${(commands ?? []).map((c) => `/${c.name}`).join(", ")}`)
