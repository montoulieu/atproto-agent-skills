// Small syntax checks shared by the other modules.

const NSID = /^[a-zA-Z]([a-zA-Z0-9-]{0,62})?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,62})?)+\.[a-zA-Z]([a-zA-Z0-9]{0,62})?$/
const DID = /^did:[a-z]+:[a-zA-Z0-9._:%-]*[a-zA-Z0-9._-]$/
const HANDLE = /^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/

/** Return true if `value` is a syntactically valid AT Protocol NSID. */
export function isNsid(value) {
  return typeof value === 'string' && value.length <= 317 && NSID.test(value)
}

/** Return true if `value` is a syntactically valid DID. */
export function isDid(value) {
  return typeof value === 'string' && value.length <= 2048 && DID.test(value)
}

// A record key, and a Space key: no slash, space or query characters.
const RECORD_KEY = /^[A-Za-z0-9._:~-]{1,512}$/
const TID = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/

/** Return true if `value` is a syntactically valid record or Space key. */
export function isRecordKey(value) {
  return typeof value === 'string' && RECORD_KEY.test(value) && value !== '.' && value !== '..'
}

/** Return true if `value` is a 13-character base32-sortable TID. */
export function isTid(value) {
  return typeof value === 'string' && TID.test(value)
}

/** Return true if `value` is a syntactically valid AT Protocol handle. */
export function isHandle(value) {
  return typeof value === 'string' && value.length <= 253 && HANDLE.test(value)
}
