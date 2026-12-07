import { Effect, Option, Result } from "effect"
import { Discord, Ix } from "dfx"
import { connectedPlatforms, loadAccount } from "../accounts.ts"
import { IMAGE_TYPES, MAX_IMAGE_BYTES } from "@cm/storage"
import {
  availablePlatforms,
  draftComponents,
  draftEmbeds,
  linkPreview,
  MAX_CAPTION,
  MAX_IMAGES,
  MAX_LINK,
  MAX_LINK_DESCRIPTION,
  MAX_LINK_TITLE,
  parseLinkUrl,
} from "../draft.ts"
import { Env } from "../env.ts"
import { decodeAttachments, type Attachment } from "../modal.ts"
import { CHANNEL_MESSAGE, EPHEMERAL, say, userId } from "../responses.ts"

export const post = Ix.global(
  {
    name: "post",
    description: `Draft a post with up to ${MAX_IMAGES} images, a link, or text only`,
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
        type: Discord.ApplicationCommandOptionType.STRING,
        name: "link",
        description: "A LinkedIn link preview instead of images",
        required: false,
        max_length: MAX_LINK,
      },
      {
        type: Discord.ApplicationCommandOptionType.STRING,
        name: "link_title",
        description: "Headline for the link preview (defaults to the site)",
        required: false,
        max_length: MAX_LINK_TITLE,
      },
      {
        type: Discord.ApplicationCommandOptionType.STRING,
        name: "link_description",
        description: "Description for the link preview (defaults to the caption)",
        required: false,
        max_length: MAX_LINK_DESCRIPTION,
      },
      {
        type: Discord.ApplicationCommandOptionType.ATTACHMENT,
        name: "image",
        description: "The first image (JPEG, PNG or WebP)",
        required: false,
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
      const rawLink = Option.getOrUndefined(i.optionValueOptional("link"))?.trim()
      const rawLinkTitle = Option.getOrUndefined(i.optionValueOptional("link_title"))?.trim()
      const rawLinkDescription = Option.getOrUndefined(
        i.optionValueOptional("link_description"),
      )?.trim()
      if (!rawLink && (rawLinkTitle || rawLinkDescription))
        return say("Add a link to use the link preview fields.")

      const attachmentIds = [
        Option.getOrUndefined(i.optionValueOptional("image")),
        Option.getOrUndefined(i.optionValueOptional("image2")),
        Option.getOrUndefined(i.optionValueOptional("image3")),
        Option.getOrUndefined(i.optionValueOptional("image4")),
      ].filter((attachmentId): attachmentId is string => attachmentId != null)
      const data = i.data
      const resolved = "resolved" in data ? data.resolved : undefined
      const attachmentsValue =
        resolved && "attachments" in resolved ? resolved.attachments : undefined
      const decoded = attachmentsValue ? decodeAttachments(attachmentsValue) : undefined
      if (decoded?._tag === "None") return say("Could not read the image attachments.")
      const attachments: Record<string, Attachment> = decoded?.value ?? {}
      const images = attachmentIds.flatMap((attachmentId) => {
        const image = attachments[attachmentId]

        return image ? [image] : []
      })
      if (attachmentIds.length > 0 && images.length === 0)
        return say("Could not read the image attachments.")
      for (const image of images) {
        if (!image.content_type || !IMAGE_TYPES.includes(image.content_type))
          return say("Each image must be a JPEG, PNG or WebP file.")
        if (image.size > MAX_IMAGE_BYTES) return say("Each image must be smaller than 8 MB.")
      }

      if (rawLink && images.length > 0) return say("Use either images or a link, not both.")
      if (rawLink && !platforms.includes("linkedin"))
        return say("Link posts go to LinkedIn. Connect LinkedIn first.")
      if (!rawLink && images.length === 0 && !platforms.includes("linkedin"))
        return say(
          "Instagram requires at least one image. Connect LinkedIn to publish text-only posts.",
        )

      const url = rawLink ? parseLinkUrl(rawLink) : undefined
      if (rawLink && !url) return say("The link must be an http(s) URL under 1024 characters.")
      const link = url ? linkPreview(url, rawLinkTitle, rawLinkDescription, text) : undefined
      const available = availablePlatforms(platforms, images.length)

      return {
        type: CHANNEL_MESSAGE,
        data: {
          flags: EPHEMERAL,
          embeds: draftEmbeds(available, available, {
            linkedinText: text,
            instagramText: text,
            images: images.map((image) => ({ url: image.url, altText: undefined })),
            ...(link ? { link } : {}),
          }),
          components: draftComponents(available, available, images.length),
        },
      } as const
    }),
)
