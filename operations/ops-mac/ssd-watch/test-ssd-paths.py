import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('ssd_paths',Path(__file__).with_name('ssd-paths.py'))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
# All volume identities/readers below are fixtures. A unit test must not probe
# the CI runner's physical drives before it can exercise those fixtures.
TEST_ROOT = tempfile.gettempdir()
class StorageTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir=TEST_ROOT, prefix='ssd-path-test-')
        self.root=Path(self.tmp.name)
        (self.root/'SSD-IDENTITY.txt').write_text('SSD2\n')
        self.uuid=m.VOLUMES['ssd2_work'][0]
        self.info={'VolumeUUID':self.uuid,'Internal':False,'MountPoint':str(self.root),'WritableVolume':True,'DeviceNode':'/dev/test'}
    def tearDown(self):self.tmp.cleanup()
    def check_info(self,info=None,reader=None):
        i=info or self.info
        return m.validate(i,self.uuid,'SSD2',info_reader=reader or (lambda p:i))
    def test_verified_external(self):self.assertTrue(self.check_info()['usable'])
    def test_internal_identity_symlink_cannot_pass(self):
        with self.assertRaisesRegex(ValueError,'external'):self.check_info(dict(self.info,Internal=True))
    def test_uuid_mismatch(self):
        with self.assertRaisesRegex(ValueError,'UUID'):self.check_info(dict(self.info,VolumeUUID='wrong'))
    def test_unmounted(self):
        with self.assertRaisesRegex(ValueError,'mounted'):self.check_info(dict(self.info,MountPoint=''))
    def test_wrong_identity(self):
        (self.root/'SSD-IDENTITY.txt').write_text('SSD1\n')
        with self.assertRaisesRegex(ValueError,'identity'):self.check_info()
    def test_nested_internal_destination(self):
        with self.assertRaisesRegex(ValueError,'destination'):self.check_info(reader=lambda p:dict(self.info,Internal=True))
    def test_read_only(self):
        with self.assertRaisesRegex(ValueError,'writable'):self.check_info(dict(self.info,WritableVolume=False))
    def test_full(self):
        with patch.object(m.shutil,'disk_usage',return_value=type('Usage',(),{'free':0})()):
            with self.assertRaisesRegex(ValueError,'free'):self.check_info()
    def test_ssd1_missing_ssd2_selected(self):
        d={k:{'usable':False} for k in m.VOLUMES}
        d['ssd2_work']={'usable':True,'path':'ssd2'}
        self.assertEqual(m.choose(d,'work'),'ssd2')
    def test_ssd2_missing_external_fallback(self):
        d={k:{'usable':False} for k in m.VOLUMES}
        d['ssd1_shared']={'usable':True,'path':'ssd1'}
        self.assertEqual(m.choose(d,'work'),'ssd1')
    def test_both_missing_stop(self):
        with self.assertRaises(ValueError):m.choose({k:{'usable':False} for k in m.VOLUMES},'work')
    def test_missing_archive_does_not_select_work(self):
        d={k:{'usable':False} for k in m.VOLUMES};d['ssd2_work']={'usable':True,'path':'work'}
        with self.assertRaises(ValueError):m.choose(d,'archives')
if __name__=='__main__':unittest.main()
