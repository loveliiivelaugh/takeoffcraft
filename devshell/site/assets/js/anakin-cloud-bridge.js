/* SPDX-License-Identifier: Apache-2.0 */
/* i18n-ignore-file — ProjectAnakin cloud R2 open/save bridge (inert unless launched from ProjectAnakin). */
(function () {
  'use strict';

  var STORAGE_KEY = 'anakin_takeoff_bridge_v1';
  var ALLOWED_ORIGINS = {
    'https://app.projectanakin.com': true,
    'https://staging.projectanakin.com': true,
  };

  function decodeBase64UrlJson(raw) {
    try {
      var padded = raw.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((raw.length + 3) % 4);
      var bin = atob(padded);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch (_) {
      return null;
    }
  }

  function loadSession() {
    var hash = window.location.hash || '';
    var match = hash.match(/anakin_bridge=([A-Za-z0-9_-]+)/);
    if (match) {
      var parsed = decodeBase64UrlJson(match[1]);
      if (parsed && ALLOWED_ORIGINS[parsed.apiOrigin] && typeof parsed.token === 'string') {
        try {
          sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
            apiOrigin: parsed.apiOrigin,
            token: parsed.token,
            projectName: String(parsed.projectName || 'Project'),
          }));
        } catch (_) {}
        try {
          history.replaceState(null, '', window.location.pathname + window.location.search);
        } catch (_) {}
        return {
          apiOrigin: parsed.apiOrigin,
          token: parsed.token,
          projectName: String(parsed.projectName || 'Project'),
          openRevision: typeof parsed.openRevision === 'string' ? parsed.openRevision : '',
        };
      }
    }
    try {
      var saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null');
      if (saved && ALLOWED_ORIGINS[saved.apiOrigin] && typeof saved.token === 'string') {
        return {
          apiOrigin: saved.apiOrigin,
          token: saved.token,
          projectName: String(saved.projectName || 'Project'),
          openRevision: '',
        };
      }
    } catch (_) {}
    return null;
  }

  var session = loadSession();
  if (!session) return;

  function apiFetch(path, opts) {
    var headers = Object.assign({ Authorization: 'Bearer ' + session.token }, (opts && opts.headers) || {});
    return fetch(session.apiOrigin + '/api/v1/takeoff-bridge' + path, Object.assign({}, opts || {}, { headers: headers }));
  }

  function notify(msg) {
    try {
      if (window.takeoffcraft && typeof window.takeoffcraft.status === 'function') {
        window.takeoffcraft.status(msg);
      }
    } catch (_) {}
  }

  function waitReady(cb) {
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (window.takeoffcraft && window.takeoffcraft.ready && window.takeoffcraft.model && typeof window.takeoffcraft.openFiles === 'function') {
        clearInterval(timer);
        cb(window.takeoffcraft);
      } else if (tries > 120) {
        clearInterval(timer);
      }
    }, 250);
  }

  async function openCloudRevision(revId, title) {
    notify('Loading ' + (title || revId) + ' from ProjectAnakin…');
    var res = await apiFetch('/revision/' + encodeURIComponent(revId));
    if (!res.ok) {
      notify('Could not open revision (' + res.status + '). Session may have expired.');
      return;
    }
    var text = await res.text();
    var file = new File([text], (title || revId).replace(/[^a-zA-Z0-9._-]+/g, '-') + '.takeoffcraft', {
      type: 'application/json',
    });
    await window.takeoffcraft.openFiles([file]);
    notify('Loaded revision ' + revId + ' from ProjectAnakin');
  }

  async function openCloudPlan(fileId, filename) {
    notify('Loading ' + filename + ' from ProjectAnakin…');
    var res = await apiFetch('/plan/' + encodeURIComponent(fileId));
    if (!res.ok) {
      notify('Could not open plan (' + res.status + ').');
      return;
    }
    var blob = await res.blob();
    var type = /\.pdf$/i.test(filename) ? 'application/pdf' : 'application/octet-stream';
    var file = new File([blob], filename, { type: type });
    await window.takeoffcraft.openFiles([file]);
    notify('Opened ' + filename + ' from ProjectAnakin');
  }

  async function saveToCloud(btn) {
    var tc = window.takeoffcraft;
    if (!tc || !tc.model || typeof tc.model.toJSON !== 'function') {
      notify('Anakin Takeoff is still loading…');
      return;
    }
    var origLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Saving…';
    try {
      var takeoff = tc.model.toJSON();
      var title = (takeoff && takeoff.name) ? String(takeoff.name) : session.projectName;
      var rawRows = typeof tc.quantities === 'function' ? tc.quantities() : [];
      var items = (Array.isArray(rawRows) ? rawRows : []).map(function (r) {
        return {
          name: String(r.name || 'Item'),
          qty: Number(r.qty || 0),
          unit: String(r.unit || 'ea'),
          totalCents: Math.round(Number(r.total || 0) * 100),
        };
      });
      var est = typeof tc.estimate === 'function' ? tc.estimate() : null;
      var totalCents = est && typeof est.grandTotal === 'number'
        ? Math.round(est.grandTotal * 100)
        : items.reduce(function (s, x) { return s + x.totalCents; }, 0);

      var res = await apiFetch('/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: title, takeoff: takeoff, items: items, totalCents: totalCents }),
      });
      if (!res.ok) {
        notify('Save failed (HTTP ' + res.status + '). Re-launch from ProjectAnakin if session expired.');
        return;
      }
      var data = await res.json();
      if (typeof tc.model.markSaved === 'function') tc.model.markSaved();
      notify('Saved ' + (data.revision && data.revision.revId ? data.revision.revId : 'revision') + ' to ProjectAnakin (' + session.projectName + ')');
    } catch (err) {
      notify('Cloud save failed: ' + (err && err.message ? err.message : 'network error'));
    } finally {
      btn.disabled = false;
      btn.textContent = origLabel;
    }
  }

  function mountUi() {
    var bar = document.querySelector('header.app-bar');
    if (!bar || document.getElementById('anakin-cloud-controls')) return;

    var wrap = document.createElement('div');
    wrap.id = 'anakin-cloud-controls';
    wrap.style.cssText = 'display:inline-flex;align-items:center;gap:6px;margin-left:8px;position:relative;';

    var badge = document.createElement('span');
    badge.textContent = 'Project: ' + session.projectName;
    badge.style.cssText = 'font-size:11px;padding:2px 8px;border-radius:4px;background:rgba(14,165,233,0.16);border:1px solid rgba(56,189,248,0.45);color:inherit;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';

    var openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'app-bar-btn';
    openBtn.textContent = 'Cloud Open';
    openBtn.style.cssText = 'padding:3px 9px;font-size:11px;border-radius:4px;cursor:pointer;';

    var saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'app-bar-btn';
    saveBtn.textContent = 'Save to ProjectAnakin';
    saveBtn.style.cssText = 'padding:3px 10px;font-size:11px;border-radius:4px;background:#0284c7;color:#fff;border:1px solid #0ea5e9;cursor:pointer;font-weight:600;';

    var panel = document.createElement('div');
    panel.hidden = true;
    panel.style.cssText = 'position:fixed;top:44px;right:14px;width:360px;max-width:calc(100vw - 28px);max-height:70vh;overflow:auto;z-index:10050;background:#0f172a;color:#e2e8f0;border:1px solid #334155;border-radius:8px;padding:12px;box-shadow:0 14px 36px rgba(0,0,0,0.45);font-size:12px;';

    saveBtn.addEventListener('click', function () { saveToCloud(saveBtn); });
    openBtn.addEventListener('click', async function () {
      if (!panel.hidden) { panel.hidden = true; return; }
      panel.hidden = false;
      panel.textContent = 'Loading project files from ProjectAnakin…';
      try {
        var res = await apiFetch('/files');
        if (!res.ok) { panel.textContent = 'Could not load project files (HTTP ' + res.status + ').'; return; }
        var data = await res.json();
        panel.textContent = '';

        var head = document.createElement('div');
        head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;';
        var hTitle = document.createElement('strong');
        hTitle.textContent = 'ProjectAnakin · ' + (data.projectName || session.projectName);
        var closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.textContent = '×';
        closeBtn.style.cssText = 'background:transparent;border:none;color:#94a3b8;font-size:16px;cursor:pointer;';
        closeBtn.addEventListener('click', function () { panel.hidden = true; });
        head.appendChild(hTitle);
        head.appendChild(closeBtn);
        panel.appendChild(head);

        function addSection(label, rows, emptyText, onClick) {
          var sub = document.createElement('div');
          sub.textContent = label;
          sub.style.cssText = 'font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:#94a3b8;margin:8px 0 4px;';
          panel.appendChild(sub);
          if (!rows || !rows.length) {
            var empty = document.createElement('div');
            empty.textContent = emptyText;
            empty.style.cssText = 'color:#64748b;font-size:11px;margin-bottom:6px;';
            panel.appendChild(empty);
            return;
          }
          rows.forEach(function (row) {
            var b = document.createElement('button');
            b.type = 'button';
            b.style.cssText = 'display:block;width:100%;text-align:left;background:#1e293b;color:#e2e8f0;border:1px solid #334155;border-radius:6px;padding:6px 8px;margin-bottom:5px;cursor:pointer;font-size:12px;';
            b.textContent = row.label;
            b.addEventListener('click', function () { panel.hidden = true; onClick(row); });
            panel.appendChild(b);
          });
        }

        addSection(
          'Saved Takeoff Revisions',
          (data.revisions || []).map(function (r) {
            return {
              id: r.revId,
              title: r.title,
              label: r.title + ' · ' + r.revId + ' (' + r.itemCount + ' items, $' + (r.totalCents / 100).toFixed(2) + ')',
            };
          }),
          'No saved takeoff revisions yet. Click Save to ProjectAnakin to create your first revision.',
          function (r) { openCloudRevision(r.id, r.title); }
        );

        addSection(
          'Project Plans (PDF / DWG / DXF)',
          (data.plans || []).map(function (p) {
            return { id: p.id, name: p.name, label: p.name + ' (' + Math.max(1, Math.round(p.size / 1024)) + ' KB)' };
          }),
          'No PDF/DWG plans uploaded to this project yet.',
          function (p) { openCloudPlan(p.id, p.name); }
        );
      } catch (_) {
        panel.textContent = 'Network error reaching ProjectAnakin.';
      }
    });

    wrap.appendChild(badge);
    wrap.appendChild(openBtn);
    wrap.appendChild(saveBtn);
    bar.appendChild(wrap);
    document.body.appendChild(panel);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountUi);
  } else {
    mountUi();
  }

  if (session.openRevision) {
    waitReady(function () {
      openCloudRevision(session.openRevision, session.projectName);
    });
  }
})();
