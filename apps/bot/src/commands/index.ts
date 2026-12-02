import { Ix } from "dfx"
import { account } from "./account.ts"
import { cancel } from "./cancel.ts"
import { post } from "./post.ts"
import { publish } from "./publish.ts"
import { toggle } from "./toggle.ts"

export const interactions = Ix.builder.add(post).add(publish).add(cancel).add(account).add(toggle)
