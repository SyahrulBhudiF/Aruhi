import { Effect, Result } from "effect"
import { Discord, Ix, UI } from "dfx"
import { connectedPlatforms, loadAccount } from "../accounts.ts"
import {
  activeDraft,
  draftComponents,
  draftEmbeds,
  draftState,
  inactiveDraft,
  MAX_ALT_TEXT,
  readDraft,
  selectionOf,
} from "../draft.ts"
import { Env } from "../env.ts"
import { decodeSubmission, modalValue } from "../modal.ts"
import { MODAL, UPDATE_MESSAGE, say } from "../responses.ts"

const altInput = (index: number, value: string) => ({
  type: 18 as const,
  label: `Image ${index + 1} alt text`,
  component: UI.textInput({
    custom_id: `alt_${index + 1}`,
    style: Discord.TextInputStyleTypes.SHORT,
    value,
    required: false,
    max_length: MAX_ALT_TEXT,
    placeholder: "Describe this image for screen readers",
  }),
})

/** Opens the per-image alt-text editor from the draft preview. */
export const alt = Ix.messageComponent(
  (customId) => customId.startsWith("alt:"),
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
    if (Result.isFailure(state))
      return say("Could not open the alt-text editor. Try again shortly.")
    if (state.success) return say("This draft is already closed.")

    const content = readDraft(interaction.message.embeds, platforms)
    if (!content) return say("This draft is incomplete. Run /post again.")
    if (content.images.length === 0) return say("This draft has no images.")
    const selected = platforms.filter((p) => selectionOf(interaction.data.custom_id).includes(p))

    return {
      type: MODAL,
      data: {
        custom_id: `alt:${selected.join(",")}`,
        title: "Edit alt text",
        components: content.images.map((image, index) => altInput(index, image.altText ?? "")),
      },
    } as const
  }),
)

/** Saves the per-image alt text back into the preview message. */
export const altSubmit = Ix.modalSubmit(
  (customId) => customId.startsWith("alt:"),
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
    if (content.images.length === 0) return say("This draft has no images.")

    const submission = decodeSubmission(interaction.data)
    if (submission._tag === "None") return say("Could not read the alt-text submission.")
    const images = content.images.map((image, index) => {
      const value = modalValue(submission.value, `alt_${index + 1}`)

      return {
        url: image.url,
        altText: value === undefined ? image.altText : value || undefined,
      }
    })
    const selected = platforms.filter((p) => selectionOf(interaction.data.custom_id).includes(p))

    return {
      type: UPDATE_MESSAGE,
      data: {
        embeds: draftEmbeds(platforms, selected, {
          linkedinText: content.linkedinText,
          instagramText: content.instagramText,
          images,
          ...(content.link ? { link: content.link } : {}),
        }),
        components: draftComponents(platforms, selected, images.length),
      },
    } as const
  }),
)
