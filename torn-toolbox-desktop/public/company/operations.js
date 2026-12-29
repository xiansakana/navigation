(() => {
  const $ = id => document.getElementById(id), names = { salary: '扣工资', training: '员工训练', stock: '库存', leaving: '员工离职' };
  const fields = { salary: [['days','离线超过（天）',0,3650]], training: [['hours','提前提醒（小时）',0,24]], stock: [['low','库存下限（%）',0,100],['high','库存上限（%）',0,100]], leaving: [] };
  const explanations = { salary: '员工 last action 距今超过所设天数时提醒；同一次离线只提醒一次。', training: '按 18:00 TCT 结算、每日新增次数等于星级计算，超过 20 次上限时提前提醒。例如 9★、12/20，预计溢出 1 次。每个结算日提醒一次，额外 Trainer 加成未计入。', stock: '总现货库存 ÷ 仓库容量；低于下限或高于上限时提醒。持续越界时每天（北京时间自然日）提醒一次，同一自然日同一方向只提醒一次，恢复正常后仍需等次日才会再次提醒；无库存的服务型公司不触发。', leaving: '监控公司最近动态中的“has left the company”与“has been fired from the company”。首次启用仅把现有动态记为基线，不重放历史；之后出现新的员工离开消息即按账号通知目标提醒。' };
  const HISTORY_PAGE_SIZES = [10, 20, 50];
  const historyPages = { salary: 1, training: 1, stock: 1, leaving: 1 };
  let historyPageSize = 10;
  let state, tab = 'application', dirty = false, loading = false;
  async function api(path, method='GET', body) { const r = await fetch('/api/torn-company-alerts/' + path, { method, credentials:'same-origin', ...(body ? {headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)} : {}) }); const d = await r.json(); if(!r.ok || !d.ok) throw Error(d.error || '读取失败'); return d; }
  function text(tag, value, root) { const e=document.createElement(tag);e.textContent=value;root.append(e);return e; }
  function renderHistory(kind) {
    const host = $('ops-history');
    host.replaceChildren();
    const rows = state.history.filter(r => r.kind === kind);
    if (!rows.length) { text('p', '暂无提醒记录', host); return; }
    const pages = Math.max(1, Math.ceil(rows.length / historyPageSize));
    const page = Math.min(Math.max(1, historyPages[kind] || 1), pages);
    historyPages[kind] = page;
    for (const r of rows.slice((page - 1) * historyPageSize, page * historyPageSize)) {
      const e = text('article', new Date(r.detectedAt*1000).toLocaleString('sv-SE') + ' · ' + r.watcherLabel + ' · ' + r.message, host);
      e.className = 'ops-history-item';
      const a = text('a', '查看公司', e);
      a.href = r.link; a.target = '_blank'; a.rel = 'noopener noreferrer';
    }
    const nav = document.createElement('nav');
    nav.className = 'ops-pager';
    nav.setAttribute('aria-label', names[kind] + '提醒记录分页');
    const info = text('span', '共 ' + rows.length + ' 条 · 第 ' + page + '/' + pages + ' 页', nav);
    info.className = 'ops-pager-info'; info.setAttribute('role', 'status');
    const prev = text('button', '上一页', nav);
    prev.type = 'button'; prev.className = 'btn small'; prev.disabled = page <= 1;
    prev.onclick = () => { if (historyPages[kind] <= 1) return; historyPages[kind] = page - 1; renderHistory(kind); };
    const next = text('button', '下一页', nav);
    next.type = 'button'; next.className = 'btn small'; next.disabled = page >= pages;
    next.onclick = () => { if (page >= pages) return; historyPages[kind] = page + 1; renderHistory(kind); };
    const sizeLabel = document.createElement('label');
    sizeLabel.className = 'ops-pager-size';
    sizeLabel.append(document.createTextNode('每页 '));
    const selectSize = document.createElement('select');
    selectSize.setAttribute('aria-label', '每页显示条数');
    for (const n of HISTORY_PAGE_SIZES) {
      const option = document.createElement('option');
      option.value = String(n); option.textContent = String(n); option.selected = n === historyPageSize;
      selectSize.append(option);
    }
    selectSize.onchange = () => {
      historyPageSize = Number(selectSize.value) || 10;
      for (const key of Object.keys(historyPages)) historyPages[key] = 1;
      renderHistory(kind);
    };
    sizeLabel.append(selectSize, document.createTextNode(' 条'));
    nav.append(prev, next, sizeLabel);
    host.append(nav);
  }
  function select(value) {
    window.TornCompanyDetails?.setActive?.(value === 'details');
    if(value === 'details'){
      tab = 'details'; dirty = false;
      if(window.TornShell?.setCompanyTab) window.TornShell.setCompanyTab('details');
      else{
        $('company-application').hidden=$('company-operations').hidden=true;$('company-details').hidden=false;
        document.querySelectorAll('[data-company-tab]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.companyTab==='details')));
      }
      window.TornCompanyDetails?.show?.();
      return;
    }
    tab = value in names && state?.permissions.kinds[value] ? value : 'application'; dirty=false;
    if(window.TornShell?.setCompanyTab) window.TornShell.setCompanyTab(tab);
    else{
      $('company-application').hidden=tab!=='application';$('company-operations').hidden=tab==='application';$('company-details').hidden=true;
      document.querySelectorAll('[data-company-tab]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.companyTab===tab)));
    }
    if(tab!=='application') render();
  }
  function render() {
    for(const kind of Object.keys(names)) document.querySelector('[data-company-tab="'+kind+'"]').hidden=!state.permissions.kinds[kind];
    if(tab==='application')return;
    $('ops-title').textContent=names[tab];$('ops-explanation').textContent=explanations[tab];$('ops-notification-link').href='/notifications/#company-'+tab+'-notifications';
    const rule=state.config.rules[tab], edit=state.permissions.configure && state.permissions.kinds[tab]?.edit;
    if(!dirty){
      $('ops-enabled').checked=rule.enabled;$('ops-interval').value=state.config.intervalSeconds;
      $('ops-watchers').replaceChildren();for(const w of state.roster){const label=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.value=w.id;input.checked=state.config.watcherIds.includes(w.id);input.disabled=!edit||!state.permissions.accounts;label.append(input,document.createTextNode(' '+w.label));$('ops-watchers').append(label);}
      $('ops-thresholds').replaceChildren();for(const [key,label,min,max] of fields[tab]){const wrap=document.createElement('div');wrap.className='field';text('label',label,wrap);const input=document.createElement('input');input.type='number';input.min=min;input.max=max;input.step='any';input.required=true;input.dataset.rule=key;input.value=rule[key];input.disabled=!edit;wrap.append(input);$('ops-thresholds').append(wrap);}
    }
    $('ops-enabled').disabled=$('ops-interval').disabled=!edit;$('ops-save').hidden=!edit;$('ops-start').hidden=$('ops-stop').hidden=!state.permissions.control;
    $('ops-start').disabled=state.state.running||state.state.busy;$('ops-stop').disabled=!state.state.running;
    const s=state.state;$('ops-status').textContent=(s.running?'运行中':'已停止')+' · 完成 '+s.rounds+' 轮'+(s.error?' · '+s.error:'')+(s.notificationError?' · '+s.notificationError:'');
    $('ops-rows').replaceChildren();for(const r of s.rows.filter(r=>r.kind===tab))text('p',(r.label||r.watcherId)+' · '+(r.error||r.companyName+' · 命中 '+r.matches+' 项'+(tab==='training'?' · '+r.rating+'★ · Trains: '+r.trains+' / 20':'')),$('ops-rows'));
    renderHistory(tab);
  }
  async function load(){if(loading)return;loading=true;try{state=await api('state');render();}catch(e){$('ops-status').textContent=e.message;}finally{loading=false;}}
  $('company-tabs').addEventListener('click',e=>{const b=e.target.closest('[data-company-tab]');if(b){location.hash=b.dataset.companyTab;select(b.dataset.companyTab);}});
  $('ops-form').oninput=()=>{dirty=true;};
  $('ops-form').onsubmit=async e=>{e.preventDefault();try{const rule={enabled:$('ops-enabled').checked};for(const el of $('ops-thresholds').querySelectorAll('input'))rule[el.dataset.rule]=Number(el.value);await api('config','POST',{rules:{[tab]:rule},...(state.permissions.accounts?{watcherIds:[...$('ops-watchers').querySelectorAll('input:checked')].map(e=>e.value)}:{}),intervalSeconds:Number($('ops-interval').value)});dirty=false;await load();$('ops-status').textContent+=' · 已保存，请启动经营提醒';}catch(e){$('ops-status').textContent=e.message;}};
  for(const action of ['start','stop'])$('ops-'+action).onclick=async()=>{try{await api(action,'POST',{});await load();}catch(e){$('ops-status').textContent=e.message;}};
  window.addEventListener('hashchange',()=>select(location.hash.slice(1)));
  load().then(()=>select(location.hash.slice(1)));setInterval(()=>{if(!document.hidden)load();},5000);
})();
