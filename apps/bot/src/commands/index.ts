import { Ix } from "dfx"
import { account } from "./account.ts"
import { alt, altSubmit } from "./alt.ts"
import { cancel } from "./cancel.ts"
import { edit, editSubmit } from "./edit.ts"
import { help } from "./help.ts"
import { link, linkSubmit } from "./link.ts"
import { post } from "./post.ts"
import { publish } from "./publish.ts"
import { retry } from "./retry.ts"
import { toggle } from "./toggle.ts"

export const interactions = Ix.builder
  .add(post)
  .add(publish)
  .add(retry)
  .add(cancel)
  .add(account)
  .add(help)
  .add(toggle)
  .add(edit)
  .add(editSubmit)
  .add(alt)
  .add(altSubmit)
  .add(link)
  .add(linkSubmit)
