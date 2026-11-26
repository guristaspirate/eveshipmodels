"""Build a cached ship catalogue from CCP's public ESI category/group/name records."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import hashlib
from pathlib import Path
import time
import urllib.error
import urllib.request
from catalog_metadata import preparation_status

ROOT=Path(__file__).resolve().parents[1]
ESI='https://esi.evetech.net/latest'
CACHE=ROOT/'data/cache/metadata'


def cached_request(path):
    target=CACHE/(hashlib.sha256(path.encode()).hexdigest()+'.json')
    if target.is_file() and time.time()-target.stat().st_mtime<86400:
        return json.loads(target.read_text())
    result=request(path)
    target.parent.mkdir(parents=True,exist_ok=True)
    temp=target.with_suffix('.tmp')
    temp.write_text(json.dumps(result))
    temp.replace(target)
    return result


def request(path, body=None):
    data=None if body is None else json.dumps(body).encode()
    headers={'User-Agent':'EVE-Local-Model-Library/0.1 (local personal asset browser)','Accept':'application/json'}
    if data is not None:headers['Content-Type']='application/json'
    for attempt in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(ESI+path,data=data,headers=headers),timeout=20) as response:
                return json.loads(response.read(8*1024*1024))
        except urllib.error.HTTPError as error:
            if error.code not in (420,429,500,502,503,504) or attempt==2:raise
            time.sleep(min(5,float(error.headers.get('Retry-After','1'))))
        except (TimeoutError,urllib.error.URLError):
            if attempt==2:raise
            time.sleep(attempt+1)


def main():
    category=request('/universe/categories/6/?language=en')
    with ThreadPoolExecutor(max_workers=4) as pool:
        groups=list(pool.map(lambda n:request(f'/universe/groups/{n}/?language=en'),category['groups']))
    group_by_type={t:g for g in groups if g['published'] for t in g['types']}
    ids=sorted(group_by_type)
    print(f'Checking publication and model references for {len(ids)} types…',flush=True)
    with ThreadPoolExecutor(max_workers=4) as pool:
        types=list(pool.map(lambda n:cached_request(f'/universe/types/{n}/?language=en'),ids))
    graphic_ids=sorted({t['graphic_id'] for t in types if isinstance(t.get('graphic_id'),int)})
    print(f'Checking {len(graphic_ids)} graphics references…',flush=True)
    with ThreadPoolExecutor(max_workers=4) as pool:
        graphics=dict(zip(graphic_ids,pool.map(lambda n:cached_request(f'/universe/graphics/{n}/'),graphic_ids)))
    ships=[dict(typeId=t['type_id'],name=t['name'],groupId=group_by_type[t['type_id']]['group_id'],
                group=group_by_type[t['type_id']]['name'],published=t['published'],graphicId=t.get('graphic_id'),
                preparation=preparation_status(t,graphics.get(t.get('graphic_id'),{}))) for t in types]
    ships.sort(key=lambda s:s['name'].casefold())
    result=dict(source='CCP ESI universe category 6; publication and graphics references checked per type; conversion compatibility unverified until preparation',
                syncedAt=datetime.now(timezone.utc).isoformat(),ships=ships,groups=[dict(id=g['group_id'],name=g['name']) for g in groups if g['published']])
    target=ROOT/'data/catalog.json';tmp=target.with_suffix('.tmp');tmp.write_text(json.dumps(result,indent=2)+'\n');tmp.replace(target)
    print(f'Cached {len(ships)} ship types in {len(result["groups"])} published groups')


if __name__=='__main__':main()
