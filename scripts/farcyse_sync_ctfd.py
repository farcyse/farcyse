"""Stage CTFd challenges for FarCyse. Run from the project directory."""

import argparse
import json
import os
import re
import shutil
import sys
import tempfile
import unicodedata
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import unquote, urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


def origin(url):
    parts = urlsplit(url)
    if parts.scheme not in ("https", "http") or not parts.hostname or parts.username or parts.password:
        raise ValueError("Expected an HTTP(S) URL without embedded credentials")
    return parts.scheme, parts.hostname, parts.port or (443 if parts.scheme == "https" else 80)


class SameOriginRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if origin(newurl) != origin(req.full_url):
            raise ValueError("CTFd redirected to a different origin")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def bundle_id(name, cid):
    ascii_name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_name.lower()).strip("-") or "challenge"
    suffix = f"-{cid}"
    return slug[:64 - len(suffix)].rstrip("-") + suffix


def attachment_name(url, used):
    name = unquote(urlsplit(url).path.rsplit("/", 1)[-1])
    name = re.sub(r'[^A-Za-z0-9._ -]', "_", name).strip(" .")[:120].rstrip(" .") or "attachment"
    if name.split(".")[0].upper() in {"CON", "PRN", "AUX", "NUL", *(f"{x}{n}" for x in ("COM", "LPT") for n in range(1, 10))}:
        name = "_" + name
    candidate = name
    index = 1
    while candidate.casefold() in used:
        index += 1
        candidate = f"{index}-{name}"
    used.add(candidate.casefold())
    return candidate


def sync(url, cookie, project):
    base = url.rstrip("/") + "/"
    site = origin(base)
    if urlsplit(base).query or urlsplit(base).fragment:
        raise ValueError("Use the platform base URL without a query or fragment")
    token = cookie.removeprefix("session=")
    if not re.fullmatch(r"[!-~]+", token) or any(ch in token for ch in ';"\\,'):
        raise ValueError("Expected one CTFd session cookie value")
    opener = build_opener(SameOriginRedirect())

    def get(endpoint):
        target = urljoin(base, endpoint)
        if origin(target) != site:
            raise ValueError("Attachment URL is outside the CTFd origin")
        try:
            response = opener.open(Request(target, headers={"Cookie": "session=" + token}), timeout=30)
        except HTTPError as error:
            error.close()
            raise ValueError(f"CTFd returned HTTP {error.code}") from error
        if urlsplit(response.url).path.rstrip("/").endswith("/login"):
            response.close()
            raise ValueError("CTFd requires a valid session cookie")
        return response

    def api(endpoint):
        with get(endpoint) as response:
            payload = json.load(response)
        if not isinstance(payload, dict) or payload.get("success") is not True:
            raise ValueError("CTFd returned an unsuccessful API response")
        return payload

    state = project.resolve() / ".farcyse"
    inbox = state / "inbox"
    for directory in (state, inbox):
        directory.mkdir(exist_ok=True)
        if directory.resolve() != directory or not directory.is_dir():
            raise ValueError("Expected a real project inbox directory")

    page = 1
    while True:
        listing = api("api/v1/challenges" + (f"?page={page}" if page > 1 else ""))
        if not isinstance(listing["data"], list):
            raise ValueError("Expected a challenge list")
        for item in listing["data"]:
            cid = item["id"]
            if type(cid) is not int or not 0 < cid < 2**63:
                raise ValueError("Invalid CTFd challenge ID")
            challenge = api(f"api/v1/challenges/{cid}")["data"]
            name = challenge["name"]
            slug = bundle_id(name, cid)
            target = inbox / slug
            if target.is_dir() and target.resolve() == target:
                print(f"Already staged: /sync {slug}")
                continue
            if os.path.lexists(target):
                raise ValueError("Bundle path is occupied")
            with tempfile.TemporaryDirectory(dir=state) as temporary:
                staged = Path(temporary) / slug
                staged.mkdir()
                (staged / "README.md").write_text(f"# {name}\n\n{challenge['description']}\n", encoding="utf-8")
                used = {"readme.md"}
                files = challenge.get("files", [])
                if not isinstance(files, list):
                    raise ValueError("Expected a list of attachment URLs")
                for link in files:
                    filename = attachment_name(link, used)
                    with get(link) as response, (staged / filename).open("xb") as output:
                        shutil.copyfileobj(response, output)
                        expected = response.headers.get("Content-Length")
                        if expected is not None and output.tell() != int(expected):
                            raise ValueError("Incomplete attachment download")
                staged.rename(target)
            print(f"Ready: /sync {slug}")
        following = listing.get("meta", {}).get("pagination", {}).get("next")
        if not following:
            break
        if type(following) is not int or following <= page:
            raise ValueError("Invalid next page in challenge list")
        page = following


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default=os.getenv("CTFD_URL"))
    parser.add_argument("--cookie", default=os.getenv("CTFD_COOKIE"))
    args = parser.parse_args()
    if not args.url or not args.cookie:
        parser.error("Supply --url and --cookie, or CTFD_URL and CTFD_COOKIE")
    try:
        sync(args.url, args.cookie, Path.cwd())
    except (OSError, TypeError, KeyError, ValueError) as error:
        sys.exit(f"CTFd sync failed: {error}")
