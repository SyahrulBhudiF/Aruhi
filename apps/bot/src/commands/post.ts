import { Effect, Option, Result } from "effect"
import { Discord, Ix } from "dfx"
import { connectedPlatforms, loadAccount } from "../accounts.ts"
import { IMAGE_TYPES, MAX_IMAGE_BYTES } from "@cm/storage"
import { draftComponents, draftEmbeds, MAX_CAPTION, MAX_IMAGES } from "../draft.ts"
import { Env } from "../env.ts"
import { decodeAttachments } from "../modal.ts"
import { CHANNEL_MESSAGE, EPHEMERAL, say, userId } from "../responses.ts"

export const post = Ix.global(
  {
    name: "post",
    description: `Draft a post with up to ${MAX_IMAGES} images for LinkedIn and Instagram`,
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
        description: "The first image (JPEG, PNG or WebP)",
        required: true,
      },
      {
        type: Discord.ApplicationCommandOptionType.ATTACHMENT,
        name: "image2",
        description: "A second image (optional)",
        required: false,
      },
      {
        type: Discord.ApplicationCommandOptionType.ATTACHMENT,
        name: "image3",
        description: "A third image (optional)",
        required: false,
      },
      {
        type: Discord.ApplicationCommandOptionType.ATTACHMENT,
        name: "image4",
        description: "A fourth image (optional)",
        required: false,
      },
    ],
  },
  (i) =>
    Effect.gen(function* () {
      const env = yield* Env
      const interaction = yield* Ix.Interaction
      const id = userId(interaction)
      if (!id) return say("Could not read your Discord user ID.")
      const loaded = yield* loadAccount(env.ACCOUNTS, id).pipe(Effect.result)
      if (Result.isFailure(loaded)) return say(loaded.failure.message)
      const platforms = connectedPlatforms(loaded.success)
      if (platforms.length === 0)
        return say("Connect an account first: `/account connect platform:LinkedIn token:…`.")

      const text = i.optionValue("text")
      const attachmentIds = [
        i.optionValue("image"),
        Option.getOrUndefined(i.optionValueOptional("image2")),
        Option.getOrUndefined(i.optionValueOptional("image3")),
        Option.getOrUndefined(i.optionValueOptional("image4")),
      ].filter((attachmentId): attachmentId is string => attachmentId != null)
      const data = i.data
      const resolved = "resolved" in data ? data.resolved : undefined
      const attachmentsValue =
        resolved && "attachments" in resolved ? resolved.attachments : undefined
      if (!attachmentsValue) return say("Attach at least one image.")
      const decoded = decodeAttachments(attachmentsValue)
      if (decoded._tag === "None") return say("Could not read the image attachments.")
      const attachments = decoded.value
      const images = attachmentIds.flatMap((attachmentId) => {
        const image = attachments[attachmentId]

        return image ? [image] : []
      })
      if (images.length === 0) return say("Attach at least one image.")
      for (const image of images) {
        if (!image.content_type || !IMAGE_TYPES.includes(image.content_type))
          return say("Each image must be a JPEG, PNG or WebP file.")
        if (image.size > MAX_IMAGE_BYTES) return say("Each image must be smaller than 8 MB.")
      }

      return {
        type: CHANNEL_MESSAGE,
        data: {
          flags: EPHEMERAL,
          embeds: draftEmbeds(platforms, platforms, {
            linkedinText: text,
            instagramText: text,
            images: images.map((image) => ({ url: image.url, altText: undefined })),
          }),
          components: draftComponents(platforms, platforms),
        },
      } as const
    }),
)
