// Public facade for OAuth permission scopes across public repositories,
// private Spaces, RPC endpoints, permission sets (`include:`), and blobs.
//
// Implementation is organized under `./scope/`:
//   - `repo.mjs`      public-repository write scopes, merging, and grant diff notes
//   - `space.mjs`     private Space scopes, authorization, creation keys, and reach
//   - `rpc.mjs`       RPC, permission-set (`include:`), and blob scopes + service refs
//   - `validate.mjs`  hand-typed scope validation (`checkScopes`) and `scopeMissing`

/** Builds, checks, merges, and compares public-repository OAuth scope strings. */
export { scopeFor, scopeAllows, mergeScopes, scopeDiffNote } from './scope/repo.mjs'

/** Builds, checks, and inspects OAuth permission scopes for private Spaces. */
export { spaceScopes, spaceScopeAllows, hasBareSpaceGrant, spaceCreateKeys, spaceGrantReach } from './scope/space.mjs'

/** Builds and checks RPC, permission-set (`include:`), and blob OAuth scopes. */
export {
  isServiceRef,
  rpcScopes,
  rpcAllows,
  rpcScopeMissing,
  includedSets,
  permissionSetAllowsRpc,
  includeAllows,
  blobScopes,
  blobAllows,
} from './scope/rpc.mjs'

/** Validates hand-typed scope strings and builds `ScopeMissing` errors. */
export { checkScopes, scopeMissing } from './scope/validate.mjs'
