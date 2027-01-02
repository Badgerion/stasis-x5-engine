//! Numeric Wasm embedding bridge compiled into Stasis's own linear memory.
//! Only a synchronous outer guest checkpoint can snapshot this interpreter.
use std::{collections::{BTreeSet,BTreeMap}, ffi::CString, slice};
use serde_json::json;
use wasmi::{AsContextMut, Caller, Config, EnforcedLimits, Engine, Error, ExternType, Instance, Linker, Memory, MemoryType, Module, Store, StoreLimits, StoreLimitsBuilder, Val, ValType, Func, Ref, RefType, Nullable};

const MAX_BYTES: usize = 2 * 1024 * 1024;
const LARGE_MAX_BYTES: usize = 32 * 1024 * 1024;
const LARGE_MAX_IMPORTS: usize = 1024;
const LARGE_MAX_EXPORTS: usize = 4096;
const LARGE_MAX_TABLE_ELEMENTS: usize = 32768;
const MIN_MEMORY: usize = 16 * 1024 * 1024;
const MAX_MEMORY: usize = 64 * 1024 * 1024;
const MAX_FUEL: u64 = 500_000_000;
const MAX_ARGS: usize = 64;
const MAX_RESULTS: usize = 16;
const MAX_EXPORTS: usize = 1024;
const MAX_IMPORTS: usize = 128;
const MAX_FUNC_REFS: usize = 16384;
const LARGE_MAX_FUNC_REFS: usize=32768;
const FUNC_REF_BIT: usize = 0x8000_0000;

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Value { tag: u32, _padding: u32, bits: u64 }
#[repr(C)]
#[derive(Clone,Copy)]
pub struct Signature { argc: u32, results: u32, args: [u8; MAX_ARGS], result: [u8; MAX_RESULTS] }
#[repr(C)]
pub struct MemoryView { ptr: *mut u8, len: usize }

extern "C" {
    fn stasis_nested_js_import(owner: usize, index: usize, caller: *mut std::ffi::c_void,
        args: *const Value, argc: usize, results: *mut Value, result_count: usize) -> i32;
    fn stasis_nested_failed_memory(owner:usize,data:*const u8,len:usize)->i32;
}

thread_local! { static LAST_ERROR: std::cell::RefCell<CString> =
    std::cell::RefCell::new(CString::new("nested WebAssembly error").unwrap()); }
fn error(e: impl std::fmt::Display) -> i32 {
    let mut msg=e.to_string(); msg.truncate(msg.char_indices().take_while(|(i,_)|*i<1024).last().map(|(i,c)|i+c.len_utf8()).unwrap_or(0));
    LAST_ERROR.with(|v|*v.borrow_mut()=CString::new(msg.replace('\0'," ")).unwrap());
    -1
}
#[no_mangle] pub extern "C" fn sn_error() -> *const std::ffi::c_char { LAST_ERROR.with(|v|v.borrow().as_ptr()) }

fn tag(t: ValType) -> Option<u8> { match t { ValType::I32=>Some(1),ValType::I64=>Some(2),ValType::F32=>Some(3),ValType::F64=>Some(4),_=>None } }
fn to_abi(v:&Val)->Result<Value,Error>{
    let (tag,bits)=match *v{Val::I32(n)=>(1,n as u32 as u64),Val::I64(n)=>(2,n as u64),Val::F32(n)=>(3,n.to_bits() as u64),Val::F64(n)=>(4,n.to_bits()),_=>return Err(Error::new("non-numeric JS boundary value"))};
    Ok(Value{tag,_padding:0,bits})
}
fn from_abi(v:&Value,ty:ValType)->Result<Val,Error>{
    if tag(ty).map(u32::from)!=Some(v.tag){return Err(Error::new("nested Wasm value type mismatch"))}
    Ok(match ty{ValType::I32=>Val::I32(v.bits as i32),ValType::I64=>Val::I64(v.bits as i64),ValType::F32=>Val::F32(f32::from_bits(v.bits as u32).into()),ValType::F64=>Val::F64(f64::from_bits(v.bits).into()),_=>return Err(Error::new("unsupported Wasm value"))})
}
fn kind(t:&ExternType)->&'static str{match t {ExternType::Func(_)=>"function",ExternType::Memory(_)=>"memory",ExternType::Global(_)=>"global",ExternType::Table(_)=>"table"}}
pub struct Compiled { executable:Option<(Engine,Module)>, alias:Option<Signature>, names:Vec<String>, meta:CString, memory_name:Option<String>, memory_import:Option<(String,String)>, large:bool }
struct State { owner:usize, limits:StoreLimits, memory_name:Option<String>, imported_memory:Option<Memory> }
pub struct Live { store:Store<State>, instance:Instance, names:Vec<String>, memory:Option<Memory>, refs:Vec<Func>, ref_ids:BTreeMap<String,usize>, large:bool }

// A stateless direct re-export may be represented by a typed host function
// rather than retaining an independent Wasmi store. Only the type, import
// and export sections are allowed; Wasmi still validates the complete module
// and its single imported and exported numeric function below.
fn adapter_candidate(bytes:&[u8])->bool{
    if bytes.len()>512||!bytes.starts_with(b"\x00asm\x01\x00\x00\x00"){return false;}
    fn leb(bytes:&[u8],i:&mut usize)->Option<usize>{
        let mut n=0;
        for shift in (0..35).step_by(7){
            let b=*bytes.get(*i)?;*i+=1;
            // The entire candidate is <=512 bytes and its counts are tiny.
            if shift>=14&&(b&127)!=0{return None;}
            if shift<14{n|=((b&127) as usize)<<shift;}
            if b&128==0{return Some(n);}
        }
        None
    }
    fn byte(bytes:&[u8],i:&mut usize)->Option<u8>{let b=*bytes.get(*i)?;*i+=1;Some(b)}
    fn name(bytes:&[u8],i:&mut usize)->Option<()>{
        let len=leb(bytes,i)?;if len>bytes.len().saturating_sub(*i){return None;}*i+=len;Some(())
    }
    fn numeric_types(bytes:&[u8],i:&mut usize,max:usize)->Option<()>{
        let n=leb(bytes,i)?;
        if n>max{return None;}
        for _ in 0..n{if !matches!(byte(bytes,i)?,0x7c..=0x7f){return None;}}
        Some(())
    }
    fn section_is_adapter(id:u8,payload:&[u8])->Option<()>{
        let mut i=0;
        if leb(payload,&mut i)?!=1{return None;}
        match id{
            1=>{if byte(payload,&mut i)?!=0x60{return None;}numeric_types(payload,&mut i,MAX_ARGS)?;numeric_types(payload,&mut i,MAX_RESULTS)?;}
            2=>{name(payload,&mut i)?;name(payload,&mut i)?;if byte(payload,&mut i)?!=0||leb(payload,&mut i)?!=0{return None;}}
            7=>{name(payload,&mut i)?;if byte(payload,&mut i)?!=0||leb(payload,&mut i)?!=0{return None;}}
            _=>return None,
        }
        (i==payload.len()).then_some(())
    }
    let mut i=8;
    for section in [1u8,2,7] {
        if byte(bytes,&mut i)!=Some(section){return false;}
        let Some(len)=leb(bytes,&mut i)else{return false;};
        if len==0||len>bytes.len().saturating_sub(i){return false;}
        if section_is_adapter(section,&bytes[i..i+len]).is_none(){return false;}
        i+=len;
    }
    i==bytes.len()
}
#[no_mangle] pub unsafe extern "C" fn sn_adapter_candidate(bytes:*const u8,len:usize)->i32{
    if bytes.is_null()||len>512{return 0;}
    adapter_candidate(slice::from_raw_parts(bytes,len)) as i32
}
// Wasmi 2.0's strict limits are private and fixed (10k functions/1k data
// segments/32 parameters). For the explicitly selected profile use the same
// pinned upstream wasmparser to bound the structure *before* the fully
// validating Wasmi compiler, with lazy translation charged to guest fuel.
// Never select unchecked/lazy-validation modes. The real outer WASM memory
// cap remains enforced on every Rust allocation and physical inner growth.
fn admit_large(source:&[u8],legacy:bool)->Result<(),Error>{
    use wasmparser::{Parser,Payload,TypeRef,ElementItems,Operator};
    fn limit(ok:bool,what:&str)->Result<(),Error>{if ok{Ok(())}else{Err(Error::new(format!("large nested Wasm {what} quota")))}}
    let mut funcs=0u64;let mut memories=0u32;let mut locals_total=0u64;let mut elements_total=0u64;let mut operators_total=0u64;
    for payload in Parser::new(0).parse_all(source){
        let payload=payload.map_err(|e|Error::new(e.to_string()))?;
        match payload {
            Payload::Version{encoding,..}=>limit(encoding==wasmparser::Encoding::Module,"core module")?,
            Payload::TypeSection(rd)=>{limit(rd.count()<=4096,"type")?;for ty in rd.into_iter_err_on_gc_types(){let t=ty.map_err(|e|Error::new(e.to_string()))?;limit(t.params().len()<=MAX_ARGS&&t.results().len()<=MAX_RESULTS,"signature")?;}},
            Payload::ImportSection(rd)=>{limit(rd.count()<=LARGE_MAX_IMPORTS as u32,"import")?;for entry in rd{let i=entry.map_err(|e|Error::new(e.to_string()))?;limit(i.module.len()<=1024&&i.name.len()<=1024,"import name")?;match i.ty{TypeRef::Func(_)=>funcs+=1,TypeRef::Memory(m)=>{memories+=1;limit(!m.memory64&&!m.shared&&m.page_size_log2.is_none()&&m.initial<=1024,"memory descriptor")?;},_=>return Err(Error::new("large nested Wasm unsupported import kind"))}}},
            Payload::FunctionSection(rd)=>{funcs+=rd.count() as u64;limit(funcs<=40_000,"function")?;},
            Payload::TableSection(rd)=>{limit(rd.count()<=2,"table count")?;for t in rd{let t=t.map_err(|e|Error::new(e.to_string()))?.ty;limit(!t.table64&&!t.shared&&t.element_type==wasmparser::RefType::FUNCREF&&t.initial<=LARGE_MAX_TABLE_ELEMENTS as u64,"table descriptor")?;}},
            Payload::MemorySection(rd)=>{memories+=rd.count();for m in rd{let m=m.map_err(|e|Error::new(e.to_string()))?;limit(!m.memory64&&!m.shared&&m.page_size_log2.is_none()&&m.initial<=1024,"memory descriptor")?;}},
            Payload::GlobalSection(rd)=>limit(rd.count()<=4096,"global")?,
            Payload::ExportSection(rd)=>{limit(rd.count()<=LARGE_MAX_EXPORTS as u32,"export")?;for e in rd{limit(e.map_err(|e|Error::new(e.to_string()))?.name.len()<=1024,"export name")?;}},
            Payload::ElementSection(rd)=>{limit(rd.count()<=4096,"element segment")?;for e in rd{let e=e.map_err(|e|Error::new(e.to_string()))?;elements_total+=match e.items{ElementItems::Functions(r)=>r.count() as u64,ElementItems::Expressions(_,r)=>r.count() as u64};limit(elements_total<=131072,"element items")?;}},
            Payload::DataSection(rd)=>limit(rd.count()<=8192,"data segment")?,
            Payload::DataCountSection{count,..}=>limit(count<=8192,"data segment")?,
            Payload::CodeSectionStart{count,size,..}=>limit(count<=40_000&&(size<1000||count==0||size/count>=40),"code count/average")?,
            Payload::CodeSectionEntry(body)=>{limit(body.range().len()<=1024*1024,"function body bytes")?;let rd=body.get_locals_reader().map_err(|e|Error::new(e.to_string()))?;limit(rd.get_count()<=4096,"local groups")?;let mut n=0u64;for x in rd{let(nr,_ty)=x.map_err(|e|Error::new(e.to_string()))?;n+=nr as u64;limit(n<=16384,"function locals")?;}locals_total+=n;limit(locals_total<=1_000_000,"aggregate locals")?;
                let mut rd=body.get_operators_reader().map_err(|e|Error::new(e.to_string()))?;while !rd.eof(){let op=rd.read().map_err(|e|Error::new(e.to_string()))?;operators_total+=1;limit(operators_total<=20_000_000,"operator count")?;if let Operator::BrTable{targets}=op{limit(targets.len()<=16384,"branch table")?;} }
            },
            Payload::TagSection(rd)=>{if !legacy{return Err(Error::new("large nested Wasm exception tags unsupported"))}limit(rd.count()<=256,"tag count")?;},
            _=>{}
        }
        limit(memories<=1,"memory count")?;
    }
    Ok(())
}


// The legacy path requires actual deprecated EH instructions, never a fallback
// triggered by arbitrary Wasmi errors. This scan retains no native module state.
#[no_mangle] pub unsafe extern "C" fn sn_legacy_probe(bytes:*const u8,len:usize)->i32 {
    use wasmparser::{Parser,Payload,Operator};
    if bytes.is_null()||len>LARGE_MAX_BYTES{return 0;}
    let source=slice::from_raw_parts(bytes,len);
    for x in Parser::new(0).parse_all(source){
        let Ok(payload)=x else{return 0;};
        if let Payload::CodeSectionEntry(body)=payload{
            let Ok(mut rd)=body.get_operators_reader() else{return 0;};
            while !rd.eof(){let Ok(op)=rd.read() else{return 0;};
                if matches!(op,Operator::Try{..}|Operator::Catch{..}|Operator::CatchAll|Operator::Rethrow{..}|Operator::Delegate{..}){return 1;}
            }
        }
    }0
}
// Fully validating feature-limited preflight before any WABT translation.
#[no_mangle] pub unsafe extern "C" fn sn_legacy_preflight(bytes:*const u8,len:usize)->i32 {
    use wasmparser::{Parser,Payload,Operator,WasmFeatures,Validator,ValType as PVal,ExternalKind};
    let r=(||->Result<u32,Error>{
        if bytes.is_null()||len>LARGE_MAX_BYTES{return Err(Error::new("legacy Wasm bytes quota"));}
        let source=slice::from_raw_parts(bytes,len);admit_large(source,true)?;
        let mut legacy=false;let mut total_handlers=0u32;let mut total_targets=0u32;let mut total_ops=0u32;let mut bodies=0u32;
        for payload in Parser::new(0).parse_all(source){match payload.map_err(|e|Error::new(e.to_string()))?{
            Payload::TypeSection(rd)=>{for ty in rd.into_iter_err_on_gc_types(){let t=ty.map_err(|e|Error::new(e.to_string()))?;if !t.params().iter().chain(t.results()).all(|x|matches!(x,PVal::I32|PVal::I64|PVal::F32|PVal::F64)){return Err(Error::new("legacy Wasm boundary types must be numeric"));}}},
            Payload::ExportSection(rd)=>{for e in rd{if e.map_err(|e|Error::new(e.to_string()))?.kind==ExternalKind::Tag{return Err(Error::new("exported tags unsupported in legacy Wasm profile"));}}},
            Payload::CodeSectionEntry(body)=>{bodies+=1;let mut rd=body.get_operators_reader().map_err(|e|Error::new(e.to_string()))?;let mut nesting=0u32;let mut handlers=0u32;
              while !rd.eof(){let op=rd.read().map_err(|e|Error::new(e.to_string()))?;total_ops+=1;match op{
                Operator::Try{..}=>{legacy=true;nesting+=1;handlers+=1;},
                Operator::Catch{..}|Operator::CatchAll|Operator::Rethrow{..}=>{legacy=true;handlers+=1;},
                Operator::Delegate{..}=>{legacy=true;nesting=nesting.saturating_sub(1);},
                Operator::Block{..}|Operator::Loop{..}|Operator::If{..}=>nesting+=1,
                Operator::End=>nesting=nesting.saturating_sub(1),
                Operator::BrTable{targets}=>total_targets+=targets.len(),
                Operator::TryTable{..}|Operator::ThrowRef=>return Err(Error::new("legacy Wasm profile does not allow modern try_table/exnref")),
                _=>{}
              }if nesting>1024||handlers>1024||total_ops>16_000_000||total_targets>131072{return Err(Error::new("legacy Wasm control nesting/handler/branch/operator quota"));}}
              total_handlers+=handlers;if total_handlers>8192{return Err(Error::new("legacy Wasm aggregate handler quota"));}
            },_=>{}
        }}
        if !legacy{return Err(Error::new("no legacy Wasm exception instruction"));}
        let features=(WasmFeatures::WASM2-WasmFeatures::SIMD)|WasmFeatures::EXCEPTIONS|WasmFeatures::LEGACY_EXCEPTIONS;
        Validator::new_with_features(features).validate_all(source).map_err(|e|Error::new(e.to_string()))?;
        // WABT expands core bytecode into a serialized 4-byte-opcode stream.
        // Reserve from validated decoded work, not a user-provided size hint.
        // Bound the allocation independently of actual declared memory max.
        Ok((u64::from(total_ops)*10+u64::from(total_targets)*32+u64::from(bodies)*64).min(160*1024*1024) as u32)
    })();match r{Ok(n)=>n as i32,Err(e)=>error(e)}
}

#[no_mangle] pub unsafe extern "C" fn sn_compile(bytes:*const u8,len:usize,large:i32)->*mut Compiled {
    let result=(|| -> Result<Compiled,Error>{
        let large=large!=0;let max_bytes=if large{LARGE_MAX_BYTES}else{MAX_BYTES};
        if bytes.is_null()||len>max_bytes{return Err(Error::new("nested WebAssembly module exceeds policy bytes"))}
        let source=slice::from_raw_parts(bytes,len);
        let mut config=Config::default();
        if large{admit_large(source,false)?;config.compilation_mode(wasmi::CompilationMode::LazyTranslation);}else{config.enforced_limits(EnforcedLimits::strict());}
        config.consume_fuel(true).set_max_recursion_depth(512).set_max_stack_height(512*1024).set_max_cached_stacks(0);
        let engine=Engine::new(&config);
        let candidate=adapter_candidate(source);
        let module=Module::new(&engine,source)?;
        let mut imports=Vec::new();let mut exports=Vec::new();let mut names=Vec::new();let mut memory_name=None;let mut memory_import=None;
        for i in module.imports(){
            if imports.len()>=if large{LARGE_MAX_IMPORTS}else{MAX_IMPORTS}{return Err(Error::new("nested Wasm import limit"))}
            if matches!(i.ty(),ExternType::Memory(_)){if memory_import.is_some(){return Err(Error::new("only one imported memory is supported"))}memory_import=Some((i.module().to_owned(),i.name().to_owned()));}
            imports.push(json!({"module":i.module(),"name":i.name(),"kind":kind(i.ty())}));
        }
        for e in module.exports(){
            if exports.len()>=if large{LARGE_MAX_EXPORTS}else{MAX_EXPORTS}{return Err(Error::new("nested Wasm export limit"))}
            if memory_name.is_none()&&matches!(e.ty(),ExternType::Memory(_)){memory_name=Some(e.name().to_owned())}
            names.push(e.name().to_owned());
            exports.push(json!({"name":e.name(),"kind":kind(e.ty())}));
        }
        let alias=if candidate {
            // Validation already guarantees that with no function/code
            // section this export is the sole directly imported function.
            if imports.len()!=1||exports.len()!=1{return Err(Error::new("not a single function adapter"))}
            let imported=module.imports().next().ok_or_else(||Error::new("missing function adapter import"))?;
            let exported=module.exports().next().ok_or_else(||Error::new("missing function adapter export"))?;
            let ty=match (imported.ty(),exported.ty()){
                (ExternType::Func(a),ExternType::Func(b)) if a==b=>a.clone(),
                _=>return Err(Error::new("unsupported function adapter signature")),
            };
            let mut sig=Signature{argc:0,results:0,args:[0;MAX_ARGS],result:[0;MAX_RESULTS]};
            signature(ty,&mut sig)?;
            Some(sig)
        }else{None};
        let meta=CString::new(json!({"imports":imports,"exports":exports,"functionAdapter":alias.is_some()}).to_string()).map_err(|_|Error::new("invalid module metadata"))?;
        // A validated pure import-only adapter has no interpreter state to
        // retain. Drop its validation engine/module immediately.
        let executable=if alias.is_some(){None}else{Some((engine,module))};
        Ok(Compiled{executable,alias,names,meta,memory_name,memory_import,large})
    })();
    match result{Ok(m)=>Box::into_raw(Box::new(m)),Err(e)=>{error(e);std::ptr::null_mut()}}
}
#[no_mangle] pub unsafe extern "C" fn sn_meta(m:*const Compiled)->*const std::ffi::c_char { (*m).meta.as_ptr() }
#[no_mangle] pub unsafe extern "C" fn sn_has_memory_import(m:*const Compiled)->i32{(*m).memory_import.is_some() as i32}
#[no_mangle] pub unsafe extern "C" fn sn_is_adapter(m:*const Compiled)->i32{(*m).alias.is_some() as i32}
#[no_mangle] pub unsafe extern "C" fn sn_adapter_signature(m:*const Compiled,out:*mut Signature)->i32{
    match (*m).alias{Some(sig)=>{*out=sig;0},None=>error("not a pure function adapter")}
}
#[no_mangle] pub unsafe extern "C" fn sn_module_free(m:*mut Compiled){if !m.is_null(){drop(Box::from_raw(m));}}

#[no_mangle] pub unsafe extern "C" fn sn_instantiate(m:*const Compiled,owner:usize,budget:*mut u64,memory_limit:usize,memory_ptr:*const u8,memory_len:usize,memory_max:i32)->*mut Live{
    let m=&*m;
    let result=(||->Result<Live,Error>{
        if !(MIN_MEMORY..=MAX_MEMORY).contains(&memory_limit)||memory_limit%65536!=0{return Err(Error::new("invalid nested Wasm memory policy"))}
        let (engine,module)=m.executable.as_ref().ok_or_else(||Error::new("pure adapter has no interpreter instance"))?;
        let table_limit=if m.large{LARGE_MAX_TABLE_ELEMENTS}else{16384};
        let mut store=Store::new(engine,State{owner,limits:StoreLimitsBuilder::new().memory_size(memory_limit).table_elements(table_limit).instances(1).memories(1).tables(2).build(),memory_name:m.memory_name.clone(),imported_memory:None});
        store.limiter(|s|&mut s.limits);let fuel=(*budget).min(MAX_FUEL);*budget-=fuel;store.set_fuel(fuel)?;
        let mut linker=Linker::<State>::new(engine);let mut seen=BTreeSet::new();
        let imported_memory=match m.memory_import.as_ref(){
            None=>{if !memory_ptr.is_null(){return Err(Error::new("unexpected imported memory"))}None},
            Some((module,name))=>{
                if memory_ptr.is_null()||memory_len%65536!=0||memory_len>memory_limit||memory_max< -1||memory_max>65536{return Err(Error::new("invalid imported memory"))}
                let maximum=if memory_max<0{None}else{Some(memory_max as u64)};
                if maximum.is_some_and(|max|max<(memory_len/65536) as u64){return Err(Error::new("invalid imported memory maximum"))}
                // Preserve the user-declared maximum for actual import subtyping.
                // Wasmi's ResourceLimiter caps *physical growth*, never a 4GiB eager reserve.
                let mut builder=MemoryType::builder();builder.min((memory_len/65536) as u64).max(maximum);
                let memory=Memory::new(&mut store,builder.build().map_err(|e|Error::new(e.to_string()))?)?;
                memory.data_mut(&mut store).copy_from_slice(slice::from_raw_parts(memory_ptr,memory_len));
                linker.define(module,name,memory)?;
                store.data_mut().imported_memory=Some(memory);Some(memory)
            }
        };
        for (index,i) in module.imports().enumerate(){
            let ty=match i.ty(){ExternType::Func(t)=>t.clone(),ExternType::Memory(_)=>continue,_=>return Err(Error::new("only numeric function and owned memory imports are supported"))};
            let params=ty.params();let returns=ty.results();
            if params.len()>MAX_ARGS||returns.len()>MAX_RESULTS||params.iter().chain(returns).any(|t|tag(*t).is_none()){return Err(Error::new("unsupported nested Wasm import signature"))}
            if !seen.insert((i.module().to_owned(),i.name().to_owned())){continue}
            let result_types=returns.to_vec();
            linker.func_new(i.module(),i.name(),ty,move|mut caller,args,results|{
                let owner=caller.data().owner;
                let args=args.iter().map(to_abi).collect::<Result<Vec<_>,_>>()?;
                let mut out=result_types.iter().map(|t|Value{tag:tag(*t).unwrap() as u32,_padding:0,bits:0}).collect::<Vec<_>>();
                // Caller remains stack-live during the synchronous callback. C
                // may invoke another export through that exact borrowed caller.
                let ptr=(&mut caller as *mut Caller<'_,State>).cast();
                let rc=unsafe{stasis_nested_js_import(owner,index,ptr,args.as_ptr(),args.len(),out.as_mut_ptr(),out.len())};
                if rc!=0{return Err(Error::new("nested Wasm import threw"))}
                for ((value,ty),result) in out.iter().zip(&result_types).zip(results){*result=from_abi(value,*ty)?;}
                Ok(())
            }).map_err(|e|Error::new(e.to_string()))?;
        }
        let instantiated=linker.instantiate_and_start(&mut store,module);*budget+=store.get_fuel().unwrap_or(0);
        let instance=match instantiated{Ok(v)=>v,Err(e)=>{
            // Start may have mutated/grown imported memory before trapping.
            // Preserve its bytes on the JS-owned memory before dropping Store.
            if let Some(mem)=imported_memory{let bytes=mem.data(&store);if stasis_nested_failed_memory(owner,bytes.as_ptr(),bytes.len())!=0{return Err(Error::new("could not mirror failed start memory"));}}
            return Err(e)
        }};
        let memory=imported_memory.or_else(||m.memory_name.as_ref().and_then(|name|instance.get_memory(&store,name)));
        Ok(Live{store,instance,names:m.names.clone(),memory,refs:Vec::new(),ref_ids:BTreeMap::new(),large:m.large})
    })();
    match result{Ok(v)=>Box::into_raw(Box::new(v)),Err(e)=>{error(e);std::ptr::null_mut()}}
}
#[no_mangle] pub unsafe extern "C" fn sn_instance_free(v:*mut Live){if !v.is_null(){drop(Box::from_raw(v));}}

// Func tokens identify checked, typed Wasmi handles, never pointers supplied
// by JavaScript. They outlive mutations to their originating table slots.
unsafe fn func_index(v:*mut Live,f:Func)->Result<i32,Error>{
    // Wasmi 2.0.6 exposes no public Func equality/identity API. Its Debug
    // representation includes the store and unique arena key. This key
    // only deduplicates safe, typed Func handles; it is never interpreted
    // as a pointer or passed to JS. The exact Wasmi version is pinned and
    // the same-function/cross-function test protects this assumption.
    let key=format!("{f:?}");
    let refs=&mut (*v).refs;
    let ids=&mut (*v).ref_ids;
    let idx=match ids.get(&key).copied(){
        Some(i)=>i,None=>{
            if refs.len()>=if (*v).large{LARGE_MAX_FUNC_REFS}else{MAX_FUNC_REFS}{return Err(Error::new("nested Wasm function reference quota"))}
            let i=refs.len();refs.push(f);ids.insert(key,i);i
        }
    };
    Ok(idx as i32)
}
unsafe fn function(v:*mut Live,index:usize,caller:*mut std::ffi::c_void)->Result<Func,Error>{
    if index&FUNC_REF_BIT!=0{return (&(*v).refs).get(index&!FUNC_REF_BIT).copied().ok_or_else(||Error::new("invalid Wasm function reference"))}
    let name=(&(*v).names).get(index).ok_or_else(||Error::new("invalid Wasm export index"))?;
    if caller.is_null(){(*v).instance.get_func(&(*v).store,name)}
    else{(&*caller.cast::<Caller<'_,State>>()).get_export(name).and_then(|e|e.into_func())}.ok_or_else(||Error::new("not a Wasm function"))
}
#[no_mangle] pub unsafe extern "C" fn sn_adapter_ref(v:*mut Live,caller:*mut std::ffi::c_void,sig:*const Signature,index:usize)->i32{
    let result=(||->Result<i32,Error>{
        if v.is_null()||sig.is_null()||index>=1024{return Err(Error::new("invalid adapter reference"))}
        let sig=&*sig;
        if sig.argc as usize>MAX_ARGS||sig.results as usize>MAX_RESULTS||(*v).refs.len()>=if (*v).large{LARGE_MAX_FUNC_REFS}else{MAX_FUNC_REFS}{
            return Err(Error::new("adapter reference signature or quota"))
        }
        fn ty(tag:u8)->Result<ValType,Error>{
            match tag{1=>Ok(ValType::I32),2=>Ok(ValType::I64),3=>Ok(ValType::F32),4=>Ok(ValType::F64),_=>Err(Error::new("non-numeric adapter type"))}
        }
        let args=sig.args[..sig.argc as usize].iter().map(|t|ty(*t)).collect::<Result<Vec<_>,_>>()?;
        let results=sig.result[..sig.results as usize].iter().map(|t|ty(*t)).collect::<Result<Vec<_>,_>>()?;
        let ty=wasmi::FuncType::new(args,results.iter().copied());
        fn make(ctx:impl AsContextMut<Data=State>,ty:wasmi::FuncType,result_types:Vec<ValType>,index:usize)->Func{
            Func::new(ctx,ty,move|mut caller,args,results|{
                let owner=caller.data().owner;
                let args=args.iter().map(to_abi).collect::<Result<Vec<_>,_>>()?;
                let mut out=result_types.iter().map(|t|Value{tag:tag(*t).unwrap() as u32,_padding:0,bits:0}).collect::<Vec<_>>();
                let ptr=(&mut caller as *mut Caller<'_,State>).cast();
                // High bit selects the C owner's marked adapter binding,
                // never a raw external store handle or JS-provided pointer.
                let rc=unsafe{stasis_nested_js_import(owner,0x8000_0000|index,ptr,args.as_ptr(),args.len(),out.as_mut_ptr(),out.len())};
                if rc!=0{return Err(Error::new("nested Wasm adapter threw"))}
                for ((value,ty),result) in out.iter().zip(&result_types).zip(results){*result=from_abi(value,*ty)?;}
                Ok(())
            })
        }
        let f=if caller.is_null(){make(&mut (*v).store,ty,results,index)}
        else{make(&mut *caller.cast::<Caller<'_,State>>(),ty,results,index)};
        func_index(v,f)
    })();match result{Ok(i)=>i,Err(e)=>error(e)}
}
#[no_mangle] pub unsafe extern "C" fn sn_func_ref(v:*mut Live,index:usize,caller:*mut std::ffi::c_void)->i32{
    match function(v,index,caller).and_then(|f|func_index(v,f)){Ok(i)=>i,Err(e)=>error(e)}
}
// The JS WebAssembly embedding exposes the actual Wasm signature arity
// even before a function has been called. Read from the typed handle
// rather than the JS forwarding closure's rest parameter list.
#[no_mangle] pub unsafe extern "C" fn sn_func_arity(v:*mut Live,index:usize,caller:*mut std::ffi::c_void)->i32{
    let f=match function(v,index,caller){Ok(f)=>f,Err(e)=>return error(e)};
    let ty=if caller.is_null(){f.ty(&(*v).store)}else{f.ty(&*caller.cast::<Caller<'_,State>>())};
    i32::try_from(ty.params().len()).unwrap_or_else(|_|error("Wasm function arity exceeds host range"))
}
unsafe fn table(v:*mut Live,index:usize,caller:*mut std::ffi::c_void)->Result<wasmi::Table,Error>{
    let name=(&(*v).names).get(index).ok_or_else(||Error::new("invalid Wasm export index"))?;
    let t=if caller.is_null(){(*v).instance.get_table(&(*v).store,name)}
    else{(&*caller.cast::<Caller<'_,State>>()).get_export(name).and_then(|e|e.into_table())}.ok_or_else(||Error::new("not a Wasm table"))?;
    let ty=if caller.is_null(){t.ty(&(*v).store)}else{t.ty(&*caller.cast::<Caller<'_,State>>())};
    if ty.element()!=RefType::Func||ty.is_64(){return Err(Error::new("only 32-bit funcref tables are supported"))}
    Ok(t)
}
#[no_mangle] pub unsafe extern "C" fn sn_table_len(v:*mut Live,index:usize,caller:*mut std::ffi::c_void)->i32{
    match table(v,index,caller){Ok(t)=>if caller.is_null(){t.size(&(*v).store) as i32}else{t.size(&*caller.cast::<Caller<'_,State>>()) as i32},Err(e)=>error(e)}
}
#[no_mangle] pub unsafe extern "C" fn sn_table_get(v:*mut Live,index:usize,caller:*mut std::ffi::c_void,slot:u32)->i32{
    let result=(||->Result<i32,Error>{
        let t=table(v,index,caller)?;
        let value=if caller.is_null(){t.get(&(*v).store,slot as u64)}else{t.get(&*caller.cast::<Caller<'_,State>>(),slot as u64)};
        match value{
            Some(Ref::Func(Nullable::Null))=>Ok(0),
            Some(Ref::Func(Nullable::Val(f)))=>Ok(func_index(v,f)?+1),
            _=>Err(Error::new("Wasm table index out of range"))
        }
    })();match result{Ok(i)=>i,Err(e)=>error(e)}
}
#[no_mangle] pub unsafe extern "C" fn sn_table_write(v:*mut Live,index:usize,caller:*mut std::ffi::c_void,slot:u32,token:i32,grow:i32)->i32{
    let result=(||->Result<i32,Error>{
        let t=table(v,index,caller)?;
        let value=if token<0{Ref::Func(Nullable::Null)}else{Ref::Func(Nullable::Val(*(&(*v).refs).get(token as usize).ok_or_else(||Error::new("invalid Wasm function reference"))?))};
        fn change(mut ctx:impl AsContextMut<Data=State>,t:wasmi::Table,slot:u32,value:Ref,grow:i32)->Result<i32,Error>{
            if grow!=0{Ok(t.grow(ctx.as_context_mut(),slot as u64,value)? as i32)}
            else{t.set(ctx.as_context_mut(),slot as u64,value)?;Ok(0)}
        }
        if caller.is_null(){change(&mut (*v).store,t,slot,value,grow)}
        else{change(&mut *caller.cast::<Caller<'_,State>>(),t,slot,value,grow)}
    })();match result{Ok(i)=>i,Err(e)=>error(e)}
}

fn signature(ty:wasmi::FuncType,out:&mut Signature)->Result<(),Error>{
    let p=ty.params();let r=ty.results();if p.len()>MAX_ARGS||r.len()>MAX_RESULTS{return Err(Error::new("nested Wasm export signature limit"))}
    out.argc=p.len() as u32;out.results=r.len() as u32;
    for (i,t) in p.iter().enumerate(){out.args[i]=tag(*t).ok_or_else(||Error::new("non-numeric Wasm export parameter"))?}
    for (i,t) in r.iter().enumerate(){out.result[i]=tag(*t).ok_or_else(||Error::new("non-numeric Wasm export result"))?}
    Ok(())
}
#[no_mangle] pub unsafe extern "C" fn sn_signature(v:*mut Live,index:usize,caller:*mut std::ffi::c_void,out:*mut Signature)->i32{
    if v.is_null(){return error("Wasm export unavailable during start")}
    let f=match function(v,index,caller){Ok(f)=>f,Err(e)=>return error(e)};
    let ty=if caller.is_null(){f.ty(&(*v).store)}else{f.ty(&*caller.cast::<Caller<'_,State>>())};
    match signature(ty,&mut *out){Ok(())=>0,Err(e)=>error(e)}
}

fn run(mut ctx:impl AsContextMut<Data=State>,f:wasmi::Func,args:&[Value],out:&mut [Value])->Result<(),Error>{
    let ty=f.ty(ctx.as_context());if args.len()!=ty.params().len()||out.len()!=ty.results().len(){return Err(Error::new("Wasm function arity mismatch"))}
    let vals=args.iter().zip(ty.params()).map(|(v,t)|from_abi(v,*t)).collect::<Result<Vec<_>,_>>()?;
    let mut results=ty.results().iter().map(|t|Val::default_for_ty(*t)).collect::<Vec<_>>();
    f.call(ctx.as_context_mut(),&vals,&mut results)?;
    for (o,r) in out.iter_mut().zip(results.iter()){*o=to_abi(r)?;}
    Ok(())
}
#[no_mangle] pub unsafe extern "C" fn sn_call(v:*mut Live,index:usize,caller:*mut std::ffi::c_void,args:*const Value,argc:usize,out:*mut Value,result_count:usize,budget:*mut u64)->i32{
    let result=(||->Result<(),Error>{
        if v.is_null()||argc>MAX_ARGS||result_count>MAX_RESULTS{return Err(Error::new("invalid nested Wasm call"))}
        // Do not borrow the Store while a host import owns its Caller.
        let args=slice::from_raw_parts(args,argc);let out=slice::from_raw_parts_mut(out,result_count);
        if caller.is_null(){
            let f=function(v,index,caller)?;
            let store=&mut *std::ptr::addr_of_mut!((*v).store);
            let fuel=(*budget).min(MAX_FUEL);*budget-=fuel;store.set_fuel(fuel)?;
            let result=run(&mut *store,f,args,out);*budget+=store.get_fuel().unwrap_or(0);result
        }else{
            let f=function(v,index,caller)?;
            let caller=&mut *caller.cast::<Caller<'_,State>>();
            run(caller,f,args,out)
        }
    })();match result{Ok(())=>0,Err(e)=>error(e)}
}
#[no_mangle] pub unsafe extern "C" fn sn_memory(v:*mut Live,caller:*mut std::ffi::c_void,out:*mut MemoryView)->i32{
    let view=if caller.is_null(){
        if v.is_null(){return 0} let v=&*v;
        v.memory.map(|m|MemoryView{ptr:m.data_ptr(&v.store),len:m.data_size(&v.store)})
    }else{
        let c=&*caller.cast::<Caller<'_,State>>();
        c.data().imported_memory.or_else(||c.data().memory_name.as_ref().and_then(|name|c.get_export(name)).and_then(|m|m.into_memory())).map(|m|MemoryView{ptr:m.data_ptr(c),len:m.data_size(c)})
    };
    if let Some(view)=view{*out=view;1}else{*out=MemoryView{ptr:std::ptr::null_mut(),len:0};0}
}
#[no_mangle] pub unsafe extern "C" fn sn_grow(v:*mut Live,caller:*mut std::ffi::c_void,pages:u32)->i32{
    let result=if caller.is_null(){
        let v=&mut *v;match v.memory{Some(m)=>m.grow(&mut v.store,pages as u64),None=>return error("no exported memory")}
    }else{
        let c=&mut *caller.cast::<Caller<'_,State>>();let m=c.data().imported_memory.or_else(||c.data().memory_name.as_ref().and_then(|name|c.get_export(name)).and_then(|e|e.into_memory()));
        match m{Some(m)=>m.grow(c,pages as u64),None=>return error("no exported memory")}
    };
    match result{Ok(n)=>n as i32,Err(e)=>error(e)}
}
#[no_mangle] pub unsafe extern "C" fn sn_global(v:*mut Live,index:usize,caller:*mut std::ffi::c_void,write:i32,value:*mut Value)->i32{
    let result=(||->Result<(),Error>{
        let name=(&(*v).names).get(index).ok_or_else(||Error::new("invalid global index"))?;
        fn access(mut ctx:impl AsContextMut<Data=State>,g:wasmi::Global,write:i32,value:&mut Value)->Result<(),Error>{
            if write!=0{let current=g.get(ctx.as_context());g.set(ctx.as_context_mut(),from_abi(value,current.ty())?).map_err(|e|Error::new(e.to_string()))?;}else{*value=to_abi(&g.get(ctx.as_context()))?}Ok(())
        }
        if caller.is_null(){let v=&mut *v;let g=v.instance.get_global(&v.store,name).ok_or_else(||Error::new("not a global export"))?;access(&mut v.store,g,write,&mut *value)}
        else{let c=&mut *caller.cast::<Caller<'_,State>>();let g=c.get_export(name).and_then(|e|e.into_global()).ok_or_else(||Error::new("not a global export"))?;access(c,g,write,&mut *value)}
    })();match result{Ok(())=>0,Err(e)=>error(e)}
}

mod font;

mod collator;
