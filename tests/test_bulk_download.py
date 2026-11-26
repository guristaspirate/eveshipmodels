"""Exercise bulk resume, integrity, filtering and preparation failures without game downloads."""
from contextlib import redirect_stdout
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from scripts.download_all import ApiError,Client,download_batch,model_filename,output_lock,prepare,save_model
from server import workspace_lock


class FakeClient:
    def __init__(self):
        self.payload=b'Binary download fixture; not a game model'
        self.model=dict(bytes=len(self.payload),sha256=hashlib.sha256(self.payload).hexdigest())
        self.ships=[dict(typeId=i,name=f'Ship {i}',status='ready' if i==1 else 'not_prepared',published=i!=4) for i in range(1,5)]
        self.ships[2]['preparation']=dict(status='unsupported',reason='Pattern adapter needed')
        self.posts=[];self.downloads=[];self.fail_status='failed'

    def json(self,path,method='GET'):
        if path=='/api/catalog':return dict(ships=self.ships)
        ship_id=int(path.split('/')[3])
        if method=='POST':
            self.posts.append(ship_id)
            return dict(id=str(ship_id),status='queued')
        model=self.model if ship_id==1 or ship_id==4 and ship_id in self.posts else None
        job=dict(id=str(ship_id),status=self.fail_status,message='Unsupported mesh layout') if ship_id==2 and ship_id in self.posts else None
        return dict(model=model,job=job)

    def open(self,path):
        self.downloads.append(int(path.split('/')[3]))
        return io.BytesIO(self.payload)


class BulkDownloadTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.output=Path(self.temp.name)
        self.client=FakeClient()
        self.quiet=redirect_stdout(io.StringIO());self.quiet.__enter__()

    def tearDown(self):
        self.quiet.__exit__(None,None,None);self.temp.cleanup()

    def test_failed_ship_does_not_stop_other_exports_and_report(self):
        self.assertEqual(download_batch(self.client,self.output,poll_interval=0),2)
        self.assertEqual(set(self.client.downloads),{1,4})
        report=json.loads((self.output/'download-report.json').read_text())
        self.assertEqual(report['lastRun'],dict(downloaded=2,existing=0,failed=1,skipped=1,selected=4))
        self.assertEqual(report['ships']['2']['reason'],'Unsupported mesh layout')
        self.assertNotIn(3,self.client.posts)

    def test_resume_checks_files_and_retries_failures_only_when_requested(self):
        download_batch(self.client,self.output,poll_interval=0)
        self.client.posts.clear();self.client.downloads.clear()
        download_batch(self.client,self.output,poll_interval=0)
        self.assertNotIn(2,self.client.posts)
        self.assertEqual(self.client.downloads,[])
        download_batch(self.client,self.output,poll_interval=0,retry_failed=True)
        self.assertIn(2,self.client.posts)

    def test_failed_integrity_check_preserves_existing_file_and_removes_partial(self):
        ship=self.client.ships[0];target=self.output/model_filename(ship)
        target.write_bytes(b'Previous export')
        self.client.payload=b'corrupt'
        with self.assertRaisesRegex(ValueError,'SHA-256'):save_model(self.client,ship,self.client.model,self.output)
        self.assertEqual(target.read_bytes(),b'Previous export')
        self.assertEqual(list(self.output.glob('*.part')),[])

    def test_ready_only_never_queues_unprepared_or_stale_models(self):
        download_batch(self.client,self.output,ready_only=True,poll_interval=0)
        self.assertEqual(self.client.posts,[])
        self.client.ships[1]['status']='ready'
        download_batch(self.client,self.output,ready_only=True,poll_interval=0)
        self.assertEqual(self.client.posts,[])

    def test_published_and_type_filters_and_missing_ids(self):
        download_batch(self.client,self.output,published_only=True,type_ids=[1,4],poll_interval=0)
        self.assertEqual(self.client.downloads,[1])
        self.assertEqual(self.client.posts,[])
        with self.assertRaisesRegex(ValueError,'absent'):download_batch(self.client,self.output,type_ids=[999])

    def test_preparation_deadline_and_full_queue_retry(self):
        self.client.fail_status='running'
        with patch('scripts.download_all.time.monotonic',side_effect=[0,2]):
            with self.assertRaises(TimeoutError):prepare(self.client,self.client.ships[1],1,0)
        original=self.client.json
        def request(path,method='GET'):
            if method=='POST' and not self.client.posts:
                self.client.posts.append('full')
                raise ApiError(429,'Queue full')
            return original(path,method)
        self.client.posts.clear();self.client.json=request
        self.assertEqual(prepare(self.client,self.client.ships[3],10,0),self.client.model)

    def test_paths_and_api_are_local_and_locks_prevent_concurrent_writers(self):
        self.assertEqual(model_filename(dict(typeId=42,name='../../Ship / unsafe')),'42-Ship-unsafe.glb')
        for url in ('https://example.com','http://127.0.0.1/path','http://user@localhost:8766','http://localhost:8766/?x=1'):
            with self.assertRaises(ValueError):Client(url)
        with output_lock(self.output):
            with self.assertRaises(ValueError):
                with output_lock(self.output):pass
        with workspace_lock(self.output):
            with self.assertRaises(RuntimeError):
                with workspace_lock(self.output):pass
        with workspace_lock(self.output):pass
