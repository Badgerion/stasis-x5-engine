// Snapshot-owned alternate interpreter. Native C boundary mirrors the Wasmi
// ABI and never delegates an inner module to a host VM.
#include "wabt/binary-reader.h"
#include "wabt/interp/binary-reader-interp.h"
#include "wabt/interp/interp.h"
#include <algorithm>
#include <cstring>
#include <map>
#include <memory>
#include <string>
using namespace wabt;using namespace wabt::interp;
extern "C" {
struct SWValue{uint32_t tag,pad;uint64_t bits;};
struct SWSig{uint32_t argc,results;uint8_t args[64],result[16];};
struct SWMem{uint8_t*ptr;size_t len;};
int stasis_nested_js_import(uintptr_t,size_t,void*,const SWValue*,size_t,SWValue*,size_t);
int stasis_nested_failed_memory_epoch(uintptr_t,const uint8_t*,size_t,uint64_t);
uint32_t stasis_nested_capture_exception(uintptr_t);
void stasis_nested_release_exception(uintptr_t,uint32_t);
void stasis_nested_restore_exception(uintptr_t,uint32_t);
}
namespace {
constexpr uint64_t CALL_FUEL=50'000'000;constexpr size_t REF_CAP=32768,REF_BIT=0x80000000u,ADAPTER_BIT=0x80000000u;
struct Backend{Store store;Module::Ptr module;bool active=false;};
struct Validated{std::shared_ptr<Backend> backend;std::string metadata;};
struct Live{std::shared_ptr<Backend> backend;uintptr_t owner;Instance::Ptr instance;Memory::Ptr memory;Tag::Ptr host_tag;std::vector<Func::Ptr> refs;std::map<size_t,size_t> refs_by_id;size_t last_collect=0;bool needs_collect=false;
 ~Live(){auto& st=backend->store;refs.clear();instance={};memory={};host_tag={};st.Collect();st.SetUncaughtHook({});backend->active=false;}
};
static std::string last_error;
static int fail(std::string msg){last_error=std::move(msg);if(last_error.size()>1024)last_error.resize(1024);return -1;}
static const char* kind(ExternKind k){switch(k){case ExternKind::Func:return "function";case ExternKind::Table:return "table";case ExternKind::Memory:return "memory";case ExternKind::Global:return "global";case ExternKind::Tag:return "tag";}return "unknown";}
static void json_str(std::string& o,const std::string& s){static const char hx[]="0123456789abcdef";o+='"';for(unsigned char ch:s){if(ch=='"'||ch=='\\'){o+='\\';o+=char(ch);}else if(ch<32){o+="\\u00";o+=hx[ch>>4];o+=hx[ch&15];}else{o+=char(ch);}}o+='"';}
static uint8_t tag(Type x){switch(x){case Type::I32:return 1;case Type::I64:return 2;case Type::F32:return 3;case Type::F64:return 4;default:return 0;}}
static Type type(uint8_t t){switch(t){case 1:return Type::I32;case 2:return Type::I64;case 3:return Type::F32;case 4:return Type::F64;default:return Type::Void;}}
static bool signature(const FuncType& t,SWSig* out){if(t.params.size()>64||t.results.size()>16)return false;out->argc=t.params.size();out->results=t.results.size();for(size_t i=0;i<t.params.size();i++)if(!(out->args[i]=tag(t.params[i])))return false;for(size_t i=0;i<t.results.size();i++)if(!(out->result[i]=tag(t.results[i])))return false;return true;}
static bool to_abi(const Value& v,Type t,SWValue& x){x={};x.tag=tag(t);switch(x.tag){case 1:x.bits=v.Get<u32>();return true;case 2:x.bits=v.Get<u64>();return true;case 3:{auto f=v.Get<f32>();uint32_t u;memcpy(&u,&f,4);x.bits=u;return true;}case 4:{auto d=v.Get<f64>();memcpy(&x.bits,&d,8);return true;}default:return false;}}
static bool from_abi(const SWValue& x,Type t,Value& v){if(x.tag!=tag(t))return false;switch(x.tag){case 1:v=Value::Make(u32(x.bits));return true;case 2:v=Value::Make(u64(x.bits));return true;case 3:{uint32_t u=x.bits;f32 f;memcpy(&f,&u,4);v=Value::Make(f);return true;}case 4:{f64 d;memcpy(&d,&x.bits,8);v=Value::Make(d);return true;}default:return false;}}
struct FuelScope{Store& st;uint64_t*outer;uint64_t initial=0;bool top;FuelScope(Store& s,uint64_t*o):st(s),outer(o),top(s.threads().empty()){if(top){initial=std::min(*o,CALL_FUEL);st.SetFuel(initial);}}~FuelScope(){if(top)*outer-=std::min(*outer,initial-st.fuel_remaining());}};
static HostFunc::Ptr callback(Live* v,const FuncType& t,size_t index){
 SWSig sig{};if(!signature(t,&sig))return {};
 return HostFunc::New(v->backend->store,t,[v,index,t,sig](Thread& thread,const Values& in,Values& out,Trap::Ptr* trap){
   SWValue args[64]{},results[16]{};for(size_t i=0;i<in.size();i++)if(!to_abi(in[i],t.params[i],args[i]))return Result::Error;for(size_t i=0;i<t.results.size();i++)results[i].tag=sig.result[i];
   int rc=stasis_nested_js_import(v->owner,index,&thread,args,in.size(),results,t.results.size());
   if(rc<0){uint32_t token=stasis_nested_capture_exception(v->owner);if(token){v->needs_collect=true;Values payload{Value::Make(u32(token))};auto exn=Exception::New(thread.store(),v->host_tag.ref(),payload);exn->set_host_info(reinterpret_cast<void*>(uintptr_t(token)));uintptr_t owner=v->owner;exn->set_finalizer([owner,token](Object*){stasis_nested_release_exception(owner,token);});thread.SetHostException(std::move(exn));}else{*trap=Trap::New(thread.store(),"nested JS callback rejected by policy");}return Result::Error;}
   if(out.size()!=t.results.size())out.resize(t.results.size());for(size_t i=0;i<out.size();i++)if(!from_abi(results[i],t.results[i],out[i])){*trap=Trap::New(thread.store(),"invalid native callback result");return Result::Error;}return Result::Ok;
 });
}
static int ref_id(Live*v,Func::Ptr f){if(!f)return fail("invalid function reference");size_t key=f.ref().index;auto it=v->refs_by_id.find(key);if(it!=v->refs_by_id.end())return int(it->second);if(v->refs.size()>=REF_CAP)return fail("legacy function reference quota");size_t i=v->refs.size();v->refs.push_back(std::move(f));v->refs_by_id.emplace(key,i);return int(i);}
template<class T>static RefPtr<T> exported(Live*v,size_t i){RefPtr<T> out;if(v&&v->instance&&i<v->instance->exports().size())(void)v->backend->store.Get(v->instance->exports()[i],&out);return out;}
static Func::Ptr fn(Live*v,size_t i){if(i&REF_BIT){i&=~REF_BIT;return v&&i<v->refs.size()?v->refs[i]:Func::Ptr{};}return exported<Func>(v,i);}
static Memory::Ptr mem(Live*v,void*caller){if(v&&v->memory)return v->memory;if(caller){auto*t=static_cast<Thread*>(caller);auto*i=t->GetCallerInstance();Memory::Ptr m;if(i&&!i->memories().empty())(void)t->store().Get(i->memories()[0],&m);return m;}return {};}
static void trap_error(Trap::Ptr& trap,const char* generic){fail(trap?trap->message():generic);}
// Do not scan a ~32k-function Store for every exported call. A host exception
// needs prompt root release; ordinary local exceptions are collected in bounded
// batches. The mandatory collection work counts against the outer checkpoint.
static void collect_if_needed(Live*v,uint64_t*outer,bool force=false){auto& st=v->backend->store;if(!st.threads().empty())return;size_t count=st.object_count();if(!force&&!v->needs_collect&&count<=v->last_collect+128)return;
 uint64_t cost=uint64_t(count)*4+v->refs.size()+1;
 if(v->instance)for(Ref ref:v->instance->tables()){Table::Ptr t;if(Succeeded(st.Get(ref,&t)))cost+=t->size();}
 if(outer)*outer-=std::min(*outer,cost);st.Collect();v->last_collect=st.object_count();v->needs_collect=false;
}

}
extern "C" void* sw_validate(const uint8_t* p,size_t n,size_t reserve){
 if(!p||n>32u*1024*1024||reserve>160u*1024*1024){fail("legacy Wasm bytes quota");return nullptr;}
 ReadBinaryOptions opt;opt.features.enable_exceptions();Errors errors;ModuleDesc desc;desc.istream.Reserve(reserve);
 if(Failed(ReadBinaryInterp("legacy Wasm",p,n,opt,&errors,&desc))){fail(errors.empty()?"invalid legacy Wasm":errors[0].message);return nullptr;}
 auto* v=new Validated;v->backend=std::make_shared<Backend>();auto& m=v->metadata;m="{\"imports\":[";bool comma=false;
 for(const auto& d:desc.imports){if(comma)m+=',';comma=true;const auto& t=d.type;m+="{\"module\":";json_str(m,t.module);m+=",\"name\":";json_str(m,t.name);m+=",\"kind\":";json_str(m,kind(t.type->kind));m+='}';}
 m+="],\"exports\":[";comma=false;
 for(const auto& d:desc.exports){if(comma)m+=',';comma=true;const auto& t=d.type;m+="{\"name\":";json_str(m,t.name);m+=",\"kind\":";json_str(m,kind(t.type->kind));m+='}';}
 m+="],\"functionAdapter\":false}";v->backend->module=Module::New(v->backend->store,std::move(desc));return v;
}
extern "C" const char* sw_meta(void* p){return static_cast<Validated*>(p)->metadata.c_str();}
extern "C" int sw_has_memory_import(void* p){for(auto& i:static_cast<Validated*>(p)->backend->module->import_types())if(i.type->kind==ExternKind::Memory)return 1;return 0;}
extern "C" const char* sw_error(){return last_error.c_str();}
extern "C" void sw_free(void* p){delete static_cast<Validated*>(p);}
extern "C" void* sw_instantiate(void* p,uintptr_t owner,uint64_t*outer,size_t limit,const uint8_t* data,size_t len,int32_t declared_max){
 auto* m=static_cast<Validated*>(p);if(!m||m->backend->active||!outer||limit<16*1024*1024||limit>64*1024*1024){fail("legacy Store admission quota");return nullptr;}
 auto* v=new Live;v->backend=m->backend;v->owner=owner;auto& st=v->backend->store;v->backend->active=true;st.SetResourceLimits(limit,32768,32768,16,65536);st.SetUncaughtHook([owner](Exception& ex){uint32_t token=uintptr_t(ex.host_info());if(token)stasis_nested_restore_exception(owner,token);});
 v->host_tag=Tag::New(st,TagType(TagAttr::Exception,{Type::I32}));bool ok=true;RefVec imports;std::vector<RefPtr<Object>> keep;
 for(const auto& i:v->backend->module->import_types()){
  if(i.type->kind==ExternKind::Func){auto x=callback(v,*static_cast<const FuncType*>(i.type.get()),imports.size());if(!x){ok=false;break;}imports.push_back(x.ref());keep.push_back(x);}
  else if(i.type->kind==ExternKind::Memory&&!v->memory&&len%65536==0&&len<=limit){Limits l=declared_max<0?Limits(len/65536):Limits(len/65536,declared_max);v->memory=Memory::New(st,MemoryType(l,65536));if(!v->memory){ok=false;break;}if(len&&data)memcpy(v->memory->UnsafeData(),data,len);imports.push_back(v->memory.ref());}
  else{ok=false;break;}
 }
 if(!ok){fail("invalid legacy Wasm import type/admission");keep.clear();delete v;return nullptr;}
 Trap::Ptr trap;{FuelScope budget(st,outer);v->instance=Instance::Instantiate(st,v->backend->module.ref(),imports,&trap);}
 if(!v->instance){trap_error(trap,"legacy Wasm instantiation failed");if(v->memory)stasis_nested_failed_memory_epoch(owner,v->memory->UnsafeData(),v->memory->ByteSize(),v->memory->generation());keep.clear();trap={};delete v;return nullptr;}
 if(!v->memory&&!v->instance->memories().empty())(void)st.Get(v->instance->memories()[0],&v->memory);keep.clear();collect_if_needed(v,outer,true);return v;
}
extern "C" void sw_instance_free(void* p){delete static_cast<Live*>(p);}
extern "C" int sw_func_ref(void* p,size_t i,void*){auto*v=static_cast<Live*>(p);return ref_id(v,fn(v,i));}
extern "C" int sw_func_arity(void* p,size_t i,void*){auto f=fn(static_cast<Live*>(p),i);return f?int(f->type().params.size()):fail("invalid legacy export function");}
extern "C" int sw_signature(void*p,size_t i,void*,SWSig*sig){auto f=fn(static_cast<Live*>(p),i);return f&&signature(f->type(),sig)?0:fail("invalid legacy numeric signature");}
extern "C" int sw_call(void*p,size_t i,void*,const SWValue* a,size_t n,SWValue*r,size_t nr,uint64_t*outer){
 auto*v=static_cast<Live*>(p);auto f=fn(v,i);if(!f||n!=f->type().params.size()||nr!=f->type().results.size())return fail("legacy call signature mismatch");Values in(n),out(nr);for(size_t j=0;j<n;j++)if(!from_abi(a[j],f->type().params[j],in[j]))return fail("legacy call argument mismatch");
 auto& st=v->backend->store;Trap::Ptr trap;bool success;{FuelScope budget(st,outer);success=Succeeded(f->Call(st,in,out,&trap));}
 if(success){for(size_t j=0;j<nr;j++)if(!to_abi(out[j],f->type().results[j],r[j]))return fail("legacy call result mismatch");}else trap_error(trap,"legacy Wasm call failed");
 collect_if_needed(v,outer);return success?0:-1;
}
extern "C" uint64_t sw_memory_epoch(void*p,void*c){auto m=mem(static_cast<Live*>(p),c);return m?m->generation():0;}
extern "C" int sw_memory(void*p,void*c,SWMem*out){auto m=mem(static_cast<Live*>(p),c);if(!m)return 0;out->ptr=m->UnsafeData();out->len=m->ByteSize();return 1;}
extern "C" int sw_grow(void*p,void*c,uint32_t pages,uint64_t*outer){auto*v=static_cast<Live*>(p);auto m=mem(v,c);if(!m)return fail("no legacy memory");Store&st=v?v->backend->store:static_cast<Thread*>(c)->store();FuelScope budget(st,outer);uint32_t old=m->ByteSize()/65536;return Succeeded(m->Grow(pages))?int(old):fail("legacy Wasm memory growth exceeds policy");}
extern "C" int sw_global(void*p,size_t i,void*,int set,SWValue*x){auto g=exported<Global>(static_cast<Live*>(p),i);if(!g)return fail("not a legacy global");if(!set)return to_abi(g->Get(),g->type().type,*x)?0:fail("non-numeric legacy global");if(g->type().mut!=Mutability::Var)return fail("immutable legacy global");Value v;if(!from_abi(*x,g->type().type,v))return fail("invalid legacy global value");g->UnsafeSet(v);return 0;}
extern "C" int sw_table_len(void*p,size_t i,void*){auto t=exported<Table>(static_cast<Live*>(p),i);return t?int(t->size()):fail("not a legacy table");}
extern "C" int sw_table_get(void*p,size_t i,void*,uint32_t slot){auto*v=static_cast<Live*>(p);auto t=exported<Table>(v,i);Ref r;if(!t||Failed(t->Get(slot,&r)))return fail("legacy table index");if(r==Ref::Null)return 0;Func::Ptr f;if(Failed(v->backend->store.Get(r,&f)))return fail("non-function legacy table entry");int id=ref_id(v,f);return id<0?id:id+1;}
extern "C" int sw_table_write(void*p,size_t i,void*,uint32_t slot,int32_t token,int32_t grow,uint64_t*outer){auto*v=static_cast<Live*>(p);auto t=exported<Table>(v,i);if(!t||token< -1||(token>=0&&size_t(token)>=v->refs.size()))return fail("invalid legacy table reference");Ref ref=token<0?Ref::Null:v->refs[token].ref();auto&st=v->backend->store;FuelScope budget(st,outer);uint32_t old=t->size();return Succeeded(grow?t->Grow(st,slot,ref):t->Set(st,slot,ref))?(grow?int(old):0):fail("legacy table operation exceeds policy");}
extern "C" int sw_adapter_ref(void*p,void*,const SWSig*sig,size_t index){auto*v=static_cast<Live*>(p);if(!v||!sig||sig->argc>64||sig->results>16||index>=1024)return fail("invalid legacy adapter signature");ValueTypes a,r;for(size_t i=0;i<sig->argc;i++){auto t=type(sig->args[i]);if(t==Type::Void)return fail("invalid adapter parameter");a.push_back(t);}for(size_t i=0;i<sig->results;i++){auto t=type(sig->result[i]);if(t==Type::Void)return fail("invalid adapter result");r.push_back(t);}auto f=callback(v,FuncType(a,r),index|ADAPTER_BIT);return ref_id(v,f);}

// C owns JS mirror copies. At an active callback charge the actual Store
// budget shared by reentry. Mandatory post-call copies still publish writes
// after traps, draining the remaining allowance rather than skipping state.
extern "C" int sw_charge_mirror(void*c,size_t bytes,int mandatory){if(!c)return -1;auto& st=static_cast<Thread*>(c)->store();uint64_t cost=bytes/1024+(bytes%1024!=0)+1;if(st.ConsumeFuel(cost))return 0;if(mandatory){st.SetFuel(0);return 0;}return -1;}
