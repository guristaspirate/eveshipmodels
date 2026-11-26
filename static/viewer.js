import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';

function disposeModel(model){
 if(!model)return;
 const textures=new Set(),materials=new Set();
 model.traverse(object=>{if(object.geometry)object.geometry.dispose();for(const material of Array.isArray(object.material)?object.material:object.material?[object.material]:[]){materials.add(material);for(const value of Object.values(material))if(value?.isTexture)textures.add(value);}});
 for(const texture of textures){texture.source?.data?.close?.();texture.dispose();}
 for(const material of materials)material.dispose();
}

export class ShipViewer{
 constructor(container){
  this.container=container;this.scene=new THREE.Scene();this.scene.background=new THREE.Color('#0e141c');this.model=null;this.request=null;this.token=0;
  this.renderer=new THREE.WebGLRenderer({antialias:true});this.renderer.setPixelRatio(Math.min(devicePixelRatio,2));this.renderer.toneMapping=THREE.ACESFilmicToneMapping;this.renderer.toneMappingExposure=1.8;
  this.renderer.domElement.setAttribute('aria-label','3D model preview');container.prepend(this.renderer.domElement);
  this.camera=new THREE.PerspectiveCamera(35,1,0.1,100000);this.controls=new OrbitControls(this.camera,this.renderer.domElement);this.controls.enableDamping=true;
  const pmrem=new THREE.PMREMGenerator(this.renderer),room=new RoomEnvironment();this.environment=pmrem.fromScene(room,0.04);this.scene.environment=this.environment.texture;room.dispose();pmrem.dispose();
  const key=new THREE.DirectionalLight(0xffe2c7,3);key.position.set(100,150,100);this.scene.add(key);const fill=new THREE.DirectionalLight(0xb9d4ff,1.5);fill.position.set(-130,30,-60);this.scene.add(fill);
  this.resizeObserver=new ResizeObserver(()=>this.resize());this.resizeObserver.observe(container);this.resize();
  this.renderer.setAnimationLoop(()=>{this.controls.update();this.renderer.render(this.scene,this.camera);});
  this.keyHandler=event=>{if(!this.model)return;const offset=this.camera.position.clone().sub(this.controls.target);if(event.key==='ArrowLeft'||event.key==='ArrowRight')offset.applyAxisAngle(new THREE.Vector3(0,1,0),event.key==='ArrowLeft'?0.12:-0.12);else if(event.key==='ArrowUp'||event.key==='ArrowDown'){const right=new THREE.Vector3().crossVectors(offset,new THREE.Vector3(0,1,0)).normalize();offset.applyAxisAngle(right,event.key==='ArrowUp'?0.1:-0.1);}else if(event.key==='+'||event.key==='=')offset.multiplyScalar(0.9);else if(event.key==='-')offset.multiplyScalar(1.1);else if(event.key==='Home'){event.preventDefault();this.reset();return;}else return;event.preventDefault();this.camera.position.copy(this.controls.target).add(offset);this.controls.update();};
  container.addEventListener('keydown',this.keyHandler);
 }
 resize(){const {width,height}=this.container.getBoundingClientRect();if(!width||!height)return;this.renderer.setSize(width,height,false);this.camera.aspect=width/height;this.camera.updateProjectionMatrix();}
 clear(){this.token++;this.request?.abort();this.request=null;if(this.model){this.scene.remove(this.model);disposeModel(this.model);this.model=null;}this.controls.autoRotate=false;}
 async load(url,onProgress){
  this.clear();const token=this.token;this.request=new AbortController();
  const response=await fetch(url,{signal:this.request.signal});if(!response.ok)throw new Error('The model file could not be loaded.');
  const size=Number(response.headers.get('content-length')),chunks=[];let loaded=0;
  for await(const chunk of response.body){chunks.push(chunk);loaded+=chunk.length;if(token!==this.token)return false;onProgress(size?Math.round(loaded/size*100):null);}
  const bytes=new Uint8Array(loaded);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  const gltf=await new GLTFLoader().parseAsync(bytes.buffer,'');if(token!==this.token){disposeModel(gltf.scene);return false;}
  this.model=gltf.scene;this.scene.add(this.model);this.reset();return true;
 }
 reset(){if(!this.model)return;const bounds=new THREE.Box3().setFromObject(this.model),center=bounds.getCenter(new THREE.Vector3()),size=bounds.getSize(new THREE.Vector3()).length();this.camera.near=Math.max(0.01,size/1000);this.camera.far=Math.max(100,size*20);this.camera.updateProjectionMatrix();this.camera.position.copy(center).add(new THREE.Vector3(1.1,0.8,1.4).normalize().multiplyScalar(size*1.55));this.controls.target.copy(center);this.controls.minDistance=size*0.2;this.controls.maxDistance=size*5;this.controls.update();}
 setWireframe(enabled){this.model?.traverse(object=>{for(const material of Array.isArray(object.material)?object.material:object.material?[object.material]:[])material.wireframe=enabled;});}
 setRotate(enabled){this.controls.autoRotate=enabled;this.controls.autoRotateSpeed=0.6;}
 dispose(){this.clear();this.resizeObserver.disconnect();this.container.removeEventListener('keydown',this.keyHandler);this.renderer.setAnimationLoop(null);this.controls.dispose();this.environment.dispose();this.renderer.dispose();}
}
