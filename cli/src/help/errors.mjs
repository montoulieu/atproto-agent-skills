// Help topic page (`atagent help errors`) documenting built-in error codes.

/**
 * Text of the `errors` help topic.
 *
 * @type {string}
 */
export const ERRORS_TOPIC = `atagent help errors

Every failure is one JSON line on stderr, and the exit code is 1:
  { "error": CODE, "message": what happened, "hint": what to do next }
A wrong command line prints plain text instead and exits 2.

Read the hint first. It usually holds the exact command to run or the
question to put to the person. Three rules cover most codes:
  - "could not find out" is not "no". Try again; never report it as absent.
  - "may or may not have happened" means look before retrying.
  - a refusal that needs the person (a permission, a yes) is theirs to give.
    Do not look for another route to the same result.

Nothing was sent: fix what you gave and run it again
  InvalidIdentifier      neither a handle (alice.example.com) nor a DID.
  InvalidUri             not a record or Space address. A public record is
                         at://<did>/<collection>/<key>; the Space forms are
                         in "atagent help space".
  InvalidNsid            not a record type name such as app.example.thing.
  InvalidCollection      the same, in "atagent db sync".
  InvalidJson            the record given is not JSON.
  FileNotFound           no file at that path. Give a path that exists, or
                         "-" to read the record from standard input.
  FileTooLarge           a file to upload or save is over 100 MB.
  FileExists             there is already a file at the path given to
                         "blob get --out", "schema new" or "memory export".
                         Nothing was written. Give a path that is free.
                         (A folder for "atagent export": OutNotEmpty.)
  InvalidRecord          the record does not fit its schema, or a mention,
                         link or tag in its text sits on the wrong words.
                         The message names the field. Fix the record.
  InvalidQuery           "atagent find" takes 2 to 256 characters.
  InvalidAppName         "atagent db": names are lowercase letters, digits,
                         "-" and "_". "atagent app": give a record type, a
                         namespace or a domain.
  Usage                  an option has a value this tool does not know.
  UnsupportedDid         only did:plc and did:web accounts are supported.
  PublicNotAcknowledged  a public write without --public. Tell the person it
                         is public and get their yes, or use --space.
  PublicOrSpace          --public and --space were both given. Pick one.
                         (Both only for a Space that anyone may read.)
  UseGuardedWrite        "atagent call" does not write, import or clear
                         records. Use create, put or delete, which check,
                         read back and log.
  UseSchemaPublish       create and put do not write a schema
                         (com.atproto.lexicon.schema). Use "atagent schema
                         publish <file> --as <who> --confirm": it checks
                         DNS and refuses a change that breaks the schema.
  InvalidRecordKey       the record key is not a valid key, or not the kind
                         the schema asks for. The hint says which to use.
  InvalidScope           --scope has a permission the protocol does not
                         define, or a malformed one. See "atagent help scope".
  BroadScope             --scope asks for wide access (transition:generic,
                         repo:*, every method or service). Ask for the narrow
                         permission; --broad only if the person wants this.
  UseSpaceCommand        "atagent call" does not make, change or delete a
                         Space or its members. Use "atagent space".
  SecretRefused          the method answers with a credential. This tool
                         never prints one: see "atagent help call".
  AccountLevel           the method changes the account itself (handle,
                         email, password, keys, deactivating, deleting).
                         The person does that themselves.
  NotYourRepo            the record belongs to another account. Each account
                         changes only its own records, in a Space too.
  RecordExists           a different record is already at that address. Use
                         "atagent put" to change it.
  TimestampOff           a new record's createdAt is more than ten minutes
                         from the clock. The hint has the time to use. Pass
                         --as-dated only for a record really made then.
  ReadOnlyQuery          "atagent db query" cannot change data. The app's
                         own tables change with "atagent db exec".
  OneStatement           a db query had more than one statement. Only the
                         first would run. Run each on its own.
  SqlError               SQLite refused the statement; the message is its.
  NoSuchApp              no database by that name: "atagent db create".
  NoSuchLogEntry         no such write in the log: "atagent log".
  CannotUndo             raw calls and changes to a Space are not undone
                         automatically. The hint has the reversing command
                         when there is one.
  UndoExpired            the old value that undo would put back is gone:
                         the log keeps it for 14 days, or "atagent log
                         forget" dropped it. Nothing was sent. Look at the
                         record now; the hint says how to write it back if
                         the person has a copy.
  NodeTooOld             atagent needs Node 24 or newer. Install it and run
                         the command again. From "atagent db" it means this
                         Node cannot keep a query inside one database file,
                         so app databases are off; everything else works.
  CollectionTooLarge     too many records to mirror. Use the app's own
                         search ("atagent app"), or raise --max.

Needs the person
  ScopeMissing           the sign-in does not cover this. The hint has the
                         "atagent login" to ask them for. Do not switch to
                         a record type the sign-in happens to cover.
  KeyNeeded              the sign-in can make one named Space only. Pass
                         the --key from the hint.
  SpaceIsOpen            the Space is open for anyone to read, so a record
                         there is not private. Tell the person; with their
                         yes, add --public to the same command.
  SpaceVisibilityUnknown the tool cannot see who may read the Space. Follow
                         the hint to find out, or tell the person it may be
                         readable by anyone; with their yes, add --public.
  WriteBudget            this account made 100 changes through atagent in
                         ten minutes. Every change counts: writes, undo,
                         uploads, raw calls and changes to a Space. Stop
                         and tell the person what was written. --bulk only
                         if they want the rest done.
  ConfirmNeeded          the step deletes, takes access away, withdraws a
                         published schema, or cannot be checked or undone.
                         Make sure the person wants it, then pass --confirm.
  NotSignedIn            nobody is signed in, or not as that account. See
                         "atagent status", then "atagent login".
  AccountAmbiguous       more than one account is signed in. Use the one
                         the person named (--as). If they named none, the
                         choice is theirs: ask, and write nothing until
                         they say. Reading with either is fine.
  SignInDenied           the person, or their server, said no. Ask before
                         trying again.
  SignInTimedOut         nobody approved in time. Run login again when the
                         person is ready.
  SignInExpired          the sign-in stopped working (they last about two
                         weeks). The hint has the login to repeat.
  WrongAccount           the browser approved a different account than the
                         one asked for. Nothing was kept. Ask which is meant.
  KeychainUnavailable    the OS keychain was locked, did not answer in time,
                         or its key did not open the stored sign-ins. The
                         sign-in has not expired: ask the person to unlock
                         the keychain, then run the command again.
  CallbackPortBusy       login cannot listen on ATAGENT_CALLBACK_PORT: the
                         port is in use. Free it, or pick another port and
                         forward that one.

About a Space
  SpaceNotFound          no Space at that address. "atagent space ls".
  SpaceUnreachable       it does not exist, or this account may not read
                         it. A server gives the same answer for both. Check
                         the address with whoever shared it.
  SpaceDeleted           its owner deleted it.
  SpaceExists            a Space with that key is already there. Look at it
                         ("atagent space show") before using or renaming.
  NotSpaceOwner          only a Space's owner changes its members, its
                         kind, or deletes it. Ask the owner.
  AlreadyOwner           the owner is always in their own Space.
  NotAMember             that account is not on the member list.
  NotShared              a personal Space has no member list. Give it one:
                         "atagent space policy <space> --members".
  NotAWriter             the Space does not count any record of that
                         account, so nothing of theirs was fetched.
  ListTooLong            a list did not end after 200 pages. Nothing is
                         shown, because a cut-off list would look whole.
  SpaceDataUnverified    what a server returned for a member did not check
                         out against that member's key. Do not use it.

Not there (an answer: check the name)
  HandleNotFound         the handle does not lead to an account.
  DidNotFound            no such DID.
  RecordNotFound         no record at that address.
  AppNotFound            nothing is published under that name. Search with
                         "atagent find".
  LexiconNotFound        no published schema for that record type.
  LexiconUnresolved      a write could not be checked because its schema was
                         not found. Check the name; pass --schema FILE for a
                         real but unpublished schema; --no-validate only if
                         the person accepts an unchecked write.
  NoPds                  the account's DID document names no server.
  NoServer               the same, for the account you named.

Could not find out (not an answer: try again later)
  DidUnavailable         the DID directory did not answer.
  LexiconLookupFailed    a schema lookup failed: DNS or a server did not
                         answer. Not proof the schema is missing.
  SpaceVisibilityUnknown nobody can tell from here who may read a Space. The
                         hint says what would show it.
  ServerUnreachable      a server did not answer or could not be reached.
                         In a Space listing, that member's records are
                         missing from this reading, not gone.

Do not trust it
  AddressRefused         an account or server named an address that is not
                         public https (plain http, a private or local
                         address). Nothing was sent. Treat the account that
                         named it with suspicion.
  RedirectRefused        a server answered with a redirect, which atagent
                         does not follow. Only a file fetched by its CID
                         ("blob get", "export") is followed one step, to a
                         public https address, and checked against the CID.
  HandleUnverified       the handle points at an account that does not claim
                         it. Nothing was changed. Use the DID the person
                         confirms.
  HandleAmbiguous        the handle's DNS names more than one account.
  DidMismatch            a DID document came back under a different id.
  LexiconMismatch        a schema came back under a different name.
  BlobMismatch           a file came back that is not the one its CID names.
                         Nothing was saved. Do not use it.
  RecordUnverified       a signed repository proof for a public record failed
                         signature or MST verification. Do not trust it.

A write that was sent
  WriteNotApplied        the connection failed before the write. Nothing
                         changed; safe to run again.
  OutcomeUnknown         the connection failed and the result could not be
                         read back. Look ("atagent get") before retrying.
  ChangedSince           the record is not what this tool last saw. Read
                         it again before changing or undoing.
  WriteRefused           the server said no. The message is the server's;
                         it is a decision, not a fault to retry.

Any other code was not made by this tool
A code from a server is passed on as the server gave it. The common ones
get a hint: RateLimitExceeded (wait as long as it says; do not loop),
InvalidToken or ExpiredToken (sign in again), RepoTakendown, RepoSuspended
or RepoDeactivated (the account is not active: stop, and do not use copies
of its records). Otherwise Http<status> when the server sent no name.
A code such as EACCES is the operating system's. A code such as
TypeError is a fault in this tool: stop, and report it with the command
that caused it.`
