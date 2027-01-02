const $ = id => document.getElementById(id);
$('close').onclick = () => $('conversations').click();
for (const button of document.querySelectorAll('[data-task]')) button.onclick = () => {
  const prompt = $('prompt');
  if (prompt.disabled) return;
  prompt.value += (prompt.value ? '\n' : '') + button.dataset.task;
  prompt.dispatchEvent(new Event('input')); prompt.focus();
};
const messages = $('messages');
function scrollState() {
  $('latest').hidden = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 120;
}
messages.onscroll = scrollState;
new ResizeObserver(scrollState).observe($('transcript'));
$('latest').onclick = () => messages.scrollTop = messages.scrollHeight;
function size() {
  const bottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 50;
  const height=window.visualViewport?.height || innerHeight;
  if(document.hidden || !height)return;
  document.body.style.height = height + 'px';
  document.body.style.top = (visualViewport?.offsetTop || 0) + 'px';
  if (bottom) messages.scrollTop = messages.scrollHeight;
}
window.visualViewport?.addEventListener('resize',size);
window.visualViewport?.addEventListener('scroll',size);
window.addEventListener('resize',size);
size();
const show=(message,...ids)=>{
  $('notice').textContent=message;
  for(const id of ['code','hint','enroll','reload','install']) $(id).hidden=!ids.includes(id);
};
function requestResult(request){
  return new Promise((resolve,reject)=>{
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
}
async function keys(){
  const open=indexedDB.open('codex-phone',1);
  open.onupgradeneeded=()=>open.result.createObjectStore('keys');
  const db=await requestResult(open);
  const read=()=>requestResult(db.transaction('keys').objectStore('keys').get('pair'));
  try {
    const saved=await read();
    if(saved)return saved;
    const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
    const tx=db.transaction('keys','readwrite');
    await new Promise((resolve,reject)=>{
      tx.oncomplete=resolve;
      tx.onabort=()=>tx.error?.name==='ConstraintError'?resolve():reject(tx.error);
      tx.objectStore('keys').add(pair,'pair');
    });
    return await read();
  } finally {db.close()}
}
const b64=data=>btoa(String.fromCharCode(...new Uint8Array(data)));
async function post(path,body){
  const r=await fetch('/device/'+path,{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify(body),cache:'no-store',signal:AbortSignal.timeout?.(12000)});
  const data=await r.json();
  if(!r.ok && data.state!=='denied') throw Error('verification');
  return data;
}
let running=false,started=false,timer,locked=false;
let generation=0, retryDelay=1000, resumeChat, probeChat, syncControls;
let verifiedAt=0;
const renewAfter=120000;
const reuseFor=5*60000-5000;

function revealChat(){
  delete document.body.dataset.locked;
  $('gate').hidden=true;
  $('chat').hidden=false;
  syncControls();
  retryDelay=1000;
  refreshUsage();
  timer=setTimeout(()=>check(),Math.max(0,verifiedAt+renewAfter-Date.now()));
}

function showRecovery(message){
  document.body.dataset.locked='true';
  for(const dialog of document.querySelectorAll('dialog[open]'))dialog.close();
  $('gate').hidden=false;
  $('chat').hidden=true;
  show(message,'reload');
}
function suspend(){
  generation++;
  running=false;
  clearTimeout(timer);
  document.body.dataset.locked='true';
  for(const dialog of document.querySelectorAll('dialog[open]'))dialog.close();
  timer=setTimeout(recoverIfVisible,1000);
}
function resume(){
  if(document.hidden)return;
  if(started && document.body.dataset.locked && $('gate').hidden){
    document.body.dataset.locked='preview';
    syncControls();
  }
  size();
  requestAnimationFrame(size);
  check();
}
function recoverIfVisible(){
  if(!document.body.dataset.locked || locked || running)return;
  if(document.hidden){
    clearTimeout(timer);
    timer=setTimeout(recoverIfVisible,1000);
  }else resume();
}
async function check(enroll=false){
  if(running||locked||document.hidden)return;
  const attempt=++generation;
  // Bound the entire attempt, including IndexedDB and signing after a screen lock.
  const deadline=setTimeout(()=>{
    if(attempt!==generation || locked)return;
    generation++;
    running=false;
    showRecovery('恢复超时，正在重新连接…');
    recoverIfVisible();
  },20000);
  running=true;
  clearTimeout(timer);
  $('enroll').disabled=true;
  try{
    const age=Date.now()-verifiedAt;
    if(started && document.body.dataset.locked && age>=0 && age<reuseFor){
      const alive=await probeChat();
      if(attempt!==generation || document.hidden || locked)return;
      if(alive && Date.now()-verifiedAt<reuseFor){
        revealChat();
        return;
      }
    }
    const initial=document.body.dataset.nonce;
    delete document.body.dataset.nonce;
    const [pair,challenge]=await Promise.all([keys(),initial?{nonce:initial}:post('challenge',{})]);
    if(attempt!==generation)return;
    const key=b64(await crypto.subtle.exportKey('spki',pair.publicKey));
    const prove=async nonce=>{
      const message=[location.origin,enroll?'enroll':'login',nonce].join('\n');
      const signature=b64(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,new TextEncoder().encode(message)));
      return post('verify',{key,nonce,signature,enroll});
    };
    const verificationStart=Date.now();
    let result;
    try{result=await prove(challenge.nonce)}
    catch(error){
      if(!initial||attempt!==generation)throw error;
      result=await prove((await post('challenge',{})).nonce);
    }
    if(locked||attempt!==generation||document.hidden)return;
    if(result.state!=='ok'){
      document.body.dataset.locked='true';
      if(result.state!=='pending')localStorage.removeItem('codex-recent-v1');
      if(started){localStorage.removeItem('nas-codex-mobile-v1');document.body.dataset.signedOut='true';location.reload();return}
      if(result.state==='pending'){
        $('code').textContent=result.code;
        show('等待管理端确认','code','hint');
        timer=setTimeout(()=>check(),4500);
      }else if(result.state==='new'){
        show('仅允许一台设备访问。请在本机发起申请。','enroll');
      }else show('此入口已绑定其他设备，请先在管理端解除绑定。','reload');
      return;
    }
    verifiedAt=verificationStart;
    if(!started){
      if(result.cacheKey){
        window.transcriptKey=crypto.subtle.importKey('raw',Uint8Array.from(atob(result.cacheKey),c=>c.charCodeAt(0)),{name:'AES-GCM'},false,['encrypt','decrypt']).catch(()=>null);
      }
      const chat=await import('./'+document.body.dataset.chat);
      if(attempt!==generation||document.hidden)return;
      syncControls=chat.syncControls;
      probeChat=chat.probeChat;
      resumeChat=chat.resumeChat;
      started=true;
    }
    if(document.body.dataset.locked){
      delete document.body.dataset.locked;
      resumeChat();
    }
    revealChat();
  }catch{
    if(locked||attempt!==generation||document.hidden)return;
    verifiedAt=0;
    showRecovery('暂时无法验证，正在自动重试。请检查网络并允许网站保存数据。');
    timer=setTimeout(resume,retryDelay);
    retryDelay=Math.min(15000,retryDelay*2);
  }finally{
    clearTimeout(deadline);
    if(attempt===generation){
      running=false;
      $('enroll').disabled=false;
    }
  }
}
$('reload').onclick=()=>location.reload();
$('enroll').onclick=()=>check(true);
$('logout').onclick=()=>{
  locked=true;clearTimeout(timer);
  document.body.dataset.locked='true';
  location.reload();
};
const standalone=navigator.standalone===true||matchMedia('(display-mode: standalone)').matches;
if(!standalone){
  show('先添加到主屏幕，再绑定你的 iPhone。','install');
}else{
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)suspend();
    else resume();
  });
  window.addEventListener('pagehide',suspend);
  window.addEventListener('pageshow',recoverIfVisible);
  window.addEventListener('focus',recoverIfVisible);
  document.addEventListener('resume',recoverIfVisible);
  window.addEventListener('online',resume);
  if(document.hidden)suspend();else check();
}

let reading=false,lastRead=0,lastAttempt=0;
function windowName(minutes){
  if(minutes===10080)return '每周';
  if(!minutes)return '当前周期';
  if(minutes%1440===0)return minutes/1440+' 天';
  if(minutes%60===0)return minutes/60+' 小时';
  return minutes+' 分钟';
}
function renderUsage(windows){
  const rows=[];
  for(const w of windows){
    const row=document.createElement('section');
    const title=document.createElement('div');
    title.className='usage-head';
    const label=document.createElement('span');
    label.textContent=w.minutes===10080?'周额度':windowName(w.minutes)+'额度';
    const value=document.createElement('b');
    value.textContent='剩余 '+w.remaining+'%';
    title.append(label,value);
    const bar=document.createElement('progress');
    bar.max=100;bar.value=w.remaining;bar.setAttribute('aria-label',label.textContent+'剩余百分比');
    const reset=document.createElement('small');
    reset.textContent=w.resetsAt?'重置时间 '+new Date(w.resetsAt*1000).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}):'未提供重置时间';
    row.append(title,bar,reset);rows.push(row);
  }
  $('windows').replaceChildren(...rows);
  const lowest=windows.reduce((a,b)=>a.remaining<=b.remaining?a:b);
  const prefix=windows.length===1?'剩余 ':windowName(lowest.minutes)+'剩 ';
  $('quota').textContent=prefix+lowest.remaining+'%';
  $('quota').classList.toggle('low',lowest.remaining<=10);
}
async function refreshUsage(force=false){
  if(reading||!started||locked||document.hidden||(!force&&Date.now()-lastAttempt<60000))return;
  if(!force && $('prompt').disabled)return;
  reading=true;lastAttempt=Date.now();
  $('usage-refresh').disabled=true;
  $('usage-time').textContent='正在读取…';
  try{
    const response=await fetch('/codex/api/rpc',{method:'POST',headers:{'Content-Type':'application/json'},
      cache:'no-store',signal:AbortSignal.timeout?.(20000),
      body:JSON.stringify({id:crypto.randomUUID(),method:'account/rateLimits/read',params:{}})});
    const data=await response.json();
    if(!response.ok||data.type!=='rpc/result')throw Error();
    const windows=data.result.windows;
    if(!windows.length){
      $('windows').textContent='当前账号未提供额度数据。';
      $('quota').textContent='剩余额度';
    }else renderUsage(windows);
    lastRead=Date.now();
    $('usage-time').textContent='更新于 '+new Date(lastRead).toLocaleTimeString('zh-CN',{hour12:false});
  }catch{
    $('usage-time').textContent=lastRead?'刷新失败，显示上次数据':'暂时无法读取，请重试';
    $('quota').textContent='剩余额度';
  }finally{reading=false;$('usage-refresh').disabled=false}
}
$('quota').onclick=()=>{$('usage').showModal();refreshUsage(true)};
$('usage-close').onclick=()=>$('usage').close();
$('usage-refresh').onclick=()=>refreshUsage(true);
new MutationObserver(()=>{
  if(!$('prompt').disabled)refreshUsage();
}).observe($('prompt'),{attributes:true,attributeFilter:['disabled']});
new MutationObserver(()=>{
  if($('send').dataset.busy==='false' && previousBusy==='true')refreshUsage(true);
  previousBusy=$('send').dataset.busy;
}).observe($('send'),{attributes:true,attributeFilter:['data-busy']});
let previousBusy='false';
