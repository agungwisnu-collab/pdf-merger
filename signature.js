/** ============================================================
 *  signature.js — PDF Signature Studio Controller
 *  Libraries: pdf-lib (embed), PDF.js (preview & rendering)
 * ============================================================ */

pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

// ─── State ─────────────────────────────────────────────────────
const state = {
    pdfFile:          null,
    pdfJsDoc:         null,
    totalPages:       0,
    selectedPage:     1,
    signatureDataUrl: null,
    activeTab:        'draw',
    sigPos:           { x: 50, y: 50 },
    sigWidth:         150,
    zoomScale:        1.0,
    qrSignatureMeta:  null, // { id, d, s, verifyUrl, timestamp, isServerSigned }
};

let isDrawing  = false;
let hasDrawn   = false;
let lastX = 0, lastY = 0;
let drawCtx    = null;
let drawCanvas = null;

// ─── Upload PDF ─────────────────────────────────────────────────
document.getElementById('pdfInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (file) await loadPDF(file);
    e.target.value = '';
});

const dropZone = document.getElementById('dropZone');
dropZone.addEventListener('dragover',  (e) => { e.preventDefault(); dropZone.classList.add('dragover'); });
dropZone.addEventListener('dragleave', ()  => dropZone.classList.remove('dragover'));
dropZone.addEventListener('drop', async (e) => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    const file = e.dataTransfer.files[0];
    if (file?.type === 'application/pdf') await loadPDF(file);
});

// ─── Google Drive Picker ───────────────────────────────────────
function pickPDFFromGDrive() {
    openGDrivePicker({
        mimeTypes: ['application/pdf'],
        multiSelect: false,
        onFilesSelected: async (files) => {
            if (files.length > 0) {
                await loadPDF(files[0]);
            }
        },
    });
}

// ─── Load PDF ──────────────────────────────────────────────────
async function loadPDF(file) {
    try {
        state.pdfFile = file;
        const buf = await file.arrayBuffer();
        state.pdfJsDoc = await pdfjsLib.getDocument({ data: buf }).promise;
        state.totalPages = state.pdfJsDoc.numPages;
        state.selectedPage = 1;

        // Update Document Info
        document.getElementById('docName').textContent = file.name;
        document.getElementById('docName').title = file.name;
        document.getElementById('docMeta').textContent = `${formatSize(file.size)} · ${state.totalPages} Halaman`;
        document.getElementById('curPageNum').textContent = '1';
        document.getElementById('totalPageNum').textContent = state.totalPages;
        const qrDocInput = document.getElementById('qrDocTitle');
        if (qrDocInput && !qrDocInput.value.trim()) {
            qrDocInput.value = file.name.replace(/\.pdf$/i, '');
        }
        state.qrSignatureMeta = null;

        // Switch to Studio View
        document.getElementById('uploadView').classList.add('hidden');
        document.getElementById('studioView').classList.remove('hidden');
        updateWorkflowStep(2);

        initDrawCanvas();
        updatePageNavButtons();
        await renderPDFPreview();
    } catch (err) {
        handlePdfLoadError(err);
    }
}

function updateWorkflowStep(activeStep) {
    const steps = [
        { num: 1, el: document.getElementById('stepUpload') },
        { num: 2, el: document.getElementById('stepCreate') },
        { num: 3, el: document.getElementById('stepPlace') }
    ];
    steps.forEach(({ num, el }) => {
        if (!el) return;
        el.classList.remove('active', 'completed');
        if (num < activeStep) el.classList.add('completed');
        else if (num === activeStep) el.classList.add('active');
    });
}

function nudgeSignature(dx, dy) {
    const overlay = document.getElementById('signatureOverlay');
    const container = document.getElementById('pdfPreviewContainer');
    if (!overlay || overlay.classList.contains('hidden') || !container) {
        showToast('Pasang tanda tangan atau TTD QR terlebih dahulu.', 'warning');
        return;
    }
    const maxL = Math.max(0, container.clientWidth - overlay.offsetWidth);
    const maxT = Math.max(0, container.clientHeight - overlay.offsetHeight);
    const newL = Math.max(0, Math.min(overlay.offsetLeft + dx, maxL));
    const newT = Math.max(0, Math.min(overlay.offsetTop + dy, maxT));
    overlay.style.left = newL + 'px';
    overlay.style.top  = newT + 'px';
    state.sigPos = { x: newL, y: newT };
    updatePosDisplay();
}

function clearPDF() {
    state.pdfFile         = null;
    state.pdfJsDoc        = null;
    state.totalPages      = 0;
    state.selectedPage    = 1;
    state.qrSignatureMeta = null;
    updateWorkflowStep(1);
    state.signatureDataUrl = null;

    document.getElementById('studioView').classList.add('hidden');
    document.getElementById('uploadView').classList.remove('hidden');
    document.getElementById('pdfInput').value = '';
    document.getElementById('downloadStatus').classList.add('hidden');
}

// ─── Page Navigation ───────────────────────────────────────────
function changePage(delta) {
    const target = state.selectedPage + delta;
    if (target >= 1 && target <= state.totalPages) {
        state.selectedPage = target;
        document.getElementById('curPageNum').textContent = target;
        updatePageNavButtons();
        renderPDFPreview();
    }
}

function updatePageNavButtons() {
    document.getElementById('prevPageBtn').disabled = state.selectedPage <= 1;
    document.getElementById('nextPageBtn').disabled = state.selectedPage >= state.totalPages;
}

// ─── Zoom Controls ─────────────────────────────────────────────
function zoomDoc(delta) {
    state.zoomScale = Math.max(0.4, Math.min(2.5, state.zoomScale + delta));
    document.getElementById('zoomVal').textContent = `${Math.round(state.zoomScale * 100)}%`;
    renderPDFPreview();
}

function zoomFit() {
    state.zoomScale = 1.0;
    document.getElementById('zoomVal').textContent = '100%';
    renderPDFPreview();
}

// ─── Render PDF Page Preview ───────────────────────────────────
async function renderPDFPreview() {
    if (!state.pdfJsDoc) return;

    const page      = await state.pdfJsDoc.getPage(state.selectedPage);
    const canvas    = document.getElementById('pdfPreviewCanvas');
    const container = document.getElementById('pdfPreviewContainer');

    // Base viewport calculation
    const baseVp = page.getViewport({ scale: 1.0 });
    // Optimal container width
    const wrapW = document.getElementById('canvasScrollWrap').clientWidth - 48;
    const baseFitScale = Math.min((wrapW / baseVp.width), 1.35);
    const renderScale = baseFitScale * state.zoomScale;

    const viewport = page.getViewport({ scale: renderScale });

    canvas.width  = viewport.width;
    canvas.height = viewport.height;

    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;

    // Position overlay
    const overlay = document.getElementById('signatureOverlay');
    if (state.signatureDataUrl) {
        overlay.classList.remove('hidden');
        document.getElementById('signaturePreview').src = state.signatureDataUrl;
    }

    updatePosDisplay();
    initDrag();
}

// ─── Drawing Canvas ─────────────────────────────────────────────
function initDrawCanvas() {
    drawCanvas = document.getElementById('signatureCanvas');
    drawCtx    = drawCanvas.getContext('2d');
    const wrapper = document.getElementById('canvasWrapper');

    function resize() {
        const ratio = window.devicePixelRatio || 1;
        const w = wrapper.clientWidth || 300;
        drawCanvas.width  = w * ratio;
        drawCanvas.height = 140 * ratio;
        drawCanvas.style.width  = w + 'px';
        drawCanvas.style.height = '140px';
        drawCtx.scale(ratio, ratio);
        applyPenStyle();
    }

    resize();

    function getPos(e) {
        const rect = drawCanvas.getBoundingClientRect();
        const src  = e.touches ? e.touches[0] : e;
        return { x: src.clientX - rect.left, y: src.clientY - rect.top };
    }

    function start(e) {
        e.preventDefault();
        isDrawing = true;
        const p = getPos(e);
        [lastX, lastY] = [p.x, p.y];
        document.getElementById('canvasHint')?.classList.add('hidden');
    }

    function move(e) {
        e.preventDefault();
        if (!isDrawing) return;
        applyPenStyle();
        const p = getPos(e);
        drawCtx.beginPath();
        drawCtx.moveTo(lastX, lastY);
        drawCtx.lineTo(p.x, p.y);
        drawCtx.stroke();
        [lastX, lastY] = [p.x, p.y];
        hasDrawn = true;
        document.getElementById('useSignatureBtn').disabled = false;
    }

    function stop() { isDrawing = false; }

    drawCanvas.onmousedown  = start;
    drawCanvas.onmousemove  = move;
    drawCanvas.onmouseup    = stop;
    drawCanvas.onmouseleave = stop;
    drawCanvas.ontouchstart = start;
    drawCanvas.ontouchmove  = move;
    drawCanvas.ontouchend   = stop;
}

function applyPenStyle() {
    if (!drawCtx) return;
    drawCtx.strokeStyle = document.getElementById('penColor').value;
    drawCtx.lineWidth   = parseInt(document.getElementById('penSize').value);
    drawCtx.lineCap     = 'round';
    drawCtx.lineJoin    = 'round';
}

function clearCanvas() {
    if (!drawCtx || !drawCanvas) return;
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    hasDrawn = false;
    document.getElementById('canvasHint')?.classList.remove('hidden');
    if (state.activeTab === 'draw') {
        document.getElementById('useSignatureBtn').disabled = true;
    }
}

document.getElementById('penColor').addEventListener('input', applyPenStyle);
document.getElementById('penSize').addEventListener('input', applyPenStyle);

// ─── Type Signature ─────────────────────────────────────────────
function updateTypeSignature() {
    const text   = document.getElementById('typeInput').value;
    const font   = document.getElementById('fontSelect').value;
    const color  = document.getElementById('typeColor').value;
    const canvas = document.getElementById('typeCanvas');
    const ctx    = canvas.getContext('2d');

    canvas.width  = (canvas.parentElement?.clientWidth || 300);
    canvas.height = 90;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (!text.trim()) {
        document.getElementById('useSignatureBtn').disabled = true;
        return;
    }

    ctx.fillStyle    = color;
    ctx.font         = `46px '${font}'`;
    ctx.textAlign    = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, canvas.width / 2, canvas.height / 2);

    document.getElementById('useSignatureBtn').disabled = false;
}

// ─── Upload Signature Image ─────────────────────────────────────
document.getElementById('sigImageInput').addEventListener('change', function (e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
        const img = new Image();
        img.onload = () => {
            const canvas = document.getElementById('uploadCanvas');
            canvas.classList.remove('hidden');
            document.getElementById('magicCleanBtn').classList.remove('hidden');
            const ctx = canvas.getContext('2d');
            canvas.width  = canvas.parentElement?.clientWidth || 300;
            canvas.height = 120;
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            const scale = Math.min(canvas.width / img.width, canvas.height / img.height);
            const w = img.width * scale, h = img.height * scale;
            ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
            document.getElementById('useSignatureBtn').disabled = false;
        };
        img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
});

// ─── Magic Auto-Clean White Background ──────────────────────────
function autoCleanSignatureBackground() {
    const canvas = document.getElementById('uploadCanvas');
    const ctx = canvas.getContext('2d');
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imgData.data;

    for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const brightness = (r * 0.299 + g * 0.587 + b * 0.114);

        // Kertas putih / abu-abu terang diubah menjadi transparan
        if (brightness > 185) {
            const alphaFactor = Math.max(0, (255 - brightness) / 70);
            data[i + 3] = Math.round(data[i + 3] * alphaFactor);
        } else {
            // Gelapkan goresan tinta agar kontras & jelas
            data[i]     = Math.max(0, r * 0.85);
            data[i + 1] = Math.max(0, g * 0.85);
            data[i + 2] = Math.max(0, b * 0.85);
        }
    }

    ctx.putImageData(imgData, 0, 0);
    useSignature();
}

// ─── Tab Switcher ───────────────────────────────────────────────
function switchTab(tab, btnEl) {
    state.activeTab = tab;

    document.querySelectorAll('.tab-btn').forEach(b => {
        b.classList.remove('active');
        b.setAttribute('aria-selected', 'false');
    });
    document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));

    btnEl.classList.add('active');
    btnEl.setAttribute('aria-selected', 'true');
    document.getElementById(`tab${tab.charAt(0).toUpperCase() + tab.slice(1)}`).classList.add('active');

    const btn = document.getElementById('useSignatureBtn');
    if      (tab === 'draw')   { btn.disabled = !hasDrawn; btn.textContent = 'Pasang Tanda Tangan'; }
    else if (tab === 'type')   { btn.disabled = !document.getElementById('typeInput').value.trim(); btn.textContent = 'Pasang Tanda Tangan'; }
    else if (tab === 'upload') { btn.disabled = document.getElementById('uploadCanvas').classList.contains('hidden'); btn.textContent = 'Pasang Tanda Tangan'; }
    else if (tab === 'qr')     { btn.disabled = !document.getElementById('qrSignerName')?.value.trim(); btn.textContent = 'Buat & Pasang TTD QR'; }
}

function validateQrSignerName() {
    const input = document.getElementById('qrSignerName');
    const errEl = document.getElementById('qrSignerNameError');
    if (!input || !errEl) return true;
    const isValid = input.value.trim().length > 0;
    input.setAttribute('aria-invalid', isValid ? 'false' : 'true');
    errEl.classList.toggle('hidden', isValid);
    return isValid;
}

function onQrFormInput() {
    const input = document.getElementById('qrSignerName');
    const name = (input?.value || '').trim();
    if (name.length > 0) {
        input.setAttribute('aria-invalid', 'false');
        document.getElementById('qrSignerNameError')?.classList.add('hidden');
    }
    if (state.activeTab === 'qr') {
        document.getElementById('useSignatureBtn').disabled = !name;
    }
}

function copyQrSigId(sigId) {
    if (!sigId) return;
    navigator.clipboard?.writeText(sigId)
        .then(() => showToast(`ID ${sigId} disalin ke clipboard.`, 'success', 2000))
        .catch(() => showToast('Gagal menyalin ID.', 'warning'));
}

async function computeFileSha256Hex(file) {
    const buf = await file.arrayBuffer();
    const hashBuf = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(hashBuf))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
}

function getVerifyBaseOrigin() {
    if (window.location.origin && /^https?:\/\//i.test(window.location.origin)) {
        return window.location.origin;
    }
    return 'https://pdf-merger-kappa-ashy.vercel.app';
}

function renderQrMatrixToCanvas(text, sizePx = 220) {
    return new Promise((resolve, reject) => {
        const host = document.getElementById('qrHiddenRender');
        if (!host || typeof QRCode === 'undefined') {
            reject(new Error('Library QRCode belum dimuat.'));
            return;
        }
        host.innerHTML = '';
        new QRCode(host, {
            text: text,
            width: sizePx,
            height: sizePx,
            colorDark: '#0f172a',
            colorLight: '#ffffff',
            correctLevel: QRCode.CorrectLevel.M
        });
        setTimeout(() => {
            const c = host.querySelector('canvas');
            if (c) { resolve(c); return; }
            const img = host.querySelector('img');
            if (img) {
                const drawImg = () => {
                    const out = document.createElement('canvas');
                    out.width = sizePx;
                    out.height = sizePx;
                    out.getContext('2d').drawImage(img, 0, 0, sizePx, sizePx);
                    resolve(out);
                };
                if (img.complete) drawImg();
                else img.onload = drawImg;
                return;
            }
            reject(new Error('Gagal merender QR Code.'));
        }, 50);
    });
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
}

function wrapCanvasText(ctx, text, maxWidth, maxLines) {
    const words = String(text || '').split(/\s+/);
    const lines = [];
    let current = '';
    for (const w of words) {
        const test = current ? current + ' ' + w : w;
        if (ctx.measureText(test).width > maxWidth && current) {
            lines.push(current);
            current = w;
            if (lines.length >= maxLines - 1) break;
        } else {
            current = test;
        }
    }
    if (current) {
        let finalLine = current;
        while (ctx.measureText(finalLine).width > maxWidth && finalLine.length > 3) {
            finalLine = finalLine.slice(0, -2) + '…';
        }
        lines.push(finalLine);
    }
    return lines.slice(0, maxLines);
}

async function generateAndUseQrSignature() {
    const name     = (document.getElementById('qrSignerName')?.value || '').trim();
    const role     = (document.getElementById('qrSignerRole')?.value || '').trim();
    const docTitle = (document.getElementById('qrDocTitle')?.value || '').trim();
    const note     = (document.getElementById('qrNote')?.value || '').trim();
    const style    = document.getElementById('qrStampStyle')?.value || 'pure';

    if (!name) {
        showToast('Harap isi Nama Penandatangan terlebih dahulu.', 'warning');
        return;
    }

    const btn = document.getElementById('useSignatureBtn');
    const prevLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = '⏳ Menandatangani QR...';

    try {
        const docHash = state.pdfFile ? await computeFileSha256Hex(state.pdfFile) : '';
        let signed = null;
        let isServerSigned = false;

        try {
            const resp = await fetch('/api/qr-sign', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'sign',
                    name,
                    role,
                    docTitle,
                    docHash: docHash.slice(0, 32),
                    note
                })
            });
            if (resp.ok) {
                signed = await resp.json();
                isServerSigned = true;
            }
        } catch (netErr) {
            console.warn('QR Sign API offline/unavailable:', netErr);
        }

        if (!signed || !signed.d || !signed.s) {
            // Fallback lokal agar user tetap bisa preview di lingkungan statis tanpa Vercel backend
            const nowIso = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
            const fallbackId = 'LOCAL-' + Date.now().toString(36).toUpperCase().slice(-6);
            const fallbackPayload = { v: 1, id: fallbackId, n: name, r: role, doc: docTitle, h: docHash.slice(0, 32), t: nowIso, note };
            const rawB64 = btoa(unescape(encodeURIComponent(JSON.stringify(fallbackPayload))))
                .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
            signed = {
                id: fallbackId,
                timestamp: nowIso,
                d: rawB64,
                s: 'LOCAL_PREVIEW',
                payload: fallbackPayload
            };
        }

        const verifyUrl = `${getVerifyBaseOrigin()}/verify-qr.html?d=${encodeURIComponent(signed.d)}&s=${encodeURIComponent(signed.s)}`;
        const qrCanvas = await renderQrMatrixToCanvas(verifyUrl, 240);

        const outCanvas = document.getElementById('qrStampCanvas');
        const ctx = outCanvas.getContext('2d');
        const formattedDate = new Date(signed.timestamp).toLocaleString('id-ID', {
            day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
        });

        if (style === 'pure') {
            outCanvas.width = 280;
            outCanvas.height = 280;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);
            ctx.drawImage(qrCanvas, 20, 20, 240, 240);
        } else if (style === 'minimal') {
            outCanvas.width = 300;
            outCanvas.height = 350;
            ctx.clearRect(0, 0, outCanvas.width, outCanvas.height);

            drawRoundedRectPath(ctx, 4, 4, 292, 342, 16);
            ctx.fillStyle = '#ffffff';
            ctx.fill();
            ctx.lineWidth = 3;
            ctx.strokeStyle = '#cbd5e1';
            ctx.stroke();

            ctx.drawImage(qrCanvas, 30, 24, 240, 240);

            ctx.fillStyle = '#0f172a';
            ctx.font = 'bold 18px system-ui, -apple-system, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(name.slice(0, 24), 150, 294);

            ctx.fillStyle = '#475569';
            ctx.font = '600 13px monospace';
            ctx.fillText(signed.id, 150, 318);

            ctx.fillStyle = '#059669';
            ctx.font = 'bold 11px system-ui, sans-serif';
            ctx.fillText('✓ SCAN UNTUK VERIFIKASI', 150, 336);
        } else {
            outCanvas.width = 680;
            outCanvas.height = 250;
            ctx.clearRect(0, 0, outCanvas.width, outCanvas.height);

            // Crisp card background
            drawRoundedRectPath(ctx, 4, 4, 672, 242, 18);
            ctx.fillStyle = '#ffffff';
            ctx.fill();
            ctx.lineWidth = 3;
            ctx.strokeStyle = '#cbd5e1';
            ctx.stroke();

            // Left accent bar
            drawRoundedRectPath(ctx, 4, 4, 14, 242, 8);
            ctx.fillStyle = isServerSigned ? '#10b981' : '#f59e0b';
            ctx.fill();

            // QR code box
            ctx.drawImage(qrCanvas, 34, 25, 200, 200);

            // Right side typography
            const tx = 256;
            const maxW = 398;
            ctx.textAlign = 'left';

            ctx.fillStyle = isServerSigned ? '#059669' : '#d97706';
            ctx.font = 'bold 15px system-ui, -apple-system, sans-serif';
            ctx.fillText(isServerSigned ? '✓ DITANDATANGANI SECARA DIGITAL' : '⚠ PREVIEW TTD QR (MODE LOKAL)', tx, 46);

            ctx.fillStyle = '#0f172a';
            ctx.font = 'bold 28px system-ui, -apple-system, sans-serif';
            const nameLines = wrapCanvasText(ctx, name, maxW, 2);
            let curY = 82;
            nameLines.forEach(line => {
                ctx.fillText(line, tx, curY);
                curY += 32;
            });

            if (role) {
                ctx.fillStyle = '#334155';
                ctx.font = '600 17px system-ui, -apple-system, sans-serif';
                const roleLines = wrapCanvasText(ctx, role, maxW, 2);
                roleLines.forEach(line => {
                    ctx.fillText(line, tx, curY);
                    curY += 22;
                });
            }

            // Bottom metadata divider
            ctx.strokeStyle = '#e2e8f0';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(tx, 178);
            ctx.lineTo(650, 178);
            ctx.stroke();

            ctx.fillStyle = '#475569';
            ctx.font = '600 14px system-ui, -apple-system, sans-serif';
            ctx.fillText(`Tanggal : ${formattedDate}`, tx, 202);

            ctx.font = '600 13px monospace';
            ctx.fillStyle = '#64748b';
            ctx.fillText(`ID: ${signed.id}  ·  Scan QR untuk verifikasi`, tx, 226);
        }

        outCanvas.classList.remove('hidden');

        state.qrSignatureMeta = {
            id: signed.id,
            d: signed.d,
            s: signed.s,
            verifyUrl,
            timestamp: signed.timestamp,
            isServerSigned
        };

        // Render meta info + copy ID + test verification link
        const metaEl = document.getElementById('qrMetaResult');
        if (metaEl) {
            metaEl.classList.remove('hidden', 'is-demo');
            if (!isServerSigned) metaEl.classList.add('is-demo');
            const esc = window.escapeHtml || (s => String(s));
            metaEl.innerHTML = `
                <div><strong>${isServerSigned ? 'TTD QR Kriptografi Terverifikasi' : 'Mode Preview Lokal (Server Offline)'}</strong></div>
                <div class="qr-meta-id-row">
                    <span>ID: <code>${esc(signed.id)}</code></span>
                    <button type="button" class="btn btn-secondary-sm" onclick="copyQrSigId('${esc(signed.id)}')">Salin ID</button>
                </div>
                <div><a href="${esc(verifyUrl)}" target="_blank" rel="noopener">Uji Halaman Verifikasi QR ↗</a></div>
            `;
        }

        // Apply to PDF Preview Overlay with ideal default width
        state.signatureDataUrl = outCanvas.toDataURL('image/png');
        const defaultW = style === 'pure' ? 110 : style === 'minimal' ? 120 : 240;
        updateSigSize(defaultW);
        document.getElementById('sigSize').value = defaultW;

        const overlay = document.getElementById('signatureOverlay');
        const img = document.getElementById('signaturePreview');
        img.src = state.signatureDataUrl;
        overlay.classList.remove('hidden');
        updatePosDisplay();
        updateWorkflowStep(3);

        showToast(
            isServerSigned
                ? `✅ TTD QR (${signed.id}) berhasil dibuat & dipasang! Geser posisi lalu simpan PDF.`
                : '⚠️ TTD QR dibuat dalam mode preview lokal. Deploy di Vercel untuk verifikasi kriptografi server.',
            isServerSigned ? 'success' : 'warning',
            4500
        );
    } catch (err) {
        showToast('Gagal membuat TTD QR: ' + err.message, 'error');
        console.error(err);
    } finally {
        btn.disabled = false;
        btn.textContent = prevLabel;
    }
}

// ─── Apply Signature into Overlay ──────────────────────────────
function useSignature() {
    if (state.activeTab === 'qr') {
        generateAndUseQrSignature();
        return;
    }

    state.qrSignatureMeta = null;
    let canvas;
    if      (state.activeTab === 'draw')   canvas = document.getElementById('signatureCanvas');
    else if (state.activeTab === 'type')   canvas = document.getElementById('typeCanvas');
    else                                   canvas = document.getElementById('uploadCanvas');

    state.signatureDataUrl = canvas.toDataURL('image/png');

    const overlay = document.getElementById('signatureOverlay');
    const img = document.getElementById('signaturePreview');
    img.src = state.signatureDataUrl;
    overlay.classList.remove('hidden');

    updatePosDisplay();
    updateWorkflowStep(3);
}

// ─── Drag & Resize Overlay Logic ───────────────────────────────
const drag = { mode: null, startX: 0, startY: 0, startL: 0, startT: 0, startW: 0 };

function _dragStart(e, mode) {
    const src = e.touches ? e.touches[0] : e;
    const overlay = document.getElementById('signatureOverlay');
    drag.mode   = mode;
    drag.startX = src.clientX;
    drag.startY = src.clientY;
    drag.startL = overlay.offsetLeft;
    drag.startT = overlay.offsetTop;
    drag.startW = overlay.offsetWidth;
    e.preventDefault();
    e.stopPropagation();
}

function _onOverlayDown(e) {
    if (e.target.id === 'resizeHandle') return;
    _dragStart(e, 'drag');
}

function _onHandleDown(e) {
    _dragStart(e, 'resize');
}

function _onDragMove(e) {
    if (!drag.mode) return;
    e.preventDefault();
    const src       = e.touches ? e.touches[0] : e;
    const dx        = src.clientX - drag.startX;
    const dy        = src.clientY - drag.startY;
    const overlay   = document.getElementById('signatureOverlay');
    const container = document.getElementById('pdfPreviewContainer');

    if (drag.mode === 'drag') {
        const maxL = Math.max(0, container.clientWidth  - overlay.offsetWidth);
        const maxT = Math.max(0, container.clientHeight - overlay.offsetHeight);
        const newL = Math.max(0, Math.min(drag.startL + dx, maxL));
        const newT = Math.max(0, Math.min(drag.startT + dy, maxT));
        overlay.style.left = newL + 'px';
        overlay.style.top  = newT + 'px';
        state.sigPos = { x: newL, y: newT };
    } else {
        const newW = Math.max(40, Math.min(drag.startW + dx, container.clientWidth));
        overlay.style.width = newW + 'px';
        state.sigWidth = newW;
        document.getElementById('sigSize').value = Math.round(newW);
        document.getElementById('sigSizeLabel').textContent = Math.round(newW) + 'px';
    }
    updatePosDisplay();
}

function _onDragEnd() { drag.mode = null; }

document.addEventListener('mousemove', _onDragMove);
document.addEventListener('mouseup',   _onDragEnd);
document.addEventListener('touchmove', _onDragMove, { passive: false });
document.addEventListener('touchend',  _onDragEnd);

function initDrag() {
    const overlay = document.getElementById('signatureOverlay');
    const handle  = document.getElementById('resizeHandle');

    overlay.removeEventListener('mousedown',  _onOverlayDown);
    overlay.removeEventListener('touchstart', _onOverlayDown);
    handle.removeEventListener('mousedown',   _onHandleDown);
    handle.removeEventListener('touchstart',  _onHandleDown);

    overlay.addEventListener('mousedown',  _onOverlayDown);
    overlay.addEventListener('touchstart', _onOverlayDown, { passive: false });
    handle.addEventListener('mousedown',   _onHandleDown);
    handle.addEventListener('touchstart',  _onHandleDown, { passive: false });
}

function updatePosDisplay() {
    const overlay = document.getElementById('signatureOverlay');
    if (overlay) {
        document.getElementById('posX').textContent = Math.round(overlay.offsetLeft);
        document.getElementById('posY').textContent = Math.round(overlay.offsetTop);
        document.getElementById('posW').textContent = Math.round(overlay.offsetWidth);
    }
}

function updateSigSize(val) {
    state.sigWidth = parseInt(val);
    document.getElementById('sigSizeLabel').textContent = val + 'px';
    const overlay = document.getElementById('signatureOverlay');
    if (overlay) overlay.style.width = val + 'px';
    updatePosDisplay();
}

function resetPosition() {
    state.sigPos = { x: 50, y: 50 };
    const overlay = document.getElementById('signatureOverlay');
    if (overlay) {
        overlay.style.left = '50px';
        overlay.style.top  = '50px';
    }
    updatePosDisplay();
}

// ─── Apply Signature into PDF & Download ────────────────────────
async function applySignatureAndDownload() {
    if (!state.pdfFile) {
        showToast('Harap unggah dokumen PDF terlebih dahulu.');
        return;
    }
    if (!state.signatureDataUrl) {
        showToast('Harap buat dan klik "Pasang Tanda Tangan" terlebih dahulu.');
        return;
    }

    const statusBox = document.getElementById('downloadStatus');
    statusBox.className = 'status-box';
    statusBox.textContent = '⏳ Memproses tanda tangan ke dokumen...';
    statusBox.classList.remove('hidden');

    try {
        const arrayBuffer = await state.pdfFile.arrayBuffer();
        const pdfDoc = await PDFLib.PDFDocument.load(arrayBuffer);

        // Convert PNG data URL → bytes
        const base64 = state.signatureDataUrl.split(',')[1];
        const binary = atob(base64);
        const bytes  = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

        const sigImage = await pdfDoc.embedPng(bytes);

        // Page dimensions (PDF coordinate space)
        const pdfPage = pdfDoc.getPage(state.selectedPage - 1);
        const { width: pageW, height: pageH } = pdfPage.getSize();

        // Preview canvas dimensions
        const previewCanvas = document.getElementById('pdfPreviewCanvas');
        const scaleX = pageW / previewCanvas.width;
        const scaleY = pageH / previewCanvas.height;

        // Overlay position & size
        const overlay     = document.getElementById('signatureOverlay');
        const overlayLeft = overlay.offsetLeft;
        const overlayTop  = overlay.offsetTop;
        const overlayW    = overlay.offsetWidth;
        const overlayH    = overlay.offsetHeight;

        // PDF coordinates (Y origin is bottom-left in PDF)
        const pdfX = overlayLeft * scaleX;
        const pdfW = overlayW   * scaleX;
        const pdfH = overlayH   * scaleY;
        const pdfY = pageH - (overlayTop * scaleY) - pdfH;

        pdfPage.drawImage(sigImage, { x: pdfX, y: pdfY, width: pdfW, height: pdfH });

        // Embed QR verification token in PDF keywords metadata for instant 100% reliable upload verification
        if (state.qrSignatureMeta && state.qrSignatureMeta.d && state.qrSignatureMeta.s) {
            pdfDoc.setKeywords([`OMNI_QR_SIG:d=${state.qrSignatureMeta.d}&s=${state.qrSignatureMeta.s}`]);
            pdfDoc.setProducer('Omni PDF QR Sign');
        }

        const pdfBytes = await pdfDoc.save();
        const blob     = new Blob([pdfBytes], { type: 'application/pdf' });
        const url      = URL.createObjectURL(blob);

        let name = document.getElementById('outputName').value.trim() || 'signed_document';
        if (!name.toLowerCase().endsWith('.pdf')) name += '.pdf';

        const a   = document.createElement('a');
        a.href    = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 10000);

        statusBox.className = 'status-box success';
        statusBox.innerHTML = `✅ Berhasil! Dokumen "${name}" telah ditandatangani. Unduhan dimulai.`;

    } catch (err) {
        statusBox.className = 'status-box error';
        statusBox.textContent = '❌ Error: ' + err.message;
        console.error(err);
    }
}

// ─── Apply Signature & Save Directly to Google Drive ───────────
async function applySignatureAndSaveToGDrive() {
    if (!state.pdfFile) {
        showToast('Harap unggah dokumen PDF terlebih dahulu.');
        return;
    }
    if (!state.signatureDataUrl) {
        showToast('Harap buat dan pasang tanda tangan terlebih dahulu.');
        return;
    }

    const statusBox = document.getElementById('downloadStatus');
    statusBox.className = 'status-box';
    statusBox.textContent = '⏳ Memproses tanda tangan ke dokumen...';
    statusBox.classList.remove('hidden');

    try {
        const arrayBuffer = await state.pdfFile.arrayBuffer();
        const pdfDoc = await PDFLib.PDFDocument.load(arrayBuffer);

        const base64 = state.signatureDataUrl.split(',')[1];
        const binary = atob(base64);
        const bytes  = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);

        const sigImage = await pdfDoc.embedPng(bytes);

        const pdfPage = pdfDoc.getPage(state.selectedPage - 1);
        const { width: pageW, height: pageH } = pdfPage.getSize();

        const previewCanvas = document.getElementById('pdfPreviewCanvas');
        const scaleX = pageW / previewCanvas.width;
        const scaleY = pageH / previewCanvas.height;

        const overlay     = document.getElementById('signatureOverlay');
        const overlayLeft = overlay.offsetLeft;
        const overlayTop  = overlay.offsetTop;
        const overlayW    = overlay.offsetWidth;
        const overlayH    = overlay.offsetHeight;

        const pdfX = overlayLeft * scaleX;
        const pdfW = overlayW   * scaleX;
        const pdfH = overlayH   * scaleY;
        const pdfY = pageH - (overlayTop * scaleY) - pdfH;

        pdfPage.drawImage(sigImage, { x: pdfX, y: pdfY, width: pdfW, height: pdfH });

        // Embed QR verification token in PDF keywords metadata for instant 100% reliable upload verification
        if (state.qrSignatureMeta && state.qrSignatureMeta.d && state.qrSignatureMeta.s) {
            pdfDoc.setKeywords([`OMNI_QR_SIG:d=${state.qrSignatureMeta.d}&s=${state.qrSignatureMeta.s}`]);
            pdfDoc.setProducer('Omni PDF QR Sign');
        }

        const pdfBytes = await pdfDoc.save();
        const blob     = new Blob([pdfBytes], { type: 'application/pdf' });

        let name = document.getElementById('outputName').value.trim() || 'signed_document';
        if (!name.toLowerCase().endsWith('.pdf')) name += '.pdf';

        uploadBlobToGDrive({
            blob,
            filename: name,
            mimeType: 'application/pdf',
            onProgress: (p, text) => {
                statusBox.textContent = `⏳ ${text} (${p}%)`;
            },
            onSuccess: (res) => {
                statusBox.className = 'status-box success';
                statusBox.innerHTML = `✅ Dokumen <strong>"${res.name}"</strong> berhasil ditandatangani dan disimpan di Google Drive! <a href="${res.webViewLink}" target="_blank" rel="noopener" style="color: var(--primary); text-decoration: underline; margin-left: 8px; font-weight: 700;">🔗 Buka File di Google Drive</a>`;
            },
            onError: (err) => {
                statusBox.className = 'status-box error';
                statusBox.textContent = '❌ Gagal menyimpan ke Google Drive: ' + err.message;
            },
        });

    } catch (err) {
        statusBox.className = 'status-box error';
        statusBox.textContent = '❌ Error: ' + err.message;
        console.error(err);
    }
}

// ─── Helpers ────────────────────────────────────────────────────
function formatSize(bytes) {
    if (bytes < 1024)        return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}
