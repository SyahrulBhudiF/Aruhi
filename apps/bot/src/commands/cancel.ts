import { Effect, Result } from "effect"
import { type Discord, Ix } from "dfx"
import { activeDraft, draftState, inactiveDraft } from "../draft.ts"
import { Env } from "../env.ts"
import { UPDATE_MESSAGE, say } from "../responses.ts"

export const cancel = Ix.messageComponent(
  Ix.id("cancel"),
  Effect.gen(function* () {
    const interaction = (yield* Ix.Interaction) as Discord.APIMessageComponentInteraction
    const draft = yield* activeDraft(interaction)
    if (!draft) return say(inactiveDraft)
    const env = yield* Env
    const claimed = yield* draftState(env.DRAFTS, draft.id, (stub) =>
      stub.claim("cancelled", draft.expiresAt),
    )
    if (Result.isFailure(claimed)) return say("Could not update the draft. Try again shortly.")
    if (!claimed.success.claimed) return say("This draft is already closed.")

    return {
      type: UPDATE_MESSAGE,
      data: { content: "Cancelled.", embeds: [], components: [] },
    } as const
  }),
)
