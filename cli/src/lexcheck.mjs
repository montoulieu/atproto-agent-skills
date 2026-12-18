// Public facade for Lexicon schema authoring, validation, and evolution checks.
//
// Nothing here touches the network: cross-schema validation accepts a caller-
// provided `resolve(nsid)` callback. Implementation is organized under
// `./lexcheck/`:
//   - `naming.mjs`   spec/style URLs, rule text, key-type/equality helpers, NSID naming
//   - `starter.mjs`  style-compliant starting schema templates (`starterSchema`)
//   - `walk.mjs`     Lexicon keyword allowlists, AST traversal, typo and ref helpers
//   - `validate.mjs` single-file (`localFindings`) and multi-file (`checkSchemas`) checks
//   - `diff.mjs`     schema evolution diffing (`diffSchemas`) and versioning (`nextName`)

/** Spec/style URLs, record key-type check, deep equality, and NSID naming checks. */
export { STYLE_GUIDE, LEXICON_SPEC, isKeyType, same, nameProblems } from './lexcheck/naming.mjs'

/** Style-compliant starting Lexicon schema templates. */
export { starterSchema } from './lexcheck/starter.mjs'

/** Offline single-document validation and multi-file/ref schema checking. */
export { localFindings, checkSchemas } from './lexcheck/validate.mjs'

/** Evolution compatibility diffing and next-version NSID suggestion. */
export { diffSchemas, nextName } from './lexcheck/diff.mjs'
