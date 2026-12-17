export const SOCIAL_ACCOUNT_GROUP = '社保公积金等';

// “仅薪资”快捷筛选的分类白名单：均为收入类薪资科目。
export const SALARY_CATEGORIES = ['企业年金', '养老保险', '医疗保险', '公积金', '工资', '奖金'];

// salaryOnly 只接受明确的开启值，避免把任意 query 字符串当成开启。
export const isSalaryOnly = value => value === '1' || value === true || value === 'true';

export function analyticsScope(accounts, preferences = {}) {
  const options=accounts.filter(a=>a.group===SOCIAL_ACCOUNT_GROUP);
  const selected=preferences.accountIds==null?options.map(a=>a.id):options.filter(a=>preferences.accountIds.includes(a.id)).map(a=>a.id);
  return {enabled:preferences.enabled===true,selectedAccountIds:selected,excludedAccountIds:preferences.enabled===true?selected:[],options:options.map(a=>({id:a.id,name:a.name}))};
}

// Transfers are not income/expense; their fee belongs to the paying account.
export const scopedBills = (entries, excluded) => entries.filter(e=>!excluded.has(e.accountId));
