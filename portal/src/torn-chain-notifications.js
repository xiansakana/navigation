import { normalizeQqMentions } from '../../shared/integrations/qq-mentions.js';
import { selectedBonusDefenders } from './torn-chain-bonuses.js';

export const DEFAULT_CHAIN_NOTIFY = { qq: { enabled: false }, slack: { enabled: false }, targets: [] };

export function chainNotifySettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('无效通知配置');
  if (!Array.isArray(input.targets) || input.targets.length > 20) throw new Error('QQ 目标最多 20 个');
  for (const channel of ['qq', 'slack']) if (typeof input[channel]?.enabled !== 'boolean') throw new Error('请设置通知渠道开关');
  const targets = input.targets.map((target, index) => {
    if (!target || !['private', 'group'].includes(target.type)) throw new Error('通知类型无效');
    const row = { id: String(index), type: target.type, userId: String(target.userId || '').trim(), groupId: String(target.groupId || '').trim(), atUserId: String(target.atUserId || '').trim() };
    if (!/^\d{5,20}$/.test(row.type === 'private' ? row.userId : row.groupId)) throw new Error('请填写有效的 QQ 号或群号');
    row.atUserId = normalizeQqMentions(row.atUserId);
    if (row.type === 'private') { row.groupId = ''; row.atUserId = ''; } else row.userId = '';
    return row;
  });
  if (input.qq.enabled && !targets.length) throw new Error('启用 QQ 推送时请添加通知目标');
  return { qq: { enabled: input.qq.enabled }, slack: { enabled: input.slack.enabled }, targets };
}

// Reuse notification management's authenticated delivery API. Destinations are
// saved per Portal user, never imported from another user's global settings.
export function createChainNotifier({ endpoint, token, fetchImpl = fetch, testMessage = '[Torn 监控] 帮派 respect 清零测试通知 · 配置正常' }) {
  return async (settings, row) => {
    if (row && row.leaderFilter && row.leaderFilter !== 'all' && !selectedBonusDefenders(row, row.bonusSelection, row.leaderFilter).length) return { skipped: true, reason: 'no-matching-defender' };
    const targets = [...(settings.qq.enabled ? settings.targets.map(target => ({ channel: 'qq', ...target })) : []), ...(settings.slack.enabled ? [{ channel: 'slack' }] : [])];
    if (!targets.length) return { skipped: true };
    const url = new URL('/notify', endpoint);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol) || !token) throw new Error('通知管理连接或认证尚未配置');
    let message = row ? `[Torn Chain] ${row.name} · ${row.hits} hits 刚进入冷却\nReport：\nhttps://www.torn.com/war.php?step=chainreport&chainID=${Number(row.id)}` : '[Torn Chain] 测试通知 · 配置正常';
    if (row?.kind === 'destruction') message = `[Torn 帮派摧毁] ${row.name} [${row.id}] 已确认摧毁\nrespect：${row.previousRespect} → ${row.respect}\n最后存活：${new Date(row.lastAliveAt * 1000).toISOString()}\n发现摧毁：${new Date(row.detectedAt * 1000).toISOString()}\n帮派：\nhttps://www.torn.com/factions.php?step=profile&ID=${Number(row.id)}\n原 Leader [${row.leaderId}]：\nhttps://www.torn.com/profiles.php?XID=${Number(row.leaderId)}\n摧毁原因未知，未判定为 Bonus 导致。`;
    if (row?.kind === 'respect-zero') message = `[Torn 帮派 respect 清零] ${row.name} [${row.id}]\nrespect：${row.previousRespect ?? '此前值未知'} → 0\n清零发现：${new Date(row.detectedAt * 1000).toISOString()}\n${row.isDestroyed ? 'API 已确认摧毁' : 'API 尚未标记摧毁，无需等待整点状态更新'}\n帮派：\nhttps://www.torn.com/factions.php?step=profile&ID=${Number(row.id)}\n原 Leader [${row.leaderId}]：\nhttps://www.torn.com/profiles.php?XID=${Number(row.leaderId)}\n原因未知，未判定为 Bonus 导致。`;
    if (row?.kind === 'company-alert') message = row.message;
    if (row?.kind === 'shopping') message = Array.isArray(row.rows) && row.rows.length
      ? `[Torn 扫货] 巴扎卖家 [${row.seller}] 发现 ${row.rows.length} 件低价\n` + row.rows.map(item => `${item.name} [${item.itemId}]：$${item.price} × ${item.quantity}\n${item.link}`).join('\n')
      : `[Torn 扫货] ${row.name} [${row.itemId}]\n${row.source === 'market' ? '市场' : '巴扎'}：$${row.price} × ${row.quantity}\n${row.link}`;
    if (row?.kind === 'user-hospital') message = `[Torn 出院提醒] ${row.name} [${row.id}]\n预计出院（UTC）：${new Date(row.hospitalUntil * 1000).toISOString()}\n当前剩余 ${row.remainingSeconds} 秒（设置提前 ${row.leadMinutes} 分钟）\n${row.link}\n时间基于最近官方 API 状态，可能因医疗或再次入院变化。`;
    if (!row) message = testMessage;
    if (row && !['destruction', 'respect-zero', 'shopping', 'user-hospital', 'company-alert'].includes(row.kind)) for (const bonus of selectedBonusDefenders(row, row.bonusSelection, row.leaderFilter)) {
      message += `\nBonus #${bonus.hit} 被打玩家${bonus.defenderId ? ' [' + bonus.defenderId + ']' : ''}${typeof bonus.isLeader === 'boolean' ? bonus.isLeader ? '（Leader）' : '（非 Leader）' : ''}：` + (bonus.defenderId ? `\nhttps://www.torn.com/profiles.php?XID=${bonus.defenderId}` : '暂不可用，请查看 report');
    }
    let failed = 0;
    for (const target of targets) {
      try {
        const response = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ ...target, message }), signal: AbortSignal.timeout(10000), redirect: 'error' });
        const data = await response.json();
        if (!response.ok || data.ok !== true) failed++;
      } catch { failed++; }
    }
    if (failed) throw new Error(`${failed} 个通知目标投递失败，请检查通知管理渠道配置（不自动重试）`);
    return { sent: targets.length };
  };
}
