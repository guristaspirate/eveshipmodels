"""Test cache discovery and client-build selection without touching a real game install."""
from pathlib import Path
import tempfile
import unittest
from scripts.setup import discover_cache,resolve_installation


class SetupTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.home=Path(self.temp.name).resolve()
        self.cache=self.home/'Library/Application Support/EVE Online/SharedCache'
        self.build_dir=self.cache/'tq/EVE.app/Contents/Resources/build'
        self.build_dir.mkdir(parents=True)
        (self.build_dir/'resfileindex.txt').write_text('fixture')
        (self.build_dir/'start.ini').write_text('[main]\nbuild = 12345\n')
        (self.cache/'ResFiles').mkdir()

    def tearDown(self):self.temp.cleanup()

    def test_discovers_standard_mac_cache_and_matching_build(self):
        self.assertEqual(discover_cache(self.home),self.cache)
        index,resources,build=resolve_installation(self.cache)
        self.assertEqual(index,self.build_dir/'resfileindex.txt')
        self.assertEqual(resources,self.cache/'ResFiles')
        self.assertEqual(build,12345)

    def test_custom_layout_and_explicit_build(self):
        custom=self.home/'custom-index.txt';custom.write_text('fixture')
        self.assertEqual(resolve_installation(self.cache,custom,67890),(custom,self.cache/'ResFiles',67890))

    def test_missing_installation_is_actionable(self):
        self.assertIsNone(discover_cache(self.home/'missing'))
        with self.assertRaisesRegex(ValueError,'resource index not found'):resolve_installation(self.home/'missing')
        with self.assertRaisesRegex(ValueError,'positive'):resolve_installation(self.cache,build=0)

    def test_missing_build_is_not_guessed(self):
        (self.build_dir/'start.ini').unlink()
        with self.assertRaisesRegex(ValueError,'--build'):resolve_installation(self.cache)
