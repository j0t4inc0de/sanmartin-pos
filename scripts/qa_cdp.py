"""Cliente mínimo CDP para pruebas locales con Chrome instalado, sin dependencias."""
import base64
import hashlib
import json
import os
import socket
import struct
import urllib.request
from urllib.parse import urlsplit


class CDP:
    def __init__(self, url):
        parts = urlsplit(url)
        self.sock = socket.create_connection((parts.hostname, parts.port), timeout=75)
        key = base64.b64encode(os.urandom(16)).decode()
        request = (f'GET {parts.path} HTTP/1.1\r\nHost: {parts.netloc}\r\nUpgrade: websocket\r\n'
                   f'Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n')
        self.sock.sendall(request.encode())
        response = b''
        while not response.endswith(b'\r\n\r\n'):
            response += self.sock.recv(1)
        accept = base64.b64encode(hashlib.sha1((key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest())
        if b' 101 ' not in response or accept not in response:
            raise RuntimeError('No se pudo abrir CDP')
        self.counter = 0

    def read(self, size):
        data = b''
        while len(data) < size:
            chunk = self.sock.recv(size - len(data))
            if not chunk:
                raise EOFError()
            data += chunk
        return data

    def send(self, data):
        data = json.dumps(data).encode()
        mask = os.urandom(4)
        length = len(data)
        header = bytes([0x81, 0x80 | length]) if length < 126 else (
            bytes([0x81, 0xfe]) + struct.pack('!H', length) if length < 65536 else bytes([0x81, 0xff]) + struct.pack('!Q', length))
        self.sock.sendall(header + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def receive(self):
        first, second = self.read(2)
        length = second & 127
        if length == 126:
            length = struct.unpack('!H', self.read(2))[0]
        elif length == 127:
            length = struct.unpack('!Q', self.read(8))[0]
        data = self.read(length)
        if first & 15 == 8:
            raise EOFError()
        return json.loads(data)

    def call(self, method, params=None):
        self.counter += 1
        current = self.counter
        self.send({'id': current, 'method': method, 'params': params or {}})
        while True:
            response = self.receive()
            if response.get('id') == current:
                if 'error' in response:
                    raise RuntimeError(response['error'])
                return response.get('result', {})

    def evaluate(self, expression):
        result = self.call('Runtime.evaluate', {'expression': expression, 'awaitPromise': True, 'returnByValue': True})
        if 'exceptionDetails' in result:
            raise RuntimeError(result['exceptionDetails'])
        return result.get('result', {}).get('value')


def connect():
    with urllib.request.urlopen('http://127.0.0.1:9223/json/list', timeout=5) as response:
        pages = json.load(response)
    return CDP(next(page['webSocketDebuggerUrl'] for page in pages if page['type'] == 'page'))
