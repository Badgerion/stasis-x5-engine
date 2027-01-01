// Guest-owned WOFF2 decoding and variable TrueType outline extraction.
// No host font access or host callbacks. Decompression and outline extraction
// finish synchronously; only bounded parsed glyph data survives in JS heaps.
use std::{collections::BTreeSet, io::{Read,Error as IoError,ErrorKind}, slice};
use serde_json::json;
use ttf_parser::{Face,GlyphId,OutlineBuilder,Tag};

const IN:usize=1024*1024;
const SFNT:usize=4*IN;
const OUT:usize=4*IN;
const GLYPHS:usize=1024;
const STATIC_GLYPHS:usize=2048;
const POINTS:usize=65536;
const PER_GLYPH:usize=512;
const MAP:usize=8192;
type Error=&'static str;
type R<T>=Result<T,Error>;
fn b16(b:&[u8],i:usize)->R<u16>{Ok(u16::from_be_bytes(b.get(i..i+2).ok_or("font bounds")?.try_into().map_err(|_|"font bounds")?))}
fn b32(b:&[u8],i:usize)->R<u32>{Ok(u32::from_be_bytes(b.get(i..i+4).ok_or("font bounds")?.try_into().map_err(|_|"font bounds")?))}
fn take(b:&mut &[u8],n:usize)->R<Vec<u8>>{let x=b.get(..n).ok_or("font bounds")?.to_vec();*b=&b[n..];Ok(x)}
fn byte(b:&mut &[u8])->R<u8>{let x=*b.first().ok_or("font bounds")?;*b=&b[1..];Ok(x)}
fn base128(b:&mut &[u8])->R<usize>{let mut value=0u32;for i in 0..5{let x=byte(b)?;if (i==0&&x==128)||value&0xfe000000!=0{return Err("invalid WOFF2 Base128")}value=(value<<7)|u32::from(x&127);if x&128==0{return Ok(value as usize)}}Err("invalid WOFF2 Base128")}
fn compact255(b:&mut &[u8])->R<usize>{Ok(match byte(b)?{253=>b16(&take(b,2)?,0)? as usize,254=>byte(b)? as usize+506,255=>byte(b)? as usize+253,x=>x as usize})}
// WOFF2 standardized known table indices. Only TrueType, no collection.
const TAGS:[&[u8;4];63]=[b"cmap",b"head",b"hhea",b"hmtx",b"maxp",b"name",b"OS/2",b"post",b"cvt ",b"fpgm",b"glyf",b"loca",b"prep",b"CFF ",b"VORG",b"EBDT",b"EBLC",b"gasp",b"hdmx",b"kern",b"LTSH",b"PCLT",b"VDMX",b"vhea",b"vmtx",b"BASE",b"GDEF",b"GPOS",b"GSUB",b"EBSC",b"JSTF",b"MATH",b"CBDT",b"CBLC",b"COLR",b"CPAL",b"SVG ",b"sbix",b"acnt",b"avar",b"bdat",b"bloc",b"bsln",b"cvar",b"fdsc",b"feat",b"fmtx",b"fvar",b"gvar",b"hsty",b"just",b"lcar",b"mort",b"morx",b"opbd",b"prop",b"trak",b"Zapf",b"Silf",b"Glat",b"Gloc",b"Feat",b"Sill"];
struct Header {decoded:usize,glyf:Option<(usize,usize)>,variable:bool}
fn preflight(input:&[u8])->R<Header>{
    if input.len()<48||input.len()>IN||&input[0..4]!=b"wOF2"||b32(input,4)?!=0x10000||b32(input,8)? as usize!=input.len()||b16(input,14)?!=0{return Err("unsupported WOFF2 header")}
    let n=b16(input,12)? as usize;let declared=b32(input,16)? as usize;
    if n==0||n>64||declared<12||declared>SFNT{return Err("WOFF2 header cap")}
    let mut dir=&input[48..];let mut decoded=0usize;let mut sfnt=12+16*n;let mut glyf=None;let mut seen=BTreeSet::new();
    for _ in 0..n {
        let flag=byte(&mut dir)?;let format=flag>>6;let index=(flag&63)as usize;
        let tag:[u8;4]=if index==63{take(&mut dir,4)?.try_into().map_err(|_|"tag bounds")?}else{*TAGS[index]};
        if !seen.insert(tag)||[b"CFF ",b"CFF2",b"COLR",b"CBDT",b"sbix",b"SVG "].contains(&&tag){return Err("unsupported or duplicate WOFF2 table")}
        let orig=base128(&mut dir)?;sfnt=sfnt.checked_add((orig.checked_add(3).ok_or("table cap")?)&!3).ok_or("table cap")?;if sfnt>SFNT{return Err("SFNT directory cap")}
        let transformed=if &tag==b"glyf"||&tag==b"loca"{if ![0,3].contains(&format){return Err("unsupported glyf transform")}format==0}else{if format!=0&&(&tag!=b"hmtx"||format!=1){return Err("unsupported WOFF2 transform")}format!=0};
        let len=if transformed{base128(&mut dir)?}else{orig};
        if &tag==b"loca"&&transformed&&len!=0{return Err("invalid transformed loca")}
        if &tag==b"glyf"&&transformed{glyf=Some((decoded,len));}
        decoded=decoded.checked_add(len).ok_or("decoded cap")?;if decoded>SFNT{return Err("decoded table cap")}
    }
    let compressed=b32(input,20)? as usize;if compressed==0||compressed>dir.len(){return Err("compressed block bounds")}
    let variable=seen.contains(b"fvar");
    if !seen.contains(b"glyf")||!seen.contains(b"loca")||variable!=seen.contains(b"gvar"){return Err("supported TrueType tables required")}
    Ok(Header{decoded,glyf,variable})
}
fn transformed_glyph_preflight(data:&[u8],glyph_cap:usize)->R<()>{
    if data.len()<36{return Err("transformed glyf header")}
    let count=b16(data,4)? as usize;
    if count==0||count>glyph_cap||b16(data,6)?>1{return Err("transformed glyph cap")}
    let mut at:usize=36;let mut streams=Vec::new();
    for i in 0..7{let len=b32(data,8+4*i)? as usize;let end=at.checked_add(len).ok_or("glyph stream cap")?;streams.push(data.get(at..end).ok_or("glyph stream bounds")?);at=end;}
    let contours=streams[0];let mut points=streams[1];if contours.len()!=count*2{return Err("contour stream size")}
    let mut total=0;
    for i in 0..count{let n=b16(contours,i*2)?;if n==0xffff{continue}if n>128{return Err("contour count cap")}
        let mut glyph=0usize;for _ in 0..n{let p=compact255(&mut points)?;if p==0{return Err("empty contour")}glyph=glyph.checked_add(p).ok_or("point cap")?;}
        total+=glyph;if glyph>PER_GLYPH||total>POINTS{return Err("transformed point cap")}
    }
    if !points.is_empty(){return Err("extra transformed point data")}
    Ok(())
}
fn decode(input:&[u8])->R<(Vec<u8>,bool)>{
    let header=preflight(input)?;
    let mut decompress=|data:&[u8],expected:usize|->Result<Vec<u8>,Box<dyn std::error::Error>>{
        let invalid=||IoError::new(ErrorKind::InvalidData,"bounded WOFF2 decompression or glyph preflight failed");
        if expected!=header.decoded||expected>SFNT{return Err(Box::new(invalid()))}
        let decoder=brotli_decompressor::Decompressor::new(data,4096);
        let mut output=Vec::with_capacity(expected);
        decoder.take(expected as u64+1).read_to_end(&mut output)?;
        if output.len()!=expected{return Err(Box::new(invalid()))}
        if let Some((start,len))=header.glyf{let s=output.get(start..start+len).ok_or_else(invalid)?;transformed_glyph_preflight(s,if header.variable{GLYPHS}else{STATIC_GLYPHS}).map_err(|_|invalid())?;}
        Ok(output)
    };
    let ttf=wuff::decompress_woff2_with_custom_brotli(input,&mut decompress).map_err(|_|"WOFF2 decoding failed")?;
    if ttf.len()>SFNT{return Err("reconstructed SFNT cap")}
    Ok((ttf,header.variable))
}
struct Outline{done:Vec<Vec<[f32;3]>>,current:Vec<[f32;3]>,count:usize,bad:bool}
impl Outline {
    fn new()->Self{Self{done:Vec::new(),current:Vec::new(),count:0,bad:false}}
    fn push(&mut self,x:f32,y:f32,on:bool){if self.count>=PER_GLYPH||!x.is_finite()||!y.is_finite()||x.abs()>32767.0||y.abs()>32767.0{self.bad=true;return}
        self.count+=1;self.current.push([x,y,if on{1.0}else{0.0}]);}
    fn finish(&mut self){if !self.current.is_empty(){self.done.push(std::mem::take(&mut self.current));if self.done.len()>128{self.bad=true;}}}
}
impl OutlineBuilder for Outline{
    fn move_to(&mut self,x:f32,y:f32){self.finish();self.push(x,y,true);}
    fn line_to(&mut self,x:f32,y:f32){self.push(x,y,true);}
    fn quad_to(&mut self,x1:f32,y1:f32,x:f32,y:f32){self.push(x1,y1,false);self.push(x,y,true);}
    fn curve_to(&mut self,_:f32,_:f32,_:f32,_:f32,_:f32,_:f32){self.bad=true;}
    fn close(&mut self){self.finish();}
}
fn glyph_data<'a>(ttf:&'a [u8],count:usize)->R<Vec<&'a [u8]>>{
    if ttf.len()<12||b32(ttf,0)?!=0x10000{return Err("not static SFNT container")}
    let n=b16(ttf,4)? as usize;if n==0||n>64||12+16*n>ttf.len(){return Err("SFNT table directory")}
    let mut head=None;let mut loca=None;let mut glyf=None;
    for i in 0..n{let a=12+i*16;let tag=&ttf[a..a+4];let off=b32(ttf,a+8)? as usize;let len=b32(ttf,a+12)? as usize;let d=ttf.get(off..off.checked_add(len).ok_or("table bounds")?).ok_or("table bounds")?;
        match tag{b"head"=>head=Some(d),b"loca"=>loca=Some(d),b"glyf"=>glyf=Some(d),_=>{}}
    }
    let h=head.ok_or("head missing")?;let l=loca.ok_or("loca missing")?;let g=glyf.ok_or("glyf missing")?;
    let format=b16(h,50)?;if format>1{return Err("loca format")}
    let off=|i|->R<usize>{if format==0{Ok(b16(l,i*2)? as usize*2)}else{Ok(b32(l,i*4)? as usize)}};
    let mut out=Vec::with_capacity(count);for i in 0..count{let a=off(i)?;let b=off(i+1)?;out.push(g.get(a..b).ok_or("glyph bounds")?);}Ok(out)
}
// Limit expanded component graph work before ttf-parser recursively outlines
// it. A malicious DAG can otherwise have exponential visits even if the
// OutlineBuilder ignores extra points. No cyclic/oversized graph is admitted.
fn composite_preflight(raw:&[&[u8]])->R<()> {
    let mut simple=vec![0usize;raw.len()];let mut edges=vec![Vec::<usize>::new();raw.len()];let mut edge_total=0;
    for (i,b) in raw.iter().enumerate(){if b.is_empty(){continue}
        if b.len()<10{return Err("glyph header bounds")}
        let n=b16(b,0)? as i16;
        if n>=0{
            let n=n as usize;if n>128||10+2*n>b.len(){return Err("simple glyph contour cap")}
            if n!=0{let mut last=None;for j in 0..n{let p=b16(b,10+2*j)? as usize;if last.is_some_and(|prev|p<=prev){return Err("contour order")}last=Some(p);}
                simple[i]=last.unwrap_or(0)+1;if simple[i]>PER_GLYPH{return Err("simple glyph point cap")}}
            continue
        }
        if n!=-1{return Err("unsupported composite glyph kind")}
        let mut pos=10;
        loop{
            let flags=b16(b,pos)?;let child=b16(b,pos+2)? as usize;pos+=4;
            if child>=raw.len()||edges[i].len()>=32{return Err("composite component cap")}
            edges[i].push(child);edge_total+=1;if edge_total>4096{return Err("font component edge cap")}
            pos+=if flags&1!=0{4}else{2};
            let transforms=[flags&8!=0,flags&64!=0,flags&128!=0];if transforms.iter().filter(|x|**x).count()>1{return Err("composite transform flags")}
            pos+=if transforms[0]{2}else if transforms[1]{4}else if transforms[2]{8}else{0};
            if pos>b.len(){return Err("composite data bounds")}
            if flags&32==0{if flags&256!=0{let ins=b16(b,pos)? as usize;pos+=2;if pos+ins>b.len(){return Err("composite instruction bounds")}}break;}
        }
    }
    fn visit(i:usize,depth:usize,edges:&[Vec<usize>],simple:&[usize],mark:&mut [u8],memo:&mut [(usize,usize,usize)])->R<(usize,usize,usize)>{
        if depth>16||mark[i]==1{return Err("composite recursion/cycle cap")}
        if mark[i]==2{let m=memo[i];if depth+m.2>16{return Err("composite recursion cap")}return Ok(m)}
        mark[i]=1;let mut p=simple[i];let mut w=1usize;let mut h=0usize;
        for child in &edges[i]{let (cp,cw,ch)=visit(*child,depth+1,edges,simple,mark,memo)?;p+=cp;w+=cw;h=h.max(ch+1);if p>PER_GLYPH||w>256{return Err("expanded composite work/point cap")}}
        let m=(p,w,h);memo[i]=m;mark[i]=2;Ok(m)
    }
    let mut mark=vec![0;raw.len()];let mut memo=vec![(0,0,0);raw.len()];let mut total=0;
    for i in 0..raw.len(){total+=visit(i,0,&edges,&simple,&mut mark,&mut memo)?.0;if total>POINTS{return Err("expanded font point cap")}}
    Ok(())
}
fn instance(input:&[u8],weight:u32)->R<Vec<u8>>{
    if weight<100||weight>900||weight%100!=0{return Err("unsupported integer weight")}
    let (ttf,variable)=decode(input)?;let mut face=Face::parse(&ttf,0).map_err(|_|"invalid reconstructed face")?;
    let count=face.number_of_glyphs() as usize;if count==0||count>(if variable{GLYPHS}else{STATIC_GLYPHS}){return Err("glyph count cap")}
    if face.is_italic(){return Err("unsupported font style")}
    let axes=face.variation_axes();
    if variable{
        if axes.len()!=1{return Err("only one wght axis supported")}
        let axis=axes.get(0).ok_or("missing wght axis")?;
        if axis.tag!=Tag::from_bytes(b"wght")||!axis.min_value.is_finite()||!axis.max_value.is_finite()||(weight as f32)<axis.min_value||(weight as f32)>axis.max_value{return Err("weight outside native variable font axis")}
        face.set_variation(Tag::from_bytes(b"wght"),weight as f32).ok_or("cannot set variable weight")?;
    }else if axes.len()!=0||face.tables().os2.is_none()||u32::from(face.weight().to_number())!=weight||face.is_italic(){return Err("unsupported static font weight or style")}

    let units=face.units_per_em();let asc=face.ascender();let desc=face.descender();
    if !(16..=16384).contains(&units)||asc<0||desc>0{return Err("font metric bounds")}
    let raw_glyphs=glyph_data(&ttf,count)?;composite_preflight(&raw_glyphs)?;
    let mut points=0;let mut glyphs=Vec::with_capacity(count);
    for (i,raw) in raw_glyphs.iter().enumerate(){
        let id=GlyphId(i as u16);let advance=face.glyph_hor_advance(id).ok_or("missing variable advance")?;
        let mut outline=Outline::new();let result=face.outline_glyph(id,&mut outline);outline.finish();
        if outline.bad{return Err("instanced outline cap/unsupported curves")}
        if result.is_none()&&(!raw.is_empty()&&b16(raw,0)?!=0||outline.count!=0){return Err("malformed instanced outline")}
        points+=outline.count;if points>POINTS{return Err("instanced point cap")}
        // On-curve marker is encoded as boolean for the existing canvas rasterizer.
        let contours:Vec<Vec<_>>=outline.done.iter().map(|c|c.iter().map(|p|json!([p[0],p[1],p[2]!=0.0])).collect()).collect();
        glyphs.push(json!({"advance":advance,"contours":contours}));
    }
    let mut cmap=Vec::new();
    for cp in 0..=65535{if let Some(ch)=char::from_u32(cp){if let Some(g)=face.glyph_index(ch){if g.0 as usize>=count{return Err("cmap index bounds")}if cmap.len()>=MAP{return Err("cmap entry cap")}cmap.push((cp,g.0));}}}
    let output=serde_json::to_vec(&json!({"units":units,"asc":asc,"desc":desc,"glyphs":glyphs,"cmap":cmap,"pointsTotal":points,"weight":weight,"variable":variable})).map_err(|_|"font serialization")?;
    if output.len()>OUT{return Err("font output cap")}
    Ok(output)
}
#[no_mangle] pub unsafe extern "C" fn stasis_font_instance(input:*const u8,len:usize,weight:u32,out_len:*mut usize)->*mut u8 {
    if input.is_null()||out_len.is_null()||len>IN{return std::ptr::null_mut()}
    *out_len=0;
    match instance(slice::from_raw_parts(input,len),weight){
        // QuickJS JSON tokenization reads the sentinel at buf[buf_len].
        // Report the logical JSON length, but allocate (and free) one extra
        // byte. Never rely on adjacent allocator memory being zero.
        Ok(mut data)=>{*out_len=data.len();data.push(0);Box::into_raw(data.into_boxed_slice()) as *mut u8},
        Err(e)=>{super::error(e);std::ptr::null_mut()}
    }
}
#[no_mangle] pub unsafe extern "C" fn stasis_font_instance_free(ptr:*mut u8,len:usize){
    if !ptr.is_null(){if let Some(allocation_len)=len.checked_add(1){drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr,allocation_len)))}}
}
#[cfg(test)] mod tests {
 use super::*;
 #[test] fn header_limits(){assert!(preflight(&[0;48]).is_err());}
 #[test] fn static_glyph_count_is_separately_bounded(){
    let valid=include_bytes!("../../../test/fixtures/original-static-triangle.woff2");
    let v:serde_json::Value=serde_json::from_slice(&instance(valid,400).unwrap()).unwrap();assert_eq!(v["variable"],false);assert_eq!(v["glyphs"][1]["advance"],760);
    let oversized=include_bytes!("../../../test/fixtures/original-static-oversized.woff2");assert!(instance(oversized,400).is_err());
 }

 #[test] fn ffi_json_buffer_has_owned_terminator(){
    let b=include_bytes!("../../../test/fixtures/original-variable-triangle.woff2");
    let mut len=0;unsafe{let p=stasis_font_instance(b.as_ptr(),b.len(),600,&mut len);
    assert!(!p.is_null());assert!(len>0);assert_eq!(*p.add(len),0);
    let bytes=std::slice::from_raw_parts(p,len);
    let v:serde_json::Value=serde_json::from_slice(bytes).unwrap();assert_eq!(v["weight"],600);
    stasis_font_instance_free(p,len);}
 }
 #[test] fn actual_original_variable_fixture(){let b=include_bytes!("../../../test/fixtures/original-variable-triangle.woff2");let data=instance(b,600).unwrap();let v:serde_json::Value=serde_json::from_slice(&data).unwrap();assert_eq!(v["weight"],600);assert_eq!(v["glyphs"][1]["advance"],860);}
}
