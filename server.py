"""Loopback-only EVE model catalogue, bounded extraction queue and asset downloads."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import fcntl
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import argparse
import hashlib
import html
import json
import mimetypes
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading
import time
from urllib.parse import parse_qs, unquote, urlsplit
import urllib.request
import uuid
import zipfile

ROOT=Path(__file__).resolve().parent
DATA=ROOT/'data'
MAX_QUEUE=8
MAX_BUNDLE_BYTES=512*1024*1024


@contextmanager
def workspace_lock(data=DATA):
    data.mkdir(parents=True,exist_ok=True)
    with (data/'server.lock').open('a') as lock:
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise RuntimeError('Another app or bulk downloader is using this workspace. Stop it, or connect the downloader with --server http://127.0.0.1:8766.') from error
        yield


class ApiError(Exception):
    def __init__(self,status,message):
        super().__init__(message)
        self.status=status


def atomic_json(path,value):
    path.parent.mkdir(parents=True,exist_ok=True)
    temp=path.with_suffix('.tmp')
    temp.write_text(json.dumps(value,indent=2)+'\n')
    temp.replace(path)


def safe_asset(root,relative):
    candidate=(root/relative).resolve()
    if not candidate.is_relative_to(root.resolve()) or not candidate.is_file():
        raise ApiError(404,'File not found')
    return candidate


def parse_type_id(value):
    if not re.fullmatch(r'[1-9][0-9]{0,8}',str(value)):
        raise ApiError(400,'Invalid ship type ID')
    return int(value)


class Library:
    def __init__(self,data=DATA):
        self.data=data
        self.catalog=json.loads((data/'catalog.json').read_text())
        self.ships={s['typeId']:s for s in self.catalog['ships']}
        self.lock=threading.RLock()
        self.executor=ThreadPoolExecutor(max_workers=1,thread_name_prefix='eve-extraction')
        self.jobs={}
        self.processes={}
        self.details_cache={}
        self.library_path=data/'library.json'
        self.ready=json.loads(self.library_path.read_text()) if self.library_path.is_file() else {}
        for key in list(self.ready):
            if not (data/'models'/key/'model.glb').is_file():
                del self.ready[key]

    def require_ship(self,type_id):
        if type_id not in self.ships:
            raise ApiError(404,'Ship is not in the catalogue')
        return self.ships[type_id]

    def current_job(self,type_id):
        jobs=[j for j in self.jobs.values() if j['typeId']==type_id]
        return dict(jobs[-1]) if jobs else None

    def catalog_state(self):
        with self.lock:
            return dict(source=self.catalog['source'],syncedAt=self.catalog['syncedAt'],groups=self.catalog['groups'],
                ships=[dict(s,status='ready' if str(s['typeId']) in self.ready else 'not_prepared',job=self.current_job(s['typeId'])) for s in self.catalog['ships']],
                readyCount=len(self.ready),queue=[dict(j) for j in self.jobs.values() if j['status'] in ('queued','running')])

    def detail(self,type_id):
        ship=self.require_ship(type_id)
        with self.lock:
            return dict(ship,model=self.ready.get(str(type_id)),job=self.current_job(type_id))

    def enqueue(self,type_id):
        ship=self.require_ship(type_id)
        with self.lock:
            if str(type_id) in self.ready:
                return dict(status='ready',typeId=type_id)
            if not (self.data/'resource-index.json').is_file():
                raise ApiError(409,'EVE cache is not configured. Run python3 scripts/setup.py, then restart the app.')
            preparation=ship.get('preparation',{})
            if preparation.get('status') in ('unavailable','unsupported'):
                raise ApiError(409,preparation['reason'])
            existing=self.current_job(type_id)
            if existing and existing['status'] in ('queued','running'):
                return existing
            if sum(j['status'] in ('queued','running') for j in self.jobs.values())>=MAX_QUEUE:
                raise ApiError(429,'The extraction queue is full. Wait for a ship to finish.')
            job=dict(id=uuid.uuid4().hex,typeId=type_id,status='queued',message='Waiting in queue',createdAt=time.time())
            self.jobs[job['id']]=job
            self.executor.submit(self.extract,job['id'])
            return dict(job)

    def extract(self,job_id):
        with self.lock:
            job=self.jobs[job_id]
            if job['status']=='cancelled':
                return
            job.update(status='running',message='Starting native extraction')
            job_snapshot=dict(job)
        directory=self.data/'jobs'/job_id
        directory.mkdir(parents=True,exist_ok=True)
        config=dict(typeId=job_snapshot['typeId'],indexPath=str(self.data/'resource-index.json'),cacheRoot=str(self.data/'cache/ResFiles'),outputRoot=str(directory))
        atomic_json(directory/'job.json',config)
        process=None
        timer=None
        try:
            process=subprocess.Popen(['node','--max-old-space-size=1536',str(ROOT/'extract.mjs'),str(directory/'job.json')],cwd=ROOT,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,bufsize=1)
            with self.lock:
                self.processes[job_id]=process
                if job['status']=='cancelled':
                    process.kill()
                    return
            def timeout():
                if process.poll() is None:
                    process.kill()
            timer=threading.Timer(600,timeout)
            timer.daemon=True
            timer.start()
            completed=False
            with (directory/'worker.log').open('w') as log:
                for line in process.stdout:
                    log.write(line)
                    try:
                        event=json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    with self.lock:
                        if job['status']=='cancelled':
                            continue
                        if event.get('event')=='progress':
                            job['message']=str(event.get('message','Preparing model'))[:400]
                        elif event.get('event')=='failed':
                            raise RuntimeError(str(event.get('message','Extraction failed'))[:600])
                        elif event.get('event')=='complete':
                            completed=True
            code=process.wait(timeout=5)
            timer.cancel()
            with self.lock:
                if job['status']=='cancelled':
                    return
                if code or not completed:
                    raise RuntimeError('The native worker stopped or exceeded its time/memory budget. No incomplete model was added.')
                manifest=json.loads((directory/'manifest.json').read_text())
                if manifest['typeId']!=job['typeId'] or manifest['validation']['errors']:
                    raise RuntimeError('Model identity or validation failed')
                model=directory/'model.glb'
                if hashlib.sha256(model.read_bytes()).hexdigest()!=manifest['sha256']:
                    raise RuntimeError('Export digest mismatch')
                target=self.data/'models'/str(job['typeId'])
                target.parent.mkdir(exist_ok=True)
                if target.exists():
                    raise RuntimeError('A model already exists; existing files were preserved')
                directory.rename(target)
                self.ready[str(job['typeId'])]=manifest
                atomic_json(self.library_path,self.ready)
                job.update(status='complete',message='Model is ready to view and download')
        except Exception as error:
            with self.lock:
                if job['status']!='cancelled':
                    job.update(status='failed',message=str(error)[:600])
            if process and process.poll() is None:
                process.kill()
        finally:
            if timer:
                timer.cancel()
            if process:
                if process.poll() is None:
                    process.kill()
                process.wait()
                if process.stdout:
                    process.stdout.close()
            with self.lock:
                self.processes.pop(job_id,None)
                job['finishedAt']=time.time()

    def cancel(self,job_id):
        with self.lock:
            if job_id not in self.jobs:
                raise ApiError(404,'Job not found')
            job=self.jobs[job_id]
            if job['status'] in ('queued','running'):
                job.update(status='cancelled',message='Preparation cancelled')
                process=self.processes.get(job_id)
                if process and process.poll() is None:
                    process.kill()
            return dict(job)

    def model_root(self,type_id):
        self.require_ship(type_id)
        with self.lock:
            if str(type_id) not in self.ready:
                raise ApiError(409,'Prepare this model first')
        return self.data/'models'/str(type_id)


class Handler(BaseHTTPRequestHandler):
    server_version='EVEModelLibrary/0.1'

    def log_message(self,fmt,*args):
        if args and str(args[0]).startswith('GET /api/catalog'):
            return
        super().log_message(fmt,*args)

    def check_host(self):
        valid={f'127.0.0.1:{self.server.server_port}',f'localhost:{self.server.server_port}'}
        if self.headers.get('Host') not in valid:
            raise ApiError(403,'This app accepts local requests only')

    def headers_common(self):
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('X-Frame-Options','DENY')
        self.send_header('Cache-Control','no-cache')

    def json(self,value,status=200):
        data=json.dumps(value).encode()
        self.send_response(status)
        self.headers_common()
        self.send_header('Content-Type','application/json; charset=utf-8')
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def send_file(self,path,download=None):
        size=path.stat().st_size
        mime='model/gltf-binary' if path.suffix=='.glb' else mimetypes.guess_type(path.name)[0] or 'application/octet-stream'
        if path.suffix=='.mjs':mime='text/javascript'
        self.send_response(200)
        self.headers_common()
        self.send_header('Content-Type',mime)
        self.send_header('Content-Length',str(size))
        if download:
            self.send_header('Content-Disposition',f'attachment; filename="{download}"')
        self.end_headers()
        with path.open('rb') as stream:
            shutil.copyfileobj(stream,self.wfile,1024*1024)

    def do_GET(self):
        try:
            self.check_host()
            url=urlsplit(self.path)
            path=unquote(url.path)
            if path=='/api/catalog':
                return self.json(self.server.library.catalog_state())
            if path=='/api/health':
                return self.json(dict(ok=True,mode='local',node=shutil.which('node') is not None))
            match=re.fullmatch(r'/api/ships/([^/]+)(?:/(model|files)(?:/(.*))?)?',path)
            if match:
                type_id=parse_type_id(match[1])
                if match[2] is None:
                    return self.json(self.server.library.detail(type_id))
                root=self.server.library.model_root(type_id)
                if match[2]=='model':
                    return self.send_file(root/'model.glb',f'eve-ship-{type_id}.glb' if 'download' in parse_qs(url.query) else None)
                relative=match[3] or ''
                if not relative.startswith(('textures/','materials/')) or not relative.endswith('.png'):
                    raise ApiError(404,'Texture not found')
                return self.send_file(safe_asset(root,relative))
            if path=='/api/library.zip':
                return self.download_library()
            if path.startswith('/vendor/'):
                relative=path.removeprefix('/vendor/')
                if not relative.endswith('.js'):
                    raise ApiError(404,'Module not found')
                return self.send_file(safe_asset(ROOT/'node_modules/three',relative))
            if path in ('/','/index.html'):
                return self.send_file(ROOT/'static/index.html')
            if path.startswith('/static/'):
                return self.send_file(safe_asset(ROOT/'static',path.removeprefix('/static/')))
            raise ApiError(404,'Not found')
        except ApiError as error:
            self.json(dict(error=str(error)),error.status)
        except (BrokenPipeError,ConnectionResetError):
            pass
        except Exception:
            self.json(dict(error='The local server could not complete this request.'),500)

    def do_POST(self):
        try:
            self.check_host()
            origin=self.headers.get('Origin')
            if origin and origin not in {f'http://127.0.0.1:{self.server.server_port}',f'http://localhost:{self.server.server_port}'}:
                raise ApiError(403,'Cross-origin writes are not allowed')
            if self.headers.get('Content-Type','').split(';')[0]!='application/json':
                raise ApiError(415,'Expected a JSON request')
            try:
                length=int(self.headers.get('Content-Length','0'))
            except ValueError:
                raise ApiError(400,'Invalid request length')
            if length<0 or length>1024:
                raise ApiError(413,'Request too large')
            try:
                json.loads(self.rfile.read(length) or b'{}')
            except json.JSONDecodeError:
                raise ApiError(400,'Invalid JSON')
            match=re.fullmatch(r'/api/ships/([^/]+)/prepare',self.path)
            if match:
                return self.json(self.server.library.enqueue(parse_type_id(match[1])),202)
            match=re.fullmatch(r'/api/jobs/([a-f0-9]{32})/cancel',self.path)
            if match:
                return self.json(self.server.library.cancel(match[1]))
            raise ApiError(404,'Not found')
        except ApiError as error:
            self.json(dict(error=str(error)),error.status)
        except Exception:
            self.json(dict(error='The local server could not complete this request.'),500)

    def download_library(self):
        with self.server.library.lock:
            manifests=list(self.server.library.ready.values())
        if not manifests:
            raise ApiError(409,'No models are ready to download')
        if sum(m['bytes'] for m in manifests)>MAX_BUNDLE_BYTES:
            raise ApiError(413,'The library exceeds 512 MiB. Download models individually.')
        with tempfile.TemporaryFile() as stream:
            with zipfile.ZipFile(stream,'w',compression=zipfile.ZIP_STORED,allowZip64=True) as archive:
                for manifest in manifests:
                    root=self.server.library.model_root(manifest['typeId'])
                    name=f'{manifest["typeId"]}-{re.sub(r"[^a-zA-Z0-9_-]","-",manifest["name"])}'
                    archive.write(root/'model.glb',name+'.glb')
                    archive.writestr(name+'-provenance.json',json.dumps(manifest,indent=2))
            size=stream.tell()
            stream.seek(0)
            self.send_response(200)
            self.headers_common()
            self.send_header('Content-Type','application/zip')
            self.send_header('Content-Disposition','attachment; filename="eve-local-model-library.zip"')
            self.send_header('Content-Length',str(size))
            self.end_headers()
            shutil.copyfileobj(stream,self.wfile,1024*1024)


def create_server(port=8766,library=None):
    server=ThreadingHTTPServer(('127.0.0.1',port),Handler)
    server.daemon_threads=True
    server.library=library or Library()
    return server


def run_server(port):
    server=create_server(port)
    print(f'EVE Ship Model Library: http://127.0.0.1:{server.server_port}',flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        with server.library.lock:
            job_ids=list(server.library.jobs)
        for job_id in job_ids:server.library.cancel(job_id)
        server.library.executor.shutdown(wait=True,cancel_futures=True)
        server.server_close()


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port',type=int,default=8766)
    args=parser.parse_args()
    try:
        with workspace_lock():
            run_server(args.port)
    except RuntimeError as error:
        parser.exit(1,f'{error}\n')


if __name__=='__main__':main()
