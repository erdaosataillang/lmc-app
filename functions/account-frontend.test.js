const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/../account-public/assets/account.js','utf8').replace(/^import .*;\n/,'');
async function boot(request,search='?client_id=file-service&redirect_uri=https%3A%2F%2Furakata-files.web.app%2F&response_type=code&state=test&code_challenge=test&code_challenge_method=S256'){
 const elements=new Map(),classes=new Set(['is-checking']);const element=()=>({hidden:true,disabled:false,textContent:'',addEventListener(){}});const replaced=[];
 const context={URLSearchParams,accountRequest:request,location:{origin:'https://account.urakatabu.com',search,replace:v=>replaced.push(v)},document:{querySelector:id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);},body:{classList:{add:v=>classes.add(v),remove:v=>classes.delete(v)}}},window:{PublicKeyCredential:true},sessionStorage:{setItem(){},removeItem(){}}};
 vm.runInNewContext(source,context);await new Promise(resolve=>setImmediate(resolve));return {elements,classes,replaced};
}
test('valid existing app session hands back in one request without showing a login form',async()=>{
 const calls=[];const s=await boot(async(path)=>{calls.push(path);return {redirect:'https://urakata-files.web.app/?auth_code=test'};});
 assert.deepEqual(calls,['authorize']);assert.equal(s.replaced.length,1);assert.equal(s.elements.get('#passkey').hidden,true);
});
test('expired session shows sign-in after checking the registered app, without a second session lookup',async()=>{
 const calls=[];const s=await boot(async path=>{calls.push(path);if(path==='authorize')throw Object.assign(Error('login_required'),{status:401});return {name:'ファイル'};});
 assert.equal(calls.length,2);assert(calls[1].startsWith('authorize?'));assert(!calls.includes('session'));assert.equal(s.elements.get('#passkey').hidden,false);assert(!s.classes.has('is-checking'));assert.equal(s.replaced.length,0);
});
test('denied access and invalid app parameters never navigate or silently fall back to login',async()=>{
 for(const [status,message] of [[403,'application_access_denied'],[400,'invalid_authorization_request']]){let calls=0;const s=await boot(async()=>{calls++;throw Object.assign(Error(message),{status});});assert.equal(calls,1);assert.equal(s.replaced.length,0);assert.equal(s.elements.get('#passkey').hidden,true);assert(!s.classes.has('is-checking'));}
});
test('direct account visit still displays the verified profile without app authorization',async()=>{
 const calls=[];const s=await boot(async path=>{calls.push(path);return {uid:'test',name:'利用者'};},'');assert.deepEqual(calls,['session']);assert.equal(s.elements.get('#title').textContent,'利用者');assert.equal(s.replaced.length,0);
});
test('database verification always presents a passkey prompt instead of reusing the session',async()=>{
 const calls=[];const s=await boot(async path=>{calls.push(path);return {name:'データベースの本人確認'};},'?client_id=file-database&redirect_uri=https%3A%2F%2Ffile.urakatabu.com%2F%3Fdatabase_auth%3D1');assert.equal(calls.length,1);assert(calls[0].startsWith('authorize?'));assert.equal(s.replaced.length,0);assert.equal(s.elements.get('#line').hidden,true);assert.equal(s.elements.get('#passkey').hidden,false);assert.equal(s.elements.get('#passkey').textContent,'パスキーで本人確認');
});
