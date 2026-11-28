export * as ConfigModelTier from "./model-tier.js"

import { Schema } from "effect"
import { optional } from "../schema.js"
import { ConfigModel } from "./model.js"

export class Info extends Schema.Class<Info>("Config.ModelTiers")({
  fast: ConfigModel.Selection.pipe(optional),
  standard: ConfigModel.Selection.pipe(optional),
  reasoning: ConfigModel.Selection.pipe(optional),
}) {}
