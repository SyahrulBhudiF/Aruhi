import { Effect, Result } from "effect"
import { Discord, Ix, UI } from "dfx"
import { IMAGE_TYPES, MAX_IMAGE_BYTES } from "@cm/storage"
import { connectedPlatforms, loadAccount } from "../accounts.ts"
import {
  activeDraft,
  availablePlatforms,
  draftComponents,
  draftEmbeds,
  draftState,
  inactiveDraft,
  MAX_CAPTION,
  MAX_IMAGES,
  readDraft,
  selectionOf,
} from "../draft.ts"
import { Env } from "../env.ts"
import { decodeSubmission, modalAttachments, modalUpload, modalValue } from "../modal.ts"
import { MODAL, UPDATE_MESSAGE, say } from "../responses.ts"

const captionInput = (customId: string, label: string, value: string) => ({
  type: 18 as const,
  label,
  component: UI.textInput({
    custom_id: customId,
    style: Discord.TextInputStyleTypes.PARAGRAPH,
    value,
    required: true,
    max_length: MAX_CAPTION,
  }),
})

/** Opens the editor modal from the draft preview. */
export const edit = Ix.messageComponent(
  (customId) => customId.startsWith("edit:"),
  Effect.gen(function* () {
    const env = yield* Env
    const interaction = (yield* Ix.Interaction) as Discord.APIMessageComponentInteraction
    const draft = yield* activeDraft(interaction)
    if (!draft) return say(inactiveDraft)

    const loaded = yield* loadAccount(env.ACCOUNTS, draft.owner).pipe(Effect.result)
    if (Result.isFailure(loaded)) return say(loaded.failure.message)
    const platforms = connectedPlatforms(loaded.success)
    if (platforms.length === 0)
      return say("Connect an account first: `/account connect platform:LinkedIn token:…`.")

    const state = yield* draftState(env.DRAFTS, draft.id, (stub) => stub.isClosed())
    if (Result.isFailure(state)) return say("Could not open the editor. Try again shortly.")
    if (state.success) return say("This draft is already closed.")

    const content = readDraft(interaction.message.embeds, platforms)
    if (!content) return say("This draft is incomplete. Run /post again.")
    const available = availablePlatforms(platforms, content.images.length)
    const selected = available.filter((p) => selectionOf(interaction.data.custom_id).includes(p))

    const components: Array<Discord.LabelComponentForModalRequest> = []
    if (available.includes("linkedin"))
      components.push(captionInput("caption_linkedin", "LinkedIn caption", content.linkedinText))
    if (available.includes("instagram"))
      components.push(captionInput("caption_instagram", "Instagram caption", content.instagramText))
    const count = content.images.length
    const imageDescription =
      count > 0
        ? `Current: ${count} image${count === 1 ? "" : "s"}. Up to ${MAX_IMAGES} JPEG, PNG or WebP files. Replacing them clears alt text.`
        : content.link
          ? "Clear the link with the Link button before adding images."
          : `Up to ${MAX_IMAGES} JPEG, PNG or WebP files. Adding images makes Instagram available.`
    components.push({
      type: 18,
      label: count === 0 ? "Add images (optional)" : "Replace images (optional)",
      description: imageDescription,
      component: {
        type: 19,
        custom_id: "images",
        min_values: 0,
        max_values: MAX_IMAGES,
        required: false,
      },
    })

    return {
      type: MODAL,
      data: {
        custom_id: `edit:${selected.join(",")}`,
        title: "Edit draft",
        components,
      },
    } as const
  }),
)

/** Saves the modal back into the preview message. */
export const editSubmit = Ix.modalSubmit(
  (customId) => customId.startsWith("edit:"),
  Effect.gen(function* () {
    const env = yield* Env
    const interaction = (yield* Ix.Interaction) as Discord.APIModalSubmitInteraction
    const draft = yield* activeDraft(interaction)
    if (!draft) return say(inactiveDraft)

    const loaded = yield* loadAccount(env.ACCOUNTS, draft.owner).pipe(Effect.result)
    if (Result.isFailure(loaded)) return say(loaded.failure.message)
    const platforms = connectedPlatforms(loaded.success)
    if (platforms.length === 0)
      return say("Connect an account first: `/account connect platform:LinkedIn token:…`.")

    const state = yield* draftState(env.DRAFTS, draft.id, (stub) => stub.isClosed())
    if (Result.isFailure(state)) return say("Could not update the draft. Try again shortly.")
    if (state.success) return say("This draft is already closed.")

    const content = readDraft(interaction.message?.embeds, platforms)
    if (!content) return say("This draft is incomplete. Run /post again.")
    const availableBefore = availablePlatforms(platforms, content.images.length)

    const submission = decodeSubmission(interaction.data)
    if (submission._tag === "None") return say("Could not read the editor submission.")
    const linkedinText = availableBefore.includes("linkedin")
      ? (modalValue(submission.value, "caption_linkedin") ?? content.linkedinText)
      : content.linkedinText
    const instagramText = availableBefore.includes("instagram")
      ? (modalValue(submission.value, "caption_instagram") ?? content.instagramText)
      : content.instagramText
    if (!linkedinText && !instagramText) return say("Add a caption before saving.")

    const attachments = modalAttachments(submission.value)
    const uploaded = modalUpload(submission.value, "images").flatMap((id) => {
      const file = attachments[id]

      return file ? [file] : []
    })
    if (uploaded.length > 0 && content.link)
      return say("A link post cannot include images. Clear the link with the Link button first.")
    if (uploaded.length > MAX_IMAGES) return say(`Attach at most ${MAX_IMAGES} images.`)
    for (const file of uploaded) {
      if (!file.content_type || !IMAGE_TYPES.includes(file.content_type))
        return say("Each image must be a JPEG, PNG or WebP file.")
      if (file.size > MAX_IMAGE_BYTES) return say("Each image must be smaller than 8 MB.")
    }
    const images =
      uploaded.length > 0
        ? uploaded.map((file) => ({ url: file.url, altText: undefined }))
        : content.images
    const available = availablePlatforms(platforms, images.length)
    const selected = available.filter((p) => selectionOf(interaction.data.custom_id).includes(p))

    return {
      type: UPDATE_MESSAGE,
      data: {
        embeds: draftEmbeds(available, selected, {
          linkedinText,
          instagramText,
          images,
          ...(content.link ? { link: content.link } : {}),
        }),
        components: draftComponents(available, selected, images.length),
      },
    } as const
  }),
)
