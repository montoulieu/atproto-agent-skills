// Top-level overview help text printed by `atagent help`.

/**
 * Formats the main `atagent help` overview page for the given CLI version.
 *
 * @param {string} version CLI version string.
 * @returns {string} General help text.
 */
export const GENERAL = (version) => `atagent ${version}: act on atproto from the command line.

Results are JSON on stdout. Errors are one JSON line on stderr:
{ "error": CODE, "message": ..., "hint": what to do next }.
Run "atagent help <command>" for details on any command.
Run "atagent help errors" for what each error code means.
Run "atagent help limits" for what this tool does not do, and who does.

Look things up (no sign-in needed)
  atagent whois <handle|did>             who this is: DID, handle, server
  atagent agent <handle|did>             is this an agent, and whose
  atagent describe <handle|did>          which record collections an account has
  atagent ls <handle|did> <collection>   list records
  atagent get <at-uri>                   read one record
  atagent lex <nsid>                     fetch a record type's schema (Lexicon)
  atagent validate <collection> <file|->     check a record against its schema

Existing apps (no sign-in needed)
  atagent find <words>                   is there already an app or a record
                                         type for this job?
  atagent app <type|namespace|domain>    what one app publishes: record types,
                                         queries, permission sets
  atagent uses <record type>             how many accounts hold such records

Sign in
  atagent scope --create NSID ...        smallest permission string for a job
  atagent login <handle|did> ...         sign in through the person's browser
  atagent status                         who is signed in, with what permissions
  atagent logout                         revoke and forget a sign-in

Write (each write is checked, read back and logged)
  atagent create <collection> <file|-> --public         a public record
  atagent create <collection> <file|-> --space <space>  a private record
  atagent put <address> <file|->         replace a record
  atagent delete <address>               delete a record
  atagent log                            what this tool has written
  atagent undo <log-id>                  reverse one logged write
  atagent blob upload <file>             send a file, to put in a record
  (put, delete and undo need --public when the record is public)

Private data (Spaces; all of this needs a sign-in)
  atagent space ls                       the Spaces this sign-in reaches
  atagent space show <space>             kind, who can read, members
  atagent space create <type>            make one: personal, or --members
  atagent space add|remove <space> <who>     change who is in it
                                         (add: read only unless --can-write)
  atagent ls <space> [collection]        the records in it
  atagent get <record address>           one record
  More: atagent help space

Local data
  atagent db ...                         a small SQLite database per app:
                                         mirror, query, own tables, cache

Anything else
  atagent call query|procedure <nsid> ...    a raw XRPC call; with --proxy, a
                                         signed-in call to an app's own API
  atagent blob get <who> <cid> --out F   save a file someone published
`
