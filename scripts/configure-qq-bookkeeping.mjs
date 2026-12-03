// Run on ECS after deploying: node scripts/configure-qq-bookkeeping.mjs
// Updates private runtime configuration only; never prints tokens or QQ destinations.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { qqBotConfigPath, readQqBotConfig, saveConfig } from '../qq-bot/src/config.js';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const botPath=qqBotConfigPath(),originalBot=readQqBotConfig(botPath),bot=JSON.parse(originalBot);
const portal=JSON.parse(fs.readFileSync(path.join(root,'portal/config.json'),'utf8'));
if(!bot.napcat?.accessToken || !bot.server?.notifyToken)throw new Error('NapCat 和通知服务需要现有的非空 Token。');
const dir=process.env.NAPCAT_CONFIG_DIR || '/opt/napcat/config';
const configs=fs.readdirSync(dir).filter(f=>/^onebot11_\d+\.json$/.test(f));
if(configs.length!==1)throw new Error('无法唯一确定 NapCat 账号配置，请人工检查。');
const napPath=path.join(dir,configs[0]),nap=JSON.parse(fs.readFileSync(napPath,'utf8'));
nap.network ||= {};nap.network.websocketServers ||= [];
let ws=nap.network.websocketServers.find(s=>s.name==='bookkeeping-receiver');
if(!ws && nap.network.websocketServers.some(s=>s.enable && Number(s.port)===3001))throw new Error('3001 已有其他 WebSocket 服务，请人工核对，未覆盖。');
if(!ws){ws={name:'bookkeeping-receiver'};nap.network.websocketServers.push(ws);}
Object.assign(ws,{enable:true,host:'0.0.0.0',port:3001,messagePostFormat:'array',reportSelfMessage:false,token:bot.napcat.accessToken,enableForcePushEvent:true,heartbeatInterval:30000,debug:false});
bot.bookkeeping={...bot.bookkeeping,enabled:true,wsUrl:'ws://127.0.0.1:3001',portalUrl:'http://127.0.0.1:'+(portal.server?.port || 8080)};
function chmodPrivate(filePath) {
  const fd=fs.openSync(filePath,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
  try { if(!fs.fstatSync(fd).isFile())throw new Error('配置备份必须是普通文件');fs.fchmodSync(fd,0o600); }
  finally { fs.closeSync(fd); }
}
function save(file,data,backup=file+'.before-qq-bookkeeping') {
  fs.mkdirSync(path.dirname(backup),{recursive:true});
  try { fs.copyFileSync(file,backup,fs.constants.COPYFILE_EXCL); }
  catch(error) { if(error.code!=='EEXIST')throw error; }
  chmodPrivate(backup);
  const temp=file+'.qq-tmp-'+randomUUID();
  let fd;
  try {
    fd=fs.openSync(temp,'wx',0o600);
    fs.writeFileSync(fd,JSON.stringify(data,null,2)+'\n');
    fs.closeSync(fd);fd=undefined;
    fs.renameSync(temp,file);
  } finally {
    if(fd!==undefined)fs.closeSync(fd);
    try { fs.unlinkSync(temp); } catch(error) { if(error.code!=='ENOENT')throw error; }
  }
  chmodPrivate(file);
}
save(napPath,nap);
const botBackup=path.join(root,'qq-bot/data/bookkeeping/config.before-qq-bookkeeping.json');
fs.mkdirSync(path.dirname(botBackup),{recursive:true});
try { fs.writeFileSync(botBackup,originalBot,{mode:0o600,flag:'wx'}); }
catch(error) { if(error.code!=='EEXIST')throw error; }
chmodPrivate(botBackup);
saveConfig(bot,botPath);
console.log('QQ记账接收配置已启用（本机3001，array事件）；已保留原配置备份。请重启NapCat和qq-bot。');
