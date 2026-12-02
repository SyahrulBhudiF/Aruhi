import { Effect, Result } from "effect"
import { type Discord, Ix } from "dfx"
import { connectedPlatforms, loadAccount, type Platform } from "../accounts.ts"
import { draftComponents, draftFooter, selectionOf } from "../draft.ts"
import { Env } from "../env.ts"
import { UPDATE_MESSAGE, say, userId } from "../responses.ts"

type DraftMessage = Discord.APIMessageComponentInteraction["message"]

const draftOwner = (message: DraftMessage) => message.interaction_metadata?.user?.id

export const toggle = Ix.messageComponent(
  (customId) => customId.startsWith("toggle:"),
  Effect.gen(function* () {
    const env = yield* Env
    const interaction = (yield* Ix.Interaction) as Discord.APIMessageComponentInteraction
    const clicker = userId(interaction)
    const owner = draftOwner(interaction.message) ?? clicker
    if (!owner) return say("Could not read the draft owner.")
    if (clicker !== owner) return say("This draft belongs to someone else. Run /post yourself.")

    const platform = interaction.data.custom_id.split(":")[1] as Platform
    if (platform !== "linkedin" && platform !== "instagram") return say("Unknown platform.")

    const embed = interaction.message.embeds[0]
    if (!embed?.description || !embed.image?.url)
      return say("This draft is incomplete. Run /post again.")

    const loaded = yield* loadAccount(env.CONFIG, owner).pipe(Effect.result)
    if (Result.isFailure(loaded)) return say(loaded.failure.message)
    const platforms = connectedPlatforms(loaded.success)
    const selected = new Set(selectionOf(interaction.data.custom_id))
    if (selected.has(platform)) selected.delete(platform)
    else selected.add(platform)
    const chosen = platforms.filter((p) => selected.has(p))

    return {
      type: UPDATE_MESSAGE,
      data: {
        embeds: [{ ...embed, footer: { text: draftFooter(chosen) } }],
        components: draftComponents(platforms, chosen),
      },
    } as const
  }),
)
