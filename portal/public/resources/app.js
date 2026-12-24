import { createSampling } from './sampling.js?v=1';

(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const pct = (value) => value == null ? '—' : `${Number(value).toFixed(1)}%`;
  const count = (value) => value == null ? '—' : Number(value).toLocaleString('zh-CN');
  function bytes(value) {
    if (value == null) return '—';
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']; let n = Math.max(0, value), i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return `${n.toFixed(i ? 1 : 0)} ${units[i]}`;
  }
  const rate = (value) => value == null ? '等待采样' : `${bytes(value)}/s`;
  function duration(seconds) {
    if (seconds == null) return '—';
    const s = Math.max(0, seconds);
    return s >= 86400 ? `${Math.floor(s / 86400)} 天 ${Math.floor(s % 86400 / 3600)} 小时` : s >= 3600 ? `${Math.floor(s / 3600)} 小时 ${Math.floor(s % 3600 / 60)} 分` : `${Math.floor(s / 60)} 分`;
  }
  const meter = (value) => `<div class="resource-meter ${value >= 95 ? 'danger' : value >= 85 ? 'warn' : ''}"><i style="width:${Math.min(100, Math.max(0, Number(value) || 0))}%"></i></div>`;
  const empty = (cols, message) => `<tr><td colspan="${cols}" class="resource-empty">${esc(message)}</td></tr>`;
  let snapshot = null, paused = false, view;

  function chart(id, points, fields, fixedMax) {
    const usable = points.filter((p) => fields.some((f) => p[f] != null));
    if (!usable.length) { $(id).innerHTML = '<p class="resource-empty">等待下一次采样</p>'; return; }
    const max = fixedMax || Math.max(1, ...usable.flatMap((p) => fields.map((f) => p[f] || 0))) * 1.15;
    const start = points[0].at, end = points.at(-1).at;
    const x = (p) => 45 + (end === start ? 0 : (p.at - start) / (end - start) * 545);
    const y = (v) => 155 - Math.min(max, Math.max(0, v)) / max * 140;
    let svg = '<svg viewBox="0 0 610 190" role="img" aria-label="最近采样趋势">';
    for (const fraction of [0, .5, 1]) {
      const value = max * fraction, height = y(value);
      svg += `<line class="grid" x1="45" x2="590" y1="${height}" y2="${height}"/><text x="0" y="${height + 4}">${esc(fixedMax ? Math.round(value) + '%' : bytes(value))}</text>`;
    }
    fields.forEach((field, i) => {
      // Separate missing samples into segments instead of drawing invented zeroes.
      let segment = [];
      const flush = () => {
        if (segment.length === 1) svg += `<circle cx="${x(segment[0])}" cy="${y(segment[0][field])}" r="3" fill="${i ? '#a78bfa' : 'var(--accent)'}"/>`;
        if (segment.length > 1) svg += `<polyline class="${i ? 'mem' : 'cpu'}" points="${segment.map((p) => `${x(p)},${y(p[field])}`).join(' ')}"/>`;
        segment = [];
      };
      points.forEach((p) => { if (p[field] == null) flush(); else segment.push(p); }); flush();
    });
    const time = (at) => new Date(at).toLocaleTimeString('zh-CN', { hour12: false });
    svg += `<g class="chart-cursor" style="display:none"><line x1="0" x2="0" y1="15" y2="155"></line><circle r="4"></circle><circle r="4"></circle></g>`;
    svg += `<text x="45" y="180">${esc(time(start))}</text><text x="590" y="180" text-anchor="end">${esc(time(end))}</text></svg>`;
    const host = $(id);
    host.innerHTML = svg + '<div class="resource-tooltip" hidden></div>';
    const svgEl = host.querySelector('svg'), tip = host.querySelector('.resource-tooltip'), cursor = host.querySelector('.chart-cursor');
    if (!svgEl || !tip || !cursor) return;
    const dots = cursor.querySelectorAll('circle');
    const labels = fields.map((f, i) => i ? '内存 / 发送' : 'CPU / 接收');
    svgEl.addEventListener('pointermove', (event) => {
      const box = svgEl.getBoundingClientRect(); if (!box.width) return;
      const vx = (event.clientX - box.left) / box.width * 610;
      const ratio = Math.min(1, Math.max(0, (vx - 45) / 545));
      const targetAt = start + ratio * (end - start);
      let best = usable[0], bestDistance = Infinity;
      usable.forEach((point) => { const d = Math.abs(point.at - targetAt); if (d < bestDistance) { bestDistance = d; best = point; } });
      const cx = x(best);
      cursor.style.display = '';
      const line = cursor.querySelector('line'); line.setAttribute('x1', cx); line.setAttribute('x2', cx);
      fields.forEach((field, i) => {
        if (best[field] == null) { dots[i].style.display = 'none'; return; }
        dots[i].style.display = ''; dots[i].setAttribute('cx', cx); dots[i].setAttribute('cy', y(best[field]));
      });
      const rows = fields.map((field) => `<span><i class="dot ${field === fields[0] ? 'cpu' : 'mem'}"></i>${esc(labels[fields.indexOf(field)])}：${esc(fixedMax ? pct(best[field]) : bytes(best[field]) + '/s')}</span>`).join('');
      tip.innerHTML = `<strong>${esc(time(best.at))}</strong>${rows}`;
      tip.hidden = false;
      const pctX = cx / 610 * 100;
      tip.style.left = Math.min(78, Math.max(4, pctX)) + '%';
      tip.style.top = '4px';
    });
    svgEl.addEventListener('pointerleave', () => { tip.hidden = true; cursor.style.display = 'none'; });
  }

  function renderServices() {
    if (!snapshot) return;
    const term = $('service-search').value.trim().toLowerCase();
    const processes = snapshot.processes.filter((p) => `${p.name} ${p.status}`.toLowerCase().includes(term));
    view.updateProcesses(processes.map((p) => ({
      key: p.id ?? p.name,
      name: p.name,
      detail: p.mode,
      state: p.status,
      online: p.status === 'online',
      metrics: [
        pct(p.cpuPercent), bytes(p.rssBytes ?? p.memoryBytes),
        p.status === 'online' && p.startedAt ? duration((snapshot.collectedAt - p.startedAt) / 1000) : '—',
        count(p.restarts), `${count(p.pid)} / ${count(p.threads)}`, count(p.fds)
      ]
    })), term ? '没有匹配的应用进程' : '未采集到 PM2 应用进程');
    const containers = snapshot.containers.filter((p) => `${p.name} ${p.state} ${p.image}`.toLowerCase().includes(term));
    view.updateContainers(containers.map((p) => ({
      key: p.id || p.name,
      name: p.name,
      detail: p.image,
      state: p.state,
      online: p.state === 'running' && !p.status.includes('unhealthy'),
      statusDetail: p.status,
      metrics: [
        pct(p.cpuPercent), p.memory || '—', pct(p.memoryPercent),
        p.networkIo || '—', p.blockIo || '—', count(p.pids)
      ]
    })), term ? '没有匹配的容器' : '未采集到 Docker 容器');
  }

  function render(data) {
    snapshot = data;
    $('host-detail').textContent = `${data.host} · ${data.platform} · ${data.cpuCount} 核 · 运行 ${duration(data.uptimeSeconds)}`;
    const mostUsedDisk = data.disks.length ? data.disks.reduce((a, b) => a.percent > b.percent ? a : b) : null;
    const stats = [
      ['CPU 使用率', pct(data.cpuPercent), data.cpuPercent, `${data.cpuCount} 核 · ${data.model}`],
      ['内存使用率', pct(data.memory.percent), data.memory.percent, `${bytes(data.memory.used)} / ${bytes(data.memory.total)} · 可用 ${bytes(data.memory.available)}`],
      ['磁盘最高使用率', pct(mostUsedDisk?.percent), mostUsedDisk?.percent, mostUsedDisk ? `${mostUsedDisk.mount} · 可用 ${bytes(mostUsedDisk.available)}` : '文件系统信息不可用'],
      ['系统负载', data.load[0].toFixed(2), data.load[0] / Math.max(1, data.cpuCount) * 100, `1 / 5 / 15 分钟：${data.load.map((n) => n.toFixed(2)).join(' / ')}`],
      ['Swap 使用', bytes(data.memory.swapUsed), data.memory.swapPercent, data.memory.swapTotal === 0 ? '未配置 Swap' : `总量 ${bytes(data.memory.swapTotal)}`],
      ['应用在线', data.sources?.pm2 === false ? '不可用' : `${data.processes.filter((p) => p.status === 'online').length} / ${data.processes.length}`, null, 'PM2 管理的应用进程'],
      ['容器运行', data.sources?.docker === false ? '不可用' : `${data.containers.filter((p) => p.state === 'running').length} / ${data.containers.length}`, null, 'Docker 容器 · 含停止的容器'],
      ['系统文件句柄', count(data.openFiles?.allocated), null, `上限 ${count(data.openFiles?.limit)}`]
    ];
    view.updateMetrics(stats);
    $('service-summary').textContent = `${data.processes.length} 个应用进程 · ${data.containers.length} 个容器`;
    const taskLabels = { queued: '排队', processing: '执行中', running: '执行中', failed: '失败', ready: '已完成', succeeded: '已完成', uploading: '上传中', cancelled: '已取消' };
    $('modules').innerHTML = (data.modules || []).map(m => `<tr><td><strong>${esc(m.title)}</strong><small>${esc(m.path)}</small></td><td>${esc(m.runtime)}</td><td>${esc(m.status === 'disabled' ? '已禁用' : '已注册')}</td><td>${esc(Object.entries(m.tasks || {}).map(([state, n]) => `${taskLabels[state] || state} ${n}`).join(' · ') || '—')}</td><td>${m.worker ? esc(`在线 ${m.worker.online}${m.worker.remote ? ' · 远端资源未采集' : ''}`) : '未上报 / 不适用'}</td></tr>`).join('') || empty(5, '模块目录暂不可用');
    renderServices();
    $('disks').innerHTML = data.disks.map((d) => `<tr><td><strong>${esc(d.mount)}</strong><small>${esc(d.device)}</small></td><td>${bytes(d.used)} / ${bytes(d.total)}</td><td>${bytes(d.available)}</td><td>${pct(d.percent)}${meter(d.percent)}</td><td>${pct(d.inodePercent)}${meter(d.inodePercent)}</td><td>${esc(d.fsType)}</td></tr>`).join('') || empty(6, '文件系统信息不可用');
    $('interfaces').innerHTML = data.network.map((n) => `<tr><td>${esc(n.name)}</td><td>${rate(n.rxBytesPerSecond)}</td><td>${rate(n.txBytesPerSecond)}</td><td>${count(n.rxErrors + n.txErrors)} / ${count(n.rxDropped + n.txDropped)}</td></tr>`).join('') || empty(4, '网络接口统计不可用');
    $('io').innerHTML = data.diskIo.map((d) => `<tr><td>${esc(d.name)}</td><td>${rate(d.readBytesPerSecond)}</td><td>${rate(d.writeBytesPerSecond)}</td></tr>`).join('') || empty(3, '磁盘 I/O 统计不可用');
    chart('usage-chart', data.history, ['cpuPercent', 'memoryPercent'], 100);
    chart('network-chart', data.history, ['rx', 'tx']);
    $('warnings').textContent = data.warnings.join('；'); $('warnings').classList.toggle('hidden', !data.warnings.length);
    $('updated-at').textContent = `采样时间 ${new Date(data.collectedAt).toLocaleString('sv-SE')}`;
  }

  async function readMetrics(signal) {
    const response = await fetch('/api/resources/metrics', { cache: 'no-store', signal });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || '资源监控加载失败');
    return data.snapshot;
  }

  const sampling = createSampling({
    document,
    async sample(signal) {
      const [data, renderer] = await Promise.all([
        readMetrics(signal),
        view ? null : import('../generated/resources-view.js?v=1')
      ]);
      signal.throwIfAborted();
      if (renderer) {
        view = renderer.mountResourcesView({ overview: $('overview'), processes: $('processes'), containers: $('containers') });
      }
      return data;
    },
    onSample(data) {
      render(data); $('error').classList.add('hidden');
      $('live-state').classList.toggle('paused', paused);
      $('live-state').textContent = paused ? '已暂停' : '实时采样';
    },
    onError(error) {
      $('error').textContent = `${error.message}${snapshot ? '，当前保留上次采样，数据尚未更新。' : '，请稍后刷新重试。'}`;
      $('error').classList.remove('hidden'); $('live-state').textContent = '数据未更新';
      $('live-state').classList.add('paused');
    },
    onBusy(busy) {
      $('refresh').disabled = busy;
      if (!busy) window.navigationSkeleton?.finish();
    }
  });
  $('refresh').addEventListener('click', sampling.refresh);
  $('service-search').addEventListener('input', renderServices);
  $('pause').addEventListener('click', () => {
    paused = !paused; $('pause').textContent = paused ? '恢复刷新' : '暂停刷新';
    $('pause').setAttribute('aria-pressed', String(paused)); $('live-state').classList.toggle('paused', paused);
    $('live-state').textContent = paused ? '已暂停' : '实时采样';
    sampling.setPaused(paused);
  });
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    sampling.dispose();
    view?.dispose();
  });
  sampling.refresh();
})();
