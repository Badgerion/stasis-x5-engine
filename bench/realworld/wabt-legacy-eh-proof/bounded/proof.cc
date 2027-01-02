#include "wabt/binary-reader.h"
#include "wabt/interp/binary-reader-interp.h"
#include "wabt/interp/interp.h"
#include "wabt/feature.h"
#include <string>
using namespace wabt;using namespace wabt::interp;
extern "C" __attribute__((import_module("bridge"),import_name("call"))) int host_call(int);
static const uint8_t fixture[]={
#include "bounded-fixture.inc"
};
static const uint8_t start_spin[]={
#include "start-spin-fixture.inc"
};
struct Proof{Store store;Module::Ptr module;HostFunc::Ptr cb;Memory::Ptr memory;Tag::Ptr host_tag;Instance::Ptr instance;std::vector<Func::Ptr> funcs;};
static Proof* proof=nullptr;static std::string err;
extern "C" __attribute__((export_name("proof_init"))) int proof_init(int spin){
 if(proof)return 1;auto* p=new Proof;
 // Hard physical cap of three pages; declared import remains 65536 pages.
 p->store.SetResourceLimits(3*65536,32768,8192,8);p->store.SetFuel(spin?128:100000);
 ReadBinaryOptions opt;opt.features.enable_exceptions();Errors errors;ModuleDesc desc;
 if(Failed(ReadBinaryInterp("fixture",spin?start_spin:fixture,spin?sizeof start_spin:sizeof fixture,opt,&errors,&desc))){err=errors.empty()?"invalid":errors[0].message;delete p;return 2;}
 p->module=Module::New(p->store,std::move(desc));const auto &imports=p->module->import_types();
 p->host_tag=Tag::New(p->store,TagType(TagAttr::Exception,{Type::I32}));
 p->cb=HostFunc::New(p->store,*static_cast<const FuncType*>(imports[0].type.get()),[p](Thread& thread,const Values& values,Values& results,Trap::Ptr*){
  int n=values[0].Get<s32>(),r=host_call(n);
  if(r==-12345){Values payload{Value::Make(s32(1))};thread.SetHostException(Exception::New(thread.store(),p->host_tag.ref(),payload));return Result::Error;}
  results[0]=Value::Make(s32(r));return Result::Ok;
 });
 p->memory=Memory::New(p->store,*static_cast<const MemoryType*>(imports[1].type.get()));if(!p->memory){delete p;return 3;}
 Trap::Ptr trap;p->instance=Instance::Instantiate(p->store,p->module.ref(),{p->cb.ref(),p->memory.ref()},&trap);
 if(!p->instance){err=trap?trap->message():"no inst";delete p;return 4;}
 for(size_t j=0;j<5;j++){Func::Ptr f;if(Failed(p->store.Get(p->instance->exports()[j],&f))){delete p;return 5;}p->funcs.push_back(std::move(f));}
 if(p->instance->exports()[5]!=p->memory.ref()||p->memory->type().limits.max!=65536){delete p;return 6;}
 proof=p;return 0;
}
extern "C" __attribute__((export_name("proof_fuel"))) void proof_fuel(int n){if(proof&&proof->store.threads().empty()&&n>=0&&n<=100000)proof->store.SetFuel(n);}
extern "C" __attribute__((export_name("proof_remaining"))) int proof_remaining(){return proof?proof->store.fuel_remaining():-1;}
extern "C" __attribute__((export_name("proof_call"))) int proof_call(int j,int n){
 if(!proof||j<0||j>=5)return -1000;Trap::Ptr trap;Values results;Values args=j==2?Values{}:Values{Value::Make(s32(n))};
 int result=-1001;if(Failed(proof->funcs[j]->Call(proof->store,args,results,&trap)))err=trap?trap->message():"call failed";else if(results.empty())result=0;else result=results[0].Get<s32>();
 if(proof->store.threads().empty())proof->store.Collect();return result;
}
extern "C" __attribute__((export_name("proof_get"))) int proof_get(int offset){int i=0;if(!proof||Failed(proof->memory->Load<s32>(offset,0,&i)))return -1;return i;}
extern "C" __attribute__((export_name("proof_put"))) int proof_put(int off,int val){return !proof||Failed(proof->memory->Store<s32>(off,0,val))?-1:0;}
extern "C" __attribute__((export_name("proof_grow"))) int proof_grow(int n){return !proof||Failed(proof->memory->Grow(n))?-1:proof->memory->ByteSize();}
extern "C" __attribute__((export_name("proof_size"))) int proof_size(){return proof?proof->memory->ByteSize():-1;}
extern "C" __attribute__((export_name("proof_declared_max"))) int proof_declared_max(){return proof?proof->memory->type().limits.max:-1;}
extern "C" __attribute__((export_name("proof_error"))) const char* proof_error(){return err.c_str();}
