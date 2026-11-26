"""Exercise the local API's queue, serving boundaries, downloads and write protection."""
from concurrent.futures import Future
from http.client import HTTPConnection
import io
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import server


class CapturingExecutor:
    def __init__(self):self.calls=[]
    def submit(self,*args):self.calls.append(args);return Future()
    def shutdown(self,**kwargs):pass


class FixtureTestCase(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.root=Path(self.temp.name)
        catalog=dict(source='Test metadata fixture',syncedAt='2026-11-26',groups=[dict(id=25,name='Frigate')],ships=[dict(typeId=i,name=f'Test entry {i}',groupId=25,group='Frigate') for i in range(1,12)])
        (self.root/'catalog.json').write_text(json.dumps(catalog))
        (self.root/'resource-index.json').write_text('{}')
        self.library=server.Library(self.root)
        self.library.executor.shutdown(wait=False)
        self.library.executor=CapturingExecutor()

    def tearDown(self):self.temp.cleanup()


class LibraryTests(FixtureTestCase):
    def test_fresh_library_starts_empty_without_external_seed_files(self):
        self.assertEqual(self.library.ready,{})
        self.assertEqual(self.library.catalog_state()['readyCount'],0)

    def test_missing_cache_configuration_does_not_launch_worker(self):
        (self.root/'resource-index.json').unlink()
        with self.assertRaises(server.ApiError) as error:self.library.enqueue(1)
        self.assertEqual(error.exception.status,409)
        self.assertIn('scripts/setup.py',str(error.exception))
        self.assertEqual(len(self.library.executor.calls),0)

    def test_preflight_blocks_known_missing_or_unsupported_models(self):
        for status in ('unavailable','unsupported'):
            self.library.ships[1]['preparation']=dict(status=status,reason='Specific model limitation')
            with self.assertRaises(server.ApiError) as error:self.library.enqueue(1)
            self.assertEqual(error.exception.status,409)
            self.assertEqual(str(error.exception),'Specific model limitation')
        self.assertEqual(len(self.library.executor.calls),0)

    def test_unpublished_type_with_a_model_reference_is_not_blocked(self):
        self.library.ships[1].update(published=False,preparation=dict(status='unverified'))
        self.assertEqual(self.library.enqueue(1)['status'],'queued')

    def test_type_id_validation(self):
        self.assertEqual(server.parse_type_id('587'),587)
        for bad in ['0','-1','../587','587;whoami','1.0','9999999999','abc']:
            with self.subTest(value=bad),self.assertRaises(server.ApiError):server.parse_type_id(bad)

    def test_queue_deduplicates_and_limits_work(self):
        first=self.library.enqueue(1)
        self.assertEqual(first['id'],self.library.enqueue(1)['id'])
        self.assertEqual(len(self.library.executor.calls),1)
        for i in range(2,9):self.library.enqueue(i)
        with self.assertRaises(server.ApiError) as error:self.library.enqueue(9)
        self.assertEqual(error.exception.status,429)

    def test_cancelled_queued_job_never_starts(self):
        job=self.library.enqueue(1)
        self.library.cancel(job['id'])
        with patch.object(server.subprocess,'Popen') as popen:self.library.extract(job['id'])
        popen.assert_not_called()
        self.assertEqual(self.library.jobs[job['id']]['status'],'cancelled')

    def test_safe_asset_rejects_traversal(self):
        secret=self.root/'secret.png';secret.write_bytes(b'test')
        files=self.root/'models/1';files.mkdir(parents=True)
        with self.assertRaises(server.ApiError):server.safe_asset(files,'../../secret.png')
        link=files/'escape.png';link.symlink_to(secret)
        with self.assertRaises(server.ApiError):server.safe_asset(files,'escape.png')


class HttpTests(FixtureTestCase):
    def setUp(self):
        super().setUp()
        # This fixture tests HTTP byte transport, not real model validity.
        self.payload=b'HTTP transport fixture'
        path=self.root/'models/1';path.mkdir(parents=True)
        (path/'model.glb').write_bytes(self.payload)
        self.library.ready['1']=dict(typeId=1,name='Transport fixture',bytes=len(self.payload))
        self.httpd=server.create_server(0,self.library)
        self.thread=threading.Thread(target=self.httpd.serve_forever,daemon=True);self.thread.start()

    def tearDown(self):
        self.httpd.shutdown();self.httpd.server_close();self.thread.join(timeout=2)
        super().tearDown()

    def request(self,path,method='GET',body=None,headers=None):
        connection=HTTPConnection('127.0.0.1',self.httpd.server_port,timeout=3)
        connection.request(method,path,body=body,headers=headers or {})
        response=connection.getresponse();result=(response.status,dict(response.getheaders()),response.read());connection.close();return result

    def test_catalog_and_model_download(self):
        status,_,body=self.request('/api/catalog');self.assertEqual(status,200)
        self.assertEqual(json.loads(body)['readyCount'],1)
        status,headers,body=self.request('/api/ships/1/model?download=1')
        self.assertEqual(status,200);self.assertEqual(body,self.payload)
        self.assertEqual(headers['Content-Type'],'model/gltf-binary')
        self.assertIn('attachment',headers['Content-Disposition'])

    def test_zip_contains_ready_models_and_provenance(self):
        status,headers,body=self.request('/api/library.zip');self.assertEqual(status,200)
        with zipfile.ZipFile(io.BytesIO(body)) as archive:
            self.assertEqual(len(archive.namelist()),2)
            self.assertEqual(archive.read('1-Transport-fixture.glb'),self.payload)
            self.assertIsNone(archive.testzip())

    def test_unknown_and_unprepared_models_are_not_substituted(self):
        self.assertEqual(self.request('/api/ships/999/model')[0],404)
        self.assertEqual(self.request('/api/ships/2/model')[0],409)

    def test_cross_origin_and_non_json_writes_rejected(self):
        self.assertEqual(self.request('/api/ships/2/prepare','POST','{}',{'Content-Type':'application/json','Origin':'https://unrelated.example'})[0],403)
        self.assertEqual(self.request('/api/ships/2/prepare','POST','type=2',{'Content-Type':'application/x-www-form-urlencoded'})[0],415)
        self.assertEqual(self.request('/api/ships/2/prepare','POST','bad',{'Content-Type':'application/json'})[0],400)
        self.assertEqual(len(self.library.executor.calls),0)

    def test_valid_request_queues_a_job(self):
        status,_,body=self.request('/api/ships/2/prepare','POST','{}',{'Content-Type':'application/json'})
        self.assertEqual(status,202);self.assertEqual(json.loads(body)['typeId'],2)
        self.assertEqual(len(self.library.executor.calls),1)

    def test_host_header_and_paths_are_restricted(self):
        self.assertEqual(self.request('/api/catalog',headers={'Host':'unrelated.example'})[0],403)
        self.assertEqual(self.request('/static/../server.py')[0],404)
        self.assertEqual(self.request('/api/ships/1/files/materials/../../../catalog.json')[0],404)


if __name__=='__main__':unittest.main()
