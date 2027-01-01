// Bounded inert SVG image decoder. No scripts, CSS selectors, network,
// external identifiers, DOM insertion, fonts, or generic SVG execution.
(()=>{
const NativeCanvas=OffscreenCanvas,NativePath=Path2D;
function rasterizeSVG(text){
  'use strict';
  const fail=m=>{throw new DOMException(m,'NotSupportedError')},quota=m=>{throw new DOMException(m,'QuotaExceededError')};
  const allow={svg:'width height viewBox fill xmlns',g:'filter fill stroke',defs:'',rect:'x y width height rx ry fill fill-opacity style stroke stroke-width',path:'d fill fill-rule clip-rule stroke stroke-width stroke-linecap style',linearGradient:'id x1 x2 y1 y2 gradientUnits',stop:'offset stop-color stop-opacity style',filter:'id x y width height filterUnits color-interpolation-filters',feFlood:'flood-opacity flood-color result',feColorMatrix:'in result type values',feOffset:'in result dx dy',feGaussianBlur:'in result stdDeviation',feComposite:'in in2 result operator k1 k2 k3 k4',feBlend:'in in2 mode result',feMorphology:'in result operator radius'};
  if(typeof text!=='string'||text.length>131072)quota('SVG source limit');
  text=text.replace(/<!--(?:[^-]|-(?!->))*-->/g,'').trim();
  if(/[&]|<!|<\?/.test(text))fail('SVG entities and declarations are unsupported');
  const stack=[],defs=new Map();let root=null,count=0,at=0,m;
  const tags=/<(\/)?([A-Za-z][A-Za-z0-9]*)([^<>]*?)(\/?)>/g;
  while((m=tags.exec(text))){
    if(text.slice(at,m.index).trim())fail('SVG text is unsupported');at=tags.lastIndex;
    const [,close,name,attrs,self]=m;
    if(!Object.prototype.hasOwnProperty.call(allow,name))fail('Unsupported SVG element '+name);
    if(close){if(attrs.trim()||self||stack.pop()?.name!==name)fail('Mismatched SVG close');continue;}
    if(++count>256||stack.length>16)quota('SVG tree limit');
    const a=Object.create(null),fields=new Set(allow[name].split(' '));let off=0,attr;
    const pattern=/\s+([A-Za-z][A-Za-z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    while((attr=pattern.exec(attrs))){
      if(attrs.slice(off,attr.index).trim()||!fields.has(attr[1])||Object.prototype.hasOwnProperty.call(a,attr[1]))fail('Unsupported or duplicate SVG attribute '+attr[1]);
      off=pattern.lastIndex;a[attr[1]]=attr[2]??attr[3];
    }
    if(attrs.slice(off).trim())fail('Malformed SVG attributes');
    const node={name,a,children:[]};
    if(stack.length)stack.at(-1).children.push(node);else{if(root)fail('Multiple SVG roots');root=node;}
    if(a.id){if(!/^[A-Za-z_][\w.-]{0,127}$/.test(a.id)||defs.has(a.id))fail('Invalid SVG identifier');defs.set(a.id,node);}
    if(!self)stack.push(node);
  }
  if(text.slice(at).trim()||stack.length||root?.name!=='svg'||root.a.xmlns&&root.a.xmlns!=='http://www.w3.org/2000/svg')fail('Malformed SVG document');
  const num=(s,d=0)=>{if(s===undefined)return d;if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s.trim())||!Number.isFinite(+s)||Math.abs(+s)>100000)fail('Invalid SVG numeric value');return +s;};
  const list=(s,n)=>{const v=s?.trim().split(/[ ,]+/).map(x=>num(x))||[];if(v.length!==n)fail('Invalid SVG numeric list');return v;};
  const w=num(root.a.width),h=num(root.a.height),box=root.a.viewBox?list(root.a.viewBox,4):[0,0,w,h];
  if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w>1024||h>1024||w*h>1048576||box[2]<=0||box[3]<=0)quota('SVG raster dimension limit');
  const sx=w/box[2],sy=h/box[3];if(Math.abs(sx-sy)>1e-6)fail('Nonuniform SVG viewBox unsupported');
  const X=x=>(x-box[0])*sx,Y=y=>(y-box[1])*sy,N=w*h,bytes=N*4;
  let work=0;function charge(k=1){work+=N*k;if(work>64000000)quota('SVG raster work limit');}
  const clamp=x=>Math.max(0,Math.min(1,x));
  const rgba=(r,g,b,a=1)=>'rgba('+Math.round(clamp(r)*255)+','+Math.round(clamp(g)*255)+','+Math.round(clamp(b)*255)+','+clamp(a)+')';
  function color(s){
    if(s==='white')return [1,1,1,1];if(s==='black')return [0,0,0,1];if(s==='transparent')return [0,0,0,0];
    if(/^#[0-9a-fA-F]{6}$/.test(s))return [1,3,5].map(i=>parseInt(s.slice(i,i+2),16)/255).concat(1);
    const p=s.match(/^color\(display-p3\s+([^()]*)\)$/);
    if(p){const rgb=list(p[1],3).map(clamp),lin=rgb.map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
      const [r,g,b]=lin,linear=[1.224745*r-.224904*g,-.042058*r+1.042081*g,-.019642*r-.078655*g+1.098537*b];
      return linear.map(v=>{v=clamp(v);return v<=.0031308?v*12.92:1.055*v**(1/2.4)-.055;}).concat(1);}
    fail('Unsupported SVG color '+s);
  }
  function css(a){
    const out={...a};for(const part of (a.style||'').split(';'))if(part.trim()){
      const m=part.match(/^\s*(fill|stroke|fill-opacity|stroke-opacity|stop-color|stop-opacity):\s*(.+?)\s*$/);
      if(!m)fail('Unsupported SVG style declaration');out[m[1]]=m[2];
    }return out;
  }
  function ref(value,kind){
    const id=value?.match(/^url\(#([A-Za-z_][\w.-]{0,127})\)$/)?.[1],found=defs.get(id);
    if(found?.name!==kind)fail('Unsupported SVG reference');return found;
  }
  function paint(ctx,value,opacity){
    if(value==='none')return null;
    if(value.startsWith('url(')){
      const d=ref(value,'linearGradient'),a=d.a;if(a.gradientUnits!=='userSpaceOnUse')fail('Only user-space gradients supported');
      const g=ctx.createLinearGradient(num(a.x1),num(a.y1),num(a.x2),num(a.y2));
      for(const stop of d.children){if(stop.name!=='stop'||stop.children.length)fail('Invalid gradient child');const s=css(stop.a),c=color(s['stop-color']||'black');c[3]*=opacity*clamp(num(s['stop-opacity'],1));g.addColorStop(clamp(num(s.offset)),rgba(...c));}return g;
    }
    const c=color(value);c[3]*=opacity;return rgba(...c);
  }
  function newCtx(){const c=new NativeCanvas(w,h),ctx=c.getContext('2d');ctx.setTransform(sx,0,0,sy,-box[0]*sx,-box[1]*sy);return ctx;}
  const array=()=>new Uint8ClampedArray(bytes);
  function blend(a,b,op='normal',k=[0,0,0,0]){
    charge();const out=array();
    const aw=new Uint32Array(a.buffer,a.byteOffset,a.byteLength/4),bw=new Uint32Array(b.buffer,b.byteOffset,b.byteLength/4),ow=new Uint32Array(out.buffer);
    if(op==='normal'){
      for(let i=0,p=0;i<bytes;i+=4,p++){
        const saByte=a[i+3],daByte=b[i+3];
        if(saByte===255||!daByte&&saByte){ow[p]=aw[p];continue;}
        if(!saByte){if(daByte)ow[p]=bw[p];continue;}
        const sa=saByte/255,da=daByte/255,g=1-sa,alpha=clamp(sa+da*g);
        for(let j=0;j<3;j++)out[i+j]=(a[i+j]*sa+b[i+j]*da*g)/alpha;
        out[i+3]=alpha*255;
      }return out;
    }
    if(op==='out'||op==='in'){
      for(let i=0;i<bytes;i+=4){const sa=a[i+3]/255,da=b[i+3]/255,alpha=clamp(sa*(op==='out'?1-da:da));
        if(alpha){out[i]=a[i];out[i+1]=a[i+1];out[i+2]=a[i+2];}out[i+3]=alpha*255;
      }return out;
    }
    for(let i=0;i<bytes;i+=4){
      const sa=a[i+3]/255,da=b[i+3]/255;
      let alpha,f=1,g=1-sa;
      if(op==='out')f=1-da,g=0;
      else if(op==='in')f=da,g=0;
      else if(op==='arithmetic'){
        alpha=clamp(k[0]*sa*da+k[1]*sa+k[2]*da+k[3]);
        if(alpha&&(k[3]!==0||a[i]||a[i+1]||a[i+2]||b[i]||b[i+1]||b[i+2]))for(let j=0;j<3;j++){const s=a[i+j]/255*sa,d=b[i+j]/255*da;out[i+j]=Math.min(alpha,clamp(k[0]*s*d+k[1]*s+k[2]*d+k[3]))/alpha*255;}
        out[i+3]=alpha*255;continue;
      }else if(op!=='normal')fail('Unsupported SVG composite');
      alpha=clamp(sa*f+da*g);if(alpha)for(let j=0;j<3;j++)out[i+j]=(a[i+j]*sa*f+b[i+j]*da*g)/alpha;out[i+3]=alpha*255;
    }return out;
  }
  function blackAlpha(src){charge();for(let i=0;i<bytes;i+=4)if(src[i]||src[i+1]||src[i+2])fail('Only alpha-mask blur/morphology is supported');}
  // Three bounded box passes approximate a Gaussian on the alpha mask.
  // The real blur is computed, never omitted or substituted by a shape.
  function blur(src,std){
    blackAlpha(src);if(std<0||std>64)quota('SVG blur radius limit');if(std===0)return src.slice();
    let p=new Float32Array(N);for(let i=0;i<N;i++)p[i]=src[i*4+3];
    const ideal=Math.sqrt(4*std*std+1);let lower=Math.floor(ideal);if(!(lower%2))lower--;lower=Math.max(1,lower);const upper=lower+2;
    const smaller=Math.round((12*std*std-3*lower*lower-12*lower-9)/(-4*lower-4));
    for(let pass=0;pass<3;pass++){
      const r=((pass<smaller?lower:upper)-1)/2,div=2*r+1,tmp=new Float32Array(N),next=new Float32Array(N);
      charge(2);
      for(let y=0;y<h;y++){let sum=0,row=y*w;for(let x=0;x<=Math.min(r,w-1);x++)sum+=p[row+x];
        for(let x=0;x<w;x++){tmp[row+x]=sum/div;if(x-r>=0)sum-=p[row+x-r];if(x+r+1<w)sum+=p[row+x+r+1];}}
      for(let x=0;x<w;x++){let sum=0;for(let y=0;y<=Math.min(r,h-1);y++)sum+=tmp[y*w+x];
        for(let y=0;y<h;y++){next[y*w+x]=sum/div;if(y-r>=0)sum-=tmp[(y-r)*w+x];if(y+r+1<h)sum+=tmp[(y+r+1)*w+x];}}p=next;
    }
    const out=array();for(let i=0;i<N;i++)out[i*4+3]=p[i];return out;
  }
  function filter(src,d){
    const f=d.a;if(f.x===undefined||f.y===undefined||f.width===undefined||f.height===undefined||f.filterUnits!=='userSpaceOnUse'||(f['color-interpolation-filters']||'sRGB')!=='sRGB')fail('Unsupported SVG filter coordinate/color mode');
    if(d.children.length>40)quota('SVG filter primitive limit');
    const alpha=array();for(let i=3;i<bytes;i+=4)alpha[i]=src[i];
    const named=new Map([['SourceGraphic',src],['SourceAlpha',alpha]]);let prev=src;
    const input=(v,fallback)=>{if(v===undefined)return fallback;const p=named.get(v);if(!p)fail('Unknown SVG filter input '+v);return p;};
    for(const node of d.children){
      if(node.children.length)fail('Nested SVG filter primitive');const a=node.a,first=input(a.in,prev);let out;
      charge();
      if(node.name==='feFlood'){out=array();const c=color(a['flood-color']||'black');c[3]*=clamp(num(a['flood-opacity'],1));const pixel=new Uint8ClampedArray(c.map(x=>x*255));new Uint32Array(out.buffer).fill(new Uint32Array(pixel.buffer)[0]);}
      else if(node.name==='feColorMatrix'){
        if(a.type!=='matrix')fail('Unsupported SVG color matrix');const v=list(a.values,20);out=array();
        // The common exported shadow matrix writes constant RGB and
        // scales/biases only source alpha. Same equations and clamp,
        // without loading or multiplying irrelevant color channels.
        if([0,1,2,3,5,6,7,8,10,11,12,13,15,16,17].every(i=>v[i]===0)){
          const rgb=new Uint8ClampedArray([clamp(v[4])*255,clamp(v[9])*255,clamp(v[14])*255]);
          for(let i=0;i<bytes;i+=4){const aa=clamp(v[18]*(first[i+3]/255)+v[19]);if(aa){out[i]=rgb[0];out[i+1]=rgb[1];out[i+2]=rgb[2];}out[i+3]=aa*255;}
        }else for(let i=0;i<bytes;i+=4){const r=first[i]/255,g=first[i+1]/255,b=first[i+2]/255,a=first[i+3]/255;const aa=clamp(v[15]*r+v[16]*g+v[17]*b+v[18]*a+v[19]);if(aa)for(let j=0;j<3;j++){const k=j*5;out[i+j]=clamp(v[k]*r+v[k+1]*g+v[k+2]*b+v[k+3]*a+v[k+4])*255;}out[i+3]=aa*255;}
      }else if(node.name==='feOffset'){
        const dx=Math.round(num(a.dx)*sx),dy=Math.round(num(a.dy)*sy);out=array();
        for(let y=Math.max(0,-dy);y<Math.min(h,h-dy);y++){const l=Math.max(0,-dx),r=Math.min(w,w-dx);if(r>l)out.set(first.subarray((y*w+l)*4,(y*w+r)*4),((y+dy)*w+l+dx)*4);}
      }else if(node.name==='feGaussianBlur')out=blur(first,num(a.stdDeviation)*sx);
      else if(node.name==='feComposite')out=blend(first,input(a.in2,src),(a.operator==='over'?'normal':a.operator)||'normal',[1,2,3,4].map(i=>num(a['k'+i])));
      else if(node.name==='feBlend')out=blend(first,input(a.in2,src),a.mode||'normal');
      else if(node.name==='feMorphology'){
        blackAlpha(first);const r=Math.round(num(a.radius)*sx);if(r<0||r>8||a.operator!=='erode')fail('Unsupported SVG morphology');out=array();charge((2*r+1)**2);
        for(let y=r;y<h-r;y++)for(let x=r;x<w-r;x++){let v=255;for(let yy=y-r;yy<=y+r;yy++)for(let xx=x-r;xx<=x+r;xx++)v=Math.min(v,first[(yy*w+xx)*4+3]);out[(y*w+x)*4+3]=v;}
      }else fail('Unsupported SVG filter primitive '+node.name);
      prev=out;if(a.result){if(!/^[\w.-]{1,128}$/.test(a.result))fail('Invalid SVG filter result');named.set(a.result,out);if((named.size+5)*bytes>32*1024*1024)quota('SVG retained filter raster limit');}
    }
    const l=Math.max(0,Math.floor(X(num(f.x)))),t=Math.max(0,Math.floor(Y(num(f.y)))),r=Math.min(w,Math.ceil(X(num(f.x)+num(f.width)))),b=Math.min(h,Math.ceil(Y(num(f.y)+num(f.height))));
    const clipped=array();for(let y=t;y<b;y++)if(r>l)clipped.set(prev.subarray((y*w+l)*4,(y*w+r)*4),(y*w+l)*4);return clipped;
  }
  function draw(node,ctx,inherited){
    const a=css(node.a),fill=a.fill??inherited.fill,stroke=a.stroke??inherited.stroke;
    if(node.name==='defs'){if(node.children.some(n=>!['filter','linearGradient'].includes(n.name)))fail('Unsupported SVG definition');return;}
    if(node.name==='g'){
      if(a.filter){const local=newCtx();for(const child of node.children)draw(child,local,{fill,stroke});const src=local.getImageData(0,0,w,h).data,rendered=filter(src,ref(a.filter,'filter'));
        const dest=ctx.getImageData(0,0,w,h);dest.data.set(blend(rendered,dest.data));ctx.putImageData(dest,0,0);
      }else for(const child of node.children)draw(child,ctx,{fill,stroke});return;
    }
    if(node.children.length)fail('Unexpected SVG shape child');charge();
    let path;
    if(node.name==='rect'){path=new NativePath();const x=num(a.x),y=num(a.y),ww=num(a.width),hh=num(a.height),r=num(a.rx);if(ww<0||hh<0||r<0||a.ry&&num(a.ry)!==r)fail('Unsupported SVG rectangle');if(r)path.roundRect(x,y,ww,hh,r);else path.rect(x,y,ww,hh);}
    else if(node.name==='path'){if(!a.d||a.d.length>32768||/[^MLHVCQZmlhvcqz0-9eE+.,\s-]/.test(a.d))fail('Unsupported SVG path syntax');path=new NativePath(a.d);}
    else fail('Unexpected SVG shape '+node.name);
    if(a['fill-rule']&&!['evenodd','nonzero'].includes(a['fill-rule'])||a['stroke-linecap']&&!['butt','round','square'].includes(a['stroke-linecap']))fail('Unsupported SVG shape style');
    const fp=paint(ctx,fill||'black',clamp(num(a['fill-opacity'],1)));if(fp){ctx.fillStyle=fp;ctx.fill(path,a['fill-rule']==='evenodd'?'evenodd':'nonzero');}
    const sp=paint(ctx,stroke||'none',clamp(num(a['stroke-opacity'],1)));if(sp){ctx.strokeStyle=sp;ctx.lineWidth=num(a['stroke-width'],1);if(a['stroke-linecap'])ctx.lineCap=a['stroke-linecap'];ctx.stroke(path);}
  }
  const ctx=newCtx();for(const child of root.children)draw(child,ctx,{fill:root.a.fill||'black',stroke:'none'});
  return {width:w,height:h,pixels:ctx.getImageData(0,0,w,h).data};
}

__stasisInstallSVGDecoder(rasterizeSVG);
})();
