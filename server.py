#!/usr/bin/env python3
"""
Chess Arena Local Server (Python 3 stdlib only).
Serves static ES modules with COOP/COEP/CORP headers for SharedArrayBuffer
and provides safe local APIs for installing/importing/deleting engines.
"""

from __future__ import annotations

import http.server
import json
import os
import posixpath
import re
import shutil
import socket
import socketserver
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
ENGINES_DIR = (ROOT_DIR / "engines").resolve()
MANIFEST_PATH = (ROOT_DIR / "engines-manifest.json").resolve()
DEFAULT_PORT = 8080
MAX_PORT_TRIES = 30
SAFE_NAME_RE = re.compile(r"^[A-Za-z0-9._-]+$")
CUSTOM_DIR_RE = re.compile(r"^custom-[A-Za-z0-9._-]+$")
ALLOWED_EXTENSIONS = {".js", ".wasm", ".nnue"}

MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".wasm": "application/wasm",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webp": "image/webp",
    ".woff2": "font/woff2",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".nnue": "application/octet-stream",
}

INSTALL_LOCK = threading.Lock()


def load_manifest() -> dict:
    with MANIFEST_PATH.open("r", encoding="utf-8") as fh:
        return json.load(fh)


MANIFEST = load_manifest()
ALLOWED_HOSTS = {h.lower() for h in MANIFEST.get("allowedHosts", [])}
CATALOG_MAP = {item["id"]: item for item in MANIFEST.get("engines", [])}


def ensure_engines_dir() -> None:
    ENGINES_DIR.mkdir(parents=True, exist_ok=True)


def is_within(target: Path, base: Path) -> bool:
    try:
        target.resolve().relative_to(base.resolve())
        return True
    except ValueError:
        return False


def looks_like_html(head_bytes: bytes) -> bool:
    stripped = head_bytes.lstrip().lower()
    return (
        stripped.startswith(b"<!doctype")
        or stripped.startswith(b"<html")
        or stripped.startswith(b"<head")
        or stripped.startswith(b"<body")
        or stripped.startswith(b"<?xml")
        and b"<html" in stripped[:512]
    )


def validate_file_header(kind: str, head_bytes: bytes) -> str | None:
    if not head_bytes:
        return "Downloaded or uploaded file is empty."
    if looks_like_html(head_bytes):
        return "File appears to be an HTML error page instead of an engine binary."
    if kind == "wasm" and (len(head_bytes) < 4 or head_bytes[:4] != b"\x00asm"):
        return "Invalid WebAssembly file (missing \\0asm magic header)."
    return None


def scan_nnue_files(directory: Path, engine_id: str) -> list[dict]:
    nnue_list: list[dict] = []
    if not directory.is_dir():
        return nnue_list
    for item in sorted(directory.iterdir()):
        if item.is_file() and item.suffix.lower() == ".nnue" and SAFE_NAME_RE.match(item.name):
            stat = item.stat()
            nnue_list.append({
                "name": item.name,
                "size": stat.st_size,
                "url": f"/engines/{engine_id}/{item.name}",
            })
    return nnue_list


def list_engines_payload() -> dict:
    ensure_engines_dir()
    engines_out = []
    for item in MANIFEST.get("engines", []):
        eng_dir = (ENGINES_DIR / item["directory"]).resolve()
        files_info = []
        total_size = 0
        all_present = True
        if is_within(eng_dir, ENGINES_DIR):
            for fspec in item["files"]:
                fpath = (eng_dir / fspec["name"]).resolve()
                exists = is_within(fpath, ENGINES_DIR) and fpath.is_file() and fpath.stat().st_size > 0
                fsize = fpath.stat().st_size if exists else 0
                if exists:
                    total_size += fsize
                else:
                    all_present = False
                files_info.append({
                    "name": fspec["name"],
                    "kind": fspec["kind"],
                    "approxBytes": fspec.get("approxBytes", 0),
                    "installed": exists,
                    "size": fsize,
                    "url": f"/engines/{item['directory']}/{fspec['name']}",
                })
        else:
            all_present = False

        nnue_files = scan_nnue_files(eng_dir, item["directory"]) if item.get("supportsExternalNnue") else []
        engines_out.append({
            "id": item["id"],
            "name": item["name"],
            "family": item["family"],
            "version": item["version"],
            "adapterType": item["adapterType"],
            "directory": item["directory"],
            "entryFile": item["entryFile"],
            "entryUrl": f"/engines/{item['directory']}/{item['entryFile']}",
            "baseUrl": f"/engines/{item['directory']}/",
            "multiThreaded": item["multiThreaded"],
            "requiresCOI": item["requiresCOI"],
            "approxBytes": item["approxBytes"],
            "recommendedFor": item["recommendedFor"],
            "memoryWarning": item["memoryWarning"],
            "supportsVariants": item.get("supportsVariants", False),
            "supportsExternalNnue": item.get("supportsExternalNnue", False),
            "installed": all_present,
            "totalSize": total_size,
            "files": files_info,
            "nnueFiles": nnue_files,
            "custom": False,
        })

    # Include custom imported engines stored in ./engines/custom-*
    for entry in sorted(ENGINES_DIR.iterdir()):
        if not entry.is_dir() or not CUSTOM_DIR_RE.match(entry.name):
            continue
        meta_path = entry / "meta.json"
        meta = {}
        if meta_path.is_file():
            try:
                meta = json.loads(meta_path.read_text(encoding="utf-8"))
            except Exception:
                meta = {}
        files_in_dir = [
            f for f in sorted(entry.iterdir())
            if f.is_file() and f.suffix.lower() in ALLOWED_EXTENSIONS and SAFE_NAME_RE.match(f.name)
        ]
        js_files = [f for f in files_in_dir if f.suffix.lower() == ".js" and not f.name.endswith(".worker.js")]
        wasm_files = [f for f in files_in_dir if f.suffix.lower() == ".wasm"]
        if not js_files:
            continue
        entry_file = meta.get("entryFile")
        if not entry_file or not (entry / entry_file).is_file():
            entry_file = js_files[0].name
        total_size = sum(f.stat().st_size for f in files_in_dir)
        adapter_type = meta.get("adapterType", "stockfish")
        multi_threaded = bool(meta.get("multiThreaded", False))
        engines_out.append({
            "id": entry.name,
            "name": meta.get("name", f"Custom Engine ({entry.name[7:]})"),
            "family": "fairy-stockfish" if adapter_type == "fairy" else "stockfish",
            "version": "local",
            "adapterType": adapter_type,
            "directory": entry.name,
            "entryFile": entry_file,
            "entryUrl": f"/engines/{entry.name}/{entry_file}",
            "baseUrl": f"/engines/{entry.name}/",
            "multiThreaded": multi_threaded,
            "requiresCOI": multi_threaded,
            "approxBytes": total_size,
            "recommendedFor": "Locally imported engine files.",
            "memoryWarning": total_size > 40 * 1024 * 1024,
            "supportsVariants": adapter_type == "fairy",
            "supportsExternalNnue": adapter_type == "fairy",
            "installed": len(js_files) > 0 and (len(wasm_files) > 0 or entry_file.endswith("-asm.js")),
            "totalSize": total_size,
            "files": [
                {
                    "name": f.name,
                    "kind": f.suffix.lower().lstrip("."),
                    "approxBytes": f.stat().st_size,
                    "installed": True,
                    "size": f.stat().st_size,
                    "url": f"/engines/{entry.name}/{f.name}",
                }
                for f in files_in_dir
            ],
            "nnueFiles": scan_nnue_files(entry, entry.name),
            "custom": True,
        })

    return {
        "server": "python",
        "enginesDir": str(ENGINES_DIR),
        "engines": engines_out,
    }


def validate_url_allowed(url: str) -> None:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme.lower() != "https":
        raise ValueError(f"Disallowed URL scheme: {parsed.scheme}")
    host = (parsed.hostname or "").lower()
    if host not in ALLOWED_HOSTS:
        raise ValueError(f"Disallowed download host: {host}")


class SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        abs_url = urllib.parse.urljoin(req.full_url, newurl)
        validate_url_allowed(abs_url)
        return super().redirect_request(req, fp, code, msg, headers, abs_url)


def open_safe_https(url: str):
    validate_url_allowed(url)
    ctx = ssl.create_default_context()
    opener = urllib.request.build_opener(
        SafeRedirectHandler(),
        urllib.request.HTTPSHandler(context=ctx),
    )
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "ChessArenaLocalServer/1.0",
            "Accept": "*/*",
        },
    )
    return opener.open(req, timeout=30)


class ChessArenaHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def log_message(self, fmt: str, *args) -> None:
        # Keep console output compact and readable for non-programmers
        if "/api/" in (args[0] if args else ""):
            sys.stdout.write(f"[server] {fmt % args}\n")
            sys.stdout.flush()

    def send_isolation_headers(self) -> None:
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")

    def send_json(self, code: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_isolation_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 1024 * 1024:
            raise ValueError("Invalid JSON request size.")
        raw = self.rfile.read(length)
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("Expected JSON object.")
        return data

    def send_ndjson_event(self, event: dict) -> bool:
        line = (json.dumps(event, ensure_ascii=False) + "\n").encode("utf-8")
        try:
            self.wfile.write(line)
            self.wfile.flush()
            return True
        except (BrokenPipeError, ConnectionResetError, OSError):
            return False

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/engines":
            self.send_json(200, list_engines_payload())
            return
        self.serve_static(parsed.path)

    def do_HEAD(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        self.serve_static(parsed.path, head_only=True)

    def do_POST(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/install-engine":
            self.handle_install_engine()
        elif parsed.path == "/api/delete-engine":
            self.handle_delete_engine()
        elif parsed.path == "/api/upload-engine":
            self.handle_upload_engine(parsed.query)
        else:
            self.send_json(404, {"error": "API endpoint not found."})

    def serve_static(self, raw_path: str, head_only: bool = False) -> None:
        decoded = urllib.parse.unquote(raw_path)
        if "\x00" in decoded or "\\" in decoded:
            self.send_json(400, {"error": "Invalid path."})
            return

        normalized = posixpath.normpath(decoded)
        if normalized.startswith("../") or "/../" in normalized or normalized == "/..":
            self.send_json(403, {"error": "Forbidden path."})
            return

        rel = normalized.lstrip("/")
        if not rel or rel.endswith("/"):
            rel = "index.html"

        target = (ROOT_DIR / rel).resolve()
        if not is_within(target, ROOT_DIR):
            self.send_json(403, {"error": "Path traversal blocked."})
            return

        if target.is_dir():
            target = (target / "index.html").resolve()
            if not is_within(target, ROOT_DIR):
                self.send_json(403, {"error": "Forbidden directory."})
                return

        # Never serve hidden files or server scripts via HTTP
        if target.name in {"server.py", "server.js", "server.ps1", "start.bat", "start.command"}:
            self.send_json(403, {"error": "Access denied."})
            return
        if target.name.startswith("."):
            self.send_json(403, {"error": "Access denied."})
            return

        if not target.is_file():
            self.send_json(404, {"error": f"File not found: {rel}"})
            return

        ext = target.suffix.lower()
        content_type = MIME_TYPES.get(ext, "application/octet-stream")
        size = target.stat().st_size

        self.send_response(200)
        self.send_isolation_headers()
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(size))
        if ext in {".wasm", ".nnue"}:
            self.send_header("Cache-Control", "public, max-age=86400")
        else:
            self.send_header("Cache-Control", "no-cache")
        self.end_headers()

        if head_only:
            return

        try:
            with target.open("rb") as fh:
                while True:
                    chunk = fh.read(65536)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass

    def handle_install_engine(self) -> None:
        try:
            body = self.read_json_body()
            engine_id = str(body.get("engineId", "")).strip()
        except Exception as exc:
            self.send_json(400, {"error": str(exc)})
            return

        spec = CATALOG_MAP.get(engine_id)
        if not spec:
            self.send_json(400, {"error": "Unknown or disallowed engineId."})
            return

        eng_dir = (ENGINES_DIR / spec["directory"]).resolve()
        if not is_within(eng_dir, ENGINES_DIR):
            self.send_json(403, {"error": "Invalid engine directory."})
            return

        if not INSTALL_LOCK.acquire(blocking=False):
            self.send_json(409, {"error": "Another engine installation is currently in progress."})
            return

        self.send_response(200)
        self.send_isolation_headers()
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

        part_paths: list[Path] = []
        try:
            ensure_engines_dir()
            eng_dir.mkdir(parents=True, exist_ok=True)
            files = spec["files"]
            total_expected_all = sum(max(1, f.get("approxBytes", 0)) for f in files)
            completed_bytes = 0

            self.send_ndjson_event({
                "type": "start",
                "engineId": engine_id,
                "totalBytes": total_expected_all,
                "fileCount": len(files),
            })

            for idx, fspec in enumerate(files):
                fname = fspec["name"]
                if not SAFE_NAME_RE.match(fname):
                    raise ValueError(f"Unsafe filename in manifest: {fname}")
                dest = (eng_dir / fname).resolve()
                part = (eng_dir / f"{fname}.part").resolve()
                if not is_within(dest, ENGINES_DIR) or not is_within(part, ENGINES_DIR):
                    raise ValueError("Resolved path escaped engines directory.")
                part_paths.append(part)

                last_err = None
                downloaded_ok = False
                file_bytes = 0

                for url in fspec["urls"]:
                    try:
                        if part.exists():
                            part.unlink()
                        if not self.send_ndjson_event({
                            "type": "file_start",
                            "engineId": engine_id,
                            "fileName": fname,
                            "fileIndex": idx + 1,
                            "fileCount": len(files),
                            "url": url,
                        }):
                            raise ConnectionAbortedError("Client cancelled installation.")

                        with open_safe_https(url) as resp:
                            content_len_hdr = resp.headers.get("Content-Length")
                            file_expected = int(content_len_hdr) if content_len_hdr and content_len_hdr.isdigit() else fspec.get("approxBytes", 0)
                            if idx == 0 and file_expected > 0 and len(files) == 1:
                                total_expected_all = file_expected

                            head_buf = bytearray()
                            file_bytes = 0
                            last_emit = 0.0

                            with part.open("wb") as out:
                                while True:
                                    chunk = resp.read(65536)
                                    if not chunk:
                                        break
                                    if len(head_buf) < 512:
                                        need = 512 - len(head_buf)
                                        head_buf.extend(chunk[:need])
                                        if len(head_buf) >= 16 or (len(chunk) < 65536):
                                            err = validate_file_header(fspec["kind"], bytes(head_buf))
                                            if err:
                                                raise ValueError(err)
                                    out.write(chunk)
                                    file_bytes += len(chunk)

                                    now = time.monotonic()
                                    if now - last_emit >= 0.12:
                                        last_emit = now
                                        overall_done = completed_bytes + file_bytes
                                        denom = max(total_expected_all, overall_done, 1)
                                        pct = min(99.5, (overall_done / denom) * 100.0)
                                        if not self.send_ndjson_event({
                                            "type": "progress",
                                            "engineId": engine_id,
                                            "fileName": fname,
                                            "fileLoaded": file_bytes,
                                            "fileTotal": file_expected,
                                            "loadedBytes": overall_done,
                                            "totalBytes": denom,
                                            "percent": round(pct, 1),
                                        }):
                                            raise ConnectionAbortedError("Client cancelled installation.")

                        if file_bytes == 0:
                            raise ValueError(f"Downloaded file {fname} is empty.")
                        err = validate_file_header(fspec["kind"], bytes(head_buf))
                        if err:
                            raise ValueError(err)

                        os.replace(part, dest)
                        completed_bytes += file_bytes
                        downloaded_ok = True
                        break
                    except ConnectionAbortedError:
                        raise
                    except Exception as exc:
                        last_err = exc
                        if part.exists():
                            try:
                                part.unlink()
                            except OSError:
                                pass
                        self.send_ndjson_event({
                            "type": "warn",
                            "engineId": engine_id,
                            "message": f"Source failed for {fname}: {exc}. Trying fallback...",
                        })

                if not downloaded_ok:
                    raise RuntimeError(f"All sources failed for {fname}: {last_err}")

            self.send_ndjson_event({
                "type": "done",
                "engineId": engine_id,
                "loadedBytes": completed_bytes,
                "totalBytes": completed_bytes,
                "percent": 100.0,
            })
        except ConnectionAbortedError:
            pass
        except Exception as exc:
            self.send_ndjson_event({
                "type": "error",
                "engineId": engine_id,
                "message": str(exc),
            })
        finally:
            for p in part_paths:
                if p.exists():
                    try:
                        p.unlink()
                    except OSError:
                        pass
            INSTALL_LOCK.release()

    def handle_delete_engine(self) -> None:
        try:
            body = self.read_json_body()
            engine_id = str(body.get("engineId", "")).strip()
            nnue_name = body.get("nnueFileName")
        except Exception as exc:
            self.send_json(400, {"error": str(exc)})
            return

        if engine_id in CATALOG_MAP:
            dir_name = CATALOG_MAP[engine_id]["directory"]
        elif CUSTOM_DIR_RE.match(engine_id):
            dir_name = engine_id
        else:
            self.send_json(400, {"error": "Invalid or disallowed engineId."})
            return

        eng_dir = (ENGINES_DIR / dir_name).resolve()
        if not is_within(eng_dir, ENGINES_DIR) or eng_dir == ENGINES_DIR:
            self.send_json(403, {"error": "Unsafe delete target."})
            return

        if nnue_name:
            nnue_name = str(nnue_name).strip()
            if not SAFE_NAME_RE.match(nnue_name) or not nnue_name.lower().endswith(".nnue"):
                self.send_json(400, {"error": "Invalid NNUE filename."})
                return
            nnue_path = (eng_dir / nnue_name).resolve()
            if not is_within(nnue_path, ENGINES_DIR):
                self.send_json(403, {"error": "Unsafe delete path."})
                return
            if nnue_path.is_file():
                nnue_path.unlink()
            self.send_json(200, {"ok": True, "deleted": nnue_name})
            return

        if eng_dir.exists():
            shutil.rmtree(eng_dir)
        self.send_json(200, {"ok": True, "deleted": engine_id})

    def handle_upload_engine(self, query_str: str) -> None:
        params = urllib.parse.parse_qs(query_str)
        target_id = (params.get("engineId", [""])[0]).strip()
        file_name = (params.get("fileName", [""])[0]).strip()
        display_name = (params.get("displayName", [""])[0]).strip()[:80]
        adapter_type = (params.get("adapterType", ["stockfish"])[0]).strip()
        multi_threaded = (params.get("multiThreaded", ["false"])[0]).strip().lower() == "true"
        is_entry = (params.get("isEntry", ["false"])[0]).strip().lower() == "true"

        if not SAFE_NAME_RE.match(file_name):
            self.send_json(400, {"error": "Invalid filename."})
            return
        ext = Path(file_name).suffix.lower()
        if ext not in ALLOWED_EXTENSIONS:
            self.send_json(400, {"error": f"Unsupported file type: {ext}"})
            return

        if target_id in CATALOG_MAP:
            dir_name = CATALOG_MAP[target_id]["directory"]
            is_custom = False
        elif CUSTOM_DIR_RE.match(target_id):
            dir_name = target_id
            is_custom = True
        else:
            self.send_json(400, {"error": "Invalid upload engineId."})
            return

        if adapter_type not in {"stockfish", "fairy"}:
            adapter_type = "stockfish"

        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 250 * 1024 * 1024:
            self.send_json(400, {"error": "Invalid upload file size."})
            return

        ensure_engines_dir()
        eng_dir = (ENGINES_DIR / dir_name).resolve()
        dest = (eng_dir / file_name).resolve()
        part = (eng_dir / f"{file_name}.part").resolve()
        if not is_within(dest, ENGINES_DIR) or not is_within(part, ENGINES_DIR):
            self.send_json(403, {"error": "Path traversal blocked."})
            return

        try:
            eng_dir.mkdir(parents=True, exist_ok=True)
            remaining = length
            head_buf = bytearray()
            with part.open("wb") as out:
                while remaining > 0:
                    chunk = self.rfile.read(min(65536, remaining))
                    if not chunk:
                        break
                    if len(head_buf) < 512:
                        head_buf.extend(chunk[: 512 - len(head_buf)])
                    out.write(chunk)
                    remaining -= len(chunk)

            if remaining > 0:
                raise ValueError("Upload stream interrupted.")
            kind = "wasm" if ext == ".wasm" else ext.lstrip(".")
            err = validate_file_header(kind, bytes(head_buf))
            if err:
                raise ValueError(err)

            os.replace(part, dest)

            if is_custom:
                meta_path = eng_dir / "meta.json"
                meta = {}
                if meta_path.is_file():
                    try:
                        meta = json.loads(meta_path.read_text(encoding="utf-8"))
                    except Exception:
                        meta = {}
                if display_name:
                    meta["name"] = display_name
                meta["adapterType"] = adapter_type
                meta["multiThreaded"] = multi_threaded
                if is_entry and ext == ".js":
                    meta["entryFile"] = file_name
                meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")

            self.send_json(200, {
                "ok": True,
                "engineId": dir_name,
                "fileName": file_name,
                "url": f"/engines/{dir_name}/{file_name}",
                "size": dest.stat().st_size,
            })
        except Exception as exc:
            if part.exists():
                try:
                    part.unlink()
                except OSError:
                    pass
            self.send_json(400, {"error": str(exc)})


class ReusableThreadingServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def find_free_server(start_port: int) -> tuple[ReusableThreadingServer, int]:
    for port in range(start_port, start_port + MAX_PORT_TRIES):
        try:
            server = ReusableThreadingServer(("127.0.0.1", port), ChessArenaHandler)
            return server, port
        except OSError:
            continue
    raise RuntimeError(f"Could not find a free port between {start_port} and {start_port + MAX_PORT_TRIES - 1}.")


def main() -> None:
    ensure_engines_dir()
    server, port = find_free_server(DEFAULT_PORT)
    url = f"http://localhost:{port}/"
    print("=" * 60)
    print(f"Chess Arena is running at: {url}")
    print("Headers enabled: COOP=same-origin, COEP=require-corp, CORP=same-origin")
    print("Keep this window open while playing. Press Ctrl+C to stop.")
    print("=" * 60)
    sys.stdout.flush()

    def open_browser_later():
        time.sleep(0.5)
        try:
            webbrowser.open(url)
        except Exception:
            pass

    threading.Thread(target=open_browser_later, daemon=True).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down Chess Arena server...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
