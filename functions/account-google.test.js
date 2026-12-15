"use strict";
const {test}=require("node:test"),assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const {makeAccountApi}=require("./account-api");
const origin="https://account.urakatabu.com",hash=v=>createHash("sha256").update(v).digest("base64url");
test("Google linkage preserves account identity, rejects reassignment and revokes linked sessions",async()=>{
 const rows=new Map(),stamp=time=>({toMillis:()=>time});
 const snapshot=path=>({exists:rows.has(path),data:()=>rows.get(path),get:key=>rows.get(path)?.[key]});
 const doc=path=>({path,get:async()=>snapshot(path),create:async data=>{assert(!rows.has(path));rows.set(path,data);},delete:async()=>rows.delete(path)});
 const db={collection:type=>({doc:id=>doc(type+"/"+id)}),runTransaction:async run=>run({
  get:ref=>ref.get(),set:(ref,data)=>rows.set(ref.path,data),delete:ref=>rows.delete(ref.path),
 })};
 for(const [uid,token] of [["original","a"],["other","b"]]){
  rows.set("users/"+uid,{name:uid});
  rows.set("accountSessions/"+hash(token.repeat(43)),{uid,method:"line",createdAt:stamp(Date.now()),expiresAt:stamp(Date.now()+100000)});
 }
 let identity={uid:"google-generated-user",email:"test@example.com",email_verified:true,auth_time:Math.floor(Date.now()/1000),firebase:{sign_in_provider:"google.com",identities:{"google.com":["google-subject"]}}};
 const auth={verifyIdToken:async()=>identity,getUser:async()=>({disabled:false,tokensValidAfterTime:new Date(Date.now()-100000).toISOString()})};
 const api=makeAccountApi({db,auth});
 async function call(path,body,token="a".repeat(43),from=origin){
  const response={statusCode:200,headers:{},set(key,value){this.headers[key]=value;},status(code){this.statusCode=code;return this;},json(value){this.body=value;}};
  await api({path:"/api/v1/"+path,method:body===undefined?"GET":"POST",body,get:key=>({origin:from,cookie:"__session="+token})[key],is:()=>true},response);
  return response;
 }
 assert.equal((await call("google/link",{idToken:"token"},"b".repeat(43),"https://evil.example")).statusCode,403);
 assert.equal((await call("google/link",{idToken:"token"})).statusCode,200);
 assert.equal((await call("google/link")).body.email,"test@example.com");
 assert.equal((await call("google/link",{idToken:"token"},"b".repeat(43))).statusCode,409);
 let login=await call("google/sign-in",{idToken:"token"});
 assert.equal(login.body.uid,"original");
 const googleSession=/__session=([^;]+)/.exec(login.headers["Set-Cookie"])[1];
 assert.equal((await call("session",undefined,googleSession)).body.uid,"original");
 assert.equal((await call("google/unlink",{})).statusCode,200);
 assert.equal((await call("session",undefined,googleSession)).statusCode,401);
 assert.equal((await call("google/sign-in",{idToken:"token"})).statusCode,403);
 await call("google/link",{idToken:"token"});
 assert.equal((await call("session",undefined,googleSession)).statusCode,401);
 identity={...identity,auth_time:Math.floor(Date.now()/1000)-600};
 assert.equal((await call("google/sign-in",{idToken:"token"})).statusCode,401);
 identity={...identity,auth_time:Math.floor(Date.now()/1000),firebase:{sign_in_provider:"custom",identities:{"google.com":["google-subject"]}}};
 assert.equal((await call("google/link",{idToken:"token"})).statusCode,401);
});
