"""Reaching outside the local machine: fetching a URL and searching the
web. fetch_url is a plain GET, no API key, no headless browser (a page
that renders its content with JavaScript can't be read this way - see
_js_rendered_warning). web_search tries Tavily first (a real search API -
actual content snippets, not just a title/link) when a key is configured,
falling back to scraping DuckDuckGo's no-JS HTML endpoint (no key needed,
but brittle - see its own bot-detection handling below) whenever Tavily
is unavailable, most commonly because a free-tier key ran out of
credits."""

import ipaddress
import os
import re
import socket
from urllib.parse import parse_qs, unquote, urljoin, urlparse

import requests
import trafilatura
from tavily import TavilyClient
from tavily.errors import (
    BadRequestError,
    ForbiddenError,
    InvalidAPIKeyError,
    UsageLimitExceededError,
)
from tavily.errors import TimeoutError as TavilyTimeoutError

from triton.storage.settings import load_tavily_api_key
from triton.tools._shared import Tool

FETCH_CHUNK_SIZE = 5000
# below this raw HTML size, "extraction found almost nothing" is just as
# likely to mean "this genuinely is a short page" as "this is JS-rendered" -
# not worth warning about a page that small either way
JS_RENDERED_MIN_RAW_SIZE = 3000
JS_RENDERED_MAX_EXTRACTED_SIZE = 200
MAX_FETCH_REDIRECTS = 5


def _unsafe_url_error(url: str) -> str | None:
    """Returns an error when *url* could target a non-public network host.

    ``fetch_url`` is available to the model, so it must not become a proxy
    to local services (including cloud metadata endpoints). Resolve every
    hostname and reject the whole destination when any address is non-global:
    requests may otherwise choose that address itself. This is run again for
    every redirect in :func:`_fetch_public_url`.
    """
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return "error: url must start with http:// or https:// and include a hostname"

    try:
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
    except ValueError:
        return "error: url has an invalid port"

    try:
        # Avoid DNS for literal addresses; it also prevents a test or a
        # resolver configuration from disguising 127.0.0.1 as public.
        addresses = {ipaddress.ip_address(parsed.hostname)}
    except ValueError:
        try:
            addresses = {
                ipaddress.ip_address(str(sockaddr[0]).split("%", 1)[0])
                for _, _, _, _, sockaddr in socket.getaddrinfo(
                    parsed.hostname, port, type=socket.SOCK_STREAM
                )
            }
        except (OSError, ValueError):
            return "error: could not resolve the URL hostname"

    if not addresses:
        return "error: could not resolve the URL hostname"
    if any(not address.is_global for address in addresses):
        return "error: blocked unsafe URL because its host resolves to a non-public address"
    return None


def _fetch_public_url(url: str) -> requests.Response | str:
    """Fetch a public URL while validating each redirect destination."""
    current_url = url
    for _ in range(MAX_FETCH_REDIRECTS + 1):
        safety_error = _unsafe_url_error(current_url)
        if safety_error:
            return safety_error
        try:
            response = requests.get(
                current_url,
                timeout=15,
                headers={"User-Agent": "Triton/1.0"},
                allow_redirects=False,
            )
        except requests.RequestException as e:
            return f"error: could not fetch {current_url} ({e})"

        if response.status_code not in {301, 302, 303, 307, 308}:
            try:
                response.raise_for_status()
            except requests.RequestException as e:
                return f"error: could not fetch {current_url} ({e})"
            return response

        location = response.headers.get("location")
        if not location:
            return "error: redirect response did not include a Location header"
        current_url = urljoin(current_url, location)

    return f"error: too many redirects (maximum {MAX_FETCH_REDIRECTS})"


def _extract_readable_text(html: str) -> str:
    """Pulls the main readable content out of an HTML page (article body,
    stripped of nav/ads/boilerplate/scripts) via trafilatura - a real
    content-extraction library (the same family of algorithm as Firefox's
    Reader View), a large step up from blindly stripping every tag.
    Falls back to that same blunt strip when trafilatura finds nothing it
    recognizes as extractable content (a non-article page, e.g. a login
    screen or a bare API response mislabeled as HTML) - better a messy
    result than none at all."""
    extracted = trafilatura.extract(html, include_comments=False, include_tables=True)
    if extracted:
        return extracted.strip()

    stripped = re.sub(r"<(script|style)[^>]*>.*?</\1>", "", html, flags=re.DOTALL | re.IGNORECASE)
    stripped = re.sub(r"<[^>]+>", " ", stripped)
    return re.sub(r"\s+", " ", stripped).strip()


def _js_rendered_warning(extracted_len: int, raw_html_len: int) -> str:
    """A large raw HTML document that yields almost no readable text is
    the classic signature of a JS-rendered page (a React/Vue app whose
    real content only exists after client-side scripts run, which
    fetch_url can't execute) - flagged so the model doesn't mistake a
    near-empty result for "this page has nothing", and reaches for
    web_search or a different source instead of trusting it."""
    if raw_html_len < JS_RENDERED_MIN_RAW_SIZE or extracted_len >= JS_RENDERED_MAX_EXTRACTED_SIZE:
        return ""
    return (
        f"(note: only {extracted_len} characters of readable text were extracted from "
        f"{raw_html_len} characters of raw HTML - this page likely renders its content "
        "with JavaScript, which fetch_url cannot execute. Treat what follows as "
        "unreliable/incomplete; try web_search or a different source instead.)\n\n"
    )


def fetch_url(url: str, offset: int = 0) -> str:
    offset = max(0, offset)
    response = _fetch_public_url(url)
    if isinstance(response, str):
        return response

    raw = response.text
    warning = ""
    if "html" in response.headers.get("content-type", ""):
        text = _extract_readable_text(raw)
        warning = _js_rendered_warning(len(text), len(raw))
    else:
        text = raw

    total = len(text)
    if total and offset >= total:
        return f"(nothing left to show: offset {offset} is past the end - {total} characters total)"

    next_offset = offset + FETCH_CHUNK_SIZE
    chunk = text[offset:next_offset]
    footer = (
        f"\n(showing characters {offset}-{min(next_offset, total)} of {total} - call "
        f"fetch_url again with offset={next_offset} for more)"
        if next_offset < total
        else ""
    )
    return warning + chunk + footer


DEFAULT_MAX_RESULTS = 8
# defensive clamp against a hallucinated value (e.g. the model passing
# 500) - Tavily itself doesn't error past this, it just returns fewer
# results than asked for once relevance runs out (verified live: asking
# for 25 returned 19), so this is only a ceiling, not a real API limit.
MAX_MAX_RESULTS = 20


def _effective_tavily_key() -> str | None:
    return load_tavily_api_key() or os.getenv("TAVILY_API_KEY")


def is_tavily_configured() -> bool:
    """Whether web_search will try Tavily at all (Settings UI key or
    TAVILY_API_KEY env var) - unlike is_api_key_configured() (api.py),
    False here isn't fatal, it just means every search goes straight to
    the DuckDuckGo fallback. Used by api/settings.py's GET /settings/tavily_key
    to show the same configured/not-configured badge the OpenRouter key
    already gets."""
    return _effective_tavily_key() is not None


def _tavily_search(query: str, api_key: str, max_results: int) -> str | None:
    """None means "unavailable right now" - web_search falls back to
    _duckduckgo_search below rather than surfacing this as a hard error,
    since that free fallback already exists. Never raises: a free-tier
    Tavily key running out of credits (UsageLimitExceededError) is the
    most likely case day to day, but any failure here degrades the same
    way rather than taking web_search down entirely."""
    try:
        response = TavilyClient(api_key=api_key).search(query, max_results=max_results)
    except (
        UsageLimitExceededError,
        InvalidAPIKeyError,
        ForbiddenError,
        BadRequestError,
        TavilyTimeoutError,
        requests.RequestException,
    ):
        return None

    results = response.get("results") or []
    if not results:
        return None
    lines = [
        f"{r.get('title', '')}\n{r.get('url', '')}\n{r.get('content', '')}".strip() for r in results
    ]
    return "\n\n".join(lines)


def _duckduckgo_search(query: str, max_results: int) -> str:
    # scrapes DuckDuckGo's no-JS HTML endpoint (no API key required); the
    # regex parsing is brittle to markup changes but keeps this dependency-free
    try:
        response = requests.get(
            "https://html.duckduckgo.com/html/",
            params={"q": query},
            timeout=15,
            headers={"User-Agent": "Mozilla/5.0 (compatible; Triton/1.0)"},
        )
        response.raise_for_status()
    except requests.RequestException as e:
        return f"error: web search failed ({e})"

    if "anomaly-modal" in response.text:
        # retrying web_search itself almost never helps - it's the same
        # anti-bot wall, not a transient blip - so this steers straight to
        # the fallback that actually works instead of wasting a turn on a
        # second web_search call first (confirmed in real use: fetch_url on
        # an official/specialized site directly gets through every time).
        return (
            "error: DuckDuckGo blocked this search with a bot-detection challenge. "
            "Retrying web_search won't help, it's not transient - use fetch_url "
            "directly on a specific site likely to have the answer instead "
            "(an official source, a well-known specialized site for the topic, "
            "or a Wikipedia page)."
        )

    raw_results = re.findall(
        r'<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>(.*?)</a>',
        response.text,
        flags=re.DOTALL,
    )
    if not raw_results:
        return "(no results)"

    lines: list[str] = []
    for href, title in raw_results[:max_results]:
        clean_title = re.sub(r"<[^>]+>", "", title).strip()
        target_url = parse_qs(urlparse(href).query).get("uddg", [href])[0]
        lines.append(f"{clean_title}\n{unquote(target_url)}")
    return "\n\n".join(lines)


def web_search(query: str, max_results: int = DEFAULT_MAX_RESULTS) -> str:
    max_results = max(1, min(max_results, MAX_MAX_RESULTS))
    api_key = _effective_tavily_key()
    if api_key:
        result = _tavily_search(query, api_key, max_results)
        if result is not None:
            return f"[source: Tavily]\n\n{result}"
    # tagged the same way even on an error string (e.g. DuckDuckGo's own
    # bot-detection message) - the desktop app strips this line for
    # display and turns it into a small "Tavily"/"DuckDuckGo" pill next to
    # the call instead (see webSearchSource() in App.tsx), so which
    # backend actually answered is visible without expanding the call.
    return f"[source: DuckDuckGo]\n\n{_duckduckgo_search(query, max_results)}"


REGISTRY: dict[str, Tool] = {
    "fetch_url": Tool(
        schema={
            "type": "function",
            "function": {
                "name": "fetch_url",
                "description": "Fetches a URL and returns its readable text content - for a "
                "web page, the main article-like content with navigation/ads/boilerplate "
                "stripped, not just raw tags removed. Cannot execute JavaScript, so a page "
                "that renders its content client-side (a typical single-page app) may come "
                "back with little to no text; the result says so explicitly when that "
                "happens. Long pages are paginated at 5000 characters per call - use offset "
                "to continue reading one, following the note at the end of a truncated "
                "result.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "url": {
                            "type": "string",
                            "description": "URL to fetch (must start with http:// or https://).",
                        },
                        "offset": {
                            "type": "integer",
                            "description": "Character offset to start reading from. Default "
                            "0. Only needed to continue a page that a previous fetch_url call "
                            "on the same URL said was truncated - use the offset it suggested.",
                        },
                    },
                    "required": ["url"],
                },
            },
        },
        fn=fetch_url,
        read_only=True,
    ),
    "web_search": Tool(
        schema={
            "type": "function",
            "function": {
                "name": "web_search",
                "description": "Searches the web and returns the top results (title, URL, and "
                "a content snippet when available).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": {
                            "type": "string",
                            "description": "Search query.",
                        },
                        "max_results": {
                            "type": "integer",
                            "description": "Number of results to return. Default and "
                            "recommended: 8 - only ask for more on a genuinely broad or "
                            "exhaustive research query, since each extra result adds real "
                            "page content to your context, not just a link.",
                        },
                    },
                    "required": ["query"],
                },
            },
        },
        fn=web_search,
        read_only=True,
    ),
}
