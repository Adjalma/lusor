from enum import StrEnum


class AiSearchEngine(StrEnum):
    BING_COPILOT = "bing_copilot"
    CHATGPT = "chatgpt"
    CLAUDE = "claude"
    GEMINI = "gemini"
    GOOGLE = "google"
    PERPLEXITY = "perplexity"

    def __str__(self) -> str:
        return str(self.value)

    # Modified by Lusor: a value the API adds later parses as a member of its own instead of raising.
    @classmethod
    def _missing_(cls, value: object) -> "AiSearchEngine | None":
        if not isinstance(value, str):
            return None
        member = str.__new__(cls, value)
        member._name_ = value
        member._value_ = value
        return member
