"""
server.py — VidCap Server
WebSocket signaling + HTTP video/photo upload receiver
Run: python server.py
"""

import asyncio
import json
import os
import sys
import signal
import logging
from datetime import datetime
from http import HTTPStatus
from urllib.parse import parse_qs

import websockets
from aiohttp import web

# ─── CONFIG ──────────────────────────────────────────────────────────────────
WS_PORT = 8765          # WebSocket port (same port, path-based routing via aiohttp)
HTTP_PORT = 8765        # We'll serve both WS and HTTP on the same port via aiohttp
UPLOAD_DIR = "./uploads"
VIDEO_DURATION_S = 5    # T — must match App.js VIDEO_DURATION_MS / 1000
# ─────────────────────────────────────────────────────────────────────────────

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s  %(levelname)-8s  %(message)s",
    datefmt="%H:%M:%S",
)
log = logging.getLogger("vidcap")

os.makedirs(UPLOAD_DIR, exist_ok=True)

# ── Connected clients registry ────────────────────────────────────────────────
# { websocket: { "deviceName": str, "personId": str, "peer": str } }
clients: dict = {}


# ── WebSocket handler ─────────────────────────────────────────────────────────
async def ws_handler(request):
    ws = web.WebSocketResponse()
    await ws.prepare(request)

    peer = request.remote
    log.info(f"[WS] New connection from {peer}")

    try:
        async for msg in ws:
            if msg.type == web.WSMsgType.TEXT:
                try:
                    data = json.loads(msg.data)
                except json.JSONDecodeError:
                    continue

                msg_type = data.get("type")

                if msg_type == "register":
                    device = data.get("deviceName", "unknown")
                    person = data.get("personId", "unknown")
                    clients[ws] = {"deviceName": device, "personId": person, "peer": peer}
                    log.info(f"[WS] ✓ Registered: {device} / person={person}")
                    await ws.send_str(json.dumps({"type": "registered", "ok": True}))
                    print_clients()

                elif msg_type == "pong":
                    pass  # heartbeat reply

                elif msg_type == "upload_done":
                    fn = data.get("filename", "?")
                    ft = data.get("fileType", "video")
                    log.info(f"[WS] ✓ Upload confirmed: {fn}  (type={ft})")

            elif msg.type == web.WSMsgType.ERROR:
                log.warning(f"[WS] Error from {peer}: {ws.exception()}")
    finally:
        if ws in clients:
            info = clients.pop(ws)
            log.info(f"[WS] ✗ Disconnected: {info['deviceName']}")
            print_clients()

    return ws


# ── HTTP upload handler ────────────────────────────────────────────────────────
async def upload_handler(request):
    try:
        reader = await request.multipart()
        device_name = "UnknownDevice"
        person_id = "unknown"
        file_type = "video"   # "video" | "photo"
        saved_path = None

        async for part in reader:
            if part.name == "deviceName":
                device_name = (await part.read()).decode()
            elif part.name == "personId":
                person_id = (await part.read()).decode()
            elif part.name == "fileType":
                file_type = (await part.read()).decode()
            elif part.name in ("video", "photo"):
                # Build filename: DeviceName_personId.ext
                ext = "jpg" if part.name == "photo" else "mp4"
                safe = lambda s: "".join(c if c.isalnum() or c in "_-" else "-" for c in s)
                filename = f"{safe(device_name)}_{safe(person_id)}.{ext}"
                save_path = os.path.join(UPLOAD_DIR, filename)

                with open(save_path, "wb") as f:
                    while True:
                        chunk = await part.read_chunk(65536)
                        if not chunk:
                            break
                        f.write(chunk)

                size_kb = os.path.getsize(save_path) / 1024
                log.info(f"[HTTP] ✓ Saved: {filename}  ({size_kb:.1f} KB)  [{device_name} / {person_id}]  type={file_type}")
                saved_path = filename

        if saved_path:
            return web.json_response({"ok": True, "filename": saved_path})
        else:
            return web.json_response({"ok": False, "error": "No file part"}, status=400)

    except Exception as e:
        log.error(f"[HTTP] ✗ Upload error: {e}")
        return web.json_response({"ok": False, "error": str(e)}, status=500)


# ── Parse facing flag from command args ───────────────────────────────────────
def parse_facing(parts: list[str]) -> str | None:
    """
    Extract facing from flag args.
    Accepted flags: --front | -f  →  "front"
                    --back  | -b  →  "back"
    Returns "front", "back", or None (use device default).
    """
    for token in parts:
        t = token.lower().strip()
        if t in ("--front", "-f", "f", "front"):
            return "front"
        if t in ("--back", "-b", "b", "back"):
            return "back"
    return None


# ── Broadcast capture signal ──────────────────────────────────────────────────
async def broadcast_capture(person_id=None):
    """Legacy capture broadcast (kept for backward compatibility)."""
    if not clients:
        log.warning("[CMD] No clients connected.")
        return
    msg = json.dumps({"type": "capture", "personId": person_id}) if person_id else json.dumps({"type": "capture"})
    log.info(f"[CMD] Broadcasting capture to {len(clients)} client(s)" + (f" with personId={person_id}" if person_id else "") + "...")
    dead = []
    for ws, info in clients.items():
        try:
            await ws.send_str(msg)
            log.info(f"       → {info['deviceName']} (person={person_id if person_id else info['personId']})")
        except Exception:
            dead.append(ws)
    for ws in dead:
        clients.pop(ws, None)


async def broadcast_vcapture(person_id=None, facing=None):
    """
    vCapture — send a video capture command to all connected clients.
    person_id : str | None   — personId tag for the resulting file
    facing    : "front" | "back" | None — None means use the device's saved setting
    """
    if not clients:
        log.warning("[CMD] No clients connected.")
        return
    payload = {"type": "vCapture", "personId": person_id}
    if facing:
        payload["facing"] = facing
    msg = json.dumps(payload)
    label = f"personId={person_id}" if person_id else "no personId"
    flabel = f"  facing={facing}" if facing else "  facing=<device default>"
    log.info(f"[CMD] vCapture → {len(clients)} client(s)  {label}{flabel}")
    dead = []
    for ws, info in clients.items():
        try:
            await ws.send_str(msg)
            log.info(f"       → {info['deviceName']}")
        except Exception:
            dead.append(ws)
    for ws in dead:
        clients.pop(ws, None)


async def broadcast_pcapture(person_id=None, facing=None):
    """
    pCapture — send a photo capture command to all connected clients.
    person_id : str | None   — personId tag for the resulting file
    facing    : "front" | "back" | None — None means use the device's saved setting
    """
    if not clients:
        log.warning("[CMD] No clients connected.")
        return
    payload = {"type": "pCapture", "personId": person_id}
    if facing:
        payload["facing"] = facing
    msg = json.dumps(payload)
    label = f"personId={person_id}" if person_id else "no personId"
    flabel = f"  facing={facing}" if facing else "  facing=<device default>"
    log.info(f"[CMD] pCapture → {len(clients)} client(s)  {label}{flabel}")
    dead = []
    for ws, info in clients.items():
        try:
            await ws.send_str(msg)
            log.info(f"       → {info['deviceName']}")
        except Exception:
            dead.append(ws)
    for ws in dead:
        clients.pop(ws, None)


def print_clients():
    if not clients:
        log.info("[INFO] No clients connected.")
        return
    log.info(f"[INFO] Connected clients ({len(clients)}):")
    for ws, info in clients.items():
        log.info(f"       • {info['deviceName']}  person={info['personId']}  ip={info['peer']}")


# ── CLI input loop (runs in separate thread) ──────────────────────────────────
async def cli_loop():
    loop = asyncio.get_event_loop()
    print("\n" + "="*65)
    print("  VidCap Server — Command Reference")
    print("="*65)
    print("  pCapture [ID] [--front|-f / --back|-b]")
    print("      Take a high-res photo on all clients")
    print("      e.g.  pCapture person1 --front")
    print("            pCapture person1 -b")
    print()
    print("  vCapture [ID] [--front|-f / --back|-b]")
    print("      Record a video clip on all clients")
    print("      e.g.  vCapture person1 --back")
    print("            vCapture person1 -f")
    print()
    print("  capture [ID]  — legacy video capture (no facing override)")
    print("  list          — show connected clients")
    print("  quit          — shut down server")
    print("="*65 + "\n")

    while True:
        try:
            cmd = await loop.run_in_executor(None, lambda: input(">> ").strip())
        except (EOFError, KeyboardInterrupt):
            break

        parts = cmd.split()          # Split on all whitespace
        cmd_name = parts[0].lower() if parts else ""
        # Remaining tokens are the positional/flag args
        rest = parts[1:] if len(parts) > 1 else []

        if cmd_name == "pcapture":
            # pCapture [ID] [--front|-f | --back|-b]
            # ID is the first non-flag token; flags start with - or are bare "f/b/front/back"
            person_id = None
            flags = []
            for tok in rest:
                t = tok.lower()
                if t.startswith("-") or t in ("f", "b", "front", "back"):
                    flags.append(t)
                else:
                    person_id = tok  # first non-flag token is the ID
            facing = parse_facing(flags)
            await broadcast_pcapture(person_id, facing)

        elif cmd_name == "vcapture":
            # vCapture [ID] [--front|-f | --back|-b]
            person_id = None
            flags = []
            for tok in rest:
                t = tok.lower()
                if t.startswith("-") or t in ("f", "b", "front", "back"):
                    flags.append(t)
                else:
                    person_id = tok
            facing = parse_facing(flags)
            await broadcast_vcapture(person_id, facing)

        elif cmd_name == "capture":
            # Legacy: capture [ID]  (no facing override)
            person_id = rest[0] if rest else None
            await broadcast_capture(person_id)

        elif cmd_name in ("list", "ls"):
            print_clients()

        elif cmd_name in ("quit", "exit", "q"):
            log.info("Shutting down...")
            os.kill(os.getpid(), signal.SIGTERM)
            break

        else:
            print("  Unknown command.")
            print("  Try: pCapture [ID] [--front|-f | --back|-b]")
            print("       vCapture [ID] [--front|-f | --back|-b]")
            print("       capture [ID] | list | quit")


# ── App setup ─────────────────────────────────────────────────────────────────
async def main():
    app = web.Application(client_max_size=500 * 1024 * 1024)  # 500 MB max upload
    app.router.add_get("/ws", ws_handler)
    app.router.add_post("/upload", upload_handler)

    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "0.0.0.0", HTTP_PORT)
    await site.start()

    # Discover local IP for convenience
    import socket
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("8.8.8.8", 80))
        local_ip = s.getsockname()[0]
    finally:
        s.close()

    print("\n" + "="*55)
    print("  VidCap Server STARTED")
    print("="*55)
    print(f"  WebSocket : ws://{local_ip}:{HTTP_PORT}/ws")
    print(f"  Upload    : http://{local_ip}:{HTTP_PORT}/upload")
    print(f"  Videos    : {os.path.abspath(UPLOAD_DIR)}")
    print(f"  Clip len  : {VIDEO_DURATION_S}s")
    print("="*55)
    print("  ⬆  Update SERVER_IP in App.js to:", local_ip)
    print("="*55 + "\n")

    await cli_loop()
    await runner.cleanup()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\nServer stopped.")