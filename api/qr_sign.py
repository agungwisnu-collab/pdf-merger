"""
Vercel Serverless Function: Stateless QR Digital Signature & Verification Engine
Uses HMAC-SHA256 + zlib-compressed compact payload (Zero Database Required)

Environment Variable (Recommended for Production):
- QR_SIGN_SECRET: Strong random secret string set in Vercel Project Settings
"""

from http.server import BaseHTTPRequestHandler
import base64
import datetime
import hashlib
import hmac
import json
import os
import secrets
import zlib

DEFAULT_SECRET = "omni-pdf-stateless-qr-signing-key-v1"
MAX_REQUEST_BYTES = 64 * 1024  # 64 KB max JSON body
MAX_DECOMPRESSED_BYTES = 16 * 1024  # Prevent decompression bomb

ALLOWED_ORIGINS = {
    "https://pdf-merger-kappa-ashy.vercel.app",
    "http://localhost:8080",
    "http://localhost:3000",
    "http://127.0.0.1:8080",
    "http://127.0.0.1:3000",
}


def _get_secret():
    env_secret = (os.environ.get("QR_SIGN_SECRET") or "").strip()
    if env_secret:
        return env_secret.encode("utf-8"), False
    return DEFAULT_SECRET.encode("utf-8"), True


def _b64u_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _b64u_decode(text: str) -> bytes:
    pad = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode((text + pad).encode("ascii"))


def _compute_mac(d_str: str, secret_bytes: bytes) -> str:
    digest = hmac.new(secret_bytes, d_str.encode("ascii"), hashlib.sha256).digest()
    # 128-bit truncated HMAC-SHA256 (22 URL-safe base64 chars — compact & cryptographically strong)
    return _b64u_encode(digest[:16])


def sign_qr_payload(data: dict) -> dict:
    name = str(data.get("name") or "").strip()[:80]
    if not name:
        raise ValueError("Nama penandatangan wajib diisi.")

    role = str(data.get("role") or "").strip()[:80]
    doc_title = str(data.get("docTitle") or "").strip()[:100]
    doc_hash = str(data.get("docHash") or "").strip().lower()[:32]
    note = str(data.get("note") or "").strip()[:120]

    now_utc = datetime.datetime.now(datetime.timezone.utc)
    date_part = now_utc.strftime("%y%m%d")
    sig_id = f"OMNI-{date_part}-{secrets.token_hex(3).upper()}"
    ts = now_utc.strftime("%Y-%m-%dT%H:%M:%SZ")

    payload = {
        "v": 1,
        "id": sig_id,
        "n": name,
        "t": ts,
    }
    if role:
        payload["r"] = role
    if doc_title:
        payload["doc"] = doc_title
    if doc_hash:
        payload["h"] = doc_hash
    if note:
        payload["note"] = note

    raw_json = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    compressed = zlib.compress(raw_json, level=9)
    d_str = _b64u_encode(compressed)

    secret_bytes, using_default = _get_secret()
    s_str = _compute_mac(d_str, secret_bytes)

    return {
        "status": "ok",
        "id": sig_id,
        "timestamp": ts,
        "d": d_str,
        "s": s_str,
        "payload": payload,
        "usingDefaultKey": using_default,
    }


def verify_qr_payload(d_str: str, s_str: str) -> dict:
    d_clean = str(d_str or "").strip()
    s_clean = str(s_str or "").strip()

    if not d_clean or not s_clean:
        return {
            "valid": False,
            "reason": "Parameter verifikasi QR (d / s) tidak lengkap.",
        }

    secret_bytes, _ = _get_secret()
    expected_s = _compute_mac(d_clean, secret_bytes)

    if not hmac.compare_digest(expected_s, s_clean):
        return {
            "valid": False,
            "reason": "Tanda tangan kriptografi tidak cocok. Kode QR kemungkinan telah diubah atau tidak diterbitkan oleh sistem ini.",
        }

    try:
        compressed = _b64u_decode(d_clean)
        decompressor = zlib.decompressobj()
        raw_json = decompressor.decompress(compressed, MAX_DECOMPRESSED_BYTES + 1)
        if len(raw_json) > MAX_DECOMPRESSED_BYTES:
            return {"valid": False, "reason": "Ukuran payload QR tidak valid."}
        payload = json.loads(raw_json.decode("utf-8"))
    except Exception:
        return {
            "valid": False,
            "reason": "Format data QR rusak atau tidak dapat dibaca.",
        }

    return {
        "valid": True,
        "payload": payload,
    }


class handler(BaseHTTPRequestHandler):
    def _send_cors_headers(self):
        origin = (self.headers.get("Origin") or "").strip()
        if (
            origin in ALLOWED_ORIGINS
            or origin.startswith("http://localhost:")
            or origin.startswith("http://127.0.0.1:")
        ):
            self.send_header("Access-Control-Allow-Origin", origin)
        else:
            self.send_header(
                "Access-Control-Allow-Origin",
                "https://pdf-merger-kappa-ashy.vercel.app",
            )
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _send_json(self, code: int, obj: dict):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self._send_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self._send_cors_headers()
        self.end_headers()

    def do_GET(self):
        _, using_default = _get_secret()
        self._send_json(
            200,
            {
                "status": "online",
                "service": "Omni PDF - Stateless QR Sign & Verify Engine",
                "algorithm": "HMAC-SHA256-128 + zlib",
                "customSecretConfigured": not using_default,
            },
        )

    def do_POST(self):
        try:
            content_length = int(self.headers.get("Content-Length", 0))
            if content_length <= 0:
                self._send_json(400, {"error": "Request body kosong."})
                return
            if content_length > MAX_REQUEST_BYTES:
                self._send_json(413, {"error": "Ukuran payload melebihi batas."})
                return

            raw = self.rfile.read(content_length)
            data = json.loads(raw.decode("utf-8"))
            action = str(data.get("action") or "sign").strip().lower()

            if action == "sign":
                result = sign_qr_payload(data)
                self._send_json(200, result)
            elif action == "verify":
                result = verify_qr_payload(data.get("d", ""), data.get("s", ""))
                self._send_json(200, result)
            else:
                self._send_json(400, {"error": f"Action tidak dikenal: {action}"})

        except ValueError as ve:
            self._send_json(400, {"error": str(ve)})
        except Exception as e:
            self._send_json(500, {"error": f"QR Sign server error: {str(e)}"})
