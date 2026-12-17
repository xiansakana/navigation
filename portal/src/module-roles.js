// Built-in per-module roles. Each role bundles every permission that belongs
// to one module so an administrator can grant a whole module to a signed-in
// user with a single checkbox in 用户管理.
//
// Data scope is configured separately in 模块与数据范围: personal modules
// already allow a signed-in member to read/write their own data by default,
// so these roles only need to carry the function permissions.
//
// Bump MODULE_ROLES_VERSION when the catalog changes (new module, new prefix,
// renamed role). On the next load every built-in role is refreshed with the
// canonical permission set once; administrator edits between bumps are kept.

export const MODULE_ROLES_VERSION = 1;

export const MODULE_ROLE_DEFINITIONS = Object.freeze([
  { id: 'role_module_stock', name: '股票管理', description: '持仓、量化分析、回测与账户管理等股票管理全部功能', prefixes: ['service:stock-manage:'] },
  { id: 'role_module_dip', name: '抄底监控', description: '抄底监控模块全部功能', prefixes: ['service:qqq-dip:'] },
  { id: 'role_module_knowledge', name: '知识库', description: '知识库上传、转写、笔记与设置全部功能', prefixes: ['knowledge:'] },
  { id: 'role_module_bookkeeping', name: '记账', description: '记账明细、资产、统计与导入导出全部功能', prefixes: ['bookkeeping:'] },
  { id: 'role_module_mingli', name: '命理', description: '命理排盘、案例与分类全部功能', prefixes: ['mingli:'] },
  { id: 'role_module_cloud_upload', name: '云盘上传', description: '云盘上传账号、目录与任务全部功能', prefixes: ['cloud-upload:'] },
  { id: 'role_module_codex', name: 'Codex CLI', description: 'Codex CLI 会话、Todo、任务与服务器配置全部功能', prefixes: ['codex-cli:'] },
  { id: 'role_module_qq_codex', name: 'QQ Codex', description: 'QQ Codex 群聊配置与执行全部功能', prefixes: ['qq-codex:'] },
  { id: 'role_module_blog', name: '博客', description: '博客浏览、发布、管理与评论全部功能', prefixes: ['blog:'] },
  { id: 'role_module_resources', name: '资源管理', description: '服务器负载与服务状态监控', prefixes: ['service:resources:'] },
  { id: 'role_module_notifications', name: '通知管理', description: '渠道与业务提醒配置全部功能', prefixes: ['service:notifications:'] },
  { id: 'role_module_torn_company', name: '公司经营提醒', description: '公司经营监听与提醒全部功能', prefixes: ['torn-company-alerts:', 'service:torn-company:'] },
  { id: 'role_module_torn_users', name: '用户监控', description: 'Torn 用户出院监控全部功能', prefixes: ['torn-users:'] },
  { id: 'role_module_torn_shopping', name: '扫货助手', description: 'Torn 扫货助手全部功能', prefixes: ['torn-shopping:'] },
  { id: 'role_module_torn_factions', name: '帮派筛选', description: 'Torn 帮派筛选全部功能', prefixes: ['torn-factions:'] },
  { id: 'role_module_torn_chain', name: '帮派摧毁监控', description: 'Torn 帮派清零/摧毁监控全部功能', prefixes: ['torn-chain:'] },
  { id: 'role_module_services', name: '共享服务入口', description: '笔记、NapCat、PicList、思源与 Torn 工具箱等共享服务的访问入口', prefixes: ['service:notes:', 'service:napcat:', 'service:piclist:', 'service:siyuan-publish:', 'service:siyuan-share:', 'service:torn-toolbox:', 'service:torn-undercut:'] }
]);

const isBuiltInId = id => MODULE_ROLE_DEFINITIONS.some(definition => definition.id === id);

export function isModuleRole(role) {
  return !!role && (role.moduleRole === true || isBuiltInId(role.id));
}

export function moduleRolePermissionIds(definition, permissions = []) {
  const ids = new Set();
  for (const permission of permissions || []) {
    const id = permission && permission.id;
    if (typeof id !== 'string') continue;
    if (definition.prefixes.some(prefix => id.startsWith(prefix))) ids.add(id);
  }
  return Array.from(ids);
}

// Seed once per catalog version. Returns true when the RBAC blob changed.
export function ensureModuleRoles(rbac) {
  if (!Array.isArray(rbac.roles)) rbac.roles = [];
  if (!Array.isArray(rbac.permissions)) rbac.permissions = [];
  const version = Number(rbac.moduleRolesVersion) || 0;
  let changed = false;

  for (const definition of MODULE_ROLE_DEFINITIONS) {
    const ids = moduleRolePermissionIds(definition, rbac.permissions);
    if (!ids.length) continue;
    let role = rbac.roles.find(candidate => candidate && candidate.id === definition.id);
    if (!role) {
      role = { id: definition.id, name: definition.name, description: definition.description, permissions: ids, moduleRole: true };
      rbac.roles.push(role);
      changed = true;
      continue;
    }
    // Always keep the built-in marker even when the version already matches.
    if (role.moduleRole !== true) {
      role.moduleRole = true;
      changed = true;
    }
    if (version < MODULE_ROLES_VERSION) {
      const merged = Array.from(new Set((role.permissions || []).concat(ids)));
      if (JSON.stringify(merged) !== JSON.stringify(role.permissions || [])) {
        role.permissions = merged;
        changed = true;
      }
      if (role.name !== definition.name || role.description !== definition.description) {
        role.name = definition.name;
        role.description = definition.description;
        changed = true;
      }
    }
  }

  if (version < MODULE_ROLES_VERSION) {
    rbac.moduleRolesVersion = MODULE_ROLES_VERSION;
    changed = true;
  }
  return changed;
}
