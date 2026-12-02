import { Effect, Result } from "effect"
import { Discord, Ix } from "dfx"
import { connectedPlatforms, loadAccount } from "../accounts.ts"
import { draftComponents, draftFooter } from "../draft.ts"
import { Env } from "../env.ts"
import { CHANNEL_MESSAGE, say, userId } from "../responses.ts"

const MAX_CAPTION = 2200 // Instagram's limit; LinkedIn allows more
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"]

export const post = Ix.global(
  {
    name: "post",
    description: "Draft a post for LinkedIn and Instagram",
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
        type: Discord.ApplicationCommandOptionType.STRING,
        name: "text",
        description: "The caption",
        required: true,
        max_length: MAX_CAPTION,
      },
      {
        type: Discord.ApplicationCommandOptionType.ATTACHMENT,
        name: "image",
        description: "The image (JPEG, PNG or WebP)",
        required: true,
      },
    ],
  },
  (i) =>
    Effect.gen(function* () {
      const env = yield* Env
      const interaction = yield* Ix.Interaction
      const id = userId(interaction)
      if (!id) return say("Could not read your Discord user ID.")
      const loaded = yield* loadAccount(env.CONFIG, id).pipe(Effect.result)
      if (Result.isFailure(loaded)) return say(loaded.failure.message)
      const platforms = connectedPlatforms(loaded.success)
      if (platforms.length === 0)
        return say("Connect an account first: `/account connect platform:LinkedIn token:…`.")

      const text = i.optionValue("text")
      const attachmentId = i.optionValue("image")
      const data = i.data
      const resolved = "resolved" in data ? data.resolved : undefined
      const image =
        resolved && "attachments" in resolved ? resolved.attachments?.[attachmentId] : undefined
      if (!image) return say("Attach an image.")
      const { content_type, size, url } = image
      if (!content_type || !IMAGE_TYPES.includes(content_type))
        return say("The image must be a JPEG, PNG or WebP file.")
      if (size > MAX_IMAGE_BYTES) return say("The image must be smaller than 8 MB.")

      return {
        type: CHANNEL_MESSAGE,
        data: {
          embeds: [
            {
              description: text,
              image: { url },
              footer: { text: draftFooter(platforms) },
            },
          ],
          components: draftComponents(platforms, platforms),
        },
      } as const
    }),
)
