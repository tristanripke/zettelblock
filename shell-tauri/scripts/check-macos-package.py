"""Checks document declarations and the contents of a mounted macOS installer."""
import argparse
import json
import plistlib
from pathlib import Path, PurePosixPath
import re
import subprocess
import tempfile


MARKDOWN_TYPE = "net.daringfireball.markdown"
MARKDOWN_EXTENSIONS = {"md", "markdown", "mdown", "mkd", "mkdn"}
MACOS_CONFIG = Path(__file__).resolve().parents[1] / "app/tauri.macos.conf.json"
# Tauri's DMG bundler uses 128-point icons, with no icon-size config field.
DMG_ICON_SIZE = 128


def check_bundle(plist):
    """Reject a bundle whose Markdown association depends on another installed app."""
    declarations = plist.get("UTImportedTypeDeclarations", [])
    markdown = next((item for item in declarations if item.get("UTTypeIdentifier") == MARKDOWN_TYPE), None)
    if markdown is None:
        raise ValueError("The bundle does not import the Markdown document type.")
    conforms = markdown.get("UTTypeConformsTo", [])
    if "public.plain-text" not in conforms:
        raise ValueError("The Markdown type must conform to public.plain-text.")
    tags = markdown.get("UTTypeTagSpecification", {})
    if not MARKDOWN_EXTENSIONS.issubset(tags.get("public.filename-extension", [])):
        raise ValueError("The Markdown type is missing a supported filename extension.")
    if "text/markdown" not in tags.get("public.mime-type", []):
        raise ValueError("The Markdown type is missing the text/markdown MIME type.")
    handlers = plist.get("CFBundleDocumentTypes", [])
    if not any(
        MARKDOWN_TYPE in item.get("LSItemContentTypes", [])
        and item.get("CFBundleTypeRole") == "Editor"
        and item.get("LSHandlerRank") == "Alternate"
        for item in handlers
    ):
        raise ValueError("The app must offer Markdown editing without taking over the default.")


def check_applications_link(applications):
    """Check the install destination without following the link."""
    if not applications.is_symlink() or applications.readlink() != Path("/Applications"):
        raise ValueError("The DMG Applications link does not point to /Applications.")


def check_finder_layout(metadata, layout, background):
    """Check Finder records against the configured presentation."""
    try:
        from ds_store import DSStore
        from ds_store.store import codecs
        from mac_alias import Alias
    except ImportError as error:
        raise RuntimeError(
            "DMG checks require: python -m pip install ds-store==1.3.1 mac-alias==2.2.2"
        ) from error
    # The gate checks the background alias in icvp. Its optional pBBk bookmark stays an opaque blob.
    bookmark_codec = codecs.pop(b"pBBk", None)
    try:
        with metadata.open("rb") as stream:
            with DSStore.open(stream, "r") as store:
                records = {(entry.filename, entry.code): entry.value for entry in store}
    except Exception as error:
        raise ValueError("The DMG has no valid Finder layout metadata (.DS_Store).") from error
    finally:
        if bookmark_codec is not None:
            codecs[b"pBBk"] = bookmark_codec

    def record(name, code):
        try:
            return records[name, code.encode("ascii")]
        except KeyError as error:
            raise ValueError(f"Finder layout is missing {name}/{code}.") from error

    window = record(".", "bwsp")
    bounds = window.get("WindowBounds") if isinstance(window, dict) else None
    match = re.fullmatch(
        r"\{\{\s*-?\d+,\s*-?\d+\s*\},\s*\{\s*(\d+),\s*(\d+)\s*\}\}",
        bounds if isinstance(bounds, str) else "",
    )
    size = layout["windowSize"]
    if not match or tuple(map(int, match.groups())) != (size["width"], size["height"]):
        raise ValueError("Finder layout window dimensions do not match the macOS config.")
    # Finder can omit vstl in icon view, but an explicit different view is not the configured layout.
    if records.get((".", b"vstl"), b"icnv") != b"icnv":
        raise ValueError("Finder layout must open in icon view.")
    icons = record(".", "icvp")
    if not isinstance(icons, dict) or icons.get("iconSize") != DMG_ICON_SIZE:
        raise ValueError(f"Finder layout must use {DMG_ICON_SIZE}-point icons.")
    for name, key in (("Zettelblock.app", "appPosition"), ("Applications", "applicationFolderPosition")):
        position = layout[key]
        if record(name, "Iloc") != (position["x"], position["y"]):
            raise ValueError(f"Finder layout position for {name} does not match the macOS config.")
    if icons.get("backgroundType") != 2:
        raise ValueError("Finder layout background type must be a picture.")
    try:
        alias = Alias.from_bytes(icons["backgroundImageAlias"])
        target = PurePosixPath(alias.target.posix_path.lstrip("/"))
        if alias.target.kind != 0 or target != background or alias.target.filename != background.name:
            raise ValueError("The alias does not target the configured background file.")
    except Exception as error:
        raise ValueError("Finder layout background alias must target the configured image on the DMG.") from error


def check_image(root, config_macos=MACOS_CONFIG):
    """Reject an installer whose files or Finder records do not match its config."""
    root = Path(root)
    with Path(config_macos).open(encoding="utf-8") as stream:
        layout = json.load(stream)["bundle"]["macOS"]["dmg"]
    background_path = PurePosixPath(".background") / PurePosixPath(layout["background"]).name
    check_finder_layout(root / ".DS_Store", layout, background_path)
    background = root / background_path
    if not background.is_file() or background.stat().st_size == 0:
        raise ValueError("The DMG background is missing or empty.")
    if not (root / "Zettelblock.app").is_dir():
        raise ValueError("The DMG does not contain Zettelblock.app.")
    check_applications_link(root / "Applications")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path, required=True)
    parser.add_argument("--dmg", type=Path)
    args = parser.parse_args()
    with (args.app / "Contents/Info.plist").open("rb") as stream:
        check_bundle(plistlib.load(stream))
    print("PASS the bundle declares its Markdown document type")
    if args.dmg:
        with tempfile.TemporaryDirectory(prefix="zettelblock-dmg-check-") as folder:
            mount = Path(folder) / "volume"
            subprocess.run(
                ["hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", str(mount), str(args.dmg.resolve())],
                check=True, timeout=60, capture_output=True,
            )
            try:
                check_image(mount)
            finally:
                subprocess.run(["hdiutil", "detach", str(mount)], check=True, timeout=60, capture_output=True)
        print("PASS the DMG matches the configured Finder layout, background, app and Applications link")


if __name__ == "__main__":
    main()
