import fs from 'node:fs';
const DIR=process.argv[2]; const B='http://127.0.0.1:3311';
const adminPw=fs.readFileSync(DIR+'/initial-credentials-admin.txt','utf8').match(/初始密码[：:]\s*(\S+)/)[1];
const login=async(u,p)=>{const r=await fetch(B+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:u,password:p})});const c=r.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');const j=await r.json();return{r,c,j};};
let a=await login('admin',adminPw);
await fetch(B+'/api/auth/change-password',{method:'POST',headers:{'content-type':'application/json',cookie:a.c,'x-pms-csrf':a.j.session.csrfToken},body:JSON.stringify({currentPassword:adminPw,newPassword:'Admin@12345'})});
const rows=fs.readFileSync(DIR+'/initial-credentials.csv','utf8').trim().split('\n').slice(1);const map={};for(const l of rows){const m=l.match(/^"([^"]+)","([^"]+)","([^"]+)"$/);if(m)map[m[2]]=m[3];}
for(const u of ['luochuan','chenchen','guxing','zhouyang','shaoning','shenyue','tanjing','wuwei','cenye','suhe']){
 const r=await login(u,map[u]); if(r.r.status!==200){console.log(u,'login',r.r.status);continue;}
 await fetch(B+'/api/auth/change-password',{method:'POST',headers:{'content-type':'application/json',cookie:r.c,'x-pms-csrf':r.j.session.csrfToken},body:JSON.stringify({currentPassword:map[u],newPassword:'Passw0rd@2026'})});
}
console.log('bootstrapped');
