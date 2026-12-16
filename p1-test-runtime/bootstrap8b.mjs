import fs from 'node:fs';
const B='http://127.0.0.1:3311';
const rows=fs.readFileSync('/workspace/pms-28ibeemc/p1-test-runtime/data8/initial-credentials.csv','utf8').trim().split('\n').slice(1);
const map={};for(const l of rows){const m=l.match(/^"([^"]+)","([^"]+)","([^"]+)"$/);if(m)map[m[2]]=m[3];}
for(const u of ['luochuan','chenchen','guxing','zhouyang','shaoning','shenyue','tanjing','wuwei']){
 const r=await fetch(B+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:u,password:map[u]})});
 const c=r.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');const j=await r.json();
 if(r.status!==200){console.log(u,'login',r.status,j?.code);continue;}
 let x=await fetch(B+'/api/auth/change-password',{method:'POST',headers:{'content-type':'application/json',cookie:c,'x-pms-csrf':j.session.csrfToken},body:JSON.stringify({currentPassword:map[u],newPassword:'Passw0rd@2026'})});
 console.log(u,r.status,x.status);
}
