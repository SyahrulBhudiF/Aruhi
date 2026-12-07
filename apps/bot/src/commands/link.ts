import { Effect, Result } from "effect"
import { Discord, Ix, UI } from "dfx"
import type { LinkPreview } from "@cm/core"
import { connectedPlatforms, loadAccount } from "../accounts.ts"
import {
  activeDraft,
  availablePlatforms,
  draftComponents,
  draftEmbeds,
  draftState,
  inactiveDraft,
  linkPreview,
  MAX_LINK,
  MAX_LINK_DESCRIPTION,
  MAX_LINK_TITLE,
  parseLinkUrl,
  readDraft,
  selectionOf,
} from "../draft.ts"
import { Env } from "../env.ts"
import { decodeSubmission, modalValue } from "../modal.ts"
import { MODAL, UPDATE_MESSAGE, say } from "../responses.ts"

const linkInput = (
  customId: string,
  label: string,
  value: string,
  style: Discord.TextInputStyleTypes,
  maxLength: number,
  placeholder: string,
) => ({
  type: 18 as const,
  label,
  component: UI.textInput({
    custom_id: customId,
    style,
    value,
    required: false,
    max_length: maxLength,
    placeholder,
  }),
})

/** Opens the link-preview editor from a text-only draft. */
export const link = Ix.messageComponent(
  (customId) => customId.startsWith("link:"),
  Effect.gen(function* () {
    const env = yield* Env
    const interaction = (yield* Ix.Interaction) as Discord.APIMessageComponentInteraction
    const draft = yield* activeDraft(interaction)
    if (!draft) return say(inactiveDraft)

    const loaded = yield* loadAccount(env.ACCOUNTS, draft.owner).pipe(Effect.result)
    if (Result.isFailure(loaded)) return say(loaded.failure.message)
    const platforms = connectedPlatforms(loaded.success)
    const content = readDraft(interaction.message.embeds, platforms)
    if (!content) return say("This draft is incomplete. Run /post again.")
    if (content.images.length > 0)
      return say("This draft already has images. A link post cannot include images.")
    if (!platforms.includes("linkedin"))
      return say("Link previews are LinkedIn-only. Connect LinkedIn first.")

    const state = yield* draftState(env.DRAFTS, draft.id, (stub) => stub.isClosed())
    if (Result.isFailure(state)) return say("Could not open the link editor. Try again shortly.")
    if (state.success) return say("This draft is already closed.")

    return {
      type: MODAL,
      data: {
        custom_id: `link:${selectionOf(interaction.data.custom_id).join(",")}`,
        title: "Link preview",
        components: [
          linkInput(
            "link_url",
            "Link URL",
            content.link?.url ?? "",
            Discord.TextInputStyleTypes.SHORT,
            MAX_LINK,
            "https://example.com/article",
          ),
          linkInput(
            "link_title",
            "Title",
            content.link?.title ?? "",
            Discord.TextInputStyleTypes.SHORT,
            MAX_LINK_TITLE,
            "Headline shown on the card",
          ),
          linkInput(
            "link_description",
            "Description",
            content.link?.description ?? "",
            Discord.TextInputStyleTypes.PARAGRAPH,
            MAX_LINK_DESCRIPTION,
            "Short summary (defaults to the caption)",
          ),
        ],
      },
    } as const
  }),
)

/** Saves or clears the link preview in the draft message. */
export const linkSubmit = Ix.modalSubmit(
  (customId) => customId.startsWith("link:"),
  Effect.gen(function* () {
    const env = yield* Env
    const interaction = (yield* Ix.Interaction) as Discord.APIModalSubmitInteraction
    const draft = yield* activeDraft(interaction)
    if (!draft) return say(inactiveDraft)

    const loaded = yield* loadAccount(env.ACCOUNTS, draft.owner).pipe(Effect.result)
    if (Result.isFailure(loaded)) return say(loaded.failure.message)
    const platforms = connectedPlatforms(loaded.success)
    const content = readDraft(interaction.message?.embeds, platforms)
    if (!content) return say("This draft is incomplete. Run /post again.")
    if (content.images.length > 0)
      return say("This draft already has images. A link post cannot include images.")
    if (!platforms.includes("linkedin"))
      return say("Link previews are LinkedIn-only. Connect LinkedIn first.")

    const state = yield* draftState(env.DRAFTS, draft.id, (stub) => stub.isClosed())
    if (Result.isFailure(state)) return say("Could not update the draft. Try again shortly.")
    if (state.success) return say("This draft is already closed.")

    const submission = decodeSubmission(interaction.data)
    if (submission._tag === "None") return say("Could not read the link submission.")
    const rawUrl = (modalValue(submission.value, "link_url") ?? "").trim()
    let preview: LinkPreview | undefined
    if (rawUrl) {
      const url = parseLinkUrl(rawUrl)
      if (!url) return say("The link must be an http(s) URL under 1024 characters.")
      preview = linkPreview(
        url,
        modalValue(submission.value, "link_title"),
        modalValue(submission.value, "link_description"),
        content.linkedinText,
      )
    }

    const available = availablePlatforms(platforms, content.images.length)
    const selected = available.filter((platform) =>
      selectionOf(interaction.data.custom_id).includes(platform),
    )

    return {
      type: UPDATE_MESSAGE,
      data: {
        embeds: draftEmbeds(available, selected, {
          linkedinText: content.linkedinText,
          instagramText: content.instagramText,
          images: content.images,
          ...(preview ? { link: preview } : {}),
        }),
        components: draftComponents(available, selected, content.images.length),
      },
    } as const
  }),
)
