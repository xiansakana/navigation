import { getDatabase } from '../db/connection.js';
import { loadRbacBlob } from '../db/rbac-store.js';
import { hasPermission, resolveUserPermissions } from '../auth/permissions.js';
import { createCodexStoreRuntime } from './codex-store-runtime.js';
import { createTodoScheduler } from './codex-todos.js';
import { executeCodex, projectConfig } from './codex-runner.js';
import { isUsageQuery } from './codex-usage.js';
import { readCodexCatalog, resolveRuntime, validateRuntime } from './codex-control.js';
import { attachmentSegments, validateAttachments, mergeAttachments, prepareCodexMedia, sendCodexArtifact } from './codex-media.js';

const databaseBusy = error => /^SQLITE_BUSY(?:_|$)/.test(error?.code || '');
async function persistResult(store,job,result) {
  const deadline=Date.now()+30000;
  for(;;){
    try{return await store.finish(job,result);}
    catch(error){if(!databaseBusy(error)||Date.now()>=deadline)throw error;}
    await new Promise(resolve=>setTimeout(resolve,250));
  }
}

export function codexEvent(event) {
  if (event?.post_type === 'notice' && event.notice_type === 'group_upload' && /^\d{5,20}$/.test(String(event.group_id || '')) && /^\d{5,20}$/.test(String(event.user_id || '')) && event.file?.id && String(event.user_id) !== String(event.self_id)) {
    return {qqId:String(event.user_id),groupId:String(event.group_id),text:'',requiresArm:true,sentAt:typeof event.time==='number'?event.time*1000:0,attachments:attachmentSegments([{type:'file',data:{...event.file,file_id:event.file.id}}]),key:[event.self_id,'group-upload',event.group_id,event.user_id,String(event.file.id).slice(0,8192)].join(':')};
  }
  if (!event || event.post_type !== 'message' || !['private', 'group'].includes(event.message_type) || String(event.user_id) === String(event.self_id) || !Array.isArray(event.message)) return null;
  const group = event.message_type === 'group';
  if (group && !/^\d{5,20}$/.test(String(event.group_id || ''))) return null;
  if (event.message.some(s => !['text', 'reply', 'image', 'file', ...(group ? ['at'] : [])].includes(s.type))) return null;
  const text = event.message.filter(s => s.type === 'text').map(s => s.data?.text || '').join('').trim();
  const attachments = attachmentSegments(event.message);
  const match = /^(?:\/codex|codex)(?:\s+([\s\S]*))?$/i.exec(text);
  const mentioned=group&&event.message.some(s=>s.type==='at'&&String(s.data?.qq)===String(event.self_id));
  const arm=mentioned&&!text&&!attachments.length;
  if ((!arm&&!match&&(text||!attachments.length)) || !/^\d{5,20}$/.test(String(event.user_id)) || !/^-?\d{1,30}$/.test(String(event.message_id))) return null;
  if (group&&!mentioned&&(match||event.message.some(s=>s.type==='at')))return null;
  return { qqId: String(event.user_id), groupId: group ? String(event.group_id) : '', text: arm?'上传附件':(match?.[1] || '').trim(), requiresArm:group&&!mentioned,sentAt:typeof event.time==='number'?event.time*1000:0,attachments, key: group ? [event.self_id, 'group', event.group_id, event.user_id, event.message_id].join(':') : [event.self_id, event.user_id, event.message_id].join(':') };
}
export function authorizedCodexUser(config, qq, db) {
  const user = config.allowedUsers?.find(u => String(u.qqId) === String(qq));
  if (!user?.userId) return null;
  return authorizedBinding(user, loadRbacBlob(db));
}

function authorizedBinding(user, rbac) {
  const account = rbac?.users?.find(u => u.id === user.userId);
  if (rbac?.accessPolicy?.modules?.['qq-codex']?.enabled === false) return null;
  if (!account || account.enabled === false || account.username === 'guest' || !hasPermission(resolveUserPermissions(rbac, account), 'qq-codex:execute')) return null;
  return user;
}
const help = 'QQ Codex（私聊 / 授权群中@机器人）\ncodex 项目：列出可用项目\ncodex 模型 [模型ID/默认]：查看或切换模型\ncodex 强度 [强度值/默认]：查看或切换推理强度\n私聊可直接发附件。群聊请单独@机器人，再在2分钟内发下一条附件；或同条@机器人并附图/文件。每条附件后接收窗口关闭。再@机器人发送codex处理要求。\ncodex 上传附件 / codex 取消上传：开启或关闭附件接收窗口\ncodex 附件 / codex 清空附件：查看或清空待处理附件\ncodex navigation 你的任务：执行任务\ncodex 你的任务：使用默认项目\ncodex 状态：查看当前及最近结果\ncodex 额度：查询5小时、周剩余额度和北京时间重置时间\ncodex 结果：重新读取最近完整结果\ncodex 停止：停止自己的任务\ncodex 同步 [项目]：从Git同步代码和AGENTS.md\ncodex 新会话 [项目]：开始独立的新会话\n群号和结果发送方式可在通知管理的QQ Codex区域配置。群聊会话与私聊隔离。代码通过Git同步，自己的会话可在Navigation的Codex CLI工作台查看和续聊。任务结果返回Git提交；电脑 git pull --ff-only 即可取回代码。';

export function createCodexService({ getConfig, send, store: injectedStore, getPostgresDatabase, authorize, authorizeWeb, authorizeTodo, readRbac, readUsage, execute = executeCodex, readCatalog = readCodexCatalog, prepareMedia = prepareCodexMedia, sendArtifact = sendCodexArtifact, formatReply, executeJobs = true, deliverReplies = true, log = console }) {
  let store = injectedStore, timer, controller, busy = false, delivering = false, stopped = true;
  const receivers=new Map();
  const settings = () => getConfig().codex || {};
  const runtime = injectedStore ? null : createCodexStoreRuntime({ getPostgresDatabase, formatReply });
  const storage = async () => store ||= await runtime.get();
  const fire = result => { if (result && typeof result.catch === 'function') result.catch(error => log.warn?.('[codex] 进度或会话状态暂未保存', error.code || error.name)); };
  const loadIdentity = readRbac || (() => loadRbacBlob(getDatabase()));
  const identity = async snapshot => snapshot !== undefined ? snapshot : loadIdentity();
  const userFor = async (qq, snapshot) => {
    if (authorize) return authorize(qq);
    const bound = settings().allowedUsers?.find(user => String(user.qqId) === String(qq));
    return bound?.userId ? authorizedBinding(bound, await identity(snapshot)) : null;
  };
  let todoScheduler;
  async function todoAllowed(todo, snapshot) {
    const user=await userFor(todo.qq_id, snapshot);
    if(!user||user.userId!==todo.user_id||!user.projects?.includes(todo.project))return false;
    const s=await storage();
    if(todo.conversation_id){const c=await s.conversations.get(todo.user_id,todo.conversation_id);if(!c||c.archived||c.project!==todo.project||c.group_id&&!(await s.settings(todo.user_id)).groups.includes(c.group_id))return false;}
    if(authorizeTodo)return authorizeTodo(todo);
    const rbac=await identity(snapshot),account=rbac?.users?.find(u=>u.id===todo.user_id);
    if (rbac?.accessPolicy?.modules?.['codex-cli']?.enabled === false) return false;
    return account&&account.enabled!==false&&['codex-cli:view','codex-cli:todos:view','codex-cli:todos:run','codex-cli:sessions:view','codex-cli:sessions:create','codex-cli:messages:send'].every(p=>hasPermission(resolveUserPermissions(rbac,account),p));
  }
  async function jobUser(job, snapshot) {
    const user=await userFor(job.qq_id, snapshot);
    if(job.origin!=='web')return getConfig().channels?.qq?.enabled ? user : null;
    const s=await storage();
    if(job.todo_id){const todo=await s.todos.get(job.user_id,job.todo_id);if(!todo||todo.state==='paused'||!await todoAllowed(todo, snapshot))return null;}
    const conversation=await s.conversations.get(job.user_id,job.conversation_id);
    const rbac=authorizeWeb ? null : await identity(snapshot),account=rbac?.users?.find(u=>u.id===job.user_id);
    if (rbac?.accessPolicy?.modules?.['codex-cli']?.enabled === false) return null;
    const permissions=account ? resolveUserPermissions(rbac,account) : [];
    const webAllowed=authorizeWeb ? await authorizeWeb(job) : account&&account.enabled!==false&&['codex-cli:view','codex-cli:sessions:view','codex-cli:messages:send'].every(p=>hasPermission(permissions,p));
    if(!conversation || conversation.archived || conversation.group_id&&!(await s.settings(job.user_id)).groups.includes(conversation.group_id)
      || !webAllowed)return null;
    return user;
  }
  async function receiveEvent(raw) {
    const event = codexEvent(raw), config = settings();
    if (!event || !config.enabled || !getConfig().channels?.qq?.enabled) return false;
    const user = await userFor(event.qqId);
    if (!user) return true;
    const s = await storage(), group = event.groupId;
    if (group && !(await s.settings(user.userId)).groups.includes(group)) return true;
    const outcome = await s.transaction(async () => {
      if(event.requiresArm&&!await s.attachmentReception(user.userId,group,event.sentAt))return false;
      if (!await s.event(event.key)) return true;
      if(group&&event.attachments.length)await s.clearAttachmentReception(user.userId,group);
      const reply = message => s.reply(user.userId, event.qqId, message, group);
      try {
        const text = event.text, names = (user.projects || []).filter(name => config.projects?.[name]);
        if (event.attachments.length) validateAttachments(event.attachments);
        if (!text && event.attachments.length) {
          const files = await s.stageAttachments(user.userId,group,event.attachments);
          await reply(`已登记附件（共${files.length}个，30分钟内有效）。请发送 codex 你的处理要求${group ? '（需@机器人）' : ''}；可用 codex 附件 查看或 codex 清空附件 取消。`);
        }
        else if(text==='上传附件'){
          if(group){await s.armAttachments(user.userId,group);await reply('已开启本群附件接收：请在2分钟内发送下一条图片或文件。收到首条附件后自动关闭；后续附件请重新@机器人。');}
          else await reply('私聊可直接发送图片或文件，再发送 codex 处理要求。');
        }
        else if(text==='取消上传'){await s.clearAttachmentReception(user.userId,group);await reply('已关闭当前会话的附件接收窗口。');}
        else if (!text || ['帮助', 'help'].includes(text)) await reply(help);
        else if (text === '附件') await reply('待处理附件：\n' + ((await s.attachments(user.userId,group)).map(f=>f.name).join('\n') || '无'));
        else if (text === '清空附件') { await s.clearAttachments(user.userId,group); await reply('已清空当前会话的待处理附件。'); }
        else if (/^(模型(?:列表)?|强度)(?:\s+\S+)?$/.test(text)) {
          if(event.attachments.length)throw new Error('模型设置指令请单独发送，附件可先单独上传。');
          return {control:text};
        }
        else if (text === '项目') await reply('可用项目：' + names.join('、') + '\n默认项目：' + (config.defaultProject || names[0] || '未配置'));
        else if (text === '状态') {
          const rows = await s.active(user.userId, group);
          await reply(rows.length ? rows.map(r => `${r.id.slice(0, 8)} · ${r.project} · ${{ queued: '排队', running: '执行中', succeeded: '已完成', failed: '失败', cancelled: '已停止' }[r.state]}${r.commit_sha ? ' · ' + r.commit_sha.slice(0, 12) : ''}`).join('\n') : '暂无任务');
        } else if (text === '结果') {
          const result = await s.latestResult(user.userId, group) || '暂无任务结果';
          const preferences = await s.settings(user.userId);
          if (group && preferences.groupReply !== 'group') { await s.reply(user.userId, event.qqId, result); await reply('本群会话的最近结果已安排私聊发送。'); }
          else await s.reply(user.userId, event.qqId, result, group, true);
          for (const artifact of await s.latestArtifacts(user.userId,group)) await s.replyArtifact(user.userId,event.qqId,artifact,group && preferences.groupReply === 'group' ? group : '',group);
        }
        else if (text === '停止') await reply(await s.cancel(user.userId, group) ? '已请求停止；正在执行的子进程将终止，已有代码修改保留。' : '没有正在执行或排队的任务');
        else {
          let project = config.defaultProject || names[0], prompt = text;
          const tokens = text.split(/\s+/), first = tokens.shift();
          if (['新会话', '同步'].includes(first)) {
            project = tokens[0] || project;
            if (!names.includes(project)) throw new Error('项目不存在或未授权');
            if (first === '新会话') {
              if ((await s.active(user.userId, group)).some(j => ['queued', 'running'].includes(j.state))) throw new Error('请先等待或停止当前任务');
              await s.reset(user.userId, project, group); await reply('已开始新会话：' + project); return true;
            }
            prompt = '__sync__';
          } else if (config.projects?.[first]) { project = first; prompt = text.slice(first.length).trim(); }
          if (!names.includes(project)) throw new Error('项目不存在或未授权');
          projectConfig(config, project);
          if (!prompt || prompt.length > 20000) throw new Error('请输入1—20000字的任务');
          if (!event.attachments.length && isUsageQuery(prompt)) prompt = '__usage__';
          const attachments = ['__usage__','__sync__'].includes(prompt) ? [] : mergeAttachments(await s.attachments(user.userId,group),event.attachments);
          const id = await s.enqueue(user.userId, event.qqId, event.key, project, prompt, group, attachments);
          if (attachments.length) await s.clearAttachments(user.userId,group);
          await reply('已接收 Codex ' + id.slice(0, 8) + ' · ' + project + '\n任务在后台执行，可发送 codex 状态 或 codex 停止。');
        }
      } catch (e) { await reply(e.message); }
      return true;
    });
    if(outcome?.control){
      try{
        const catalog=await readCatalog(config),[command,value]=outcome.control.split(/\s+/);
        const fresh=await userFor(event.qqId);
        if(!settings().enabled||!getConfig().channels?.qq?.enabled||!fresh||fresh.userId!==user.userId||group&&!(await s.settings(user.userId)).groups.includes(group))return true;
        const previous=await s.runtime(user.userId,group);
        let next=previous;
        if(value){
          const chosen=['默认','default','自动'].includes(value)?'':value;
          next=validateRuntime(command==='强度'?{...previous,effort:chosen}:{model:chosen,effort:''},catalog,{partial:true,defaultModel:config.model || catalog.defaults.model});
          // Validate the inherited server/QQ defaults too, before persisting an unusable combination.
          resolveRuntime(config,next,catalog);await s.saveRuntime(user.userId,group,next);
        }
        const effective=resolveRuntime(config,next,catalog),selected=catalog.models.find(m=>m.id===effective.model);
        const message=[`${value?'已保存，后续任务生效。':'当前设置：'}\n模型：${effective.model}${next.model?'':'（继承服务器默认）'}\n推理强度：${effective.effort || '模型默认'}`,
          command==='强度'?'可选强度：'+selected.efforts.join('、'):'可用模型：\n'+catalog.models.map(m=>m.id).join('\n'),
          '切换：codex 模型 模型ID / codex 强度 强度值；发送 默认 可恢复继承。\n设置只影响你在当前私聊或群聊的后续任务，不改变执行中或已排队任务的会话设置。'].join('\n');
        await s.reply(user.userId,event.qqId,message,group);
      }catch(error){await s.reply(user.userId,event.qqId,error.message,group);}
      return true;
    }
    return outcome;
  }
  function receive(raw){
    const event=codexEvent(raw);if(!event)return Promise.resolve(false);
    const key=event.qqId+':'+event.groupId;
    const pending=(receivers.get(key)||Promise.resolve()).catch(()=>{}).then(()=>receiveEvent(raw));
    receivers.set(key,pending);
    return pending.finally(()=>{if(receivers.get(key)===pending)receivers.delete(key);});
  }
  async function deliver() {
    if (delivering || !settings().enabled || !getConfig().channels?.qq?.enabled) return;
    delivering = true;
    try {
      const s = await storage(), row = await s.pendingReply();
      if (!row) return;
      const user = await userFor(row.qq_id);
      if (!user || user.userId !== row.user_id || (row.group_id || row.source_group_id) && !(await s.settings(row.user_id)).groups.includes(row.group_id || row.source_group_id)) { await s.delivered(row.id); return; }
      const toGroup = row.group_id && !(row.full_result && (await s.settings(row.user_id)).groupReply !== 'group');
      try {
        const target = toGroup ? { type: 'group', groupId: row.group_id, atUserId: row.qq_id } : { type: 'private', userId: row.qq_id };
        if (row.artifact_json) await sendArtifact(getConfig(),target,JSON.parse(row.artifact_json),{userId:row.user_id,groupId:row.source_group_id});
        else await send(getConfig(),target,row.message);
        await s.delivered(row.id);
      }
      catch { await s.retryReply(row.id); log.error('[codex] QQ回执暂未送达，已保留重试'); }
    } finally { delivering = false; }
  }
  async function tick() {
    if (!executeJobs || busy || stopped || !settings().enabled) return;
    busy = true;
    let job, session = '', heartbeat, heartbeatFailure='', busySince=0, checking=false;
    try {
      let snapshot = readRbac ? await loadIdentity() : undefined;
      const s = await storage(); job = await s.claim({includeQQ:!!getConfig().channels?.qq?.enabled});
      if(!job){
        todoScheduler ||= createTodoScheduler({store:s,getConfig:settings,authorize:todoAllowed,readUsage,readCatalog,includeQQ:()=>!!getConfig().channels?.qq?.enabled});
        await todoScheduler.tick();
        snapshot = readRbac ? await loadIdentity() : undefined;
        job=await s.claim({includeQQ:!!getConfig().channels?.qq?.enabled});
      }
      if (!job) return;
      const user = await jobUser(job, snapshot);
      if (!user || user.userId !== job.user_id || !user.projects?.includes(job.project) || job.group_id && !(await s.settings(job.user_id)).groups.includes(job.group_id)) throw Object.assign(new Error('账号或项目授权已撤销'),{code:'CODEX_AUTH_REVOKED'});
      controller = new AbortController();
      const currentController = controller;
      heartbeat = setInterval(async () => {
        if(checking || currentController.signal.aborted || controller !== currentController)return;
        checking = true;
        try {
          const u = await jobUser(job, readRbac ? await loadIdentity() : undefined);
          if(controller !== currentController || currentController.signal.aborted)return;
          if(await s.cancelled(job.id)){log.info?.('[codex] '+job.id+' 主动停止');currentController.abort();return;}
          if(!settings().enabled||!u||u.userId!==job.user_id||!u.projects?.includes(job.project)||job.group_id&&!(await s.settings(job.user_id)).groups.includes(job.group_id)){
            heartbeatFailure='执行授权已撤销或服务已停用';currentController.abort();return;
          }
          if(!await s.touch(job.id)){heartbeatFailure='任务已失去执行权';currentController.abort();return;}
          busySince=0;
        } catch(error) {
          if(controller !== currentController || currentController.signal.aborted)return;
          if(databaseBusy(error)){
            if(!busySince){busySince=Date.now();log.warn?.('[codex] '+job.id+' 心跳数据库繁忙，继续重试');}
            if(Date.now()-busySince<30000)return;
            heartbeatFailure='数据库持续繁忙，任务已中断，已有修改保留';
          }else heartbeatFailure='任务状态检查失败，已有修改保留';
          currentController.abort();
        } finally { checking = false; }
      }, 1000);
      const media = job.origin==='web' || ['__usage__','__sync__'].includes(job.prompt) ? undefined : await prepareMedia(settings(),job,getConfig().napcat,{signal:controller.signal});
      const conversation = job.origin==='web' ? await s.conversations.get(job.user_id,job.conversation_id) : null;
      const sessionId = job.origin==='web' ? conversation?.session_id : await s.session(job.user_id, job.project, job.group_id || '');
      const result = await execute(settings(), job, sessionId, { signal: controller.signal, media, onProgress: event => fire(s.conversations.progress(job,event)), onRuntime: value => fire(s.recordRuntime(job,value)), onSession: value => { session = value; fire(s.captureSession(job, value)); } });
      clearInterval(heartbeat);
      await persistResult(s,job,{ state: 'succeeded', ...result });
    } catch (e) {
      clearInterval(heartbeat);
      if (job) {
        if(heartbeatFailure)log.error('[codex] '+job.id+' '+heartbeatFailure);
        try{await persistResult(await storage(),job,{state:controller?.signal.aborted&&!heartbeatFailure?'cancelled':'failed',result:heartbeatFailure||e.message,sessionId:e.sessionId||session,failureKind:e.code==='CODEX_QUOTA_EXHAUSTED'&&e.quotaCanResume?'quota':e.code==='CODEX_AUTH_REVOKED'||heartbeatFailure.startsWith('执行授权')?'authorization':''});}
        catch{log.error('[codex] '+job.id+' 结果写入失败，任务不会自动重跑');}
      }else log.error('[codex] 队列读取失败'+(databaseBusy(e)?'：SQLITE_BUSY':''));
    } finally { clearInterval(heartbeat); controller = null; busy = false; }
  }
  function start() {
    if (!stopped) return;
    stopped = false;
    timer = setInterval(() => { void tick(); if (deliverReplies) void deliver().catch(() => {}); }, 1000); timer.unref();
  }
  function stop() { stopped = true; clearInterval(timer); controller?.abort(); }
  return { receive, start, stop, tick, deliver, status: () => ({ enabled: !!settings().enabled, running: busy }) };
}
