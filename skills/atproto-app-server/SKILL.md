---
name: atproto-app-server
description: Use when implementing an atproto app backend, OAuth callbacks and session refresh, authenticated API routes, or server-side writes to a user's PDS.
---

# Serving requests for an atproto app

**REQUIRED BACKGROUND:** atproto-start.

Trace one action from the UI to durable storage before adding a route. Use
atproto-app-design for data placement and atproto-session to preview scopes.
The CLI's local login belongs to its operator. Never share that login across
web users or let a request choose arbitrary commands.

## Bind each request to an account

1. Use a maintained AT Protocol OAuth client for discovery, PAR, PKCE, DPoP
   and issuer checks. DID and PDS discovery and resolution must support both
   `did:plc` and `did:web` (never hardcode `did:plc` or a single PDS).
   Request the base `atproto` scope plus only the needed collection, RPC,
   blob or Space grants. Persist short-lived callback state server-side, bind
   it to the initiating browser and consume it once. Verify the resulting DID.
2. Give the browser an opaque, secure, HTTP-only session cookie. Check CSRF
   on mutations. Recover the actor, session and verified PDS from server
   state. A DID or server URL in a request body cannot choose the actor or
   destination. Check access to the target object separately.
3. Keep signing keys and OAuth grants out of responses and logs. Serialize
   refresh per session across workers, reload under the lock and save rotated
   credentials atomically. Require fresh approval after revocation.

## Example route for a rating

Accept a book reference, rating and operation ID. Verify the reference and
rating against the app's Lexicon. Fix the collection server-side and check
the exact action grant. Show the audience before submission. If a Space's
visibility is unknown, stop before sending anything.

Store the chosen record key with the actor and operation ID before creating.
Respect the schema's key type. On a lost response, read that key and compare
content before retrying. Reject reuse of the ID with different input. For a
public update, require the last CID and send it as the swap condition.
Return a conflict on a stale version. Space writes lack this atomic guard.

Return the URI, CID and verification status. Exercise the route with two
accounts and a lost response using atproto-app-testing.

See [AT Protocol OAuth](https://atproto.com/specs/oauth).
