#!/usr/bin/env python3
"""Prepare catalogue ships sequentially and save verified GLBs, with a resumable report."""
import argparse
from contextlib import contextmanager
from datetime import datetime,timezone
import hashlib
import json
import math
from pathlib import Path
import re
import shutil
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))


class ApiError(Exception):
    def __init__(self,status,message):
        super().__init__(message)
        self.status=status


class ServerUnavailable(Exception):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        return None


class Client:
    def __init__(self,url):
        parsed=urlsplit(url)
        if parsed.scheme!='http' or parsed.hostname not in ('127.0.0.1','localhost') or parsed.username or parsed.password or parsed.path not in ('','/') or parsed.query or parsed.fragment:
            raise ValueError('--server must be a local URL such as http://127.0.0.1:8766')
        self.url=url.rstrip('/')
        self.opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())

    def open(self,path,method='GET'):
        request=urllib.request.Request(self.url+path,data=b'{}' if method=='POST' else None,headers={'Content-Type':'application/json'} if method=='POST' else {},method=method)
        try:
            return self.opener.open(request,timeout=60)
        except urllib.error.HTTPError as error:
            with error:
                try:message=json.loads(error.read(65536)).get('error',str(error))
                except (ValueError,AttributeError):message=str(error)
            raise ApiError(error.code,message) from error
        except (urllib.error.URLError,TimeoutError,ConnectionError) as error:
            raise ServerUnavailable(f'Local server unavailable: {error}') from error

    def json(self,path,method='GET'):
        with self.open(path,method) as response:
            payload=response.read(8*1024*1024+1)
        if len(payload)>8*1024*1024:
            raise ServerUnavailable('Local API response is too large')
        try:return json.loads(payload)
        except ValueError as error:raise ServerUnavailable('Local server returned invalid JSON') from error


def digest(path):
    value=hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda:stream.read(1024*1024),b''):value.update(chunk)
    return value.hexdigest()


def model_filename(ship):
    name=re.sub(r'[^A-Za-z0-9._-]+','-',ship['name']).strip('.-')[:100] or 'ship'
    return f"{ship['typeId']}-{name}.glb"


def save_model(client,ship,model,output):
    target=output/model_filename(ship)
    expected=model['sha256']
    if not re.fullmatch(r'[0-9a-f]{64}',expected) or not isinstance(model['bytes'],int) or model['bytes']<=0:
        raise ValueError('Invalid model manifest')
    if target.is_file() and target.stat().st_size==model['bytes'] and digest(target)==expected:
        return target.name,'existing'
    temporary=None
    try:
        with tempfile.NamedTemporaryFile(dir=output,prefix='.ship-',suffix='.part',delete=False) as stream:
            temporary=Path(stream.name)
            with client.open(f"/api/ships/{ship['typeId']}/model?download=1") as response:
                size=0
                for chunk in iter(lambda:response.read(1024*1024),b''):
                    size+=len(chunk)
                    if size>model['bytes']:raise ValueError('Download exceeds the manifest size')
                    stream.write(chunk)
        if size!=model['bytes'] or digest(temporary)!=expected:
            raise ValueError('Downloaded model failed its size or SHA-256 check')
        temporary.replace(target)
        return target.name,'downloaded'
    finally:
        if temporary is not None:temporary.unlink(missing_ok=True)


def prepare(client,ship,timeout,poll_interval):
    deadline=time.monotonic()+timeout
    detail=client.json(f"/api/ships/{ship['typeId']}")
    if detail['model']:return detail['model']
    while True:
        try:
            job=client.json(f"/api/ships/{ship['typeId']}/prepare",'POST')
            break
        except ApiError as error:
            if error.status!=429:raise
            if time.monotonic()>=deadline:raise TimeoutError('Timed out waiting for a queue slot')
            time.sleep(poll_interval)
    last_message=None
    while True:
        detail=client.json(f"/api/ships/{ship['typeId']}")
        if detail['model']:return detail['model']
        current=detail.get('job')
        if current and current.get('message')!=last_message:
            last_message=current.get('message')
            print(f'  {last_message}',flush=True)
        if current and current.get('id')==job.get('id') and current['status'] in ('failed','cancelled'):
            raise ValueError(current['message'])
        if time.monotonic()>=deadline:
            raise TimeoutError('Timed out waiting for preparation; a shared-server job may still finish in the background')
        time.sleep(poll_interval)


def write_report(path,report):
    report['updatedAt']=datetime.now(timezone.utc).isoformat()
    temporary=path.with_suffix('.tmp')
    temporary.write_text(json.dumps(report,indent=2)+'\n')
    temporary.replace(path)


def download_batch(client,output,*,ready_only=False,published_only=False,retry_failed=False,type_ids=None,limit=None,timeout=1800,poll_interval=2):
    catalog=client.json('/api/catalog')
    ships=[s for s in catalog['ships'] if (not published_only or s.get('published') is not False) and (not type_ids or s['typeId'] in type_ids)]
    if type_ids and set(type_ids)-{s['typeId'] for s in catalog['ships']}:
        raise ValueError('One or more --type-id values are absent from the catalogue')
    ships.sort(key=lambda s:(s['status']!='ready',s['name'].casefold(),s['typeId']))
    if limit is not None:ships=ships[:limit]
    report_path=output/'download-report.json'
    report=json.loads(report_path.read_text()) if report_path.is_file() else dict(version=1,ships={})
    if not isinstance(report,dict) or report.get('version')!=1 or not isinstance(report.get('ships'),dict) or not all(isinstance(entry,dict) for entry in report['ships'].values()):
        raise ValueError('Unrecognized download report; move it aside before starting a new batch')
    counts=dict(downloaded=0,existing=0,skipped=0,failed=0)
    print(f'Processing {len(ships)} entries. Output: {output}',flush=True)
    for index,ship in enumerate(ships,1):
        key=str(ship['typeId']);previous=report['ships'].get(key,{})
        entry=dict(typeId=ship['typeId'],name=ship['name'])
        prefix=f"[{index}/{len(ships)}] {ship['name']} ({key})"
        reason=None
        if ship['status']!='ready':
            preparation=ship.get('preparation',{})
            if preparation.get('status') in ('unsupported','unavailable'):reason=preparation['reason']
            elif ready_only:reason='Not prepared (--ready-only)'
        if reason:
            entry.update(status='skipped',reason=reason)
        elif previous.get('status')=='failed' and not retry_failed and ship['status']!='ready':
            entry.update(previous)
            print(prefix+': previous failure; use --retry-failed to retry',flush=True)
        else:
            entry['status']='preparing'
            report['ships'][key]=entry;write_report(report_path,report)
            print(prefix+': checking/preparing…',flush=True)
            try:
                model=client.json(f"/api/ships/{ship['typeId']}")['model'] if ready_only else prepare(client,ship,timeout,poll_interval)
                if model is None:raise ValueError('Model is no longer prepared; no conversion was started (--ready-only)')
                filename,status=save_model(client,ship,model,output)
                entry.update(status=status,file=filename,sha256=model['sha256'],bytes=model['bytes'])
            except ServerUnavailable:
                entry.update(status='interrupted',reason='Local server connection lost; rerun to resume')
                write_report(report_path,report)
                raise
            except (ApiError,ValueError,TimeoutError) as error:
                entry.update(status='failed',reason=str(error))
        report['ships'][key]=entry
        counts[entry['status']]+=1
        write_report(report_path,report)
        print(prefix+': '+entry['status']+(f" — {entry['reason']}" if entry.get('reason') else ''),flush=True)
    report['lastRun']=dict(counts,selected=len(ships))
    write_report(report_path,report)
    print('Finished: '+', '.join(f'{value} {name}' for name,value in counts.items())+f'. Report: {report_path}',flush=True)
    return 2 if counts['failed'] else 0


@contextmanager
def local_server(ready_only):
    from server import Handler,create_server,workspace_lock
    if not ready_only:
        if not (ROOT/'data/resource-index.json').is_file():
            raise ValueError('Run python3 scripts/setup.py before bulk preparation.')
        if not shutil.which('node') or not (ROOT/'node_modules/@carbonenginejs/runtime/package.json').is_file():
            raise ValueError('Node/dependencies are missing. Run python3 scripts/setup.py first.')
    class QuietHandler(Handler):
        def log_message(self,*args):pass
    with workspace_lock():
        httpd=create_server(0)
        httpd.RequestHandlerClass=QuietHandler
        thread=threading.Thread(target=httpd.serve_forever,daemon=True)
        thread.start()
        try:
            yield Client(f'http://127.0.0.1:{httpd.server_port}')
        finally:
            httpd.shutdown()
            with httpd.library.lock:
                job_ids=list(httpd.library.jobs)
            for job_id in job_ids:httpd.library.cancel(job_id)
            httpd.library.executor.shutdown(wait=True,cancel_futures=True)
            httpd.server_close();thread.join()


@contextmanager
def output_lock(output):
    import fcntl
    output.mkdir(parents=True,exist_ok=True)
    with (output/'.bulk-download.lock').open('a') as lock:
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError as error:raise ValueError('Another bulk downloader is using this output folder') from error
        yield


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output',type=Path,default=ROOT/'data/downloads',help='Destination folder (default: data/downloads)')
    parser.add_argument('--server',help='Use an already running local app, e.g. http://127.0.0.1:8766; otherwise starts a private local server')
    parser.add_argument('--ready-only',action='store_true',help='Download prepared models without starting conversions')
    parser.add_argument('--published-only',action='store_true',help='Exclude unpublished/legacy entries')
    parser.add_argument('--retry-failed',action='store_true',help='Retry previously failed entries from this output folder’s report')
    parser.add_argument('--type-id',type=int,action='append',help='Only process this ship type; can be repeated')
    parser.add_argument('--limit',type=int,help='Process at most this many entries; ready models come first')
    parser.add_argument('--timeout',type=float,default=1800,help='Maximum seconds waiting per ship, including queue time (default: 1800)')
    args=parser.parse_args()
    if not math.isfinite(args.timeout) or args.timeout<=0 or args.limit is not None and args.limit<=0 or args.type_id and any(t<=0 for t in args.type_id):
        parser.error('Timeout, limit and ship IDs must be positive')
    options=dict(ready_only=args.ready_only,published_only=args.published_only,retry_failed=args.retry_failed,type_ids=args.type_id,limit=args.limit,timeout=args.timeout)
    try:
        with output_lock(args.output.expanduser().resolve()):
            if args.server:
                return download_batch(Client(args.server),args.output.expanduser().resolve(),**options)
            with local_server(args.ready_only) as client:
                return download_batch(client,args.output.expanduser().resolve(),**options)
    except KeyboardInterrupt:
        print('\nStopped. Rerun the same command to resume. A shared-server conversion can finish in the background.',file=sys.stderr)
        return 130
    except (ApiError,ServerUnavailable,ValueError,OSError,RuntimeError) as error:
        print(f'Bulk download stopped: {error}',file=sys.stderr)
        return 1


if __name__=='__main__':
    sys.exit(main())
