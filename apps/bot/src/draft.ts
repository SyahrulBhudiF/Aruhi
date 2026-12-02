import { Discord, UI } from "dfx"
import { platformLabel, type Platform } from "./accounts.ts"

/** Reads the selected platforms out of a `toggle:…` or `publish:…` custom id. */
export const selectionOf = (customId: string): ReadonlyArray<Platform> => {
  const list = customId.split(":")[2] ?? ""
  return list
    .split(",")
    .filter((p): p is Platform => p === "linkedin" || p === "instagram")
}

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
