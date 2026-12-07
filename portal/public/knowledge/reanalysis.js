export function createReanalysisPanel({ element: $, can, state, api, send, onError, onDone }) {
  let target = null, previewItems = [], busy = false, versions = [], previewSequence = 0, historySequence = 0, historyDocument = '', historyRevision = -1;
  let modelSequence = 0, historyBusy = false;
  const dialog = $('reanalysis-dialog');
  const backend = $('reanalysis-backend'), model = $('reanalysis-model'), effort = $('reanalysis-effort');
  const mode = $('reanalysis-mode'), transcript = $('reanalysis-transcript');
  const fields = [backend, model, effort, mode, transcript, $('reanalysis-close')];
  const chosenVersion = () => versions.find(version => version.id === $('history-select').value);
  function selection() {
    if (!can('model:edit')) return {};
    const settings = { backend: backend.value, model: model.value };
    if (backend.value === 'gemini') settings.transcript = transcript.checked;
    else settings.effort = effort.value;
    return { settings };
  }
  async function loadModelOptions() {
    const ticket = ++modelSequence, provider = backend.value, defaults = state.settings || {};
    const gemini = provider === 'gemini', prefix = provider === 'openai' ? 'api' : provider;
    effort.closest('label').hidden = gemini;
    transcript.closest('label').hidden = !gemini;
    effort.value = defaults[prefix + 'Effort'] || '';
    transcript.checked = defaults.geminiTranscript === true;
    mode.querySelector('[value="reuse"]').disabled = gemini;
    if (gemini) mode.value = 'full';
    const selected = defaults[prefix + 'Model'] || '';
    const note = $('reanalysis-model-status');
    const renderModels = entries => {
      const choices = entries.map(entry => new Option(entry.name, entry.id));
      if (selected && !entries.some(entry => entry.id === selected)) choices.push(new Option(selected + '（已保存设置）', selected));
      model.replaceChildren(new Option('使用后端默认模型', ''), ...choices);
      model.value = selected;
    };
    renderModels([]);
    note.textContent = '';
    if (!can('model:edit')) return;
    if (provider === 'codex') {
      const models = defaults.worker?.capabilities?.codex?.models || [];
      renderModels(models.map(id => ({ id, name: id })));
      if (!models.length) note.textContent = '等待在线工作器提供模型列表。';
      return;
    }
    if (!can('settings:edit')) return;
    model.disabled = true;
    note.textContent = '正在读取可用模型…';
    try {
      const result = await api('/settings/models/' + provider);
      if (ticket !== modelSequence) return;
      renderModels(result.models);
      note.textContent = result.models.length ? '' : '服务商暂未返回可用模型。';
    } catch (error) {
      if (ticket === modelSequence) note.textContent = error.message;
    } finally {
      if (ticket === modelSequence && !busy) model.disabled = false;
    }
  }
  function refresh(d = state.current) {
    $('reanalyze-batch').hidden = !can('reanalysis:batch:edit') || !can('reanalysis:edit') || !can('process:edit') || !can('notes:view');
    $('reanalyze').hidden = !d?.notes || !['ready', 'failed'].includes(d.status) || !can('reanalysis:edit') || !can('process:edit');
    $('history-panel').hidden = !d || !can('history:view');
    if ($('history-panel').open && d && (historyDocument !== d.id || historyRevision !== d.revision)) loadHistory().catch(onError);
  }
  async function preview() {
    const ticket = ++previewSequence;
    $('reanalysis-confirm').disabled = true; previewItems = [];
    const scope = target ? { revision: target.revision } : state.selected.size ? { items: [...state.selected].map(([id, revision]) => ({ id, revision })) } : { search: $('search').value, topic: $('topic-filter').value };
    const input = { ...scope, preview: true, mode: mode.value, ...selection() };
    const result = await send(target ? '/documents/' + target.id + '/reanalyze' : '/reanalysis', 'POST', input);
    if (ticket !== previewSequence) return;
    previewItems = result.results.filter(r => r.accepted).map(({ id, revision }) => ({ id, revision }));
    $('reanalysis-preview').textContent = `可重新分析 ${result.accepted} 篇；暂不能处理 ${result.skipped} 篇。` + [...new Set(result.results.filter(r => r.error).map(r => r.error))].join('；');
    $('reanalysis-confirm').disabled = !previewItems.length;
  }
  async function start(single) {
    if (busy) return;
    target = single ? { ...state.current } : null;
    $('reanalysis-heading').textContent = single ? '重新分析：' + target.title : '批量重新分析';
    $('reanalysis-scope').textContent = single ? '仅此篇笔记。' : state.selected.size ? `本次处理已勾选的 ${state.selected.size} 篇笔记（含跨页选择）。` : '本次处理当前搜索词和分类下所有已生成笔记，跨全部分页；状态筛选不影响此范围。';
    backend.value = state.settings?.backend || 'codex';
    $('reanalysis-settings').hidden = !can('model:edit');
    mode.value = 'reuse';
    $('reanalysis-preview').textContent = '正在核对素材和版本…';
    dialog.showModal();
    void loadModelOptions();
    await preview();
  }
  const previewError = e => { $('reanalysis-preview').textContent = e.message || '核对失败，请重试'; onError(e); };
  $('reanalyze').onclick = () => start(true).catch(previewError);
  $('reanalyze-batch').onclick = () => start(false).catch(previewError);
  for (const field of [mode, model, effort, transcript]) field.onchange = () => preview().catch(previewError);
  backend.onchange = () => { void loadModelOptions(); preview().catch(previewError); };
  $('reanalysis-close').onclick = () => { if (!busy) { previewSequence++; dialog.close(); } };
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); else previewSequence++; });
  $('reanalysis-confirm').onclick = async () => {
    if (busy || !previewItems.length) return;
    if (state.editing && !(await window.portalUI.confirm('当前编辑尚未保存，继续会基于已保存的笔记重新分析。继续？', { title: '未保存的修改' }))) return;
    busy = true; $('reanalysis-confirm').disabled = true;
    for (const field of fields) field.disabled = true;
    try {
      const scope = target ? { revision: previewItems[0].revision } : { items: previewItems };
      const result = await send(target ? '/documents/' + target.id + '/reanalyze' : '/reanalysis', 'POST', { ...scope, mode: mode.value, ...selection() });
      $('message').textContent = `已排队重新分析 ${result.accepted} 篇；未提交 ${result.skipped} 篇。` + [...new Set(result.results.filter(r => r.error).map(r => r.error))].join('；');
      state.selected.clear(); dialog.close(); await onDone();
    } catch (e) { previewError(e); }
    finally { busy = false; for (const field of fields) field.disabled = false; $('reanalysis-confirm').disabled = !previewItems.length; }
  };
  function renderVersion() {
    const v = chosenVersion();
    $('history-notes').textContent = v?.notes || '暂无历史版本。';
    $('history-restore').hidden = !can('history:restore') || !can('process:edit');
    $('history-restore').disabled = !v || !['ready', 'failed'].includes(state.current?.status);
    for (const [id, permission] of [['history-edit', 'history:edit'], ['history-delete', 'history:delete']]) {
      $(id).hidden = !can(permission);
      $(id).disabled = !v || historyBusy;
    }
  }
  async function loadHistory() {
    const id = state.current?.id; if (!id || !can('history:view')) return;
    const ticket = ++historySequence;
    historyRevision = state.current.revision;
    if (historyDocument !== id) { historyDocument = id; versions = []; $('history-select').replaceChildren(); renderVersion(); }
    const selected = $('history-select').value;
    const result = await api('/documents/' + id + '/versions');
    if (state.current?.id !== id || ticket !== historySequence) return;
    versions = result.versions; $('history-select').replaceChildren();
    for (const v of versions) {
      const source = [v.provenance?.backend, v.provenance?.model, v.provenance?.reasoningEffort].filter(Boolean).join(' / ');
      $('history-select').append(new Option([new Date(v.createdAt).toLocaleString('sv-SE'), v.title, source].filter(Boolean).join(' · '), v.id));
    }
    if (versions.some(v => v.id === selected)) $('history-select').value = selected;
    renderVersion();
  }
  $('history-panel').ontoggle = () => { if ($('history-panel').open) loadHistory().catch(onError); };
  $('history-select').onchange = renderVersion;
  const editor = $('history-editor');
  let editingVersion = null;
  $('history-edit').onclick = () => {
    const version = chosenVersion();
    if (!version || historyBusy) return;
    editingVersion = { documentId: state.current.id, version };
    $('history-title').value = version.title;
    $('history-body').value = version.notes;
    $('history-edit-status').textContent = '';
    editor.showModal();
  };
  $('history-edit-close').onclick = () => { if (!historyBusy) editor.close(); };
  editor.addEventListener('cancel', event => { if (historyBusy) event.preventDefault(); });
  $('history-edit-form').onsubmit = async event => {
    event.preventDefault();
    if (historyBusy || !editingVersion) return;
    const { documentId, version } = editingVersion;
    historyBusy = $('history-edit-save').disabled = true;
    try {
      await send('/documents/' + documentId + '/versions/' + version.id, 'PUT',
        { version: version.version, title: $('history-title').value, notes: $('history-body').value });
      editor.close();
      if (state.current?.id === documentId) await loadHistory();
    } catch (error) { $('history-edit-status').textContent = error.message; }
    finally { historyBusy = $('history-edit-save').disabled = false; renderVersion(); }
  };
  $('history-delete').onclick = async () => {
    const id = state.current?.id, version = chosenVersion();
    if (!id || !version || historyBusy) return;
    if (!(await window.portalUI.confirm('删除所选历史版本？', { title: '删除历史版本', danger: true }))) return;
    historyBusy = true; renderVersion();
    try {
      await send('/documents/' + id + '/versions/' + version.id, 'DELETE', { version: version.version });
      if (state.current?.id === id) await loadHistory();
    } catch (error) { onError(error); }
    finally { historyBusy = false; renderVersion(); }
  };
  $('history-restore').onclick = async () => {
    const d = state.current, versionId = $('history-select').value;
    if (!versionId || !(await window.portalUI.confirm('恢复此版本的正文和素材？当前版本也会先保存，可再次恢复。', { title: '恢复历史版本' }))) return;
    $('history-restore').disabled = true;
    try { await send('/documents/' + d.id + '/restore', 'POST', { versionId, revision: d.revision }); $('message').textContent = '已恢复历史版本，并同步命理案例。'; await onDone(); }
    catch (e) { onError(e); } finally { renderVersion(); }
  };
  return { refresh };
}
