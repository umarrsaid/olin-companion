// Continuous procedural mouth layer for OLIN v1.9. No dependency on THREE in core math.
// [half-width, upper opening, lower opening, corner lift, teeth visibility, tongue visibility, bottom teeth]
export const SHAPES={"neutral":[55,0.5,2,4,0,0,0],"aa":[58.2,23.27,41.27,9,1,0.9,0],"ih":[60.7,13.6,22.93,6,1,0.5,0],"ee":[69.7,12.93,15.6,8,1,0,0.8],"ou":[19.2,22.27,28.93,0,0.25,0.7,0],"oh":[35.7,24.93,39.6,0,0.8,0.8,0],"fv":[52.7,13.6,25.6,6,1,0,0],"dental":[51.2,16.93,31.6,8,0.85,1,0],"sz":[63.7,11.6,12.93,4,1,0,1],"sh":[30.7,18.6,28.6,3,0.8,0,0.8],"kg":[45.2,14.27,30.27,8,0.8,0.5,0],"schwa":[37.7,11.27,23.93,5,0.75,0.5,0],"rr":[40.2,14.6,27.27,7,0.75,0.8,0],"mbp":[50,0.15,0.15,1,0,0,0],"laugh":[74,14,34,8,1,1,0],"crying":[53,14,4,-11,0.4,0,0]};
export const clamp=(n,a=0,b=1)=>Math.max(a,Math.min(b,n));
export function cueIndex(cues,t){let lo=0,hi=cues.length-1;if(hi<0||t<cues[0].time)return -1;while(lo<hi){let mid=Math.ceil((lo+hi)/2);if(cues[mid].time<=t)lo=mid;else hi=mid-1}return lo}
const mix=(a,b,t)=>a.map((x,i)=>x+(b[i]-x)*t);const ease=t=>{t=clamp(t);return t*t*(3-2*t)};
export function articulation(cues,t,level=0.8,emotion='neutral'){
 let i=cueIndex(cues,t);let name=i<0?'neutral':cues[i].viseme;let a=SHAPES[name]||SHAPES.neutral,shape=[...a];
 if(i>=0){let elapsed=t-cues[i].time,next=cues[i+1],prev=cues[i-1],dur=next?next.time-cues[i].time:.09;let edge=Math.min(.038,dur*.30);
 // Keep closures intact through the centre of consonants. Short transitions occupy only their boundary windows.
 if(prev&&elapsed<edge&&edge>0)shape=mix(SHAPES[prev.viseme]||SHAPES.neutral,a,.5+.5*ease(elapsed/edge));
 else if(next&&dur-elapsed<edge&&edge>0)shape=mix(a,SHAPES[next.viseme]||SHAPES.neutral,.5*(1-ease((dur-elapsed)/edge)));
 }
 if(name==='mbp'){shape[1]=Math.min(shape[1],1);shape[2]=Math.min(shape[2],1);shape[4]=0;shape[5]=0;shape[6]=0}
 const strength=clamp(level);shape[1]*=strength;shape[2]*=strength;
 if(name!=='mbp'&&name!=='neutral'){
  if(emotion==='happy'){shape[3]+=4}
  if(emotion==='sad'||emotion==='annoyed'||emotion==='angry'){shape[3]-=emotion==='sad'?4:2}
 }
 return {name,shape};
}
// RMS with peak normalization, asymmetric attack/release; gain is bounded.
export class Envelope {constructor(){this.value=0;this.peak=.035} update(samples,dt){let ss=0;for(const x of samples)ss+=x*x;let rms=Math.sqrt(ss/Math.max(1,samples.length));this.peak=Math.max(.025,rms,this.peak*Math.exp(-dt*.8));let target=rms<.004?0:clamp((rms-.004)/Math.max(.025,this.peak*.8));let tau=target>this.value?.035:.10;this.value+=(target-this.value)*(1-Math.exp(-dt/tau));return this.value}reset(){this.value=0;this.peak=.035}}
export class DynamicMouth {
 constructor(THREE,mesh){this.mesh=mesh;this.source=mesh.material.map;this.base=this.source.image;this.canvas=document.createElement('canvas');this.canvas.width=408;this.canvas.height=204;this.ctx=this.canvas.getContext('2d');this.texture=new THREE.CanvasTexture(this.canvas);this.texture.flipY=false;this.texture.colorSpace=this.source.colorSpace;this.texture.generateMipmaps=false;this.texture.minFilter=THREE.LinearFilter;this.texture.magFilter=THREE.LinearFilter;mesh.material=mesh.material.clone();mesh.material.map=this.texture;mesh.material.needsUpdate=true;this.last='';}
 draw(shape){let key=shape.map(x=>Math.round(x*5)/5).join(',');if(key===this.last)return;this.last=key;let [w,u,d,c,teeth,tongue,bottom]=shape;let g=this.ctx;g.setTransform(2,0,0,2,0,0);g.globalCompositeOperation='source-over';g.clearRect(0,0,204,102);g.drawImage(this.base,0,0,204,102);let x=102,y=51,L=x-w,R=x+w,cy=y-c;
 function outline(){g.beginPath();g.moveTo(L,cy);g.bezierCurveTo(x-w*.55,y-u,x+w*.55,y-u,R,cy);g.bezierCurveTo(x+w*.65,y+d,x-w*.65,y+d,L,cy);g.closePath()}
 // Lip contour and single cavity: never blend two opaque skin patches.
 if(u+d<3.5){g.beginPath();g.moveTo(L,cy);g.quadraticCurveTo(x,y+3,R,cy);g.strokeStyle='#743a2c';g.lineWidth=3;g.lineCap='round';g.stroke();}
 else {outline();let fill=g.createLinearGradient(0,y-u,0,y+d);fill.addColorStop(0,'#442020');fill.addColorStop(1,'#8a342e');g.fillStyle=fill;g.fill();g.save();g.clip();
 if(teeth>.04){g.globalAlpha=clamp(teeth);g.beginPath();g.moveTo(L+3,cy-2);g.quadraticCurveTo(x,y-u-2,R-3,cy-2);g.lineTo(R-5,cy+Math.min(9,(u+d)*.27));g.quadraticCurveTo(x,y-u+Math.min(15,(u+d)*.36),L+5,cy+Math.min(9,(u+d)*.27));g.closePath();g.fillStyle='#fff4e7';g.fill();g.globalAlpha=1;}
 if(tongue>.04){g.globalAlpha=clamp(tongue);g.beginPath();g.ellipse(x,y+d*.60,w*.53,Math.max(1,d*.29),0,0,Math.PI*2);g.fillStyle='#e88a80';g.fill();g.globalAlpha=1;}
 if(bottom>.04){g.globalAlpha=clamp(bottom);g.fillStyle='#eedbcc';g.beginPath();g.ellipse(x,y+d*.78,w*.78,Math.max(1,d*.28),0,0,Math.PI*2);g.fill();g.globalAlpha=1;}
 g.restore();outline();g.strokeStyle='#713529';g.lineWidth=2.6;g.lineJoin='round';g.stroke();}
 g.globalCompositeOperation='destination-in';g.drawImage(this.base,0,0,204,102);g.globalCompositeOperation='source-over';this.texture.needsUpdate=true;
 }
 dispose(){this.texture.dispose();this.mesh.material.dispose()}
}
