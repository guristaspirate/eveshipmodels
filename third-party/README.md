# Third-party notices

The root MIT license applies to this project's original software. Dependencies and adapted code retain their own notices. It grants no rights to EVE game assets, trademarks or reference renders, which remain the intellectual property of **Fenris Creations (formerly CCP Games) and/or its licensors**. See [Asset ownership and usage](../ASSET-NOTICE.md). This repository includes no extracted game models or textures.

- `pipeline/quad-family.json` is the measured quad-family interface (client build 3478781) from [CarbonEngineJS tools-blender](https://github.com/carbonenginejs/tools-blender/tree/d5b57ec375c7886e9b5ecaeda6f36e6aa88ed790). `pipeline/material-bake.mjs` adapts composition equations from that revision's `addons/carbon_eve_resources/quad/reference.py`. The upstream MIT notice is retained in [quad-LICENSE](quad-LICENSE).
- `@carbonenginejs/runtime` 0.1.0-alpha.14 provides native BLACK/GR2/DDS and SOF decoding. Its package contains MIT, BSD-3-Clause, BSL-1.0, FTL, blessing and Brumme MD5 notices; retain the package's distributed notices when redistributing dependencies.
- Three.js 0.187.0 is MIT licensed.
- Khronos glTF Validator 2.0.0-dev.3.10 is Apache-2.0 licensed.
- The lockfile pins indirect dependencies (gl-matrix, meshoptimizer and yaml); their notices remain in the installed packages.

The catalogue is a snapshot of public CCP ESI metadata. Reference images are loaded directly from CCP's image service. Users supply their own installed EVE resource index/cache; missing asset resources are fetched from CCP only when a model is prepared. Local extraction does not grant redistribution rights. This is an unofficial community project, not affiliated with, sponsored by or endorsed by Fenris Creations (formerly CCP Games).
