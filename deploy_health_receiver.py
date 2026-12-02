#!/usr/bin/env python3
"""Upload health_receiver/health_upload.php to the web space (once, or after a token change).

The PHP file only contains the SHA-256 of HEALTH_UPLOAD_TOKEN from .env, never the token.
"""
import hashlib
import io

import export_static as es
from config import env

token = env("HEALTH_UPLOAD_TOKEN", required=True)
php = (es.HERE / "health_receiver" / "health_upload.php").read_text(encoding="utf-8")
php = php.replace("__TOKEN_SHA256__", hashlib.sha256(token.encode()).hexdigest())

ftp = es.ftp_connect()
es.ftp_mkdirs(ftp, f"{es.FTP_REMOTE_DIR}/app")
ftp.storbinary(f"STOR /{es.FTP_REMOTE_DIR}/app/health_upload.php", io.BytesIO(php.encode()))
req = (es.HERE / "health_receiver" / "sync_request.php").read_text(encoding="utf-8")
req = req.replace("__TOKEN_SHA256__", hashlib.sha256(token.encode()).hexdigest())
ftp.storbinary(f"STOR /{es.FTP_REMOTE_DIR}/app/sync_request.php", io.BytesIO(req.encode()))
fb = (es.HERE / "health_receiver" / "feedback.php").read_text(encoding="utf-8")
fb = fb.replace("__TOKEN_SHA256__", hashlib.sha256(token.encode()).hexdigest())
ftp.storbinary(f"STOR /{es.FTP_REMOTE_DIR}/app/feedback.php", io.BytesIO(fb.encode()))
try:
    ftp.delete(f"/{es.FTP_REMOTE_DIR}/app/ping_test.php")
except Exception:
    pass
ftp.quit()
print("Deployed health_upload.php, sync_request.php and feedback.php")
