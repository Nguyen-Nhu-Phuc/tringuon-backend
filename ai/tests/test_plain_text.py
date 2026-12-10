import pytest

from app.parsing import parse_plain


@pytest.mark.parametrize("encoding", ["utf-8", "utf-8-sig", "utf-16", "utf-16-le", "utf-16-be"])
def test_plain_text_preserves_vietnamese_and_emoji(encoding):
    data = "Ta\u0323o kho tri thức “Tài liệu” 👩🏽‍💻".encode(encoding)
    text, pages, _ = parse_plain(data)
    assert text == "Tạo kho tri thức “Tài liệu” 👩🏽‍💻"
    assert pages[0].text == text


def test_legacy_vietnamese_bytes_are_not_decoded_as_utf16():
    text, _, _ = parse_plain("Ta\u0323o kho tri thức".replace("ứ", "ư\u0301").encode("cp1258"))
    assert text == "Tạo kho tri thức"
