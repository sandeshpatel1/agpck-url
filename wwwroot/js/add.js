(function () {
    'use strict';

    var API = 'api/';
    var MAX_MB = 25; // keep in sync with Upload:MaxFileSizeMB (the server enforces it anyway)
    var $ = function (id) { return document.getElementById(id); };
    var table = document.body.getAttribute('data-table') || '';

    // every table column that has an input on this page
    var cols = [];
    var nodes = document.querySelectorAll('[data-col]');
    for (var i = 0; i < nodes.length; i++) cols.push(nodes[i].getAttribute('data-col'));

    var statusEl = $('status'), btnSave = $('btnSave'), chkAnother = $('chkAnother'),
        drop = $('drop'), dropText = $('dropText'), dropSub = $('dropSub'),
        filePdf = $('filePdf'), btnRemoveFile = $('btnRemoveFile');

    var DROP_TEXT = 'Choose a PDF file';
    var DROP_SUB = 'or drag and drop it here (max ' + MAX_MB + ' MB)';

    // ---------- helpers ----------
    function input(col) { return $('f_' + col); }
    function val(col) { return input(col).value.trim(); }

    function setStatus(msg, cls) {
        statusEl.textContent = msg || '';
        statusEl.className = 'status fstatus' + (cls ? ' ' + cls : '');
    }

    function fieldErr(col, msg) {
        input(col).classList.toggle('invalid', !!msg);
        $('e_' + col).textContent = msg || '';
    }

    function fileErr(msg) { $('e_file').textContent = msg || ''; }

    function clearErrors() {
        cols.forEach(function (c) { fieldErr(c, ''); });
        fileErr('');
    }

    function fmtSize(b) {
        if (b >= 1024 * 1024) return (b / (1024 * 1024)).toFixed(1) + ' MB';
        return Math.max(1, Math.round(b / 1024)) + ' KB';
    }

    function setBusy(busy) {
        btnSave.disabled = busy;
        btnSave.textContent = busy ? 'Saving...' : 'Save product';
    }

    // ---------- page transition ----------
    function go(url, dir) {
        document.body.classList.add(dir === 'back' ? 'leaving-back' : 'leaving');
        setTimeout(function () { window.location.href = url; }, 180);
    }

    document.addEventListener('click', function (e) {
        var a = e.target.closest ? e.target.closest('a[data-nav]') : null;
        if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        go(a.href, a.getAttribute('data-nav'));
    });

    // coming back with the browser's Back button must not leave the page faded out
    window.addEventListener('pageshow', function () {
        document.body.classList.remove('leaving', 'leaving-back');
    });

    // ---------- PDF choose / drag and drop ----------
    function onPick() {
        var f = filePdf.files && filePdf.files[0];
        fileErr('');
        if (f) {
            dropText.textContent = f.name;
            dropSub.textContent = fmtSize(f.size);
            drop.classList.add('has');
            btnRemoveFile.style.display = '';
        } else {
            dropText.textContent = DROP_TEXT;
            dropSub.textContent = DROP_SUB;
            drop.classList.remove('has');
            btnRemoveFile.style.display = 'none';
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
    btnRemoveFile.addEventListener('click', function () { filePdf.value = ''; onPick(); });

    // ---------- form ----------
    function resetForm() {
        cols.forEach(function (c) { input(c).value = ''; });
        filePdf.value = '';
        onPick();
        clearErrors();
    }

    cols.forEach(function (c) {
        var el = input(c);
        el.addEventListener('input', function () { fieldErr(c, ''); });
        el.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    });

    btnSave.addEventListener('click', save);

    function save() {
        if (btnSave.disabled) return;
        clearErrors();
        setStatus('');

        var first = null;
        var hasErr = false;
        function bad(col, msg) {
            fieldErr(col, msg);
            hasErr = true;
            if (!first) first = input(col);
        }

        var name = val('Product_name').replace(/\s+/g, ' ');
        var code = val('SKU_code');
        if (!name) bad('Product_name', 'Enter the product name.');
        if (!code) bad('SKU_code', 'Enter the product code.');

        var days = val('ExpiryDays');
        if (days && !/^\d{1,5}$/.test(days)) bad('ExpiryDays', 'Use a whole number, for example 730.');

        var url = val('URL');
        if (url && !/^https?:\/\//i.test(url)) bad('URL', 'The link must start with http:// or https://');

        var f = filePdf.files && filePdf.files[0];
        if (f) {
            if (!/\.pdf$/i.test(f.name)) {
                fileErr('Only .pdf files are allowed.');
                hasErr = true; if (!first) first = drop;
            } else if (f.size > MAX_MB * 1024 * 1024) {
                fileErr('File is too large. Maximum allowed size is ' + MAX_MB + ' MB.');
                hasErr = true; if (!first) first = drop;
            }
        }

        if (hasErr) {
            setStatus('Please fix the highlighted fields.', 'err');
            if (first) first.focus();
            return;
        }

        var fd = new FormData();
        fd.append('table', table);
        cols.forEach(function (c) { fd.append(c, c === 'Product_name' ? name : val(c)); });
        if (f) fd.append('file', f);

        setBusy(true);
        setStatus(f ? 'Saving the product and uploading the PDF...' : 'Saving the product...', 'info');

        fetch(API + 'addproduct', { method: 'POST', credentials: 'same-origin', body: fd })
            .then(function (r) { return r.json(); })
            .then(function (res) {
                setBusy(false);
                if (!res.ok) {
                    var msg = res.message || 'Could not add the product.';
                    setStatus(msg, 'err');
                    if (/already exists/i.test(msg)) { fieldErr('SKU_code', msg); input('SKU_code').focus(); }
                    return;
                }
                done(name, !!res.url);
            })
            .catch(function () {
                setBusy(false);
                setStatus('Could not reach the server.', 'err');
            });
    }

    function done(name, hasPdf) {
        if (chkAnother.checked) {
            resetForm();
            setStatus('Product "' + name + '" added' + (hasPdf ? ' with its PDF' : '') + '. You can add another one.', 'ok');
            window.scrollTo({ top: 0, behavior: 'smooth' });
            input('Product_name').focus();
        } else {
            go('./?added=' + encodeURIComponent(name) + (hasPdf ? '&pdf=1' : ''), 'back');
        }
    }

    input('Product_name').focus();
})();
