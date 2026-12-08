const {test}=require('node:test'),assert=require('node:assert/strict');
const {authorizationRequest,allowsClient}=require('./account-clients');
test('ファイルサービスの戻り先と部員資格を固定する',()=>{
 const query={client_id:'file-service',redirect_uri:'https://urakata-files.web.app/',response_type:'code',state:'s'.repeat(43),code_challenge:'c'.repeat(43),code_challenge_method:'S256'};
 const client=authorizationRequest(query);assert(client);assert(!authorizationRequest({...query,redirect_uri:'https://evil.example/'}));
 assert(allowsClient(client,'u',{name:'部員',role:'urakata_normal'}));assert(!allowsClient(client,'u',{name:'部外',role:'lmc_all'}));
 assert(!allowsClient(client,'u',{name:'無効',role:'admin',fileAccess:false}));
});
