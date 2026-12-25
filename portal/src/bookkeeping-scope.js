export const SOCIAL_ACCOUNT_GROUP = '社保公积金等';
export const RECHARGE_ACCOUNT_GROUP = '充值账户';

// “仅薪资”快捷筛选的分类白名单：均为收入类薪资科目。
export const SALARY_CATEGORIES = ['企业年金', '养老保险', '医疗保险', '公积金', '工资', '奖金'];

// salaryOnly 只接受明确的开启值，避免把任意 query 字符串当成开启。
export const isSalaryOnly = value => value === '1' || value === true || value === 'true';

const EXCLUSION_GROUPS = [
  { key: 'social', group: SOCIAL_ACCOUNT_GROUP, label: '排除社保公积金等账户', summary: '选择排除账户', enabledKey: 'enabled', idsKey: 'accountIds', masterId: 'exclude-social-accounts' },
  { key: 'recharge', group: RECHARGE_ACCOUNT_GROUP, label: '排除充值账户', summary: '选择排除充值账户', enabledKey: 'rechargeEnabled', idsKey: 'rechargeAccountIds', masterId: 'exclude-recharge-accounts' }
];

function exclusionSection(accounts, preferences, { key, group, label, summary, enabledKey, idsKey, masterId }) {
  const options = accounts.filter(a => a.group === group);
  const ids = preferences[idsKey];
  const selectedAccountIds = ids == null
    ? options.map(a => a.id)
    : options.filter(a => Array.isArray(ids) && ids.includes(a.id)).map(a => a.id);
  return {
    key, group, label, summary, enabledKey, idsKey, masterId,
    enabled: preferences[enabledKey] === true,
    selectedAccountIds,
    options: options.map(a => ({ id: a.id, name: a.name }))
  };
}

export function analyticsScope(accounts, preferences = {}) {
  const sections = EXCLUSION_GROUPS.map(def => exclusionSection(accounts, preferences, def));
  const [social] = sections;
  const excludedAccountIds = sections.flatMap(section => section.enabled ? section.selectedAccountIds : []);
  const excludedGroups = sections.filter(section => section.enabled && section.selectedAccountIds.length).map(section => section.group);
  return {
    enabled: sections.some(section => section.enabled),
    selectedAccountIds: social.selectedAccountIds,
    excludedAccountIds,
    excludedGroups,
    options: social.options,
    sections
  };
}

// Transfers are not income/expense; their fee belongs to the paying account.
export const scopedBills = (entries, excluded) => entries.filter(e=>!excluded.has(e.accountId));
