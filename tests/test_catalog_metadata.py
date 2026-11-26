"""Publication is descriptive metadata, not proof that model assets are missing."""
import unittest
from scripts.catalog_metadata import preparation_status


class PreparationMetadataTests(unittest.TestCase):
    def test_legacy_type_with_graphics_can_be_attempted(self):
        result=preparation_status(dict(published=False,graphic_id=1966),dict(sof_dna='mf5_t2a:boundlesscreation:minmatar'))
        self.assertEqual(result['status'],'unverified')

    def test_missing_graphics_and_missing_assembly_are_distinct(self):
        self.assertIn('graphics',preparation_status({}, {})['reason'])
        self.assertIn('assembly',preparation_status(dict(graphic_id=1), {})['reason'])

    def test_pattern_overrides_report_adapter_requirement(self):
        result=preparation_status(dict(graphic_id=1),dict(sof_dna='hull:faction:race:pattern?one;two'))
        self.assertEqual(result['status'],'unsupported')
        self.assertIn('pattern',result['reason'])

    def test_reference_alone_does_not_claim_conversion_support(self):
        result=preparation_status(dict(graphic_id=1,published=True),dict(sof_dna='hull:faction:race'))
        self.assertEqual(result['status'],'unverified')
        self.assertIn('checked during preparation',result['reason'])
