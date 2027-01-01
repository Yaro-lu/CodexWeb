import http from 'node:http';
import { serveImage } from './output.mjs';
import { gzipSync, brotliCompressSync, constants } from "node:zlib";
import { createHmac, randomBytes, createPublicKey, verify, createHash } from 'node:crypto';
import fs from 'node:fs';

const host = process.env.PUBLIC_HOST || '';
if(!/^[a-z0-9][a-z0-9.-]*[a-z0-9](:[0-9]{1,5})?$/.test(host)) throw Error('Set PUBLIC_HOST to the HTTPS hostname');
const origin = 'https://' + host;
const token = fs.readFileSync('/run/chat-token','utf8').trim();
if (!token) throw Error('Missing upstream credential');
const file = '/state/device.json';
let device = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : null;
const pending = new Map(), challenges = new Map(), sessions = new Map();
const random = () => randomBytes(32).toString('hex');
const json = (res,code,data={}) => {
  res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});
  res.end(JSON.stringify(data));
};
function cleanup(){
  for (const map of [pending,challenges,sessions]) for(const [id,entry] of map){
    if(entry.until <= Date.now()){
      map.delete(id);
      for(const socket of entry.sockets || []) socket.destroy();
    }
  }
}
setInterval(cleanup,5000).unref();

// Administrative actions are available only inside the container.
http.createServer((req,res)=>{
  cleanup();
  const [op,code] = req.url.slice(1).split('/');
  if(op==='status') return json(res,200,{bound:device?.id||null, since:device?.since, requests:pending.size});
  if(op==='approve' && req.method==='POST' && !device && pending.has(code)){
    const {key,id}=pending.get(code);
    const record={key,id,since:new Date().toISOString()};
    fs.writeFileSync(file+'.tmp',JSON.stringify(record),{mode:0o600});
    fs.renameSync(file+'.tmp',file);
    device=record; pending.clear(); challenges.clear();
    return json(res,200,{approved:id});
  }
  if(op==='revoke' && req.method==='POST' && device && device.id===code){
    fs.unlinkSync(file); device=null;
    for(const s of sessions.values()) for(const socket of s.sockets) socket.destroy();
    sessions.clear(); pending.clear(); challenges.clear();
    return json(res,200,{revoked:code});
  }
  json(res,409,{error:'Check code, expiry and device status'});
}).listen('/tmp/admin.sock');

function current(req){
  const id=req.headers.cookie?.match(/(?:^|;\s*)__Host-phone=([0-9a-f]{64})(?:;|$)/)?.[1];
  const s=sessions.get(id);
  return device && s?.until>Date.now() && s.device===device.id ? s : null;
}
async function auth(req,res,path){
  if(req.method!=='POST'||req.headers.origin!==origin||req.headers['content-type']!=='application/json') return json(res,403);
  let raw='';
  for await (const chunk of req){
    raw+=chunk;
    if(raw.length>2048) return json(res,413);
  }
  const body=JSON.parse(raw);
  cleanup();
  if(path==='/device/challenge'){
    if(challenges.size>=512) return json(res,429);
    const nonce=random();
    challenges.set(nonce,{until:Date.now()+60000});
    return json(res,200,{nonce});
  }
  if(path!=='/device/verify' || !challenges.delete(body.nonce)) return json(res,401);
  const bytes=Buffer.from(body.key,'base64');
  const pub=createPublicKey({key:bytes,type:'spki',format:'der'});
  if(pub.asymmetricKeyType!=='ec'||pub.asymmetricKeyDetails.namedCurve!=='prime256v1') return json(res,400);
  const key=pub.export({type:'spki',format:'der'}).toString('base64');
  const id=createHash('sha256').update(key).digest('hex');
  const action=body.enroll===true?'enroll':'login';
  const signed=Buffer.from([origin,action,body.nonce].join('\n'));
  if(!verify('sha256',signed,{key:pub,dsaEncoding:'ieee-p1363'},Buffer.from(body.signature,'base64'))) return json(res,401);
  if(!device){
    for(const [code,item] of pending) if(item.id===id) return json(res,200,{state:'pending',code,until:item.until});
    if(action!=='enroll') return json(res,200,{state:'new'});
    if(pending.size>=64) return json(res,429);
    let code;
    do {code=randomBytes(5).toString('hex').toUpperCase()} while(pending.has(code));
    const until=Date.now()+10*60000;
    pending.set(code,{key,id,until});
    return json(res,200,{state:'pending',code,until});
  }
  if(device.id!==id) return json(res,403,{state:'denied'});
  let s=current(req);
  if(!s){
    if(sessions.size>=24) return json(res,429);
    s={id:random(),device:id,sockets:new Set()};
    sessions.set(s.id,s);
  }
  s.until=Date.now()+5*60000;
  res.setHeader('Set-Cookie','__Host-phone='+s.id+'; Secure; HttpOnly; Path=/; SameSite=Strict; Max-Age=300');
  const cacheKey=createHmac('sha256',token).update('phone-transcript-v1:'+device.id).digest('base64');
  json(res,200,{state:'ok',cacheKey});
}

const assets=new Map([
  ['/',['/app/phone.html','text/html; charset=utf-8']],
  ['/phone.js',['/app/phone.js','text/javascript']],
  ['/mobile.css',['/mobile/mobile.css','text/css']],
  ['/icon.png',['/mobile/icon.png','image/png']],
  ['/app.webmanifest',['/mobile/app.webmanifest','application/manifest+json']],
  ['/chat.js',['/mobile/chat.js','text/javascript']]
]);
// Fingerprint static files only. A device challenge and authenticated data must never be cached.
const files = new Map();
let html=fs.readFileSync('/app/phone.html','utf8');
for(const [path,[file,mime]] of assets){
  if(path==='/')continue;
  let bytes=fs.readFileSync(file);
  if(path==='/mobile.css')bytes=Buffer.concat([fs.readFileSync('/app/base.css'),Buffer.from('\n'),bytes]);
  const version=createHash('sha256').update(bytes).digest('hex').slice(0,16);
  html=html.replaceAll('"'+path.slice(1)+'"', '"'+path.slice(1)+'?v='+version+'"');
  const item={mime,bytes,version};
  if(bytes.length>1024 && !mime.startsWith('image/')){
    item.br=brotliCompressSync(bytes,{params:{[constants.BROTLI_PARAM_QUALITY]:5}});
    item.gzip=gzipSync(bytes);
  }
  files.set(path,item);
}
const upstream={hostname:'chat',port:8899};
const headers={authorization:'Bearer '+token};
function safe(req){
  return req.headers.host===host && (!req.headers.origin||req.headers.origin===origin)
    && !['cross-site','same-site'].includes(req.headers['sec-fetch-site']);
}
function track(s,socket){
  s.sockets.add(socket);
  socket.once('close',()=>s.sockets.delete(socket));
}
const app=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Strict-Transport-Security','max-age=31536000');
  res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self' wss://"+host+"; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
  try{
    if(req.headers.host!==host) return json(res,404);
    if(req.headers['x-forwarded-proto']==='http'){
      res.writeHead(308,{Location:origin+'/'}); return res.end();
    }
    const path=req.url.split('?')[0];
    const s=current(req);
    if(assets.has(path) && ['GET','HEAD'].includes(req.method)){
      if(path==='/chat.js' && !s) return json(res,401);
      if(path==='/'){
        // Reserve space for explicit POST challenges, including the fallback for old pages.
        const nonce=device && challenges.size<128 ? random() : '';
        if(nonce)challenges.set(nonce,{until:Date.now()+60000});
        res.setHeader('Content-Type','text/html; charset=utf-8');
        return res.end(html.replace('__CHALLENGE__',nonce));
      }
      const item=files.get(path);
      res.setHeader('Content-Type',item.mime);
      res.setHeader('Vary','Accept-Encoding');
      if(req.url===path+'?v='+item.version)res.setHeader('Cache-Control','private, max-age=2592000, immutable');
      const enc=(req.headers['accept-encoding']||'').split(',').map(x=>x.trim());
      const coding=['br','gzip'].find(k=>item[k]&&enc.includes(k));
      if(coding)res.setHeader('Content-Encoding',coding);
      return res.end(coding?item[coding]:item.bytes);
    }
    if(!safe(req)) return json(res,403);
    if(path.startsWith('/device/')) return await auth(req,res,path);
    if(!path.startsWith('/codex/')) return json(res,404);
    if(!s) return json(res,401);
    if(req.method==='GET' && path==='/codex/api/output') return await serveImage(req,res);
    const upload=path==='/codex/api/attachments';
    if(req.method==='POST'){
      if(req.headers.origin!==origin || !(upload||['/codex/api/rpc','/codex/api/codex/respond'].includes(path))) return json(res,403);
      if(!/^\d+$/.test(req.headers['content-length']||'') || +req.headers['content-length']>(upload?8388608:256000)) return json(res,413);
    } else if(req.method!=='GET'||!/^\/codex\/(embed\.css|api\/(config|events|attachments\/[a-f0-9-]+))$/.test(path)) return json(res,404);
    const h={...headers};
    if(req.method==='POST'){
      h['content-length']=req.headers['content-length'];
      h['content-type']=upload?'application/octet-stream':'application/json';
    }
    const proxy=http.request({...upstream,method:req.method,path:req.url.slice(6),headers:h},response=>{
      for(const name of ['content-type','content-disposition','content-length','content-security-policy']) if(response.headers[name]) res.setHeader(name,response.headers[name]);
      res.writeHead(response.statusCode);
      res.flushHeaders();response.pipe(res);
      response.on('error',()=>res.destroy());
    });
    if(path==='/codex/api/events') track(s,res.socket);
    res.once('close',()=>proxy.destroy());
    proxy.on('error',()=>res.headersSent?res.destroy():json(res,502));
    req.pipe(proxy);
  }catch{if(!res.headersSent) json(res,400);else res.destroy()}
});
app.on('upgrade',(req,socket,head)=>{
  socket.on('error',()=>socket.destroy());
  const s=current(req);
  if(!s||!safe(req)||req.headers.origin!==origin||req.url!=='/codex/ws'||req.method!=='GET'||req.headers.upgrade?.toLowerCase()!=='websocket'||!req.headers['sec-websocket-key']){
    return socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
  }
  track(s,socket);
  const proxy=http.request({...upstream,path:'/ws',headers:{...headers,connection:'Upgrade',upgrade:'websocket',
    'sec-websocket-version':'13','sec-websocket-key':req.headers['sec-websocket-key']}});
  socket.once('close',()=>proxy.destroy());
  proxy.on('error',()=>socket.destroy());
  proxy.on('response',r=>{r.resume();socket.destroy()});
  proxy.on('upgrade',(r,remote,buffer)=>{
    if(socket.destroyed) return remote.destroy();
    remote.on('error',()=>socket.destroy());
    remote.once('close',()=>socket.destroy());
    socket.once('close',()=>remote.destroy());
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: '+r.headers['sec-websocket-accept']+'\r\n\r\n');
    if(buffer.length) socket.write(buffer);
    if(head.length) remote.write(head);
    remote.pipe(socket);socket.pipe(remote);
  });
  proxy.end();
});
app.listen(8080,'0.0.0.0');
