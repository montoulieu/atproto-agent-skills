// Shared small command utilities: object filtering, Unicode grapheme counting,
// and positive integer `--limit` flag parsing.

import { UsageError } from './errors.mjs'

const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/**
 * Return a shallow copy of `object` with `undefined` and `null` entries omitted.
 *
 * @param {Record<string, unknown>} object
 * @returns {Record<string, unknown>}
 */
export const defined = (object) => Object.fromEntries(Object.entries(object).filter(([, v]) => v !== undefined && v !== null))

/**
 * Count Unicode grapheme clusters in `text`.
 *
 * @param {string} text
 * @returns {number}
 */
export const graphemes = (text) => [...GRAPHEME_SEGMENTER.segment(text)].length

/**
 * Parse and validate an optional `--limit` flag as a whole number from 1 to `max`.
 * Returns `fallback` (default `undefined`) when `value` is `undefined`.
 *
 * @param {string | number | undefined} value
 * @param {{ max?: number, fallback?: number, usage?: string }} [options]
 * @returns {number | undefined}
 */
export function parseLimit(value, { max = 100, fallback, usage } = {}) {
  if (value === undefined) return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1 || n > max) {
    const message = `--limit takes a whole number from 1 to ${max}.`
    throw new UsageError(usage ? `${message}\n${usage}` : message)
  }
  return n
}
