/**
 * Static UV-space glTF surface bake from resolved EVE parameters and original DDSs.
 * Composition equations follow CarbonEngineJS tools-blender quad/reference.py
 * at d5b57ec375c7886e9b5ecaeda6f36e6aa88ed790 (MIT; notice retained in third-party/quad-LICENSE).
 * This approximates Carbon's separately lit clean/dust passes with one glTF surface.
 */
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {basename} from 'node:path';
import {decodeDds,encodePng,clamp,srgbToLinear,linearToSrgb,byte} from './texture-io.mjs';
const family=JSON.parse(readFileSync(new URL('./quad-family.json',import.meta.url)));
let textureLoader,outputDirectory;
export function configureBaker(loader,directory){textureLoader=loader;outputDirectory=directory;maps.clear();mkdirSync(directory,{recursive:true});}
const centers=[0,0.3333333432674408,0.6666666865348816,1];
const slope=3.1914894580841064,offset=1.0319149494171143;
const paintF0=[0.038384001702070236,0.03935199975967407,0.03916500136256218];
const dirtF0=[0.01899999938905239,0.017000000923871994,0.014000000432133675];
export const materialWeights=selector=>centers.map(c=>clamp(offset-Math.abs((selector-c)*slope)));
const mix=(a,b,t)=>a+(b-a)*t;
const maps=new Map();
const areaContexts=new WeakMap();
function texture(path){
 if(!maps.has(path))maps.set(path,textureLoader(path));
 return maps.get(path);
}
/** Bilinear repeat sampling, matching top-left DDS/glTF UV convention. */
export function sample(map,u,v,channel){
 const x=u*map.width-0.5,y=v*map.height-0.5,x0=Math.floor(x),y0=Math.floor(y),fx=x-x0,fy=y-y0;
 const at=(px,py)=>map.data[(((py%map.height+map.height)%map.height)*map.width+(px%map.width+map.width)%map.width)*4+channel]/255;
 return mix(mix(at(x0,y0),at(x0+1,y0),fx),mix(at(x0,y0+1),at(x0+1,y0+1),fx),fy);
}
/** Preserve matching texels; sample different-sized source maps at the same UV. */
export function sampleSurfaceMap(map,width,height,x,y,channel=0){
 return map.width===width&&map.height===height?map.data[(y*width+x)*4+channel]/255:sample(map,(x+0.5)/width,(y+0.5)/height,channel);
}
export function surface(area,inputs,u,v){
 let context=areaContexts.get(area);
 if(!context){
  const member=family.members[basename(area.shader,'.fx')];
  context={member,parameters:{...Object.fromEntries(Object.entries(member.constants).map(([name,c])=>[name,c.default])),...area.parameters}};
  areaContexts.set(area,context);
 }
 const {member,parameters:p}=context;
 let selector=inputs.material;
 if(inputs.sails!==undefined)selector=mix(selector,inputs.sails,materialWeights(selector)[0]);
 const weights=materialWeights(selector);
 const paint=member.textures.includes('PaintMaskMap')?clamp(inputs.paint*(p.GeneralData?.[0]??1)):0;
 const blend=(suffix,channel)=>weights.reduce((sum,w,i)=>sum+w*p[`Mtl${i+1}${suffix}`][channel],0);
 const dirt=clamp(inputs.dirt*(inputs.noise[3]+0.5)); // static dirtLevel=0
 const cleanWeight=(1-dirt)**3,total=cleanWeight+dirt,dustShare=dirt/total;
 const base=[],f0=[];
 for(let c=0;c<3;c++){
  const clean=mix(blend('DiffuseColor',c),1,paint)*inputs.albedo[c];
  const dusty=blend('DustDiffuseColor',c)*inputs.albedo[c]*(inputs.noise[0]+0.5);
  base[c]=mix(clean,dusty,dustShare)*total;
  f0[c]=mix(mix(blend('FresnelColor',c),paintF0[c],paint),dirtF0[c]*(inputs.noise[1]+0.5),dustShare);
 }
 const cleanRough=clamp(1-mix(blend('Gloss',0)*inputs.roughness,0.4000000059604645,paint))**2;
 const dustRough=clamp(1-inputs.roughness*(inputs.noise[2]+0.5)*0.4000000059604645)**2;
 let heat=1;
 if(area.shader.includes('quadheat')){
  const influence=blend('HeatGlowData',0); // static boosterGain=0 => gate=0
  heat=clamp(1-influence);
 }
 const glowColor=p.GeneralGlowColor??p.GeneralHeatGlowColor;
 const emission=glowColor.slice(0,3).map(c=>c*inputs.glow**(2*1.2000000476837158)*heat);
 return {base,f0,roughness:mix(cleanRough,dustRough,dustShare),emission};
}
export function bakeArea(area){
 const textures=Object.fromEntries(area.textures.map(t=>[t.name,texture(t.resFilePath)]));
 const width=textures.AlbedoMap.width,height=textures.AlbedoMap.height;
 for(const name of ['MaterialMap','AlbedoMap','PaintMaskMap','RoughnessMap','DirtMap','GlowMap'])if(!textures[name])throw new Error(`Missing source texture ${name}`);
 const buffers=Object.fromEntries(['baseColor','metallicRoughness','specularColor','emissive'].map(n=>[n,new Uint8Array(width*height*4)]));
 const maximaF0=Math.max(...[1,2,3,4].flatMap(i=>area.parameters[`Mtl${i}FresnelColor`].slice(0,3)),...paintF0,...dirtF0.map(x=>x*1.5));
 if(maximaF0<=0||maximaF0>=1)throw new Error('Cannot represent this source F0 with the supported glTF mapping');
 const sqrtF0=Math.sqrt(maximaF0),ior=(1+sqrtF0)/(1-sqrtF0);
 const glowColor=area.parameters.GeneralGlowColor??area.parameters.GeneralHeatGlowColor;
 const emissiveStrength=Math.max(1,...glowColor.slice(0,3));
 const member=family.members[basename(area.shader,'.fx')];
 if(!member?.annotations?.AlbedoMap?.Tr2sRGB)throw new Error('Unverified albedo colour space');
 const samples=[];let clippedBase=0;
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const k=(y*width+x)*4,u=(x+0.5)/width,v=(y+0.5)/height;
  const at=(name,c=0)=>sampleSurfaceMap(textures[name],width,height,x,y,c);
  const inputs={material:at('MaterialMap'),paint:at('PaintMaskMap'),roughness:at('RoughnessMap'),dirt:at('DirtMap'),glow:at('GlowMap'),albedo:[0,1,2].map(c=>srgbToLinear(at('AlbedoMap',c))),noise:[0,1,2,3].map(c=>sample(textures.DustNoiseMap,u*20,v*20,c))};
  if(textures.SailsDetailMap){
   const [tiling,rotation]=area.parameters.SailsDetailData;
   const du=u*tiling,dv=v*tiling;
   inputs.sails=sample(textures.SailsDetailMap,du*Math.cos(rotation)-dv*Math.sin(rotation),du*Math.sin(rotation)+dv*Math.cos(rotation),0);
  }
  const result=surface(area,inputs,u,v);
  for(let c=0;c<3;c++){
   if(result.base[c]>1)clippedBase++;
   buffers.baseColor[k+c]=byte(linearToSrgb(result.base[c]));
   buffers.specularColor[k+c]=byte(linearToSrgb(result.f0[c]/maximaF0));
   buffers.emissive[k+c]=byte(linearToSrgb(result.emission[c]/emissiveStrength));
  }
  buffers.metallicRoughness[k]=255;buffers.metallicRoughness[k+1]=byte(result.roughness);buffers.metallicRoughness[k+2]=0;
  for(const b of Object.values(buffers))b[k+3]=255;
  if((x===100&&y===200)||(x===512&&y===512))samples.push({x,y,inputs,result});
 }
 const paths={};
 for(const [kind,data]of Object.entries(buffers)){
  const name=`area-${area.index}-${kind}.png`;const png=encodePng(width,height,data);
  writeFileSync(join(outputDirectory,name),png);paths[kind]=`materials/${name}`;
 }
 const normal=textures.NormalMap;
 const rgb=new Uint8Array(normal.data.length);
 for(let k=0;k<rgb.length;k+=4){
  const x=(normal.data[k]/255+0.0020000000949949026)*2-1,y=(normal.data[k+1]/255+0.0020000000949949026)*2-1,length=Math.hypot(x,y,1);
  rgb[k]=byte(x/length*0.5+0.5);rgb[k+1]=byte(y/length*0.5+0.5);rgb[k+2]=byte(1/length*0.5+0.5);rgb[k+3]=255;
 }
 const normalName=`area-${area.index}-normal.png`;
 writeFileSync(join(outputDirectory,normalName),encodePng(normal.width,normal.height,rgb));
 return {index:area.index,name:area.name,shader:area.shader,paths,normal:`materials/${normalName}`,ior,maximaF0,emissiveStrength,clippedBase,samples};
}
