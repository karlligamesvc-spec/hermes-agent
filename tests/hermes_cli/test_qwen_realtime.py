"""Qwen uses the actual active profile and the established local WS gates."""
import asyncio
import json
from unittest.mock import AsyncMock

import pytest
import hermes_yaml as yaml
from starlette.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from apex_overlay import voice_realtime as voice


@pytest.fixture
def homes(monkeypatch, tmp_path, _isolate_hermes_home):
    from hermes_constants import get_hermes_home
    from hermes_cli import profiles
    root = get_hermes_home(); worker = root / 'profiles' / 'worker'
    worker.mkdir(parents=True)
    for home in (root, worker):
        (home / 'config.yaml').write_text('{}\n')
        (home / '.env').write_text('')
    monkeypatch.setattr(profiles, '_get_default_hermes_home', lambda: root)
    monkeypatch.setattr(profiles, '_get_profiles_root', lambda: root / 'profiles')
    monkeypatch.setenv('TOOLS_GATEWAY_KEY', 'default-process-identity')
    return root, worker


def test_foreign_profile_never_borrows_process_key(homes):
    from hermes_cli.web_server_profiles import _config_profile_scope
    _root, worker = homes
    (worker / '.env').write_text('TOOLS_GATEWAY_KEY=worker-key\n')
    with _config_profile_scope('worker'):
        key, base, settings = voice.resolve_connection()
        assert key == 'worker-key'
        assert base == voice.RELAY_BASE and settings['model'] == voice.DEFAULT_MODEL
    (worker / '.env').write_text('')
    with _config_profile_scope('worker'):
        assert voice.resolve_connection()[0] == ''
        assert voice.status()['available'] is False
    assert voice.resolve_connection()[0] == 'default-process-identity'


def test_an_assistant_hosted_on_one_engine_uses_the_accounts_key(homes, monkeypatch):
    """hc-1166: one engine for every assistant shares the account's key, as an engine of its own did."""
    from hermes_cli import env_loader
    from hermes_cli.web_server_profiles import _config_profile_scope
    monkeypatch.setattr(env_loader, '_LOADED_DOTENV_KEYS', set())
    monkeypatch.setenv('HERMES_DESKTOP', '1')
    monkeypatch.setenv('APEX_MULTI_BOT_SINGLE_ENGINE', '1')
    with _config_profile_scope('worker'):
        assert voice.resolve_connection()[0] == 'default-process-identity'
    monkeypatch.setenv('APEX_MULTI_BOT_SINGLE_ENGINE', '0')
    with _config_profile_scope('worker'):
        assert voice.resolve_connection()[0] == ''


def test_actual_provider_configuration_and_model_are_profile_local(homes):
    from hermes_cli.web_server_profiles import _config_profile_scope
    _root, worker = homes
    (worker / 'config.yaml').write_text(yaml.safe_dump({'custom_providers': [
        {'name': 'apex-nodes.com', 'api_key': 'configured-worker-key', 'base_url': 'https://apex-nodes.com/relay/v1/'}],
        'voice': {'voice_chat_mode': 'qwen-realtime', 'qwen_realtime': {'model': 'qwen-audio-3.0-realtime-plus'}}}))
    with _config_profile_scope('worker'):
        key, base, settings = voice.resolve_connection()
        assert key == 'configured-worker-key' and base == voice.RELAY_BASE
        assert settings['model'] == 'qwen-audio-3.0-realtime-plus'
        from speech.voice.live_engines import voice_chat_mode
        from speech.voice.live_policy import voice_section
        assert voice_chat_mode(voice_section()) == 'qwen-realtime'
    assert voice.resolve_connection()[2]['model'] == voice.DEFAULT_MODEL


@pytest.fixture
def client(homes, monkeypatch):
    from hermes_cli.web_server import app
    monkeypatch.setattr(app.state, 'bound_host', '127.0.0.1', raising=False)
    return TestClient(app, base_url='http://127.0.0.1')


def test_runtime_ws_rejects_unauthenticated_and_wrong_origin_before_connection(client, monkeypatch):
    from hermes_cli.web_server import _SESSION_TOKEN
    called = AsyncMock(side_effect=AssertionError('unauthenticated upstream'))
    monkeypatch.setattr(voice, 'serve', called)
    for url, headers in [('/api/audio/qwen-realtime', {}),
                         ('/api/audio/qwen-realtime?token=' + _SESSION_TOKEN, {'Origin': 'https://evil.example'})]:
        with pytest.raises(WebSocketDisconnect) as exc:
            with client.websocket_connect('ws://127.0.0.1' + url, headers=headers): pass
        assert exc.value.code in (4401, 4403)
    called.assert_not_called()


def test_runtime_ws_captures_profile_connection_before_awaiting(client, homes, monkeypatch):
    from hermes_cli.web_server import _SESSION_TOKEN
    (homes[1] / '.env').write_text('TOOLS_GATEWAY_KEY=worker-key\n')
    async def serve(ws, connection):
        assert connection[0] == 'worker-key'
        await ws.send_json({'type': 'session.updated'})
    monkeypatch.setattr(voice, 'serve', serve)
    with client.websocket_connect('ws://127.0.0.1/api/audio/qwen-realtime?profile=worker&token=' + _SESSION_TOKEN) as ws:
        assert ws.receive_json() == {'type': 'session.updated'}


def test_runtime_protocol_pins_vendor_config_and_passes_tool_results(monkeypatch):
    captured = []
    ready = asyncio.Event()
    class Vendor:
        def __init__(self): self.queue = asyncio.Queue()
        async def __aenter__(self): return self
        async def __aexit__(self, *args): return False
        async def recv(self): return json.dumps({'type': 'session.created'})
        async def send(self, text):
            event = json.loads(text)
            captured.append(event)
            if event.get('type') == 'session.update':
                await self.queue.put(json.dumps({'type': 'session.updated', 'session': {'id': 'provider-omits-null-fields'}}))
        def __aiter__(self): return self
        async def __anext__(self): return await self.queue.get()
    vendor = Vendor()
    def connect(url, **kwargs):
        assert url == 'wss://apex-nodes.com/relay/v1/audio/realtime?model=' + voice.DEFAULT_MODEL
        assert kwargs['additional_headers'] == {'Authorization': 'Bearer profile-key'}
        assert kwargs['user_agent_header'] == 'APEX-Desktop/1'
        return vendor
    monkeypatch.setattr(voice, 'connect', connect)
    class Browser:
        async def receive_json(self): return {'type': 'apex.start', 'history': [
            {'role': 'user', 'content': [{'type': 'input_text', 'text': '刚才的任务'}]},
            {'role': 'assistant', 'content': [{'type': 'output_text', 'text': '第一段'},
                                             {'type': 'output_text', 'text': '第二段'}]},
            {'role': 'developer', 'content': [{'text': '旧指令不覆盖实时会话权限'}]},
            {'role': 'tool', 'content': [{'text': '旧工具结果不伪造语音工具回执'}]},
            {'role': 'user', 'content': [{'text': '继续'}]}]}
        async def send_json(self, event):
            if event['type'] == 'session.updated':
                assert event['session'] == {'id': 'provider-omits-null-fields'}
                assert event['apex_voice_owner'] == 'primary'
                ready.set()
            else:
                assert event['type'] == 'session.created'
        async def send_text(self, text): pass
        async def receive_text(self):
            if not getattr(self, 'sent', False):
                self.sent = True
                return json.dumps({'type': 'conversation.item.create', 'item': {
                    'type': 'function_call_output', 'call_id': 'call-a', 'output': '真实结果'}})
            await asyncio.wait_for(ready.wait(), 1)
            raise WebSocketDisconnect()
    asyncio.run(voice.serve(Browser(), ('profile-key', voice.RELAY_BASE, {'model': voice.DEFAULT_MODEL, 'voice': voice.DEFAULT_VOICE})))
    assert captured[0] == voice.session_config({'voice': voice.DEFAULT_VOICE})
    assert captured[0]['session']['tools'] == []
    # Inspect the actual wire config independently of the production builder.
    assert captured[0]['session']['turn_detection'] is None
    assert captured[1]['item']['content'] == [{'type': 'input_text', 'text': '刚才的任务'}]
    assert captured[2]['item'] == {
        'type': 'message', 'role': 'assistant',
        'content': [{'type': 'output_text', 'text': '第一段\n第二段'}],
    }
    assert captured[3]['item']['content'] == [{'type': 'input_text', 'text': '继续'}]
    assert captured[4]['item']['output'] == '真实结果'
    assert len(captured) == 5
    assert 'profile-key' not in json.dumps(captured)


def test_renderer_cannot_replace_session_authority(monkeypatch):
    class Vendor:
        async def __aenter__(self): return self
        async def __aexit__(self, *args): return False
        async def recv(self): return '{"type":"session.created"}'
        async def send(self, text): pass
        def __aiter__(self): return self
        async def __anext__(self): await asyncio.Future()
    monkeypatch.setattr(voice, 'connect', lambda *a, **k: Vendor())
    class Browser:
        async def receive_json(self): return {'type': 'apex.start'}
        async def send_json(self, event): pass
        async def receive_text(self): return '{"type":"session.update","session":{"tools":[]}}'
    with pytest.raises(ValueError, match='不支持'):
        asyncio.run(voice.serve(Browser(), ('key', voice.RELAY_BASE, {'model': voice.DEFAULT_MODEL, 'voice': voice.DEFAULT_VOICE})))


def test_frontend_six_thousand_chinese_characters_use_utf8_budget(monkeypatch):
    history = [{'type': 'message', 'role': 'user' if i % 2 == 0 else 'assistant',
                'content': [{'type': 'input_text' if i % 2 == 0 else 'output_text', 'text': '中' * 1200}]}
               for i in range(5)]
    assert sum(len(item['content'][0]['text']) for item in history) == 6000
    assert len(json.dumps(history, ensure_ascii=False).encode('utf-8')) < 30000
    assert len(json.dumps(history)) > 30000  # the old escaped-character check rejected this
    captured = []

    class Vendor:
        async def __aenter__(self): return self
        async def __aexit__(self, *args): return False
        async def recv(self): return '{"type":"session.created"}'
        async def send(self, text): captured.append(json.loads(text))
        def __aiter__(self): return self
        async def __anext__(self): await asyncio.Future()

    monkeypatch.setattr(voice, 'connect', lambda *a, **k: Vendor())

    class Browser:
        async def receive_json(self): return {'type': 'apex.start', 'history': history}
        async def send_json(self, event): pass
        async def receive_text(self): raise WebSocketDisconnect()

    asyncio.run(voice.serve(Browser(), ('key', voice.RELAY_BASE, {'model': voice.DEFAULT_MODEL, 'voice': voice.DEFAULT_VOICE})))
    assert len(captured) == 6
    assert [item['item']['content'][0]['text'] for item in captured[1:]] == ['中' * 1200] * 5
    assert [item['item']['content'][0]['type'] for item in captured[1:]] == [
        'input_text', 'output_text', 'input_text', 'output_text', 'input_text',
    ]


@pytest.mark.parametrize('history', [
    [{'role': 'user', 'content': [{'text': 'a' * 31000}]}],
    [{'role': 'user', 'content': [{'text': 'a'}]}] * 25,
])
def test_oversized_history_still_rejected_before_vendor_connection(history, monkeypatch):
    def connect(*args, **kwargs): raise AssertionError('invalid history reached vendor')
    monkeypatch.setattr(voice, 'connect', connect)

    class Browser:
        async def receive_json(self): return {'type': 'apex.start', 'history': history}

    with pytest.raises(ValueError, match='语音历史过长'):
        asyncio.run(voice.serve(Browser(), ('key', voice.RELAY_BASE, {'model': voice.DEFAULT_MODEL, 'voice': voice.DEFAULT_VOICE})))


def test_voice_settings_model_change_reaches_actual_profile_config(client, homes):
    from hermes_cli.web_server import _SESSION_HEADER_NAME, _SESSION_TOKEN
    client.headers[_SESSION_HEADER_NAME] = _SESSION_TOKEN
    response = client.put('/api/config?profile=worker', json={'config': {'voice': {
        'voice_chat_mode': 'qwen-realtime', 'qwen_realtime': {'model': 'qwen-audio-3.0-realtime-plus'}}}})
    assert response.status_code == 200, response.text
    from hermes_cli.web_server_profiles import _config_profile_scope
    with _config_profile_scope('worker'):
        assert voice.resolve_connection()[2]['model'] == 'qwen-audio-3.0-realtime-plus'
    assert voice.resolve_connection()[2]['model'] == voice.DEFAULT_MODEL


def test_status_passes_selected_model_and_only_apex_auth(monkeypatch):
    import io
    monkeypatch.setattr(voice, 'resolve_connection', lambda: ('apex-identity', voice.RELAY_BASE,
        {'model': 'qwen-audio-3.0-realtime-plus', 'voice': voice.DEFAULT_VOICE}))
    def urlopen(request, **kwargs):
        assert request.full_url.endswith('/audio/realtime/status?model=qwen-audio-3.0-realtime-plus')
        assert request.get_header('Authorization') == 'Bearer apex-identity'
        # Reproduce the public edge's 403 for urllib's generic Python identity.
        if request.get_header('User-agent') != 'APEX-Desktop/1':
            raise voice.urllib.error.HTTPError(request.full_url, 403, 'Forbidden', {}, None)
        return io.BytesIO(b'{"available":true,"reason":null}')
    monkeypatch.setattr(voice.urllib.request, 'urlopen', urlopen)
    assert voice.status()['available'] is True
    assert voice.status()['model'] == 'qwen-audio-3.0-realtime-plus'


def _qwen_status(available=True, reason=None):
    return lambda: {'mode': 'qwen-realtime', 'available': available, 'reason': reason,
                    'model': voice.DEFAULT_MODEL, 'voice': voice.DEFAULT_VOICE}


def test_status_route_mounts_qwen_when_the_profile_selected_it(client, homes, monkeypatch):
    """The Desktop decides which engine to mount from this answer: qwen-realtime must come back as
    the mode, as an engine row, and as the flat keys the Desktop voice menu reads."""
    from hermes_cli.web_server import _SESSION_HEADER_NAME, _SESSION_TOKEN
    (homes[0] / 'config.yaml').write_text(yaml.safe_dump({'voice': {'voice_chat_mode': 'qwen-realtime'}}))
    monkeypatch.setattr(voice, 'status', _qwen_status())
    client.headers[_SESSION_HEADER_NAME] = _SESSION_TOKEN
    body = client.get('/api/audio/voice-live/status').json()
    assert (body['selected'], body['mode'], body['available']) == ('qwen-realtime', 'qwen-realtime', True)
    assert body['model'] == voice.DEFAULT_MODEL and body['voice'] == voice.DEFAULT_VOICE
    assert body['engines']['qwen-realtime']['available'] is True
    assert (body['qwen_available'], body['qwen_reason'], body['gpt_available']) == (True, None, False)


def test_qwen_is_opt_in_and_opens_only_over_its_socket(monkeypatch):
    from speech.voice import live_engines
    monkeypatch.setattr(voice, 'status', _qwen_status())
    assert 'qwen-realtime' in live_engines.VOICE_CHAT_MODES
    assert 'qwen-realtime' not in live_engines.AUTO_ORDER
    assert live_engines.normalize_voice_chat_mode('Qwen_Realtime ') == 'qwen-realtime'
    assert live_engines.resolve_voice_live_status({'voice_chat_mode': 'auto'})['mode'] != 'qwen-realtime'
    with pytest.raises(ValueError, match='/api/audio/qwen-realtime'):
        live_engines.create_live_session(live_engines.LiveSessionRequest(engine='qwen-realtime'))


def test_an_unsupported_qwen_model_leaves_the_other_engines_status_intact(monkeypatch):
    from speech.voice import live_engines

    def broken():
        raise ValueError('不支持此千问实时语音模型。')
    monkeypatch.setattr(voice, 'status', broken)
    status = live_engines.resolve_voice_live_status({'voice_chat_mode': 'qwen-realtime'})
    assert (status['mode'], status['available'], status['qwen_available']) == ('qwen-realtime', False, False)
    assert '不支持' in status['reason']
    assert 'gpt-live' in status['engines']
