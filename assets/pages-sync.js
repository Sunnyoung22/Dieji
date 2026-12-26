/* Optional LAN connection for the existing Pages PWA.
   No discovery, analytics, remote configuration, credentials in URLs or third-party cookies. */
(function (JK) {
  'use strict';
  if(location.protocol!=='https:' || document.documentElement.hasAttribute('data-home') || document.getElementById('local-profile'))return;
  const M=window.DiejiMerge, First=window.DiejiFirst, D=JK.data;
  const KEY=JK.const.STORAGE_KEY;
  const scope=new URL('.',location.href).pathname;
  const dbName='dieji-lan-1'+scope;
  const clone=x=>JSON.parse(JSON.stringify(x));
  const escape=x=>String(x??'').replace(/[<>&"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const $=id=>document.getElementById(id);
  const time=ms=>new Date(ms).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
  const nonce=()=>crypto.getRandomValues(new Uint32Array(4)).join('-');
  const fail=(msg)=>{throw Error(msg)};
  const raw=()=>JSON.parse(localStorage.getItem(KEY)||'null');
  const meta=()=>raw()?.familySync;
  const snapshot=()=>clone(hooks.read());
  function checkCoverage(source,clean){
    for(const key of ['records','events','daily','medications','visits']){
      const rows=source[key]??[];
      if(!Array.isArray(rows)||rows.length!==clean[key].length)fail('invalid');
      if(key==='medications'||key==='visits'){
        const field=key==='medications'?'schedule':'prep';
        if(rows.some((item,i)=>(item[field]??[]).length!==clean[key][i][field].length))fail('invalid');
      }
    }
    for(const [date,doses] of Object.entries(source.medLogs??{})){
      if(!doses||typeof doses!=='object'||Array.isArray(doses))fail('invalid');
      for(const key of Object.keys(doses)){
        if(!Object.prototype.hasOwnProperty.call(clean.medLogs[date]||{},key))fail('invalid');
      }
    }
  }
  const validate=s=>{
    const result=D.validateImportedState(s);
    if(!result.ok||s.meta?.demo!==false)fail('invalid');
    checkCoverage(s,result.normalized);
    return result.normalized;
  };
  const instructions='保持电脑家庭同步窗口运行。请先信任电脑导出的公开证书，并在浏览器询问时允许访问本地网络。';
  let link, hooks, timer, running=false, retry=false, rev=0, conflict=null, halted=false, status='connecting', note='', nextDelay=12000;
  try{link=meta()}catch{}
  const paired=!!link;
  const scopeConflict=paired&&link.scope!==scope;
  if(scopeConflict)halted=true;

  // Only a literal private IPv4 address with the service's fixed port is accepted.
  function address(value) {
    const match=String(value).trim().match(/^(?:https:\/\/)?((?:\d{1,3}\.){3}\d{1,3})(?::8443)?\/?$/i);
    if(!match)fail('address');
    const ip=match[1], parts=ip.split('.').map(Number);
    if(parts.join('.')!==ip||parts.some(x=>x>255))fail('address');
    if(!(parts[0]===10||parts[0]===192&&parts[1]===168||parts[0]===172&&parts[1]>=16&&parts[1]<=31||ip==='127.0.0.1'))fail('address');
    const origin='https://'+ip+':8443';
    if(origin===location.origin)fail('address');
    return origin;
  }
  function dbAccess(op,name,value){
    return new Promise((resolve,reject)=>{
      const err=()=>reject(Error('storage'));
      const req=indexedDB.open(dbName,1);
      req.onupgradeneeded=()=>{req.result.createObjectStore('pair')};
      req.onerror=err;req.onblocked=err;
      req.onsuccess=()=>{
        const db=req.result;
        try{
          const tx=db.transaction('pair',op==='get'?'readonly':'readwrite');
          const table=tx.objectStore('pair');
          const action=op==='get'?table.get(name):op==='put'?table.put(value,name):table.delete(name);
          tx.oncomplete=()=>{db.close();resolve(action.result)};
          tx.onabort=()=>{db.close();err()};
        }catch{db.close();err()}
      };
    });
  }
  async function post(origin,path,body,extra={}){
    if(!['/api/pair','/api/challenge','/api/read','/api/write','/api/logout'].includes(path))fail('address');
    const abort=new AbortController(),timeout=setTimeout(()=>abort.abort(),8500);
    try{
      const res=await fetch(address(origin)+path,{method:'POST',mode:'cors',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',
        credentials:'omit',headers:{'X-Dieji':'home-v1','Content-Type':'application/json',...extra},body,signal:abort.signal});
      const json=await res.json();
      if(!res.ok)fail(({401:path==='/api/pair'?'code':'auth',409:json.error==='vault'?'vault':'changed',413:'quota',422:'invalid',429:path==='/api/pair'?'renew':'slow'})[res.status]||'service');
      return json;
    }finally{clearTimeout(timeout)}
  }
  async function call(device,path,payload={},pendingKey){
    const key=pendingKey||await dbAccess('get',device.id);
    if(!key)fail('key');
    const challenge=await post(device.origin,'/api/challenge',JSON.stringify({id:device.id}));
    if(!challenge.nonce||challenge.vault!==device.vault)fail('vault');
    const body=JSON.stringify(payload);
    const proof=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,new TextEncoder().encode(path+'\n'+challenge.nonce+'\n'+body));
    const signature=btoa(String.fromCharCode(...new Uint8Array(proof))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
    return post(device.origin,path,body,{'X-Dieji-Device':device.id,'X-Dieji-Challenge':challenge.nonce,'X-Dieji-Proof':signature});
  }
  function write(state,info,expected){
    const before=localStorage.getItem(KEY);
    if(before!==expected)fail('tab');
    const packet={...state};
    delete packet.familySync;
    if(info)packet.familySync={...info,stamp:nonce()};
    localStorage.setItem(KEY,JSON.stringify(packet));
    link=packet.familySync;rev++;
  }
  function persist(state,info){
    const before=localStorage.getItem(KEY);
    if(!link||!before||JSON.parse(before).familySync?.stamp!==link.stamp)fail('tab');
    write(state,info,before);
  }
  function storageProblem(){
    const el=$('app');
    if(!el)return;
    el.innerHTML='<section class="card lan-panel"><h1>暂时无法打开档案</h1><p>为保护原有记录，已暂停同步。请先保留浏览器资料并核对备份。</p><button class="btn btn-primary">下载本机恢复副本</button></section>';
    el.querySelector('button').onclick=()=>{
      const data=raw();
      if(data)delete data.familySync;
      download(data,'本机恢复副本');
    };
  }
  function download(data,name){
    const a=document.createElement('a');
    const url=URL.createObjectURL(new Blob([JSON.stringify({format:'jkc-backup',app:'蝶迹',version:2,exportedAt:new Date().toISOString(),data},null,2)],{type:'application/json'}));
    a.href=url;a.download='蝶迹-'+name+'-'+JK.utils.todayKey()+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),2500);
  }
  const errors={
    address:'请填电脑窗口的家庭 IP 或 HTTPS 地址，端口为 8443。不要填 GitHub 网址。',
    code:'配对码不正确，请核对 8 位数字。',renew:'配对码已使用或过期，请在电脑上重新生成。',key:'此设备的授权已失效，请重新配对。',
    auth:'授权已过期或撤销，重新配对才能继续同步。',vault:'该地址不是原来的家庭档案，未发送记录。请核对主机。',
    invalid:'部分记录未能完整读取，请先导出备份并核对。',quota:'剩余空间不足或档案过大，请导出备份。',storage:'本机安全存储不可用，请检查空间和隐私模式。',
    tab:'另一个页面已更新档案。请备份当前内容，再重新打开。',service:'家庭电脑没有成功保存，请先导出备份并核对主机。',
    slow:'请稍后再试。',changed:'电脑档案刚刚更新，请重新核对。',scope:'此浏览器已在同一域名的另一入口配对，请从原入口打开。',
    offline:'暂未连上家庭电脑。请检查 Wi-Fi、局域网权限、家庭地址和证书。',feature:'此浏览器不支持安全配对，请用新版 Safari、Chrome 或 Edge。'
  };
  function describe(e){
    if(e.name==='QuotaExceededError')return errors.quota;
    if(e.name==='SecurityError')return errors.storage;
    return errors[e.message]||(/^[\u4e00-\u9fa5]/.test(e.message)?e.message:errors.offline);
  }
  function title(x){
    if(x==null)return '本端已删除';
    if(Array.isArray(x))return x.map(title).join('\n');
    if(x.medications)return title(x.medications)+'\n'+Object.keys(x.medLogs||{}).length+' 天打卡';
    if(x.panel){
      const info=[x.date,x.hospital,x.doctor,x.fasting==null?'空腹情况未记':x.fasting?'空腹':'非空腹'].filter(Boolean).join(' · ');
      const results=Object.entries(x.panel).map(([k,v])=>k+' '+JK.utils.formatEntry(v,k)+' '+(v.unit||'')+'（参考 '+JK.utils.formatEntryRange(v,k)+'）');
      return [info,...results,x.note].filter(Boolean).join('\n');
    }
    if(x.startDate)return [x.startDate,x.brand||x.name,x.paused?'暂停':x.amount,x.endDate?'结束于 '+x.endDate:''].filter(Boolean).join(' · ');
    if(typeof x!=='object')return String(x);
    return [x.date,x.type,x.title,x.purpose,x.note,x.notes,x.heartRate?'心率 '+x.heartRate:'',x.weight?'体重 '+x.weight:'',x.at].filter(Boolean).join(' · ')||JSON.stringify(x);
  }
  function summary(label,s){
    return `<div><b>${label}</b><strong>${s.records.length} 次化验</strong><small>${s.medications.length} 段用药 · ${s.daily.length} 天状态</small></div>`;
  }
  function choices(list){
    return list.map((c,i)=>`<fieldset><legend>${escape(c.label)}</legend>${[['local','此设备'],['remote','家庭电脑']].map(([side,name])=>`<div><label><input type="radio" name="option-${i}" value="${side}" required><b>保留${name}</b><span>${escape(title(c[side]))}</span></label>${typeof c[side]==='object'&&c[side]!=null?`<details><summary>查看完整字段</summary><pre>${escape(JSON.stringify(c[side],null,2))}</pre></details>`:''}</div>`).join('')}</fieldset>`).join('');
  }
  function selected(list,form){
    const values=new FormData(form);
    return Object.fromEntries(list.map((c,i)=>[c.key,values.get('option-'+i)]));
  }
  function dialog(heading,body,submit){
    const el=document.createElement('dialog');
    el.className='lan-dialog';el.setAttribute('aria-labelledby','lan-title');
    el.innerHTML=`<form method="dialog" autocomplete="off"><header><h2 id="lan-title">${heading}</h2><button type="button" data-cancel aria-label="关闭">×</button></header>
      <div class="lan-content">${body}<p role="alert" class="lan-error" hidden></p></div>
      <footer><button class="btn btn-secondary" data-cancel type="button">取消</button><button type="submit" class="btn btn-primary">${submit}</button></footer></form>`;
    document.body.append(el);
    el.querySelectorAll('[data-cancel]').forEach(b=>b.onclick=()=>el.close());
    el.onclose=()=>el.remove();
    el.showModal();return el;
  }
  function feedback(el,err){
    const p=el.querySelector('.lan-error');
    p.textContent=describe(err);p.hidden=false;p.scrollIntoView({block:'nearest'});
  }
  function submit(el,handler){
    const f=el.querySelector('form');
    f.onsubmit=async e=>{
      e.preventDefault();
      const btn=f.querySelector('[type=submit]');
      btn.disabled=true;
      f.querySelector('.lan-error').hidden=true;
      try{await handler(f)}
      catch(err){if(el.isConnected)feedback(el,err)}
      finally{btn.disabled=false}
    };
  }
  function backupCurrent(){
    if(hooks)hooks.backup();
  }
  function showPair(){
    if(hooks.busy()||running)return alert('请先保存当前表单，或等本次同步结束。');
    if(D.getLoadStateIssue() || scopeConflict)return alert(scopeConflict?errors.scope:errors.storage);
    const label=/iPhone|iPad/.test(navigator.userAgent)?'我的 iPhone':/Android/.test(navigator.userAgent)?'安卓手机':'家用电脑';
    const el=dialog(link?'重新连接家庭电脑':'连接家庭电脑',`
      <p>电脑和手机连到同一家庭网络。${instructions}</p>
      <label>家庭电脑 IP 或地址<input name="address" required autocomplete="off" inputmode="url" autocapitalize="off" spellcheck="false" maxlength="64" value="${escape(link?.origin||'')}" placeholder="例如 192.168.1.20"></label>
      <label>这台设备的名称<input name="device" required autocomplete="off" maxlength="24" value="${escape(link?.label||label)}"></label>
      <label>一次性配对码<input name="pin" required inputmode="numeric" pattern="[0-9]{8}" autocomplete="one-time-code" maxlength="8" placeholder="电脑上生成的 8 位数字"></label>
      <p class="lan-caution">配对后这台设备可以读写家庭主档。只在可信设备上操作。配对码 5 分钟有效，请勿分享。</p>`,'连接并核对');
    submit(el,async form=>{
      if(!crypto.subtle||!window.indexedDB||!M||!First)fail('feature');
      const f=new FormData(form), origin=address(f.get('address'));
      const local=snapshot(), before=localStorage.getItem(KEY);
      if(!before)fail('storage');
      const savedData=JSON.parse(before);
      if(link?savedData.familySync?.stamp!==link.stamp:!!savedData.familySync)fail('tab');
      if(!link&&!M.equal(D.normalizeState(local),D.normalizeState(savedData)))fail('tab');
      if(!local.meta.demo)checkCoverage(savedData,D.normalizeState(savedData));
      const customRows=local.meta.demo?['records','medications','events','daily','visits']
        .flatMap(k=>local[k]||[]).filter(row=>!/^demo_/.test(row.id)).length:0;
      const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
      const publicKey=await crypto.subtle.exportKey('jwk',keys.publicKey);
      const label=f.get('device').trim();
      const out=await post(origin,'/api/pair',JSON.stringify({label,pin:f.get('pin'),publicKey}));
      const device={origin,scope,id:out.id,vault:out.vault,label};
      let accepted=false;
      try{
        if(!el.open)return;
        if(link&&device.vault!==link.vault)fail('vault');
        const pulled=await call(device,'/api/read',{},keys.privateKey);
        if(!el.open)return;
        const remote=validate(pulled.state);
        const combine=res=>link?M.merge(link.base,local,remote,res):First.merge(local,remote,res);
        const initial=combine();
        el.close();
        const review=dialog('确认首次同步',`<p>请确认两端是同一人的档案。新记录会合并，内容不一致的项目由你选择。</p>
          <div class="lan-summary">${summary(local.meta.demo?'本机演示档案':'此设备',local)}${summary('家庭电脑',remote)}</div>
          ${local.meta.demo?'<p class="lan-caution">本机为演示档案，整份跳过，仅接收家庭记录。若曾在演示模式填入真实数据，请先导出并另行核对。</p>':''}
          ${customRows?'<label class="lan-check"><input type="checkbox" required>我已备份并确认跳过演示档案中可能自行添加的 '+customRows+' 项内容</label>':''}
          <p>${initial.conflicts.length?'有 '+initial.conflicts.length+' 项需要选择。可展开字段对照原始报告。':'无冲突，可直接合并。'} 首次配对前的原始副本会保留在此浏览器。</p>
          <button type="button" class="lan-link" data-lan="export">先备份本机档案</button>
          ${choices(initial.conflicts)}
          <label class="lan-check"><input type="checkbox" required>我已核对档案，允许与家庭电脑双向同步</label>`,'开启同步');
        const cancel=()=>call(device,'/api/logout',{},keys.privateKey).catch(()=>{});
        let saved=false;
        review.addEventListener('close',()=>{if(!saved)cancel()});
        submit(review,async rf=>{
          const merged=combine(selected(initial.conflicts,rf));
          if(merged.conflicts.length)fail('changed');
          const state=validate(merged.state);
          const previous=link;
          const remoteCheck=await call(device,'/api/read',{v:pulled.v,vault:device.vault},keys.privateKey);
          if(remoteCheck.v!==pulled.v)fail('changed');
          if(!review.open)return;
          await dbAccess('put',device.id,keys.privateKey);
          if(!previous&&!(await dbAccess('get','before-first-sync')))await dbAccess('put','before-first-sync',savedData);
          if(!review.open)return;
          write(state,{...device,v:pulled.v,base:remote,at:Date.now()},before);
          saved=true;review.close();
          if(previous){
            if(previous.origin===device.origin)await call(previous,'/api/logout').catch(()=>{});
            await dbAccess('del',previous.id).catch(()=>{});
          }
          location.reload();
        });
        accepted=true;
      }finally{
        if(!accepted)call(device,'/api/logout',{},keys.privateKey).catch(()=>{});
      }
    });
  }

  const names={ok:'已同步',connecting:'连接中',review:'待核对',offline:'离线可用',pending:'待同步',error:'同步暂停',auth:'需重新配对',pause:'已暂停'};
  function dirty(){return link&&hooks&&!M.equal(link.base,hooks.read())}
  function setStatus(next,description=''){
    status=next;note=description;render();
  }
  function render(){
    const panel=$('home-settings');
    if(!paired){
      if(panel&&!panel.hasChildNodes())panel.innerHTML=`<section class="lan-panel">
        <div class="lan-lead"><span class="lan-mark"><svg class="icon"><use href="#i-refresh"/></svg></span><div><h2>家庭同步</h2><p>可选 · 当前仅在本机保存</p></div>
        <button type="button" class="btn btn-primary" data-lan="pair">连接家庭电脑</button></div>
        <p>沿用这个桌面图标。在家自动同步甲功、用药与打卡，离线也能记录。连接前需要在家里的电脑启动蝶迹家庭版。</p>
        <details><summary>首次连接准备</summary><p>${instructions} 输入电脑上显示的家庭地址和一次性配对码。核对两端资料后再开启同步。</p>
        <p>在同一浏览器打开此站点的其他同域页面可能共享存储空间。请只在本人信任的设备和站点中使用。</p></details>
        <button class="lan-link" type="button" id="lan-previous" data-lan="previous" hidden>导出配对前的档案</button></section>`;
      if(panel&&$('lan-previous'))dbAccess('get','before-first-sync').then(x=>{if(x&&$('lan-previous'))$('lan-previous').hidden=false}).catch(()=>{});
      return;
    }
    const el=$('lan-state');if(!el)return;
    const label=status==='offline'&&dirty()?'离线 · 待同步':names[status];
    const desc=note||(status==='ok'?'最近同步 '+time(link.at):dirty()?'修改保存在本机':'回家打开后自动重连');
    const action=status==='review'?'review':status==='auth'?'pair':status==='error'?'backup':link.paused?'resume':'sync';
    const caption=({review:'核对差异',pair:'重新配对',backup:'导出备份',resume:'恢复同步',sync:'立即同步'})[action];
    const controls=`<button type="button" data-lan="${action}">${caption}</button>`;
    el.dataset.mode=status;
    el.innerHTML=`<b>${label}</b><span>${escape(desc)}</span>${controls}`;
    if(panel){
      if(!panel.hasChildNodes())panel.innerHTML=`<section class="lan-panel"><div class="lan-lead"><span class="lan-mark"><svg class="icon"><use href="#i-refresh"/></svg></span>
        <div><h2>家庭同步</h2><p>${escape(link.label)} · ${escape(link.origin)}</p></div><strong id="lan-badge"></strong></div>
        <p>有改动先保存在本机。电脑服务开启、手机在家联网时，回到当前应用即可自动同步。关闭应用时不保证后台刷新。</p>
        <p id="lan-details"></p><div class="lan-actions" id="lan-controls"></div>
        <details><summary>设备管理与本机备份</summary>
          <p>只有确认过的家庭电脑会收到记录。更换 IP 或设备授权过期时，请先备份，再使用新配对码连接原家庭主档。</p>
          <div class="lan-actions"><button data-lan="pair">修改地址或重新配对</button><button data-lan="previous">导出配对前副本</button><button data-lan="leave">断开家庭同步</button></div>
        </details></section>`;
      $('lan-badge').textContent=label;
      $('lan-details').textContent='家庭档案第 '+link.v+' 版 · '+desc;
      $('lan-controls').innerHTML=controls+(action==='resume'||action==='review'?'':`<button data-lan="pause">暂停同步</button>`)+'<button data-lan="export">导出当前档案</button>';
    }
  }
  function schedule(delay=300){clearTimeout(timer);timer=setTimeout(sync,delay)}
  function allowed(){return paired&&!halted&&!link.paused&&!conflict&&!hooks.busy()&&!document.hidden}
  function failed(e){
    if(e.message==='changed'){schedule(450);return}
    if(['auth','key','vault'].includes(e.message)){halted=true;setStatus('auth',describe(e));return}
    if(['quota','storage','tab','invalid','scope'].includes(e.message)||['QuotaExceededError','SecurityError'].includes(e.name)){
      halted=true;setStatus('error',describe(e));return;
    }
    nextDelay=Math.min(nextDelay*2,90000);
    setStatus('offline',errors[e.message]||'回家后打开应用会自动重试');
  }
  async function sync(){
    if(running)return;
    if(!allowed()){
      if(paired&&!halted&&!link.paused&&!conflict&&!document.hidden)schedule(2000);
      return;
    }
    running=true;
    const local=snapshot(),prior=rev;
    const stale=()=>prior!==rev||!allowed();
    try{
      if(meta()?.stamp!==link.stamp)fail('tab');
      const r=await call(link,'/api/read',{vault:link.vault,v:link.v});
      if(stale())return;
      if(r.vault!==link.vault||!Number.isSafeInteger(r.v)||r.v<link.v)fail('vault');
      const theirs=r.state?validate(r.state):link.base;
      let output=theirs,v=r.v;
      if(!M.equal(local,link.base)){
        const merge=r.v===link.v?{state:local,conflicts:[]}:M.merge(link.base,local,theirs);
        if(merge.conflicts.length){
          conflict={theirs,v:r.v,conflicts:merge.conflicts};
          setStatus('review','两个设备改了同一项');return;
        }
        if(!M.equal(merge.state,theirs)){
          if(stale()||meta()?.stamp!==link.stamp)return;
          const sent=await call(link,'/api/write',{vault:link.vault,v:r.v,state:merge.state});
          if(stale())return;
          if(sent.vault!==link.vault||sent.v!==r.v+1)fail('vault');
          v=sent.v;output=validate(sent.state);
        }
      }
      if(stale())return;
      if(v!==link.v||!M.equal(local,output)){
        persist(output,{...link,base:output,v,at:Date.now()});
        if(!M.equal(local,output))hooks.receive(clone(output));
      }else link.at=Date.now();
      nextDelay=12000;setStatus('ok');
    }catch(e){if(!stale())failed(e)}
    finally{running=false;if(!halted&&!conflict&&!link.paused)schedule(prior!==rev&&dirty()?350:nextDelay)}
  }
  function saveState(state){
    if(!paired||state.meta.demo||scopeConflict)return false;
    try{
      const item=clone(state);item.meta.updatedAt=new Date().toISOString();
      persist(item,link);conflict=null;
      if(!halted&&!link.paused){setStatus('pending');schedule()}
      else render();
      return true;
    }catch(e){halted=true;setStatus('error',describe(e));return false}
  }
  function review(){
    if(!conflict||hooks.busy())return;
    const el=dialog('核对两端的修改',`<p>请按实际记录逐项选择。确认前不会覆盖家庭主档。</p>
      <button type="button" class="lan-link" data-lan="export">备份本机数据</button>${choices(conflict.conflicts)}`,'确认并同步');
    submit(el,form=>{
      const result=M.merge(link.base,snapshot(),conflict.theirs,selected(conflict.conflicts,form));
      if(result.conflicts.length)fail('changed');
      persist(result.state,{...link,v:conflict.v,base:conflict.theirs});
      conflict=null;el.close();hooks.receive(clone(result.state));setStatus('pending');schedule(0);
    });
  }
  async function act(which){
    if(which==='previous'){
      const data=await dbAccess('get','before-first-sync');
      if(data)download(data,'首次配对前');else alert('此浏览器没有保留配对前的档案。');
      return;
    }
    if(which==='export'||which==='backup')return backupCurrent();
    if(which==='pair')return showPair();
    if(which==='review')return review();
    if(!paired||scopeConflict)return;
    if(hooks.busy())return alert('请先保存或关闭正在编辑的表单。');
    if(running)return;
    if(which==='sync'){
      if(conflict)return review();
      setStatus('connecting');await sync();
    }
    if(which==='leave'){
      if(!confirm('停止此设备的自动同步，已保存的本机记录与电脑档案会保留。确认断开？'))return;
      halted=true;
      try{await call(link,'/api/logout')}
      catch{if(!confirm('目前无法通知家庭电脑。仅在本机断开，并稍后在电脑的设备管理中撤销此设备？')){halted=false;schedule();return}}
      const id=link.id;
      persist(snapshot(),null);
      await dbAccess('del',id).catch(()=>{});
      location.reload();
    }
    if(which==='pause'||which==='resume'){
      persist(snapshot(),{...link,paused:which==='pause'});
      if(link.paused)setStatus('pause','仅在本机保存');else{halted=false;setStatus('connecting');schedule(0)}
    }
  }
  function bind(config){
    hooks=config;
    document.addEventListener('click',e=>{
      const t=e.target.closest('[data-lan]');
      if(t)act(t.dataset.lan).catch(error=>alert(describe(error)));
    });
    if(!paired)return;
    document.documentElement.classList.add('lan-enabled');
    const el=document.createElement('div');el.id='lan-state';el.setAttribute('role','status');
    $('app').before(el);
    const privacy=document.querySelector('.privacy-card p');
    if(privacy){
      privacy.textContent='已启用家庭同步，离线改动会在连接后提交。';
      const name=privacy.parentNode.querySelector('strong');
      if(name)name.textContent='家庭同步';
    }
    if(scopeConflict)setStatus('error',errors.scope);
    else if(link.paused)setStatus('pause','仅在本机保存');
    else schedule(40);
    const resume=()=>{if(allowed())schedule(100)};
    window.addEventListener('online',resume);
    window.addEventListener('pageshow',resume);
    window.addEventListener('focus',resume);
    window.addEventListener('offline',()=>{if(allowed())setStatus('offline')});
    document.addEventListener('visibilitychange',resume);
    document.addEventListener('change',()=>{if(allowed())schedule(1000)});
    setInterval(()=>{if(!running&&allowed()&&status!=='ok')schedule(30)},25000);
    window.addEventListener('storage',e=>{
      if(e.key!==KEY&&e.key!==null)return;
      if(!e.newValue||hooks.busy()||conflict||halted){halted=true;setStatus('error',errors.tab);return}
      try{
        const next=meta();
        if(!next||next.id!==link.id||next.vault!==link.vault)fail('tab');
        const state=D.loadState();if(!state)fail('invalid');
        rev++;link=next;hooks.receive(state);
        if(link.paused)setStatus('pause');else{setStatus('connecting');schedule()}
      }catch(err){failed(err)}
    });
  }
  async function forgetBackup(){
    if(paired||meta())fail('tab');
    if(window.indexedDB)await dbAccess('del','before-first-sync');
  }
  JK.pages={paired,bind,loadState:D.loadState,saveState,render,storageProblem,forgetBackup};
})(window.JK);
