import { Clock, Effect, Schema } from "effect"
import { Discord, UI } from "dfx"
import type { Platform } from "./account-schema.ts"
import { platformLabel } from "./accounts.ts"
import type { DraftState } from "./draft-state.ts"
import { userId } from "./responses.ts"

export const MAX_CAPTION = 2200 // Instagram's limit; LinkedIn allows more
// 300 per image keeps 2 captions + 4 alt texts under Discord's 6000-character embed limit.
export const MAX_ALT_TEXT = 300
export const MAX_IMAGES = 4 // keeps the preview within Discord's 10-embed limit

const LINKEDIN_CAPTION = "LinkedIn caption"
const INSTAGRAM_CAPTION = "Instagram caption"
const ALT_TEXT = "Alt text"

export interface DraftImage {
  readonly url: string
  readonly altText: string | undefined
}

/** Everything the preview needs to publish; the Durable Object only stores publish state. */
export interface DraftContent {
  readonly linkedinText: string
  readonly instagramText: string
  readonly images: ReadonlyArray<DraftImage>
}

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

/** Reads the captions and image back out of the preview. */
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
  if (!fallback || images.length === 0) return undefined

  return {
    linkedinText: platforms.includes("linkedin") ? caption(LINKEDIN_CAPTION) || fallback : "",
    instagramText: platforms.includes("instagram") ? caption(INSTAGRAM_CAPTION) || fallback : "",
    images,
  }
}

/**
 * One embed per connected platform keeps each caption whole (Discord fields cap at 1024
 * characters, while a caption may be 2200). Images follow as their own embeds so a
 * multi-image post stays within Discord's 10-embed limit.
 */
export const draftEmbeds = (
  platforms: ReadonlyArray<Platform>,
  selected: ReadonlyArray<Platform>,
  content: DraftContent,
): ReadonlyArray<Discord.RichEmbed> => {
  const captions: Array<Discord.RichEmbed> = platforms.map((platform) => ({
    title: `${platformLabel(platform)} caption`,
    description: platform === "linkedin" ? content.linkedinText : content.instagramText,
  }))
  const images: Array<Discord.RichEmbed> = content.images.map((image, index) => ({
    title: `Image ${index + 1}`,
    image: { url: image.url },
    ...(image.altText ? { fields: [{ name: ALT_TEXT, value: image.altText }] } : {}),
  }))
  const embeds = [...captions, ...images]
  const last = embeds.length - 1
  if (last >= 0) embeds[last] = { ...embeds[last], footer: { text: draftFooter(selected) } }

  return embeds
}

/** Toggle buttons (when more than one platform is connected) plus Edit/Alt text/Publish/Cancel. */
export const draftComponents = (
  platforms: ReadonlyArray<Platform>,
  selected: ReadonlyArray<Platform>,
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

  rows.push(
    UI.row([
      UI.button({
        custom_id: `edit:${selected.join(",")}`,
        label: "Edit",
        style: Discord.ButtonStyleTypes.SECONDARY,
      }),
      UI.button({
        custom_id: `alt:${selected.join(",")}`,
        label: "Alt text",
        style: Discord.ButtonStyleTypes.SECONDARY,
      }),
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
    ]),
  )

  return rows
}
