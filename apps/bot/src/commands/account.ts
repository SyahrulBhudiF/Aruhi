import { Effect, Redacted, Result } from "effect"
import * as HttpClient from "effect/http/HttpClient"
import { Discord, DiscordREST, Ix } from "dfx"
import { LinkedIn } from "@cm/linkedin"
import { Instagram } from "@cm/instagram"
import {
  PLATFORMS,
  connectedPlatforms,
  hasAccountToken,
  loadAccount,
  platformLabel,
  updateAccount,
} from "../accounts.ts"
import { Background, Env } from "../env.ts"
import { EPHEMERAL, NO_MENTIONS, say, userId } from "../responses.ts"

const platformOption = {
  type: Discord.ApplicationCommandOptionType.STRING,
  name: "platform",
  description: "Which account",
  required: true,
  choices: PLATFORMS,
} as const

export const account = Ix.global(
  {
    name: "account",
    description: "Connect the accounts this bot posts to",
    integration_types: [
      Discord.ApplicationIntegrationType.GUILD_INSTALL,
      Discord.ApplicationIntegrationType.USER_INSTALL,
    ],
    contexts: [
      Discord.InteractionContextType.GUILD,
      Discord.InteractionContextType.BOT_DM,
      Discord.InteractionContextType.PRIVATE_CHANNEL,
    ],
    options: [
      {
        type: Discord.ApplicationCommandOptionType.SUB_COMMAND,
        name: "connect",
        description: "Save an access token for one platform",
        options: [
          platformOption,
          {
            type: Discord.ApplicationCommandOptionType.STRING,
            name: "token",
            description: "Discord receives this token. The bot's reply is private.",
            required: true,
            max_length: 4000,
          },
        ],
      },
      {
        type: Discord.ApplicationCommandOptionType.SUB_COMMAND,
        name: "show",
        description: "Show which accounts you have connected",
      },
      {
        type: Discord.ApplicationCommandOptionType.SUB_COMMAND,
        name: "disconnect",
        description: "Remove a saved token",
        options: [platformOption],
      },
      {
        type: Discord.ApplicationCommandOptionType.SUB_COMMAND,
        name: "test",
        description: "Check the saved tokens against LinkedIn and Instagram",
      },
    ],
  },
  (i) =>
    i.subCommands({
      connect: Effect.gen(function* () {
        const env = yield* Env
        const id = userId(i.interaction)
        if (!id) return say("Could not read your Discord user ID.")
        const platform = i.optionValue("platform")
        if (platform !== "linkedin" && platform !== "instagram") return say("Unknown platform.")
        const token = i.optionValue("token").trim()
        if (token.length < 10) return say("That does not look like an access token.")
        const saved = yield* updateAccount(env.ACCOUNTS, id, platform, Redacted.make(token)).pipe(
          Effect.result,
        )
        if (Result.isFailure(saved)) return say(saved.failure.message)

        return say(`✅ ${platformLabel(platform)} connected. Run /post when you are ready.`)
      }),

      show: Effect.gen(function* () {
        const env = yield* Env
        const id = userId(i.interaction)
        if (!id) return say("Could not read your Discord user ID.")
        const loaded = yield* loadAccount(env.ACCOUNTS, id).pipe(Effect.result)
        if (Result.isFailure(loaded)) return say(loaded.failure.message)
        const connected = connectedPlatforms(loaded.success)
        const lines = PLATFORMS.map((p) =>
          connected.includes(p.value)
            ? `✅ **${p.name}** — connected`
            : `⚪ **${p.name}** — not connected`,
        )

        return say(lines.join("\n"))
      }),

      disconnect: Effect.gen(function* () {
        const env = yield* Env
        const id = userId(i.interaction)
        if (!id) return say("Could not read your Discord user ID.")
        const platform = i.optionValue("platform")
        if (platform !== "linkedin" && platform !== "instagram") return say("Unknown platform.")
        const saved = yield* updateAccount(env.ACCOUNTS, id, platform, null).pipe(Effect.result)
        if (Result.isFailure(saved)) return say(saved.failure.message)
        if (!saved.success) return say(`${platformLabel(platform)} is not connected.`)

        return say(`Removed ${platformLabel(platform)}.`)
      }),

      test: Effect.gen(function* () {
        const env = yield* Env
        const id = userId(i.interaction)
        if (!id) return say("Could not read your Discord user ID.")
        const rest = yield* DiscordREST
        const background = yield* Background
        const context = yield* Effect.context<HttpClient.HttpClient>()
        const edit = (content: string) =>
          rest
            .updateOriginalWebhookMessage(env.DISCORD_APPLICATION_ID, i.interaction.token, {
              payload: { content, embeds: [], components: [], allowed_mentions: NO_MENTIONS },
            })
            .pipe(
              Effect.withTracerEnabled(false),
              Effect.timeout("3 seconds"),
              Effect.catch(() => Effect.logWarning("Could not update the account test message")),
            )

        background.run(
          Effect.gen(function* () {
            const loaded = yield* loadAccount(env.ACCOUNTS, id).pipe(Effect.result)
            if (Result.isFailure(loaded)) return loaded.failure.message
            const current = loaded.success
            const lines: Array<string> = []

            if (hasAccountToken(current.linkedin)) {
              const linkedin = yield* LinkedIn.pipe(
                Effect.provide(
                  LinkedIn.layer({
                    accessToken: current.linkedin,
                    apiVersion: env.LINKEDIN_API_VERSION,
                  }),
                ),
              )
              const result = yield* linkedin.whoAmI().pipe(Effect.result)
              lines.push(
                Result.match(result, {
                  onSuccess: () => "✅ **LinkedIn** — token verified",
                  onFailure: () => "❌ **LinkedIn** — could not verify the saved token",
                }),
              )
            } else {
              lines.push("⚪ **LinkedIn** — not connected")
            }

            if (hasAccountToken(current.instagram)) {
              const instagram = yield* Instagram.pipe(
                Effect.provide(
                  Instagram.layer({
                    accessToken: current.instagram,
                    apiVersion: env.INSTAGRAM_API_VERSION,
                  }),
                ),
              )
              const result = yield* instagram.whoAmI().pipe(Effect.result)
              lines.push(
                Result.match(result, {
                  onSuccess: () => "✅ **Instagram** — token verified",
                  onFailure: () => "❌ **Instagram** — could not verify the saved token",
                }),
              )
            } else {
              lines.push("⚪ **Instagram** — not connected")
            }

            return lines.join("\n")
          }).pipe(
            Effect.timeout("25 seconds"),
            Effect.catchTag("TimeoutError", () =>
              Effect.succeed("❌ Verification timed out. Try again shortly."),
            ),
            Effect.catchCause(() =>
              Effect.logError("Account verification failed unexpectedly").pipe(
                Effect.as("❌ Could not verify the saved tokens."),
              ),
            ),
            Effect.tap((content) => edit(content)),
            Effect.provideContext(context),
            Effect.asVoid,
          ),
        )

        return {
          type: Discord.InteractionCallbackTypes.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
          data: { flags: EPHEMERAL },
        } as const
      }),
    }),
)
