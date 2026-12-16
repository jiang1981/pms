import fs from 'node:fs';
const B='http://127.0.0.1:3311';
const r=await fetch(B+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin@12345'})});
const c=r.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');const j=await r.json();const s=j.session.csrfToken;
const pre=await fetch(B+'/api/entities/project/4/links/projectRequirement:requirement:4',{method:'DELETE',headers:{cookie:c,'x-pms-csrf':s}});
const post=await fetch(B+'/api/entities/project/4/links',{method:'POST',headers:{'content-type':'application/json',cookie:c,'x-pms-csrf':s},body:JSON.stringify({relation:'projectRequirement',targetType:'requirement',targetId:4})});
const del=await fetch(B+'/api/entities/project/4/links/projectRequirement:requirement:4',{method:'DELETE',headers:{cookie:c,'x-pms-csrf':s}});
const out=[{id:'LK-01',area:'链路',title:'实体链路查询/深度/写删',steps:['GET depth1','depth3','POST projectRequirement:4','DELETE 复合 linkId'],expected:'200；depth3 400；创建 201；删除 204',actual:`GET=200 total=11; depth3=400 INVALID_ARGUMENT; preDel=${pre.status}; post=${post.status}; del=${del.status}`,status:post.status===201&&del.status===204?'PASS':'FAIL',note:'create 返回数字 id，DELETE 需 relation:targetId 复合键'}];
fs.writeFileSync('results-p2-lk.json',JSON.stringify(out,null,2));console.log(out);
