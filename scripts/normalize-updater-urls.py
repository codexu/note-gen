"""Resolve Tauri update URLs against the selected GitHub release's assets."""

import argparse
import json
import sys
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit


def asset_key(url: str) -> tuple[str, str]:
    # Ignore query parameters and fragments, but match the entire repository path.
    parsed = urlsplit(url)
    if parsed.scheme != "https" or parsed.netloc not in {"github.com", "api.github.com"}:
        raise ValueError("Expected an HTTPS GitHub release asset URL")
    return parsed.netloc, unquote(parsed.path)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--cdn-domain")
    args = parser.parse_args()

    release = json.load(sys.stdin)
    manifest = json.loads((args.directory / "latest.json").read_text(encoding="utf-8"))
    tag = f"note-gen-v{args.version}"
    if release["tagName"] != tag or manifest["version"].removeprefix("v") != args.version:
        raise ValueError("Release tag and updater version must match the build")
    if not manifest["platforms"]:
        raise ValueError("No update targets in latest.json")

    # gh release view exposes both /releases/assets/<id> and /releases/download/<tag>/<name>.
    assets = {}
    for asset in release["assets"]:
        if asset["state"] == "uploaded" and asset["size"] > 0:
            assets[asset_key(asset["apiUrl"])] = asset
            assets[asset_key(asset["url"])] = asset

    cdn_prefix = None
    if args.cdn_domain is not None:
        domain = args.cdn_domain.removeprefix("https://").removeprefix("http://").rstrip("/")
        if not domain or any(c in domain for c in "/?#@"):
            raise ValueError("Invalid CDN domain")
        cdn_prefix = f"https://{domain}/releases/{tag}/"

    for platform, entry in manifest["platforms"].items():
        asset = assets.get(asset_key(entry["url"]))
        if asset is None:
            raise ValueError(f"{platform} does not reference an uploaded asset of {tag}")
        name = asset["name"]
        if Path(name).name != name or name in {".", ".."}:
            raise ValueError(f"Invalid asset name for {platform}")
        signature = (args.directory / f"{name}.sig").read_text(encoding="utf-8").strip()
        if not signature or signature != entry["signature"].strip():
            raise ValueError(f"Signature file does not match {platform} ({name})")

        if cdn_prefix:
            installer = args.directory / name
            if not installer.is_file() or installer.stat().st_size != asset["size"]:
                raise ValueError(f"Missing or incomplete mirror asset: {name}")
            entry["url"] = cdn_prefix + quote(name, safe="")
        else:
            entry["url"] = asset["url"]

    args.output.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Resolved {len(manifest['platforms'])} signed update targets for {tag}")


if __name__ == "__main__":
    main()
