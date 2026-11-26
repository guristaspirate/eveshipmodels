"""Configure a local EVE cache and install the lockfile-pinned JavaScript dependencies."""
import argparse
import configparser
from pathlib import Path
import shutil
import subprocess
import sys

ROOT=Path(__file__).resolve().parents[1]


def discover_cache(home=None):
    home=Path.home() if home is None else Path(home)
    candidate=home/'Library/Application Support/EVE Online/SharedCache'
    return candidate if (candidate/'tq/EVE.app/Contents/Resources/build/resfileindex.txt').is_file() else None


def resolve_installation(cache_root, index=None, build=None):
    cache_root=Path(cache_root).expanduser().resolve()
    index=Path(index).expanduser().resolve() if index else cache_root/'tq/EVE.app/Contents/Resources/build/resfileindex.txt'
    if not index.is_file():
        raise ValueError('EVE resource index not found. Run the official EVE launcher to install/update the client, or pass --index.')
    resources=cache_root/'ResFiles'
    if not resources.is_dir():
        raise ValueError('SharedCache/ResFiles was not found. Pass the SharedCache directory, not the ResFiles directory.')
    if build is None:
        config=configparser.ConfigParser()
        config.read(index.parent/'start.ini')
        try:
            build=config.getint('main','build')
        except (configparser.Error,ValueError) as error:
            raise ValueError('Could not read the matching client build from start.ini. Pass --build with the installed build number.') from error
    if build<=0:
        raise ValueError('Client build must be positive.')
    return index,resources,build


def check_node():
    node=shutil.which('node');npm=shutil.which('npm')
    if not node or not npm:
        raise ValueError('Node.js 22 or newer and npm are required. Install Node from https://nodejs.org/ then rerun setup.')
    version=subprocess.check_output([node,'--version'],text=True).strip()
    if int(version.removeprefix('v').split('.')[0])<22:
        raise ValueError(f'Node.js 22 or newer is required; found {version}.')
    return npm


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cache-root',type=Path,help='EVE SharedCache directory; standard macOS location is auto-detected')
    parser.add_argument('--index',type=Path,help='Override the resource index path for a custom client layout')
    parser.add_argument('--build',type=int,help='Matching client build; normally read from start.ini')
    parser.add_argument('--skip-dependencies',action='store_true',help='Only configure cache; do not run npm ci')
    args=parser.parse_args()
    try:
        if sys.version_info<(3,10):
            raise ValueError('Python 3.10 or newer is required.')
        cache=args.cache_root or discover_cache()
        if cache is None:
            raise ValueError('EVE cache was not found automatically. Rerun with --cache-root "/path/to/SharedCache".')
        index,resources,build=resolve_installation(cache,args.index,args.build)
        npm=None if args.skip_dependencies else check_node()
        subprocess.run([sys.executable,str(ROOT/'scripts/configure_cache.py'),'--index',str(index),'--cache-root',str(resources),'--build',str(build)],cwd=ROOT,check=True)
        if npm:
            subprocess.run([npm,'ci','--ignore-scripts','--no-audit','--no-fund'],cwd=ROOT,check=True)
        print('\nSetup complete. Run: python3 server.py\nThen open http://127.0.0.1:8766/\nYour library starts empty. Choose a ship and select Prepare model.')
    except (ValueError,OSError,subprocess.CalledProcessError) as error:
        parser.exit(1,f'Setup failed: {error}\n')


if __name__=='__main__':
    main()
