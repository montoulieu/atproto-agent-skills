// Help pages for OAuth scope construction and account sign-in/session commands.

/**
 * Help pages for authentication and permission commands (`scope`, `login`,
 * `status`, `logout`).
 *
 * @type {Record<string, string>}
 */
export const AUTH_COMMANDS = {
  scope: `atagent scope [--create NSID] [--update NSID] [--delete NSID] [--write NSID]
              [--rpc METHOD ... --aud DID#ID] [--blob TYPE ...]
atagent scope --space <space|type> [--read | --read-own] [--write NSID ...]
              [--manage create|update|delete ...] [--authority DID|*]
              [--key KEY]
atagent scope --scope "<permission string>" [--broad]

Print the smallest permission string for a job, without signing in. Repeat the
flags for more collections. --write is create, update and delete together.

Ask for create alone when the job is only saving new records. Undoing a create
needs delete; changing a record needs update.

With --space the permission is for private data in a Space, and the write
flags are about records there (atagent help space):
  --space <address>   one Space: at:space/<owner DID>/<type>/<key>
  --space <type>      the account's own Spaces of that type. Narrow it with
                      --key KEY. --authority DID means the Spaces that
                      account owns instead; --authority "*" means anyone's.
  --read              read every member's records
  --read-own          read only this account's own records. Every write
                      flag includes this.
  --manage OP         for the account's own Spaces. create: make them.
                      update: change policy and members. delete: delete.

Ask for one Space when the job is one Space. Reading is all or nothing for a
Space: no permission reads only some of its collections.

Calling an app's own API as the person (a timeline, a search that needs a
sign-in, a private setting):
  --rpc METHOD        one method, such as app.example.feed.getThings. Repeat
                      for more.
  --aud DID#ID        the one service those methods may be sent to.
                      "atagent whois <did>" shows the services a DID names.
  The call itself is then: atagent call query METHOD --proxy DID#ID
  --blob TYPE         upload files of that kind: image/*, image/png, video/mp4

--scope takes a whole permission string instead of the flags ("atproto" is
added first if omitted). It is checked before anyone is asked to approve it:
  InvalidScope   not a permission the protocol defines, or malformed.
  AccountLevel   "account:" and "identity:" reach the account itself (email,
                 handle, keys). This tool never asks for them.
  BroadScope     wide access: transition:generic, every collection (repo:*),
                 every method or every service, every type of Space. Ask for
                 the narrow one. --broad only when the person has said they
                 want that much.`,

  login: `atagent login <handle|did> [--create NSID] [--update NSID] [--delete NSID]
              [--write NSID] [--rpc METHOD --aud DID#ID] [--blob TYPE]
              [--scope "..." [--broad]] [--name NAME] [--only] [--no-open]
              [--timeout SECONDS]
atagent login <handle|did> --space <space|type> [--read | --read-own]
              [--write NSID ...] [--manage create|update|delete ...]
              [--authority DID] [--key KEY]

Sign in as a person's account. The person approves in their browser, on their
own server's page; no password or token passes through you. The command prints
the approval address on stderr, opens it in the browser on this machine, and
WAITS until the person approves or refuses (5 minutes unless --timeout).

So: run it in the background, tell the person what they are approving and that
a browser tab has opened, and wait for it to finish. Never sign in for them,
and never read or ask for a password.

The person approves in a browser on the same computer the tool runs on. At
the end the approval page sends the browser back to http://127.0.0.1:<port>,
which only this computer can open, so the address does not work from a phone
or another computer.

Over SSH or in a container: set ATAGENT_CALLBACK_PORT to a free port from
1024 to 65535 (8765, say) where the tool runs, and pass --no-open. The person
forwards that port from their own computer first:
  ssh -L 8765:127.0.0.1:8765 <host>
then opens the printed address in their own browser. The listener stays on
127.0.0.1. A port already in use fails with CallbackPortBusy.

  --create/--update/--delete/--write NSID   what to ask for, per collection
  --space ...      ask for private data in a Space instead; the flags above
                   then apply to records in it (see atagent help scope).
                   The approval page shows the Space type's title and the
                   owner's handle, not the Space's key, so tell the person
                   which Space it is for.
  --authority DID  with --space <type>: Spaces this account owns, or "*"
                   for any owner. A Space address already names its owner.
  --key KEY        with --space <type>: only the one Space with this key,
                   such as groceries. With --manage create, the person can
                   then make it: atagent space create <type> --key KEY
  --rpc METHOD --aud DID#ID   call one method of an app's own API as the
                   person (see atagent help scope and atagent help call)
  --blob TYPE      upload files of that kind (image/*, video/mp4)
  --scope "..."    a full permission string instead. It is checked first
                   (atagent help scope): a wide one needs --broad, and only
                   when the person asked for that much.
  --name NAME      a short label for this account, for --as: letters,
                   digits, "-" and "_". It cannot look like a handle or a
                   DID, and --as takes a DID or handle at its word first.
  --only           ask for exactly this and drop what was granted before.
                   Without it, permissions this account already granted are
                   asked for again, so nothing is lost.
  --no-open        do not open a browser; only print the address
                   (also when ATAGENT_NO_BROWSER is set)

Prints the account and the scope that was granted. A sign-in lasts about
two weeks, then the person has to approve again (SignInExpired).

Errors: SignInDenied (the person refused; do not retry without asking them),
SignInTimedOut, WrongAccount, CallbackPortBusy.`,

  status: `atagent status

Who is signed in. For each account: name, handle, did, scope (what it may do),
usable, and when the current token expires (it renews by itself). usable:false
means the person must approve again; the hint has the command.

A server may write the granted permission differently from what was asked,
or grant less. Then "requestedScope" and a "scopeNote" are printed too (after
"atagent login" as well): go by "scope", which is what was granted.`,

  logout: `atagent logout [--as WHO]

Revoke a sign-in on the server and forget it here. The write log is kept.`,
}
