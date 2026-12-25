(function () {
  'use strict';
  window.createBookkeepingScope=function({$,esc,can,write,load,capturePosition}) {
    let host=$('analysis-scope');
    if(!host){host=document.createElement('section');host.id='analysis-scope';host.className='bk-analysis-scope hidden';$('filters').before(host);}
    let tab='entries',scope={sections:[],enabled:false,selectedAccountIds:[],excludedAccountIds:[],excludedGroups:[]},draft=null,revision=0,pending=Promise.resolve(),error='';
    function visibility(){host.classList.toggle('hidden',!can('accounts:view')||!['stats','accounts'].includes(tab)||!scope.sections.some(s=>s.options.length));}
    function render(value=scope) {
      scope=value||scope;
      const openStates=new Map([...host.querySelectorAll('details[data-scope-group]')].map(node=>[node.dataset.scopeGroup,node.open]));
      const active=host.contains(document.activeElement)?document.activeElement:null;
      const focused=active?(active.id&&active.id.startsWith('exclude-')&&active.id.endsWith('-accounts')?'master:'+active.id:active.getAttribute('data-scope-account')?active.getAttribute('data-scope-group')+':'+active.getAttribute('data-scope-account'):null):null;
      const sections=scope.sections||[];
      const excluded=scope.excludedAccountIds?.length||0;
      const groups=scope.excludedGroups||[];
      host.innerHTML=sections.map(section=>{
        const enabled=draft?.sections?.[section.key]?.enabled??section.enabled;
        const selected=new Set(draft?.sections?.[section.key]?.accountIds??section.selectedAccountIds);
        const open=openStates.has(section.key)?openStates.get(section.key):false;
        return '<div class="bk-scope-section"><label class="bk-check"><input type="checkbox" id="'+esc(section.masterId)+'" '+(enabled?'checked':'')+'>'+esc(section.label)+'</label>'+
          '<details data-scope-group="'+esc(section.key)+'"'+(open?' open':'')+'><summary>'+esc(section.summary)+'</summary><div class="bk-scope-options">'+
          section.options.map(a=>'<label class="bk-check"><input type="checkbox" data-scope-group="'+esc(section.key)+'" data-scope-account="'+esc(a.id)+'" '+(selected.has(a.id)?'checked':'')+' '+(!enabled?'disabled':'')+'>'+esc(a.name)+'</label>').join('')+
          '</div></details></div>';
      }).join('')+
        '<p class="bk-muted">'+(excluded?'已排除 '+excluded+' 个账户'+(groups.length?'（'+esc(groups.join('、'))+'）':'')+'；统一用于统计和资产看板、走势。':'当前不排除，包含全部账户。')+' 明细原始记录不变，统计穿透时沿用此筛选。</p><p class="bk-error" role="alert">'+esc(error)+'</p>';
      if(focused){
        if(focused.startsWith('master:'))$(focused.slice(7))?.focus({preventScroll:true});
        else{
          const [group,id]=focused.split(':');
          host.querySelector('[data-scope-group="'+group+'"][data-scope-account="'+id+'"]')?.focus({preventScroll:true});
        }
      }
      visibility();
    }
    host.addEventListener('change',()=>{
      const value={},draftSections={};
      for(const section of scope.sections||[]){
        const enabled=$(section.masterId)?.checked??false;
        const ids=[...host.querySelectorAll('[data-scope-group="'+section.key+'"][data-scope-account]:checked')].map(e=>e.dataset.scopeAccount);
        const all=section.options.length>0&&ids.length===section.options.length;
        value[section.enabledKey]=enabled;
        value[section.idsKey]=all?null:ids;
        draftSections[section.key]={enabled,accountIds:ids};
        host.querySelectorAll('[data-scope-group="'+section.key+'"][data-scope-account]').forEach(input=>input.disabled=!enabled);
      }
      draft={sections:draftSections};error='';
      const ticket=++revision,restore=capturePosition();host.setAttribute('aria-busy','true');
      pending=pending.catch(()=>{}).then(()=>write('/analysis-scope',value,'PUT'));
      pending.then(async()=>{
        if(ticket!==revision)return;draft=null;await load();restore?.();host.setAttribute('aria-busy','false');
      }).catch(async e=>{
        if(ticket!==revision)return;draft=null;error=e.message;await load();render();host.setAttribute('aria-busy','false');
      });
    });
    return {render,setTab(name){tab=name;visibility();}};
  };
})();
