// Help pages for record write, audit log, and undo commands.

const WRITE_ERRORS = `Errors
  PublicNotAcknowledged  the write is public and --public is missing. Nothing
                         was sent. (For a private record: --space.)
  ScopeMissing           the sign-in does not cover this. Nothing was sent. The
                         hint has the "atagent login" to ask the person for.
                         Do not route around it with another record type.
  InvalidRecord          the record does not fit its schema, or a mention, link
                         or tag in its text is on the wrong words (positions
                         are counted in UTF-8 bytes). Fix the record.
  LexiconUnresolved      the schema could not be found, so the record could not
                         be checked. Pass --schema FILE, or --no-validate only
                         if the person accepts an unchecked write.
  LexiconLookupFailed    the schema lookup failed (DNS or a server did not
                         answer). Nothing was sent. Try again; a schema file
                         does not stand in for one that could not be reached.
  WriteNotApplied        the connection dropped before the write. Safe to retry.
  OutcomeUnknown         the connection dropped and the result could not be
                         confirmed. Read it (atagent get) before retrying.
  ChangedSince           the record changed since last seen. Read it again.
  InvalidRecordKey       the record key is not a valid key, or not the kind
                         its schema asks for. Nothing was sent.
  WriteBudget            100 changes in ten minutes. Stop and tell the
                         person; --bulk only if they want the rest done.`

/**
 * Help pages for write and write-history commands (`create`, `put`, `delete`,
 * `log`, `undo`).
 *
 * @type {Record<string, string>}
 */
export const WRITE_COMMANDS = {
  create: `atagent create <collection> <file|-> --public | --space <space>
                 [--rkey KEY] [--as WHO] [--schema FILE ...] [--no-validate]
                 [--as-dated] [--dry-run] [--bulk]

Create a record on the signed-in account. The record is JSON in a file, or "-"
for standard input; $type is added for you. Nothing else is: a timestamp such
as createdAt is yours to set, to the time of the write. Read the clock, never
guess it: date -u +%Y-%m-%dT%H:%M:%SZ. A createdAt more than ten minutes from
the clock is refused, and the error gives the time to use. The write is
checked against the collection's schema, sent, read back, and logged.

  --public        for a public record. It means the person knows this record
                  is public (anyone can read it, and copies can outlive a
                  delete) and wants it. If they asked for exactly this write,
                  that is their yes; say in your report that it is public.
                  Also needed with --space when the Space is open to anyone
                  (SpaceIsOpen); the result then has "whoCanRead".
  --space SPACE   for a private record: put it in this Space, where only the
                  owner and members can read it (atagent help space). One of
                  --public and --space is required, never both.
  --rkey KEY      choose the record key. Some types fix it (for example
                  "self", or another account's DID).
  --dry-run       check everything and print the request without sending it.
                  Needs a sign-in; to check a record with nobody signed in,
                  use "atagent validate".
  --schema FILE   use a schema from a file (repeat for each one)
  --no-validate   skip the schema check. Only if the person accepts that.
  --as-dated      keep a createdAt that is far from the clock. For a record
                  that really was made then, such as an import. Not for a
                  time you guessed.
  --as WHO        which signed-in account, when there is more than one: the
                  one the person named. If they named none, ask them.
  --bulk          go on past 100 changes in ten minutes (WriteBudget). Only
                  when the person wants that many.

Prints { uri, cid, as, verified, validated, logId }.
  verified        the record was read back and matches
  logId           pass to "atagent undo" to reverse this write
  alreadyPresent  a record with this key and content was already there;
                  nothing was written
  undeclaredFields  fields in the record that its schema does not define.
                  A schema lets them through, so nothing checked them and
                  an app that goes by the schema ignores them. Usually a
                  misspelt name: compare with "atagent lex". If the person
                  asked for that field, tell them the schema has none.
  unpublishedSchemas  types checked against a local --schema file because
                  no published schema was found. Other apps cannot check
                  such a record.
With --space the result also has "space", and in a Space someone else owns:
  seenByOthers    true: the Space counts this account as a writer.
                  false: the record is saved on this account's own server,
                  but no other member will see it until the owner adds the
                  account with write access. Tell the person.
                  "unchecked": the sign-in cannot read the whole Space, so
                  this could not be checked. Say so in your report.

Do not invent values for required fields you do not have (an id from an app's
catalogue, for example). Ask the person or leave the write undone.

A schema (com.atproto.lexicon.schema) is never written here, whatever the
flags (UseSchemaPublish): use "atagent schema publish", which checks DNS
and refuses a breaking change.

${WRITE_ERRORS}
  RecordExists           a different record already has this key
  TimestampOff           createdAt is far from the clock. Nothing was sent.
                         Use the time in the hint, or --as-dated for a
                         record that really was made then.
  PublicOrSpace          both --public and --space were given. Pick one,
                         unless the Space is open to anyone.
  SpaceIsOpen            anyone can read that Space. Tell the person; with
                         their yes, add --public to the same command.
  SpaceVisibilityUnknown this tool cannot see who may read that Space, so
                         it is not known to be private. The hint says how
                         to find out; or, with the person's yes, --public.
  SpaceUnreachable       the Space does not exist, or this account may not
                         read it. Nothing was sent. Check the address.
  SpaceNotFound          this account has no such Space. Nothing was sent.`,

  put: `atagent put <address> <file|-> [--public] [--as WHO] [--schema FILE ...]
            [--no-validate] [--dry-run] [--if-cid CID] [--bulk]

Replace an existing record with the JSON given. The whole record is replaced,
so start from "atagent get" and change what needs changing. Needs "update"
permission. The previous value is kept in the log for 14 days, so "atagent
undo" restores it.

A public record (at://...) needs --public. A record in a Space
(at:space/...) takes no flag: the address says where it is. In a Space each
member can change only their own records.

  --if-cid CID   change it only if it is still at this version (the "cid"
                 from the "atagent get" the change is based on). Otherwise
                 ChangedSince, and nothing is sent. A public record is also
                 checked by its server at the moment of the write; a record
                 in a Space is checked just before, which is all a Space
                 allows.

A schema (com.atproto.lexicon.schema) is changed only with "atagent schema
publish" (UseSchemaPublish).

${WRITE_ERRORS}
  RecordNotFound         there is no record at that address
  NotYourRepo            the record belongs to another account`,

  delete: `atagent delete <address> [--public] [--as WHO] [--dry-run]
               [--if-cid CID] [--bulk] [--confirm]

Delete a record. Needs "delete" permission. The deleted value is kept in the
log for 14 days, so "atagent undo" can put it back. Deleting does not recall
copies other services already made.

A public record (at://...) needs --public. A record in a Space
(at:space/...) takes no flag. In a Space each member can delete only their
own records, and members who already read one may have kept it.
One record a command. --if-cid CID deletes only if the record is still at
that version (see "atagent help put").

Deleting a published schema (com.atproto.lexicon.schema) also needs
--confirm (ConfirmNeeded): apps may rely on it. Get the person's yes first.

${WRITE_ERRORS}`,

  log: `atagent log [--since 7d|12h|DATE] [--as WHO] [--values]
atagent log forget <log-id> --confirm
atagent log forget --older-than 7d|12h --confirm

What this tool has written, oldest first. Each entry: id, at, op (create,
update, delete, space, blob or call), as (the account), uri, cid, and prev
(the version before, when there was one: its cid and value). A raw call is
kept with the fields that were sent. An entry with outcome "unknown" is an
attempt whose answer never came back: it may or may not have happened, so
look before repeating it. Use it to answer "what did you write on my
account?". It records only writes made with this tool on this machine.

Records in a Space are logged the same way, with their at:space/ address. A
change to a Space itself has op "space" and an action: create, add, remove,
policy or delete.

Private values. The log is kept on this machine, and anyone who can run
atagent here as this user can read it, with no sign-in. So the old value of
a record in a Space is shown as "(private: atagent log --values)"; its cid
stays.
  --values       show those values too. Only when the person wants to see
                 them, and do not repeat them where others can read.

How long. The old value is what "atagent undo" puts back, and it is kept
for 14 days. After that it is dropped from the file: prev keeps its cid,
value becomes null and "dropped" says "expired". The entry itself stays, so
the log still says what was written and when; only undo stops working
(UndoExpired). A create keeps no old value, so it can be undone later.

atagent log forget drops old values now, for one entry or for every write
older than a span. The entries stay, with "dropped": "forgotten". Those
writes can never be undone, so it needs --confirm: tell the person first.
Prints { dropped, ids }: how many values were dropped, and from which
entries. It covers every account in this machine's log.`,

  undo: `atagent undo <log-id> [--public] [--dry-run] [--bulk] [--confirm]

Reverse one logged write: a create is deleted, an update gets its old value
back, a delete is re-created. It refuses (ChangedSince) if the record was
changed after the logged write, so it never overwrites someone else's edit.
Undoing a write to a public record needs --public; a record in a Space does
not. An undo is a write too: it is logged, and it counts toward 100 changes
in ten minutes (WriteBudget; --bulk goes on past it).

With --dry-run it prints "wouldUndo" and the request, and changes nothing.

Undoing a write to a published schema (com.atproto.lexicon.schema) also
needs --confirm (ConfirmNeeded): it withdraws or changes a schema that apps
may rely on. Get the person's yes first.

It also refuses an entry marked outcome "unknown" (OutcomeUnknown: nobody
knows whether that write happened, so look at the record), and one that does
not say which version was written (CannotUndo).

Putting an old value back is not checked against the schema again, since
it passed when it was first written: the result says so in "validationNote".

Undoing a change or a delete puts the old value back, and the log keeps old
values for 14 days. After that, or once "atagent log forget" has dropped
it, the undo is refused (UndoExpired) and nothing is sent. Look at the
record as it is now and tell the person; if they have the old version, it
can be written back with "atagent put" or "atagent create".

Undoing a create needs "delete" permission; the others need "update" or
"create". A raw call (op "call") cannot be undone. Neither can a change to a
Space (op "space"), because it changes who can read what: the CannotUndo
hint names the command that reverses it.`,
}
