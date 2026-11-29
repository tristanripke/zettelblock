"""Checks the release gate for macOS document types and installer presentation.

The tests of the document types need only the standard library. The tests of the installer's Finder
records need ds-store and mac-alias (shell-tauri/scripts/macos-package-requirements.txt), and they
skip, with that reason, where the two packages are not installed. The release build installs them and
fails on a skip.
"""
import copy
import datetime
import importlib.util
import json
from pathlib import Path
import plistlib
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

try:
    from ds_store import DSStore, DSStoreEntry
    from ds_store.store import codecs
    from mac_alias import Alias, TargetInfo, VolumeInfo
    FINDER_PACKAGES = None
except ImportError as error:
    FINDER_PACKAGES = f"the Finder record tests need ds-store and mac-alias ({error.name} is not installed)"

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/check-macos-package.py"
SPEC = importlib.util.spec_from_file_location("macos_package", SCRIPT)
package = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(package)
APP = SCRIPT.parent.parent / "app"


def bundle_plist():
    with (APP / "Info.plist").open("rb") as stream:
        plist = plistlib.load(stream)
    plist["CFBundleDocumentTypes"] = [{
        "LSItemContentTypes": [package.MARKDOWN_TYPE],
        "CFBundleTypeRole": "Editor",
        "LSHandlerRank": "Alternate",
    }]
    return plist


class BundleTests(unittest.TestCase):
    def test_bundle_only_cli_does_not_import_image_dependencies(self):
        with tempfile.TemporaryDirectory(prefix="zettelblock-bundle-test-") as folder:
            app = Path(folder)
            (app / "Contents").mkdir()
            with (app / "Contents/Info.plist").open("wb") as stream:
                plistlib.dump(bundle_plist(), stream)
            result = subprocess.run(
                [sys.executable, "-S", str(SCRIPT), "--app", str(app)],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_the_source_imports_markdown(self):
        package.check_bundle(bundle_plist())

    def test_missing_markdown_import_is_rejected(self):
        plist = bundle_plist()
        plist["UTImportedTypeDeclarations"] = [
            item for item in plist["UTImportedTypeDeclarations"]
            if item["UTTypeIdentifier"] != package.MARKDOWN_TYPE
        ]
        with self.assertRaisesRegex(ValueError, "does not import"):
            package.check_bundle(plist)

    def test_a_handler_that_takes_over_markdown_is_rejected(self):
        # Owner or Default would make the app the user's Markdown app at install time.
        for rank in ("Owner", "Default", None):
            plist = bundle_plist()
            if rank is None:
                del plist["CFBundleDocumentTypes"][0]["LSHandlerRank"]
            else:
                plist["CFBundleDocumentTypes"][0]["LSHandlerRank"] = rank
            with self.subTest(rank=rank), self.assertRaisesRegex(ValueError, "without taking over"):
                package.check_bundle(plist)

    def test_markdown_extensions_mime_and_conformance_are_required(self):
        for field in ("public.filename-extension", "public.mime-type", "conformance"):
            plist = copy.deepcopy(bundle_plist())
            markdown = next(item for item in plist["UTImportedTypeDeclarations"] if item["UTTypeIdentifier"] == package.MARKDOWN_TYPE)
            if field == "conformance":
                markdown["UTTypeConformsTo"] = []
            else:
                markdown["UTTypeTagSpecification"][field] = []
            with self.subTest(field=field), self.assertRaises(ValueError):
                package.check_bundle(plist)


@unittest.skipIf(FINDER_PACKAGES, FINDER_PACKAGES)
class ImageTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory(prefix="zettelblock-package-test-")
        self.addCleanup(self.folder.cleanup)
        self.root = Path(self.folder.name)
        with (APP / "tauri.macos.conf.json").open(encoding="utf-8") as stream:
            self.config = json.load(stream)
        self.layout = self.config["bundle"]["macOS"]["dmg"]
        self.background = ".background/" + Path(self.layout["background"]).name
        (self.root / ".background").mkdir()
        (self.root / self.background).write_bytes(b"image")
        (self.root / "Zettelblock.app").mkdir()
        # Only the link check needs platform privileges. Finder records use real files.
        self.link_patch = mock.patch.object(package, "check_applications_link")
        self.link_patch.start()
        self.addCleanup(self.link_patch.stop)
        self.write_records(self.valid_records())

    def background_alias(self, path=None, kind=0, filename=None):
        path = self.background if path is None else path
        date = datetime.datetime(2020, 1, 1, tzinfo=datetime.timezone.utc)
        volume = VolumeInfo("Zettelblock", date, b"H+", 0, 0, b"\0\0", posix_path="/Volumes/Zettelblock")
        target = TargetInfo(
            kind, filename or Path(path).name, 10, 11, date, b"\0\0\0\0", b"PNGf",
            posix_path=path,
        )
        return Alias(volume=volume, target=target).to_bytes()

    def valid_records(self):
        size = self.layout["windowSize"]
        return {
            (".", "bwsp"): {"WindowBounds": "{{100, 200}, {%d, %d}}" % (size["width"], size["height"])},
            (".", "icvp"): {
                "iconSize": 128.0, "backgroundType": 2,
                "backgroundImageAlias": self.background_alias(),
            },
            (".", "vstl"): ("type", b"icnv"),
            ("Zettelblock.app", "Iloc"): tuple(self.layout["appPosition"][axis] for axis in ("x", "y")),
            ("Applications", "Iloc"): tuple(self.layout["applicationFolderPosition"][axis] for axis in ("x", "y")),
        }

    def write_records(self, records, bookmark=None):
        with DSStore.open(str(self.root / ".DS_Store"), "w+") as store:
            for (name, code), value in records.items():
                store[name][code] = value
            if bookmark is not None:
                store.insert(DSStoreEntry(".", b"pBBk", b"blob", bookmark))

    def test_native_optional_bookmark_and_implicit_icon_view_are_accepted(self):
        records = self.valid_records()
        del records[(".", "vstl")]
        bookmark = struct.pack("<4sIII", b"book", 32, 0, 16)
        with self.assertRaisesRegex(ValueError, "bookmark file .truncated"):
            codecs[b"pBBk"].decode(bookmark)
        self.write_records(records, bookmark=bookmark)
        before = codecs.copy()
        metadata = (self.root / ".DS_Store").read_bytes()
        package.check_image(self.root)
        self.assertEqual(codecs, before)
        self.assertEqual((self.root / ".DS_Store").read_bytes(), metadata)

    def test_optional_bookmark_does_not_hide_missing_required_records(self):
        native = self.valid_records()
        del native[(".", "vstl")]
        bookmark = struct.pack("<4sIII", b"book", 32, 0, 16)
        for key in native:
            with self.subTest(record=key):
                records = copy.deepcopy(native)
                del records[key]
                self.write_records(records, bookmark=bookmark)
                before = codecs.copy()
                with self.assertRaisesRegex(ValueError, f"missing {key[0]}/{key[1]}"):
                    package.check_image(self.root)
                self.assertEqual(codecs, before)

    def test_optional_bookmark_does_not_hide_wrong_required_values(self):
        bookmark = struct.pack("<4sIII", b"book", 32, 0, 16)
        for field, value, message in (
            ("iconSize", 64.0, "128-point icons"),
            ("backgroundType", 1, "background type"),
            ("backgroundImageAlias", self.background_alias(".background/wrong.png"), "background alias"),
        ):
            with self.subTest(field=field):
                records = self.valid_records()
                records[(".", "icvp")][field] = value
                self.write_records(records, bookmark=bookmark)
                with self.assertRaisesRegex(ValueError, message):
                    package.check_image(self.root)

    def test_optional_bookmark_does_not_hide_an_explicit_wrong_view(self):
        records = self.valid_records()
        records[(".", "vstl")] = ("type", b"lsvw")
        self.write_records(records, bookmark=struct.pack("<4sIII", b"book", 32, 0, 16))
        with self.assertRaisesRegex(ValueError, "must open in icon view"):
            package.check_image(self.root)

    def test_malformed_required_plist_still_fails_and_restores_codecs(self):
        entries = [
            DSStoreEntry(".", b"icvp", b"blob", b"not a plist"),
            DSStoreEntry(".", b"pBBk", b"blob", struct.pack("<4sIII", b"book", 32, 0, 16)),
        ]
        with DSStore.open(str(self.root / ".DS_Store"), "w+", initial_entries=entries):
            pass
        before = codecs.copy()
        with self.assertRaisesRegex(ValueError, "no valid Finder layout metadata"):
            package.check_image(self.root)
        self.assertEqual(codecs, before)

    def test_complete_image_fixture_is_accepted_without_changing_metadata(self):
        try:
            (self.root / "Applications").symlink_to("/Applications", target_is_directory=True)
        except OSError as error:
            if sys.platform == "win32" and error.winerror == 1314:
                self.skipTest("Creating a symbolic link requires Windows developer mode or elevation.")
            raise
        self.link_patch.stop()
        metadata = self.root / ".DS_Store"
        before = metadata.read_bytes()
        package.check_image(self.root)
        self.assertEqual(metadata.read_bytes(), before)

    def test_layout_comes_from_the_macos_config(self):
        self.layout["windowSize"] = {"width": 700, "height": 450}
        self.layout["appPosition"] = {"x": 200, "y": 180}
        self.layout["applicationFolderPosition"] = {"x": 500, "y": 180}
        self.layout["background"] = "installer/dmg/other.png"
        self.background = ".background/other.png"
        (self.root / self.background).write_bytes(b"other image")
        config = self.root / "config-macos.json"
        config.write_text(json.dumps(self.config), encoding="utf-8")
        self.write_records(self.valid_records())
        package.check_image(self.root, config_macos=config)
        with self.assertRaises(ValueError):
            package.check_image(self.root)

    def test_background_without_finder_metadata_is_rejected(self):
        (self.root / ".DS_Store").unlink()
        with self.assertRaisesRegex(ValueError, "Finder layout"):
            package.check_image(self.root)

    def test_invalid_finder_metadata_is_rejected(self):
        for content in (b"not Finder metadata", b"\x00\x00\x00\x01Bud1"):
            with self.subTest(content=content):
                (self.root / ".DS_Store").write_bytes(content)
                with self.assertRaisesRegex(ValueError, "Finder layout"):
                    package.check_image(self.root)

    def test_missing_layout_records_are_rejected(self):
        required = self.valid_records()
        del required[(".", "vstl")]
        for key in required:
            with self.subTest(record=key):
                records = self.valid_records()
                del records[key]
                self.write_records(records)
                with self.assertRaisesRegex(ValueError, "Finder layout"):
                    package.check_image(self.root)

    def test_wrong_layout_records_are_rejected(self):
        size = self.layout["windowSize"]
        for key, value in (
            ((".", "bwsp"), {"WindowBounds": "{{100, 200}, {%d, %d}}" % (size["width"] + 1, size["height"])}),
            ((".", "bwsp"), {"WindowBounds": "{{100, 200}, {%d, %d}}" % (size["width"], size["height"] + 1)}),
            ((".", "bwsp"), {"WindowBounds": "not bounds"}),
            ((".", "bwsp"), {}),
            ((".", "vstl"), ("type", b"lsvw")),
            (("Zettelblock.app", "Iloc"), (1, 2)),
            (("Applications", "Iloc"), (3, 4)),
        ):
            with self.subTest(record=key, value=value):
                records = self.valid_records()
                records[key] = value
                self.write_records(records)
                with self.assertRaisesRegex(ValueError, "Finder layout"):
                    package.check_image(self.root)

    def test_wrong_icon_size_is_rejected(self):
        for size in (64.0, "128"):
            with self.subTest(size=size):
                records = self.valid_records()
                records[(".", "icvp")]["iconSize"] = size
                self.write_records(records)
                with self.assertRaisesRegex(ValueError, "128-point icons"):
                    package.check_image(self.root)

    def test_missing_icon_view_fields_are_rejected(self):
        for field in ("iconSize", "backgroundType", "backgroundImageAlias"):
            with self.subTest(field=field):
                records = self.valid_records()
                del records[(".", "icvp")][field]
                self.write_records(records)
                with self.assertRaisesRegex(ValueError, "Finder layout"):
                    package.check_image(self.root)

    def test_background_must_be_a_picture(self):
        for background_type in (0, 1, 3):
            with self.subTest(background_type=background_type):
                records = self.valid_records()
                records[(".", "icvp")]["backgroundType"] = background_type
                self.write_records(records)
                with self.assertRaisesRegex(ValueError, "background type"):
                    package.check_image(self.root)

    def test_background_alias_must_target_the_configured_image(self):
        for alias in (
            self.background_alias(".background/wrong.png"),
            self.background_alias("elsewhere/" + Path(self.background).name),
            self.background_alias("/private/tmp/dmg-build/" + self.background),
            self.background_alias("../" + self.background),
            self.background_alias(kind=1),
            self.background_alias(filename="wrong.png"),
            b"not an alias",
        ):
            with self.subTest(alias=alias):
                records = self.valid_records()
                records[(".", "icvp")]["backgroundImageAlias"] = alias
                self.write_records(records)
                with self.assertRaisesRegex(ValueError, "background alias"):
                    package.check_image(self.root)

    def test_volume_relative_alias_may_have_a_leading_slash(self):
        records = self.valid_records()
        records[(".", "icvp")]["backgroundImageAlias"] = self.background_alias("/" + self.background)
        self.write_records(records)
        package.check_image(self.root)

    def test_missing_or_empty_background_is_rejected(self):
        background = self.root / self.background
        background.write_bytes(b"")
        with self.assertRaisesRegex(ValueError, "background is missing or empty"):
            package.check_image(self.root)
        background.unlink()
        with self.assertRaisesRegex(ValueError, "background is missing or empty"):
            package.check_image(self.root)

    def test_missing_app_is_rejected(self):
        (self.root / "Zettelblock.app").rmdir()
        with self.assertRaisesRegex(ValueError, "does not contain Zettelblock.app"):
            package.check_image(self.root)


class ApplicationsLinkTests(unittest.TestCase):
    def test_missing_or_wrong_applications_link_is_rejected(self):
        for is_link, target in ((False, "/Applications"), (True, "/wrong")):
            with self.subTest(is_link=is_link, target=target):
                link = mock.Mock()
                link.is_symlink.return_value = is_link
                link.readlink.return_value = Path(target)
                with self.assertRaisesRegex(ValueError, "Applications link"):
                    package.check_applications_link(link)

    def test_applications_link_is_accepted(self):
        link = mock.Mock()
        link.is_symlink.return_value = True
        link.readlink.return_value = Path("/Applications")
        package.check_applications_link(link)


if __name__ == "__main__":
    unittest.main()
