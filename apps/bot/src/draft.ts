import { Clock, Effect, Schema } from "effect"
import { Discord, UI } from "dfx"
import type { LinkPreview } from "@cm/core"
import type { Platform } from "./account-schema.ts"
import { platformLabel } from "./accounts.ts"
import type { DraftState } from "./draft-state.ts"
import { userId } from "./responses.ts"

export const MAX_CAPTION = 2200 // Instagram's limit; LinkedIn allows more
// 300 per image keeps 2 captions + 4 alt texts under Discord's 6000-character embed limit.
export const MAX_ALT_TEXT = 300
export const MAX_IMAGES = 4 // keeps the preview within Discord's 10-embed limit
// LinkedIn requires a title under 400 characters; the embed field caps a URL at 1024.
export const MAX_LINK = 1024
export const MAX_LINK_TITLE = 256
export const MAX_LINK_DESCRIPTION = 300

const LINKEDIN_CAPTION = "LinkedIn caption"
const INSTAGRAM_CAPTION = "Instagram caption"
const ALT_TEXT = "Alt text"
const LINK = "Link"
const LINK_TITLE = "Link title"
const LINK_DESCRIPTION = "Link description"

export interface DraftImage {
  readonly url: string
  readonly altText: string | undefined
}

/** Everything the preview needs to publish; the Durable Object only stores publish state. */
export interface DraftContent {
  readonly linkedinText: string
  readonly instagramText: string
  readonly images: ReadonlyArray<DraftImage>
  readonly link?: LinkPreview
}

/** Accepts only the absolute http(s) links LinkedIn will publish as an article. */
export const parseLinkUrl = (raw: string): URL | undefined => {
  const value = raw.trim()
  if (value.length === 0 || value.length > MAX_LINK) return undefined
  try {
    const url = new URL(value)
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined
    if (url.username || url.password) return undefined
    if (url.href.length > MAX_LINK) return undefined
    return url
  } catch {
    return undefined
  }
}

/** Fills in the card text LinkedIn requires, defaulting to the site and caption. */
export const linkPreview = (
  url: URL,
  title: string | undefined,
  description: string | undefined,
  caption: string,
): LinkPreview => {
  const text = description?.trim() || caption.trim()
  return {
    url: url.href,
    title: (title?.trim() || url.hostname.replace(/^www\./i, "")).slice(0, MAX_LINK_TITLE),
    ...(text ? { description: text.slice(0, MAX_LINK_DESCRIPTION) } : {}),
  }
}

/** Instagram needs an image, so text-only and link drafts can only target LinkedIn. */
export const availablePlatforms = (
  platforms: ReadonlyArray<Platform>,
  imageCount: number,
): ReadonlyArray<Platform> =>
  imageCount > 0 ? platforms : platforms.filter((platform) => platform === "linkedin")

/** Reads the selected platforms out of a `toggle:<platform>:<list>` or `publish:<list>` custom id. */
export const selectionOf = (customId: string): ReadonlyArray<Platform> => {
  const [, first, third] = customId.split(":")
  const list = third ?? first ?? ""

  return list.split(",").filter((p): p is Platform => p === "linkedin" || p === "instagram")
}

const DISCORD_EPOCH = 1_420_070_400_000
const DRAFT_LIFETIME = 24 * 60 * 60 * 1000
const decodeMessageId = Schema.decodeUnknownOption(
  Schema.String.check(Schema.isPattern(/^\d{17,20}$/)),
)

export const activeDraft = Effect.fnUntraced(function* (
  interaction: Discord.APIMessageComponentInteraction | Discord.APIModalSubmitInteraction,
) {
  const message = interaction.message
  if (!message) return undefined
  const owner = message.interaction_metadata?.user?.id
  if (!owner || userId(interaction) !== owner) return undefined
  const id = decodeMessageId(message.id)
  if (id._tag === "None") return undefined
  const createdAt = Number(BigInt(id.value) >> 22n) + DISCORD_EPOCH
  const now = yield* Clock.currentTimeMillis
  const expiresAt = createdAt + DRAFT_LIFETIME
  if (createdAt > now || expiresAt <= now) return undefined

  return { id: id.value, owner, expiresAt }
})

export const inactiveDraft = "Only the owner can change an active draft. Run /post for a new draft."

export const draftState = <A>(
  namespace: DurableObjectNamespace<DraftState>,
  id: string,
  run: (stub: DurableObjectStub<DraftState>) => Promise<A>,
) =>
  Effect.tryPromise(() => run(namespace.getByName(id))).pipe(
    Effect.timeout("2 seconds"),
    Effect.result,
  )

export const draftFooter = (selected: ReadonlyArray<Platform>): string =>
  selected.length === 0
    ? "No platform selected — pick at least one"
    : `Draft for ${selected.map(platformLabel).join(" + ")} — nothing is posted yet`

/** Reads the captions, images, and link preview back out of the preview. */
export const readDraft = (
  embeds: ReadonlyArray<Discord.RichEmbed> | undefined,
  platforms: ReadonlyArray<Platform>,
): DraftContent | undefined => {
  const list = embeds ?? []
  const caption = (title: string) => list.find((embed) => embed.title === title)?.description
  const fallback = list.find((embed) => embed.description)?.description
  const sharedAlt = list
    .flatMap((embed) => embed.fields ?? [])
    .find((field) => field.name === ALT_TEXT)?.value
  const imageEmbeds = list.filter((embed) => embed.image?.url)
  const images = imageEmbeds.map((embed, index) => ({
    url: embed.image!.url!,
    altText:
      embed.fields?.find((field) => field.name === ALT_TEXT)?.value ||
      (imageEmbeds.length === 1 && index === 0 ? sharedAlt : undefined) ||
      undefined,
  }))
  if (!fallback) return undefined

  const linkedin = list.find((embed) => embed.title === LINKEDIN_CAPTION)
  const field = (name: string) => linkedin?.fields?.find((item) => item.name === name)?.value
  const linkUrl = field(LINK)
  const linkTitle = field(LINK_TITLE)
  const linkDescription = field(LINK_DESCRIPTION)
  const link =
    linkUrl && linkTitle
      ? {
          url: linkUrl,
          title: linkTitle,
          ...(linkDescription ? { description: linkDescription } : {}),
        }
      : undefined

  return {
    linkedinText: platforms.includes("linkedin") ? caption(LINKEDIN_CAPTION) || fallback : "",
    instagramText: platforms.includes("instagram") ? caption(INSTAGRAM_CAPTION) || fallback : "",
    images,
    ...(link ? { link } : {}),
  }
}

/**
 * One embed per available platform keeps each caption whole (Discord fields cap at 1024
 * characters, while a caption may be 2200). Images follow as their own embeds so a
 * multi-image post stays within Discord's 10-embed limit.
 */
export const draftEmbeds = (
  platforms: ReadonlyArray<Platform>,
  selected: ReadonlyArray<Platform>,
  content: DraftContent,
  footer: string = draftFooter(selected),
): ReadonlyArray<Discord.RichEmbed> => {
  const captions: Array<Discord.RichEmbed> = platforms.map((platform) => {
    const link = platform === "linkedin" ? content.link : undefined

    return {
      title: `${platformLabel(platform)} caption`,
      description: platform === "linkedin" ? content.linkedinText : content.instagramText,
      ...(link
        ? {
            fields: [
              { name: LINK, value: link.url },
              { name: LINK_TITLE, value: link.title },
              ...(link.description ? [{ name: LINK_DESCRIPTION, value: link.description }] : []),
            ],
          }
        : {}),
    }
  })
  const images: Array<Discord.RichEmbed> = content.images.map((image, index) => ({
    title: `Image ${index + 1}`,
    image: { url: image.url },
    ...(image.altText ? { fields: [{ name: ALT_TEXT, value: image.altText }] } : {}),
  }))
  const embeds = [...captions, ...images]
  const last = embeds.length - 1
  if (last >= 0) embeds[last] = { ...embeds[last], footer: { text: footer } }

  return embeds
}

/** Toggle buttons (when more than one platform is available) plus Edit/Link or Alt text/Publish/Cancel. */
export const draftComponents = (
  platforms: ReadonlyArray<Platform>,
  selected: ReadonlyArray<Platform>,
  imageCount: number,
) => {
  const rows = []
  if (platforms.length > 1) {
    rows.push(
      UI.row(
        platforms.map((platform) =>
          UI.button({
            custom_id: `toggle:${platform}:${selected.join(",")}`,
            label: `${selected.includes(platform) ? "✅" : "⬜"} ${platformLabel(platform)}`,
            style: selected.includes(platform)
              ? Discord.ButtonStyleTypes.SUCCESS
              : Discord.ButtonStyleTypes.SECONDARY,
          }),
        ),
      ),
    )
  }

  const actions = [
    UI.button({
      custom_id: `edit:${selected.join(",")}`,
      label: "Edit",
      style: Discord.ButtonStyleTypes.SECONDARY,
    }),
  ]
  if (imageCount > 0) {
    actions.push(
      UI.button({
        custom_id: `alt:${selected.join(",")}`,
        label: "Alt text",
        style: Discord.ButtonStyleTypes.SECONDARY,
      }),
    )
  } else if (platforms.includes("linkedin")) {
    actions.push(
      UI.button({
        custom_id: `link:${selected.join(",")}`,
        label: "Link",
        style: Discord.ButtonStyleTypes.SECONDARY,
      }),
    )
  }
  actions.push(
    UI.button({
      custom_id: `publish:${selected.join(",")}`,
      label: "Publish",
      style: Discord.ButtonStyleTypes.SUCCESS,
    }),
    UI.button({
      custom_id: "cancel",
      label: "Cancel",
      style: Discord.ButtonStyleTypes.SECONDARY,
    }),
  )
  rows.push(UI.row(actions))

  return rows
}
