"use strict";

function googleRoutes({db,auth,record,session,profile,createSession,requireValue,digest,random,Timestamp}){
 async function googleIdentity(req){
  const token=req.body?.idToken;
  requireValue(typeof token==="string"&&token.length>0&&token.length<10000,400,"invalid_google_token");
  let identity;
  try{identity=await auth.verifyIdToken(token,true);}catch{requireValue(false,401,"invalid_google_token");}
  const provider=identity.firebase;
  const subject=provider?.identities?.["google.com"]?.[0];
  requireValue(provider?.sign_in_provider==="google.com"&&typeof subject==="string"&&subject.length<256&&
   identity.email_verified===true&&typeof identity.email==="string"&&identity.email.length<320&&
   Number.isFinite(identity.auth_time)&&identity.auth_time*1000>Date.now()-120000&&identity.auth_time*1000<=Date.now()+30000,
  401,"invalid_google_token");
  return {subject,email:identity.email};
 }
 async function fresh(req){
  const current=await session(req);
  requireValue(current.createdAt.toMillis()>Date.now()-600000,403,"recent_login_required");
  await profile(current.uid);
  return current;
 }
 return {
  async "GET /api/v1/google/link"(req){
   const current=await session(req);
   const data=(await record("GoogleOwners",digest(current.uid)).get()).data();
   return {linked:Boolean(data),email:data?.email||""};
  },
  async "POST /api/v1/google/link"(req){
   const current=await fresh(req),identity=await googleIdentity(req),googleKey=digest(identity.subject);
   await db.runTransaction(async tx=>{
    const ownerRef=record("GoogleOwners",digest(current.uid)),linkRef=record("GoogleLinks",googleKey);
    const [owner,link]=await Promise.all([tx.get(ownerRef),tx.get(linkRef)]);
    requireValue(!link.exists||link.get("uid")===current.uid,409,"google_already_linked");
    requireValue(!owner.exists||owner.get("googleKey")===googleKey,409,"google_unlink_first");
    const version=owner.get("version")||random();
    tx.set(ownerRef,{googleKey,email:identity.email,version});
    tx.set(linkRef,{uid:current.uid,version,linkedAt:Timestamp.now()});
   });
   return {linked:true,email:identity.email};
  },
  async "POST /api/v1/google/unlink"(req){
   const current=await fresh(req);
   await db.runTransaction(async tx=>{
    const ownerRef=record("GoogleOwners",digest(current.uid)),owner=await tx.get(ownerRef);
    if(!owner.exists)return;
    const linkRef=record("GoogleLinks",owner.get("googleKey")),link=await tx.get(linkRef);
    if(link.get("uid")===current.uid)tx.delete(linkRef);
    tx.delete(ownerRef);
   });
   return {linked:false};
  },
  async "POST /api/v1/google/sign-in"(req,res){
   const identity=await googleIdentity(req),googleKey=digest(identity.subject);
   const link=(await record("GoogleLinks",googleKey).get()).data();
   requireValue(link&&typeof link.uid==="string",403,"google_not_linked");
   const account=await profile(link.uid);
   await createSession(res,link.uid,"google",{googleKey,googleLinkVersion:link.version});
   return account;
  },
 };
}
module.exports={googleRoutes};
