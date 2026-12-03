import { Discord } from "dfx"

// InteractionCallbackType / MessageFlags values
export const CHANNEL_MESSAGE = 4
export const UPDATE_MESSAGE = 7
export const MODAL = 9
export const EPHEMERAL = Discord.MessageFlags.Ephemeral
export const NO_MENTIONS = { parse: [] } as const

/** A reply only the person who ran the command can see. */
export const say = (content: string) =>
  ({
    type: CHANNEL_MESSAGE,
    data: { content, flags: EPHEMERAL, allowed_mentions: NO_MENTIONS },
  }) as const

export const userId = (i: Discord.APIInteraction) => (i.member?.user ?? i.user)?.id
