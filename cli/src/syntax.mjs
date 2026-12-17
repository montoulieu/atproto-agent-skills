// Small syntax checks shared by the other modules.

const NSID = /^[a-zA-Z]([a-zA-Z0-9-]{0,62})?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,62})?)+\.[a-zA-Z]([a-zA-Z0-9]{0,62})?$/
const DID = /^did:[a-z]+:[a-zA-Z0-9._:%-]*[a-zA-Z0-9._-]$/
const HANDLE = /^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/

export function isNsid(value) {
  return typeof value === 'string' && value.length <= 317 && NSID.test(value)
}

export function isDid(value) {
  return typeof value === 'string' && value.length <= 2048 && DID.test(value)
}

// A record key, and a Space key: no slash, space or query characters.
const RECORD_KEY = /^[A-Za-z0-9._:~-]{1,512}$/
const TID = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/

export function isRecordKey(value) {
  return typeof value === 'string' && RECORD_KEY.test(value) && value !== '.' && value !== '..'
}

export function isTid(value) {
  return typeof value === 'string' && TID.test(value)
}

export function isHandle(value) {
  return typeof value === 'string' && value.length <= 253 && HANDLE.test(value)
}
