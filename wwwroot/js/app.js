(function () {
    'use strict';

    var API = 'api/';
    var MAX_MB = 25; // keep in sync with Upload:MaxFileSizeMB (the server enforces it anyway)
    var SIZES = [10, 25, 50, 100];
    var $ = function (id) { return document.getElementById(id); };

    var txtSearch = $('txtSearch'), acBox = $('acBox'), btnClear = $('btnClear'),
        seg = $('seg'), ddlSize = $('ddlSize'), statusEl = $('status'),
        panel = $('gridPanel'), gridBody = $('gridBody'), pgInfo = $('pgInfo'), pgBtns = $('pgBtns'),
        drawer = $('drawer'), backdrop = $('backdrop'), btnClose = $('btnClose'),
        btnPrev = $('btnPrev'), btnNext = $('btnNext'), dwPos = $('dwPos'), dwStatus = $('dwStatus'),
        urlBox = $('urlBox'), fUrl = $('fUrl'), btnCopy = $('btnCopy'),
        addUrl = $('addUrl'), drop = $('drop'), dropText = $('dropText'), filePdf = $('filePdf'),
        btnUpload = $('btnUpload'), txtNewUrl = $('txtNewUrl'), btnSave = $('btnSave'),
        preview = $('preview'), pvTitle = $('pvTitle'), pvOpen = $('pvOpen');

    var state = {
        table: '', q: '', status: 'all', page: 1, size: 10,
        total: 0, withPdf: 0, filtered: 0, pages: 1, items: []
    };
    var cur = -1;       // index (in state.items) of the product open in the drawer
    var seq = 0;        // latest list request, older answers are ignored
    var timer = null;   // search debounce
    var dirty = false;  // something was saved while the drawer was open
    var flash = null;   // message to show once the next list load has finished

    try {
        var saved = parseInt(localStorage.getItem('agro.pageSize'), 10);
        if (SIZES.indexOf(saved) >= 0) state.size = saved;
    } catch (e) { /* storage not available */ }
    ddlSize.value = String(state.size);

    // ---------- icons ----------
    function svg(inner, size) {
        return '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size + '" fill="none" stroke="currentColor" ' +
            'stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + inner + '</svg>';
    }
    var P_EYE = '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>';
    var P_UP = '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>';
    var P_DOC = '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h5"/>';
    var P_LINK = '<path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5"/><path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5"/>';
    var P_TABLE = '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18"/>';
    var P_SEARCH = '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>';
    var P_PREV = '<path d="m15 18-6-6 6-6"/>';
    var P_NEXT = '<path d="m9 18 6-6-6-6"/>';

    var ICON_DOC = svg(P_DOC, 26), ICON_LINK = svg(P_LINK, 26), ICON_TABLE = svg(P_TABLE, 26), ICON_SEARCH = svg(P_SEARCH, 26);

    // ---------- helpers ----------
    function qs(o) {
        return Object.keys(o).map(function (k) {
            return encodeURIComponent(k) + '=' + encodeURIComponent(o[k]);
        }).join('&');
    }

    function setStatus(msg, cls) {
        statusEl.textContent = msg || '';
        statusEl.className = 'status' + (cls ? ' ' + cls : '');
    }

    function setDw(msg, cls) {
        dwStatus.textContent = msg || '';
        dwStatus.className = 'status' + (cls ? ' ' + cls : '');
    }

    function get(path, params) {
        return fetch(API + path + '?' + qs(params), { credentials: 'same-origin' }).then(function (r) { return r.json(); });
    }

    function post(path, body) {
        return fetch(API + path, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        }).then(function (r) { return r.json(); });
    }

    function postForm(path, formData) {
        return fetch(API + path, {
            method: 'POST',
            credentials: 'same-origin',
            body: formData
        }).then(function (r) { return r.json(); });
    }

    // new URL() copes with spaces and other characters in the saved text
    // (e.g. "MAC131 -Maargun Leaflet.pdf") by percent-encoding them.
    function parseUrl(raw) {
        try {
            var u = new URL((raw || '').trim());
            if (u.protocol === 'http:' || u.protocol === 'https:') return u;
        } catch (e) { /* not a URL */ }
        return null;
    }
    function isImage(u) { return /\.(png|jpe?g|gif|webp|bmp|svg|ico)$/i.test(u.pathname); }
    function isPdf(u) { return /\.pdf$/i.test(u.pathname); }

    function appendHighlighted(el, text, term) {
        var i = term ? text.toLowerCase().indexOf(term.toLowerCase()) : -1;
        if (i < 0) { el.appendChild(document.createTextNode(text)); return; }
        el.appendChild(document.createTextNode(text.substring(0, i)));
        var m = document.createElement('mark');
        m.textContent = text.substring(i, i + term.length);
        el.appendChild(m);
        el.appendChild(document.createTextNode(text.substring(i + term.length)));
    }

    // ---------- empty state / counts ----------
    function showEmpty(icon, title, text) {
        panel.classList.add('is-empty');
        $('emIcon').innerHTML = icon;
        $('emTitle').textContent = title;
        $('emText').textContent = text;
    }

    function hideEmpty() { panel.classList.remove('is-empty'); }

    function renderCounts() {
        $('cntAll').textContent = state.total;
        $('cntWith').textContent = state.withPdf;
        $('cntMissing').textContent = Math.max(0, state.total - state.withPdf);
    }

    function setSeg(status) {
        state.status = status;
        var btns = seg.querySelectorAll('button');
        for (var i = 0; i < btns.length; i++) {
            btns[i].classList.toggle('on', btns[i].getAttribute('data-status') === status);
        }
    }

    // ---------- loading the grid ----------
    function load(resetPage) {
        if (!state.table) return;
        if (resetPage) state.page = 1;
        var mine = ++seq;
        panel.classList.add('loading');
        get('list', { table: state.table, q: state.q, status: state.status, page: state.page, size: state.size })
            .then(function (res) {
                if (mine !== seq) return; // a newer request is in flight
                panel.classList.remove('loading');
                if (!res.ok) {
                    setStatus(res.message || 'Could not load products.', 'err');
                    if (!state.items.length) showEmpty(ICON_LINK, 'Could not load products', 'Check the message above and try again.');
                    return;
                }
                if (flash) { setStatus(flash, 'ok'); flash = null; } else { setStatus(''); }
                apply(res);
            })
            .catch(function () {
                if (mine !== seq) return;
                panel.classList.remove('loading');
                setStatus('Could not reach the server.', 'err');
                if (!state.items.length) showEmpty(ICON_LINK, 'Could not load products', 'The server could not be reached.');
            });
    }

    function apply(res) {
        state.total = res.total;
        state.withPdf = res.withPdf;
        state.filtered = res.filtered;
        state.page = res.page;
        state.pages = res.pages;
        state.items = res.items || [];
        renderCounts();

        if (!state.filtered) {
            gridBody.innerHTML = '';
            renderPager();
            if (state.q || state.status !== 'all') {
                showEmpty(ICON_SEARCH, 'No matching products',
                    'Try a different name, or switch the filter to All.');
            } else {
                showEmpty(ICON_DOC, 'No products in this table', 'This table has no products yet.');
            }
            return;
        }
        hideEmpty();
        renderGrid();
        renderPager();
    }

    // ---------- grid ----------
    function cell(cls, text) {
        var td = document.createElement('td');
        if (cls) td.className = cls;
        if (text !== undefined) td.textContent = text;
        return td;
    }

    function renderGrid() {
        gridBody.innerHTML = '';
        var start = (state.page - 1) * state.size;

        state.items.forEach(function (it, i) {
            var tr = document.createElement('tr');
            tr.tabIndex = 0;

            tr.appendChild(cell('c-no', String(start + i + 1)));

            var tdName = cell('');
            var nm = document.createElement('div');
            nm.className = 'pname';
            appendHighlighted(nm, it.name || '(no name)', state.q);
            tdName.appendChild(nm);
            tr.appendChild(tdName);

            var tdSku = cell('');
            if (it.sku) {
                var b = document.createElement('span');
                b.className = 'badge';
                b.textContent = it.sku;
                tdSku.appendChild(b);
            } else {
                tdSku.textContent = '-';
            }
            tr.appendChild(tdSku);

            tr.appendChild(cell('c-client-cell', it.client || '-'));

            var tdPdf = cell('');
            var pill = document.createElement('span');
            pill.className = 'pill ' + (it.url ? 'ok' : 'warn');
            pill.textContent = it.url ? 'PDF available' : 'PDF missing';
            tdPdf.appendChild(pill);
            tr.appendChild(tdPdf);

            var tdAct = cell('c-act');
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn small' + (it.url ? ' ghost' : '');
            btn.innerHTML = it.url ? svg(P_EYE, 16) + 'Preview' : svg(P_UP, 16) + 'Upload PDF';
            tdAct.appendChild(btn);
            tr.appendChild(tdAct);

            tr.addEventListener('click', function () { openDrawer(i); });
            tr.addEventListener('keydown', function (e) {
                if (e.key === 'Enter') { e.preventDefault(); openDrawer(i); }
            });
            gridBody.appendChild(tr);
        });
    }

    // ---------- pagination ----------
    function pageList(current, total) {
        var nums = [], i;
        if (total <= 7) {
            for (i = 1; i <= total; i++) nums.push(i);
            return nums;
        }
        var set = {};
        [1, 2, total - 1, total, current - 1, current, current + 1].forEach(function (p) {
            if (p >= 1 && p <= total) set[p] = true;
        });
        var sorted = Object.keys(set).map(Number).sort(function (a, b) { return a - b; });
        for (i = 0; i < sorted.length; i++) {
            if (i > 0 && sorted[i] - sorted[i - 1] > 1) nums.push('gap');
            nums.push(sorted[i]);
        }
        return nums;
    }

    function pgButton(html, page, opts) {
        opts = opts || {};
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'pg-btn' + (opts.on ? ' on' : '');
        b.innerHTML = html;
        if (opts.label) b.setAttribute('aria-label', opts.label);
        if (opts.disabled) b.disabled = true;
        else b.addEventListener('click', function () { goPage(page); });
        return b;
    }

    function renderPager() {
        pgBtns.innerHTML = '';
        if (!state.filtered) { pgInfo.textContent = ''; return; }

        var from = (state.page - 1) * state.size + 1;
        var to = Math.min(state.page * state.size, state.filtered);
        pgInfo.textContent = 'Showing ' + from + '\u2013' + to + ' of ' + state.filtered + ' products';

        pgBtns.appendChild(pgButton(svg(P_PREV, 16), state.page - 1,
            { disabled: state.page <= 1, label: 'Previous page' }));

        pageList(state.page, state.pages).forEach(function (p) {
            if (p === 'gap') {
                var g = document.createElement('span');
                g.className = 'pg-gap';
                g.textContent = '\u2026';
                pgBtns.appendChild(g);
            } else {
                pgBtns.appendChild(pgButton(String(p), p, { on: p === state.page, label: 'Page ' + p }));
            }
        });

        pgBtns.appendChild(pgButton(svg(P_NEXT, 16), state.page + 1,
            { disabled: state.page >= state.pages, label: 'Next page' }));
    }

    function goPage(p) {
        if (p < 1 || p > state.pages || p === state.page) return;
        state.page = p;
        load(false);
        var top = panel.getBoundingClientRect().top;
        if (top < 0) window.scrollTo({ top: window.pageYOffset + top - 12, behavior: 'smooth' });
    }

    // ---------- toolbar events ----------
    txtSearch.addEventListener('input', function () {
        acBox.classList.toggle('has-text', txtSearch.value.length > 0);
        clearTimeout(timer);
        timer = setTimeout(function () {
            var q = txtSearch.value.trim();
            if (q === state.q) return;
            state.q = q;
            load(true);
        }, 300);
    });

    btnClear.addEventListener('click', function () {
        txtSearch.value = '';
        acBox.classList.remove('has-text');
        clearTimeout(timer);
        if (state.q) { state.q = ''; load(true); }
        txtSearch.focus();
    });

    seg.addEventListener('click', function (e) {
        var b = e.target.closest('button');
        if (!b || !state.table) return;
        var s = b.getAttribute('data-status');
        if (s === state.status) return;
        setSeg(s);
        load(true);
    });

    ddlSize.addEventListener('change', function () {
        var n = parseInt(ddlSize.value, 10);
        if (SIZES.indexOf(n) < 0) return;
        state.size = n;
        try { localStorage.setItem('agro.pageSize', String(n)); } catch (e) { /* ignore */ }
        load(true);
    });

    // ---------- preview (inside the drawer) ----------
    function showPlaceholder(icon, title, text) {
        pvTitle.textContent = 'Preview';
        pvOpen.style.display = 'none';
        pvOpen.removeAttribute('href');
        preview.innerHTML = '';
        var box = document.createElement('div');
        box.className = 'pv-empty';
        var circle = document.createElement('div');
        circle.className = 'circle';
        circle.innerHTML = icon;
        var h = document.createElement('h3');
        h.textContent = title;
        var p = document.createElement('p');
        p.textContent = text;
        box.appendChild(circle);
        box.appendChild(h);
        box.appendChild(p);
        preview.appendChild(box);
    }

    function renderPreview(url) {
        var u = parseUrl(url);
        if (!u) {
            showPlaceholder(ICON_LINK, 'Cannot preview this link',
                'The saved value is not a valid http(s) link.');
            return;
        }

        var kind = isImage(u) ? 'Image' : (isPdf(u) ? 'PDF document' : 'Web page');
        pvTitle.textContent = 'Preview - ' + kind;
        pvOpen.href = u.href;
        pvOpen.style.display = '';

        preview.innerHTML = '';
        if (isImage(u)) {
            var img = document.createElement('img');
            img.alt = 'Preview';
            img.onerror = function () {
                showPlaceholder(ICON_LINK, 'Could not load the image', 'Use "Open in new tab" to view it.');
                pvTitle.textContent = 'Preview - Image';
                pvOpen.href = u.href;
                pvOpen.style.display = '';
            };
            img.src = u.href;
            preview.appendChild(img);
        } else {
            var f = document.createElement('iframe');
            f.setAttribute('referrerpolicy', 'no-referrer');
            f.title = 'Preview';
            f.src = (isPdf(u) && !u.hash) ? u.href + '#view=FitH' : u.href;
            preview.appendChild(f);
        }
    }

    // ---------- drawer ----------
    function resetForm() {
        txtNewUrl.value = '';
        filePdf.value = '';
        dropText.textContent = 'Choose a PDF file';
        drop.classList.remove('has', 'over');
    }

    function setUrlRow(url) {
        fUrl.textContent = url || 'No URL saved';
        fUrl.classList.toggle('empty', !url);
        btnCopy.style.display = url ? '' : 'none';
    }

    function updateNav() {
        dwPos.textContent = (cur + 1) + ' / ' + state.items.length;
        btnPrev.disabled = cur <= 0;
        btnNext.disabled = cur >= state.items.length - 1;
    }

    function renderDrawer() {
        var it = state.items[cur];
        if (!it) return;
        $('dwName').textContent = it.name || '-';
        $('dwSku').textContent = it.sku || '-';
        $('dwClient').textContent = it.client || '';

        if (it.url) {
            urlBox.style.display = '';
            addUrl.style.display = 'none';
            setUrlRow(it.url);
            renderPreview(it.url);
        } else {
            urlBox.style.display = 'none';
            addUrl.style.display = '';
            resetForm();
            showPlaceholder(ICON_LINK, 'No PDF yet',
                'Upload a PDF or paste a link above and the preview will appear here.');
        }
        updateNav();
    }

    function showItem(i) {
        if (i < 0 || i >= state.items.length) return;
        cur = i;
        setDw('');
        renderDrawer();
    }

    function openDrawer(i) {
        showItem(i);
        drawer.classList.add('open');
        backdrop.classList.add('show');
        drawer.setAttribute('aria-hidden', 'false');
        document.body.classList.add('noscroll');
        btnClose.focus();
    }

    function closeDrawer(silent) {
        var wasOpen = drawer.classList.contains('open');
        drawer.classList.remove('open');
        backdrop.classList.remove('show');
        drawer.setAttribute('aria-hidden', 'true');
        document.body.classList.remove('noscroll');
        cur = -1;
        setTimeout(function () {
            if (!drawer.classList.contains('open')) preview.innerHTML = '';
        }, 300);

        if (silent) { dirty = false; return; }
        if (wasOpen && dirty) { dirty = false; load(false); }
    }

    function step(d) { showItem(cur + d); }

    btnClose.addEventListener('click', function () { closeDrawer(); });
    backdrop.addEventListener('click', function () { closeDrawer(); });
    btnPrev.addEventListener('click', function () { step(-1); });
    btnNext.addEventListener('click', function () { step(1); });

    document.addEventListener('keydown', function (e) {
        if (!drawer.classList.contains('open')) return;
        if (e.key === 'Escape') { closeDrawer(); return; }
        var tag = (e.target && e.target.tagName) || '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (e.key === 'ArrowLeft') step(-1);
        else if (e.key === 'ArrowRight') step(1);
    });

    btnCopy.addEventListener('click', function () {
        var it = state.items[cur];
        if (!it || !it.url) return;
        var done = function () {
            btnCopy.textContent = 'Copied';
            setTimeout(function () { btnCopy.textContent = 'Copy'; }, 1200);
        };
        if (navigator.clipboard) { navigator.clipboard.writeText(it.url).then(done); }
    });

    // after a successful save: update the row, the counts and the drawer
    function applyUrl(it, url) {
        it.url = url;
        state.withPdf++;
        dirty = true;
        renderCounts();
        renderGrid();
        if (state.items[cur] === it) renderDrawer();
        else if (!drawer.classList.contains('open')) { dirty = false; load(false); }
    }

    // ---------- upload PDF (link is generated automatically) ----------
    function onPick() {
        var f = filePdf.files && filePdf.files[0];
        if (f) {
            dropText.textContent = f.name;
            drop.classList.add('has');
        } else {
            dropText.textContent = 'Choose a PDF file';
            drop.classList.remove('has');
        }
    }

    drop.addEventListener('click', function () { filePdf.click(); });
    drop.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); filePdf.click(); }
    });
    ['dragenter', 'dragover'].forEach(function (ev) {
        drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
        drop.addEventListener(ev, function () { drop.classList.remove('over'); });
    });
    drop.addEventListener('drop', function (e) {
        e.preventDefault();
        var files = e.dataTransfer && e.dataTransfer.files;
        if (files && files.length) { filePdf.files = files; onPick(); }
    });
    filePdf.addEventListener('change', onPick);

    btnUpload.addEventListener('click', uploadPdf);

    function uploadPdf() {
        var it = state.items[cur];
        if (!it) return;

        var f = filePdf.files && filePdf.files[0];
        if (!f) { setDw('Choose a PDF file first.', 'err'); return; }
        if (!/\.pdf$/i.test(f.name)) { setDw('Only .pdf files are allowed.', 'err'); return; }
        if (f.size > MAX_MB * 1024 * 1024) { setDw('File is too large. Maximum allowed size is ' + MAX_MB + ' MB.', 'err'); return; }

        var fd = new FormData();
        fd.append('table', state.table);
        fd.append('pk', it.pk);
        fd.append('file', f);

        btnUpload.disabled = true;
        btnSave.disabled = true;
        setDw('Uploading...', 'info');

        postForm('uploadpdf', fd).then(function (res) {
            btnUpload.disabled = false;
            btnSave.disabled = false;
            if (!res.ok) { if (state.items[cur] === it) setDw(res.message || 'Upload failed.', 'err'); return; }
            applyUrl(it, res.url);
            if (state.items[cur] === it) setDw('Uploaded as "' + res.fileName + '" and URL saved.', 'ok');
        }).catch(function () {
            btnUpload.disabled = false;
            btnSave.disabled = false;
            setDw('Could not reach the server.', 'err');
        });
    }

    // ---------- save URL (paste a link) ----------
    btnSave.addEventListener('click', saveUrl);
    txtNewUrl.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); saveUrl(); } });

    function saveUrl() {
        var it = state.items[cur];
        if (!it) return;
        var url = txtNewUrl.value.trim();
        if (!/^https?:\/\//i.test(url) || !parseUrl(url)) {
            setDw('Enter a valid URL starting with http:// or https://', 'err');
            return;
        }

        btnUpload.disabled = true;
        btnSave.disabled = true;
        setDw('Saving...', 'info');

        post('saveurl', { table: state.table, pk: it.pk, url: url }).then(function (res) {
            btnUpload.disabled = false;
            btnSave.disabled = false;
            if (!res.ok) { if (state.items[cur] === it) setDw(res.message || 'Save failed.', 'err'); return; }
            applyUrl(it, url);
            if (state.items[cur] === it) setDw('URL saved.', 'ok');
        }).catch(function () {
            btnUpload.disabled = false;
            btnSave.disabled = false;
            setDw('Could not reach the server.', 'err');
        });
    }

    // ---------- page transition to the Add product page ----------
    document.addEventListener('click', function (e) {
        var a = e.target.closest ? e.target.closest('a[data-nav]') : null;
        if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        document.body.classList.add(a.getAttribute('data-nav') === 'back' ? 'leaving-back' : 'leaving');
        setTimeout(function () { window.location.href = a.href; }, 180);
    });

    // coming back with the browser's Back button must not leave the page faded out
    window.addEventListener('pageshow', function () {
        document.body.classList.remove('leaving', 'leaving-back');
    });

    // ---------- start ----------
    state.table = document.body.getAttribute('data-table') || '';

    // returning from the Add product page: show the product that was just added
    try {
        var params = new URLSearchParams(window.location.search);
        var added = params.get('added');
        if (added) {
            txtSearch.value = added;
            acBox.classList.add('has-text');
            state.q = added;
            flash = params.get('pdf') === '1'
                ? 'Product "' + added + '" added with its PDF.'
                : 'Product "' + added + '" added. Click it in the list to upload its PDF.';
            window.history.replaceState(null, '', window.location.pathname);
        }
    } catch (e) { /* ignore */ }

    if (state.table) {
        showEmpty(ICON_DOC, 'Loading products...', 'Please wait a moment.');
        load(true);
    } else {
        showEmpty(ICON_TABLE, 'No table configured', 'The product table is missing in the code.');
    }
})();