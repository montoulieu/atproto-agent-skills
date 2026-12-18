// Help text, usage strings, command metadata, and shared limits for
// `atagent memory`.

/** Valid memory item kinds. */
export const KINDS = ['fact', 'preference', 'task', 'note']

/** Maximum length in characters for a memory item's text. */
export const MAX_TEXT = 2000

/** Maximum length in characters for a memory topic (`--about`). */
export const MAX_TOPIC = 200

/** Maximum number of tags on a single memory item. */
export const MAX_TAGS = 20

/** Maximum length in characters for a single tag. */
export const MAX_TAG = 100

/** Default number of items returned by `memory list` and `memory search`. */
export const DEFAULT_LIMIT = 50

/** Maximum `--limit` value accepted by `memory list` and `memory search`. */
export const MAX_LIMIT = 1000

/** Maximum number of items accepted in a single `memory import`. */
export const MAX_IMPORT = 10000

/** Pattern matching a valid imported memory item identifier. */
export const ID = /^[A-Za-z0-9._:~-]{1,64}$/

/** Short usage summary shown on invalid invocations of `atagent memory`. */
export const USAGE = `Usage: atagent memory add "<text>" [--kind K] [--about TOPIC] [--tag T]
         [--for WHO]
       atagent memory search <words> [--about TOPIC] [--kind K] [--for WHO]
       atagent memory list [--about TOPIC] [--kind K] [--since 7d]
       atagent memory get <id>
       atagent memory update <id> "<text>"
       atagent memory forget <id> --confirm
       atagent memory forget --about <topic> --confirm
       atagent memory export [--out FILE]
       atagent memory import <file>
More: atagent help memory`

/** Full help page printed by `atagent help memory`. */
export const HELP = `atagent memory add <text> [--kind fact|preference|task|note]
                   [--about TOPIC] [--tag T ...] [--for <handle|did>]
atagent memory search <words> [--about TOPIC] [--kind K] [--for WHO]
                   [--limit N]
atagent memory list [--about TOPIC] [--kind K] [--for WHO] [--since 7d]
                   [--limit N]
atagent memory get <id>
atagent memory update <id> <text> [--kind K] [--about TOPIC] [--tag T ...]
atagent memory forget <id> --confirm
atagent memory forget --about <topic> --confirm
atagent memory export [--out FILE]
atagent memory import <file>

What the agent keeps about the person and its work, so it does not have to
ask twice. Memory never leaves this machine unless exported: it is a file
(memory.db) in the tool's state folder, readable by this user only, apart
from the sign-ins. It is not in the person's atproto account, no app or
other agent can read it, and no sign-in is needed.

Each item has an id, a kind, a topic (--about), tags, the text, the account
it is about (--for, kept as a DID), when it was made and last changed, and
the command that made it (source).
  --kind     fact (true about the person or the world), preference (what
             they like or how they want things done), task (something to
             do or follow up), or note (anything else; the default)
  --about    one topic, such as "coffee" or "book club". Matched without
             regard to case; forget --about clears a whole topic.
  --tag      a label; repeat for more. --tag on update replaces them all.
  --for      the account the item is about: a handle (looked up and
             checked) or a DID. Leave it out when it is about the person.

Text is at most ${MAX_TEXT} characters, given as one quoted argument.

Search matches any of the words, in the text, the topic or the tags, and
puts the best match first. A word also matches longer words it starts
("favour" finds "favourite") and other forms of itself ("reply" finds
"replies"); case and accents do not matter. list shows
the newest first, ${DEFAULT_LIMIT} at a time unless --limit; "more" says
there are others.

Secrets. Text that looks like a password, a PIN or door code, an API key or
token, a private key, a recovery phrase, a card or bank account number, or
a government id number is refused (LooksSecret), and --confirm does not
change that: a memory store is no place for secrets. The check is a short
list of patterns and catches the common forms only. What is personal but
not secret is the person's to decide: ask before keeping it.

Forgetting. forget deletes for good, from the file itself, and needs
--confirm. An exported copy is not touched; delete that file yourself.

export writes every item as JSON. With --out FILE the file is new and
readable by this user only (FileExists if it is there); without it the
items are printed. import reads such a file and skips items already kept
(the same id, or the same kind, topic, account and text), items that are
not valid, and items that look like secrets; the result says which.

Errors
  LooksSecret      the text looks like a secret. Nothing was kept.
  MemoryNotFound   no item with that id: atagent memory list
  MemoryTooLong    the text is over ${MAX_TEXT} characters. Keep the gist.
  NotMemoryFile    the file to import is not a memory export.
  ImportTooLarge   the file has more than ${MAX_IMPORT} items.
  ConfirmNeeded    forget without --confirm. Check it is what the person
                   wants forgotten, then add --confirm.

Not done here: keeping memory in the person's atproto account. That needs
a published record type under a domain the owner controls, which is not
decided yet.`

/** General-help group heading for the memory command. */
export const GROUP = 'Memory (kept on this machine only)'

/** One-line summary entry shown in `atagent help`. */
export const SUMMARY = {
  usage: 'atagent memory add|search|list ...',
  text: 'what the agent keeps about the person and its work; never leaves this machine',
}

/** Command-specific CLI flag definitions for `node:util` `parseArgs`. */
export const OPTIONS = {
  kind: { type: 'string' },
  about: { type: 'string' },
  tag: { type: 'string', multiple: true },
  for: { type: 'string' },
}

/** Positional argument limits per subcommand. */
export const MAX_ARGS = { add: 1, list: 0, get: 1, update: 2, forget: 1, export: 0, import: 1 }

/** Error code descriptions registered in `atagent help errors`. */
export const ERRORS = {
  LooksSecret: 'the text to remember looks like a password, code, key, token, card, bank or id number. Nothing was kept, with or without --confirm. Tell the person a password manager is the place for it.',
  MemoryNotFound: 'no memory item has that id: atagent memory list.',
  MemoryTooLong: 'the text to remember is too long. Keep the gist.',
  NotMemoryFile: '"memory import" was given a file that is not a memory export.',
  ImportTooLarge: '"memory import" takes up to 10000 items at a time.',
}
