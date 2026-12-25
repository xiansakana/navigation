import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { analyticsScope, SOCIAL_ACCOUNT_GROUP, RECHARGE_ACCOUNT_GROUP } from './bookkeeping-scope.js';

test('unified scope is off by default and individual selections survive tab changes and rehydration',async()=>{
  const dom=new JSDOM(fs.readFileSync(new URL('../public/bookkeeping/index.html',import.meta.url),'utf8'),{runScripts:'outside-only'}),w=dom.window,$=id=>w.document.getElementById(id);
  const accounts=[{id:'p',name:'公积金',group:SOCIAL_ACCOUNT_GROUP},{id:'m',name:'医保',group:SOCIAL_ACCOUNT_GROUP},{id:'r1',name:'京东内购',group:RECHARGE_ACCOUNT_GROUP},{id:'r2',name:'健康直付卡',group:RECHARGE_ACCOUNT_GROUP},{id:'c',name:'现金',group:'资金账户'}],writes=[];
  let preferences={},controller;
  const settle=async()=>{const deadline=performance.now()+2000;while($('analysis-scope').getAttribute('aria-busy')==='true'){if(performance.now()>deadline)throw new Error('Scope save timed out');await new Promise(r=>setTimeout(r,5));}};
  const change=input=>input.dispatchEvent(new w.Event('change',{bubbles:true}));
  try {
    w.eval(fs.readFileSync(new URL('../public/bookkeeping/scope.js',import.meta.url),'utf8'));
    controller=w.createBookkeepingScope({$,esc:String,can:()=>true,write:async(route,value,method)=>{assert.equal(route,'/analysis-scope');assert.equal(method,'PUT');writes.push(value);preferences=value;},load:async()=>controller.render(analyticsScope(accounts,preferences)),capturePosition:()=>null});
    controller.render(analyticsScope(accounts));controller.setTab('stats');
    assert.equal($('exclude-social-accounts').checked,false);assert.equal($('exclude-recharge-accounts').checked,false);
    assert.equal($('analysis-scope').classList.contains('hidden'),false);
    assert.equal($('analysis-scope').querySelectorAll('[data-scope-account]:disabled').length,4);
    $('exclude-social-accounts').checked=true;change($('exclude-social-accounts'));await settle();
    assert.equal(writes[0].accountIds,null);assert.equal(writes[0].rechargeEnabled,false);assert.equal(writes[0].rechargeAccountIds,null);
    $('analysis-scope').querySelector('details[data-scope-group="social"]').open=true;
    const p=$('analysis-scope').querySelector('[data-scope-account="p"]');p.checked=false;change(p);await settle();
    assert.deepEqual([...writes.at(-1).accountIds],['m']);assert.equal($('analysis-scope').querySelector('details[data-scope-group="social"]').open,true);
    controller.setTab('accounts');controller.render(analyticsScope(accounts,preferences));
    assert.equal($('analysis-scope').querySelector('[data-scope-account="p"]').checked,false);
    assert.equal($('analysis-scope').querySelector('[data-scope-account="m"]').checked,true);
    $('exclude-recharge-accounts').checked=true;$('analysis-scope').querySelector('details[data-scope-group="recharge"]').open=true;change($('exclude-recharge-accounts'));await settle();
    assert.deepEqual(writes.at(-1).rechargeAccountIds,null);assert.deepEqual([...writes.at(-1).accountIds],['m']);
    assert.equal($('analysis-scope').querySelector('details[data-scope-group="recharge"]').open,true);
    const r1=$('analysis-scope').querySelector('[data-scope-account="r1"]');r1.checked=false;change(r1);await settle();
    assert.deepEqual([...writes.at(-1).rechargeAccountIds],['r2']);
    assert.match($('analysis-scope').querySelector('p.bk-muted').textContent,/已排除 2 个账户（社保公积金等、充值账户）/);
    controller.setTab('entries');assert.equal($('analysis-scope').classList.contains('hidden'),true);
    controller.setTab('accounts');$('exclude-social-accounts').checked=false;change($('exclude-social-accounts'));await settle();
    assert.equal(preferences.enabled,false);assert.deepEqual([...preferences.accountIds],['m']);
    assert.equal(preferences.rechargeEnabled,true);assert.deepEqual([...preferences.rechargeAccountIds],['r2']);
  } finally {w.close();}
});
