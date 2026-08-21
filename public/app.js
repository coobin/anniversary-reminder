(() => {
  const state = {
    user: null,
    tab: 'employee',
    employees: [],
    departments: [],
    targets: new Map(),
    preferences: null,
    csrf: '',
    searchTimer: null,
    loginAccess: { mode: 'all', results: [], selected: new Map(), searchTimer: null },
  };
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];

  async function api(url, options = {}) {
    const headers = { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) };
    if (options.method && options.method !== 'GET' && state.csrf) headers['X-CSRF-Token'] = state.csrf;
    const response = await fetch(url, { ...options, headers });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `请求失败（${response.status}）`);
    return data;
  }

  function toast(message, isError = false) {
    const el = $('#toast'); el.textContent = message; el.classList.toggle('is-visible', true); el.classList.toggle('is-error', isError);
    clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove('is-visible'), 3000);
  }
  function status(selector, message, isError = false) { const el = $(selector); el.textContent = message; el.classList.toggle('is-error', isError); }
  function labelFor(target) { return `${target.type === 'employee' ? '人' : '部'} · ${target.label || target.id}`; }
  function selectedKey(target) { return `${target.type}:${target.id}`; }

  function renderSelected() {
    const items = [...state.targets.values()];
    $('#selected-count').textContent = items.length;
    const container = $('#selected-targets');
    container.innerHTML = items.length ? items.map(target => `<span class="selected-chip"><em>${target.type === 'employee' ? '人' : '部'}</em>${escapeText(target.label || target.id)}<button type="button" data-remove="${escapeAttr(selectedKey(target))}" aria-label="移除${escapeAttr(target.label || target.id)}">×</button></span>`).join('') : '<span class="empty-selection">还没有选择提醒范围</span>';
    container.querySelectorAll('[data-remove]').forEach(button => button.addEventListener('click', () => { state.targets.delete(button.dataset.remove); renderSelected(); saveTargets(); }));
  }
  function renderResults() {
    const rows = state.tab === 'employee' ? state.employees : state.departments;
    const container = $('#directory-results');
    if (!rows.length) { container.innerHTML = '<div class="empty-selection" style="padding:35px 10px;text-align:center">没有找到匹配项</div>'; return; }
    container.innerHTML = rows.map(row => {
      const type = state.tab; const key = `${type}:${row.uid || row.id}`; const selected = state.targets.has(key);
      const label = type === 'employee' ? row.displayName : row.name;
      const context = type === 'employee' ? `${row.departmentName || '未分配部门'} · ${formatEntryDate(row.entryDate)}` : (row.path || '顶层部门');
      return `<button class="directory-option ${type === 'department' ? 'dept-option' : ''}" type="button" data-target="${escapeAttr(key)}" aria-pressed="${selected}"><i class="option-check" aria-hidden="true"></i><span class="option-copy"><strong>${escapeText(label)}</strong><small>${escapeText(context)}</small></span>${type === 'department' ? `<label class="include-children" onclick="event.stopPropagation()"><input type="checkbox" data-children="${escapeAttr(key)}" ${selected && state.targets.get(key).includeChildren !== false ? 'checked' : ''}>下级</label>` : `<span class="option-tail">${selected ? '已选' : '选择'}</span>`}</button>`;
    }).join('');
    container.querySelectorAll('[data-target]').forEach(button => button.addEventListener('click', event => {
      if (event.target.closest('[data-children]')) return;
      const key = button.dataset.target; const [type, id] = key.split(':'); const row = rows.find(item => String(item.uid || item.id) === id);
      if (state.targets.has(key)) state.targets.delete(key); else state.targets.set(key, { type, id, label: type === 'employee' ? row.displayName : row.name, context: type === 'employee' ? row.departmentName : row.path, includeChildren: type === 'department' });
      renderResults(); renderSelected(); saveTargets();
    }));
    container.querySelectorAll('[data-children]').forEach(input => input.addEventListener('change', () => { const target = state.targets.get(input.dataset.children); if (target) { target.includeChildren = input.checked; saveTargets(); } }));
  }
  function escapeText(value) { const el = document.createElement('span'); el.textContent = value == null ? '' : String(value); return el.innerHTML; }
  function escapeAttr(value) { return escapeText(value).replace(/`/g, '&#96;'); }
  function formatEntryDate(value) {
    const date = String(value || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(date) ? `入职 ${date.replace(/-/g, '.')}` : '入职日期待补充';
  }

  async function searchDirectory() {
    const query = $('#directory-search').value.trim();
    try {
      const data = await api(`/api/directory/${state.tab}s?q=${encodeURIComponent(query)}`);
      if (state.tab === 'employee') state.employees = data.employees; else state.departments = data.departments;
      renderResults();
    } catch (error) { status('#save-target-status', error.message, true); }
  }
  async function saveTargets() {
    try {
      await api('/api/subscriptions', { method: 'PUT', body: JSON.stringify({ targets: [...state.targets.values()].map(({ type, id, includeChildren }) => ({ type, id, includeChildren })) }) });
      status('#save-target-status', '提醒范围已保存');
      loadUpcoming();
    } catch (error) { status('#save-target-status', error.message, true); toast(error.message, true); }
  }
  function renderPreferences() {
    const prefs = state.preferences || { leadDays: [7, 1], sendHour: 9, sendMinute: 0, weekendRule: 'friday', enabled: true };
    $$('[data-days]').forEach(chip => chip.classList.toggle('is-selected', prefs.leadDays.includes(Number(chip.dataset.days))));
    $('#weekend-rule').value = prefs.weekendRule || 'friday'; $('#enabled-toggle').checked = prefs.enabled !== false;
    const selected = `${String(prefs.sendHour).padStart(2, '0')}:${String(prefs.sendMinute).padStart(2, '0')}`; $('#send-time').value = selected;
  }
  async function savePreferences() {
    const leadDays = $$('[data-days].is-selected').map(chip => Number(chip.dataset.days)); const [hour, minute] = $('#send-time').value.split(':').map(Number);
    try { const data = await api('/api/preferences', { method: 'PUT', body: JSON.stringify({ leadDays, sendHour: hour, sendMinute: minute, weekendRule: $('#weekend-rule').value, enabled: $('#enabled-toggle').checked }) }); state.preferences = data.preferences; renderPreferences(); status('#preference-status', '提醒节奏已保存'); toast('提醒设置已更新'); }
    catch (error) { status('#preference-status', error.message, true); toast(error.message, true); }
  }
  function renderUpcoming(events) {
    $('#event-count').textContent = events.length;
    const rail = $('#orbit-rail'); rail.innerHTML = events.slice(0, 6).map((event, index) => `<i class="orbit-marker" style="left:${Math.min(93, 4 + index * (88 / Math.max(1, Math.min(5, events.length - 1))))}%"><span>${escapeText(event.employeeName)}</span></i>`).join('');
    const list = $('#upcoming-list');
    if (!events.length) { list.innerHTML = '<div class="empty-upcoming"><strong>轨道暂时安静</strong>在“你正在关注”里选择员工或部门，未来的周年会出现在这里。</div>'; return; }
    list.innerHTML = events.map(event => { const date = new Date(`${event.anniversaryDate}T00:00:00Z`); const month = date.toLocaleDateString('zh-CN', { month: 'short', timeZone: 'UTC' }); const day = date.toLocaleDateString('zh-CN', { day: 'numeric', timeZone: 'UTC' }); return `<article class="upcoming-row"><div class="upcoming-date"><strong>${day}</strong>${month}</div><div class="upcoming-name"><strong>${escapeText(event.employeeName)}</strong><small>${escapeText(event.departmentName)} · ${event.daysUntil === 0 ? '就是今天' : `${event.daysUntil}天后`}</small></div><span class="anniversary-badge">${event.anniversaryYears}周年</span></article>`; }).join('');
  }
  async function loadUpcoming() { try { const data = await api('/api/upcoming?days=30'); renderUpcoming(data.events); } catch (error) { $('#upcoming-list').innerHTML = `<div class="empty-upcoming">${escapeText(error.message)}</div>`; } }
  function loginAccessContext(row) { return `${row.departmentName || '未分配部门'} · ${formatEntryDate(row.entryDate)}`; }
  function renderLoginAccess() {
    const access = state.loginAccess;
    $$('[data-login-mode]').forEach(button => {
      const active = button.dataset.loginMode === access.mode;
      button.classList.toggle('is-selected', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const isAllowlist = access.mode === 'allowlist';
    $('#login-access-picker').classList.toggle('is-hidden', !isAllowlist);
    $('#login-access-summary').textContent = isAllowlist ? '仅下方勾选人员可以登录，管理员始终保留管理权限。' : '默认所有在职员工都可登录。';
    if (!isAllowlist) return;

    const results = $('#login-access-results');
    if (!access.results.length) {
      results.innerHTML = '<div class="empty-selection" style="padding:35px 10px;text-align:center">没有找到匹配的在职员工</div>';
    } else {
      results.innerHTML = access.results.map(row => {
        const selected = access.selected.has(row.uid);
        return `<button class="directory-option access-option" type="button" data-login-target="${escapeAttr(row.uid)}" aria-pressed="${selected}"><i class="option-check" aria-hidden="true"></i><span class="option-copy"><strong>${escapeText(row.displayName)}</strong><small>${escapeText(loginAccessContext(row))}</small></span><span class="option-tail">${selected ? '已允许' : '允许'}</span></button>`;
      }).join('');
    }

    const selected = $('#login-access-selected');
    selected.innerHTML = access.selected.size ? [...access.selected.values()].map(row => `<span class="selected-chip"><em>人</em>${escapeText(row.displayName)}<button type="button" data-login-remove="${escapeAttr(row.uid)}" aria-label="移除${escapeAttr(row.displayName)}">×</button></span>`).join('') : '<span class="empty-selection">还没有指定人员</span>';
    $('#login-access-selected-count').textContent = access.selected.size;
  }
  async function searchLoginAccessEmployees() {
    try {
      const query = $('#login-access-search').value.trim();
      const data = await api(`/api/directory/employees?q=${encodeURIComponent(query)}`);
      state.loginAccess.results = data.employees;
      renderLoginAccess();
    } catch (error) { status('#login-access-status', error.message, true); }
  }
  async function loadLoginAccess() {
    try {
      const data = await api('/api/admin/login-access');
      state.loginAccess.mode = data.mode;
      state.loginAccess.selected = new Map(data.employees.map(row => [row.uid, row]));
      renderLoginAccess();
      await searchLoginAccessEmployees();
    } catch (error) { status('#login-access-status', error.message, true); }
  }
  async function saveLoginAccess() {
    try {
      const data = await api('/api/admin/login-access', { method: 'PUT', body: JSON.stringify({ mode: state.loginAccess.mode, uids: [...state.loginAccess.selected.keys()] }) });
      state.loginAccess.mode = data.mode;
      state.loginAccess.selected = new Map(data.employees.map(row => [row.uid, row]));
      renderLoginAccess();
      status('#login-access-status', '登录范围已保存');
      toast('登录范围已更新');
    } catch (error) { status('#login-access-status', error.message, true); toast(error.message, true); }
  }
  function renderAdmin(data) { if (!state.user.admin) return; $('#admin-panel').classList.remove('is-hidden'); $('#admin-employees').textContent = data.counts.employees; $('#admin-departments').textContent = data.counts.departments; $('#admin-last-sync').textContent = data.lastSyncAt ? new Date(data.lastSyncAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '未同步'; loadLogs(); loadLoginAccess(); }
  async function loadLogs() { try { const data = await api('/api/admin/logs?limit=8'); $('#admin-logs').innerHTML = data.logs.length ? data.logs.map(log => `<div class="log-row"><span>${escapeText(log.owner_name || log.owner_uid)} → ${escapeText(log.employee_name || log.employee_uid)}</span><span class="${log.status === 'failed' ? 'log-fail' : 'log-ok'}">${log.status === 'failed' ? '失败' : '已记录'}</span></div>`).join('') : '<span>还没有发送记录。</span>'; } catch { /* admin logs are optional */ } }
  async function boot() {
    $('#footer-year').textContent = new Date().getFullYear();
    for (let hour = 0; hour < 24; hour += 1) for (const minute of [0, 15, 30, 45]) { const option = document.createElement('option'); option.value = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`; option.textContent = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`; $('#send-time').append(option); }
    try {
      const data = await api('/api/me'); state.user = data.user; state.csrf = data.user.csrf; state.preferences = data.preferences; state.targets = new Map(data.subscriptions.map(target => [selectedKey(target), target]));
      $('#account-label').textContent = `${data.user.displayName} · ${data.user.departmentName || '员工'}`; $('#sync-label').textContent = data.lastSyncAt ? `最新更新 · ${new Date(data.lastSyncAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}` : '等待更新';
      renderSelected(); renderPreferences(); renderAdmin(data); await searchDirectory(); await loadUpcoming();
    } catch (error) { toast(error.message, true); $('#upcoming-list').innerHTML = `<div class="empty-upcoming">${escapeText(error.message)}</div>`; }
  }
  $$('.picker-tab').forEach(tab => tab.addEventListener('click', () => { state.tab = tab.dataset.tab; $$('.picker-tab').forEach(item => { const active = item === tab; item.classList.toggle('is-active', active); item.setAttribute('aria-selected', active ? 'true' : 'false'); }); $('#directory-search').placeholder = state.tab === 'employee' ? '搜索姓名或部门' : '搜索部门名称'; searchDirectory(); }));
  $('#directory-search').addEventListener('input', () => { clearTimeout(state.searchTimer); state.searchTimer = setTimeout(searchDirectory, 180); });
  $('#clear-targets').addEventListener('click', () => { state.targets.clear(); renderSelected(); saveTargets(); });
  $$('[data-days]').forEach(chip => chip.addEventListener('click', () => chip.classList.toggle('is-selected')));
  $$('[data-login-mode]').forEach(button => button.addEventListener('click', () => { state.loginAccess.mode = button.dataset.loginMode; renderLoginAccess(); }));
  $('#login-access-search').addEventListener('input', () => { clearTimeout(state.loginAccess.searchTimer); state.loginAccess.searchTimer = setTimeout(searchLoginAccessEmployees, 180); });
  $('#login-access-results').addEventListener('click', event => {
    const button = event.target.closest('[data-login-target]');
    if (!button) return;
    const row = state.loginAccess.results.find(item => item.uid === button.dataset.loginTarget);
    if (!row) return;
    if (state.loginAccess.selected.has(row.uid)) state.loginAccess.selected.delete(row.uid); else state.loginAccess.selected.set(row.uid, row);
    renderLoginAccess();
  });
  $('#login-access-selected').addEventListener('click', event => {
    const button = event.target.closest('[data-login-remove]');
    if (!button) return;
    state.loginAccess.selected.delete(button.dataset.loginRemove);
    renderLoginAccess();
  });
  $('#save-login-access').addEventListener('click', saveLoginAccess);
  $('#save-preferences').addEventListener('click', savePreferences);
  $('#send-test').addEventListener('click', async () => { try { const result = await api('/api/test-reminder', { method: 'POST', body: '{}' }); toast(result.dryRun ? '测试邮件已进入演示模式日志' : '测试邮件已发送'); } catch (error) { toast(error.message, true); } });
  $('#run-sync').addEventListener('click', async () => { const button = $('#run-sync'); button.disabled = true; button.textContent = '更新中…'; try { const result = await api('/api/admin/sync', { method: 'POST', body: '{}' }); toast(result.ok ? `已更新 ${result.employees} 名员工、${result.departments} 个部门` : result.error, !result.ok); window.location.reload(); } catch (error) { toast(error.message, true); } finally { button.disabled = false; button.textContent = '现在更新目录'; } });
  document.addEventListener('keydown', event => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); $('#directory-search').focus(); } });
  boot();
})();
