import fs from 'node:fs';
const pw=fs.readFileSync('/workspace/pms-28ibeemc/p1-test-runtime/data8/initial-credentials-admin.txt','utf8').match(/初始密码[：:]\s*(\S+)/)[1];
const B='http://127.0.0.1:3311';
const r=await fetch(B+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'admin',password:pw})});
const c=r.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');const j=await r.json();
const x=await fetch(B+'/api/auth/change-password',{method:'POST',headers:{'content-type':'application/json',cookie:c,'x-pms-csrf':j.session.csrfToken},body:JSON.stringify({currentPassword:pw,newPassword:'Admin@12345'})});
console.log('login',r.status,'change',x.status,await x.text());
