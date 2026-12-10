/** Only ever follow a path on this site. Browsers read "\\" as "/", so
 *  "/\\example.com" would leave the site just like "//example.com". */
export function safeNext(raw: unknown): string | null {
  const next = String(raw || "");
  if (!/^\/(?![\/\\])/.test(next) || /[\\\u0000-\u001f]/.test(next)) return null;
  return next;
}
