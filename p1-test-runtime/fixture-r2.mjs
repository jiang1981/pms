import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
const BASE='http://127.0.0.1:3313'; const DB=process.env.PMS_TEST_DB || 'data10-fix/pms.db';
class C{constructor(l){this.l=l;this.c=new Map();this.s=null;}async req(m,p,b){const h={};if(b!==undefined)h['Content-Type']='application/json';if(this.s&&m!=='GET')h['x-pms-csrf']=this.s;if(this.c.size)h.Cookie=[...this.c].map(([k,v])=>k+'='+v).join('; ');const r=await fetch(BASE+p,{method:m,headers:h,body:b===undefined?undefined:JSON.stringify(b)});for(const raw of r.headers.getSetCookie()){const [x]=raw.split(';');const i=x.indexOf('=');this.c.set(x.slice(0,i),x.slice(i+1));}let j=null;try{j=await r.json();}catch{}if(j?.session?.csrfToken)this.s=j.session.csrfToken;const hs=r.headers.get('x-pms-csrf');if(hs)this.s=hs;return{status:r.status,json:j};}}
const admin=new C('admin'); await admin.req('POST','/api/auth/login',{username:'admin',password:'Admin@12345'});
const zy=new C('zhouyang'); await zy.req('POST','/api/auth/login',{username:'zhouyang',password:'Passw0rd@2026'});
const dbGet=(q,...a)=>{const d=new DatabaseSync(DB,{readOnly:true});try{return d.prepare(q).get(...a);}finally{d.close();}};
const rows=[];
async function approve(inst,client,label){
  const d=await client.req('GET',`/api/approvals/${inst}`); const node=(d.json.nodes||[]).find(n=>n.status==='pending');
  const r=await client.req('POST',`/api/approvals/${inst}/approve`,{nodeId:node.id,expectedVersion:d.json.instance.version,note:label+' 迁移复测',checklist:Array.isArray(node.checklist)?node.checklist:[],idempotencyKey:`fix-${inst}-${Date.now()}`});
  const d2=await client.req('GET',`/api/approvals/${inst}`);
  return {node, r, d2};
}
const a27=await approve(27,zy,'SY-39'); const req2=dbGet('SELECT status FROM requirements WHERE id=2');
rows.push({id:'SY-39',area:'迁移',title:'迁移后旧需求评审继续审批',steps:['fixture requirementReviewNodes','启动迁移投影','周扬通过'],expected:'200，实例 approved，需求状态推进',actual:`detail=${a27.d2.status}; approve=${a27.r.status}; 实例=${a27.d2.json?.instance?.status}; 需求=${req2?.status}`,status:a27.r.status===200&&a27.d2.json?.instance?.status==='approved'?'PASS':'FAIL',evidence:[],note:'使用 v7 新增历史在途 fixture'});
const a28=await approve(28,zy,'AE-29'); const rc=dbGet("SELECT status FROM requirementChanges WHERE code='RC-R2'");
rows.push({id:'AE-29',area:'迁移',title:'旧需求变更实例继续审批',steps:['fixture requirementChangeNodes','投影','周扬通过'],expected:'200，实例 approved，变更状态推进',actual:`approve=${a28.r.status}; 实例=${a28.d2.json?.instance?.status}; 变更=${rc?.status}`,status:a28.r.status===200&&a28.d2.json?.instance?.status==='approved'?'PASS':'FAIL',evidence:[],note:''});
const a29=await approve(29,admin,'AE-30'); const pc=dbGet("SELECT status FROM projectChanges WHERE code='PC-R2'");
rows.push({id:'AE-30',area:'迁移',title:'旧项目变更实例继续审批',steps:['fixture projectChangeNodes','投影','林一通过'],expected:'200，实例 approved，变更状态推进',actual:`approve=${a29.r.status}; 实例=${a29.d2.json?.instance?.status}; 变更=${pc?.status}`,status:a29.r.status===200&&a29.d2.json?.instance?.status==='approved'?'PASS':'FAIL',evidence:[],note:''});
const a30=await approve(30,admin,'AE-32'); const ta=dbGet('SELECT result FROM taskAcceptances WHERE taskId=18 ORDER BY id DESC LIMIT 1');
rows.push({id:'AE-32',area:'迁移',title:'旧任务验收回填实例继续审批',steps:['fixture taskAcceptances','投影','林一通过'],expected:'200，实例 approved，验收结果回填',actual:`approve=${a30.r.status}; 实例=${a30.d2.json?.instance?.status}; 验收=${ta?.result}`,status:a30.r.status===200&&a30.d2.json?.instance?.status==='approved'?'PASS':'FAIL',evidence:[],note:''});
fs.writeFileSync('results-fixture-r2.json',JSON.stringify(rows,null,2));
console.log(rows.map(r=>`${r.status} ${r.id} ${r.actual}`).join('\n'));
