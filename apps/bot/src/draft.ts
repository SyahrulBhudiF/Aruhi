import { Clock, Effect, Schema } from "effect"
import { Discord, UI } from "dfx"
import type { Platform } from "./account-schema.ts"
import { platformLabel } from "./accounts.ts"
import type { DraftState } from "./draft-state.ts"
import { userId } from "./responses.ts"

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
  interaction: Discord.APIMessageComponentInteraction,
) {
  const owner = interaction.message.interaction_metadata?.user?.id
  if (!owner || userId(interaction) !== owner) return undefined
  const id = decodeMessageId(interaction.message.id)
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

/** Toggle buttons (when more than one platform is connected) plus Publish/Cancel. */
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
