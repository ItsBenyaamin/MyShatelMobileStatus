#!/usr/bin/env python3
"""Read-only diagnostic probe for ShatelMobile Next.js & app.shatelmobile.ir APIs."""

import argparse
import base64
import datetime
import json
import os
import re
import sys
import urllib.error
import urllib.request
import uuid

DEFAULT_UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36"
)

TRAFFIC_KEYWORDS = (
    "remain",
    "used",
    "internet",
    "pack",
    "expire",
    "end",
    "balance",
    "bonus",
    "volume",
    "traffic",
    "credit",
    "unit",
    "گیگ",
    "مگ",
)


def redact_secret(value: str, keep: int = 8) -> str:
    """Mask sensitive token/cookie strings for safe console output."""
    if not value:
        return "<empty>"
    if len(value) <= keep * 2:
        return "*" * len(value)
    return f"{value[:keep]}...{value[-keep:]}"


def decode_jwt_metadata(token: str) -> dict | None:
    """Decode JWT payload claims without verifying signature."""
    parts = token.strip().split(".")
    if len(parts) != 3:
        return None
    try:
        payload_b64 = parts[1] + "=" * (-len(parts[1]) % 4)
        raw = base64.urlsafe_b64decode(payload_b64)
        data = json.loads(raw.decode("utf-8"))
        if isinstance(data.get("exp"), (int, float)):
            exp_dt = datetime.datetime.fromtimestamp(
                data["exp"], tz=datetime.timezone.utc
            ).astimezone()
            data["exp_local"] = exp_dt.isoformat()
        return data
    except Exception:
        return None


def encode_multipart_formdata(fields: dict[str, str]) -> tuple[bytes, str]:
    """Build a multipart/form-data body and its Content-Type header."""
    boundary = f"----ShatelDebugBoundary{uuid.uuid4().hex[:16]}"
    lines: list[bytes] = []
    for name, value in fields.items():
        lines.append(f"--{boundary}".encode("ascii"))
        lines.append(
            f'Content-Disposition: form-data; name="{name}"'.encode("utf-8")
        )
        lines.append(b"")
        lines.append(str(value).encode("utf-8"))
    lines.append(f"--{boundary}--".encode("ascii"))
    lines.append(b"")
    body = b"\r\n".join(lines)
    content_type = f"multipart/form-data; boundary={boundary}"
    return body, content_type


def http_request(
    url: str,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    body: bytes | None = None,
    timeout: int = 20,
) -> tuple[int, dict[str, str], bytes]:
    """Execute an HTTP request and return (status, headers, body_bytes)."""
    req = urllib.request.Request(url, data=body, method=method)
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            resp_headers = {k.lower(): v for k, v in resp.headers.items()}
            return resp.status, resp_headers, resp.read()
    except urllib.error.HTTPError as err:
        resp_headers = {k.lower(): v for k, v in err.headers.items()} if err.headers else {}
        return err.code, resp_headers, err.read()
    except (urllib.error.URLError, TimeoutError, OSError) as err:
        return 0, {}, f"Network error: {err}".encode("utf-8")


def find_json_matches(
    obj: object, search_terms: tuple[str, ...], path: str = "$"
) -> list[tuple[str, object]]:
    """Recursively find JSON paths whose key or scalar value matches search_terms."""
    matches: list[tuple[str, object]] = []
    if isinstance(obj, dict):
        for key, val in obj.items():
            child_path = f"{path}.{key}"
            key_lower = str(key).lower()
            if any(term in key_lower for term in search_terms):
                preview = val if not isinstance(val, (dict, list)) else f"<{type(val).__name__} len={len(val)}>"
                matches.append((child_path, preview))
            matches.extend(find_json_matches(val, search_terms, child_path))
    elif isinstance(obj, list):
        for idx, item in enumerate(obj):
            matches.extend(find_json_matches(item, search_terms, f"{path}[{idx}]"))
    else:
        val_lower = str(obj).lower()
        if any(term in val_lower for term in search_terms):
            matches.append((path, obj))
    return matches


def save_output(out_dir: str | None, filename: str, data: bytes) -> None:
    """Optionally persist raw response bytes to out_dir for deeper inspection."""
    if not out_dir:
        return
    os.makedirs(out_dir, exist_ok=True)
    target = os.path.join(out_dir, filename)
    with open(target, "wb") as f:
        f.write(data)
    print(f"  Saved response -> {target}")


def probe_profile(
    sid: str,
    bearer: str,
    search_terms: tuple[str, ...],
    out_dir: str | None = None,
) -> None:
    """Probe POST https://app.shatelmobile.ir/getSubscriptionProfileFiltered/<sid>/."""
    url = f"https://app.shatelmobile.ir/getSubscriptionProfileFiltered/{sid}/"
    print(f"\n=== Probe: getSubscriptionProfileFiltered ({sid}) ===")
    claims = decode_jwt_metadata(bearer)
    if claims:
        print(
            f"  Bearer JWT: type={claims.get('token_type')} "
            f"user_id={claims.get('user_id')} exp={claims.get('exp_local')}"
        )

    body, content_type = encode_multipart_formdata(
        {
            "selfcareMode": "true",
            "pack": "true",
            "bonus": "true",
            "balance": "true",
        }
    )
    headers = {
        "Accept": "application/json, text/plain, */*",
        "Authorization": f"Bearer {bearer}",
        "Content-Type": content_type,
        "Origin": "https://my.shatelmobile.ir",
        "Referer": "https://my.shatelmobile.ir/",
        "User-Agent": DEFAULT_UA,
    }
    status, resp_headers, data = http_request(url, method="POST", headers=headers, body=body)
    print(f"  Status: {status} | Bytes: {len(data)} | Content-Type: {resp_headers.get('content-type')}")
    if len(data) > 4096:
        print("  [!] Note: Response exceeds extension.js 4096-byte read_bytes_async limit.")
    save_output(out_dir, "profile_filtered.json", data)

    try:
        parsed = json.loads(data.decode("utf-8"))
    except Exception as exc:
        print(f"  Non-JSON response ({exc}): {data[:300]!r}")
        return

    if isinstance(parsed, dict):
        print(f"  Top-level keys: {list(parsed.keys())}")
    matches = find_json_matches(parsed, search_terms)
    print(f"  Matching fields ({len(matches)}):")
    for path, val in matches[:40]:
        print(f"    {path} = {val!r}")


def probe_remained(
    cookies: str,
    search_terms: tuple[str, ...],
    out_dir: str | None = None,
) -> None:
    """Compare Next.js prefetch RSC, navigation RSC, and full SSR HTML on /remained."""
    base_url = "https://my.shatelmobile.ir/remained?tab=internet"
    variants = [
        (
            "prefetch_tree",
            f"{base_url}&_rsc=debug1",
            {
                "rsc": "1",
                "next-router-prefetch": "1",
                "next-router-segment-prefetch": "/_tree",
                "next-url": "/",
            },
        ),
        (
            "rsc_navigation",
            base_url,
            {
                "rsc": "1",
                "next-url": "/",
            },
        ),
        (
            "html_ssr",
            base_url,
            {
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            },
        ),
    ]

    for name, url, extra_headers in variants:
        print(f"\n=== Probe: /remained ({name}) ===")
        headers = {
            "Accept": "*/*",
            "Cookie": cookies,
            "Referer": "https://my.shatelmobile.ir/",
            "User-Agent": DEFAULT_UA,
            **extra_headers,
        }
        status, resp_headers, data = http_request(url, method="GET", headers=headers)
        ctype = resp_headers.get("content-type", "")
        print(f"  Status: {status} | Bytes: {len(data)} | Content-Type: {ctype}")
        if "location" in resp_headers:
            print(f"  Redirect Location: {resp_headers['location']}")
        ext = "html" if "html" in ctype else "txt"
        save_output(out_dir, f"remained_{name}.{ext}", data)

        text = data.decode("utf-8", errors="replace")
        urls = sorted(set(re.findall(r"https://[a-zA-Z0-9._/-]+shatelmobile\.ir[^\s\"'<>]*", text)))
        sids = sorted(set(re.findall(r"SID\d+_TS\d+_\d+", text)))
        if urls:
            print(f"  Discovered Shatel URLs: {urls[:15]}")
        if sids:
            print(f"  Discovered SIDs: {sids}")
        hits = [term for term in search_terms if term in text.lower()]
        if hits:
            print(f"  Keyword hits in body: {hits}")


def probe_refresh(
    refresh_url: str,
    cookies: str | None,
    method: str,
    body: str | None,
    out_dir: str | None = None,
) -> None:
    """Probe the token refresh endpoint to inspect how Bearer tokens are renewed."""
    print(f"\n=== Probe: Refresh API ({method} {refresh_url}) ===")
    headers = {
        "Accept": "application/json, text/plain, */*",
        "Origin": "https://my.shatelmobile.ir",
        "Referer": "https://my.shatelmobile.ir/",
        "User-Agent": DEFAULT_UA,
    }
    if cookies:
        headers["Cookie"] = cookies
    raw_body = body.encode("utf-8") if body is not None else None
    if raw_body is not None and body.lstrip().startswith("{"):
        headers["Content-Type"] = "application/json"

    status, resp_headers, data = http_request(
        refresh_url, method=method, headers=headers, body=raw_body
    )
    print(f"  Status: {status} | Bytes: {len(data)} | Content-Type: {resp_headers.get('content-type')}")
    if "set-cookie" in resp_headers:
        print(f"  Set-Cookie present: {redact_secret(resp_headers['set-cookie'], 12)}")
    save_output(out_dir, "refresh_response.json", data)

    try:
        parsed = json.loads(data.decode("utf-8"))
        if isinstance(parsed, dict):
            print(f"  Top-level keys: {list(parsed.keys())}")
            for key in ("access", "token", "access_token", "refresh"):
                if isinstance(parsed.get(key), str):
                    claims = decode_jwt_metadata(parsed[key])
                    print(f"  {key}: {redact_secret(parsed[key])} | claims={claims}")
    except Exception:
        print(f"  Response preview: {data[:300]!r}")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Diagnostic probe for ShatelMobile APIs (does not modify extension files)."
    )
    parser.add_argument(
        "--probe",
        choices=["all", "profile", "remained", "refresh"],
        default="all",
        help="Which endpoint group to probe.",
    )
    parser.add_argument("--sid", help="Subscription ID, e.g. SID8594725_TS1675252759359_0")
    parser.add_argument(
        "--bearer",
        default=os.environ.get("SHATEL_BEARER", ""),
        help="Bearer access token (or set SHATEL_BEARER env var).",
    )
    parser.add_argument(
        "--cookies",
        default=os.environ.get("SHATEL_COOKIES", ""),
        help="Cookie header string from my.shatelmobile.ir (or set SHATEL_COOKIES env var).",
    )
    parser.add_argument("--refresh-url", help="Token refresh endpoint URL.")
    parser.add_argument("--refresh-method", default="POST", help="HTTP method for refresh URL.")
    parser.add_argument("--refresh-body", help="Optional request body for refresh URL.")
    parser.add_argument(
        "--search",
        action="append",
        default=[],
        help="Additional literal value/keyword to search in responses (e.g. remaining GB).",
    )
    parser.add_argument("--out-dir", help="Optional directory to save raw responses.")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    search_terms = TRAFFIC_KEYWORDS + tuple(s.lower() for s in args.search)

    ran_any = False
    if args.probe in ("all", "profile") and args.sid and args.bearer:
        probe_profile(args.sid, args.bearer, search_terms, args.out_dir)
        ran_any = True
    elif args.probe == "profile":
        print("Skipping profile probe: --sid and --bearer (or SHATEL_BEARER) are required.", file=sys.stderr)

    if args.probe in ("all", "remained") and args.cookies:
        probe_remained(args.cookies, search_terms, args.out_dir)
        ran_any = True
    elif args.probe == "remained":
        print("Skipping remained probe: --cookies (or SHATEL_COOKIES) is required.", file=sys.stderr)

    if args.probe in ("all", "refresh") and args.refresh_url:
        probe_refresh(
            args.refresh_url,
            args.cookies or None,
            args.refresh_method,
            args.refresh_body,
            args.out_dir,
        )
        ran_any = True
    elif args.probe == "refresh":
        print("Skipping refresh probe: --refresh-url is required.", file=sys.stderr)

    if not ran_any:
        print("No probes executed. Pass --sid/--bearer, --cookies, or --refresh-url.", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
