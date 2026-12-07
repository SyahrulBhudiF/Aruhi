import { Effect } from "effect"
import { Discord, Ix } from "dfx"
import { say } from "../responses.ts"

const HELP = `**Aruhi — draft in Discord, publish to LinkedIn and Instagram**

**Commands**
\`/post text:<caption> [image] [image2..4] [link] [link_title] [link_description]\`
Create a private draft. Use images or a link, not both; with neither, it is text only.

\`/account connect platform:<LinkedIn|Instagram> token:<token>\`
Save a token. \`/account show\`, \`/account test\`, and \`/account disconnect platform:<…>\` manage it.

\`/help\`
Show this message.

**Draft buttons**
**Edit** changes captions and replaces images. **Link** edits or clears a LinkedIn link card. **Alt text** describes each image. ✅/⬜ picks platforms. **Publish** posts; **Cancel** closes the draft. If a platform fails, **Retry failed** tries only that platform.

Text-only and link drafts go to LinkedIn only. Instagram requires at least one image. A draft expires after 24 hours.`

export const help = Ix.global(
  {
    name: "help",
    description: "Show commands and draft controls",
    integration_types: [
      Discord.ApplicationIntegrationType.GUILD_INSTALL,
      Discord.ApplicationIntegrationType.USER_INSTALL,
    ],
    contexts: [
      Discord.InteractionContextType.GUILD,
      Discord.InteractionContextType.BOT_DM,
      Discord.InteractionContextType.PRIVATE_CHANNEL,
    ],
  },
  Effect.succeed(say(HELP)),
)
