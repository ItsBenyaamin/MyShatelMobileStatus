#!/usr/bin/env python3
"""Offline Chrome DevTools HAR analyzer for ShatelMobile API discovery."""

import argparse
import base64
import json
import sys
import urllib.parse

ANALYTICS_HOSTS = (
    "google-analytics.com",
    "googletagmanager.com",
    "hotjar.com",
    "hotjar.io",
    "clarity.ms",
    "yandex.ru",
    "mc.yandex.ru",
)

STATIC_MIME_PREFIXES = ("image/", "font/", "text/css", "video/", "audio/")
STATIC_EXTENSIONS = (".png", ".jpg", ".jpeg", ".svg", ".webp", ".woff", ".woff2", ".css", ".ico")


def decode_har_body(content: dict) -> str:
    """Extract text from a HAR response content object, handling base64 if present."""
    text = content.get("text")
    if not isinstance(text, str):
        return ""
    if content.get("encoding") == "base64":
        try:
            return base64.b64decode(text).decode("utf-8", errors="replace")
        except Exception:
            return ""
    return text


def header_map(headers: list[dict]) -> dict[str, str]:
    """Convert HAR header list into a lowercase-keyed dict."""
    result: dict[str, str] = {}
    for item in headers or []:
        name = str(item.get("name", "")).lower()
        if name:
            result[name] = str(item.get("value", ""))
    return result


def is_noise_entry(url: str, mime: str, include_all: bool) -> bool:
    """Filter out analytics and static asset requests unless include_all is True."""
    if include_all:
        return False
    parsed = urllib.parse.urlparse(url)
    host = (parsed.hostname or "").lower()
    path = parsed.path.lower()
    if any(host == d or host.endswith(f".{d}") for d in ANALYTICS_HOSTS):
        return True
    if any(mime.startswith(prefix) for prefix in STATIC_MIME_PREFIXES):
        return True
    if any(path.endswith(ext) for ext in STATIC_EXTENSIONS):
        return True
    if "javascript" in mime or path.endswith(".js"):
        return True
    return False


def classify_entry(req_headers: dict[str, str], mime: str, body_text: str) -> str:
    """Classify a HAR entry into JSON API, Next.js Action, Next.js RSC, or Other."""
    if "next-action" in req_headers:
        return "Next.js Action"
    if req_headers.get("rsc") == "1" or "text/x-component" in mime:
        if req_headers.get("next-router-prefetch") == "1":
            return "Next.js RSC (prefetch)"
        return "Next.js RSC"
    if "application/json" in mime:
        return "JSON API"
    stripped = body_text.lstrip()
    if stripped.startswith("{") or stripped.startswith("["):
        return "JSON API"
    if "text/html" in mime:
        return "HTML"
    return mime or "Other"


def auth_signals(url: str, req_headers: dict[str, str], resp_headers: dict[str, str]) -> list[str]:
    """Identify authentication/token-refresh signals on a request/response pair."""
    signals: list[str] = []
    if "authorization" in req_headers:
        signals.append("Bearer")
    if "set-cookie" in resp_headers:
        signals.append("Set-Cookie")
    lower_url = url.lower()
    if any(k in lower_url for k in ("refresh", "token", "login", "auth")):
        signals.append("AuthURL")
    return signals


def extract_snippet(text: str, needle: str, radius: int = 80) -> str:
    """Return a single-line snippet around the first case-insensitive match."""
    idx = text.lower().find(needle.lower())
    if idx == -1:
        return ""
    start = max(0, idx - radius)
    end = min(len(text), idx + len(needle) + radius)
    snippet = text[start:end].replace("\n", " ").replace("\r", " ")
    return f"...{snippet}..."


def dump_entry(idx: int, entry: dict) -> None:
    """Print detailed request/response info for a single HAR entry (secrets redacted)."""
    req = entry.get("request", {})
    resp = entry.get("response", {})
    req_h = header_map(req.get("headers", []))
    resp_h = header_map(resp.get("headers", []))
    body_text = decode_har_body(resp.get("content", {}))

    print(f"=== Entry #{idx} ===")
    print(f"Method: {req.get('method')} | URL: {req.get('url')}")
    print(f"Status: {resp.get('status')} | Size: {len(body_text.encode('utf-8'))} bytes")
    for sensitive in ("authorization", "cookie"):
        if sensitive in req_h:
            print(f"Request {sensitive}: <redacted len={len(req_h[sensitive])}>")
    if "set-cookie" in resp_h:
        print(f"Response set-cookie: <redacted len={len(resp_h['set-cookie'])}>")

    post_data = req.get("postData", {})
    if post_data:
        print(f"Request postData ({post_data.get('mimeType')}):")
        print(str(post_data.get("text", ""))[:600])

    print("Response body:")
    try:
        parsed = json.loads(body_text)
        print(json.dumps(parsed, indent=2, ensure_ascii=False))
    except Exception:
        print(body_text[:4000])


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Analyze a Chrome DevTools HAR file to locate ShatelMobile APIs."
    )
    parser.add_argument("har_file", help="Path to exported .har file.")
    parser.add_argument(
        "--find-value",
        action="append",
        default=[],
        help="Search response bodies for a displayed value (e.g. remaining GB or expiry date).",
    )
    parser.add_argument(
        "--all",
        action="store_true",
        help="Include static assets, JS chunks, and analytics requests.",
    )
    parser.add_argument(
        "--dump",
        type=int,
        help="Pretty-print details and response body for entry index N.",
    )
    args = parser.parse_args()

    with open(args.har_file, "r", encoding="utf-8") as f:
        har = json.load(f)

    entries = har.get("log", {}).get("entries", [])
    if args.dump is not None:
        if args.dump < 0 or args.dump >= len(entries):
            print(f"Invalid entry index {args.dump} (0..{len(entries)-1})", file=sys.stderr)
            return 2
        dump_entry(args.dump, entries[args.dump])
        return 0

    print(f"Loaded {len(entries)} HAR entries from {args.har_file}\n")
    matched_entries: list[tuple[int, str, str, list[str]]] = []

    for idx, entry in enumerate(entries):
        req = entry.get("request", {})
        resp = entry.get("response", {})
        url = str(req.get("url", ""))
        method = str(req.get("method", "GET"))
        status = resp.get("status", 0)
        content = resp.get("content", {})
        mime = str(content.get("mimeType", "")).split(";")[0].strip().lower()

        if is_noise_entry(url, mime, args.all):
            continue

        req_h = header_map(req.get("headers", []))
        resp_h = header_map(resp.get("headers", []))
        body_text = decode_har_body(content)
        kind = classify_entry(req_h, mime, body_text)
        signals = auth_signals(url, req_h, resp_h)
        size = len(body_text.encode("utf-8"))

        sig_str = f" [{', '.join(signals)}]" if signals else ""
        print(f"[{idx:3d}] {status} {method:4s} {kind:22s} ({size:6d}B){sig_str} {url}")

        if args.find_value:
            hits = [val for val in args.find_value if val.lower() in body_text.lower()]
            if hits:
                snippets = [extract_snippet(body_text, h) for h in hits]
                matched_entries.append((idx, url, kind, snippets))

    if args.find_value:
        print(f"\n=== Value Matches ({len(matched_entries)}) ===")
        for idx, url, kind, snippets in matched_entries:
            print(f"[{idx}] ({kind}) {url}")
            for snip in snippets:
                print(f"    {snip}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
