"""
Property-based tests for the VoxForm field detection logic (content.js).

The detectFields() function in content.js scans the DOM for all elements
matching the SUPPORTED_SELECTORS list and returns a structured list with
field_id, label, type, and selector for each.

We mirror that logic here using lxml's CSS selector support so we can drive
it with Hypothesis-generated HTML pages.
"""

from lxml import html as lxml_html
from hypothesis import given, settings
import hypothesis.strategies as st
import re


# ---------------------------------------------------------------------------
# Supported input types – mirrors SUPPORTED_SELECTORS in content.js
# ---------------------------------------------------------------------------

SUPPORTED_INPUT_TYPES = ["text", "email", "number", "date"]
SUPPORTED_TAGS = ["textarea", "select"]  # tag-level matches (no type attr needed)


# ---------------------------------------------------------------------------
# Python mirror of detectFields() from content.js
# ---------------------------------------------------------------------------

def extract_label(el, doc) -> str:
    """
    Mirror of extractLabel() in content.js.
    Priority: label[for] → placeholder → aria-label → nearest text node
    Requirements: 1.2
    """
    # 1. label[for] matching the element's id
    el_id = el.get("id", "")
    if el_id:
        labels = doc.cssselect(f'label[for="{el_id}"]')
        if labels:
            text = (labels[0].text_content() or "").strip()
            if text:
                return text

    # 2. placeholder attribute
    placeholder = (el.get("placeholder") or "").strip()
    if placeholder:
        return placeholder

    # 3. aria-label attribute
    aria = (el.get("aria-label") or "").strip()
    if aria:
        return aria

    # 4. Nearest text node in parent
    parent = el.getparent()
    if parent is not None:
        for node in parent:
            if node.tag is lxml_html.HtmlComment:
                continue
            tail = (node.tail or "").strip()
            if tail:
                return tail
        # Also check parent's own text
        text = (parent.text or "").strip()
        if text:
            return text

    return ""


def detect_fields(html_string: str) -> list[dict]:
    """
    Parse an HTML string and return a list of detected fields, mirroring
    the detectFields() function in extension/content.js.

    Each entry: { field_id, label, type, selector }
    """
    doc = lxml_html.fromstring(html_string)

    # Build the combined CSS selector list
    selectors = [f'input[type="{t}"]' for t in SUPPORTED_INPUT_TYPES]
    selectors += SUPPORTED_TAGS  # textarea, select

    seen = []
    for sel in selectors:
        for el in doc.cssselect(sel):
            if el not in seen:
                seen.append(el)

    results = []
    for idx, el in enumerate(seen):
        tag = el.tag.lower()
        if tag == "textarea":
            field_type = "textarea"
        elif tag == "select":
            field_type = "select"
        else:
            field_type = el.get("type", "text")

        results.append({
            "field_id": f"voxform-field-{idx}",
            "label": extract_label(el, doc),
            "type": field_type,
            "selector": f"#{el.get('id')}" if el.get("id") else tag,
        })

    return results


# ---------------------------------------------------------------------------
# Hypothesis strategies
# ---------------------------------------------------------------------------

def _input_element(input_type: str) -> str:
    return f'<input type="{input_type}" id="f-{input_type}" />'


@st.composite
def html_page_with_fields(draw):
    """
    Generate an HTML page that contains at least one element from each of
    the six supported field types.  Additional noise elements (unsupported
    types) may also be present.
    """
    # Always include at least one of every supported type
    required = [_input_element(t) for t in SUPPORTED_INPUT_TYPES]
    required.append('<textarea id="f-textarea"></textarea>')
    required.append('<select id="f-select"><option>A</option></select>')

    # Optionally add extra supported fields
    extras = draw(
        st.lists(
            st.sampled_from(
                [_input_element(t) for t in SUPPORTED_INPUT_TYPES]
                + ['<textarea></textarea>', '<select><option>B</option></select>']
            ),
            min_size=0,
            max_size=5,
        )
    )

    # Optionally add unsupported noise inputs
    noise = draw(
        st.lists(
            st.sampled_from([
                '<input type="hidden" />',
                '<input type="submit" />',
                '<input type="checkbox" />',
                '<input type="radio" />',
                '<button>Click</button>',
            ]),
            min_size=0,
            max_size=3,
        )
    )

    body_children = required + extras + noise
    draw(st.permutations(body_children))  # shuffle order
    shuffled = draw(st.permutations(body_children))

    return f"<html><body>{''.join(shuffled)}</body></html>"


# ---------------------------------------------------------------------------
# Feature: voxform, Property 9: Field detection covers all supported input types
# Validates: Requirements 1.1, 1.3
# ---------------------------------------------------------------------------

@given(html_page_with_fields())
@settings(max_examples=100)
def test_field_detection_covers_all_supported_types(html_string: str) -> None:
    """
    For any HTML page containing inputs of types text, email, number, date,
    textarea, or select, the field detection function SHALL include all such
    fields in the detected list.

    We verify:
    1. Every supported element present in the HTML appears in the detected list.
    2. Each detected entry has the required keys: field_id, label, type, selector.
    3. No unsupported input types (hidden, submit, checkbox, radio) appear.
    """
    fields = detect_fields(html_string)

    # Parse the ground-truth count from the raw HTML
    doc = lxml_html.fromstring(html_string)
    expected_elements = []
    for t in SUPPORTED_INPUT_TYPES:
        expected_elements.extend(doc.cssselect(f'input[type="{t}"]'))
    expected_elements.extend(doc.cssselect("textarea"))
    expected_elements.extend(doc.cssselect("select"))

    # 1. Count must match
    assert len(fields) == len(expected_elements), (
        f"Expected {len(expected_elements)} fields, got {len(fields)}"
    )

    # 2. Every detected entry has the required structure
    for field in fields:
        assert "field_id" in field
        assert "label" in field
        assert "type" in field
        assert "selector" in field

    # 3. Detected types are all within the supported set
    supported_types = set(SUPPORTED_INPUT_TYPES) | set(SUPPORTED_TAGS)
    for field in fields:
        assert field["type"] in supported_types, (
            f"Unexpected field type in results: {field['type']}"
        )


# ---------------------------------------------------------------------------
# Strategy for Property 10 – label extraction priority
# ---------------------------------------------------------------------------

@st.composite
def field_with_label_for(draw):
    """
    Generate an HTML snippet where the field has an id and a matching
    label[for], plus optionally a placeholder and aria-label.
    The label[for] text must be non-empty and must not be pure whitespace.
    """
    field_id = draw(st.from_regex(r'[a-z][a-z0-9\-]{0,10}', fullmatch=True))
    label_text = draw(st.text(
        alphabet=st.characters(whitelist_categories=("Lu", "Ll", "Nd"), whitelist_characters=" "),
        min_size=1, max_size=30,
    ).filter(lambda s: s.strip() != ""))
    placeholder = draw(st.text(min_size=0, max_size=20))
    aria = draw(st.text(min_size=0, max_size=20))

    html = (
        f'<html><body>'
        f'<label for="{field_id}">{label_text}</label>'
        f'<input type="text" id="{field_id}"'
        f' placeholder="{placeholder}"'
        f' aria-label="{aria}" />'
        f'</body></html>'
    )
    return html, label_text.strip()


# ---------------------------------------------------------------------------
# Feature: voxform, Property 10: Label extraction priority order
# Validates: Requirements 1.2
# ---------------------------------------------------------------------------

@given(field_with_label_for())
@settings(max_examples=100)
def test_label_for_takes_priority(case) -> None:
    """
    For any form field that has a label[for] attribute pointing to the
    field's id, the extracted label SHALL match the label element's text,
    regardless of whether placeholder or aria-label are also present.

    Property 10: Label extraction priority order
    Validates: Requirements 1.2
    """
    html_string, expected_label = case
    fields = detect_fields(html_string)

    assert len(fields) == 1, f"Expected exactly 1 field, got {len(fields)}"
    assert fields[0]["label"] == expected_label, (
        f"Expected label '{expected_label}', got '{fields[0]['label']}'"
    )
