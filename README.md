# Hangar — EVE Ship Models

Browse EVE ships, prepare authentic local model exports, inspect them in 3D, and download textured GLB models and PNG texture maps. Runs on your own machine at **http://127.0.0.1:8766/**. No account, API key, Docker, Wine or hosted service is needed for the app.

**Asset ownership:** EVE Online ship models, textures, artwork and other game assets are the property of **Fenris Creations (formerly CCP Games) and/or its licensors**. They are **not covered by this project’s MIT software license**. Extraction or conversion to GLB does not transfer ownership or grant additional usage or redistribution rights. See [Asset ownership and usage](ASSET-NOTICE.md).

**Native Apple Silicon macOS is the tested platform.** Other systems may work with a manually configured EVE cache, but have not been validated. The app is an experimental asset converter: not every ship can be exported yet. See [conversion limits](#conversion-limits).

## Install on macOS

### 1. Install the prerequisites

- [Node.js](https://nodejs.org/en/download): **22 or newer**, with npm. Node 24 is the tested version.
- [Python](https://www.python.org/downloads/macos/): **3.10 or newer**; a current Python 3 release is recommended. Python 3.15 is tested. No pip packages or virtual environment are required.
- Git, to clone and update this repository. Check with `git --version`; if macOS offers to install Command Line Tools, complete that installation. Alternatively, use GitHub's **Code → Download ZIP** and extract it.
- An EVE client installed/updated by the official launcher at least once. Setup needs its `resfileindex.txt`, `start.ini` and `SharedCache/ResFiles` directory. The app never edits the EVE installation. Missing model resources can be downloaded from CCP during preparation; a fully populated resource cache is not required.
- A modern browser with WebGL and an internet connection for initial setup, official metadata and uncached assets.

Check the commands are available in Terminal:

```sh
node --version
npm --version
python3 --version
```

### 2. Download the app

```sh
git clone https://github.com/guristaspirate/eveshipmodels.git
cd eveshipmodels
```

If you downloaded a ZIP instead, open Terminal in the extracted folder containing `server.py` and `package.json`.

### 3. Set up dependencies and the EVE cache

```sh
python3 scripts/setup.py
```

Setup detects the standard macOS EVE SharedCache, reads the matching client build from `start.ini`, builds a local resource lookup, and runs `npm ci --ignore-scripts` using the committed lockfile. It does not install system packages, run npm lifecycle scripts or download ship models. The JavaScript dependencies include the native decoder, viewer and glTF validator.

For a custom cache location:

```sh
python3 scripts/setup.py --cache-root "/path/to/SharedCache"
```

Pass the **SharedCache directory**, not its `ResFiles` child. For a different EVE client layout, supply the index and matching build explicitly:

```sh
python3 scripts/setup.py \
  --cache-root "/path/to/SharedCache" \
  --index "/path/to/resfileindex.txt" \
  --build 3749835
```

The build number above is an example: use the build belonging to **your** index, normally found in the adjacent `start.ini`. Do not guess or mix indexes from different client builds. Setup fails with a clear message when it cannot determine the installation. Advanced users who already ran `npm ci --ignore-scripts` can configure just the cache with `--skip-dependencies`.

### 4. Start Hangar

```sh
python3 server.py
```

Open **http://127.0.0.1:8766/** in your browser. Keep Terminal open while using the app. Press **Control+C** in Terminal to stop it. To start again, return to the app folder and run the same command.

**Your model library starts empty.** No extracted game assets are shipped with this repository. No environment variables or login credentials are required.

## Using the app

1. Search for a ship, or filter by hull class.
2. Select it. Before preparation, the preview is an explicitly labelled official reference image.
3. Click **Prepare model**. One job runs at a time; the queue shows progress and supports cancellation. Large ships may take several minutes.
4. When preparation succeeds, rotate/zoom the actual textured 3D model. Use wireframe, auto rotate and reset controls as needed.
5. Click **Download GLB** for a self-contained model with embedded textures. Open **Textures** to download decoded original channels or derived glTF material maps. **Source** shows provenance and the model's SHA-256 digest.
6. **Download ready models** exports a ZIP of all prepared GLBs and manifests. It does not prepare the whole catalogue.

Favorites are stored in your browser. Prepared models and source caches are stored in the app's `data/` directory and persist between restarts. Nothing is uploaded by the app. Reference thumbnails come directly from CCP's image service; preparation uses public CCP ESI and the official resource CDN. Existing models remain available while another model is prepared.

## Download all models automatically

After installation/setup, stop any app server running **from this same folder**, then run:

```sh
python3 scripts/download_all.py
```

The script starts its own temporary local server, prepares ships one at a time and saves verified GLBs to **`data/downloads/`**. It stops that private server when finished. No browser is required. A full batch can take hours and use substantial disk space for both models and resource caches. This command does not guarantee that every catalogue entry can convert; known unsupported entries are skipped and other failures are recorded while the batch continues.

Choose another output folder:

```sh
python3 scripts/download_all.py --output "$HOME/Downloads/EVE-Ship-GLBs"
```

To use an app that is already running, leave it open and connect to it instead:

```sh
python3 scripts/download_all.py --server http://127.0.0.1:8766
```

Use `--ready-only` to download existing prepared models without starting any conversions. Use `--published-only` to exclude legacy types, `--type-id 587` (repeatable) for specific ships, or `--limit 5` for a small trial. Ready models are processed first. `--timeout 1800` controls the maximum wait per ship, including queue time; increase it when sharing an app with a long existing queue.

**Resume by rerunning the same command with the same output folder.** Existing GLBs are checked against the server manifest's size and SHA-256 before being skipped. Downloads are written to temporary files and moved into place only after verification. Press Control+C to stop; a conversion on a shared app can finish in the background. The private server cancels its own outstanding jobs on exit. Different servers cannot write this workspace concurrently, and different batch processes cannot write the same output folder concurrently.

`download-report.json` in the output folder records downloaded files, checksums, skipped entries and failure reasons. Failed conversions are not retried automatically on subsequent runs; add **`--retry-failed`** when you want to try them again. Interrupted entries are retried. Exit codes: `0` means the selected batch finished without conversion/download failures (unsupported skips are still possible), `2` means some ships failed, `1` means a fatal setup/connection/file error stopped the batch, and `130` means you interrupted it. Read the report to see exactly which ships were exported.

## Conversion limits

The included catalogue snapshot has **588 entries across 48 published hull groups**, including unpublished/legacy types. Publication and graphics references are checked individually; an unpublished type such as Dagger can still have usable assets. The UI labels legacy types instead of rejecting them automatically.

The metadata audit currently identifies **53 entries with material/pattern overrides requiring additional adapters**. Those show **Adapter required** before a job starts. The remaining references are **unverified until preparation**, not guaranteed to convert. Updating the catalogue can change these counts.

Supported conversions currently require one base mesh, supported opaque quad-family shaders, and no projected pattern layers or additional mesh render passes. Modular hulls, other shaders and special assemblies can still fail with a specific explanation. The app does not substitute another ship or register incomplete exports. Verified examples include Rifter, Thrasher, Thrasher Fleet Issue and Dagger; their exports are not included in the repository.

Geometry and original texture channels come from EVE resources. Materials are a **static PBR adaptation**, not a reproduction of the EVE renderer. Animation, attachment effects, physical metre scale, orientation and exact game appearance are not fully verified. The measured quad material reference is from build 3478781; compatibility with the local client build remains an explicit assumption recorded by the converter. Independently validated glTF structure does not establish visual parity with the game.

Each job has a ten-minute deadline, a 1.5 GiB Node heap limit, a 32 MiB resource-file limit and a 128 MiB download budget. The queue accepts up to eight active/queued jobs. ZIP exports are capped at 512 MiB of GLB payload. Jobs exceeding these limits fail without replacing existing models. Restarting the server abandons unfinished jobs; completed models persist.

## Updates

Stop the server first, then run:

```sh
git pull --ff-only
python3 scripts/setup.py
python3 server.py
```

Setup installs the current lockfile dependencies and refreshes the local resource lookup for your installed client. Existing exports retain their original provenance. After an EVE client update, rerun setup before preparing more models.

To refresh public ship metadata:

```sh
python3 scripts/sync_catalog.py
```

Restart the server to load the refreshed catalogue. Metadata requests are cached locally for 24 hours and run with bounded concurrency/retries. A failed refresh preserves the previous catalogue.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| `node`, `npm` or `python3` not found | Install the prerequisites, reopen Terminal and check their versions. |
| EVE cache not detected | Run the official launcher to install/update EVE, then use `--cache-root` if you chose a custom location. |
| `Could not read ... client build` | Check `start.ini` next to the index, or supply the matching build with `--build`. |
| Cache not configured | Run `python3 scripts/setup.py`, then restart the server. Browsing can work before configuration; preparation cannot. |
| Python HTTPS certificate error | If using the python.org macOS installer, run its bundled `Install Certificates.command`, then retry. Do not disable certificate verification. |
| Port already in use | Stop the other instance, or run `python3 server.py --port 8767` and open http://127.0.0.1:8767/. |
| Adapter required | This is a current converter limitation, not an installation failure. The unsupported source feature needs implementation. |
| Resource missing from client build | Update the client and rerun setup. The referenced model may still require an adapter. |
| Upstream request failed | Check the connection/CCP service availability, wait, then retry. |
| WebGL unavailable | Use a browser/device with WebGL enabled. Ready models can still be downloaded without 3D rendering. |
| Preparation fails | The UI shows the reason. Local worker diagnostics are in `data/jobs/<job-id>/worker.log`. Review diagnostics for personal paths before sharing them. |

## Development and checks

```sh
npm ci --ignore-scripts
npm test
node --check extract.mjs
node --check static/app.js
node --check static/viewer.js
```

The tests use synthetic fixtures and temporary local HTTP ports; they do not download game assets, contact ESI or require an EVE install. Tests cover installation discovery/build selection, fresh empty libraries, publication/graphics classification, preparation guards, queue limits/cancellation, path containment, Host/Origin checks, downloads, ZIP contents and material sampling. Real model preparation is a separate integration check requiring a local client index and public resource access. No bundler or separate lint system is used. GitHub Actions is configured to run the fixture tests and syntax checks on macOS and Linux; this does not establish extraction support on Linux.

- `server.py`: loopback API, bounded job queue, model registration and downloads.
- `extract.mjs`: resource resolution/integrity checks, native decoding, material conversion and independent glTF validation.
- `pipeline/`: DDS/PNG handling, material bake and GLB writing.
- `static/`: catalogue, inspector and Three.js viewer.
- `scripts/`: setup, cache configuration, metadata refresh and resumable bulk GLB downloads.
- `data/catalog.json`: public metadata snapshot. All other `data/` files are local and ignored by Git.

The server binds only to **127.0.0.1**. It checks Host and write origins but is intended for trusted local use, with no multi-user authentication. Do not expose it through a public proxy or tunnel.

## License and attribution

The MIT license covers this project's **original software only**; see [LICENSE](LICENSE). It does not license EVE Online models, textures, artwork, reference renders, game data or trademarks. Those assets remain the intellectual property of **Fenris Creations (formerly CCP Games) and/or its licensors**, including when extracted, converted, embedded in a GLB or exported by this tool.

Read [Asset ownership and usage](ASSET-NOTICE.md) for the distinction between the app's software license and game-asset rights, with links to official policies. Adapted code and dependencies retain their own licenses; see [third-party notices](third-party/README.md). No extracted models or textures are distributed in this repository. This is an unofficial community project, not affiliated with, sponsored by or endorsed by Fenris Creations.
