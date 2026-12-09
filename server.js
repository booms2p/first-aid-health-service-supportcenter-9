// เซิร์ฟเวอร์ฐานข้อมูลเรียลไทม์ ระบบหน่วยปฐมพยาบาล ศบส.9
// ฐานข้อมูล SQLite (ไฟล์เดียว data/firstaid.db) + ส่งการเปลี่ยนแปลงถึงทุกเครื่องทันที (Server-Sent Events)
// ใช้: node server.js   (ต้องใช้ Node.js 22.5 ขึ้นไป)   ตัวเลือก: PORT=8080 APP_TOKEN=รหัสลับ node server.js
const http=require('http'),fs=require('fs'),path=require('path'),os=require('os');
const PORT=+process.env.PORT||8080,TOKEN=process.env.APP_TOKEN||'firstaid-local',DIR=__dirname,DATA=path.join(DIR,'data'),DBF=path.join(DATA,'firstaid.db'),OLD=path.join(DATA,'data.json');
fs.mkdirSync(DATA,{recursive:true});
let SQL;try{SQL=require('node:sqlite')}catch(e){console.error('ต้องใช้ Node.js 22.5 ขึ้นไป (พบ '+process.version+') ดาวน์โหลดที่ https://nodejs.org');process.exit(1)}
const db=new SQL.DatabaseSync(DBF);
db.exec(`PRAGMA journal_mode=WAL;PRAGMA synchronous=NORMAL;
CREATE TABLE IF NOT EXISTS kv(path TEXT PRIMARY KEY,v TEXT,ts INTEGER NOT NULL,del INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS kv_ts ON kv(ts);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT,ts INTEGER,path TEXT,op TEXT,bytes INTEGER,ip TEXT);
CREATE TABLE IF NOT EXISTS duties(id TEXT PRIMARY KEY,date TEXT,unit TEXT,place TEXT,time TEXT,workers TEXT,hours REAL);
CREATE TABLE IF NOT EXISTS referrals(id TEXT PRIMARY KEY,date TEXT,time TEXT,level TEXT,category TEXT,complaint TEXT,referred INTEGER,destination TEXT,status TEXT,updated INTEGER);
CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY,updated INTEGER,bytes INTEGER);
CREATE TABLE IF NOT EXISTS memos(id TEXT PRIMARY KEY,updated INTEGER,bytes INTEGER);
CREATE TABLE IF NOT EXISTS qa_scores(indicator TEXT PRIMARY KEY,score INTEGER,note TEXT,owner TEXT,due TEXT,updated INTEGER);
CREATE TABLE IF NOT EXISTS qa_tasks(id TEXT PRIMARY KEY,title TEXT,indicator TEXT,assignee TEXT,due TEXT,status TEXT,updated INTEGER);
CREATE TABLE IF NOT EXISTS qa_users(id TEXT PRIMARY KEY,name TEXT,role TEXT);
CREATE TABLE IF NOT EXISTS evidence(id TEXT PRIMARY KEY,indicator TEXT,name TEXT,type TEXT,size INTEGER,uploaded INTEGER,deleted INTEGER);`);
const q={get:db.prepare('SELECT v,del FROM kv WHERE path=?'),put:db.prepare('INSERT INTO kv(path,v,ts,del) VALUES(?,?,?,?) ON CONFLICT(path) DO UPDATE SET v=excluded.v,ts=excluded.ts,del=excluded.del'),since:db.prepare('SELECT path p,ts t,del d,v FROM kv WHERE ts>? ORDER BY ts'),aud:db.prepare('INSERT INTO audit(ts,path,op,bytes,ip) VALUES(?,?,?,?,?)')};
let last=Date.now();const now=()=>(last=Math.max(Date.now(),last+1));
const J=s=>{try{return JSON.parse(s)}catch(e){return null}},T=v=>v==null?null:String(v);
/* ===== แปลงข้อมูลเป็นตารางที่อ่านง่าย (ทุกครั้งที่มีการบันทึก) ===== */
function project(p,v,del){try{
 if(p==='app/duties'){const a=J(v);if(!Array.isArray(a))return;db.exec('DELETE FROM duties');const s=db.prepare('INSERT OR REPLACE INTO duties VALUES(?,?,?,?,?,?,?)');a.forEach(d=>s.run(T(d.id),T(d.date),T(d.unit),T(d.loc),T(d.time),(d.workers||[]).join(', '),+d.hrs||0))}
 else if(/^ref\/m(\d{4}-\d{2})$/.test(p)){const m=/^ref\/m(\d{4}-\d{2})$/.exec(p)[1],a=J(v);if(!Array.isArray(a))return;db.prepare("DELETE FROM referrals WHERE substr(date,1,7)=?").run(m);const s=db.prepare('INSERT OR REPLACE INTO referrals VALUES(?,?,?,?,?,?,?,?,?,?)');a.forEach(t=>{if(!t.x)s.run(T(t.id),T(t.d),T(t.tm),T(t.lv),T(t.cat),T(t.cc),t.ref?1:0,T(t.dest),T(t.st),+t.m||0)})}
 else if(/^rep\//.test(p)){const id=p.slice(4);if(del)db.prepare('DELETE FROM reports WHERE id=?').run(id);else db.prepare('INSERT OR REPLACE INTO reports VALUES(?,?,?)').run(id,Date.now(),(v||'').length)}
 else if(/^memo\//.test(p)){const id=p.slice(5);if(del)db.prepare('DELETE FROM memos WHERE id=?').run(id);else db.prepare('INSERT OR REPLACE INTO memos VALUES(?,?,?)').run(id,Date.now(),(v||'').length)}
 else if(p==='app/qa'){const o=J(v)||{};db.exec('DELETE FROM qa_scores;DELETE FROM qa_tasks;DELETE FROM qa_users');
  Object.values(o.ind||{}).forEach(r=>db.prepare('INSERT OR REPLACE INTO qa_scores VALUES(?,?,?,?,?,?)').run(T(r.id),+r.s||null,T(r.n),T(r.o),T(r.due),+r.m||0));
  Object.values(o.tasks||{}).forEach(t=>{if(!t.x)db.prepare('INSERT OR REPLACE INTO qa_tasks VALUES(?,?,?,?,?,?,?)').run(T(t.id),T(t.t),T(t.ind),T(t.to),T(t.due),T(t.st||'todo'),+t.m||0)});
  Object.values(o.users||{}).forEach(u=>{if(!u.x)db.prepare('INSERT OR REPLACE INTO qa_users VALUES(?,?,?)').run(T(u.id),T(u.name),T(u.role))})}
 else if(/^qaev\//.test(p)){const r=J(v);if(r&&r.id)db.prepare('INSERT OR REPLACE INTO evidence VALUES(?,?,?,?,?,?,?)').run(T(r.id),T(r.ind),T(r.name),T(r.type),+r.size||0,+r.ts||0,r.x?1:0)}
}catch(e){console.error('project',p,e.message)}}
/* ===== นำเข้าไฟล์เดิม (ถ้ามี data.json จากเวอร์ชันก่อน) ===== */
if(fs.existsSync(OLD)&&!db.prepare('SELECT 1 FROM kv LIMIT 1').get()){try{const D=JSON.parse(fs.readFileSync(OLD,'utf8'));db.exec('BEGIN');for(const p in D){q.put.run(p,D[p].v,D[p].t||now(),D[p].d?1:0);project(p,D[p].v,D[p].d)}db.exec('COMMIT');fs.renameSync(OLD,OLD+'.imported');console.log('นำเข้าข้อมูลเดิมจาก data.json แล้ว')}catch(e){try{db.exec('ROLLBACK')}catch(x){}console.error('นำเข้าไม่สำเร็จ',e.message)}}
/* ===== เรียลไทม์ (SSE) ===== */
const clients=new Set();
const push=()=>{const m='data: '+JSON.stringify({t:last,n:clients.size})+'\n\n';clients.forEach(r=>{try{r.write(m)}catch(e){clients.delete(r)}})};
setInterval(()=>clients.forEach(r=>{try{r.write(': hb\n\n')}catch(e){clients.delete(r)}}),25000);
/* ===== เว็บเซิร์ฟเวอร์ ===== */
const J2=(res,o,c=200)=>{res.writeHead(c,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(o))};
const ok=t=>t&&t===TOKEN,esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const TABLES=['duties','referrals','reports','memos','qa_scores','qa_tasks','qa_users','evidence','audit'];
const csv=rows=>{if(!rows.length)return'';const k=Object.keys(rows[0]);return '﻿'+[k.join(',')].concat(rows.map(r=>k.map(c=>{const v=r[c]==null?'':String(r[c]);return /[",\n]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v}).join(','))).join('\n')};
function admin(tk){const t=encodeURIComponent(tk);let h='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ฐานข้อมูล ศบส.9</title><style>body{font-family:system-ui,Tahoma,sans-serif;margin:0;background:#f3f8f5;color:#18362b}main{max-width:980px;margin:auto;padding:14px}h1{font-size:20px}.c{background:#fff;border:1px solid #d9e7dd;border-radius:12px;padding:10px;margin-bottom:10px;overflow:auto}table{border-collapse:collapse;font-size:13px;width:100%}td,th{border:1px solid #dde;padding:3px 6px;text-align:left;vertical-align:top;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}th{background:#e6f3ea}a{color:#1f7a4d;font-weight:700}</style><main><h1>🗄️ ฐานข้อมูลระบบหน่วยปฐมพยาบาล ศบส.9</h1>';
 const kv=db.prepare('SELECT count(*) c,COALESCE(max(ts),0) m FROM kv WHERE del=0').get(),size=fs.statSync(DBF).size;
 h+='<div class="c">ไฟล์: <b>data/firstaid.db</b> · '+(size/1024).toFixed(0)+' KB · เอกสารทั้งหมด '+kv.c+' รายการ · ออนไลน์ตอนนี้ '+clients.size+' เครื่อง · <a href="/api/backup?token='+t+'">⬇ ดาวน์โหลดสำรองฐานข้อมูล (.db)</a></div>';
 TABLES.forEach(n=>{const c=db.prepare('SELECT count(*) c FROM '+n).get().c,rows=db.prepare('SELECT * FROM '+n+(n==='audit'?' ORDER BY id DESC':'')+' LIMIT 15').all();
  h+='<div class="c"><b>ตาราง '+n+'</b> ('+c+' แถว) · <a href="/api/export?table='+n+'&token='+t+'">ส่งออก CSV</a>'+(rows.length?'<table><tr>'+Object.keys(rows[0]).map(k=>'<th>'+esc(k)+'</th>').join('')+'</tr>'+rows.map(r=>'<tr>'+Object.values(r).map(v=>'<td>'+esc(n==='audit'&&typeof v==='number'&&v>1e12?new Date(v).toLocaleString('th-TH'):v)+'</td>').join('')+'</tr>').join('')+'</table>':'<div style="color:#888">ยังไม่มีข้อมูล</div>')+'</div>'});
 return h+'</main>'}
http.createServer((req,res)=>{const u=new URL(req.url,'http://x'),ip=req.socket.remoteAddress,tk=u.searchParams.get('token');
 try{
 if(u.pathname==='/api/stream'){if(!ok(tk)){res.writeHead(401);return res.end()}res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store',Connection:'keep-alive','X-Accel-Buffering':'no'});res.write('retry: 3000\n\n');clients.add(res);res.write('data: '+JSON.stringify({t:last,n:clients.size})+'\n\n');push();req.on('close',()=>{clients.delete(res);push()});return}
 if(u.pathname==='/api'){
  if(req.method==='GET'){if(!ok(tk))return J2(res,{ok:false,error:'unauthorized'});const a=u.searchParams.get('action')||'all';if(a==='ping')return J2(res,{ok:true,t:Date.now(),online:clients.size,db:'sqlite'});
   return J2(res,{ok:true,t:Date.now(),rows:q.since.all(+u.searchParams.get('since')||0)})}
  if(req.method==='POST'){let b='';req.on('data',c=>{b+=c;if(b.length>40e6)req.destroy()});req.on('end',()=>{const o=J(b);if(!o)return J2(res,{ok:false,error:'bad-json'},400);if(!ok(o.token))return J2(res,{ok:false,error:'unauthorized'});
    try{db.exec('BEGIN');(o.ops||[]).forEach(x=>{if(!x||typeof x.p!=='string')return;const del=x.op==='del'?1:0,v=del?'':String(x.v);q.put.run(x.p,v,now(),del);project(x.p,v,del);q.aud.run(Date.now(),x.p,del?'delete':'set',v.length,ip)});db.exec('COMMIT');J2(res,{ok:true});push()}catch(e){try{db.exec('ROLLBACK')}catch(x){}J2(res,{ok:false,error:'db-error'},500)}});return}
  return J2(res,{ok:false,error:'method'},405)}
 if(u.pathname==='/admin'){if(!ok(tk)){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});return res.end('<meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font-family:system-ui;padding:20px"><h3>ฐานข้อมูล ศบส.9</h3><form><input name="token" type="password" placeholder="รหัส APP_TOKEN" style="padding:8px"> <button style="padding:8px">เข้าดู</button></form>')}res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});return res.end(admin(tk))}
 if(u.pathname==='/api/export'){if(!ok(tk)){res.writeHead(401);return res.end()}const n=u.searchParams.get('table');if(!TABLES.includes(n)){res.writeHead(404);return res.end()}res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="'+n+'.csv"'});return res.end(csv(db.prepare('SELECT * FROM '+n).all()))}
 if(u.pathname==='/api/backup'){if(!ok(tk)){res.writeHead(401);return res.end()}db.exec('PRAGMA wal_checkpoint(TRUNCATE)');res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="firstaid-'+new Date().toISOString().slice(0,10)+'.db"'});return fs.createReadStream(DBF).pipe(res)}
 if(u.pathname==='/config.js'){res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store'});return res.end('window.FIRSTAID_DB={url:"/api",token:'+JSON.stringify(TOKEN)+',stream:true};')}
 if(u.pathname==='/'||u.pathname==='/index.html'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});return fs.createReadStream(path.join(DIR,'index.html')).pipe(res)}
 res.writeHead(404);res.end('not found')}catch(e){console.error(e);try{res.writeHead(500);res.end('error')}catch(x){}}
}).listen(PORT,'0.0.0.0',()=>{const ni=Object.values(os.networkInterfaces()).flat().filter(i=>i.family==='IPv4'&&!i.internal).map(i=>'http://'+i.address+':'+PORT);
 console.log('ระบบหน่วยปฐมพยาบาล ศบส.9 พร้อมใช้งาน (ฐานข้อมูล SQLite · เรียลไทม์)\n  เครื่องนี้: http://localhost:'+PORT+'\n  เครื่องอื่นในเครือข่ายเดียวกัน: '+(ni.join(' , ')||'-')+'\n  ดูฐานข้อมูล: http://localhost:'+PORT+'/admin\n  ไฟล์ฐานข้อมูล: '+DBF+(TOKEN==='firstaid-local'?'\n  ⚠ ยังใช้รหัส TOKEN ค่าเริ่มต้น แนะนำตั้ง APP_TOKEN เอง':''))});
const bye=()=>{try{db.exec('PRAGMA wal_checkpoint(TRUNCATE)');db.close()}catch(e){}process.exit()};process.on('SIGINT',bye);process.on('SIGTERM',bye);
