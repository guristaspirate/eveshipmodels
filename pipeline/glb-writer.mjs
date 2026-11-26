/** A narrow, validated glTF writer for the native static quad-material pipeline. */
import {readFileSync} from 'node:fs';
import {resolve,sep} from 'node:path';

export class GlbWriter {
 constructor(root){this.root=resolve(root);this.parts=[];this.length=0;this.imageCache=new Map();this.json={asset:{version:'2.0',generator:'EVE local model library'},buffers:[],bufferViews:[],accessors:[],images:[],textures:[],materials:[],samplers:[{magFilter:9729,minFilter:9987,wrapS:10497,wrapT:10497}]};}
 view(input,target){const data=Buffer.from(input),pad=(-this.length&3);if(pad){this.parts.push(Buffer.alloc(pad));this.length+=pad;}const view={buffer:0,byteOffset:this.length,byteLength:data.length};if(target)view.target=target;this.parts.push(data);this.length+=data.length;this.json.bufferViews.push(view);return this.json.bufferViews.length-1;}
 accessor(values,width,integer=false,bounds=false){
  if(!values.length||values.length%width||!values.every(Number.isFinite))throw new Error('Invalid source geometry attribute');
  const buffer=Buffer.alloc(values.length*4);for(let i=0;i<values.length;i++)integer?buffer.writeUInt32LE(values[i],i*4):buffer.writeFloatLE(values[i],i*4);
  const a={bufferView:this.view(buffer,integer?34963:34962),componentType:integer?5125:5126,count:values.length/width,type:{1:'SCALAR',2:'VEC2',3:'VEC3',4:'VEC4'}[width]};
  if(bounds){a.min=Array(width).fill(Infinity);a.max=Array(width).fill(-Infinity);for(let i=0;i<values.length;i++){const c=i%width;a.min[c]=Math.min(a.min[c],values[i]);a.max[c]=Math.max(a.max[c],values[i]);}}
  this.json.accessors.push(a);return this.json.accessors.length-1;
 }
 texture(relative){if(this.imageCache.has(relative))return this.imageCache.get(relative);const path=resolve(this.root,relative);if(!path.startsWith(this.root+sep))throw new Error('Unsafe texture path');const data=readFileSync(path);if(data.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw new Error('Expected PNG image');this.json.images.push({name:relative,mimeType:'image/png',bufferView:this.view(data)});this.json.textures.push({source:this.json.images.length-1,sampler:0});const index=this.json.textures.length-1;this.imageCache.set(relative,index);return index;}
 finish(){this.json.buffers=[{byteLength:this.length}];let json=Buffer.from(JSON.stringify(this.json));json=Buffer.concat([json,Buffer.alloc(-json.length&3,32)]);const binary=Buffer.concat([...this.parts,Buffer.alloc(-this.length&3)]);const header=Buffer.alloc(20);header.write('glTF');header.writeUInt32LE(2,4);header.writeUInt32LE(28+json.length+binary.length,8);header.writeUInt32LE(json.length,12);header.write('JSON',16);const binHeader=Buffer.alloc(8);binHeader.writeUInt32LE(binary.length);binHeader.write('BIN\0',4);return Buffer.concat([header,json,binHeader,binary]);}
}
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const unit=a=>{const n=Math.hypot(...a);if(n<1e-8)throw new Error('This source has missing or degenerate tangent frames; it requires a geometry adapter.');return a.map(x=>x/n);};
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
export function writeShipGlb(root,mesh,areas,resolved,metadata,warnings){
 const writer=new GlbWriter(root),v=mesh.vertex,count=v.position.length/3;
 if(!Number.isInteger(count)||v.texcoord0.length!==count*2||v.normal.length!==count*3||v.tangent.length!==count*3||v.binormal.length!==count*3)throw new Error('Unsupported source vertex layout; no geometry has been substituted.');
 const normals=[],tangents=[];
 for(let i=0;i<count;i++){const n=unit(v.normal.slice(i*3,i*3+3)),t0=unit(v.tangent.slice(i*3,i*3+3)),projection=dot(n,t0),t=unit(t0.map((x,c)=>x-projection*n[c])),b=v.binormal.slice(i*3,i*3+3);normals.push(...n);tangents.push(...t,dot(cross(n,t),b)<0?-1:1);}
 const attributes={POSITION:writer.accessor(v.position,3,false,true),NORMAL:writer.accessor(normals,3),TANGENT:writer.accessor(tangents,4),TEXCOORD_0:writer.accessor(v.texcoord0,2)},materialFor=new Map();
 for(const area of areas){const native=resolved.find(a=>a.index===area.index);const material={name:area.name,pbrMetallicRoughness:{baseColorTexture:{index:writer.texture(area.paths.baseColor)},metallicRoughnessTexture:{index:writer.texture(area.paths.metallicRoughness)},metallicFactor:0,roughnessFactor:1},normalTexture:{index:writer.texture(area.normal)},emissiveTexture:{index:writer.texture(area.paths.emissive)},emissiveFactor:[1,1,1],extensions:{KHR_materials_ior:{ior:area.ior},KHR_materials_specular:{specularColorTexture:{index:writer.texture(area.paths.specularColor)}},KHR_materials_emissive_strength:{emissiveStrength:area.emissiveStrength}},extras:{fidelity:'SOURCE_DERIVED_STATIC_PBR_APPROXIMATION',sourceShader:native.effectPath,sourceParameters:native.parameters,sourceTextures:native.textures}};
  const index=writer.json.materials.length;writer.json.materials.push(material);for(let group=area.index;group<area.index+native.count;group++){if(materialFor.has(group))throw new Error('Overlapping source material areas');materialFor.set(group,index);}}
 const primitives=mesh.indices.map((group,index)=>{if(!group.faces.length||group.faces.length%3||!group.faces.every(x=>Number.isInteger(x)&&x>=0&&x<count))throw new Error('Invalid source triangle indices');if(!materialFor.has(index))throw new Error(`No verified material for mesh group ${index}`);return{attributes,indices:writer.accessor(group.faces,1,true),mode:4,material:materialFor.get(index)};});
 writer.json={...writer.json,scene:0,scenes:[{nodes:[0]}],nodes:[{name:metadata.name,mesh:0}],meshes:[{name:mesh.name,primitives}],extensionsUsed:['KHR_materials_ior','KHR_materials_specular','KHR_materials_emissive_strength'],extras:{...metadata,fidelity:'SOURCE_DERIVED_STATIC_PBR_APPROXIMATION',warnings}};
 return {bytes:writer.finish(),vertices:count,triangles:mesh.indices.reduce((s,g)=>s+g.faces.length/3,0),materials:areas.length,images:writer.json.images.length,bounds:writer.json.accessors[attributes.POSITION]};
}
