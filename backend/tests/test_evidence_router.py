import pytest
from app.services.evidence_router import try_publication_boundary
from app.services.response_contract import instruction_text


@pytest.mark.parametrize('message', [
    'The URL has a date but no published date. Can I call it a dated announcement?',
    'This link has no publication date. Explain the date in its path.',
])
def test_url_is_not_publication_or_indexing_evidence(message):
    answer = try_publication_boundary(message)
    assert 'does not establish publication' in answer
    assert 'unverified' in answer


def test_modified_date_does_not_establish_original_publication():
    answer = try_publication_boundary('An article says dateModified October 4 but has no datePublished. What remains unknown?')
    assert 'original publication date is unknown' in answer


@pytest.mark.parametrize('message', [
    'The page has datePublished September 17 and a dated URL. Summarize its news.',
    'Tell me about music history.',
    'Explain compression.\nReference data:\nA URL has no published date.',
])
def test_other_tasks_and_reference_text_do_not_trigger(message):
    assert try_publication_boundary(instruction_text(message)) is None
