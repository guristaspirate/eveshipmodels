"""Create the app resource lookup from a local EVE resource index without editing the game."""
import argparse
import csv
import hashlib
import json
from pathlib import Path
import re


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--index',required=True,type=Path)
    parser.add_argument('--cache-root',required=True,type=Path,help='SharedCache/ResFiles directory')
    parser.add_argument('--build',required=True,type=int,help='Client build matching the supplied index')
    args=parser.parse_args()
    if args.build<=0 or not args.cache_root.is_dir():
        parser.error('A positive client build and existing ResFiles directory are required')
    raw=args.index.read_bytes()
    resources={}
    for row in csv.reader(raw.decode('utf-8-sig').splitlines()):
        if not row:
            continue
        if len(row)<4:
            parser.error('Malformed resource index row')
        uri,key,digest,size=row[:4]
        if not uri.lower().startswith('res:/'):
            continue
        if not re.fullmatch(r'[0-9a-f]{2}/[0-9a-f_]+',key) or not re.fullmatch(r'[0-9a-f]{32}',digest) or not size.isdecimal():
            parser.error('Invalid resource key, MD5 or size')
        resources[uri.lower()]=dict(key=key,md5=digest,size=int(size))
    if not resources:
        parser.error('No EVE resources found in this index')
    output=Path(__file__).resolve().parents[1]/'data/resource-index.json'
    config=dict(build=args.build,indexSha256=hashlib.sha256(raw).hexdigest(),cacheRoot=str(args.cache_root.resolve()),resources=resources)
    output.parent.mkdir(parents=True,exist_ok=True)
    temp=output.with_suffix('.tmp')
    temp.write_text(json.dumps(config,separators=(',',':'))+'\n')
    temp.replace(output)
    print(f'Configured {len(resources):,} resources for client build {args.build}. Game files were not modified.')


if __name__=='__main__':
    main()
