/**
 * SAPUN Design Engine — UI модуль студии.
 * Не содержит измерений и решений: только отображение данных API.
 */

const WIDTHS = [320, 390, 768, 1024, 1440, 1920];

export function createEngine(ui) {
  const { esc, api, toast, setMain, setShell, fmtDate } = ui;
  const S = {
    audit: null,
    filter: 'all',
    siteOpen: false,
    comp: null,
    lib: null,
  };

  const badge = (text, tone = '') => `<span class="badge${tone ? ` ${tone}` : ''}">${esc(text)}</span>`;
  const classTone = (c) => (c === 'defect' ? 'danger' : c === 'deviation' ? 'warn' : 'muted');
  const classLabel = { defect: 'Дефект', deviation: 'Отклонение', recommendation: 'Рекомендация' };

  /* ---------------- jobs ---------------- */

  function pollJob(jobId, mount, onDone) {
    return new Promise((resolve) => {
      let alive = true;
      const tick = async () => {
        if (!alive) return;
        try {
          const { job } = await api(`/api/engine/jobs/${jobId}`);
          if (job.status === 'running') {
            mount.innerHTML = `<div class="job-line"><span class="spinner-sm"></span> ${esc(job.kind)}: ${job.progress?.done || 0} / ${job.progress?.total || '…'}</div>`;
            setTimeout(tick, 1500);
            return;
          }
          alive = false;
          if (job.status === 'error') {
            mount.innerHTML = `<div class="notice notice-danger">${esc(job.error)}</div>`;
            toast(job.error, true);
            resolve(job);
            return;
          }
          mount.innerHTML = '';
          onDone(job.result);
          resolve(job);
        } catch (err) {
          alive = false;
          mount.innerHTML = `<div class="notice notice-danger">${esc(err.message)}</div>`;
          resolve({ status: 'error', error: err.message });
        }
      };
      tick();
    });
  }

  /* ---------------- inspector ---------------- */

  async function renderInspector(project) {
    let payload;
    try { payload = await api(`/api/projects/${project.id}/inspector`); }
    catch (err) { setMain(`<div class="empty-state"><h3>Инспектор недоступен</h3><p>${esc(err.message)}</p></div>`); return; }
    const site = payload.site;
    const audits = payload.audits || [];

    const siteBlock = site && !S.siteOpen
      ? `<section class="panel panel-pad">
          <div class="row-between">
            <div>
              <div class="kicker muted">Подключённый сайт</div>
              <h3 style="margin:4px 0 6px">${esc(site.baseUrl)}</h3>
              <p class="muted" style="margin:0">${site.routes.length} маршрутов · локали ${esc(site.locales.join(', '))}${site.repoPath ? ` · <span class="mono">${esc(site.repoPath)}</span>` : ''}</p>
            </div>
            <button class="btn btn-ghost btn-sm" id="site-edit">Изменить</button>
          </div>
        </section>`
      : `<section class="panel panel-pad">
          <div class="kicker muted">Подключить существующий сайт</div>
          <p class="muted" style="margin:6px 0 14px">Аудит только читает страницы. Production не изменяется.</p>
          <form id="site-form" class="stack">
            <label>Адрес сайта<input class="input" name="baseUrl" placeholder="https://sapun.net" value="${esc(site?.baseUrl || project.site_url || '')}" required></label>
            <label>Локальный репозиторий (необязательно)<input class="input" name="repoPath" placeholder="/Users/oleg/Developer/sapun" value="${esc(site?.repoPath || '')}"></label>
            <label>Маршруты (по одному в строке)<textarea class="input" name="routes" rows="5">${esc((site?.routes?.length ? site.routes : ['/', '/services', '/ru', '/ru/services']).join('\n'))}</textarea></label>
            <label>Локали (через запятую)<input class="input" name="locales" value="${esc((site?.locales?.length ? site.locales : ['en', 'ru']).join(', '))}"></label>
            <div class="row-gap"><button class="btn btn-accent" type="submit">Подключить</button>${site ? '<button class="btn btn-ghost" type="button" id="site-cancel">Отмена</button>' : ''}</div>
          </form>
        </section>`;

    setShell(project, 'inspector', `
      <div class="kicker muted" style="margin-bottom:6px">Инспектор оценивает объективные дефекты, отклонения от утверждённого дизайна и рекомендации — с элементом, замером и визуальным доказательством.</div>
      ${siteBlock}
      ${site ? `<section class="panel panel-pad" style="margin-top:16px">
        <div class="kicker muted">Прогон</div>
        <div class="grid-2" style="margin-top:10px">
          <label>Маршруты<textarea class="input" id="run-routes" rows="3">${esc(site.routes.join('\n'))}</textarea></label>
          <div>
            <label>Ширины</label>
            <div class="chip-row" id="run-widths" style="margin-bottom:12px">${WIDTHS.map((w) => `<label class="chip"><input type="checkbox" value="${w}" ${[1440, 390].includes(w) ? 'checked' : ''}> ${w}</label>`).join('')}</div>
            <label>Локаль<select class="input" id="run-locale">${(site.locales.length ? site.locales : ['en']).map((l) => `<option>${esc(l)}</option>`).join('')}</select></label>
          </div>
        </div>
        <div class="row-gap" style="margin-top:14px">
          <button class="btn btn-accent" id="run-audit">Запустить аудит</button>
          <button class="btn btn-ghost" id="run-baseline">Снять baseline production_start</button>
        </div>
        <div id="run-progress" style="margin-top:12px"></div>
      </section>` : ''}
      ${site ? `<section class="panel panel-pad" style="margin-top:16px">
        <div class="kicker muted">Сравнение исходной и исправленной страницы</div>
        <p class="muted" style="margin:6px 0 10px">Оба адреса снимаются в одном браузере на 1440 и 390. Слева production, справа изолированная сборка worktree.</p>
        <div class="grid-2">
          <label>Исходная страница<input class="input" id="cmp-before" value="${esc(site.baseUrl + '/ru/services')}"></label>
          <label>Исправленная страница (worktree)<input class="input" id="cmp-after" placeholder="http://127.0.0.1:3105/ru/services"></label>
        </div>
        <div class="row-gap" style="margin-top:12px"><button class="btn btn-ghost" id="cmp-run">Сравнить desktop и mobile</button></div>
        <div id="cmp-progress" style="margin-top:10px"></div>
      </section>` : ''}
      <div id="audit-view" style="margin-top:18px"></div>
      <div id="audit-list" style="margin-top:22px"></div>
    `);

    const siteForm = document.querySelector('#site-form');
    siteForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(siteForm);
      try {
        await api(`/api/projects/${project.id}/site`, {
          method: 'POST',
          body: {
            baseUrl: fd.get('baseUrl'),
            repoPath: fd.get('repoPath'),
            routes: String(fd.get('routes') || '').split('\n').map((s) => s.trim()).filter(Boolean),
            locales: String(fd.get('locales') || '').split(',').map((s) => s.trim()).filter(Boolean),
          },
        });
        toast('Сайт подключён');
        S.siteOpen = false;
        renderInspector(project);
      } catch (err) { toast(err.message, true); }
    });
    document.querySelector('#site-edit')?.addEventListener('click', () => { S.siteOpen = true; renderInspector(project); });
    document.querySelector('#site-cancel')?.addEventListener('click', () => { S.siteOpen = false; renderInspector(project); });

    document.querySelector('#run-audit')?.addEventListener('click', async () => {
      const routes = String(document.querySelector('#run-routes').value || '').split('\n').map((s) => s.trim()).filter(Boolean);
      const widths = [...document.querySelectorAll('#run-widths input:checked')].map((i) => Number(i.value));
      const locale = document.querySelector('#run-locale').value;
      if (!routes.length || !widths.length) { toast('Нужны маршруты и ширины', true); return; }
      const mount = document.querySelector('#run-progress');
      mount.innerHTML = '<div class="job-line"><span class="spinner-sm"></span> подготовка…</div>';
      try {
        const { jobId, auditId } = await api(`/api/projects/${project.id}/inspector/run`, { method: 'POST', body: { routes, widths, locales: [locale], brand: 'sapun' } });
        pollJob(jobId, mount, () => { toast('Аудит готов'); loadAudit(project, auditId); });
      } catch (err) { mount.innerHTML = `<div class="notice notice-danger">${esc(err.message)}</div>`; }
    });

    api(`/api/projects/${project.id}/compare`).then(({ comparisons }) => {
      const latest = comparisons?.[0];
      if (!latest) return;
      const mount = document.querySelector('#cmp-progress');
      if (!mount) return;
      mount.innerHTML = `<div class="notice notice-ok">Последнее сравнение: <a href="${esc(latest.compare_url)}" target="_blank">открыть было / стало ↗</a> <span class="muted">${esc(latest.route)} · ${esc(fmtDate(latest.created_at))}</span></div>`;
    }).catch(() => {});

    document.querySelector('#cmp-run')?.addEventListener('click', async () => {
      const mount = document.querySelector('#cmp-progress');
      const before = document.querySelector('#cmp-before').value.trim();
      const after = document.querySelector('#cmp-after').value.trim();
      if (!after) { toast('Укажите адрес исправленной страницы', true); return; }
      mount.innerHTML = '<div class="job-line"><span class="spinner-sm"></span> снимаю обе версии…</div>';
      try {
        const { jobId } = await api(`/api/projects/${project.id}/compare`, { method: 'POST', body: { beforeUrl: before, afterUrl: after, locale: 'ru', route: '/ru/services' } });
        pollJob(jobId, mount, (result) => {
          mount.innerHTML = `<div class="notice notice-ok">Сравнение готово: <a href="${esc(result.compareUrl)}" target="_blank">открыть было / стало ↗</a>${result.errors?.length ? ` <span class="muted">(${esc(result.errors.join('; '))})</span>` : ''}</div>`;
        });
      } catch (err) { mount.innerHTML = `<div class="notice notice-danger">${esc(err.message)}</div>`; }
    });

    document.querySelector('#run-baseline')?.addEventListener('click', async () => {
      const mount = document.querySelector('#run-progress');
      mount.innerHTML = '<div class="job-line"><span class="spinner-sm"></span> снимаю baseline…</div>';
      try {
        const routes = String(document.querySelector('#run-routes').value || '').split('\n').map((s) => s.trim()).filter(Boolean);
        const { jobId } = await api(`/api/projects/${project.id}/baseline`, { method: 'POST', body: { kind: 'production_start', routes, widths: [1440, 390], locales: [document.querySelector('#run-locale').value] } });
        pollJob(jobId, mount, (r) => toast(`Baseline: ${r.saved} снимков`));
      } catch (err) { mount.innerHTML = `<div class="notice notice-danger">${esc(err.message)}</div>`; }
    });

    if (audits.length) {
      document.querySelector('#audit-list').innerHTML = `<div class="kicker muted" style="margin-bottom:8px">История</div><div class="chip-row">${audits.map((a) => `<button class="chip" data-audit="${esc(a.id)}">${fmtDate(a.createdAt)} · ${a.summary?.findings ?? '—'} замечаний</button>`).join('')}</div>`;
      document.querySelectorAll('[data-audit]').forEach((b) => b.addEventListener('click', () => loadAudit(project, b.dataset.audit)));
      loadAudit(project, audits[0].id);
    } else {
      document.querySelector('#audit-view').innerHTML = `<div class="empty-state"><h3>Аудит ещё не запускался</h3><p>Выберите маршруты и ширины, затем «Запустить аудит». Первый прогон read-only.</p></div>`;
    }
  }

  async function loadAudit(project, auditId) {
    const mount = document.querySelector('#audit-view');
    if (!mount) return;
    mount.innerHTML = '<div class="job-line"><span class="spinner-sm"></span> загрузка отчёта…</div>';
    try {
      const { audit, findings } = await api(`/api/projects/${project.id}/inspector/${auditId}`);
      S.audit = { audit, findings };
      renderFindings(mount);
    } catch (err) { mount.innerHTML = `<div class="notice notice-danger">${esc(err.message)}</div>`; }
  }

  function renderFindings(mount) {
    const { audit, findings } = S.audit;
    const counts = { defect: 0, deviation: 0, recommendation: 0 };
    for (const f of findings) counts[f.class] = (counts[f.class] || 0) + 1;
    const list = S.filter === 'all' ? findings : findings.filter((f) => f.class === S.filter);
    mount.innerHTML = `
      <div class="row-between" style="margin-bottom:10px">
        <div>
          <div class="kicker">Отчёт ${esc(audit.id)}</div>
          <p class="muted" style="margin:4px 0 0">${esc(audit.targetUrl)} · ${audit.matrix?.routes?.length || 0} маршрутов · ширины ${esc((audit.matrix?.widths || []).join(', '))} · axe ${audit.summary?.axeAvailable ? 'подключён' : 'недоступен'}</p>
        </div>
      </div>
      <div class="chip-row" style="margin-bottom:14px">
        <button class="chip" data-f="all" style="${S.filter === 'all' ? 'background:var(--ink);color:#fff' : ''}">Все · ${findings.length}</button>
        <button class="chip" data-f="defect" style="${S.filter === 'defect' ? 'background:var(--ink);color:#fff' : ''}">Дефекты · ${counts.defect}</button>
        <button class="chip" data-f="deviation" style="${S.filter === 'deviation' ? 'background:var(--ink);color:#fff' : ''}">Отклонения · ${counts.deviation}</button>
        <button class="chip" data-f="recommendation" style="${S.filter === 'recommendation' ? 'background:var(--ink);color:#fff' : ''}">Рекомендации · ${counts.recommendation}</button>
      </div>
      ${list.length ? `<div class="finding-list">${list.map(findingRow).join('')}</div>` : '<div class="empty-state"><h3>Чисто</h3><p>В этой категории замечаний нет.</p></div>'}
    `;
    mount.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => { S.filter = b.dataset.f; renderFindings(mount); }));
    mount.querySelectorAll('[data-finding]').forEach((el) => {
      el.querySelector('[data-crop]')?.addEventListener('click', () => {
        const item = el.querySelector('.finding-crop');
        if (item) { item.hidden = !item.hidden; return; }
        const f = S.audit.findings.find((x) => x.id === el.dataset.finding);
        if (f?.crop) {
          const img = document.createElement('div');
          img.className = 'finding-crop';
          img.innerHTML = `<img src="${esc(f.crop.replace(/^.*\/media\//, '/media/'))}" alt="Доказательство" loading="lazy">`;
          el.append(img);
        } else {
          toast('Для этого замечания кроп не снят', true);
        }
      });
      el.querySelector('[data-accept]')?.addEventListener('click', () => decide(el.dataset.finding, 'accepted', el));
      el.querySelector('[data-dismiss]')?.addEventListener('click', () => decide(el.dataset.finding, 'dismissed', el));
    });
  }

  function findingRow(f) {
    const cropPath = f.crop ? f.crop.replace(/^.*\/media\//, '/media/') : '';
    return `<article class="finding" data-finding="${esc(f.id)}">
      <div class="finding-head">
        ${badge(classLabel[f.class] || f.class, classTone(f.class))}
        <span class="mono finding-rule">${esc(f.rule)}</span>
        <span class="muted">${esc(f.route)} · ${f.viewport}px · ${esc(f.locale)}</span>
        ${f.blocking ? badge('блокирующее', 'danger') : ''}
        <span class="finding-status">${esc(f.status === 'open' ? 'новое' : f.status === 'accepted' ? 'принято' : 'отклонено')}</span>
      </div>
      <p class="finding-reason">${esc(f.reason)}</p>
      ${f.selector ? `<div class="mono finding-selector">${esc(f.selector)}</div>` : ''}
      <div class="row-gap">
        <button class="btn btn-ghost btn-sm" data-crop>${cropPath ? 'Доказательство' : 'Без кропа'}</button>
        <button class="btn btn-ghost btn-sm" data-accept>Принять</button>
        <button class="btn btn-ghost btn-sm" data-dismiss>Отклонить</button>
      </div>
    </article>`;
  }

  async function decide(id, status, el) {
    try {
      await api(`/api/engine/findings/${id}`, { method: 'PATCH', body: { status } });
      const f = S.audit.findings.find((x) => x.id === id);
      if (f) f.status = status;
      el.querySelector('.finding-status').textContent = status === 'accepted' ? 'принято' : 'отклонено';
      toast(status === 'accepted' ? 'Замечание принято' : 'Замечание отклонено');
    } catch (err) { toast(err.message, true); }
  }

  /* ---------------- library ---------------- */


  /* ---------------- professional gallery ---------------- */

  function proStatusBadge(decision) {
    if (decision === 'approved') return '<span class="pro-badge is-approved">утверждено</span>';
    if (decision === 'rejected') return '<span class="pro-badge is-rejected">отклонено</span>';
    return '<span class="pro-badge">не рассмотрено</span>';
  }

  function proCard(v, catTitle) {
    const shot = v.shotDesktop || v.shotMobile;
    return `<article class="pro-card" data-cat="${esc(v.category || '')}" data-source="${esc(v.collection || '')}" data-style="${esc(v.style || '')}" data-id="${esc(v.id)}">
      <div class="pro-shot">
        <a href="/api/engine/professional/${esc(v.id)}/view" target="_blank" rel="noopener" title="Открыть в полном размере">
          ${shot ? `<img src="${esc(shot)}" alt="${esc(v.title)}" loading="lazy" data-1440="${esc(v.shotDesktop || '')}" data-390="${esc(v.shotMobile || '')}">` : '<div class="pro-shot-empty">снимок ещё не снят</div>'}
        </a>
        <div class="pro-shot-tabs">
          <button type="button" data-shot="1440" class="is-active">1440</button>
          <button type="button" data-shot="390"${v.shotMobile ? '' : ' disabled'}>390</button>
        </div>
      </div>
      <div class="pro-body">
        <div class="pro-top"><span class="pro-cat">${esc(v.collectionName || catTitle)}</span>${proStatusBadge(v.decision)}</div>
        <h4 class="pro-title">${esc(v.title)}</h4>
        <p class="pro-notes">${esc(v.notes || '')}</p>
        <a class="pro-src" href="${esc(v.source?.url || '#')}" target="_blank" rel="noopener">${esc(v.source?.label || 'источник')} · ${esc(v.source?.license || '')} ↗</a>
        <div class="pro-actions">
          <button class="btn btn-ghost btn-sm" data-open>Открыть</button>
          <button class="btn btn-ghost btn-sm" data-cmp>Сравнить</button>
          <button class="btn btn-sm" data-approve>Утвердить</button>
          <button class="btn btn-ghost btn-sm" data-reject>Отклонить</button>
        </div>
      </div>
    </article>`;
  }


  /* ---------------- discovery & approved reuse ---------------- */


  function discoveredCards(items) {
    if (!items.length) return '<p class="muted small" style="margin:0">Пока ничего не найдено.</p>';
    return `<div class="pro-grid" style="padding:18px">${items.map((d) => `<article class="pro-card">
      <a class="pro-shot" href="${esc(d.kind === 'app' ? (d.previewUrl || '#') : `${S.isolated || ''}/${d.id}/index.html`)}" target="_blank" rel="noopener">
        ${d.shots?.desktop ? `<img src="${esc(d.shots.desktop)}" alt="${esc(d.title)}" loading="lazy">` : '<div class="pro-shot-empty">нет снимка</div>'}
      </a>
      <div class="pro-body">
        <div class="pro-top"><span class="pro-cat">${esc(d.source?.label)}${d.kind === 'app' ? ` · ${esc(d.framework || 'сборка')}` : ''}</span><span class="pro-badge">${esc(d.source?.license)}</span></div>
        <h4 class="pro-title">${esc(d.title)}</h4>
        <p class="pro-notes">${esc(d.reason || d.meta || '')}</p>
        <a class="pro-src" href="${esc(d.source?.url || '#')}" target="_blank" rel="noopener">исходный шаблон ↗</a>
        <div class="pro-actions">
          <button class="btn btn-ghost btn-sm" data-disc-open="${esc(d.id)}" data-app="${d.kind === 'app' ? '1' : ''}" data-url="${esc(d.previewUrl || '')}">Открыть</button>
          <button class="btn btn-ghost btn-sm" data-disc-compose="${esc(d.id)}" data-title="${esc(d.title)}">Адаптировать</button>
          <a class="btn btn-ghost btn-sm" href="${esc(d.shots?.mobile || d.shots?.desktop || '#')}" target="_blank" rel="noopener">Mobile</a>
        </div>
      </div>
    </article>`).join('')}</div>`;
  }


  async function openCompose(id, title) {
    let data;
    try { data = await api(`/api/engine/discovered/${encodeURIComponent(id)}/slots`); }
    catch (err) { alert(err.message); return; }
    const slots = data.slots || [];
    if (!slots.length) { alert('У этого шаблона не найдено текстовых слотов'); return; }
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(20,20,15,.45);z-index:80;display:flex;align-items:center;justify-content:center;padding:24px';
    const rows = slots.map((s, i) => `<label style="display:block;margin:0 0 10px">
      <span class="muted small" style="display:block;margin-bottom:3px">${esc(s.kind || s.tag)} · ${esc(s.file || '')}</span>
      <input data-slot="${esc(s.id ?? s.index)}" placeholder="${esc(s.text)}" style="width:100%;padding:7px 9px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg)">
    </label>`).join('');
    overlay.innerHTML = `<div style="background:var(--panel);color:var(--fg);border:1px solid var(--line);border-radius:12px;max-width:720px;width:100%;max-height:86vh;display:flex;flex-direction:column">
      <div style="padding:16px 18px;border-bottom:1px solid var(--line)"><strong>${esc(title || id)}</strong><div class="muted small">${slots.length} слотов · пустое поле оставляет исходный текст</div></div>
      <div style="padding:16px 18px;overflow:auto">${rows}</div>
      <div style="padding:12px 18px;border-top:1px solid var(--line);display:flex;gap:8px;align-items:center">
        <button class="btn btn-sm" id="compose-run">Собрать</button>
        <button class="btn btn-ghost btn-sm" id="compose-cancel">Отмена</button>
        <span class="muted small" id="compose-status"></span>
      </div>
    </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('#compose-cancel').addEventListener('click', () => overlay.remove());
    overlay.querySelector('#compose-run').addEventListener('click', async () => {
      const content = {};
      overlay.querySelectorAll('[data-slot]').forEach((inp) => { if (inp.value.trim()) content[inp.dataset.slot] = inp.value.trim(); });
      if (!Object.keys(content).length) { overlay.querySelector('#compose-status').textContent = 'заполните хотя бы одно поле'; return; }
      const status = overlay.querySelector('#compose-status');
      status.innerHTML = '<span class="spinner-sm"></span> сборка…';
      try {
        const res = await api(`/api/engine/discovered/${encodeURIComponent(id)}/compose`, { method: 'POST', body: { content } });
        const ok = res.verification ? res.verification.ok : true;
        const target = res.absoluteUrl || `${S.isolated || ''}${res.url}`;
        status.innerHTML = `${res.applied} из ${res.slots} · ${ok ? 'проверка пройдена' : 'есть замечания'} · <a href="${esc(target)}" target="_blank" rel="noopener">открыть</a>`;
      } catch (err) { status.textContent = err.message; }
    });
  }

  function wireDiscoveredActions(mount) {
    mount.querySelectorAll('[data-disc-compose]').forEach((b) => b.addEventListener('click', () => openCompose(b.dataset.discCompose, b.dataset.title)));
    mount.querySelectorAll('[data-disc-open]').forEach((b) => b.addEventListener('click', () => {
      const url = b.dataset.app ? b.dataset.url : `${S.isolated || ''}/${encodeURIComponent(b.dataset.discOpen)}/index.html`;
      window.open(url, '_blank');
    }));
  }

  function researchResults(brief, job) {
    const result = job?.result;
    const head = (count) => `<div class="row-between" style="padding:14px 18px 0">
        <div class="kicker muted">Результаты текущего запроса · ${esc(brief.length > 120 ? `${brief.slice(0, 117)}…` : brief)}</div>
        <span class="muted small">${count} шт.</span>
      </div>`;
    if (job?.status === 'error' || !result) {
      return `${head(0)}<div style="padding:14px 18px"><div class="notice notice-danger">Поиск не завершён: ${esc(job?.error || 'нет результата')}</div></div>`;
    }
    const imported = Array.isArray(result.imported) ? result.imported : [];
    const ok = imported.filter((i) => i && !i.error);
    const failed = imported.filter((i) => i && i.error);
    const picks = Array.isArray(result.picks) ? result.picks : [];
    if (!picks.length) {
      return `${head(0)}<div style="padding:14px 18px"><div class="notice">По этому запросу подходящих дизайнов не найдено. Проверено ${esc(String(result.poolSize ?? 0))} кандидатов в источниках. Уточните задачу или добавьте источник в библиотеку.</div></div>`;
    }
    if (!ok.length) {
      const reasons = failed.map((i) => `${i.title || i.name || i.id}: ${i.error}`).join('; ');
      return `${head(0)}<div style="padding:14px 18px"><div class="notice notice-danger">Подходящие кандидаты найдены, но ни один не удалось подготовить. ${esc(reasons)}</div></div>`;
    }
    const failedNote = failed.length
      ? `<div style="padding:0 18px 14px"><div class="notice">Не удалось подготовить: ${esc(failed.map((i) => `${i.title || i.name || i.id} — ${i.error}`).join('; '))}</div></div>`
      : '';
    return `${head(ok.length)}${discoveredCards(ok)}${failedNote}`;
  }

  function renderResearchResults(brief, job) {
    const mount = document.querySelector('#disc-results');
    if (!mount) return;
    mount.innerHTML = researchResults(brief, job);
    wireDiscoveredActions(mount);
  }

  async function renderDiscovered() {
    const mount = document.querySelector('#disc-found');
    if (!mount) return;
    try {
      if (!S.isolated) { try { S.isolated = (await api('/api/engine/research/status')).isolatedOrigin; } catch { /* без изоляции ссылки не строим */ } }
      const { items } = await api('/api/engine/discovered');
      mount.innerHTML = `<div class="row-between" style="padding:14px 18px 0">
          <div class="kicker muted">Ранее найденные шаблоны · архив</div>
          <span class="muted small">${items.length} шт.</span>
        </div>${discoveredCards(items)}`;
      wireDiscoveredActions(mount);
    } catch (err) { mount.innerHTML = `<div class="notice notice-danger">${esc(err.message)}</div>`; }
  }

  async function runResearch(brief) {
    const out = document.querySelector('#disc-result');
    const status = document.querySelector('#disc-status');
    const results = document.querySelector('#disc-results');
    const btn = document.querySelector('#disc-research');
    btn.disabled = true;
    out.innerHTML = '<div class="job-line"><span class="spinner-sm"></span> агент читает задачу…</div>';
    if (results) results.innerHTML = '';
    status.textContent = 'идёт поиск…';
    try {
      const { jobId } = await api('/api/engine/research', { method: 'POST', body: { brief, limit: 3 } });
      const job = await pollJob(jobId, out, () => {});
      renderResearchResults(brief, job);
      await renderDiscovered();
      if (job.status === 'error') status.textContent = 'поиск не удался';
      else if (!job.result?.picks?.length) status.textContent = 'подходящих дизайнов не найдено';
      else {
        const ok = (job.result.imported || []).filter((i) => !i.error).length;
        status.textContent = ok ? `найдено ${ok} из ${job.result.poolSize ?? 0}` : 'кандидаты найдены, но не подготовлены';
      }
    } catch (err) {
      out.innerHTML = `<div class="notice notice-danger">${esc(err.message)}</div>`;
      status.textContent = 'поиск не удался';
    } finally { btn.disabled = false; }
  }

  function discoverPanel() {
    return `<section class="panel" id="discover">
      <div class="row-between" style="padding:16px 18px;border-bottom:1px solid var(--line)">
        <div>
          <div class="kicker muted">Поиск дизайна · каталог 42 + Free Template Registry</div>
          <h3 style="margin:6px 0 0;font-size:20px">Подбор под задачу</h3>
          <p class="pro-lede">Опишите задачу — студия покажет источники с доступным кодом и лицензией, подходящие композиции и чего в библиотеке не хватает.</p>
        </div>
      </div>
      <div style="padding:14px 18px;border-bottom:1px solid var(--line)">
        <textarea id="disc-brief" rows="3" style="width:100%;font:inherit;padding:10px 12px;border:1px solid var(--line-strong);border-radius:8px" placeholder="Например: страница услуг — первый экран, три этапа, преимущества и четыре тарифа"></textarea>
        <div class="chip-row" style="margin-top:10px">
          <button class="btn btn-sm" id="disc-go">Найти в библиотеке</button>
          <button class="btn btn-sm btn-ghost" id="disc-research">Найти новые дизайны в источниках</button>
          <span class="muted small" id="disc-status"></span>
        </div>
      </div>
      <div id="disc-result"></div>
      <div id="disc-results"><p class="muted small" style="padding:14px 18px;margin:0">Результаты текущего запроса появятся здесь после поиска.</p></div>
      <div id="disc-found" style="border-top:1px solid var(--line)"></div>
      <div id="disc-approved" style="padding:14px 18px;border-top:1px solid var(--line)"></div>
    </section>`;
  }

  function discResult(d) {
    const src = d.sources.map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.name)}</a> · ${esc(s.license)} · ${esc(s.matched.join(', '))}<br><span class="muted small">${esc(s.note || '')}</span></li>`).join('');
    const refs = d.references.map((r) => `<li>${esc(r.name)} — только вдохновение, код не переносится</li>`).join('');
    const vars = d.variants.slice(0, 12).map((v) => `<button class="chip" data-open-variant="${esc(v.id)}">${esc(v.title)}</button>`).join('');
    return `<div style="padding:14px 18px">
      <div class="kicker muted">Категории</div>
      <div class="chip-row" style="margin:6px 0 14px">${d.categories.map((c) => `<span class="chip">${esc(c)}</span>`).join('') || '<span class="muted small">не распознаны</span>'}</div>
      <div class="kicker muted">Источники с кодом</div>
      <ol style="margin:8px 0 14px;padding-left:18px">${src || '<li class="muted">нет подходящих</li>'}</ol>
      ${refs ? `<div class="kicker muted">Визуальные референсы</div><ul style="margin:8px 0 14px;padding-left:18px;color:var(--muted)">${refs}</ul>` : ''}
      <div class="kicker muted">Композиции в библиотеке</div>
      <div class="chip-row" style="margin:8px 0 10px">${vars || '<span class="muted small">нет</span>'}</div>
      ${d.gaps.length ? `<div class="notice">Не хватает утверждённых композиций: ${d.gaps.map(esc).join(', ')}. Нужен новый источник или новая приёмка.</div>` : ''}
    </div>`;
  }

  async function renderApproved() {
    const mount = document.querySelector('#disc-approved');
    if (!mount) return;
    try {
      const { items } = await api('/api/engine/approved');
      if (!items.length) {
        mount.innerHTML = `<div class="kicker muted">Утверждённые композиции</div><p class="muted small" style="margin:6px 0 0">Пока нет. Утверждение делает владелец кнопкой «Утвердить» на карточке.</p>`;
        return;
      }
      mount.innerHTML = `<div class="kicker muted">Утверждённые композиции</div>
        <div class="chip-row" style="margin-top:8px">${items.map((i) => `<button class="chip" data-compose="${esc(i.id)}">${esc(i.title)} · собрать</button>`).join('')}</div>`;
      mount.querySelectorAll('[data-compose]').forEach((b) => b.addEventListener('click', () => composeDialog(b.dataset.compose)));
    } catch (err) { mount.innerHTML = `<div class="notice notice-danger">${esc(err.message)}</div>`; }
  }

  async function composeDialog(id) {
    const mount = document.querySelector('#disc-approved');
    const { slots } = await api(`/api/engine/approved/${encodeURIComponent(id)}/slots`);
    mount.innerHTML = `<div class="kicker muted">Сборка утверждённой композиции · ${esc(id)}</div>
      <p class="muted small" style="margin:6px 0 10px">Замените текст в слотах. Вёрстка, отступы и типографика не меняются.</p>
      <div style="display:grid;gap:8px;max-height:320px;overflow:auto;padding-right:6px">
        ${slots.map((s) => `<label style="display:grid;gap:3px"><span class="muted small">${esc(s.tag)} · слот ${s.i}</span>
          <input data-slot="${s.i}" value="${esc(s.text)}" style="font:inherit;padding:6px 9px;border:1px solid var(--line-strong);border-radius:6px"></label>`).join('')}
      </div>
      <div class="chip-row" style="margin-top:10px"><button class="btn btn-sm" id="compose-go">Собрать и открыть</button><span class="muted small" id="compose-msg"></span></div>`;
    mount.querySelector('#compose-go').addEventListener('click', async () => {
      const content = {};
      mount.querySelectorAll('[data-slot]').forEach((i) => { content[i.dataset.slot] = i.value; });
      const msg = mount.querySelector('#compose-msg');
      msg.textContent = 'собираю…';
      try {
        const res = await api(`/api/engine/approved/${encodeURIComponent(id)}/compose`, { method: 'POST', body: { content } });
        msg.textContent = `готово: ${res.applied} из ${res.slots} слотов`;
        window.open(res.url, '_blank');
      } catch (err) { msg.textContent = err.message; }
    });
  }

  function wireDiscover() {
    document.querySelector('#disc-research')?.addEventListener('click', () => {
      const brief = document.querySelector('#disc-brief').value.trim();
      if (!brief) { document.querySelector('#disc-status').textContent = 'опишите задачу'; return; }
      runResearch(brief);
    });

    document.querySelector('#disc-go')?.addEventListener('click', async () => {
      const brief = document.querySelector('#disc-brief').value.trim();
      const status = document.querySelector('#disc-status');
      const out = document.querySelector('#disc-result');
      if (!brief) { status.textContent = 'опишите задачу'; return; }
      status.textContent = 'ищу…';
      try {
        const d = await api('/api/engine/discover', { method: 'POST', body: { brief } });
        out.innerHTML = discResult(d);
        status.textContent = `${d.sources.length} источников · ${d.variants.length} композиций`;
        out.querySelectorAll('[data-open-variant]').forEach((b) => b.addEventListener('click', () => window.open(`/api/engine/professional/${encodeURIComponent(b.dataset.openVariant)}/view`, '_blank')));
      } catch (err) { out.innerHTML = `<div class="notice notice-danger">${esc(err.message)}</div>`; status.textContent = ''; }
    });
    renderApproved();
    renderDiscovered();
  }

  function proGallery(pro) {
    const cats = pro.categories || [];
    const total = cats.reduce((n, c) => n + c.variants.length, 0);
    const chips = [`<button class="chip is-active" data-cat="all">Все <span class="pro-chip-count">${total}</span></button>`]
      .concat(cats.map((c) => `<button class="chip" data-cat="${esc(c.category)}">${esc(c.title)} <span class="pro-chip-count">${c.variants.length}</span></button>`)).join('');
    const cols = pro.collections || [];
    const srcChips = [`<button class="chip is-active" data-source="all">Все источники</button>`]
      .concat(cols.map((c) => `<button class="chip" data-source="${esc(c.id)}">${esc(c.name)} <span class="pro-chip-count">${cats.reduce((n, cat) => n + cat.variants.filter((v) => v.collection === c.id).length, 0)}</span></button>`)).join('');
    const styleNames = { editorial: 'Редакционный', corporate: 'Корпоративный', minimal: 'Минимальный', bold: 'Контрастный' };
    const stChips = [`<button class="chip is-active" data-style="all">Любой стиль</button>`]
      .concat((pro.styles || []).map((st) => `<button class="chip" data-style="${esc(st.id)}">${esc(styleNames[st.id] || st.name)}</button>`)).join('');
    const cards = cats.map((c) => c.variants.map((v) => proCard({ ...v, category: c.category }, c.title)).join('')).join('');
    const sources = (pro.sources || []).map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.label)}</a> · ${esc(s.license)}${s.category ? ` · ${esc(s.category)}` : ''}</li>`).join('');
    return `<section class="panel" id="pro-gallery">
      <div class="row-between" style="padding:16px 18px;border-bottom:1px solid var(--line)">
        <div>
          <div class="kicker muted">Профессиональные композиции · открытый исходный код</div>
          <h3 style="margin:6px 0 0;font-size:20px">Библиотека дизайна</h3>
          <p class="pro-lede">Открытый исходный код, реальные снимки desktop и mobile. Утверждает только владелец.</p>
        </div>
        <button class="btn btn-ghost btn-sm" id="pro-add-toggle">Добавить источник</button>
      </div>
      <div class="chip-row" id="pro-filters" style="padding:12px 18px 6px;border-bottom:1px solid transparent">${chips}</div>
      <div class="pro-filter-row"><span class="pro-filter-label">Источник</span><div class="chip-row" id="pro-sources">${srcChips}</div></div>
      <div class="pro-filter-row"><span class="pro-filter-label">Стиль</span><div class="chip-row" id="pro-styles">${stChips}</div></div>
      <form id="pro-add" class="pro-add" hidden>
        <label>Адрес источника<input name="url" type="url" placeholder="https://…" required></label>
        <label>Название<input name="label" type="text" placeholder="Например, Tailwind UI · Pricing" required></label>
        <label>Лицензия<input name="license" type="text" placeholder="MIT / CC BY / платно"></label>
        <label>Категория<select name="category">${cats.map((c) => `<option value="${esc(c.category)}">${esc(c.title)}</option>`).join('')}</select></label>
        <label class="pro-add-note">Заметка<input name="note" type="text" placeholder="Что именно нравится"></label>
        <div class="pro-add-actions"><button class="btn btn-sm" type="submit">Сохранить</button><span class="muted small" id="pro-add-msg"></span></div>
      </form>
      <div class="pro-grid" id="pro-grid">${cards || '<div class="empty-state"><h3>Библиотека пуста</h3></div>'}</div>
      <div class="pro-compare" id="pro-compare" hidden>
        <span id="pro-compare-count">Выбрано 0</span>
        <button class="btn btn-sm" id="pro-compare-go">Сравнить выбранные</button>
        <button class="btn btn-ghost btn-sm" id="pro-compare-reset">Сбросить</button>
      </div>
      <div class="pro-sources">
        <div class="kicker muted">Источники</div>
        <ul>${sources || '<li class="muted">Пока не добавлены</li>'}</ul>
      </div>
    </section>`;
  }

  function wirePro(project) {
    S.proCompare = S.proCompare || [];
    const grid = document.querySelector('#pro-grid');
    if (!grid) return;

    S.proFilter = S.proFilter || { cat: 'all', source: 'all', style: 'all' };
    const applyFilters = () => {
      grid.querySelectorAll('.pro-card').forEach((card) => {
        const ok = (S.proFilter.cat === 'all' || card.dataset.cat === S.proFilter.cat)
          && (S.proFilter.source === 'all' || card.dataset.source === S.proFilter.source)
          && (S.proFilter.style === 'all' || card.dataset.style === S.proFilter.style);
        card.style.display = ok ? '' : 'none';
      });
    };
    const wireGroup = (sel, key, attr) => {
      document.querySelectorAll(`${sel} .chip`).forEach((chip) => chip.addEventListener('click', () => {
        document.querySelectorAll(`${sel} .chip`).forEach((c) => c.classList.toggle('is-active', c === chip));
        S.proFilter[key] = chip.dataset[attr];
        applyFilters();
      }));
    };
    wireGroup('#pro-filters', 'cat', 'cat');
    wireGroup('#pro-sources', 'source', 'source');
    wireGroup('#pro-styles', 'style', 'style');
    applyFilters();

    document.querySelector('#pro-add-toggle')?.addEventListener('click', () => {
      const form = document.querySelector('#pro-add');
      form.hidden = !form.hidden;
    });

    document.querySelector('#pro-add')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const fd = new FormData(form);
      const msg = form.querySelector('#pro-add-msg');
      msg.textContent = 'сохраняю…';
      try {
        await api('/api/engine/professional/sources', { method: 'POST', body: Object.fromEntries(fd.entries()) });
        toast('Источник добавлен');
        renderLibrary(project);
      } catch (err) { msg.textContent = err.message; }
    });

    const syncCompare = () => {
      const bar = document.querySelector('#pro-compare');
      const n = S.proCompare.length;
      bar.hidden = n === 0;
      bar.querySelector('#pro-compare-count').textContent = `Выбрано ${n} из 2`;
      bar.querySelector('#pro-compare-go').disabled = n !== 2;
      grid.querySelectorAll('.pro-card').forEach((c) => c.classList.toggle('is-compared', S.proCompare.includes(c.dataset.id)));
    };

    grid.querySelectorAll('.pro-card').forEach((card) => {
      const id = card.dataset.id;
      card.querySelectorAll('[data-shot]').forEach((btn) => btn.addEventListener('click', (e) => {
        e.preventDefault();
        const img = card.querySelector('.pro-shot img');
        const src = img?.dataset[btn.dataset.shot];
        if (!src) return;
        img.src = src;
        card.querySelectorAll('[data-shot]').forEach((b) => b.classList.toggle('is-active', b === btn));
      }));
      card.querySelector('[data-open]').addEventListener('click', () => window.open(`/api/engine/professional/${encodeURIComponent(id)}/view`, '_blank'));
      card.querySelector('[data-cmp]').addEventListener('click', () => {
        const i = S.proCompare.indexOf(id);
        if (i >= 0) S.proCompare.splice(i, 1);
        else if (S.proCompare.length < 2) S.proCompare.push(id);
        else S.proCompare = [S.proCompare[1], id];
        syncCompare();
      });
      card.querySelector('[data-approve]').addEventListener('click', async () => {
        if (!confirm('Утвердить этот вариант? Решение фиксируется за владельцем.')) return;
        try { await api(`/api/engine/professional/${encodeURIComponent(id)}/decide`, { method: 'POST', body: { decision: 'approved' } }); toast('Вариант утверждён'); renderLibrary(project); }
        catch (err) { toast(err.message, true); }
      });
      card.querySelector('[data-reject]').addEventListener('click', async () => {
        try { await api(`/api/engine/professional/${encodeURIComponent(id)}/decide`, { method: 'POST', body: { decision: 'rejected' } }); toast('Вариант отклонён'); renderLibrary(project); }
        catch (err) { toast(err.message, true); }
      });
    });

    document.querySelector('#pro-compare-go')?.addEventListener('click', () => {
      if (S.proCompare.length !== 2) { toast('Выберите два варианта', true); return; }
      window.open(`/api/engine/professional/compare?a=${encodeURIComponent(S.proCompare[0])}&b=${encodeURIComponent(S.proCompare[1])}`, '_blank');
    });
    document.querySelector('#pro-compare-reset')?.addEventListener('click', () => { S.proCompare = []; syncCompare(); });
    syncCompare();
  }

  async function renderLibrary(project) {
    setMain('<div class="job-line"><span class="spinner-sm"></span> библиотека…</div>');
    let data;
    try { data = await api('/api/engine/library?brand=sapun'); }
    catch (err) { setMain(`<div class="empty-state"><h3>Библиотека недоступна</h3><p>${esc(err.message)}</p></div>`); return; }
    S.lib = data;
    let pro = { categories: [], sources: [] };
    try { pro = await api('/api/engine/professional'); } catch { /* gallery is optional */ }
    S.pro = pro;

    setShell(project, 'library', `
      ${discoverPanel()}
      ${proGallery(pro)}
      <div class="row-between" style="margin:28px 0 12px">
        <div class="kicker muted">Компоненты SAPUN · ёмкость и хеши. Демонстрационные, не утверждены владельцем.</div>
        <button class="btn btn-ghost btn-sm" id="verify-lib">Проверить хеши</button>
      </div>
      <div id="verify-result"></div>
      ${sharedBanner(data.shared)}
      <div class="card-grid">${data.items.map(libCard).join('')}</div>
      <div id="lib-preview" style="margin-top:20px"></div>
    `);
    wirePro(project);
    wireDiscover();

    document.querySelector('#approve-shared')?.addEventListener('click', async () => {
      if (!confirm('Зафиксировать текущие общие токены и базовые стили как утверждённые? Любое последующее изменение потребует нового утверждения.')) return;
      try {
        await api('/api/engine/library/brand/sapun/approve-shared', { method: 'POST', body: {} });
        toast('Общие токены и стили утверждены');
        renderLibrary(project);
      } catch (err) { toast(err.message, true); }
    });

    document.querySelector('#verify-lib').addEventListener('click', async () => {
      try {
        const res = await api('/api/engine/library/verify?brand=sapun');
        document.querySelector('#verify-result').innerHTML = `<div class="notice ${res.ok ? 'notice-ok' : 'notice-danger'}">
          ${res.ok ? 'Все утверждённые компоненты совпадают с зафиксированными хешами.' : 'Обнаружены расхождения.'}
          ${res.items.filter((i) => !i.ok).map((i) => `<div class="mono">${esc(i.item)}: ${esc((i.problems || []).map((p) => `${p.file} — ${p.problem}`).join('; '))}</div>`).join('')}
        </div>`;
      } catch (err) { toast(err.message, true); }
    });

    document.querySelectorAll('[data-preview]').forEach((b) => b.addEventListener('click', () => {
      const item = data.items.find((i) => i.id === b.dataset.preview);
      const mount = document.querySelector('#lib-preview');
      mount.innerHTML = `<section class="panel">
        <div class="row-between" style="padding:12px 16px;border-bottom:1px solid var(--line)">
          <strong>${esc(item.slug)}</strong>
          <div class="chip-row">
            <button class="chip" data-w="1440">1440</button>
            <button class="chip" data-w="390">390</button>
            <button class="chip" data-w="320">320</button>
            <button class="btn btn-ghost btn-sm" data-close>Закрыть</button>
          </div>
        </div>
        <iframe id="lib-frame" src="/api/engine/library/items/${esc(item.id)}/preview" style="width:100%;height:60vh;border:0;background:#fff"></iframe>
      </section>`;
      mount.querySelector('[data-close]').addEventListener('click', () => { mount.innerHTML = ''; });
      mount.querySelectorAll('[data-w]').forEach((w) => w.addEventListener('click', () => {
        mount.querySelector('#lib-frame').style.width = `${w.dataset.w}px`;
        mount.querySelector('#lib-frame').style.margin = '0 auto';
        mount.querySelector('#lib-frame').style.display = 'block';
      }));
      mount.scrollIntoView({ behavior: 'smooth' });
    }));

    document.querySelectorAll('[data-test-approve]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Тестовое утверждение: компонент фиксируется для проверки, но НЕ считается утверждённым владельцем и не попадает в утверждённую сборку. Продолжить?')) return;
      try {
        await api(`/api/library/items/${b.dataset.testApprove}/approve`, { method: 'POST', body: { kind: 'test' } });
        toast('Зафиксировано тестовое утверждение');
        renderLibrary(project);
      } catch (err) { toast(err.message, true); }
    }));

    document.querySelectorAll('[data-owner-approve]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Утверждение владельцем: фиксируются хеши всех файлов и общие токены бренда. Любое последующее изменение потребует нового утверждения. Подтвердить?')) return;
      try {
        await api(`/api/library/items/${b.dataset.ownerApprove}/approve`, { method: 'POST', body: { kind: 'owner' } });
        toast('Компонент утверждён владельцем');
        renderLibrary(project);
      } catch (err) { toast(err.message, true); }
    }));

    document.querySelectorAll('[data-approve-legacy]').forEach((b) => b.addEventListener('click', async () => {
      try {
        await api(`/api/library/items/${b.dataset.approveLegacy}/approve`, { method: 'POST', body: {} });
        toast('Компонент утверждён');
        renderLibrary(project);
      } catch (err) { toast(err.message, true); }
    }));
  }

  function sharedBanner(shared) {
    if (!shared) return '';
    if (shared.ok) {
      return `<div class="notice notice-ok">Общие токены, базовые стили и стили секций зафиксированы ${shared.recordedAt ? fmtDate(shared.recordedAt) : ''}.${shared.stackDrift?.length ? ` Изменён стек рендеринга: ${esc(shared.stackDrift.map((d) => `${d.key} ${d.expected}→${d.actual}`).join(', '))}` : ''}</div>`;
    }
    const problems = (shared.problems || []).map((p) => `${p.file} — ${p.problem}`).join('; ');
    return `<div class="notice notice-warn">
      <strong>Общие токены и стили не утверждены.</strong> Пока они не зафиксированы, утверждённая сборка недоступна: изменение base.css или brand.json меняет вид всех компонентов.
      ${problems ? `<div class="mono" style="margin-top:6px">${esc(problems)}</div>` : ''}
      <div style="margin-top:8px"><button class="btn btn-ghost btn-sm" id="approve-shared">Зафиксировать общие токены и стили</button></div>
    </div>`;
  }

  function libCard(item) {
    const status = item.status === 'approved' ? badge('утверждён владельцем', 'ok')
      : item.status === 'test' ? badge('тестовое утверждение', 'warn')
      : item.status === 'drift' ? badge('изменён после утверждения', 'danger')
      : badge('черновик', 'warn');
    const m = item.manifest || {};
    const slots = Object.keys(m.slots || {}).length;
    const variants = (m.variants || []).map((v) => v.id);
    const approved = item.status === 'approved';
    const testOnly = item.status === 'test';
    return `<article class="panel panel-pad lib-card">
      <div class="row-between"><div class="kicker muted">${esc(item.kind)}</div>${status}</div>
      <h3 style="margin:8px 0 4px">${esc(m.title || item.slug)}</h3>
      <p class="muted" style="margin:0 0 10px">${slots} слотов · ${variants.length} варианта · v${item.version} · <span class="mono">${esc((item.contentHash || '').slice(0, 10))}</span></p>
      ${variants.length ? `<div class="chip-row" style="margin-bottom:10px">${variants.map((v) => `<span class="badge">${esc(v)}</span>`).join('')}</div>` : ''}
      ${testOnly ? '<p class="muted" style="margin:0 0 10px">Проверено на стенде, но не утверждено владельцем: в утверждённую сборку не попадает.</p>' : ''}
      <div class="row-gap">
        <button class="btn btn-ghost btn-sm" data-preview="${esc(item.id)}">Предпросмотр</button>
        <button class="btn btn-ghost btn-sm" data-test-approve="${esc(item.id)}" ${approved ? 'disabled' : ''}>Тестовое утверждение</button>
        <button class="btn ${approved ? 'btn-ghost' : 'btn-accent'} btn-sm" data-owner-approve="${esc(item.id)}" ${approved ? 'disabled' : ''}>${approved ? 'Утверждён владельцем' : 'Утвердить как владелец'}</button>
      </div>
      ${m.source?.references?.length ? `<p class="muted" style="margin:10px 0 0;font-size:12px">Референсы: ${m.source.references.map((r) => esc(r.label)).join(' · ')}</p>` : ''}
    </article>`;
  }

  /* ---------------- composition ---------------- */

  async function renderComposition(project) {
    setMain('<div class="job-line"><span class="spinner-sm"></span> композиция…</div>');
    let data;
    try { data = await api(`/api/projects/${project.id}/composition`); }
    catch (err) { setMain(`<div class="empty-state"><h3>Композиция недоступна</h3><p>${esc(err.message)}</p></div>`); return; }
    let plans = [];
    try { plans = (await api(`/api/projects/${project.id}/composition/plans`)).plans || []; } catch { plans = []; }

    setShell(project, 'composition', `
      <div class="kicker muted" style="margin-bottom:10px">Layout Engine выбирает композицию по фактическому содержанию и подтверждает пригодность измерением в браузере. Если ничего не подходит — честный NO_FIT.</div>
      <section class="panel panel-pad">
        <div class="grid-2">
          <label>Содержание<select class="input" id="comp-content">${data.content.map((c) => `<option value="${esc(c.id)}">${esc(c.title)} · ${c.sections} секции</option>`).join('')}</select></label>
          <label>Режим<select class="input" id="comp-mode">
            <option value="approved">Утверждённая сборка — только locked-компоненты</option>
            <option value="candidates">Кандидаты — черновики и изменённые</option>
          </select></label>
        </div>
        <div class="row-gap" style="margin-top:12px"><button class="btn btn-accent" id="comp-run">Собрать и измерить</button></div>
        <div id="comp-progress" style="margin-top:12px"></div>
      </section>

      <section class="panel panel-pad" style="margin-top:16px">
        <div class="kicker muted">Композиции на реальной странице</div>
        <p class="muted" style="margin:6px 0 10px">Студия находит слоты страницы, предлагает библиотечные композиции и записывает выбор в <span class="mono">design-engine.plan.json</span>. Компоненты сайта читают этот файл: оформление меняется настоящими вариантами компонентов, содержание и ссылки не трогаются.</p>
        <div class="grid-2">
          <label>Адрес страницы<input class="input" id="sec-url" value="${esc(data.site ? `${data.site.baseUrl}/ru/services` : '')}" placeholder="http://127.0.0.1:3105/ru/services"></label>
          <label>Worktree<input class="input" id="sec-repo" value="${esc(data.site?.repoPath || '')}" placeholder="/Users/oleg/Developer/sapun-de-services"></label>
        </div>
        <div class="row-gap" style="margin-top:12px">
          <button class="btn btn-accent" id="sec-scan">Найти секции страницы</button>
          <button class="btn btn-ghost" id="sec-apply" disabled>Применить и закоммитить</button>
          <button class="btn btn-ghost" id="sec-approve" disabled>Утвердить оформление</button>
          <button class="btn btn-ghost" id="sec-compare">Сравнить исходную и улучшенную</button>
        </div>
        <div id="sec-progress" style="margin-top:10px"></div>
        <div id="sec-slots"></div>
      </section>

      <section class="panel panel-pad" style="margin-top:16px">
        <div class="kicker muted">Применить композицию к действующей странице</div>
        <p class="muted" style="margin:6px 0 12px">Меры берутся из вариантов библиотеки. План измеряет реальные абзацы страницы и пишет CSS в изолированный worktree — содержание, разметка и скрипты не меняются.</p>
        <div class="grid-2">
          <label>Worktree<input class="input" id="apply-repo" value="${esc(data.site?.repoPath || '')}" placeholder="/Users/oleg/Developer/sapun-de-services"></label>
          <label>Адрес страницы<input class="input" id="apply-url" value="${esc(data.site ? `${data.site.baseUrl}/ru/services` : '')}" placeholder="http://127.0.0.1:3105/ru/services"></label>
        </div>
        <div class="row-gap" style="margin-top:12px">
          <button class="btn btn-ghost" id="apply-dry">Только измерить</button>
          <button class="btn btn-accent" id="apply-run">Измерить и применить</button>
        </div>
        <div id="apply-progress" style="margin-top:10px"></div>
        <div id="apply-result" style="margin-top:12px"></div>
      </section>
      <div id="comp-result" style="margin-top:18px"></div>
      ${plans.length ? `<div style="margin-top:24px"><div class="kicker muted" style="margin-bottom:8px">Последние планы</div><div class="chip-row">${plans.map((p) => `<button class="chip" data-plan="${esc(p.previewUrl)}">${fmtDate(p.createdAt)} · ${esc(p.chain.map((c) => c.pattern).join(' → '))}</button>`).join('')}</div></div>` : ''}
    `);

    document.querySelectorAll('[data-plan]').forEach((b) => b.addEventListener('click', () => window.open(b.dataset.plan, '_blank')));

    async function runApply(dryRun) {
      const mount = document.querySelector('#apply-progress');
      const out = document.querySelector('#apply-result');
      const repoPath = document.querySelector('#apply-repo').value.trim();
      const url = document.querySelector('#apply-url').value.trim();
      mount.innerHTML = '<div class="job-line"><span class="spinner-sm"></span> измеряю реальные абзацы…</div>';
      out.innerHTML = '';
      try {
        const { jobId } = await api(`/api/projects/${project.id}/apply`, { method: 'POST', body: { repoPath, url, route: '/ru/services', dryRun } });
        pollJob(jobId, mount, (result) => {
          mount.innerHTML = `<div class="notice notice-ok">План ${dryRun ? 'измерен' : 'применён'}: ${result.decisions.length} блоков · меры ${esc(result.measures.join(' / '))}em${result.written ? ` · записан <span class="mono">design-engine.plan.css</span>` : ''}</div>`;
          out.innerHTML = `<table class="mini-table"><thead><tr><th>Роль</th><th>Было</th><th>Стало</th><th>Строк</th><th>Символов в строке</th></tr></thead><tbody>${result.decisions.map((d) => `<tr><td>${esc(d.role)}</td><td>${d.current.width}px · ${d.current.em}em</td><td>${d.chosen.px}px · ${d.chosen.em}em</td><td>${d.chosen.lines}</td><td>${d.chosen.charsPerLine}</td></tr>`).join('')}</tbody></table>`;
        });
      } catch (err) { mount.innerHTML = `<div class="notice notice-danger">${esc(err.message)}</div>`; }
    }

    let foundSlots = [];
    const secRepo = () => document.querySelector('#sec-repo').value.trim();
    const secUrl = () => document.querySelector('#sec-url').value.trim();

    document.querySelector('#sec-scan')?.addEventListener('click', async () => {
      const mount = document.querySelector('#sec-progress');
      const list = document.querySelector('#sec-slots');
      mount.innerHTML = '<div class="job-line"><span class="spinner-sm"></span> смотрю разметку страницы…</div>';
      list.innerHTML = '';
      try {
        const { jobId } = await api(`/api/projects/${project.id}/sections/scan`, { method: 'POST', body: { url: secUrl(), repoPath: secRepo(), route: '/ru/services' } });
        pollJob(jobId, mount, (result) => {
          foundSlots = result.slots || [];
          mount.innerHTML = `<div class="notice notice-ok">Найдено слотов: ${foundSlots.length}. Выберите вариант — он сразу откроется в worktree, скриншот ниже.</div>`;
          list.innerHTML = foundSlots.map((s) => `<article class="panel panel-pad" style="margin-top:12px">
            <div class="row-between"><div><div class="kicker muted">${esc(s.id)}</div><h3 style="margin:4px 0 2px">${esc(s.label)}</h3></div><span class="badge">${esc(s.headingChars)} + ${esc(s.bodyChars)} знаков</span></div>
            <p class="muted" style="margin:4px 0 10px">${esc(s.heading)}</p>
            <div class="chip-row">${s.variants.map((v) => `<button class="chip" data-slot="${esc(s.id)}" data-variant="${esc(v.id)}" title="${esc(v.useWhen)}">${esc(v.title)}${v.current ? ' · сейчас' : ''}</button>`).join('')}</div>
            <div id="sec-shot-${esc(s.id)}" style="margin-top:10px"></div>
          </article>`).join('');
          bindSlotButtons();
        });
      } catch (err) { mount.innerHTML = `<div class="notice notice-danger">${esc(err.message)}</div>`; }
    });

    function bindSlotButtons() {
      document.querySelectorAll('[data-slot][data-variant]').forEach((b) => b.addEventListener('click', async () => {
        const slot = b.dataset.slot;
        const variant = b.dataset.variant;
        const mount = document.querySelector(`#sec-shot-${slot}`);
        mount.innerHTML = '<div class="job-line"><span class="spinner-sm"></span> применяю вариант и снимаю секцию…</div>';
        try {
          const { jobId } = await api(`/api/projects/${project.id}/sections/preview`, { method: 'POST', body: { url: secUrl(), repoPath: secRepo(), route: '/ru/services', slot, variant } });
          pollJob(jobId, mount, (result) => {
            document.querySelector('#sec-apply').disabled = false;
            document.querySelector('#sec-approve').disabled = false;
            mount.innerHTML = `${result.ready ? '' : '<div class="notice notice-warn">Сборка не подтвердила смену варианта — проверьте вручную.</div>'}
              <div class="kicker muted" style="margin-bottom:6px">${esc(slot)} · ${esc(variant)}</div>
              <img src="${esc(result.imageUrl)}?t=${Date.now()}" alt="${esc(slot)} ${esc(variant)}" style="width:100%;border:1px solid var(--line);border-radius:10px;display:block">`;
          });
        } catch (err) { mount.innerHTML = `<div class="notice notice-danger">${esc(err.message)}</div>`; }
      }));
    }

    document.querySelector('#sec-apply')?.addEventListener('click', async () => {
      const mount = document.querySelector('#sec-progress');
      try {
        const r = await api(`/api/projects/${project.id}/sections/apply`, { method: 'POST', body: { repoPath: secRepo(), route: '/ru/services' } });
        mount.innerHTML = `<div class="notice notice-ok">Применено и закоммичено: <span class="mono">${esc(r.committed)}</span> · ${esc(Object.entries(r.plan).map(([k, v]) => `${k}=${v}`).join(', '))}</div>`;
        document.querySelector('#sec-approve').disabled = false;
      } catch (err) { mount.innerHTML = `<div class="notice notice-danger">${esc(err.message)}</div>`; }
    });

    document.querySelector('#sec-compare')?.addEventListener('click', async () => {
      const mount = document.querySelector('#sec-progress');
      mount.innerHTML = '<div class="job-line"><span class="spinner-sm"></span> снимаю обе версии…</div>';
      try {
        const { jobId } = await api(`/api/projects/${project.id}/compare`, { method: 'POST', body: {
          beforeUrl: 'https://sapun.net/ru/services', afterUrl: secUrl(), route: '/ru/services',
          labelAfter: 'Композиция библиотеки (worktree)',
        } });
        pollJob(jobId, mount, (result) => {
          mount.innerHTML = `<div class="notice notice-ok">Сравнение готово: <a href="${esc(result.compareUrl)}" target="_blank">открыть было / стало ↗</a></div>`;
        });
      } catch (err) { mount.innerHTML = `<div class="notice notice-danger">${esc(err.message)}</div>`; }
    });

    document.querySelector('#sec-approve')?.addEventListener('click', async () => {
      const mount = document.querySelector('#sec-progress');
      try {
        const r = await api(`/api/projects/${project.id}/sections/approve`, { method: 'POST', body: { repoPath: secRepo(), route: '/ru/services' } });
        mount.innerHTML = `<div class="notice notice-ok">Оформление утверждено владельцем ${esc(r.approved.at.slice(0, 16).replace('T', ' '))}.</div>`;
      } catch (err) { mount.innerHTML = `<div class="notice notice-danger">${esc(err.message)}</div>`; }
    });

    document.querySelector('#apply-dry')?.addEventListener('click', () => runApply(true));
    document.querySelector('#apply-run')?.addEventListener('click', () => {
      if (!confirm('Записать план в worktree? Изменятся только CSS-меры, production не затрагивается.')) return;
      runApply(false);
    });

    document.querySelector('#comp-run').addEventListener('click', async () => {
      const mount = document.querySelector('#comp-progress');
      mount.innerHTML = '<div class="job-line"><span class="spinner-sm"></span> сборка и измерение…</div>';
      try {
        const mode = document.querySelector('#comp-mode').value;
        const { jobId } = await api(`/api/projects/${project.id}/composition/preview`, { method: 'POST', body: { contentId: document.querySelector('#comp-content').value, brand: 'sapun', mode } });
        pollJob(jobId, mount, (result) => renderCompResult(result));
      } catch (err) { mount.innerHTML = `<div class="notice notice-danger">${esc(err.message)}</div>`; }
    });
  }

  function renderCompResult(result) {
    const mount = document.querySelector('#comp-result');
    if (result.status === 'NOT_APPROVED') {
      mount.innerHTML = `<section class="panel panel-pad">
        <div class="kicker" style="color:var(--danger)">NOT_APPROVED</div>
        <h3>Утверждённая сборка недоступна</h3>
        <p>${esc(result.message || '')}</p>
        <p class="muted">${esc(result.hint || '')}</p>
        <div class="row-gap" style="margin-top:10px">
          <a class="btn btn-accent" href="#/p/${esc(result.projectId || '')}/library" id="goto-library">Перейти в библиотеку</a>
        </div>
      </section>`;
      const link = mount.querySelector('#goto-library');
      if (link) link.setAttribute('href', location.hash.replace(/composition$/, 'library'));
      return;
    }
    if (result.status === 'NO_FIT') {
      mount.innerHTML = `<section class="panel panel-pad">
        <div class="kicker" style="color:var(--danger)">NO_FIT</div>
        <h3>Ни один утверждённый паттерн не выдержал измерение</h3>
        <p class="muted">${esc(result.message)}</p>
        ${result.noFit.map((n) => `<div class="notice notice-warn"><strong>Секция ${n.index + 1}: ${esc(n.heading || '')}</strong>
          <ul>${n.attempts.map((a) => `<li><span class="mono">${esc(a.pattern)}</span> — ${esc((a.reasons || []).join('; '))}</li>`).join('')}</ul></div>`).join('')}
      </section>`;
      return;
    }
    const verif = Object.entries(result.verification).map(([w, v]) => `<tr><td>${w}</td><td>${v.docOverflowX ? '<span class="badge danger">overflow</span>' : '<span class="badge">ok</span>'}</td><td>${v.pageHeight}px</td><td>${v.sections.map((s) => `${esc(s.pattern)} ${s.fit.ok ? '✓' : '✕'}`).join(' · ')}</td></tr>`).join('');
    const decisions = result.decisions.map((d) => `<tr><td>${d.index + 1}</td><td>${esc(d.type)}</td><td class="mono">${esc(d.pattern)}</td><td>${esc(d.variant)}</td><td>${d.slots?.heading?.lines ?? '—'}</td><td>${d.slots?.body?.lines ?? '—'}</td><td>${d.slots?.body?.fill ? Math.round(d.slots.body.fill * 100) + '%' : '—'}</td></tr>`).join('');
    const isPass = result.status === 'PASS';
    const modeNote = result.mode === 'candidates'
      ? '<div class="notice notice-warn">Режим кандидатов: в сборке участвуют черновики и изменённые компоненты. Для утверждённой сборки нужны locked-компоненты с проверенными хешами.</div>'
      : '';
    mount.innerHTML = `<section class="panel panel-pad">
      ${modeNote}
      <div class="row-between"><div><div class="kicker" style="color:${isPass ? 'var(--olive)' : 'var(--danger)'}">${isPass ? 'PASS' : 'FAIL'}</div><h3 style="margin:4px 0">${isPass ? 'Композиция собрана и все обязательные проверки пройдены' : 'Сборка не прошла обязательные проверки'}</h3></div>
        <div class="row-gap"><a class="btn btn-ghost btn-sm" href="${esc(result.previewUrl)}" target="_blank">Открыть превью</a><a class="btn btn-accent btn-sm" href="${esc(result.compareUrl)}" target="_blank">Было / стало</a></div></div>
      ${!isPass ? `<div class="notice notice-danger"><strong>Причины:</strong><ul>${(result.failures || []).map((f) => `<li>${esc(f)}</li>`).join('')}</ul></div>` : ''}
      <p class="muted">Хеш результата <span class="mono">${esc(result.htmlHash.slice(0, 16))}</span> — детерминированный: повторный прогон без участия модели даёт тот же результат.</p>
      <h4 style="margin:16px 0 6px">Решения по секциям</h4>
      <table class="table"><thead><tr><th>#</th><th>Тип содержания</th><th>Паттерн</th><th>Вариант</th><th>H строк</th><th>body строк</th><th>Заполнение</th></tr></thead><tbody>${decisions}</tbody></table>
      <h4 style="margin:16px 0 6px">Проверка по ширинам</h4>
      <table class="table"><thead><tr><th>Ширина</th><th>Overflow</th><th>Высота</th><th>Контракт</th></tr></thead><tbody>${verif}</tbody></table>
      <div style="margin-top:16px"><iframe src="${esc(result.previewUrl)}" style="width:100%;height:70vh;border:1px solid var(--line);border-radius:10px;background:#fff"></iframe></div>
    </section>`;
  }

  /* ---------------- entry ---------------- */

  return {
    tabsForExisting() {
      return [['brief', 'Обзор'], ['inspector', 'Инспектор'], ['library', 'Библиотека'], ['composition', 'Композиция'], ['build', 'Проект'], ['tasks', 'Задачи']];
    },
    async render(view, project) {
      if (view === 'inspector') { await renderInspector(project); return true; }
      if (view === 'library') { await renderLibrary(project); return true; }
      if (view === 'composition') { await renderComposition(project); return true; }
      return false;
    },
  };
}
