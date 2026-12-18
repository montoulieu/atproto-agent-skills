// "atagent call" reaches any method. These are the ones it will not make,
// because each would go around a rule the rest of the tool keeps: writes are
// checked and logged, credentials are never printed, and the account itself
// is the person's to change.
import { AtagentError } from './errors.mjs'

const RECORD_WRITES = ['createRecord', 'putRecord', 'deleteRecord', 'applyWrites'].flatMap((m) => [`com.atproto.repo.${m}`, `com.atproto.space.${m}`])

// Whole-repository operations: nothing here can be checked, logged or undone.
const BULK = {
  'com.atproto.repo.importRepo': 'It replaces the whole public repository, for moving an account. atagent does not move accounts: the person does that themselves with their hosting provider.',
  'com.atproto.space.importRepo': "It replaces this account's records in a Space, for moving an account. atagent does not move accounts: the person does that themselves with their hosting provider.",
  'com.atproto.space.importSpaceMeta': 'It imports a whole Space, for moving an account. atagent does not move accounts: the person does that themselves with their hosting provider.',
  'com.atproto.repo.uploadBlob': 'A raw call sends JSON, not a file. Use: atagent blob upload <file>',
  'com.atproto.space.clearRecords':
    "It deletes every record this account has in a Space at once, with no log and no undo. List them (atagent ls <space> --mine) and delete the ones the person names (atagent delete <address>): each is then logged and can be undone.",
}

const SPACE_COMMANDS = {
  'com.atproto.space.createSpace': 'atagent space create <type>',
  'com.atproto.space.updateSpace': 'atagent space policy <space> ...',
  'com.atproto.space.deleteSpace': 'atagent space delete <space>',
  'com.atproto.memberspace.putMembers': 'atagent space add <space> <who>',
  'com.atproto.memberspace.removeMembers': 'atagent space remove <space> <who>',
}

// Every other procedure in these families also changes a Space, its records or
// who is in it. A new one must not slip through because it is not named above.
const SPACE_FAMILIES = ['com.atproto.space.', 'com.atproto.memberspace.', 'com.atproto.simplespace.']

// Methods whose answer is a credential, or something as good as one.
const SECRETS = new Set([
  'com.atproto.server.createSession',
  'com.atproto.server.refreshSession',
  'com.atproto.server.createAccount',
  'com.atproto.server.createAppPassword',
  'com.atproto.server.getServiceAuth',
  'com.atproto.space.getDelegationToken',
  'com.atproto.space.authorizeSpaceSync',
  'com.atproto.identity.signPlcOperation',
])

// Procedures in these families change the account, not its data.
const ACCOUNT_FAMILIES = ['com.atproto.server.', 'com.atproto.identity.', 'com.atproto.admin.']
const HARMLESS = new Set(['com.atproto.identity.refreshIdentity'])

// A server matches method names without regard to case, so the lists must too.
const lower = (list) => list.map((n) => n.toLowerCase())
const byLower = (table) => Object.fromEntries(Object.entries(table).map(([n, v]) => [n.toLowerCase(), v]))
const SECRETS_L = new Set(lower([...SECRETS]))
const RECORD_WRITES_L = lower(RECORD_WRITES)
const BULK_L = byLower(BULK)
const SPACE_COMMANDS_L = byLower(SPACE_COMMANDS)
const HARMLESS_L = new Set(lower([...HARMLESS]))

/** Refuse raw XRPC calls that return credentials, bypass guarded writes or Space commands, or alter the account. */
export function refuseRawCall(kind, given) {
  const nsid = given.toLowerCase()
  if (SECRETS_L.has(nsid)) {
    throw new AtagentError(
      'SecretRefused',
      `${given} answers with a credential, and whatever atagent prints passes through the conversation.`,
      'atagent never prints one. It signs in through the browser (atagent login), reads Spaces itself (atagent ls <space>), and reaches an app\'s own API with "atagent call ... --proxy".',
    )
  }
  if (kind !== 'procedure') return
  if (RECORD_WRITES_L.includes(nsid)) {
    throw new AtagentError('UseGuardedWrite', `${given} writes records.`, 'Use atagent create, atagent put or atagent delete, which check, read back and log the write.')
  }
  if (BULK_L[nsid]) throw new AtagentError('UseGuardedWrite', `${given} is not made as a raw call.`, BULK_L[nsid])
  if (SPACE_COMMANDS_L[nsid]) {
    throw new AtagentError('UseSpaceCommand', `${given} changes a Space or who is in it.`, `Use ${SPACE_COMMANDS_L[nsid]}, which says what is lost, asks for the person's yes where it matters, and logs the change.`)
  }
  if (SPACE_FAMILIES.some((family) => nsid.startsWith(family))) {
    throw new AtagentError(
      'UseSpaceCommand',
      `${given} is a change to a Space, and is not made as a raw call.`,
      'Use "atagent space" for the Space and its members (atagent help space), and create, put or delete for its records: each checks the change and logs it. Reading a Space with "atagent call query" is still allowed.',
    )
  }
  if (!HARMLESS_L.has(nsid) && ACCOUNT_FAMILIES.some((family) => nsid.startsWith(family))) {
    throw new AtagentError(
      'AccountLevel',
      `${given} changes the account itself: its name, keys, email, sign-in or existence.`,
      'atagent never does that. The person does it themselves, in the settings of the app or hosting provider they use. Signing this tool out is "atagent logout".',
    )
  }
}
