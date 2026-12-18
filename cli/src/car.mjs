// Public facade for reading and writing repository archives (CAR v1), checking
// content ids (CIDs), and encoding/decoding DAG-CBOR without another library.
//
// A CAR is a header (the root CIDs) followed by blocks, each a CID and its
// bytes. A public repository is a signed commit (the root), the nodes of a
// search tree (MST) whose entries point at records, and the records. Every
// block's CID is the hash of its bytes, so each block can be checked on its
// own. Nothing here checks the commit's signature.
//
// Implementation is organized under `./car/`:
//   - `cid.mjs`   `CarError`, varint, base32, CIDv1 parsing, hashing, and checks
//   - `cbor.mjs`  DAG-CBOR decode/encode and ATProto JSON projection
//   - `repo.mjs`  CAR v1 archive reading/writing and repository MST summary

/** CAR/CID error type, multicodec constants, CIDv1 conversion/parsing, and SHA-256 checks. */
export { CarError, CODECS, cidString, cidBytes, parseCid, sha256, matchesCid, cidOfCbor } from './car/cid.mjs'

/** DAG-CBOR decoding, canonical encoding, and ATProto `{ $bytes }` JSON conversion. */
export { decodeCbor, encodeCbor, cborToJson } from './car/cbor.mjs'

/** CAR v1 archive reader/writer and ATProto repository export summary. */
export { readCar, makeCar, summarizeRepo } from './car/repo.mjs'
