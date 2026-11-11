"""Loopback-only synthetic transport fixture. No project DB/model/account access."""
import argparse
import json
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

parser = argparse.ArgumentParser()
parser.add_argument('--port', type=int, default=8874)
args = parser.parse_args()

class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    token = 'synthetic-transport-only'
    revoked = False
    redirect_hits = 0

    def log_message(self, *_):
        pass

    def output(self, status, value, content_type='application/json'):
        raw = value if isinstance(value, bytes) else json.dumps(value).encode()
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def authorized(self):
        return self.headers.get('Authorization') == 'Bearer ' + self.token and not Handler.revoked

    def identity(self, token=False):
        return {'user': {'id': 'synthetic-user-id', 'username': 'fixture'},
                'expires_at': '2030-01-01T00:00:00Z', 'access_token': self.token if token else None,
                'csrf_token': None, 'token_type': 'bearer'}

    def do_GET(self):
        path = urlparse(self.path).path
        if path == '/health':
            assert self.headers.get('Authorization') is None
            return self.output(200, {'status': 'ok'})
        if path == '/fixture-stats':
            return self.output(200, {'redirect_hits': Handler.redirect_hits})
        if not self.authorized():
            return self.output(401, {'detail': 'Sign in required.'})
        assert self.headers.get('Cookie') is None
        if path == '/api/v1/auth/me':
            return self.output(200, self.identity())
        if path == '/api/v1/sessions':
            return self.output(200, {'sessions': [{'id': 'owned', 'role': 'producer',
                    'created_at': '2026-10-09T00:00:00Z', 'updated_at': '2026-10-09T00:00:00Z', 'message_count': 2}]})
        if path == '/api/v1/sessions/owned':
            return self.output(200, {'profile': {'role': 'producer', 'genres': [], 'goals': [], 'preferences': {}},
                    'messages': [{'role': 'assistant', 'content': 'Accepted only', 'sources': [], 'tool_evidence': []}]})
        return self.output(404, {'detail': 'Conversation not found.'})

    def do_POST(self):
        path = urlparse(self.path).path
        length = int(self.headers.get('Content-Length', 0))
        payload = json.loads(self.rfile.read(length)) if length else {}
        if path == '/api/v1/auth/login':
            assert payload.get('client') == 'native'
            assert self.headers.get('Authorization') is None
            if payload.get('username') == 'fixture' and payload.get('password') == 'synthetic-password':
                Handler.revoked = False
                return self.output(200, self.identity(True))
            return self.output(401, {'detail': 'Invalid sign in.'})
        if not self.authorized():
            return self.output(401, {'detail': 'Sign in required.'})
        assert self.headers.get('Cookie') is None
        if path == '/api/v1/auth/logout':
            Handler.revoked = True
            return self.output(200, {'logged_out': True})
        if path == '/redirect-target':
            Handler.redirect_hits += 1
            return self.output(200, {'should_not_follow': True})
        if path != '/api/v1/chat/stream':
            return self.output(404, {'detail': 'Not found.'})
        mode = payload.get('message')
        if mode == 'redirect':
            self.send_response(302)
            self.send_header('Location', '/redirect-target')
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        if mode == 'http-expired':
            return self.output(401, {'detail': 'Expired credential.'})
        if mode == 'cancel':
            self.send_response(200)
            self.send_header('Content-Type', 'application/x-ndjson')
            self.send_header('Connection', 'close')
            self.end_headers()
            try:
                self.wfile.write(b'{"type":"status","stage":"generating"}\n')
                self.wfile.flush()
                time.sleep(10)
                self.wfile.write(b'{"type":"error","message":"Fixture ended"}\n')
            except (BrokenPipeError, ConnectionResetError):
                pass
            self.close_connection = True
            return
        events = [{'type': 'status', 'stage': 'validating'}]
        if mode in ('auth_expired', 'auth_required'):
            events.append({'type': 'error', 'code': mode, 'message': 'Sign in again.'})
        elif mode != 'truncated':
            events.extend([{'type': 'delta', 'text': 'Accepted only'}, {'type': 'done', 'response': {
                'session_id': 'owned', 'reply': 'Accepted only', 'role': 'producer',
                'profile': {'role': 'producer', 'genres': [], 'goals': [], 'preferences': {}},
                'provider': 'fixture', 'suggested_actions': [], 'sources': [], 'tool_evidence': []}}])
        raw = b''.join(json.dumps(event).encode() + b'\n' for event in events)
        self.output(200, raw, 'application/x-ndjson')

server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
server.daemon_threads = True
server.serve_forever()
