from datetime import datetime, timezone
from app.schemas import CreativeRole


def test_owned_listing_identifies_utc_for_cross_client_dates(isolated_api_storage):
    repo = isolated_api_storage
    repo.get_or_create_session("date-identity", CreativeRole.PRODUCER)
    rows = repo.list_sessions()
    assert len(rows) == 1
    for field in ("created_at", "updated_at"):
        value = datetime.fromisoformat(rows[0][field])
        assert value.tzinfo is not None
        assert value.utcoffset() == timezone.utc.utcoffset(value)
