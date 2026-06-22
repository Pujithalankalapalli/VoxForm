import re

_POSITIVE_WORDS = {
    "good", "great", "excellent", "awesome", "happy", "love", "satisfied",
    "amazing", "nice", "perfect", "fantastic", "smooth", "helpful", "thanks",
}

_NEGATIVE_WORDS = {
    "bad", "poor", "terrible", "awful", "sad", "hate", "angry", "frustrated",
    "problem", "issue", "delay", "slow", "broken", "worst", "disappointed",
}


def analyze_sentiment_text(text: str) -> tuple[str, float]:
    """
    Lightweight lexicon sentiment for form text.
    Returns (label, score) where score is in [-1.0, 1.0].
    """
    words = re.findall(r"[a-zA-Z']+", (text or "").lower())
    if not words:
        return "neutral", 0.0

    pos = sum(1 for w in words if w in _POSITIVE_WORDS)
    neg = sum(1 for w in words if w in _NEGATIVE_WORDS)
    total = max(1, pos + neg)
    raw = (pos - neg) / total

    if raw > 0.2:
        return "positive", max(-1.0, min(1.0, raw))
    if raw < -0.2:
        return "negative", max(-1.0, min(1.0, raw))
    return "neutral", max(-1.0, min(1.0, raw))


def analyze_form_sentiment(field_values: list[dict]) -> tuple[str, float]:
    text_values = [str(v.get("value", "")) for v in (field_values or []) if isinstance(v, dict)]
    return analyze_sentiment_text(" ".join(text_values))
