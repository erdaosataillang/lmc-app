const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/../account-public/assets/account.js','utf8').replace(/^import .*;\n/,'');
async function boot(request,search='?client_id=file-service&redirect_uri=https%3A%2F%2Furakata-files.web.app%2F&response_type=code&state=test&code_challenge=test&code_challenge_method=S256',browser={},runtime={}){
 const elements=new Map(),classes=new Set(['is-checking']);const element=()=>({hidden:true,disabled:false,textContent:'',addEventListener(){}});const replaced=[];
 const context={URLSearchParams,setTimeout,clearTimeout,...runtime,accountRequest:request,location:{origin:'https://account.urakatabu.com',search,replace:v=>replaced.push(v)},document:{querySelector:id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);},body:{classList:{add:v=>classes.add(v),remove:v=>classes.delete(v)}}},window:{PublicKeyCredential:true,SimpleWebAuthnBrowser:browser},sessionStorage:{setItem(){},removeItem(){}}};
 vm.runInNewContext(source,context);await new Promise(resolve=>setImmediate(resolve));return {elements,classes,replaced};
}
test('valid existing app session hands back in one request without showing a login form',async()=>{
 const calls=[];const s=await boot(async(path)=>{calls.push(path);return {redirect:'https://urakata-files.web.app/?auth_code=test'};});
 assert.deepEqual(calls,['authorize']);assert.equal(s.replaced.length,1);assert.equal(s.elements.get('#passkey').hidden,true);
});
test('expired session shows sign-in after checking the registered app, without a second session lookup',async()=>{
 const calls=[];const s=await boot(async path=>{calls.push(path);if(path==='authorize')throw Object.assign(Error('login_required'),{status:401});return {name:'ファイル'};});
 assert.equal(calls.length,3);assert(calls[1].startsWith('authorize?'));assert.equal(calls[2],'passkeys/login/options');assert(!calls.includes('session'));assert.equal(s.elements.get('#passkey').hidden,false);assert(!s.classes.has('is-checking'));assert.equal(s.replaced.length,0);
});
test('denied access and invalid app parameters never navigate or silently fall back to login',async()=>{
 for(const [status,message] of [[403,'application_access_denied'],[400,'invalid_authorization_request']]){let calls=0;const s=await boot(async()=>{calls++;throw Object.assign(Error(message),{status});});assert.equal(calls,1);assert.equal(s.replaced.length,0);assert.equal(s.elements.get('#passkey').hidden,true);assert(!s.classes.has('is-checking'));}
});
test('direct account visit still displays the verified profile without app authorization',async()=>{
 const calls=[];const s=await boot(async path=>{calls.push(path);return {uid:'test',name:'利用者'};},'');assert.deepEqual(calls,['session','google/link','passkeys/register/options']);assert.equal(s.elements.get('#title').textContent,'利用者');assert.equal(s.replaced.length,0);
});
test('database verification always presents a passkey prompt instead of reusing the session',async()=>{
 const calls=[];const s=await boot(async path=>{calls.push(path);return {name:'データベースの本人確認'};},'?client_id=file-database&redirect_uri=https%3A%2F%2Ffile.urakatabu.com%2F%3Fdatabase_auth%3D1');assert.equal(calls.length,2);assert(calls[0].startsWith('authorize?'));assert.equal(calls[1],'passkeys/login/options');assert.equal(s.replaced.length,0);assert.equal(s.elements.get('#line').hidden,true);assert.equal(s.elements.get('#passkey').hidden,false);assert.equal(s.elements.get('#passkey').textContent,'パスキーで本人確認');
});

test('credential API runs immediately on click using prepared options, without a request before it',async()=>{
 const calls=[];let invoked=false;let rejectAuthentication;
 const browser={startAuthentication(){invoked=true;return new Promise((_,reject)=>{rejectAuthentication=reject;});}};
 const s=await boot(async path=>{calls.push(path);if(path==='authorize')throw Object.assign(Error('login_required'),{status:401});return path.includes('/options')?{options:{challenge:'test'},ticket:'ticket'}:{name:'ファイル'};},undefined,browser);
 const before=calls.length;const pending=s.elements.get('#passkey').onclick();
 assert.equal(invoked,true);assert.equal(calls.length,before);
 rejectAuthentication(Object.assign(Error('cancelled'),{name:'NotAllowedError'}));await pending;
 assert.match(s.elements.get('#status').textContent,/ChromeまたはSafari/);assert.equal(s.elements.get('#passkey').disabled,false);
});
test('cancelled authentication unlocks controls for a retry',async()=>{
 let invoked=0;const browser={startAuthentication(){invoked++;return Promise.reject(Error('unexpected'));}};
 const s=await boot(async path=>{if(path==='authorize')throw Object.assign(Error('login_required'),{status:401});return {name:'ファイル',options:{challenge:'test'},ticket:'ticket'};},undefined,browser);
 // A second prepared operation consumes its options; cancellation then prepares a retry.
 browser.startAuthentication=()=>{invoked++;return Promise.reject(Object.assign(Error('cancelled'),{name:'NotAllowedError'}));};
 await s.elements.get('#passkey').onclick();assert.equal(invoked,1);assert.equal(s.elements.get('#passkey').disabled,false);
});

test('a browser that never settles its credential request cannot leave the screen busy forever',async()=>{
 let aborted=false;
 const browser={startAuthentication:()=>new Promise(()=>{}),WebAuthnAbortService:{cancelCeremony(){aborted=true;}}};
 const s=await boot(async path=>{if(path==='authorize')throw Object.assign(Error('login_required'),{status:401});return {name:'ファイル',options:{challenge:'test'},ticket:'ticket'};},undefined,browser,{setTimeout:fn=>setImmediate(fn),clearTimeout:clearImmediate});
 await s.elements.get('#passkey').onclick();assert(aborted);assert.equal(s.elements.get('#passkey').disabled,false);assert(!s.classes.has('is-busy'));assert.match(s.elements.get('#status').textContent,/時間切れ/);
});
