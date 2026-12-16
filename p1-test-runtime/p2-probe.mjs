const B='http://127.0.0.1:3311';
class C{constructor(){this.c=new Map();this.s=null}async req(m,p,b){const h={};if(b!==undefined)h['Content-Type']='application/json';if(this.s&&m!=='GET')h['x-pms-csrf']=this.s;if(this.c.size)h.cookie=[...this.c].map(([k,v])=>k+'='+v).join('; ');const r=await fetch(B+p,{method:m,headers:{...h,cookie:h.cookie||undefined},body:b===undefined?undefined:JSON.stringify(b)});for(const raw of r.headers.getSetCookie()){const [x]=raw.split(';');const i=x.indexOf('=');this.c.set(x.slice(0,i),x.slice(i+1))}let j=null;try{j=await r.json()}catch{}if(j?.session?.csrfToken)this.s=j.session.csrfToken;const hs=r.headers.get('x-pms-csrf');if(hs)this.s=hs;return{status:r.status,json:j}}}
const a=new C();await a.req('POST','/api/auth/login',{username:'admin',password:'Admin@12345'});
const l=new C();await l.req('POST','/api/auth/login',{username:'luochuan',password:'Passw0rd@2026'});
for(const p of ['/api/projects/3/transitions','/api/projects/1/transitions']){const r=await a.req('GET',p);console.log(p,r.status,JSON.stringify(r.json).slice(0,500));}
for(const id of [1,3,4]){const r=await a.req('POST',`/api/projects/${id}/close-check`,{});console.log('close',id,r.status,JSON.stringify(r.json).slice(0,400));}
let r=await a.req('POST','/api/projects/4/milestones/derive',{});console.log('derive',r.status,JSON.stringify(r.json).slice(0,400));
r=await a.req('GET','/api/projects/4/milestones');console.log('ms',r.status,JSON.stringify(r.json).slice(0,600));
r=await a.req('GET','/api/board/departments/1');console.log('board',r.status,JSON.stringify(r.json).slice(0,1200));
r=await a.req('GET','/api/board/departments/1/projects/4');console.log('drill',r.status,JSON.stringify(r.json).slice(0,1000));
r=await a.req('GET','/api/entities/requirement/2/links?depth=1');console.log('links',r.status,JSON.stringify(r.json).slice(0,700));
r=await a.req('GET','/api/projects/4/status-updates');console.log('status',r.status,JSON.stringify(r.json).slice(0,500));
r=await l.req('GET','/api/board/departments/2');console.log('board2-luo',r.status,r.json?.code);
