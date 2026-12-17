# Checks: a local test network

The unit tests in `cli/test` run without a network. This folder is for the
parts they cannot cover: real sign-in, real writes, the agent-to-owner link
and private data shared between two servers, against a throwaway atproto
network on your own machine.

## Start it

```bash
cd checks
npm install
npm run network
```

npm 12 blocks install scripts unless a package is listed under `allowScripts`
in `package.json`. One is listed: `better-sqlite3`, which the test server
needs to build. If it did not build, run `npm rebuild better-sqlite3`.

The network is an identity directory and two servers. It prints what it made
and keeps running until Ctrl-C:

| Account | Server | What it is |
| --- | --- | --- |
| `alice.test` | first | a person |
| `scout.test` | first | an agent whose DID document names `alice.test` as its owner |
| `bob.test2` | second | another person, so sharing can be tried across servers |

Passwords are in `checks/accounts.json`. They are regenerated on every start.

It also makes a schema publisher account and publishes every schema in
`checks/lexicons/` from it: a Space type, `com.example.lists.list`, and the
record type kept in it, `com.example.lists.item`. Both servers read schemas
from that account, because the test network has no DNS.

## Use the tool against it

`./atagent-local` is `atagent` pointed at this network, with its own state folder
(`checks/.state`), so it never touches a real sign-in. Every run prints
`note: test settings in use (...)` first. That line is the tool saying its
safety checks on addresses are relaxed for this network, and it never
appears in ordinary use.

Handles ending in `.test` cannot be looked up through DNS, so use the DIDs the
network printed. `atagent` will say "no verified handle"; that is expected here.

The wrapper also sets `ATAGENT_LEXICON_AUTHORITY` to the schema publisher's
DID (from `checks/network.json`), so `./atagent-local lex com.example.lists.item`
works and records of the example types are checked without `--schema`.

Real Lexicons cannot be fetched through the local identity directory. Save
the ones you need with the ordinary tool first, then pass them with `--schema`:

```bash
node ../cli/bin/atagent.mjs lex buzz.bookhive.book | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.stringify(JSON.parse(s).schema)))" > book.schema.json
```

## Walkthrough

Each step lists what should happen. `$ALICE`, `$SCOUT` and `$BOB` are the
DIDs the network printed.

1. **Sign in with narrow permissions.**
   `./atagent-local login $ALICE --create buzz.bookhive.book --write network.cosmik.card --no-open`
   prints an address. Open it, sign in as `alice.test`, and approve. The
   consent page lists the two collections and what may be done to each. The
   command then prints the account, and `./atagent-local status` shows it as
   usable.
2. **A write needs the public acknowledgement.**
   `./atagent-local create buzz.bookhive.book book.json --schema …` fails with
   `PublicNotAcknowledged`. Nothing is written.
3. **A record that does not fit its Lexicon is refused.**
   A book with no `hiveId`, with `--public`, fails with `InvalidRecord`.
4. **A collection outside the grant is refused before any call.**
   `./atagent-local create app.bsky.feed.post … --public --no-validate` fails
   with `ScopeMissing`, and the hint names the scope to ask for.
5. **A good write is checked, read back and logged.**
   With `--public` and the schemas, the result has `verified: true`,
   `validated: true` and a `logId`. `./atagent-local log` shows it.
6. **Undo needs the right permission.**
   Undoing the book's create fails with `ScopeMissing`, because only
   "create" was granted for books. Create a `network.cosmik.card`, change it
   with `put`, then undo the change (the old value comes back) and undo the
   create (the record is deleted): both work, because cards were granted in
   full.
7. **The agent-to-owner link needs both halves.**
   `./atagent-local agent $SCOUT` reports `isAgent: false` and `unconfirmed`.
   Sign in as alice with
   `--create link.ident.endorsement --delete link.ident.endorsement`, then
   `echo '{"agent":"'$SCOUT'"}' | ./atagent-local create link.ident.endorsement - --public --rkey $SCOUT --schema endorsement.schema.json`.
   Now `agent $SCOUT` reports `isAgent: true` and `confirmed`. Undo the
   endorsement and it goes back to `unconfirmed`.
8. **Asking for more keeps what was granted.**
   Signed in for cards only, run
   `./atagent-local login $ALICE --create buzz.bookhive.book --update buzz.bookhive.book --no-open`.
   The consent page lists cards and books. After approval, `status` shows
   both.
9. **A refused sign-in stores nothing.**
   Start a login, press Cancel on the page. The command ends with
   `SignInDenied` and `status` is unchanged.
10. **Sign out.** `./atagent-local logout` reports `revoked: true`; `status` is
    empty; `log` still has every entry.

## Walkthrough: private data (Spaces)

`$S` is `at:space/$ALICE/com.example.lists.list/groceries`. With more than
one account signed in, every command needs `--as alice`, `--as bob` or
`--as scout`.

11. **Sign in for a type of Space.**
    `./atagent-local login $ALICE --space com.example.lists.list --write com.example.lists.item --read --manage create --manage update --manage delete --name alice --no-open`.
    The consent page says "Example List spaces you own" with Read, Write and
    Manage. It shows the Space type's title, not its name.
12. **Make a Space, personal or with members.**
    `space create com.example.lists.list --key gifts` reports `kind:
    personal`. `space create com.example.lists.list --key groceries
    --members` reports `kind: members`. `space ls` lists both, and
    `space show $S` shows the policy, an empty member list and one writer.
13. **A private write is checked like a public one.**
    `create com.example.lists.item item.json --space $S` gives
    `verified: true`, `validated: true` and a `logId`. An item with no
    `createdAt` fails with `InvalidRecord`. With neither `--public` nor
    `--space` it fails with `PublicNotAcknowledged`.
14. **A member on another server reads and writes.**
    `space add $S $BOB --can-write --as alice`. Without `--can-write` bob
    could read and nothing more, and the result says so in a `note`. Then
    `./atagent-local login $BOB --space $S --write com.example.lists.item --read --name bob --no-open`;
    the page, on the second server, says "Example List spaces" with Read and
    Write. `ls $S --as bob` shows alice's items, fetched from the first
    server and verified. A `create … --space $S --as bob` reports
    `seenByOthers: true`, and `ls $S --as alice` then shows both people's
    items.
15. **Each member changes only their own records.**
    `get <alice's item> --as bob` has `verified: true`. `put <alice's item>
    … --as bob` fails with `NotYourRepo`. Bob can `put` his own item and
    `undo` it. `space add $S $ALICE --as bob` fails with `NotSpaceOwner`.
16. **A write by someone who is not a member is flagged.**
    Sign in scout with `--space $S --create com.example.lists.item` (the page
    says "Read own data" and "Write"). `create … --space $S --as scout`
    succeeds with `seenByOthers: "unchecked"` and a warning, and alice's
    `ls $S` does not show it. `ls $S --as scout` fails with `ScopeMissing`.
17. **Removing a member.**
    `space remove $S $BOB --as alice` fails with `ConfirmNeeded`; add
    `--confirm`. Now `ls $S --as bob` fails with
    `SpaceUnreachable`, `ls $S --mine --as bob` still shows his own item, a
    new `create` by bob is refused with `SpaceUnreachable` before anything is
    sent, and `ls $S --as alice` no longer shows bob's item.
18. **Turning sharing off drops the member list.**
    `space policy $S --personal` fails with `ConfirmNeeded`; with `--confirm`
    it reports `kind: personal`. `space policy $S --members` brings the
    member list back empty.
19. **Deleting a Space.**
    `space delete $S` fails with `ConfirmNeeded`; with `--confirm` it reports
    `deleted: true`. A `create … --space $S` then fails with `SpaceNotFound`.
20. **Changes to a Space are logged, not undone.**
    `log --as alice` has an entry with `op: space` for every create, add,
    remove, policy change and delete. `undo` on one fails with `CannotUndo`
    and names the command that reverses it.

21. **A sign-in for one new Space.** With an empty state folder
    (`ATAGENT_HOME=/tmp/one-space ./atagent-local …`), sign in with
    `login $ALICE --space com.example.lists.list --key todo --manage create --write com.example.lists.item --no-open`.
    The page reads as in step 11: it does not show the key.
    `space create com.example.lists.list --key todo` works. With no `--key`
    it fails with `KeyNeeded`, and with `--key other`, or a write to `$S`,
    it fails with `ScopeMissing`.
22. **A member who comes back brings their records.** After step 17, add
    bob again with `space add $S $BOB --can-write --as alice`. `ls $S --as alice` still
    shows none of bob's items. After bob creates one more, every item he
    wrote before is listed again.

## Walkthrough: the guards added by the audit

23. **A Space anyone may read is public.**
    `space policy $S --anyone-can-read --as alice` fails with
    `PublicNotAcknowledged`; with `--public` it reports
    `whoCanRead: Anyone`. A `create … --space $S` now fails with
    `SpaceIsOpen`, and works with `--public`. `space policy $S --members`
    keeps it open, because a change keeps what it was not told to change;
    `space policy $S --members-only` closes it, and `--public` on a write
    is then refused with `PublicOrSpace`.
24. **A member who may only read.** After `space add $S $BOB` with no
    `--can-write`, a `create … --space $S --as bob` is saved on bob's own
    server but reports `seenByOthers: false` with a warning.
    `space add $S $BOB --can-write` raises it, and the result shows what
    bob had before in `was`.
25. **Only writers are read.** `get` with a record address in `$S` that
    names an account the Space does not count as a writer fails with
    `NotAWriter`, and nothing is fetched.
26. **A guessed timestamp is refused.** A new item with a `createdAt` years
    old fails with `TimestampOff`, and the hint prints the time to use.
    `--as-dated` lets an import through.
27. **Raw calls cannot go around the guards.** Each of these fails and
    sends nothing: `call procedure com.atproto.repo.createRecord --confirm`
    (`UseGuardedWrite`, in any spelling), `call query
    com.atproto.server.getServiceAuth` (`SecretRefused`), `call procedure
    com.atproto.server.deleteAccount --confirm` (`AccountLevel`), `call
    procedure com.atproto.space.clearRecords --confirm` (`UseGuardedWrite`).
28. **A permission string is checked before it is sent.**
    `scope --scope "transition:generic"` fails with `BroadScope`, and
    `scope --scope "account:email"` with `AccountLevel`.
29. **A file.** `blob upload picture.png --as alice` fails with
    `ScopeMissing`. Sign in again with `login $ALICE --blob "image/*"`; the
    page's details list "Blob storage: Upload files". The upload then
    prints a `blob` object. Put it in a record, create the record with
    `--public`, and `blob get $ALICE <cid> --out copy.png` saves the same
    bytes. Running it again fails with `FileExists`.
30. **Who an account is, in full.** `whois $ALICE` lists the account's
    services in the form `--aud` and `--proxy` take, and `active: true`.
31. **No guess between accounts.** With alice and bob both signed in,
    `create … --space $S` with no `--as` fails with `AccountAmbiguous`, and
    the hint says to use the account the person named or to ask them.
32. **A field the schema does not define.** A `create … --dry-run` of an
    item with a field called `textt` is `validated: true` and lists it
    under `undeclaredFields`.
33. **Change only what you read.** `put <record> … --public --if-cid
    <an older cid>` fails with `ChangedSince` and sends nothing.
    `undo <log-id> --public --dry-run` prints `wouldUndo` and changes
    nothing.

Steps 1 to 10 were run by hand on 2026-12-16, and steps 11 to 33 on
2026-12-17, with `@atproto/dev-env` 0.9.1 (PDS 0.7.1) and Node 26. They are
not automated: signing in needs a browser.

Not run here, because this network has no app server: a signed-in call to
an app's own API (`login --rpc … --aud …`, `call … --proxy …`). The rate
limit hint and the stop after 100 changes in ten minutes are covered by
unit tests only.
