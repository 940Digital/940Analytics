import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import {
  buildFrameHtml,
  frameCsp,
  normalizeAssetPath,
  safeOriginFromRequest,
} from "@/lib/review/snapshot";
import {
  LIMITS,
  UNSAFE_PAYLOAD_MESSAGE,
  containsUnsafePayload,
  isUuid,
  isValidAnchor,
  readNoteField,
  readStringField,
  sanitizePlainText,
} from "@/lib/review/validation";
import {
  RATE_LIMIT_MESSAGE,
  WRITE_LIMIT,
  WRITE_WINDOW_MS,
  checkRateLimit,
  rateLimitSize,
  resetRateLimit,
} from "@/lib/review/rateLimit";

const TICKET = "a".repeat(64);
const ASSET_PATH = `/rv-asset/${TICKET}/`;
const ORIGIN = "https://940analytics.com";
const NONCE = "AbCdEfGhIjKlMnOpQrStUv==";

const SNAPSHOT = `<!doctype html><html><head><title>Site</title>
<script src="/js/tracker.js"></script>
<script>window.evil = 1;</script>
<script src="/js/x.js" /></head>
<body><h1>Hello</h1><img src=x onerror="alert(1)"><a href="/services">Services</a></body></html>`;

function scripts(html: string): string[] {
  return html.match(/<script\b[^>]*>/gi) ?? [];
}

/* ------------------------------------------------------------------------ */
describe("buildFrameHtml", () => {
  const notes = buildFrameHtml(SNAPSHOT, {
    assetPath: ASSET_PATH,
    mode: "notes",
    parentOrigin: ORIGIN,
    nonce: NONCE,
  });

  it("injects the validated parent origin and asset path", () => {
    expect(notes).toContain(`window.__rvParentOrigin=${JSON.stringify(ORIGIN)}`);
    expect(notes).toContain(`window.__rvAssetPath=${JSON.stringify(ASSET_PATH)}`);
    expect(notes).toContain(`window.__rvMode="notes"`);
    expect(notes).toContain(`<base href="${ORIGIN}${ASSET_PATH}">`);
  });

  it("escapes < in injected values so nothing can close the script tag", () => {
    const html = buildFrameHtml("<html><head></head><body></body></html>", {
      assetPath: "/rv-asset/</script><script>alert(1)</script>/",
      mode: "notes",
      parentOrigin: ORIGIN,
    });
    expect(html).not.toContain("</script><script>alert(1)");
    expect(html).toContain("\\u003c/script>");
  });

  it("drops a parent origin that is not a plain http(s) origin", () => {
    const html = buildFrameHtml("<body></body>", {
      assetPath: ASSET_PATH,
      parentOrigin: 'https://x.com";alert(1);//',
    });
    expect(html).toContain('window.__rvParentOrigin=""');
    expect(html).not.toContain("alert(1)");
  });

  it("uses PARENT_ORIGIN, never window.location.origin, for the message bridge", () => {
    expect(notes).not.toContain("window.location.origin");
    expect(notes).toContain("var PARENT_ORIGIN = typeof window.__rvParentOrigin === 'string'");
    expect(notes).toMatch(
      /if \(!PARENT_ORIGIN\) return;\s*window\.parent\.postMessage\(msg, PARENT_ORIGIN\)/
    );
    expect(notes).toContain("e.source !== window.parent || e.origin !== PARENT_ORIGIN");
    expect(notes).toContain("typeof e.data !== 'object'");
    expect(notes).toContain("href.indexOf(PARENT_ORIGIN) !== 0");
    expect(notes).toContain("path.indexOf(ASSET_PATH) === 0");
  });

  it("validates the anchor before every querySelector", () => {
    expect(notes).toContain("var ANCHOR_RE = /^\\d{1,6}$/;");
    const lines = notes.split("\n");
    const queries = lines
      .map((l, i) => ({ l, i }))
      .filter(({ l }) => l.includes(`document.querySelector('[data-rv-i="'`));
    expect(queries.length).toBe(3);
    for (const { l, i } of queries) {
      const context = [l, lines[i - 1], lines[i - 2]].join("\n");
      expect(context).toMatch(/validAnchor\(/);
    }
  });

  it("the annotator's anchor pattern refuses CSS selector injection", () => {
    const src = notes.match(/var ANCHOR_RE = \/(.+?)\/;/)?.[1];
    expect(src).toBeDefined();
    const re = new RegExp(src!);
    expect(re.test('"] , body[x="')).toBe(false);
    expect(re.test("1234567")).toBe(false);
    expect(re.test("12")).toBe(true);
  });

  it("strips snapshot scripts in notes mode and nonces both injected scripts", () => {
    const tags = scripts(notes);
    expect(tags).toHaveLength(2);
    for (const tag of tags) expect(tag).toBe(`<script nonce="${NONCE}">`);
    expect(notes).not.toContain("tracker.js");
    expect(notes).not.toContain("window.evil");
  });

  it("keeps the site's scripts in preview mode", () => {
    const preview = buildFrameHtml(SNAPSHOT, {
      assetPath: ASSET_PATH,
      mode: "preview",
      parentOrigin: ORIGIN,
    });
    expect(preview).toContain("tracker.js");
    expect(preview).toContain(`window.__rvMode="preview"`);
  });

  it("ignores a malformed nonce", () => {
    const html = buildFrameHtml("<body></body>", {
      assetPath: ASSET_PATH,
      parentOrigin: ORIGIN,
      nonce: '"><script>alert(1)</script>',
    });
    expect(scripts(html).every((t) => t === "<script>")).toBe(true);
  });
});

/* ------------------------------------------------------------------------ */
describe("frameCsp", () => {
  for (const mode of ["notes", "preview"] as const) {
    it(`keeps the sandbox and lockdown directives in ${mode} mode`, () => {
      const csp = frameCsp(mode, ORIGIN, mode === "notes" ? NONCE : undefined);
      expect(csp).toContain("sandbox allow-scripts");
      expect(csp).not.toContain("allow-same-origin");
      expect(csp).toContain("frame-ancestors 'self'");
      expect(csp).toContain("connect-src 'none'");
      expect(csp).toContain("form-action 'none'");
      expect(csp).toContain("object-src 'none'");
    });
  }

  it("uses only the nonce for scripts in notes mode", () => {
    const csp = frameCsp("notes", ORIGIN, NONCE);
    const scriptSrc = csp.split("; ").find((d) => d.startsWith("script-src"));
    expect(scriptSrc).toBe(`script-src 'nonce-${NONCE}'`);
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'self'");
  });

  it("preview mode still allows the snapshot's own scripts", () => {
    const csp = frameCsp("preview", ORIGIN);
    expect(csp).toContain(`script-src 'self' ${ORIGIN} 'unsafe-inline' 'unsafe-eval'`);
  });
});

/* ------------------------------------------------------------------------ */
describe("safeOriginFromRequest", () => {
  /* The real Headers class refuses some of these values outright, so the
     request is faked the way a permissive proxy could hand it over. */
  function withHost(host: string | null, url = "https://940analytics.com/review/x"): Request {
    return {
      url,
      headers: { get: (k: string) => (k.toLowerCase() === "host" ? host : null) },
    } as unknown as Request;
  }

  it("uses a clean Host header", () => {
    expect(safeOriginFromRequest(withHost("940analytics.com"))).toBe("https://940analytics.com");
    expect(safeOriginFromRequest(withHost("localhost:3300"))).toBe("http://localhost:3300");
    expect(safeOriginFromRequest(withHost("127.0.0.1:3000"))).toBe("http://127.0.0.1:3000");
  });

  it("does not treat a lookalike as localhost", () => {
    expect(safeOriginFromRequest(withHost("localhost.evil.com"))).toBe("https://localhost.evil.com");
  });

  for (const bad of [
    "evil.com bad",
    "evil.com; script-src *",
    "evil.com'",
    'evil.com"',
    "evil.com\nX-Injected: 1",
    "evil.com\r\n",
    "evil.com/<script>",
    "evil.com:99999999",
  ]) {
    it(`rejects the injected Host ${JSON.stringify(bad)}`, () => {
      expect(safeOriginFromRequest(withHost(bad))).toBe("https://940analytics.com");
    });
  }

  it("falls back to the request URL when Host is missing", () => {
    expect(safeOriginFromRequest(withHost(null, "http://localhost:3300/review/x"))).toBe(
      "http://localhost:3300"
    );
  });
});

/* ------------------------------------------------------------------------ */
describe("validation", () => {
  it("isUuid accepts UUIDs only", () => {
    expect(isUuid("3f2504e0-4f89-41d3-9a0c-0305e82c3301")).toBe(true);
    expect(isUuid("3F2504E0-4F89-41D3-9A0C-0305E82C3301")).toBe(true);
    for (const bad of [
      "",
      "abc",
      "3f2504e0-4f89-41d3-9a0c-0305e82c330",
      "../etc/passwd",
      "3f2504e0-4f89-41d3-9a0c-0305e82c3301?x=1",
      "3f2504e0-4f89-41d3-9a0c-0305e82c3301\n",
      42,
      null,
    ]) {
      expect(isUuid(bad)).toBe(false);
    }
  });

  it("isValidAnchor accepts 'page' and element numbers only", () => {
    expect(isValidAnchor("page")).toBe(true);
    expect(isValidAnchor("0")).toBe(true);
    expect(isValidAnchor("123456")).toBe(true);
    for (const bad of ['"] , body[x="', "1234567", "-1", "1.5", "page ", "", " 1", "1]", 5]) {
      expect(isValidAnchor(bad)).toBe(false);
    }
  });

  it("readStringField refuses File values", () => {
    const fd = new FormData();
    fd.set("body", new File(["<script>"], "x.txt"));
    fd.set("ok", "fine");
    expect(readStringField(fd, "body").ok).toBe(false);
    expect(readStringField(fd, "ok")).toEqual({ ok: true, value: "fine" });
    expect(readStringField(fd, "missing")).toEqual({ ok: true, value: "" });
  });

  it("sanitizePlainText strips control and bidi characters but keeps newlines and tabs", () => {
    const res = sanitizePlainText(
      "  a\u0000b\u0007c\u009Fd\u202Ee\u2066f\u200Eg\u200Fh\ni\tj\r\nk  ",
      100
    );
    expect(res).toEqual({ ok: true, value: "abcdefgh\ni\tj\nk" });
  });

  it("sanitizePlainText refuses oversized input instead of truncating", () => {
    expect(sanitizePlainText("x".repeat(LIMITS.body), LIMITS.body).ok).toBe(true);
    expect(sanitizePlainText("x".repeat(LIMITS.body + 1), LIMITS.body).ok).toBe(false);
  });

  const XSS = [
    "<script>alert(1)</script>",
    "</script>",
    "<SCRIPT SRC=//evil.com/x.js>",
    "< script>alert(1)",
    "<img src=x onerror=alert(1)>",
    '<div onclick="steal()">hi</div>',
    "<iframe src=//evil.com>",
    "<object data=x>",
    "<embed src=x>",
    "<svg onload=alert(1)>",
    "<svg><script>alert(1)</script></svg>",
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "java\tscript:alert(1)",
    "java\u0000script:alert(1)",
    "jav&#x61;script:alert(1)",
    "javascript&colon;alert(1)",
    "vbscript:msgbox(1)",
    "data:text/html,<b>x</b>",
    "data:text/html;base64,PHNjcmlwdD4=",
    "DATA: TEXT/HTML,x",
  ];
  for (const payload of XSS) {
    it(`rejects ${JSON.stringify(payload)}`, () => {
      expect(containsUnsafePayload(payload)).toBe(true);
      const fd = new FormData();
      fd.set("body", payload);
      expect(readNoteField(fd, "body", LIMITS.body)).toEqual({
        ok: false,
        error: UNSAFE_PAYLOAD_MESSAGE,
      });
    });
  }

  for (const prose of [
    "Can we change \"Get a quote\" to 'Book a call'? It's clearer.",
    "Smith & Sons, est. 1998 - family owned.",
    "Prices should read 5 < 10 and 10 > 5, not the other way.",
    "Use the phone number: (940) 555-0100.",
    "Line one\nLine two\twith a tab",
    "I'd rather say \"we're on call 24/7\" & mention the warranty.",
    "The data: it shows 40% more calls.",
  ]) {
    it(`allows normal prose ${JSON.stringify(prose.slice(0, 30))}`, () => {
      expect(containsUnsafePayload(prose)).toBe(false);
      const fd = new FormData();
      fd.set("body", prose);
      expect(readNoteField(fd, "body", LIMITS.body).ok).toBe(true);
    });
  }

  it("enforces the per-field limits", () => {
    expect(LIMITS).toEqual({ body: 2000, originalText: 4000, suggestedText: 4000, anchorLabel: 200 });
    const fd = new FormData();
    fd.set("suggestedText", "y".repeat(4001));
    expect(readNoteField(fd, "suggestedText", LIMITS.suggestedText).ok).toBe(false);
  });
});

/* ------------------------------------------------------------------------ */
describe("rateLimit", () => {
  beforeEach(() => resetRateLimit());
  afterEach(() => resetRateLimit());

  it("allows up to the limit, then blocks", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < WRITE_LIMIT; i++) expect(checkRateLimit("u1", t0 + i)).toBe(true);
    expect(checkRateLimit("u1", t0 + WRITE_LIMIT)).toBe(false);
    /* other users are unaffected */
    expect(checkRateLimit("u2", t0 + WRITE_LIMIT)).toBe(true);
    expect(RATE_LIMIT_MESSAGE).toMatch(/Too many notes/);
  });

  it("resets after the window passes", () => {
    const t0 = 2_000_000;
    for (let i = 0; i < WRITE_LIMIT; i++) checkRateLimit("u1", t0);
    expect(checkRateLimit("u1", t0 + WRITE_WINDOW_MS - 1)).toBe(false);
    expect(checkRateLimit("u1", t0 + WRITE_WINDOW_MS + 1)).toBe(true);
  });

  it("stays bounded in memory", () => {
    for (let i = 0; i < 6000; i++) checkRateLimit(`user-${i}`, 1);
    expect(rateLimitSize()).toBeLessThanOrEqual(5000);
  });
});

/* ------------------------------------------------------------------------ */
describe("normalizeAssetPath", () => {
  it("accepts normal paths", () => {
    expect(normalizeAssetPath(["css", "style.css"])).toBe("css/style.css");
    expect(normalizeAssetPath(["img", "hero image.webp"])).toBe("img/hero image.webp");
  });

  for (const bad of [
    [],
    [".."],
    ["css", "..", "secret"],
    ["."],
    ["css\\..\\x"],
    ["a\u0000b"],
    ["a\nb"],
    [""],
    ["x".repeat(501)],
  ]) {
    it(`rejects ${JSON.stringify(bad).slice(0, 40)}`, () => {
      expect(normalizeAssetPath(bad)).toBeNull();
    });
  }

  it("rejects non-arrays", () => {
    expect(normalizeAssetPath("css/style.css")).toBeNull();
    expect(normalizeAssetPath(undefined)).toBeNull();
  });
});

/* ------------------------------------------------------------------------ */
describe("next.config.js headers", () => {
  const require = createRequire(import.meta.url);
  type Rule = { source: string; headers: { key: string; value: string }[] };
  const config = require("../../../next.config.js") as { headers: () => Promise<Rule[]> };

  /* Next compiles "/(<regex>)" into a regex anchored over the whole path. */
  function matches(source: string, path: string): boolean {
    const inner = source.match(/^\/\((.*)\)$/)?.[1];
    if (inner === undefined) throw new Error(`unexpected source ${source}`);
    return new RegExp(`^/(?:${inner})$`).test(path);
  }

  it("denies framing on every non-frame route and exempts only the frame and asset routes", async () => {
    const rules = await config.headers();
    const deny = rules.find((r) => r.headers.some((h) => h.key === "X-Frame-Options"));
    expect(deny).toBeDefined();
    const xfo = deny!.headers.find((h) => h.key === "X-Frame-Options");
    const csp = deny!.headers.find((h) => h.key === "Content-Security-Policy");
    expect(xfo?.value).toBe("DENY");
    expect(csp?.value).toContain("frame-ancestors 'none'");

    for (const p of ["/", "/login", "/dashboard", "/review/abc", "/review/abc/x", "/review/invite/tok"]) {
      expect(matches(deny!.source, p)).toBe(true);
    }
    for (const p of [
      "/review/3f2504e0-4f89-41d3-9a0c-0305e82c3301/frame/3f2504e0-4f89-41d3-9a0c-0305e82c3302",
      `/rv-asset/${TICKET}/css/style.css`,
    ]) {
      expect(matches(deny!.source, p)).toBe(false);
    }
  });
});
