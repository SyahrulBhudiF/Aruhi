import { Effect, Result } from "effect"
import { type Discord, Ix } from "dfx"
import { connectedPlatforms, loadAccount } from "../accounts.ts"
import {
  activeDraft,
  availablePlatforms,
  draftComponents,
  draftEmbeds,
  draftState,
  inactiveDraft,
  readDraft,
  selectionOf,
} from "../draft.ts"
import { Env } from "../env.ts"
import { UPDATE_MESSAGE, say } from "../responses.ts"

export const toggle = Ix.messageComponent(
  (customId) => customId.startsWith("toggle:"),
  Effect.gen(function* () {
    const env = yield* Env
    const interaction = (yield* Ix.Interaction) as Discord.APIMessageComponentInteraction
    const draft = yield* activeDraft(interaction)
    if (!draft) return say(inactiveDraft)

    const platform = interaction.data.custom_id.split(":")[1]
    if (platform !== "linkedin" && platform !== "instagram") return say("Unknown platform.")

    const loaded = yield* loadAccount(env.ACCOUNTS, draft.owner).pipe(Effect.result)
    if (Result.isFailure(loaded)) return say(loaded.failure.message)
    const platforms = connectedPlatforms(loaded.success)
    if (platforms.length === 0)
      return say("Connect an account first: `/account connect platform:LinkedIn token:…`.")
    const content = readDraft(interaction.message.embeds, platforms)
    if (!content) return say("This draft is incomplete. Run /post again.")
    const available = availablePlatforms(platforms, content.images.length)
    if (!available.includes(platform))
      return say(
        platform === "instagram"
          ? "Instagram requires at least one image."
          : "That platform is not available for this draft.",
      )
    const state = yield* draftState(env.DRAFTS, draft.id, (stub) => stub.isClosed())
    if (Result.isFailure(state)) return say("Could not update the draft. Try again shortly.")
    if (state.success) return say("This draft is already closed.")
    const selected = new Set(selectionOf(interaction.data.custom_id))
    if (selected.has(platform)) selected.delete(platform)
    else selected.add(platform)
    const chosen = available.filter((p) => selected.has(p))

    return {
      type: UPDATE_MESSAGE,
      data: {
        embeds: draftEmbeds(available, chosen, content),
        components: draftComponents(available, chosen, content.images.length),
      },
    } as const
  }),
)
