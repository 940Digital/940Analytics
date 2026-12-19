/**
 * Input checks for the client-facing note taker. Pure functions, so they can
 * be unit tested without a request or a database.
 *
 * Row level security still decides who may write what. These exist so that a
 * malformed or hostile value is turned away with a clear message before it
 * reaches a query, a revalidatePath call, or another reader's screen.
 */

export const LIMITS = {
  body: 2000,
  originalText: 4000,
  suggestedText: 4000,
  anchorLabel: 200,
} as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/** "page" for a note about the whole page, otherwise an element number. */
export function isValidAnchor(value: unknown): value is string {
  return typeof value === "string" && (value === "page" || /^\d{1,6}$/.test(value));
}

export type FieldResult = { ok: true; value: string } | { ok: false; error: string };

/**
 * A form field as a string. A missing field is an empty string; a File (or
 * anything else that is not text) is refused rather than stringified.
 */
export function readStringField(formData: FormData, key: string): FieldResult {
  const raw = formData.get(key);
  if (raw === null) return { ok: true, value: "" };
  if (typeof raw !== "string") return { ok: false, error: "That form field was not plain text." };
  return { ok: true, value: raw };
}

/* C0 controls except \t (09) and \n (0A), DEL, and the C1 block. \r is dropped
   so Windows line endings become plain \n. */
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;
/* Bidirectional overrides and isolates, plus the LRM/RLM marks. These can make
   a note read differently on screen from what was stored. */
const BIDI_RE = /[\u202A-\u202E\u2066-\u2069\u200E\u200F]/g;

/** Strip invisible and control characters without touching the words. */
export function stripUnsafeChars(input: string): string {
  return input.replace(/\r\n?/g, "\n").replace(CONTROL_RE, "").replace(BIDI_RE, "");
}

export type TextResult = { ok: true; value: string } | { ok: false; error: string };

/**
 * Cleans a note-like value and enforces its length. Over-long text is refused
 * rather than cut short, so nobody's note is silently truncated.
 */
export function sanitizePlainText(input: string, maxLen: number): TextResult {
  const value = stripUnsafeChars(input).trim();
  if (value.length > maxLen) {
    return {
      ok: false,
      error: `That is too long. Keep it under ${maxLen.toLocaleString("en-US")} characters.`,
    };
  }
  return { ok: true, value };
}

/** Like sanitizePlainText, but caps instead of refusing. For generated labels only. */
export function capPlainText(input: string, maxLen: number): string {
  return stripUnsafeChars(input).trim().slice(0, maxLen);
}

export const UNSAFE_PAYLOAD_MESSAGE = "HTML tags, scripts, and unsafe links are not allowed in notes.";

const UNSAFE_PATTERNS: RegExp[] = [
  /<\s*\/?\s*script\b/i,
  /<\s*\/?\s*iframe\b/i,
  /<\s*\/?\s*object\b/i,
  /<\s*\/?\s*embed\b/i,
  /<\s*\/?\s*(?:frame|frameset|applet|base|meta|link|style|form)\b/i,
  /<\s*svg\b[^>]*(?:\bon[a-z]+\s*=|<\s*script|xlink:href|href\s*=)/i,
  /<\s*svg\b[\s\S]*?(?:\bon[a-z]+\s*=|<\s*script)/i,
  /<[a-z][^>]*\bon[a-z]+\s*=/i,
  /\bjavascript\s*:/i,
  /\bvbscript\s*:/i,
  /\bdata\s*:\s*text\/html/i,
  /\bdata\s*:\s*[^,]*;\s*base64\s*,/i,
  /\bsrcdoc\s*=/i,
];

/**
 * Whether a value carries active content. Notes are plain text and React
 * escapes them on the way out, so this is a second wall: it keeps HTML and
 * script out of the database, where a future export or email could trip on it.
 *
 * Control characters, whitespace and HTML entity spellings are collapsed
 * before matching, so "java\tscript:" or "jav&#x61;script:" do not slip past.
 */
export function containsUnsafePayload(input: string): boolean {
  if (!input) return false;
  const collapsed = decodeEntities(input)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, "");
  /* "java script:" with plain spaces is caught by a second, space-free pass
     over the scheme patterns only, so ordinary prose with spaces is not. */
  const noSpace = collapsed.replace(/\s+/g, "");
  if (UNSAFE_PATTERNS.some((re) => re.test(collapsed))) return true;
  return /javascript:|vbscript:|data:text\/html/i.test(noSpace);
}

function decodeEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]{1,6});?/gi, (_, hex: string) => safeChar(parseInt(hex, 16)))
    .replace(/&#(\d{1,7});?/g, (_, dec: string) => safeChar(parseInt(dec, 10)))
    .replace(/&colon;/gi, ":")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&tab;/gi, "\t")
    .replace(/&newline;/gi, "\n");
}

function safeChar(code: number): string {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return "";
  try {
    return String.fromCodePoint(code);
  } catch {
    return "";
  }
}

/**
 * Reads, cleans, length-checks and screens one text field. The usual path for
 * anything a reader typed.
 */
export function readNoteField(formData: FormData, key: string, maxLen: number): TextResult {
  const field = readStringField(formData, key);
  if (!field.ok) return field;
  const clean = sanitizePlainText(field.value, maxLen);
  if (!clean.ok) return clean;
  if (containsUnsafePayload(clean.value)) return { ok: false, error: UNSAFE_PAYLOAD_MESSAGE };
  return clean;
}
