"""Local-only RFC6455 echo fixture using maintained Python websockets.
Requires websockets==16.0. No external traffic, credentials, or app data.
"""
import asyncio
import base64
import json
import socket
import websockets
from websockets.asyncio.server import serve


def emit(value):
    print(json.dumps(value, separators=(",", ":")), flush=True)


async def main():
    if websockets.__version__ != "16.0":
        raise RuntimeError("This fixture is pinned to websockets==16.0")
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    count = 0

    async def echo(ws):
        nonlocal count
        count += 1
        number = count
        if ws.request.path != "/echo":
            await ws.close(1008, "fixture path denied")
            return
        emit({"connect": number, "origin": ws.request.headers.get("Origin"), "protocol": ws.subprotocol})
        async for message in ws:
            if isinstance(message, bytes):
                emit({"message": number, "binary": base64.b64encode(message).decode("ascii")})
            else:
                emit({"message": number, "text": message})
            await ws.send(message)
        emit({"closed": number, "code": ws.close_code, "reason": ws.close_reason})

    async with serve(echo, sock=sock, origins=[origin], subprotocols=["stasis.test"], compression=None,
                     max_size=1024 * 1024, max_queue=16, ping_interval=None, close_timeout=1):
        emit({"ready": port, "origin": origin})
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())
