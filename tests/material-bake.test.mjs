import test from 'node:test';
import assert from 'node:assert/strict';
import {sample,sampleSurfaceMap} from '../pipeline/material-bake.mjs';
const map={width:2,height:1,data:new Uint8Array([0,64,128,255,255,128,64,255])};
test('matching-size bake preserves original texels and channels',()=>{
 assert.equal(sampleSurfaceMap(map,2,1,0,0,1),64/255);
 assert.equal(sampleSurfaceMap(map,2,1,1,0,0),1);
});
test('mixed-size source maps interpolate at the same surface UV',()=>{
 assert.equal(sampleSurfaceMap(map,1,1,0,0),0.5);
 const constant={width:1,height:1,data:new Uint8Array([51,102,153,255])};
 for(let y=0;y<4;y++)for(let x=0;x<4;x++)assert.equal(sampleSurfaceMap(constant,4,4,x,y,2),153/255);
});
test('source sampling repeats in both UV directions',()=>{
 assert.equal(sample(map,.25,.5,0),sample(map,1.25,-.5,0));
 assert.equal(sample(map,.75,.5,0),sample(map,-.25,1.5,0));
});
test('surface evaluation preserves resolved source parameters across texels',async()=>{
 const {surface}=await import('../pipeline/material-bake.mjs');
 const inputs={material:0,paint:0,roughness:.5,dirt:0,glow:0,albedo:[1,1,1],noise:[.5,.5,.5,.5]};
 const area={shader:'quad/quadv5.fx',parameters:{Mtl1DiffuseColor:[.3,.4,.5,1]}};
 const first=surface(area,inputs,0,0);
 assert.deepEqual(first.base,[.3,.4,.5]);
 assert.deepEqual(surface(area,inputs,.5,.5),first);
 const other={...area,parameters:{Mtl1DiffuseColor:[.6,.7,.8,1]}};
 assert.deepEqual(surface(other,inputs,0,0).base,[.6,.7,.8]);
});
