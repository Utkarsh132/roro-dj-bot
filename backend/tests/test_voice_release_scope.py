from app.config import Settings
from app.services.voice import availability


def test_release_scope_explicitly_excludes_live_capture_without_enabling_transcription():
    result = availability(Settings(voice_enabled=False))
    assert result['available'] is False
    assert result['recording_available'] is False
    assert result['input_mode'] == 'existing_file'
    assert result['remote_audio'] is False
