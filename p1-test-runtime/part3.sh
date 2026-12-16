#!/bin/bash
set -u
ROOT=/workspace/pms-28ibeemc
RT=$ROOT/p1-test-runtime
cd $ROOT/p1-test

counts() {
  node -e "
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync('$1/pms.db',{readOnly:true});
const t=['systemUsers','systemRoles','menus','projects','tasks','dailyReports','requirements','approvalInstances','approvalNodes','approvalFlowSteps','projectMembers','departments','schemaMeta'];
const o={};for(const n of t){try{o[n]=db.prepare('SELECT COUNT(*) c FROM '+n).get().c;}catch(e){o[n]='ERR';}}
console.log(JSON.stringify(o));
db.close();"
}

echo "=== migration idempotency ==="
rm -rf $RT/mig-test; cp -r $RT/data4 $RT/mig-test
rm -f $RT/mig-test/pms.db-wal $RT/mig-test/pms.db-shm
for i in 1 2; do
  PMS_DATA_DIR=$RT/mig-test PORT=3322 node server/index.js > $RT/mig-run$i.log 2>&1 &
  pid=$!
  sleep 9
  kills=$(kill $pid 2>/dev/null; wait $pid 2>/dev/null; echo done)
  counts $RT/mig-test > $RT/mig-counts-$i.json
  echo "run$i: $(cat $RT/mig-counts-$i.json)"
done
diff -q $RT/mig-counts-1.json $RT/mig-counts-2.json && echo "COUNTS_IDENTICAL=YES" || echo "COUNTS_IDENTICAL=NO"

echo "=== backup openable ==="
BK=$(ls -1t $RT/data4/backups/*.db 2>/dev/null | head -1)
echo "backup=$BK"
node -e "
const {DatabaseSync}=require('node:sqlite');
const db=new DatabaseSync(process.argv[1],{readOnly:true});
console.log('integrity=',db.prepare('PRAGMA integrity_check').get());
console.log('tables=',db.prepare(\"SELECT COUNT(*) c FROM sqlite_master WHERE type='table'\").get().c);
db.close();" "$BK"

echo "=== rollback switch (PMS_APPROVAL_ENGINE=legacy) ==="
rm -rf $RT/legacy-test; cp -r $RT/data4 $RT/legacy-test
rm -f $RT/legacy-test/pms.db-wal $RT/legacy-test/pms.db-shm
PMS_APPROVAL_ENGINE=legacy PMS_DATA_DIR=$RT/legacy-test PORT=3323 node server/index.js > $RT/legacy-run.log 2>&1 &
pid=$!
sleep 9
node - <<'EOF'
const BASE='http://127.0.0.1:3323';
const login=await fetch(BASE+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin@12345'})});
const cookies=login.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');
const out={login:login.status};
for(const p of ['/api/system/flows','/api/requirements/review-config','/api/projects/change-config','/api/software/review-config','/api/session','/api/approvals?status=running','/api/health']){
  const r=await fetch(BASE+p,{headers:{cookie:cookies}});
  let j=null;try{j=await r.json();}catch{}
  out[p]=r.status+(j?.code?':'+j.code:'');
}
console.log(JSON.stringify(out));
EOF
kill $pid 2>/dev/null; wait $pid 2>/dev/null
echo "=== done ==="
