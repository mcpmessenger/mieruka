/**
 * httpbin.js — shared helpers for scenarios that submit https://httpbin.org/forms/post.
 */

/**
 * True only when `text` is httpbin's echo of a submitted form.
 *
 * httpbin answers the POST with JSON containing a "form" object, e.g.
 *   { "args": {}, ..., "form": { "custname": "Mieruka", ... } }
 * Each stack renders that differently: CDP reads raw page text, Glazyr quotes
 * it inside a text node, and Playwright's YAML snapshot escapes the quotes
 * (\"custname\":). The JSON key with a colon never appears on the unsubmitted
 * form page, unlike the bare word "custname" (it is a field name there) or
 * "/post" (it is part of the form page's own URL, /forms/post).
 *
 * @param {string} text
 * @returns {'ok'|'unknown'}
 */
export function detectSubmitSuccess(text) {
  return /\\?"custname\\?"\s*:/.test(String(text)) ? 'ok' : 'unknown';
}
