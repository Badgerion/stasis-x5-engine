#include "wabt/binary-reader.h"
#include "wabt/interp/binary-reader-interp.h"
#include "wabt/interp/interp.h"
#include "wabt/feature.h"
#include <string>
#include <cstdio>
#include <cstdlib>
using namespace wabt;
using namespace wabt::interp;
extern "C" __attribute__((import_module("bridge"),import_name("multiply"))) int bridge_multiply(int);
static const uint8_t fixture[]={
#include "legacy-eh-fixture.inc"
};
struct Proof {
  Store store;
  Module::Ptr module;
  HostFunc::Ptr cb;
  Memory::Ptr memory;
  Instance::Ptr instance;
  Func::Ptr fn;
};
static Proof* proof=nullptr;
static std::string err;
extern "C" __attribute__((export_name("proof_init"))) int proof_init(){
  if(proof) return 1;
  auto* p=new Proof;
  ReadBinaryOptions opt;opt.features.enable_exceptions();
  Errors errors;ModuleDesc desc;
  if(Failed(ReadBinaryInterp("legacy fixture",fixture,sizeof fixture,opt,&errors,&desc))){err=errors.empty()?"invalid":errors[0].message;delete p;return 2;}
  p->module=Module::New(p->store,std::move(desc));
  const auto &imports=p->module->import_types();
  p->cb=HostFunc::New(p->store,*static_cast<const FuncType*>(imports[0].type.get()),[](Thread&,const Values& values,Values& results,Trap::Ptr* out){results[0]=Value::Make(s32(bridge_multiply(values[0].Get<s32>())));return Result::Ok;});
  p->memory=Memory::New(p->store,*static_cast<const MemoryType*>(imports[1].type.get()));
  Trap::Ptr trap;
  p->instance=Instance::Instantiate(p->store,p->module.ref(),{p->cb.ref(),p->memory.ref()},&trap);
  if(!p->instance){err=trap?trap->message():"no inst";delete p;return 3;}
  if(Failed(p->store.Get(p->instance->exports()[0],&p->fn))){err="missing export";delete p;return 4;}
  if(p->instance->exports()[1]!=p->memory.ref()){err="memory identity";delete p;return 5;}
  proof=p;return 0;
}
extern "C" __attribute__((export_name("proof_call"))) int proof_call(int n){
 if(!proof)return -2;Trap::Ptr trap;Values results;
 if(Failed(proof->fn->Call(proof->store,{Value::Make(s32(n))},results,&trap))){err=trap?trap->message():"call failed";return -3;}
 return results[0].Get<s32>();
}
extern "C" __attribute__((export_name("proof_get"))) int proof_get(int offset){int i=0;if(!proof||Failed(proof->memory->Load<s32>(offset,0,&i)))return -1;return i;}
extern "C" __attribute__((export_name("proof_put"))) int proof_put(int offset,int value){return !proof||Failed(proof->memory->Store<s32>(offset,0,value))?-1:0;}
extern "C" __attribute__((export_name("proof_grow"))) int proof_grow(int n){return !proof||Failed(proof->memory->Grow(n))?-1:proof->memory->ByteSize();}
extern "C" __attribute__((export_name("proof_error"))) const char* proof_error(){return err.c_str();}
extern "C" __attribute__((export_name("proof_alloc"))) void* proof_alloc(size_t n){return n<=32u*1024*1024?malloc(n):nullptr;}
extern "C" __attribute__((export_name("proof_free"))) void proof_free(void *p){free(p);}
// compile-only diagnostic, exact bytes fed by caller. no fabricated imports.
extern "C" __attribute__((export_name("proof_validate"))) int proof_validate(const uint8_t *p,size_t n){
 if(!p||n>32u*1024*1024)return -1; ReadBinaryOptions opt;opt.features.enable_exceptions();Errors errors;ModuleDesc desc;
 if(Failed(ReadBinaryInterp("original",p,n,opt,&errors,&desc))){err=errors.empty()?"invalid":errors[0].message;return -2;}
 return desc.imports.size();
}
