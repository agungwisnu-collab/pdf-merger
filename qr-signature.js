/** ============================================================
 *  qr-signature.js — Dedicated Plain QR Sign & Verify Hub
 *  Modes:
 *  1. Sign Mode: Plain QR code (quiet zone, no text clutter)
 *     - Click/Tap-to-move, Drag & Resize, Corner Presets, Nudge
 *     - Cryptographic HMAC-SHA256 via /api/qr-sign + PDF metadata
 *  2. Verify Mode: Auto URL verify, Upload PDF (meta + jsQR),
 *     Live Camera Scan, Manual URL Paste, SHA-256 Integrity Check
 * ============================================================ */

if (typeof pdfjsLib !== 'undefined') {
    pdfjsLib.GlobalWorkerOptions.workerSrc =
        'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}

const qrState = {
    pdfFile: null,
    pdfJsDoc: null,
    totalPages: 0,
    selectedPage: 1,
    zoomScale: 1.0,
    qrDataUrl: null,
    qrMeta: null, // { id, d, s, verifyUrl, timestamp, isServerSigned }
    pos: { x: 40, y: 40 },
    size: 88, // square width & height in preview px
};

let verifyCameraStream = null;
let verifyCameraRaf = null;
let lastVerifiedDocHash = '';

// ─── Initialization ─────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
    initSignDropZone();
    initVerifyDropZone();
    initQrOverlayInteractions();

    // Auto-route to Verify tab if opened via QR scan (?d=...&s=...) or ?mode=verify
    const params = new URLSearchParams(window.location.search);
    const d = params.get('d');
    const s = params.get('s');
    const mode = params.get('mode');
    if (d && s) {
        switchPrimaryMode('verify');
        verifyQrToken(d, s, 'Tautan QR');
    } else if (mode === 'verify') {
        switchPrimaryMode('verify');
    }
});

// ─── Primary Mode Switcher (Sign vs Verify) ─────────────────────
function switchPrimaryMode(mode) {
    if (mode !== 'verify' && verifyCameraStream) {
        stopQrCameraScan();
    }
    const isSign = mode === 'sign';
    document.getElementById('modeTabSign')?.classList.toggle('active', isSign);
    document.getElementById('modeTabSign')?.setAttribute('aria-selected', String(isSign));
    document.getElementById('modeTabVerify')?.classList.toggle('active', !isSign);
    document.getElementById('modeTabVerify')?.setAttribute('aria-selected', String(!isSign));

    document.getElementById('sectionSign')?.classList.toggle('active', isSign);
    document.getElementById('sectionVerify')?.classList.toggle('active', !isSign);
}

// ================================================================
// MODE 1: BUAT TTD QR POLOS
// ================================================================

function initSignDropZone() {
    const drop = document.getElementById('qrPdfDropZone');
    const input = document.getElementById('qrPdfInput');
    if (!drop || !input) return;

    drop.addEventListener('dragover', (e) => {
        e.preventDefault();
        drop.classList.add('dragover');
    });
    drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
    drop.addEventListener('drop', (e) => {
        e.preventDefault();
        drop.classList.remove('dragover');
        if (e.dataTransfer.files.length > 0) loadQrPdf(e.dataTransfer.files[0]);
    });
    input.addEventListener('change', (e) => {
        if (e.target.files.length > 0) loadQrPdf(e.target.files[0]);
        e.target.value = '';
    });
}

function pickQrPdfFromGDrive() {
    openGDrivePicker({
        mimeTypes: ['application/pdf'],
        multiSelect: false,
        onFilesSelected: (files) => {
            if (files.length > 0) loadQrPdf(files[0]);
        },
    });
}

async function loadQrPdf(file) {
    if (!file || !file.name.toLowerCase().endsWith('.pdf')) {
        showToast('Harap pilih dokumen berformat PDF.', 'warning');
        return;
    }

    try {
        qrState.pdfFile = file;
        const buf = await file.arrayBuffer();
        qrState.pdfJsDoc = await pdfjsLib.getDocument({ data: buf }).promise;
        qrState.totalPages = qrState.pdfJsDoc.numPages;
        qrState.selectedPage = qrState.totalPages; // Surat resmi umumnya ditandatangani di halaman terakhir!
        qrState.qrDataUrl = null;
        qrState.qrMeta = null;

        document.getElementById('qrDocName').textContent = file.name;
        document.getElementById('qrDocName').title = file.name;
        document.getElementById('qrDocMeta').textContent = `${formatBytes(file.size)} · ${qrState.totalPages} halaman`;
        document.getElementById('qrCurPage').textContent = String(qrState.selectedPage);
        document.getElementById('qrTotalPage').textContent = String(qrState.totalPages);

        const baseName = file.name.replace(/\.pdf$/i, '');
        const docTitleEl = document.getElementById('docTitleInput');
        if (docTitleEl) docTitleEl.value = baseName;
        const outEl = document.getElementById('qrOutputName');
        if (outEl) outEl.value = `${baseName}_ttd_qr`;

        document.getElementById('qrOverlay')?.classList.add('hidden');
        document.getElementById('qrGeneratedBox')?.classList.add('hidden');
        document.getElementById('qrExportStatus')?.classList.add('hidden');
        document.getElementById('downloadQrPdfBtn').disabled = true;
        document.getElementById('gdriveQrPdfBtn').disabled = true;
        document.getElementById('qrPdfContainer')?.classList.remove('click-place-ready');

        document.getElementById('qrUploadView')?.classList.add('hidden');
        document.getElementById('qrStudioView')?.classList.remove('hidden');

        updateContextHint('Isi Nama Penandatangan di panel kanan, lalu klik Terbitkan & Pasang QR Polos.', false);
        updateQrPageNav();
        await renderQrPdfPage();
        zoomQrFit();
    } catch (err) {
        if (window.handlePdfLoadError) {
            window.handlePdfLoadError(err);
        } else {
            showToast('Gagal memuat PDF: ' + err.message, 'error');
        }
    }
}

function clearQrPdf() {
    qrState.pdfFile = null;
    qrState.pdfJsDoc = null;
    qrState.qrDataUrl = null;
    qrState.qrMeta = null;
    document.getElementById('qrStudioView')?.classList.add('hidden');
    document.getElementById('qrUploadView')?.classList.remove('hidden');
    document.getElementById('qrOverlay')?.classList.add('hidden');
    document.getElementById('qrGeneratedBox')?.classList.add('hidden');
}

function updateContextHint(msg, isReady) {
    const bar = document.getElementById('qrContextBar');
    const txt = document.getElementById('qrContextText');
    if (txt) txt.textContent = msg;
    if (bar) bar.classList.toggle('is-ready', Boolean(isReady));
}

function updateQrPageNav() {
    const prev = document.getElementById('qrPrevPageBtn');
    const next = document.getElementById('qrNextPageBtn');
    if (prev) prev.disabled = qrState.selectedPage <= 1;
    if (next) next.disabled = qrState.selectedPage >= qrState.totalPages;
    document.getElementById('qrCurPage').textContent = String(qrState.selectedPage);
}

async function changeQrPage(delta) {
    if (!qrState.pdfJsDoc) return;
    const next = qrState.selectedPage + delta;
    if (next < 1 || next > qrState.totalPages) return;
    qrState.selectedPage = next;
    updateQrPageNav();
    await renderQrPdfPage();
}

async function renderQrPdfPage() {
    if (!qrState.pdfJsDoc) return;
    const page = await qrState.pdfJsDoc.getPage(qrState.selectedPage);
    const baseVp = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: qrState.zoomScale });
    const canvas = document.getElementById('qrPdfCanvas');
    const ctx = canvas.getContext('2d');

    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    canvas.style.width = `${canvas.width}px`;
    canvas.style.height = `${canvas.height}px`;

    await page.render({ canvasContext: ctx, viewport }).promise;
    document.getElementById('qrZoomVal').textContent = `${Math.round(qrState.zoomScale * 100)}%`;

    // Keep QR overlay within bounds after zoom/page change
    if (qrState.qrDataUrl) {
        clampQrOverlay();
    }
    return baseVp;
}

async function zoomQrDoc(delta) {
    if (!qrState.pdfJsDoc) return;
    const prevScale = qrState.zoomScale;
    qrState.zoomScale = Math.max(0.5, Math.min(2.2, +(qrState.zoomScale + delta).toFixed(2)));
    if (qrState.zoomScale === prevScale) return;
    const ratio = qrState.zoomScale / prevScale;
    qrState.pos.x = Math.round(qrState.pos.x * ratio);
    qrState.pos.y = Math.round(qrState.pos.y * ratio);
    qrState.size = Math.max(48, Math.min(220, Math.round(qrState.size * ratio)));
    await renderQrPdfPage();
    applyQrOverlayTransform();
}

async function zoomQrFit() {
    if (!qrState.pdfJsDoc) return;
    const stage = document.getElementById('qrCanvasStage');
    const page = await qrState.pdfJsDoc.getPage(qrState.selectedPage);
    const baseVp = page.getViewport({ scale: 1 });
    const availW = Math.max(280, (stage?.clientWidth || 680) - 48);
    const fitScale = Math.max(0.5, Math.min(1.35, +(availW / baseVp.width).toFixed(2)));
    qrState.zoomScale = fitScale;
    await renderQrPdfPage();
}

// ─── Form Validation & Plain QR Generation ──────────────────────
function validateSignerName() {
    const input = document.getElementById('signerNameInput');
    const errEl = document.getElementById('signerNameErr');
    if (!input || !errEl) return true;
    const valid = input.value.trim().length > 0;
    input.setAttribute('aria-invalid', valid ? 'false' : 'true');
    errEl.classList.toggle('hidden', valid);
    return valid;
}

function onSignerNameInput() {
    const input = document.getElementById('signerNameInput');
    const val = (input?.value || '').trim();
    if (val.length > 0) {
        input.setAttribute('aria-invalid', 'false');
        document.getElementById('signerNameErr')?.classList.add('hidden');
    }
    const btn = document.getElementById('generateQrBtn');
    if (btn) btn.disabled = !val;
}

async function computeSha256Hex(file) {
    const buf = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
}

function getHubBaseOrigin() {
    if (window.location.origin && /^https?:\/\//i.test(window.location.origin)) {
        return window.location.origin;
    }
    return 'https://pdf-merger-kappa-ashy.vercel.app';
}

function renderPlainQrPng(verifyUrl) {
    return new Promise((resolve, reject) => {
        const host = document.getElementById('qrRenderHost');
        if (!host || typeof QRCode === 'undefined') {
            reject(new Error('Library QRCode belum dimuat.'));
            return;
        }
        host.innerHTML = '';
        const matrixPx = 352;
        const quietZone = 24;
        const totalPx = matrixPx + quietZone * 2; // 400x400 crisp square

        new QRCode(host, {
            text: verifyUrl,
            width: matrixPx,
            height: matrixPx,
            colorDark: '#09090b',
            colorLight: '#ffffff',
            correctLevel: QRCode.CorrectLevel.M,
        });

        setTimeout(() => {
            const finalize = (source) => {
                const out = document.createElement('canvas');
                out.width = totalPx;
                out.height = totalPx;
                const ctx = out.getContext('2d');
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, totalPx, totalPx);
                ctx.imageSmoothingEnabled = false;
                ctx.drawImage(source, quietZone, quietZone, matrixPx, matrixPx);
                resolve(out.toDataURL('image/png'));
            };

            const c = host.querySelector('canvas');
            if (c) { finalize(c); return; }
            const img = host.querySelector('img');
            if (img) {
                if (img.complete) finalize(img);
                else img.onload = () => finalize(img);
                return;
            }
            reject(new Error('Gagal merender gambar QR polos.'));
        }, 50);
    });
}

async function generatePlainQrStamp() {
    if (!validateSignerName()) {
        document.getElementById('signerNameInput')?.focus();
        return;
    }

    const name = document.getElementById('signerNameInput').value.trim();
    const role = (document.getElementById('signerRoleInput')?.value || '').trim();
    const docTitle = (document.getElementById('docTitleInput')?.value || '').trim();
    const note = (document.getElementById('signerNoteInput')?.value || '').trim();

    const btn = document.getElementById('generateQrBtn');
    const prevHtml = btn.innerHTML;
    btn.disabled = true;
    btn.textContent = 'Menerbitkan QR Polos...';

    try {
        const docHash = qrState.pdfFile ? await computeSha256Hex(qrState.pdfFile) : '';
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
                    note,
                }),
            });
            if (resp.ok) {
                signed = await resp.json();
                isServerSigned = true;
            }
        } catch (netErr) {
            console.warn('QR Sign API offline, using local preview mode:', netErr);
        }

        if (!signed || !signed.d || !signed.s) {
            const nowIso = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
            const fallbackId = 'LOCAL-' + Date.now().toString(36).toUpperCase().slice(-6);
            const fallbackPayload = { v: 1, id: fallbackId, n: name, r: role, doc: docTitle, h: docHash.slice(0, 32), t: nowIso, note };
            const rawB64 = btoa(unescape(encodeURIComponent(JSON.stringify(fallbackPayload))))
                .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
            signed = { id: fallbackId, timestamp: nowIso, d: rawB64, s: 'LOCAL_PREVIEW', payload: fallbackPayload };
        }

        const verifyUrl = `${getHubBaseOrigin()}/qr-signature.html?d=${encodeURIComponent(signed.d)}&s=${encodeURIComponent(signed.s)}`;
        const plainQrDataUrl = await renderPlainQrPng(verifyUrl);

        qrState.qrDataUrl = plainQrDataUrl;
        qrState.qrMeta = {
            id: signed.id,
            d: signed.d,
            s: signed.s,
            verifyUrl,
            timestamp: signed.timestamp,
            isServerSigned,
        };

        // Update mini preview box
        const thumb = document.getElementById('qrMiniThumb');
        if (thumb) thumb.src = plainQrDataUrl;
        const tag = document.getElementById('qrGenStatusTag');
        if (tag) {
            tag.textContent = isServerSigned ? 'QR Terverifikasi Server' : 'Mode Preview Lokal';
            tag.classList.toggle('is-demo', !isServerSigned);
        }
        document.getElementById('qrGenIdCode').textContent = signed.id;
        document.getElementById('qrGeneratedBox')?.classList.remove('hidden');

        // Mount QR onto PDF preview (default to bottom-right standard signature spot)
        const overlayImg = document.getElementById('qrOverlayImg');
        if (overlayImg) overlayImg.src = plainQrDataUrl;
        document.getElementById('qrOverlay')?.classList.remove('hidden');
        document.getElementById('qrPdfContainer')?.classList.add('click-place-ready');

        placeQrPreset('bottom-right');

        document.getElementById('downloadQrPdfBtn').disabled = false;
        document.getElementById('gdriveQrPdfBtn').disabled = false;
        updateContextHint('QR Polos terpasang. Klik area halaman, pilih preset sudut, atau seret QR lalu klik Unduh PDF.', true);

        showToast(
            isServerSigned
                ? `QR Polos (${signed.id}) berhasil diterbitkan.`
                : 'QR Polos dibuat dalam mode preview lokal (server Vercel tidak aktif).',
            isServerSigned ? 'success' : 'warning',
            3500
        );
    } catch (err) {
        showToast('Gagal membuat QR Polos: ' + err.message, 'error');
    } finally {
        btn.disabled = false;
        btn.innerHTML = prevHtml;
    }
}

function copyGeneratedQrId() {
    if (!qrState.qrMeta?.id) return;
    navigator.clipboard?.writeText(qrState.qrMeta.id)
        .then(() => showToast(`ID ${qrState.qrMeta.id} disalin ke clipboard.`, 'success', 2000))
        .catch(() => showToast('Gagal menyalin ID.', 'warning'));
}

function openGeneratedInVerifyTab() {
    if (!qrState.qrMeta) return;
    switchPrimaryMode('verify');
    verifyQrToken(qrState.qrMeta.d, qrState.qrMeta.s, 'Pratinjau Langsung');
}

// ─── QR Positioning: Click-to-Move, Corner Presets, Drag, Resize, Nudge ─
function applyQrOverlayTransform() {
    const overlay = document.getElementById('qrOverlay');
    if (!overlay) return;
    overlay.style.left = `${qrState.pos.x}px`;
    overlay.style.top = `${qrState.pos.y}px`;
    overlay.style.width = `${qrState.size}px`;
    overlay.style.height = `${qrState.size}px`;

    document.getElementById('qrPosX').textContent = String(Math.round(qrState.pos.x));
    document.getElementById('qrPosY').textContent = String(Math.round(qrState.pos.y));
    document.getElementById('qrPosSize').textContent = String(Math.round(qrState.size));
    document.getElementById('qrSizeRange').value = String(Math.round(qrState.size));
    document.getElementById('qrSizeReadout').textContent = `${Math.round(qrState.size)}px`;

    document.querySelectorAll('.qr-chip-btn').forEach(btn => {
        const map = { S: 64, M: 88, L: 120 };
        btn.classList.toggle('active', map[btn.textContent.trim()] === Math.round(qrState.size));
    });
}

function clampQrOverlay() {
    const container = document.getElementById('qrPdfContainer');
    if (!container) return;
    const maxX = Math.max(0, container.clientWidth - qrState.size);
    const maxY = Math.max(0, container.clientHeight - qrState.size);
    qrState.pos.x = Math.max(0, Math.min(qrState.pos.x, maxX));
    qrState.pos.y = Math.max(0, Math.min(qrState.pos.y, maxY));
    applyQrOverlayTransform();
}

function scrollStageToQr() {
    const stage = document.getElementById('qrCanvasStage');
    const overlay = document.getElementById('qrOverlay');
    if (!stage || !overlay || overlay.classList.contains('hidden')) return;
    const targetTop = Math.max(0, qrState.pos.y - Math.round((stage.clientHeight - qrState.size) / 2));
    stage.scrollTo({ top: targetTop, behavior: 'smooth' });
}

function placeQrPreset(preset) {
    if (!qrState.qrDataUrl) {
        showToast('Terbitkan QR Polos terlebih dahulu.', 'warning');
        return;
    }
    const container = document.getElementById('qrPdfContainer');
    if (!container) return;
    const w = container.clientWidth;
    const h = container.clientHeight;
    const margin = Math.max(24, Math.round(w * 0.06));

    if (preset === 'bottom-left') {
        qrState.pos.x = margin;
        qrState.pos.y = Math.max(margin, h - qrState.size - margin);
    } else if (preset === 'bottom-center') {
        qrState.pos.x = Math.round((w - qrState.size) / 2);
        qrState.pos.y = Math.max(margin, h - qrState.size - margin);
    } else {
        qrState.pos.x = Math.max(margin, w - qrState.size - margin);
        qrState.pos.y = Math.max(margin, h - qrState.size - margin);
    }
    clampQrOverlay();
    scrollStageToQr();
}

function setQrSize(px) {
    qrState.size = Math.max(48, Math.min(220, px));
    clampQrOverlay();
}

function nudgeQr(dx, dy) {
    if (!qrState.qrDataUrl) {
        showToast('Terbitkan QR Polos terlebih dahulu.', 'warning');
        return;
    }
    qrState.pos.x += dx;
    qrState.pos.y += dy;
    clampQrOverlay();
}

function initQrOverlayInteractions() {
    const container = document.getElementById('qrPdfContainer');
    const overlay = document.getElementById('qrOverlay');
    const handle = document.getElementById('qrResizeHandle');
    if (!container || !overlay || !handle) return;

    let dragMode = null;
    let startX = 0, startY = 0, startL = 0, startT = 0, startSize = 88;
    let didMove = false;

    // Click anywhere on PDF page to move QR immediately (super fast & mobile friendly!)
    container.addEventListener('click', (e) => {
        if (!qrState.qrDataUrl || didMove) return;
        if (e.target.closest('#qrOverlay')) return;
        const rect = container.getBoundingClientRect();
        const clickX = e.clientX - rect.left;
        const clickY = e.clientY - rect.top;
        qrState.pos.x = Math.round(clickX - qrState.size / 2);
        qrState.pos.y = Math.round(clickY - qrState.size / 2);
        clampQrOverlay();
    });

    const onStart = (e, mode) => {
        const src = e.touches ? e.touches[0] : e;
        dragMode = mode;
        didMove = false;
        startX = src.clientX;
        startY = src.clientY;
        startL = qrState.pos.x;
        startT = qrState.pos.y;
        startSize = qrState.size;
        e.preventDefault();
        e.stopPropagation();
    };

    overlay.addEventListener('mousedown', (e) => { if (e.target !== handle) onStart(e, 'drag'); });
    overlay.addEventListener('touchstart', (e) => { if (e.target !== handle) onStart(e, 'drag'); }, { passive: false });
    handle.addEventListener('mousedown', (e) => onStart(e, 'resize'));
    handle.addEventListener('touchstart', (e) => onStart(e, 'resize'), { passive: false });

    const onMove = (e) => {
        if (!dragMode) return;
        const src = e.touches ? e.touches[0] : e;
        const dx = src.clientX - startX;
        const dy = src.clientY - startY;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) didMove = true;

        if (dragMode === 'drag') {
            qrState.pos.x = startL + dx;
            qrState.pos.y = startT + dy;
        } else {
            const delta = Math.max(dx, dy);
            qrState.size = Math.max(48, Math.min(220, Math.round(startSize + delta)));
        }
        clampQrOverlay();
    };

    const onEnd = () => {
        if (dragMode) {
            dragMode = null;
            setTimeout(() => { didMove = false; }, 50);
        }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('mouseup', onEnd);
    window.addEventListener('touchend', onEnd);

    // Keyboard arrow nudge when QR overlay is focused
    overlay.addEventListener('keydown', (e) => {
        const step = e.shiftKey ? 16 : 4;
        if (e.key === 'ArrowLeft') { e.preventDefault(); nudgeQr(-step, 0); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); nudgeQr(step, 0); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); nudgeQr(0, -step); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); nudgeQr(0, step); }
    });
}

// ─── Build & Export Signed PDF with Plain QR + Metadata ─────────
async function buildSignedQrPdfBlob() {
    const arrayBuffer = await qrState.pdfFile.arrayBuffer();
    const pdfDoc = await PDFLib.PDFDocument.load(arrayBuffer);

    const base64 = qrState.qrDataUrl.split(',')[1];
    const binary = atob(base64);
    const pngBytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) pngBytes[i] = binary.charCodeAt(i);

    const qrImg = await pdfDoc.embedPng(pngBytes);
    const pdfPage = pdfDoc.getPage(qrState.selectedPage - 1);
    const { width: pageW, height: pageH } = pdfPage.getSize();

    const canvas = document.getElementById('qrPdfCanvas');
    const scaleX = pageW / canvas.width;
    const scaleY = pageH / canvas.height;

    const pdfX = qrState.pos.x * scaleX;
    const pdfW = qrState.size * scaleX;
    const pdfH = qrState.size * scaleY;
    const pdfY = pageH - (qrState.pos.y * scaleY) - pdfH;

    pdfPage.drawImage(qrImg, { x: pdfX, y: pdfY, width: pdfW, height: pdfH });

    if (qrState.qrMeta?.d && qrState.qrMeta?.s) {
        pdfDoc.setKeywords([`OMNI_QR_SIG:d=${qrState.qrMeta.d}&s=${qrState.qrMeta.s}`]);
        pdfDoc.setProducer('Omni PDF QR Sign');
    }

    const outBytes = await pdfDoc.save();
    return new Blob([outBytes], { type: 'application/pdf' });
}

async function exportSignedQrPdf() {
    if (!qrState.pdfFile || !qrState.qrDataUrl) return;
    const statusBox = document.getElementById('qrExportStatus');
    statusBox.className = 'status-box';
    statusBox.textContent = 'Menyusun dokumen PDF bertanda tangan QR...';
    statusBox.classList.remove('hidden');

    try {
        const blob = await buildSignedQrPdfBlob();
        let name = (document.getElementById('qrOutputName')?.value || 'dokumen_ttd_qr').trim();
        if (!name.toLowerCase().endsWith('.pdf')) name += '.pdf';

        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 10000);

        statusBox.className = 'status-box success';
        statusBox.textContent = `Berhasil! "${name}" telah diunduh.`;
    } catch (err) {
        statusBox.className = 'status-box error';
        statusBox.textContent = 'Gagal menyimpan PDF: ' + err.message;
    }
}

async function exportSignedQrToGDrive() {
    if (!qrState.pdfFile || !qrState.qrDataUrl) return;
    const statusBox = document.getElementById('qrExportStatus');
    statusBox.className = 'status-box';
    statusBox.textContent = 'Menyiapkan PDF untuk Google Drive...';
    statusBox.classList.remove('hidden');

    try {
        const blob = await buildSignedQrPdfBlob();
        let name = (document.getElementById('qrOutputName')?.value || 'dokumen_ttd_qr').trim();
        if (!name.toLowerCase().endsWith('.pdf')) name += '.pdf';

        await uploadBlobToGDrive(blob, name, {
            onStart: () => { statusBox.textContent = 'Mengunggah ke Google Drive...'; },
            onSuccess: (res) => {
                statusBox.className = 'status-box success';
                const esc = window.escapeHtml || (s => String(s));
                statusBox.innerHTML = `Berhasil disimpan ke Drive: <strong>${esc(res.name)}</strong> <a href="${esc(res.webViewLink)}" target="_blank" rel="noopener" style="text-decoration:underline; margin-left:6px;">Buka</a>`;
            },
            onError: (err) => {
                statusBox.className = 'status-box error';
                statusBox.textContent = 'Gagal unggah ke Drive: ' + err.message;
            },
        });
    } catch (err) {
        statusBox.className = 'status-box error';
        statusBox.textContent = 'Gagal memproses PDF: ' + err.message;
    }
}

// ================================================================
// MODE 2: VERIFIKASI TTD QR
// ================================================================

function switchVerifySubTab(tab, btnEl) {
    if (tab !== 'camera' && verifyCameraStream) stopQrCameraScan();
    document.querySelectorAll('.qr-v-tab').forEach(t => {
        t.classList.remove('active');
        t.setAttribute('aria-selected', 'false');
    });
    document.querySelectorAll('.qr-v-pane').forEach(p => p.classList.remove('active'));
    if (btnEl) {
        btnEl.classList.add('active');
        btnEl.setAttribute('aria-selected', 'true');
    }
    const map = { pdf: 'vPanePdf', camera: 'vPaneCam', url: 'vPaneUrl' };
    document.getElementById(map[tab])?.classList.add('active');
}

function initVerifyDropZone() {
    const drop = document.getElementById('verifyPdfDrop');
    const input = document.getElementById('verifyPdfInput');
    if (!drop || !input) return;

    drop.addEventListener('dragover', (e) => {
        e.preventDefault();
        drop.classList.add('dragover');
    });
    drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
    drop.addEventListener('drop', (e) => {
        e.preventDefault();
        drop.classList.remove('dragover');
        if (e.dataTransfer.files.length > 0) verifyUploadedQrPdf(e.dataTransfer.files[0]);
    });
    input.addEventListener('change', (e) => {
        if (e.target.files.length > 0) verifyUploadedQrPdf(e.target.files[0]);
        e.target.value = '';
    });
}

function showVerifyStatusBox(msg, type = 'info') {
    const box = document.getElementById('verifyStatusBox');
    if (!box) return;
    box.textContent = msg;
    box.className = `status-box ${type === 'error' ? 'error' : type === 'success' ? 'success' : ''}`;
    box.classList.remove('hidden');
}

function hideVerifyStatusBox() {
    document.getElementById('verifyStatusBox')?.classList.add('hidden');
}

function extractQrParams(text) {
    if (!text) return null;
    const str = String(text).trim();
    const metaMatch = str.match(/OMNI_QR_SIG:d=([A-Za-z0-9\-_]+)&s=([A-Za-z0-9\-_]+)/);
    if (metaMatch) return { d: metaMatch[1], s: metaMatch[2] };

    try {
        const parsed = new URL(str, window.location.origin);
        const d = parsed.searchParams.get('d');
        const s = parsed.searchParams.get('s');
        if (d && s) return { d, s };
    } catch (_) {}

    const rawMatch = str.match(/(?:^|[?&])d=([^&\s]+)&s=([^&\s]+)/);
    if (rawMatch) return { d: decodeURIComponent(rawMatch[1]), s: decodeURIComponent(rawMatch[2]) };
    return null;
}

function setVerifyUrlErr(msg) {
    const input = document.getElementById('vUrlInput');
    const errEl = document.getElementById('vUrlErr');
    if (input) input.setAttribute('aria-invalid', 'true');
    if (errEl) {
        errEl.textContent = msg;
        errEl.classList.remove('hidden');
    }
}

function clearVerifyUrlErr() {
    const input = document.getElementById('vUrlInput');
    const errEl = document.getElementById('vUrlErr');
    if (input) input.setAttribute('aria-invalid', 'false');
    if (errEl) {
        errEl.textContent = '';
        errEl.classList.add('hidden');
    }
}

function verifyManualQrUrl() {
    clearVerifyUrlErr();
    const input = document.getElementById('vUrlInput');
    const val = (input?.value || '').trim();
    if (!val) {
        setVerifyUrlErr('Harap tempel tautan verifikasi QR terlebih dahulu.');
        input?.focus();
        return;
    }
    const parsed = extractQrParams(val);
    if (!parsed) {
        setVerifyUrlErr('Format tautan tidak valid. Pastikan memuat parameter ?d=...&s=...');
        input?.focus();
        return;
    }
    verifyQrToken(parsed.d, parsed.s, 'Input Tautan');
}

async function verifyQrToken(d, s, sourceLabel = 'QR Code') {
    showVerifyStatusBox('Memverifikasi keaslian tanda tangan kriptografi...', 'info');

    if (s === 'LOCAL_PREVIEW') {
        try {
            const pad = '='.repeat((4 - (d.length % 4)) % 4);
            const b64 = (d + pad).replace(/-/g, '+').replace(/_/g, '/');
            const payload = JSON.parse(decodeURIComponent(escape(atob(b64))));
            hideVerifyStatusBox();
            renderAuditCertificate('warning', payload, 'QR ini dibuat pada mode preview lokal tanpa verifikasi server Vercel.', sourceLabel);
            return;
        } catch (_) {
            hideVerifyStatusBox();
            renderAuditCertificate('invalid', null, 'Payload preview lokal rusak atau tidak dapat dibaca.', sourceLabel);
            return;
        }
    }

    try {
        const resp = await fetch('/api/qr-sign', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'verify', d, s }),
        });
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => ({}));
            throw new Error(errJson.error || `Server status ${resp.status}`);
        }
        const result = await resp.json();
        hideVerifyStatusBox();
        if (result.valid && result.payload) {
            renderAuditCertificate('valid', result.payload, 'Tanda tangan kriptografi HMAC-SHA256 valid dan tidak dimodifikasi.', sourceLabel);
        } else {
            renderAuditCertificate('invalid', null, result.reason || 'Tanda tangan tidak valid atau telah dimodifikasi.', sourceLabel);
        }
    } catch (err) {
        hideVerifyStatusBox();
        renderAuditCertificate('invalid', null, 'Gagal menghubungi server verifikasi (/api/qr-sign): ' + err.message, sourceLabel);
    }
}

function copyVerifiedSignatureId(id) {
    if (!id) return;
    navigator.clipboard?.writeText(id)
        .then(() => showToast(`ID ${id} disalin ke clipboard.`, 'success', 2000))
        .catch(() => showToast('Gagal menyalin ID.', 'warning'));
}

function renderAuditCertificate(status, payload, subtitle, sourceLabel) {
    const container = document.getElementById('verifyResultSection');
    if (!container) return;

    const esc = window.escapeHtml || (v => String(v ?? ''));
    lastVerifiedDocHash = payload && payload.h ? String(payload.h).toLowerCase() : '';

    let cssClass = 'is-invalid';
    let tagText = 'TIDAK VALID';
    let iconClass = 'ph ph-x-circle';
    let title = 'Tanda Tangan Tidak Valid';

    if (status === 'valid') {
        cssClass = 'is-valid';
        tagText = 'TERVERIFIKASI';
        iconClass = 'ph ph-shield-check';
        title = 'Tanda Tangan Digital Terverifikasi';
    } else if (status === 'warning') {
        cssClass = 'is-warning';
        tagText = 'PREVIEW LOKAL';
        iconClass = 'ph ph-warning';
        title = 'Preview Lokal (Belum Tersertifikasi Server)';
    }

    let bodyHtml = '';
    if (payload) {
        let formattedDate = payload.t || '-';
        try {
            if (payload.t) {
                formattedDate = new Date(payload.t).toLocaleString('id-ID', {
                    weekday: 'short',
                    day: '2-digit',
                    month: 'long',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                    timeZoneName: 'short',
                });
            }
        } catch (_) {}

        const sigIdSafe = esc(payload.id || '-');
        const noteCell = payload.note ? `
            <div class="verify-meta-cell full-span">
                <div class="verify-meta-key">Catatan Penandatangan</div>
                <div class="verify-meta-val" style="font-weight: 500;">${esc(payload.note)}</div>
            </div>
        ` : '';

        bodyHtml = `
            <div class="verify-meta-table">
                <div class="verify-meta-cell">
                    <div class="verify-meta-key">Nama Penandatangan</div>
                    <div class="verify-meta-val">${esc(payload.n || '-')}</div>
                </div>
                <div class="verify-meta-cell">
                    <div class="verify-meta-key">Jabatan / Instansi</div>
                    <div class="verify-meta-val">${esc(payload.r || '-')}</div>
                </div>
                <div class="verify-meta-cell">
                    <div class="verify-meta-key">ID Tanda Tangan</div>
                    <div class="verify-meta-val">
                        <code>${sigIdSafe}</code>
                        <button type="button" class="qr-mini-copy" onclick="copyVerifiedSignatureId('${sigIdSafe}')">Salin</button>
                    </div>
                </div>
                <div class="verify-meta-cell">
                    <div class="verify-meta-key">Waktu Penandatanganan</div>
                    <div class="verify-meta-val">${esc(formattedDate)}</div>
                </div>
                <div class="verify-meta-cell">
                    <div class="verify-meta-key">Judul / Nomor Dokumen</div>
                    <div class="verify-meta-val">${esc(payload.doc || '-')}</div>
                </div>
                <div class="verify-meta-cell">
                    <div class="verify-meta-key">Sumber Verifikasi</div>
                    <div class="verify-meta-val">${esc(sourceLabel)}</div>
                </div>
                ${noteCell}
            </div>
        `;

        if (payload.h) {
            bodyHtml += `
                <div class="verify-hash-footer">
                    <div>
                        <div class="verify-meta-key">Sidik Jari Dokumen Asli (SHA-256)</div>
                        <div class="verify-meta-val"><code>${esc(payload.h)}...</code></div>
                    </div>
                    <div>
                        <button type="button" class="btn btn-secondary qr-btn-sm" onclick="document.getElementById('vOrigHashInput').click()">
                            Cek Kecocokan File Asli
                        </button>
                        <input type="file" id="vOrigHashInput" accept=".pdf,application/pdf" hidden onchange="checkQrOrigFileHash(this.files[0])">
                    </div>
                    <div id="vHashCheckResult" class="verify-hash-status hidden" role="status" aria-live="polite"></div>
                </div>
            `;
        }
    }

    container.innerHTML = `
        <div class="verify-cert-panel ${cssClass}">
            <div class="verify-cert-header">
                <div class="verify-cert-head-left">
                    <i class="${iconClass} verify-cert-icon" aria-hidden="true"></i>
                    <div>
                        <h2 class="verify-cert-title">${title}</h2>
                        <p class="verify-cert-sub">${esc(subtitle)}</p>
                    </div>
                </div>
                <span class="verify-status-tag">${tagText}</span>
            </div>
            ${bodyHtml}
        </div>
    `;
    container.classList.remove('hidden');
    container.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function checkQrOrigFileHash(file) {
    if (!file || !lastVerifiedDocHash) return;
    const out = document.getElementById('vHashCheckResult');
    if (!out) return;

    try {
        const hex = (await computeSha256Hex(file)).slice(0, lastVerifiedDocHash.length);
        out.classList.remove('hidden', 'match', 'mismatch');
        if (hex === lastVerifiedDocHash) {
            out.classList.add('match');
            out.textContent = 'COCOK 100%: File PDF asli identik dengan dokumen yang ditandatangani.';
        } else {
            out.classList.add('mismatch');
            out.textContent = 'TIDAK COCOK: Hash file ini berbeda dari dokumen PDF asli sebelum penandatanganan.';
        }
    } catch (err) {
        showToast('Gagal menghitung hash file: ' + err.message, 'error');
    }
}

async function verifyUploadedQrPdf(file) {
    if (!file || !file.name.toLowerCase().endsWith('.pdf')) {
        showToast('Harap pilih file berformat PDF.', 'warning');
        return;
    }

    showVerifyStatusBox('Membaca metadata dan memindai kode QR pada PDF...', 'info');
    try {
        const buf = await file.arrayBuffer();
        const pdfDoc = await pdfjsLib.getDocument({ data: buf }).promise;

        // 1. Instant PDF Keywords metadata check
        try {
            const meta = await pdfDoc.getMetadata();
            const extracted = extractQrParams(meta?.info?.Keywords || '');
            if (extracted) {
                await verifyQrToken(extracted.d, extracted.s, `PDF (${file.name})`);
                return;
            }
        } catch (_) {}

        // 2. Visual fallback scan via jsQR (last page first since signatures are usually at the end!)
        if (typeof jsQR === 'undefined') {
            throw new Error('Library pemindai QR (jsQR) belum dimuat.');
        }

        const total = pdfDoc.numPages;
        const pageOrder = [];
        for (let p = total; p >= 1 && pageOrder.length < 10; p--) pageOrder.push(p);

        const scanCanvas = document.createElement('canvas');
        const scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });

        for (const p of pageOrder) {
            showVerifyStatusBox(`Memindai QR polos pada halaman ${p} dari ${total}...`, 'info');
            const page = await pdfDoc.getPage(p);
            const vp = page.getViewport({ scale: 2.4 });
            scanCanvas.width = vp.width;
            scanCanvas.height = vp.height;
            await page.render({ canvasContext: scanCtx, viewport: vp }).promise;

            const imgData = scanCtx.getImageData(0, 0, scanCanvas.width, scanCanvas.height);
            const found = jsQR(imgData.data, imgData.width, imgData.height, { inversionAttempts: 'dontInvert' });
            if (found?.data) {
                const extracted = extractQrParams(found.data);
                if (extracted) {
                    await verifyQrToken(extracted.d, extracted.s, `Scan QR PDF Hal. ${p}`);
                    return;
                }
            }
        }

        hideVerifyStatusBox();
        renderAuditCertificate('invalid', null, `Tidak ditemukan kode QR Tanda Tangan Omni PDF pada file "${file.name}".`, `PDF (${file.name})`);
    } catch (err) {
        hideVerifyStatusBox();
        if (!window.handlePdfLoadError || !window.handlePdfLoadError(err)) {
            showToast('Gagal memeriksa PDF: ' + err.message, 'error');
        }
    }
}

async function startQrCameraScan() {
    if (!navigator.mediaDevices?.getUserMedia) {
        showToast('Browser atau perangkat ini tidak mendukung akses kamera.', 'warning');
        return;
    }
    if (typeof jsQR === 'undefined') {
        showToast('Library pemindai QR belum dimuat.', 'error');
        return;
    }

    try {
        verifyCameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        const video = document.getElementById('vQrVideo');
        video.srcObject = verifyCameraStream;
        await video.play();

        document.getElementById('vCameraWrap')?.classList.remove('hidden');
        document.getElementById('vStartCamBtn')?.classList.add('hidden');
        document.getElementById('vStopCamBtn')?.classList.remove('hidden');

        const off = document.createElement('canvas');
        const offCtx = off.getContext('2d', { willReadFrequently: true });

        const tick = () => {
            if (!verifyCameraStream) return;
            if (video.readyState === video.HAVE_ENOUGH_DATA) {
                off.width = video.videoWidth;
                off.height = video.videoHeight;
                offCtx.drawImage(video, 0, 0, off.width, off.height);
                const imgData = offCtx.getImageData(0, 0, off.width, off.height);
                const code = jsQR(imgData.data, imgData.width, imgData.height, { inversionAttempts: 'dontInvert' });
                if (code?.data) {
                    const extracted = extractQrParams(code.data);
                    if (extracted) {
                        stopQrCameraScan();
                        showToast('Kode QR terdeteksi. Memverifikasi...', 'success', 2000);
                        verifyQrToken(extracted.d, extracted.s, 'Kamera');
                        return;
                    }
                }
            }
            verifyCameraRaf = requestAnimationFrame(tick);
        };
        verifyCameraRaf = requestAnimationFrame(tick);
    } catch (err) {
        showToast('Tidak dapat mengakses kamera: ' + err.message, 'error');
    }
}

function stopQrCameraScan() {
    if (verifyCameraRaf) {
        cancelAnimationFrame(verifyCameraRaf);
        verifyCameraRaf = null;
    }
    if (verifyCameraStream) {
        verifyCameraStream.getTracks().forEach(t => t.stop());
        verifyCameraStream = null;
    }
    const video = document.getElementById('vQrVideo');
    if (video) video.srcObject = null;
    document.getElementById('vCameraWrap')?.classList.add('hidden');
    document.getElementById('vStartCamBtn')?.classList.remove('hidden');
    document.getElementById('vStopCamBtn')?.classList.add('hidden');
}

function formatBytes(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}
