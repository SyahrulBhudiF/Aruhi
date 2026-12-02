import { Effect, Redacted, Result } from "effect"
import { Discord, Ix } from "dfx"
import { LinkedIn } from "@cm/linkedin"
import { Instagram } from "@cm/instagram"
import {
  PLATFORMS,
  loadAccount,
  maskToken,
  platformLabel,
  saveAccount,
  type AccountConfig,
  type Platform,
} from "../accounts.ts"
import { Env } from "../env.ts"
import { say, userId } from "../responses.ts"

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
            description: "The access token. Only you see the reply.",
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
        if (platform !== "linkedin" && platform !== "instagram")
          return say("Unknown platform.")
        const token = i.optionValue("token").trim()
        if (token.length < 10) return say("That does not look like an access token.")
        const loaded = yield* loadAccount(env.CONFIG, id).pipe(Effect.result)
        if (Result.isFailure(loaded)) return say(loaded.failure.message)
        const saved = yield* saveAccount(env.CONFIG, id, {
          ...loaded.success,
          [platform]: token,
        }).pipe(Effect.result)
        if (Result.isFailure(saved)) return say(saved.failure.message)
        return say(`✅ ${platformLabel(platform)} connected. Run /post when you are ready.`)
      }),

      show: Effect.gen(function* () {
        const env = yield* Env
        const id = userId(i.interaction)
        if (!id) return say("Could not read your Discord user ID.")
        const loaded = yield* loadAccount(env.CONFIG, id).pipe(Effect.result)
        if (Result.isFailure(loaded)) return say(loaded.failure.message)
        const current = loaded.success
        const lines = PLATFORMS.map((p) => {
          const token = current[p.value]
          return token ? `✅ **${p.name}** — \`${maskToken(token)}\`` : `⚪ **${p.name}** — not connected`
        })
        return say(lines.join("\n"))
      }),

      disconnect: Effect.gen(function* () {
        const env = yield* Env
        const id = userId(i.interaction)
        if (!id) return say("Could not read your Discord user ID.")
        const platform = i.optionValue("platform")
        if (platform !== "linkedin" && platform !== "instagram")
          return say("Unknown platform.")
        const loaded = yield* loadAccount(env.CONFIG, id).pipe(Effect.result)
        if (Result.isFailure(loaded)) return say(loaded.failure.message)
        const current = loaded.success
        if (!current[platform]) return say(`${platformLabel(platform)} is not connected.`)
        const next: AccountConfig =
          platform === "linkedin"
            ? { instagram: current.instagram }
            : { linkedin: current.linkedin }
        const saved = yield* saveAccount(env.CONFIG, id, next).pipe(Effect.result)
        if (Result.isFailure(saved)) return say(saved.failure.message)
        return say(`Removed ${platformLabel(platform)}.`)
      }),

      test: Effect.gen(function* () {
        const env = yield* Env
        const id = userId(i.interaction)
        if (!id) return say("Could not read your Discord user ID.")
        const loaded = yield* loadAccount(env.CONFIG, id).pipe(Effect.result)
        if (Result.isFailure(loaded)) return say(loaded.failure.message)
        const current = loaded.success
        const lines: Array<string> = []

        if (current.linkedin) {
          const linkedin = yield* LinkedIn.pipe(
            Effect.provide(
              LinkedIn.layer({
                accessToken: Redacted.make(current.linkedin),
                apiVersion: env.LINKEDIN_API_VERSION,
              }),
            ),
          )
          const result = yield* linkedin.whoAmI().pipe(Effect.result)
          lines.push(
            Result.match(result, {
              onSuccess: (me) => `✅ **LinkedIn** — ${me.name || me.sub}`,
              onFailure: (e) => `❌ **LinkedIn** — ${e.message}`,
            }),
          )
        } else {
          lines.push("⚪ **LinkedIn** — not connected")
        }

        if (current.instagram) {
          const instagram = yield* Instagram.pipe(
            Effect.provide(
              Instagram.layer({
                accessToken: Redacted.make(current.instagram),
                apiVersion: env.INSTAGRAM_API_VERSION,
              }),
            ),
          )
          const result = yield* instagram.whoAmI().pipe(Effect.result)
          lines.push(
            Result.match(result, {
              onSuccess: (me) => `✅ **Instagram** — @${me.username}`,
              onFailure: (e) => `❌ **Instagram** — ${e.message}`,
            }),
          )
        } else {
          lines.push("⚪ **Instagram** — not connected")
        }

        return say(lines.join("\n"))
      }),
    }),
)
