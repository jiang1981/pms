const B='http://127.0.0.1:3311';
class C{constructor(){this.c=new Map();this.s=null;this.h={}}async req(m,p,b){const h={};if(b!==undefined)h['Content-Type']='application/json';if(this.s&&m!=='GET')h['x-pms-csrf']=this.s;if(this.c.size)h.cookie=[...this.c].map(([k,v])=>k+'='+v).join('; ');const r=await fetch(B+p,{method:m,headers:{...h,cookie:h.cookie||undefined},body:b===undefined?undefined:JSON.stringify(b)});for(const raw of r.headers.getSetCookie()){const [x]=raw.split(';');const i=x.indexOf('=');this.c.set(x.slice(0,i),x.slice(i+1))}let j=null;try{j=await r.json()}catch{}if(j?.session?.csrfToken)this.s=j.session.csrfToken;const hs=r.headers.get('x-pms-csrf');if(hs)this.s=hs;return{status:r.status,json:j,headers:r.headers}}}
const a=new C();await a.req('POST','/api/auth/login',{username:'admin',password:'Admin@12345'});
const l=new C();await l.req('POST','/api/auth/login',{username:'luochuan',password:'Passw0rd@2026'});
console.log('cfg', (await a.req('PUT','/api/config',{key:'managementCheckinAnchorDate',value:'2026-11-01'})).status);
let r=await a.req('GET','/api/board/departments/1');console.log('period',JSON.stringify(r.json.period),'scope',JSON.stringify(r.json.scope));
r=await a.req('GET','/api/board/departments/1/projects/4');console.log('drill checkin',JSON.stringify(r.json.checkin),'caps',JSON.stringify(r.json.capabilities));
r=await a.req('GET','/api/board/departments/1');console.log('lane0',JSON.stringify(r.json.lanes?.[0]).slice(0,600));
r=await a.req('GET','/api/projects/4');console.log('project keys',Object.keys(r.json.project||r.json),'progress',JSON.stringify(r.json.project?.progress),'ms',JSON.stringify(r.json.project?.milestoneStats));
r=await l.req('GET','/api/board/departments/1');console.log('luo board',r.status,'canCheckin',r.json?.capabilities?.recordCheckin,'period',JSON.stringify(r.json?.period));
