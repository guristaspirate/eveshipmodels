/** Lossless RGBA PNG writing and approved native DDS decoding. */
import {deflateSync} from 'node:zlib';
import {readFileSync} from 'node:fs';
import {CjsDdsFormat} from '@carbonenginejs/runtime/resource/formats/dds';

const crcTable=Array.from({length:256},(_,i)=>{
 let c=i;for(let bit=0;bit<8;bit++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0;
});
function crc32(bytes){let c=0xffffffff;for(const b of bytes)c=crcTable[(c^b)&255]^(c>>>8);return(c^0xffffffff)>>>0;}
function chunk(type,data){
 const label=Buffer.from(type),result=Buffer.alloc(data.length+12);
 result.writeUInt32BE(data.length);label.copy(result,4);Buffer.from(data).copy(result,8);
 result.writeUInt32BE(crc32(Buffer.concat([label,data])),8+data.length);return result;
}
export function encodePng(width,height,rgba){
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<=0||height<=0||rgba.length!==width*height*4)throw new Error('Invalid RGBA dimensions');
 const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(width);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=6;
 const rows=Buffer.alloc(height*(width*4+1));
 for(let y=0;y<height;y++)rows.set(rgba.subarray(y*width*4,(y+1)*width*4),y*(width*4+1)+1);
 return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);
}
export function decodeDds(path){
 const result=CjsDdsFormat.read(readFileSync(path),{emit:'rgba'});
 if(result.isVolume||result.depth!==1||result.pixelFormat!=='rgba8unorm'||result.data.length!==result.width*result.height*4)throw new Error(`Unsupported DDS output: ${path}`);
 return result;
}
export const clamp=x=>Math.max(0,Math.min(1,x));
export const srgbToLinear=x=>x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4;
export const linearToSrgb=x=>x<=0.0031308?12.92*x:1.055*x**(1/2.4)-0.055;
export const byte=x=>Math.round(clamp(x)*255);
