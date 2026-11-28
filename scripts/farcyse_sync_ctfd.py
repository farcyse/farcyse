"""Stage CTFd challenges for FarCyse. Run from the project directory."""

import argparse
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
import unicodedata
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

MANIFEST_NAME = "sync-manifest.json"
BLOCKERS_NAME = "blockers.json"
MAX_DOWNLOAD_ATTEMPTS = 2


class AttachmentFailure(Exception):
    """A classified structural attachment download failure."""

    def __init__(self, label, detail, attempts=1):
        super().__init__(detail)
        self.label = label
        self.detail = detail
        self.attempts = attempts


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


def read_error_body(error):
    try:
        return error.read()
    except OSError:
        return b""


def classify_http_error(code, body):
    """Map an HTTP error to a structural failure label, or (None, None) for a hard error."""
    if code == 403:
        return "per_file_quota", "HTTP 403"
    if code in (404, 410):
        return "deleted", f"HTTP {code}"
    if code == 503 and b"usage_exceeded" in body:
        return "html_error", "HTTP 503 usage_exceeded"
    if code >= 500:
        return "target_down", f"HTTP {code}"
    return None, None


def write_verified(response, destination):
    """Stream a response to `destination`, failing as `derivative` on a size mismatch."""
    expected = response.headers.get("Content-Length")
    temporary = destination.with_name(destination.name + ".part")
    hasher = hashlib.sha256()
    written = 0
    try:
        with temporary.open("wb") as output:
            while True:
                chunk = response.read(65536)
                if not chunk:
                    break
                output.write(chunk)
                hasher.update(chunk)
                written += len(chunk)
        if expected is not None and written != int(expected):
            raise AttachmentFailure("derivative", f"size mismatch: expected {expected} bytes, received {written}")
        temporary.replace(destination)
    finally:
        if temporary.exists():
            temporary.unlink()
    return hasher.hexdigest()


def challenge_snapshot(cid, challenge):
    return {
        "id": cid,
        "name": challenge.get("name"),
        "slug": bundle_id(challenge["name"], cid),
        "solved_by_me": challenge.get("solved_by_me"),
        "solved": challenge.get("solved"),
        "max_attempts": challenge.get("max_attempts"),
        "files": [str(link) for link in (challenge.get("files") or [])],
    }


def load_manifest(state):
    path = state / MANIFEST_NAME
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def report_drift(previous, url, challenges):
    if not previous:
        return
    previous_url = previous.get("url")
    if previous_url is not None and previous_url != url:
        print(f"Drift: URL changed {previous_url} -> {url}")
    stored = previous.get("challenges")
    stored = stored if isinstance(stored, dict) else {}
    current = {str(cid): challenge_snapshot(cid, challenge) for cid, challenge in challenges.items()}
    for cid in sorted(set(current) - set(stored)):
        print(f"Drift: new challenge {current[cid]['slug']} (id {cid})")
    for cid in sorted(set(stored) - set(current)):
        print(f"Drift: removed challenge (id {cid})")
    for cid in sorted(set(current) & set(stored)):
        then = stored[cid]
        if not isinstance(then, dict):
            continue
        now = current[cid]
        for key in ("solved_by_me", "solved", "max_attempts"):
            if then.get(key) != now.get(key):
                print(f"Drift: {key} changed for {now['slug']} (id {cid}): {then.get(key)} -> {now.get(key)}")


def write_manifest(state, url, challenges):
    snapshot = {
        "url": url,
        "challenges": {str(cid): challenge_snapshot(cid, challenge) for cid, challenge in challenges.items()},
    }
    (state / MANIFEST_NAME).write_text(json.dumps(snapshot, indent=2, sort_keys=True), encoding="utf-8")


def sync(url, cookie, project):
    base = url.rstrip("/") + "/"
    site = origin(base)
    if urlsplit(base).query or urlsplit(base).fragment:
        raise ValueError("Use the platform base URL without a query or fragment")
    token = cookie.removeprefix("session=")
    if not re.fullmatch(r"[!-~]+", token) or any(ch in token for ch in ';"\\,'):
        raise ValueError("Expected one CTFd session cookie value")
    opener = build_opener(SameOriginRedirect())

    def prepare(endpoint):
        target = urljoin(base, endpoint)
        if origin(target) != site:
            raise ValueError("Attachment URL is outside the CTFd origin")
        return Request(target, headers={"Cookie": "session=" + token})

    def get(endpoint):
        try:
            response = opener.open(prepare(endpoint), timeout=30)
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

    def download(endpoint, destination):
        attempt = 0
        while True:
            attempt += 1
            try:
                response = opener.open(prepare(endpoint), timeout=30)
            except HTTPError as error:
                body = read_error_body(error)
                error.close()
                label, detail = classify_http_error(error.code, body)
                if label is None:
                    raise ValueError(f"CTFd returned HTTP {error.code}") from error
                if label == "target_down" and attempt < MAX_DOWNLOAD_ATTEMPTS:
                    continue
                raise AttachmentFailure(label, detail, attempt) from error
            except URLError as error:
                if attempt < MAX_DOWNLOAD_ATTEMPTS:
                    continue
                raise AttachmentFailure("target_down", str(error.reason), attempt) from error
            break
        if urlsplit(response.url).path.rstrip("/").endswith("/login"):
            response.close()
            raise ValueError("CTFd requires a valid session cookie")
        with response:
            return write_verified(response, destination)

    state = project.resolve() / ".farcyse"
    inbox = state / "inbox"
    for directory in (state, inbox):
        directory.mkdir(exist_ok=True)
        if directory.resolve() != directory or not directory.is_dir():
            raise ValueError("Expected a real project inbox directory")

    previous = load_manifest(state)
    challenges = {}
    page = 1
    while True:
        listing = api("api/v1/challenges" + (f"?page={page}" if page > 1 else ""))
        if not isinstance(listing["data"], list):
            raise ValueError("Expected a challenge list")
        for item in listing["data"]:
            cid = item["id"]
            if type(cid) is not int or not 0 < cid < 2**63:
                raise ValueError("Invalid CTFd challenge ID")
            challenges[cid] = api(f"api/v1/challenges/{cid}")["data"]
        following = listing.get("meta", {}).get("pagination", {}).get("next")
        if not following:
            break
        if type(following) is not int or following <= page:
            raise ValueError("Invalid next page in challenge list")
        page = following

    report_drift(previous, base, challenges)

    for cid, challenge in challenges.items():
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
            blockers = []
            for link in files:
                filename = attachment_name(link, used)
                try:
                    download(link, staged / filename)
                except AttachmentFailure as failure:
                    blockers.append(
                        {
                            "file": filename,
                            "url": link,
                            "label": failure.label,
                            "detail": failure.detail,
                            "attempts": failure.attempts,
                        }
                    )
            if blockers:
                (staged / BLOCKERS_NAME).write_text(
                    json.dumps({"slug": slug, "challenge_id": cid, "blockers": blockers}, indent=2),
                    encoding="utf-8",
                )
            staged.rename(target)
        print(f"Ready: /sync {slug}")

    write_manifest(state, base, challenges)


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
