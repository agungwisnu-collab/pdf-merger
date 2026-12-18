/** ============================================================
 *  verify-qr.js — Stateless QR Digital Signature Verification
 *  Supports:
 *  1. Direct URL verification (?d=...&s=...)
 *  2. Uploaded Signed PDF (metadata extraction + jsQR visual page scan)
 *  3. Live Camera QR Scanner (getUserMedia + jsQR)
 *  4. Optional Original PDF SHA-256 Integrity Check
 * ============================================================ */

if (typeof pdfjsLib !== 'undefined') {
    pdfjsLib.GlobalWorkerOptions.workerSrc =
        'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}

let cameraStream = null;
let cameraScanRaf = null;
let lastVerifiedDocHash = '';

document.addEventListener('DOMContentLoaded', () => {
    initDropZone();

    // Auto-verify if opened with ?d=...&s=... query params (e.g. from scanning QR on phone)
    const params = new URLSearchParams(window.location.search);
    const d = params.get('d');
    const s = params.get('s');
    if (d && s) {
        verifyToken(d, s, 'Tautan QR');
    }
});

function initDropZone() {
    const drop = document.getElementById('pdfVerifyDrop');
    const input = document.getElementById('pdfVerifyInput');
    if (!drop || !input) return;

    drop.addEventListener('dragover', (e) => {
        e.preventDefault();
        drop.classList.add('dragover');
    });
    drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
    drop.addEventListener('drop', (e) => {
        e.preventDefault();
        drop.classList.remove('dragover');
        if (e.dataTransfer.files.length > 0) {
            verifyUploadedPdf(e.dataTransfer.files[0]);
        }
    });
    input.addEventListener('change', (e) => {
        if (e.target.files.length > 0) {
            verifyUploadedPdf(e.target.files[0]);
        }
        e.target.value = '';
    });
}

function showVerifyStatus(msg, type = 'info') {
    const box = document.getElementById('statusBox');
    if (!box) return;
    box.textContent = msg;
    box.className = `status-box ${type === 'error' ? 'error' : type === 'success' ? 'success' : ''}`;
    box.classList.remove('hidden');
}

function hideVerifyStatus() {
    document.getElementById('statusBox')?.classList.add('hidden');
}

function extractDsFromText(text) {
    if (!text) return null;
    const str = String(text).trim();

    // Pattern 1: Embedded PDF metadata token OMNI_QR_SIG:d=...&s=...
    const metaMatch = str.match(/OMNI_QR_SIG:d=([A-Za-z0-9\-_]+)&s=([A-Za-z0-9\-_]+)/);
    if (metaMatch) {
        return { d: metaMatch[1], s: metaMatch[2] };
    }

    // Pattern 2: Full or relative URL with ?d=...&s=...
    try {
        const parsed = new URL(str, window.location.origin);
        const d = parsed.searchParams.get('d');
        const s = parsed.searchParams.get('s');
        if (d && s) return { d, s };
    } catch (_) {}

    // Pattern 3: Raw query string d=...&s=...
    const rawMatch = str.match(/(?:^|[?&])d=([^&\s]+)&s=([^&\s]+)/);
    if (rawMatch) {
        return {
            d: decodeURIComponent(rawMatch[1]),
            s: decodeURIComponent(rawMatch[2])
        };
    }

    return null;
}

function switchVerifyMethod(method, btnEl) {
    if (method !== 'camera' && cameraStream) {
        stopCameraScan();
    }
    document.querySelectorAll('.verify-mode-tab').forEach(t => {
        t.classList.remove('active');
        t.setAttribute('aria-selected', 'false');
    });
    document.querySelectorAll('.verify-tab-pane').forEach(p => p.classList.remove('active'));

    if (btnEl) {
        btnEl.classList.add('active');
        btnEl.setAttribute('aria-selected', 'true');
    }
    const panelMap = { pdf: 'panelPdf', camera: 'panelCamera', url: 'panelUrl' };
    document.getElementById(panelMap[method])?.classList.add('active');
}

function setManualUrlError(msg) {
    const input = document.getElementById('qrUrlInput');
    const errEl = document.getElementById('qrUrlError');
    if (input) input.setAttribute('aria-invalid', 'true');
    if (errEl) {
        errEl.textContent = msg;
        errEl.classList.remove('hidden');
    }
}

function clearManualUrlError() {
    const input = document.getElementById('qrUrlInput');
    const errEl = document.getElementById('qrUrlError');
    if (input) input.setAttribute('aria-invalid', 'false');
    if (errEl) {
        errEl.textContent = '';
        errEl.classList.add('hidden');
    }
}

function copyVerifiedId(sigId) {
    if (!sigId) return;
    navigator.clipboard?.writeText(sigId)
        .then(() => showToast(`ID ${sigId} disalin ke clipboard.`, 'success', 2000))
        .catch(() => showToast('Gagal menyalin ID.', 'warning'));
}

function verifyFromManualUrl() {
    clearManualUrlError();
    const input = document.getElementById('qrUrlInput');
    const val = (input?.value || '').trim();
    if (!val) {
        setManualUrlError('Harap tempel tautan verifikasi QR terlebih dahulu.');
        input?.focus();
        return;
    }
    const parsed = extractDsFromText(val);
    if (!parsed) {
        setManualUrlError('Format tautan tidak valid. Pastikan tautan memuat parameter ?d=...&s=...');
        input?.focus();
        return;
    }
    verifyToken(parsed.d, parsed.s, 'Input Tautan');
}

// ─── Core Cryptographic Verification ────────────────────────────
async function verifyToken(d, s, sourceLabel = 'QR Code') {
    hideVerifyStatus();
    showVerifyStatus('⏳ Memverifikasi keaslian tanda tangan kriptografi...', 'info');

    // Handle local preview mode gracefully
    if (s === 'LOCAL_PREVIEW') {
        try {
            const pad = '='.repeat((4 - (d.length % 4)) % 4);
            const b64 = (d + pad).replace(/-/g, '+').replace(/_/g, '/');
            const jsonStr = decodeURIComponent(escape(atob(b64)));
            const payload = JSON.parse(jsonStr);
            hideVerifyStatus();
            renderResultCard('warning', payload, 'Kode QR ini dibuat dalam Mode Preview Lokal (tanpa verifikasi server Vercel). Untuk tanda tangan kriptografi resmi, terbitkan melalui deployment Vercel.', sourceLabel);
            return;
        } catch (err) {
            hideVerifyStatus();
            renderResultCard('invalid', null, 'Payload preview lokal rusak atau tidak valid.', sourceLabel);
            return;
        }
    }

    try {
        const resp = await fetch('/api/qr-sign', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'verify', d, s })
        });

        if (!resp.ok) {
            const errJson = await resp.json().catch(() => ({}));
            throw new Error(errJson.error || `Server status ${resp.status}`);
        }

        const result = await resp.json();
        hideVerifyStatus();

        if (result.valid && result.payload) {
            renderResultCard('valid', result.payload, 'Tanda tangan kriptografi HMAC-SHA256 valid dan tidak dimodifikasi.', sourceLabel);
        } else {
            renderResultCard('invalid', null, result.reason || 'Tanda tangan tidak valid atau telah diubah.', sourceLabel);
        }
    } catch (err) {
        hideVerifyStatus();
        renderResultCard('invalid', null, 'Gagal menghubungi server verifikasi (/api/qr-sign): ' + err.message, sourceLabel);
    }
}

function renderResultCard(status, payload, subtitle, sourceLabel) {
    const container = document.getElementById('verifyResultSection');
    if (!container) return;

    const esc = window.escapeHtml || (v => String(v ?? ''));
    lastVerifiedDocHash = payload && payload.h ? String(payload.h).toLowerCase() : '';

    let cssClass = 'is-invalid';
    let pillText = 'TIDAK VALID';
    let iconClass = 'ph ph-x-circle';
    let title = 'Tanda Tangan Tidak Valid';

    if (status === 'valid') {
        cssClass = 'is-valid';
        pillText = 'TERVERIFIKASI';
        iconClass = 'ph ph-shield-check';
        title = 'Tanda Tangan Digital Terverifikasi';
    } else if (status === 'warning') {
        cssClass = 'is-warning';
        pillText = 'PREVIEW LOKAL';
        iconClass = 'ph ph-warning';
        title = 'Preview Lokal (Belum Tersertifikasi Server)';
    }

    let detailsHtml = '';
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
                    timeZoneName: 'short'
                });
            }
        } catch (_) {}

        const sigIdSafe = esc(payload.id || '-');
        const noteRow = payload.note ? `
            <div class="verify-meta-cell full-span">
                <div class="verify-meta-key">Catatan Penandatangan</div>
                <div class="verify-meta-val" style="font-weight: 500;">${esc(payload.note)}</div>
            </div>
        ` : '';

        detailsHtml = `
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
                        <button type="button" class="verify-copy-btn" onclick="copyVerifiedId('${sigIdSafe}')">Salin</button>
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
                ${noteRow}
            </div>
        `;

        if (payload.h) {
            detailsHtml += `
                <div class="verify-hash-footer">
                    <div>
                        <div class="verify-meta-key">Sidik Jari Dokumen Asli (SHA-256)</div>
                        <div class="verify-meta-val"><code>${esc(payload.h)}...</code></div>
                    </div>
                    <div>
                        <button type="button" class="btn btn-secondary sig-btn-compact" onclick="document.getElementById('origHashCheckInput').click()">
                            Cek Kecocokan File Asli
                        </button>
                        <input type="file" id="origHashCheckInput" accept=".pdf,application/pdf" hidden onchange="checkOriginalFileIntegrity(this.files[0])">
                    </div>
                    <div id="hashCheckResult" class="verify-hash-status hidden" role="status" aria-live="polite"></div>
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
                <span class="verify-status-tag">${pillText}</span>
            </div>
            ${detailsHtml}
        </div>
    `;
    container.classList.remove('hidden');
    container.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function checkOriginalFileIntegrity(file) {
    if (!file || !lastVerifiedDocHash) return;
    const out = document.getElementById('hashCheckResult');
    if (!out) return;

    try {
        const buf = await file.arrayBuffer();
        const hashBuf = await crypto.subtle.digest('SHA-256', buf);
        const hex = Array.from(new Uint8Array(hashBuf))
            .map(b => b.toString(16).padStart(2, '0'))
            .join('')
            .slice(0, lastVerifiedDocHash.length);

        out.classList.remove('hidden', 'match', 'mismatch');
        if (hex === lastVerifiedDocHash) {
            out.classList.add('match');
            out.textContent = 'COCOK 100%: File PDF asli identik dengan dokumen yang ditandatangani (belum pernah diubah).';
        } else {
            out.classList.add('mismatch');
            out.textContent = 'TIDAK COCOK: Hash file ini berbeda dari file PDF asli sebelum penandatanganan.';
        }
    } catch (err) {
        showToast('Gagal menghitung hash file: ' + err.message, 'error');
    }
}

// ─── Method 1: Verify Uploaded Signed PDF ───────────────────────
async function verifyUploadedPdf(file) {
    if (!file || !file.name.toLowerCase().endsWith('.pdf')) {
        showToast('Harap pilih file berformat PDF.', 'warning');
        return;
    }

    showVerifyStatus('⏳ Membaca metadata & memindai kode QR pada PDF...', 'info');
    try {
        const buf = await file.arrayBuffer();
        const pdfDoc = await pdfjsLib.getDocument({ data: buf }).promise;

        // 1. Fast & 100% reliable check: embedded PDF Keywords metadata
        try {
            const meta = await pdfDoc.getMetadata();
            const keywords = meta?.info?.Keywords || '';
            const extracted = extractDsFromText(keywords);
            if (extracted) {
                await verifyToken(extracted.d, extracted.s, `PDF (${file.name})`);
                return;
            }
        } catch (_) {}

        // 2. Visual fallback: render up to 10 pages and scan QR using jsQR
        if (typeof jsQR === 'undefined') {
            throw new Error('Library pemindai QR (jsQR) belum dimuat.');
        }

        const maxScanPages = Math.min(pdfDoc.numPages, 10);
        const scanCanvas = document.createElement('canvas');
        const scanCtx = scanCanvas.getContext('2d', { willReadFrequently: true });

        for (let p = 1; p <= maxScanPages; p++) {
            showVerifyStatus(`🔍 Memindai QR pada halaman ${p} dari ${maxScanPages}...`, 'info');
            const page = await pdfDoc.getPage(p);
            const vp = page.getViewport({ scale: 2.2 });
            scanCanvas.width = vp.width;
            scanCanvas.height = vp.height;
            await page.render({ canvasContext: scanCtx, viewport: vp }).promise;

            const imgData = scanCtx.getImageData(0, 0, scanCanvas.width, scanCanvas.height);
            const qrResult = jsQR(imgData.data, imgData.width, imgData.height, { inversionAttempts: 'dontInvert' });
            if (qrResult && qrResult.data) {
                const extracted = extractDsFromText(qrResult.data);
                if (extracted) {
                    await verifyToken(extracted.d, extracted.s, `Scan QR PDF Hal. ${p}`);
                    return;
                }
            }
        }

        hideVerifyStatus();
        renderResultCard(
            'invalid',
            null,
            `Tidak ditemukan kode QR Tanda Tangan Omni PDF pada file "${file.name}".`,
            `PDF (${file.name})`
        );
    } catch (err) {
        hideVerifyStatus();
        if (!window.handlePdfLoadError || !window.handlePdfLoadError(err)) {
            showToast('Gagal memeriksa PDF: ' + err.message, 'error');
        }
    }
}

// ─── Method 2: Live Camera QR Scanner ───────────────────────────
async function startCameraScan() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showToast('Browser atau perangkat ini tidak mendukung akses kamera.', 'warning');
        return;
    }
    if (typeof jsQR === 'undefined') {
        showToast('Library pemindai QR belum dimuat.', 'error');
        return;
    }

    try {
        cameraStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'environment' }
        });
        const video = document.getElementById('qrVideo');
        video.srcObject = cameraStream;
        await video.play();

        document.getElementById('cameraWrap').classList.remove('hidden');
        document.getElementById('startCameraBtn').classList.add('hidden');
        document.getElementById('stopCameraBtn').classList.remove('hidden');

        const offCanvas = document.createElement('canvas');
        const offCtx = offCanvas.getContext('2d', { willReadFrequently: true });

        const tick = () => {
            if (!cameraStream) return;
            if (video.readyState === video.HAVE_ENOUGH_DATA) {
                offCanvas.width = video.videoWidth;
                offCanvas.height = video.videoHeight;
                offCtx.drawImage(video, 0, 0, offCanvas.width, offCanvas.height);
                const imgData = offCtx.getImageData(0, 0, offCanvas.width, offCanvas.height);
                const code = jsQR(imgData.data, imgData.width, imgData.height, { inversionAttempts: 'dontInvert' });
                if (code && code.data) {
                    const extracted = extractDsFromText(code.data);
                    if (extracted) {
                        stopCameraScan();
                        showToast('✅ Kode QR terdeteksi! Memverifikasi...', 'success', 2000);
                        verifyToken(extracted.d, extracted.s, 'Kamera');
                        return;
                    }
                }
            }
            cameraScanRaf = requestAnimationFrame(tick);
        };
        cameraScanRaf = requestAnimationFrame(tick);
    } catch (err) {
        showToast('Tidak dapat mengakses kamera: ' + err.message, 'error');
    }
}

function stopCameraScan() {
    if (cameraScanRaf) {
        cancelAnimationFrame(cameraScanRaf);
        cameraScanRaf = null;
    }
    if (cameraStream) {
        cameraStream.getTracks().forEach(t => t.stop());
        cameraStream = null;
    }
    const video = document.getElementById('qrVideo');
    if (video) video.srcObject = null;
    document.getElementById('cameraWrap')?.classList.add('hidden');
    document.getElementById('startCameraBtn')?.classList.remove('hidden');
    document.getElementById('stopCameraBtn')?.classList.add('hidden');
}
