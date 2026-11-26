/** Native extraction worker. Input is a server-created job; all URLs come from trusted endpoints/indexes. */
import {readFileSync,writeFileSync,existsSync,mkdirSync,renameSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join,dirname,basename} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {CjsBlackFormat} from '@carbonenginejs/runtime/blue/formats/black';
import {CjsGr2Format} from '@carbonenginejs/runtime/resource/formats/gr2';
import {EveSOF,CjsSofLibraryBuilder} from '@carbonenginejs/runtime/sof';
import validator from 'gltf-validator';
import {decodeDds,encodePng} from './pipeline/texture-io.mjs';
import {configureBaker,bakeArea} from './pipeline/material-bake.mjs';
import {writeShipGlb} from './pipeline/glb-writer.mjs';
const event=(type,data)=>console.log(JSON.stringify({event:type,...data}));
const hash=(bytes,algorithm='sha256')=>createHash(algorithm).update(bytes).digest('hex');
const config=JSON.parse(readFileSync(process.argv[2]));
const index=JSON.parse(readFileSync(config.indexPath));
const records=new Map(),decoded=new Map(),receipts=[];let downloaded=0;
const MAX_FILE=32*1024*1024,MAX_JOB_DOWNLOAD=128*1024*1024;
async function boundedFetch(url,limit){const response=await fetch(url,{signal:AbortSignal.timeout(25000),headers:{'User-Agent':'EVE-Local-Model-Library/0.1'}});if(!response.ok)throw new Error(`Upstream request failed (${response.status})`);const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>limit)throw new Error('Resource exceeds the per-file download budget');chunks.push(chunk);}return Buffer.concat(chunks);}
async function resource(path){
 path=path.toLowerCase();if(records.has(path))return records.get(path);
 const entry=index.resources[path];if(!entry)throw new Error(`Resource is absent from client build ${index.build}: ${path}`);
 if(!/^[0-9a-f]{2}\/[0-9a-f_]+$/.test(entry.key)||entry.size>MAX_FILE)throw new Error('Invalid resource key or resource exceeds 32 MiB limit');
 const cacheFile=join(config.cacheRoot,entry.key),gameFile=join(index.cacheRoot,entry.key);
 let bytes,source;
 for(const [file,label]of [[cacheFile,'pipeline cache'],[gameFile,'EVE cache']])if(existsSync(file)){const candidate=readFileSync(file);if(candidate.length===entry.size&&hash(candidate,'md5')===entry.md5){bytes=candidate;source=label;break;}}
 if(!bytes){if(downloaded+entry.size>MAX_JOB_DOWNLOAD)throw new Error('This ship exceeds the 128 MiB download budget');event('progress',{message:`Fetching ${basename(path)}`});bytes=await boundedFetch('https://resources.eveonline.com/'+entry.key,MAX_FILE);if(bytes[0]===31&&bytes[1]===139)bytes=gunzipSync(bytes,{maxOutputLength:MAX_FILE});downloaded+=bytes.length;source='CCP official CDN';}
 if(bytes.length!==entry.size||hash(bytes,'md5')!==entry.md5)throw new Error(`Source integrity check failed: ${path}`);
 if(!existsSync(cacheFile)){mkdirSync(dirname(cacheFile),{recursive:true});writeFileSync(cacheFile+'.part',bytes);renameSync(cacheFile+'.part',cacheFile);}
 const record={path,bytes,sha256:hash(bytes),source};records.set(path,record);receipts.push({resource:path,cacheKey:entry.key,md5:entry.md5,sha256:record.sha256,bytes:bytes.length,source});return record;
}
async function object(path){const r=await resource(path);return CjsBlackFormat.readRuntime(r.bytes).root;}
async function esi(path){return JSON.parse(await boundedFetch('https://esi.evetech.net/latest'+path,2*1024*1024));}
const SUPPORTED=new Set(['quad/quadv5.fx','quad/quadheatv5.fx','quad/quadsailsv5.fx','quad/quadglassv5.fx']);
const warnings=['Static source pose; rig, animation and attachment effects are not exported.','EVE quad materials are adapted to glTF PBR; lighting, glass and heat effects differ.','Material equations use the previously verified quad-family reference; visual parity is not established for every hull.','Physical metre scale and simulator orientation remain unverified.'];
try{
 event('progress',{message:'Resolving official ship identity'});
 const type=await esi(`/universe/types/${config.typeId}/?language=en`);
 if(!Number.isInteger(type.graphic_id))throw new Error('CCP metadata does not provide a graphics reference for this ship type.');
 const graphics=await esi(`/universe/graphics/${type.graphic_id}/`),dnaString=graphics.sof_dna;
 if(!dnaString)throw new Error('CCP metadata does not provide a SOF model assembly reference for this ship.');
 if(/[?;]/.test(dnaString))throw new Error('This ship uses SOF material or pattern overrides. A material-pattern adapter is required before it can be exported faithfully.');
 if(!/^[a-z0-9_:\-]+$/i.test(dnaString))throw new Error('This ship uses a SOF assembly format that needs an additional adapter.');
 if(!type.published)warnings.push('CCP marks this type as unpublished/legacy; a graphics reference exists, but this is not a current published ship type.');
 event('progress',{message:'Resolving hull, faction and materials'});
 const sof=new EveSOF(),builder=new CjsSofLibraryBuilder({dataMgr:sof.dataMgr,source:object,exists:path=>Boolean(index.resources[path.toLowerCase()])});
 await sof.SetSofLibraryBuilder(builder);
 const dna=await sof.CreateDna(dnaString);if(!dna)throw new Error('Native SOF DNA resolution failed');
 if(dna.GetPatternLayerCount()!==0)throw new Error('This hull uses projected pattern layers. A pattern-material adapter is required before it can be exported faithfully.');
 const hull=dna.hullDatas[0];if(dna.hullDatas.length!==1)throw new Error('Modular multi-hull assembly is not supported yet');
 if(['decalAreas','transparentAreas','additiveAreas','distortionAreas'].some(k=>hull[k]?.length))throw new Error('This hull requires additional mesh render passes; no incomplete model was substituted.');
 const original=CjsBlackFormat.read((await resource(`res:/dx9/model/spaceobjectfactory/hulls/${dnaString.split(':')[0]}.black`)).bytes).object;
 const areas=[];
 for(const area of hull.opaqueAreas){
  if(!SUPPORTED.has(area.shader))throw new Error(`A material adapter is required for ${area.shader}. This ship remains in the catalogue, but no model was fabricated.`);
  const shader=dna.GetGenericAreaShaderData(area.shader);if(!shader)throw new Error(`Missing source shader definition: ${area.shader}`);
  const parameters={};for(const name of shader.parameters){const value=dna.GetMeshAreaParameter(area.areaType,name,area.parameters,area.blockedMaterials);if(value)parameters[name]=Array.from(value);}
  for(const [name,value]of shader.defaultParameters)if(!(name in parameters))parameters[name]=Array.from(value);
  const raw=original.opaqueAreas.find(x=>x.index===area.index);if(!raw)throw new Error('Hull area source mismatch');
  for(const p of raw.parameters??[])if(!(p.name in parameters))parameters[p.name]=p.value;
  const textures=raw.textures.map(x=>({name:x.name,resFilePath:x.resFilePath}));for(const [name,value]of shader.defaultTextures)if(!textures.some(t=>t.name===name))textures.push({name,resFilePath:value.resFilePath});
  areas.push({index:area.index,count:area.count,name:area.name,shader:area.shader,areaType:area.areaType,parameters,textures,effectPath:dna.GetCompleteShaderPath(area.shader)});
 }
 if(!areas.length)throw new Error('The hull has no supported mesh areas');
 event('progress',{message:'Reading authentic mesh geometry'});
 const geometryPath=original.geometryResFilePath,geometry=await resource(geometryPath);
 const raw=CjsGr2Format.readRaw(geometry.bytes);const seen=new Set();function finite(node){if(typeof node==='number'&&!Number.isFinite(node))throw new Error('Non-finite source geometry');if(node&&typeof node==='object'&&!seen.has(node)){seen.add(node);for(const value of Object.values(node))finite(value);}}
 finite(raw.fileInfo);
 const graph=CjsGr2Format.read(raw,{emit:'gr2Json',unpackTangents:true,decompressCurves:false});
 const baseMeshes=graph.meshes.filter(m=>!/[ _]LOD[ _]?\d+/i.test(m.name));
 if(baseMeshes.length!==1)throw new Error('This asset needs a multi-mesh assembly adapter; its geometry has not been replaced.');
 const mesh=baseMeshes[0];if(mesh.indices.length!==Math.max(...areas.map(a=>a.index+a.count)))throw new Error('Source material ranges do not match the selected mesh');
 event('progress',{message:'Decoding original DDS textures'});
 const textureSources=[];mkdirSync(join(config.outputRoot,'textures'),{recursive:true});
 for(const path of new Set(areas.flatMap(a=>a.textures.map(t=>t.resFilePath)))){
  const source=await resource(path);const cacheFile=join(config.cacheRoot,index.resources[path.toLowerCase()].key);const value=decodeDds(cacheFile);decoded.set(path,value);
  const name=source.sha256.slice(0,12)+'-'+basename(path).replace(/\.dds$/i,'.png');writeFileSync(join(config.outputRoot,'textures',name),encodePng(value.width,value.height,value.data));
  textureSources.push({name:basename(path),resource:path,file:'textures/'+name,width:value.width,height:value.height,encoding:value.metadata.pixelFormat,sha256:source.sha256});
 }
 configureBaker(path=>{const value=decoded.get(path);if(!value)throw new Error('Unresolved source texture');return value;},join(config.outputRoot,'materials'));
 const baked=[];for(const area of areas){event('progress',{message:`Baking ${area.name}`});baked.push(bakeArea(area));}
 const metadata={typeId:config.typeId,name:type.name,graphicId:type.graphic_id,dna:dnaString,clientBuild:index.build,indexSha256:index.indexSha256,geometryResource:geometryPath,geometrySha256:geometry.sha256};
 event('progress',{message:'Writing and validating GLB'});
 const output=writeShipGlb(config.outputRoot,mesh,baked,areas,metadata,warnings);
 const validation=await validator.validateBytes(new Uint8Array(output.bytes),{maxIssues:100});
 if(validation.issues.numErrors)throw new Error(`GLB validation failed with ${validation.issues.numErrors} errors`);
 writeFileSync(join(config.outputRoot,'model.glb'),output.bytes);writeFileSync(join(config.outputRoot,'validation.json'),JSON.stringify(validation,null,2));writeFileSync(join(config.outputRoot,'source-receipts.json'),JSON.stringify(receipts,null,2));
 const manifest={...metadata,bytes:output.bytes.length,sha256:hash(output.bytes),vertices:output.vertices,triangles:output.triangles,materials:output.materials,images:output.images,textureSources,materialMaps:baked.map(a=>({name:a.name,...a.paths,normal:a.normal})),warnings,validation:{errors:validation.issues.numErrors,warnings:validation.issues.numWarnings},preparedAt:new Date().toISOString(),fidelity:'Source-derived static PBR preview'};
 writeFileSync(join(config.outputRoot,'manifest.json'),JSON.stringify(manifest,null,2));event('complete',{manifest});
}catch(error){event('failed',{message:error.message});process.exitCode=1;}
